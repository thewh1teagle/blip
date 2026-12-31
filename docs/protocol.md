# Blip protocol, version 1

A computer (`host`) and a phone start from a pairing QR and agree on their own keys. A relay passes messages between them. It stores ciphertext until it is delivered and cannot read it. Both sides only connect outwards.

All base64 here is base64url without padding. All text is UTF-8. Times are milliseconds since 1970.

## Pairing

`blip setup` makes 16 random bytes `room`, 32 random bytes `key` and a P-256 key pair for ECDH, and shows this link as a QR:

    https://<relay>/p#<base64url of {"v":1,"relay":"https://<relay>","room":"…","key":"…","ecdh":"…","name":"my-laptop"}>

Browsers do not send the part after `#`, so the relay never sees the key. The page at `/p` links to the app and opens `blip://pair#<same data>`.

`ecdh` is the public key of the host, 65 bytes uncompressed. The link can stay in the history of the phone's browser, so nothing in it is worth anything after pairing.

Keys come from HKDF-SHA256, 32 bytes each. The pairing keys use `key` as input and an empty salt. The session keys use the shared secret of ECDH (the 32-byte X coordinate) as input and `key` as salt.

| info | use |
|---|---|
| `blip/auth` | token shown to the relay |
| `blip/h2p` | AES key, host to phone |
| `blip/p2h` | AES key, phone to host |

1. The host connects with the pairing token before it shows the QR. The first token a room sees becomes its token, and the relay keeps only a hash.
2. The phone connects with the pairing token and sends `paired` (below), sealed with the pairing key, with its own ECDH public key and its signing keys.
3. The host saves the keys, acks, and sends `rekey` with the hash of the session token. The relay closes every other connection with code 4001.
4. The phone gets `delivered` for its `paired` message and connects again with the session token. If that is refused with 403, `rekey` has not happened yet: it tries the pairing token, then the session token again.
5. Everything from here on is sealed with the session keys. Both sides delete `key` and their ECDH private keys.

The host accepts one phone per room, shows its name, and keeps its signing keys. Pairing another phone, or the same one again, makes a new room. Somebody who photographs the QR can still be faster than the phone, so the host asks the person to check the name.

## Relay

Every request carries `Authorization: Bearer <token>`.

| | |
|---|---|
| `GET /v1/ws?room=<room>&role=host\|phone` | WebSocket |
| `PUT /v1/blob/<room>/<id>` | encrypted file, at most 10 MB, kept 24 hours. 409 if the id exists |
| `GET /v1/blob/<room>/<id>` | |
| `GET /v1/health` | no token needed |

401: no token. 403: wrong token. 404: bad room or no such file. 413: too big. 507: the files of the room pass 50 MB.

Frames are JSON text.

| From a client | |
|---|---|
| `{"t":"msg","id","exp","body"}` | id: 8 to 64 characters of `A-Za-z0-9_-`. exp: at most 7 days ahead. body: at most 256 KB |
| `{"t":"ack","id"}` | the message was received and saved |
| `{"t":"rekey","id","hash"}` | host only. hash: SHA-256 of the new token's text, in hex. Answered with `ok` |
| `ping` (plain text) | answered with `pong` without waking the relay |

| From the relay | |
|---|---|
| `{"t":"hello","v":1,"peer":true}` | first frame. peer: the other side is connected |
| `{"t":"msg","id","exp","body"}` | |
| `{"t":"ok","id"}` | your message is stored |
| `{"t":"delivered","id"}` | the other side acked your message |
| `{"t":"peer","online":true}` | the other side came or went |
| `{"t":"err","id","code"}` | `bad_frame`, `too_big`, `expired`, `full` (500 messages wait), `not_host` |

Rules for clients:

- No `ok`? Connect again and send the same frame with the same id.
- A message without an ack comes again on every connection. Remember the ids you have seen until they expire, ack a repeated one, and do nothing else with it.
- Ack only after the message is saved on the device.
- Several `host` connections may be open, and each gets every message. A host acks only answers to its own questions.
- A new `phone` connection closes the previous one with code 4000. Do not reconnect after 4000. After 4001, connect with the session token.

## Encryption

`body` is base64url of nonce (12 random bytes), ciphertext and tag (16 bytes), AES-256-GCM. The additional data is `<room>|<id>|h2p` or `<room>|<id>|p2h`. Files are sealed the same way with their own id and stored as raw bytes. A body that fails to open is acked and dropped. The additional data is the text itself, for example `ZGVmZ2hpamtsbW5vcHFycw|01JGTESTMESSAGE0000000001|h2p`.

## Contents

Host to phone:

