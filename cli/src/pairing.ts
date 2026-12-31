// Pairing in two steps, so that an agent does not have to keep a command open while the person scans.
// start() claims a room and makes the QR; wait() connects again and collects the phone's keys, which the relay kept.
//
// pairing.json in the config directory makes every step resumable:
//   without `found`  the QR is out and no phone has answered. It expires.
//   with `found`     the phone's keys are saved, but the relay has not confirmed the session token. It does not expire:
//                    the phone may already have moved on, so only finishing or an explicit new pairing removes it.
// The pairing key and the ECDH private key exist only in this file, which is deleted once the token is confirmed.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Config, loadConfig, readPrivate, saveConfig, SetupError, writePrivate } from "./config.ts";
import { HostLink, RelayError, TokenRefused } from "./link.ts";
import * as p from "./protocol.ts";
import { writeQr } from "./qr.ts";

const FILE = "pairing.json";
const CONNECT_MS = 15_000;

export interface Pairing {
  relay: string;
  room: string;
  key: string;
  ecdh: string;
  ecdhPrivate: string;
  name: string;
  expires: number;
  png?: string;
  found?: { messageId: string; phone: p.Phone; keys: p.Keys };
}

export class Interrupted extends Error {}
export class TimedOut extends Error {}

/** Text from the phone, safe to print in a terminal. */
export const printable = (text: string): string => text.replace(/\p{C}/gu, "");

