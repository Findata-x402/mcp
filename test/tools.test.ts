/**
 * Tools generated from the API's OpenAPI document — checked on the bundled
 * snapshot of the real one (src/openapi.snapshot.json, `npm run snapshot`),
 * which carries the API's x-mcp grouping of routes into tools.
 */

import { describe, expect, it } from "vitest";

import snapshot from "../src/openapi.snapshot.json" with { type: "json" };
import { buildRequest, catalogOf, toolsFromOpenApi } from "../src/tools.js";

const tools = toolsFromOpenApi(snapshot);
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
const report = byName.findata_get_company_report;
const compare = byName.findata_compare_companies;
const events = byName.findata_list_events;

describe("toolsFromOpenApi (real document)", () => {
  it("a handful of tools serving every data route, in the API's order", () => {
    expect(tools.map((t) => t.name)).toEqual([
      "findata_resolve_company",
      "findata_get_catalog",
      "findata_get_company_report",
      "findata_compare_companies",
      "findata_screen_companies",
      "findata_list_events",
      "findata_get_crypto_treasuries",
    ]);
    expect(tools.flatMap((t) => t.operations).length).toBe(17);
    expect(tools.flatMap((t) => t.operations.map((o) => o.path))).not.toEqual(
      expect.arrayContaining(["/", "/health", "/llms.txt", "/openapi.json"]),
    );
  });

  it("names are valid MCP tool names, prefixed", () => {
    for (const t of tools) expect(t.name).toMatch(/^findata_[a-z0-9_]{1,56}$/);
  });

  it("free tools say so; paid ones start with their price per option", () => {
    expect(byName.findata_resolve_company).toMatchObject({ paid: false, description: expect.stringMatching(/^\[Free\] /) });
    expect(byName.findata_get_catalog.paid).toBe(false);
    expect(report.paid).toBe(true);
    expect(report.description).toMatch(
      /^\[Paid per call in USDC on Base via x402, from your wallet, after your approval \(the only side effect; errors and repeats within the hour cost nothing\): detail=verdict \$0\.001, detail=snapshot \$0\.005, .*detail=brief \$0\.025\] Fundamentals of ONE company/,
    );
    expect(compare.description).toContain("mode=compare variable (see its description)");
    expect(byName.findata_screen_companies.description).toMatch(/^\[Paid per call .*: \$0\.02\] Find S&P 500 companies/);
    expect(events.description).toContain("GET /company/{id}/events $0.005, GET /events $0.01");
  });

  it("the selector: required, an enum of the options, each with its price and what it returns", () => {
    expect(report.selector).toBe("detail");
    expect(report.inputSchema.required).toEqual(["detail", "id"]);
    const detail = report.inputSchema.properties.detail as { enum: string[]; description: string };
    expect(detail.enum).toEqual(["verdict", "snapshot", "financials", "health", "anomalies", "signals", "brief"]);
    expect(detail.description).toMatch(/verdict \(\$0\.001\): START HERE/);
    expect(detail.description).toMatch(/brief \(\$0\.025\): Everything on one company in one call/);
  });

  it("an argument some options take only: optional, and the description says which", () => {
    const periodType = report.inputSchema.properties.period_type as { description: string; enum: string[] };
    expect(periodType.enum).toEqual(["annual", "quarterly", "ttm"]);
    expect(periodType.description).toMatch(/\(only for detail=financials\)$/);
    expect(compare.inputSchema.required).toEqual(["mode"]);
    expect((compare.inputSchema.properties.ids as { description: string }).description).toMatch(/only for mode=compare/);
    expect((compare.inputSchema.properties.code as { description: string }).description).toMatch(/only for mode=sector_ranking/);
  });

  it("without a selector: an argument the routes disagree on keeps no false bound", () => {
    expect(events.selector).toBeUndefined();
    expect(events.inputSchema.required).toEqual([]);
    expect((events.inputSchema.properties.id as { description: string }).description).toMatch(
      /give it for GET \/company\/\{id\}\/events; omit it for GET \/events/,
    );
    const limit = events.inputSchema.properties.limit as { maximum?: number; minimum?: number; description: string };
    expect(limit.maximum).toBeUndefined(); // 200 for one company, 500 for the feed
    expect(limit.minimum).toBe(1);
    expect(limit.description).toMatch(/at most 200.*at most 500/);
  });

  it("POST: the body fields are arguments", () => {
    const screen = byName.findata_screen_companies;
    expect(screen.operations[0].method).toBe("POST");
    expect(screen.operations[0].bodyFields).toEqual(expect.arrayContaining(["filters", "limit", "sort_by"]));
  });

  it("a document without x-mcp gives no tool (the server then uses its bundled copy)", () => {
    const bare = JSON.parse(JSON.stringify(snapshot));
    delete bare["x-mcp-tools"];
    for (const ops of Object.values(bare.paths) as Array<Record<string, Record<string, unknown>>>) {
      for (const op of Object.values(ops)) delete op["x-mcp"];
    }
    expect(toolsFromOpenApi(bare)).toEqual([]);
    expect(toolsFromOpenApi(null)).toEqual([]);
  });

  it("a selector the routes do not fill is not used (no route could be picked)", () => {
    const doc = {
      "x-mcp-tools": { findata_x: { title: "x", description: "x", selector: { name: "detail", description: "d" } } },
      paths: {
        "/a": { get: { "x-mcp": { tool: "findata_x", select: "a" } } },
        "/b": { get: { "x-mcp": { tool: "findata_x" } } },
      },
    };
    expect(toolsFromOpenApi(doc)[0].selector).toBeUndefined();
  });
});

