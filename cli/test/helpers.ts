// An in-process relay that behaves like relay/src/room.ts, and a phone, both with switches for misbehaving.
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket, { WebSocketServer } from "ws";
import { type Config, saveConfig } from "../src/config.ts";
import * as p from "../src/protocol.ts";

type Role = "host" | "phone";
interface Msg {
  id: string;
  dest: Role;
  exp: number;
  body: string;
}
interface Room {
  token: string;
  msgs: Msg[];
  blobs: Map<string, Buffer>;
  sockets: Set<{ ws: WebSocket; role: Role }>;
}

export class FakeRelay {
  url = "";
  rooms = new Map<string, Room>();
  /** Every frame a host sent, in order. */
  fromHost: { t: string; id: string; body?: string }[] = [];
  hostConnections = 0;
  /** Store messages from the host but close its connection instead of saying "ok", this many times. */
  dropBeforeOk = 0;
  neverOk = false;
  refuse = false;
  /** Close the host's connection once at this point of the pairing. */
  cutAt?: "ack" | "before rekey" | "after rekey";
  private server = createServer((req, res) => this.http(req, res));
  private wss = new WebSocketServer({ noServer: true });

  constructor() {
    this.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url!, "http://x");
      const room = this.room(url.searchParams.get("room")!, req.headers.authorization);
      if (this.refuse) return socket.destroy();
      if (!room) return socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      this.wss.handleUpgrade(req, socket, head, (ws) => this.join(ws, room, url.searchParams.get("role") as Role));
    });
  }

  async start(port = 0): Promise<this> {
    this.server.listen(port, "127.0.0.1");
    await once(this.server, "listening");
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    for (const ws of this.wss.clients) ws.terminate();
    this.server.closeAllConnections();
    this.server.close();
    await once(this.server, "close");
  }

  /** Forget the token of every room, as if somebody else had claimed it. */
  loseTokens(): void {
    for (const r of this.rooms.values()) r.token = "";
  }

  dropHosts(): void {
    for (const r of this.rooms.values()) for (const s of r.sockets) if (s.role === "host") s.ws.terminate();
  }

  private room(id: string, auth = ""): Room | undefined {
    const token = createHash("sha256").update(auth.slice("Bearer ".length)).digest("hex");
    let room = this.rooms.get(id);
    if (!room) this.rooms.set(id, (room = { token, msgs: [], blobs: new Map(), sockets: new Set() }));
    return room.token === token ? room : undefined;
  }

  private async http(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
    if (req.url === "/v1/health") return res.end('{"ok":true,"protocol":1}');
    const [, , , roomId, id] = req.url!.split("/");
    const room = this.room(roomId, req.headers.authorization);
    if (!room) return res.writeHead(403).end();
    if (req.method === "GET") {
      const blob = room.blobs.get(id);
      return blob ? res.end(blob) : res.writeHead(404).end();
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (room.blobs.has(id)) return res.writeHead(409).end();
    room.blobs.set(id, Buffer.concat(chunks));
    res.writeHead(201).end();
  }

  private join(ws: WebSocket, room: Room, role: Role) {
    if (role === "host") this.hostConnections++;
    const other: Role = role === "host" ? "phone" : "host";
    const sockets = (r: Role) => [...room.sockets].filter((s) => s.role === r).map((s) => s.ws);
    const tell = (r: Role, f: object) => sockets(r).forEach((s) => s.send(JSON.stringify(f)));
    const reply = (f: object) => ws.send(JSON.stringify(f));
    if (role === "phone") sockets("phone").forEach((s) => s.close(4000));
    const me = { ws, role };
    room.sockets.add(me);
    reply({ t: "hello", v: 1, peer: sockets(other).length > 0 });
    for (const { dest, ...m } of room.msgs) if (dest === role && m.exp > Date.now()) reply({ t: "msg", ...m });
    if (sockets(role).length === 1) tell(other, { t: "peer", online: true });
    ws.on("close", () => {
      room.sockets.delete(me);
      if (!sockets(role).length) tell(other, { t: "peer", online: false });
    });
    ws.on("message", (data) => {
      if (data.toString() === "ping") return ws.send("pong");
      const m = JSON.parse(data.toString());
      if (role === "host") this.fromHost.push(m);
      if (ws.readyState !== WebSocket.OPEN) return; // frames after a cut are lost
      const cut = (point: FakeRelay["cutAt"]) => {
        if (role !== "host" || this.cutAt !== point) return false;
        this.cutAt = undefined;
        ws.terminate();
        return true;
      };
      if (m.t === "rekey") {
        if (role !== "host") return reply({ t: "err", id: m.id, code: "not_host" });
        if (cut("before rekey")) return;
        room.token = m.hash;
        for (const s of room.sockets) if (s.ws !== ws) s.ws.close(4001);
        if (cut("after rekey")) return;
        return reply({ t: "ok", id: m.id });
      }
      if (m.t === "ack") {
        if (cut("ack")) return;
        room.msgs = room.msgs.filter((x) => !(x.id === m.id && x.dest === role));
        return tell(other, { t: "delivered", id: m.id });
      }
      if (m.exp <= Date.now()) return reply({ t: "err", id: m.id, code: "expired" });
      if (!room.msgs.some((x) => x.id === m.id && x.dest === other)) {
        const { id, exp, body } = m;
        room.msgs.push({ id, exp, body, dest: other });
        tell(other, { t: "msg", id, exp, body });
      }
      if (role === "host" && this.neverOk) return;
      if (role === "host" && this.dropBeforeOk > 0) {
        this.dropBeforeOk--;
        return ws.terminate();
      }
      reply({ t: "ok", id: m.id });
    });
  }
}

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { spki: publicKey.export({ format: "der", type: "spki" }).toString("base64url"), privateKey };
};

