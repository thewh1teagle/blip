import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { permissionDecision, permissionQuestion } from "../src/claude.ts";
import { saveConfig } from "../src/config.ts";
import * as p from "../src/protocol.ts";
import { type FakePhone, run, until, type World, world } from "./helpers.ts";

let w: World;
beforeEach(async () => void (w = await world()));
afterEach(() => w.cleanup());

const NO = '{"choice":"no","text":""}\n';
const reply = (a: object) => (w.phone.onAsk = (q) => w.phone.answer(q, a));

test("prints the answer as one JSON line, and the exit code separates yes, no and other", async () => {
  for (const [choice, code] of [["yes", 0], ["no", 1], ["other", 5]] as const) {
    reply({ choice, text: "t" });
    const r = await run(w, ["Deploy?", "--choices", "yes,no,other"]).done;
    assert.equal(r.stdout, `{"choice":"${choice}","text":"t"}\n`);
    assert.equal(r.code, code);
    assert.ok(!(r.stdout + r.stderr).includes(w.config.keys.h2p));
  }
});

test("timeout prints no and exits with 2", async () => {
  const r = await run(w, ["Deploy?", "--choices", "yes,no", "--timeout", "1"]).done;
  assert.deepEqual([r.stdout, r.code], [NO, 2]);
});

test("--confirm alone offers yes and no and wants the fingerprint key", async () => {
  reply({ choice: "yes" });
  const r = await run(w, ["Delete it?", "--confirm"]).done;
  assert.equal(r.code, 0);
  assert.deepEqual(w.phone.received[0].content.choices, ["yes", "no"]);
  assert.equal(w.phone.received[0].content.confirm, true);
});

test("errors never look like approval", async () => {
  const unpaired = { dir: join(w.dir, "none") };
  let r = await run(unpaired, ["Deploy?", "--choices", "yes,no"]).done;
  assert.deepEqual([r.stdout, r.code], [NO, 3]);
  r = await run(w, ["Deploy?", "--choices", "yes,,no"]).done;
  assert.deepEqual([r.stdout, r.code], ["", 64]);
  r = await run(w, ["Deploy?", "--unknown"]).done;
  assert.deepEqual([r.stdout, r.code], ["", 64]);
  // A phone that nobody has confirmed may be a stranger's.
  saveConfig({ ...w.config, test: "answered" }, w.dir);
  r = await run(w, ["Deploy?", "--choices", "yes,no"]).done;
  assert.deepEqual([r.stdout, r.code, w.phone.received.length], [NO, 3, 0]);
  assert.equal((await hook()).stdout, "");
  saveConfig({ ...w.config, keys: p.pairingKeys(p.newKey()) }, w.dir);
  r = await run(w, ["Deploy?", "--choices", "yes,no"]).done;
  assert.deepEqual([r.stdout, r.code], [NO, 3]);
});

test("SIGTERM prints no, exits with 130 and withdraws the question", async () => {
  const { child, done } = run(w, ["Deploy?", "--choices", "yes,no"]);
  await until(() => w.phone.received.length);
  child.kill("SIGTERM");
  const r = await done;
  assert.deepEqual([r.stdout, r.code], [NO, 130]);
  assert.equal(w.phone.received[1].content.kind, "cancel");
});

test("a message without a question exits once the relay has it", async () => {
  const r = await run(w, ["-", "--open", "session", "--urgent"], { stdin: "Done\n", env: { CLAUDE_CODE_REMOTE_SESSION_ID: "cse_abc" } }).done;
  assert.deepEqual([r.stdout, r.code], ["", 0]);
  await until(() => w.phone.received.length);
  const { text, open, urgent } = w.phone.received[0].content;
  assert.deepEqual({ text, open, urgent }, { text: "Done", open: "https://claude.ai/code/session_abc", urgent: true });
});

test("--open takes up to three links, with or without a label", async () => {
  const env = { CLAUDE_CODE_REMOTE_SESSION_ID: "cse_abc" };
  const session = "https://claude.ai/code/session_abc";
  const urls = ["https://a.example/x?y=1", "Listen=https://b.example/?a=b", "Session=session"];
  assert.equal((await run(w, ["Done", ...urls.flatMap((u) => ["--open", u])], { env }).done).code, 0);
  assert.equal((await run(w, ["Done", "--open", "Session=session"], { env: { CLAUDE_CODE_REMOTE_SESSION_ID: "" } }).done).code, 0);
  await until(() => w.phone.received.length === 2);
  const [first, second] = w.phone.received.map((q) => q.content);
  assert.deepEqual(first.links, [{ url: "https://a.example/x?y=1" }, { url: "https://b.example/?a=b", label: "Listen" }, { url: session, label: "Session" }]);
  assert.equal(first.open, "https://a.example/x?y=1");
  assert.deepEqual([second.links, second.open], [undefined, undefined]);

  assert.equal((await run(w, ["Done", "--open", "https://a.example/x|y?z=[1]&w=%20#a", "--open", "https://\u05d0.example/\u05d1"]).done).code, 0);
  await until(() => w.phone.received.length === 3);
  const strict = (w.phone.received[2].content.links as { url: string }[]).map((l) => l.url);
  assert.deepEqual(strict, ["https://a.example/x%7Cy?z=%5B1%5D&w=%20#a", "https://xn--4db.example/%D7%91"]);

  const label = "x".repeat(25);
  assert.equal((await run(w, ["Done", "--open", `${label}=https://a.example`]).done).code, 0);
  const bad = ["", "a.example", "=https://a.example", " =https://a.example", `${label}x=https://a.example`, "a\u202eb=https://a.example", "a\nb=https://a.example",
    "App=claude://chat", "App=javascript:alert(1)", "Session = session", "https://a.example/a b", "https://"];
  for (const value of bad) {
    const r = await run(w, ["Go?", "--choices", "yes,no", `--open=${value}`]).done;
    assert.deepEqual([value, r.stdout, r.code], [value, "", 64]);
  }
  assert.equal((await run(w, ["Done", ...Array(4).fill("--open=https://a.example")]).done).code, 64);
});

