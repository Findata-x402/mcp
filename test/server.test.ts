/**
 * The MCP server end to end through the protocol (SDK client + in-memory
 * transport), against the local fake x402 API — approvals included, through
 * real MCP elicitation requests.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { generatePrivateKey } from "viem/accounts";

import { SessionCache } from "../src/cache.js";
import { loadConfig } from "../src/config.js";
import { makePayer } from "../src/client.js";
import { MemoryLedger } from "../src/ledger.js";
import { Budget, BurstGuard } from "../src/policy.js";
import { createServer, NO_PROMPT_REASON, WALLET_TOOL, type ServerContext } from "../src/server.js";
import { toolsFromOpenApi } from "../src/tools.js";
import { PAY_TO, startFakeApi } from "./fake-api.js";

const DOC = {
  "x-mcp-tools": {
    findata_get_catalog: { title: "Catalog", description: "What is sold." },
    findata_get_company_report: { title: "Company report", description: "One company.", selector: { name: "detail", description: "What" } },
  },
  paths: {
    "/coverage": { get: { description: "What is covered.", "x-mcp": { tool: "findata_get_catalog" } } },
    "/company/{id}/verdict": {
      get: {
        description: "START HERE.",
        "x-x402": { price: "$0.001" },
        parameters: [{ name: "id", in: "path", required: true }],
        "x-mcp": { tool: "findata_get_company_report", select: "verdict" },
      },
    },
  },
};
const VERDICT = { detail: "verdict", id: "AAPL" };

let api: Awaited<ReturnType<typeof startFakeApi>>;
const clients: Client[] = [];

beforeAll(async () => {
  api = await startFakeApi();
});
beforeEach(() => {
  api.state.prices = { "/company/AAPL/verdict": "1000" };
  api.state.seen.length = 0;
  api.state.bodies = {};
});
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await api.close();
});

/**
 * A server and a client connected to it.
 *
 * @param elicit - how the client answers approval prompts; "none" = a client that cannot show them.
 */
async function connect(opts: {
  doc?: unknown;
  approval?: "ask" | "auto";
  elicit: "accept" | "decline" | "cancel" | "none";
  balanceOf?: ServerContext["balanceOf"];
}) {
  const cfg = loadConfig({
    FINDATA_API_URL: api.url,
    FINDATA_WALLET_PRIVATE_KEY: generatePrivateKey(),
    ...(opts.approval ? { FINDATA_PAYMENT_APPROVAL: opts.approval } : {}),
  });
  const server = createServer(toolsFromOpenApi(opts.doc ?? DOC), {
    cfg,
    sessionId: "test-session-0001",
    balanceOf: opts.balanceOf,
    payer: makePayer(cfg),
    budget: new Budget(cfg.maxAtomicPerSession, cfg.maxAtomicPerDay, new MemoryLedger()),
    cache: new SessionCache(),
    burst: new BurstGuard(cfg.maxBriefsPer10Min),
  });
  const prompts: string[] = [];
  const client = new Client({ name: "test", version: "0" }, { capabilities: opts.elicit === "none" ? {} : { elicitation: { form: {} } } });
  if (opts.elicit !== "none") {
    const action = opts.elicit;
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      prompts.push((request.params as { message: string }).message);
      return action === "accept" ? { action, content: {} } : { action };
    });
  }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: (r.content as Array<{ text: string }>)[0].text };
  };
  return { client, prompts, call };
}

const paidRequests = () => api.state.seen.filter((s) => s.paid);

