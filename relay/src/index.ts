import { page } from "./page";
import type { Room } from "./room";

export { Room } from "./room";

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  APK_URL: string;
}

const ROOM = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes, base64url

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    if (url.pathname === "/v1/health") return Response.json({ ok: true, protocol: 1 });
    if (url.pathname === "/p") return page(env.APK_URL);

    let room: string | null = null;
    if (url.pathname === "/v1/ws") room = url.searchParams.get("room");
    if (parts[0] === "v1" && parts[1] === "blob" && parts.length === 4) room = parts[2];
    if (!room || !ROOM.test(room)) return new Response("not found", { status: 404 });

    // Refused here, so that a request without a token never creates a room.
    if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(request.headers.get("Authorization") ?? "")) {
      return new Response("unauthorized", { status: 401 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
