/**
 * Small in-memory limiter for login attempts per phone number.
 * It also covers numbers that do not exist, so the API does not reveal which numbers are registered.
 * Single server instance only (fine for the pilot); move to Redis if we ever run several instances.
 */
export class AttemptLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000,
  ) {}

  /** Records an attempt and returns false when the key is over its limit. */
  hit(key: string, now: Date): boolean {
    const t = now.getTime();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) this.prune(t);
    return true;
  }

  private prune(t: number): void {
    for (const [k, v] of this.hits) {
      if (v.every((x) => t - x >= this.windowMs)) this.hits.delete(k);
    }
  }
}
