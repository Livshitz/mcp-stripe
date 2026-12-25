import type { IRequest } from 'itty-router';
import type { RouterWrapper } from 'edge.libx.js';
import type { Config } from '../config.ts';
import type { FileCache } from './file-cache.ts';
import { stripeRequest, stripeV2Request, paginate, paginateSearch, collect, aggregateRevenue, StripeApiError } from '../stripe-api.ts';

type Rec = Record<string, unknown>;
type Handler = (req: IRequest) => Promise<unknown>;

function wrap(fn: Handler): Handler {
  return async (req) => {
    try {
      return await fn(req);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const code = e instanceof StripeApiError ? e.code : 'internal_error';
      return { ok: false, error: message, code };
    }
  };
}

function requireWrites(cfg: Config): void {
  if (!cfg.allowWrites) {
    throw Object.assign(new Error('Write operations disabled. Set STRIPE_ALLOW_WRITES=true.'), { status: 403 });
  }
}

const q = (v: unknown, fallback = ''): string => (Array.isArray(v) ? v[0] : v) ?? fallback;

function expandParams(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  raw.split(',').map(s => s.trim()).filter(Boolean).forEach((e, i) => { out[`expand[${i}]`] = e; });
  return out;
}

/** Unix seconds, or a date/time string (YYYY-MM-DD = 00:00 UTC). Stripe filters take unix seconds only. */
export function toUnix(v: string): number {
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw Object.assign(new Error(`bad date '${v}': use unix seconds or YYYY-MM-DD`), { status: 400 });
  return Math.floor(t / 1000);
}

/** Search query with the optional date range folded in (Stripe search has no created[...] params, only query clauses). */
export function searchQuery(query: string, created?: string, createdLte?: string): string {
  const parts = [query];
  if (created) parts.push(`created>=${toUnix(created)}`);
  if (createdLte) parts.push(`created<=${toUnix(createdLte)}`);
  return parts.join(' AND ');
}

function listParams(req: IRequest): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  const limit = q(req.query.limit);
  if (limit) p.limit = Number(limit);
  const startingAfter = q(req.query.starting_after);
  if (startingAfter) p.starting_after = startingAfter;
  const created = q(req.query.created);
  if (created) p['created[gte]'] = toUnix(created);
  const createdLte = q(req.query.created_lte);
  if (createdLte) p['created[lte]'] = toUnix(createdLte);
  const status = q(req.query.status);
  if (status) p.status = status;
  const customer = q(req.query.customer);
  if (customer) p.customer = customer;
  const price = q(req.query.price);
  if (price) p.price = price;
  const subscription = q(req.query.subscription);
  if (subscription) p.subscription = subscription;
  const expand = q(req.query.expand);
  if (expand) Object.assign(p, expandParams(expand));
  return p;
}

const DATE = 'unix seconds or YYYY-MM-DD (UTC)';
const SEARCH_PARAMS = {
  query: { description: 'Stripe search query (required), e.g. status:"trialing"' },
  created: { description: `Only results created at/after this (${DATE})` }, created_lte: { description: `Only results created at/before this (${DATE})` },
  limit: { description: 'Results per page, max 100' }, page: { description: 'next_page cursor from a previous result' },
  all: { description: 'true = follow every page (past 100), up to max_pages' }, max_pages: { description: 'Page cap with all=true (default 50 = 5,000 results)' },
};
const LIST_DATE_PARAMS = {
  created: { description: `Created at/after (${DATE})` }, created_lte: { description: `Created at/before (${DATE})` },
  starting_after: { description: 'Object id cursor for the next page' }, max_pages: { description: 'Page cap with all=true (default 50)' },
};

