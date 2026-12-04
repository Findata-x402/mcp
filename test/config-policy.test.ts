import { describe, expect, it } from "vitest";

import { homedir } from "node:os";
import { join } from "node:path";

import { FINDATA_MAINNET_PAYTO, formatUsd, loadConfig, parseUsd } from "../src/config.js";
import { MemoryLedger } from "../src/ledger.js";
import { Budget, BURST_WINDOW_MS, BurstGuard, requirementProblems, signedProblems, USDC, type Requirement } from "../src/policy.js";

const KEY = `0x${"1".repeat(64)}`;

describe("loadConfig", () => {
  it("defaults: findata on Base mainnet, its payTo pinned, approval asked, $0.05/call, $1/session, $2/day, 5 briefs, no wallet", () => {
    const c = loadConfig({});
    expect(c).toEqual({
      apiUrl: "https://api.findata-x402.com",
      network: "eip155:8453",
      privateKey: undefined,
      noWallet: false,
      approval: "ask",
      expectedPayTo: FINDATA_MAINNET_PAYTO,
      maxAtomicPerCall: 50_000n,
      maxAtomicPerSession: 1_000_000n,
      maxAtomicPerDay: 2_000_000n,
      maxBriefsPer10Min: 5,
      stateDir: join(homedir(), ".findata-x402-mcp"),
      rpcUrl: "https://mainnet.base.org",
    });
    expect(loadConfig({ FINDATA_NETWORK: "eip155:84532" }).rpcUrl).toBe("https://sepolia.base.org");
  });

  it("reads the approval mode, the daily cap, the brief limit, the state directory", () => {
    const c = loadConfig({
      FINDATA_PAYMENT_APPROVAL: "AUTO",
      FINDATA_MAX_USD_PER_DAY: "0.5",
      FINDATA_MAX_BRIEFS_PER_10_MIN: "12",
      FINDATA_STATE_DIR: "/var/lib/findata",
    });
    expect(c).toMatchObject({ approval: "auto", maxAtomicPerDay: 500_000n, maxBriefsPer10Min: 12, stateDir: "/var/lib/findata" });
  });

  it("--no-wallet: the key is not read, not even checked", () => {
    const c = loadConfig({ FINDATA_WALLET_PRIVATE_KEY: "not a key" }, ["--no-wallet"]);
    expect(c).toMatchObject({ noWallet: true, privateKey: undefined });
  });

  it("reads the caps, a key with or without 0x, a testnet without a pinned payTo", () => {
    const c = loadConfig({
      FINDATA_WALLET_PRIVATE_KEY: KEY.slice(2),
      FINDATA_MAX_USD_PER_CALL: "$0.01",
      FINDATA_MAX_USD_PER_SESSION: "2",
      FINDATA_NETWORK: "eip155:84532",
    });
    expect(c).toMatchObject({ privateKey: KEY, maxAtomicPerCall: 10_000n, maxAtomicPerSession: 2_000_000n, network: "eip155:84532" });
    expect(c.expectedPayTo).toBeUndefined();
  });

  it.each([
    [{ FINDATA_WALLET_PRIVATE_KEY: "0x1234" }, /not a 32-byte hex private key/],
    [{ FINDATA_API_URL: "http://api.example.com" }, /must be https/],
    [{ FINDATA_NETWORK: "eip155:1" }, /FINDATA_NETWORK must be/],
    [{ FINDATA_MAX_USD_PER_CALL: "five cents" }, /not a USD amount/],
    [{ FINDATA_EXPECTED_PAYTO: "0xnope" }, /not an address/],
    [{ FINDATA_PAYMENT_APPROVAL: "yes" }, /must be ask or auto/],
    [{ FINDATA_BASE_RPC_URL: "http://rpc.example.com" }, /FINDATA_BASE_RPC_URL must be https/],
    [{ FINDATA_MAX_USD_PER_DAY: "lots" }, /FINDATA_MAX_USD_PER_DAY=lots is not a USD amount/],
    [{ FINDATA_MAX_BRIEFS_PER_10_MIN: "0" }, /not a whole number between 1 and 9999/],
    [{ FINDATA_MAX_BRIEFS_PER_10_MIN: "2.5" }, /not a whole number/],
  ])("refuses %o", (env, message) => {
    expect(() => loadConfig(env)).toThrow(message);
  });

  it("never echoes the key", () => {
    expect(() => loadConfig({ FINDATA_WALLET_PRIVATE_KEY: "s3cr3t-key" })).toThrow(expect.objectContaining({ message: expect.not.stringContaining("s3cr3t") }));
  });

  it("refuses an unknown command-line option", () => {
    expect(() => loadConfig({}, ["--yolo"])).toThrow(/unknown option --yolo/);
  });

  it("allows a local http API (tests)", () => {
    expect(loadConfig({ FINDATA_API_URL: "http://127.0.0.1:4021/" }).apiUrl).toBe("http://127.0.0.1:4021");
  });
});

describe("USD amounts", () => {
  it("parse and format in atomic USDC (6 decimals)", () => {
    expect(parseUsd("0.05", "x")).toBe(50_000n);
    expect(parseUsd("1", "x")).toBe(1_000_000n);
    expect(parseUsd("0.000001", "x")).toBe(1n);
    expect(() => parseUsd("0.0000001", "x")).toThrow();
    expect(formatUsd(25_000n)).toBe("0.025");
    expect(formatUsd(1_000_000n)).toBe("1");
  });
});

