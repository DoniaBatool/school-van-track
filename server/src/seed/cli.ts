/**
 * Seed one school from a CSV file. Run from the server folder:
 *   pnpm seed --school "Meritorious School" --trial-ends 2026-12-31 --csv seed/meritorious.local.csv
 * Add --dry-run to only check the file. See README "Seed the pilot school".
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createDb } from '../db/client.js';
import { normalizePkPhone } from './phone.js';
import { SeedError, buildPlan } from './plan.js';
import { runSeed, type IssuedCode } from './run.js';
import { slugify } from './slug.js';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function codesCsv(codes: IssuedCode[]): string {
  const head = ['name', 'role', 'phone', 'code', 'expires_at', 'whatsapp_link'].join(',');
  const rows = codes.map((c) =>
    [c.name, c.role, c.phone, c.code, c.expiresAt.toISOString(), c.whatsappUrl].map(csvCell).join(','),
  );
  return `${[head, ...rows].join('\n')}\n`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      school: { type: 'string' },
      slug: { type: 'string' },
      csv: { type: 'string' },
      'trial-ends': { type: 'string' },
      'code-days': { type: 'string', default: '7' },
      reissue: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (!values.school) fail('Missing --school "School Name"');
  if (!values.csv) fail('Missing --csv path/to/file.csv');
  const slug = values.slug ?? slugify(values.school);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail(`Slug "${slug}" is not valid; pass --slug your-school-name`);
  const codeDays = Number(values['code-days']);
  if (!Number.isInteger(codeDays) || codeDays < 1 || codeDays > 30) fail('--code-days must be a whole number from 1 to 30');

  let plan;
  try {
    plan = buildPlan(readFileSync(values.csv, 'utf8'));
  } catch (e) {
    if (e instanceof SeedError) fail(`The CSV file has problems:\n - ${e.problems.join('\n - ')}`);
    throw e;
  }
  console.log(
    `CSV ok: ${plan.parents.length} parents, ${plan.children.length} children, ${plan.drivers.length} drivers, ${plan.vans.length} vans.`,
  );
  if (values['dry-run']) {
    console.log('Dry run: nothing was written to the database.');
    return;
  }

  const trial = values['trial-ends'];
  if (!trial || !/^\d{4}-\d{2}-\d{2}$/.test(trial)) fail('Missing --trial-ends YYYY-MM-DD (the last day of the free trial)');
  const trialEndsAt = new Date(`${trial}T23:59:59+05:00`);
  if (Number.isNaN(trialEndsAt.getTime())) fail(`--trial-ends "${trial}" is not a valid date`);

  const databaseUrl = process.env.DATABASE_URL ?? fail('DATABASE_URL is not set (see .env.example)');
  const pepper = process.env.LOGIN_CODE_PEPPER ?? fail('LOGIN_CODE_PEPPER is not set (see .env.example)');
  if (pepper.length < 32) fail('LOGIN_CODE_PEPPER must be at least 32 characters');
  const adminPhoneRaw = process.env.SEED_SUPER_ADMIN_PHONE ?? fail('SEED_SUPER_ADMIN_PHONE is not set (see .env.example)');
  const adminPhone = normalizePkPhone(adminPhoneRaw) ?? fail('SEED_SUPER_ADMIN_PHONE is not a Pakistani mobile number');
  const adminName = process.env.SEED_SUPER_ADMIN_NAME?.trim() || 'Super Admin';

  const { db, close } = createDb(databaseUrl, { max: 1 });
  try {
    const report = await runSeed(db, {
      school: { name: values.school, slug, trialEndsAt },
      superAdmin: { name: adminName, phone: adminPhone },
      plan,
      pepper,
      codeTtlDays: codeDays,
      reissue: values.reissue,
    });
    console.log(
      `School ${report.schoolCreated ? 'created' : 'already existed'} (${slug}). New: ${report.created.parents} parents, ${report.created.drivers} drivers, ${report.created.vans} vans, ${report.created.children} children. Children moved to another van: ${report.childrenMoved}.`,
    );
    for (const w of report.warnings) console.warn(`Warning: ${w}`);
    for (const k of report.skippedCodes) console.log(`No new code for ${k.phone}: ${k.reason}`);
    if (report.codes.length > 0) {
      mkdirSync('seed-output', { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
      const file = `seed-output/login-codes-${slug}-${stamp}.csv`;
      writeFileSync(file, codesCsv(report.codes), { mode: 0o600 });
      console.log(`${report.codes.length} login codes written to ${file}`);
      console.log('Plain codes exist only in that file (the database keeps hashes). Send them on WhatsApp, then delete the file.');
    } else {
      console.log('No login codes were issued.');
    }
  } catch (e) {
    if (e instanceof SeedError) fail(`Seed stopped, nothing was changed:\n - ${e.problems.join('\n - ')}`);
    throw e;
  } finally {
    await close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e: unknown) => {
    console.error('Seed failed:', e);
    process.exit(1);
  });
}
