#!/usr/bin/env bun
import { config } from 'dotenv';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const repoRoot = resolve(import.meta.dir, '../..');
const envIdx = process.argv.indexOf('--env-path');
const envPath = envIdx !== -1 ? resolve(process.cwd(), process.argv[envIdx + 1]!) : resolve(repoRoot, '.env');
config({ path: envPath });

import { RouterWrapper } from 'edge.libx.js';
import { augmentMcpWithSkillResource } from './with-skill-resource.ts';
import { loadConfig } from '../config.ts';
import { FileCache } from './file-cache.ts';
import { registerRoutes } from './routes.ts';

const cfg = loadConfig(process.env as Record<string, string | undefined>);
const fileCache = new FileCache(process.env.MCP_CACHE_DIR || resolve(repoRoot, '.mcp-stripe/cache'));

const rw = RouterWrapper.getNew('/api');
registerRoutes(rw, cfg, fileCache);

const pkgVersion = (JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf-8')) as { version: string }).version;

const modeLabel = cfg.isLiveMode ? '🔴 LIVE MODE' : '🧪 TEST MODE';
const writeLabel = cfg.allowWrites ? 'Write operations ENABLED' : 'Read-only (set STRIPE_ALLOW_WRITES=true for mutations)';

const mcp = rw.asMCP({
  name: 'mcp-stripe',
  version: pkgVersion,
  instructions: `Stripe API MCP server (${modeLabel}). ${writeLabel}.

All tools cache responses to disk. Each response: { file, type, count, sizeBytes, preview }.
Read the "file" path for full JSON data.

Key features:
- all=true on list endpoints to auto-paginate everything
- expand param to expand nested objects (comma-separated)
- Search endpoints support Stripe query syntax (e.g. email:"user@example.com")
- Covers: customers, products, prices, subscriptions, invoices, payment intents, charges, refunds, balance, payouts, disputes, payment methods, checkout sessions, payment links, coupons, events, setup intents, credit notes, connected accounts, transfers

MCP skill resource: skill://mcp-stripe/workflow`,
});

augmentMcpWithSkillResource(mcp, {
  serverName: 'mcp-stripe',
  repoRootAbs: repoRoot,
  skillRelativePath: '.claude/skills/mcp-stripe/SKILL.md',
});

if (process.argv.includes('--stdio')) {
  mcp.serveStdio();
} else {
  const { createServer } = await import('http');
  rw.router.all('/mcp', mcp.httpHandler as any);
  rw.catchNotFound();

  // Precedence: explicit --port flag > PORT env > default.
  // Range must be validated: the runtime clamps out-of-range ports (--port 99999 binds 65535),
  // which would serve on a port other than the one printed below.
  const parsePort = (value: string | undefined, source: string): number => {
    const n = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
    if (!(n >= 1 && n <= 65535)) throw new Error(`${source} must be a port number between 1 and 65535`);
    return n;
  };
  const portIdx = process.argv.indexOf('--port');
  const envPort = process.env.PORT?.trim();
  const port = portIdx !== -1 ? parsePort(process.argv[portIdx + 1], '--port') : envPort ? parsePort(envPort, 'PORT') : 3851;
  const server = createServer(rw.createServerAdapter());
  server.listen(port, () => {
    console.log(`[mcp-stripe] ${modeLabel} — ${writeLabel}`);
    console.log(`  REST:  http://localhost:${port}/api/customers`);
    console.log(`  MCP:   http://localhost:${port}/api/mcp`);
    console.log(`  Stdio: mcp-stripe --stdio`);
  });
}
