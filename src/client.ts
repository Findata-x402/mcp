/**
 * Calling the findata API for a tool — and paying it when it answers 402.
 *
 * A free route answers directly. A paid route answers 402 with its payment
 * requirements; the server then checks them (policy.ts), applies the
 * anti-burst guard, reserves the amount in the session and daily budgets,
 * asks the user's approval (unless configured to pay automatically), signs an
 * EIP-3009 USDC authorization with the user's key, checks what was signed,
 * and repeats the request with the payment. The API settles it only when its
 * answer succeeds: an error (unknown company, bad argument) is never charged,
 * and the reservation is then released. The same call again within the hour
 * is served from the session cache, without paying twice.
 */

import { privateKeyToAccount } from "viem/accounts";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

import type { SessionCache, Outcome } from "./cache.js";
import { formatUsd, NETWORK_NAMES, type Config } from "./config.js";
import { offerLines } from "./offer.js";
import { BurstGuard, Budget, requirementProblems, signedProblems, type Requirement, type SignedPayload } from "./policy.js";
import { buildRequest, callName, type BuiltRequest, type ToolDef } from "./tools.js";
import { USER_AGENT } from "./version.js";

export type Payer = { address: string; http: x402HTTPClient };

/** What the user is asked to approve. */
export type PaymentPrompt = { tool: string; route: string; atomic: bigint; payTo: string; message: string };
export type Approver = (prompt: PaymentPrompt) => Promise<{ approved: true } | { approved: false; reason: string }>;

/** Pays within the caps without asking (FINDATA_PAYMENT_APPROVAL=auto). */
export const AUTO_APPROVE: Approver = async () => ({ approved: true });

export type CallContext = {
  cfg: Config;
  /** Random id of this server run, sent as x-findata-session (the API counts sessions with it). */
  sessionId: string;
  budget: Budget;
  cache: SessionCache;
  burst: BurstGuard;
  approve: Approver;
  payer?: Payer;
  fetch?: typeof fetch;
  /** Every tool of the server: a refused payment names the free ones the API suggests. Default: this tool only. */
  tools?: ToolDef[];
};

/** `data`: the API's answer parsed, on a success whose body is JSON (the tool's structuredContent). */
export type ToolResult = { text: string; isError: boolean; data?: unknown };

function parsed(text: string): { data?: unknown } {
  try {
    return { data: JSON.parse(text) };
  } catch {
    return {};
  }
}

const TIMEOUT_MS = 30_000;

/** The route of detail=brief, guarded against bursts. */
export const BRIEF_PATH = "/company/{id}/brief";

/** Reads 402s when this server has no wallet (to tell the exact price and address). */
const decoder = new x402HTTPClient(new x402Client());

/** The x402 client signing with the configured key, on the configured network only. */
export function makePayer(cfg: Config): Payer | undefined {
  if (!cfg.privateKey) return undefined;
  const account = privateKeyToAccount(cfg.privateKey);
  const core = new x402Client();
  registerExactEvmScheme(core, { signer: account, networks: [cfg.network] });
  return { address: account.address, http: new x402HTTPClient(core) };
}

/** Body of a response as text: compact JSON when it is JSON. */
async function bodyText(res: Response): Promise<string> {
  const raw = await res.text();
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch {
    return raw;
  }
}

const utcTime = (d: Date) => `${d.toISOString().slice(11, 19)} UTC`;

/** "session total $0.026 of $1; today $0.3 of $2 (UTC)" */
function budgetLine(budget: Budget): string {
  const today = budget.spentToday();
  return (
    `session total $${formatUsd(budget.spent)} of $${formatUsd(budget.sessionCapAtomic)}; ` +
    `today ${today === null ? "unknown (record unreadable)" : `$${formatUsd(today)}`} of $${formatUsd(budget.dailyCapAtomic)} (UTC)`
  );
}

/** Run one tool call against the API. Never throws: errors come back as isError results. */
export async function callTool(tool: ToolDef, args: Record<string, unknown> | undefined, ctx: CallContext): Promise<ToolResult> {
  let request: BuiltRequest;
  try {
    request = buildRequest(tool, args);
  } catch (err) {
    return { text: `Invalid arguments for ${tool.name}: ${(err as Error).message}`, isError: true };
  }
  const route = `${request.op.method} ${request.pathAndQuery}`;
  let outcome: Outcome;
  let shared: boolean;
  try {
    ({ outcome, shared } = await ctx.cache.run(`${route} ${request.body ?? ""}`, () =>
      fetchAndPay(tool, args ?? {}, request, route, ctx),
    ));
  } catch (err) {
    return { text: `findata MCP server error, nothing was charged: ${(err as Error).message}`, isError: true };
  }
  if (outcome.isError) return { text: outcome.text, isError: true };
  if (!outcome.paid) return { text: outcome.text, isError: false, ...parsed(outcome.text) };

  const { atomic, transaction, at } = outcome.paid;
  const what = shared
    ? `served from this session's cache, already paid $${formatUsd(atomic)} at ${utcTime(at)}: not charged again`
    : `paid $${formatUsd(atomic)} for this call${transaction ? ` (tx ${transaction})` : ""}`;
  return {
    text: `${outcome.text}\n\n[findata: ${outcome.route} — ${what}; ${budgetLine(ctx.budget)}]`,
    isError: false,
    ...parsed(outcome.text),
  };
}

