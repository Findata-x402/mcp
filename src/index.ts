#!/usr/bin/env node
/**
 * findata-x402-mcp — local (stdio) MCP server for the findata API.
 *
 * stdout carries the MCP protocol: every log goes to stderr.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import snapshot from "./openapi.snapshot.json" with { type: "json" };
import { formatUsd, loadConfig } from "./config.js";
import { makePayer } from "./client.js";
import { Budget } from "./policy.js";
import { createServer } from "./server.js";
import { toolsFromOpenApi } from "./tools.js";

const log = (msg: string) => process.stderr.write(`findata-x402-mcp: ${msg}\n`);

/** The live OpenAPI document (current tools and prices), else the bundled snapshot. */
async function loadTools(apiUrl: string) {
  try {
    const res = await fetch(`${apiUrl}/openapi.json`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tools = toolsFromOpenApi(await res.json());
    if (!tools.length) throw new Error("no tool in the document");
    return { tools, source: "live" };
  } catch (err) {
    log(`${apiUrl}/openapi.json unavailable (${(err as Error).message}): using the bundled tool list`);
    return { tools: toolsFromOpenApi(snapshot), source: "bundled snapshot" };
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const payer = makePayer(cfg);
  const { tools, source } = await loadTools(cfg.apiUrl);
  log(
    `${tools.length} tools (${source}) for ${cfg.apiUrl}; ` +
      (payer
        ? `wallet ${payer.address} on ${cfg.network}, caps $${formatUsd(cfg.maxAtomicPerCall)}/call and $${formatUsd(cfg.maxAtomicPerSession)}/session`
        : "no wallet (FINDATA_WALLET_PRIVATE_KEY unset): free tools only"),
  );
  const server = createServer(tools, { cfg, payer, budget: new Budget(cfg.maxAtomicPerSession) });
  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  log((err as Error).message);
  process.exit(1);
});
