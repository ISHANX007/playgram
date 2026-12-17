// Message formatting helpers. Telegram HTML mode needs &, < and > escaped.

export const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

export const stars = (n) => '★'.repeat(Math.max(0, Math.min(5, n))) + '☆'.repeat(Math.max(0, 5 - Math.max(0, Math.min(5, n))));

export function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function pct(fraction, digits = 2) {
  if (fraction === null || fraction === undefined || Number.isNaN(fraction)) return 'n/a';
  return `${(fraction * 100).toFixed(digits)}%`;
}

export const button = (text, data) => ({ text, callback_data: data });

/** Fill {name}, {app}, {stars} placeholders in a reply template. */
export function fillTemplate(template, { review, app }) {
  const first = String(review?.author || '').trim().split(/\s+/)[0];
  const name = first && first.toLowerCase() !== 'a' ? first : 'there';
  return template
    .replace(/\{name\}/g, name)
    .replace(/\{app\}/g, app?.name || '')
    .replace(/\{stars\}/g, String(review?.stars ?? ''));
}

export function formatReview(review, app) {
  const lines = [];
  lines.push(`<b>${esc(app.name)}</b> · ${stars(review.stars)}`);
  lines.push(`<b>${esc(review.author)}</b>${review.language ? ` · ${esc(review.language)}` : ''}`);
  lines.push('');
  lines.push(review.text ? esc(truncate(review.text, 1500)) : '<i>(no text)</i>');
  if (review.originalText && review.originalText !== review.text) {
    lines.push('');
    lines.push(`<i>Original:</i> ${esc(truncate(review.originalText, 800))}`);
  }
  const meta = [
    review.appVersionName && `v${esc(review.appVersionName)}`,
    review.device && esc(review.device),
    review.androidOsVersion && `Android API ${esc(review.androidOsVersion)}`,
  ].filter(Boolean);
  if (meta.length) {
    lines.push('');
    lines.push(`<i>${meta.join(' · ')}</i>`);
  }
  if (review.reply) {
    lines.push('');
    lines.push(`↩️ <b>Your reply:</b> ${esc(truncate(review.reply.text, 600))}`);
  }
  return lines.join('\n');
}
