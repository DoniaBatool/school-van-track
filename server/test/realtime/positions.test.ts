import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryPositionStore, POSITION_TTL_SECONDS, RedisPositionStore, type PositionStore } from '../../src/realtime/positions.js';
import type { StoredPosition } from '../../src/trips/events.js';

const pos = (secs: number, lat = 24.8): StoredPosition => ({
  tripId: 'trip-1',
  lat,
  lng: 67.0,
  accuracyM: 5,
  speedMps: null,
  headingDeg: 90,
  recordedAt: new Date(Date.UTC(2026, 10, 1, 8, 0, secs)).toISOString(),
});

function contract(name: string, make: () => Promise<{ store: PositionStore; van: string }>) {
  describe(name, () => {
    it('stores and returns the latest position, and null for an unknown van', async () => {
      const { store, van } = await make();
      expect(await store.get(van)).toBeNull();
      expect(await store.setIfNewer(van, pos(10))).toBe(true);
      expect(await store.get(van)).toEqual(pos(10));
    });
    it('keeps the newest by device time, even if an older point arrives later', async () => {
      const { store, van } = await make();
      await store.setIfNewer(van, pos(30, 3));
      expect(await store.setIfNewer(van, pos(20, 2))).toBe(false);
      expect(await store.setIfNewer(van, pos(30, 9))).toBe(false); // same time: first one stays
      expect((await store.get(van))!.lat).toBe(3);
      expect(await store.setIfNewer(van, pos(40, 4))).toBe(true);
      expect((await store.get(van))!.lat).toBe(4);
    });
    it('clear removes it, and vans are independent', async () => {
      const { store, van } = await make();
      const other = randomUUID();
      await store.setIfNewer(van, pos(10));
      await store.setIfNewer(other, pos(10, 7));
      await store.clear(van);
      expect(await store.get(van)).toBeNull();
      expect((await store.get(other))!.lat).toBe(7);
      await store.clear(other);
    });
    it('a new trip starts clean: after clear an older timestamp is accepted again', async () => {
      const { store, van } = await make();
      await store.setIfNewer(van, pos(50));
      await store.clear(van);
      expect(await store.setIfNewer(van, pos(5))).toBe(true);
    });
  });
}

contract('MemoryPositionStore', async () => ({ store: new MemoryPositionStore(), van: randomUUID() }));

describe('MemoryPositionStore expiry', () => {
  it('forgets a position after the TTL (driver phone died without ending the trip)', async () => {
    let now = 1_000_000;
    const store = new MemoryPositionStore(() => now);
    await store.setIfNewer('v', pos(1));
    now += (POSITION_TTL_SECONDS - 1) * 1000;
    expect(await store.get('v')).not.toBeNull();
    now += 2000;
    expect(await store.get('v')).toBeNull();
  });
});

const redisUrl = process.env.TEST_REDIS_URL;
describe.skipIf(!redisUrl)('RedisPositionStore (real Redis)', () => {
  let store: RedisPositionStore;
  beforeAll(async () => {
    store = await RedisPositionStore.connect(redisUrl!, `vt-test-${randomUUID()}:`);
  });
  afterAll(async () => {
    await store.close();
  });
  contract('contract', async () => ({ store, van: randomUUID() }));
  it('does not leak the internal timestamp field', async () => {
    const van = randomUUID();
    await store.setIfNewer(van, pos(1));
    expect(Object.keys((await store.get(van))!).sort()).toEqual(['accuracyM', 'headingDeg', 'lat', 'lng', 'recordedAt', 'speedMps', 'tripId']);
  });
});
