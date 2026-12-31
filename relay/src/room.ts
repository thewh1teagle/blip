import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

type Role = "host" | "phone";

const DAY = 24 * 3600 * 1000;
const MAX_BODY = 256 * 1024;
const MAX_WAITING = 500; // messages in one direction
const MAX_AGE = 7 * DAY;
const MAX_BLOB = 10 * 1024 * 1024;
const MAX_BLOBS = 50 * 1024 * 1024; // all files of a room
const CHUNK = 1024 * 1024; // a SQLite row holds at most 2 MB
const HASH = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;

const other = (role: Role): Role => (role === "host" ? "phone" : "host");

/** One pairing: a computer and a phone. It stores and forwards ciphertext and cannot read it. */
export class Room extends DurableObject<Env> {
  private sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS auth (hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS msg (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, dest TEXT NOT NULL, exp INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE (id, dest));
      CREATE TABLE IF NOT EXISTS blob (id TEXT NOT NULL, part INTEGER NOT NULL, exp INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, part));
    `);
    // Answered by the runtime, so a quiet connection does not wake (or bill) the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    if (!(await this.allowed(request))) return new Response("forbidden", { status: 403 });
    const url = new URL(request.url);
    if (url.pathname === "/v1/ws") return this.join(request, url.searchParams.get("role"));
    const id = url.pathname.split("/")[4];
    if (!ID.test(id)) return new Response("bad id", { status: 400 });
    if (request.method === "PUT") return this.putBlob(id, request);
    if (request.method === "GET") return this.getBlob(id);
    return new Response("method not allowed", { status: 405 });
  }

  /** The first token a room sees becomes its token. Only a hash of it is kept. */
  private async allowed(request: Request): Promise<boolean> {
    const token = new TextEncoder().encode((request.headers.get("Authorization") ?? "").slice("Bearer ".length));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", token));
    const hex = [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
    const known = this.sql.exec<{ hash: string }>("SELECT hash FROM auth").toArray()[0];
    if (!known) this.sql.exec("INSERT INTO auth VALUES (?)", hex);
    return !known || known.hash === hex;
  }

  private join(request: Request, role: string | null): Response {
    if (role !== "host" && role !== "phone") return new Response("bad role", { status: 400 });
    if (request.headers.get("Upgrade") !== "websocket") return new Response("expected a websocket", { status: 426 });
    // A phone that changed networks connects again before the old connection is known to be dead.
    if (role === "phone") for (const old of this.ctx.getWebSockets("phone")) old.close(4000, "replaced");

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment(role);
    this.send(server, { t: "hello", v: 1, peer: this.open(other(role)).length > 0 });
    const waiting = this.sql.exec("SELECT id, exp, body FROM msg WHERE dest = ? AND exp > ? ORDER BY n", role, Date.now());
    for (const m of waiting) this.send(server, { t: "msg", ...m });
    if (this.open(role).length === 1) this.tell(other(role), { t: "peer", online: true });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const role = ws.deserializeAttachment() as Role;
    let m: { t?: unknown; id?: unknown; exp?: unknown; body?: unknown; hash?: unknown };
    try {
      if (typeof data !== "string") throw 0;
      m = JSON.parse(data);
      if (typeof m.id !== "string" || !ID.test(m.id)) throw 0;
    } catch {
      return this.send(ws, { t: "err", code: "bad_frame" });
    }
    const id = m.id;

    if (m.t === "ack") {
      this.sql.exec("DELETE FROM msg WHERE id = ? AND dest = ?", id, role);
      return this.tell(other(role), { t: "delivered", id });
    }
    const fail = (code: string) => this.send(ws, { t: "err", id, code });
    if (m.t === "rekey") {
      if (role !== "host") return fail("not_host");
      if (typeof m.hash !== "string" || !HASH.test(m.hash)) return fail("bad_frame");
      this.sql.exec("UPDATE auth SET hash = ?", m.hash);
      for (const s of this.ctx.getWebSockets()) if (s !== ws) s.close(4001, "rekeyed");
      return this.send(ws, { t: "ok", id });
    }
    if (m.t !== "msg" || typeof m.body !== "string" || typeof m.exp !== "number") return fail("bad_frame");
    if (m.body.length > MAX_BODY) return fail("too_big");
    const now = Date.now();
    const exp = Math.min(Math.floor(m.exp), now + MAX_AGE);
    if (!(exp > now)) return fail("expired");

    const dest = other(role);
    this.sql.exec("DELETE FROM msg WHERE exp <= ?", now);
    const { n } = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM msg WHERE dest = ?", dest).one();
    if (n >= MAX_WAITING) return fail("full");
    // A sender that lost the connection before "ok" sends the same id again.
    if (!this.sql.exec("SELECT 1 FROM msg WHERE id = ? AND dest = ?", id, dest).toArray().length) {
      this.sql.exec("INSERT INTO msg (id, dest, exp, body) VALUES (?, ?, ?, ?)", id, dest, exp, m.body);
      this.tell(dest, { t: "msg", id, exp, body: m.body });
    }
    this.send(ws, { t: "ok", id }); // sent only once the message is stored
    await this.cleanAt(exp);
  }

  webSocketClose(ws: WebSocket): void {
    const role = ws.deserializeAttachment() as Role;
    if (this.open(role).filter((s) => s !== ws).length === 0) this.tell(other(role), { t: "peer", online: false });
  }

  webSocketError(ws: WebSocket): void {
    this.webSocketClose(ws);
  }

  private async putBlob(id: string, request: Request): Promise<Response> {
    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BLOB) return new Response("too big", { status: 413 });
    const data = await request.arrayBuffer();
    if (data.byteLength === 0 || data.byteLength > MAX_BLOB) return new Response("too big or empty", { status: 413 });
    const exp = Date.now() + DAY;
    this.sql.exec("DELETE FROM blob WHERE exp <= ?", Date.now());
    const { used } = this.sql.exec<{ used: number }>("SELECT coalesce(sum(length(data)), 0) AS used FROM blob").one();
    if (used + data.byteLength > MAX_BLOBS) return new Response("room is full", { status: 507 });
    if (this.sql.exec("SELECT 1 FROM blob WHERE id = ? LIMIT 1", id).toArray().length) return new Response("exists", { status: 409 });
    for (let at = 0, part = 0; at < data.byteLength; at += CHUNK, part++) {
      this.sql.exec("INSERT INTO blob VALUES (?, ?, ?, ?)", id, part, exp, data.slice(at, at + CHUNK));
    }
    await this.cleanAt(exp);
    return new Response(null, { status: 201 });
  }

  private getBlob(id: string): Response {
    const rows = this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM blob WHERE id = ? AND exp > ? ORDER BY part", id, Date.now()).toArray();
    if (!rows.length) return new Response("not found", { status: 404 });
    return new Response(new Blob(rows.map((r) => r.data)), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
  }

  private async cleanAt(time: number): Promise<void> {
    const next = await this.ctx.storage.getAlarm();
    if (next === null || time < next) await this.ctx.storage.setAlarm(time);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    this.sql.exec("DELETE FROM msg WHERE exp <= ?", now);
    this.sql.exec("DELETE FROM blob WHERE exp <= ?", now);
    const { next } = this.sql.exec<{ next: number | null }>("SELECT min(exp) AS next FROM (SELECT exp FROM msg UNION ALL SELECT exp FROM blob)").one();
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  private open(role: Role): WebSocket[] {
    return this.ctx.getWebSockets(role).filter((s) => s.readyState === WebSocket.OPEN);
  }

  private tell(role: Role, frame: object): void {
    for (const s of this.open(role)) this.send(s, frame);
  }

  private send(ws: WebSocket, frame: object): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // The connection died; an unacked message is sent again on the next one.
    }
  }
}
