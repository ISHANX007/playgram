// Google Play Developer API (androidpublisher v3): reviews and release tracks.

import { requestJson, HttpError } from '../http.js';
import { SCOPES } from './auth.js';

const enc = encodeURIComponent;

export function normalizeReview(raw) {
  const comments = raw.comments || [];
  const user = comments.find((c) => c.userComment)?.userComment || {};
  const dev = comments.find((c) => c.developerComment)?.developerComment || null;
  const meta = user.deviceMetadata || {};
  const device = [meta.manufacturer, meta.productName].filter(Boolean).join(' ') || user.device || '';
  return {
    id: raw.reviewId,
    author: raw.authorName || 'A user',
    stars: Number(user.starRating) || 0,
    text: (user.text || '').trim(),
    originalText: (user.originalText || '').trim(),
    language: user.reviewerLanguage || '',
    appVersionName: user.appVersionName || '',
    appVersionCode: user.appVersionCode || null,
    androidOsVersion: user.androidOsVersion || null,
    device,
    thumbsUp: Number(user.thumbsUpCount) || 0,
    lastModified: Number(user.lastModified?.seconds) || 0,
    reply: dev ? { text: dev.text || '', lastModified: Number(dev.lastModified?.seconds) || 0 } : null,
  };
}

export class PlayPublisher {
  /**
   * @param {GoogleAuth} auth
   * @param {object} opts { baseUrl, fetchImpl, logger }
   */
  constructor(auth, { baseUrl, fetchImpl, logger } = {}) {
    this.auth = auth;
    this.base = (baseUrl || 'https://androidpublisher.googleapis.com/androidpublisher/v3').replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
    this.logger = logger;
  }

  async #call(method, path, { body, query } = {}) {
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''))}` : '';
    return requestJson(`${this.base}${path}${qs}`, {
      method,
      body,
      headers: await this.auth.headers(SCOPES.publisher),
      fetchImpl: this.fetchImpl,
    });
  }

  /** Reviews with text from the last 7 days (this is what Google's API returns). */
  async listReviews(packageName, { translationLanguage, maxPages = 10 } = {}) {
    const out = [];
    let token;
    for (let page = 0; page < maxPages; page += 1) {
      const data = await this.#call('GET', `/applications/${enc(packageName)}/reviews`, {
        query: { maxResults: 100, token, translationLanguage },
      });
      for (const r of data.reviews || []) out.push(normalizeReview(r));
      token = data.tokenPagination?.nextPageToken;
      if (!token) break;
    }
    return out;
  }

  async getReview(packageName, reviewId, { translationLanguage } = {}) {
    const data = await this.#call('GET', `/applications/${enc(packageName)}/reviews/${enc(reviewId)}`, { query: { translationLanguage } });
    return normalizeReview(data);
  }

  async replyToReview(packageName, reviewId, replyText) {
    const text = String(replyText || '').trim();
    if (!text) throw new Error('Reply text is empty');
    if (text.length > 350) throw new Error(`Reply is ${text.length} characters; Google accepts about 350 at most`);
    return this.#call('POST', `/applications/${enc(packageName)}/reviews/${enc(reviewId)}:reply`, { body: { replyText: text } });
  }

  async #insertEdit(packageName) {
    const edit = await this.#call('POST', `/applications/${enc(packageName)}/edits`, { body: {} });
    if (!edit.id) throw new Error('Google did not return an edit id');
    return edit.id;
  }

  async #deleteEdit(packageName, editId) {
    try {
      await this.#call('DELETE', `/applications/${enc(packageName)}/edits/${enc(editId)}`);
    } catch (error) {
      this.logger?.debug(`could not delete edit ${editId}: ${error.message}`);
    }
  }

  /** Read every track of an app. Uses a throwaway edit that is deleted afterwards. */
  async listTracks(packageName) {
    const editId = await this.#insertEdit(packageName);
    try {
      const data = await this.#call('GET', `/applications/${enc(packageName)}/edits/${enc(editId)}/tracks`);
      return data.tracks || [];
    } finally {
      await this.#deleteEdit(packageName, editId);
    }
  }

  async getTrack(packageName, track) {
    const editId = await this.#insertEdit(packageName);
    try {
      return await this.#call('GET', `/applications/${enc(packageName)}/edits/${enc(editId)}/tracks/${enc(track)}`);
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return { track, releases: [] };
      throw error;
    } finally {
      await this.#deleteEdit(packageName, editId);
    }
  }

  /**
   * Change one track and commit.
   * @param {string} packageName
   * @param {string} track
   * @param {(track: object) => object} buildUpdate receives the current track, returns { releases: [...] } with the desired changes
   * @returns {{ track: object, notSentForReview: boolean }}
   */
  async updateTrack(packageName, track, buildUpdate) {
    const editId = await this.#insertEdit(packageName);
    let committed = false;
    try {
      let current;
      try {
        current = await this.#call('GET', `/applications/${enc(packageName)}/edits/${enc(editId)}/tracks/${enc(track)}`);
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) current = { track, releases: [] };
        else throw error;
      }
      const update = buildUpdate(structuredClone(current));
      const body = { track, releases: update.releases };
      const result = await this.#call('PUT', `/applications/${enc(packageName)}/edits/${enc(editId)}/tracks/${enc(track)}`, { body });
      let notSentForReview = false;
      try {
        await this.#call('POST', `/applications/${enc(packageName)}/edits/${enc(editId)}:commit`);
      } catch (error) {
        // Apps with "managed publishing" or pending changes need this flag; the change still goes live
        // once the developer presses "Send for review" in Play Console.
        if (error instanceof HttpError && /changesNotSentForReview/i.test(error.message)) {
          await this.#call('POST', `/applications/${enc(packageName)}/edits/${enc(editId)}:commit`, { query: { changesNotSentForReview: 'true' } });
          notSentForReview = true;
        } else throw error;
      }
      committed = true;
      return { track: result, notSentForReview };
    } finally {
      if (!committed) await this.#deleteEdit(packageName, editId);
    }
  }
}
