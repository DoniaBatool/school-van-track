import { buildApp } from './app.js';
import { EnvError, loadEnv, requireServerEnv } from './config/env.js';
import { createDb } from './db/client.js';

async function main(): Promise<void> {
  const env = requireServerEnv(loadEnv());
  const { db, close } = createDb(env.DATABASE_URL);
  const app = buildApp({ env, db });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
}

main().catch((err: unknown) => {
  if (err instanceof EnvError) {
    console.error(err.message);
  } else {
    console.error(err);
  }
  process.exit(1);
});
