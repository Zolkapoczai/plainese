// Queue consumer side: score each hop with the core and store the ledger record. No content is stored.

import { canonicalJson, evaluateHop, ledgerRecord, parsePolicy, policyVersion, type Policy } from '@plainese/core';
import type { HopMsg } from './types.ts';

/** Ingest sees a copy of the traffic and can stop nothing, so every hop is scored in shadow mode. */
export const asShadow = (p: Policy): Policy => ({ ...p, mode: 'shadow', overrides: p.overrides.map((o) => ({ ...o, mode: 'shadow' })) });

const INSERT = `INSERT OR IGNORE INTO hops (tenant_id, hop_id, direction, conversation_id, parent_hop_id, from_agent,
  to_agent, protocol, method, name, bytes, payload_hash, ts, scored_at, score, decision, policy_version, canary, record)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Scores and stores a batch. Idempotent (INSERT OR IGNORE on tenant, conversation, hop, direction), so a retried batch is safe. */
export async function scoreBatch(db: D1Database, msgs: readonly HopMsg[]): Promise<number> {
  const policies = new Map<string, { policy: Policy; version: string } | null>();
  const stmts: D1PreparedStatement[] = [];
  const scoredAt = new Date().toISOString();
  for (const m of msgs) {
    if (!policies.has(m.tenantId)) {
      const row = await db.prepare('SELECT policy FROM tenants WHERE id = ?').bind(m.tenantId).first<{ policy: string }>();
      const policy = row ? parsePolicy(JSON.parse(row.policy)) : null;
      // the version is the tenant's own policy, so an auditor can match it; only scoring is forced to shadow
      policies.set(m.tenantId, policy && { policy: asShadow(policy), version: await policyVersion(policy) });
    }
    const p = policies.get(m.tenantId);
    if (!p) continue; // tenant deleted after ingest: drop, retrying cannot help
    const result = evaluateHop({ payload: m.payload, bytes: m.meta.bytes, ...(m.meta.name && { name: m.meta.name }), ...(m.meta.method && { method: m.meta.method }) }, p.policy);
    const r = ledgerRecord(m.meta, result, p.version);
    stmts.push(db.prepare(INSERT).bind(
      m.tenantId, r.hopId, r.direction, r.conversationId, r.parentHopId ?? null, r.fromAgent ?? null,
      r.toAgent ?? null, r.protocol, r.method ?? null, r.name ?? null, r.bytes, r.payloadHash, r.ts, scoredAt,
      r.score, r.decision, r.policyVersion, m.canary ?? null, canonicalJson(r),
    ));
  }
  if (stmts.length) await db.batch(stmts);
  return stmts.length;
}
