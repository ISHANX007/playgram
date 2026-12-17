// A fake Google Play backend (OAuth token endpoint, androidpublisher v3, reporting v1beta1).
// Used by `playgram demo` and by the test suite. It follows the real API shapes and the
// rules that matter for rollouts (edits, commit, no lowering a rollout, one staged release).

import { createServer } from 'node:http';
import { createVerify, generateKeyPairSync } from 'node:crypto';

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const gerror = (res, status, message) => json(res, status, { error: { code: status, message, status: 'FAILED_PRECONDITION' } });
const keyOf = (r) => [...(r.versionCodes || [])].map(String).sort().join(',');

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

export function makeServiceAccount() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    account: {
      type: 'service_account',
      project_id: 'playgram-demo',
      private_key_id: 'demo-key',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      client_email: 'playgram-demo@playgram-demo.iam.gserviceaccount.com',
      token_uri: 'set-by-fake',
    },
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

export function demoData(now = Date.now()) {
  const s = Math.floor(now / 1000);
  const review = (id, author, stars, text, ago, extra = {}) => ({
    reviewId: id,
    authorName: author,
    comments: [
      {
        userComment: {
          text,
          starRating: stars,
          reviewerLanguage: extra.lang || 'en',
          appVersionName: extra.versionName || '2.4.0',
          appVersionCode: extra.versionCode || 240,
          androidOsVersion: 34,
          device: 'a54x',
          deviceMetadata: { manufacturer: extra.maker || 'Samsung', productName: extra.model || 'Galaxy A54' },
          thumbsUpCount: extra.thumbs || 0,
          lastModified: { seconds: String(s - ago) },
        },
      },
      ...(extra.reply ? [{ developerComment: { text: extra.reply, lastModified: { seconds: String(s - ago + 600) } } }] : []),
    ],
  });
  return {
    apps: {
      'com.example.demo': {
        reviews: [
          review('gp:demo-1', 'Priya Sharma', 5, 'Super smooth app, the dark mode is lovely!', 3600 * 30, { reply: 'Thanks Priya!' }),
          review('gp:demo-2', 'Rahul Verma', 2, 'Crashes when I open the downloads tab on my phone.', 3600 * 5, { maker: 'Xiaomi', model: 'Redmi Note 12' }),
          review('gp:demo-3', 'Ana Souza', 4, 'Muito bom, mas falta modo offline.', 3600 * 2, { lang: 'pt' }),
        ],
        tracks: {
          production: {
            track: 'production',
            releases: [
              { name: '2.5.0', versionCodes: ['250'], status: 'inProgress', userFraction: 0.05, releaseNotes: [{ language: 'en-US', text: 'Faster downloads' }] },
              { name: '2.4.0', versionCodes: ['240'], status: 'completed' },
            ],
          },
          beta: { track: 'beta', releases: [{ name: '2.5.0', versionCodes: ['250'], status: 'completed' }] },
          internal: { track: 'internal', releases: [{ name: '2.6.0-rc1', versionCodes: ['260'], status: 'completed' }] },
          alpha: { track: 'alpha', releases: [] },
        },
        vitals: {
          // per version code: rates are fractions, users per hour
          240: { crash: 0.004, anr: 0.002, users: 900 },
          250: { crash: 0.006, anr: 0.002, users: 60 },
        },
      },
    },
  };
}

/**
 * Start the fake backend.
 * @param {object} opts { data, publicKey (verify JWTs), requireReviewFlag (simulate managed publishing) }
 */
