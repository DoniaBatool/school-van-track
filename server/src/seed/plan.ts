import { parseCsv } from './csv.js';
import { normalizePkPhone } from './phone.js';

/** One CSV row = one child. Parents with several children, and drivers with a van, repeat on each row. */
export const CSV_COLUMNS = [
  'parent_name',
  'parent_phone',
  'child_name',
  'van_name',
  'van_plate',
  'driver_name',
  'driver_phone',
] as const;

export interface PlanPerson {
  name: string;
  phone: string; // E.164
}
export interface PlanVan {
  name: string;
  plate: string;
  driverPhone: string;
}
export interface PlanChild {
  name: string;
  parentPhone: string;
  vanPlate: string | null;
}
export interface Plan {
  parents: PlanPerson[];
  drivers: PlanPerson[];
  vans: PlanVan[];
  children: PlanChild[];
}

export class SeedError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join('\n'));
    this.name = 'SeedError';
  }
}

const MAX_ROWS = 2000;

/** Validates the CSV text and turns it into a plan. Throws SeedError listing every problem with its line number. */
export function buildPlan(csvText: string): Plan {
  const records = parseCsv(csvText);
  const problems: string[] = [];
  if (records.length === 0) throw new SeedError(['The CSV file is empty']);

  const header = records[0]!.fields.map((h) => h.trim().toLowerCase());
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new SeedError([`Missing CSV column(s): ${missing.join(', ')}. Expected: ${CSV_COLUMNS.join(', ')}`]);
  }
  const rows = records.slice(1);
  if (rows.length > MAX_ROWS) throw new SeedError([`Too many rows (${rows.length}); the limit is ${MAX_ROWS}`]);

  const idx = Object.fromEntries(CSV_COLUMNS.map((c) => [c, header.indexOf(c)])) as Record<(typeof CSV_COLUMNS)[number], number>;
  const parents = new Map<string, PlanPerson>();
  const drivers = new Map<string, PlanPerson>();
  const vansByPlate = new Map<string, PlanVan>();
  const driverVan = new Map<string, string>(); // driver phone -> plate
  const children = new Map<string, PlanChild>();

  for (const rec of rows) {
    const at = `line ${rec.line}`;
    const get = (c: (typeof CSV_COLUMNS)[number]) => (rec.fields[idx[c]] ?? '').trim();
    const parentName = get('parent_name');
    const childName = get('child_name');
    const parentPhoneRaw = get('parent_phone');
    const parentPhone = normalizePkPhone(parentPhoneRaw);
    if (!parentName) problems.push(`${at}: parent_name is empty`);
    if (!childName) problems.push(`${at}: child_name is empty`);
    if (!parentPhone) problems.push(`${at}: parent_phone "${parentPhoneRaw}" is not a Pakistani mobile number (use 03XXXXXXXXX)`);

    const vanName = get('van_name');
    const plate = get('van_plate').toUpperCase();
    const driverName = get('driver_name');
    const driverPhoneRaw = get('driver_phone');
    const vanFields = [vanName, plate, driverName, driverPhoneRaw];
    const anyVan = vanFields.some((v) => v !== '');
    const allVan = vanFields.every((v) => v !== '');
    let driverPhone: string | null = null;
    if (anyVan && !allVan) {
      problems.push(`${at}: van_name, van_plate, driver_name and driver_phone must all be filled, or all empty (child without a van)`);
    } else if (allVan) {
      driverPhone = normalizePkPhone(driverPhoneRaw);
      if (!driverPhone) problems.push(`${at}: driver_phone "${driverPhoneRaw}" is not a Pakistani mobile number (use 03XXXXXXXXX)`);
    }

    if (parentPhone && parentName) {
      const known = parents.get(parentPhone);
      if (known && known.name !== parentName) {
        problems.push(`${at}: phone ${parentPhone} is used for two different parents ("${known.name}" and "${parentName}")`);
      }
      if (!known) parents.set(parentPhone, { name: parentName, phone: parentPhone });
    }

    if (allVan && driverPhone) {
      const knownDriver = drivers.get(driverPhone);
      if (knownDriver && knownDriver.name !== driverName) {
        problems.push(`${at}: phone ${driverPhone} is used for two different drivers ("${knownDriver.name}" and "${driverName}")`);
      }
      if (!knownDriver) drivers.set(driverPhone, { name: driverName, phone: driverPhone });

      const knownVan = vansByPlate.get(plate);
      if (knownVan && knownVan.driverPhone !== driverPhone) {
        problems.push(`${at}: van ${plate} has two different drivers in the file`);
      }
      if (knownVan && knownVan.name !== vanName) {
        problems.push(`${at}: van ${plate} has two different names ("${knownVan.name}" and "${vanName}")`);
      }
      if (!knownVan) vansByPlate.set(plate, { name: vanName, plate, driverPhone });

      const otherPlate = driverVan.get(driverPhone);
      if (otherPlate && otherPlate !== plate) {
        problems.push(`${at}: driver ${driverPhone} is on two vans (${otherPlate} and ${plate}); a driver can drive only one van`);
      }
      driverVan.set(driverPhone, plate);
    }

    if (parentPhone && childName) {
      const key = `${parentPhone}|${childName.toLowerCase()}`;
      const known = children.get(key);
      const vanPlate = allVan ? plate : null;
      if (known) {
        problems.push(`${at}: child "${childName}" of ${parentPhone} appears twice`);
      } else {
        children.set(key, { name: childName, parentPhone, vanPlate });
      }
    }
  }

  // The same number must not play two roles.
  for (const phone of drivers.keys()) {
    if (parents.has(phone)) problems.push(`Phone ${phone} is listed both as a parent and as a driver`);
  }

  if (problems.length > 0) throw new SeedError(problems);
  return {
    parents: [...parents.values()],
    drivers: [...drivers.values()],
    vans: [...vansByPlate.values()],
    children: [...children.values()],
  };
}
