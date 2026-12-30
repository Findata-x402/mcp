# findata-x402-mcp

MCP server for **SEC EDGAR fundamentals of the S&P 500** — one-line verdicts, financials (annual, quarterly, TTM),
health score, Piotroski / Altman Z'' / accruals signals, peers, anomalies, classified SEC events, screening,
crypto holdings (BTC, ETH) disclosed by US issuers —
from the [findata API](https://api.findata-x402.com). Free tools need no wallet and no account. Paid tools cost
**from $0.001 per call, in USDC on Base** via [x402](https://x402.org) — and you can pay them **without
putting a private key in any configuration file**.

## Ways to pay

Start with the first one; move down only when you need to.

| | What you set up | Private key in your configuration |
|---|---|---|
| **1. Free tools** | nothing | none |
| **2. A wallet tool pays** — Coinbase Payments MCP or AgentCash | that tool, next to this server started with `--no-wallet` | none |
| **3. This server pays** | a dedicated wallet holding a few USDC on Base | yes — [Configure with a dedicated wallet key](#configure-with-a-dedicated-wallet-key) |

### 1. Free tools: no wallet

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"]
    }
  }
}
```

With Claude Code: `claude mcp add --scope user --transport stdio findata -- npx -y findata-x402-mcp`. For the
other clients, the file this block goes in is listed [below](#configure-with-a-dedicated-wallet-key).

`findata_resolve_company`, `findata_get_catalog`, `findata_list_changes` and the crypto `universe` view answer as
is. A paid tool answers with its price, what it would return for that company and the fields that would be empty —
you see what you would buy before setting up any payment.

### 2. A wallet tool pays: no private key to handle

Start this server with `--no-wallet`: it never pays and does not even read a key.

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp", "--no-wallet"]
    }
  }
}
```

A paid tool then answers with the exact HTTP request to make, its price and the address it must pay. Your agent
hands that request to an x402 wallet tool installed next to this server:

- **[Coinbase Payments MCP](https://github.com/coinbase/payments-mcp)** — `npx @coinbase/payments-mcp` installs a
  wallet with its onramp and configures your client (Claude Desktop, Claude Code, Codex, Gemini CLI). No seed
  phrase, no key to copy.
- **[AgentCash](https://www.npmjs.com/package/agentcash)** — `npx agentcash install`. It creates its own wallet on
  first run (kept in `~/.agentcash/`, not in your client's configuration); you fund it with a deposit link or an
  invite code, and its `fetch` tool pays the request.

Any other x402 wallet tool that pays USDC on Base works the same way. In this mode the approval and the spending
limits are those of the wallet tool: this server's approval prompt and caps apply only when it pays itself.

### 3. This server pays: a dedicated wallet key

For payments **approved one by one in your client** and held within caps the model cannot raise (per call, per
session, per day), give this server the key of a wallet created for it — see the next section.

## Configure with a dedicated wallet key

Use a **dedicated wallet** that only ever holds a few USDC on Base — never your main wallet. Its key is the only
secret; the blocks below keep it out of the configuration file wherever the client allows it. For the two keyless
ways above, use the same files without the `env` line.

### Claude Code

Keep the key in your shell environment, and let Claude Code expand it from a project `.mcp.json`
(`${VAR}` is expanded in `command`, `args` and `env`):

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": { "FINDATA_WALLET_PRIVATE_KEY": "${FINDATA_WALLET_PRIVATE_KEY}" }
    }
  }
}
```

Or for all your projects (the key is then written in `~/.claude.json`; `read -rs` keeps it out of your shell history):

```sh
read -rs FINDATA_WALLET_PRIVATE_KEY
claude mcp add --scope user --env FINDATA_WALLET_PRIVATE_KEY="$FINDATA_WALLET_PRIVATE_KEY" --transport stdio findata -- npx -y findata-x402-mcp
```

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project); `${env:NAME}` reads your environment:

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": { "FINDATA_WALLET_PRIVATE_KEY": "${env:FINDATA_WALLET_PRIVATE_KEY}" }
    }
  }
}
```

### VS Code (GitHub Copilot)

