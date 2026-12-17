import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify } from 'node:crypto';
import { GoogleAuth, signJwt } from '../../src/google/auth.js';
import { normalizeReview } from '../../src/google/publisher.js';
import { aggregateRows, fromDateTime, toDateTime } from '../../src/google/reporting.js';
import { makeServiceAccount } from '../../src/demo/fake-play.js';

const { account, publicKey } = makeServiceAccount();

test('signJwt makes a valid RS256 token with the right claims', () => {
  const jwt = signJwt(account, { scope: 's1', audience: 'https://oauth2.googleapis.com/token', now: 1000 });
  const [h, c, sig] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT', kid: 'demo-key' });
  assert.deepEqual(claims, { iss: account.client_email, scope: 's1', aud: 'https://oauth2.googleapis.com/token', iat: 1000, exp: 4600 });
  const v = createVerify('RSA-SHA256');
  v.update(`${h}.${c}`);
  assert.ok(v.verify(publicKey, Buffer.from(sig, 'base64url')));
});

test('GoogleAuth caches tokens per scope and shares concurrent requests', async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    const form = new URLSearchParams(init.body);
    assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    return new Response(JSON.stringify({ access_token: `tok-${calls}`, expires_in: 3600 }), { status: 200 });
  };
  const auth = new GoogleAuth(account, { tokenUrl: 'http://x/token', fetchImpl });
  const [a, b] = await Promise.all([auth.token('s1'), auth.token('s1')]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.equal(await auth.token('s1'), a);
  assert.notEqual(await auth.token('s2'), a);
  assert.equal(calls, 2);
  assert.deepEqual(await auth.headers('s1'), { authorization: `Bearer ${a}` });
});

test('normalizeReview flattens the API shape', () => {
  const r = normalizeReview({
    reviewId: 'r1',
    authorName: 'Kim',
    comments: [
      { userComment: { text: ' Great ', originalText: 'Super', starRating: 5, reviewerLanguage: 'de', appVersionName: '1.2', deviceMetadata: { manufacturer: 'Google', productName: 'Pixel 9' }, lastModified: { seconds: '100' } } },
      { developerComment: { text: 'Thanks', lastModified: { seconds: '200' } } },
    ],
  });
  assert.deepEqual(
    { id: r.id, author: r.author, stars: r.stars, text: r.text, originalText: r.originalText, device: r.device, lastModified: r.lastModified, reply: r.reply },
    { id: 'r1', author: 'Kim', stars: 5, text: 'Great', originalText: 'Super', device: 'Google Pixel 9', lastModified: 100, reply: { text: 'Thanks', lastModified: 200 } },
  );
  assert.equal(normalizeReview({ reviewId: 'x' }).author, 'A user');
});

test('aggregateRows weights hourly rates by users and filters version codes', () => {
  const row = (code, rate, users) => ({ dimensions: [{ dimension: 'versionCode', stringValue: code }], metrics: [{ metric: 'userPerceivedCrashRate', decimalValue: { value: String(rate) } }, { metric: 'distinctUsers', decimalValue: { value: String(users) } }] });
  const out = aggregateRows([row('20', 0.01, 100), row('20', 0.03, 300), row('10', 0.5, 1000)], { rateMetric: 'userPerceivedCrashRate', rawMetric: 'crashRate', versionCodes: ['20'] });
  assert.equal(out.users, 400);
  assert.ok(Math.abs(out.rate - 0.025) < 1e-12);
  assert.equal(out.hours, 2);
  assert.deepEqual(aggregateRows([], { rateMetric: 'a', rawMetric: 'b' }), { rate: null, rawRate: null, users: 0, hours: 0 });
});

test('DateTime helpers round-trip', () => {
  const d = new Date(Date.UTC(2026, 11, 16, 7));
  assert.deepEqual(toDateTime(d), { year: 2026, month: 12, day: 16, hours: 7, timeZone: { id: 'UTC' } });
  assert.equal(fromDateTime(toDateTime(d)).getTime(), d.getTime());
});
