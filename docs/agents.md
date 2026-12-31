# Set up Blip for a person

Every command is safe to run again, never waits for keyboard input, and prints one JSON line with `--json`.

## Steps

1. Ask whether the person has an Android phone with Android 12 or later. Blip does not work on an iPhone. They also need a Cloudflare account, and the free plan is enough. They can create it on the way.

2. Check `node --version`. Node is a free program that Blip runs on.

   - 22.19 or later: go on.
   - 22.18: ask whether the person already has a Blip relay. If they do, go on. If not, ask whether you may update Node.
   - Older: ask whether you may update Node.

3. Install the command:

   ```bash
   npm install -g https://github.com/thewh1teagle/blip/releases/latest/download/blip-notify.tgz
   ```

   On a permission error, do not use sudo. Ask how they install global npm packages.

4. Run `blip setup --json` and follow `next`. Repeat until `status` is `complete`. If it asks about a relay and the person already told you, use that answer.

5. `optional` then lists the skill and the permission hook. Both are only for Claude Code. Ask about each one separately. The hook changes the person's settings, so install it only after a clear yes.

6. Say that Blip is ready, and what you installed.

## How to follow `next`

| Field | What to do |
|---|---|
| `tell` | Say it to the person, in their language |
| `ask_first` | Run `command` only after a yes. After a no, use `if_no`. If it contains `<URL>`, use it only if the person gave you an address, and stop otherwise |
| `command` | Run it. Replace anything in `<…>` with the person's answer or with what fits this computer |
| `then` | Run it after `command` has finished |
| `open` | A page that the person has to open in a browser |

If the output of another command has its own `next`, follow that first. If `ok` is false and there is no `next`, read `message`, then run `blip doctor --json`. Each problem has a `fix`.

The Cloudflare login waits for the browser, so run it in the background. It gives up after two minutes. Then ask whether the person is ready and run it again.

`blip pair --wait` can take 9 minutes. Run it in the background, or with a time limit of at least 10 minutes. After a timeout the old code no longer works: run `blip setup --json` again, and the person scans the new code.

## What the person does

1. Approves the relay, and logs in to Cloudflare if needed. If they have no relay and do not want one, stop: Blip cannot work without it.
2. Scans the QR code with the phone camera. `blip pair --json` opens the picture and returns its path in `qr`. You may also show it to this person in this private chat.
3. Taps **Get the app** on the page and installs it. Android asks to allow installs from the browser, and Play Protect may show a warning, because Blip is not from the Play Store. Tell the person this before they start, and let them decide.
4. Returns to the page, taps **Open Blip** and follows the steps in the app.
5. Finishes the steps in the app and locks the phone. Wait until they say so, then run `blip test`, and they answer the question.
6. Tells you that the question appeared on their own phone. Ask for this. An answer alone does not prove it, because a stranger could have scanned the code first.

## Rules

- Never approve or answer anything for the person.
- Show the QR code only to this person, in this private chat. Never upload it or send it anywhere else. Whoever scans it first is paired.
- Exit code 0 means a real answer that is not no. Read the JSON for the answer.

## Remove Blip

```bash
blip hook uninstall
blip skill uninstall
npm uninstall -g blip-notify
```

Then delete `~/.config/blip`. If the hook was installed, copies of the earlier settings are in `~/.claude`, or in `CLAUDE_CONFIG_DIR` if that is set. Their names start with `settings.json.blip-backup-`. Ask before you delete them. Last, the person uninstalls the app on the phone. The relay stays in the person's Cloudflare account until they delete it there.
