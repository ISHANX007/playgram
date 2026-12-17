# Configuration

playgram reads `playgram.config.json` from the current folder (or the file given with `-c`, or `$PLAYGRAM_CONFIG`). Every value can be written as `"env:NAME"` to read it from an environment variable. `TELEGRAM_BOT_TOKEN` is also used when `telegram.token` is left out.

Run `playgram check` after every change: it validates the whole file and lists every problem at once.

## telegram

| Key | Default | Meaning |
| --- | --- | --- |
| `token` | | Bot token from @BotFather. |
| `chatId` | | Where reviews, alerts and the digest go: your private chat with the bot, or a group. Send `/id` to the bot in that chat to see it. |
| `admins` | | Telegram user ids allowed to use commands and press buttons. |
| `apiBase` | `https://api.telegram.org` | Change only if you run your own Bot API server (`init` and `demo` read `TELEGRAM_API_BASE`). |

## google

| Key | Default | Meaning |
| --- | --- | --- |
| `serviceAccountFile` | | Path to the JSON key, relative to the config file. See [google-setup.md](google-setup.md). |

## apps

A list. Each app has `packageName` (required), `name` (shown in messages), and the three sections below. Put shared settings in a top-level `defaults` object with the same sections; each app can override them.

### reviews

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Post new reviews to the chat. |
| `minStars` / `maxStars` | `1` / `5` | Only post reviews in this star range (for example `1` to `3` to see only unhappy users). |
| `translateTo` | none | Ask Google to translate reviews into this language, for example `"en"`. The original text is shown too. |

### autopilot

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Turn the rollout autopilot on for this app. |
| `track` | `production` | Track to manage. |
| `steps` | `[1, 2, 5, 10, 20, 50, 100]` | Rollout percentages, going up. |
| `minHoursBetweenSteps` | `24` | Wait at least this long at each step. A manual change resets the timer. |
| `requireApproval` | `true` | Ask in Telegram before each step. Set `false` to step on its own. |

The autopilot never steps while the release is halted, paused, or unhealthy (when the guard is on).

### guard

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Watch the staged release's vitals. Needs the Reporting API. |
| `track` | `production` | Track to watch. |
| `maxUserPerceivedCrashRate` | `1.09` | Percent. Google's bad-behaviour threshold. |
| `maxUserPerceivedAnrRate` | `0.47` | Percent. Google's bad-behaviour threshold. |
| `minUsers` | `200` | Do not judge until the hourly user counts over the window add up to at least this much. |
| `windowHours` | `24` | How many recent hours of data to look at. |
| `action` | `halt` | `halt` stops the rollout and pauses autopilot. `notify` only warns, with a Halt button. |

The guard acts once per release. After you resume a halted release, it will not halt the same release again.

## replyTemplates

A list of `{ "name": "...", "text": "..." }`. `{name}` becomes the reviewer's first name, `{app}` the app name, `{stars}` the star count. Google allows about 350 characters per reply.

## ai

Optional AI reply drafts from any OpenAI-compatible chat API (OpenAI, Gemini's OpenAI-compatible endpoint, Groq, OpenRouter, a local Ollama). Drafts are never posted by themselves.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Show the **AI draft** button. |
| `baseUrl` | `https://api.openai.com/v1` | API base URL. |
| `apiKey` | | Use `"env:OPENAI_API_KEY"` or similar. |
| `model` | `gpt-4o-mini` | Model name for that API. |
| `signature` | | Optional sign-off added to drafts. |
| `instructions` | | Extra notes for the drafts, for example known bugs and fixes. |

## schedule

| Key | Default | Meaning |
| --- | --- | --- |
| `reviewsEveryMinutes` | `10` | How often to check for new reviews. |
| `releasesEveryMinutes` | `30` | How often the guard and autopilot run. |
| `digestAtHour` | `9` | Hour for the daily digest, or `null` to turn it off. |
| `timezone` | `UTC` | Your time zone, for example `Asia/Kolkata`. |

## Other

| Key | Default | Meaning |
| --- | --- | --- |
| `stateFile` | `./playgram-state.json` | Where playgram remembers seen reviews and autopilot timers. |
| `dryRun` | `false` | Show everything but never change Google Play. Same as `--dry-run`. |
