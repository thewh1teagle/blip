#!/usr/bin/env node
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { ask, type AskResult, notify, type Question, UsageError } from "./ask.ts";
import { installHook, installSkill, runHook, sessionLink, uninstallHook, uninstallSkill } from "./claude.ts";
import { chosenRelay, configDir, configFile, isExposed, loadReady } from "./config.ts";
import { guide, isYes, pairInTerminal, type Terminal } from "./guided.ts";
import { expire, Interrupted } from "./pairing.ts";
import { type Link, MAX_AGE_MS, MAX_LABEL, MAX_LINKS, SOUNDS } from "./protocol.ts";
import { deployRelay } from "./relay-deploy.ts";
import { doctorStep, EXIT, HOOK_TELL, nextStep, pairStart, pairWait, relayStep, type Report, setupReport, testSeen, testStep } from "./steps.ts";

const HELP = `Usage:
  blip "text" [options]     Send a message, or ask a question ("-" reads the text from stdin)

Setup. Each command can run again, and prints one JSON line with --json:
  blip setup                      What is done and what comes next. In a terminal it guides you
  blip relay [--relay URL]        Set and check the relay (or set BLIP_RELAY)
  blip relay deploy               Put a relay on your own Cloudflare account
  blip pair [--replace] [--timeout S]   Show a QR code for the phone, valid for S seconds (900)
  blip pair --wait [--timeout S]  Wait until the phone has scanned it (540)
  blip test [--timeout S]         Send a test question to the phone (100)
  blip test --seen                The person saw the test question on their own phone
  blip skill install|uninstall    Teach Claude Code when to use blip
  blip hook install|uninstall     Answer Claude Code's permission requests on the phone
  blip doctor                     Check the connection to the phone

To send one of these words as a message: blip -- test

Options that wait for an answer:
  --choices "yes,no,other"  Buttons. "other" lets the user write or speak instead
  --multi                   Allow more than one choice
  --reply                   Ask for a free text or voice reply
  --confirm                 Show the full text and require a fingerprint (choices: yes,no)

Other options:
  --image FILE, --audio FILE  Attach a file, up to 10 MB. Can be repeated
  --open URL, --open "Label=URL"  Link to open, up to 3. A label has at most 25 characters.
                              "session" as the URL links to the current Claude Code session
  --sound done|failed|question  What happened, which the phone turns into a sound. Default:
                              question if it waits for an answer, otherwise done
  --urgent                    Can get through Do Not Disturb, if the person allowed it in the app
  --timeout SECONDS           How long to wait for an answer (default 300), or how long a
                              message without a question may wait for the phone (default 86400)

An answer is printed as one JSON line: {"choice":"yes","text":""}
No answer and every error are printed as {"choice":"no","text":""}.

Exit codes:
  0  answered with a choice or a reply; without a question: the relay accepted the message
  1  answered no
  2  no answer in time
  3  not delivered, or another error
  4  without a question: sent, but the relay did not confirm it
  5  answered "other": read the text
  6  hook install: the person has to agree first
  64 wrong usage
  130 interrupted
`;

const note = (line: string) => process.stderr.write(`blip: ${line}\n`);

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        choices: { type: "string" },
        multi: { type: "boolean" },
        reply: { type: "boolean" },
        image: { type: "string", multiple: true },
        audio: { type: "string", multiple: true },
        open: { type: "string", multiple: true },
        urgent: { type: "boolean" },
        confirm: { type: "boolean" },
        sound: { type: "string" },
        timeout: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