test("--sound says what happened, and an unknown one is wrong usage", async () => {
  assert.equal((await run(w, ["Broken", "--sound", "failed"]).done).code, 0);
  assert.equal((await run(w, ["Fine"]).done).code, 0);
  await until(() => w.phone.received.length === 2);
  assert.deepEqual(w.phone.received.map((q) => q.content.sound), ["failed", undefined]);
  for (const bad of ["loud", ""]) {
    const r = await run(w, ["Broken", `--sound=${bad}`]).done;
    assert.deepEqual([r.stdout, r.code], ["", 64]);
  }
  assert.equal(permissionQuestion(request)?.sound, "question");
});

test("separate processes do not steal each other's answers", async () => {
  const all: Parameters<FakePhone["onAsk"]>[0][] = [];
  w.phone.onAsk = (q) => {
    all.push(q);
    if (all.length === 5) for (const x of all.reverse()) w.phone.answer(x, { choice: "", text: x.content.text });
  };
  const results = await Promise.all([0, 1, 2, 3, 4].map((i) => run(w, [`q${i}`, "--reply"]).done));
  results.forEach((r, i) => assert.equal(JSON.parse(r.stdout).text, `q${i}`));
});

test("a voice reply is saved to a private file", async () => {
  w.phone.onAsk = async (q) => w.phone.answer(q, { choice: "other", audio: await w.phone.putBlob(Buffer.from("sound")) });
  const r = await run(w, ["Say it", "--reply"]).done;
  const { audio } = JSON.parse(r.stdout);
  assert.equal(readFileSync(audio, "utf8"), "sound");
  assert.equal(statSync(audio).mode & 0o777, 0o600);
});

// Claude Code hook

const request = {
  session_id: "abc",
  cwd: "/work/project",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "rm -rf node_modules", description: "Clean" },
};
const hook = (input: unknown = request, dir = w.dir) => run({ dir }, ["claude-hook"], { stdin: JSON.stringify(input) }).done;

test("hook: yes allows, no and a text deny", async () => {
  reply({ choice: "yes" });
  let r = await hook();
  assert.deepEqual(JSON.parse(r.stdout), { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  assert.match(w.phone.received[0].content.text, /rm -rf node_modules/);
  assert.equal(w.phone.received[0].content.confirm, true);
  reply({ choice: "no" });
  r = await hook();
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.decision.behavior, "deny");
  reply({ choice: "other", text: "use npm ci" });
  r = await hook();
  const { decision } = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(decision.behavior, "deny");
  assert.match(decision.message, /use npm ci/);
});

test("hook: anything unusual prints nothing, so Claude Code asks as usual", async () => {
  const silent = { code: 0, stdout: "" };
  const check = async (r: Promise<{ code: number; stdout: string }>) => {
    const { code, stdout } = await r;
    assert.deepEqual({ code, stdout }, silent);
  };
  await check(hook(request, join(w.dir, "none")));
  await check(run(w, ["claude-hook"], { stdin: "not json" }).done);
  await check(hook({ ...request, tool_name: "AskUserQuestion" }));
  await check(hook({ ...request, hook_event_name: "PreToolUse" }));
  await check(hook({ ...request, tool_input: { command: "x".repeat(30_000) } }));
  const waiting = run(w, ["claude-hook"], { stdin: JSON.stringify(request) });
  await until(() => w.phone.received.length);
  waiting.child.kill("SIGTERM"); // what a hook gets when Claude Code stops waiting
  await check(waiting.done);
  for (const status of ["timeout", "cancelled"] as const) assert.equal(permissionDecision({ status }), undefined);
  assert.equal(permissionDecision({ status: "failed", reason: "x" }), undefined);
});

test("hook: hidden characters in a command are shown", () => {
  const q = permissionQuestion({ ...request, tool_input: { command: "echo \u202Eevil\u200B\r" } });
  assert.match(q!.text, /echo \\u\{202e\}evil\\u\{200b\}\\u\{d\}/);
});

