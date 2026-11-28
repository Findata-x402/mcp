/**
 * Payment safety rules — pure functions, unit-tested.
 *
 * The server pays from the user's wallet without asking each time, so every
 * payment is checked BEFORE it is signed:
 *   - scheme `exact`, on the configured network;
 *   - the token is Circle's USDC on that network (never an arbitrary contract);
 *   - the amount is under the per-call cap, and the session total under the
 *     session cap (a reservation, released if the payment does not go through);
 *   - the receiving address is the expected one (findata's, on mainnet).
 * Then what was actually SIGNED is checked again (EIP-3009 authorization).
 */

import { formatUsd, type Config, type Network } from "./config.js";

/** Circle USDC (EIP-3009) per network — same values as @x402/evm. */
export const USDC: Record<Network, string> = {
  "eip155:8453": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "eip155:84532": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
};

export type Requirement = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
};

const same = (a: string | undefined, b: string | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** Why a payment requirement may not be paid ([] = it may). */
export function requirementProblems(req: Requirement, cfg: Pick<Config, "network" | "maxAtomicPerCall" | "expectedPayTo">): string[] {
  const problems: string[] = [];
  if (req.scheme !== "exact") problems.push(`scheme ${req.scheme} (only exact is paid)`);
  if (req.network !== cfg.network) problems.push(`network ${req.network} (configured: ${cfg.network})`);
  if (!same(req.asset, USDC[cfg.network])) problems.push(`asset ${req.asset} is not USDC on ${cfg.network}`);
  let amount: bigint;
  try {
    amount = BigInt(req.amount);
  } catch {
    problems.push(`amount ${req.amount} is not an integer`);
    return problems;
  }
  if (amount <= 0n) problems.push("amount is not positive");
  if (amount > cfg.maxAtomicPerCall) {
    problems.push(`price $${formatUsd(amount)} is above the per-call cap $${formatUsd(cfg.maxAtomicPerCall)} (FINDATA_MAX_USD_PER_CALL)`);
  }
  if (cfg.expectedPayTo && !same(req.payTo, cfg.expectedPayTo)) {
    problems.push(`payTo ${req.payTo} is not the expected ${cfg.expectedPayTo} (FINDATA_EXPECTED_PAYTO)`);
  }
  return problems;
}

/** What the signed payload commits to (EIP-3009 `transferWithAuthorization`). */
export type SignedPayload = {
  accepted: Requirement;
  payload?: { authorization?: { to?: string; value?: string } };
};

/** Why a signed payload must not be sent ([] = it may). */
export function signedProblems(signed: SignedPayload, req: Requirement): string[] {
  const problems: string[] = [];
  if (!same(signed.accepted.payTo, req.payTo) || signed.accepted.amount !== req.amount || !same(signed.accepted.asset, req.asset)) {
    problems.push("the signed requirement differs from the checked one");
  }
  const auth = signed.payload?.authorization;
  if (!auth) {
    problems.push("the signed payload is not an EIP-3009 authorization: cannot check what would be paid");
  } else {
    if (!same(auth.to, req.payTo)) problems.push(`signed recipient ${auth.to} differs from payTo ${req.payTo}`);
    if (auth.value !== req.amount) problems.push(`signed value ${auth.value} differs from amount ${req.amount}`);
  }
  return problems;
}

/**
 * Session budget: the total the server may pay since it started. A payment
 * reserves its amount before it is signed; the reservation is released when
 * the payment does not go through (refused, not settled).
 */
export class Budget {
  private spentAtomic = 0n;
  private reservedAtomic = 0n;
  readonly payments: Array<{ tool: string; atomic: bigint; transaction?: string; at: string }> = [];

  constructor(readonly capAtomic: bigint) {}

  get spent(): bigint {
    return this.spentAtomic;
  }

  /** @throws Error when the amount would take the session over its cap. */
  reserve(atomic: bigint): void {
    if (this.spentAtomic + this.reservedAtomic + atomic > this.capAtomic) {
      throw new Error(
        `session budget reached: $${formatUsd(this.spentAtomic)} spent of $${formatUsd(this.capAtomic)} ` +
          `(FINDATA_MAX_USD_PER_SESSION); this call costs $${formatUsd(atomic)}. Restart the server for a new session.`,
      );
    }
    this.reservedAtomic += atomic;
  }

  release(atomic: bigint): void {
    this.reservedAtomic -= atomic;
  }

  commit(atomic: bigint, tool: string, transaction?: string): void {
    this.reservedAtomic -= atomic;
    this.spentAtomic += atomic;
    this.payments.push({ tool, atomic, transaction, at: new Date().toISOString() });
  }
}
