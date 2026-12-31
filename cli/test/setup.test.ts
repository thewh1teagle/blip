import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { inflateSync } from "node:zlib";
import jsQR from "jsqr";
import { ask } from "../src/ask.ts";
import { loadConfig, saveConfig, saveRelay, writePrivate } from "../src/config.ts";
import { guide } from "../src/guided.ts";
import * as pairing from "../src/pairing.ts";
import * as p from "../src/protocol.ts";
import { pngQr, terminalQr } from "../src/qr.ts";
import { doctorStep, nodeProblem, pairWait, setupReport } from "../src/steps.ts";
import { FakePhone, REAL_RELAY, run, until, type World, world } from "./helpers.ts";

let w: World;
let dir: string; // the config directory of a new user
let phone: FakePhone | undefined;
beforeEach(async () => {
  w = await world();
  dir = join(w.dir, "new");
  phone = undefined;
});
afterEach(async () => {
  phone?.close();
  await w.cleanup();
});

const fakeOnly = { skip: REAL_RELAY ? "needs the fake relay" : false };

function decode(size: number, isDark: (x: number, y: number) => boolean): string | undefined {
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (isDark(x, y)) rgba.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
  return jsQR.default(rgba, size, size)?.data;
}

/** Reads our own PNG: one IDAT, 8 bit gray, no filter. */
function scanPng(png: Buffer): string {
  const size = png.readUInt32BE(16);
  const at = png.indexOf("IDAT");
  const rows = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  return decode(size, (x, y) => rows[y * (size + 1) + 1 + x] === 0)!;
}

const blip = async (...args: string[]) => {
  const r = await run({ dir }, [...args, "--json"], { env: { TMPDIR: w.dir } }).done;
  assert.equal(r.stdout.split("\n").length, 2, r.stdout + r.stderr);
  return { ...JSON.parse(r.stdout), code: r.code, all: r.stdout + r.stderr };
};
const secrets = () => JSON.parse(readFileSync(join(dir, "pairing.json"), "utf8")) as pairing.Pairing;
const folders = () => readdirSync(w.dir).filter((f) => f.startsWith("blip-pair-"));
const answerYes = () => (phone!.onAsk = (q) => phone!.answer(q, { choice: "yes" }));

test("an agent can do the whole setup with the commands from the JSON", async () => {
  let r = await blip("setup");
  assert.deepEqual([r.status, r.next.step, r.next.who, r.optional], ["incomplete", "relay", "person", []]);

  r = await blip("relay", "--relay", w.url);
  assert.deepEqual([r.code, r.status, r.next.command], [0, "ready", "blip pair --json"]);

  r = await blip("pair");
  assert.deepEqual([r.code, r.status, r.next.who], [0, "waiting", "person"]);
  const state = secrets();
  for (const secret of [state.key, state.ecdhPrivate, "/p#"]) assert.ok(!r.all.includes(secret));
  assert.equal(statSync(r.qr).mode & 0o777, 0o600);
  assert.equal(statSync(join(r.qr, "..")).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "pairing.json")).mode & 0o777, 0o600);
  assert.equal((await blip("pair")).qr, r.qr, "running it again shows the same code");

  // Nobody is connected as host while the phone scans.
  const picture = r.qr;
  phone = await FakePhone.scan(scanPng(readFileSync(picture)));
  answerYes();
  r = await blip("pair", "--wait", "--timeout", "10");
  assert.deepEqual([r.code, r.status, r.phone, r.next.command], [0, "paired", "Test phone", "blip test --json"]);
  assert.ok(!existsSync(picture));
  assert.deepEqual(folders(), []);
  assert.ok(!existsSync(join(dir, "pairing.json")));
  const saved = readFileSync(join(dir, "config.json"), "utf8");
  for (const secret of [state.key, state.ecdhPrivate]) assert.ok(!saved.includes(secret));

  // An answer alone is not enough: it could come from somebody else's phone.
  assert.equal((await blip("test", "--seen")).status, "not_answered");
  r = await blip("test", "--timeout", "10");
  assert.deepEqual([r.code, r.status, r.phone], [0, "answered", "Test phone"]);
  assert.deepEqual([r.next.ask_first, r.next.command, r.next.if_no], [true, "blip test --seen --json", "blip pair --replace --json"]);
  assert.equal((await blip("setup")).status, "incomplete");
  assert.equal((await run({ dir }, ["Deploy?", "--choices", "yes,no"]).done).code, 3);

  r = await blip("test", "--seen");
  assert.deepEqual([r.code, r.status, r.next], [0, "complete", null]);
  r = await blip("setup");
  assert.equal(r.status, "complete");
  assert.deepEqual(
    r.optional.map((o: { step: string; ask_first: boolean }) => [o.step, o.ask_first]),
    [["skill", true], ["hook", true]],
  );
  assert.equal((await run({ dir }, ["Deploy?", "--choices", "yes,no"]).done).code, 0);
  assert.equal((await blip("pair")).status, "paired", "pairing again needs --replace");
  assert.equal((await blip("doctor")).status, "healthy");
});

