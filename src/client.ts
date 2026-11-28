/**
 * Calling the findata API for a tool — and paying it when it answers 402.
 *
 * A free route answers directly. A paid route answers 402 with its payment
 * requirements; the server then checks them (policy.ts), reserves the amount
 * in the session budget, signs an EIP-3009 USDC authorization with the user's
 * key, checks what was signed, and repeats the request with the payment. The
 * API settles it only when its answer succeeds: an error (unknown company,
 * bad argument) is never charged, and the reservation is then released.
 */

import { privateKeyToAccount } from "viem/accounts";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

import { formatUsd, type Config } from "./config.js";
import { Budget, requirementProblems, signedProblems, type Requirement, type SignedPayload } from "./policy.js";
import { buildRequest, type ToolDef } from "./tools.js";

export type Payer = { address: string; http: x402HTTPClient };

export type CallContext = {
  cfg: Config;
  budget: Budget;
  payer?: Payer;
  fetch?: typeof fetch;
};

export type ToolResult = { text: string; isError: boolean };

const TIMEOUT_MS = 30_000;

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

/** Run one tool call against the API. Never throws: errors come back as isError results. */
export async function callTool(tool: ToolDef, args: Record<string, unknown> | undefined, ctx: CallContext): Promise<ToolResult> {
  const doFetch = ctx.fetch ?? fetch;
  let request: ReturnType<typeof buildRequest>;
  try {
    request = buildRequest(tool, args);
  } catch (err) {
    return { text: `Invalid arguments for ${tool.name}: ${(err as Error).message}`, isError: true };
  }
  const url = `${ctx.cfg.apiUrl}${request.pathAndQuery}`;
  const baseHeaders: Record<string, string> = { accept: "application/json" };
  if (request.body !== undefined) baseHeaders["content-type"] = "application/json";
  const send = (extra: Record<string, string> = {}) =>
    doFetch(url, {
      method: tool.method,
      headers: { ...baseHeaders, ...extra },
      body: request.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  let first: Response;
  try {
    first = await send();
  } catch (err) {
    return { text: `findata API unreachable (${url}): ${(err as Error).message}`, isError: true };
  }
  if (first.status !== 402) {
    const text = await bodyText(first);
    return first.ok ? { text, isError: false } : { text: `findata API error ${first.status} (nothing was charged): ${text}`, isError: true };
  }

  // ── Paid route ─────────────────────────────────────────────────────────
  if (!ctx.payer) {
    return {
      text:
        `${tool.name} is a paid call (${tool.price ?? "see description"}, USDC on Base via x402) and this server has no wallet. ` +
        "Set FINDATA_WALLET_PRIVATE_KEY in the MCP server's env (a dedicated wallet holding a few USDC on Base). " +
        "Free tools: get_coverage, preview_company.",
      isError: true,
    };
  }
  const { http } = ctx.payer;
  let paymentRequired: ReturnType<typeof http.getPaymentRequiredResponse>;
  try {
    paymentRequired = http.getPaymentRequiredResponse((h) => first.headers.get(h));
  } catch (err) {
    return { text: `unreadable payment request from the API: ${(err as Error).message}`, isError: true };
  }
  const accepts = (paymentRequired.accepts ?? []) as unknown as Requirement[];
  const reasons: string[] = [];
  const req = accepts.find((a) => {
    const problems = requirementProblems(a, ctx.cfg);
    reasons.push(...problems);
    return problems.length === 0;
  });
  if (!req) {
    return { text: `Payment refused by this server's safety rules, nothing was signed: ${reasons.join("; ") || "no payment option"}`, isError: true };
  }

  const amount = BigInt(req.amount);
  try {
    ctx.budget.reserve(amount);
  } catch (err) {
    return { text: `Payment refused, nothing was signed: ${(err as Error).message}`, isError: true };
  }

  let settled = false;
  let sent = false;
  try {
    const payload = await http.createPaymentPayload({ ...paymentRequired, accepts: [req as never] });
    const problems = signedProblems(payload as unknown as SignedPayload, req);
    if (problems.length) {
      return { text: `Payment refused after signing, nothing was sent: ${problems.join("; ")}`, isError: true };
    }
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
        return { text: `Payment rejected (nothing was charged): ${reason}`, isError: true };
      }
      return { text: `findata API error ${paid.status} (nothing was charged): ${text}`, isError: true };
    }
    // A success answer means the payment was settled (or is about to be): count it.
    settled = true;
    ctx.budget.commit(amount, tool.name, settlement?.transaction);
    const tx = settlement?.transaction ? `, tx ${settlement.transaction}` : "";
    return {
      text:
        `${text}\n\n[findata: paid $${formatUsd(amount)} for this call${tx}; ` +
        `session total $${formatUsd(ctx.budget.spent)} of $${formatUsd(ctx.budget.capAtomic)}]`,
      isError: false,
    };
  } catch (err) {
    if (sent) {
      // The signed payment left: it may have been settled. Count it, so the
      // session budget can only overestimate what was spent.
      settled = true;
      ctx.budget.commit(amount, tool.name);
      return {
        text: `No answer after sending the payment ($${formatUsd(amount)}; it may have been settled, and counts in the session budget): ${(err as Error).message}`,
        isError: true,
      };
    }
    return { text: `Payment failed, nothing was charged: ${(err as Error).message}`, isError: true };
  } finally {
    if (!settled) ctx.budget.release(amount);
  }
}
