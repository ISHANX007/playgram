# Contributing to playgram

Thanks for helping! Bug reports, ideas, docs fixes and code are all welcome.

## Ground rules

- **No runtime dependencies.** playgram must keep running on a phone with `npm install` and nothing else. Use what Node.js ships with.
- **Safe by default.** Anything that changes Google Play needs a confirm button, must be one-shot, and must respect `dryRun`.
- **Never log secrets.** Use the logger in `src/log.js`; it masks tokens and keys.
- **Tests for behaviour.** If you change what the bot does, add or update an end-to-end test in `test/e2e/`.

## Getting started

```bash
git clone https://github.com/ISHANX007/playgram
cd playgram
npm test
npm run lint
```

Node.js 20.10 or newer is all you need.

## How the code is laid out

| Path | What it is |
| --- | --- |
| `bin/playgram.js` | Command line tool (`init`, `check`, `start`, `once`, `demo`) |
| `src/app.js` | The bot: commands, buttons, background jobs |
| `src/features/` | Reviews, releases (rollout, autopilot, guard), digest, AI drafts |
| `src/google/` | Service account login, Play Developer API, Play Developer Reporting API |
| `src/telegram/` | Telegram Bot API client and message formatting |
| `src/rollout.js` | Pure rollout rules (easy to unit test) |
| `src/demo/fake-play.js` | A fake Google Play server used by `playgram demo` and the tests |
| `test/helpers/fake-telegram.js` | A fake Telegram Bot API server for tests |

## Testing

- `npm run test:unit` runs fast unit tests.
- `npm run test:e2e` starts the real bot against fake Telegram and Google Play servers on localhost and presses buttons like a user would.
- If you change how a Google API is called, update `src/demo/fake-play.js` so it keeps matching Google's real behaviour, and link the Google doc in your pull request.

## Pull requests

1. Fork and create a branch.
2. Make your change with tests.
3. Run `npm test` and `npm run lint`.
4. Open a pull request and describe what changed and how you tested it.

By contributing you agree that your work is released under the MIT license and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
