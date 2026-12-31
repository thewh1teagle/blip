import assert from "node:assert/strict";
import { createECDH, createHash } from "node:crypto";
import { test } from "node:test";
import { parseRelay } from "../src/config.ts";
import * as p from "../src/protocol.ts";

// Copied from docs/protocol.md
const v = {
  key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  room: "ZGVmZ2hpamtsbW5vcHFycw",
  token: "xXkx_v3JDsLNrBvCYkCTdme_Y5eS_-QMOwgKqbxO2e0",
  h2p: "GejY6V5r5buivvLpGZam_Uz7e3uglZZuuI9sF9XzqPw",
  p2h: "ZyfpBKSxsd98IGd28YkWblGPQPqIetV20dJQwLRLtRs",
  id: "01JGTESTMESSAGE0000000001",
  nonce: "yMnKy8zNzs_Q0dLT",
  plain: '{"kind":"ask","text":"Deploy? שלום"}',
  body: "yMnKy8zNzs_Q0dLTs5gQRMuTODT2i9hPiWOFk1IJWLzjTMbfyfPhXd-CLXki9PPZ7uXItKlFxjyE_gqeQdCJ4E-adNk",
  reqHash: "mz4s8awau4D-BEFhsIKcAOvvrnLQ78e9GnD2L3_9q3o",
  ecdh: {
    hostPrivate: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
    hostPublic: "BFFcPW6545a5BNP-yn9U_c0MwemXvzddylFa0KbDtANfRTa-OlDzGPv5pUdZAqIhUCvvDVfgjFOyzApW8X2fk1Q",
    phonePrivate: "ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A",
    phonePublic: "BB8UAUa_sbJR-E9N2-DUzc_Xev2YSpUg41eUAh-DErue7JlaCLH6dwTfPcwLUKlmUmP7dxH5X5-KRJxQluR8iSs",
    shared: "T-JDkI83iqHCppU4gi5u2QjDIl2GkldVB8ZJkBJFFQo",
  },
  session: {
    token: "qztJd-HDGKqiD21RfoKKs9WNQ8rsLP_XQDtGkhbtl2c",
    h2p: "BzNdqgUtEvINVDEnH7NcQ2QtrAIF103EEm65Mygjfow",
    p2h: "m5kBcfyUBlN7_DfPcV4OK_VP_uAeIbhdza5b64b1L9Q",
  },
};

test("vectors: pairing keys", () => {
  assert.deepEqual(p.pairingKeys(v.key), { token: v.token, h2p: v.h2p, p2h: v.p2h });
});

test("vectors: ECDH and session keys, from both sides", () => {
  for (const [secret, own, other] of [
    [v.ecdh.hostPrivate, v.ecdh.hostPublic, v.ecdh.phonePublic],
    [v.ecdh.phonePrivate, v.ecdh.phonePublic, v.ecdh.hostPublic],
  ]) {
    const side = createECDH("prime256v1");
    side.setPrivateKey(Buffer.from(secret, "base64url"));
    assert.equal(side.getPublicKey().toString("base64url"), own);
    assert.equal(side.computeSecret(Buffer.from(other, "base64url")).toString("base64url"), v.ecdh.shared);
    assert.deepEqual(p.sessionKeys(secret, other, v.key), v.session);
  }
});

test("a phone key that is not on the curve is refused", () => {
  const off = Buffer.from(v.ecdh.phonePublic, "base64url");
  off[64] ^= 1;
  assert.throws(() => p.sessionKeys(v.ecdh.hostPrivate, off.toString("base64url"), v.key));
  assert.throws(() => p.sessionKeys(v.ecdh.hostPrivate, "", v.key));
});

test("vectors: seal, open and request hash", () => {
  const k = p.pairingKeys(v.key);
  const sealed = p.seal(k, "h2p", v.room, v.id, Buffer.from(v.plain), Buffer.from(v.nonce, "base64url"));
  assert.equal(p.encodeBody(sealed), v.body);
  assert.equal(p.open(k, "h2p", v.room, v.id, p.decodeBody(v.body)).toString(), v.plain);
  assert.equal(createHash("sha256").update(v.plain).digest("base64url"), v.reqHash);
  assert.ok(p.matchesHash(Buffer.from(v.plain), v.reqHash));
});

test("a body opens only with its own id, room and direction", () => {
  const k = p.pairingKeys(v.key);
  const body = p.decodeBody(v.body);
  assert.throws(() => p.open(k, "h2p", v.room, "01JGTESTMESSAGE0000000002", body));
  assert.throws(() => p.open(k, "h2p", p.newRoom(), v.id, body));
  assert.throws(() => p.open(k, "p2h", v.room, v.id, body));
  assert.throws(() => p.open(k, "h2p", v.room, v.id, body.subarray(0, 20)));
});

test("the pairing link keeps everything secret behind the #", () => {
  const data = { relay: "https://relay.example", room: v.room, key: v.key, ecdh: v.ecdh.hostPublic, name: "laptop" };
  const [before, after] = p.pairingLink(data).split("#");
  assert.equal(before, "https://relay.example/p");
  assert.deepEqual(JSON.parse(Buffer.from(after, "base64url").toString()), { v: 1, ...data });
});

test("relay addresses", () => {
  assert.equal(parseRelay("relay.example.com"), "https://relay.example.com");
  assert.equal(parseRelay("wss://relay.example.com/"), "https://relay.example.com");
  assert.equal(parseRelay("ws://localhost:8787"), "http://localhost:8787");
  for (const bad of ["http://relay.example.com", "ws://10.example.com", "https://u:p@relay.example", "https://relay.example/x", "ftp://relay.example", ""]) {
    assert.throws(() => parseRelay(bad), bad);
  }
});