describe("requirementProblems", () => {
  const cfg = { network: "eip155:8453" as const, maxAtomicPerCall: 50_000n, expectedPayTo: FINDATA_MAINNET_PAYTO };
  const ok: Requirement = { scheme: "exact", network: "eip155:8453", asset: USDC["eip155:8453"], amount: "1000", payTo: FINDATA_MAINNET_PAYTO };

  it("accepts findata's requirement, whatever the address case", () => {
    expect(requirementProblems(ok, cfg)).toEqual([]);
    expect(requirementProblems({ ...ok, payTo: ok.payTo.toLowerCase() }, cfg)).toEqual([]);
  });

  it("without a per-call cap (payment left to another wallet): only what identifies the payment is checked", () => {
    const { maxAtomicPerCall: _, ...noCap } = cfg;
    expect(requirementProblems({ ...ok, amount: "99000000" }, noCap)).toEqual([]);
    expect(requirementProblems({ ...ok, payTo: "0x000000000000000000000000000000000000dEaD" }, noCap)).toHaveLength(1);
  });

  it.each([
    [{ scheme: "upto" }, /scheme upto/],
    [{ network: "eip155:84532" }, /network eip155:84532/],
    [{ asset: "0x1111111111111111111111111111111111111111" }, /not USDC/],
    [{ amount: "50001" }, /above the per-call cap \$0.05/],
    [{ amount: "0" }, /not positive/],
    [{ amount: "1.5" }, /not an integer/],
    [{ payTo: "0x000000000000000000000000000000000000dEaD" }, /not the expected/],
  ])("refuses %o", (over, message) => {
    expect(requirementProblems({ ...ok, ...over }, cfg).join("; ")).toMatch(message);
  });
});

describe("signedProblems", () => {
  const req: Requirement = { scheme: "exact", network: "eip155:8453", asset: USDC["eip155:8453"], amount: "1000", payTo: FINDATA_MAINNET_PAYTO };
  it("accepts an authorization matching the requirement", () => {
    expect(signedProblems({ accepted: req, payload: { authorization: { to: req.payTo, value: "1000" } } }, req)).toEqual([]);
  });
  it("refuses another recipient, another value, or no authorization", () => {
    expect(signedProblems({ accepted: req, payload: { authorization: { to: "0xdead", value: "1000" } } }, req)).toHaveLength(1);
    expect(signedProblems({ accepted: req, payload: { authorization: { to: req.payTo, value: "2000" } } }, req)).toHaveLength(1);
    expect(signedProblems({ accepted: req }, req)[0]).toMatch(/not an EIP-3009 authorization/);
  });
});

describe("Budget", () => {
  it("session: reserves, commits, releases; refuses what would cross the cap", () => {
    const b = new Budget(30_000n, 1_000_000n, new MemoryLedger());
    b.reserve(25_000n);
    expect(() => b.reserve(10_000n)).toThrow(/session budget reached/);
    b.commit(25_000n, "findata_get_company_report", "0x1");
    b.reserve(5_000n);
    b.release(5_000n);
    expect(b.spent).toBe(25_000n);
    expect(() => b.reserve(5_000n)).not.toThrow();
    expect(() => b.reserve(1n)).toThrow();
  });

  it("day: shared by the sessions of the day (one ledger), reservations included", () => {
    const ledger = new MemoryLedger();
    const morning = new Budget(1_000_000n, 40_000n, ledger);
    morning.reserve(25_000n);
    morning.commit(25_000n, "findata_get_company_report");
    const afternoon = new Budget(1_000_000n, 40_000n, ledger); // a restart: new session, same day
    expect(afternoon.spentToday()).toBe(25_000n);
    afternoon.reserve(10_000n);
    expect(() => afternoon.reserve(10_000n)).toThrow(/daily budget reached: \$0\.025 spent today \(UTC\) of \$0\.04/);
  });

  it("a ledger that cannot be written: the payment counts, the next ones are refused", () => {
    const b = new Budget(1_000_000n, 1_000_000n, {
      where: "/ro/x.json",
      spentToday: () => 0n,
      add: () => {
        throw new Error("EACCES");
      },
    });
    b.reserve(1_000n);
    expect(() => b.commit(1_000n, "findata_get_company_report")).not.toThrow();
    expect(b.spent).toBe(1_000n);
    expect(() => b.reserve(1_000n)).toThrow(/could not be recorded in \/ro\/x\.json \(EACCES\)/);
  });
});

describe("BurstGuard", () => {
  it("N distinct companies per window; the same one again passes; the window slides", () => {
    let now = 0;
    const g = new BurstGuard(2, BURST_WINDOW_MS, () => now);
    expect(g.admit("AAPL").ok).toBe(true);
    now += 60_000;
    expect(g.admit("MSFT").ok).toBe(true);
    expect(g.admit("GOOG")).toEqual({ ok: false, companies: ["AAPL", "MSFT"] });
    expect(g.admit("AAPL").ok).toBe(true);
    now = BURST_WINDOW_MS; // AAPL's first purchase leaves the window, its second one stays
    expect(g.admit("GOOG").ok).toBe(false);
    now = BURST_WINDOW_MS + 60_000; // MSFT leaves too
    expect(g.admit("GOOG").ok).toBe(true);
  });

  it("release frees the place (payment not made)", () => {
    const g = new BurstGuard(1);
    const first = g.admit("AAPL");
    if (!first.ok) throw new Error("unreachable");
    expect(g.admit("MSFT").ok).toBe(false);
    first.release();
    expect(g.admit("MSFT").ok).toBe(true);
  });
});
