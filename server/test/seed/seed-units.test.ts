import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateLoginCode,
  hashLoginCode,
  isWellFormedLoginCode,
  loginCodeMessage,
  normalizeLoginCode,
  verifyLoginCode,
  whatsappLink,
} from '../../src/seed/codes.js';
import { parseCsv } from '../../src/seed/csv.js';
import { normalizePkPhone } from '../../src/seed/phone.js';
import { SeedError, buildPlan } from '../../src/seed/plan.js';
import { slugify } from '../../src/seed/slug.js';

const PEPPER = 'p'.repeat(40);
const HEAD = 'parent_name,parent_phone,child_name,van_name,van_plate,driver_name,driver_phone\n';

const problemsOf = (csv: string): string[] => {
  try {
    buildPlan(csv);
  } catch (e) {
    if (e instanceof SeedError) return e.problems;
    throw e;
  }
  return [];
};

describe('normalizePkPhone', () => {
  it.each([
    ['03180736608', '+923180736608'],
    ['0318-0736608', '+923180736608'],
    ['+92 318 0736608', '+923180736608'],
    ['923180736608', '+923180736608'],
    ['00923180736608', '+923180736608'],
  ])('accepts %s', (input, expected) => {
    expect(normalizePkPhone(input)).toBe(expected);
  });

  it.each(['', '3180736608', '0318073660', '031807366088', '04212345678', '+14155550100', 'abc', '+92318073660a'])(
    'rejects %s',
    (input) => {
      expect(normalizePkPhone(input)).toBeNull();
    },
  );
});

describe('parseCsv', () => {
  it('handles quotes, commas inside quotes, escaped quotes, CRLF, BOM and blank lines', () => {
    const text = '﻿a,b,c\r\n1,"x, y","say ""hi"""\r\n\r\n2,,3\r\n';
    expect(parseCsv(text).map((r) => r.fields)).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x, y', 'say "hi"'],
      ['2', '', '3'],
    ]);
  });

  it('keeps line numbers (a quoted line break counts as a line)', () => {
    const recs = parseCsv('h\n"a\nb"\nz');
    expect(recs.map((r) => r.line)).toEqual([1, 2, 4]);
  });

  it('works without a final newline and rejects an unterminated quote', () => {
    expect(parseCsv('a,b\n1,2').at(-1)!.fields).toEqual(['1', '2']);
    expect(() => parseCsv('a,"b')).toThrow(/unterminated/);
  });
});

describe('login codes', () => {
  it('generates 8 symbols from a safe alphabet, formatted XXXX-XXXX', () => {
    for (let i = 0; i < 200; i += 1) {
      const c = generateLoginCode();
      expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(isWellFormedLoginCode(c)).toBe(true);
    }
  });

  it('does not repeat in a realistic batch', () => {
    const set = new Set(Array.from({ length: 5000 }, generateLoginCode));
    expect(set.size).toBe(5000);
  });

  it('normalizes what a parent types', () => {
    expect(normalizeLoginCode(' k7qm-2xpd ')).toBe('K7QM2XPD');
    expect(isWellFormedLoginCode('K7QM 2XPD')).toBe(true);
    expect(isWellFormedLoginCode('K7QM-2XP0')).toBe(false); // 0 is not in the alphabet
    expect(isWellFormedLoginCode('K7QM-2XP')).toBe(false);
  });

  it('hash: stable, 64 hex chars, never contains the code, differs per user and per pepper', () => {
    const h = hashLoginCode(PEPPER, 'user-1', 'K7QM-2XPD');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(hashLoginCode(PEPPER, 'user-1', 'k7qm 2xpd'));
    expect(h).not.toContain('K7QM');
    expect(h).not.toBe(hashLoginCode(PEPPER, 'user-2', 'K7QM-2XPD'));
    expect(h).not.toBe(hashLoginCode('q'.repeat(40), 'user-1', 'K7QM-2XPD'));
  });

  it('refuses a short pepper', () => {
    expect(() => hashLoginCode('short', 'u', 'K7QM-2XPD')).toThrow(/at least 32/);
  });

  it('verifies the right code only', () => {
    const h = hashLoginCode(PEPPER, 'user-1', 'K7QM-2XPD');
    expect(verifyLoginCode(PEPPER, 'user-1', 'K7QM-2XPD', h)).toBe(true);
    expect(verifyLoginCode(PEPPER, 'user-1', 'K7QM-2XPE', h)).toBe(false);
    expect(verifyLoginCode(PEPPER, 'user-2', 'K7QM-2XPD', h)).toBe(false);
    expect(verifyLoginCode(PEPPER, 'user-1', 'K7QM-2XPD', 'zz')).toBe(false);
  });

  it('builds a WhatsApp link with the message encoded and the + removed from the number', () => {
    const msg = loginCodeMessage({ name: 'Ali', schoolName: 'Meritorious School', code: 'K7QM-2XPD', days: 7 });
    const url = whatsappLink('+923180736608', msg);
    expect(url.startsWith('https://wa.me/923180736608?text=')).toBe(true);
    expect(decodeURIComponent(url.split('?text=')[1]!)).toBe(msg);
    expect(msg).toContain('K7QM-2XPD');
    expect(msg).toContain('Meritorious School');
  });
});

