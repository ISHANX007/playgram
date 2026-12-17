// Minimal Telegram Bot API client (only what playgram needs).

import { requestJson, HttpError } from '../http.js';

export class TelegramApi {
  constructor(token, { apiBase = 'https://api.telegram.org', fetchImpl } = {}) {
    this.token = token;
    this.base = `${apiBase.replace(/\/$/, '')}/bot${token}`;
    this.fetchImpl = fetchImpl;
  }

  async call(method, params = {}, { timeoutMs = 30_000, retries = 2 } = {}) {
    const data = await requestJson(`${this.base}/${method}`, {
      method: 'POST',
      body: params,
      timeoutMs,
      retries,
      fetchImpl: this.fetchImpl,
    });
    if (data && data.ok === false) throw new HttpError(`Telegram ${method} failed: ${data.description}`, { body: data });
    return data.result;
  }

  getMe() {
    return this.call('getMe');
  }

  getUpdates(offset, timeoutSeconds = 25) {
    return this.call(
      'getUpdates',
      { offset, timeout: timeoutSeconds, allowed_updates: ['message', 'callback_query'] },
      { timeoutMs: (timeoutSeconds + 10) * 1000, retries: 0 },
    );
  }

  sendMessage(chatId, text, { keyboard, replyTo, forceReply } = {}) {
    const params = { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
    if (keyboard) params.reply_markup = { inline_keyboard: keyboard };
    else if (forceReply) params.reply_markup = { force_reply: true, selective: true };
    if (replyTo) params.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
    return this.call('sendMessage', params);
  }

  async editMessage(chatId, messageId, text, { keyboard } = {}) {
    const params = {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard || [] },
    };
    try {
      return await this.call('editMessageText', params);
    } catch (error) {
      // Editing with identical content is not an error for us.
      if (/message is not modified/i.test(error.message)) return null;
      throw error;
    }
  }

  answerCallback(callbackQueryId, text = '', showAlert = false) {
    return this.call('answerCallbackQuery', { callback_query_id: callbackQueryId, text, show_alert: showAlert }).catch(() => null);
  }

  setMyCommands(commands) {
    return this.call('setMyCommands', { commands });
  }
}
