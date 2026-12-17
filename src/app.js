// The bot: Telegram updates in, Google Play calls out, plus the background jobs.

import { HttpError, sleep } from './http.js';
import { button, esc } from './telegram/format.js';
import { handleReviewAction, pollReviews, previewReply, showUnanswered } from './features/reviews.js';
import { handleReleaseAction, showAutopilot, showReleases, showVitals, tickApp } from './features/releases.js';
import { maybeSendDigest, buildDigest } from './features/digest.js';
import { RolloutError } from './rollout.js';
import { VERSION } from './version.js';

const MENU = [
  [button('📝 Reviews', 'm:reviews'), button('🚀 Releases', 'm:releases')],
  [button('📈 Vitals', 'm:vitals'), button('🤖 Autopilot', 'm:autopilot')],
  [button('☀️ Digest now', 'm:digest'), button('ℹ️ Status', 'm:status')],
];

export const COMMANDS = [
  { command: 'menu', description: 'Show the main menu' },
  { command: 'reviews', description: 'Reviews waiting for a reply' },
  { command: 'releases', description: 'Tracks and rollout buttons' },
  { command: 'vitals', description: 'Crash and ANR rates' },
  { command: 'autopilot', description: 'Staged rollout autopilot' },
  { command: 'digest', description: 'Daily summary now' },
  { command: 'status', description: 'What playgram is doing' },
  { command: 'id', description: 'Show your Telegram ids' },
  { command: 'cancel', description: 'Stop typing a reply' },
];

export function explainError(error) {
  if (error instanceof RolloutError) return error.message;
  if (error instanceof HttpError) {
    if (/invalid.grant/i.test(error.message))
      return `Google did not accept the service account key (${error.message.split(': ').pop()}). Check that the key file is current, not deleted in Google Cloud Console, and that this device's clock is right.`;
    if (error.status === 401) return 'Google rejected the login. Check that the service account key is valid and not deleted.';
    if (error.status === 403)
      return `Google says the service account is not allowed to do this. In Play Console > Users and permissions, give it access to this app (and "Release to production" / "Reply to reviews" if needed). Details: ${error.message}`;
    if (error.status === 404) return `Google could not find that. Check the package name and that the app has been published at least once. Details: ${error.message}`;
  }
  return error.message || String(error);
}

export class Playgram {
  constructor({ config, store, tg, publisher, reporting, drafter, logger, now = () => Date.now(), extraCommands = {}, claimMode = false, onClaim = null }) {
    Object.assign(this, { config, store, tg, publisher, reporting, drafter, log: logger, now, extraCommands, claimMode, onClaim });
    this.currentUserId = null;
    this.botUsername = '';
    this.lastRun = { reviews: null, releases: null };
    this.errorNotified = new Map();
    this.stopped = false;
  }

  appByPackage(pkg) {
    return this.config.apps.find((a) => a.packageName === pkg) || null;
  }

  notify(text, opts = {}) {
    return this.tg.sendMessage(this.config.telegram.chatId, text, opts);
  }

  isAdmin(userId) {
    return this.config.telegram.admins.includes(Number(userId));
  }

  // ------------------------------------------------------------ updates

  async handleUpdate(update) {
    try {
      if (update.callback_query) await this.handleCallback(update.callback_query);
      else if (update.message) await this.handleMessage(update.message);
    } catch (error) {
      this.log.error('update failed:', error);
    }
  }

  async handleMessage(msg) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    const text = (msg.text || '').trim();
    if (!text) return;
    const command = text.startsWith('/') ? text.split(/\s+/)[0].slice(1).split('@')[0].toLowerCase() : null;
    if (command && text.includes('@') && this.botUsername) {
      const target = text.split(/\s+/)[0].split('@')[1];
      if (target && target.toLowerCase() !== this.botUsername.toLowerCase()) return; // meant for another bot
    }

    if (this.claimMode && command === 'start' && msg.chat.type === 'private') {
      // Demo mode: the first person who says /start owns the bot.
      this.config.telegram.admins = [Number(userId)];
      this.config.telegram.chatId = chatId;
      this.claimMode = false;
      await this.tg.sendMessage(chatId, `👋 Demo mode: you now control this bot. Everything here runs against a <b>fake</b> Google Play, so press any button you like.\n\nTry /crash to make the staged release crash and watch the guard halt it, or /newreview for a fresh review.`, { keyboard: MENU });
      if (this.onClaim) await this.onClaim({ userId, chatId });
      return;
    }
    if (command === 'id') {
      return this.tg.sendMessage(chatId, `Your user id: <code>${esc(userId)}</code>\nThis chat id: <code>${esc(chatId)}</code>`);
    }
    if (!this.isAdmin(userId)) {
      if (command === 'start' && msg.chat.type === 'private') {
        await this.tg.sendMessage(chatId, `This playgram bot is private. Your user id is <code>${esc(userId)}</code>. Ask the owner to add it to <code>telegram.admins</code>.`);
      }
      return;
    }
    this.currentUserId = userId;

