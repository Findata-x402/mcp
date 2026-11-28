#!/usr/bin/env node
// Refreshes src/openapi.snapshot.json from the live API: the tool list the
// server falls back to when the API cannot be reached at startup. Run it
// before a release (`npm run snapshot`), then review the diff.
//   FINDATA_API_URL=https://api.example.com npm run snapshot
import { writeFileSync } from "node:fs";

const base = (process.env.FINDATA_API_URL ?? "https://api.findata-x4012.com").replace(/\/+$/, "");
const res = await fetch(`${base}/openapi.json`, { headers: { accept: "application/json" } });
if (!res.ok) {
  console.error(`GET ${base}/openapi.json → ${res.status}`);
  process.exit(1);
}
const doc = await res.json();
const out = new URL("../src/openapi.snapshot.json", import.meta.url);
writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`${out.pathname}: ${Object.keys(doc.paths ?? {}).length} paths from ${base}`);
