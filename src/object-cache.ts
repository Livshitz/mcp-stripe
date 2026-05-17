import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const HOUR = 3600_000;
const DAY = 86400_000;

const DEFAULT_TTL = HOUR;
const PRODUCT_TTL = 7 * DAY;
const FINALITY_BUFFER = 7 * DAY;

interface CachedEntry { _cachedAt: number; [key: string]: unknown }

export class ObjectCache {
  constructor(public readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  get<T>(type: string, id: string): T | null {
    const path = this.path(type, id);
    if (!existsSync(path)) return null;
    try {
      const entry = JSON.parse(readFileSync(path, 'utf-8')) as CachedEntry;
      if (this.isExpired(entry)) return null;
      const { _cachedAt: _, ...data } = entry;
      return data as T;
    } catch { return null; }
  }

  set(type: string, id: string, data: Record<string, unknown>): void {
    const typeDir = join(this.dir, type);
    mkdirSync(typeDir, { recursive: true });
    const entry: CachedEntry = { ...data, _cachedAt: Date.now() };
    writeFileSync(this.path(type, id), JSON.stringify(entry));
  }

  private path(type: string, id: string): string {
    return join(this.dir, type, `${id.replace(/[/\\]/g, '_')}.json`);
  }

  private isExpired(entry: CachedEntry): boolean {
    const age = Date.now() - entry._cachedAt;
    const ttl = computeTtl(entry);
    return ttl !== Infinity && age > ttl;
  }
}

function computeTtl(obj: CachedEntry): number {
  const type = obj.object as string | undefined;

  if (type === 'invoice' && obj.status === 'paid') {
    const paidAt = (obj.status_transitions as any)?.paid_at ?? obj.created;
    if (typeof paidAt === 'number' && Date.now() - paidAt * 1000 > FINALITY_BUFFER) return Infinity;
    return DEFAULT_TTL;
  }

  if (type === 'subscription' && obj.status === 'canceled') return Infinity;

  if (type === 'product') return PRODUCT_TTL;

  return DEFAULT_TTL;
}
