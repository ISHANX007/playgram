// Loads and validates playgram.config.json.
// Any string value "env:NAME" is read from the environment, so secrets can stay out of the file.

import { promises as fs } from 'node:fs';
import path from 'node:path';

export const DEFAULT_ENDPOINTS = {
  publisher: 'https://androidpublisher.googleapis.com/androidpublisher/v3',
  reporting: 'https://playdeveloperreporting.googleapis.com/v1beta1',
  token: 'https://oauth2.googleapis.com/token',
};

const APP_DEFAULTS = {
  reviews: {
    enabled: true,
    minStars: 1,
    maxStars: 5,
    translateTo: '',
  },
  autopilot: {
    enabled: false,
    track: 'production',
    steps: [1, 2, 5, 10, 20, 50, 100],
    minHoursBetweenSteps: 24,
    requireApproval: true,
  },
  guard: {
    enabled: true,
    track: 'production',
    // Google's "bad behavior" thresholds, in percent.
    maxUserPerceivedCrashRate: 1.09,
    maxUserPerceivedAnrRate: 0.47,
    minUsers: 200,
    windowHours: 24,
    action: 'halt', // "halt" or "notify"
  },
};

const DEFAULTS = {
  telegram: { token: '', chatId: null, admins: [], apiBase: 'https://api.telegram.org' },
  google: { serviceAccountFile: '', serviceAccount: null, endpoints: { ...DEFAULT_ENDPOINTS } },
  apps: [],
  defaults: {},
  replyTemplates: [
    { name: 'Thank you', text: 'Thank you so much for the review, {name}! We are glad you enjoy the app.' },
    { name: 'Sorry + fix', text: 'Sorry about the trouble, {name}. We are working on a fix in the next update. Thanks for telling us!' },
    { name: 'Need details', text: 'Thanks for the feedback, {name}. Could you share a few more details so we can fix this quickly?' },
  ],
  ai: {
    enabled: false,
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    signature: '',
    instructions: '',
  },
  schedule: {
    reviewsEveryMinutes: 10,
    releasesEveryMinutes: 30,
    digestAtHour: 9,
    timezone: 'UTC',
  },
  stateFile: './playgram-state.json',
  dryRun: false,
};

