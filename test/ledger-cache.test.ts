/**
 * The daily spending record on disk (src/ledger.ts) and the session cache
 * (src/cache.ts).
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SessionCache, type Outcome } from "../src/cache.js";
import { FileLedger } from "../src/ledger.js";

describe("FileLedger", () => {
  let dir: string;
  let file: string;
  let now: Date;
  const clock = () => now;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "findata-ledger-"));
    file = join(dir, "state", "spending.json"); // the directory is created on the first payment
    now = new Date("2026-11-30T10:00:00Z");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("no record yet: nothing paid today", () => {
    expect(new FileLedger(file, "eip155:8453", clock).spentToday()).toBe(0n);
  });

  it("kept across instances (restarts), per network, private to the user", () => {
    new FileLedger(file, "eip155:8453", clock).add(25_000n);
    new FileLedger(file, "eip155:8453", clock).add(1_000n);
    new FileLedger(file, "eip155:84532", clock).add(7n);
    expect(new FileLedger(file, "eip155:8453", clock).spentToday()).toBe(26_000n);
    expect(new FileLedger(file, "eip155:84532", clock).spentToday()).toBe(7n);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      "eip155:8453": { day: "2026-11-30", atomic: "26000" },
      "eip155:84532": { day: "2026-11-30", atomic: "7" },
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "state")).mode & 0o777).toBe(0o700);
  });

  it("a new UTC day starts from zero", () => {
    const ledger = new FileLedger(file, "eip155:8453", clock);
    ledger.add(25_000n);
    now = new Date("2026-11-30T23:59:59Z");
    expect(ledger.spentToday()).toBe(25_000n);
    now = new Date("2026-12-01T00:00:00Z");
    expect(ledger.spentToday()).toBe(0n);
    ledger.add(1_000n);
    expect(ledger.spentToday()).toBe(1_000n);
  });

  it("a record that exists but cannot be read is refused, not read as zero", () => {
    mkdirSync(file, { recursive: true }); // a directory in its place: EISDIR
    expect(() => new FileLedger(file, "eip155:8453", clock).spentToday()).toThrow(/cannot read the daily spending record/);
  });

  it.each([["not json"], ['{"eip155:8453":{"day":"2026-11-30","atomic":"-5"}}'], ["[]"], ['{"eip155:8453":null}']])(
    "a corrupt record (%s) is refused, not read as zero",
    (content) => {
      const ledger = new FileLedger(file, "eip155:8453", clock);
      ledger.add(1n); // creates the directory
      writeFileSync(file, content);
      expect(() => ledger.spentToday()).toThrow(/is corrupt: payments are refused until it is fixed or deleted/);
      expect(() => ledger.add(1n)).toThrow(/is corrupt/);
    },
  );
});

describe("SessionCache", () => {
  const paid = (text: string): Outcome => ({ text, isError: false, route: "GET /x", paid: { atomic: 1n, at: new Date() } });

  it("a paid answer is kept for the TTL, then produced again", async () => {
    let now = 0;
    const cache = new SessionCache(1_000, () => now);
    let produced = 0;
    const produce = async () => paid(`answer ${++produced}`);
    expect(await cache.run("k", produce)).toMatchObject({ outcome: { text: "answer 1" }, shared: false });
    now = 999;
    expect(await cache.run("k", produce)).toMatchObject({ outcome: { text: "answer 1" }, shared: true });
    now = 1_000;
    expect(await cache.run("k", produce)).toMatchObject({ outcome: { text: "answer 2" }, shared: false });
  });

  it("free answers and errors are not kept", async () => {
    const cache = new SessionCache();
    await cache.run("free", async () => ({ text: "{}", isError: false, route: "GET /coverage" }));
    await cache.run("error", async () => ({ ...paid("may have been settled"), isError: true }));
    expect(cache.size).toBe(0);
  });

  it("a call made while the same one runs waits for it", async () => {
    const cache = new SessionCache();
    let finish: (o: Outcome) => void = () => {};
    let produced = 0;
    const produce = () => {
      produced++;
      return new Promise<Outcome>((resolve) => (finish = resolve));
    };
    const first = cache.run("k", produce);
    const second = cache.run("k", produce);
    finish(paid("once"));
    expect(await first).toMatchObject({ shared: false, outcome: { text: "once" } });
    expect(await second).toMatchObject({ shared: true, outcome: { text: "once" } });
    expect(produced).toBe(1);
  });
});
