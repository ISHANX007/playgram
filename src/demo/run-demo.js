// `playgram demo`: the real bot against a fake Google Play, so anyone can try it
// with only a Telegram bot token. The first person to send /start owns the demo.

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildConfig } from '../config.js';
import { createPlaygram } from '../index.js';
import { demoData, makeServiceAccount, startFakePlay } from './fake-play.js';

export async function runDemo({ token, logger, apiBase }) {
  const { account, publicKey } = makeServiceAccount();
  const data = demoData();
  const fake = await startFakePlay({ data, publicKey });
  account.token_uri = fake.endpoints.token;
  const dir = await mkdtemp(path.join(tmpdir(), 'playgram-demo-'));

  const config = buildConfig(
    {
      telegram: { token, chatId: 0, admins: [0], ...(apiBase ? { apiBase } : {}) },
      google: { serviceAccount: account, endpoints: fake.endpoints },
      apps: [
        {
          packageName: 'com.example.demo',
          name: 'Demo Downloader',
          autopilot: { enabled: true, steps: [5, 10, 25, 50, 100], minHoursBetweenSteps: 0, requireApproval: true },
          guard: { enabled: true, minUsers: 200, action: 'halt' },
        },
      ],
      schedule: { reviewsEveryMinutes: 1, releasesEveryMinutes: 1, digestAtHour: null, timezone: 'UTC' },
      stateFile: path.join(dir, 'state.json'),
    },
    { requireGoogle: false },
  );

  let reviewCounter = 0;
  const app = data.apps['com.example.demo'];
  let bot;
  const extraCommands = {
    crash: async (chatId) => {
      for (const v of Object.values(app.vitals)) if (v.users < 900) v.crash = 0.031;
      const staged = app.tracks.production.releases.find((r) => r.status === 'inProgress');
      if (staged) {
        for (const code of staged.versionCodes) app.vitals[code] = { ...(app.vitals[code] || { anr: 0.002, users: 400 }), crash: 0.031, users: 400 };
      }
      await bot.tg.sendMessage(chatId, '💥 The staged release now crashes for 3.1% of users. Running the guard…');
      await bot.runReleases();
    },
    newreview: async (chatId) => {
      reviewCounter += 1;
      const samples = [
        ['Meera Patel', 1, 'After the update the app logs me out every time. Please fix!'],
        ['John Carter', 5, 'Best downloader I have used. Fast and clean.'],
        ['Arjun Das', 3, 'Good app but too many notifications.'],
      ];
      const [author, stars, text] = samples[(reviewCounter - 1) % samples.length];
      app.reviews.push({
        reviewId: `gp:demo-new-${reviewCounter}`,
        authorName: author,
        comments: [{ userComment: { text, starRating: stars, reviewerLanguage: 'en', appVersionName: '2.5.0', appVersionCode: 250, androidOsVersion: 35, deviceMetadata: { manufacturer: 'OnePlus', productName: 'Nord CE 3' }, lastModified: { seconds: String(Math.floor(Date.now() / 1000)) } } }],
      });
      await bot.tg.sendMessage(chatId, '📝 A new review just came in on the fake Play Store. Checking…');
      await bot.runReviews();
    },
  };

  bot = await createPlaygram(config, {
    logger,
    serviceAccount: account,
    claimMode: true,
    extraCommands,
    onClaim: () => {
      bot.startJobs();
    },
  });

  const me = await bot.tg.getMe();
  logger.info(`Demo is running. Open https://t.me/${me.username} in Telegram and send /start. Fake Google Play at ${fake.base}. Press Ctrl+C to stop.`);
  const stop = async () => {
    bot.stop();
    await fake.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await bot.start({ jobs: false });
  return { bot, fake };
}
