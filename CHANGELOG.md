# Changelog

## 0.5.1

- README: a "Ways to pay" block opens it, the keyless ways first — free tools without a wallet, then an x402 wallet
  tool (Coinbase Payments MCP, AgentCash) paying next to this server started with `--no-wallet` — and the dedicated
  wallet key last. No change to the server's code.
- Bundled tool list (used when the API is unreachable at startup) refreshed: `findata_get_company_report
  detail=financials` takes `years` (1 to 15 fiscal years of history; $0.01, $0.02 above 3).

## 0.5.0

- `findata_resolve_company` takes free text: `q` (a name, a former ticker, a CIK: `Apple`, `FB`) returns up to 5
  candidates, covered or not; `id` still previews one company. Each covered company comes with `next_tools`, the tool
  calls that serve it with their price.
- A paid call that is not paid (no wallet, a cap reached, the anti-burst guard, the approval declined) is explained
  with the API's offer from its 402: price, what the call returns, the company and its latest filing, the fields that
  will be empty, the free tools to use first. Never for a 402 that fails this server's checks.
- `outputSchema` and `structuredContent` for `findata_get_company_report`, `findata_compare_companies`,
  `findata_screen_companies` and `findata_list_events`: the response schemas of the API's `/openapi.json`, only for
  the routes it checks against reference answers.
- Bundled tool list (used when the API is unreachable at startup) refreshed: `findata_list_changes` (free),
  `findata_get_point_in_time`, the `/resolve` search, `findata_get_company_report detail=valuation` (multiples at
  the market cap you give) and `findata_compare_companies mode=briefs` (the brief of 1 to 20 companies in one call).