/** Reads --timeout, which is in seconds. */
function milliseconds(value: string | undefined, fallback: number): number {
  const seconds = value === undefined ? fallback : Number(value);
  if (!(seconds > 0) || seconds * 1000 > MAX_AGE_MS) throw new UsageError("--timeout needs seconds, at most 7 days");
  return seconds * 1000;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// Control characters and line breaks, and those that change the direction of a text.
const HIDDEN = /[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** Reads one --open: `URL`, `session`, `Label=URL` or `Label=session`. Undefined if this session has no link. */
function link(value: string): Link | undefined {
  const plain = value === "session" || /^https?:\/\//i.test(value);
  const at = plain ? -1 : value.indexOf("=");
  const label = at < 0 ? undefined : value.slice(0, at);
  const url = value.slice(at + 1);
  if (label !== undefined && (!label.trim() || label.length > MAX_LABEL || HIDDEN.test(label))) {
    throw new UsageError(`--open needs a label of 1 to ${MAX_LABEL} plain characters before the "="`);
  }
  if (url === "session") {
    const session = sessionLink();
    if (!session) note("this session has no link, so the message goes without it");
    return session ? { url: session, label } : undefined;
  }
  if (!/^https?:\/\//i.test(url) || /[\s\p{Cc}]/u.test(url) || !URL.canParse(url)) throw new UsageError("--open needs an http or https address");
  return { url: strict(url), label };
}

/** The same address in the form that every parser takes: a plain host name, and no raw `|`, `[` or quotes after it. */
function strict(address: string): string {
  const url = new URL(address);
  if (/^[\x21-\x7e]+$/.test(address) && !/[|^`{}\\"<>[\]]/.test(address)) return address;
  const rest = url.pathname + url.search + url.hash;
  return url.href.slice(0, url.href.length - rest.length) + rest.replace(/[|^`{}\\"<>[\]]/g, encodeURIComponent);
}

function links(values: string[] = []): Link[] | undefined {
  if (values.length > MAX_LINKS) throw new UsageError(`--open can be used at most ${MAX_LINKS} times`);
  const found = values.map(link).filter((l) => l !== undefined);
  return found.length ? found : undefined;
}

async function readQuestion(argv: string[]): Promise<{ q: Question; waits: boolean; timeoutMs: number }> {
  const { values: v, positionals } = parse(argv);
  if (positionals.length !== 1) throw new UsageError('expected one text in quotes, for example: blip "Done"');
  const text = positionals[0] === "-" ? (await readStdin()).trim() : positionals[0];
  if (!text) throw new UsageError("the text is empty");

  let choices = v.choices?.split(",").map((c) => c.trim());
  if (choices?.some((c) => !c)) throw new UsageError("--choices has an empty choice");
  if (choices && new Set(choices).size !== choices.length) throw new UsageError("--choices has the same choice twice");
  if (v.multi && !choices) throw new UsageError("--multi needs --choices");
  if (v.confirm && !choices && !v.reply) choices = ["yes", "no"];
  const sound = SOUNDS.find((s) => s === v.sound);
  if (v.sound !== undefined && !sound) throw new UsageError(`--sound is one of ${SOUNDS.join(", ")}`);
  const waits = !!(choices || v.reply || v.confirm);

  const timeoutMs = milliseconds(v.timeout, waits ? 300 : 86_400);
  const q: Question = {
    text,
    choices,
    multi: v.multi,
    reply: v.reply,
    images: v.image,
    audio: v.audio,
    links: links(v.open),
    urgent: v.urgent,
    confirm: v.confirm,
    sound,
    sender: basename(process.cwd()),
  };
  return { q, waits, timeoutMs };
}

/** One line of JSON. Control characters that JSON allows are escaped, because this may end up in a terminal. */
const print = (value: object) =>
  new Promise<void>((done) => {
    const json = JSON.stringify(value).replace(/[\x7f-\x9f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    process.stdout.write(json + "\n", () => done());
  });

const EXTENSIONS: Record<string, string> = { "audio/wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg" };

async function report(r: AskResult): Promise<number> {
  if (r.status !== "answered") {
    await print({ choice: "no", text: "" });
    if (r.status === "timeout") note("no answer in time, which counts as no");
    if (r.status === "failed") note(`${r.reason}. This counts as no`);
    return { timeout: EXIT.timeout, failed: EXIT.failed, cancelled: EXIT.interrupted }[r.status];
  }
  let audio: string | undefined;
  if (r.audio) {
    audio = join(mkdtempSync(join(tmpdir(), "blip-")), `reply.${EXTENSIONS[r.audio.type] ?? "audio"}`);
    writeFileSync(audio, r.audio.data, { mode: 0o600 });
  }
  await print({ choice: r.choice, text: r.text, audio });
  const chosen = [r.choice].flat().map((c) => c.toLowerCase());
  if (chosen.includes("no") || (Array.isArray(r.choice) && !r.choice.length)) return EXIT.no;
  return chosen.includes("other") ? EXIT.other : EXIT.ok;
}

async function send(argv: string[], signal: AbortSignal): Promise<number> {
  const { q, waits, timeoutMs } = await readQuestion(argv);
  try {
    const config = loadReady();
    if (isExposed()) note(`other users can read the keys. Run: chmod 600 "${configFile()}"`);
    if (waits) return await report(await ask(config, q, { timeoutMs, signal, log: note }));

    const r = await notify(config, q, { timeoutMs, signal });
    if (r.status === "accepted") {
      note(r.phoneOnline ? "the relay accepted the message" : "the relay accepted the message. The phone is offline and gets it later");
      return EXIT.ok;
    }
    if (r.status === "unknown") {
      note("the message was sent, but the relay did not confirm it. It may or may not arrive");
      return EXIT.unknown;
    }
    note(`not sent: ${r.reason}`);
    return EXIT.failed;
  } catch (e) {
    if (e instanceof UsageError) throw e;
    return waits ? await report({ status: "failed", reason: (e as Error).message }) : (note((e as Error).message), EXIT.failed);
  }
}

const script = fileURLToPath(import.meta.url);

/** The setup commands. */
async function step(name: string, args: string[], json: boolean, signal: AbortSignal): Promise<Report | number> {
  const read = <T extends NonNullable<ParseArgsConfig["options"]>>(options: T, allowPositionals = false) => {
    try {
      return parseArgs({ args, allowPositionals, options });
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
  };
  // The QR is a secret: in a terminal it goes to the screen, for an agent into a private picture.
  const terminal = !json && !!process.stdin.isTTY && !!process.stdout.isTTY;

  switch (name) {
    case "setup":
      read({});
      return terminal ? withTerminal(signal, (term, stop) => guide(term, { script, signal: stop })) : setupReport(script);
    case "relay": {
      if (args[0] === "deploy") return deployRelay({ args: args.slice(1), json, dir: configDir(), signal, log: note });
      const { values, positionals } = read({ relay: { type: "string" } }, true);
      if (positionals.length > (values.relay ? 0 : 1)) throw new UsageError("expected one relay address");
      return relayStep({ url: values.relay ?? positionals[0] ?? process.env.BLIP_RELAY });
    }
    case "pair": {
      const { values: v } = read({ wait: { type: "boolean" }, replace: { type: "boolean" }, timeout: { type: "string" } });
      if (v.wait && v.replace) throw new UsageError("--replace belongs to the first step, without --wait");
      if (v.wait) return pairWait({ timeoutMs: milliseconds(v.timeout, 540), signal });
      const validMs = milliseconds(v.timeout, 900);
      const relay = chosenRelay();
      if (terminal && relay && (v.replace || nextStep(configDir())?.step === "pair")) {
        return withTerminal(signal, (term, stop) => pairInTerminal(term, relay, { script, signal: stop, replace: v.replace, pairMs: validMs }));
      }
      return pairStart({ script, replace: v.replace, validMs, signal });
    }
    case "test": {
      const { values: v } = read({ timeout: { type: "string" }, seen: { type: "boolean" } });
      return v.seen ? testSeen() : testStep({ timeoutMs: milliseconds(v.timeout, 100), signal, log: note });
    }
    case "doctor":
      read({});
      return doctorStep();
    case "skill": {
      const { positionals } = read({}, true);
      return installOrNot(name, positionals) ? installSkill() : uninstallSkill();
    }
    case "hook": {
      const { values, positionals } = read({ yes: { type: "boolean" } }, true);
      if (!installOrNot(name, positionals)) return uninstallHook();
      const agreed = values.yes || (terminal && (await withTerminal(signal, async (t) => isYes(await t.prompt(`${HOOK_TELL} [y/N] `)))));
      if (agreed) return installHook(script);
      return {
        ok: false,
        status: "confirmation_needed",
        message: "nothing was changed. Ask the person first, and use --yes only if they agree",
        next: { step: "hook", who: "person", ask_first: true, command: "blip hook install --yes --json", tell: HOOK_TELL },
        exit: EXIT.confirm,
      };
    }
  }
  throw new UsageError(`unknown command ${name}`);
}

function installOrNot(name: string, [action, ...rest]: string[]): boolean {
  if (rest.length || (action !== "install" && action !== "uninstall")) throw new UsageError(`expected: blip ${name} install, or blip ${name} uninstall`);
  return action === "install";
}

async function withTerminal<T>(signal: AbortSignal, work: (term: Terminal, stop: AbortSignal) => Promise<T>): Promise<T> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController(); // readline takes over ctrl-C and ctrl-D
  input.on("SIGINT", () => stop.abort());
  input.on("close", () => stop.abort());
  const either = AbortSignal.any([signal, stop.signal]);
  try {
    return await work({ print: (line) => void process.stdout.write(line + "\n"), prompt: (q) => input.question(q, { signal: either }) }, either);
  } catch (e) {
    throw either.aborted ? new Interrupted("interrupted") : e;
  } finally {
    input.close();
  }
}

/** Prints a report: one JSON line on stdout, or text for people. */
async function show({ exit, ...report }: Report, json: boolean): Promise<number> {
  if (json) {
    await print(report);
    return exit;
  }
  const lines = [report.message];
  if (report.qr) lines.push(String(report.qr));
  for (const c of (report.checks ?? []) as { name: string; ok: boolean; detail: string; fix?: string }[]) {
    lines.push(`${c.ok ? "ok  " : "FAIL"}  ${c.name}: ${c.detail}${c.fix ? `\n      ${c.fix}` : ""}`);
  }
  if (report.backup) lines.push(`the old version is in ${report.backup}`);
  if (report.next) lines.push(report.next.tell, `Next: ${report.next.command.replace(/ --json$/, "")}`);
  process.stdout.write(lines.join("\n") + "\n");
  return exit;
}

const STEPS = ["setup", "relay", "pair", "test", "skill", "hook", "doctor"];

async function main(argv: string[]): Promise<number> {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop.abort());

  if (argv[0] === "claude-hook") {
    process.stdout.write(await runHook(await readStdin(), loadReady, stop.signal));
    return EXIT.ok;
  }
  if (argv[0] === "pair-expire") {
    await expire(configDir());
    return EXIT.ok;
  }
  const isStep = STEPS.includes(argv[0]);
  const json = isStep && argv.includes("--json");
  try {
    if (!argv.length || argv[0] === "help" || (isStep ? argv.includes("--help") || argv.includes("-h") : parse(argv).values.help)) {
      process.stderr.write(HELP);
      return argv.length ? EXIT.ok : EXIT.usage;
    }
    if (!isStep) return await send(argv, stop.signal);
    const result = await step(argv[0], argv.slice(1).filter((a) => a !== "--json"), json, stop.signal);
    return typeof result === "number" ? result : await show(result, json);
  } catch (e) {
    const { message } = e as Error;
    const status = e instanceof UsageError ? "usage" : e instanceof Interrupted ? "interrupted" : "failed";
    if (json) await print({ ok: false, status, message });
    else note(message);
    return EXIT[status];
  }
}

process.exitCode = await main(process.argv.slice(2));
