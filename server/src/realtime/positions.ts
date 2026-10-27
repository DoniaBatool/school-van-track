import { createClient, type RedisClientType } from 'redis';
import type { StoredPosition } from '../trips/events.js';

/** If a driver's phone dies without ending the trip, the "latest position" disappears by itself after this long. */
export const POSITION_TTL_SECONDS = 15 * 60;

/** Latest known position per van (DECISIONS D-025). The database keeps the full history. */
export interface PositionStore {
  /** Saves the position unless a newer one (by device time) is already stored. Returns true when saved. */
  setIfNewer(vanId: string, position: StoredPosition): Promise<boolean>;
  get(vanId: string): Promise<StoredPosition | null>;
  clear(vanId: string): Promise<void>;
  close(): Promise<void>;
}

export class MemoryPositionStore implements PositionStore {
  private readonly map = new Map<string, { position: StoredPosition; expiresAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  async setIfNewer(vanId: string, position: StoredPosition): Promise<boolean> {
    const cur = await this.get(vanId);
    if (cur && Date.parse(cur.recordedAt) >= Date.parse(position.recordedAt)) return false;
    this.map.set(vanId, { position, expiresAt: this.now() + POSITION_TTL_SECONDS * 1000 });
    return true;
  }
  async get(vanId: string): Promise<StoredPosition | null> {
    const e = this.map.get(vanId);
    if (!e) return null;
    if (e.expiresAt <= this.now()) {
      this.map.delete(vanId);
      return null;
    }
    return e.position;
  }
  async clear(vanId: string): Promise<void> {
    this.map.delete(vanId);
  }
  async close(): Promise<void> {}
}

// Atomic "set only if newer": two uploads racing cannot make an older point win.
const SET_IF_NEWER = `
local cur = redis.call('GET', KEYS[1])
if cur then
  local t = cjson.decode(cur)
  if tonumber(t.ms) >= tonumber(ARGV[2]) then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
return 1`;

export class RedisPositionStore implements PositionStore {
  private constructor(
    private readonly client: RedisClientType,
    private readonly prefix: string,
  ) {}

  static async connect(url: string, prefix = 'vt:'): Promise<RedisPositionStore> {
    const client: RedisClientType = createClient({ url, socket: { reconnectStrategy: (n) => Math.min(n * 200, 3000) } });
    client.on('error', () => {
      // Connection problems are reported by the failing calls below; this keeps the process from crashing on a socket error.
    });
    await client.connect();
    return new RedisPositionStore(client, prefix);
  }

  private key(vanId: string): string {
    return `${this.prefix}van:${vanId}:pos`;
  }

  async setIfNewer(vanId: string, position: StoredPosition): Promise<boolean> {
    const ms = Date.parse(position.recordedAt);
    const value = JSON.stringify({ ...position, ms });
    const r = await this.client.eval(SET_IF_NEWER, {
      keys: [this.key(vanId)],
      arguments: [value, String(ms), String(POSITION_TTL_SECONDS)],
    });
    return Number(r) === 1;
  }

  async get(vanId: string): Promise<StoredPosition | null> {
    const raw = await this.client.get(this.key(vanId));
    if (!raw) return null;
    const { ms: _ms, ...position } = JSON.parse(String(raw)) as StoredPosition & { ms: number };
    return position;
  }

  async clear(vanId: string): Promise<void> {
    await this.client.del(this.key(vanId));
  }

  async close(): Promise<void> {
    await this.client.quit();
  }
}
