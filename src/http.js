// fetch wrapper: timeouts, JSON handling, retries with backoff for transient errors.

export class HttpError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Request JSON. Retries network errors and 408/429/5xx.
 * @param {string} url
 * @param {object} options { method, headers, body (object -> JSON), form (object -> urlencoded), timeoutMs, retries }
 */
export async function requestJson(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    form,
    timeoutMs = 30_000,
    retries = 2,
    retryBaseMs = 500,
    fetchImpl = globalThis.fetch,
  } = options;

  const finalHeaders = { accept: 'application/json', ...headers };
  let payload;
  if (form !== undefined) {
    payload = new URLSearchParams(form).toString();
    finalHeaders['content-type'] = 'application/x-www-form-urlencoded';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    finalHeaders['content-type'] = 'application/json';
  }

  let attempt = 0;
  for (;;) {
    attempt += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, { method, headers: finalHeaders, body: payload, signal: controller.signal });
    } catch (error) {
      clearTimeout(timer);
      if (attempt <= retries) {
        await sleep(retryBaseMs * 2 ** (attempt - 1));
        continue;
      }
      throw new HttpError(`Network error for ${method} ${stripQuery(url)}: ${error.message}`, { url: stripQuery(url) });
    }
    clearTimeout(timer);

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text.slice(0, 500) };
      }
    }

    if (response.ok) return data ?? {};

    if (RETRY_STATUS.has(response.status) && attempt <= retries) {
      const retryAfter = Number(response.headers.get('retry-after')) || Number(data?.parameters?.retry_after) || 0;
      await sleep(retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : retryBaseMs * 2 ** (attempt - 1));
      continue;
    }

    const message = data?.error?.message || data?.description || data?.error_description || (typeof data?.error === 'string' ? data.error : '') || response.statusText;
    throw new HttpError(`${method} ${stripQuery(url)} failed (${response.status}): ${message}`, {
      status: response.status,
      body: data,
      url: stripQuery(url),
    });
  }
}

function stripQuery(url) {
  // Never log tokens that may live in the path (Telegram) or query.
  return String(url).replace(/\/bot[^/]+\//, '/bot<token>/').split('?')[0];
}
