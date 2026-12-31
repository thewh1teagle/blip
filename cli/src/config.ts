import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Keys, Phone } from "./protocol.ts";

export interface Config {
  v: 1;
  relay: string; // http(s) origin
  room: string;
  keys: Keys;
  phone: Phone;
  /**
   * "answered": a phone has answered the test question. "seen": the person has said that it was their own phone.
   * Until then nothing but the test may be sent, because somebody else may have scanned the QR first.
   */
  test?: "answered" | "seen";
}

export class SetupError extends Error {}

export function configDir(env = process.env): string {
  return env.BLIP_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "blip");
}
export const configFile = (dir = configDir()): string => join(dir, "config.json");

export function loadConfig(dir = configDir()): Config {
  let text: string;
  try {
    text = readFileSync(configFile(dir), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new SetupError("no phone is paired yet. Run: blip setup");
    throw new SetupError(`cannot read ${configFile(dir)}: ${(e as NodeJS.ErrnoException).code}`);
  }
  let c: Partial<Config> | null;
  try {
    c = JSON.parse(text);
  } catch {
    c = null; // the parser's message could quote a key
  }
  const strings = [c?.relay, c?.room, c?.keys?.token, c?.keys?.h2p, c?.keys?.p2h, c?.phone?.key, c?.phone?.confirmKey];
  if (c?.v !== 1 || strings.some((s) => typeof s !== "string")) {
    throw new SetupError(`${configFile(dir)} is damaged. Run: blip setup`);
  }
  return c as Config;
}

/** The config for sending real messages. */
export function loadReady(dir = configDir()): Config {
  const config = loadConfig(dir);
  if (config.test === "answered") {
    throw new SetupError("the test was answered, but nobody has said that it was on their own phone. Ask the person, and only after a yes run: blip test --seen");
  }
  if (config.test !== "seen") throw new SetupError("the setup is not finished. Run: blip setup");
  return config;
}

/** True if other users of this computer could read the keys. */
export const isExposed = (dir = configDir()): boolean => (statSync(configFile(dir)).mode & 0o077) !== 0;

export const saveConfig = (config: Config, dir = configDir()): void => writePrivate(dir, "config.json", config);

/** Undefined if there is none or it is unusable. */
export function readPrivate(dir: string, name: string): unknown {
  try {
    return JSON.parse(readFileSync(join(dir, name), "utf8"));
  } catch {
    return undefined;
  }
}

export function writePrivate(dir: string, name: string, value: object): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeAtomic(join(dir, name), JSON.stringify(value, null, 2) + "\n", 0o600);
}

/** The relay for the next pairing. A paired phone keeps the relay it was paired with. */
export function chosenRelay(dir = configDir(), env = process.env): string | undefined {
  const saved = env.BLIP_RELAY || (readPrivate(dir, "relay.json") as { relay?: unknown } | undefined)?.relay;
  return typeof saved === "string" ? parseRelay(saved) : undefined;
}
export const saveRelay = (relay: string, dir = configDir()): void => writePrivate(dir, "relay.json", { relay });

export function writeAtomic(file: string, data: string, mode: number): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, data, { mode, flag: "wx" });
    chmodSync(temp, mode); // the umask may have removed bits
    renameSync(temp, file);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/** Accepts "relay.example.com" or a URL and returns the origin. Plain http only inside a private network. */
export function parseRelay(input: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new SetupError("that is not a relay address");
  }
  const scheme = { "https:": "https", "wss:": "https", "http:": "http", "ws:": "http" }[url.protocol];
  if (!scheme || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new SetupError("the relay address must look like https://relay.example.com");
  }
  if (scheme === "http" && !isPrivate(url.hostname)) throw new SetupError("a relay outside the local network needs https");
  return `${scheme}://${url.host}`;
}

const isPrivate = (host: string): boolean =>
  host === "localhost" ||
  host === "[::1]" ||
  host.endsWith(".local") ||
  /^(127|10)(\.\d+){3}$/.test(host) ||
  /^192\.168(\.\d+){2}$/.test(host) ||
  /^172\.(1[6-9]|2\d|3[01])(\.\d+){2}$/.test(host);