test("pair --wait: timeout and interruption delete the code", async () => {
  await blip("relay", w.url);
  await blip("pair");
  let r = await blip("pair", "--wait", "--timeout", "0.5");
  assert.deepEqual([r.code, r.status, r.next.command], [2, "timeout", "blip pair --json"]);
  assert.deepEqual([folders(), existsSync(join(dir, "pairing.json"))], [[], false]);

  await blip("pair");
  const waiting = run({ dir }, ["pair", "--wait", "--json"], { env: { TMPDIR: w.dir } });
  await new Promise((done) => setTimeout(done, 500));
  waiting.child.kill("SIGTERM");
  const stopped = await waiting.done;
  assert.deepEqual([stopped.code, JSON.parse(stopped.stdout).status], [130, "interrupted"]);
  assert.deepEqual([folders(), existsSync(join(dir, "pairing.json"))], [[], false]);
  r = await blip("pair", "--wait");
  assert.deepEqual([r.code, r.status], [3, "not_started"]);
});

test("a code that nobody waits for deletes itself", async () => {
  await blip("relay", w.url);
  await blip("pair", "--timeout", "2");
  assert.equal(folders().length, 1);
  await until(() => !folders().length && !existsSync(join(dir, "pairing.json")));
});

test("relay: missing, unreachable and wrong", async () => {
  assert.deepEqual([(await blip("relay")).status, (await blip("pair")).status], ["missing", "no_relay"]);
  const r = await blip("relay", "--relay", "http://127.0.0.1:9");
  assert.deepEqual([r.code, r.status], [3, "unreachable"]);
  assert.equal((await blip("setup")).next.step, "relay", "a relay that does not answer is not saved");
  assert.equal((await blip("relay", "--relay", "http://relay.example.com")).code, 3);
  assert.equal((await blip("relay", "--nope")).code, 64);
});

// Cut off in the middle

async function scanned(): Promise<pairing.Pairing> {
  const state = await pairing.start(dir, w.url, { validMs: 60_000, picture: false });
  phone = await FakePhone.scan(pairing.linkOf(state));
  return state;
}

/** The pairing is finished: both sides talk with the session keys, and the pairing secrets are gone. */
async function assertPaired(state: pairing.Pairing) {
  await until(() => phone!.moved);
  assert.ok(!existsSync(join(dir, "pairing.json")));
  const config = loadConfig(dir);
  assert.deepEqual(config.phone, phone!.public);
  assert.notEqual(config.keys.token, p.pairingKeys(state.key).token);
  answerYes();
  assert.equal((await ask(config, { text: "x", choices: ["yes"] }, { timeoutMs: 5000 })).status, "answered");
}

for (const point of ["ack", "before rekey", "after rekey"] as const) {
  test(`pairing survives a connection that is lost at: ${point}`, fakeOnly, async () => {
    const state = await scanned();
    w.relay!.cutAt = point;
    const r = await pairWait({ dir, timeoutMs: 10_000 });
    assert.equal(r.status, "paired", r.message);
    assert.equal(w.relay!.cutAt, undefined, "the connection was cut");
    await assertPaired(state);
  });
}

test("pairing resumes when blip stopped before the relay confirmed", fakeOnly, async () => {
  const state = await scanned();
  w.relay!.cutAt = "before rekey";
  const stop = new AbortController();
  const waiting = pairWait({ dir, timeoutMs: 10_000, signal: stop.signal });
  await until(() => w.relay!.cutAt === undefined);
  w.relay!.refuse = true;
  stop.abort();
  const r = await waiting;
  assert.deepEqual([r.status, r.next?.who], ["interrupted", "agent"]);
  assert.equal(secrets().key, state.key, "the key is kept until the relay confirms");
  assert.ok(secrets().found);
  assert.ok(!existsSync(join(dir, "config.json")));
  w.relay!.refuse = false;
  assert.equal((await pairWait({ dir, timeoutMs: 10_000 })).status, "paired");
  await assertPaired(state);
});

test("pairing resumes after a crash between the new token and saving the config", async () => {
  const state = await scanned();
  assert.equal((await pairWait({ dir, timeoutMs: 10_000 })).status, "paired");
  // Put the disk back to the moment before the last step. The relay knows only the session token now.
  const { phone: pinned, keys } = loadConfig(dir);
  rmSync(join(dir, "config.json"));
  writePrivate(dir, "pairing.json", { ...state, found: { messageId: p.newId(), phone: pinned, keys } });
  assert.equal(setupReport("/x/main.js", dir).next?.who, "agent");
  assert.equal((await pairWait({ dir, timeoutMs: 10_000 })).status, "paired");
  await assertPaired(state);
});

test("a pairing that the relay no longer knows can be replaced", fakeOnly, async () => {
  const state = await scanned();
  writePrivate(dir, "pairing.json", { ...state, found: { messageId: p.newId(), phone: phone!.public, keys: p.pairingKeys(p.newKey()) } });
  w.relay!.loseTokens();
  const r = await pairWait({ dir, timeoutMs: 5000 });
  assert.equal(r.status, "failed");
  assert.match(r.message, /--replace/);
  const fresh = await pairing.start(dir, w.url, { validMs: 60_000, picture: false, replace: true });
  assert.notEqual(fresh.room, state.room);
  assert.equal(fresh.found, undefined);
});

