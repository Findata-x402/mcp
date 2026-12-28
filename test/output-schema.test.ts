/**
 * outputSchema and structuredContent (issue #135): a tool announces the 200
 * schemas of /openapi.json only for the routes the API checks against
 * reference answers, and every reference answer must pass the schema its tool
 * announces — validated as an MCP client does (the SDK's own validator).
 *
 * The reference answers and the document they go with are the API's
 * (api/test/contract/), read in place: in this monorepo only. The public copy
 * of this package has no api/ and skips that part.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

import snapshot from "../src/openapi.snapshot.json" with { type: "json" };
import { OUTPUT_ROUTES, toolsFromOpenApi, type ToolDef } from "../src/tools.js";

const CONTRACT = fileURLToPath(new URL("../../api/test/contract/", import.meta.url));
const inMonorepo = existsSync(`${CONTRACT}docs/openapi.json`);

type Golden = { file: string; request: string; status: number; body: unknown };

function goldens(): Golden[] {
  return ["responses", "postgres"].flatMap((dir) =>
    readdirSync(`${CONTRACT}${dir}`)
      .filter((f) => f.endsWith(".json"))
      .map((f) => ({ file: `${dir}/${f}`, ...JSON.parse(readFileSync(`${CONTRACT}${dir}/${f}`, "utf8")) })),
  );
}

/** "GET /company/AAPL/verdict?x=1" → the tool and route serving it. */
function routeOf(tools: ToolDef[], request: string) {
  const [method, url] = request.split(" ");
  const path = url.split("?")[0];
  for (const tool of tools) {
    for (const op of tool.operations) {
      const pattern = new RegExp(`^${op.path.replace(/\{\w+\}/g, "[^/]+")}$`);
      if (op.method === method && pattern.test(path)) return { tool, key: `${op.method} ${op.path}` };
    }
  }
  return null;
}

describe("outputSchema on the bundled document", () => {
  const tools = toolsFromOpenApi(snapshot);
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  it("declared by the tools whose every route has reference answers, none other", () => {
    expect(tools.filter((t) => t.outputSchema).map((t) => t.name)).toEqual([
      "findata_get_company_report",
      "findata_compare_companies",
      "findata_screen_companies",
      "findata_list_events",
    ]);
    for (const t of tools) {
      const covered = t.operations.every((o) => OUTPUT_ROUTES.has(`${o.method} ${o.path}`));
      expect(!!t.outputSchema, t.name).toBe(covered);
    }
  });

  it("the route's own 200 schema from the document, or any of them for a tool serving several", () => {
    const screen = byName.findata_screen_companies;
    const doc = snapshot as unknown as { paths: Record<string, Record<string, { responses: Record<string, { content: Record<string, { schema: unknown }> }> }>> };
    expect(screen.outputSchema).toEqual(doc.paths["/screen"].post.responses["200"].content["application/json"].schema);
    const report = byName.findata_get_company_report.outputSchema!;
    expect(report.type).toBe("object");
    expect(report.anyOf).toHaveLength(8);
    expect(byName.findata_list_events.outputSchema!.anyOf).toHaveLength(2);
  });
});

describe.skipIf(!inMonorepo)("every reference answer of the API passes its tool's outputSchema", () => {
  const doc = inMonorepo ? JSON.parse(readFileSync(`${CONTRACT}docs/openapi.json`, "utf8")) : {};
  const tools = toolsFromOpenApi(doc);
  const all = inMonorepo ? goldens().filter((g) => g.status === 200) : [];
  const validator = new AjvJsonSchemaValidator();

  it("OUTPUT_ROUTES = the routes with reference answers", () => {
    const routes = new Set(all.map((g) => routeOf(tools, g.request)?.key ?? `unbound: ${g.request}`));
    expect([...routes].sort()).toEqual([...OUTPUT_ROUTES].sort());
  });

  it.each(all.map((g) => [g.file, g] as const))("%s", (_file, golden) => {
    const route = routeOf(tools, golden.request);
    expect(route?.tool.outputSchema, golden.request).toBeDefined();
    const result = validator.getValidator(route!.tool.outputSchema!)(golden.body);
    expect(result.errorMessage).toBeUndefined();
    expect(result.valid).toBe(true);
  });

  it("a wrong answer does not pass (the check is real)", () => {
    const verdict = all.find((g) => g.request.includes("/verdict"))!;
    const report = routeOf(tools, verdict.request)!.tool;
    const broken = { ...(verdict.body as Record<string, unknown>), id: 42 };
    expect(validator.getValidator(report.outputSchema!)(broken).valid).toBe(false);
  });
});
