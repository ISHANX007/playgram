// Public entry: build a ready-to-run Playgram from a config object.

import { loadServiceAccount } from './config.js';
import { createLogger } from './log.js';
import { Store } from './store.js';
import { GoogleAuth } from './google/auth.js';
import { PlayPublisher } from './google/publisher.js';
import { PlayReporting } from './google/reporting.js';
import { TelegramApi } from './telegram/api.js';
import { ReplyDrafter } from './features/ai.js';
import { Playgram } from './app.js';

export { buildConfig, loadConfigFile, ConfigError } from './config.js';
export { Playgram, COMMANDS } from './app.js';
export { PlayPublisher } from './google/publisher.js';
export { PlayReporting } from './google/reporting.js';
export { GoogleAuth, signJwt } from './google/auth.js';
export { TelegramApi } from './telegram/api.js';
export * as rollout from './rollout.js';
export { VERSION } from './version.js';

/**
 * @param {object} config result of buildConfig/loadConfigFile
 * @param {object} opts { fetchImpl, logger, now, serviceAccount, store, ...Playgram options }
 */
export async function createPlaygram(config, opts = {}) {
  const { fetchImpl, logger = createLogger(), now, serviceAccount, store, ...rest } = opts;
  const account = serviceAccount || (await loadServiceAccount(config));
  const auth = new GoogleAuth(account, { tokenUrl: config.google.endpoints.token, fetchImpl });
  return new Playgram({
    config,
    store: store || (await Store.open(config.stateFile)),
    tg: new TelegramApi(config.telegram.token, { apiBase: config.telegram.apiBase, fetchImpl }),
    publisher: new PlayPublisher(auth, { baseUrl: config.google.endpoints.publisher, fetchImpl, logger }),
    reporting: new PlayReporting(auth, { baseUrl: config.google.endpoints.reporting, fetchImpl }),
    drafter: new ReplyDrafter(config.ai, { fetchImpl }),
    logger,
    now,
    ...rest,
  });
}
