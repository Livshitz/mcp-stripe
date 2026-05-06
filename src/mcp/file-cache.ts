import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';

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
    return {
      file: filePath,
      type: Array.isArray(data) ? 'array' : typeof data,
      ...(Array.isArray(data) && { count: data.length }),
      sizeBytes: json.length,
      preview: Array.isArray(data) ? data.slice(0, 2) : data,
    };
  }
}
