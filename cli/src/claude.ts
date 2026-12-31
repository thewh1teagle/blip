// Everything about Claude Code: the permission hook, the skill, and installing both.
// Formats: https://code.claude.com/docs/en/hooks#permissionrequest and https://code.claude.com/docs/en/skills
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ask, type AskResult, type Question } from "./ask.ts";
import { type Config, configDir, readPrivate, SetupError, writeAtomic, writePrivate } from "./config.ts";
import type { Report } from "./steps.ts";

const HOOK_WAIT_S = 120;
const HOOK_ACCEPT_MS = 10_000;
const MAX_HOOK_TEXT = 20_000;

export const claudeDir = (env = process.env): string => env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

/** The claude.ai page of the Claude Code session that runs us, if it has one. */
export function sessionLink(env = process.env): string | undefined {
  const id = (env.CLAUDE_CODE_REMOTE_SESSION_ID || env.CLAUDE_CODE_BRIDGE_SESSION_ID || bridgeSession(env))?.replace(/^cse_/, "session_");
  return id && /^[A-Za-z0-9_-]+$/.test(id) ? `https://claude.ai/code/${id}` : undefined;
}

/** The desktop app sets neither variable. Claude Code notes the id in an undocumented file, so anything unexpected there means no link. */
function bridgeSession(env: NodeJS.ProcessEnv): string | undefined {
  if (!env.CLAUDE_CODE_SESSION_ID || !/^\d+$/.test(env.CLAUDE_PID ?? "")) return undefined;
  try {
    const s = JSON.parse(readFileSync(join(claudeDir(env), "sessions", `${env.CLAUDE_PID}.json`), "utf8"));
    return s.sessionId === env.CLAUDE_CODE_SESSION_ID && typeof s.bridgeSessionId === "string" ? s.bridgeSessionId : undefined;
  } catch {
    return undefined;
  }
}