describe("buildRequest", () => {
  it("picks the route by the selector, encodes path params, appends query params", () => {
    expect(buildRequest(report, { detail: "brief", id: "BRK B" })).toMatchObject({ pathAndQuery: "/company/BRK%20B/brief" });
    expect(buildRequest(report, { detail: "financials", id: "AAPL", period_type: "ttm" }).pathAndQuery).toBe(
      "/company/AAPL/financials?period_type=ttm",
    );
    expect(buildRequest(compare, { mode: "compare", ids: "AAPL,MSFT" }).pathAndQuery).toBe("/compare?ids=AAPL,MSFT");
    expect(buildRequest(compare, { mode: "compare", ids: ["AAPL", "MSFT"] }).pathAndQuery).toBe("/compare?ids=AAPL,MSFT");
    expect(buildRequest(compare, { mode: "sector_ranking", code: "3571", limit: 5 }).pathAndQuery).toBe("/sector/3571/ranking?limit=5");
    expect(buildRequest(compare, { mode: "peers", id: "AAPL" }).op.path).toBe("/company/{id}/peers");
  });

  it("without a selector: the route whose path params are given, the most specific first", () => {
    expect(buildRequest(events, { id: "AAPL", min_severity: "high" }).pathAndQuery).toBe("/company/AAPL/events?min_severity=high");
    expect(buildRequest(events, { min_severity: "high" }).pathAndQuery).toBe("/events?min_severity=high");
    expect(buildRequest(events, {}).pathAndQuery).toBe("/events");
  });

  it("a POST carries its fields in a JSON body", () => {
    expect(buildRequest(byName.findata_screen_companies, { limit: 3, filters: { health_score_min: 70 } })).toMatchObject({
      pathAndQuery: "/screen",
      body: JSON.stringify({ filters: { health_score_min: 70 }, limit: 3 }),
    });
  });

  it("refuses: a missing selector or one not offered, a missing argument, an unknown one, one the option does not take", () => {
    expect(() => buildRequest(report, { id: "AAPL" })).toThrow(/missing required argument: detail \(one of: verdict, snapshot/);
    expect(() => buildRequest(report, { detail: "everything", id: "AAPL" })).toThrow(/detail=everything is not one of/);
    expect(() => buildRequest(report, { detail: "brief" })).toThrow(/missing required argument: id/);
    expect(() => buildRequest(report, { detail: "brief", id: "AAPL", evil: "x" })).toThrow(/unknown argument\(s\): evil/);
    expect(() => buildRequest(report, { detail: "brief", id: "AAPL", period_type: "ttm" })).toThrow(
      /argument\(s\) period_type do not apply to detail=brief/,
    );
    expect(() => buildRequest(compare, { mode: "compare" })).toThrow(/missing required argument: ids/);
    expect(() => buildRequest(compare, { mode: "peers", id: "AAPL", metric: "roe" })).toThrow(/metric do not apply to mode=peers/);
  });
});

it("catalogOf: every option with its route and price", () => {
  const catalog = catalogOf(tools);
  expect(catalog).toHaveLength(17);
  expect(catalog).toContainEqual(
    expect.objectContaining({ tool: "findata_get_company_report", option: "detail=verdict", route: "GET /company/{id}/verdict", price: "$0.001" }),
  );
  expect(catalog).toContainEqual(expect.objectContaining({ tool: "findata_resolve_company", option: null, price: "free" }));
  expect(catalog).toContainEqual(expect.objectContaining({ tool: "findata_list_events", route: "GET /events", price: "$0.01" }));
});

it("findata_get_crypto_treasuries: a free view and a paid one, the asset only for the paid one", () => {
  const crypto = byName.findata_get_crypto_treasuries;
  expect(crypto.paid).toBe(true);
  expect(crypto.description).toContain("view=universe free, view=treasuries $0.02");
  expect(crypto.inputSchema.required).toEqual(["view"]);
  expect(buildRequest(crypto, { view: "universe" }).pathAndQuery).toBe("/crypto/universe");
  expect(buildRequest(crypto, { view: "treasuries", asset: "BTC", limit: 10 }).pathAndQuery).toBe("/crypto/treasuries?asset=BTC&limit=10");
  expect(() => buildRequest(crypto, { view: "treasuries" })).toThrow("missing required argument: asset");
  expect(() => buildRequest(crypto, { view: "universe", asset: "BTC" })).toThrow("do not apply to view=universe");
});