`.mcp.json` at the workspace root, or `~/.copilot/mcp-config.json`; `${NAME}` reads your environment:

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": { "FINDATA_WALLET_PRIVATE_KEY": "${FINDATA_WALLET_PRIVATE_KEY}" }
    }
  }
}
```

(The older `.vscode/mcp.json` format, deprecated, can instead prompt for the key: an `inputs` entry of type
`promptString` with `"password": true`, referenced as `${input:<id>}`.)

### Windsurf

`~/.codeium/windsurf/mcp_config.json`; `${env:NAME}` reads your environment:

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": { "FINDATA_WALLET_PRIVATE_KEY": "${env:FINDATA_WALLET_PRIVATE_KEY}" }
    }
  }
}
```

### Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit Config; macOS
`~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`). Claude Desktop documents no variable
expansion: **the key is written in clear in this file — treat the file as a secret.**

```json
{
  "mcpServers": {
    "findata": {
      "command": "npx",
      "args": ["-y", "findata-x402-mcp"],
      "env": { "FINDATA_WALLET_PRIVATE_KEY": "0x… (dedicated wallet)" }
    }
  }
}
```

### Approval prompts

Each payment waits for your approval in the client, through MCP *elicitation*. Claude Code, VS Code (Copilot) and
Cursor document it; we could not confirm it for Claude Desktop and Windsurf. A client that cannot show the prompt
gets a refusal explaining this — never a silent payment. Then use a client that can, or set
`FINDATA_PAYMENT_APPROVAL=auto` in `env`: the server pays within your caps without asking.

| Variable | Default | |
|---|---|---|
| `FINDATA_WALLET_PRIVATE_KEY` | unset (free tools only) | payer key; a dedicated wallet with a small balance |
| `FINDATA_PAYMENT_APPROVAL` | `ask` | `ask`: each payment waits for your approval; `auto`: pays within the caps without asking (autonomous agents) |
| `FINDATA_MAX_USD_PER_CALL` | `0.05` | no payment above this |
| `FINDATA_MAX_USD_PER_SESSION` | `1.00` | total paid since the server started |
| `FINDATA_MAX_USD_PER_DAY` | `2.00` | total paid per UTC day, across restarts and all findata servers of this computer |
| `FINDATA_MAX_BRIEFS_PER_10_MIN` | `5` | distinct companies `detail=brief` is bought for within 10 minutes |
| `FINDATA_STATE_DIR` | `~/.findata-x402-mcp` | where the daily spending record (`spending.json`) is kept |
| `FINDATA_BASE_RPC_URL` | `https://mainnet.base.org` | Base node the wallet balance is read from (`findata_get_wallet_status` only) |
| `FINDATA_API_URL` | `https://api.findata-x402.com` | https only (http for localhost) |
| `FINDATA_NETWORK` | `eip155:8453` (Base) | `eip155:84532` for Base Sepolia tests |
| `FINDATA_EXPECTED_PAYTO` | findata's receiving address (mainnet) | payments to any other address are refused |

## Quick start without MCP: one curl, ten lines of Node

The API is plain HTTP. A free route answers as is — is the company covered, and what each route costs for it:

```sh
curl https://api.findata-x402.com/company/AAPL/preview
```

A paid route answers `402` with its price; an x402 client signs the USDC payment and resends the request. The
cheapest one, the verdict ($0.001), from a dedicated wallet holding a few USDC on Base
([`examples/quickstart.mjs`](examples/quickstart.mjs)):

```sh
npm i @x402/fetch @x402/evm viem
```

```js
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount(process.env.WALLET_KEY); // dedicated wallet, a few USDC on Base
const pay = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],
});
const res = await pay("https://api.findata-x402.com/company/AAPL/verdict"); // $0.001
console.log(res.status, await res.json());
const receipt = res.headers.get("PAYMENT-RESPONSE");
if (receipt) console.log("paid, tx", decodePaymentResponseHeader(receipt).transaction);
```

Save it as `quickstart.mjs` and run `WALLET_KEY=0x… node quickstart.mjs` (Node 20 or later). Nothing is charged
unless the answer succeeds: an empty wallet gets a `402` saying `insufficient_funds`.

## Tools

