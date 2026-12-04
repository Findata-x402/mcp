#!/usr/bin/env node
/**
 * findata-x402-mcp — local (stdio) MCP server for the findata API.
 *
 * stdout carries the MCP protocol: every log goes to stderr.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import snapshot from "./openapi.snapshot.json" with { type: "json" };
import { makeBalanceReader } from "./balance.js";
import { SessionCache } from "./cache.js";
import { formatUsd, loadConfig } from "./config.js";
import { makePayer } from "./client.js";
import { FileLedger } from "./ledger.js";
import { Budget, BurstGuard } from "./policy.js";
import { createServer } from "./server.js";
import { toolsFromOpenApi } from "./tools.js";
import { USER_AGENT } from "./version.js";

const log = (msg: string) => process.stderr.write(`findata-x402-mcp: ${msg}\n`);

/** Random id of this run: lets the API count sessions, links nothing across runs. */
const SESSION_ID = randomUUID();

/** The live OpenAPI document (current tools and prices), else the bundled snapshot. */
async function loadTools(apiUrl: string) {
  try {
    const res = await fetch(`${apiUrl}/openapi.json`, {
      headers: { accept: "application/json", "user-agent": USER_AGENT, "x-findata-session": SESSION_ID },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tools = toolsFromOpenApi(await res.json());
    if (!tools.length) throw new Error("no MCP tool in the document (x-mcp)");
    return { tools, source: "live" };
  } catch (err) {
    log(`${apiUrl}/openapi.json unavailable (${(err as Error).message}): using the bundled tool list`);
    return { tools: toolsFromOpenApi(snapshot), source: "bundled snapshot" };
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig(process.env, process.argv.slice(2));
  const payer = makePayer(cfg);
  const ledger = new FileLedger(join(cfg.stateDir, "spending.json"), cfg.network);
  const budget = new Budget(cfg.maxAtomicPerSession, cfg.maxAtomicPerDay, ledger);
  if (payer) {
    try {
      ledger.spentToday();
    } catch (err) {
      log((err as Error).message); // every payment will be refused, with the same message
    }
  }
  const { tools, source } = await loadTools(cfg.apiUrl);
  log(
    `${tools.length} tools from the API (${source}) + findata_get_wallet_status, for ${cfg.apiUrl}; ` +
      (payer
        ? `wallet ${payer.address} on ${cfg.network}, payments ${cfg.approval === "ask" ? "ask for approval" : "automatic"}, ` +
          `caps $${formatUsd(cfg.maxAtomicPerCall)}/call, $${formatUsd(cfg.maxAtomicPerSession)}/session, ` +
          `$${formatUsd(cfg.maxAtomicPerDay)}/day (record: ${ledger.where})`
        : cfg.noWallet
          ? "--no-wallet: paid tools answer with the request to pay elsewhere"
          : "no wallet (FINDATA_WALLET_PRIVATE_KEY unset): free tools only"),
  );
  const server = createServer(tools, {
    cfg,
    sessionId: SESSION_ID,
    payer,
    balanceOf: payer ? makeBalanceReader(cfg) : undefined,
    budget,
    cache: new SessionCache(),
    burst: new BurstGuard(cfg.maxBriefsPer10Min),
  });
  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  log((err as Error).message);
  process.exit(1);
});
