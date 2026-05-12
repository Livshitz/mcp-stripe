import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

const SLIM_KEYS = ['id', 'object', 'status', 'amount', 'currency', 'customer', 'email', 'name', 'description', 'created', 'current_period_end', 'cancel_at_period_end', 'metadata'];

function slim(item: unknown): unknown {
  if (!item || typeof item !== 'object') return item;
  const rec = item as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of SLIM_KEYS) {
    if (k in rec) out[k] = rec[k];
  }
  return out;
}

function makePreview(data: unknown): unknown {
  if (Array.isArray(data)) return data.slice(0, 2).map(slim);
  if (data && typeof data === 'object' && 'data' in (data as object)) {
    const env = data as Record<string, unknown>;
    const items = Array.isArray(env.data) ? env.data.slice(0, 2).map(slim) : env.data;
    return { object: env.object, has_more: env.has_more, data: items };
  }
  return slim(data);
}

export class FileCache {
  public dir: string;

  constructor(dir = '.mcp-stripe/cache') {
    this.dir = resolve(dir);
    mkdirSync(this.dir, { recursive: true });
  }

  write(toolName: string, label: string, data: unknown) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const safe = label.replace(/[^a-z0-9]/gi, '_') || 'data';
    const filePath = join(this.dir, `${toolName}_${safe}_${ts}.json`);
    const json = JSON.stringify(data, null, 2);
    writeFileSync(filePath, json, 'utf-8');
    const isArray = Array.isArray(data);
    const rec = !isArray && data && typeof data === 'object' ? data as Record<string, unknown> : null;
    const isEnvelope = rec && Array.isArray(rec.data);
    const count = isArray ? data.length : isEnvelope ? (rec!.data as unknown[]).length : undefined;
    return {
      file: filePath,
      type: isArray ? 'array' : typeof data,
      ...(count != null && { count }),
      ...(isEnvelope && { has_more: rec!.has_more }),
      sizeBytes: json.length,
      preview: makePreview(data),
    };
  }
}
