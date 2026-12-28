/**
 * Calling and paying the API (src/client.ts) against a local fake x402 API,
 * with a real key: payments are really signed (EIP-3009), never sent anywhere
 * but to the fake.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { SessionCache } from "../src/cache.js";
import { loadConfig, type Config } from "../src/config.js";
import { AUTO_APPROVE, callTool, makePayer, type Approver, type CallContext, type PaymentPrompt } from "../src/client.js";
import { MemoryLedger, type DailyLedger } from "../src/ledger.js";
import { Budget, BurstGuard } from "../src/policy.js";
import { toolsFromOpenApi, type ToolDef } from "../src/tools.js";
import { USER_AGENT } from "../src/version.js";
import { PAY_TO, SOLANA_ACCEPT, startFakeApi, type FakeState } from "./fake-api.js";

const ID = [{ name: "id", in: "path", required: true }];
const DOC = {
  "x-mcp-tools": {
    findata_resolve_company: { title: "Resolve", description: "Resolve." },
    findata_get_company_report: { title: "Report", description: "Report.", selector: { name: "detail", description: "What" } },
    findata_screen_companies: { title: "Screen", description: "Screen." },
  },
  paths: {
    "/company/{id}/preview": { get: { parameters: ID, "x-mcp": { tool: "findata_resolve_company" } } },
    "/company/{id}/verdict": { get: { "x-x402": { price: "$0.001" }, parameters: ID, "x-mcp": { tool: "findata_get_company_report", select: "verdict" } } },
    "/company/{id}/brief": { get: { "x-x402": { price: "$0.025" }, parameters: ID, "x-mcp": { tool: "findata_get_company_report", select: "brief" } } },
    "/screen": {
      post: {
        "x-x402": { price: "$0.02" },
        "x-mcp": { tool: "findata_screen_companies" },
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { filters: { type: "object" }, limit: { type: "integer" } } } } } },
      },
    },
  },
};
const SESSION = "0f8c7e2a-5b1d-4f3e-9a7c-6d2b1e0a9f84";

let api: Awaited<ReturnType<typeof startFakeApi>>;
let state: FakeState;
let byName: Record<string, ToolDef>;
const key = generatePrivateKey();
const payer = privateKeyToAccount(key).address;

beforeAll(async () => {
  api = await startFakeApi();
  state = api.state;
  byName = Object.fromEntries(toolsFromOpenApi(DOC).map((t) => [t.name, t]));
});
afterAll(() => api.close());
beforeEach(() => {
  state.prices = {
    "/company/AAPL/verdict": "1000",
    "/company/MSFT/verdict": "1000",
    "/company/AAPL/brief": "25000",
    "/company/aapl/brief": "25000",
    "/company/MSFT/brief": "25000",
    "/company/GOOG/brief": "25000",
    "/screen": "20000",
  };
  state.payTo = PAY_TO;
  state.onPayment = "settle";
  state.solana = false;
  state.unpaid = {};
  state.seen.length = 0;
});

type Opts = { withKey?: boolean; argv?: string[]; approve?: Approver; ledger?: DailyLedger };

function ctx(over: Record<string, string> = {}, opts: Opts = {}): CallContext & { cfg: Config } {
  const env = { FINDATA_API_URL: api.url, ...(opts.withKey === false ? {} : { FINDATA_WALLET_PRIVATE_KEY: key }), ...over };
  const cfg = loadConfig(env, opts.argv ?? []);
  return {
    cfg,
    sessionId: SESSION,
    payer: makePayer(cfg),
    budget: new Budget(cfg.maxAtomicPerSession, cfg.maxAtomicPerDay, opts.ledger ?? new MemoryLedger()),
    cache: new SessionCache(),
    burst: new BurstGuard(cfg.maxBriefsPer10Min),
    approve: opts.approve ?? AUTO_APPROVE,
  };
}

const paidRequests = () => state.seen.filter((s) => s.paid);

/** The old one-route tools, as calls of the grouped ones. */
type Args = Record<string, unknown>;
const verdict = (args: Args, c: CallContext) => callTool(byName.findata_get_company_report, { detail: "verdict", ...args }, c);
const brief = (args: Args, c: CallContext) => callTool(byName.findata_get_company_report, { detail: "brief", ...args }, c);
const screen = (args: Args, c: CallContext) => callTool(byName.findata_screen_companies, args, c);
const preview = (args: Args, c: CallContext) => callTool(byName.findata_resolve_company, args, c);

