// Small logger that never prints secrets.
// Bot tokens and bearer tokens are masked before anything reaches stdout.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const SECRET_PATTERNS = [
  // Telegram bot token: 123456789:AA...
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '<bot-token>'],
  // OAuth bearer tokens
  [/\bya29\.[A-Za-z0-9._-]+/g, '<access-token>'],
  [/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1<redacted>'],
  // PEM private keys
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '<private-key>'],
  // OpenAI style keys
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '<api-key>'],
];

export function redact(value) {
  let text = typeof value === 'string' ? value : value instanceof Error ? (value.stack || value.message) : safeJson(value);
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createLogger({ level = process.env.PLAYGRAM_LOG_LEVEL || 'info', sink = console } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (name, args) => {
    if (LEVELS[name] < threshold) return;
    const line = `${new Date().toISOString()} ${name.toUpperCase().padEnd(5)} ${args.map(redact).join(' ')}`;
    if (name === 'error' || name === 'warn') sink.error(line);
    else sink.log(line);
  };
  return {
    level,
    debug: (...a) => write('debug', a),
    info: (...a) => write('info', a),
    warn: (...a) => write('warn', a),
    error: (...a) => write('error', a),
  };
}

export const silentLogger = createLogger({ level: 'silent' });