async function fetchAndPay(
  tool: ToolDef,
  args: Record<string, unknown>,
  request: BuiltRequest,
  route: string,
  ctx: CallContext,
): Promise<Outcome> {
  const op = request.op;
  const fail = (text: string): Outcome => ({ text, isError: true, route });
  const doFetch = ctx.fetch ?? fetch;
  const url = `${ctx.cfg.apiUrl}${request.pathAndQuery}`;
  const baseHeaders: Record<string, string> = {
    accept: "application/json",
    "user-agent": USER_AGENT,
    "x-findata-session": ctx.sessionId,
  };
  if (request.body !== undefined) baseHeaders["content-type"] = "application/json";
  const send = (extra: Record<string, string> = {}) =>
    doFetch(url, {
      method: op.method,
      headers: { ...baseHeaders, ...extra },
      body: request.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  let first: Response;
  try {
    first = await send();
  } catch (err) {
    return fail(`findata API unreachable (${url}): ${(err as Error).message}`);
  }
  if (first.status !== 402) {
    const text = await bodyText(first);
    return first.ok ? { text, isError: false, route } : fail(`findata API error ${first.status} (nothing was charged): ${text}`);
  }

  // ── Paid route ─────────────────────────────────────────────────────────
  const http = ctx.payer?.http ?? decoder;
  let paymentRequired: ReturnType<typeof http.getPaymentRequiredResponse>;
  try {
    paymentRequired = http.getPaymentRequiredResponse((h) => first.headers.get(h));
  } catch (err) {
    return fail(`unreadable payment request from the API, nothing was paid: ${(err as Error).message}`);
  }
  const accepts = (paymentRequired.accepts ?? []) as unknown as Requirement[];

  // What the call would have returned, from the 402's body: said with every
  // refusal below, except a 402 failing this server's checks (a wrong address,
  // network or token: its offer is not one to follow).
  const trusted = accepts.some((a) => requirementProblems(a, { network: ctx.cfg.network, expectedPayTo: ctx.cfg.expectedPayTo }).length === 0);
  let offer: string[] = [];
  try {
    if (trusted) offer = offerLines(await first.text(), ctx.tools ?? [tool]);
  } catch {
    /* no body: the refusals say what they always said */
  }
  const refuse = (text: string) => fail(offer.length ? `${text}\n${offer.join("\n")}` : text);

  if (!ctx.payer) return refuse(noWalletText(tool, request, url, accepts, ctx.cfg));

  const reasons: string[] = [];
  const req = accepts.find((a) => {
    const problems = requirementProblems(a, ctx.cfg);
    reasons.push(...problems);
    return problems.length === 0;
  });
  // A trusted 402 is only refused here above the per-call cap: findata's offer, too dear for these settings.
  if (!req) return refuse(`Payment refused by this server's safety rules, nothing was signed: ${reasons.join("; ") || "no payment option"}`);
  const amount = BigInt(req.amount);

  // Anti-burst, then budgets, then the user: each refusal undoes what was taken before it.
  let releaseBurst = () => {};
  if (op.path === BRIEF_PATH) {
    const company = String(args.id).trim().toUpperCase();
    const admitted = ctx.burst.admit(company);
    if (!admitted.ok) {
      return refuse(
        `Payment refused, nothing was paid: ${callName(tool, op)} was already bought for ` +
          `${admitted.companies.length} companies in the last 10 minutes (${admitted.companies.join(", ")}; ` +
          `FINDATA_MAX_BRIEFS_PER_10_MIN=${ctx.burst.limit}). For many companies, one findata_screen_companies call (criteria, $0.02) ` +
          `or findata_compare_companies mode=compare (2 to 50 companies at once) costs far less than one brief per company ` +
          `($${formatUsd(amount)} each). The same company again is not refused.`,
      );
    }
    releaseBurst = admitted.release;
  }

  try {
    ctx.budget.reserve(amount);
  } catch (err) {
    releaseBurst();
    return refuse(`Payment refused, nothing was signed: ${(err as Error).message}`);
  }

  let settled = false;
  let sent = false;
  try {
    const today = ctx.budget.spentToday();
    const decision = await ctx.approve({
      tool: tool.name,
      route,
      atomic: amount,
      payTo: req.payTo,
      message:
        `Pay $${formatUsd(amount)} in USDC on ${NETWORK_NAMES[ctx.cfg.network]} to findata (${req.payTo}) ` +
        `for ${route} (${callName(tool, op)})? Spent so far: $${formatUsd(ctx.budget.spent)} of $${formatUsd(ctx.budget.sessionCapAtomic)} ` +
        `this session, ${today === null ? "unknown" : `$${formatUsd(today)}`} of $${formatUsd(ctx.budget.dailyCapAtomic)} today (UTC).`,
    });
    if (!decision.approved) return refuse(`Payment not approved, nothing was paid: ${decision.reason}`);

    const payload = await http.createPaymentPayload({ ...paymentRequired, accepts: [req as never] });
    const problems = signedProblems(payload as unknown as SignedPayload, req);
    if (problems.length) return fail(`Payment refused after signing, nothing was sent: ${problems.join("; ")}`);

    sent = true;
    const paid = await send(http.encodePaymentSignatureHeader(payload));
    let settlement: { success?: boolean; transaction?: string } | undefined;
    try {
      settlement = http.getPaymentSettleResponse((h) => paid.headers.get(h)) as typeof settlement;
    } catch {
      settlement = undefined;
    }
    const text = await bodyText(paid);
    if (!paid.ok) {
      // x402 settles nothing on an error answer: the reservation is released below.
      if (paid.status === 402) {
        // The reason is in the new 402's payment-required header (e.g. insufficient balance).
        let reason = text;
        try {
          reason = http.getPaymentRequiredResponse((h) => paid.headers.get(h)).error ?? text;
        } catch {
          /* keep the body */
        }
        return fail(`Payment rejected (nothing was charged): ${reason}`);
      }
      return fail(`findata API error ${paid.status} (nothing was charged): ${text}`);
    }
    // A success answer means the payment was settled (or is about to be): count it.
    settled = true;
    ctx.budget.commit(amount, tool.name, settlement?.transaction);
    return { text, isError: false, route, paid: { atomic: amount, transaction: settlement?.transaction, at: new Date() } };
  } catch (err) {
    if (sent) {
      // The signed payment left: it may have been settled. Count it, so the
      // budgets can only overestimate what was spent.
      settled = true;
      ctx.budget.commit(amount, tool.name);
      return {
        text: `No answer after sending the payment ($${formatUsd(amount)}; it may have been settled, and counts in the budgets): ${(err as Error).message}`,
        isError: true,
        route,
        paid: { atomic: amount, at: new Date() },
      };
    }
    return fail(`Payment failed, nothing was charged: ${(err as Error).message}`);
  } finally {
    if (!settled) {
      ctx.budget.release(amount);
      releaseBurst();
    }
  }
}

/**
 * A paid route and no wallet here: the exact request to make with another x402
 * wallet tool, its price and the address it must pay — or why not to pay it.
 */
function noWalletText(tool: ToolDef, request: BuiltRequest, url: string, accepts: Requirement[], cfg: Config): string {
  const why = cfg.noWallet ? "started with --no-wallet" : "no wallet: FINDATA_WALLET_PRIVATE_KEY is unset";
  const lines = [`${callName(tool, request.op)} is a paid call and this server does not pay (${why}). Nothing was paid.`];
  const checks = accepts.map((a) => ({ a, problems: requirementProblems(a, { network: cfg.network, expectedPayTo: cfg.expectedPayTo }) }));
  const ok = checks.find((c) => c.problems.length === 0)?.a;
  if (ok) {
    lines.push(
      "To get this data with an x402 wallet tool, make exactly this request:",
      `  ${request.op.method} ${url}`,
      ...(request.body !== undefined ? [`  content-type: application/json, body: ${request.body}`] : []),
      `It costs $${formatUsd(BigInt(ok.amount))} in USDC on ${NETWORK_NAMES[cfg.network]} (${cfg.network}), paid to ${ok.payTo}` +
        (cfg.expectedPayTo ? " (findata's address: do not pay a 402 naming any other)." : "."),
    );
  } else {
    lines.push(
      `Do NOT pay this 402: it fails this server's checks (${checks.flatMap((c) => c.problems).join("; ") || "no payment option"}).`,
    );
  }
  if (!cfg.noWallet) {
    lines.push(
      "Or set FINDATA_WALLET_PRIVATE_KEY in this MCP server's env (a dedicated wallet holding a few USDC on Base) for it to pay, within its caps.",
    );
  }
  lines.push("Free tools: findata_resolve_company, findata_get_catalog.");
  return lines.join("\n");
}
