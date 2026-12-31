// The setup steps. Each can run again at any time, asks nothing, and returns a report with the next step in it.
import { ask } from "./ask.ts";
import { hookState, skillState } from "./claude.ts";
import { chosenRelay, type Config, configDir, configFile, isExposed, loadConfig, parseRelay, saveConfig, saveRelay, SetupError } from "./config.ts";
import { HostLink, TokenRefused } from "./link.ts";
import * as pairing from "./pairing.ts";
import { openFile } from "./qr.ts";

export const EXIT = { ok: 0, no: 1, timeout: 2, failed: 3, unknown: 4, other: 5, confirm: 6, usage: 64, interrupted: 130 };

export interface Next {
  step: string;
  /** Who has to do something: the agent alone, or the person, before or while the command runs. */
  who: "agent" | "person";
  command: string;
  /** What to say to the person. */
  tell: string;
  /** Run the command only after the person has said yes to `tell`. */
  ask_first?: boolean;
  /** What to run, or to do, if the person says no. */
  if_no?: string;
}

export interface Report {
  ok: boolean;
  status: string;
  message: string;
  next?: Next | null;
  /** Not part of the JSON. */
  exit: number;
  [more: string]: unknown;
}

const PAIR_WAIT_S = 540; // below the 10 minutes that Claude Code gives a command at most
const { printable } = pairing;

/** Whether this Node is too old for `blip relay deploy`. Everything else runs on Node 22.18. */
export function nodeProblem(version = process.versions.node): string | undefined {
  const [major, minor] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 19) ? undefined : `blip relay deploy needs Node 22.19 or newer, and this is ${version}`;
}

export function paired(dir: string): Config | undefined {
  try {
    return loadConfig(dir);
  } catch {
    return undefined;
  }
}

export function nextStep(dir: string): Next | null {
  const relay = chosenRelay(dir);
  const waiting = pairing.pending(dir);
  const config = paired(dir);
  const wait = `blip pair --wait --timeout ${PAIR_WAIT_S} --json`;
  if (waiting?.found) return { step: "pair", who: "agent", command: wait, tell: "The phone was found. I am finishing the pairing." };
  if (!relay && !config) {
    const old = nodeProblem();
    if (old) {
      return {
        step: "relay",
        who: "person",
        ask_first: true,
        command: "blip relay --relay <URL> --json",
        tell: "Blip needs a relay: a small server of your own that passes encrypted messages to your phone. Do you already have one? If so, give me its address. If not, I can help you create one for free.",
        if_no: "blip relay deploy --json", // explains which Node it needs, and asks before an update
      };
    }
    return {
      step: "relay",
      who: "person",
      ask_first: true,
      command: "blip relay deploy --json",
      tell: "Blip needs a small relay that passes encrypted messages to your phone. May I set one up in your own Cloudflare account? The free plan is enough, and I will show you the account before anything is created. If you already have a Blip relay, give me its address instead.",
      if_no: "blip relay --relay <URL> --json", // without any relay Blip cannot work; docs/agents.md says to stop then,
    };
  }
  if (waiting) {
    const where = waiting.png ? ` The code is in ${waiting.png}` : "";
    return {
      step: "pair",
      who: "person",
      command: wait,
      tell: [
        "1. Scan the QR code with the camera of your Android phone, and keep the page open.",
        '2. Tap "Get the app" and install it. It does not come from the Play Store, so Android asks whether the browser may install apps, and Play Protect may warn about an unknown app. Both are normal for such an app; whether you install it is up to you.',
        '3. Go back to the page, tap "Open Blip", then "Connect", and follow the app to the end.',
        `Do not share the picture: whoever scans it first is paired. If the code runs out before you are done, I make a new one.${where}`,
      ].join("\n"),
    };
  }
  if (!config || (relay && relay !== config.relay)) {
    const command = `blip pair${config ? " --replace" : ""} --json`;
    return { step: "pair", who: "agent", command, tell: "I will show a QR code on this computer. Have your Android phone ready." };
  }
  const phone = printable(config.phone.name);
  if (!config.test) {
    return { step: "test", who: "person", ask_first: true, command: "blip test --json", tell: `Please finish the steps in the Blip app on "${phone}", then lock the phone and tell me. I will send a test question: answer it with yes on the phone.` };
  }
  if (config.test === "answered") {
    return {
      step: "test",
      who: "person",
      ask_first: true,
      command: "blip test --seen --json",
      tell: `A phone named "${phone}" answered the test question. Is that your phone, and did you see and answer the question on it? If not, somebody else scanned the QR code.`,
      if_no: "blip pair --replace --json",
    };
  }
  return null;
}

export const HOOK_TELL =
  "Do you want to answer Claude Code's permission requests on your phone, with your fingerprint? This adds a hook to your Claude Code settings. Without an answer from the phone, Claude Code asks here as usual.";

