# blip command

Sends interactive notifications to your Android phone from scripts and agents. macOS and Linux, Node 22.18 or newer. `blip relay deploy` needs Node 22.19.

    npm install -g <tarball or URL>
    blip setup

## Ask and tell

    blip "Backup finished"
    blip "Deploy version 2?" --choices "yes,no,other" --timeout 600
    blip "Delete the old database?" --confirm
    blip "The report is ready" --open "Report=https://example.com/report" --open Session=session

A question waits for the answer and prints one JSON line, `{"choice":"yes","text":""}`. Everything else goes to stderr. With `--multi`, `choice` is a list. A voice reply adds `audio`, the path of a private file. Run `blip --help` for all options.

`--open` adds a link, up to 3 times: `URL`, or `Label=URL` with a label of at most 25 characters. `session` in place of the URL is the current Claude Code session. The notification shows as many links as fit beside the answers. The card in the app shows all of them, with the host next to each label. An app before 0.1.7 shows only the first link.

**No answer means no.** A timeout or an error prints `{"choice":"no","text":""}`. The exit code is 0 only for a real answer that is not `no` or `other`:

| Code | |
|---|---|
| 0 | answered; without a question: the relay accepted the message |
| 1 | answered no |
| 2 | no answer in time |
| 3 | not delivered, or another error |
| 4 | without a question: sent, but the relay did not confirm it |
| 5 | answered `other`: read `text` |
| 6 | `hook install`: the person has to agree first |
| 64 | wrong usage |
| 130 | interrupted |

Only a choice that is written `no` (in any case) gives code 1. With other words, such as `--choices "ship,wait"`, read the JSON.

## Setup

In a terminal, `blip setup` guides you. For agents, every step is a command that asks nothing, prints one JSON line with `--json`, and can run again. Each line has `ok`, `status`, `message`, and usually `next`:

- `next.command`: what to run
- `next.who`: `person` if somebody has to do something before or while it runs
- `next.tell`: what to say to the person
- `next.ask_first`: run the command only after the person has said yes; `next.if_no` is for the other case

| Command | |
|---|---|
| `blip setup` | what is done, and the next step |
| `blip relay --relay URL` | checks and saves the relay. `BLIP_RELAY` works too |
| `blip relay deploy` | puts a relay on your own Cloudflare account, only with `--yes`. Without it, says what would happen |
| `blip pair` | returns at once with `qr`, the path of a picture, and tries to open it |
| `blip pair --wait --timeout 540` | waits for the phone, then deletes the picture |
| `blip test` | sends a test question |
| `blip test --seen` | the person says that the question was on their own phone |
| `blip skill install`, `uninstall` | tells Claude Code when to use blip |
| `blip hook install --yes`, `uninstall` | answers Claude Code's permission requests on the phone |
| `blip doctor` | checks everything, with a fix for each problem |

Whoever scans the QR first is paired, and could also answer the test. So blip sends nothing else until `blip test --seen`.

The hook asks for a fingerprint. Without an answer within two minutes, or after any error, it stays silent and Claude Code asks as usual. It never allows anything by itself.

## Files

`~/.config/blip` holds the keys, readable only by you. `BLIP_CONFIG_DIR` changes the place. The skill and the hook go to `~/.claude`, or to `CLAUDE_CONFIG_DIR`. Before a change to `settings.json`, blip makes a copy next to it.

## Development

    npm install
    npm test                                          # with a relay and a phone inside the tests
    BLIP_TEST_RELAY=http://127.0.0.1:8787 npm test    # with a real relay
    npm pack                                          # also bundles ../relay; needs bun and Node 22.19

Each process has its own connection to the relay, and answers carry the id of their question. So parallel agents need no shared background process.
