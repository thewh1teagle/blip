// `blip relay deploy`: puts the relay on the person's own Cloudflare account, with wrangler.
//
// It never waits for the person. Without a login, or without --yes, it reports what is missing and stops.
import { spawn } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { EXIT, nodeProblem, type Report, relayStep } from "./steps.ts";

export const RELAY_BUNDLE = fileURLToPath(new URL("./relay", import.meta.url));
/** Where the pairing page sends a phone that does not have the app yet. */
export const APK_URL = "https://github.com/thewh1teagle/blip/releases/latest/download/blip.apk";
const WRANGLER = "wrangler@4";

export interface DeployOptions {
  /** Arguments after "deploy", without --json. */
  args: string[];
  json: boolean;
  dir: string;
  signal: AbortSignal;
  log: (line: string) => void;
}

export interface Result {
  code: number;
  out: string;
  err: string;
}
export type Wrangler = (args: string[], o: { cwd: string; account?: string; signal: AbortSignal }) => Promise<Result>;

const wrangler: Wrangler = (args, { cwd, account, signal }) =>
  new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };
    if (account) env.CLOUDFLARE_ACCOUNT_ID = account;
    const child = spawn("npx", ["--yes", WRANGLER, ...args], { cwd, env, signal, stdio: ["ignore", "pipe", "pipe"] });
    const r = { out: "", err: "" };
    child.stdout.setEncoding("utf8").on("data", (s: string) => (r.out += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (r.err += s));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, ...r }));
  });

const fail = (status: string, message: string, more: object = {}, exit: number = EXIT.failed): Report => ({ ok: false, status, message, ...more, exit });

