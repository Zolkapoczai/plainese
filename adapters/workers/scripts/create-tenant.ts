// npm run tenant:create -- <name> [--canary-rate 0.05] [--policy policy.json]
// Writes the tenant to the local D1 (Miniflare state in .wrangler/) and prints the API key once.
// shortcut: local only; add --remote once the EU D1 database exists.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { newTenant } from '../src/tenant.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { 'canary-rate': { type: 'string' }, policy: { type: 'string' } },
});
const name = positionals.join(' ');
if (!name) {
  console.error('usage: npm run tenant:create -- <name> [--canary-rate 0.05] [--policy policy.json]');
  process.exit(2);
}

const t = await newTenant(name, {
  ...(values.policy && { policy: JSON.parse(readFileSync(values.policy, 'utf8')) }),
  ...(values['canary-rate'] && { canaryRate: Number(values['canary-rate']) }),
});

const dir = mkdtempSync(join(tmpdir(), 'plainese-'));
const file = join(dir, 'tenant.sql');
writeFileSync(file, t.sql, 'utf8');
try {
  const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
  execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'plainese', '--local', '--file', file], { stdio: ['ignore', 'ignore', 'inherit'] });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`tenant ${t.id} created (local D1)`);
console.log(`API key, shown once: ${t.key}`);
