# Blip relay

A small Cloudflare Worker that passes encrypted messages between a computer and a phone, and keeps them while one side is away. One Durable Object per pairing. The protocol is in [`docs/protocol.md`](../docs/protocol.md).

    bun install
    bun run dev      # local relay on port 8787
    bun run test     # against a real local Worker
    BLIP_RELAY=https://… bun run test   # against a deployed relay
    bun run deploy   # needs `bunx wrangler login`

Set `APK_URL` in `wrangler.toml` to the APK that the pairing page should offer.
