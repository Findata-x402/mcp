/**
 * The MCP server: the tools generated from the API (tools.ts), plus one local
 * free tool that reports what this session has paid.
 *
 * Built on the SDK's low-level Server: the tool list is only known at runtime
 * (from the API's OpenAPI document), with JSON Schemas as the API publishes them.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { formatUsd } from "./config.js";
import { callTool, type CallContext } from "./client.js";
import type { ToolDef } from "./tools.js";

export const SERVER_NAME = "findata-x402-mcp";
export const SERVER_VERSION = "0.1.0"; // = package.json "version" (a test checks it)
export const SPENDING_TOOL = "findata_session_spending";

const INSTRUCTIONS =
  "findata: SEC EDGAR fundamentals of the S&P 500 companies (XBRL filings, refreshed daily; SEC events hourly). " +
  "Start with get_coverage or preview_company (free) to check a company is covered, then get_company_verdict " +
  "($0.001) for a one-line answer; get_company_brief ($0.025) has the numbers. Paid tools pay in USDC on Base " +
  "from the configured wallet, within the per-call and per-session caps; an unknown company or bad argument costs " +
  `nothing. ${SPENDING_TOOL} shows what this session has paid.`;

export function createServer(tools: ToolDef[], ctx: CallContext): Server {
  const server = new Server({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  const byName = new Map(tools.map((t) => [t.name, t]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      ...tools.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { title: t.title, readOnlyHint: true, openWorldHint: true },
      })),
      {
        name: SPENDING_TOOL,
        title: "Session spending",
        description:
          "[Free, local] What this MCP session has paid so far, the caps, the paying wallet address and each payment (tool, amount, transaction).",
        inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
        annotations: { title: "Session spending", readOnlyHint: true, openWorldHint: false },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    if (name === SPENDING_TOOL) {
      const { budget, cfg, payer } = ctx;
      const report = {
        wallet: payer?.address ?? null,
        network: cfg.network,
        spent_usd: formatUsd(budget.spent),
        session_cap_usd: formatUsd(budget.capAtomic),
        per_call_cap_usd: formatUsd(cfg.maxAtomicPerCall),
        payments: budget.payments.map((p) => ({ ...p, atomic: undefined, usd: formatUsd(p.atomic) })),
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(report) }] };
    }
    const tool = byName.get(name);
    if (!tool) {
      return { content: [{ type: "text" as const, text: `Unknown tool: ${name}` }], isError: true };
    }
    const result = await callTool(tool, args as Record<string, unknown> | undefined, ctx);
    return { content: [{ type: "text" as const, text: result.text }], isError: result.isError };
  });

  return server;
}
