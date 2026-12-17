# Give playgram access to Google Play (about 5 minutes)

playgram talks to Google with a **service account**: a robot Google account with its own key file. You create it once, then invite it to your Play Console like a team member.

## 1. Create the service account

1. Open [Google Cloud Console](https://console.cloud.google.com/) and pick (or create) a project.
2. Turn on two APIs in that project. Search for each name in the top search bar and press **Enable**:
   - **Google Play Android Developer API** (reviews and releases)
   - **Google Play Developer Reporting API** (crash and ANR rates, needed for the guard)
3. Go to **IAM & Admin → Service Accounts → Create service account**. Any name works, for example `playgram`. You can skip the optional role steps.
4. Open the new account, go to **Keys → Add key → Create new key → JSON**. A file downloads. Save it next to your config as `service-account.json`.
5. Copy the account's email address (it ends in `.iam.gserviceaccount.com`).

Keep the JSON file private. Anyone with it can act as this account.

## 2. Invite it in Play Console

1. Open [Play Console](https://play.google.com/console) → **Users and permissions → Invite new users**.
2. Paste the service account email.
3. Under **App permissions**, add the apps you want playgram to manage, then choose permissions:

| You want | Permission to tick |
| --- | --- |
| See reviews, releases and vitals (alerts and digest only) | View app information and download bulk reports (read-only) |
| Reply to reviews from Telegram | Reply to reviews |
| Rollout buttons, autopilot, guard halting on production | Release to production, exclude devices, and use Play App Signing |
| Rollout buttons on testing tracks | Release apps to testing tracks |

4. Press **Invite user**. There is no email to accept: service accounts are active right away, though Google can take a few minutes (sometimes longer) before the API sees the new access.

If your Play Console still shows **Setup → API access**, also link the Google Cloud project from step 1 there.

## 3. Check it

```bash
playgram check
```

It logs in, reads your tracks, reviews and vitals, and tells you exactly which step is missing if something fails:

- `401`: the key file is wrong or was deleted. Make a new key.
- `403`: the service account does not have that permission in Play Console, or the API is not enabled in Cloud Console.
- `404`: the package name is wrong, or the app has never been published.

## Notes

- Google's review API only returns reviews **with text** from the **last 7 days**. Older reviews are not visible to any tool that uses the API.
- Vitals data usually lags by a few hours. The guard uses the latest hours Google has.
- The guard thresholds default to Google's bad-behaviour thresholds (1.09% user-perceived crash rate, 0.47% user-perceived ANR rate). Change them per app in the config.
