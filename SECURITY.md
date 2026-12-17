# Security policy

playgram holds keys that can change your apps on Google Play, so security reports are taken seriously.

## Reporting a vulnerability

Please do **not** open a public issue. Use GitHub's private reporting instead:
[Report a vulnerability](https://github.com/ISHANX007/playgram/security/advisories/new).

You will get an answer within a few days. Please include steps to reproduce and the version you used.

## Keeping your setup safe

- Keep `service-account.json`, `.env` and `playgram.config.json` out of git (the `.gitignore` already does this).
- Give the service account only the Play Console permissions you need. Read-only is enough for alerts and digests.
- List only trusted Telegram user ids in `telegram.admins`. Use a private group or a private chat with the bot.
- If a key leaks, delete it in Google Cloud Console and revoke the bot token with @BotFather (`/revoke`).
