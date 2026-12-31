import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ask, notify } from "../src/ask.ts";
import * as p from "../src/protocol.ts";
import { FakePhone, REAL_RELAY, until, type World, world } from "./helpers.ts";

let w: World;
beforeEach(async () => void (w = await world()));
afterEach(() => w.cleanup());

const fakeOnly = { skip: REAL_RELAY ? "needs the fake relay" : false };
const yesNo = { text: "Deploy?", choices: ["yes", "no"] };
/** Long enough for a wrong answer to be handled, short enough to wait for. */
const SHORT = { timeoutMs: REAL_RELAY ? 1500 : 500 };
const LONG = { timeoutMs: 10_000 };

test("an answer comes back", async () => {
  w.phone.onAsk = (q) => w.phone.answer(q, { choice: "yes", text: "go" });
  assert.deepEqual(await ask(w.config, yesNo, LONG), { status: "answered", choice: "yes", text: "go", audio: undefined });
  assert.equal(w.phone.received[0].content.text, "Deploy?");
});

test("no answer in time is a timeout", async () => {
  assert.deepEqual(await ask(w.config, yesNo, SHORT), { status: "timeout" });
});

{
  const stranger = new FakePhone("", "", p.pairingKeys(p.newKey()));
  const cases: Record<string, (q: Parameters<FakePhone["onAsk"]>[0]) => void> = {
    "signed by another key": (q) => w.phone.answer(q, { choice: "yes" }, stranger.normal.privateKey),
    "signed with the fingerprint key for a normal question": (q) => w.phone.answer(q, { choice: "yes" }, w.phone.confirm.privateKey),
    "changed after signing": (q) => {
      const a = w.phone.makeAnswer(q, { choice: "no" });
      w.phone.send({ ...a, signed: a.signed.replace('"no"', '"yes"') });
    },
    "without a signature": (q) => w.phone.send({ ...w.phone.makeAnswer(q, { choice: "yes" }), sig: undefined }),
    "with the hash of another text": (q) => w.phone.answer({ ...q, plain: Buffer.from("other") }, { choice: "yes" }),
    "with a choice that was not offered": (q) => w.phone.answer(q, { choice: "always" }),
    "with a list but no multi": (q) => w.phone.answer(q, { choice: ["yes"] }),
    "that is empty": (q) => w.phone.answer(q, { choice: "" }),
    "that does not open": () => w.phone.sendRaw(p.newKey()),
    "that is not a JSON object": () => w.phone.send([]),
  };
  for (const [name, onAsk] of Object.entries(cases)) {
    test(`ignored: an answer ${name}`, async () => {
      w.phone.onAsk = onAsk;
      assert.deepEqual(await ask(w.config, yesNo, SHORT), { status: "timeout" });
    });
  }
}

test("a bad answer does not block the real one", async () => {
  const log: string[] = [];
  w.phone.onAsk = (q) => {
    w.phone.answer(q, { choice: "yes" }, w.phone.confirm.privateKey);
    w.phone.answer(q, { choice: "no" });
  };
  const r = await ask(w.config, yesNo, { ...LONG, log: (l) => log.push(l) });
  assert.equal(r.status === "answered" && r.choice, "no");
  assert.ok(log.some((l) => l.includes("bad signature")));
});

test("a replayed answer does not answer the next question", async () => {
  let first: object | undefined;
  w.phone.onAsk = (q) => w.phone.send((first = w.phone.makeAnswer(q, { choice: "yes" })));
  assert.equal((await ask(w.config, yesNo, LONG)).status, "answered");
  // The same text again, and the old signed answer in a new envelope.
  w.phone.onAsk = () => w.phone.send(first!);
  assert.deepEqual(await ask(w.config, yesNo, SHORT), { status: "timeout" });
});

test("only the first of two answers counts", async () => {
  w.phone.onAsk = (q) => {
    w.phone.answer(q, { choice: "no" });
    w.phone.answer(q, { choice: "yes" });
  };
  const r = await ask(w.config, yesNo, LONG);
  assert.equal(r.status === "answered" && r.choice, "no");
});

test("--confirm accepts only the fingerprint key", async () => {
  const q = { ...yesNo, confirm: true };
  w.phone.onAsk = (r) => w.phone.answer(r, { choice: "yes" }, w.phone.normal.privateKey);
  assert.deepEqual(await ask(w.config, q, SHORT), { status: "timeout" });
  w.phone.onAsk = (r) => w.phone.answer(r, { choice: "yes" }, w.phone.confirm.privateKey);
  assert.equal((await ask(w.config, q, LONG)).status, "answered");
});

test("an answer that arrives after the deadline is not accepted", async () => {
  const asking = ask(w.config, yesNo, SHORT);
  await until(() => w.phone.received.length);
  assert.deepEqual(await asking, { status: "timeout" });
  w.phone.answer(w.phone.received[0], { choice: "yes" });
  w.phone.onAsk = () => {};
  assert.deepEqual(await ask(w.config, yesNo, SHORT), { status: "timeout" });
});

test("the connection drops while waiting", fakeOnly, async () => {
  const asking = ask(w.config, yesNo, LONG);
  await until(() => w.phone.received.length);
  w.relay!.refuse = true;
  w.relay!.dropHosts();
  w.phone.answer(w.phone.received[0], { choice: "yes" }); // stored until the host is back
  await new Promise((r) => setTimeout(r, 500));
  w.relay!.refuse = false;
  assert.equal((await asking).status, "answered");
  assert.ok(w.relay!.hostConnections >= 2);
});

