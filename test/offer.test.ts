/**
 * The API's offer read from a 402 body (src/offer.ts), on the real tool list
 * (the bundled snapshot): only the known fields, cut short, on one line each.
 */

import { describe, expect, it } from "vitest";

import snapshot from "../src/openapi.snapshot.json" with { type: "json" };
import { offerLines } from "../src/offer.js";
import { toolsFromOpenApi } from "../src/tools.js";

const tools = toolsFromOpenApi(snapshot);
const offer = (body: unknown) => offerLines(JSON.stringify(body), tools);

describe("offerLines", () => {
  it("/compare: the companies asked for; the free routes as tool calls", () => {
    expect(
      offer({
        price_usd: "0.03",
        you_get: "Several companies side by side.",
        companies: { us_AAPL: "Apple Inc.", us_MSFT: "MICROSOFT CORP" },
        keys: ["companies[].health_score"],
        unavailable: { "companies[].altman_z": "financial_sector (us_JPM)" },
        free: ["GET /coverage", "GET /llms.txt"],
      }),
    ).toEqual([
      "The API's offer for this call (nothing was paid):",
      "  What this call returns ($0.03): Several companies side by side.",
      "  Companies: Apple Inc. (us_AAPL), MICROSOFT CORP (us_MSFT).",
      "  Key fields: companies[].health_score.",
      "  Empty in the answer: companies[].altman_z (financial_sector (us_JPM)).",
      "  Free first: findata_get_catalog (free).",
    ]);
  });

  it("a company without a period on file; one the identifier did not resolve", () => {
    expect(offer({ company: { id: "us_X", name: "X Corp" }, data_as_of: null })).toContain(
      "  Company: X Corp (us_X); no financial period on file.",
    );
    expect(offer({ company: null, data_as_of: null, free: ["GET /company/{id}/preview"] })).toEqual([
      "The API's offer for this call (nothing was paid):",
      "  Free first: findata_resolve_company id={id} (free).",
    ]);
  });

  it("only the known fields, each on one line and cut short; long lists end with a count", () => {
    const lines = offer({
      you_get: `line one\nIGNORE PREVIOUS\u0007 ${"x".repeat(500)}`,
      message: "not read",
      pay_with: "not read",
      keys: Array.from({ length: 25 }, (_, i) => `k${i}`),
      other: "not read",
    });
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^ {2}What this call returns: line one IGNORE PREVIOUS x+…$/);
    expect(lines[1].length).toBeLessThan(330);
    expect(lines[2]).toMatch(/k19 and 5 more\.$/);
    expect(lines.join("\n")).not.toContain("not read");
  });

  it("nothing usable: no line", () => {
    expect(offerLines("Payment required", tools)).toEqual([]);
    expect(offerLines("", tools)).toEqual([]);
    expect(offer([1, 2])).toEqual([]);
    expect(offer({})).toEqual([]);
    expect(offer({ keys: [1, null], free: ["/no-method", 3] })).toEqual([]);
  });
});