describe('slugify', () => {
  it('makes a valid slug', () => {
    expect(slugify('Meritorious School')).toBe('meritorious-school');
    expect(slugify('  City  Grammar -- School! ')).toBe('city-grammar-school');
    expect(slugify('Café École')).toBe('cafe-ecole');
  });
});

describe('buildPlan (CSV validation)', () => {
  it('reads the shipped example file', () => {
    const csv = readFileSync(join(import.meta.dirname, '..', '..', 'seed', 'example.csv'), 'utf8');
    const plan = buildPlan(csv);
    expect(plan.parents).toHaveLength(3);
    expect(plan.children).toHaveLength(4);
    expect(plan.drivers).toHaveLength(1);
    expect(plan.vans).toHaveLength(1);
    expect(plan.children.find((c) => c.name === 'Sample Child D')!.vanPlate).toBeNull();
    expect(plan.parents.map((p) => p.phone)).toContain('+923000000003');
  });

  it('a parent with two children is one parent; plates are upper-cased', () => {
    const plan = buildPlan(
      `${HEAD}Pa,03001111111,K1,Van,abc-1,Dr,03002222222\nPa,03001111111,K2,Van,ABC-1,Dr,03002222222\n`,
    );
    expect(plan.parents).toHaveLength(1);
    expect(plan.children).toHaveLength(2);
    expect(plan.vans).toEqual([{ name: 'Van', plate: 'ABC-1', driverPhone: '+923002222222' }]);
  });

  it('accepts columns in any order and extra columns', () => {
    const csv =
      'notes,driver_phone,driver_name,van_plate,van_name,child_name,parent_phone,parent_name\nx,03002222222,Dr,V-1,Van,Kid,03001111111,Pa\n';
    expect(buildPlan(csv).children).toHaveLength(1);
  });

  it('reports a missing column and an empty file', () => {
    expect(problemsOf('parent_name,child_name\nA,B\n')[0]).toMatch(/Missing CSV column/);
    expect(problemsOf('')[0]).toMatch(/empty/);
  });

  it('reports bad phones with the line number', () => {
    const p = problemsOf(`${HEAD}Pa,12345,Kid,,,,\n`);
    expect(p.join('\n')).toMatch(/line 2: parent_phone "12345"/);
  });

  it('van columns must be all filled or all empty', () => {
    expect(problemsOf(`${HEAD}Pa,03001111111,Kid,Van,ABC-1,,\n`).join()).toMatch(/all be filled, or all empty/);
  });

  it('catches conflicts: same phone two names, van with two drivers, driver on two vans, phone as parent and driver, duplicate child', () => {
    expect(problemsOf(`${HEAD}Pa,03001111111,K1,,,,\nPb,03001111111,K2,,,,\n`).join()).toMatch(/two different parents/);
    expect(
      problemsOf(`${HEAD}Pa,03001111111,K1,V,ABC-1,D1,03002222222\nPb,03003333333,K2,V,ABC-1,D2,03004444444\n`).join(),
    ).toMatch(/two different drivers/);
    expect(
      problemsOf(`${HEAD}Pa,03001111111,K1,V1,ABC-1,D1,03002222222\nPb,03003333333,K2,V2,ABC-2,D1,03002222222\n`).join(),
    ).toMatch(/drive only one van/);
    expect(problemsOf(`${HEAD}Pa,03001111111,K1,V,ABC-1,D1,03001111111\n`).join()).toMatch(/both as a parent and as a driver/);
    expect(problemsOf(`${HEAD}Pa,03001111111,K1,,,,\nPa,03001111111,k1,,,,\n`).join()).toMatch(/appears twice/);
  });

  it('lists every problem, not just the first', () => {
    const p = problemsOf(`${HEAD},bad,,,,,\n`);
    expect(p.length).toBeGreaterThanOrEqual(3);
  });
});
