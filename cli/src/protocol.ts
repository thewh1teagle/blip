// Protocol v1 (docs/protocol.md): the wire format and all the cryptography. Nothing else in the CLI touches either.
import { createCipheriv, createDecipheriv, createECDH, createHash, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";

export const MAX_BODY = 256 * 1024; // characters of base64url
export const MAX_BLOB = 10 * 1024 * 1024; // encrypted bytes
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const NONCE = 12;
const TAG = 16;
export const SEAL_OVERHEAD = NONCE + TAG;

export type Direction = "h2p" | "p2h";
/** All base64url, 32 bytes each. */
export interface Keys {
  token: string;
  h2p: string;
  p2h: string;
}
export interface FileRef {
  blob: string;
  type: string;
}
export interface Link {
  url: string; // http or https
  label?: string;
}
export const MAX_LINKS = 3;
export const MAX_LABEL = 25;
/** What happened. The phone decides how that sounds. */
export const SOUNDS = ["done", "failed", "question"] as const;
export type Sound = (typeof SOUNDS)[number];

export interface Ask {
  kind: "ask";
  text: string;
  ts: number;
  choices?: string[];
  multi?: boolean;
  reply?: boolean;
  images?: FileRef[];
  audio?: FileRef[];
  links?: Link[];
  /** The first of `links`, for apps before 0.1.7. */
  open?: string;
  urgent?: boolean;
  confirm?: boolean;
  /** Without it the phone takes `question` for a question and `done` for the rest. */
  sound?: Sound;
  sender?: string;
}
export interface Phone {
  name: string;
  key: string;
  confirmKey: string;
}
export interface Answer {
  choice: string | string[];
  text: string;
  audio?: FileRef & { sha256: string };
}
export type RelayFrame =
  | { t: "hello"; v: number; peer: boolean }
  | { t: "msg"; id: string; exp: number; body: string }
  | { t: "ok"; id: string }
  | { t: "delivered"; id: string }
  | { t: "peer"; online: boolean }
  | { t: "err"; id?: string; code: string };

const b64 = (data: Buffer): string => data.toString("base64url");
const unb64 = (text: string): Buffer => Buffer.from(text, "base64url");
const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("base64url");

export const newRoom = (): string => b64(randomBytes(16));
export const newKey = (): string => b64(randomBytes(32));
export const newId = (): string => b64(randomBytes(16));

function deriveKeys(secret: Buffer, salt: Buffer): Keys {
  const derive = (info: string) => b64(Buffer.from(hkdfSync("sha256", secret, salt, info, 32)));
  return { token: derive("blip/auth"), h2p: derive("blip/h2p"), p2h: derive("blip/p2h") };
}

/** Protect the pairing itself. Everybody who sees the QR can derive them. */
export const pairingKeys = (key: string): Keys => deriveKeys(unb64(key), Buffer.alloc(0));

export function newEcdh(): { ecdh: string; ecdhPrivate: string } {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  return { ecdh: b64(pair.getPublicKey()), ecdhPrivate: b64(pair.getPrivateKey()) };
}

/** Protect everything after the pairing. Throws if the other public key is not a point on the curve. */
export function sessionKeys(ecdhPrivate: string, otherPublic: string, key: string): Keys {
  const point = unb64(otherPublic);
  if (point.length !== 65) throw new Error("not an uncompressed P-256 point");
  const own = createECDH("prime256v1");
  own.setPrivateKey(unb64(ecdhPrivate));
  return deriveKeys(own.computeSecret(point), unb64(key));
}

/** What the relay keeps of a token. */
export const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");

const aad = (room: string, id: string, dir: Direction) => Buffer.from(`${room}|${id}|${dir}`);

/** nonce + ciphertext + tag. The nonce is a parameter only for the test vectors. */
export function seal(keys: Keys, dir: Direction, room: string, id: string, plain: Buffer, nonce = randomBytes(NONCE)): Buffer {
  const cipher = createCipheriv("aes-256-gcm", unb64(keys[dir]), nonce);
  cipher.setAAD(aad(room, id, dir));
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** Throws if the data was not sealed with this key for this room, id and direction. */
export function open(keys: Keys, dir: Direction, room: string, id: string, sealed: Buffer): Buffer {
  if (sealed.length < SEAL_OVERHEAD) throw new Error("too short");
  const decipher = createDecipheriv("aes-256-gcm", unb64(keys[dir]), sealed.subarray(0, NONCE), { authTagLength: TAG });
  decipher.setAAD(aad(room, id, dir));
  decipher.setAuthTag(sealed.subarray(-TAG));
  return Buffer.concat([decipher.update(sealed.subarray(NONCE, -TAG)), decipher.final()]);
}

export const encodeBody = (sealed: Buffer): string => b64(sealed);
export const decodeBody = (body: string): Buffer => unb64(body);

export function pairingLink(p: { relay: string; room: string; key: string; ecdh: string; name: string }): string {
  const data = JSON.stringify({ v: 1, relay: p.relay, room: p.room, key: p.key, ecdh: p.ecdh, name: p.name });
  return `${p.relay}/p#${b64(Buffer.from(data))}`;
}

export const wsUrl = (relay: string, room: string): string => `${relay.replace(/^http/, "ws")}/v1/ws?room=${room}&role=host`;
export const blobUrl = (relay: string, room: string, id: string): string => `${relay}/v1/blob/${room}/${id}`;

function p256(spki: string) {
  const key = createPublicKey({ key: unb64(spki), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("not a P-256 key");
  return key;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Phone to host plaintext. Throws if it is not a JSON object. */
export function parseMessage(plain: Buffer): Record<string, unknown> {
  const message: unknown = JSON.parse(plain.toString("utf8"));
  if (!isObject(message)) throw new Error("not an object");
  return message;
}

/** Returns undefined for any other message. Throws if the signing keys are unusable; sessionKeys() checks the ECDH key. */
export function readPaired(message: Record<string, unknown>): { phone: Phone; ecdh: string } | undefined {
  if (message.kind !== "paired") return undefined;
  const { name, ecdh, key, confirmKey } = message;
  if (typeof ecdh !== "string" || typeof key !== "string" || typeof confirmKey !== "string") throw new Error("a key is missing");
  p256(key);
  p256(confirmKey);
  if (key === confirmKey) throw new Error("both keys are the same");
  return { phone: { name: typeof name === "string" ? name.slice(0, 100) : "Phone", key, confirmKey }, ecdh };
}

/** The question an answer claims to be for. Not verified: use it only to decide whose answer it is. */
export function answeredRequest(message: Record<string, unknown>): string | undefined {
  if (message.kind !== "answer" || typeof message.signed !== "string") return undefined;
  try {
    const signed: unknown = JSON.parse(message.signed);
    return isObject(signed) && typeof signed.req === "string" ? signed.req : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks an answer against the question that was sent, `question` being its exact plaintext bytes.
 * Throws with the reason unless everything is right. The caller still has to check that the question is open.
 */
export function verifyAnswer(message: Record<string, unknown>, id: string, question: Buffer, phone: Phone): Answer {
  const { signed, sig } = message;
  if (message.kind !== "answer" || typeof signed !== "string" || typeof sig !== "string") throw new Error("malformed answer");
  const ask = JSON.parse(question.toString("utf8")) as Ask;
  const key = p256(ask.confirm ? phone.confirmKey : phone.key);
  if (!verify("sha256", Buffer.from(signed), { key, dsaEncoding: "der" }, unb64(sig))) {
    throw new Error(ask.confirm ? "not signed with the fingerprint key" : "bad signature");
  }
  const a: unknown = JSON.parse(signed);
  if (!isObject(a)) throw new Error("malformed answer");
  if (a.req !== id) throw new Error("answer to another question");
  if (a.reqHash !== sha256(question)) throw new Error("answer to a different text");

  const text = a.text ?? "";
  if (typeof text !== "string") throw new Error("malformed text");
  const answer: Answer = { choice: readChoice(a.choice, ask), text };
  if (a.audio !== undefined && a.audio !== null) {
    const audio = a.audio;
    if (!isObject(audio) || typeof audio.blob !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(audio.blob) || typeof audio.sha256 !== "string") {
      throw new Error("malformed voice reply");
    }
    answer.audio = { blob: audio.blob, type: typeof audio.type === "string" ? audio.type : "", sha256: audio.sha256 };
  }
  if (isEmpty(answer.choice) && !answer.text && !answer.audio && !ask.multi) throw new Error("empty answer");
  return answer;
}

const isEmpty = (choice: string | string[]) => choice.length === 0;

function readChoice(value: unknown, ask: Ask): string | string[] {
  const offered = ask.choices ?? [];
  const known = (c: unknown): c is string => typeof c === "string" && (offered.includes(c) || (c === "other" && !!ask.reply));
  if (ask.multi) {
    if (!Array.isArray(value) || !value.every(known) || new Set(value).size !== value.length) throw new Error("not one of the choices");
    return value;
  }
  if (known(value)) return value;
  // A free reply without a button. Next to buttons it is reported as "other", so that it cannot pass for one of them.
  if (ask.reply && (value === "" || value === undefined || value === null)) return offered.length ? "other" : "";
  throw new Error("not one of the choices");
}

export const matchesHash = (data: Buffer, hash: string): boolean => sha256(data) === hash;
