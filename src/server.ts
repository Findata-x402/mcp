/**
 * The MCP server: the tools generated from the API (tools.ts), plus one local
 * free tool, findata_get_wallet_status (address, balance, what has been paid, caps).
 * findata_get_catalog is served by the API (coverage) and completed here with every
 * option's price and route, from the document the tools were built from.
 * A tool with an outputSchema (tools.ts, OUTPUT_ROUTES) answers with
 * structuredContent too: the API's JSON as is.
 * findata_resolve_company's answers get, for each covered company, the tool
 * calls that serve it (next_tools), from the routes the API lists for it.
 *
 * Built on the SDK's low-level Server: the tool list is only known at runtime
 * (from the API's OpenAPI document), with JSON Schemas as the API publishes them.
 *
 * Payments are approved by the user through MCP elicitation: the client shows
 * the amount, the address and the route, and the payment waits for the answer.
 * A client that cannot ask gets a refusal with an explanation — never a silent
 * payment — unless the server was configured with FINDATA_PAYMENT_APPROVAL=auto.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type RequestId } from "@modelcontextprotocol/sdk/types.js";

import type { BalanceReader } from "./balance.js";
import { formatUsd } from "./config.js";
import { AUTO_APPROVE, callTool, type Approver, type CallContext } from "./client.js";
import { catalogOf, withNextTools, type ToolDef } from "./tools.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export { SERVER_NAME, SERVER_VERSION };
export const WALLET_TOOL = "findata_get_wallet_status";
export const CATALOG_TOOL = "findata_get_catalog";
export const RESOLVE_TOOL = "findata_resolve_company";

/** What this server adds to findata_resolve_company's answers (withNextTools), said in its description. */
const RESOLVE_ADDS = " Each covered company comes with next_tools: the tool calls that serve it, with their price.";

/** How long the approval prompt waits for the user. */
export const APPROVAL_TIMEOUT_MS = 5 * 60_000;

const INSTRUCTIONS =
  "findata: SEC EDGAR fundamentals of the S&P 500 companies (XBRL filings, refreshed daily; SEC events hourly). " +
  "Start with findata_resolve_company (free): q = a name, a former ticker or a CIK when you don't know the identifier " +
  "(Apple, FB), id = a ticker or CIK to check a company is covered; its answer lists the tool calls that serve each " +
  "company. Then findata_get_company_report with " +
  "detail=verdict ($0.001) for a one-line answer; detail=brief ($0.025) has the numbers. findata_get_catalog (free) lists " +
  "every option with its price. Paid tools pay in USDC on Base from the configured wallet, within per-call, " +
  "per-session and per-day caps, and each payment waits for the user's approval unless the server is set to pay " +
  "automatically. An unknown company or bad argument costs nothing; the same call again within the hour is served " +
  "from cache without paying again. For more than a few companies, prefer one findata_screen_companies or " +
  "findata_compare_companies call to many reports. findata_list_events returns classified SEC events (8-K items, late " +
  "filings); findata_get_crypto_treasuries the BTC / ETH held by US issuers as disclosed in their filings. " +
  "findata_list_changes (free) lists the companies with new figures since a date, to pay only for those. " +
  `${WALLET_TOOL} shows the wallet, its balance and what was paid.`;

export const NO_PROMPT_REASON =
  "this server asks the user to approve each payment, and this MCP client cannot show an approval prompt " +
  "(no MCP elicitation support). To let the server pay without asking, within its caps, the user can set " +
  "FINDATA_PAYMENT_APPROVAL=auto in its env.";

/** The approval of one payment, asked through the client (elicitation). */
function elicitApprover(server: Server, relatedRequestId: RequestId): Approver {
  return async (prompt) => {
    if (!server.getClientCapabilities()?.elicitation?.form) return { approved: false, reason: NO_PROMPT_REASON };
    try {
      const answer = await server.elicitInput(
        { mode: "form", message: prompt.message, requestedSchema: { type: "object", properties: {} } },
        { timeout: APPROVAL_TIMEOUT_MS, relatedRequestId },
      );
      if (answer.action === "accept") return { approved: true };
      return { approved: false, reason: answer.action === "decline" ? "declined by the user" : "the approval prompt was dismissed" };
    } catch (err) {
      return { approved: false, reason: `the approval prompt failed (${(err as Error).message})` };
    }
  };
}

export type ServerContext = Omit<CallContext, "approve"> & {
  /** Reads the wallet's USDC balance (findata_get_wallet_status); absent = not shown. */
  balanceOf?: BalanceReader;
};

