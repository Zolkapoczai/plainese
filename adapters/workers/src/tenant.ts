// Tenant creation: a fresh API key (shown once, stored only as its SHA-256), a validated policy and a
// canary rate. Returns the SQL for D1; scripts/create-tenant.ts runs it through wrangler.

import { parsePolicy, sha256Hex } from '@plainese/core';

export const keyHash = (key: string): Promise<string> => sha256Hex(key);

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

export interface NewTenant {
  id: string;
  /** The API key in clear. Exists only in this return value. */
  key: string;
  sql: string;
}

export async function newTenant(name: string, opts: { policy?: unknown; canaryRate?: number } = {}): Promise<NewTenant> {
  if (!/^[\p{L}\p{N} ._-]{1,100}$/u.test(name)) throw new Error('name: 1 to 100 letters, digits, spaces, dots, dashes or underscores');
  const rate = opts.canaryRate ?? 0;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error('canary rate: a number from 0 to 1');
  const policy = parsePolicy(opts.policy ?? {});
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = `pln_${btoa(String.fromCharCode(...raw)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
  const id = crypto.randomUUID();
  const sql = `INSERT INTO tenants (id, name, key_hash, policy, canary_rate, created_at) VALUES (${q(id)}, ${q(name)}, ${q(await keyHash(key))}, ${q(JSON.stringify(policy))}, ${rate}, ${q(new Date().toISOString())});`;
  return { id, key, sql };
}
