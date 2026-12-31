// Prints the test vectors of docs/protocol.md. Fixed inputs, never use them for a real pairing.
import { createECDH } from "node:crypto";
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as Uint8Array).toString("base64url");
const utf8 = (s: string) => new TextEncoder().encode(s);
const key = new Uint8Array(32).map((_, i) => i);
const room = b64(new Uint8Array(16).map((_, i) => 100 + i));
async function keys(input: Uint8Array, salt: Uint8Array) {
  const base = await crypto.subtle.importKey("raw", input, "HKDF", false, ["deriveBits"]);
  const derive = async (info: string) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: utf8(info) }, base, 256));
  return [await derive("blip/auth"), await derive("blip/h2p"), await derive("blip/p2h")];
}
const [auth, h2p, p2h] = await keys(key, new Uint8Array(0));
const side = (first: number) => { const e = createECDH("prime256v1"); e.setPrivateKey(new Uint8Array(32).map((_, i) => first + i)); return e; };
const [host, phone] = [side(1), side(33)];
const shared = host.computeSecret(phone.getPublicKey());
if (!shared.equals(phone.computeSecret(host.getPublicKey()))) throw new Error("the two sides disagree");
const session = await keys(shared, key);
const id = "01JGTESTMESSAGE0000000001";
const nonce = new Uint8Array(12).map((_, i) => 200 + i);
const plain = '{"kind":"ask","text":"Deploy? שלום"}';
const aes = await crypto.subtle.importKey("raw", h2p, "AES-GCM", false, ["encrypt"]);
const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: utf8(`${room}|${id}|h2p`) }, aes, utf8(plain)));
console.log(JSON.stringify({ key: b64(key), room, token: b64(auth), h2p: b64(h2p), p2h: b64(p2h), id, nonce: b64(nonce), plain, body: b64(new Uint8Array([...nonce, ...sealed])), reqHash: b64(await crypto.subtle.digest("SHA-256", utf8(plain))), ecdh: { hostPrivate: b64(host.getPrivateKey()), hostPublic: b64(host.getPublicKey()), phonePrivate: b64(phone.getPrivateKey()), phonePublic: b64(phone.getPublicKey()), shared: b64(shared) }, session: { token: b64(session[0]), h2p: b64(session[1]), p2h: b64(session[2]) } }, null, 2));
