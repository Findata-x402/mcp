/**
 * MCP tools generated from the API's OpenAPI document — pure, unit-tested.
 *
 * The API says which tool serves each route (`x-mcp` on the operation) and
 * describes its tools (`x-mcp-tools`): a handful of tools, each serving
 * several routes, picked by a selector argument (`detail`, `mode`) or, without
 * one, by the arguments given (`id` → one company, none → everyone). Each
 * tool's description starts with its prices, per option. A route the API binds
 * to a tool reaches MCP clients without a new release of this package; a route
 * it does not bind is not exposed.
 */

export type JsonSchema = Record<string, unknown>;

/** One API route served by a tool. */
export type Operation = {
  method: "GET" | "POST";
  path: string; // OpenAPI template, e.g. /company/{id}/brief
  /** Value of the tool's selector argument that picks this route. */
  select?: string;
  /** First sentence of the route's description. */
  summary: string;
  pathParams: string[];
  queryParams: string[];
  bodyFields: string[];
  /** Arguments this route requires. */
  required: string[];
  /** Price as the API announces it ("$0.001", "variable — see description"), null = free. */
  price: string | null;
};

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, JsonSchema>; required: string[]; additionalProperties: false };
  /** The argument that picks the route, when the tool has one. */
  selector?: string;
  operations: Operation[];
  /** At least one of its routes is paid. */
  paid: boolean;
};

type OpenApiParam = { name?: string; in?: string; required?: boolean; description?: string; schema?: JsonSchema; example?: unknown };
type OpenApiOp = {
  description?: string;
  summary?: string;
  parameters?: OpenApiParam[];
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
  "x-x402"?: { price?: string };
  "x-mcp"?: { tool?: string; select?: string };
};
type McpToolMeta = { title?: string; description?: string; selector?: { name?: string; description?: string } };

const firstSentence = (text: string) => (/^.*?[.!?](\s|$)/.exec(text)?.[0] ?? text).trim();

/** "$0.025" → "$0.025"; a dynamic price → "variable"; free → "free". */
const priceLabel = (price: string | null) => (price === null ? "free" : /^\$\d/.test(price) ? price : "variable (see its description)");

/** How a call is named to the user: "findata_get_company_report detail=brief", or the tool alone. */
export function callName(tool: ToolDef, op: Operation): string {
  return tool.selector && op.select ? `${tool.name} ${tool.selector}=${op.select}` : tool.name;
}

/** How an operation is named in messages and descriptions: "detail=brief", or its route. */
export function optionName(tool: ToolDef, op: Operation): string {
  return tool.selector && op.select ? `${tool.selector}=${op.select}` : `${op.method} ${op.path}`;
}

/** The properties and required arguments of one OpenAPI operation. */
function readOperation(method: "GET" | "POST", path: string, op: OpenApiOp) {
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
  const operation: Operation = {
    method,
    path,
    select: op["x-mcp"]?.select,
    summary: firstSentence(op.description ?? op.summary ?? `${method} ${path}`),
    pathParams,
    queryParams,
    bodyFields,
    required,
    price: op["x-x402"]?.price ?? null,
  };
  return { operation, properties };
}

/** One schema for an argument several routes share: bounds kept only where they agree. */
function mergeSchemas(entries: Array<{ label: string; schema: JsonSchema }>): JsonSchema {
  const [first] = entries;
  if (entries.every((e) => JSON.stringify(e.schema) === JSON.stringify(first.schema))) return { ...first.schema };
  const merged: JsonSchema = { ...first.schema };
  for (const bound of ["minimum", "maximum", "maxLength", "minLength"]) {
    if (!entries.every((e) => e.schema[bound] === first.schema[bound])) delete merged[bound];
  }
  const descriptions = entries.map((e) => e.schema.description).filter((d): d is string => typeof d === "string");
  if (new Set(descriptions).size > 1) merged.description = entries.map((e) => `${e.label}: ${e.schema.description ?? "-"}`).join("; ");
  const ranges = entries.filter((e) => e.schema.maximum !== undefined).map((e) => `${e.label} at most ${e.schema.maximum}`);
  if (merged.maximum === undefined && ranges.length) merged.description = `${merged.description ?? ""} (${ranges.join(", ")})`.trim();
  return merged;
}

/**
 * The tools of the document, in the order the API describes them.
 *
 * @param doc - The API's OpenAPI 3.1 document, with x-mcp / x-mcp-tools.
 */
