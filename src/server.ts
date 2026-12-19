import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { SecretError } from './settings/crypto.js';
import { SettingsError } from './settings/schema.js';

async function main(): Promise<void> {
  let config: ReturnType<typeof loadConfig>;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const db = openDb(config.dbPath);
  let app: Awaited<ReturnType<typeof buildApp>>;
  try {
    app = await buildApp({ config, db, env: process.env });
  } catch (err) {
    // Invalid legacy variables during the one-time import, or an unusable NASBOARD_SECRET_KEY.
    if (err instanceof SettingsError || err instanceof SecretError) {
      console.error(`Configuration: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
  app.log.info({ dataRoot: config.dataRoot }, 'NasBoard started');
}

void main();