describe("free routes", () => {
  it("answer without any payment, even without a wallet", async () => {
    const r = await preview({ id: "MSFT" }, ctx({}, { withKey: false }));
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({ free: true, path: "/company/MSFT/preview" });
  });

  it("an API error comes back as a free error", async () => {
    const r = await verdict({ id: "NOPE" }, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("404 (nothing was charged)") });
    expect(state.seen.every((s) => !s.paid)).toBe(true);
  });

  it("bad arguments never reach the API", async () => {
    const r = await verdict({}, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("missing required argument: id") });
    expect(state.seen).toHaveLength(0);
  });

  it("every request names this package and its version (User-Agent), and this run (x-findata-session)", async () => {
    await preview({ id: "MSFT" }, ctx());
    await verdict({ id: "AAPL" }, ctx());
    expect(state.seen.map((s) => s.ua)).toEqual([USER_AGENT, USER_AGENT, USER_AGENT]);
    expect(USER_AGENT).toMatch(/^findata-x402-mcp\/\d+\.\d+\.\d+$/);
    expect(state.seen.map((s) => s.session)).toEqual([SESSION, SESSION, SESSION]);
  });
});

describe("paid routes", () => {
  it("pay: a signed EIP-3009 authorization to payTo, for the price, then the data, the route and the receipt", async () => {
    const c = ctx();
    const r = await verdict({ id: "AAPL" }, c);
    expect(r.isError).toBe(false);
    expect(r.text).toContain('{"paid":true,"path":"/company/AAPL/verdict"}');
    expect(r.text).toContain(
      "[findata: GET /company/AAPL/verdict — paid $0.001 for this call (tx 0xfeed); " +
        "session total $0.001 of $1; today $0.001 of $2 (UTC)]",
    );

    const retry = state.seen[1];
    expect(retry.paid).toBe(true);
    expect(retry.payment.payload.authorization).toMatchObject({ from: payer, to: PAY_TO, value: "1000" });
    expect(c.budget.spent).toBe(1000n);
    expect(c.budget.payments).toMatchObject([{ tool: "findata_get_company_report", atomic: 1000n, transaction: "0xfeed" }]);
  });

  it("a 402 that also offers Solana: pays on Base, to findata's Base address", async () => {
    state.solana = true;
    const c = ctx();
    const r = await verdict({ id: "AAPL" }, c);
    expect(r.isError).toBe(false);
    const retry = state.seen[1];
    expect(retry.payment.accepted).toMatchObject({ network: "eip155:8453", payTo: PAY_TO });
    expect(retry.payment.payload.authorization).toMatchObject({ from: payer, to: PAY_TO, value: "1000" });
    expect(c.budget.spent).toBe(1000n);
  });

  it("POST: the body is sent with the payment too", async () => {
    const r = await screen({ filters: { sector: "3571" }, limit: 5 }, ctx());
    expect(r.isError).toBe(false);
    expect(state.seen.map((s) => [s.method, s.paid, s.body])).toEqual([
      ["POST", false, '{"filters":{"sector":"3571"},"limit":5}'],
      ["POST", true, '{"filters":{"sector":"3571"},"limit":5}'],
    ]);
  });

  it("above the per-call cap: refused before signing", async () => {
    const c = ctx({ FINDATA_MAX_USD_PER_CALL: "0.01" });
    const r = await brief({ id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("above the per-call cap $0.01") });
    expect(paidRequests()).toHaveLength(0);
    expect(c.budget.spent).toBe(0n);
  });

  it("session cap: the call that would cross it is refused", async () => {
    const c = ctx({ FINDATA_MAX_USD_PER_SESSION: "0.03" });
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(false); // 0.025
    const r = await brief({ id: "MSFT" }, c); // 0.05 > 0.03
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("session budget reached: $0.025 spent of $0.03") });
    expect((await verdict({ id: "AAPL" }, c)).isError).toBe(false); // 0.026 ≤ 0.03
    expect(c.budget.spent).toBe(26000n);
  });

  it("daily cap: counts what was paid earlier today (other sessions), refuses what would cross it", async () => {
    const ledger = new MemoryLedger(1_990_000n); // $1.99 paid today before this session
    const c = ctx({}, { ledger });
    expect((await verdict({ id: "AAPL" }, c)).text).toContain("today $1.991 of $2 (UTC)");
    const r = await brief({ id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("daily budget reached: $1.991 spent today (UTC) of $2") });
    expect(paidRequests()).toHaveLength(1);
    expect(ledger.spentToday()).toBe(1_991_000n);
  });

  it("an unreadable daily record: no payment", async () => {
    const broken: DailyLedger = {
      where: "/x/spending.json",
      spentToday: () => {
        throw new Error("the daily spending record /x/spending.json is corrupt");
      },
      add: () => {},
    };
    const r = await verdict({ id: "AAPL" }, ctx({}, { ledger: broken }));
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("Payment refused, nothing was signed: the daily spending record") });
    expect(paidRequests()).toHaveLength(0);
  });

  it("a payment that cannot be recorded on disk is counted, and stops the next ones", async () => {
    const readOnly: DailyLedger = {
      where: "/ro/spending.json",
      spentToday: () => 0n,
      add: () => {
        throw new Error("EROFS");
      },
    };
    const c = ctx({}, { ledger: readOnly });
    expect((await verdict({ id: "AAPL" }, c)).isError).toBe(false);
    expect(c.budget.spent).toBe(1000n);
    const r = await verdict({ id: "MSFT" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("could not be recorded in /ro/spending.json") });
    expect(paidRequests()).toHaveLength(1);
  });

  it("another receiving address: refused, nothing signed", async () => {
    state.payTo = "0x000000000000000000000000000000000000dEaD";
    const r = await verdict({ id: "AAPL" }, ctx());
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("is not the expected") });
    expect(paidRequests()).toHaveLength(0);
  });

  it("another token: refused", async () => {
    state.asset = "0x1111111111111111111111111111111111111111";
    try {
      const r = await verdict({ id: "AAPL" }, ctx());
      expect(r).toMatchObject({ isError: true, text: expect.stringContaining("is not USDC") });
    } finally {
      state.asset = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    }
  });

  it("rejected by the facilitator: the reason, and the budget released", async () => {
    state.onPayment = "reject";
    const c = ctx();
    const r = await verdict({ id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: "Payment rejected (nothing was charged): insufficient_funds" });
    expect(c.budget.spent).toBe(0n);
    // released: the whole session budget is available again
    expect(() => c.budget.reserve(c.budget.sessionCapAtomic)).not.toThrow();
  });

  it("an error answer after payment is not charged (x402 settles nothing on an error)", async () => {
    state.onPayment = "error";
    const c = ctx();
    const r = await verdict({ id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("findata API error 500 (nothing was charged)") });
    expect(c.budget.spent).toBe(0n);
  });

  it("no answer after the payment left: counted, the budgets only overestimate", async () => {
    const ledger = new MemoryLedger();
    const c = ctx({}, { ledger });
    let calls = 0;
    c.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls++;
      if (calls === 2) throw new Error("socket hang up");
      return fetch(input, init);
    }) as typeof fetch;
    const r = await verdict({ id: "AAPL" }, c);
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining("may have been settled") });
    expect(c.budget.spent).toBe(1000n);
    expect(ledger.spentToday()).toBe(1000n);
  });
});