export function toolsFromOpenApi(doc: unknown): ToolDef[] {
  const d = (doc ?? {}) as { paths?: Record<string, Record<string, OpenApiOp>>; "x-mcp-tools"?: Record<string, McpToolMeta> };
  const metas = d["x-mcp-tools"] ?? {};
  const grouped = new Map<string, Array<{ operation: Operation; properties: Record<string, JsonSchema> }>>();
  for (const name of Object.keys(metas)) grouped.set(name, []);
  for (const [path, operations] of Object.entries(d.paths ?? {})) {
    for (const [rawMethod, op] of Object.entries(operations ?? {})) {
      const method = rawMethod.toUpperCase();
      const toolName = op?.["x-mcp"]?.tool;
      if ((method !== "GET" && method !== "POST") || !toolName || !/^[a-z][a-z0-9_]{0,63}$/.test(toolName)) continue;
      if (!grouped.has(toolName)) grouped.set(toolName, []);
      grouped.get(toolName)!.push(readOperation(method, path, op));
    }
  }

  const tools: ToolDef[] = [];
  for (const [name, members] of grouped) {
    if (!members.length) continue;
    const meta = metas[name] ?? {};
    const selectorName = meta.selector?.name;
    const operations = members.map((m) => m.operation);
    // A selector needs a distinct value on every route; otherwise the tool cannot pick one.
    const selector =
      selectorName && operations.every((o) => o.select) && new Set(operations.map((o) => o.select)).size === operations.length
        ? selectorName
        : undefined;
    const draft: ToolDef = {
      name,
      title: meta.title ?? name.replace(/_/g, " "),
      description: "",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      selector,
      operations,
      paid: operations.some((o) => o.price !== null),
    };

    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    if (selector) {
      properties[selector] = {
        type: "string",
        enum: operations.map((o) => o.select),
        description:
          `${meta.selector?.description ?? "Which option"}: ` +
          operations.map((o) => `${o.select} (${priceLabel(o.price)}): ${o.summary}`).join(" | "),
      };
      required.push(selector);
    }
    const argNames = [...new Set(members.flatMap((m) => Object.keys(m.properties)))];
    for (const arg of argNames) {
      const using = members.filter((m) => arg in m.properties);
      const schema = mergeSchemas(using.map((m) => ({ label: optionName(draft, m.operation), schema: m.properties[arg] })));
      if (using.length < members.length) {
        const others = members.filter((m) => !(arg in m.properties));
        const note = selector
          ? `only for ${selector}=${using.map((m) => m.operation.select).join(", ")}`
          : `give it for ${using.map((m) => `${m.operation.method} ${m.operation.path}`).join(", ")}; ` +
            `omit it for ${others.map((m) => `${m.operation.method} ${m.operation.path}`).join(", ")}`;
        schema.description = `${schema.description ?? ""} (${note})`.trim();
      } else if (using.every((m) => m.operation.required.includes(arg))) {
        required.push(arg);
      }
      properties[arg] = schema;
    }

    const prices = operations.map((o) => (operations.length > 1 ? `${optionName(draft, o)} ${priceLabel(o.price)}` : priceLabel(o.price)));
    const priceLine = !draft.paid
      ? "[Free]"
      : `[Paid per call in USDC on Base via x402, from your wallet, after your approval (the only side effect; errors and repeats within the hour cost nothing): ${prices.join(", ")}]`;
    draft.description = `${priceLine} ${meta.description ?? operations.map((o) => o.summary).join(" ")}`;
    draft.inputSchema = { type: "object", properties, required, additionalProperties: false };
    tools.push(draft);
  }
  return tools;
}

export type BuiltRequest = { op: Operation; pathAndQuery: string; body?: string };

const given = (v: unknown) => v !== undefined && v !== null && v !== "";

/**
 * The request a tool call makes: the route its arguments pick, path parameters
 * substituted (URL-encoded), query parameters appended, body fields in a JSON
 * body. An argument the tool does not know, or that the picked route does not
 * take, is refused — never silently dropped.
 *
 * @throws Error on a missing, unknown or misplaced argument.
 */
export function buildRequest(tool: ToolDef, args: Record<string, unknown> = {}): BuiltRequest {
  const unknown = Object.keys(args).filter((k) => !(k in tool.inputSchema.properties));
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(", ")}`);

  let candidates = tool.operations;
  if (tool.selector) {
    const value = args[tool.selector];
    const values = tool.operations.map((o) => o.select).join(", ");
    if (!given(value)) throw new Error(`missing required argument: ${tool.selector} (one of: ${values})`);
    candidates = tool.operations.filter((o) => o.select === value);
    if (!candidates.length) throw new Error(`${tool.selector}=${String(value)} is not one of: ${values}`);
  }
  // Without a selector, the route whose path parameters are all given, the most specific first.
  const op = [...candidates]
    .filter((o) => o.pathParams.every((p) => given(args[p])))
    .sort((a, b) => b.pathParams.length - a.pathParams.length)[0];
  if (!op) {
    const missing = candidates[0].pathParams.filter((p) => !given(args[p]));
    throw new Error(`missing required argument: ${missing.join(", ")}`);
  }

  const accepted = new Set([...op.pathParams, ...op.queryParams, ...op.bodyFields]);
  const misplaced = Object.keys(args).filter((k) => k !== tool.selector && given(args[k]) && !accepted.has(k));
  if (misplaced.length) throw new Error(`argument(s) ${misplaced.join(", ")} do not apply to ${optionName(tool, op)}`);
  for (const r of op.required) {
    if (!given(args[r])) throw new Error(`missing required argument: ${r}`);
  }

  let path = op.path;
  for (const p of op.pathParams) path = path.replace(`{${p}}`, encodeURIComponent(String(args[p])));
  const query = new URLSearchParams();
  for (const q of op.queryParams) {
    const v = args[q];
    if (!given(v)) continue;
    query.set(q, Array.isArray(v) ? v.join(",") : String(v));
  }
  // Keep comma lists readable (ids=AAPL,MSFT): the API splits on commas either way.
  const qs = query.toString().replace(/%2C/gi, ",");
  const pathAndQuery = qs ? `${path}?${qs}` : path;
  if (op.method !== "POST") return { op, pathAndQuery };
  const body: Record<string, unknown> = {};
  for (const f of op.bodyFields) if (args[f] !== undefined) body[f] = args[f];
  return { op, pathAndQuery, body: JSON.stringify(body) };
}

/** Every option of every tool with its price and route: what findata_get_catalog adds to the coverage. */
export function catalogOf(tools: ToolDef[]): Array<Record<string, string | null>> {
  return tools.flatMap((t) =>
    t.operations.map((o) => ({
      tool: t.name,
      option: t.selector && o.select ? `${t.selector}=${o.select}` : null,
      route: `${o.method} ${o.path}`,
      price: o.price === null ? "free" : o.price,
      what: o.summary,
    })),
  );
}