| Tool | Price | |
|---|---|---|
| `findata_resolve_company` | free | `q` = free text (a name, a former ticker, a CIK: `Apple`, `FB`) → up to 5 candidates, best first, covered or not; `id` = a ticker or CIK → canonical id, sector, latest filing, the fields it won't have. Each covered company comes with `next_tools`, the tool calls that serve it with their price: check before paying |
| `findata_get_catalog` | free | every option with its price and HTTP route, coverage, data freshness |
| `findata_list_changes` | free | companies with new figures (a new 10-K or 10-Q loaded) since a date: poll it, then pay only for the companies that moved |
| `findata_get_company_report` | $0.001 – $0.025 | one company; `detail` = `verdict` (start here), `snapshot`, `financials` (`period_type`), `health`, `anomalies`, `signals`, `brief` (everything), `valuation` (multiples at the `market_cap_usd` you give) |
| `findata_compare_companies` | from $0.008 | `mode` = `compare` (2 to 50 companies; over 12, raise `FINDATA_MAX_USD_PER_CALL` above $0.05), `briefs` (1 to 20 full briefs, $0.025 each; over 2, raise it too), `peers`, `sector_ranking` |
| `findata_screen_companies` | $0.02 | companies matching financial criteria, in one call |
| `findata_get_point_in_time` | $0.005 – $0.02 | one company as known on a past date: `detail` = `financials`, `signals` (as of a date), `revisions`, `tag_history` (how reported values were revised), `revisions_feed` (all companies) |
| `findata_list_events` | $0.005 / $0.01 | classified SEC events of one company (`id`) or of all covered companies |
| `findata_get_crypto_treasuries` | free / $0.02 | `view` = `universe` (issuers covered, open assets; free), `treasuries` (issuers of one asset, BTC or ETH, ranked by units held, with cost, fair value and source filing) |
| `findata_get_wallet_status` | free, local | wallet address, USDC balance, what was paid, caps and what remains |

The tools and their prices come from the API's `/openapi.json` at startup (a bundled copy is used if the API is
unreachable): new options appear without updating this package. Each description starts with its prices; paid tools
are annotated `destructiveHint` (they spend your money). The company reports, comparisons, screening and SEC events also
declare an `outputSchema` (the API's response schema, for the routes it checks against reference answers) and
return their JSON as `structuredContent`; the text keeps the payment receipt line.

**Renamed in 0.4.0** (verb_noun): `findata_catalog` → `findata_get_catalog`, `findata_company_report` →
`findata_get_company_report`, `findata_compare` → `findata_compare_companies`, `findata_screen` →
`findata_screen_companies`, `findata_events` → `findata_list_events`, `findata_crypto_treasuries` →
`findata_get_crypto_treasuries`, `findata_wallet_status` → `findata_get_wallet_status`. Arguments and prices are
unchanged; update any client permission rule or prompt that names the old tools.

## Safety

- **Your approval for each payment** (see above): amount, receiving address and request shown before anything is signed.
- **Caps the model cannot raise**: per call, per session, per UTC day. They are read from the environment only; no
  tool argument touches them. The day's total is kept on disk, so restarting the server does not reset it.
- **Pinned destination.** Before signing: `exact` scheme, Circle's USDC on the configured network, receiving
  address = findata's. A 402 naming another address, network or token is refused, nothing is signed. What was
  signed is checked again before it is sent. The API URL must be https.
- **Never paid twice for the same data**: the same call within the hour is answered from the session cache.
- **Protection against your own agent**: `detail=brief` for more than 5 companies within 10 minutes is refused with a
  suggestion to use `findata_screen_companies` or `findata_compare_companies`, far cheaper than one brief per company.
- **Auditable answers**: every paid answer ends with the request made, the amount paid, the transaction, and the
  session and day totals. An unknown company or a bad argument is answered for free by the API, before any payment.
- **A call not paid is explained**: without a wallet, above a cap or declined, the answer says why, then what the
  call would have returned, from the API's 402 (price, what the route returns, the company and the date of its
  latest filing, the fields that will be empty for it, the free tools to use first). Never a figure: the API sells those.
- The key is read from the environment only: never a tool argument, never logged, never returned.

## What is sent where

- To the findata API: your tool calls, with the `User-Agent` `findata-x402-mcp/<version>` and an `x-findata-session`
  header — a random id drawn at each start of the server and never stored, so findata can count sessions (how many
  go from a free call to a paid one) without knowing who you are. The API keeps no IP address.
- To a Base node, only when you call `findata_get_wallet_status`: your wallet address, to read its USDC balance. The node
  sees that address and your IP; set `FINDATA_BASE_RPC_URL` to use your own.

## Source & license

Source: <https://github.com/Findata-x402/mcp> · License: MIT (this server's code; the findata API itself is
a paid service). API documentation: <https://api.findata-x402.com/llms.txt>.
