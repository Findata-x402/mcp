/**
 * Configuration of the findata MCP server, from environment variables (the
 * `env` block of the MCP client's config) and the command line. Parsed once at
 * startup: anything malformed stops the server with a clear message — never
 * echoing the key. No tool argument can change any of it: the caps are out of
 * the model's reach.
 */

import { homedir } from "node:os";
import { join } from "node:path";

export const MAINNET = "eip155:8453";
export const TESTNET = "eip155:84532";
export type Network = typeof MAINNET | typeof TESTNET;
export const NETWORK_NAMES: Record<Network, string> = { [MAINNET]: "Base", [TESTNET]: "Base Sepolia" };

/** ask = each payment waits for the user's approval in the client; auto = pays within the caps without asking. */
export type Approval = "ask" | "auto";

/** Receiving address of the findata API on Base mainnet (its 402s must name it). */
export const FINDATA_MAINNET_PAYTO = "0xfc74B2F43bfF045E1C507d56729bD38Ab4106ade";
export const DEFAULT_API_URL = "https://api.findata-x402.com";
export const DEFAULT_MAX_USD_PER_CALL = "0.05";
export const DEFAULT_MAX_USD_PER_SESSION = "1.00";
export const DEFAULT_MAX_USD_PER_DAY = "2.00";
export const DEFAULT_MAX_BRIEFS_PER_10_MIN = 5;
/** Public Base nodes, for the wallet balance only. */
export const DEFAULT_RPC_URLS: Record<Network, string> = { [MAINNET]: "https://mainnet.base.org", [TESTNET]: "https://sepolia.base.org" };

