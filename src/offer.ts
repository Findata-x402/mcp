/**
 * What a paid call would have returned, read from the body of the API's 402 —
 * so that a call this server does not pay (no wallet, a cap reached, the user
 * declining) is explained, not just refused: the price, what the route
 * returns, the company the identifier resolved to and how recent its data is,
 * the key fields and those that will stay empty for it, and the free tools to
 * use first. Pure, unit-tested.
 *
 * Only the fields below are read, each one cut short and on one line: the body
 * is the API's offer (public catalog text, names, dates, codes — never a
 * figure), and nothing of this server (wallet, key, caps) is added to it.
 */

import { toolCallFor, type ToolDef } from "./tools.js";

const MAX_TEXT = 300;
const MAX_ITEMS = 20;

/** One line, no control character, at most `max` characters. */
function clean(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** "a, b, c" — at most MAX_ITEMS, then "and N more". */
function list(items: string[]): string {
  const shown = items.slice(0, MAX_ITEMS);
  return items.length > shown.length ? `${shown.join(", ")} and ${items.length - shown.length} more` : shown.join(", ");
}

/**
 * The lines explaining a 402's offer, or [] when its body says nothing usable
 * (not JSON, or not the API's 402 body).
 *
 * @param raw - The 402's body, as received.
 * @param tools - The tools of this server: the free routes the API suggests are named as tool calls.
 */
export function offerLines(raw: string, tools: ToolDef[]): string[] {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(body)) return [];
  const lines: string[] = [];

  const price = clean(body.price_usd, 20);
  const youGet = clean(body.you_get);
  if (youGet) lines.push(`What this call returns${price ? ` ($${price.replace(/^\$/, "")})` : ""}: ${youGet}`);

  const company = isRecord(body.company) ? body.company : null;
  const id = clean(company?.id, 40);
  const name = clean(company?.name, 120);
  const asOf = isRecord(body.data_as_of) ? body.data_as_of : null;
  const periodEnd = clean(asOf?.period_end, 20);
  if (id) {
    let line = `Company: ${name ? `${name} (${id})` : id}`;
    if (periodEnd) {
      const form = clean(asOf?.form, 20);
      const filed = clean(asOf?.filed, 20);
      line += `; latest data on file: period ending ${periodEnd}${form ? `, ${form}` : ""}${filed ? ` filed ${filed}` : ""}`;
    } else if ("data_as_of" in body) {
      line += "; no financial period on file";
    }
    lines.push(`${line}.`);
  }
  if (isRecord(body.companies)) {
    const named = Object.entries(body.companies)
      .map(([cid, cname]) => {
        const i = clean(cid, 40);
        const n = clean(cname, 120);
        return i ? (n ? `${n} (${i})` : i) : null;
      })
      .filter((c): c is string => c !== null);
    if (named.length) lines.push(`Companies: ${list(named)}.`);
  }

  if (Array.isArray(body.keys)) {
    const keys = body.keys.map((k) => clean(k, 80)).filter((k): k is string => k !== null);
    if (keys.length) lines.push(`Key fields: ${list(keys)}.`);
  }
  if (isRecord(body.unavailable)) {
    const empty = Object.entries(body.unavailable)
      .map(([key, why]) => {
        const k = clean(key, 80);
        const w = clean(why, 160);
        return k ? (w ? `${k} (${w})` : k) : null;
      })
      .filter((e): e is string => e !== null);
    if (empty.length) lines.push(`Empty in the answer: ${list(empty)}.`);
  }

  if (Array.isArray(body.free)) {
    const calls = body.free
      .map((route) => {
        const text = clean(route, 200);
        const at = text?.indexOf(" ") ?? -1;
        return text && at > 0 ? toolCallFor(tools, { method: text.slice(0, at), path: text.slice(at + 1), price: "free" }) : null;
      })
      .filter((c): c is string => c !== null);
    if (calls.length) lines.push(`Free first: ${list([...new Set(calls)])}.`);
  }
  return lines.length ? ["The API's offer for this call (nothing was paid):", ...lines.map((l) => `  ${l}`)] : [];
}