```json
{"kind":"ask","text":"Deploy?","choices":["yes","no","other"],"multi":false,"reply":false,
 "images":[{"blob":"<id>","type":"image/png"}],"audio":[{"blob":"<id>","type":"audio/wav"}],
 "open":"https://example.com","links":[{"url":"https://example.com","label":"Report"}],
 "urgent":false,"confirm":false,"sound":"question","sender":"my-project","ts":0}
{"kind":"cancel","req":"<id>"}
```

Only `kind`, `text` and `ts` are required. The message id is the id of the question, and `exp` is its deadline: the phone removes the buttons then. `cancel` means that the question was withdrawn or answered elsewhere. An `urgent` message can get through Do Not Disturb, but only after the person has allowed that in the Android settings. Everything else follows Do Not Disturb. `sound` is `done`, `failed` or `question`: it says what happened, and the phone decides how that sounds. Without it, or with an unknown value, a question sounds like `question` and any other message like `done`.

`links` holds 1 to 3 links, `http` or `https` only. A `label` is optional, has at most 25 characters, and no control or direction characters. `open` is the older field for a single link: it equals the first `url`, and an app that knows `links` ignores it when `links` is valid. A label must not hide where a link goes, so the card shows the host beside it. In the notification, answers come first, then links while there is room. A question with `confirm` shows its links only in the card, and its text stays plain. In other messages, `http` and `https` addresses in the text can be tapped in the card.

Phone to host:

```json
{"kind":"paired","name":"Phone","ecdh":"<65 bytes>","key":"<SPKI>","confirmKey":"<SPKI>"}
{"kind":"answer","signed":"{\"req\":\"<id>\",\"reqHash\":\"…\",\"choice\":\"yes\",\"text\":\"\",\"ts\":0}","sig":"<DER>"}
```

- `signed` is a string, signed exactly as it is written, so that nobody has to agree on how JSON is formatted. The signature is ECDSA P-256 with SHA-256.
- `reqHash` is the SHA-256 of the decrypted question, byte for byte: the answer belongs to the text that was shown.
- `choice` is a list with `multi`. A voice reply adds `"audio":{"blob","type","sha256"}`, where `sha256` is the hash of the decrypted file, so the signature covers the recording too.
- `key` lives in the Android Keystore. `confirmKey` also needs a biometric check for every signature, and only it may answer a question with `confirm`.

The host accepts an answer only if the signature is right, the hash matches, the question is open and its deadline has not passed. It then closes the question, so a second answer does nothing. Everything else counts as no answer, and no answer means no.

## What the relay can still see

Room ids, IP addresses, times and sizes. It can also drop or delay messages, which ends in "no answer".

## Test vectors

Made by `relay/test/vectors.ts`. The body is host to phone, sealed with the pairing key. `session` shows the keys after ECDH.

```json
{
  "key": "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
  "room": "ZGVmZ2hpamtsbW5vcHFycw",
  "token": "xXkx_v3JDsLNrBvCYkCTdme_Y5eS_-QMOwgKqbxO2e0",
  "h2p": "GejY6V5r5buivvLpGZam_Uz7e3uglZZuuI9sF9XzqPw",
  "p2h": "ZyfpBKSxsd98IGd28YkWblGPQPqIetV20dJQwLRLtRs",
  "id": "01JGTESTMESSAGE0000000001",
  "nonce": "yMnKy8zNzs_Q0dLT",
  "plain": "{\"kind\":\"ask\",\"text\":\"Deploy? שלום\"}",
  "body": "yMnKy8zNzs_Q0dLTs5gQRMuTODT2i9hPiWOFk1IJWLzjTMbfyfPhXd-CLXki9PPZ7uXItKlFxjyE_gqeQdCJ4E-adNk",
  "reqHash": "mz4s8awau4D-BEFhsIKcAOvvrnLQ78e9GnD2L3_9q3o",
  "ecdh": {
    "hostPrivate": "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
    "hostPublic": "BFFcPW6545a5BNP-yn9U_c0MwemXvzddylFa0KbDtANfRTa-OlDzGPv5pUdZAqIhUCvvDVfgjFOyzApW8X2fk1Q",
    "phonePrivate": "ISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A",
    "phonePublic": "BB8UAUa_sbJR-E9N2-DUzc_Xev2YSpUg41eUAh-DErue7JlaCLH6dwTfPcwLUKlmUmP7dxH5X5-KRJxQluR8iSs",
    "shared": "T-JDkI83iqHCppU4gi5u2QjDIl2GkldVB8ZJkBJFFQo"
  },
  "session": {
    "token": "qztJd-HDGKqiD21RfoKKs9WNQ8rsLP_XQDtGkhbtl2c",
    "h2p": "BzNdqgUtEvINVDEnH7NcQ2QtrAIF103EEm65Mygjfow",
    "p2h": "m5kBcfyUBlN7_DfPcV4OK_VP_uAeIbhdza5b64b1L9Q"
  }
}
```
