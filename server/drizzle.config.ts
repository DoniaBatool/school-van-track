import { defineConfig } from 'drizzle-kit';

// Used by `pnpm db:generate` (creates SQL migration files from src/db/schema.ts).
// Migrations are applied with `pnpm db:migrate` (src/db/migrate.ts), not by drizzle-kit.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