test("unusable phone keys are ignored", async () => {
  const state = await pairing.start(dir, w.url, { validMs: 60_000, picture: false });
  phone = await FakePhone.scan(pairing.linkOf(state), { confirmKey: "AAAA" });
  phone.onDelivered = () => {};
  phone.send({ kind: "paired", ecdh: p.newKey(), ...phone.public });
  phone.send({ kind: "paired", ecdh: p.newEcdh().ecdh, ...phone.public, confirmKey: phone.public.key });
  assert.equal((await pairWait({ dir, timeoutMs: 800 })).status, "timeout");
  assert.ok(!existsSync(join(dir, "config.json")));
});

test("the old phone keeps working until a new one is paired", async () => {
  const before = readFileSync(join(w.dir, "config.json"), "utf8");
  await pairing.start(w.dir, w.url, { validMs: 60_000, picture: false, replace: true });
  assert.equal((await pairWait({ dir: w.dir, timeoutMs: 300 })).status, "timeout");
  assert.equal(readFileSync(join(w.dir, "config.json"), "utf8"), before);
});

// For people

async function guided(answers: string[]) {
  const lines: string[] = [];
  const prompts: string[] = [];
  process.env.CLAUDE_CONFIG_DIR = join(w.dir, "claude");
  process.env.BLIP_CONFIG_DIR = dir;
  try {
    const code = await guide(
      { print: (l) => void lines.push(l), prompt: async (q) => (prompts.push(q), answers.shift() ?? "") },
      {
        script: "/x/main.js",
        testMs: 5000,
        drawQr: (link) =>
          void FakePhone.scan(link).then((scanning) => {
            phone = scanning;
            answerYes();
          }),
      },
    );
    return { code, lines, prompts };
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.BLIP_CONFIG_DIR;
  }
}

test("the guided setup does the same steps", async () => {
  const r = await guided(["http://not.a.relay", w.url, "y", "n", "y"]);
  assert.equal(r.code, 0, r.lines.join("\n"));
  assert.equal(loadConfig(dir).test, "seen");
  assert.ok(!existsSync(join(w.dir, "claude", "skills")));
  assert.ok(existsSync(join(w.dir, "claude", "settings.json")));
});

test("the guided setup stops if it was somebody else's phone", async () => {
  const r = await guided([w.url, "n"]);
  assert.equal(r.code, 3);
  assert.equal(loadConfig(dir).test, "answered");
  assert.equal(r.prompts.length, 2);
  assert.ok(!existsSync(join(w.dir, "claude")));
});

test("the picture and the terminal show the link", () => {
  const link = p.pairingLink({ relay: "https://relay.example", room: p.newRoom(), key: p.newKey(), ...p.newEcdh(), name: "laptop" });
  assert.equal(scanPng(pngQr(link)), link);
  const rows = terminalQr(link)
    .split("\n")
    .map((l) => [...l.replace(/\x1b\[[\d;]*m/g, "")]);
  const scale = 4;
  const seen = decode(rows[0].length * scale, (x, y) => {
    const row = Math.floor(y / scale);
    const c = rows[row >> 1][Math.floor(x / scale)];
    return c === "█" || c === (row % 2 ? "▄" : "▀");
  });
  assert.equal(seen, link);
});

test("doctor: healthy, offline, rejected, unreachable, damaged and unpaired", async () => {
  const bad = async (where = w.dir) => {
    const { checks } = await doctorStep(where, 2000);
    return (checks as { name: string; ok: boolean; fix?: string }[]).filter((c) => !c.ok);
  };
  assert.deepEqual(await bad(), []);
  w.phone.close();
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual((await bad()).map((c) => c.name), ["phone"]);
  assert.match((await bad(join(w.dir, "none")))[0].fix!, /blip setup/);
  saveConfig({ ...w.config, keys: p.pairingKeys(p.newKey()) }, w.dir);
  assert.match((await bad())[0].fix!, /--replace/);
  saveConfig({ ...w.config, relay: "http://127.0.0.1:9" }, w.dir);
  assert.deepEqual((await bad()).map((c) => c.name), ["relay"]);
  writeFileSync(join(w.dir, "config.json"), `{"key":"${w.config.keys.h2p}"`);
  assert.ok(!JSON.stringify(await doctorStep(w.dir)).includes(w.config.keys.h2p));
});

test("only the deploy needs a newer Node", () => {
  for (const v of ["22.18.0", "20.19.0"]) assert.match(nodeProblem(v)!, /relay deploy needs Node 22\.19/);
  for (const v of ["22.19.0", "24.0.0"]) assert.equal(nodeProblem(v), undefined);
});

test("files with keys are private", () => {
  saveRelay(w.url, w.dir);
  assert.equal(statSync(join(w.dir, "config.json")).mode & 0o777, 0o600);
  assert.equal(statSync(w.dir).mode & 0o777, 0o700);
  assert.deepEqual(loadConfig(w.dir), w.config);
});