export async function startFakePlay({ data = demoData(), publicKey = null, requireReviewFlag = false, port = 0 } = {}) {
  const state = { data, edits: new Map(), nextEdit: 1, calls: [], tokensIssued: 0, requireReviewFlag, replies: [] };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    const path = url.pathname;
    const body = await readBody(req);
    state.calls.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), body });

    try {
      // ---------------------------------------------------------------- OAuth
      if (path === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(body);
        if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') return json(res, 400, { error: 'unsupported_grant_type' });
        const jwt = form.get('assertion') || '';
        const [h, c, sig] = jwt.split('.');
        if (!h || !c || !sig) return json(res, 400, { error: 'invalid_grant', error_description: 'malformed JWT' });
        const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
        if (publicKey) {
          const v = createVerify('RSA-SHA256');
          v.update(`${h}.${c}`);
          if (!v.verify(publicKey, Buffer.from(sig, 'base64url'))) return json(res, 400, { error: 'invalid_grant', error_description: 'bad signature' });
        }
        if (!claims.scope || !claims.iss || claims.exp <= claims.iat) return json(res, 400, { error: 'invalid_grant', error_description: 'bad claims' });
        state.tokensIssued += 1;
        return json(res, 200, { access_token: `ya29.fake-${state.tokensIssued}-${claims.scope.split('/').pop()}`, expires_in: 3599, token_type: 'Bearer' });
      }

      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer ya29.fake-')) return gerror(res, 401, 'Request had invalid authentication credentials.');

      // ---------------------------------------------------------------- publisher
      let m = path.match(/^\/androidpublisher\/v3\/applications\/([^/]+)\/(.*)$/);
      if (m) {
        if (!auth.endsWith('androidpublisher')) return gerror(res, 403, 'Request had insufficient authentication scopes.');
        const pkg = decodeURIComponent(m[1]);
        const app = state.data.apps[pkg];
        if (!app) return gerror(res, 404, `Package not found: ${pkg}.`);
        const rest = m[2];

        if (rest === 'reviews' && req.method === 'GET') {
          const max = Number(url.searchParams.get('maxResults')) || 10;
          const start = Number(url.searchParams.get('token') || 0);
          const list = [...app.reviews].sort((a, b) => Number(b.comments[0].userComment.lastModified.seconds) - Number(a.comments[0].userComment.lastModified.seconds));
          const page = list.slice(start, start + max);
          const out = { reviews: page, pageInfo: { totalResults: list.length, resultPerPage: page.length, startIndex: start } };
          if (start + max < list.length) out.tokenPagination = { nextPageToken: String(start + max) };
          return json(res, 200, out);
        }
        let rm = rest.match(/^reviews\/([^/:]+)(:reply)?$/);
        if (rm) {
          const review = app.reviews.find((r) => r.reviewId === decodeURIComponent(rm[1]));
          if (!review) return gerror(res, 404, 'Review not found.');
          if (!rm[2] && req.method === 'GET') return json(res, 200, review);
          if (rm[2] && req.method === 'POST') {
            const { replyText } = JSON.parse(body || '{}');
            if (!replyText) return gerror(res, 400, 'replyText is required');
            if (replyText.length > 350) return gerror(res, 400, 'Reply text is too long.');
            const seconds = String(Math.floor(Date.now() / 1000));
            review.comments = review.comments.filter((c) => !c.developerComment);
            review.comments.push({ developerComment: { text: replyText, lastModified: { seconds } } });
            state.replies.push({ pkg, reviewId: review.reviewId, replyText });
            return json(res, 200, { result: { replyText, lastEdited: { seconds } } });
          }
        }

        if (rest === 'edits' && req.method === 'POST') {
          const id = `edit-${state.nextEdit++}`;
          state.edits.set(id, { pkg, tracks: structuredClone(app.tracks) });
          return json(res, 200, { id, expiryTimeSeconds: String(Math.floor(Date.now() / 1000) + 3600) });
        }
        const em = rest.match(/^edits\/([^/:]+)(:commit)?(?:\/tracks(?:\/([^/]+))?)?$/);
        if (em) {
          const editId = decodeURIComponent(em[1]);
          const edit = state.edits.get(editId);
          if (!edit || edit.pkg !== pkg) return gerror(res, 404, 'Edit not found or expired.');
          const trackName = em[3] ? decodeURIComponent(em[3]) : null;

          if (em[2] && req.method === 'POST') {
            if (state.requireReviewFlag && url.searchParams.get('changesNotSentForReview') !== 'true') {
              return gerror(res, 400, 'Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true. Once committed, the changes in this edit can be sent for review from the Google Play Console UI.');
            }
            app.tracks = edit.tracks;
            state.edits.delete(editId);
            return json(res, 200, { id: editId });
          }
          if (!em[2] && !path.includes('/tracks') && req.method === 'DELETE') {
            state.edits.delete(editId);
            res.writeHead(204).end();
            return;
          }
          if (path.endsWith('/tracks') && req.method === 'GET') return json(res, 200, { kind: 'androidpublisher#tracksListResponse', tracks: Object.values(edit.tracks) });
          if (trackName && req.method === 'GET') {
            const t = edit.tracks[trackName];
            if (!t) return gerror(res, 404, `Track ${trackName} not found.`);
            return json(res, 200, t);
          }
          if (trackName && req.method === 'PUT') {
            const update = JSON.parse(body || '{}');
            const problem = applyTrackUpdate(edit.tracks, trackName, update);
            if (problem) return gerror(res, 400, problem);
            return json(res, 200, edit.tracks[trackName]);
          }
        }
        return gerror(res, 404, `No fake route for ${req.method} ${path}`);
      }

      // ---------------------------------------------------------------- reporting
      m = path.match(/^\/v1beta1\/apps\/([^/]+)\/(crashRateMetricSet|anrRateMetricSet)(:query)?$/);
      if (m) {
        if (!auth.endsWith('playdeveloperreporting')) return gerror(res, 403, 'Request had insufficient authentication scopes.');
        const pkg = decodeURIComponent(m[1]);
        const app = state.data.apps[pkg];
        if (!app) return gerror(res, 404, `App ${pkg} not found.`);
        const kind = m[2] === 'crashRateMetricSet' ? 'crash' : 'anr';
        const latest = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - 2 * 3_600_000);
        if (!m[3]) {
          const dt = (d) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hours: d.getUTCHours(), timeZone: { id: 'UTC' } });
          return json(res, 200, { name: `apps/${pkg}/${m[2]}`, freshnessInfo: { freshnesses: [{ aggregationPeriod: 'HOURLY', latestEndTime: dt(latest) }] } });
        }
        const q = JSON.parse(body || '{}');
        const ts = q.timelineSpec || {};
        if (ts.aggregationPeriod !== 'HOURLY' && ts.aggregationPeriod !== 'DAILY') return gerror(res, 400, 'aggregationPeriod is required');
        const toDate = (d) => new Date(Date.UTC(d.year, d.month - 1, d.day, d.hours || 0));
        const start = toDate(ts.startTime);
        const end = toDate(ts.endTime);
        const step = ts.aggregationPeriod === 'HOURLY' ? 3_600_000 : 86_400_000;
        const rows = [];
        const rateName = kind === 'crash' ? 'userPerceivedCrashRate' : 'userPerceivedAnrRate';
        const rawName = kind === 'crash' ? 'crashRate' : 'anrRate';
        for (let t = start.getTime(); t < end.getTime(); t += step) {
          for (const [code, v] of Object.entries(app.vitals || {})) {
            const d = new Date(t);
            rows.push({
              aggregationPeriod: ts.aggregationPeriod,
              startTime: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hours: d.getUTCHours(), timeZone: { id: 'UTC' } },
              dimensions: [{ dimension: 'versionCode', stringValue: String(code) }],
              metrics: [
                { metric: rateName, decimalValue: { value: String(v[kind]) } },
                { metric: rawName, decimalValue: { value: String(v[kind] * 1.3) } },
                { metric: 'distinctUsers', decimalValue: { value: String(v.users) } },
              ],
            });
          }
        }
        return json(res, 200, { rows });
      }

      return gerror(res, 404, `No fake route for ${req.method} ${path}`);
    } catch (error) {
      return gerror(res, 500, error.message);
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    base,
    endpoints: { token: `${base}/token`, publisher: `${base}/androidpublisher/v3`, reporting: `${base}/v1beta1` },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Play's rules for a track update, enough to catch real mistakes. Returns an error message or null. */
export function applyTrackUpdate(tracks, trackName, update) {
  const track = (tracks[trackName] ||= { track: trackName, releases: [] });
  for (const rel of update.releases || []) {
    if (!rel.versionCodes?.length) return 'Release must have version codes.';
    if (rel.status === 'inProgress' || rel.status === 'halted') {
      if (rel.status === 'inProgress' && !(rel.userFraction > 0 && rel.userFraction < 1)) return 'userFraction must be between 0 and 1 for an inProgress release.';
      if (rel.userFraction !== undefined && !(rel.userFraction > 0 && rel.userFraction < 1)) return 'userFraction must be between 0 and 1.';
    } else if (rel.userFraction !== undefined) return 'userFraction can only be set for inProgress or halted releases.';
    const key = keyOf(rel);
    const existing = track.releases.find((r) => keyOf(r) === key);
    if (existing && rel.status === 'inProgress' && existing.status === 'inProgress' && rel.userFraction < existing.userFraction) {
      return 'You cannot reduce the rollout percentage of a release. Halt the release instead.';
    }
    if (rel.status === 'completed') {
      track.releases = track.releases.filter((r) => keyOf(r) === key ? false : r.status !== 'completed');
      track.releases.unshift({ ...rel });
    } else if (existing) {
      Object.keys(existing).forEach((k) => delete existing[k]);
      Object.assign(existing, rel);
      if (existing.userFraction === undefined && existing.status === 'halted') delete existing.userFraction;
    } else {
      if ((rel.status === 'inProgress' || rel.status === 'halted') && track.releases.some((r) => r.status === 'inProgress' || r.status === 'halted')) {
        return 'This track already has a staged rollout. Complete or halt it first.';
      }
      track.releases.unshift({ ...rel });
    }
  }
  return null;
}
