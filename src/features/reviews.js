// New reviews -> Telegram cards with reply buttons.

import { button, esc, fillTemplate, formatReview, truncate } from '../telegram/format.js';

export function reviewKeyboard(ctx, app, review) {
  const ref = { pkg: app.packageName, rid: review.id, author: review.author };
  const row = [
    button(review.reply ? '✏️ Change reply' : '✍️ Write reply', `x:${ctx.store.token({ t: 'rv_write', ...ref })}`),
    button('📋 Templates', `x:${ctx.store.token({ t: 'rv_tpl', ...ref })}`),
  ];
  if (ctx.drafter.enabled) row.push(button('🤖 AI draft', `x:${ctx.store.token({ t: 'rv_ai', ...ref })}`));
  return [row];
}

/**
 * Poll one app for new or edited reviews.
 * The first time an app is seen, existing reviews are only counted (no flood of old cards).
 */
export async function pollReviews(ctx, app) {
  if (!app.reviews.enabled) return { posted: 0 };
  const state = (ctx.store.data.reviews[app.packageName] ||= { seen: {}, bootstrapped: false });
  const reviews = await ctx.publisher.listReviews(app.packageName, { translationLanguage: app.reviews.translateTo || undefined });
  reviews.sort((a, b) => a.lastModified - b.lastModified);

  if (!state.bootstrapped) {
    for (const r of reviews) state.seen[r.id] = r.lastModified;
    state.bootstrapped = true;
    const unanswered = reviews.filter((r) => !r.reply).length;
    await ctx.notify(
      `👀 Watching reviews for <b>${esc(app.name)}</b>.\n${reviews.length} review(s) from the last 7 days, ${unanswered} without a reply.\nNew reviews will show up here. Send /reviews to see the ones waiting for a reply.`,
    );
    await ctx.store.save();
    return { posted: 0, bootstrapped: true };
  }

  let posted = 0;
  for (const review of reviews) {
    const known = state.seen[review.id];
    if (known !== undefined && known >= review.lastModified) continue;
    state.seen[review.id] = review.lastModified;
    // A reply we posted also bumps lastModified on some reviews; skip if the newest change is our reply.
    if (known !== undefined && review.reply && review.reply.lastModified >= review.lastModified) continue;
    if (review.stars < app.reviews.minStars || review.stars > app.reviews.maxStars) continue;
    const prefix = known !== undefined ? '✏️ <b>Review updated</b>\n' : '';
    await ctx.notify(prefix + formatReview(review, app), { keyboard: reviewKeyboard(ctx, app, review) });
    posted += 1;
  }
  await ctx.store.save();
  return { posted };
}

export async function showUnanswered(ctx, chatId, { limit = 10 } = {}) {
  let shown = 0;
  for (const app of ctx.config.apps) {
    const reviews = (await ctx.publisher.listReviews(app.packageName, { translationLanguage: app.reviews.translateTo || undefined }))
      .filter((r) => !r.reply)
      .sort((a, b) => b.lastModified - a.lastModified);
    if (reviews.length === 0) {
      await ctx.tg.sendMessage(chatId, `✅ <b>${esc(app.name)}</b>: every review from the last 7 days has a reply.`);
      continue;
    }
    await ctx.tg.sendMessage(chatId, `<b>${esc(app.name)}</b>: ${reviews.length} review(s) waiting for a reply${reviews.length > limit ? `, showing the newest ${limit}` : ''}.`);
    for (const review of reviews.slice(0, limit)) {
      await ctx.tg.sendMessage(chatId, formatReview(review, app), { keyboard: reviewKeyboard(ctx, app, review) });
      shown += 1;
    }
  }
  await ctx.store.save();
  return shown;
}

/** Ask the admin to confirm a reply before it is posted publicly on Google Play. */
export async function previewReply(ctx, chatId, { pkg, rid, author, text, source }) {
  const app = ctx.appByPackage(pkg);
  const clean = String(text).trim();
  if (clean.length > 350) {
    await ctx.tg.sendMessage(chatId, `That reply is ${clean.length} characters. Google accepts about 350 at most, so please make it shorter and send it again.`);
    ctx.store.setPending(chatId, ctx.currentUserId, { kind: 'reply', pkg, rid, author });
    await ctx.store.save();
    return;
  }
  const sendId = ctx.store.token({ t: 'rv_send', pkg, rid, author, text: clean });
  const againId = ctx.store.token({ t: 'rv_write', pkg, rid, author });
  const cancelId = ctx.store.token({ t: 'cancel' });
  await ctx.tg.sendMessage(
    chatId,
    `Reply to <b>${esc(author)}</b> on <b>${esc(app?.name || pkg)}</b>${source ? ` (${esc(source)})` : ''}:\n\n${esc(clean)}\n\n<i>${clean.length}/350 · it will be public on Google Play</i>`,
    { keyboard: [[button('✅ Send reply', `x:${sendId}`)], [button('✏️ Write my own', `x:${againId}`), button('✖️ Cancel', `x:${cancelId}`)]] },
  );
  await ctx.store.save();
}

export async function handleReviewAction(ctx, payload, { chatId, messageId }) {
  const app = ctx.appByPackage(payload.pkg);
  if (!app) return ctx.tg.sendMessage(chatId, 'That app is no longer in the config.');

  if (payload.t === 'rv_write') {
    ctx.store.setPending(chatId, ctx.currentUserId, { kind: 'reply', pkg: payload.pkg, rid: payload.rid, author: payload.author });
    await ctx.store.save();
    return ctx.tg.sendMessage(chatId, `Type your reply to <b>${esc(payload.author)}</b> (350 characters max). Send /cancel to stop.`, { forceReply: true, replyTo: messageId });
  }

  if (payload.t === 'rv_tpl') {
    if (!ctx.config.replyTemplates.length) return ctx.tg.sendMessage(chatId, 'No reply templates in the config yet.');
    const keyboard = ctx.config.replyTemplates.map((tpl, i) => [button(`📋 ${truncate(tpl.name, 30)}`, `x:${ctx.store.token({ t: 'rv_tplpick', pkg: payload.pkg, rid: payload.rid, author: payload.author, i })}`)]);
    await ctx.store.save();
    return ctx.tg.sendMessage(chatId, 'Pick a template. You will see the full reply before anything is posted.', { keyboard, replyTo: messageId });
  }

  if (payload.t === 'rv_tplpick') {
    const tpl = ctx.config.replyTemplates[payload.i];
    if (!tpl) return ctx.tg.sendMessage(chatId, 'That template no longer exists.');
    const text = fillTemplate(tpl.text, { review: { author: payload.author }, app });
    return previewReply(ctx, chatId, { ...payload, text, source: `template: ${tpl.name}` });
  }

  if (payload.t === 'rv_ai') {
    const review = await ctx.publisher.getReview(payload.pkg, payload.rid);
    const text = await ctx.drafter.draft(review, app);
    return previewReply(ctx, chatId, { ...payload, text, source: 'AI draft, please check it' });
  }

  if (payload.t === 'rv_send') {
    if (ctx.config.dryRun) {
      await ctx.tg.editMessage(chatId, messageId, `🧪 Dry run: this reply was NOT posted.\n\n${esc(payload.text)}`);
      return;
    }
    await ctx.publisher.replyToReview(payload.pkg, payload.rid, payload.text);
    ctx.log.info(`replied to review ${payload.rid} of ${payload.pkg}`);
    await ctx.tg.editMessage(chatId, messageId, `✅ Reply posted on Google Play for <b>${esc(payload.author)}</b> (${esc(app.name)}):\n\n${esc(payload.text)}`);
    return;
  }
  return null;
}
