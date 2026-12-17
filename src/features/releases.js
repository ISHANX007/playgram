// Release control, staged-rollout autopilot and the crash/ANR guard.

import {
  buildPromoteUpdate,
  buildRolloutUpdate,
  currentFraction,
  liveRelease,
  nextStep,
  percent,
  releaseKey,
  RolloutError,
  stagedRelease,
  summarizeTrack,
} from '../rollout.js';
import { button, esc, pct } from '../telegram/format.js';

const TRACK_ORDER = ['production', 'beta', 'alpha', 'internal'];
const trackRank = (name) => {
  const i = TRACK_ORDER.indexOf(name);
  return i === -1 ? 99 : i;
};
const maxCode = (release) => Math.max(0, ...(release?.versionCodes || []).map(Number));
const releaseLabel = (release) => release?.name || `version ${releaseKey(release)}`;

// ---------------------------------------------------------------- vitals

/** Crash + ANR health of some version codes. Rates are fractions. */
export async function checkHealth(ctx, app, versionCodes) {
  const g = app.guard;
  const [crash, anr] = await Promise.all([
    ctx.reporting.rate(app.packageName, { kind: 'crash', versionCodes, hours: g.windowHours }),
    ctx.reporting.rate(app.packageName, { kind: 'anr', versionCodes, hours: g.windowHours }),
  ]);
  const enough = Math.max(crash.users, anr.users) >= g.minUsers;
  const problems = [];
  if (crash.users >= g.minUsers && crash.rate !== null && crash.rate * 100 > g.maxUserPerceivedCrashRate) {
    problems.push(`user-perceived crash rate ${pct(crash.rate)} (limit ${g.maxUserPerceivedCrashRate}%)`);
  }
  if (anr.users >= g.minUsers && anr.rate !== null && anr.rate * 100 > g.maxUserPerceivedAnrRate) {
    problems.push(`user-perceived ANR rate ${pct(anr.rate)} (limit ${g.maxUserPerceivedAnrRate}%)`);
  }
  return { crash, anr, enough, healthy: problems.length === 0, problems };
}

export function describeHealth(h) {
  if (!h) return '';
  const users = Math.max(h.crash.users, h.anr.users);
  const base = `Crashes ${pct(h.crash.rate)} · ANRs ${pct(h.anr.rate)} · ${users.toLocaleString('en-US')} users (hourly sum)`;
  if (!h.enough) return `${base}\n<i>Not enough users yet to judge.</i>`;
  return h.healthy ? `${base} · healthy ✅` : `${base}\n⚠️ ${h.problems.join('; ')}`;
}

// ---------------------------------------------------------------- views

export function trackKeyboard(ctx, app, track, prod) {
  const rows = [];
  const staged = stagedRelease(track);
  if (staged) {
    const key = releaseKey(staged);
    if (staged.status === 'inProgress') {
      const cur = currentFraction(staged);
      const options = [0.05, 0.1, 0.2, 0.5, 1].filter((f) => f > cur + 1e-9);
      const row = options.map((f) => button(f >= 1 ? '100%' : percent(f), `x:${ctx.store.token({ t: 'rel_ask', pkg: app.packageName, track: track.track, action: 'set', fraction: f, key })}`));
      if (row.length) rows.push(row);
      rows.push([button('⛔ Halt', `x:${ctx.store.token({ t: 'rel_ask', pkg: app.packageName, track: track.track, action: 'halt', key })}`)]);
    } else if (staged.status === 'halted') {
      rows.push([button('▶️ Resume', `x:${ctx.store.token({ t: 'rel_ask', pkg: app.packageName, track: track.track, action: 'resume', key })}`)]);
    }
  }
  // Promote a testing release to production when it is newer than what production has.
  if (track.track !== 'production') {
    const candidate = stagedRelease(track) || liveRelease(track);
    const prodTop = Math.max(maxCode(stagedRelease(prod)), maxCode(liveRelease(prod)));
    if (candidate && maxCode(candidate) > prodTop) {
      rows.push([
        button(`🚀 Promote to production (1%)`, `x:${ctx.store.token({ t: 'promote_ask', pkg: app.packageName, from: track.track, key: releaseKey(candidate), fraction: 0.01 })}`),
      ]);
    }
  }
  return rows;
}

