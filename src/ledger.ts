/**
 * What was paid today (UTC), kept on disk so the daily cap survives restarts:
 * MCP clients restart their servers often, and the session cap starts again
 * from zero each time.
 *
 * One small JSON file per computer, shared by every findata MCP server on it
 * (Claude Desktop and Cursor at the same time count against the same day):
 *   { "eip155:8453": { "day": "2026-11-30", "atomic": "25000" } }
 * It is re-read before each payment, so what another process paid counts.
 * Two processes paying in the same instant can still go over the cap, by at
 * most one call each (the per-call cap bounds it).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface DailyLedger {
  /** Paid today (UTC) on this network. @throws Error when the record cannot be read. */
  spentToday(): bigint;
  /** Add a payment to today. @throws Error when the record cannot be written. */
  add(atomic: bigint): void;
  /** Where the record lives, for messages. */
  readonly where: string;
}

type Entry = { day: string; atomic: string };

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export class FileLedger implements DailyLedger {
  constructor(
    readonly where: string,
    private readonly network: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private read(): Record<string, Entry> {
    let raw: string;
    try {
      raw = readFileSync(this.where, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(`cannot read the daily spending record ${this.where}: ${(err as Error).message}`);
    }
    const bad = () =>
      new Error(`the daily spending record ${this.where} is corrupt: payments are refused until it is fixed or deleted`);
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw bad();
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw bad();
    for (const e of Object.values(data as Record<string, unknown>)) {
      const entry = e as Partial<Entry> | null;
      if (!entry || typeof entry.day !== "string" || typeof entry.atomic !== "string" || !/^\d+$/.test(entry.atomic)) throw bad();
    }
    return data as Record<string, Entry>;
  }

  spentToday(): bigint {
    const entry = this.read()[this.network];
    return entry && entry.day === utcDay(this.now()) ? BigInt(entry.atomic) : 0n;
  }

  add(atomic: bigint): void {
    const all = this.read();
    const day = utcDay(this.now());
    const entry = all[this.network];
    const before = entry && entry.day === day ? BigInt(entry.atomic) : 0n;
    all[this.network] = { day, atomic: (before + atomic).toString() };
    mkdirSync(dirname(this.where), { recursive: true, mode: 0o700 });
    const tmp = `${this.where}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(all)}\n`, { mode: 0o600 });
    renameSync(tmp, this.where); // atomic: a reader sees the old or the new record, never half of one
  }
}

/** In memory only (tests). */
export class MemoryLedger implements DailyLedger {
  readonly where = "memory";
  constructor(private atomic = 0n) {}
  spentToday(): bigint {
    return this.atomic;
  }
  add(atomic: bigint): void {
    this.atomic += atomic;
  }
}
