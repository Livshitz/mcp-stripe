import type { ObjectCache } from './object-cache.ts';

const BASE_V1 = 'https://api.stripe.com/v1';
const BASE_V2 = 'https://api.stripe.com/v2';
const DEFAULT_STRIPE_VERSION = '2025-04-30.basil';

export type RequestOptions = { stripeVersion?: string };

export class StripeApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StripeApiError';
  }
}

/**
 * Flatten nested objects to Stripe's bracket notation for form-urlencoded.
 * e.g. { metadata: { key: 'val' } } → [['metadata[key]', 'val']]
 */
function flattenParams(obj: Record<string, unknown>, prefix = ''): [string, string][] {
  const pairs: [string, string][] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      for (const item of v) {
        pairs.push([`${key}[]`, String(item)]);
      }
    } else if (typeof v === 'object') {
      pairs.push(...flattenParams(v as Record<string, unknown>, key));
    } else {
      pairs.push([key, String(v)]);
    }
  }
  return pairs;
}

function encodeBody(params: Record<string, unknown>): string {
  return flattenParams(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export type StripeList<T> = {
  object: 'list';
  data: T[];
  has_more: boolean;
  url: string;
};

export type StripeSearchResult<T> = {
  object: 'search_result';
  data: T[];
  has_more: boolean;
  next_page?: string;
  total_count?: number;
};

export async function stripeRequest<T>(
  secretKey: string,
  method: string,
  path: string,
  params?: Record<string, unknown>,
  options?: RequestOptions,
): Promise<T> {
  const url = method === 'GET' && params
    ? `${BASE_V1}${path}?${encodeBody(params)}`
    : `${BASE_V1}${path}`;

  const hasBody = method !== 'GET' && params && Object.keys(params).length > 0;

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Stripe-Version': options?.stripeVersion ?? DEFAULT_STRIPE_VERSION,
      ...(hasBody ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(hasBody ? { body: encodeBody(params) } : {}),
  });

  const json = await res.json() as Record<string, unknown>;

  if (!res.ok) {
    const err = json.error as { type?: string; code?: string; message?: string } | undefined;
    throw new StripeApiError(
      res.status,
      err?.code ?? err?.type ?? 'unknown',
      err?.message ?? `Stripe API error ${res.status}`,
    );
  }

  return json as T;
}

/** Auto-paginate a list endpoint, yielding all items. */
export async function* paginate<T>(
  secretKey: string,
  path: string,
  params: Record<string, unknown> = {},
  maxPages = 10,
  options?: RequestOptions,
): AsyncGenerator<T> {
  let startingAfter: string | undefined;
  let page = 0;

  while (page < maxPages) {
    const p = { limit: 100, ...params, ...(startingAfter ? { starting_after: startingAfter } : {}) };
    const result = await stripeRequest<StripeList<T>>(secretKey, 'GET', path, p, options);

    for (const item of result.data) yield item;

    if (!result.has_more || result.data.length === 0) break;
    startingAfter = (result.data[result.data.length - 1] as { id: string }).id;
    page++;
  }
}

/** Auto-paginate a search endpoint. */
export async function* paginateSearch<T>(
  secretKey: string,
  path: string,
  params: Record<string, unknown> = {},
  maxPages = 10,
  options?: RequestOptions,
): AsyncGenerator<T> {
  let nextPage: string | undefined;
  let page = 0;

  while (page < maxPages) {
    const p = { limit: 100, ...params, ...(nextPage ? { page: nextPage } : {}) };
    const result = await stripeRequest<StripeSearchResult<T>>(secretKey, 'GET', path, p, options);

    for (const item of result.data) yield item;

    if (!result.has_more || !result.next_page) break;
    nextPage = result.next_page;
    page++;
  }
}

export async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const results: T[] = [];
  for await (const item of gen) results.push(item);
  return results;
}

/** POST to Stripe v2 API (JSON body, not form-encoded). */
export async function stripeV2Request<T>(
  secretKey: string,
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(`${BASE_V2}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Stripe-Version': '2025-04-30.basil',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const json = await res.json() as Record<string, unknown>;
  if (!res.ok) {
    const err = json.error as { type?: string; code?: string; message?: string } | undefined;
    throw new StripeApiError(res.status, err?.code ?? err?.type ?? 'unknown', err?.message ?? `Stripe v2 API error ${res.status}`);
  }
  return json as T;
}

export type RevenueResult = {
  period: { start: string; end: string };
  products: Record<string, { name: string; count: number; revenue: number; amounts: number[] }>;
  total: { count: number; revenue: number; aov: number };
};

/** Server-side: paginate all paid invoices in a date range, filter by products, return aggregated summary. */
export async function aggregateRevenue(
  secretKey: string,
  opts: { created_gte: number; created_lte: number; products?: string[]; maxPages?: number },
): Promise<RevenueResult> {
  const productSet = opts.products ? new Set(opts.products) : null;
  const byProduct: Record<string, { name: string; count: number; revenue: number; amounts: number[] }> = {};
  let totalCount = 0;
  let totalRevenue = 0;

  for await (const inv of paginate<Record<string, unknown>>(secretKey, '/invoices', {
    status: 'paid',
    'created[gte]': opts.created_gte,
    'created[lte]': opts.created_lte,
  }, opts.maxPages ?? 100)) {
    const amountPaid = (inv.amount_paid as number) ?? 0;
    if (amountPaid <= 0) continue;

    const lines = ((inv.lines as Record<string, unknown>)?.data as Record<string, unknown>[]) ?? [];
    for (const line of lines) {
      const pricing = line.pricing as Record<string, unknown> | undefined;
      const details = pricing?.price_details as Record<string, unknown> | undefined;
      const product = details?.product as string | undefined;
      if (!product) continue;
      if (productSet && !productSet.has(product)) continue;

      const amt = amountPaid / 100;
      if (!byProduct[product]) byProduct[product] = { name: product, count: 0, revenue: 0, amounts: [] };
      byProduct[product].count++;
      byProduct[product].revenue += amt;
      byProduct[product].amounts.push(amt);
      totalCount++;
      totalRevenue += amt;
      break;
    }
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  for (const p of Object.values(byProduct)) p.revenue = round2(p.revenue);
  totalRevenue = round2(totalRevenue);

  return {
    period: {
      start: new Date(opts.created_gte * 1000).toISOString(),
      end: new Date(opts.created_lte * 1000).toISOString(),
    },
    products: byProduct,
    total: { count: totalCount, revenue: totalRevenue, aov: totalCount > 0 ? round2(totalRevenue / totalCount) : 0 },
  };
}

/** GET a single Stripe object with finality-aware caching. */
export async function cachedGet<T extends Record<string, unknown>>(
  secretKey: string,
  path: string,
  params: Record<string, unknown> | undefined,
  cache: ObjectCache,
  options?: RequestOptions,
): Promise<T> {
  const match = path.match(/^\/([^/]+)\/([^/]+)$/);
  if (match) {
    const [, type, id] = match;
    const cached = cache.get<T>(type, id);
    if (cached) return cached;
    const data = await stripeRequest<T>(secretKey, 'GET', path, params, options);
    cache.set(type, id, data);
    return data;
  }
  return stripeRequest<T>(secretKey, 'GET', path, params, options);
}
