// End-to-end: the real bot code, the real HTTP clients, a fake Telegram and a fake Google Play.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, ADMIN, CHAT } from '../helpers/world.js';
import { buttons } from '../helpers/fake-telegram.js';

const prodTrack = (w) => w.app.tracks.production;
const staged = (w) => prodTrack(w).releases.find((r) => r.status === 'inProgress' || r.status === 'halted');

test('setup: bot registers its commands and answers /start with the menu', async () => {
  const w = await makeWorld();
  try {
    assert.ok(w.tg.state.commands.some((c) => c.command === 'releases'));
    await w.say('/start');
    const msg = w.tg.last();
    assert.match(msg.text, /Google Play Console in Telegram/);
    assert.ok(buttons(msg).some((b) => b.text.includes('Releases')));
  } finally {
    await w.close();
  }
});

test('reviews: first run does not flood, then a new review becomes a card and a template reply gets posted after confirm', async () => {
  const w = await makeWorld();
  try {
    await w.bot.runReviews();
    assert.equal(w.tg.find(/Rahul/).length, 0, 'old reviews must not be posted on the first run');
    assert.match(w.tg.last().text, /Watching reviews for <b>Demo App<\/b>[\s\S]*3 review\(s\)[\s\S]*2 without a reply/);

    // A new review arrives.
    w.app.reviews.push({
      reviewId: 'gp:new-1',
      authorName: 'Meera <Patel>',
      comments: [{ userComment: { text: 'Logs me out & crashes', starRating: 1, reviewerLanguage: 'en', appVersionName: '2.5.0', appVersionCode: 250, lastModified: { seconds: String(Math.floor(Date.now() / 1000)) } } }],
    });
    await w.bot.runReviews();
    const card = w.tg.last();
    assert.match(card.text, /Meera &lt;Patel&gt;/, 'names are HTML-escaped');
    assert.match(card.text, /Logs me out &amp; crashes/);
    assert.ok(buttons(card).some((b) => /Write reply/.test(b.text)));

    // Nothing new: no new card.
    const before = w.tg.sent().length;
    await w.bot.runReviews();
    assert.equal(w.tg.sent().length, before);

    // Template -> preview -> send.
    await w.press(card, /Templates/);
    const picker = w.tg.last();
    await w.press(picker, buttons(picker)[0].text);
    const preview = w.tg.last();
    assert.match(preview.text, /it will be public on Google Play/);
    assert.equal(w.play.state.replies.length, 0, 'nothing is posted before confirming');
    await w.press(preview, /Send reply/);
    assert.equal(w.play.state.replies.length, 1);
    assert.equal(w.play.state.replies[0].reviewId, 'gp:new-1');
    assert.match(w.play.state.replies[0].replyText, /Meera/);
    assert.match(w.tg.last(/Reply posted/).text, /Reply posted on Google Play/);

    // The confirm button is one-shot.
    await w.press(preview, /Send reply/).catch(() => null);
    assert.equal(w.play.state.replies.length, 1, 'pressing Send twice posts only once');
  } finally {
    await w.close();
  }
});

test('reviews: typed reply via force-reply, too-long reply is refused, /cancel works', async () => {
  const w = await makeWorld();
  try {
    await w.say('/reviews');
    const card = w.tg.find(/Rahul Verma/)[0];
    assert.ok(card, 'unanswered review is listed');
    assert.equal(w.tg.find(/Priya Sharma/).length, 0, 'answered reviews are not listed');

    await w.press(card, /Write reply/);
    assert.match(w.tg.last().text, /Type your reply/);
    await w.say('x'.repeat(400));
    assert.match(w.tg.last().text, /400 characters/);
    await w.say('Sorry Rahul! Version 2.5.1 fixes the downloads tab crash.');
    const preview = w.tg.last();
    assert.match(preview.text, /Version 2\.5\.1 fixes/);
    await w.press(preview, /Send reply/);
    assert.equal(w.play.state.replies.at(-1).replyText, 'Sorry Rahul! Version 2.5.1 fixes the downloads tab crash.');

    await w.press(card, /Write reply/);
    await w.say('/cancel');
    const count = w.tg.sent().length;
    await w.say('this should be ignored now');
    assert.equal(w.tg.sent().length, count, 'after /cancel plain text is ignored');
  } finally {
    await w.close();
  }
});

