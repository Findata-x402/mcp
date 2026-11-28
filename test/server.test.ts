/**
 * The MCP server end to end through the protocol (SDK client + in-memory
 * transport), against the local fake x402 API.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { generatePrivateKey } from "viem/accounts";

import { loadConfig } from "../src/config.js";
import { makePayer } from "../src/client.js";
import { Budget } from "../src/policy.js";
import { createServer, SPENDING_TOOL } from "../src/server.js";
import { toolsFromOpenApi } from "../src/tools.js";
import { startFakeApi } from "./fake-api.js";

const DOC = {
  paths: {
    "/coverage": { get: { operationId: "getCoverage", description: "What is covered." } },
    "/company/{id}/verdict": {
      get: { operationId: "getCompanyVerdict", description: "START HERE.", "x-x402": { price: "$0.001" }, parameters: [{ name: "id", in: "path", required: true }] },
    },
  },
};

let api: Awaited<ReturnType<typeof startFakeApi>>;
let client: Client;

beforeAll(async () => {
  api = await startFakeApi();
  api.state.prices = { "/company/AAPL/verdict": "1000" };
  const cfg = loadConfig({ FINDATA_API_URL: api.url, FINDATA_WALLET_PRIVATE_KEY: generatePrivateKey() });
  const server = createServer(toolsFromOpenApi(DOC), { cfg, payer: makePayer(cfg), budget: new Budget(cfg.maxAtomicPerSession) });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
afterAll(async () => {
  await client.close();
  await api.close();
});

describe("MCP protocol", () => {
  it("lists the generated tools plus the local spending tool, read-only", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["get_coverage", "get_company_verdict", SPENDING_TOOL]);
    expect(tools[1]).toMatchObject({
      description: "[Paid: $0.001 per call in USDC on Base, from your wallet via x402] START HERE.",
      inputSchema: { type: "object", required: ["id"] },
      annotations: { readOnlyHint: true },
    });
  });

  it("the server explains itself to the model", () => {
    expect(client.getInstructions()).toMatch(/S&P 500.*get_company_verdict/);
  });

  it("calls a paid tool, then reports the spending", async () => {
    const paid = await client.callTool({ name: "get_company_verdict", arguments: { id: "AAPL" } });
    expect(paid.isError).toBeFalsy();
    expect((paid.content as Array<{ text: string }>)[0].text).toContain("paid $0.001 for this call, tx 0xfeed");

    const spending = await client.callTool({ name: SPENDING_TOOL, arguments: {} });
    const report = JSON.parse((spending.content as Array<{ text: string }>)[0].text);
    expect(report).toMatchObject({ spent_usd: "0.001", session_cap_usd: "1", per_call_cap_usd: "0.05", network: "eip155:8453" });
    expect(report.payments).toMatchObject([{ tool: "get_company_verdict", usd: "0.001", transaction: "0xfeed" }]);
  });

  it("an unknown tool is an error result, not a crash", async () => {
    const r = await client.callTool({ name: "nope", arguments: {} });
    expect(r.isError).toBe(true);
  });
});