export async function within<T>(work: Promise<T>, ms: number, error: Error, signal?: AbortSignal): Promise<T> {
  const failed = Promise.withResolvers<never>();
  const timer = setTimeout(() => failed.reject(error), ms);
  const abort = () => failed.reject(new Interrupted("interrupted"));
  signal?.addEventListener("abort", abort);
  if (signal?.aborted) abort();
  try {
    return await Promise.race([work, failed.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** The unfinished pairing. An expired one is removed, together with its picture. */
export function pending(dir: string): Pairing | undefined {
  const state = readPrivate(dir, FILE) as Pairing | undefined;
  if (!state) return undefined;
  if (state.found || state.expires > Date.now()) return state;
  discard(dir, state);
  return undefined;
}

function removePicture(state: Pairing | undefined): void {
  if (!state?.png) return;
  const folder = dirname(state.png);
  if (basename(folder).startsWith("blip-pair-")) rmSync(folder, { recursive: true, force: true });
}

function discard(dir: string, state: Pairing | undefined): void {
  removePicture(state);
  rmSync(join(dir, FILE), { force: true });
}

/** The content of the QR. It is a secret: never print it as text. */
export const linkOf = (state: Pairing): string => p.pairingLink(state);

/** Starts a pairing, or returns the unfinished one. `replace` gives up one that already has a phone. */
export async function start(
  dir: string,
  relay: string,
  o: { validMs: number; picture: boolean; replace?: boolean; signal?: AbortSignal },
): Promise<Pairing> {
  let state = pending(dir);
  if (state && (state.relay !== relay || (state.found && o.replace))) {
    discard(dir, state);
    state = undefined;
  }
  if (state?.found) return state;
  const fresh = !state;
  if (!state) {
    const name = hostname().replace(/\.local$/, "");
    state = { relay, room: p.newRoom(), key: p.newKey(), ...p.newEcdh(), name, expires: 0 };
    // The first token a room sees owns it, so connect before anyone can see the QR.
    const link = new HostLink({ relay, room: state.room, token: p.pairingKeys(state.key).token });
    try {
      await within(link.connected(), CONNECT_MS, new SetupError(`cannot reach ${relay}`), o.signal);
    } finally {
      await link.close();
    }
    state.expires = Date.now() + o.validMs;
  }
  // Written only when something is new: a wait() in another process may be saving the phone right now.
  if (o.picture && !(state.png && existsSync(state.png))) {
    state.png = writeQr(linkOf(state));
    writePrivate(dir, FILE, state);
  } else if (fresh) writePrivate(dir, FILE, state);
  return state;
}

/** Waits for the phone and finishes the pairing, or resumes one that was cut off. Afterwards the picture is gone. */
export async function wait(dir: string, state: Pairing, o: { timeoutMs: number; signal?: AbortSignal }): Promise<Config> {
  const end = Date.now() + o.timeoutMs;
  try {
    const found = state.found ?? (await findPhone(dir, state, o));
    return await finish(dir, state, found, Math.max(5000, end - Date.now()), o.signal);
  } catch (e) {
    // Another blip process may have finished the same pairing.
    const other = finished(dir, state.room);
    if (other) return other;
    throw e;
  } finally {
    const now = readPrivate(dir, FILE) as Pairing | undefined;
    if (now?.room === state.room && now.found) removePicture(now); // to be resumed
    else if (!now || now.room === state.room) discard(dir, now ?? state);
  }
}

function finished(dir: string, room: string): Config | undefined {
  try {
    const config = loadConfig(dir);
    return config.room === room ? config : undefined;
  } catch {
    return undefined;
  }
}

/** Waits for `paired` and saves what it says. It is acked later, in finish(). */
async function findPhone(dir: string, state: Pairing, o: { timeoutMs: number; signal?: AbortSignal }): Promise<NonNullable<Pairing["found"]>> {
  const { relay, room, key } = state;
  const keys = p.pairingKeys(key);
  const result = Promise.withResolvers<NonNullable<Pairing["found"]>>();
  result.promise.catch(() => {});
  let done = false;
  const link = new HostLink({
    relay,
    room,
    token: keys.token,
    onMessage: (messageId, body) => {
      if (done) return; // one phone per room
      let found: Pairing["found"];
      try {
        const paired = p.readPaired(p.parseMessage(p.open(keys, "p2h", room, messageId, p.decodeBody(body))));
        if (paired) found = { messageId, phone: paired.phone, keys: p.sessionKeys(state.ecdhPrivate, paired.ecdh, key) };
      } catch {
        // Not a usable pairing message.
      }
      if (!found) return link.ack(messageId);
      done = true;
      try {
        writePrivate(dir, FILE, { ...state, found });
        result.resolve(found);
      } catch (e) {
        result.reject(e);
      }
    },
  });
  link.connected().catch((e) => result.reject(e));
  try {
    writePrivate(dir, FILE, { ...state, expires: Math.max(state.expires, Date.now() + o.timeoutMs) });
    return await within(result.promise, o.timeoutMs, new TimedOut("no phone scanned the QR code in time"), o.signal);
  } finally {
    await link.close();
  }
}

/**
 * Acks `paired`, moves the room to the session token and saves the config. It can start again after a crash at any point:
 * if the relay refuses the pairing token, the change has already happened and the session token must work.
 */
async function finish(dir: string, state: Pairing, found: NonNullable<Pairing["found"]>, ms: number, signal?: AbortSignal): Promise<Config> {
  const { relay, room, key } = state;
  const { messageId, phone, keys } = found;
  const rekeyId = p.newId();
  const attempts: { token: string; confirm: (link: HostLink) => Promise<void> }[] = [
    { token: p.pairingKeys(key).token, confirm: (link) => link.rekey(messageId, rekeyId, p.tokenHash(keys.token)) },
    { token: keys.token, confirm: (link) => link.connected() },
  ];
  const slow = new SetupError("the relay did not confirm the pairing. Run the same command again to go on");
  for (const { token, confirm } of attempts) {
    const link = new HostLink({ relay, room, token });
    try {
      await within(confirm(link), ms, slow, signal);
    } catch (e) {
      if (e instanceof TokenRefused) continue;
      throw e;
    } finally {
      await link.close();
    }
    const config: Config = { v: 1, relay, room, keys, phone };
    saveConfig(config, dir);
    rmSync(join(dir, FILE), { force: true });
    removePicture(state);
    return config;
  }
  throw new RelayError("the relay knows neither key of this pairing. Run: blip pair --replace");
}

/** Leaves a small process behind that removes the picture when nobody ever calls wait(). */
export function expireLater(script: string): void {
  spawn(process.execPath, [script, "pair-expire"], { detached: true, stdio: "ignore" }).unref();
}

export async function expire(dir: string): Promise<void> {
  for (let state = pending(dir); state && !state.found; state = pending(dir)) await new Promise((r) => setTimeout(r, 1000));
}