export type Config = {
  apiUrl: string;
  network: Network;
  /** Payer key; absent = this server pays nothing (no key, or --no-wallet). */
  privateKey?: `0x${string}`;
  /** --no-wallet: payments left to another wallet tool, even when a key is set. */
  noWallet: boolean;
  approval: Approval;
  maxAtomicPerCall: bigint;
  maxAtomicPerSession: bigint;
  maxAtomicPerDay: bigint;
  /** Distinct companies detail=brief may be paid for within 10 minutes. */
  maxBriefsPer10Min: number;
  /** The only address a payment may go to (required on mainnet). */
  expectedPayTo?: string;
  /** Where the daily spending record is kept. */
  stateDir: string;
  /** Base node the wallet balance is read from (findata_get_wallet_status only). */
  rpcUrl: string;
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
 * FINDATA_WALLET_PRIVATE_KEY     payer key (0x + 64 hex). A DEDICATED wallet holding a few
 *                                USDC on Base: the server pays with it, within the caps below.
 *                                Without it, only the free tools work.
 * FINDATA_PAYMENT_APPROVAL       ask (default): each payment waits for the user's approval in the
 *                                MCP client, and is refused if the client cannot ask;
 *                                auto: pays within the caps without asking (autonomous agents).
 * FINDATA_MAX_USD_PER_CALL       cap per payment (default 0.05)
 * FINDATA_MAX_USD_PER_SESSION    cap on the total paid since the server started (default 1.00)
 * FINDATA_MAX_USD_PER_DAY        cap on the total paid per UTC day, across restarts and every
 *                                findata MCP server of this computer (default 2.00)
 * FINDATA_MAX_BRIEFS_PER_10_MIN  distinct companies detail=brief is paid for within
 *                                10 minutes (default 5); beyond, screening is suggested
 * FINDATA_API_URL                API base URL (default https://api.findata-x402.com)
 * FINDATA_NETWORK                eip155:8453 (Base, default) or eip155:84532 (Base Sepolia, tests)
 * FINDATA_EXPECTED_PAYTO         receiving address payments must go to (default on mainnet:
 *                                findata's; on testnet: not pinned unless set)
 * FINDATA_STATE_DIR              where the daily spending record is kept (default ~/.findata-x402-mcp)
 * FINDATA_BASE_RPC_URL           Base node for the wallet balance shown by findata_get_wallet_status
 *                                (default: the public node of the network, https://mainnet.base.org)
 *
 * Command line: --no-wallet = never pay, even with a key set: a paid tool answers with the exact
 * URL to pay with another x402 wallet tool.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env, argv: string[] = []): Config {
  const get = (k: string) => {
    const v = env[k]?.trim();
    return v ? v : undefined;
  };

  for (const arg of argv) {
    if (arg !== "--no-wallet") throw new Error(`unknown option ${arg} (the only option is --no-wallet)`);
  }
  const noWallet = argv.includes("--no-wallet");

  /** https only, plain http tolerated for localhost (tests): nobody on the network can redirect a payment. */
  const httpsUrl = (name: string, value: string) => {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`${name}=${value} is not a URL`);
    }
    if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
      throw new Error(`${name} must be https (got ${value})`);
    }
    return value;
  };
  const apiUrl = httpsUrl("FINDATA_API_URL", (get("FINDATA_API_URL") ?? DEFAULT_API_URL).replace(/\/+$/, ""));

  const network = (get("FINDATA_NETWORK") ?? MAINNET) as Network;
  if (network !== MAINNET && network !== TESTNET) {
    throw new Error(`FINDATA_NETWORK must be ${MAINNET} or ${TESTNET} (got ${network})`);
  }
  const rpcUrl = httpsUrl("FINDATA_BASE_RPC_URL", get("FINDATA_BASE_RPC_URL") ?? DEFAULT_RPC_URLS[network]);

  // With --no-wallet the key is not even read: this process never holds it.
  let privateKey: `0x${string}` | undefined;
  const rawKey = noWallet ? undefined : get("FINDATA_WALLET_PRIVATE_KEY");
  if (rawKey) {
    const k = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("FINDATA_WALLET_PRIVATE_KEY is not a 32-byte hex private key");
    privateKey = k as `0x${string}`;
  }

  const approval = (get("FINDATA_PAYMENT_APPROVAL") ?? "ask").toLowerCase();
  if (approval !== "ask" && approval !== "auto") {
    throw new Error(`FINDATA_PAYMENT_APPROVAL must be ask or auto (got ${approval})`);
  }

  const maxAtomicPerCall = parseUsd(get("FINDATA_MAX_USD_PER_CALL") ?? DEFAULT_MAX_USD_PER_CALL, "FINDATA_MAX_USD_PER_CALL");
  const maxAtomicPerSession = parseUsd(
    get("FINDATA_MAX_USD_PER_SESSION") ?? DEFAULT_MAX_USD_PER_SESSION,
    "FINDATA_MAX_USD_PER_SESSION",
  );
  const maxAtomicPerDay = parseUsd(get("FINDATA_MAX_USD_PER_DAY") ?? DEFAULT_MAX_USD_PER_DAY, "FINDATA_MAX_USD_PER_DAY");

  const rawBriefs = get("FINDATA_MAX_BRIEFS_PER_10_MIN") ?? String(DEFAULT_MAX_BRIEFS_PER_10_MIN);
  if (!/^[1-9]\d{0,3}$/.test(rawBriefs)) {
    throw new Error(`FINDATA_MAX_BRIEFS_PER_10_MIN=${rawBriefs} is not a whole number between 1 and 9999`);
  }

  const expectedPayTo = get("FINDATA_EXPECTED_PAYTO") ?? (network === MAINNET ? FINDATA_MAINNET_PAYTO : undefined);
  if (expectedPayTo && !/^0x[0-9a-fA-F]{40}$/.test(expectedPayTo)) {
    throw new Error(`FINDATA_EXPECTED_PAYTO=${expectedPayTo} is not an address`);
  }

  return {
    apiUrl,
    network,
    privateKey,
    noWallet,
    approval,
    maxAtomicPerCall,
    maxAtomicPerSession,
    maxAtomicPerDay,
    maxBriefsPer10Min: Number(rawBriefs),
    expectedPayTo,
    stateDir: get("FINDATA_STATE_DIR") ?? join(homedir(), ".findata-x402-mcp"),
    rpcUrl,
  };
}
