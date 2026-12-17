// Tiny JSON state store. Writes are atomic (temp file + rename) so a crash or
// power cut on a phone never leaves a half-written state file behind.

import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const EMPTY = () => ({
  version: 1,
  telegramOffset: 0,
  reviews: {}, // packageName -> { seen: { reviewId: lastModifiedSeconds } }
  callbacks: {}, // shortId -> { payload, expires }
  pending: {}, // "chatId:userId" -> { kind, ... , expires }
  autopilot: {}, // packageName -> { releaseKey, startedAt, lastStepAt, paused, approvalAskedFor }
  guard: {}, // packageName -> { releaseKey, alertedAt, haltedAt }
  digest: { lastSentDay: null },
});

export class Store {
  constructor(file) {
    this.file = file;
    this.data = EMPTY();
    this.writing = Promise.resolve();
  }

  static async open(file) {
    const store = new Store(file);
    await store.load();
    return store;
  }

  async load() {
    if (!this.file) return;
    try {
      const text = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(text);
      this.data = { ...EMPTY(), ...parsed };
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read state file ${this.file}: ${error.message}`);
      this.data = EMPTY();
    }
  }

  save() {
    if (!this.file) return Promise.resolve();
    this.prune();
    const snapshot = JSON.stringify(this.data, null, 2);
    // Serialize writes so two saves never race on the temp file.
    this.writing = this.writing.catch(() => null).then(async () => {
      await fs.mkdir(path.dirname(path.resolve(this.file)), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
      await fs.writeFile(tmp, snapshot, { mode: 0o600 });
      await fs.rename(tmp, this.file);
    });
    return this.writing;
  }

  /** Store a callback payload and return a short id that fits in Telegram's 64-byte callback_data. */
  token(payload, ttlMs = 7 * 24 * 3600 * 1000) {
    let id;
    do id = randomBytes(6).toString('base64url');
    while (this.data.callbacks[id]);
    this.data.callbacks[id] = { payload, expires: Date.now() + ttlMs };
    return id;
  }

  resolve(id) {
    const entry = this.data.callbacks[id];
    if (!entry) return null;
    if (entry.expires < Date.now()) {
      delete this.data.callbacks[id];
      return null;
    }
    return entry.payload;
  }

  forget(id) {
    delete this.data.callbacks[id];
  }

  setPending(chatId, userId, value, ttlMs = 30 * 60 * 1000) {
    this.data.pending[`${chatId}:${userId}`] = { ...value, expires: Date.now() + ttlMs };
  }

  takePending(chatId, userId) {
    const key = `${chatId}:${userId}`;
    const value = this.data.pending[key];
    delete this.data.pending[key];
    if (!value || value.expires < Date.now()) return null;
    return value;
  }

  peekPending(chatId, userId) {
    const value = this.data.pending[`${chatId}:${userId}`];
    if (!value || value.expires < Date.now()) return null;
    return value;
  }

  prune() {
    const now = Date.now();
    for (const [id, entry] of Object.entries(this.data.callbacks)) if (entry.expires < now) delete this.data.callbacks[id];
    for (const [key, entry] of Object.entries(this.data.pending)) if (entry.expires < now) delete this.data.pending[key];
    // Keep review "seen" maps bounded: Google only returns the last 7 days anyway.
    for (const app of Object.values(this.data.reviews)) {
      const seen = Object.entries(app.seen || {});
      if (seen.length > 5000) {
        seen.sort((a, b) => b[1] - a[1]);
        app.seen = Object.fromEntries(seen.slice(0, 3000));
      }
    }
  }
}
