/**
 * MCP tools generated from the API's OpenAPI document — pure, unit-tested.
 *
 * The API describes itself (GET /openapi.json, built from the same catalog as
 * its 402s): one tool per data operation, its description written for a model
 * and prefixed with its price, its input schema made of the path and query
 * parameters (plus the JSON body's fields for a POST). A route added to the API
 * becomes a tool without a new release of this package.
 */

export type JsonSchema = Record<string, unknown>;

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, JsonSchema>; required: string[]; additionalProperties: false };
  method: "GET" | "POST";
  path: string; // OpenAPI template, e.g. /company/{id}/brief
  pathParams: string[];
  queryParams: string[];
  bodyFields: string[];
  /** Price as the API announces it ("$0.001", "variable — see description"), null = free. */
  price: string | null;
};

/** Self-description and liveness pages: not data, not tools. */
const NOT_TOOLS = new Set(["/", "/llms.txt", "/openapi.json", "/health"]);

/** Nicer names than the operationId would give. */
const RENAME: Record<string, string> = {
  getCompare: "compare_companies",
  postScreen: "screen_companies",
  getEvents: "get_events_feed",
  getCompanyPreview: "preview_company",
};

/** getCompanyVerdict → get_company_verdict */
export function snakeCase(operationId: string): string {
  return operationId
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
}

type OpenApiParam = { name?: string; in?: string; required?: boolean; description?: string; schema?: JsonSchema; example?: unknown };
type OpenApiOp = {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: OpenApiParam[];
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
  "x-x402"?: { price?: string };
};

/** "$0.001" → "$0.001 per call"; dynamic prices are explained in the description itself. */
function priceLine(price: string | null): string {
  if (price === null) return "[Free]";
  return /^\$\d/.test(price)
    ? `[Paid: ${price} per call in USDC on Base, from your wallet via x402]`
    : "[Paid per call in USDC on Base, from your wallet via x402: price in the description]";
}

/**
 * One ToolDef per data operation of the document.
 *
 * @param doc - The API's OpenAPI 3.1 document.
 */
export function toolsFromOpenApi(doc: unknown): ToolDef[] {
  const paths = ((doc as { paths?: Record<string, Record<string, OpenApiOp>> } | null)?.paths ?? {});
  const tools: ToolDef[] = [];
  for (const [path, operations] of Object.entries(paths)) {
    if (NOT_TOOLS.has(path)) continue;
    for (const [rawMethod, op] of Object.entries(operations ?? {})) {
      const method = rawMethod.toUpperCase();
      if ((method !== "GET" && method !== "POST") || !op || typeof op !== "object") continue;
      const opId = op.operationId ?? `${rawMethod}${path.replace(/[^A-Za-z0-9]+/g, "_")}`;
      const name = RENAME[opId] ?? snakeCase(opId);
      const price = op["x-x402"]?.price ?? null;

      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      const pathParams: string[] = [];
      const queryParams: string[] = [];
      for (const p of op.parameters ?? []) {
        if (!p.name || (p.in !== "path" && p.in !== "query")) continue;
        const schema: JsonSchema = { ...(p.schema ?? { type: "string" }) };
        if (p.description && !schema.description) schema.description = p.description;
        if (p.example !== undefined && p.example !== null && !schema.examples) schema.examples = [p.example];
        properties[p.name] = schema;
        if (p.in === "path") pathParams.push(p.name);
        else queryParams.push(p.name);
        if (p.required || p.in === "path") required.push(p.name);
      }

      const bodyFields: string[] = [];
      const body = op.requestBody?.content?.["application/json"]?.schema as
        | { properties?: Record<string, JsonSchema>; required?: string[] }
        | undefined;
      for (const [field, schema] of Object.entries(body?.properties ?? {})) {
        if (field in properties) continue; // a query/path parameter wins
        properties[field] = schema;
        bodyFields.push(field);
        if (body?.required?.includes(field)) required.push(field);
      }

      const text = op.description ?? op.summary ?? `${method} ${path}`;
      tools.push({
        name,
        title: op.summary ?? name.replace(/_/g, " "),
        description: `${priceLine(price)} ${text}`,
        inputSchema: { type: "object", properties, required, additionalProperties: false },
        method: method as "GET" | "POST",
        path,
        pathParams,
        queryParams,
        bodyFields,
        price,
      });
    }
  }
  return tools;
}

/**
 * The request a tool call makes: path parameters substituted (URL-encoded),
 * query parameters appended, body fields in a JSON body. Arguments that are
 * not in the tool's schema are refused.
 *
 * @throws Error on a missing required argument or an unknown one.
 */
export function buildRequest(
  tool: ToolDef,
  args: Record<string, unknown> = {},
): { pathAndQuery: string; body?: string } {
  const known = new Set([...tool.pathParams, ...tool.queryParams, ...tool.bodyFields]);
  const unknown = Object.keys(args).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(", ")}`);
  for (const r of tool.inputSchema.required) {
    if (args[r] === undefined || args[r] === null || args[r] === "") throw new Error(`missing required argument: ${r}`);
  }
  let path = tool.path;
  for (const p of tool.pathParams) path = path.replace(`{${p}}`, encodeURIComponent(String(args[p])));
  const query = new URLSearchParams();
  for (const q of tool.queryParams) {
    const v = args[q];
    if (v === undefined || v === null || v === "") continue;
    query.set(q, Array.isArray(v) ? v.join(",") : String(v));
  }
  // Keep comma lists readable (ids=AAPL,MSFT): the API splits on commas either way.
  const qs = query.toString().replace(/%2C/gi, ",");
  const pathAndQuery = qs ? `${path}?${qs}` : path;
  if (tool.method !== "POST") return { pathAndQuery };
  const body: Record<string, unknown> = {};
  for (const f of tool.bodyFields) if (args[f] !== undefined) body[f] = args[f];
  return { pathAndQuery, body: JSON.stringify(body) };
}