function optionalSteps(script: string): (Next & { installed: boolean })[] {
  return [
    {
      step: "skill",
      installed: skillState() === "installed",
      who: "person",
      ask_first: true,
      command: "blip skill install --json",
      tell: "Do you want Claude Code to notify your phone when it finishes, fails or needs a decision? This adds a skill for all your sessions.",
    },
    { step: "hook", installed: hookState(script) === "installed", who: "person", ask_first: true, command: "blip hook install --yes --json", tell: HOOK_TELL },
  ];
}

export function setupReport(script: string, dir = configDir()): Report {
  const next = nextStep(dir);
  const order = ["relay", "pair", "test"];
  const at = next ? order.indexOf(next.step) : order.length;
  const config = paired(dir);
  return {
    ok: true,
    status: next ? "incomplete" : "complete",
    message: next
      ? `next step: ${next.step}. The setup is complete only when the person has said that the test question appeared on their own phone; an answer alone does not show whose phone it is`
      : "blip is ready",
    steps: order.map((step, i) => ({ step, done: i < at })),
    phone: config && printable(config.phone.name),
    next,
    optional: next ? [] : optionalSteps(script),
    exit: EXIT.ok,
  };
}

async function healthy(relay: string, ms = 10_000): Promise<boolean> {
  try {
    const response = await fetch(`${relay}/v1/health`, { signal: AbortSignal.timeout(ms) });
    const body = (await response.json()) as { ok?: unknown; protocol?: unknown };
    return response.ok && body.ok === true && body.protocol === 1;
  } catch {
    return false;
  }
}

const badRelay: Next = {
  step: "relay",
  who: "person",
  ask_first: true,
  command: "blip relay --relay <URL> --json",
  tell: "The relay does not answer at this address. Please check the address, or give me another one.",
  if_no: "blip relay deploy --json",
};

/** Checks a relay and saves it. Without `url`, checks the current one. */
export async function relayStep(o: { url?: string; dir?: string }): Promise<Report> {
  const dir = o.dir ?? configDir();
  const relay = o.url ? parseRelay(o.url) : (chosenRelay(dir) ?? paired(dir)?.relay);
  if (!relay) return { ok: false, status: "missing", message: "no relay is set", next: nextStep(dir), exit: EXIT.failed };
  if (!(await healthy(relay))) {
    return { ok: false, status: "unreachable", message: `${relay} does not answer like a blip relay. Check the address and the internet connection`, relay, next: badRelay, exit: EXIT.failed };
  }
  if (o.url) saveRelay(relay, dir);
  return { ok: true, status: "ready", message: `the relay ${relay} works`, relay, next: nextStep(dir), exit: EXIT.ok };
}

function pairedReport(dir: string): Report | undefined {
  const config = paired(dir);
  if (!config) return undefined;
  const phone = printable(config.phone.name);
  return { ok: true, status: "paired", message: `paired with a phone named "${phone}"`, phone, next: nextStep(dir), exit: EXIT.ok };
}

/** First half of pairing: returns at once with the path of the QR picture. */
export async function pairStart(o: { dir?: string; script: string; replace?: boolean; validMs: number; signal?: AbortSignal }): Promise<Report> {
  const dir = o.dir ?? configDir();
  if (!o.replace && !pairing.pending(dir)) {
    const report = pairedReport(dir);
    if (report) return { ...report, message: `${report.message}. To pair another phone, use --replace` };
  }
  const relay = chosenRelay(dir) ?? paired(dir)?.relay;
  if (!relay) return { ok: false, status: "no_relay", message: "set a relay first", next: nextStep(dir), exit: EXIT.failed };
  const state = await pairing.start(dir, relay, { validMs: o.validMs, picture: true, replace: o.replace, signal: o.signal });
  if (state.found) return { ok: true, status: "unfinished", message: "a phone was found, but the pairing is not finished", next: nextStep(dir), exit: EXIT.ok };
  pairing.expireLater(o.script);
  const opened = await openFile(state.png!);
  return {
    ok: true,
    status: "waiting",
    message: opened ? "the QR code is on the screen" : "the QR code could not be opened. Show the picture to the person",
    qr: state.png,
    opened,
    expires: new Date(state.expires).toISOString(),
    next: nextStep(dir),
    exit: EXIT.ok,
  };
}

