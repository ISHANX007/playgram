import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildConfig, ConfigError, loadConfigFile, loadServiceAccount } from '../../src/config.js';

const TOKEN = '123456789:AAtestTOKENtestTOKENtestTOKEN12345';
const base = (extra = {}) => ({ telegram: { token: TOKEN, chatId: 5, admins: ['7'] }, google: { serviceAccountFile: 'sa.json' }, apps: [{ packageName: 'com.example.app' }], ...extra });

test('fills defaults and per-app settings', () => {
  const c = buildConfig(base({ defaults: { guard: { action: 'notify' } }, apps: [{ packageName: 'com.example.app', autopilot: { enabled: true } }] }), { env: {}, baseDir: '/x' });
  const app = c.apps[0];
  assert.equal(app.name, 'com.example.app');
  assert.equal(app.guard.action, 'notify');
  assert.equal(app.guard.maxUserPerceivedCrashRate, 1.09);
  assert.equal(app.autopilot.enabled, true);
  assert.deepEqual(app.autopilot.steps, [1, 2, 5, 10, 20, 50, 100]);
  assert.deepEqual(c.telegram.admins, [7]);
  assert.equal(c.google.serviceAccountFile, path.resolve('/x', 'sa.json'));
});

test('reads secrets from env:NAME and TELEGRAM_BOT_TOKEN', () => {
  const c = buildConfig(base({ telegram: { token: 'env:MY_TOKEN', chatId: 5, admins: [7] } }), { env: { MY_TOKEN: TOKEN } });
  assert.equal(c.telegram.token, TOKEN);
  const d = buildConfig(base({ telegram: { chatId: 5, admins: [7] } }), { env: { TELEGRAM_BOT_TOKEN: TOKEN } });
  assert.equal(d.telegram.token, TOKEN);
  assert.throws(() => buildConfig(base({ telegram: { token: 'env:NOPE', chatId: 5, admins: [7] } }), { env: {} }), /NOPE/);
});

test('collects every problem with friendly messages', () => {
  try {
    buildConfig({ telegram: { token: 'bad', admins: [] }, apps: [{ packageName: 'nope' }], schedule: { timezone: 'Mars/Base', digestAtHour: 30 } }, { env: {} });
    assert.fail('should throw');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    const text = error.message;
    for (const part of ['bot token', 'chatId', 'admins', 'serviceAccountFile', 'packageName', 'timezone', 'digestAtHour']) assert.match(text, new RegExp(part));
  }
});

test('rejects bad autopilot steps, guard action and long templates', () => {
  assert.throws(() => buildConfig(base({ apps: [{ packageName: 'com.a.b', autopilot: { steps: [20, 5] } }] }), { env: {} }), /must go up/);
  assert.throws(() => buildConfig(base({ apps: [{ packageName: 'com.a.b', guard: { action: 'explode' } }] }), { env: {} }), /halt" or "notify/);
  assert.throws(() => buildConfig(base({ replyTemplates: [{ name: 'x', text: 'y'.repeat(351) }] }), { env: {} }), /350/);
  assert.throws(() => buildConfig(base({ apps: [{ packageName: 'com.a.b' }, { packageName: 'com.a.b' }] }), { env: {} }), /twice/);
  assert.throws(() => buildConfig(base({ ai: { enabled: true } }), { env: {} }), /apiKey/);
});

test('loads files and checks the service account', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pg-cfg-'));
  await assert.rejects(loadConfigFile(path.join(dir, 'missing.json')), /playgram init/);
  await writeFile(path.join(dir, 'bad.json'), '{ nope');
  await assert.rejects(loadConfigFile(path.join(dir, 'bad.json')), /not valid JSON/);
  await writeFile(path.join(dir, 'c.json'), JSON.stringify(base()));
  const c = await loadConfigFile(path.join(dir, 'c.json'), { env: {} });
  assert.equal(c.google.serviceAccountFile, path.join(dir, 'sa.json'));
  await assert.rejects(loadServiceAccount(c), /could not read/);
  await writeFile(path.join(dir, 'sa.json'), JSON.stringify({ type: 'authorized_user' }));
  await assert.rejects(loadServiceAccount(c), /service_account/);
  await writeFile(path.join(dir, 'sa.json'), JSON.stringify({ type: 'service_account', client_email: 'a@b', private_key: 'k' }));
  assert.equal((await loadServiceAccount(c)).client_email, 'a@b');
});
