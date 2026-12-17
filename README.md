# playgram

**Google Play Console in your Telegram.** Reply to reviews, push a staged rollout from 5% to 20%, halt a bad release, and let an autopilot grow your rollout while a crash guard watches it. All from buttons in a Telegram chat, on your phone, with no dashboard to open.

```
📝 New review · ★★☆☆☆                          🚨 Demo App: the guard stopped 2.5.0 at 5%.
Rahul Verma · en                                user-perceived crash rate 3.10% (limit 1.09%)
Crashes when I open the downloads tab.          ⛔ Halted the rollout of Demo App on production.
v2.5.0 · Xiaomi Redmi Note 12                   [ ▶️ Resume anyway ]
[ ✍️ Write reply ] [ 📋 Templates ] [ 🤖 AI draft ]
```

- **Zero dependencies.** Plain Node.js 20.10 or newer. Nothing else to install.
- **Runs anywhere.** A $0 VPS, a Raspberry Pi, Docker, a GitHub Actions cron, or **Termux on your Android phone**.
- **Safe by default.** Every change to Google Play asks you to confirm first. Buttons work once. Only the Telegram users you list can press them. A dry-run mode changes nothing at all.
- **Try it in 1 minute** with `playgram demo`: the real bot against a built-in fake Google Play. You only need a Telegram bot token.

> playgram is an independent open source project. It is not made by or affiliated with Google or Telegram.

## Why

The official Play Console app shows reviews and releases, but it cannot raise a staged rollout, it cannot stop a release when crashes jump at 2 a.m., and it cannot be shared with your team in one chat. Command line tools can do the rollout part, but you are not at a laptop when something breaks. playgram puts the controls where you already are, and adds two things nobody else gives indie developers for free:

1. **Rollout autopilot.** Grows your staged rollout step by step (1% → 2% → 5% → … → 100%), waits a set number of hours between steps, skips a step when crash or ANR rates look bad, and can ask you before every step.
2. **Crash guard.** Reads your user-perceived crash and ANR rates from the Play Developer Reporting API and halts the rollout (or warns you) when they go over Google's bad-behaviour thresholds.

## What it does

| Feature | Details |
| --- | --- |
| Review cards | New reviews show up in the chat with stars, device, app version and translation. Old reviews are not flooded on the first run. |
| Replies | Write your own (Telegram asks you to type it), pick a template, or get an AI draft from any OpenAI-compatible API. You always see the final text and press **Send** before it goes public. |
| Releases | See every track. Buttons for 5% / 10% / 20% / 50% / 100%, **Halt**, **Resume**, and **Promote to production** for a newer testing build. |
| Autopilot | Per app, per track. Steps, hours between steps, and approval are all configurable. A manual change resets its timer. |
| Crash guard | Checks the staged release's crash and ANR rates over the last N hours. `halt` stops the rollout and pauses autopilot; `notify` only warns with a **Halt now** button. Ignores releases with too few users to judge. |
| Daily digest | One morning message per day in your time zone: new reviews, average stars, rollout state and vitals. |
| Managed publishing | If your app needs "Send for review", changes are saved with `changesNotSentForReview` and the bot tells you to send them in Play Console. |
| Many apps | List as many package names as you like. Each has its own settings. |

## Quick start

### 1. Try the demo (no Google account needed)

```bash
npm install -g github:ISHANX007/playgram
TELEGRAM_BOT_TOKEN=123456:ABC... playgram demo
```

Get the token from [@BotFather](https://t.me/BotFather). Open your bot, send `/start`, and press buttons. Send `/crash` to watch the guard halt a bad release, and `/newreview` for a fresh review. Nothing real is touched.

### 2. Use it for your app

1. Create a Google service account and give it access in Play Console: [docs/google-setup.md](docs/google-setup.md) (about 5 minutes).
2. Run the setup wizard. It finds your Telegram user id and chat id for you:

   ```bash
   playgram init
   set -a; . ./.env; set +a     # loads TELEGRAM_BOT_TOKEN
   playgram check               # tests Telegram, Google login, tracks, reviews and vitals
   playgram start
   ```

3. Send `/menu` to the bot.

Want to try safely first? `playgram start --dry-run` shows every button and message but never changes anything on Google Play.

### On an Android phone (Termux)

```bash
pkg install nodejs-lts git
npm install -g github:ISHANX007/playgram
playgram init
```

See [docs/termux.md](docs/termux.md) for keeping it running in the background.

### Other ways to run it

- **Docker:** `docker build -t playgram . && docker run -d --restart unless-stopped -v "$PWD:/data" -e TELEGRAM_BOT_TOKEN playgram`
- **GitHub Actions cron (no server at all):** [examples/github-actions-cron.yml](examples/github-actions-cron.yml) runs `playgram once` every 15 minutes. Buttons pressed in between are handled on the next run.
- **systemd:** [examples/playgram.service](examples/playgram.service)

## Commands

| Command | What it does |
| --- | --- |
| `playgram init` | Step-by-step setup. Writes `playgram.config.json` and puts the bot token in `.env`. |
| `playgram check` | Tests every connection and tells you exactly what to fix. |
| `playgram start` | Runs the bot and the background checks. |
| `playgram once` | One round of checks, then exit. Good for cron. |
| `playgram demo` | The bot against a fake Google Play. |

Options: `-c, --config <file>`, `--dry-run`, `--log-level debug`.

In Telegram: `/menu`, `/reviews`, `/releases`, `/vitals`, `/autopilot`, `/digest`, `/status`, `/id`, `/cancel`.

## Configuration

A full example with comments is in [examples/config.example.json](examples/config.example.json), and every option is explained in [docs/configuration.md](docs/configuration.md). The short version:

```json
{
  "telegram": { "token": "env:TELEGRAM_BOT_TOKEN", "chatId": -1001234567890, "admins": [123456789] },
  "google": { "serviceAccountFile": "./service-account.json" },
  "apps": [{ "packageName": "com.example.app", "autopilot": { "enabled": true } }],
  "schedule": { "digestAtHour": 9, "timezone": "Asia/Kolkata" }
}
```

Any value can be `"env:NAME"` to read it from an environment variable, so secrets stay out of the file.

## Safety

- Every rollout change, promotion and public reply needs a confirm press. Confirm buttons work once, so a double tap never does a thing twice.
- An old button cannot undo a newer change: if the rollout moved since the button was made, nothing happens and you are told why.
- Google does not allow lowering a rollout; playgram does not offer it and explains that you should halt instead.
- Only user ids in `telegram.admins` can use commands and buttons. Others only get `/id`.
- Bot tokens, access tokens and private keys are masked in all logs. The state file is written atomically with private permissions.
- The service account only needs the Play Console permissions you choose. Read-only works too: you get alerts and digests, and the buttons tell you what permission is missing.

Read [docs/how-it-works.md](docs/how-it-works.md) for the details of each API call.

## Development

```bash
git clone https://github.com/ISHANX007/playgram
cd playgram
npm test        # unit tests + end-to-end tests against fake Telegram and fake Google Play servers
npm run lint
```

No dependencies to install. The end-to-end tests start the real bot, a fake Telegram Bot API server and a fake Google Play server on localhost, and click through reviews, rollouts, the autopilot and the guard. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Ishan Nayak
