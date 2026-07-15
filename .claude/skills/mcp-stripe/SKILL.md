# mcp-stripe Workflow

## Auth
Set `STRIPE_SECRET_KEY` env var. Accepts secret (`sk_`) and restricted (`rk_`) keys; the prefix determines mode:
`sk_test_`/`rk_test_` = sandbox, `sk_live_`/`rk_live_` = live. Any other prefix is rejected at startup.
Set `STRIPE_ALLOW_WRITES=true` to enable mutations (create, update, delete).

## Response Caching
All responses cached to `.mcp-stripe/cache/`. Tool returns `{ file, type, count, sizeBytes, preview }`.
Use `Read` on the `file` path for full JSON data.

## Date Filtering
Most list endpoints accept `created` (gte) and `created_lte` (lte) as Unix timestamps.
**Always pass both** to bound the range — omitting `created_lte` with `all=true` will paginate the entire history and may hang on large accounts.

## Pagination
- Default: returns first page (up to 100 items)
- Pass `all=true` to auto-paginate all pages (up to 1000 items)
- Manual: use `starting_after` with the last object ID
- ⚠️ `all=true` without a bounded date range can time out on accounts with many objects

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

## Invoice Line Items (2025+ API)
Product ID is at `lines.data[].pricing.price_details.product` (not `price.product`).
The `parent.subscription_item_details` contains subscription/item IDs.

## Search Limitations
Invoice search (`/invoices/search`) does NOT support filtering by `product`. To find invoices for specific products: list with date bounds → filter client-side by `pricing.price_details.product`.

## Helpers (Server-Side Aggregation)

### `/helpers/revenue` — Revenue / AOV by Product
One call does all pagination + filtering + aggregation server-side:
```
created_gte=1776816000&created_lte=1778716799&products=prod_A,prod_B
```
Returns: `{ period, products: { prod_A: { count, revenue, amounts } }, total: { count, revenue, aov } }`

### `/helpers/analytics` — Stripe Analytics API v2
MRR/ARR metrics with grouping, no pagination:
```
metrics=revenue.mrr&starts_at=2026-04-22T00:00:00Z&ends_at=2026-05-13T00:00:00Z&granularity=day&group_by=product
```
Returns time-series data grouped by dimension. Monetary values in minor units (cents).

**Prefer helpers over raw endpoints for reporting/analytics tasks.**

## Common Flows

1. **Product revenue / AOV**: Use `/helpers/revenue` with product IDs and date range — one call
2. **MRR trends by product**: Use `/helpers/analytics` with `group_by=product`
3. **Customer lifecycle**: List customers → get details → view subscriptions → check invoices
4. **Revenue analysis**: Balance transactions (all=true, created+created_lte) → filter by type → fee breakdown
5. **Subscription management**: Search subscriptions → update plan/quantity → check upcoming invoice
6. **Dispute handling**: List disputes → get evidence details → submit evidence → close
7. **Payout reconciliation**: List payouts → get payout details → list balance transactions for payout
8. **Checkout flow**: Create product → create price → create checkout session or payment link