describe("approval", () => {
  it("the user sees the amount, the address and the route before anything is signed", async () => {
    const prompts: PaymentPrompt[] = [];
    const c = ctx({}, {
      approve: async (p) => {
        prompts.push(p);
        expect(state.seen).toHaveLength(1); // only the unpaid request so far
        return { approved: true };
      },
    });
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(false);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ tool: "findata_get_company_report", route: "GET /company/AAPL/brief", atomic: 25000n, payTo: PAY_TO });
    expect(prompts[0].message).toBe(
      `Pay $0.025 in USDC on Base to findata (${PAY_TO}) for GET /company/AAPL/brief (findata_get_company_report detail=brief)? ` +
        "Spent so far: $0 of $1 this session, $0 of $2 today (UTC).",
    );
  });

  it("declined: nothing signed, nothing reserved", async () => {
    const c = ctx({}, { approve: async () => ({ approved: false, reason: "declined by the user" }) });
    const r = await brief({ id: "AAPL" }, c);
    expect(r).toEqual({ isError: true, text: "Payment not approved, nothing was paid: declined by the user" });
    expect(paidRequests()).toHaveLength(0);
    expect(() => c.budget.reserve(c.budget.sessionCapAtomic)).not.toThrow();
    // a decline is not cached: asking again asks again
    c.approve = AUTO_APPROVE;
    c.budget.release(c.budget.sessionCapAtomic);
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(false);
  });
});

