import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../../src/store.js';
import { esc, fillTemplate, formatReview, pct, stars, truncate } from '../../src/telegram/format.js';
import { redact } from '../../src/log.js';
import { HttpError, requestJson } from '../../src/http.js';
import { clampReply, ReplyDrafter } from '../../src/features/ai.js';
import { digestDue, localParts } from '../../src/features/digest.js';

test('store: atomic save, private file, short callback ids, pending replies', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pg-store-'));
  const file = path.join(dir, 'sub', 'state.json');
  const s = await Store.open(file);
  const id = s.token({ t: 'x', long: 'y'.repeat(500) });
  assert.ok(Buffer.byteLength(`x:${id}`) <= 64);
  assert.equal(s.resolve(id).t, 'x');
  s.setPending(1, 2, { kind: 'reply' });
  await Promise.all([s.save(), s.save(), s.save()]);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const again = await Store.open(file);
  assert.equal(again.resolve(id).long.length, 500);
  assert.equal(again.peekPending(1, 2).kind, 'reply');
  assert.equal(again.takePending(1, 2).kind, 'reply');
  assert.equal(again.takePending(1, 2), null);
  again.forget(id);
  assert.equal(again.resolve(id), null);
  const expired = again.token({ t: 'old' }, -1);
  assert.equal(again.resolve(expired), null);
  JSON.parse(await readFile(file, 'utf8'));
});

test('store: a broken state file gives a clear error', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pg-store-'));
  const file = path.join(dir, 'state.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, '{oops');
  await assert.rejects(Store.open(file), /Could not read state file/);
});

test('format helpers escape HTML and fill templates', () => {
  assert.equal(esc('<a&b>'), '&lt;a&amp;b&gt;');
  assert.equal(stars(3), '★★★☆☆');
  assert.equal(truncate('abcdef', 4), 'abc…');
  assert.equal(pct(0.0123), '1.23%');
  assert.equal(pct(null), 'n/a');
  assert.equal(fillTemplate('Hi {name}, {app} {stars}', { review: { author: 'Asha Rao', stars: 4 }, app: { name: 'X' } }), 'Hi Asha, X 4');
  assert.equal(fillTemplate('Hi {name}', { review: { author: 'A user' }, app: {} }), 'Hi there');
  const text = formatReview({ author: '<x>', stars: 2, text: 'a<b', appVersionName: '1.0', device: 'Pixel', reply: { text: 'ok' } }, { name: 'App' });
  assert.match(text, /&lt;x&gt;/);
  assert.match(text, /a&lt;b/);
  assert.match(text, /Your reply:<\/b> ok/);
});

test('logger redacts secrets', () => {
  const out = redact('token 123456789:AAtestTOKENtestTOKENtestTOKEN12345 and ya29.abc.def and Bearer xyz and sk-abcdefghijklmnopqrstu');
  assert.doesNotMatch(out, /AAtest|ya29|xyz|sk-abc/);
});

test('http: retries 5xx and 429, hides bot tokens in errors', async () => {
  let n = 0;
  const flaky = async () => {
    n += 1;
    if (n === 1) return new Response('{}', { status: 503 });
    if (n === 2) return new Response(JSON.stringify({ ok: false, parameters: { retry_after: 0 } }), { status: 429 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  assert.deepEqual(await requestJson('http://x/y', { fetchImpl: flaky, retryBaseMs: 1 }), { ok: true });
  assert.equal(n, 3);

  const notFound = async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 404 });
  await assert.rejects(requestJson('http://x/bot123:SECRET/getMe?a=1', { fetchImpl: notFound }), (e) => e instanceof HttpError && e.status === 404 && !e.message.includes('SECRET') && /nope/.test(e.message));

  const down = async () => {
    throw new Error('ECONNREFUSED');
  };
  await assert.rejects(requestJson('http://x/', { fetchImpl: down, retries: 1, retryBaseMs: 1 }), /Network error/);
});

test('ai: clampReply keeps replies short; drafter talks OpenAI-compatible JSON', async () => {
  assert.equal(clampReply('short'), 'short');
  const long = clampReply('word '.repeat(200));
  assert.ok(long.length <= 350);
  assert.ok(long.endsWith('…'));

  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, body: JSON.parse(init.body), auth: init.headers.authorization };
    return new Response(JSON.stringify({ choices: [{ message: { content: '"Thanks Asha!"' } }] }), { status: 200 });
  };
  const d = new ReplyDrafter({ enabled: true, apiKey: 'k', baseUrl: 'https://api.example.com/v1/', model: 'm', signature: '- Team' }, { fetchImpl });
  assert.equal(await d.draft({ author: 'Asha Rao', stars: 5, text: 'Nice' }, { name: 'App' }), 'Thanks Asha!');
  assert.equal(seen.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(seen.auth, 'Bearer k');
  assert.match(seen.body.messages[1].content, /Reviewer first name: Asha[\s\S]*- Team/);
  await assert.rejects(new ReplyDrafter({ enabled: false }).draft({}, {}), /turned off/);
});

test('digest: due once per local day after the set hour', () => {
  // 2026-12-16 03:30 UTC = 09:00 in Asia/Kolkata
  const t = Date.UTC(2026, 11, 16, 3, 30);
  assert.deepEqual(localParts(t, 'Asia/Kolkata'), { day: '2026-12-16', hour: 9 });
  const ctx = { now: () => t, config: { schedule: { digestAtHour: 9, timezone: 'Asia/Kolkata' } }, store: { data: { digest: { lastSentDay: null } } } };
  assert.equal(digestDue(ctx), true);
  ctx.store.data.digest.lastSentDay = '2026-12-16';
  assert.equal(digestDue(ctx), false);
  ctx.config.schedule.digestAtHour = 10;
  ctx.store.data.digest.lastSentDay = null;
  assert.equal(digestDue(ctx), false);
  ctx.config.schedule.digestAtHour = null;
  assert.equal(digestDue(ctx), false);
});

test('explainError turns Google errors into next steps', async () => {
  const { explainError } = await import('../../src/app.js');
  assert.match(explainError(new HttpError('POST https://oauth2.googleapis.com/token failed (400): Invalid grant: account not found', { status: 400 })), /key file is current[\s\S]*clock/);
  assert.match(explainError(new HttpError('x', { status: 403 })), /Users and permissions/);
  assert.match(explainError(new HttpError('x', { status: 404 })), /package name/);
});
