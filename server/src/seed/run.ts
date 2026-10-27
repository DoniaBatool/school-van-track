import { and, eq, isNull, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import * as s from '../db/schema.js';
import { generateLoginCode, hashLoginCode, loginCodeMessage, whatsappLink } from './codes.js';
import { SeedError, type Plan } from './plan.js';

export interface SeedInput {
  school: { name: string; slug: string; trialEndsAt: Date };
  superAdmin: { name: string; phone: string };
  plan: Plan;
  pepper: string;
  codeTtlDays: number;
  /** Revoke every active code of the people in the plan and issue new ones. */
  reissue: boolean;
  now?: Date;
}

export interface IssuedCode {
  userId: string;
  name: string;
  role: 'parent' | 'driver';
  phone: string;
  code: string; // plain code: shown once, only returned here and never stored
  expiresAt: Date;
  whatsappUrl: string;
}

export interface SeedReport {
  schoolId: string;
  schoolCreated: boolean;
  superAdminCreated: boolean;
  created: { parents: number; drivers: number; vans: number; children: number };
  childrenMoved: number;
  codes: IssuedCode[];
  skippedCodes: { phone: string; reason: string }[];
  warnings: string[];
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Loads one school and its people. Safe to run again with the same file: existing rows are kept,
 * only missing ones are created. Runs in one transaction, so a problem leaves the database unchanged.
 * Connects as the database owner on purpose (bypasses Row Level Security): this is a super-admin tool.
 */
export async function runSeed(db: Db, input: SeedInput): Promise<SeedReport> {
  const now = input.now ?? new Date();
  return db.transaction(async (tx) => {
    const warnings: string[] = [];
    const report: SeedReport = {
      schoolId: '',
      schoolCreated: false,
      superAdminCreated: false,
      created: { parents: 0, drivers: 0, vans: 0, children: 0 },
      childrenMoved: 0,
      codes: [],
      skippedCodes: [],
      warnings,
    };

    // ----- school (+ feature flags, all off until Donia switches them on) -----
    let [school] = await tx.select().from(s.schools).where(eq(s.schools.slug, input.school.slug));
    if (!school) {
      [school] = await tx
        .insert(s.schools)
        .values({ name: input.school.name, slug: input.school.slug, trialEndsAt: input.school.trialEndsAt })
        .returning();
      await tx
        .insert(s.schoolFeatures)
        .values(s.schoolFeatureKey.enumValues.map((feature) => ({ schoolId: school!.id, feature, enabled: false })));
      report.schoolCreated = true;
    } else if (school.name !== input.school.name) {
      warnings.push(`School "${input.school.slug}" already exists under the name "${school.name}"; name and trial date were not changed`);
    }
    const schoolId = school!.id;
    report.schoolId = schoolId;

    // ----- super admin (no school, no login code: uses the admin tools, not the parent/driver app) -----
    const [existingAdmin] = await tx.select().from(s.users).where(eq(s.users.phone, input.superAdmin.phone));
    let superAdminId: string;
    if (existingAdmin) {
      if (existingAdmin.role !== 'super_admin') {
        throw new SeedError([`Phone ${input.superAdmin.phone} already belongs to a ${existingAdmin.role}, not a super_admin`]);
      }
      superAdminId = existingAdmin.id;
    } else {
      const [created] = await tx
        .insert(s.users)
        .values({ phone: input.superAdmin.phone, name: input.superAdmin.name, role: 'super_admin', schoolId: null })
        .returning();
      superAdminId = created!.id;
      report.superAdminCreated = true;
    }

    const ensureUser = async (name: string, phone: string, role: 'parent' | 'driver') => {
      const [u] = await tx.select().from(s.users).where(eq(s.users.phone, phone));
      if (!u) {
        const [created] = await tx.insert(s.users).values({ phone, name, role, schoolId }).returning();
        report.created[role === 'parent' ? 'parents' : 'drivers'] += 1;
        return { id: created!.id, created: true };
      }
      if (u.schoolId !== schoolId || u.role !== role) {
        throw new SeedError([`Phone ${phone} already exists as a ${u.role} in another school or role; it cannot be used as a ${role} here`]);
      }
      if (u.name !== name) warnings.push(`Phone ${phone} is already registered as "${u.name}"; the name "${name}" in the file was ignored`);
      return { id: u.id, created: false };
    };

    // ----- drivers and vans -----
    const driverIds = new Map<string, string>();
    for (const d of input.plan.drivers) driverIds.set(d.phone, (await ensureUser(d.name, d.phone, 'driver')).id);

    const vanIds = new Map<string, string>();
    for (const v of input.plan.vans) {
      const driverId = driverIds.get(v.driverPhone)!;
      const [existing] = await tx
        .select()
        .from(s.vans)
        .where(and(eq(s.vans.schoolId, schoolId), eq(s.vans.plateNumber, v.plate)));
      if (existing) {
        if (existing.driverId !== driverId) {
          throw new SeedError([`Van ${v.plate} already exists with a different driver; change the driver in the admin tool, not in the seed file`]);
        }
        vanIds.set(v.plate, existing.id);
        continue;
      }
      const [busy] = await tx
        .select({ plate: s.vans.plateNumber })
        .from(s.vans)
        .where(and(eq(s.vans.driverId, driverId), ne(s.vans.plateNumber, v.plate)));
      if (busy) throw new SeedError([`Driver ${v.driverPhone} already drives van ${busy.plate}; a driver can drive only one van`]);
      const [created] = await tx
        .insert(s.vans)
        .values({ schoolId, name: v.name, plateNumber: v.plate, driverId })
        .returning();
      vanIds.set(v.plate, created!.id);
      report.created.vans += 1;
    }

    // ----- parents and children -----
    const parentIds = new Map<string, string>();
    for (const p of input.plan.parents) parentIds.set(p.phone, (await ensureUser(p.name, p.phone, 'parent')).id);

    for (const c of input.plan.children) {
      const parentId = parentIds.get(c.parentPhone)!;
      const vanId = c.vanPlate ? vanIds.get(c.vanPlate)! : null;
      const [existing] = await tx
        .select()
        .from(s.children)
        .where(and(eq(s.children.schoolId, schoolId), eq(s.children.parentId, parentId), eq(s.children.name, c.name)));
      if (!existing) {
        await tx.insert(s.children).values({ schoolId, name: c.name, parentId, vanId });
        report.created.children += 1;
      } else if ((existing.vanId ?? null) !== vanId) {
        await tx.update(s.children).set({ vanId }).where(eq(s.children.id, existing.id));
        report.childrenMoved += 1;
      }
    }

    // ----- login codes -----
    const expiresAt = new Date(now.getTime() + input.codeTtlDays * 86_400_000);
    const people = [
      ...input.plan.drivers.map((p) => ({ ...p, role: 'driver' as const, id: driverIds.get(p.phone)! })),
      ...input.plan.parents.map((p) => ({ ...p, role: 'parent' as const, id: parentIds.get(p.phone)! })),
    ];
    for (const person of people) {
      const codes = await tx.select().from(s.loginCodes).where(eq(s.loginCodes.userId, person.id));
      const active = codes.filter((c) => c.usedAt === null && c.revokedAt === null);
      if (!input.reissue) {
        if (active.some((c) => c.expiresAt > now)) {
          report.skippedCodes.push({ phone: person.phone, reason: 'already has a valid code' });
          continue;
        }
        if (active.length === 0 && codes.some((c) => c.usedAt !== null)) {
          report.skippedCodes.push({ phone: person.phone, reason: 'already logged in once' });
          continue;
        }
      }
      if (active.length > 0) {
        await tx
          .update(s.loginCodes)
          .set({ revokedAt: now })
          .where(and(eq(s.loginCodes.userId, person.id), isNull(s.loginCodes.usedAt), isNull(s.loginCodes.revokedAt)));
      }
      const code = generateLoginCode();
      await tx.insert(s.loginCodes).values({
        schoolId,
        userId: person.id,
        codeHash: hashLoginCode(input.pepper, person.id, code),
        issuedBy: superAdminId,
        createdAt: now,
        expiresAt,
      });
      const message = loginCodeMessage({ name: person.name, schoolName: input.school.name, code, days: input.codeTtlDays });
      report.codes.push({
        userId: person.id,
        name: person.name,
        role: person.role,
        phone: person.phone,
        code,
        expiresAt,
        whatsappUrl: whatsappLink(person.phone, message),
      });
    }
    return report;
  });
}

export type { Tx as SeedTx };