describe("session cache", () => {
  it("the same call again: served from the cache, not paid twice, not even sent", async () => {
    const c = ctx();
    await brief({ id: "AAPL" }, c);
    const again = await brief({ id: "AAPL" }, c);
    expect(again.isError).toBe(false);
    expect(again.text).toContain('{"paid":true,"path":"/company/AAPL/brief"}');
    expect(again.text).toMatch(/served from this session's cache, already paid \$0\.025 at \d\d:\d\d:\d\d UTC: not charged again; session total \$0\.025 of \$1/);
    expect(state.seen).toHaveLength(2);
    expect(c.budget.spent).toBe(25000n);
  });

  it("identical calls at the same time: one payment", async () => {
    const c = ctx();
    const [a, b] = await Promise.all([
      brief({ id: "AAPL" }, c),
      brief({ id: "AAPL" }, c),
    ]);
    expect([a.isError, b.isError]).toEqual([false, false]);
    expect(paidRequests()).toHaveLength(1);
    expect(c.budget.spent).toBe(25000n);
  });

  it("other arguments: another call, paid", async () => {
    const c = ctx();
    await screen({ filters: { sector: "3571" } }, c);
    await screen({ filters: { sector: "7372" } }, c);
    expect(paidRequests()).toHaveLength(2);
  });

  it("an error is not cached: the next call tries again", async () => {
    const c = ctx();
    state.onPayment = "error";
    expect((await verdict({ id: "AAPL" }, c)).isError).toBe(true);
    state.onPayment = "settle";
    expect((await verdict({ id: "AAPL" }, c)).isError).toBe(false);
    expect(c.budget.spent).toBe(1000n);
  });
});

describe("anti-burst guard (detail=brief)", () => {
  it("beyond N distinct companies: refused before paying, screening suggested; the same company again passes", async () => {
    const c = ctx({ FINDATA_MAX_BRIEFS_PER_10_MIN: "2" });
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(false);
    expect((await brief({ id: "MSFT" }, c)).isError).toBe(false);
    const r = await brief({ id: "GOOG" }, c);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("already bought for 2 companies in the last 10 minutes (AAPL, MSFT; FINDATA_MAX_BRIEFS_PER_10_MIN=2)");
    expect(r.text).toContain("findata_screen_companies");
    expect(r.text).toContain("findata_get_company_report detail=brief was already bought");
    expect(paidRequests().map((s) => s.path)).toEqual(["/company/AAPL/brief", "/company/MSFT/brief"]);
    // "aapl": another request (not cached), the same company for the guard
    expect((await brief({ id: "aapl" }, c)).isError).toBe(false);
    // other tools are not guarded
    expect((await verdict({ id: "AAPL" }, c)).isError).toBe(false);
  });

  it("a payment that does not go through frees its place", async () => {
    const c = ctx({ FINDATA_MAX_BRIEFS_PER_10_MIN: "1" });
    state.onPayment = "reject";
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(true);
    state.onPayment = "settle";
    expect((await brief({ id: "MSFT" }, c)).isError).toBe(false);
  });
});

describe("without a wallet", () => {
  it("no key: the exact request to pay elsewhere, its price and address; nothing signed", async () => {
    const r = await verdict({ id: "AAPL" }, ctx({}, { withKey: false }));
    expect(r.isError).toBe(true);
    expect(r.text).toContain("no wallet: FINDATA_WALLET_PRIVATE_KEY is unset");
    expect(r.text).toContain(`  GET ${api.url}/company/AAPL/verdict\n`);
    expect(r.text).toContain(`It costs $0.001 in USDC on Base (eip155:8453), paid to ${PAY_TO} (findata's address`);
    expect(r.text).toContain("Or set FINDATA_WALLET_PRIVATE_KEY");
    expect(r.text).toMatch(/^findata_get_company_report detail=verdict is a paid call/);
    expect(r.text).toContain("Free tools: findata_resolve_company, findata_get_catalog.");
    expect(state.seen).toHaveLength(1);
  });

  it("a 402 that also offers Solana: names the Base option, not the Solana one", async () => {
    state.solana = true;
    const r = await verdict({ id: "AAPL" }, ctx({}, { withKey: false }));
    expect(r.text).toContain(`It costs $0.001 in USDC on Base (eip155:8453), paid to ${PAY_TO}`);
    expect(r.text).not.toContain(SOLANA_ACCEPT.payTo);
    expect(r.text).not.toContain("Do NOT pay this 402");
  });

  it("POST: the body to send too", async () => {
    const r = await screen({ limit: 5 }, ctx({}, { withKey: false }));
    expect(r.text).toContain(`  POST ${api.url}/screen\n  content-type: application/json, body: {"limit":5}`);
  });

  it("--no-wallet: the key is not even read, the server never pays", async () => {
    const c = ctx({}, { argv: ["--no-wallet"] });
    expect(c.cfg.privateKey).toBeUndefined();
    expect(c.payer).toBeUndefined();
    const r = await verdict({ id: "AAPL" }, c);
    expect(r.text).toContain("started with --no-wallet");
    expect(r.text).not.toContain("Or set FINDATA_WALLET_PRIVATE_KEY");
    expect(paidRequests()).toHaveLength(0);
  });

  it("a 402 naming another address: told not to pay it", async () => {
    state.payTo = "0x000000000000000000000000000000000000dEaD";
    const r = await verdict({ id: "AAPL" }, ctx({}, { withKey: false }));
    expect(r.text).toContain("Do NOT pay this 402");
    expect(r.text).not.toContain("make exactly this request");
  });
});

describe("a payment not made explains the API's offer (the 402's body)", () => {
  /** As the API writes it (api/src/services/unpaid-body.ts), for a bank's brief. */
  const OFFER = {
    error: "payment_required",
    message: "$0.025 in USDC on Base or Solana, paid with x402; nothing was charged.",
    status: 402,
    price_usd: "0.025",
    networks: ["Base", "Solana"],
    you_get: "Everything on one company in one call: verdict, health score, signals, latest financials, red flags.",
    company: { id: "us_JPM", name: "JPMorgan Chase & Co." },
    data_as_of: { period_end: "2026-09-30", form: "10-Q", filed: "2026-11-04" },
    keys: ["verdict", "health_score", "signals.altman_z"],
    unavailable: { "signals.altman_z": "financial_sector" },
    free: ["GET /company/us_JPM/preview", "GET /llms.txt"],
    pay_with: "any x402 client (e.g. @x402/fetch) pays what PAYMENT-REQUIRED asks; MCP: npx -y findata-x402-mcp",
  };
  const OFFER_LINES = [
    "The API's offer for this call (nothing was paid):",
    "  What this call returns ($0.025): Everything on one company in one call: verdict, health score, signals, latest financials, red flags.",
    "  Company: JPMorgan Chase & Co. (us_JPM); latest data on file: period ending 2026-09-30, 10-Q filed 2026-11-04.",
    "  Key fields: verdict, health_score, signals.altman_z.",
    "  Empty in the answer: signals.altman_z (financial_sector).",
    "  Free first: findata_resolve_company id=us_JPM (free).",
  ].join("\n");
  const withTools = (c: CallContext) => ({ ...c, tools: Object.values(byName) });

  beforeEach(() => {
    state.unpaid = OFFER;
  });

  it("no wallet: the request to pay elsewhere, then the offer", async () => {
    const r = await brief({ id: "AAPL" }, withTools(ctx({}, { withKey: false })));
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^findata_get_company_report detail=brief is a paid call/);
    expect(r.text.endsWith(`Free tools: findata_resolve_company, findata_get_catalog.\n${OFFER_LINES}`)).toBe(true);
  });

  it("a cap reached (per call, session) or the anti-burst guard: the refusal, then the offer", async () => {
    const perCall = await brief({ id: "AAPL" }, withTools(ctx({ FINDATA_MAX_USD_PER_CALL: "0.01" })));
    expect(perCall.text).toMatch(/above the per-call cap \$0\.01 \(FINDATA_MAX_USD_PER_CALL\)\n/);
    expect(perCall.text).toContain(OFFER_LINES);

    const session = await brief({ id: "AAPL" }, withTools(ctx({ FINDATA_MAX_USD_PER_SESSION: "0.02" })));
    expect(session.text).toMatch(/^Payment refused, nothing was signed: session budget reached/);
    expect(session.text).toContain(OFFER_LINES);

    const c = withTools(ctx({ FINDATA_MAX_BRIEFS_PER_10_MIN: "1" }));
    expect((await brief({ id: "AAPL" }, c)).isError).toBe(false);
    const burst = await brief({ id: "MSFT" }, c);
    expect(burst.text).toContain("already bought for 1 companies");
    expect(burst.text).toContain(OFFER_LINES);
    expect(paidRequests()).toHaveLength(1);
  });

  it("declined by the user: the decline, then the offer", async () => {
    const c = withTools(ctx({}, { approve: async () => ({ approved: false, reason: "declined by the user" }) }));
    const r = await brief({ id: "AAPL" }, c);
    expect(r).toEqual({ isError: true, text: `Payment not approved, nothing was paid: declined by the user\n${OFFER_LINES}` });
  });

  it("nothing of this server in it: no key, no wallet address, no MCP install line", async () => {
    const c = withTools(ctx({}, { approve: async () => ({ approved: false, reason: "declined by the user" }) }));
    const r = await brief({ id: "AAPL" }, c);
    expect(r.text).not.toContain(key.slice(2));
    expect(r.text.toLowerCase()).not.toContain(payer.toLowerCase());
    expect(r.text).not.toContain("npx");
  });

  it("a 402 failing this server's checks: refused without its offer", async () => {
    state.payTo = "0x000000000000000000000000000000000000dEaD";
    const paying = await brief({ id: "AAPL" }, withTools(ctx()));
    expect(paying.text).toContain("is not the expected");
    expect(paying.text).not.toContain("The API's offer");
    const noWallet = await brief({ id: "AAPL" }, withTools(ctx({}, { withKey: false })));
    expect(noWallet.text).toContain("Do NOT pay this 402");
    expect(noWallet.text).not.toContain("The API's offer");
  });

  it("a body that is not the API's offer: the refusal as before", async () => {
    state.unpaid = "Payment required";
    const r = await brief({ id: "AAPL" }, withTools(ctx({}, { approve: async () => ({ approved: false, reason: "declined by the user" }) })));
    expect(r.text).toBe("Payment not approved, nothing was paid: declined by the user");
  });
});
