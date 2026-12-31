# Set up Blip for a person

Every command is safe to run again, never waits for keyboard input, and prints one JSON line with `--json`.

If the download in step 2 does not exist, there is no release yet. Tell the person, and stop.

## Steps

1. Check that `node --version` is 22.19 or later. 22.18 is enough if the person already has a Blip relay. If it is older, ask before you change their Node installation.

2. Install the command:

   ```bash
   npm install -g https://github.com/thewh1teagle/blip/releases/latest/download/blip-notify.tgz
   ```

   On a permission error, do not use sudo. Ask how they install global npm packages.

3. Run `blip setup --json` and follow `next`. Repeat until `status` is `complete`.

4. `optional` then lists the skill and the permission hook. The hook changes the person's settings, so install it only after a clear yes.

5. Say that Blip is ready, and what you installed.

## How to follow `next`

| Field | What to do |
|---|---|
| `tell` | Say it to the person, in their language |
| `ask_first` | Run `command` only after a yes. After a no, use `if_no` |
| `command` | Run it. Replace anything in `<…>` with what the person said |
| `then` | Run it after `command` has finished |

If the output of another command has its own `next`, follow that first. If `ok` is false and there is no `next`, read `message`, then run `blip doctor --json`. Each problem has a `fix`.

## What the person does

1. Approves the relay, and logs in to Cloudflare if needed.
2. Scans the QR code with the phone camera. `blip pair --json` opens the picture and returns its path in `qr`. Show it in the chat too if you can.
3. Taps **Get the app** on the page, installs it, returns to the page, taps **Open Blip** and follows the app.
4. Locks the phone and answers the test question.
5. Tells you that the question appeared on their own phone. Ask for this. An answer alone does not prove it, because a stranger could have scanned the code first.

## Rules

- Never approve or answer anything for the person.
- Never share the picture of the QR code.
- Exit code 0 means a real answer that is not no. Read the JSON for the answer.

## Remove Blip

```bash
blip hook uninstall
blip skill uninstall
npm uninstall -g blip-notify
```

Then delete `~/.config/blip`, and uninstall the app on the phone. The relay stays in the person's Cloudflare account until they delete it there.
