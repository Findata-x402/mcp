/**
 * Calling and paying the API (src/client.ts) against a local fake x402 API,
 * with a real key: payments are really signed (EIP-3009), never sent anywhere
 * but to the fake.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { loadConfig, type Config } from "../src/config.js";
import { callTool, makePayer, type CallContext } from "../src/client.js";
import { Budget } from "../src/policy.js";
import { toolsFromOpenApi, type ToolDef } from "../src/tools.js";
import { PAY_TO, startFakeApi, type FakeState } from "./fake-api.js";

const DOC = {
  paths: {
    "/company/{id}/preview": { get: { operationId: "getCompanyPreview", parameters: [{ name: "id", in: "path", required: true }] } },
    "/company/{id}/verdict": { get: { operationId: "getCompanyVerdict", "x-x402": { price: "$0.001" }, parameters: [{ name: "id", in: "path", required: true }] } },
    "/company/{id}/brief": { get: { operationId: "getCompanyBrief", "x-x402": { price: "$0.025" }, parameters: [{ name: "id", in: "path", required: true }] } },
    "/screen": {
      post: {
        operationId: "postScreen",
        "x-x402": { price: "$0.02" },
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { filters: { type: "object" }, limit: { type: "integer" } } } } } },
      },
    },
  },
};

let api: Awaited<ReturnType<typeof startFakeApi>>;
let state: FakeState;
let tools: Record<string, ToolDef>;
const key = generatePrivateKey();
const payer = privateKeyToAccount(key).address;

beforeAll(async () => {
  api = await startFakeApi();
  state = api.state;
  tools = Object.fromEntries(toolsFromOpenApi(DOC).map((t) => [t.name, t]));
});
afterAll(() => api.close());
beforeEach(() => {
  state.prices = { "/company/AAPL/verdict": "1000", "/company/AAPL/brief": "25000", "/screen": "20000" };
  state.payTo = PAY_TO;
  state.onPayment = "settle";
  state.seen.length = 0;
});

function ctx(over: Record<string, string> = {}, withKey = true): CallContext & { cfg: Config } {
  const cfg = loadConfig({ FINDATA_API_URL: api.url, ...(withKey ? { FINDATA_WALLET_PRIVATE_KEY: key } : {}), ...over });
  return { cfg, payer: makePayer(cfg), budget: new Budget(cfg.maxAtomicPerSession) };
}

describe("free routes", () => {
  it("answer without any payment, even without a wallet", async () => {
    const r = await callTool(tools.preview_company, { id: "MSFT" }, ctx({}, false));
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ free: true, path: "/company/MSFT/preview" });
  });

  it("an API error comes back as a free error", async () => {
    const r = await callTool(tools.get_company_verdict, { id: "NOPE" }, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("404 (nothing was charged)") });
    expect(state.seen.every((s) => !s.paid)).toBe(true);
  });

  it("bad arguments never reach the API", async () => {
    const r = await callTool(tools.get_company_verdict, {}, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("missing required argument: id") });
    expect(state.seen).toHaveLength(0);
  });
});

describe("paid routes", () => {
  it("pay: a signed EIP-3009 authorization to payTo, for the price, then the data and the receipt", async () => {
    const c = ctx();
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, c);
    expect(r.isError).toBe(false);
    expect(r.text).toContain('{"paid":true,"path":"/company/AAPL/verdict"}');
    expect(r.text).toContain("paid $0.001 for this call, tx 0xfeed; session total $0.001 of $1");

    const retry = state.seen[1];
    expect(retry.paid).toBe(true);
    expect(retry.payment.payload.authorization).toMatchObject({ from: payer, to: PAY_TO, value: "1000" });
    expect(c.budget.spent).toBe(1000n);
    expect(c.budget.payments).toMatchObject([{ tool: "get_company_verdict", atomic: 1000n, transaction: "0xfeed" }]);
  });

  it("POST: the body is sent with the payment too", async () => {
    const r = await callTool(tools.screen_companies, { filters: { sector: "3571" }, limit: 5 }, ctx());
    expect(r.isError).toBe(false);
    expect(state.seen.map((s) => [s.method, s.paid, s.body])).toEqual([
      ["POST", false, '{"filters":{"sector":"3571"},"limit":5}'],
      ["POST", true, '{"filters":{"sector":"3571"},"limit":5}'],
    ]);
  });

  it("no wallet: explained, nothing signed", async () => {
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, ctx({}, false));
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("FINDATA_WALLET_PRIVATE_KEY") });
    expect(state.seen).toHaveLength(1);
  });

  it("above the per-call cap: refused before signing", async () => {
    const c = ctx({ FINDATA_MAX_USD_PER_CALL: "0.01" });
    const r = await callTool(tools.get_company_brief, { id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("above the per-call cap $0.01") });
    expect(state.seen.filter((s) => s.paid)).toHaveLength(0);
    expect(c.budget.spent).toBe(0n);
  });

  it("session cap: the call that would cross it is refused", async () => {
    const c = ctx({ FINDATA_MAX_USD_PER_SESSION: "0.03" });
    expect((await callTool(tools.get_company_brief, { id: "AAPL" }, c)).isError).toBe(false); // 0.025
    const r = await callTool(tools.get_company_brief, { id: "AAPL" }, c); // 0.05 > 0.03
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("session budget reached: $0.025 spent of $0.03") });
    expect((await callTool(tools.get_company_verdict, { id: "AAPL" }, c)).isError).toBe(false); // 0.026 ≤ 0.03
    expect(c.budget.spent).toBe(26000n);
  });

  it("another receiving address: refused, nothing signed", async () => {
    state.payTo = "0x000000000000000000000000000000000000dEaD";
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("is not the expected") });
    expect(state.seen.filter((s) => s.paid)).toHaveLength(0);
  });

  it("another token: refused", async () => {
    state.asset = "0x1111111111111111111111111111111111111111";
    try {
      const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, ctx());
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining("is not USDC") });
    } finally {
      state.asset = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    }
  });

  it("rejected by the facilitator: the reason, and the budget released", async () => {
    state.onPayment = "reject";
    const c = ctx();
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: "Payment rejected (nothing was charged): insufficient_funds" });
    expect(c.budget.spent).toBe(0n);
    // released: the whole session budget is available again
    expect(() => c.budget.reserve(c.budget.capAtomic)).not.toThrow();
  });

  it("an error answer after payment is not charged (x402 settles nothing on an error)", async () => {
    state.onPayment = "error";
    const c = ctx();
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("findata API error 500 (nothing was charged)") });
    expect(c.budget.spent).toBe(0n);
  });

  it("no answer after the payment left: counted, the budget only overestimates", async () => {
    const c = ctx();
    let calls = 0;
    c.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls++;
      if (calls === 2) throw new Error("socket hang up");
      return fetch(input, init);
    }) as typeof fetch;
    const r = await callTool(tools.get_company_verdict, { id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("may have been settled") });
    expect(c.budget.spent).toBe(1000n);
  });
});
