import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 18787;
const LIVE = process.env.BLIP_RELAY; // test a deployed relay instead of a local one
const BASE = LIVE ?? `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), "blip-relay-"));
const LOG = join(state, "wrangler.log");
let server: ReturnType<typeof start> | undefined;

const start = () =>
  Bun.spawn(["bunx", "wrangler", "dev", "--port", `${PORT}`, "--persist-to", state], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    stdout: Bun.file(LOG),
    stderr: Bun.file(LOG),
  });
async function up() {
  for (let i = 0; i < 150; i++) {
    if (await fetch(`${BASE}/v1/health`).then((r) => r.ok, () => false)) return;
    if (server && server.exitCode !== null) break;
    await Bun.sleep(200);
  }
  throw new Error(`the relay did not start\n${LIVE ? "" : await Bun.file(LOG).text()}`);
}
beforeAll(async () => { if (!LIVE) server = start(); await up(); }, 40_000);
afterAll(async () => { server?.kill(); await server?.exited; rmSync(state, { recursive: true, force: true }); });

const random = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("base64url");
const pair = () => ({ room: random(16), token: random(32) });
type Pair = ReturnType<typeof pair>;
const auth = (p: Pair) => ({ Authorization: `Bearer ${p.token}` });
const msg = (id: string, body = "x", ms = 60_000) => ({ t: "msg", id, exp: Date.now() + ms, body });

class Client {
  frames: any[] = [];
  closed = 0;
  private constructor(readonly ws: WebSocket) {}
  static async open(p: Pair, role: string) {
    const ws = new WebSocket(`${BASE.replace("http", "ws")}/v1/ws?room=${p.room}&role=${role}`, { headers: auth(p) } as any);
    const c = new Client(ws);
    ws.onmessage = (e) => c.frames.push(e.data === "pong" ? { t: "pong" } : JSON.parse(e.data as string));
    ws.onclose = (e) => (c.closed = e.code);
    await c.next("hello");
    return c;
  }
  send(f: object | string) { this.ws.send(typeof f === "string" ? f : JSON.stringify(f)); }
  /** Takes the next frame of this type out of the list. */
  async next(t: string, ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) {
      const i = this.frames.findIndex((f) => f.t === t);
      if (i >= 0) return this.frames.splice(i, 1)[0];
    }
    throw new Error(`no "${t}" frame, have ${JSON.stringify(this.frames).slice(0, 300)}`);
  }
  async none(t: string) { await Bun.sleep(300); expect(this.frames.filter((f) => f.t === t)).toEqual([]); }
}

test("a message and its answer pass while both are connected", async () => {
  const p = pair(), host = await Client.open(p, "host"), phone = await Client.open(p, "phone");
  expect((await host.next("peer")).online).toBe(true);
  host.send(msg("question1", "cipher"));
  expect((await host.next("ok")).id).toBe("question1");
  expect(await phone.next("msg")).toMatchObject({ id: "question1", body: "cipher" });
  phone.send({ t: "ack", id: "question1" });
  expect((await host.next("delivered")).id).toBe("question1");
  phone.send(msg("answer-01", "yes"));
  expect((await host.next("msg")).body).toBe("yes");
});

test("messages wait in order for a phone that is away, and come again until they are acked", async () => {
  const p = pair(), host = await Client.open(p, "host");
  for (const n of [1, 2, 3]) host.send(msg(`message-${n}`));
  for (const _ of [1, 2, 3]) await host.next("ok");
  let phone = await Client.open(p, "phone");
  for (const n of [1, 2, 3]) expect((await phone.next("msg")).id).toBe(`message-${n}`);
  phone.send({ t: "ack", id: "message-1" });
  await host.next("delivered");
  phone.ws.close();
  phone = await Client.open(p, "phone");
  expect((await phone.next("msg")).id).toBe("message-2");
  expect((await phone.next("msg")).id).toBe("message-3");
  await phone.none("msg");
});

test("the same id is stored and delivered once", async () => {
  const p = pair(), host = await Client.open(p, "host"), phone = await Client.open(p, "phone");
  host.send(msg("twice-0001"));
  host.send(msg("twice-0001"));
  await host.next("ok");
  await host.next("ok");
  await phone.next("msg");
  await phone.none("msg");
});

test("an expired message is not delivered", async () => {
  const p = pair(), host = await Client.open(p, "host");
  host.send(msg("short-0001", "x", 300));
  await host.next("ok");
  host.send(msg("past-00001", "x", -1));
  expect((await host.next("err")).code).toBe("expired");
  await Bun.sleep(400);
  await (await Client.open(p, "phone")).none("msg");
});

test("a wrong token, a missing token and a bad room are refused", async () => {
  const p = pair();
  await Client.open(p, "host");
  const url = `${BASE}/v1/blob/${p.room}/file-0001`;
  expect((await fetch(url, { headers: auth({ ...p, token: random(32) }) })).status).toBe(403);
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: auth(p) })).status).toBe(404);
  expect((await fetch(`${BASE}/v1/blob/short/file-0001`, { headers: auth(p) })).status).toBe(404);
  expect((await fetch(`${BASE}/v1/ws?room=${p.room}&role=spy`, { headers: auth(p) })).status).toBe(400);
});

test("a new token replaces the pairing token, and only the host can set it", async () => {
  const p = pair(), next = { ...p, token: random(32) }, host = await Client.open(p, "host"), phone = await Client.open(p, "phone");
  const hash = new Bun.CryptoHasher("sha256").update(next.token).digest("hex");
  phone.send({ t: "rekey", id: "rekey-0001", hash });
  expect((await phone.next("err")).code).toBe("not_host");
  host.send(msg("before-0001"));
  host.send({ t: "rekey", id: "rekey-0002", hash });
  await host.next("ok");
  expect((await host.next("ok")).id).toBe("rekey-0002");
  for (let i = 0; i < 100 && !phone.closed; i++) await Bun.sleep(20);
  expect(phone.closed).toBe(4001);
  const url = `${BASE}/v1/blob/${p.room}/file-0001`;
  expect((await fetch(url, { headers: auth(p) })).status).toBe(403);
  expect((await fetch(url, { headers: auth(next) })).status).toBe(404);
  expect((await (await Client.open(next, "phone")).next("msg")).id).toBe("before-0001");
});

test("rooms do not see each other", async () => {
  const a = pair(), b = pair(), host = await Client.open(a, "host"), stranger = await Client.open(b, "phone");
  host.send(msg("private-01"));
  await host.next("ok");
  await stranger.none("msg");
});

test("a new phone connection replaces the old one", async () => {
  const p = pair(), old = await Client.open(p, "phone");
  await Client.open(p, "phone");
  for (let i = 0; i < 100 && !old.closed; i++) await Bun.sleep(20);
  expect(old.closed).toBe(4000);
});

test("ping gets pong, broken and oversized frames get an error", async () => {
  const c = await Client.open(pair(), "host");
  c.send("ping");
  await c.next("pong");
  c.send("{nonsense");
  expect((await c.next("err")).code).toBe("bad_frame");
  c.send(msg("big-000001", "x".repeat(256 * 1024 + 1)));
  expect((await c.next("err")).code).toBe("too_big");
});

test("a direction holds at most 500 messages", async () => {
  const c = await Client.open(pair(), "host");
  for (let i = 0; i < 501; i++) c.send(msg(`many-${`${i}`.padStart(5, "0")}`));
  expect(await c.next("err", 15_000)).toMatchObject({ id: "many-00500", code: "full" });
}, 20_000);

test("a file comes back identical, cannot be overwritten, and has a size limit", async () => {
  const p = pair(), url = `${BASE}/v1/blob/${p.room}/file-0001`, headers = auth(p);
  const data = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => (i * 31) % 251);
  expect((await fetch(url, { method: "PUT", headers, body: data })).status).toBe(201);
  const back = new Uint8Array(await (await fetch(url, { headers })).arrayBuffer());
  expect(Buffer.compare(back, data)).toBe(0);
  expect((await fetch(url, { method: "PUT", headers, body: data })).status).toBe(409);
  const big = new Uint8Array(10 * 1024 * 1024 + 1);
  // The relay may close the connection before it has read all of a file that is too big.
  const second = `${BASE}/v1/blob/${p.room}/file-0002`;
  expect(await fetch(second, { method: "PUT", headers, body: big }).then((r) => r.status, () => 413)).toBe(413);
  const look = () => fetch(second, { headers }).then((r) => r.status);
  expect(await look().catch(look)).toBe(404); // the first try may get the connection that was just closed
}, 20_000);

test.skipIf(!!LIVE)("waiting messages survive a restart of the relay", async () => {
  const p = pair(), host = await Client.open(p, "host");
  host.send(msg("restart-01"));
  await host.next("ok");
  server!.kill();
  await server!.exited;
  server = start();
  await up();
  expect((await (await Client.open(p, "phone")).next("msg")).id).toBe("restart-01");
}, 45_000);