export async function showReleases(ctx, chatId, onlyPkg) {
  for (const app of ctx.config.apps) {
    if (onlyPkg && app.packageName !== onlyPkg) continue;
    const tracks = (await ctx.publisher.listTracks(app.packageName)).sort((a, b) => trackRank(a.track) - trackRank(b.track));
    const prod = tracks.find((t) => t.track === 'production') || { track: 'production', releases: [] };
    await ctx.tg.sendMessage(chatId, `🚀 <b>${esc(app.name)}</b> releases`);
    for (const track of tracks) {
      if (!track.releases?.length) continue;
      let text = `<b>${esc(track.track)}</b>\n${esc(summarizeTrack(track))}`;
      const staged = stagedRelease(track);
      if (staged && track.track === app.guard.track && app.guard.enabled) {
        try {
          text += `\n\n${describeHealth(await checkHealth(ctx, app, staged.versionCodes))}`;
        } catch (error) {
          text += `\n\n<i>Could not read vitals: ${esc(error.message)}</i>`;
        }
      }
      const ap = ctx.store.data.autopilot[app.packageName];
      if (staged && app.autopilot.enabled && app.autopilot.track === track.track) {
        text += `\n🤖 Autopilot: ${ap?.paused ? 'paused' : 'on'}`;
      }
      await ctx.tg.sendMessage(chatId, text, { keyboard: trackKeyboard(ctx, app, track, prod) });
    }
  }
  await ctx.store.save();
}

export async function showVitals(ctx, chatId) {
  for (const app of ctx.config.apps) {
    try {
      const track = await ctx.publisher.getTrack(app.packageName, app.guard.track);
      const release = stagedRelease(track) || liveRelease(track);
      if (!release) {
        await ctx.tg.sendMessage(chatId, `📈 <b>${esc(app.name)}</b>: no release on ${esc(app.guard.track)}.`);
        continue;
      }
      const h = await checkHealth(ctx, app, release.versionCodes);
      await ctx.tg.sendMessage(chatId, `📈 <b>${esc(app.name)}</b> · ${esc(releaseLabel(release))} (last ${app.guard.windowHours}h)\n${describeHealth(h)}`);
    } catch (error) {
      await ctx.tg.sendMessage(chatId, `📈 <b>${esc(app.name)}</b>: could not read vitals (${esc(error.message)}).`);
    }
  }
}

// ---------------------------------------------------------------- actions

function describeChange(payload, release) {
  const label = releaseLabel(release);
  if (payload.action === 'halt') return `Halt the rollout of <b>${esc(label)}</b> on ${esc(payload.track)}? New users stop getting it until you resume.`;
  if (payload.action === 'resume') return `Resume the rollout of <b>${esc(label)}</b> on ${esc(payload.track)} at ${percent(release.userFraction)}?`;
  return `Roll out <b>${esc(label)}</b> on ${esc(payload.track)} from ${percent(currentFraction(release))} to <b>${percent(payload.fraction)}</b> of users?`;
}