export function createServer(tools: ToolDef[], ctx: ServerContext): Server {
  const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const byName = new Map(tools.map((t) => [t.name, t]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      ...tools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.name === RESOLVE_TOOL ? `${t.description}${RESOLVE_ADDS}` : t.description,
        inputSchema: t.inputSchema,
        ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
        // A paid tool spends the user's money: not read-only, and destructive, which
        // is what makes careful clients ask before calling it.
        annotations: t.paid
          ? { title: t.title, readOnlyHint: false, destructiveHint: true, openWorldHint: true }
          : { title: t.title, readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      })),
      {
        name: WALLET_TOOL,
        title: "Wallet status and spending",
        description:
          "[Free, local] The paying wallet: its address (never the key) and USDC balance, what has been paid this " +
          "session and today, the caps and what remains of them, whether payments ask for approval, and each payment " +
          "of the session (tool, amount, transaction). Use it before a series of paid calls, or when a payment is refused.",
        inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
        annotations: { title: "Wallet status and spending", readOnlyHint: true, idempotentHint: true, openWorldHint: true },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    if (name === WALLET_TOOL) {
      const { budget, cfg, payer, cache, balanceOf } = ctx;
      const today = budget.spentToday();
      const left = (cap: bigint, spent: bigint | null) => (spent === null ? null : formatUsd(cap > spent ? cap - spent : 0n));
      let balance: { usdc_balance: string | null; balance_error?: string } = { usdc_balance: null };
      if (payer && balanceOf) {
        try {
          balance = { usdc_balance: formatUsd(await balanceOf(payer.address as `0x${string}`)) };
        } catch (err) {
          balance = { usdc_balance: null, balance_error: `could not read it from ${cfg.rpcUrl}: ${(err as Error).message.split("\n")[0]}` };
        }
      }
      const report = {
        wallet: payer?.address ?? null,
        network: cfg.network,
        ...balance,
        payments: payer ? (cfg.approval === "ask" ? "ask the user's approval" : "automatic, within the caps") : "off (no wallet)",
        spent_usd: formatUsd(budget.spent),
        session_cap_usd: formatUsd(budget.sessionCapAtomic),
        session_left_usd: left(budget.sessionCapAtomic, budget.spent),
        today_spent_usd: today === null ? null : formatUsd(today),
        daily_cap_usd: formatUsd(budget.dailyCapAtomic),
        today_left_usd: left(budget.dailyCapAtomic, today),
        per_call_cap_usd: formatUsd(cfg.maxAtomicPerCall),
        max_brief_companies_per_10_min: cfg.maxBriefsPer10Min,
        cached_answers: cache.size,
        session_payments: budget.payments.map((p) => ({ ...p, atomic: undefined, usd: formatUsd(p.atomic) })),
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(report) }] };
    }
    const tool = byName.get(name);
    if (!tool) {
      return { content: [{ type: "text" as const, text: `Unknown tool: ${name}` }], isError: true };
    }
    const approve = ctx.cfg.approval === "auto" ? AUTO_APPROVE : elicitApprover(server, extra.requestId);
    const result = await callTool(tool, args as Record<string, unknown> | undefined, { ...ctx, approve, tools });
    if (name === CATALOG_TOOL && !result.isError) {
      let coverage: unknown = result.text;
      try {
        coverage = JSON.parse(result.text);
      } catch {
        /* keep the text */
      }
      const catalog = {
        coverage,
        options: catalogOf(tools),
        local_tools: [{ tool: WALLET_TOOL, price: "free", what: "wallet address, USDC balance, spending and caps" }],
        payment: "USDC on Base via x402; unknown company or bad argument: free error; same call within the hour: not paid again",
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(catalog) }] };
    }
    if (name === RESOLVE_TOOL && !result.isError) {
      try {
        return { content: [{ type: "text" as const, text: JSON.stringify(withNextTools(tools, JSON.parse(result.text))) }] };
      } catch {
        /* not JSON: as the API wrote it */
      }
    }
    if (tool.outputSchema && !result.isError) {
      // Announced an outputSchema: the answer goes as structuredContent too (the text keeps the receipt line).
      const data = result.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        return { content: [{ type: "text" as const, text: `findata API answer is not a JSON object: ${result.text}` }], isError: true };
      }
      return { content: [{ type: "text" as const, text: result.text }], structuredContent: data as Record<string, unknown> };
    }
    return { content: [{ type: "text" as const, text: result.text }], isError: result.isError };
  });

  return server;
}
