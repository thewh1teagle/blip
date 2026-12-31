import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { Config } from "./config.ts";
import { HostLink, RelayError } from "./link.ts";
import * as p from "./protocol.ts";

const DEFAULT_ACCEPT_MS = 20_000;

export interface Question {
  text: string;
  choices?: string[];
  multi?: boolean;
  reply?: boolean;
  images?: string[]; // paths
  audio?: string[]; // paths
  links?: p.Link[];
  urgent?: boolean;
  confirm?: boolean;
  sound?: p.Sound;
  sender?: string;
}

export type AskResult =
  | { status: "answered"; choice: string | string[]; text: string; audio?: { data: Buffer; type: string } }
  | { status: "timeout" }
  | { status: "cancelled" }
  | { status: "failed"; reason: string };

export type NotifyResult = { status: "accepted"; phoneOnline: boolean } | { status: "unknown" } | { status: "failed"; reason: string };

export interface Options {
  timeoutMs: number;
  /** How long the relay may take to accept the message. A question without it keeps trying until its deadline. */
  acceptMs?: number;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

/** A problem with what the user typed. */
export class UsageError extends Error {}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
};

interface LocalFile {
  id: string;
  type: string;
  data: Buffer;
}

function readFiles(paths: string[] | undefined, kind: "image" | "audio"): LocalFile[] {
  return (paths ?? []).map((path) => {
    const type = TYPES[extname(path).toLowerCase()];
    if (!type?.startsWith(`${kind}/`)) throw new UsageError(`${basename(path)}: not a supported ${kind} file`);
    try {
      if (statSync(path).size > p.MAX_BLOB - p.SEAL_OVERHEAD) throw new UsageError(`${basename(path)}: larger than 10 MB`);
      return { id: p.newId(), type, data: readFileSync(path) };
    } catch (e) {
      if (e instanceof UsageError) throw e;
      throw new UsageError(`${basename(path)}: cannot read it (${(e as NodeJS.ErrnoException).code})`);
    }
  });
}

function prepare(q: Question) {
  const images = readFiles(q.images, "image");
  const audio = readFiles(q.audio, "audio");
  const refs = (files: LocalFile[]) => (files.length ? files.map((f) => ({ blob: f.id, type: f.type })) : undefined);
  const ask: p.Ask = { kind: "ask", ...q, images: refs(images), audio: refs(audio), open: q.links?.[0]?.url, ts: Date.now() };
  const plain = Buffer.from(JSON.stringify(ask));
  if (Math.ceil(((plain.length + p.SEAL_OVERHEAD) * 4) / 3) > p.MAX_BODY) throw new UsageError("the text is too long");
  return { plain, files: [...images, ...audio] };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });

/** Runs a file request until the relay gives a final answer. */
async function request(url: string, init: RequestInit, token: string, signal: AbortSignal): Promise<Response> {
  for (let wait = 300; ; wait = Math.min(wait * 2, 5000)) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal });
      if (response.status < 500 || response.status === 507) return response;
    } catch {
      // Network trouble: try again until the signal says stop.
    }
    await sleep(wait, signal);
  }
}

async function upload(config: Config, keys: p.Keys, files: LocalFile[], signal: AbortSignal): Promise<void> {
  await Promise.all(
    files.map(async (f) => {
      const body = new Uint8Array(p.seal(keys, "h2p", config.room, f.id, f.data));
      const { status } = await request(p.blobUrl(config.relay, config.room, f.id), { method: "PUT", body }, keys.token, signal);
      if (status === 507) throw new RelayError("the relay has no room for more files today");
      // 409: an earlier attempt arrived although its answer was lost.
      if (status !== 409 && (status < 200 || status > 299)) throw new RelayError(`the relay refused a file (${status})`);
    }),
  );
}

