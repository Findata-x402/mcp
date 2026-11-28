/**
 * Tools generated from the API's OpenAPI document — checked on the bundled
 * snapshot of the real one (src/openapi.snapshot.json, `npm run snapshot`).
 */

import { describe, expect, it } from "vitest";

import snapshot from "../src/openapi.snapshot.json" with { type: "json" };
import { buildRequest, snakeCase, toolsFromOpenApi } from "../src/tools.js";

const tools = toolsFromOpenApi(snapshot);
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

describe("toolsFromOpenApi (real document)", () => {
  it("one tool per data route, none for the self-description pages", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "compare_companies",
        "get_company_anomalies",
        "get_company_brief",
        "get_company_events",
        "get_company_financials",
        "get_company_health",
        "get_company_peers",
        "get_company_signals",
        "get_company_snapshot",
        "get_company_verdict",
        "get_coverage",
        "get_events_feed",
        "get_sector_ranking",
        "preview_company",
        "screen_companies",
      ].sort(),
    );
    expect(tools.some((t) => ["/", "/health", "/llms.txt", "/openapi.json"].includes(t.path))).toBe(false);
  });

  it("names are valid MCP tool names", () => {
    for (const t of tools) expect(t.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });

  it("every description starts with the price, then the API's own text", () => {
    expect(byName.get_coverage.description).toMatch(/^\[Free\] /);
    expect(byName.preview_company.description).toMatch(/^\[Free\] /);
    expect(byName.get_company_verdict.description).toMatch(/^\[Paid: \$0\.001 per call in USDC on Base/);
    expect(byName.get_company_verdict.description).toContain("START HERE");
    expect(byName.compare_companies.description).toMatch(/^\[Paid per call .*price in the description\]/);
  });

  it("input schemas: path params required, query params optional unless required, body fields for POST", () => {
    expect(byName.get_company_brief.inputSchema).toMatchObject({ type: "object", required: ["id"], additionalProperties: false });
    expect(byName.get_company_brief.inputSchema.properties.id).toMatchObject({ type: "string" });
    expect(byName.compare_companies.inputSchema.required).toEqual(["ids"]);
    expect(byName.get_sector_ranking.inputSchema.required).toEqual(["code"]);
    expect(Object.keys(byName.get_sector_ranking.inputSchema.properties)).toEqual(["code", "metric", "limit", "country"]);
    expect(byName.screen_companies.method).toBe("POST");
    expect(byName.screen_companies.bodyFields).toEqual(expect.arrayContaining(["filters", "limit", "sort_by"]));
  });
});

describe("buildRequest", () => {
  it("substitutes and encodes path params, appends query params, keeps commas readable", () => {
    expect(buildRequest(byName.get_company_brief, { id: "BRK B" })).toEqual({ pathAndQuery: "/company/BRK%20B/brief" });
    expect(buildRequest(byName.compare_companies, { ids: "AAPL,MSFT" }).pathAndQuery).toBe("/compare?ids=AAPL,MSFT");
    expect(buildRequest(byName.compare_companies, { ids: ["AAPL", "MSFT"] }).pathAndQuery).toBe("/compare?ids=AAPL,MSFT");
    expect(buildRequest(byName.get_sector_ranking, { code: "3571", limit: 5 }).pathAndQuery).toBe("/sector/3571/ranking?limit=5");
  });

  it("a POST carries its fields in a JSON body", () => {
    expect(buildRequest(byName.screen_companies, { limit: 3, filters: { min_health_score: 70 } })).toEqual({
      pathAndQuery: "/screen",
      body: JSON.stringify({ filters: { min_health_score: 70 }, limit: 3 }),
    });
  });

  it("refuses a missing required argument or an unknown one", () => {
    expect(() => buildRequest(byName.get_company_brief, {})).toThrow(/missing required argument: id/);
    expect(() => buildRequest(byName.get_company_brief, { id: "AAPL", evil: "x" })).toThrow(/unknown argument/);
  });
});

it("snakeCase", () => {
  expect(snakeCase("getCompanyVerdict")).toBe("get_company_verdict");
  expect(snakeCase("getSectorRanking")).toBe("get_sector_ranking");
});
