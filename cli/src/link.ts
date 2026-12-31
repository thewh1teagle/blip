import WebSocket from "ws";
import { type RelayFrame, wsUrl } from "./protocol.ts";

const PING_MS = 25_000;
const PONG_MS = 10_000;
const FIRST_RETRY_MS = 300;
const LAST_RETRY_MS = 15_000;

/** The relay refused; trying again will not help. */
export class RelayError extends Error {}
/** 401 or 403: the relay knows this room by another token. */
export class TokenRefused extends RelayError {}

interface Pending {
  frames: string[];
  sent: boolean;
  resolve: () => void;
  reject: (e: Error) => void;
}

/**
 * One host connection. It reconnects by itself and sends a message again, with the same id, until the relay says "ok".
 * Several may be open at once, one per blip process: the relay gives each of them every message.
 */
export class HostLink {
  peer = false;
  private relay: string;
  private room: string;
  private token: string;
  private onMessage: (id: string, body: string) => void;
  private ws?: WebSocket;
  private ready = false;
  private closed = false;
  private retry = FIRST_RETRY_MS;
  private retryTimer?: NodeJS.Timeout;
  private pending = new Map<string, Pending>();
  private hello = Promise.withResolvers<void>();
  private fatal?: Error;

  constructor(o: { relay: string; room: string; token: string; onMessage?: (id: string, body: string) => void }) {
    this.relay = o.relay;
    this.room = o.room;
    this.token = o.token;
    this.onMessage = o.onMessage ?? (() => {});
    this.hello.promise.catch(() => {});
    this.connect();
  }

  /** Resolves on the first hello, rejects if the relay refuses. Pends while it is unreachable. */
  connected(): Promise<void> {
    return this.hello.promise;
  }

  /** Resolves when the relay has stored the message. */
  send(id: string, exp: number, body: string): Promise<void> {
    return this.request(id, [{ t: "msg", id, exp, body }]);
  }

  /**
   * Acks the pairing message and replaces the token of the room, in this order on one connection. Resolves when the
   * relay has the new token. If that "ok" gets lost, the next connection fails with TokenRefused.
   */
  rekey(pairedId: string, id: string, hash: string): Promise<void> {
    return this.request(id, [
      { t: "ack", id: pairedId },
      { t: "rekey", id, hash },
    ]);
  }

  private request(id: string, frames: object[]): Promise<void> {
    if (this.fatal) return Promise.reject(this.fatal);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    promise.catch(() => {});
    const p: Pending = { frames: frames.map((f) => JSON.stringify(f)), sent: false, resolve, reject };
    this.pending.set(id, p);
    if (this.ready) this.transmit(p);
    return promise;
  }

  /** True if the relay may have the message although it has not said so. */
  maybeSent(id: string): boolean {
    return this.pending.get(id)?.sent ?? false;
  }

  /** Stop sending a message again. */
  forget(id: string): void {
    this.pending.delete(id);
  }

  ack(id: string): void {
    if (this.ready) this.ws!.send(JSON.stringify({ t: "ack", id }));
  }

  /** Flushes what was sent and closes. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return;
    if (ws.readyState !== WebSocket.OPEN) return ws.terminate();
    await new Promise<void>((done) => {
      const timer = setTimeout(() => ws.terminate(), 1000);
      ws.once("close", () => {
        clearTimeout(timer);
        done();
      });
      ws.close(1000);
    });
  }

  private transmit(p: Pending): void {
    p.sent = true;
    for (const frame of p.frames) this.ws!.send(frame);
  }

  private connect(): void {
    const ws = new WebSocket(wsUrl(this.relay, this.room), {
      headers: { Authorization: `Bearer ${this.token}` },
      handshakeTimeout: 10_000,
      maxPayload: 1024 * 1024,
    });
    this.ws = ws;
    let ping: NodeJS.Timeout | undefined;
    let pong: NodeJS.Timeout | undefined;

    ws.on("open", () => {
      ping = setInterval(() => {
        ws.send("ping");
        pong ??= setTimeout(() => ws.terminate(), PONG_MS);
      }, PING_MS);
    });
    ws.on("message", (data) => {
      const text = data.toString();
      if (text === "pong") {
        clearTimeout(pong);
        pong = undefined;
        return;
      }
      let frame: RelayFrame;
      try {
        frame = JSON.parse(text);
      } catch {
        return;
      }
      if (frame && typeof frame === "object") this.receive(frame);
    });
    ws.on("unexpected-response", (req, res) => {
      const status = res.statusCode ?? 0;
      req.destroy();
      if (status === 401 || status === 403) this.fail(new TokenRefused("the relay rejected this pairing. Run: blip pair --replace"));
      else if (status === 400 || status === 404) this.fail(new RelayError("this address does not answer like a blip relay"));
      ws.terminate();
    });
    ws.on("error", () => {}); // "close" follows
    ws.on("close", () => {
      clearInterval(ping);
      clearTimeout(pong);
      this.ready = false;
      this.peer = false;
      if (this.closed || this.fatal) return;
      this.retryTimer = setTimeout(() => this.connect(), this.retry * (0.75 + Math.random() / 2));
      this.retry = Math.min(this.retry * 2, LAST_RETRY_MS);
    });
  }

  private receive(f: RelayFrame): void {
    if (f.t === "hello") {
      if (f.v !== 1) return this.fail(new RelayError("the relay speaks a newer protocol. Update blip"));
      this.ready = true;
      this.retry = FIRST_RETRY_MS;
      this.peer = f.peer === true;
      for (const p of this.pending.values()) this.transmit(p);
      this.hello.resolve();
    } else if (f.t === "peer") {
      this.peer = f.online === true;
    } else if (f.t === "ok") {
      this.pending.get(f.id)?.resolve();
      this.pending.delete(f.id);
    } else if (f.t === "err") {
      const why = { full: "too many messages are waiting for the phone", expired: "the message had already expired. Is the clock right?", too_big: "the message is too big" }[f.code];
      const error = new RelayError(why ?? "the relay did not understand the message");
      for (const [id, p] of f.id ? [[f.id, this.pending.get(f.id)] as const] : [...this.pending]) {
        p?.reject(error);
        this.pending.delete(id);
      }
    } else if (f.t === "msg" && typeof f.id === "string" && typeof f.body === "string") {
      this.onMessage(f.id, f.body);
    }
  }

  private fail(error: Error): void {
    this.fatal = error;
    this.hello.reject(error);
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    this.ws?.terminate();
  }
}
