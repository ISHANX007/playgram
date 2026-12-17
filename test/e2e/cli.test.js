// The real command line tool, run as a separate process, against fake servers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoData, makeServiceAccount, startFakePlay } from '../../src/demo/fake-play.js';
import { startFakeTelegram } from '../helpers/fake-telegram.js';
import { TOKEN } from '../helpers/world.js';

const BIN = fileURLToPath(new URL('../../bin/playgram.js', import.meta.url));

function run(args, { env = {}, cwd } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, TELEGRAM_BOT_TOKEN: '', ...env } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function waitFor(check, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out waiting');
}

async function setup() {
  const { account, publicKey } = makeServiceAccount();
  const data = demoData();
  const play = await startFakePlay({ data, publicKey });
  const tg = await startFakeTelegram({ token: TOKEN });
  const dir = await mkdtemp(path.join(tmpdir(), 'playgram-cli-'));
  await writeFile(path.join(dir, 'service-account.json'), JSON.stringify(account));
  const config = {
    telegram: { token: 'env:PG_TOKEN', chatId: -5, admins: [111], apiBase: tg.apiBase },
    google: { serviceAccountFile: './service-account.json', endpoints: play.endpoints },
    apps: [{ packageName: 'com.example.demo', name: 'Demo App' }],
    schedule: { digestAtHour: 0, timezone: 'UTC' },
    stateFile: './state.json',
  };
  await writeFile(path.join(dir, 'playgram.config.json'), JSON.stringify(config, null, 2));
  return {
    play,
    tg,
    dir,
    data,
    async close() {
      await tg.close();
      await play.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('cli: version and help', async () => {
  const v = await run(['--version']);
  assert.equal(v.code, 0);
  assert.match(v.out, /^\d+\.\d+\.\d+/);
  const h = await run(['help']);
  assert.match(h.out, /playgram demo/);
  const bad = await run(['nope']);
  assert.equal(bad.code, 2);
});

test('cli: friendly errors for a missing or broken config', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'playgram-cli-'));
  try {
    const missing = await run(['once'], { cwd: dir });
    assert.equal(missing.code, 1);
    assert.match(missing.out, /playgram init/);
    await writeFile(path.join(dir, 'playgram.config.json'), JSON.stringify({ apps: [] }));
    const broken = await run(['check'], { cwd: dir });
    assert.equal(broken.code, 1);
    assert.match(broken.out, /telegram\.token/);
    const demo = await run(['demo'], { cwd: dir });
    assert.equal(demo.code, 2);
    assert.match(demo.out, /BotFather/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cli: check passes against working Google and Telegram', async () => {
  const s = await setup();
  try {
    const r = await run(['check'], { cwd: s.dir, env: { PG_TOKEN: TOKEN } });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Telegram bot @playgram_test_bot/);
    assert.match(r.out, /service account playgram-demo@/);
    assert.match(r.out, /read 4 track\(s\)/);
    assert.match(r.out, /vitals available/);
    assert.match(r.out, /All good/);
    assert.doesNotMatch(r.out, new RegExp(TOKEN.split(':')[1]), 'never prints the bot token');
  } finally {
    await s.close();
  }
});

test('cli: once does a full pass, keeps state, and the next run only posts new things', async () => {
  const s = await setup();
  try {
    const first = await run(['once'], { cwd: s.dir, env: { PG_TOKEN: TOKEN } });
    assert.equal(first.code, 0, first.out);
    assert.ok(s.tg.find(/Watching reviews/).length === 1);
    assert.ok(s.tg.find(/Daily Play digest/).length === 1);

    s.data.apps['com.example.demo'].reviews.push({
      reviewId: 'gp:cli-1',
      authorName: 'Cron Tester',
      comments: [{ userComment: { text: 'Works from cron', starRating: 4, lastModified: { seconds: String(Math.floor(Date.now() / 1000)) } } }],
    });
    const second = await run(['once'], { cwd: s.dir, env: { PG_TOKEN: TOKEN } });
    assert.equal(second.code, 0, second.out);
    assert.equal(s.tg.find(/Watching reviews/).length, 1, 'no second bootstrap');
    assert.equal(s.tg.find(/Daily Play digest/).length, 1, 'digest once a day');
    assert.equal(s.tg.find(/Works from cron/).length, 1);

    // A button press queued between runs is handled by the next run.
    s.tg.press(s.tg.find(/Works from cron/)[0], /Templates/);
    await run(['once'], { cwd: s.dir, env: { PG_TOKEN: TOKEN } });
    assert.ok(s.tg.last(/Pick a template/));
  } finally {
    await s.close();
  }
});

test('cli: demo mode runs the real bot against the built-in fake Google Play', async () => {
  const tg = await startFakeTelegram({ token: TOKEN });
  const child = spawn(process.execPath, [BIN, 'demo'], { env: { ...process.env, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_BASE: tg.apiBase } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  try {
    await waitFor(() => /Demo is running/.test(out));
    tg.userSays('/start', { userId: 777 });
    await waitFor(() => tg.last(/you now control this bot/));
    await waitFor(() => tg.last(/Watching reviews/));
    await waitFor(() => tg.last(/Autopilot is watching/));

    tg.userSays('/crash', { userId: 777 });
    const alert = await waitFor(() => tg.last(/guard stopped/));
    assert.match(alert.text, /Halted the rollout/);

    tg.userSays('/newreview', { userId: 777 });
    await waitFor(() => tg.last(/Meera Patel/));

    // Someone else cannot take over the demo.
    tg.userSays('/releases', { userId: 888 });
    tg.userSays('/status', { userId: 777 });
    await waitFor(() => tg.last(/playgram \d/));
    assert.equal(tg.find(/<b>production<\/b>/).length, 0);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.on('close', r));
    await tg.close();
  }
  assert.doesNotMatch(out, /AAtestTOKEN/, 'never logs the bot token');
});

test('cli: init finds your ids from /start and writes a valid config without the token in it', async () => {
  const tg = await startFakeTelegram({ token: TOKEN });
  const dir = await mkdtemp(path.join(tmpdir(), 'playgram-init-'));
  const child = spawn(process.execPath, [BIN, 'init'], { cwd: dir, env: { ...process.env, TELEGRAM_API_BASE: tg.apiBase } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const answer = async (prompt, text) => {
    await waitFor(() => out.includes(prompt));
    child.stdin.write(`${text}\n`);
  };
  try {
    await answer('Bot token:', TOKEN);
    await waitFor(() => /Waiting up to 2 minutes/.test(out));
    tg.userSays('/start', { userId: 4321, chatId: 4321 });
    await answer('Path to the service account JSON key', '');
    await answer('Package names', 'com.example.one, com.example.two');
    const code = await new Promise((r) => child.on('close', r));
    assert.equal(code, 0, out);
    const { readFile } = await import('node:fs/promises');
    const raw = await readFile(path.join(dir, 'playgram.config.json'), 'utf8');
    assert.doesNotMatch(raw, /AAtest/, 'token is not written into the config');
    const env = await readFile(path.join(dir, '.env'), 'utf8');
    assert.equal(env, `TELEGRAM_BOT_TOKEN=${TOKEN}\n`);
    const { buildConfig } = await import('../../src/config.js');
    const cfg = buildConfig(JSON.parse(raw), { env: { TELEGRAM_BOT_TOKEN: TOKEN }, baseDir: dir });
    assert.deepEqual(cfg.telegram.admins, [4321]);
    assert.equal(cfg.telegram.chatId, 4321);
    assert.deepEqual(cfg.apps.map((a) => a.packageName), ['com.example.one', 'com.example.two']);
    assert.equal(cfg.google.serviceAccountFile, path.join(dir, 'service-account.json'));
  } finally {
    child.kill();
    await tg.close();
    await rm(dir, { recursive: true, force: true });
  }
});
