// Optional AI reply drafts through any OpenAI-compatible chat API
// (OpenAI, Gemini's OpenAI endpoint, Groq, OpenRouter, a local Ollama, ...).
// Drafts are never posted by themselves: a human always presses Send.

import { requestJson } from '../http.js';

const SYSTEM = `You write short, friendly, honest replies from an app developer to Google Play reviews.
Rules:
- Reply in the same language as the review.
- At most 300 characters. Plain text, no emoji spam, no hashtags, no links.
- Thank the user. If they report a problem, say sorry and that you are looking into it; never promise dates or features.
- Never ask for passwords, payment details or personal data.
- Do not mention that you are an AI.`;

export class ReplyDrafter {
  constructor(aiConfig, { fetchImpl } = {}) {
    this.config = aiConfig;
    this.fetchImpl = fetchImpl;
  }

  get enabled() {
    return Boolean(this.config?.enabled && this.config.apiKey);
  }

  async draft(review, app) {
    if (!this.enabled) throw new Error('AI drafts are turned off (set ai.enabled and ai.apiKey in the config)');
    const user = [
      `App: ${app.name}`,
      `Stars: ${review.stars}/5`,
      `Reviewer first name: ${String(review.author || '').split(/\s+/)[0] || 'unknown'}`,
      `Review: ${review.originalText || review.text || '(no text)'}`,
      this.config.instructions ? `Developer notes: ${this.config.instructions}` : '',
      this.config.signature ? `End with this signature: ${this.config.signature}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const data = await requestJson(`${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.config.apiKey}` },
      body: {
        model: this.config.model,
        temperature: 0.4,
        max_tokens: 200,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: user },
        ],
      },
      timeoutMs: 45_000,
      fetchImpl: this.fetchImpl,
    });
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('The AI service returned an empty draft');
    return clampReply(text.replace(/^["']|["']$/g, ''));
  }
}

/** Keep a reply under Google's ~350 character limit without cutting a word in half. */
export function clampReply(text, max = 350) {
  const clean = String(text).replace(/\s+\n/g, '\n').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : cut.length).trim()}…`;
}