export class ConfigError extends Error {
  constructor(problems) {
    super(`Config has ${problems.length} problem(s):\n - ${problems.join('\n - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function deepMerge(base, extra) {
  if (!isPlainObject(base) || !isPlainObject(extra)) return extra === undefined ? base : extra;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
  }
  return out;
}

function resolveEnv(value, env, problems, where) {
  if (typeof value === 'string' && value.startsWith('env:')) {
    const name = value.slice(4);
    if (env[name] === undefined || env[name] === '') {
      problems.push(`${where} wants environment variable ${name}, but it is not set`);
      return '';
    }
    return env[name];
  }
  if (Array.isArray(value)) return value.map((v, i) => resolveEnv(v, env, problems, `${where}[${i}]`));
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveEnv(v, env, problems, where ? `${where}.${k}` : k);
    return out;
  }
  return value;
}

/**
 * Build a full, validated config from a raw object.
 * @param {object} raw parsed JSON
 * @param {object} opts { env, baseDir, requireGoogle }
 */
export function buildConfig(raw, { env = process.env, baseDir = process.cwd(), requireGoogle = true } = {}) {
  const problems = [];
  if (!isPlainObject(raw)) throw new ConfigError(['config must be a JSON object']);

  // Environment overrides for the most common secrets.
  const withEnv = deepMerge(raw, {
    telegram: env.TELEGRAM_BOT_TOKEN && !raw?.telegram?.token ? { token: env.TELEGRAM_BOT_TOKEN } : {},
  });

  const merged = resolveEnv(deepMerge(DEFAULTS, withEnv), env, problems, '');
  merged.google.endpoints = { ...DEFAULT_ENDPOINTS, ...(merged.google.endpoints || {}) };

  const tg = merged.telegram;
  if (!tg.token || !/^\d+:[\w-]{20,}$/.test(String(tg.token))) problems.push('telegram.token is missing or does not look like a bot token (get one from @BotFather)');
  if (tg.chatId === null || tg.chatId === undefined || tg.chatId === '') problems.push('telegram.chatId is missing (the chat or group where alerts and reviews are posted)');
  if (!Array.isArray(tg.admins) || tg.admins.length === 0) problems.push('telegram.admins must list at least one Telegram user id allowed to press buttons');
  else tg.admins = tg.admins.map(Number);
  if (Number.isNaN(Number(tg.chatId)) && !String(tg.chatId).startsWith('@')) problems.push('telegram.chatId must be a number (or @channelname)');

  if (requireGoogle) {
    if (!merged.google.serviceAccount && !merged.google.serviceAccountFile) problems.push('google.serviceAccountFile is missing (path to the service account JSON key)');
    if (merged.google.serviceAccountFile) merged.google.serviceAccountFile = path.resolve(baseDir, merged.google.serviceAccountFile);
  }

  if (!Array.isArray(merged.apps) || merged.apps.length === 0) problems.push('apps must list at least one app, like { "packageName": "com.example.app" }');
  const seen = new Set();
  merged.apps = (merged.apps || []).map((app, index) => {
    const where = `apps[${index}]`;
    if (!app || typeof app.packageName !== 'string' || !/^[a-zA-Z][\w]*(\.[a-zA-Z_][\w]*)+$/.test(app.packageName)) {
      problems.push(`${where}.packageName is missing or invalid`);
      return app;
    }
    if (seen.has(app.packageName)) problems.push(`${where}.packageName ${app.packageName} is listed twice`);
    seen.add(app.packageName);
    const full = {
      packageName: app.packageName,
      name: app.name || app.packageName,
      reviews: deepMerge(deepMerge(APP_DEFAULTS.reviews, merged.defaults.reviews || {}), app.reviews || {}),
      autopilot: deepMerge(deepMerge(APP_DEFAULTS.autopilot, merged.defaults.autopilot || {}), app.autopilot || {}),
      guard: deepMerge(deepMerge(APP_DEFAULTS.guard, merged.defaults.guard || {}), app.guard || {}),
    };
    validateApp(full, where, problems);
    return full;
  });

  if (!Array.isArray(merged.replyTemplates)) problems.push('replyTemplates must be a list');
  else
    merged.replyTemplates.forEach((t, i) => {
      if (!t?.name || !t?.text) problems.push(`replyTemplates[${i}] needs a name and a text`);
      else if (t.text.length > 350) problems.push(`replyTemplates[${i}] is longer than 350 characters (Google rejects longer replies)`);
    });

  if (merged.ai.enabled) {
    if (!merged.ai.apiKey) problems.push('ai.enabled is true but ai.apiKey is empty');
    if (!merged.ai.baseUrl) problems.push('ai.baseUrl is empty');
  }

  const s = merged.schedule;
  if (!(s.reviewsEveryMinutes >= 1)) problems.push('schedule.reviewsEveryMinutes must be at least 1');
  if (!(s.releasesEveryMinutes >= 1)) problems.push('schedule.releasesEveryMinutes must be at least 1');
  if (s.digestAtHour !== null && !(Number.isInteger(s.digestAtHour) && s.digestAtHour >= 0 && s.digestAtHour <= 23)) problems.push('schedule.digestAtHour must be 0-23, or null to turn the digest off');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s.timezone });
  } catch {
    problems.push(`schedule.timezone "${s.timezone}" is not a valid IANA time zone (for example Asia/Kolkata)`);
  }

  if (merged.stateFile) merged.stateFile = path.resolve(baseDir, merged.stateFile);

  if (problems.length) throw new ConfigError(problems);
  return merged;
}

function validateApp(app, where, problems) {
  const ap = app.autopilot;
  if (!['production', 'beta', 'alpha', 'internal'].includes(ap.track) && !String(ap.track).includes(':')) problems.push(`${where}.autopilot.track "${ap.track}" is not a known track`);
  if (!Array.isArray(ap.steps) || ap.steps.length === 0) problems.push(`${where}.autopilot.steps must be a list of percentages, like [1, 5, 20, 50, 100]`);
  else {
    const sorted = [...ap.steps].sort((a, b) => a - b);
    if (ap.steps.some((v, i) => v !== sorted[i])) problems.push(`${where}.autopilot.steps must go up, like [1, 5, 20, 50, 100]`);
    if (ap.steps.some((v) => !(v > 0 && v <= 100))) problems.push(`${where}.autopilot.steps values must be between 0 and 100 (percent)`);
  }
  if (!(ap.minHoursBetweenSteps >= 0)) problems.push(`${where}.autopilot.minHoursBetweenSteps must be 0 or more`);
  const g = app.guard;
  if (!['halt', 'notify'].includes(g.action)) problems.push(`${where}.guard.action must be "halt" or "notify"`);
  for (const key of ['maxUserPerceivedCrashRate', 'maxUserPerceivedAnrRate']) {
    if (!(g[key] > 0 && g[key] < 100)) problems.push(`${where}.guard.${key} must be a percentage between 0 and 100`);
  }
  if (!(g.windowHours >= 1 && g.windowHours <= 24 * 7)) problems.push(`${where}.guard.windowHours must be between 1 and 168`);
}

export async function loadConfigFile(file, opts = {}) {
  const resolved = path.resolve(file);
  let text;
  try {
    text = await fs.readFile(resolved, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new ConfigError([`config file not found: ${resolved} (run "playgram init" to create one)`]);
    throw error;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError([`config file is not valid JSON: ${error.message}`]);
  }
  return buildConfig(raw, { baseDir: path.dirname(resolved), ...opts });
}

export async function loadServiceAccount(config) {
  if (config.google.serviceAccount) return config.google.serviceAccount;
  let text;
  try {
    text = await fs.readFile(config.google.serviceAccountFile, 'utf8');
  } catch (error) {
    throw new ConfigError([`could not read the service account file ${config.google.serviceAccountFile}: ${error.code || error.message}`]);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ConfigError(['the service account file is not valid JSON']);
  }
  const problems = [];
  if (json.type !== 'service_account') problems.push('the service account file should have "type": "service_account" (download a JSON key, not an OAuth client)');
  if (!json.client_email) problems.push('the service account file has no client_email');
  if (!json.private_key) problems.push('the service account file has no private_key');
  if (problems.length) throw new ConfigError(problems);
  return json;
}

export const _internals = { DEFAULTS, APP_DEFAULTS };
