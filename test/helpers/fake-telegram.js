// A fake Telegram Bot API server for tests. It speaks the same HTTP API as
// api.telegram.org, records what the bot sends, and lets a test act as a user
// (send text, press inline buttons).

import { createServer } from 'node:http';

export async function startFakeTelegram({ token, username = 'playgram_test_bot' } = {}) {
  const state = {
    messages: [], // every message the bot sent: { message_id, chat_id, text, reply_markup, edits: [] }
    answers: [], // answerCallbackQuery calls
    commands: null,
    updates: [],
    nextUpdateId: 1,
    nextMessageId: 1000,
    calls: [],
    waiters: [],
  };

  const ok = (res, result) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  };
  const fail = (res, status, description) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error_code: status, description }));
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const m = req.url.match(/^\/bot([^/]+)\/(\w+)/);
    if (!m) return fail(res, 404, 'Not Found');
    if (m[1] !== token) return fail(res, 401, 'Unauthorized');
    const method = m[2];
    const params = raw ? JSON.parse(raw) : {};
    state.calls.push({ method, params });

    switch (method) {
      case 'getMe':
        return ok(res, { id: 4242, is_bot: true, first_name: 'playgram', username });
      case 'setMyCommands':
        state.commands = params.commands;
        return ok(res, true);
      case 'getUpdates': {
        const offset = Number(params.offset || 0);
        state.updates = state.updates.filter((u) => u.update_id >= offset);
        if (state.updates.length === 0 && params.timeout > 0) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, Math.min(params.timeout, 2) * 1000);
            state.waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
        return ok(res, state.updates.slice(0, 100));
      }
      case 'sendMessage': {
        if (typeof params.text !== 'string' || params.text.length === 0) return fail(res, 400, 'Bad Request: message text is empty');
        if (params.text.length > 4096) return fail(res, 400, 'Bad Request: message is too long');
        checkHtml(params.text);
        for (const row of params.reply_markup?.inline_keyboard || []) {
          for (const b of row) if (Buffer.byteLength(b.callback_data || '') > 64) return fail(res, 400, 'Bad Request: BUTTON_DATA_INVALID');
        }
        const msg = { message_id: state.nextMessageId++, chat_id: params.chat_id, text: params.text, reply_markup: params.reply_markup || null, reply_parameters: params.reply_parameters || null, edits: [] };
        state.messages.push(msg);
        return ok(res, { message_id: msg.message_id, chat: { id: params.chat_id }, text: params.text, date: Math.floor(Date.now() / 1000) });
      }
      case 'editMessageText': {
        const msg = state.messages.find((x) => x.message_id === params.message_id && String(x.chat_id) === String(params.chat_id));
        if (!msg) return fail(res, 400, 'Bad Request: message to edit not found');
        if (msg.text === params.text && JSON.stringify(msg.reply_markup?.inline_keyboard || []) === JSON.stringify(params.reply_markup?.inline_keyboard || [])) {
          return fail(res, 400, 'Bad Request: message is not modified');
        }
        checkHtml(params.text);
        msg.edits.push(msg.text);
        msg.text = params.text;
        msg.reply_markup = params.reply_markup || null;
        return ok(res, { message_id: msg.message_id });
      }
      case 'answerCallbackQuery':
        state.answers.push(params);
        return ok(res, true);
      default:
        return fail(res, 404, `Not Found: method ${method}`);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiBase = `http://127.0.0.1:${server.address().port}`;

  const push = (update) => {
    state.updates.push({ update_id: state.nextUpdateId++, ...update });
    for (const wake of state.waiters.splice(0)) wake();
  };

  return {
    state,
    apiBase,
    /** A user sends a text message. */
    userSays(text, { userId = 111, chatId = userId, chatType = 'private', firstName = 'Tester' } = {}) {
      push({
        message: {
          message_id: state.nextMessageId++,
          from: { id: userId, is_bot: false, first_name: firstName },
          chat: { id: chatId, type: chatType },
          date: Math.floor(Date.now() / 1000),
          text,
        },
      });
    },
    /** A user presses an inline button whose text matches `label` on message `msg`. */
    press(msg, label, { userId = 111 } = {}) {
      const btn = findButton(msg, label);
      if (!btn) throw new Error(`No button ${label} on message: ${msg.text}\nButtons: ${buttons(msg).map((b) => b.text).join(' | ')}`);
      push({
        callback_query: {
          id: `cq${state.nextUpdateId}`,
          from: { id: userId, is_bot: false, first_name: 'Tester' },
          message: { message_id: msg.message_id, chat: { id: msg.chat_id, type: 'private' } },
          data: btn.callback_data,
        },
      });
    },
    sent: () => state.messages,
    last: (pattern) => {
      const list = pattern ? state.messages.filter((x) => pattern.test(x.text)) : state.messages;
      return list[list.length - 1] || null;
    },
    find: (pattern) => state.messages.filter((x) => pattern.test(x.text)),
    close: () => new Promise((resolve) => {
      for (const wake of state.waiters.splice(0)) wake();
      server.close(resolve);
      server.closeAllConnections?.();
    }),
  };
}

export function buttons(msg) {
  return (msg?.reply_markup?.inline_keyboard || []).flat();
}

export function findButton(msg, label) {
  return buttons(msg).find((b) => (label instanceof RegExp ? label.test(b.text) : b.text === label)) || null;
}

/** Telegram rejects messages with broken HTML; catch that in tests too. */
function checkHtml(text) {
  const allowed = new Set(['b', 'i', 'u', 's', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler']);
  const stack = [];
  const re = /<\/?([a-zA-Z-]+)[^>]*>/g;
  let m;
  while ((m = re.exec(text))) {
    const tag = m[1].toLowerCase();
    if (!allowed.has(tag)) throw new Error(`Unsupported HTML tag <${tag}> in: ${text}`);
    if (m[0].startsWith('</')) {
      if (stack.pop() !== tag) throw new Error(`Unbalanced HTML in: ${text}`);
    } else stack.push(tag);
  }
  if (stack.length) throw new Error(`Unclosed HTML tag in: ${text}`);
  const stripped = text.replace(re, '');
  if (/[<>]/.test(stripped)) throw new Error(`Unescaped < or > in: ${text}`);
}
