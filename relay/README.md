# Blip relay

A small Cloudflare Worker that passes encrypted messages between a computer and a phone, and keeps them while one side is away. One Durable Object per pairing. The protocol is in [`docs/protocol.md`](../docs/protocol.md).

    bun install
    bun run dev      # local relay on port 8787, only for this computer
    bun run test     # against a real local Worker
    BLIP_RELAY=https://… bun run test   # against a deployed relay
    bun run deploy   # needs `bunx wrangler login`

Node 22.19 or later is needed. To reach the local relay from a phone in your network, run `bunx wrangler dev --ip 0.0.0.0 --port 8787`. Then everybody in that network can reach it.

After `bun run deploy`, the pairing page has no button to get the app. To add it, set `APK_URL` in `wrangler.toml` to `https://github.com/thewh1teagle/blip/releases/latest/download/blip.apk` before you deploy. `blip relay deploy` does this by itself.
