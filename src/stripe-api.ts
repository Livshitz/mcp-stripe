const BASE = 'https://api.stripe.com/v1';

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
): Promise<T> {
  const url = method === 'GET' && params
    ? `${BASE}${path}?${encodeBody(params)}`
    : `${BASE}${path}`;

  const hasBody = method !== 'GET' && params && Object.keys(params).length > 0;

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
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
): AsyncGenerator<T> {
  let startingAfter: string | undefined;
  let page = 0;

  while (page < maxPages) {
    const p = { limit: 100, ...params, ...(startingAfter ? { starting_after: startingAfter } : {}) };
    const result = await stripeRequest<StripeList<T>>(secretKey, 'GET', path, p);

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
): AsyncGenerator<T> {
  let nextPage: string | undefined;
  let page = 0;

  while (page < maxPages) {
    const p = { limit: 100, ...params, ...(nextPage ? { page: nextPage } : {}) };
    const result = await stripeRequest<StripeSearchResult<T>>(secretKey, 'GET', path, p);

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