export function registerRoutes(rw: RouterWrapper, cfg: Config, cache: FileCache) {
  const key = cfg.secretKey;

  const list = async (path: string, tool: string, label: string, req: IRequest) => {
    const all = q(req.query.all) === 'true';
    const maxPages = Number(q(req.query.max_pages)) || 50;
    if (all) {
      const data = await collect(paginate<Rec>(key, path, listParams(req), maxPages));
      return cache.write(tool, label, data);
    }
    return cache.write(tool, label, await stripeRequest<Rec>(key, 'GET', path, listParams(req)));
  };

  const get = async (path: string, tool: string, label: string, req: IRequest) => {
    const expand = q(req.query.expand);
    const p = expand ? expandParams(expand) : {};
    return cache.write(tool, label, await stripeRequest<Rec>(key, 'GET', path, p));
  };

  const search = async (path: string, tool: string, label: string, req: IRequest) => {
    const raw = q(req.query.query);
    if (!raw) throw Object.assign(new Error('query parameter is required'), { status: 400 });
    const query = searchQuery(raw, q(req.query.created), q(req.query.created_lte));
    const all = q(req.query.all) === 'true';
    const maxPages = Number(q(req.query.max_pages)) || 50;
    if (all) {
      const data = await collect(paginateSearch<Rec>(key, path, { query }, maxPages));
      return cache.write(tool, label, data);
    }
    const page = q(req.query.page);
    return cache.write(tool, label, await stripeRequest<Rec>(key, 'GET', path, { query, limit: q(req.query.limit) || 100, ...(page ? { page } : {}) }));
  };

  const write = (tool: string, label: string, method: string, path: string | ((req: IRequest) => string), bodyFromReq = true) =>
    wrap(async (req: IRequest) => {
      requireWrites(cfg);
      const p = typeof path === 'function' ? path(req) : path;
      const body = bodyFromReq ? await req.json() as Rec : undefined;
      return cache.write(tool, label, await stripeRequest<Rec>(key, method, p, body));
    });

  const writeNoBody = (tool: string, label: string, method: string, path: (req: IRequest) => string) =>
    wrap(async (req: IRequest) => {
      requireWrites(cfg);
      return cache.write(tool, label, await stripeRequest<Rec>(key, method, path(req)));
    });

  // ═══════════════════════════════════════════
  //  TIER 1 — Core Business
  // ═══════════════════════════════════════════

  // Customers
  rw.router.get('/customers', wrap(async (req: IRequest) => list('/customers', 'customers', 'list', req)));
  rw.router.get('/customers/search', wrap(async (req: IRequest) => search('/customers/search', 'customers', 'search', req)));
  rw.router.get('/customers/:id', wrap(async (req: IRequest) => get(`/customers/${req.params.id}`, 'customers', req.params.id, req)));
  rw.router.post('/customers', write('customers', 'create', 'POST', '/customers'));
  rw.router.post('/customers/:id', write('customers', 'update', 'POST', (req) => `/customers/${req.params.id}`));
  rw.router.delete('/customers/:id', writeNoBody('customers', 'delete', 'DELETE', (req) => `/customers/${req.params.id}`));

  // Products
  rw.router.get('/products', wrap(async (req: IRequest) => list('/products', 'products', 'list', req)));
  rw.router.get('/products/search', wrap(async (req: IRequest) => search('/products/search', 'products', 'search', req)));
  rw.router.get('/products/:id', wrap(async (req: IRequest) => get(`/products/${req.params.id}`, 'products', req.params.id, req)));
  rw.router.post('/products', write('products', 'create', 'POST', '/products'));
  rw.router.post('/products/:id', write('products', 'update', 'POST', (req) => `/products/${req.params.id}`));

  // Prices
  rw.router.get('/prices', wrap(async (req: IRequest) => list('/prices', 'prices', 'list', req)));
  rw.router.get('/prices/search', wrap(async (req: IRequest) => search('/prices/search', 'prices', 'search', req)));
  rw.router.get('/prices/:id', wrap(async (req: IRequest) => get(`/prices/${req.params.id}`, 'prices', req.params.id, req)));
  rw.router.post('/prices', write('prices', 'create', 'POST', '/prices'));

  // Subscriptions
  rw.router.get('/subscriptions', wrap(async (req: IRequest) => list('/subscriptions', 'subscriptions', 'list', req)));
  rw.router.get('/subscriptions/search', wrap(async (req: IRequest) => search('/subscriptions/search', 'subscriptions', 'search', req)));
  rw.router.get('/subscriptions/:id', wrap(async (req: IRequest) => get(`/subscriptions/${req.params.id}`, 'subscriptions', req.params.id, req)));
  rw.router.post('/subscriptions', write('subscriptions', 'create', 'POST', '/subscriptions'));
  rw.router.post('/subscriptions/:id', write('subscriptions', 'update', 'POST', (req) => `/subscriptions/${req.params.id}`));
  rw.router.delete('/subscriptions/:id', writeNoBody('subscriptions', 'cancel', 'DELETE', (req) => `/subscriptions/${req.params.id}`));

  // Invoices
  rw.router.get('/invoices', wrap(async (req: IRequest) => list('/invoices', 'invoices', 'list', req)));
  rw.router.get('/invoices/search', wrap(async (req: IRequest) => search('/invoices/search', 'invoices', 'search', req)));
  rw.router.get('/invoices/:id', wrap(async (req: IRequest) => get(`/invoices/${req.params.id}`, 'invoices', req.params.id, req)));
  rw.router.post('/invoices', write('invoices', 'create', 'POST', '/invoices'));
  rw.router.post('/invoices/:id/finalize', writeNoBody('invoices', 'finalize', 'POST', (req) => `/invoices/${req.params.id}/finalize`));
  rw.router.post('/invoices/:id/pay', writeNoBody('invoices', 'pay', 'POST', (req) => `/invoices/${req.params.id}/pay`));
  rw.router.post('/invoices/:id/void', writeNoBody('invoices', 'void', 'POST', (req) => `/invoices/${req.params.id}/void`));

  // Invoice Items
  rw.router.get('/invoiceitems', wrap(async (req: IRequest) => list('/invoiceitems', 'invoiceitems', 'list', req)));
  rw.router.post('/invoiceitems', write('invoiceitems', 'create', 'POST', '/invoiceitems'));

  // Payment Intents
  rw.router.get('/payment_intents', wrap(async (req: IRequest) => list('/payment_intents', 'payment_intents', 'list', req)));
  rw.router.get('/payment_intents/search', wrap(async (req: IRequest) => search('/payment_intents/search', 'payment_intents', 'search', req)));
  rw.router.get('/payment_intents/:id', wrap(async (req: IRequest) => get(`/payment_intents/${req.params.id}`, 'payment_intents', req.params.id, req)));
  rw.router.post('/payment_intents', write('payment_intents', 'create', 'POST', '/payment_intents'));
  rw.router.post('/payment_intents/:id/capture', writeNoBody('payment_intents', 'capture', 'POST', (req) => `/payment_intents/${req.params.id}/capture`));
  rw.router.post('/payment_intents/:id/cancel', writeNoBody('payment_intents', 'cancel', 'POST', (req) => `/payment_intents/${req.params.id}/cancel`));

  // Charges
  rw.router.get('/charges', wrap(async (req: IRequest) => list('/charges', 'charges', 'list', req)));
  rw.router.get('/charges/search', wrap(async (req: IRequest) => search('/charges/search', 'charges', 'search', req)));
  rw.router.get('/charges/:id', wrap(async (req: IRequest) => get(`/charges/${req.params.id}`, 'charges', req.params.id, req)));

  // Refunds
  rw.router.get('/refunds', wrap(async (req: IRequest) => list('/refunds', 'refunds', 'list', req)));
  rw.router.get('/refunds/:id', wrap(async (req: IRequest) => get(`/refunds/${req.params.id}`, 'refunds', req.params.id, req)));
  rw.router.post('/refunds', write('refunds', 'create', 'POST', '/refunds'));

  // ═══════════════════════════════════════════
  //  TIER 2 — Financial Operations
  // ═══════════════════════════════════════════

  // Balance
  rw.router.get('/balance', wrap(async (_req: IRequest) => cache.write('balance', 'current', await stripeRequest<Rec>(key, 'GET', '/balance'))));

  // Balance Transactions
  rw.router.get('/balance_transactions', wrap(async (req: IRequest) => list('/balance_transactions', 'balance_txn', 'list', req)));
  rw.router.get('/balance_transactions/:id', wrap(async (req: IRequest) => get(`/balance_transactions/${req.params.id}`, 'balance_txn', req.params.id, req)));

  // Payouts
  rw.router.get('/payouts', wrap(async (req: IRequest) => list('/payouts', 'payouts', 'list', req)));
  rw.router.get('/payouts/:id', wrap(async (req: IRequest) => get(`/payouts/${req.params.id}`, 'payouts', req.params.id, req)));
  rw.router.post('/payouts', write('payouts', 'create', 'POST', '/payouts'));

  // Disputes
  rw.router.get('/disputes', wrap(async (req: IRequest) => list('/disputes', 'disputes', 'list', req)));
  rw.router.get('/disputes/:id', wrap(async (req: IRequest) => get(`/disputes/${req.params.id}`, 'disputes', req.params.id, req)));
  rw.router.post('/disputes/:id', write('disputes', 'update', 'POST', (req) => `/disputes/${req.params.id}`));
  rw.router.post('/disputes/:id/close', writeNoBody('disputes', 'close', 'POST', (req) => `/disputes/${req.params.id}/close`));

  // Payment Methods
  rw.router.get('/payment_methods', wrap(async (req: IRequest) => {
    const customer = q(req.query.customer);
    if (!customer) throw Object.assign(new Error('customer parameter is required'), { status: 400 });
    const type = q(req.query.type) || 'card';
    const p = { customer, type, ...listParams(req) };
    return cache.write('payment_methods', 'list', await stripeRequest<Rec>(key, 'GET', '/payment_methods', p));
  }));
  rw.router.get('/payment_methods/:id', wrap(async (req: IRequest) => get(`/payment_methods/${req.params.id}`, 'payment_methods', req.params.id, req)));
  rw.router.post('/payment_methods/:id/attach', write('payment_methods', 'attach', 'POST', (req) => `/payment_methods/${req.params.id}/attach`));
  rw.router.post('/payment_methods/:id/detach', writeNoBody('payment_methods', 'detach', 'POST', (req) => `/payment_methods/${req.params.id}/detach`));

  // ═══════════════════════════════════════════
  //  TIER 3 — Growth & Ops
  // ═══════════════════════════════════════════

  // Checkout Sessions
  rw.router.get('/checkout/sessions', wrap(async (req: IRequest) => list('/checkout/sessions', 'checkout', 'list', req)));
  rw.router.get('/checkout/sessions/:id', wrap(async (req: IRequest) => get(`/checkout/sessions/${req.params.id}`, 'checkout', req.params.id, req)));
  rw.router.post('/checkout/sessions', write('checkout', 'create', 'POST', '/checkout/sessions'));

  // Payment Links
  rw.router.get('/payment_links', wrap(async (req: IRequest) => list('/payment_links', 'payment_links', 'list', req)));
  rw.router.get('/payment_links/:id', wrap(async (req: IRequest) => get(`/payment_links/${req.params.id}`, 'payment_links', req.params.id, req)));
  rw.router.post('/payment_links', write('payment_links', 'create', 'POST', '/payment_links'));

  // Coupons
  rw.router.get('/coupons', wrap(async (req: IRequest) => list('/coupons', 'coupons', 'list', req)));
  rw.router.get('/coupons/:id', wrap(async (req: IRequest) => get(`/coupons/${req.params.id}`, 'coupons', req.params.id, req)));
  rw.router.post('/coupons', write('coupons', 'create', 'POST', '/coupons'));
  rw.router.delete('/coupons/:id', writeNoBody('coupons', 'delete', 'DELETE', (req) => `/coupons/${req.params.id}`));

  // Promotion Codes
  rw.router.get('/promotion_codes', wrap(async (req: IRequest) => list('/promotion_codes', 'promo_codes', 'list', req)));
  rw.router.post('/promotion_codes', write('promo_codes', 'create', 'POST', '/promotion_codes'));

  // Billing Portal Sessions
  rw.router.post('/billing_portal/sessions', write('billing_portal', 'create', 'POST', '/billing_portal/sessions'));

  // Events
  rw.router.get('/events', wrap(async (req: IRequest) => list('/events', 'events', 'list', req)));
  rw.router.get('/events/:id', wrap(async (req: IRequest) => get(`/events/${req.params.id}`, 'events', req.params.id, req)));

  // Setup Intents
  rw.router.get('/setup_intents', wrap(async (req: IRequest) => list('/setup_intents', 'setup_intents', 'list', req)));
  rw.router.get('/setup_intents/:id', wrap(async (req: IRequest) => get(`/setup_intents/${req.params.id}`, 'setup_intents', req.params.id, req)));
  rw.router.post('/setup_intents', write('setup_intents', 'create', 'POST', '/setup_intents'));

  // Credit Notes
  rw.router.get('/credit_notes', wrap(async (req: IRequest) => list('/credit_notes', 'credit_notes', 'list', req)));
  rw.router.post('/credit_notes', write('credit_notes', 'create', 'POST', '/credit_notes'));

  // ═══════════════════════════════════════════
  //  TIER 4 — Connect / Platform
  // ═══════════════════════════════════════════

  // Connected Accounts
  rw.router.get('/accounts', wrap(async (req: IRequest) => list('/accounts', 'accounts', 'list', req)));
  rw.router.get('/accounts/:id', wrap(async (req: IRequest) => get(`/accounts/${req.params.id}`, 'accounts', req.params.id, req)));

  // Transfers
  rw.router.get('/transfers', wrap(async (req: IRequest) => list('/transfers', 'transfers', 'list', req)));
  rw.router.get('/transfers/:id', wrap(async (req: IRequest) => get(`/transfers/${req.params.id}`, 'transfers', req.params.id, req)));
  rw.router.post('/transfers', write('transfers', 'create', 'POST', '/transfers'));

  // Application Fees
  rw.router.get('/application_fees', wrap(async (req: IRequest) => list('/application_fees', 'app_fees', 'list', req)));

  // ═══════════════════════════════════════════
  //  TIER 5 — Helpers (server-side aggregation)
  // ═══════════════════════════════════════════

  // Revenue / AOV by product
  rw.router.get('/helpers/revenue', wrap(async (req: IRequest) => {
    const createdGte = Number(q(req.query.created_gte));
    const createdLte = Number(q(req.query.created_lte));
    if (!createdGte || !createdLte) throw Object.assign(new Error('created_gte and created_lte are required (Unix timestamps)'), { status: 400 });
    const products = q(req.query.products) ? q(req.query.products).split(',').map(s => s.trim()) : undefined;
    const maxPages = Number(q(req.query.max_pages)) || 100;
    const result = await aggregateRevenue(key, { created_gte: createdGte, created_lte: createdLte, products, maxPages });
    return cache.write('helpers', 'revenue', result);
  }));

  // Analytics API v2 — MRR/ARR metrics
  rw.router.get('/helpers/analytics', wrap(async (req: IRequest) => {
    const metrics = q(req.query.metrics, 'revenue.mrr').split(',').map(name => ({ name: name.trim() }));
    const starts_at = q(req.query.starts_at);
    const ends_at = q(req.query.ends_at);
    if (!starts_at || !ends_at) throw Object.assign(new Error('starts_at and ends_at are required (ISO 8601)'), { status: 400 });
    const body: Record<string, unknown> = { metrics, starts_at, ends_at };
    const granularity = q(req.query.granularity);
    if (granularity) body.granularity = granularity;
    const currency = q(req.query.currency, 'usd');
    if (currency) body.currency = currency;
    const group_by = q(req.query.group_by);
    if (group_by) body.group_by = group_by.split(',').map(s => s.trim());
    const result = await stripeV2Request<Rec>(key, '/data/analytics/metric_query', body);
    return cache.write('helpers', 'analytics', result);
  }));

  // ═══════════════════════════════════════════
  //  MCP Descriptions
  // ═══════════════════════════════════════════

  // Tier 1
  rw.describeMCP('/customers', 'GET', {
    description: 'List customers. Pass all=true to auto-paginate. Data cached to disk.',
    params: {
      limit: { description: 'Max results per page (1-100)' },
      starting_after: { description: 'Cursor for pagination (customer ID)' },
      created: { description: 'Only customers created after this Unix timestamp' },
      expand: { description: 'Comma-separated fields to expand (e.g. data.sources)' },
      all: { description: 'Set true to auto-paginate all results' },
    },
    annotations: { readOnlyHint: true },
  });
  rw.describeMCP('/customers/search', 'GET', {
    description: 'Search customers using Stripe query syntax. Example: email:"user@example.com" or metadata["key"]:"value".',
    params: SEARCH_PARAMS,
    annotations: { readOnlyHint: true },
  });
  rw.describeMCP('/customers/:id', 'GET', {
    description: 'Retrieve a customer by ID. Supports expand.',
    params: { expand: { description: 'Fields to expand' } },
    annotations: { readOnlyHint: true },
  });
  rw.describeMCP('/customers', 'POST', { description: 'Create a customer. Body: { email, name, metadata, description, phone, address, ... }' });
  rw.describeMCP('/customers/:id', 'POST', { description: 'Update a customer. Body: fields to update.' });
  rw.describeMCP('/customers/:id', 'DELETE', { description: 'Delete a customer permanently.', annotations: { destructiveHint: true } });

  rw.describeMCP('/products', 'GET', { description: 'List products.', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/products/search', 'GET', { description: 'Search products. Example: name~"premium".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/products/:id', 'GET', { description: 'Retrieve a product.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/products', 'POST', { description: 'Create a product. Body: { name, description, metadata }' });
  rw.describeMCP('/products/:id', 'POST', { description: 'Update a product.' });

  rw.describeMCP('/prices', 'GET', { description: 'List prices.', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/prices/search', 'GET', { description: 'Search prices. Example: product:"prod_xxx".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/prices/:id', 'GET', { description: 'Retrieve a price.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/prices', 'POST', { description: 'Create a price. Body: { product, unit_amount, currency, recurring: { interval } }' });

  rw.describeMCP('/subscriptions', 'GET', { description: 'List subscriptions.', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' }, ...LIST_DATE_PARAMS }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/subscriptions/search', 'GET', { description: 'Search subscriptions. Example: status:"active".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/subscriptions/:id', 'GET', { description: 'Retrieve a subscription.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/subscriptions', 'POST', { description: 'Create a subscription. Body: { customer, items: [{ price }] }' });
  rw.describeMCP('/subscriptions/:id', 'POST', { description: 'Update a subscription (change plan, quantity, etc).' });
  rw.describeMCP('/subscriptions/:id', 'DELETE', { description: 'Cancel a subscription.', annotations: { destructiveHint: true } });

  rw.describeMCP('/invoices', 'GET', { description: 'List invoices. Supports status, customer, subscription, created/created_lte filters, expand, and all=true for auto-pagination.', params: { limit: { description: 'Max results per page (1-100)' }, status: { description: 'Filter by status: draft, open, paid, uncollectible, void' }, customer: { description: 'Filter by customer ID' }, subscription: { description: 'Filter by subscription ID' }, created: { description: `Only invoices created at/after this (${DATE})` }, created_lte: { description: `Only invoices created at/before this (${DATE})` }, expand: { description: 'Comma-separated fields to expand (e.g. data.lines.data.price.product)' }, all: { description: 'Set true to auto-paginate all results' }, max_pages: { description: 'Max pages when all=true (default 50)' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/invoices/search', 'GET', { description: 'Search invoices. Example: customer:"cus_xxx".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/invoices/:id', 'GET', { description: 'Retrieve an invoice.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/invoices', 'POST', { description: 'Create a draft invoice. Body: { customer, collection_method }' });
  rw.describeMCP('/invoices/:id/finalize', 'POST', { description: 'Finalize a draft invoice.' });
  rw.describeMCP('/invoices/:id/pay', 'POST', { description: 'Pay an invoice.' });
  rw.describeMCP('/invoices/:id/void', 'POST', { description: 'Void an invoice.', annotations: { destructiveHint: true } });

  rw.describeMCP('/invoiceitems', 'GET', { description: 'List invoice items.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/invoiceitems', 'POST', { description: 'Create an invoice item. Body: { customer, amount, currency, description }' });

  rw.describeMCP('/payment_intents', 'GET', { description: 'List payment intents.', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_intents/search', 'GET', { description: 'Search payment intents. Example: status:"succeeded".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_intents/:id', 'GET', { description: 'Retrieve a payment intent.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_intents', 'POST', { description: 'Create a payment intent. Body: { amount, currency, customer, payment_method }' });
  rw.describeMCP('/payment_intents/:id/capture', 'POST', { description: 'Capture an authorized payment intent.' });
  rw.describeMCP('/payment_intents/:id/cancel', 'POST', { description: 'Cancel a payment intent.', annotations: { destructiveHint: true } });

  rw.describeMCP('/charges', 'GET', { description: 'List charges (reconciliation/history).', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' }, ...LIST_DATE_PARAMS }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/charges/search', 'GET', { description: 'Search charges. Example: customer:"cus_xxx".', params: SEARCH_PARAMS, annotations: { readOnlyHint: true } });
  rw.describeMCP('/charges/:id', 'GET', { description: 'Retrieve a charge.', annotations: { readOnlyHint: true } });

  rw.describeMCP('/refunds', 'GET', { description: 'List refunds.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/refunds/:id', 'GET', { description: 'Retrieve a refund.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/refunds', 'POST', { description: 'Create a refund. Body: { charge OR payment_intent, amount (partial), reason, metadata }', annotations: { destructiveHint: true } });

  // Tier 2
  rw.describeMCP('/balance', 'GET', { description: 'Retrieve current account balance (available, pending, connect_reserved).', annotations: { readOnlyHint: true } });
  rw.describeMCP('/balance_transactions', 'GET', { description: 'List balance transactions — the core financial ledger (charges, refunds, fees, payouts).', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' }, ...LIST_DATE_PARAMS, expand: { description: 'Fields to expand (e.g. data.source)' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/balance_transactions/:id', 'GET', { description: 'Retrieve a balance transaction.', annotations: { readOnlyHint: true } });

  rw.describeMCP('/payouts', 'GET', { description: 'List payouts (bank transfers).', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' }, ...LIST_DATE_PARAMS }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/payouts/:id', 'GET', { description: 'Retrieve a payout.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/payouts', 'POST', { description: 'Create a payout. Body: { amount, currency, destination }' });

  rw.describeMCP('/disputes', 'GET', { description: 'List disputes (chargebacks).', annotations: { readOnlyHint: true } });
  rw.describeMCP('/disputes/:id', 'GET', { description: 'Retrieve a dispute with evidence.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/disputes/:id', 'POST', { description: 'Submit dispute evidence. Body: { evidence: { ... }, submit: true }' });
  rw.describeMCP('/disputes/:id/close', 'POST', { description: 'Close a dispute (accept chargeback).', annotations: { destructiveHint: true } });

  rw.describeMCP('/payment_methods', 'GET', { description: 'List payment methods for a customer.', params: { customer: { description: 'Customer ID (required)' }, type: { description: 'Type (default: card)' } }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_methods/:id', 'GET', { description: 'Retrieve a payment method.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_methods/:id/attach', 'POST', { description: 'Attach payment method to customer. Body: { customer }' });
  rw.describeMCP('/payment_methods/:id/detach', 'POST', { description: 'Detach payment method from customer.' });

  // Tier 3
  rw.describeMCP('/checkout/sessions', 'GET', { description: 'List Checkout Sessions.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/checkout/sessions/:id', 'GET', { description: 'Retrieve a Checkout Session.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/checkout/sessions', 'POST', { description: 'Create a Checkout Session. Body: { mode, line_items, success_url, cancel_url }' });

  rw.describeMCP('/payment_links', 'GET', { description: 'List payment links.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_links/:id', 'GET', { description: 'Retrieve a payment link.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/payment_links', 'POST', { description: 'Create a payment link. Body: { line_items: [{ price, quantity }] }' });

  rw.describeMCP('/coupons', 'GET', { description: 'List coupons.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/coupons/:id', 'GET', { description: 'Retrieve a coupon.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/coupons', 'POST', { description: 'Create a coupon. Body: { percent_off OR amount_off+currency, duration }' });
  rw.describeMCP('/coupons/:id', 'DELETE', { description: 'Delete a coupon.', annotations: { destructiveHint: true } });

  rw.describeMCP('/promotion_codes', 'GET', { description: 'List promotion codes.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/promotion_codes', 'POST', { description: 'Create a promotion code. Body: { coupon, code }' });

  rw.describeMCP('/billing_portal/sessions', 'POST', { description: 'Create billing portal session (customer self-service URL). Body: { customer, return_url }' });

  rw.describeMCP('/events', 'GET', { description: 'List events (webhook log / audit trail).', params: { limit: { description: 'Max results' }, all: { description: 'Auto-paginate' }, ...LIST_DATE_PARAMS }, annotations: { readOnlyHint: true } });
  rw.describeMCP('/events/:id', 'GET', { description: 'Retrieve an event.', annotations: { readOnlyHint: true } });

  rw.describeMCP('/setup_intents', 'GET', { description: 'List setup intents (save card without charging).', annotations: { readOnlyHint: true } });
  rw.describeMCP('/setup_intents/:id', 'GET', { description: 'Retrieve a setup intent.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/setup_intents', 'POST', { description: 'Create a setup intent. Body: { customer, payment_method_types }' });

  rw.describeMCP('/credit_notes', 'GET', { description: 'List credit notes.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/credit_notes', 'POST', { description: 'Create a credit note. Body: { invoice, lines, reason }' });

  // Tier 4
  rw.describeMCP('/accounts', 'GET', { description: 'List connected accounts (Connect platform).', annotations: { readOnlyHint: true } });
  rw.describeMCP('/accounts/:id', 'GET', { description: 'Retrieve a connected account.', annotations: { readOnlyHint: true } });

  rw.describeMCP('/transfers', 'GET', { description: 'List transfers to connected accounts.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/transfers/:id', 'GET', { description: 'Retrieve a transfer.', annotations: { readOnlyHint: true } });
  rw.describeMCP('/transfers', 'POST', { description: 'Create a transfer. Body: { amount, currency, destination }' });

  rw.describeMCP('/application_fees', 'GET', { description: 'List application fees from connected accounts.', annotations: { readOnlyHint: true } });

  // Tier 5 — Helpers
  rw.describeMCP('/helpers/revenue', 'GET', {
    description: 'Server-side revenue aggregation. Paginates all paid invoices in a date range, filters by product IDs, returns count/revenue/AOV per product. One MCP call replaces dozens of paginated invoice fetches.',
    params: {
      created_gte: { description: 'Start of range (Unix timestamp, required)' },
      created_lte: { description: 'End of range (Unix timestamp, required)' },
      products: { description: 'Comma-separated product IDs to filter (optional — omit for all products)' },
      max_pages: { description: 'Max pages to paginate (default 100 = 10,000 invoices)' },
    },
    annotations: { readOnlyHint: true },
  });
  rw.describeMCP('/helpers/analytics', 'GET', {
    description: '⚠️ Preview — Stripe Analytics API v2 (may not be available on all accounts). Query MRR/ARR metrics with server-side aggregation and grouping. Returns time-series data grouped by product/price/customer. One call, no pagination.',
    params: {
      metrics: { description: 'Comma-separated metric names (default: revenue.mrr). Options: revenue.mrr, revenue.arr' },
      starts_at: { description: 'Start date (ISO 8601, required). Example: 2026-04-22T00:00:00Z' },
      ends_at: { description: 'End date (ISO 8601, required). Example: 2026-05-13T00:00:00Z' },
      granularity: { description: 'day, week, month, or year' },
      currency: { description: 'Currency code (default: usd)' },
      group_by: { description: 'Comma-separated dimensions to group by. Options: product, price, customer, subscription' },
    },
    annotations: { readOnlyHint: true },
  });
}
