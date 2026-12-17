// Google service account auth with no dependencies:
// sign a JWT with the account's private key (RS256) and trade it for an access token.

import { createSign } from 'node:crypto';
import { requestJson } from '../http.js';

export const SCOPES = {
  publisher: 'https://www.googleapis.com/auth/androidpublisher',
  reporting: 'https://www.googleapis.com/auth/playdeveloperreporting',
};

const b64url = (input) => Buffer.from(input).toString('base64url');

export function signJwt(serviceAccount, { scope, audience, now = Math.floor(Date.now() / 1000), lifetime = 3600 }) {
  const header = { alg: 'RS256', typ: 'JWT' };
  if (serviceAccount.private_key_id) header.kid = serviceAccount.private_key_id;
  const claims = {
    iss: serviceAccount.client_email,
    scope,
    aud: audience,
    iat: now,
    exp: now + lifetime,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(serviceAccount.private_key).toString('base64url');
  return `${unsigned}.${signature}`;
}

export class GoogleAuth {
  /**
   * @param {object} serviceAccount parsed service account JSON
   * @param {object} opts { tokenUrl, fetchImpl }
   */
  constructor(serviceAccount, { tokenUrl, fetchImpl } = {}) {
    this.serviceAccount = serviceAccount;
    this.tokenUrl = tokenUrl || serviceAccount.token_uri || 'https://oauth2.googleapis.com/token';
    this.fetchImpl = fetchImpl;
    this.cache = new Map(); // scope -> { token, expiresAt }
    this.inflight = new Map();
  }

  async token(scope) {
    const cached = this.cache.get(scope);
    if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
    if (this.inflight.has(scope)) return this.inflight.get(scope);
    const promise = this.#fetchToken(scope).finally(() => this.inflight.delete(scope));
    this.inflight.set(scope, promise);
    return promise;
  }

  async #fetchToken(scope) {
    const assertion = signJwt(this.serviceAccount, { scope, audience: this.tokenUrl });
    const data = await requestJson(this.tokenUrl, {
      method: 'POST',
      form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion },
      fetchImpl: this.fetchImpl,
    });
    if (!data.access_token) throw new Error('Google did not return an access token');
    const expiresIn = Number(data.expires_in) || 3600;
    this.cache.set(scope, { token: data.access_token, expiresAt: Date.now() + expiresIn * 1000 });
    return data.access_token;
  }

  async headers(scope) {
    return { authorization: `Bearer ${await this.token(scope)}` };
  }
}
