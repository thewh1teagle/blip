import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { hookCommand, hookState, installHook, installSkill, sessionLink, SKILL, skillState, uninstallHook, uninstallSkill } from "../src/claude.ts";
import { run } from "./helpers.ts";

let root: string;
let dir: string; // of Claude Code
let config: string; // of blip
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "blip-test-"));
  dir = join(root, "claude");
  config = join(root, "blip");
  mkdirSync(dir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mine = { type: "command", command: "my-hook" };
const before = { model: "x", hooks: { Stop: [{ hooks: [mine] }], PermissionRequest: [{ matcher: "Bash", hooks: [mine] }] }, z: 1 };
const settings = () => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));

test("hook: keeps the settings, makes a backup, does not repeat itself and leaves no trace", () => {
  const real = join(root, "dotfiles.json");
  writeFileSync(real, JSON.stringify(before, null, 4), { mode: 0o640 });
  symlinkSync(real, join(dir, "settings.json"));

  const first = installHook("/opt/it's here/main.js", dir);
  const added = { type: "command", command: hookCommand("/opt/it's here/main.js"), timeout: 135 };
  assert.deepEqual(settings(), {
    ...before,
    hooks: { ...before.hooks, PermissionRequest: [...before.hooks.PermissionRequest, { matcher: "*", hooks: [added] }] },
  });
  assert.deepEqual(JSON.parse(readFileSync(String(first.backup), "utf8")), before);
  assert.ok(lstatSync(join(dir, "settings.json")).isSymbolicLink());
  assert.equal(statSync(real).mode & 0o777, 0o640);
  assert.match(readFileSync(real, "utf8"), /^    "model"/m);

  assert.equal(installHook("/opt/it's here/main.js", dir).backup, undefined);
  assert.equal(hookState("/new/main.js", dir), "outdated");
  installHook("/new/main.js", dir, new Date(0));
  assert.equal(hookState("/new/main.js", dir), "installed");
  assert.equal(settings().hooks.PermissionRequest.length, 2);

  assert.equal(uninstallHook(dir, new Date(1)).ok, true);
  assert.deepEqual(settings(), before);
  assert.equal(uninstallHook(dir).backup, undefined);
});

test("hook: a hook of the user in the same group stays", () => {
  installHook("/x/main.js", dir);
  const data = settings();
  data.hooks.PermissionRequest[0].hooks.push(mine);
  writeFileSync(join(dir, "settings.json"), JSON.stringify(data));
  uninstallHook(dir);
  assert.deepEqual(settings(), { hooks: { PermissionRequest: [{ matcher: "*", hooks: [mine] }] } });
});

test("hook: damaged or unexpected settings are left alone", () => {
  for (const text of ["{ // comment\n}", "[]", '{"hooks":[]}', '{"hooks":{"PermissionRequest":{}}}', '{"hooks":{"PermissionRequest":[1]}}']) {
    writeFileSync(join(dir, "settings.json"), text);
    assert.equal(installHook("/x/main.js", dir).ok, false);
    assert.equal(uninstallHook(dir).ok, false);
    assert.equal(readFileSync(join(dir, "settings.json"), "utf8"), text);
    assert.deepEqual(readdirSync(dir), ["settings.json"]);
  }
});

test("hook: the command asks for the person's agreement first", async () => {
  const w = { dir: root };
  const r = await run(w, ["hook", "install", "--json"]).done;
  assert.equal(r.code, 6);
  const { status, next } = JSON.parse(r.stdout);
  assert.equal(status, "confirmation_needed");
  assert.equal(next.ask_first, true);
  assert.deepEqual(readdirSync(dir), []);

  assert.equal((await run(w, ["hook", "install", "--yes", "--json"]).done).code, 0);
  assert.match(settings().hooks.PermissionRequest[0].hooks[0].command, /main\.js' claude-hook$/);
  assert.ok(!existsSync(join(dir, "skills")), "one step does not install the other");
  assert.equal((await run(w, ["hook", "uninstall", "--json"]).done).code, 0);
  assert.deepEqual(settings(), {});
});

test("skill: installs, updates its own files, and removes only them", () => {
  const folder = join(dir, "skills", "blip");
  assert.equal(installSkill(dir, config).ok, true);
  assert.deepEqual(readdirSync(folder).sort(), Object.keys(SKILL).sort());
  assert.match(readFileSync(join(folder, "SKILL.md"), "utf8"), /^---\nname: blip\ndescription: .+\n---\n/);
  assert.equal(installSkill(dir, config).message, "the skill was already installed");
  assert.equal(uninstallSkill(dir, config).ok, true);
  assert.ok(!existsSync(folder));
  assert.equal(uninstallSkill(dir, config).ok, true);

  installSkill(dir, config);
  writeFileSync(join(folder, "SKILL.md"), "changed by the user");
  writeFileSync(join(folder, "notes.md"), "mine");
  assert.equal(skillState(dir, config), "changed");
  assert.equal(installSkill(dir, config).ok, false);
  assert.equal(uninstallSkill(dir, config).ok, false);
  assert.deepEqual(readdirSync(folder).sort(), ["SKILL.md", "notes.md"]);
  assert.equal(readFileSync(join(folder, "SKILL.md"), "utf8"), "changed by the user");
});

test("finds the session link in the file of the desktop app, only for its own session", () => {
  const dir = mkdtempSync(join(tmpdir(), "blip-session-"));
  try {
    mkdirSync(join(dir, "sessions"));
    writeFileSync(join(dir, "sessions", "42.json"), JSON.stringify({ sessionId: "own", bridgeSessionId: "session_abc" }));
    const env = { CLAUDE_CONFIG_DIR: dir, CLAUDE_PID: "42", CLAUDE_CODE_SESSION_ID: "own" };
    assert.equal(sessionLink(env), "https://claude.ai/code/session_abc");
    assert.equal(sessionLink({ ...env, CLAUDE_CODE_SESSION_ID: "another" }), undefined);
    assert.equal(sessionLink({ ...env, CLAUDE_PID: "../42" }), undefined);
    assert.equal(sessionLink({ ...env, CLAUDE_PID: "43" }), undefined);
    assert.equal(sessionLink({}), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
