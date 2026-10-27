import { buildApp } from './app.js';
import { EnvError, loadEnv, requireServerEnv } from './config/env.js';
import { createDb } from './db/client.js';
import { startRetentionJob } from './jobs/retention.js';
import { MemoryPositionStore, RedisPositionStore, type PositionStore } from './realtime/positions.js';

async function main(): Promise<void> {
  const env = requireServerEnv(loadEnv());
  const { db, close } = createDb(env.DATABASE_URL);
  const positions: PositionStore = env.REDIS_URL ? await RedisPositionStore.connect(env.REDIS_URL) : new MemoryPositionStore();
  const app = buildApp({ env, db, positions });
  if (!env.REDIS_URL) app.log.warn('REDIS_URL is not set: the latest van position is kept in memory (fine for development only)');
  const stopRetention = startRetentionJob(db, app.log);

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    stopRetention();
    await app.close();
    await positions.close();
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
