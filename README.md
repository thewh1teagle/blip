<h1 align="center">Blip</h1>

<p align="center">Let your agents ask you.<br>A question lands on your Android phone. You tap an answer, and the work goes on.</p>

<p align="center">
  <a href="https://thewh1teagle.github.io/blip/">Website</a> &nbsp;·&nbsp;
  <a href="cli/README.md">Commands</a> &nbsp;·&nbsp;
  <a href="docs/protocol.md">Protocol</a>
</p>

<br>

<a href="https://thewh1teagle.github.io/blip/"><img src="docs/hero.png" alt="A command asks &quot;Deploy to production?&quot;, and the question appears on a phone with the buttons Yes, No and Other" width="100%"></a>

> [!NOTE]
> Blip is in development. The steps below will work with the first release.

## Get started

Paste this to your agent:

```text
Set up Blip for me: https://github.com/thewh1teagle/blip
```

It installs the command, shows a QR code for your phone, and sends a test question. You need a phone with Android 12 or later, a Mac or Linux computer with Node 22.19 or later, and a free Cloudflare account.

<details>
<summary>Set it up yourself</summary>

<br>

```bash
npm install -g https://github.com/thewh1teagle/blip/releases/latest/download/blip-notify.tgz
blip setup
```

</details>

## Use

```bash
blip "Backup finished"
blip "Deploy to production?" --choices "yes,no,other"
blip "Which voice is better?" --audio a.wav --audio b.wav --choices "first,second"
blip "terraform destroy" --confirm
```

A question waits for you and prints the answer:

```json
{"choice":"yes","text":""}
```

No answer means no. `--confirm` shows the full command and needs your fingerprint. All options are in the [command reference](cli/README.md).

## How it works

Your computer encrypts each message for your phone. A small relay on your own Cloudflare account passes it on and cannot read it. The phone signs your answer, and the computer checks the signature. Google push is not involved. The [protocol](docs/protocol.md) has the details.

## For agents

If somebody asked you to set up Blip, follow [docs/agents.md](docs/agents.md).

## Repository

| | |
|---|---|
| [`cli`](cli) | The `blip` command |
| `android` | The Android app |
| [`relay`](relay) | The relay, a Cloudflare Worker |
| [`site`](site) | The website |