test('security: strangers cannot press buttons or run commands', async () => {
  const w = await makeWorld();
  try {
    await w.say('/releases');
    const prodMsg = w.tg.find(/<b>production<\/b>/)[0];
    const count = w.tg.sent().length;
    await w.say('/releases', { userId: 999 });
    assert.equal(w.tg.sent().length, count, 'non-admin command ignored in group');
    await w.press(prodMsg, /Halt/, { userId: 999 });
    assert.match(w.tg.state.answers.at(-1).text, /Only the app owners/);
    assert.equal(staged(w).status, 'inProgress');
    await w.say('/id', { userId: 999 });
    assert.match(w.tg.last().text, /Your user id: <code>999<\/code>/);
  } finally {
    await w.close();
  }
});

test('releases: raise rollout, halt and resume, all with confirmation', async () => {
  const w = await makeWorld();
  try {
    await w.say('/releases');
    const prodMsg = w.tg.find(/<b>production<\/b>/)[0];
    assert.match(prodMsg.text, /2\.5\.0: rolling out to 5%/);
    assert.match(prodMsg.text, /healthy/);

    await w.press(prodMsg, '20%');
    const ask = w.tg.last();
    assert.match(ask.text, /from 5% to <b>20%<\/b>/);
    assert.equal(staged(w).userFraction, 0.05, 'nothing changes before Yes');
    await w.press(ask, /Yes, do it/);
    assert.equal(staged(w).userFraction, 0.2);
    assert.match(w.tg.state.messages.find((m) => m.message_id === ask.message_id).text, /now rolls out to 20%/);
    // Previous full release is kept.
    assert.ok(prodTrack(w).releases.some((r) => r.status === 'completed' && r.versionCodes[0] === '240'));

    await w.press(prodMsg, /Halt/);
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).status, 'halted');
    assert.equal(staged(w).userFraction, 0.2);

    await w.say('/releases');
    const again = w.tg.find(/<b>production<\/b>/).at(-1);
    assert.match(again.text, /halted at 20%/);
    await w.press(again, /Resume/);
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).status, 'inProgress');

    // Cancel changes nothing.
    await w.say('/releases');
    const third = w.tg.find(/<b>production<\/b>/).at(-1);
    await w.press(third, '100%');
    await w.press(w.tg.last(), /Cancel/);
    assert.equal(staged(w).userFraction, 0.2);
    assert.match(w.tg.last().text, /Cancelled/);
  } finally {
    await w.close();
  }
});

test('releases: an old button cannot undo a newer change (race protection)', async () => {
  const w = await makeWorld();
  try {
    await w.say('/releases');
    const prodMsg = w.tg.find(/<b>production<\/b>/)[0];
    await w.press(prodMsg, '10%');
    const askTen = w.tg.last();
    await w.press(prodMsg, '50%');
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).userFraction, 0.5);
    await w.press(askTen, /Yes, do it/);
    assert.equal(staged(w).userFraction, 0.5, 'stale confirm must not change anything');
    assert.match(w.tg.state.messages.find((m) => m.message_id === askTen.message_id).text, /in the meantime|lowering/);
  } finally {
    await w.close();
  }
});

test('releases: 100% completes the release, then promote internal build to production 1%', async () => {
  const w = await makeWorld();
  try {
    await w.say('/releases');
    await w.press(w.tg.find(/<b>production<\/b>/)[0], '100%');
    await w.press(w.tg.last(), /Yes, do it/);
    assert.deepEqual(
      prodTrack(w).releases.map((r) => [r.versionCodes[0], r.status]),
      [['250', 'completed']],
    );

    await w.say('/releases');
    const internal = w.tg.find(/<b>internal<\/b>/).at(-1);
    await w.press(internal, /Promote to production/);
    const ask = w.tg.last();
    assert.match(ask.text, /2\.6\.0-rc1/);
    await w.press(ask, /Yes, promote/);
    const s = staged(w);
    assert.equal(s.versionCodes[0], '260');
    assert.equal(s.userFraction, 0.01);
    assert.match(w.tg.last(/production for 1%/).text, /now on production/);
  } finally {
    await w.close();
  }
});

