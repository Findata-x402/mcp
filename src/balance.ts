/**
 * The paying wallet's USDC balance, read from a Base node (eth_call
 * balanceOf on Circle's USDC contract) — only when findata_get_wallet_status is
 * called, never at startup or before a payment. The node sees the wallet
 * address and the caller's IP: FINDATA_BASE_RPC_URL lets the user pick it.
 */

import { createPublicClient, erc20Abi, http } from "viem";

import type { Config } from "./config.js";
import { USDC } from "./policy.js";

export type BalanceReader = (address: `0x${string}`) => Promise<bigint>;

export const BALANCE_TIMEOUT_MS = 5_000;

export function makeBalanceReader(cfg: Pick<Config, "network" | "rpcUrl">): BalanceReader {
  const client = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: BALANCE_TIMEOUT_MS, retryCount: 0 }) });
  const token = USDC[cfg.network] as `0x${string}`;
  return (address) => client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}