describe("MCP protocol", () => {
  it("lists the generated tools plus the local wallet tool; paid tools are not read-only but destructive", async () => {
    const { client } = await connect({ elicit: "none" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["findata_get_catalog", "findata_get_company_report", WALLET_TOOL]);
    expect(tools[0].annotations).toEqual({ title: "Catalog", readOnlyHint: true, idempotentHint: true, openWorldHint: true });
    expect(tools[1]).toMatchObject({
      title: "Company report",
      description: "[Paid per call in USDC on Base via x402, from your wallet, after your approval (the only side effect; errors and repeats within the hour cost nothing): $0.001] One company.",
      inputSchema: { type: "object", required: ["detail", "id"] },
      annotations: { title: "Company report", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    });
    expect(tools[1].annotations?.title).toBeTruthy();
    expect(tools[2].annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true }); // reads the balance from a Base node
  });

  it("the server explains itself to the model", async () => {
    const { client } = await connect({ elicit: "none" });
    expect(client.getInstructions()).toMatch(/S&P 500.*findata_resolve_company.*detail=verdict.*approval.*findata_screen_companies/s);
  });

  it("an unknown tool is an error result, not a crash", async () => {
    const { call } = await connect({ elicit: "none" });
    expect((await call("nope")).isError).toBe(true);
  });
});

describe("payment approval (FINDATA_PAYMENT_APPROVAL=ask, the default)", () => {
  it("the client shows the prompt, the user accepts: paid", async () => {
    const { call, prompts } = await connect({ elicit: "accept" });
    const r = await call("findata_get_company_report", VERDICT);
    expect(r.isError).toBe(false);
    expect(r.text).toContain("[findata: GET /company/AAPL/verdict — paid $0.001 for this call (tx 0xfeed)");
    expect(prompts).toEqual([
      `Pay $0.001 in USDC on Base to findata (${PAY_TO}) for GET /company/AAPL/verdict (findata_get_company_report detail=verdict)? ` +
        "Spent so far: $0 of $1 this session, $0 of $2 today (UTC).",
    ]);
    // the same call again: from the cache, no second prompt
    expect((await call("findata_get_company_report", VERDICT)).text).toContain("not charged again");
    expect(prompts).toHaveLength(1);
    expect(paidRequests()).toHaveLength(1);
  });

  it.each([
    ["decline", "declined by the user"],
    ["cancel", "the approval prompt was dismissed"],
  ] as const)("the user answers %s: nothing paid", async (elicit, reason) => {
    const { call, prompts } = await connect({ elicit });
    const r = await call("findata_get_company_report", VERDICT);
    expect(r).toEqual({ isError: true, text: `Payment not approved, nothing was paid: ${reason}` });
    expect(prompts).toHaveLength(1);
    expect(paidRequests()).toHaveLength(0);
    const spending = JSON.parse((await call(WALLET_TOOL)).text);
    expect(spending).toMatchObject({ spent_usd: "0", session_payments: [] });
  });

  it("a client that cannot show a prompt: refused with the explanation, never paid silently", async () => {
    const { call } = await connect({ elicit: "none" });
    const r = await call("findata_get_company_report", VERDICT);
    expect(r).toEqual({ isError: true, text: `Payment not approved, nothing was paid: ${NO_PROMPT_REASON}` });
    expect(r.text).toContain("FINDATA_PAYMENT_APPROVAL=auto");
    expect(paidRequests()).toHaveLength(0);
  });

  it("FINDATA_PAYMENT_APPROVAL=auto: pays within the caps without asking", async () => {
    const { call, prompts } = await connect({ approval: "auto", elicit: "accept" });
    expect((await call("findata_get_company_report", VERDICT)).isError).toBe(false);
    expect(prompts).toHaveLength(0);
    expect(paidRequests()).toHaveLength(1);
  });
});

describe("catalog", () => {
  it("findata_get_catalog: the API's coverage plus every option with its route and price", async () => {
    const { call } = await connect({ elicit: "none" });
    const r = await call("findata_get_catalog");
    expect(r.isError).toBe(false);
    const catalog = JSON.parse(r.text);
    expect(catalog.coverage).toMatchObject({ free: true, path: "/coverage" });
    expect(catalog.options).toEqual([
      { tool: "findata_get_catalog", option: null, route: "GET /coverage", price: "free", what: "What is covered." },
      { tool: "findata_get_company_report", option: "detail=verdict", route: "GET /company/{id}/verdict", price: "$0.001", what: "START HERE." },
    ]);
    expect(catalog.local_tools[0].tool).toBe(WALLET_TOOL);
    expect(paidRequests()).toHaveLength(0);
  });
});

describe("findata_resolve_company", () => {
  const RESOLVE_DOC = {
    "x-mcp-tools": {
      findata_resolve_company: { title: "Resolve", description: "Find a company." },
      ...DOC["x-mcp-tools"],
    },
    paths: {
      "/company/{id}/preview": {
        get: { parameters: [{ name: "id", in: "path", required: true }], "x-mcp": { tool: "findata_resolve_company" } },
      },
      "/resolve": {
        get: { parameters: [{ name: "q", in: "query", required: true }], "x-mcp": { tool: "findata_resolve_company" } },
      },
      ...DOC.paths,
    },
  };
  const verdictRoute = { method: "GET", path: "/company/us_AAPL/verdict", price: "$0.001" };

  it("free text: the candidates, each covered one with the tool calls that serve it", async () => {
    api.state.bodies["/resolve?q=apple+inc"] = {
      query: "apple inc",
      count: 2,
      candidates: [
        { id: "us_AAPL", name: "Apple Inc.", in_universe: true, routes: [verdictRoute] },
        { id: null, name: "Apple Hospitality REIT, Inc.", in_universe: false, routes: [] },
      ],
    };
    const { client, call } = await connect({ doc: RESOLVE_DOC, elicit: "none" });
    const listed = (await client.listTools()).tools.find((t) => t.name === "findata_resolve_company");
    expect(listed?.description).toMatch(/^\[Free\] Find a company\. Each covered company comes with next_tools/);
    const r = await call("findata_resolve_company", { q: "apple inc" });
    expect(r.isError).toBe(false);
    const answer = JSON.parse(r.text);
    expect(answer.candidates[0]).toMatchObject({
      id: "us_AAPL",
      routes: [verdictRoute],
      next_tools: ["findata_get_company_report detail=verdict id=us_AAPL ($0.001)"],
    });
    expect(answer.candidates[1].next_tools).toEqual([]);
    expect(answer.next).toMatch(/findata_resolve_company id=<its id>/);
    expect(api.state.seen.map((s) => s.path)).toEqual(["/resolve?q=apple+inc"]);
  });

  it("an id: the preview of that company, with its tool calls", async () => {
    api.state.bodies["/company/AAPL/preview"] = { id: "us_AAPL", name: "Apple Inc.", routes: [verdictRoute] };
    const { call } = await connect({ doc: RESOLVE_DOC, elicit: "none" });
    const answer = JSON.parse((await call("findata_resolve_company", { id: "AAPL" })).text);
    expect(answer.next_tools).toEqual(["findata_get_company_report detail=verdict id=us_AAPL ($0.001)"]);
  });

  it("neither: a free error that names both ways", async () => {
    const { call } = await connect({ doc: RESOLVE_DOC, elicit: "none" });
    const r = await call("findata_resolve_company", {});
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/missing required argument: q \(or id for GET \/company\/\{id\}\/preview\)/);
    expect(api.state.seen).toHaveLength(0);
  });
});