async function download(config: Config, keys: p.Keys, ref: { blob: string; sha256: string }, signal: AbortSignal): Promise<Buffer> {
  const response = await request(p.blobUrl(config.relay, config.room, ref.blob), {}, keys.token, signal);
  if (!response.ok) throw new Error(`the voice reply is not on the relay (${response.status})`);
  const data = p.open(keys, "p2h", config.room, ref.blob, Buffer.from(await response.arrayBuffer()));
  if (!p.matchesHash(data, ref.sha256)) throw new Error("the voice reply does not match its signature");
  return data;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Sends a message that needs no answer. */
export async function notify(config: Config, q: Question, o: Options): Promise<NotifyResult> {
  const { plain, files } = prepare(q);
  const { keys } = config;
  const id = p.newId();
  const signals = [AbortSignal.timeout(o.acceptMs ?? DEFAULT_ACCEPT_MS), ...(o.signal ? [o.signal] : [])];
  const stop = AbortSignal.any(signals);
  const link = new HostLink({ relay: config.relay, room: config.room, token: keys.token });
  const stopped = Promise.withResolvers<"stopped">();
  stop.addEventListener("abort", () => stopped.resolve("stopped"));
  try {
    const sending = (async () => {
      await upload(config, keys, files, stop);
      await link.send(id, Date.now() + o.timeoutMs, p.encodeBody(p.seal(keys, "h2p", config.room, id, plain)));
      return "accepted" as const;
    })();
    sending.catch(() => {});
    if ((await Promise.race([sending, stopped.promise])) === "accepted") return { status: "accepted", phoneOnline: link.peer };
    return link.maybeSent(id) ? { status: "unknown" } : { status: "failed", reason: "cannot reach the relay" };
  } catch (e) {
    return { status: "failed", reason: stop.aborted ? "cannot reach the relay" : message(e) };
  } finally {
    await link.close();
  }
}

/**
 * Sends a question and waits for its answer. Only a verified answer that arrives before the deadline gives "answered";
 * every other path gives another status, which callers must treat as no.
 */
export async function ask(config: Config, q: Question, o: Options): Promise<AskResult> {
  const exp = Date.now() + o.timeoutMs;
  const { plain, files } = prepare(q);
  const { keys } = config;
  const log = o.log ?? (() => {});
  const id = p.newId();
  const result = Promise.withResolvers<AskResult>();
  const stop = new AbortController();
  let state: "open" | "answering" | "closed" = "open";
  let sent = false;

  const finish = (r: AskResult) => {
    if (state === "closed") return;
    state = "closed";
    stop.abort();
    result.resolve(r);
  };

  const accept = async (message_: string, answer: p.Answer) => {
    let audio: { data: Buffer; type: string } | undefined;
    if (answer.audio) {
      try {
        audio = { data: await download(config, keys, answer.audio, stop.signal), type: answer.audio.type };
      } catch (e) {
        if (state !== "closed") link.ack(message_);
        // The recording may say "yes, but": without it the answer is not usable.
        return finish({ status: "failed", reason: message(e) });
      }
    }
    if (state === "closed") return;
    if (Date.now() >= exp) return finish({ status: "timeout" });
    link.ack(message_);
    finish({ status: "answered", choice: answer.choice, text: answer.text, audio });
  };

  const onMessage = (mid: string, body: string) => {
    let content: Record<string, unknown>;
    try {
      content = p.parseMessage(p.open(keys, "p2h", config.room, mid, p.decodeBody(body)));
    } catch {
      return link.ack(mid); // useless to every host
    }
    if (p.answeredRequest(content) !== id) return; // another blip process is waiting for it
    if (state !== "open") return; // the first valid answer counts; a repeat is acked with it or expires
    if (Date.now() >= exp) return finish({ status: "timeout" });
    let answer: p.Answer;
    try {
      answer = p.verifyAnswer(content, id, plain, config.phone);
    } catch (e) {
      log(`ignored an answer: ${message(e)}`);
      return link.ack(mid);
    }
    state = "answering";
    void accept(mid, answer);
  };

  const link = new HostLink({ relay: config.relay, room: config.room, token: keys.token, onMessage });
  const cancel = () => finish({ status: "cancelled" });
  o.signal?.addEventListener("abort", cancel);
  if (o.signal?.aborted) cancel();
  // Checks the wall clock, because timers stand still while a laptop sleeps.
  const clock = setInterval(() => {
    if (Date.now() >= exp) finish({ status: "timeout" });
  }, Math.min(500, Math.max(20, o.timeoutMs / 10)));
  const acceptTimer =
    o.acceptMs === undefined
      ? undefined
      : setTimeout(() => {
          if (!sent) finish({ status: "failed", reason: "the relay did not accept the question" });
        }, o.acceptMs);

  try {
    void (async () => {
      try {
        await upload(config, keys, files, stop.signal);
        if (state !== "open") return;
        await link.send(id, exp, p.encodeBody(p.seal(keys, "h2p", config.room, id, plain)));
        sent = true;
        if (state === "open") log(link.peer ? "sent, waiting for the answer" : "sent, but the phone is offline now. Waiting");
      } catch (e) {
        finish({ status: "failed", reason: message(e) });
      }
    })();
    const r = await result.promise;
    if (r.status !== "answered" && r.status !== "timeout" && (sent || link.maybeSent(id))) await withdraw(config, keys, link, id, exp);
    return r;
  } finally {
    clearInterval(clock);
    clearTimeout(acceptTimer);
    o.signal?.removeEventListener("abort", cancel);
    await link.close();
  }
}

/** Best effort: takes the buttons away on the phone. An answer that comes anyway finds nobody waiting. */
async function withdraw(config: Config, keys: p.Keys, link: HostLink, req: string, exp: number): Promise<void> {
  link.forget(req);
  const id = p.newId();
  const plain = Buffer.from(JSON.stringify({ kind: "cancel", req }));
  const sending = link.send(id, exp, p.encodeBody(p.seal(keys, "h2p", config.room, id, plain))).catch(() => {});
  await Promise.race([sending, sleep(1500, new AbortController().signal)]);
}
