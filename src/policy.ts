/**
 * Payment safety rules — unit-tested, applied outside anything the model controls.
 *
 * Every payment is checked BEFORE it is signed:
 *   - scheme `exact`, on the configured network;
 *   - the token is Circle's USDC on that network (never an arbitrary contract);
 *   - the receiving address is the expected one (findata's, on mainnet);
 *   - the amount is under the per-call cap, and the session and day totals under
 *     their caps (a reservation, released if the payment does not go through);
 *   - detail=brief is not bought for too many companies in a burst.
 * Then what was actually SIGNED is checked again (EIP-3009 authorization).
 */

import { formatUsd, type Config, type Network } from "./config.js";
import type { DailyLedger } from "./ledger.js";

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

/**
 * Why a payment requirement may not be paid ([] = it may).
 *
 * @param cfg - maxAtomicPerCall undefined = no per-call cap check (the payment is left to another wallet).
 */
export function requirementProblems(
  req: Requirement,
  cfg: Pick<Config, "network" | "expectedPayTo"> & { maxAtomicPerCall?: bigint },
): string[] {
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
  if (cfg.maxAtomicPerCall !== undefined && amount > cfg.maxAtomicPerCall) {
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
 * Spending budget: the total paid since the server started (session) and
 * during the current UTC day (kept on disk, see ledger.ts). A payment reserves
 * its amount before it is signed; the reservation is released when the payment
 * does not go through (refused, declined, not settled).
 */
export class Budget {
  private spentAtomic = 0n;
  private reservedAtomic = 0n;
  /** Set when a payment could not be recorded on disk: further payments are refused. */
  private ledgerFailure: string | undefined;
  readonly payments: Array<{ tool: string; atomic: bigint; transaction?: string; at: string }> = [];

  constructor(
    readonly sessionCapAtomic: bigint,
    readonly dailyCapAtomic: bigint,
    private readonly ledger: DailyLedger,
  ) {}

  get spent(): bigint {
    return this.spentAtomic;
  }

  /** Paid today (UTC) by every findata server of this computer; null when the record cannot be read. */
  spentToday(): bigint | null {
    try {
      return this.ledger.spentToday();
    } catch {
      return null;
    }
  }

  /** @throws Error when the amount would take the session or the day over its cap. */
  reserve(atomic: bigint): void {
    if (this.ledgerFailure) throw new Error(this.ledgerFailure);
    if (this.spentAtomic + this.reservedAtomic + atomic > this.sessionCapAtomic) {
      throw new Error(
        `session budget reached: $${formatUsd(this.spentAtomic)} spent of $${formatUsd(this.sessionCapAtomic)} ` +
          `(FINDATA_MAX_USD_PER_SESSION); this call costs $${formatUsd(atomic)}. Restart the server for a new session.`,
      );
    }
    const today = this.ledger.spentToday(); // throws on an unreadable record: no payment then
    if (today + this.reservedAtomic + atomic > this.dailyCapAtomic) {
      throw new Error(
        `daily budget reached: $${formatUsd(today)} spent today (UTC) of $${formatUsd(this.dailyCapAtomic)} ` +
          `(FINDATA_MAX_USD_PER_DAY, all findata MCP servers of this computer); this call costs $${formatUsd(atomic)}.`,
      );
    }
    this.reservedAtomic += atomic;
  }

  release(atomic: bigint): void {
    this.reservedAtomic -= atomic;
  }

  /** Count a payment. Never throws: it is called once the money has left. */
  commit(atomic: bigint, tool: string, transaction?: string): void {
    this.reservedAtomic -= atomic;
    this.spentAtomic += atomic;
    this.payments.push({ tool, atomic, transaction, at: new Date().toISOString() });
    try {
      this.ledger.add(atomic);
    } catch (err) {
      this.ledgerFailure =
        `today's spending could not be recorded in ${this.ledger.where} (${(err as Error).message}): ` +
        "payments are refused until the server is restarted with a writable FINDATA_STATE_DIR";
    }
  }
}

export const BURST_WINDOW_MS = 10 * 60_000;

/**
 * Anti-burst guard for findata_get_company_report detail=brief: a model looping over companies
 * would pay N × $0.025 where one screen costs $0.02. Beyond the limit of
 * distinct companies within the window, the next new company is refused (the
 * same company again is not a burst). Admission is a reservation, released if
 * the payment does not go through, so parallel calls cannot slip past it.
 */
export class BurstGuard {
  private entries: Array<{ company: string; at: number }> = [];

  constructor(
    readonly limit: number,
    readonly windowMs: number = BURST_WINDOW_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  admit(company: string): { ok: true; release: () => void } | { ok: false; companies: string[] } {
    const t = this.now();
    this.entries = this.entries.filter((e) => t - e.at < this.windowMs);
    const companies = [...new Set(this.entries.map((e) => e.company))];
    if (!companies.includes(company) && companies.length >= this.limit) return { ok: false, companies };
    const entry = { company, at: t };
    this.entries.push(entry);
    return {
      ok: true,
      release: () => {
        this.entries = this.entries.filter((e) => e !== entry);
      },
    };
  }
}