/** The JSON in wrangler's output, which may have other lines before it. */
function json<T>(text: string): T | undefined {
  try {
    return JSON.parse(text.slice(text.search(/[[{]/))) as T;
  } catch {
    return undefined;
  }
}

/** The lines of wrangler's output that say what went wrong. */
function reason({ out, err }: Result): string {
  const lines = `${err}\n${out}`.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim());
  const at = lines.findIndex((l) => /\bERROR\b|^npm error/i.test(l));
  const kept = lines.slice(Math.max(at, 0)).filter((l) => l && !/issues\/new|Logs were written/.test(l));
  return kept.slice(0, 4).join(" ").slice(0, 400) || "wrangler gave no reason";
}

interface Flags {
  name: string;
  yes?: boolean;
  account?: string;
}

export async function deployRelay(o: DeployOptions, run: Wrangler = wrangler, waitMs = 90_000): Promise<Report> {
  const problem = nodeProblem();
  if (problem) {
    return fail("old_node", `${problem}. After a yes: update Node the way this computer installs it, check node --version, and install blip again if the command is missing. Only then run the deploy again`, {
      next: {
        step: "node",
        who: "person",
        ask_first: true,
        command: "<the command that updates Node on this computer>",
        tell: `Creating the relay needs a newer version of Node, a free program that Blip runs on: 22.19 or later, and you have ${process.versions.node}. May I update it?`,
        then: "blip relay deploy --json",
        if_no: "blip relay --relay <URL> --json",
      },
    });
  }

  let flags: Flags;
  try {
    const { values } = parseArgs({ args: o.args, options: { yes: { type: "boolean" }, name: { type: "string" }, account: { type: "string" } } });
    flags = { ...values, name: values.name ?? "blip-relay" };
  } catch (e) {
    return fail("usage", (e as Error).message, {}, EXIT.usage);
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,52}[a-z0-9])?$/.test(flags.name)) return fail("usage", "--name takes small letters, digits and dashes", {}, EXIT.usage);
  if (flags.account && !/^[0-9a-f]{32}$/.test(flags.account)) return fail("usage", "--account takes the id of a Cloudflare account", {}, EXIT.usage);

  const cwd = await mkdtemp(join(tmpdir(), "blip-relay-"));
  try {
    return await deploy(o, flags, cwd, run, waitMs);
  } catch (e) {
    if (o.signal.aborted) return fail("interrupted", "interrupted", {}, EXIT.interrupted);
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT" && (e as NodeJS.ErrnoException).syscall?.startsWith("spawn");
    return fail("failed", missing ? "npx was not found. It comes with Node" : (e as Error).message);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function deploy(o: DeployOptions, flags: Flags, cwd: string, run: Wrangler, waitMs: number): Promise<Report> {
  const { signal, log } = o;
  const { name } = flags;
  const command = (account = flags.account) => ["blip relay deploy", name !== "blip-relay" && `--name ${name}`, account && `--account ${account}`].filter(Boolean).join(" ");

  log("checking the Cloudflare login (the first time downloads wrangler)");
  const who = await run(["whoami", "--json"], { cwd, signal });
  const login = json<{ loggedIn?: boolean; accounts?: { id: string; name: string }[] }>(who.out);
  if (!login) return fail("failed", `could not check the Cloudflare login: ${reason(who)}`);
  if (!login.loggedIn) {
    return fail("login_needed", "nobody is logged in to Cloudflare on this computer", {
      next: {
        step: "login",
        who: "person",
        ask_first: true,
        command: `npx --yes ${WRANGLER} login`,
        tell: "Blip needs a small relay on your own Cloudflare account. The free plan is enough. First log in at https://dash.cloudflare.com, or create a free account there and confirm your email. Tell me when you are logged in. Then a page opens where a tool named Wrangler asks for access: press Allow within two minutes.",
        then: `${command()} --json`,
      },
    });
  }

  const accounts = (login.accounts ?? []).map(({ id, name }) => ({ id, name }));
  const account = flags.account ? accounts.find((a) => a.id === flags.account) : accounts.length === 1 ? accounts[0] : undefined;
  if (!account) {
    const message = flags.account ? "this login has no account with that id" : `this login has ${accounts.length} Cloudflare accounts`;
    return fail(flags.account ? "unknown_account" : "choose_account", message, {
      accounts,
      next: {
        step: "account",
        who: "person",
        ask_first: true,
        command: `${command("<id>")} --json`,
        tell: `Which Cloudflare account should hold the relay? ${accounts.map((a) => a.name).join(", ")}`,
      },
    });
  }

  const at = { cwd, account: account.id, signal };
  const present = await existing(name, at, run);
  if (present instanceof Error) return fail("failed", `could not check whether the name "${name}" is free: ${present.message}`);
  if (present === "other") {
    return fail("name_taken", `the account already has a different Worker named "${name}". It was not touched`, {
      account,
      next: {
        step: "name",
        who: "person",
        ask_first: true,
        command: `blip relay deploy --name <name>${flags.account ? ` --account ${flags.account}` : ""} --json`,
        tell: `Your Cloudflare account already has something else named "${name}", and I leave it alone. May I use another name for the relay, for example "blip-relay-2"?`,
      },
    });
  }

  if (!flags.yes) {
    const what = present === "blip" ? `update the relay "${name}"` : `create a relay named "${name}"`;
    const about = present === "blip" ? "Paired phones reconnect after a moment." : "It works on the free plan, and passes your encrypted messages without being able to read them.";
    return fail(
      "confirm",
      `ready to ${what} in ${account.name}. Nothing was changed yet`,
      {
        account,
        next: { step: "relay", who: "person", ask_first: true, command: `${command()} --yes --json`, tell: `May I ${what} in your Cloudflare account "${account.name}"? ${about}` },
      },
      EXIT.confirm,
    );
  }

  log(`deploying "${name}"`);
  await cp(RELAY_BUNDLE, cwd, { recursive: true });
  const done = await run(["deploy", "--name", name, "--var", `APK_URL:${APK_URL}`], at);
  if (done.code !== 0) {
    if (!/workers\.dev subdomain|workers\/onboarding/i.test(done.err + done.out)) return fail("failed", `the deploy failed: ${reason(done)}`);
    return fail("subdomain_needed", "this Cloudflare account has no workers.dev address yet", {
      next: {
        step: "subdomain",
        who: "person",
        ask_first: true,
        open: `https://dash.cloudflare.com/${account.id}/workers/onboarding`,
        command: `${command()} --yes --json`,
        tell: `Open https://dash.cloudflare.com/${account.id}/workers/onboarding and follow the page until your account has an address that ends in workers.dev. If it asks for a name, any free name will do. Tell me when you have the address.`,
      },
    });
  }
  const url = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(done.out)?.[0];
  if (!url) return fail("failed", "the relay was deployed, but wrangler did not print its address. Find it in the Cloudflare dashboard, then run: blip relay --relay <URL>");

  log(`waiting until ${url} answers`); // a new workers.dev address can take a minute
  for (const end = Date.now() + waitMs; ; await new Promise((r) => setTimeout(r, 3000))) {
    const report = await relayStep({ dir: o.dir, url });
    if (report.ok || Date.now() > end || signal.aborted) return { ...report, account };
  }
}

/** What the account has under this name: nothing, a blip relay, or something else that must not be touched. */
async function existing(name: string, at: Parameters<Wrangler>[1], run: Wrangler): Promise<"none" | "blip" | "other" | Error> {
  const list = await run(["deployments", "list", "--name", name, "--json"], at);
  if (list.code !== 0) return /code: 10007\b/.test(list.err + list.out) ? "none" : new Error(reason(list));
  const deployments = json<{ created_on: string; versions: { version_id: string }[] }[]>(list.out) ?? [];
  const id = deployments.sort((a, b) => a.created_on.localeCompare(b.created_on)).at(-1)?.versions[0]?.version_id;
  if (!id) return "other";
  const view = await run(["versions", "view", id, "--name", name, "--json"], at);
  if (view.code !== 0) return new Error(reason(view));
  const bindings = json<{ resources?: { bindings?: { name: string; class_name?: string }[] } }>(view.out)?.resources?.bindings ?? [];
  return bindings.some((b) => b.name === "ROOMS" && b.class_name === "Room") && bindings.some((b) => b.name === "APK_URL") ? "blip" : "other";
}