/** Shows invisible and direction-changing characters, so that the phone cannot display a command other than the real one. */
const reveal = (text: string): string =>
  text.replace(/[^\P{C}\n\t]|[\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** The question for a permission request, or undefined if it has to be answered at the computer. */
export function permissionQuestion(input: Record<string, unknown>, env = process.env): Question | undefined {
  const { hook_event_name: event, tool_name: tool, tool_input: args, cwd } = input;
  if (event !== "PermissionRequest" || typeof tool !== "string" || typeof args !== "object" || args === null) return undefined;
  // These two are questions of their own, and allowing them needs more than a yes.
  if (tool === "AskUserQuestion" || tool === "ExitPlanMode") return undefined;

  const { command, ...rest } = args as Record<string, unknown>;
  const parts = [`Allow ${tool}?`];
  if (typeof cwd === "string") parts.push(`in ${cwd}`);
  if (typeof command === "string") parts.push(command);
  else if (command !== undefined) Object.assign(rest, { command });
  if (Object.keys(rest).length) parts.push(JSON.stringify(rest, null, 2));
  const session = sessionLink(env);
  const text = reveal(parts.join("\n\n"));
  if (text.length > MAX_HOOK_TEXT) return undefined; // nobody reads that on a phone
  return {
    text,
    choices: ["yes", "no", "other"],
    confirm: true,
    urgent: true,
    sound: "question",
    links: session ? [{ url: session }] : undefined,
    sender: typeof cwd === "string" ? basename(cwd) : "Claude Code",
  };
}

/** What the hook prints. Undefined: print nothing, and Claude Code shows its normal prompt. */
export function permissionDecision(result: AskResult): object | undefined {
  if (result.status !== "answered") return undefined;
  const decision = (d: object) => ({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: d } });
  if (result.choice === "yes" && !result.text && !result.audio) return decision({ behavior: "allow" });
  // A voice reply cannot be passed on as text, so the user has to say it at the computer.
  if (result.audio) return undefined;
  const said = result.text ? `The user answered from their phone: ${result.text}` : "The user said no from their phone.";
  return decision({ behavior: "deny", message: said });
}

export async function runHook(stdin: string, load: () => Config, signal: AbortSignal): Promise<string> {
  try {
    const question = permissionQuestion(JSON.parse(stdin));
    if (!question) return "";
    const result = await ask(load(), question, { timeoutMs: HOOK_WAIT_S * 1000, acceptMs: HOOK_ACCEPT_MS, signal });
    const decision = permissionDecision(result);
    return decision ? JSON.stringify(decision) + "\n" : "";
  } catch {
    return "";
  }
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Absolute paths, because hooks may run without the user's PATH. */
export const hookCommand = (script: string): string => `${quote(process.execPath)} ${quote(script)} claude-hook`;

const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

interface Settings {
  file: string;
  old: string | undefined;
  data: Record<string, any>;
  groups: Record<string, any>[];
}

/** Reads settings.json. Throws if it is not what we expect, so that we never write over it. */
function readSettings(dir: string): Settings {
  const path = join(dir, "settings.json");
  const file = existsSync(path) ? realpathSync(path) : path; // people link this file to their dotfiles
  const old = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  let data: unknown = {};
  if (old?.trim()) {
    try {
      data = JSON.parse(old);
    } catch {
      throw new SetupError(`${file} is not valid JSON, so it was left alone`);
    }
  }
  const hooks = isObject(data) ? (data.hooks ?? {}) : undefined;
  const groups = isObject(hooks) ? (hooks.PermissionRequest ?? []) : undefined;
  if (!isObject(data) || !Array.isArray(groups) || !groups.every(isObject)) {
    throw new SetupError(`${file} has an unexpected structure, so it was left alone`);
  }
  return { file, old, data, groups };
}

/** Writes settings.json and returns the path of the backup, if there was a file. */
function writeSettings({ file, old, data }: Settings, now: Date): string | undefined {
  let backup: string | undefined;
  let mode = 0o600;
  if (old !== undefined) {
    mode = statSync(file).mode & 0o777;
    backup = `${file}.blip-backup-${now.toISOString().replace(/[:.]/g, "-")}`;
    writeFileSync(backup, old, { mode, flag: "wx" });
  }
  mkdirSync(dirname(file), { recursive: true });
  const indent = /^([ \t]+)"/m.exec(old ?? "")?.[1] ?? 2;
  writeAtomic(file, JSON.stringify(data, null, indent) + "\n", mode);
  return backup;
}

const isOurs = (hook: unknown) => isObject(hook) && typeof hook.command === "string" && hook.command.endsWith("' claude-hook");
const ourHook = (groups: Settings["groups"]) => groups.flatMap((g) => (Array.isArray(g.hooks) ? g.hooks : [])).find(isOurs);

export type State = "installed" | "outdated" | "changed" | "missing" | "unreadable";

export function hookState(script: string, dir = claudeDir()): State {
  try {
    const ours = ourHook(readSettings(dir).groups);
    return !ours ? "missing" : ours.command === hookCommand(script) ? "installed" : "outdated";
  } catch {
    return "unreadable";
  }
}

const failed = (file: string, message: string, more: object = {}): Report => ({ ok: false, status: "failed", message, file, ...more, exit: 3 });
const done = (status: string, file: string, message: string, more: object = {}): Report => ({ ok: true, status, message, file, ...more, exit: 0 });

/** Adds the hook to settings.json, or updates it. */
export function installHook(script: string, dir = claudeDir(), now = new Date()): Report {
  const path = join(dir, "settings.json");
  // npx deletes its copy at some point, and the hook would point to nothing.
  if (script.includes("/_npx/")) return failed(path, "install blip first (npm install -g), then install the hook");
  try {
    const settings = readSettings(dir);
    const { file, data, groups } = settings;
    const hook = { type: "command", command: hookCommand(script), timeout: HOOK_WAIT_S + 15 };
    const ours = ourHook(groups);
    if (ours?.command === hook.command) return done("installed", file, "the hook was already installed");
    if (ours) Object.assign(ours, hook);
    else {
      data.hooks ??= {};
      data.hooks.PermissionRequest = [...groups, { matcher: "*", hooks: [hook] }];
    }
    const backup = writeSettings(settings, now);
    return done("installed", file, `the hook is in ${file}. Remove it with: blip hook uninstall`, { backup });
  } catch (e) {
    return failed(path, (e as Error).message);
  }
}

/** Removes our hook and nothing else. */
export function uninstallHook(dir = claudeDir(), now = new Date()): Report {
  try {
    const settings = readSettings(dir);
    const { file, data, groups } = settings;
    if (!ourHook(groups)) return done("missing", file, "the hook was not installed");
    const kept = groups
      .map((g) => (Array.isArray(g.hooks) && g.hooks.some(isOurs) ? { ...g, hooks: g.hooks.filter((h: unknown) => !isOurs(h)) } : g))
      .filter((g, i) => g === groups[i] || g.hooks.length);
    data.hooks.PermissionRequest = kept;
    if (!kept.length) delete data.hooks.PermissionRequest;
    if (!Object.keys(data.hooks).length) delete data.hooks;
    const backup = writeSettings(settings, now);
    return done("missing", file, `the hook was removed from ${file}`, { backup });
  } catch (e) {
    return failed(join(dir, "settings.json"), (e as Error).message);
  }
}

export const SKILL: Record<string, string> = {
  "SKILL.md": `---
name: blip
description: Notify or ask the user on their phone with the blip command. Use only when a long task finished, failed, or needs the user's decision.
---

- Tell: \`blip "Tests pass, ready to review" --open session\`
- Failed: \`blip "The build fails: no space left" --sound failed --open session\`. Mark every failure like this, so that it sounds like one.
- Ask: \`blip "Deploy version 2?" --choices "yes,no,other" --timeout 540 --open session\`. It waits and prints \`{"choice":"yes","text":""}\`.
- Only yes means yes. No answer and errors print \`no\`: do not go on, and do not ask again in a loop.
- Send only when the task finished, failed, or needs a decision. No progress updates, no passwords or keys.
- Free text or voice replies, pictures, fingerprint approval, exit codes, problems: read REFERENCE.md in this folder.
`,
  "REFERENCE.md": `# blip reference

A question waits for \`--timeout\` seconds (default 300). Give the command more time than that, or run it in the background.

| Option | |
|---|---|
| \`--choices "a,b,other"\` | buttons. \`other\` lets the user write or speak instead |
| \`--multi\` | more than one choice; \`choice\` is then a list |
| \`--reply\` | free text or voice reply |
| \`--confirm\` | shows the full text and needs a fingerprint. Use it for what cannot be undone |
| \`--image FILE\`, \`--audio FILE\` | attach a file, up to 10 MB |
| \`--open URL\`, \`--open "Label=URL"\` | link to open, up to 3 times. A label has at most 25 characters. \`session\` is this Claude Code session, if it has a link: \`--open "Report=https://example.com/r" --open Session=session\` |
| \`--sound done\|failed\|question\` | what happened, which decides the sound. Use \`failed\` for a failure. The default fits the rest: \`question\` if it waits for an answer, otherwise \`done\` |
| \`--urgent\` | can get through Do Not Disturb, if the person allowed it. Rarely right |

Use \`-\` as the text to read it from stdin.

- Write a question that can be answered without seeing the computer.
- \`text\` can limit a yes. Read it before you act.
- \`other\` means that the user wrote or said something else: follow \`text\`. \`audio\` is the file of a voice reply.

Exit codes: 0 answered or accepted, 1 no, 2 no answer in time, 3 not delivered, 4 sent but not confirmed, 5 other, 64 wrong usage, 130 interrupted.

If a message is not delivered, run \`blip doctor --json\` and follow \`fix\`.
`,
};

const skillDir = (dir: string) => join(dir, "skills", "blip");
export const skillFile = (dir = claudeDir()): string => join(skillDir(dir), "SKILL.md");

// The hashes of the files we wrote, so that a file the user has changed is never overwritten or removed.
const MANIFEST = "installed.json";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function skillFiles(dir: string, config: string) {
  const manifest = (readPrivate(config, MANIFEST) ?? {}) as Record<string, string>;
  return Object.entries(SKILL).map(([name, content]) => {
    const file = join(skillDir(dir), name);
    const found = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    const state: State = found === undefined ? "missing" : found === content ? "installed" : manifest[file] === hash(found) ? "outdated" : "changed";
    return { file, content, state };
  });
}

export function skillState(dir = claudeDir(), config = configDir()): State {
  const states = skillFiles(dir, config).map((f) => f.state);
  if (states.includes("changed")) return "changed";
  return states.every((s) => s === states[0]) ? states[0] : "outdated";
}

export function installSkill(dir = claudeDir(), config = configDir()): Report {
  const files = skillFiles(dir, config);
  const main = skillFile(dir);
  const changed = files.filter((f) => f.state === "changed").map((f) => f.file);
  if (changed.length) return failed(main, `not written by this blip: ${changed.join(", ")}. Move it away to install the skill`, { kept: changed });
  try {
    if (files.every((f) => f.state === "installed")) return done("installed", main, "the skill was already installed");
    mkdirSync(skillDir(dir), { recursive: true });
    for (const f of files) writeFileSync(f.file, f.content);
    writePrivate(config, MANIFEST, Object.fromEntries(files.map((f) => [f.file, hash(f.content)])));
    return done("installed", main, `the skill is in ${skillDir(dir)}. Remove it with: blip skill uninstall`);
  } catch (e) {
    return failed(main, (e as Error).message);
  }
}

export function uninstallSkill(dir = claudeDir(), config = configDir()): Report {
  const files = skillFiles(dir, config);
  const main = skillFile(dir);
  try {
    const ours = files.filter((f) => f.state === "installed" || f.state === "outdated");
    for (const f of ours) rmSync(f.file);
    if (existsSync(skillDir(dir)) && !readdirSync(skillDir(dir)).length) rmdirSync(skillDir(dir));
    rmSync(join(config, MANIFEST), { force: true });
    const kept = files.filter((f) => f.state === "changed").map((f) => f.file);
    if (kept.length) return failed(main, `not written by this blip, so it was kept: ${kept.join(", ")}`, { kept });
    return done("missing", main, ours.length ? "the skill was removed" : "the skill was not installed");
  } catch (e) {
    return failed(main, (e as Error).message);
  }
}
