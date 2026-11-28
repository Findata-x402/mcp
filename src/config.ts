/**
 * Configuration of the findata MCP server, from environment variables (the
 * `env` block of the MCP client's config). Parsed once at startup: anything
 * malformed stops the server with a clear message — never echoing the key.
 */

export const MAINNET = "eip155:8453";
export const TESTNET = "eip155:84532";
export type Network = typeof MAINNET | typeof TESTNET;

/** Receiving address of the findata API on Base mainnet (its 402s must name it). */
export const FINDATA_MAINNET_PAYTO = "0xfc74B2F43bfF045E1C507d56729bD38Ab4106ade";
export const DEFAULT_API_URL = "https://api.findata-x4012.com";
export const DEFAULT_MAX_USD_PER_CALL = "0.05";
export const DEFAULT_MAX_USD_PER_SESSION = "1.00";

export type Config = {
  apiUrl: string;
  network: Network;
  /** Payer key; absent = free tools only. */
  privateKey?: `0x${string}`;
  maxAtomicPerCall: bigint;
  maxAtomicPerSession: bigint;
  /** The only address a payment may go to (required on mainnet). */
  expectedPayTo?: string;
};

const USDC_DECIMALS = 6;

/** "0.05" → 50000 atomic units of USDC (6 decimals). */
export function parseUsd(value: string, name: string): bigint {
  const v = value.trim().replace(/^\$/, "");
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(v);
  if (!m) throw new Error(`${name}=${value} is not a USD amount (e.g. 0.05)`);
  return BigInt(m[1]) * 10n ** BigInt(USDC_DECIMALS) + BigInt((m[2] ?? "").padEnd(USDC_DECIMALS, "0"));
}

/** 50000 → "0.05" */
export function formatUsd(atomic: bigint): string {
  const whole = atomic / 10n ** BigInt(USDC_DECIMALS);
  const frac = (atomic % 10n ** BigInt(USDC_DECIMALS)).toString().padStart(USDC_DECIMALS, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Read the configuration.
 *
 * FINDATA_API_URL              API base URL (default https://api.findata-x4012.com)
 * FINDATA_WALLET_PRIVATE_KEY   payer key (0x + 64 hex). A DEDICATED wallet holding a few
 *                              USDC on Base: the server pays with it, within the caps below.
 *                              Without it, only the free tools work.
 * FINDATA_MAX_USD_PER_CALL     cap per payment (default 0.05)
 * FINDATA_MAX_USD_PER_SESSION  cap on the total paid since the server started (default 1.00)
 * FINDATA_NETWORK              eip155:8453 (Base, default) or eip155:84532 (Base Sepolia, tests)
 * FINDATA_EXPECTED_PAYTO       receiving address payments must go to (default on mainnet:
 *                              findata's; on testnet: not pinned unless set)
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const get = (k: string) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };

  const apiUrl = (get("FINDATA_API_URL") ?? DEFAULT_API_URL).replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    throw new Error(`FINDATA_API_URL=${apiUrl} is not a URL`);
  }
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error(`FINDATA_API_URL must be https (got ${apiUrl})`);
  }

  const network = (get("FINDATA_NETWORK") ?? MAINNET) as Network;
  if (network !== MAINNET && network !== TESTNET) {
    throw new Error(`FINDATA_NETWORK must be ${MAINNET} or ${TESTNET} (got ${network})`);
  }

  let privateKey: `0x${string}` | undefined;
  const rawKey = get("FINDATA_WALLET_PRIVATE_KEY");
  if (rawKey) {
    const k = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("FINDATA_WALLET_PRIVATE_KEY is not a 32-byte hex private key");
    privateKey = k as `0x${string}`;
  }

  const maxAtomicPerCall = parseUsd(get("FINDATA_MAX_USD_PER_CALL") ?? DEFAULT_MAX_USD_PER_CALL, "FINDATA_MAX_USD_PER_CALL");
  const maxAtomicPerSession = parseUsd(
    get("FINDATA_MAX_USD_PER_SESSION") ?? DEFAULT_MAX_USD_PER_SESSION,
    "FINDATA_MAX_USD_PER_SESSION",
  );

  const expectedPayTo = get("FINDATA_EXPECTED_PAYTO") ?? (network === MAINNET ? FINDATA_MAINNET_PAYTO : undefined);
  if (expectedPayTo && !/^0x[0-9a-fA-F]{40}$/.test(expectedPayTo)) {
    throw new Error(`FINDATA_EXPECTED_PAYTO=${expectedPayTo} is not an address`);
  }

  return { apiUrl, network, privateKey, maxAtomicPerCall, maxAtomicPerSession, expectedPayTo };
}
