// `blip setup` for a person in a terminal: the same steps, with questions in between.
import { hookState, installHook, installSkill, skillFile, skillState } from "./claude.ts";
import { chosenRelay, configDir } from "./config.ts";
import * as pairing from "./pairing.ts";
import { terminalQr } from "./qr.ts";
import { EXIT, HOOK_TELL, nextStep, paired, pairWait, relayStep, type Report, testSeen, testStep } from "./steps.ts";

export interface Terminal {
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
}

export interface GuideOptions {
  script: string;
  dir?: string;
  replace?: boolean;
  pairMs?: number;
  testMs?: number;
  signal?: AbortSignal;
  /** Draws the pairing link. The link is a secret: never print it as text. */
  drawQr?: (link: string) => void;
}

export const isYes = (answer: string): boolean => /^y(es)?$/i.test(answer.trim());

/** Pairing in one go, with the QR in the terminal. */
export async function pairInTerminal(term: Terminal, relay: string, o: GuideOptions): Promise<Report> {
  const dir = o.dir ?? configDir();
  const timeoutMs = o.pairMs ?? 600_000;
  const state = await pairing.start(dir, relay, { validMs: timeoutMs, picture: false, replace: o.replace, signal: o.signal });
  if (!state.found) {
    (o.drawQr ?? ((link) => term.print(terminalQr(link))))(pairing.linkOf(state));
    term.print("Scan this with your Android phone. It leads to the Blip app and pairs it.");
    term.print("Do not share a picture of it: whoever scans it first is paired.");
  }
  return pairWait({ dir, timeoutMs, signal: o.signal });
}

export async function guide(term: Terminal, o: GuideOptions): Promise<number> {
  const dir = o.dir ?? configDir();
  const confirm = async (question: string) => isYes(await term.prompt(`${question} [y/N] `));

  while (nextStep(dir)?.step === "relay") {
    const url = (await term.prompt("Address of your blip relay (to create one, press Enter and run: blip relay deploy): ")).trim();
    if (!url) return EXIT.failed;
    try {
      term.print((await relayStep({ url, dir })).message);
    } catch (e) {
      term.print((e as Error).message);
    }
  }

  const needed = nextStep(dir)?.step === "pair";
  const relay = chosenRelay(dir) ?? paired(dir)?.relay;
  if (relay && (needed || (await confirm("A phone is already paired. Pair again?")))) {
    const r = await pairInTerminal(term, relay, { ...o, dir });
    term.print(r.message);
    if (!r.ok) return r.exit;
  }

  term.print("Sending a test question to the phone. Please answer it with yes.");
  const test = await testStep({ dir, timeoutMs: o.testMs ?? 120_000, signal: o.signal });
  term.print(test.message);
  if (!test.ok) {
    if (test.exit !== EXIT.interrupted) term.print("The pairing is saved. To find the problem, run: blip doctor");
    return test.exit;
  }
  if (!(await confirm(`Did the question appear on your own phone, "${test.phone}", and did you answer it there?`))) {
    term.print("Then somebody else may have scanned the code. Blip will not send anything to that phone. Run: blip pair --replace");
    return EXIT.failed;
  }
  term.print(testSeen(dir).message);

  if (skillState() === "missing" && (await confirm(`\nLet Claude Code notify you when it finishes, fails or needs a decision? Creates ${skillFile()}`))) {
    term.print(installSkill().message);
  }
  if (hookState(o.script) !== "installed" && (await confirm(`\n${HOOK_TELL}`))) term.print(installHook(o.script).message);
  return EXIT.ok;
}