export async function handleReleaseAction(ctx, payload, { chatId, messageId }) {
  const app = ctx.appByPackage(payload.pkg);
  if (!app) return ctx.tg.sendMessage(chatId, 'That app is no longer in the config.');

  if (payload.t === 'rel_ask') {
    const track = await ctx.publisher.getTrack(app.packageName, payload.track);
    const release = stagedRelease(track);
    if (!release || releaseKey(release) !== payload.key) return ctx.tg.sendMessage(chatId, 'That release changed in the meantime. Send /releases for a fresh view.');
    const yes = ctx.store.token({ ...payload, t: 'rel_do', from: currentFraction(release) });
    const no = ctx.store.token({ t: 'cancel' });
    await ctx.store.save();
    return ctx.tg.sendMessage(chatId, `${esc(app.name)}: ${describeChange(payload, release)}`, {
      keyboard: [[button('✅ Yes, do it', `x:${yes}`), button('✖️ Cancel', `x:${no}`)]],
    });
  }

  if (payload.t === 'rel_do') {
    const result = await applyRolloutChange(ctx, app, payload);
    return ctx.tg.editMessage(chatId, messageId, result);
  }

  if (payload.t === 'promote_ask') {
    const source = await ctx.publisher.getTrack(app.packageName, payload.from);
    const release = [stagedRelease(source), liveRelease(source)].find((r) => r && releaseKey(r) === payload.key);
    if (!release) return ctx.tg.sendMessage(chatId, 'That release changed in the meantime. Send /releases for a fresh view.');
    const yes = ctx.store.token({ ...payload, t: 'promote_do' });
    const no = ctx.store.token({ t: 'cancel' });
    await ctx.store.save();
    return ctx.tg.sendMessage(
      chatId,
      `${esc(app.name)}: start <b>${esc(releaseLabel(release))}</b> from ${esc(payload.from)} on <b>production</b> for ${percent(payload.fraction)} of users? Google may review it first.`,
      { keyboard: [[button('✅ Yes, promote', `x:${yes}`), button('✖️ Cancel', `x:${no}`)]] },
    );
  }

  if (payload.t === 'promote_do') {
    const source = await ctx.publisher.getTrack(app.packageName, payload.from);
    const release = [stagedRelease(source), liveRelease(source)].find((r) => r && releaseKey(r) === payload.key);
    if (!release) return ctx.tg.editMessage(chatId, messageId, 'That release changed in the meantime. Nothing was changed.');
    if (ctx.config.dryRun) return ctx.tg.editMessage(chatId, messageId, `🧪 Dry run: would promote ${esc(releaseLabel(release))} to production at ${percent(payload.fraction)}. Nothing was changed.`);
    const { notSentForReview } = await ctx.publisher.updateTrack(app.packageName, 'production', (prod) => {
      if (stagedRelease(prod)) throw new RolloutError('Production already has a staged rollout. Finish or halt it first.');
      return buildPromoteUpdate(release, { fraction: payload.fraction });
    });
    ctx.log.info(`promoted ${payload.key} of ${app.packageName} from ${payload.from} to production`);
    return ctx.tg.editMessage(
      chatId,
      messageId,
      `✅ ${esc(app.name)}: ${esc(releaseLabel(release))} is now on production for ${percent(payload.fraction)} of users.${notSentForReview ? '\n⚠️ Google needs you to press "Send for review" in Play Console before it goes live.' : ''}`,
    );
  }

  if (payload.t === 'ap_go') {
    const result = await applyRolloutChange(ctx, app, { track: app.autopilot.track, action: 'set', fraction: payload.fraction, key: payload.key, from: payload.from });
    const st = ctx.store.data.autopilot[app.packageName];
    if (st && st.releaseKey === payload.key && /^✅/.test(result)) {
      st.lastStepAt = ctx.now();
      st.lastFraction = payload.fraction;
      st.approvalAskedFor = null;
      await ctx.store.save();
    }
    return ctx.tg.editMessage(chatId, messageId, result);
  }

  if (payload.t === 'ap_pause' || payload.t === 'ap_resume') {
    const st = (ctx.store.data.autopilot[app.packageName] ||= {});
    st.paused = payload.t === 'ap_pause';
    st.approvalAskedFor = null;
    await ctx.store.save();
    return ctx.tg.editMessage(chatId, messageId, `🤖 Autopilot for <b>${esc(app.name)}</b> is ${st.paused ? 'paused. Send /autopilot to turn it back on.' : 'on again.'}`);
  }
  return null;
}

