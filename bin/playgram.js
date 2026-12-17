#!/usr/bin/env node
// playgram command line.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { ConfigError, loadConfigFile } from '../src/config.js';
import { createLogger } from '../src/log.js';
import { createPlaygram, VERSION } from '../src/index.js';
import { loadServiceAccount } from '../src/config.js';
import { GoogleAuth, SCOPES } from '../src/google/auth.js';
import { PlayPublisher } from '../src/google/publisher.js';
import { PlayReporting } from '../src/google/reporting.js';
import { TelegramApi } from '../src/telegram/api.js';
import { summarizeTrack } from '../src/rollout.js';
import { explainError } from '../src/app.js';

const HELP = `playgram ${VERSION} - Google Play Console in your Telegram

Usage:
  playgram init               create playgram.config.json step by step
  playgram check              test the config, Google access and the Telegram bot
  playgram start              run the bot (keeps running)
  playgram once               do one round of checks and exit (for cron)
  playgram demo               try it with a fake Google Play (needs only a bot token)
  playgram version

Options:
  -c, --config <file>   config file (default: ./playgram.config.json or $PLAYGRAM_CONFIG)
  --dry-run             never change anything on Google Play
  --token <token>       bot token for "demo" (or set TELEGRAM_BOT_TOKEN)
  --log-level <level>   debug | info | warn | error
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-c' || a === '--config') args.config = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--token') args.token = argv[++i];
    else if (a === '--log-level') args.logLevel = argv[++i];
    else if (a === '-h' || a === '--help') args.help = true;
    else if (a === '-v' || a === '--version') args._.unshift('version');
    else args._.push(a);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || (args.help ? 'help' : 'help');
  const logger = createLogger({ level: args.logLevel || process.env.PLAYGRAM_LOG_LEVEL || 'info' });
  const configFile = args.config || process.env.PLAYGRAM_CONFIG || 'playgram.config.json';

  switch (command) {
    case 'version':
      console.log(VERSION);
      return 0;
    case 'help':
      console.log(HELP);
      return 0;
    case 'init':
      return init(configFile);
    case 'check':
      return check(configFile, args);
    case 'demo': {
      const token = args.token || process.env.TELEGRAM_BOT_TOKEN;
      if (!token) {
        console.error('Demo needs a Telegram bot token. Get one from @BotFather, then run:\n  TELEGRAM_BOT_TOKEN=123:ABC playgram demo');
        return 2;
      }
      const { runDemo } = await import('../src/demo/run-demo.js');
      await runDemo({ token, logger, apiBase: process.env.TELEGRAM_API_BASE || undefined });
      return 0;
    }
    case 'start':
    case 'once': {
      const config = await loadConfigFile(configFile);
      if (args.dryRun) config.dryRun = true;
      const bot = await createPlaygram(config, { logger });
      if (command === 'once') {
        await bot.once();
        return 0;
      }
      const stop = () => {
        logger.info('stopping…');
        bot.stop();
        setTimeout(() => process.exit(0), 1500).unref();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      await bot.start();
      return 0;
    }
    default:
      console.error(`Unknown command "${command}".\n`);
      console.log(HELP);
      return 2;
  }
}

async function check(configFile, args) {
  const ok = (m) => console.log(`  ✓ ${m}`);
  const bad = (m) => console.log(`  ✗ ${m}`);
  let failures = 0;
  console.log(`Checking ${path.resolve(configFile)}`);
  const config = await loadConfigFile(configFile);
  if (args.dryRun) config.dryRun = true;
  ok(`config is valid (${config.apps.length} app(s))`);

  const tg = new TelegramApi(config.telegram.token, { apiBase: config.telegram.apiBase });
  try {
    const me = await tg.getMe();
    ok(`Telegram bot @${me.username}`);
    try {
      await tg.sendMessage(config.telegram.chatId, '✅ playgram check: I can post in this chat.');
      ok(`can post in chat ${config.telegram.chatId}`);
    } catch (error) {
      failures += 1;
      bad(`cannot post in chat ${config.telegram.chatId}: ${error.message}\n    Send /start to the bot first, or add it to the group. Use /id in that chat to see the right chat id.`);
    }
  } catch (error) {
    failures += 1;
    bad(`Telegram token rejected: ${error.message}`);
  }

  let account;
  try {
    account = await loadServiceAccount(config);
    ok(`service account ${account.client_email}`);
  } catch (error) {
    bad(error.message);
    return 1;
  }
  const auth = new GoogleAuth(account, { tokenUrl: config.google.endpoints.token });
  for (const [name, scope] of Object.entries(SCOPES)) {
    try {
      await auth.token(scope);
      ok(`Google login works (${name})`);
    } catch (error) {
      failures += 1;
      bad(`Google login failed (${name}): ${explainError(error)}`);
    }
  }
  const publisher = new PlayPublisher(auth, { baseUrl: config.google.endpoints.publisher });
  const reporting = new PlayReporting(auth, { baseUrl: config.google.endpoints.reporting });
  for (const app of config.apps) {
    console.log(`\n${app.name} (${app.packageName})`);
    try {
      const tracks = await publisher.listTracks(app.packageName);
      ok(`read ${tracks.length} track(s)`);
      for (const t of tracks) if (t.releases?.length) console.log(`      ${t.track}: ${summarizeTrack(t).replace(/\n/g, '; ')}`);
    } catch (error) {
      failures += 1;
      bad(`tracks: ${explainError(error)}`);
    }
    try {
      const reviews = await publisher.listReviews(app.packageName, { maxPages: 1 });
      ok(`read reviews (${reviews.length} in the last 7 days on the first page)`);
    } catch (error) {
      failures += 1;
      bad(`reviews: ${explainError(error)}`);
    }
    if (app.guard.enabled) {
      try {
        const latest = await reporting.latestHourly(app.packageName, 'crash');
        ok(`vitals available${latest ? ` (latest hour ${latest.toISOString().slice(0, 13)}:00 UTC)` : ''}`);
      } catch (error) {
        failures += 1;
        bad(`vitals: ${explainError(error)}\n    Turn on the "Google Play Developer Reporting API" in the Google Cloud project of the service account.`);
      }
    }
  }
  console.log(failures ? `\n${failures} problem(s) found.` : '\nAll good. Run: playgram start');
  return failures ? 1 : 0;
}

async function init(configFile) {
  const target = path.resolve(configFile);
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    try {
      await fs.access(target);
      const answer = await rl.question(`${target} already exists. Overwrite it? (y/N) `);
      if (!/^y/i.test(answer)) return 0;
    } catch {
      /* file does not exist */
    }
    console.log('\n1) Create a bot with @BotFather in Telegram and paste its token.');
    const token = (await rl.question('Bot token: ')).trim();
    const tg = new TelegramApi(token, { apiBase: process.env.TELEGRAM_API_BASE || undefined });
    const me = await tg.getMe();
    console.log(`   Found @${me.username}.`);
    console.log(`\n2) Open https://t.me/${me.username} and send /start (or add the bot to a group and send /start@${me.username} there).`);
    console.log('   Waiting up to 2 minutes…');
    let found = null;
    let offset = 0;
    const until = Date.now() + 120_000;
    while (!found && Date.now() < until) {
      const updates = await tg.getUpdates(offset, 20);
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message?.text?.startsWith('/start')) found = u.message;
      }
    }
    if (!found) {
      console.log('   No /start received. Run "playgram init" again.');
      return 1;
    }
    await tg.getUpdates(offset, 0); // mark it as read
    console.log(`   Got it: you are ${found.from.first_name} (id ${found.from.id}), chat ${found.chat.id}.`);
    console.log('\n3) Google Play access. See docs/google-setup.md for the 5-minute guide.');
    const sa = (await rl.question('Path to the service account JSON key [./service-account.json]: ')).trim() || './service-account.json';
    const pkgs = (await rl.question('Package names, comma separated (e.g. com.example.app): '))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const config = {
      telegram: { token: 'env:TELEGRAM_BOT_TOKEN', chatId: found.chat.id, admins: [found.from.id] },
      google: { serviceAccountFile: sa },
      apps: pkgs.map((packageName) => ({ packageName })),
      defaults: {
        guard: { enabled: true, action: 'halt' },
        autopilot: { enabled: false },
      },
      schedule: { reviewsEveryMinutes: 10, releasesEveryMinutes: 30, digestAtHour: 9, timezone: tz },
    };
    await fs.writeFile(target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    const envFile = path.join(path.dirname(target), '.env');
    await fs.writeFile(envFile, `TELEGRAM_BOT_TOKEN=${token}\n`, { mode: 0o600, flag: 'a' });
    console.log(`\nSaved ${target}`);
    console.log(`The bot token went into ${envFile} (not into the config). Load it before starting:`);
    console.log('  set -a; . ./.env; set +a');
    console.log('Then run: playgram check && playgram start');
    return 0;
  } finally {
    rl.close();
  }
}

main()
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  })
  .catch((error) => {
    if (error instanceof ConfigError) console.error(error.message);
    else console.error(`playgram: ${error?.message || error}`);
    process.exit(1);
  });
