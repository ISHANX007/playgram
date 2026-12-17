// Google Play Developer Reporting API (v1beta1): crash and ANR rates per version.

import { requestJson } from '../http.js';
import { SCOPES } from './auth.js';

const enc = encodeURIComponent;

const METRIC_SETS = {
  crash: { set: 'crashRateMetricSet', rate: 'userPerceivedCrashRate', raw: 'crashRate' },
  anr: { set: 'anrRateMetricSet', rate: 'userPerceivedAnrRate', raw: 'anrRate' },
};

export function toDateTime(date) {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hours: date.getUTCHours(),
    timeZone: { id: 'UTC' },
  };
}

export function fromDateTime(dt) {
  if (!dt) return null;
  return new Date(Date.UTC(dt.year, (dt.month || 1) - 1, dt.day || 1, dt.hours || 0, dt.minutes || 0, dt.seconds || 0));
}

function metricValue(row, name) {
  const m = (row.metrics || []).find((x) => x.metric === name);
  const v = m?.decimalValue?.value;
  return v === undefined ? null : Number(v);
}

function dimensionValue(row, name) {
  const d = (row.dimensions || []).find((x) => x.dimension === name);
  return d ? String(d.stringValue ?? d.int64Value ?? '') : null;
}

/**
 * Combine hourly rows into one rate, weighting each hour by its user count.
 * Rates from the API are fractions (0.0109 = 1.09%).
 */
export function aggregateRows(rows, { rateMetric, rawMetric, versionCodes }) {
  const wanted = versionCodes?.length ? new Set(versionCodes.map(String)) : null;
  let users = 0;
  let weighted = 0;
  let weightedRaw = 0;
  let hours = 0;
  for (const row of rows) {
    const version = dimensionValue(row, 'versionCode');
    if (wanted && version !== null && !wanted.has(version)) continue;
    const u = metricValue(row, 'distinctUsers') || 0;
    const rate = metricValue(row, rateMetric);
    const raw = metricValue(row, rawMetric);
    if (u <= 0 || rate === null) continue;
    users += u;
    weighted += rate * u;
    weightedRaw += (raw ?? rate) * u;
    hours += 1;
  }
  if (users === 0) return { rate: null, rawRate: null, users: 0, hours: 0 };
  return { rate: weighted / users, rawRate: weightedRaw / users, users, hours };
}

export class PlayReporting {
  constructor(auth, { baseUrl, fetchImpl } = {}) {
    this.auth = auth;
    this.base = (baseUrl || 'https://playdeveloperreporting.googleapis.com/v1beta1').replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
  }

  async #call(method, path, body) {
    return requestJson(`${this.base}${path}`, {
      method,
      body,
      headers: await this.auth.headers(SCOPES.reporting),
      fetchImpl: this.fetchImpl,
    });
  }

  /** Latest hour that Google has data for. */
  async latestHourly(packageName, kind = 'crash') {
    const { set } = METRIC_SETS[kind];
    const info = await this.#call('GET', `/apps/${enc(packageName)}/${set}`);
    const fresh = (info.freshnessInfo?.freshnesses || []).find((f) => f.aggregationPeriod === 'HOURLY');
    return fromDateTime(fresh?.latestEndTime) || null;
  }

  /**
   * Rate for some version codes over the last `hours` hours of available data.
   * @returns {{ rate: number|null, rawRate: number|null, users: number, hours: number, end: Date|null }}
   */
  async rate(packageName, { kind = 'crash', versionCodes = [], hours = 24 } = {}) {
    const meta = METRIC_SETS[kind];
    if (!meta) throw new Error(`unknown metric kind ${kind}`);
    const end = (await this.latestHourly(packageName, kind)) || new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const start = new Date(end.getTime() - hours * 3_600_000);
    const rows = [];
    let pageToken;
    for (let page = 0; page < 20; page += 1) {
      const data = await this.#call('POST', `/apps/${enc(packageName)}/${meta.set}:query`, {
        timelineSpec: { aggregationPeriod: 'HOURLY', startTime: toDateTime(start), endTime: toDateTime(end) },
        dimensions: ['versionCode'],
        metrics: [meta.rate, meta.raw, 'distinctUsers'],
        pageSize: 10000,
        pageToken,
      });
      rows.push(...(data.rows || []));
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return { ...aggregateRows(rows, { rateMetric: meta.rate, rawMetric: meta.raw, versionCodes }), end };
  }
}

export const _internals = { METRIC_SETS };
