# How it works

playgram is a small Node.js program with three parts: a Telegram bot (long polling, so no public URL or webhook is needed), Google API clients, and background jobs.

## Google login

The service account key signs a short JSON Web Token (RS256, using Node's built-in `crypto`). Google trades it for an access token, which is cached until shortly before it expires. Two scopes are used: `androidpublisher` and `playdeveloperreporting`.

## Reviews

- `GET applications/{package}/reviews` returns reviews with text from the last 7 days (Google's limit).
- On the first run for an app, playgram only remembers what it sees and posts one summary, so you are not flooded.
- Later runs post reviews that are new or changed. A change caused by your own reply is skipped.
- `POST reviews/{id}:reply` posts the reply after you press **Send**.

## Releases

Every change uses Google's edit flow:

1. `POST edits` opens an edit.
2. `GET edits/{id}/tracks/{track}` reads the track as it is now.
3. playgram checks that the release you pressed a button for is still the one on the track, and that the rollout did not move since.
4. `PUT edits/{id}/tracks/{track}` sends only the release that changes. Google keeps the previous full release on its own.
5. `POST edits/{id}:commit` applies it. If Google answers that the app uses managed publishing, playgram commits again with `changesNotSentForReview=true` and tells you to press **Send for review** in Play Console.

If anything fails, the edit is deleted, so nothing is left half done.

Raising a rollout sets `userFraction`; 100% sets the release to `completed`; halt and resume switch between `halted` and `inProgress`. Google does not allow lowering a rollout, so playgram never offers it.

## Vitals and the guard

`POST apps/{package}/crashRateMetricSet:query` and `anrRateMetricSet:query` from the Play Developer Reporting API, with hourly data, grouped by `versionCode`, for the last `windowHours` hours that Google has data for. playgram weights each hour's rate by that hour's user count to get one rate per release, and compares the user-perceived rate with your limits.

Google returns rates as fractions (0.0109 means 1.09%). playgram shows them as percentages.

## Autopilot

On each release check, for the configured track:

1. A new staged release → start watching it and tell you the plan.
2. Halted, paused, or changed by hand → do nothing (a hand change restarts the timer).
3. Not long enough at this step → wait.
4. Guard says unhealthy → wait.
5. Otherwise → ask you (or step on its own if `requireApproval` is `false`).
6. When the release reaches 100%, tell you and stop watching it.

## State

A small JSON file stores the Telegram update offset, which reviews were seen, short ids for buttons (Telegram allows only 64 bytes per button), and autopilot and guard state. It is written to a temporary file and renamed, so a crash never leaves it half written.

## Fake servers

`src/demo/fake-play.js` is a small Google Play look-alike that follows the shapes and rules above. `playgram demo` uses it so anyone can try the bot, and the tests use it together with a fake Telegram server, so every flow is tested end to end without real accounts.
