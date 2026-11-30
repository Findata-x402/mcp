#!/usr/bin/env node
// Refreshes src/openapi.snapshot.json from the live API: the tool list the
// server falls back to when the API cannot be reached at startup. Run it
// before a release (`npm run snapshot`), then review the diff.
//   FINDATA_API_URL=https://api.example.com npm run snapshot
import { writeFileSync } from "node:fs";

const base = (process.env.FINDATA_API_URL ?? "https://api.findata-x402.com").replace(/\/+$/, "");
const res = await fetch(`${base}/openapi.json`, { headers: { accept: "application/json" } });
if (!res.ok) {
  console.error(`GET ${base}/openapi.json → ${res.status}`);
  process.exit(1);
}
const doc = await res.json();
// The tools come from the API's x-mcp grouping: an API without it would give no tool at all.
if (!doc["x-mcp-tools"] || !Object.values(doc.paths ?? {}).some((ops) => Object.values(ops).some((op) => op["x-mcp"]))) {
  console.error(`${base}/openapi.json has no x-mcp tools: this server needs an API that declares its tools`);
  process.exit(1);
}
const out = new URL("../src/openapi.snapshot.json", import.meta.url);
writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`${out.pathname}: ${Object.keys(doc.paths ?? {}).length} paths from ${base}`);
