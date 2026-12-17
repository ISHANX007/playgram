// Daily summary at a fixed hour in the owner's time zone.

import { stagedRelease, liveRelease, summarizeTrack } from '../rollout.js';
import { esc } from '../telegram/format.js';
import { checkHealth, describeHealth } from './releases.js';

export function localParts(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export function digestDue(ctx) {
  const { digestAtHour, timezone } = ctx.config.schedule;
  if (digestAtHour === null || digestAtHour === undefined) return false;
  const { day, hour } = localParts(ctx.now(), timezone);
  return hour >= digestAtHour && ctx.store.data.digest.lastSentDay !== day;
}

export async function buildDigest(ctx) {
  const since = Math.floor(ctx.now() / 1000) - 24 * 3600;
  const blocks = [];
  for (const app of ctx.config.apps) {
    const lines = [`<b>${esc(app.name)}</b>`];
    try {
      const reviews = await ctx.publisher.listReviews(app.packageName);
      const recent = reviews.filter((r) => r.lastModified >= since);
      const avg = recent.length ? (recent.reduce((s, r) => s + r.stars, 0) / recent.length).toFixed(1) : null;
      const waiting = reviews.filter((r) => !r.reply).length;
      lines.push(`📝 ${recent.length} review(s) in 24h${avg ? `, average ${avg}★` : ''} · ${waiting} waiting for a reply (7 days)`);
    } catch (error) {
      lines.push(`📝 reviews: ${esc(error.message)}`);
    }
    try {
      const track = await ctx.publisher.getTrack(app.packageName, app.guard.track);
      lines.push(`🚀 ${esc(app.guard.track)}: ${esc(summarizeTrack(track)).replace(/\n/g, '; ')}`);
      const release = stagedRelease(track) || liveRelease(track);
      if (release && app.guard.enabled) lines.push(`📈 ${describeHealth(await checkHealth(ctx, app, release.versionCodes)).replace(/\n/g, ' ')}`);
    } catch (error) {
      lines.push(`🚀 releases: ${esc(error.message)}`);
    }
    blocks.push(lines.join('\n'));
  }
  return `☀️ <b>Daily Play digest</b>\n\n${blocks.join('\n\n')}`;
}

export async function maybeSendDigest(ctx) {
  if (!digestDue(ctx)) return false;
  const { day } = localParts(ctx.now(), ctx.config.schedule.timezone);
  ctx.store.data.digest.lastSentDay = day;
  await ctx.store.save();
  await ctx.notify(await buildDigest(ctx));
  return true;
}
