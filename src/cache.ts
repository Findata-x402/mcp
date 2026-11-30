/**
 * Session cache: the same call (same route, same arguments) is paid once.
 *
 * A model calls a tool again when it loses track of what it already has;
 * without this, the user would pay twice for the same data. A paid answer is
 * kept for an hour (the data is refreshed daily, the SEC events hourly), and
 * an identical call made while the first one is still running waits for it
 * instead of paying in parallel. Errors and free answers are not kept.
 */

export const CACHE_TTL_MS = 60 * 60_000;

export type Outcome = {
  text: string;
  isError: boolean;
  /** `GET /company/AAPL/brief` — shown to the user, who can audit it. */
  route: string;
  /** Set when this call paid. */
  paid?: { atomic: bigint; transaction?: string; at: Date };
};

export class SessionCache {
  private readonly entries = new Map<string, { at: number; outcome: Promise<Outcome> }>();

  constructor(
    readonly ttlMs: number = CACHE_TTL_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * The outcome of `produce` for this key, or the one already obtained.
   *
   * @returns shared = the outcome was produced by an earlier (or a concurrent) call.
   */
  async run(key: string, produce: () => Promise<Outcome>): Promise<{ outcome: Outcome; shared: boolean }> {
    const t = this.now();
    for (const [k, e] of this.entries) if (t - e.at >= this.ttlMs) this.entries.delete(k);

    const existing = this.entries.get(key);
    if (existing) return { outcome: await existing.outcome, shared: true };

    const outcome = produce();
    const entry = { at: t, outcome };
    this.entries.set(key, entry);
    let result: Outcome;
    try {
      result = await outcome;
    } catch (err) {
      this.entries.delete(key);
      throw err;
    }
    if (!result.paid || result.isError) this.entries.delete(key);
    return { outcome: result, shared: false };
  }

  get size(): number {
    return this.entries.size;
  }
}
