import { describe, expect, it } from "vitest";

import { FINDATA_MAINNET_PAYTO, formatUsd, loadConfig, parseUsd } from "../src/config.js";
import { Budget, requirementProblems, signedProblems, USDC, type Requirement } from "../src/policy.js";

const KEY = `0x${"1".repeat(64)}`;

describe("loadConfig", () => {
  it("defaults: findata on Base mainnet, its payTo pinned, $0.05/call, $1/session, no wallet", () => {
    const c = loadConfig({});
    expect(c).toMatchObject({
      apiUrl: "https://api.findata-x4012.com",
      network: "eip155:8453",
      expectedPayTo: FINDATA_MAINNET_PAYTO,
      maxAtomicPerCall: 50_000n,
      maxAtomicPerSession: 1_000_000n,
    });
    expect(c.privateKey).toBeUndefined();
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
  ])("refuses %o", (env, message) => {
    expect(() => loadConfig(env)).toThrow(message);
  });

  it("never echoes the key", () => {
    expect(() => loadConfig({ FINDATA_WALLET_PRIVATE_KEY: "s3cr3t-key" })).toThrow(expect.objectContaining({ message: expect.not.stringContaining("s3cr3t") }));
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
  it("reserves, commits, releases; refuses what would cross the cap", () => {
    const b = new Budget(30_000n);
    b.reserve(25_000n);
    expect(() => b.reserve(10_000n)).toThrow(/session budget reached/);
    b.commit(25_000n, "get_company_brief", "0x1");
    b.reserve(5_000n);
    b.release(5_000n);
    expect(b.spent).toBe(25_000n);
    expect(() => b.reserve(5_000n)).not.toThrow();
    expect(() => b.reserve(1n)).toThrow();
  });
});