describe("outputSchema and structuredContent", () => {
  const withOutput = (schema: Record<string, unknown>) => {
    const doc = JSON.parse(JSON.stringify(DOC));
    doc.paths["/company/{id}/verdict"].get.responses = { "200": { content: { "application/json": { schema } } } };
    return doc;
  };

  it("a paid answer: its JSON as structuredContent, checked by the client against the announced schema", async () => {
    const schema = { type: "object", properties: { paid: { type: "boolean" }, path: { type: "string" } }, required: ["paid"] };
    const { client } = await connect({ doc: withOutput(schema), approval: "auto", elicit: "none" });
    const listed = (await client.listTools()).tools;
    expect(listed.find((t) => t.name === "findata_get_company_report")?.outputSchema).toEqual(schema);
    expect(listed.find((t) => t.name === "findata_get_catalog")?.outputSchema).toBeUndefined();
    const r = await client.callTool({ name: "findata_get_company_report", arguments: VERDICT });
    expect(r.structuredContent).toEqual({ paid: true, path: "/company/AAPL/verdict" });
    expect((r.content as Array<{ text: string }>)[0].text).toMatch(/^\{"paid":true.*\n\n\[findata: GET \/company\/AAPL\/verdict — paid \$0\.001/s);
  });

  it("an answer off the schema is rejected by the client: why the schemas are only those of checked routes", async () => {
    const schema = { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] };
    const { client } = await connect({ doc: withOutput(schema), approval: "auto", elicit: "none" });
    await client.listTools();
    await expect(client.callTool({ name: "findata_get_company_report", arguments: VERDICT })).rejects.toThrow(/structured content does not match/i);
  });

  it("an error keeps no structuredContent", async () => {
    const { client } = await connect({ doc: withOutput({ type: "object" }), elicit: "none" });
    await client.listTools();
    const r = await client.callTool({ name: "findata_get_company_report", arguments: { detail: "verdict", id: "NOPE" } });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toBeUndefined();
  });
});

describe("wallet status", () => {
  it("the balance, read only when asked; an unreachable node is reported, not an error", async () => {
    const asked: string[] = [];
    const ok = await connect({ elicit: "none", balanceOf: async (a) => (asked.push(a), 12_345_678n) });
    expect(asked).toHaveLength(0); // not at startup
    const report = JSON.parse((await ok.call(WALLET_TOOL)).text);
    expect(report).toMatchObject({ usdc_balance: "12.345678", session_left_usd: "1", today_left_usd: "2" });
    expect(asked).toEqual([report.wallet]);

    const down = await connect({ elicit: "none", balanceOf: async () => { throw new Error("fetch failed\nstack"); } });
    const r = await down.call(WALLET_TOOL);
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ usdc_balance: null, balance_error: "could not read it from https://mainnet.base.org: fetch failed" });
  });

  it("what was paid, the caps, the approval mode, the address — never the key", async () => {
    const { call } = await connect({ elicit: "accept" });
    await call("findata_get_company_report", VERDICT);
    const text = (await call(WALLET_TOOL)).text;
    const report = JSON.parse(text);
    expect(report).toMatchObject({
      network: "eip155:8453",
      payments: "ask the user's approval",
      spent_usd: "0.001",
      session_cap_usd: "1",
      today_spent_usd: "0.001",
      daily_cap_usd: "2",
      per_call_cap_usd: "0.05",
      session_left_usd: "0.999",
      today_left_usd: "1.999",
      max_brief_companies_per_10_min: 5,
      cached_answers: 1,
      usdc_balance: null,
    });
    expect(report.wallet).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(report.session_payments).toMatchObject([{ tool: "findata_get_company_report", usd: "0.001", transaction: "0xfeed" }]);
    expect(text).not.toMatch(/[0-9a-fA-F]{64}/);
  });
});