    try {
      if (!command) {
        const pending = this.store.takePending(chatId, userId);
        if (pending?.kind === 'reply') return await previewReply(this, chatId, { ...pending, text, source: 'your text' });
        return;
      }
      switch (command) {
        case 'start':
        case 'menu':
        case 'help':
          return await this.tg.sendMessage(chatId, this.helpText(), { keyboard: MENU });
        case 'cancel':
          this.store.takePending(chatId, userId);
          await this.store.save();
          return await this.tg.sendMessage(chatId, 'OK, cancelled.');
        default:
          return await this.runMenu(command, chatId);
      }
    } catch (error) {
      this.log.warn(`command /${command} failed:`, error);
      return this.tg.sendMessage(chatId, `✖️ ${esc(explainError(error))}`);
    }
  }

  async runMenu(name, chatId) {
    switch (name) {
      case 'reviews':
        return showUnanswered(this, chatId);
      case 'releases':
        return showReleases(this, chatId);
      case 'vitals':
        return showVitals(this, chatId);
      case 'autopilot':
        return showAutopilot(this, chatId);
      case 'digest':
        return this.tg.sendMessage(chatId, await buildDigest(this));
      case 'status':
        return this.tg.sendMessage(chatId, this.statusText());
      default:
        if (this.extraCommands[name]) return this.extraCommands[name](chatId);
        return this.tg.sendMessage(chatId, `Unknown command. ${this.helpText()}`, { keyboard: MENU });
    }
  }

  async handleCallback(cq) {
    const chatId = cq.message?.chat?.id;
    const messageId = cq.message?.message_id;
    const userId = cq.from?.id;
    if (!this.isAdmin(userId)) {
      await this.tg.answerCallback(cq.id, 'Only the app owners can use these buttons.', true);
      return;
    }
    this.currentUserId = userId;
    const data = String(cq.data || '');
    try {
      if (data.startsWith('m:')) {
        await this.tg.answerCallback(cq.id);
        return await this.runMenu(data.slice(2), chatId);
      }
      if (!data.startsWith('x:')) return await this.tg.answerCallback(cq.id);
      const id = data.slice(2);
      const payload = this.store.resolve(id);
      if (!payload) {
        await this.tg.answerCallback(cq.id, 'This button has expired. Open the menu again.', true);
        return;
      }
      // One-shot buttons: anything that changes Google Play can only be pressed once.
      if (['rv_send', 'rel_do', 'promote_do', 'ap_go'].includes(payload.t)) this.store.forget(id);
      await this.store.save();
      await this.tg.answerCallback(cq.id, payload.t.endsWith('_do') || payload.t === 'rv_send' || payload.t === 'ap_go' ? 'Working on it…' : '');

      if (payload.t === 'cancel') return await this.tg.editMessage(chatId, messageId, 'Cancelled. Nothing was changed.');
      if (payload.t.startsWith('rv_')) return await handleReviewAction(this, payload, { chatId, messageId });
      return await handleReleaseAction(this, payload, { chatId, messageId });
    } catch (error) {
      this.log.warn('button failed:', error);
      await this.tg.sendMessage(chatId, `✖️ ${esc(explainError(error))}`);
    }
  }

  helpText() {
    const apps = this.config.apps.map((a) => `• ${esc(a.name)} (<code>${esc(a.packageName)}</code>)`).join('\n');
    return [
      '<b>playgram</b>: Google Play Console in Telegram',
      apps,
      '',
      '/reviews · reviews waiting for a reply',
      '/releases · tracks, rollout and halt buttons',
      '/vitals · crash and ANR rates',
      '/autopilot · staged rollout autopilot',
      '/digest · daily summary now',
      '/status · what the bot is doing',
      this.config.dryRun ? '\n🧪 <b>Dry run is on</b>: nothing is changed on Google Play.' : '',
    ].join('\n');
  }

  statusText() {
    const fmt = (t) => (t ? new Date(t).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : 'not yet');
    const lines = [`<b>playgram ${VERSION}</b>${this.config.dryRun ? ' · 🧪 dry run' : ''}`];
    for (const app of this.config.apps) {
      const parts = [];
      parts.push(app.reviews.enabled ? 'reviews on' : 'reviews off');
      parts.push(app.guard.enabled ? `guard ${app.guard.action} (crash ${app.guard.maxUserPerceivedCrashRate}%, ANR ${app.guard.maxUserPerceivedAnrRate}%)` : 'guard off');
      parts.push(app.autopilot.enabled ? `autopilot ${this.store.data.autopilot[app.packageName]?.paused ? 'paused' : 'on'}` : 'autopilot off');
      lines.push(`• ${esc(app.name)}: ${parts.join(' · ')}`);
    }
    lines.push(`Last review check: ${fmt(this.lastRun.reviews)}`);
    lines.push(`Last release check: ${fmt(this.lastRun.releases)}`);
    const d = this.config.schedule;
    lines.push(`Digest: ${d.digestAtHour === null ? 'off' : `${d.digestAtHour}:00 ${esc(d.timezone)}`}`);
    return lines.join('\n');
  }

  // ------------------------------------------------------------ jobs

  async reportJobError(job, error) {
    const text = explainError(error);
    this.log.error(`${job} failed:`, error);
    const key = `${job}:${text}`;
    const last = this.errorNotified.get(key) || 0;
    if (this.now() - last < 6 * 3_600_000) return;
    this.errorNotified.set(key, this.now());
    await this.notify(`⚠️ playgram could not finish the ${job} check.\n${esc(text)}`).catch(() => null);
  }

  async runReviews() {
    for (const app of this.config.apps) {
      try {
        await pollReviews(this, app);
      } catch (error) {
        await this.reportJobError(`review (${app.name})`, error);
      }
    }
    this.lastRun.reviews = this.now();
  }

  async runReleases() {
    for (const app of this.config.apps) {
      if (!app.guard.enabled && !app.autopilot.enabled) continue;
      try {
        await tickApp(this, app);
      } catch (error) {
        await this.reportJobError(`release (${app.name})`, error);
      }
    }
    this.lastRun.releases = this.now();
  }

  async runDigest() {
    try {
      await maybeSendDigest(this);
    } catch (error) {
      await this.reportJobError('digest', error);
    }
  }

  /** Handle queued Telegram updates. With timeout 0 this returns right away. */
  async pollUpdatesOnce(timeoutSeconds = 0) {
    const updates = await this.tg.getUpdates(this.store.data.telegramOffset, timeoutSeconds);
    for (const update of updates) {
      this.store.data.telegramOffset = update.update_id + 1;
      await this.store.save();
      await this.handleUpdate(update);
    }
    return updates.length;
  }

  async prepare() {
    const me = await this.tg.getMe();
    this.botUsername = me.username || '';
    await this.tg.setMyCommands(COMMANDS).catch((e) => this.log.warn('setMyCommands failed:', e));
    return me;
  }

  /** One pass of everything, for cron or GitHub Actions. */
  async once() {
    await this.prepare();
    await this.pollUpdatesOnce(0);
    await this.runReviews();
    await this.runReleases();
    await this.runDigest();
    await this.pollUpdatesOnce(0);
    await this.store.save();
  }

  /** Run until stop() is called. */
  async start({ jobs = true } = {}) {
    const me = await this.prepare();
    this.log.info(`playgram ${VERSION} running as @${me.username} for ${this.config.apps.length} app(s)${this.config.dryRun ? ' (dry run)' : ''}`);
    await Promise.all([this.#updatesLoop(), jobs ? this.startJobs() : null]);
  }

  /** Background checks: reviews, rollouts (guard + autopilot) and the daily digest. */
  startJobs() {
    if (this.jobsRunning) return this.jobsRunning;
    const s = this.config.schedule;
    this.jobsRunning = Promise.all([
      this.#every(s.reviewsEveryMinutes * 60_000, () => this.runReviews()),
      this.#every(s.releasesEveryMinutes * 60_000, () => this.runReleases()),
      this.#every(5 * 60_000, () => this.runDigest()),
    ]);
    return this.jobsRunning;
  }

  stop() {
    this.stopped = true;
    for (const wake of this.sleepers || []) wake();
  }

  async #nap(ms) {
    this.sleepers ||= new Set();
    await new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      const sleepers = this.sleepers;
      function done() {
        clearTimeout(timer);
        sleepers.delete(done);
        resolve();
      }
      sleepers.add(done);
    });
  }

  async #every(ms, job) {
    while (!this.stopped) {
      await job();
      if (this.stopped) break;
      await this.#nap(ms);
    }
  }

  async #updatesLoop() {
    let failures = 0;
    while (!this.stopped) {
      try {
        await this.pollUpdatesOnce(this.config.telegram.pollTimeoutSeconds ?? 25);
        failures = 0;
      } catch (error) {
        failures += 1;
        if (error instanceof HttpError && error.status === 409) {
          this.log.error('Telegram says another getUpdates or a webhook is active for this bot. Stop the other copy, or remove the webhook with: curl "https://api.telegram.org/bot<TOKEN>/deleteWebhook"');
        } else this.log.warn('getUpdates failed:', error);
        if (!this.stopped) await sleep(Math.min(60_000, 1000 * 2 ** Math.min(failures, 6)));
      }
    }
  }
}