/** Second half: waits until the phone has scanned the QR. */
export async function pairWait(o: { dir?: string; timeoutMs: number; signal?: AbortSignal }): Promise<Report> {
  const dir = o.dir ?? configDir();
  const state = pairing.pending(dir);
  if (!state) {
    return pairedReport(dir) ?? { ok: false, status: "not_started", message: "there is no QR code to wait for", next: nextStep(dir), exit: EXIT.failed };
  }
  try {
    await pairing.wait(dir, state, o);
    return pairedReport(dir)!;
  } catch (e) {
    const status = e instanceof pairing.TimedOut ? "timeout" : e instanceof pairing.Interrupted ? "interrupted" : "failed";
    const after = pairing.pending(dir) ? "The phone was found, so the pairing can go on" : "The QR code was deleted";
    return { ok: false, status, message: `${(e as Error).message}. ${after}`, next: nextStep(dir), exit: EXIT[status] };
  }
}

export async function testStep(o: { dir?: string; timeoutMs: number; signal?: AbortSignal; log?: (line: string) => void }): Promise<Report> {
  const dir = o.dir ?? configDir();
  let config: Config;
  try {
    config = loadConfig(dir);
  } catch (e) {
    return { ok: false, status: "not_paired", message: (e as Error).message, next: nextStep(dir), exit: EXIT.failed };
  }
  const phone = printable(config.phone.name);
  const r = await ask(config, { text: "Blip works. Can you read this?", choices: ["yes", "no"], sender: "blip" }, o);
  if (r.status === "answered" && r.choice === "yes") {
    if (config.test !== "seen") saveConfig({ ...config, test: "answered" }, dir);
    const next = nextStep(dir);
    const message = `a phone named "${phone}" answered, and the signature is right.${next ? " Now ask the person whether it was their phone" : ""}`;
    return { ok: true, status: "answered", message, phone, next, exit: EXIT.ok };
  }
  if (r.status === "answered") return { ok: false, status: "answered_no", message: `"${phone}" answered no`, phone, next: nextStep(dir), exit: EXIT.no };
  const message = r.status === "failed" ? r.reason : r.status === "timeout" ? "no answer in time" : "interrupted";
  const next: Next = { step: "doctor", who: "agent", command: "blip doctor --json", tell: "The phone did not answer. I am checking the connection." };
  const status = r.status === "cancelled" ? "interrupted" : r.status;
  return { ok: false, status, message, phone, next, exit: EXIT[status] };
}

/** The person has said that the test question was on their own phone. */
export function testSeen(dir = configDir()): Report {
  const config = paired(dir);
  if (!config?.test) return { ok: false, status: "not_answered", message: "no phone has answered a test question yet", next: nextStep(dir), exit: EXIT.failed };
  saveConfig({ ...config, test: "seen" }, dir);
  return { ok: true, status: "complete", message: "the setup is complete", phone: printable(config.phone.name), next: nextStep(dir), exit: EXIT.ok };
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

export async function doctorStep(dir = configDir(), waitMs = 10_000): Promise<Report> {
  const checks: Check[] = [];
  await inspect(dir, waitMs, (name, ok, detail, fix) => void checks.push(ok ? { name, ok, detail } : { name, ok, detail, fix }));
  const bad = checks.filter((c) => !c.ok);
  return {
    ok: !bad.length,
    status: bad.length ? "problems" : "healthy",
    message: bad.length ? `problem with: ${bad.map((c) => c.name).join(", ")}` : "everything works",
    checks,
    exit: bad.length ? EXIT.failed : EXIT.ok,
  };
}

async function inspect(dir: string, waitMs: number, add: (name: string, ok: boolean, detail: string, fix?: string) => void): Promise<void> {
  const old = nodeProblem();
  add("node", true, `${process.versions.node}${old ? ` (enough, but ${old})` : ""}`);

  let config: Config;
  try {
    config = loadConfig(dir);
  } catch (e) {
    return add("config", false, (e as Error).message, "Run: blip setup");
  }
  const exposed = isExposed(dir);
  add("config", !exposed, exposed ? "other users can read the keys" : "private", `Run: chmod 600 '${configFile(dir)}'`);

  const up = await healthy(config.relay, waitMs);
  add("relay", up, `${config.relay} ${up ? "answers" : "does not answer"}`, "Check the internet connection, and that the relay is running.");
  if (!up) return;

  const link = new HostLink({ relay: config.relay, room: config.room, token: config.keys.token });
  try {
    await pairing.within(link.connected(), waitMs, new SetupError("the relay accepts no WebSocket connection"));
    add("pairing", config.test === "seen", `paired with "${printable(config.phone.name)}"${config.test === "seen" ? "" : ", but nobody has confirmed that phone yet"}`, "Run: blip setup");
    add(
      "phone",
      link.peer,
      link.peer ? "online" : "offline",
      "Messages wait on the relay. Open the Blip app on the phone, and check its internet connection and battery settings.",
    );
  } catch (e) {
    add("pairing", false, (e as Error).message, e instanceof TokenRefused ? "Run: blip pair --replace" : "A proxy or firewall may block WebSocket connections.");
  } finally {
    await link.close();
  }
}
