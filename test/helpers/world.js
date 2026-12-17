// Builds a full playgram against a fake Google Play and a fake Telegram.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildConfig } from '../../src/config.js';
import { createPlaygram } from '../../src/index.js';
import { silentLogger } from '../../src/log.js';
import { demoData, makeServiceAccount, startFakePlay } from '../../src/demo/fake-play.js';
import { startFakeTelegram } from './fake-telegram.js';

export const TOKEN = '123456789:AAtestTOKENtestTOKENtestTOKEN12345';
export const ADMIN = 111;
export const CHAT = -1001;

let cachedAccount;
function account() {
  // RSA key generation is slow-ish; reuse one key for the whole test run.
  cachedAccount ||= makeServiceAccount();
  return { account: { ...cachedAccount.account }, publicKey: cachedAccount.publicKey };
}

export async function makeWorld({ app = {}, config = {}, data = demoData(), requireReviewFlag = false, now, drafter } = {}) {
  const { account: sa, publicKey } = account();
  const play = await startFakePlay({ data, publicKey, requireReviewFlag });
  sa.token_uri = play.endpoints.token;
  const tg = await startFakeTelegram({ token: TOKEN });
  const dir = await mkdtemp(path.join(tmpdir(), 'playgram-test-'));

  const cfg = buildConfig(
    {
      telegram: { token: TOKEN, chatId: CHAT, admins: [ADMIN], apiBase: tg.apiBase },
      google: { serviceAccount: sa, endpoints: play.endpoints },
      apps: [{ packageName: 'com.example.demo', name: 'Demo App', ...app }],
      schedule: { reviewsEveryMinutes: 1, releasesEveryMinutes: 1, digestAtHour: null, timezone: 'UTC' },
      stateFile: path.join(dir, 'state.json'),
      ...config,
    },
    { env: {}, requireGoogle: false },
  );

  const bot = await createPlaygram(cfg, { logger: silentLogger, serviceAccount: sa, now });
  if (drafter) bot.drafter = drafter;
  await bot.prepare();

  const world = {
    bot,
    play,
    tg,
    dir,
    app: data.apps['com.example.demo'],
    /** Admin (or someone else) types something; the bot handles it. */
    async say(text, opts = {}) {
      tg.userSays(text, { userId: ADMIN, chatId: CHAT, chatType: 'group', ...opts });
      await bot.pollUpdatesOnce(0);
    },
    async press(msg, label, opts = {}) {
      tg.press(msg, label, { userId: ADMIN, ...opts });
      await bot.pollUpdatesOnce(0);
    },
    async close() {
      bot.stop();
      await tg.close();
      await play.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
  return world;
}