test('without "ok" the same frame is sent again and the phone sees it once', fakeOnly, async () => {
  w.relay!.dropBeforeOk = 2;
  const asking = ask(w.config, yesNo, LONG);
  await until(() => w.relay!.fromHost.length === 3);
  w.phone.answer(w.phone.received[0], { choice: "yes" });
  assert.equal((await asking).status, "answered");
  const sent = w.relay!.fromHost.filter((f) => f.t === "msg");
  assert.equal(new Set(sent.map((f) => JSON.stringify(f))).size, 1);
  assert.equal(w.phone.received.length, 1);
});

test("the relay is down at first", fakeOnly, async () => {
  w.relay!.refuse = true;
  w.phone.onAsk = (q) => w.phone.answer(q, { choice: "yes" });
  setTimeout(() => (w.relay!.refuse = false), 400);
  assert.equal((await ask(w.config, yesNo, LONG)).status, "answered");
});

test("twenty questions at once each get their own answer", async () => {
  const waiting: Parameters<FakePhone["onAsk"]>[0][] = [];
  w.phone.onAsk = (q) => {
    waiting.push(q);
    if (waiting.length === 20) for (const x of waiting.reverse()) w.phone.answer(x, { choice: "other", text: `re ${x.content.text}` });
  };
  const all = await Promise.all(
    Array.from({ length: 20 }, (_, i) => ask(w.config, { text: `q${i}`, choices: ["other"] }, LONG)),
  );
  all.forEach((r, i) => assert.equal(r.status === "answered" && r.text, `re q${i}`));
});

test("a host acks its own answers and leaves the others alone", fakeOnly, async () => {
  const a = ask(w.config, yesNo, LONG);
  await until(() => w.phone.received.length === 1);
  const foreign = w.phone.answer({ ...w.phone.received[0], id: p.newId() }, { choice: "yes" });
  const mine = w.phone.answer(w.phone.received[0], { choice: "yes" });
  await a;
  await until(() => w.relay!.fromHost.some((f) => f.t === "ack" && f.id === mine));
  assert.ok(!w.relay!.fromHost.some((f) => f.t === "ack" && f.id === foreign));
});

test("multi and free replies", async () => {
  w.phone.onAsk = (q) => w.phone.answer(q, { choice: ["a", "c"] });
  let r = await ask(w.config, { text: "Which?", choices: ["a", "b", "c"], multi: true }, LONG);
  assert.deepEqual(r.status === "answered" && r.choice, ["a", "c"]);
  w.phone.onAsk = (q) => w.phone.answer(q, { choice: "", text: "שלום" });
  r = await ask(w.config, { text: "Name?", reply: true }, LONG);
  assert.equal(r.status === "answered" && r.text, "שלום");
  // Next to buttons, a reply without a button must not look like one of them.
  r = await ask(w.config, { ...yesNo, reply: true }, LONG);
  assert.equal(r.status === "answered" && r.choice, "other");
});

test("a voice reply is checked against its signed hash", async () => {
  const voice = Buffer.from("some sound");
  const q = { text: "Say it", reply: true };
  w.phone.onAsk = async (r) => w.phone.answer(r, { choice: "other", audio: await w.phone.putBlob(voice) });
  const good = await ask(w.config, q, LONG);
  assert.deepEqual(good.status === "answered" && good.audio, { data: voice, type: "audio/ogg" });
  w.phone.onAsk = async (r) => w.phone.answer(r, { choice: "other", audio: { ...(await w.phone.putBlob(voice)), sha256: "x" } });
  assert.equal((await ask(w.config, q, LONG)).status, "failed");
});

test("files are encrypted, uploaded and readable on the phone", async () => {
  const image = join(w.dir, "a.png");
  writeFileSync(image, "pixels");
  assert.equal((await notify(w.config, { text: "Look", images: [image] }, LONG)).status, "accepted");
  await until(() => w.phone.received.length);
  const { content, plain } = w.phone.received[0];
  assert.equal(content.images[0].type, "image/png");
  assert.equal((await w.phone.getBlob(content.images[0].blob)).toString(), "pixels");
  assert.ok(!plain.includes("a.png"));
  if (w.relay) assert.ok(![...w.relay.rooms.values()][0].blobs.get(content.images[0].blob)!.includes("pixels"));
});

test("cancelling tells the phone", async () => {
  const stop = new AbortController();
  const asking = ask(w.config, yesNo, { ...LONG, signal: stop.signal });
  await until(() => w.phone.received.length);
  stop.abort();
  assert.deepEqual(await asking, { status: "cancelled" });
  await until(() => w.phone.received.length === 2);
  assert.deepEqual(w.phone.received[1].content, { kind: "cancel", req: w.phone.received[0].id });
});

test("notify says when the relay did not confirm", fakeOnly, async () => {
  w.relay!.neverOk = true;
  assert.equal((await notify(w.config, { text: "x" }, { ...LONG, acceptMs: 300 })).status, "unknown");
  w.relay!.refuse = true;
  assert.equal((await notify(w.config, { text: "x" }, { ...LONG, acceptMs: 300 })).status, "failed");
});

test("a rejected token fails at once", async () => {
  const r = await ask({ ...w.config, keys: p.pairingKeys(p.newKey()) }, yesNo, LONG);
  assert.equal(r.status, "failed");
  assert.match(r.status === "failed" ? r.reason : "", /blip pair --replace/);
});
