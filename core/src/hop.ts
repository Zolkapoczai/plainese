// The hop model every entry point maps to (PILOT-TECH-TERV.md 6.3), and the ledger record built
// from it. A record never holds message content: only hashes, sizes, signals and the decision.

import type { Action, Decision, HopResult } from './evaluate.ts';
import type { Mode } from './policy.ts';
import type { SignalId } from './signals.ts';

export type Protocol = 'mcp' | 'a2a' | 'otel' | 'jsonl';
export type Direction = 'request' | 'response';

export interface HopMeta {
  hopId: string;
  parentHopId?: string;
  conversationId: string;
  fromAgent?: string;
  toAgent?: string;
  protocol: Protocol;
  method?: string;
  name?: string;
  direction: Direction;
  /** Size on the wire in bytes. */
  bytes: number;
  /** SHA-256 of the raw payload bytes, hex. */
  payloadHash: string;
  /** ISO 8601 time the gateway saw the hop. */
  ts: string;
  latencyAddedMs?: number;
}

export interface LedgerRecord extends HopMeta {
  mode: Mode;
  score: number;
  decision: Decision;
  action: Action;
  oversize: boolean;
  /** Penalty per enabled signal, rounded to 4 decimals. */
  signals: Partial<Record<SignalId, number>>;
  policyVersion: string;
}

const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;

export function ledgerRecord(meta: HopMeta, result: HopResult, policyVersion: string): LedgerRecord {
  const signals: Partial<Record<SignalId, number>> = {};
  for (const [id, s] of Object.entries(result.signals)) if (s.on) signals[id as SignalId] = round4(s.penalty);
  return {
    ...meta,
    mode: result.policy.mode,
    score: round4(result.score),
    decision: result.decision,
    action: result.action,
    oversize: result.oversize,
    signals,
    policyVersion,
  };
}