export interface Received {
  id: string;
  plain: Buffer;
  content: Record<string, any>;
}

export class FakePhone {
  normal = pair();
  confirm = pair();
  received: Received[] = [];
  /** Called once for every new question. */
  onAsk: (q: Received) => void = () => {};
  relay: string;
  room: string;
  keys: p.Keys;
  onDelivered: (id: string) => void = () => {};
  /** The pairing is finished on the phone's side. */
  moved = false;
  private closed = false;
  private ws!: WebSocket;
  private seen = new Set<string>();

  constructor(relay: string, room: string, keys: p.Keys) {
    this.relay = relay;
    this.room = room;
    this.keys = keys;
  }

  /** Reads the QR and pairs, following the steps in the protocol. */
  static async scan(link: string, change: object = {}): Promise<FakePhone> {
    const data = JSON.parse(Buffer.from(link.split("#")[1], "base64url").toString());
    const pairing = p.pairingKeys(data.key);
    const phone = new FakePhone(data.relay, data.room, pairing);
    const own = p.newEcdh();
    const session = p.sessionKeys(own.ecdhPrivate, data.ecdh, data.key);
    await phone.connect();
    const id = phone.send({ kind: "paired", ecdh: own.ecdh, ...phone.public, ...change });
    phone.onDelivered = (delivered) => {
      if (delivered === id) void phone.moveTo(session, pairing);
    };
    return phone;
  }