test('releases: managed publishing apps get committed with changesNotSentForReview and a clear note', async () => {
  const w = await makeWorld({ requireReviewFlag: true });
  try {
    await w.say('/releases');
    await w.press(w.tg.find(/<b>production<\/b>/)[0], '10%');
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).userFraction, 0.1);
    const commits = w.play.state.calls.filter((c) => c.path.endsWith(':commit'));
    assert.equal(commits.at(-1).query.changesNotSentForReview, 'true');
    assert.match(w.tg.last(/10%/).text, /Send for review/);
  } finally {
    await w.close();
  }
});

test('dry run: buttons work but nothing changes on Google Play', async () => {
  const w = await makeWorld({ config: { dryRun: true } });
  try {
    await w.say('/releases');
    await w.press(w.tg.find(/<b>production<\/b>/)[0], '50%');
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).userFraction, 0.05);
    assert.match(w.tg.last(/Dry run/).text, /Nothing was changed/);
    assert.equal(w.play.state.calls.filter((c) => c.method === 'PUT').length, 0);
  } finally {
    await w.close();
  }
});

test('guard: a crash spike on the staged release halts it automatically and pauses autopilot', async () => {
  const w = await makeWorld({ app: { autopilot: { enabled: true, steps: [5, 20, 100], minHoursBetweenSteps: 0, requireApproval: false } } });
  try {
    await w.bot.runReleases(); // autopilot starts watching
    assert.match(w.tg.last().text, /Autopilot is watching/);

    w.app.vitals[250] = { crash: 0.031, anr: 0.002, users: 400 };
    await w.bot.runReleases();
    assert.equal(staged(w).status, 'halted');
    const alert = w.tg.last(/guard stopped/);
    assert.ok(alert, 'an alert is sent');
    assert.match(alert.text, /crash rate 3\.10% \(limit 1\.09%\)/);
    assert.ok(buttons(alert).some((b) => /Resume anyway/.test(b.text)));
    assert.equal(w.bot.store.data.autopilot['com.example.demo'].paused, true);

    // Next tick: no second alert, no autopilot step.
    const count = w.tg.sent().length;
    await w.bot.runReleases();
    assert.equal(w.tg.sent().length, count);
    assert.equal(staged(w).status, 'halted');
  } finally {
    await w.close();
  }
});

test('guard: notify mode only warns; low user counts are ignored', async () => {
  const w = await makeWorld({ app: { guard: { action: 'notify', minUsers: 100000 } } });
  try {
    w.app.vitals[250] = { crash: 0.05, anr: 0.002, users: 10 };
    await w.bot.runReleases();
    assert.equal(w.tg.find(/unhealthy|guard/).length, 0, 'too few users: no alert');

    w.bot.config.apps[0].guard.minUsers = 100;
    await w.bot.runReleases();
    const warn = w.tg.last(/looks unhealthy/);
    assert.ok(warn);
    assert.equal(staged(w).status, 'inProgress', 'notify mode does not halt');
    await w.press(warn, /Halt now/);
    await w.press(w.tg.last(), /Yes, do it/);
    assert.equal(staged(w).status, 'halted');
  } finally {
    await w.close();
  }
});

test('autopilot: waits for the time gate, asks for approval, steps on Go, and finishes at 100%', async () => {
  let clock = Date.now();
  const w = await makeWorld({
    now: () => clock,
    app: { autopilot: { enabled: true, steps: [5, 50, 100], minHoursBetweenSteps: 6, requireApproval: true } },
  });
  try {
    await w.bot.runReleases();
    assert.match(w.tg.last().text, /Autopilot is watching[\s\S]*Next step: 50% after 6h/);

    clock += 2 * 3_600_000;
    let count = w.tg.sent().length;
    await w.bot.runReleases();
    assert.equal(w.tg.sent().length, count, 'nothing before 6 hours');

    clock += 5 * 3_600_000;
    await w.bot.runReleases();
    const ask = w.tg.last();
    assert.match(ask.text, /ready to grow[\s\S]*to <b>50%<\/b>/);
    count = w.tg.sent().length;
    await w.bot.runReleases();
    assert.equal(w.tg.sent().length, count, 'asks only once per step');

    await w.press(ask, /Go to 50%/);
    assert.equal(staged(w).userFraction, 0.5);

    clock += 7 * 3_600_000;
    await w.bot.runReleases();
    await w.press(w.tg.last(), /Go to 100%/);
    assert.equal(staged(w), undefined);
    await w.bot.runReleases();
    assert.match(w.tg.last().text, /reached 100%/);
    assert.equal(w.bot.store.data.autopilot['com.example.demo'], undefined);
  } finally {
    await w.close();
  }
});