/** Apply a confirmed rollout change. Returns the message text to show. */
export async function applyRolloutChange(ctx, app, payload) {
  const what = payload.action === 'set' ? `to ${percent(payload.fraction)}` : payload.action;
  if (ctx.config.dryRun) return `🧪 Dry run: would change ${esc(app.name)} on ${esc(payload.track)} (${what}). Nothing was changed.`;
  try {
    const { notSentForReview } = await ctx.publisher.updateTrack(app.packageName, payload.track, (track) => {
      const release = stagedRelease(track);
      if (payload.from !== undefined && release && Math.abs(currentFraction(release) - payload.from) > 1e-9 && payload.action === 'set') {
        throw new RolloutError(`The rollout moved to ${percent(currentFraction(release))} in the meantime. Nothing was changed.`);
      }
      return buildRolloutUpdate(track, { action: payload.action, fraction: payload.fraction, expectKey: payload.key });
    });
    ctx.log.info(`rollout ${app.packageName} ${payload.track} ${payload.action} ${payload.fraction ?? ''}`);
    const done =
      payload.action === 'halt'
        ? `⛔ Halted the rollout of ${esc(app.name)} on ${esc(payload.track)}.`
        : payload.action === 'resume'
          ? `▶️ Resumed the rollout of ${esc(app.name)} on ${esc(payload.track)}.`
          : payload.fraction >= 1
            ? `✅ ${esc(app.name)} is now live for everyone on ${esc(payload.track)}.`
            : `✅ ${esc(app.name)} now rolls out to ${percent(payload.fraction)} on ${esc(payload.track)}.`;
    return done + (notSentForReview ? '\n⚠️ Google needs you to press "Send for review" in Play Console to apply it.' : '');
  } catch (error) {
    if (error instanceof RolloutError) return `✖️ ${esc(error.message)}`;
    throw error;
  }
}

// ---------------------------------------------------------------- background tick

/**
 * One pass over an app's staged rollout: guard first, then autopilot.
 */
export async function tickApp(ctx, app) {
  const tracksNeeded = new Set();
  if (app.guard.enabled) tracksNeeded.add(app.guard.track);
  if (app.autopilot.enabled) tracksNeeded.add(app.autopilot.track);
  const report = {};
  for (const trackName of tracksNeeded) {
    const track = await ctx.publisher.getTrack(app.packageName, trackName);
    const staged = stagedRelease(track);
    let health = null;
    if (app.guard.enabled && app.guard.track === trackName && staged && staged.status === 'inProgress') {
      health = await checkHealth(ctx, app, staged.versionCodes);
      report.guard = await runGuard(ctx, app, track, staged, health);
    }
    if (app.autopilot.enabled && app.autopilot.track === trackName) {
      report.autopilot = await runAutopilot(ctx, app, track, health);
    }
  }
  await ctx.store.save();
  return report;
}

async function runGuard(ctx, app, track, staged, health) {
  const key = releaseKey(staged);
  const gs = (ctx.store.data.guard[app.packageName] ||= {});
  if (gs.releaseKey !== key) Object.assign(gs, { releaseKey: key, handledAt: null });
  if (health.healthy || !health.enough) return 'ok';
  if (gs.handledAt) return 'already-handled';
  gs.handledAt = ctx.now();

  const label = releaseLabel(staged);
  const at = percent(staged.userFraction);
  // Pause autopilot for this release no matter what.
  const ap = (ctx.store.data.autopilot[app.packageName] ||= {});
  if (ap.releaseKey === key) ap.paused = true;

  if (app.guard.action === 'halt') {
    const result = await applyRolloutChange(ctx, app, { track: track.track, action: 'halt', key });
    const resume = ctx.store.token({ t: 'rel_ask', pkg: app.packageName, track: track.track, action: 'resume', key });
    await ctx.notify(
      `🚨 <b>${esc(app.name)}</b>: the guard stopped ${esc(label)} at ${at}.\n${health.problems.map(esc).join('\n')}\n\n${result}`,
      { keyboard: [[button('▶️ Resume anyway', `x:${resume}`)]] },
    );
    return 'halted';
  }
  const halt = ctx.store.token({ t: 'rel_ask', pkg: app.packageName, track: track.track, action: 'halt', key });
  await ctx.notify(`⚠️ <b>${esc(app.name)}</b>: ${esc(label)} at ${at} looks unhealthy.\n${health.problems.map(esc).join('\n')}`, {
    keyboard: [[button('⛔ Halt now', `x:${halt}`)]],
  });
  return 'notified';
}

