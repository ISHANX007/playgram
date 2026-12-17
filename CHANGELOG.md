# Changelog

## 0.1.0 (2026-12-16)

First release.

- Review cards in Telegram with reply by typing, templates or AI draft, always confirmed before posting.
- Release control: raise, halt and resume staged rollouts, complete to 100%, promote a testing build to production.
- Staged rollout autopilot with steps, waiting time, approval and health checks.
- Crash and ANR guard using the Play Developer Reporting API (halt or notify).
- Daily digest in your time zone.
- `init`, `check`, `start`, `once`, `demo` commands. Dry run mode.
- Zero runtime dependencies; runs on Node.js 20.10+, Termux, Docker and GitHub Actions.
