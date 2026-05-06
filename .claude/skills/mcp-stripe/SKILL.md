# mcp-stripe Workflow

## Auth
Set `STRIPE_SECRET_KEY` env var. Key prefix determines mode: `sk_test_` = sandbox, `sk_live_` = live.
Set `STRIPE_ALLOW_WRITES=true` to enable mutations (create, update, delete).

## Response Caching
All responses cached to `.mcp-stripe/cache/`. Tool returns `{ file, type, count, sizeBytes, preview }`.
Use `Read` on the `file` path for full JSON data.

## Pagination
- Default: returns first page (up to 100 items)
- Pass `all=true` to auto-paginate all pages (up to 1000 items)
- Manual: use `starting_after` with the last object ID

## Expanding Objects
Pass `expand=customer,invoice` to expand nested objects inline.
On list endpoints, prefix with `data.` (e.g. `expand=data.customer`).

## Search
Search endpoints accept Stripe query syntax:
- `email:"user@example.com"`
- `status:"active" AND metadata["plan"]:"enterprise"`
- `amount>5000`
- `name~"premium"` (contains)

## Tool Reference

### Tier 1 — Core Business
| Tool | Method | When to use |
|------|--------|-------------|
| `/customers` | GET | List customers (+ search, get by ID) |
| `/customers` | POST | Create/update/delete customers |
| `/products` | GET | List/search products |
| `/products` | POST | Create/update products |
| `/prices` | GET | List/search prices |
| `/prices` | POST | Create prices |
| `/subscriptions` | GET | List/search subscriptions |
| `/subscriptions` | POST/DELETE | Create/update/cancel subscriptions |
| `/invoices` | GET | List/search invoices |
| `/invoices` | POST | Create, finalize, pay, void invoices |
| `/invoiceitems` | GET/POST | List/create invoice line items |
| `/payment_intents` | GET | List/search payment intents |
| `/payment_intents` | POST | Create, capture, cancel payment intents |
| `/charges` | GET | List/search charges (reconciliation) |
| `/refunds` | GET/POST | List/create refunds |

### Tier 2 — Financial Operations
| Tool | Method | When to use |
|------|--------|-------------|
| `/balance` | GET | Current account balance |
| `/balance_transactions` | GET | Financial ledger (charges, fees, payouts) |
| `/payouts` | GET/POST | Track/create bank payouts |
| `/disputes` | GET/POST | Manage chargebacks, submit evidence |
| `/payment_methods` | GET/POST | List/attach/detach payment methods |

### Tier 3 — Growth & Ops
| Tool | Method | When to use |
|------|--------|-------------|
| `/checkout/sessions` | GET/POST | Hosted checkout pages |
| `/payment_links` | GET/POST | No-code payment links |
| `/coupons` | GET/POST/DELETE | Discount coupons |
| `/promotion_codes` | GET/POST | Promo codes for coupons |
| `/billing_portal/sessions` | POST | Customer self-service portal URL |
| `/events` | GET | Webhook log / audit trail |
| `/setup_intents` | GET/POST | Save cards without charging |
| `/credit_notes` | GET/POST | Invoice credit notes |

### Tier 4 — Connect Platform
| Tool | Method | When to use |
|------|--------|-------------|
| `/accounts` | GET | List/retrieve connected accounts |
| `/transfers` | GET/POST | Transfers to connected accounts |
| `/application_fees` | GET | Platform fees collected |

## Common Flows

1. **Customer lifecycle**: List customers → get details → view subscriptions → check invoices
2. **Revenue analysis**: Balance transactions (all=true) → filter by type → fee breakdown
3. **Subscription management**: Search subscriptions → update plan/quantity → check upcoming invoice
4. **Dispute handling**: List disputes → get evidence details → submit evidence → close
5. **Payout reconciliation**: List payouts → get payout details → list balance transactions for payout
6. **Checkout flow**: Create product → create price → create checkout session or payment link