async function runAutopilot(ctx, app, track, health) {
  const cfg = app.autopilot;
  const staged = stagedRelease(track);
  const all = ctx.store.data.autopilot;
  const st = all[app.packageName];
  const now = ctx.now();

  if (!staged) {
    if (st?.releaseKey) {
      const live = liveRelease(track);
      if (live && releaseKey(live) === st.releaseKey) await ctx.notify(`🎉 <b>${esc(app.name)}</b>: ${esc(releaseLabel(live))} reached 100% on ${esc(track.track)}. Autopilot is done with it.`);
      delete all[app.packageName];
    }
    return 'idle';
  }

  const key = releaseKey(staged);
  const fraction = currentFraction(staged);
  if (!st || st.releaseKey !== key) {
    all[app.packageName] = { releaseKey: key, startedAt: now, lastStepAt: now, lastFraction: fraction, paused: false, approvalAskedFor: null };
    const next = nextStep(fraction, cfg.steps);
    await ctx.notify(
      `🤖 Autopilot is watching <b>${esc(app.name)}</b> ${esc(releaseLabel(staged))} on ${esc(track.track)} at ${percent(fraction)}.` +
        (next ? `\nNext step: ${percent(next)} after ${cfg.minHoursBetweenSteps}h, if crash and ANR rates stay healthy${cfg.requireApproval ? ' and you approve' : ''}.` : ''),
    );
    return 'started';
  }
  if (staged.status === 'halted') return 'halted';
  if (st.paused) return 'paused';

  if (Math.abs((st.lastFraction ?? fraction) - fraction) > 1e-9) {
    // Someone changed the rollout by hand: restart the timer from now.
    st.lastFraction = fraction;
    st.lastStepAt = now;
    st.approvalAskedFor = null;
    return 'manual-change';
  }
  if (now - st.lastStepAt < cfg.minHoursBetweenSteps * 3_600_000) return 'waiting';
  if (health && !health.healthy) return 'unhealthy';

  const next = nextStep(fraction, cfg.steps);
  if (!next) return 'last-step';
  const healthLine = health ? `\n${describeHealth(health)}` : '';

  if (cfg.requireApproval) {
    if (st.approvalAskedFor === next) return 'awaiting-approval';
    st.approvalAskedFor = next;
    const go = ctx.store.token({ t: 'ap_go', pkg: app.packageName, key, fraction: next, from: fraction });
    const pause = ctx.store.token({ t: 'ap_pause', pkg: app.packageName });
    await ctx.notify(`🤖 <b>${esc(app.name)}</b>: ready to grow ${esc(releaseLabel(staged))} from ${percent(fraction)} to <b>${percent(next)}</b>?${healthLine}`, {
      keyboard: [[button(`✅ Go to ${percent(next)}`, `x:${go}`), button('⏸ Pause autopilot', `x:${pause}`)]],
    });
    return 'asked';
  }

  const result = await applyRolloutChange(ctx, app, { track: track.track, action: 'set', fraction: next, key, from: fraction });
  if (/^✅/.test(result)) {
    st.lastStepAt = now;
    st.lastFraction = next;
  }
  await ctx.notify(`🤖 Autopilot: ${result}${healthLine}`);
  return 'stepped';
}

export async function showAutopilot(ctx, chatId) {
  for (const app of ctx.config.apps) {
    if (!app.autopilot.enabled) {
      await ctx.tg.sendMessage(chatId, `🤖 <b>${esc(app.name)}</b>: autopilot is off in the config.`);
      continue;
    }
    const st = ctx.store.data.autopilot[app.packageName];
    const paused = Boolean(st?.paused);
    const id = ctx.store.token({ t: paused ? 'ap_resume' : 'ap_pause', pkg: app.packageName });
    const steps = app.autopilot.steps.map((p) => `${p}%`).join(' → ');
    const lines = [`🤖 <b>${esc(app.name)}</b> autopilot is <b>${paused ? 'paused' : 'on'}</b>`, `Track: ${esc(app.autopilot.track)} · steps ${steps} · every ${app.autopilot.minHoursBetweenSteps}h${app.autopilot.requireApproval ? ' · asks you first' : ''}`];
    if (st?.releaseKey) lines.push(`Watching version ${esc(st.releaseKey)} at ${percent(st.lastFraction)} since ${new Date(st.lastStepAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    await ctx.tg.sendMessage(chatId, lines.join('\n'), { keyboard: [[button(paused ? '▶️ Turn on' : '⏸ Pause', `x:${id}`)]] });
  }
  await ctx.store.save();
}