  /** Connects with the session token, or tries again while the relay does not know it yet. */
  private async moveTo(session: p.Keys, pairing: p.Keys): Promise<void> {
    this.onDelivered = () => {};
    const end = Date.now() + 10_000;
    for (let keys = session; Date.now() < end && !this.closed; keys = keys === session ? pairing : session) {
      this.ws.terminate();
      this.keys = keys;
      const ok = await this.connect().then(
        () => true,
        () => false,
      );
      if (ok && keys === session) return void (this.moved = true);
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  get public(): p.Phone {
    return { name: "Test phone", key: this.normal.spki, confirmKey: this.confirm.spki };
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(p.wsUrl(this.relay, this.room).replace("role=host", "role=phone"), {
      headers: { Authorization: `Bearer ${this.keys.token}` },
    });
    this.ws.on("message", (data) => {
      const f = JSON.parse(data.toString());
      if (f.t === "delivered") this.onDelivered(f.id);
      if (f.t !== "msg") return;
      this.ws.send(JSON.stringify({ t: "ack", id: f.id }));
      if (this.seen.has(f.id)) return;
      this.seen.add(f.id);
      const plain = p.open(this.keys, "h2p", this.room, f.id, p.decodeBody(f.body));
      const r = { id: f.id, plain, content: JSON.parse(plain.toString()) };
      this.received.push(r);
      if (r.content.kind === "ask") this.onAsk(r);
    });
    await once(this.ws, "open");
  }

  close(): void {
    this.closed = true;
    this.ws?.terminate();
  }

  send(content: object, id = p.newId()): string {
    const body = p.encodeBody(p.seal(this.keys, "p2h", this.room, id, Buffer.from(JSON.stringify(content))));
    this.ws.send(JSON.stringify({ t: "msg", id, exp: Date.now() + 60_000, body }));
    return id;
  }

  sendRaw(body: string): void {
    this.ws.send(JSON.stringify({ t: "msg", id: p.newId(), exp: Date.now() + 60_000, body }));
  }

  makeAnswer(q: Received, a: object, key: KeyObject = q.content.confirm ? this.confirm.privateKey : this.normal.privateKey) {
    const reqHash = createHash("sha256").update(q.plain).digest("base64url");
    const signed = JSON.stringify({ req: q.id, reqHash, choice: "", text: "", ts: Date.now(), ...a });
    return { kind: "answer", signed, sig: sign("sha256", Buffer.from(signed), key).toString("base64url") };
  }

  answer(q: Received, a: object, key?: KeyObject): string {
    return this.send(this.makeAnswer(q, a, key));
  }

  async putBlob(data: Buffer): Promise<{ blob: string; type: string; sha256: string }> {
    const blob = p.newId();
    await fetch(p.blobUrl(this.relay, this.room, blob), {
      method: "PUT",
      headers: { Authorization: `Bearer ${this.keys.token}` },
      body: new Uint8Array(p.seal(this.keys, "p2h", this.room, blob, data)),
    });
    return { blob, type: "audio/ogg", sha256: createHash("sha256").update(data).digest("base64url") };
  }

  async getBlob(id: string): Promise<Buffer> {
    const r = await fetch(p.blobUrl(this.relay, this.room, id), { headers: { Authorization: `Bearer ${this.keys.token}` } });
    return p.open(this.keys, "h2p", this.room, id, Buffer.from(await r.arrayBuffer()));
  }
}

export interface World {
  /** Undefined when the tests run against a real relay. */
  relay: FakeRelay | undefined;
  url: string;
  phone: FakePhone;
  config: Config;
  dir: string;
  cleanup: () => Promise<void>;
}

export const REAL_RELAY = process.env.BLIP_TEST_RELAY;

/** A relay, a paired and connected phone, and a config directory. */
export async function world(): Promise<World> {
  const relay = REAL_RELAY ? undefined : await new FakeRelay().start();
  const url = REAL_RELAY ?? relay!.url;
  const room = p.newRoom();
  const keys = p.pairingKeys(p.newKey()); // any keys do: the pairing has tests of its own
  const phone = new FakePhone(url, room, keys);
  await phone.connect();
  const dir = mkdtempSync(join(tmpdir(), "blip-test-"));
  const config: Config = { v: 1, relay: url, room, keys, phone: phone.public, test: "seen" };
  saveConfig(config, dir);
  return {
    relay,
    url,
    phone,
    config,
    dir,
    cleanup: async () => {
      phone.close();
      await relay?.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const CLI = fileURLToPath(new URL("../dist/main.js", import.meta.url));

export function run(w: { dir: string }, args: string[], o: { stdin?: string; env?: Record<string, string> } = {}) {
  const child = spawn(process.execPath, [CLI, ...args], {
    // HOME points into the temp dir too: no test may touch the real one.
    env: { PATH: process.env.PATH, HOME: w.dir, BLIP_CONFIG_DIR: w.dir, CLAUDE_CONFIG_DIR: join(w.dir, "claude"), TMPDIR: w.dir, BLIP_NO_OPEN: "1", ...o.env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  child.stdin.end(o.stdin ?? "");
  const done = once(child, "close").then(([code]) => ({ code: code as number, stdout, stderr }));
  return { child, done };
}

export async function until(check: () => unknown, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
