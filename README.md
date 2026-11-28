# findata-x402-mcp

MCP server for **SEC EDGAR fundamentals of the S&P 500** — one-line verdicts, financials (annual, quarterly, TTM),
health score, Piotroski / Altman Z'' / accruals signals, peers, anomalies, classified SEC events, screening —
from the [findata API](https://api.findata-x4012.com). Paid tools pay **per call in USDC on Base** via
[x402](https://x402.org), from a wallet you configure, within spending caps. Free tools need no wallet.

## Configure (Claude Desktop, Cursor, any MCP client)

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": {
        "FINDATA_WALLET_PRIVATE_KEY": "0x… (a DEDICATED wallet holding a few USDC on Base)",
        "FINDATA_MAX_USD_PER_CALL": "0.05",
        "FINDATA_MAX_USD_PER_SESSION": "1.00"
      }
    }
  }
}
```

Claude Code: `claude mcp add findata -e FINDATA_WALLET_PRIVATE_KEY=0x… -- npx -y findata-x402-mcp`

| Variable | Default | |
|---|---|---|
| `FINDATA_WALLET_PRIVATE_KEY` | unset (free tools only) | payer key; use a dedicated wallet with a small balance |
| `FINDATA_MAX_USD_PER_CALL` | `0.05` | no payment above this |
| `FINDATA_MAX_USD_PER_SESSION` | `1.00` | total paid since the server started |
| `FINDATA_API_URL` | `https://api.findata-x4012.com` | |
| `FINDATA_NETWORK` | `eip155:8453` (Base) | `eip155:84532` for Base Sepolia tests |
| `FINDATA_EXPECTED_PAYTO` | findata's receiving address (mainnet) | payments to any other address are refused |

## Safety

Before signing, every payment is checked: `exact` scheme, USDC on the configured network, price under the per-call cap,
session total under the session cap, receiving address = findata's. What was signed is checked again. An unknown company
or a bad argument is answered for free by the API, before any payment. `findata_session_spending` (free, local) lists
what the session paid.

## Tools

Generated at startup from the API's `/openapi.json` (a bundled copy is used if the API is unreachable): `get_coverage`,
`preview_company` (free); `get_company_verdict` ($0.001, start here), `get_company_snapshot`, `get_company_financials`,
`get_company_health`, `get_company_peers`, `get_company_anomalies`, `get_company_signals`, `get_company_brief`,
`compare_companies`, `get_company_events`, `get_events_feed`, `get_sector_ranking`, `screen_companies`.
Each description starts with its price.

## Source & license

Source: <https://github.com/Findata-x402/mcp> · License: MIT (this server's code; the findata API itself is
a paid service). API documentation: <https://api.findata-x4012.com/llms.txt>.