test('autopilot: pause button stops it, unhealthy release is never grown', async () => {
  let clock = Date.now();
  const w = await makeWorld({
    now: () => clock,
    app: { autopilot: { enabled: true, steps: [5, 10, 100], minHoursBetweenSteps: 1, requireApproval: false }, guard: { action: 'notify' } },
  });
  try {
    await w.bot.runReleases();
    w.app.vitals[250] = { crash: 0.02, anr: 0.002, users: 400 };
    clock += 2 * 3_600_000;
    await w.bot.runReleases();
    assert.equal(staged(w).userFraction, 0.05, 'unhealthy: no step');

    // The guard warned and paused autopilot for this release.
    assert.ok(w.tg.last(/looks unhealthy/));
    assert.equal(w.bot.store.data.autopilot['com.example.demo'].paused, true);

    w.app.vitals[250] = { crash: 0.002, anr: 0.001, users: 400 };
    clock += 2 * 3_600_000;
    await w.bot.runReleases();
    assert.equal(staged(w).userFraction, 0.05, 'paused: no step even when healthy again');

    await w.say('/autopilot');
    await w.press(w.tg.last(), /Turn on/);
    assert.match(w.tg.last().text, /on again/);
    await w.say('/autopilot');
    await w.press(w.tg.last(), /Pause/);
    clock += 2 * 3_600_000;
    await w.bot.runReleases();
    assert.equal(staged(w).userFraction, 0.05, 'paused by hand: no step');

    await w.say('/autopilot');
    await w.press(w.tg.last(), /Turn on/);
    clock += 2 * 3_600_000;
    await w.bot.runReleases();
    assert.equal(staged(w).userFraction, 0.1, 'auto step without approval');
    assert.match(w.tg.last().text, /Autopilot: ✅/);
  } finally {
    await w.close();
  }
});

test('AI draft: drafts with the configured model and still needs confirmation', async () => {
  const drafted = [];
  const w = await makeWorld({
    drafter: {
      enabled: true,
      async draft(review) {
        drafted.push(review.id);
        return `Thanks ${review.author}, we are on it.`;
      },
    },
  });
  try {
    await w.say('/reviews');
    const card = w.tg.find(/Rahul Verma/)[0];
    await w.press(card, /AI draft/);
    assert.deepEqual(drafted, ['gp:demo-2']);
    const preview = w.tg.last();
    assert.match(preview.text, /AI draft, please check it/);
    assert.equal(w.play.state.replies.length, 0);
    await w.press(preview, /Send reply/);
    assert.equal(w.play.state.replies[0].replyText, 'Thanks Rahul Verma, we are on it.');
  } finally {
    await w.close();
  }
});

test('vitals, digest, status and errors are readable', async () => {
  const w = await makeWorld();
  try {
    await w.say('/vitals');
    assert.match(w.tg.last().text, /Crashes 0\.60% · ANRs 0\.20%/);
    await w.say('/digest');
    assert.match(w.tg.last().text, /Demo App/);
    await w.say('/status');
    assert.match(w.tg.last().text, /guard halt/);

    // Google says 403: the bot explains what to fix instead of crashing.
    w.bot.config.apps[0].packageName = 'com.example.missing';
    await w.say('/releases');
    assert.match(w.tg.last().text, /Google could not find that/);
  } finally {
    await w.close();
  }
});

test('state survives a restart: reviews are not posted twice', async () => {
  const w = await makeWorld();
  try {
    await w.bot.runReviews();
    const { Store } = await import('../../src/store.js');
    const reopened = await Store.open(w.bot.config.stateFile);
    assert.equal(reopened.data.reviews['com.example.demo'].bootstrapped, true);
    assert.equal(Object.keys(reopened.data.reviews['com.example.demo'].seen).length, 3);
    assert.ok(reopened.data.telegramOffset >= 0);
    assert.equal(ADMIN, 111);
    assert.equal(CHAT, -1001);
  } finally {
    await w.close();
  }
});
