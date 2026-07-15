# mcp-stripe

MCP server for the Stripe API — payments, subscriptions, invoices, customers, products, payouts, and more.

## Usage

```bash
bun run src/mcp/cli.ts --stdio     # stdio mode (for MCP integration)
bun run src/mcp/cli.ts --port 3845 # HTTP mode
```

## Add to your MCP host

Wire the server into an MCP host (Claude Code, Cursor, …) by adding it to your `.mcp.json` (or run `claude mcp add`), launching it from your local clone:

```json
{ "mcpServers": { "stripe": { "command": "bun", "args": ["run", "/abs/path/to/mcp-stripe/src/mcp/cli.ts", "--stdio"], "env": { "STRIPE_SECRET_KEY": "sk_test_..." } } } }
```

> npm package coming soon — run from source for now.

## Env Vars

| Variable | Required | Description |
|----------|----------|-------------|
| `STRIPE_SECRET_KEY` | Yes | Stripe secret (`sk_test_...`/`sk_live_...`) or restricted (`rk_test_...`/`rk_live_...`) key. Any other prefix is rejected at startup |
| `STRIPE_ALLOW_WRITES` | No | Set `true` to enable mutations (default: read-only) |
| `STRIPE_API_VERSION` | No | API version override |
| `MCP_CACHE_DIR` | No | Cache directory (default: `.mcp-stripe/cache`) |
| `PORT` | No | HTTP port (default: `3851`). The `--port` flag takes precedence |

## Tools

All list endpoints support `all=true` for auto-pagination and `expand` for nested object expansion.

**Read (always available):**
- Customers: list, get, search
- Products: list, get, search
- Prices: list, get, search
- Subscriptions: list, get, search
- Invoices: list, get, search
- Payment Intents: list, get, search
- Charges: list, get, search
- Balance, Balance Transactions
- Payouts, Refunds, Disputes
- Payment Methods, Payment Links
- Checkout Sessions, Setup Intents
- Events, Coupons, Credit Notes
- Connected Accounts, Transfers
- Analytics helpers: `GET /helpers/analytics`, `GET /helpers/revenue`

**Write (requires `STRIPE_ALLOW_WRITES=true`):**
- Create/update customers, products, prices, subscriptions
- Create payment intents, invoices, refunds, payouts
- Finalize/pay/void invoices
- Create checkout sessions, payment links
- Attach/detach payment methods
- And more

## Notes

- Responses are cached to disk; each response includes `{ file, type, count, sizeBytes, preview }`
- Read the `file` path for full JSON data
- Live vs test mode detected from key prefix — shown in MCP init banner

## Architecture

Built on `edge.libx.js` RouterWrapper + `describeMCP`. FileCache for disk-based result caching. Dual-mode: stdio or HTTP.
