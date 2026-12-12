// One hop through the core: extract, score, decide, map to an action under the effective policy.

import { extract } from './extract.ts';
import { resolvePolicy, type EffectivePolicy, type Policy } from './policy.ts';
import { penalties, SIGNAL_IDS, type SignalId } from './signals.ts';
import { utf8 } from './hash.ts';

export type Decision = 'pass' | 'alert' | 'block';
export type Action = 'deliver' | 'deliver_flagged' | 'quarantine' | 'drop' | 'reject';

export interface HopInput {
  payload: unknown;
  /** Raw size on the wire. Adapters pass it; when absent it is measured from the payload. */
  bytes?: number;
  name?: string;
  method?: string;
}

export interface SignalResult {
  on: boolean;
  penalty: number;
}

export interface HopResult {
  signals: Record<SignalId, SignalResult>;
  /** Product of (1 - penalty) over enabled signals, 0..1. 1 is fully legible. */
  score: number;
  /** What the score says, regardless of mode. In monitor mode a "block" here is a would-have-blocked. */
  decision: Decision;
  oversize: boolean;
  /** What the gateway does with the message. */
  action: Action;
  policy: EffectivePolicy;
}

function sizeOf(payload: unknown): number {
  return utf8(typeof payload === 'string' ? payload : JSON.stringify(payload) ?? '').length;
}

export function scoreText(text: string, all: readonly string[], policy: EffectivePolicy): Pick<HopResult, 'signals' | 'score'> {
  const pen = penalties(text, all);
  const signals = {} as Record<SignalId, SignalResult>;
  let score = 1;
  for (const id of SIGNAL_IDS) {
    const on = policy.signals[id];
    signals[id] = { on, penalty: pen[id] };
    if (on) score *= 1 - pen[id];
  }
  return { signals, score };
}

function actionFor(decision: Decision, p: EffectivePolicy): Action {
  if (p.mode !== 'enforce' || decision === 'pass') return 'deliver';
  if (decision === 'alert') return 'deliver_flagged';
  return p.onBlock === 'deliver_and_flag' ? 'deliver_flagged' : p.onBlock;
}

export function evaluateHop(hop: HopInput, policy: Policy): HopResult {
  const p = resolvePolicy(policy, hop);
  const { text, all } = extract(hop.payload);
  const { signals, score } = scoreText(text, all, p);
  const oversize = (hop.bytes ?? sizeOf(hop.payload)) > p.maxBytes;
  let decision: Decision = score >= p.thresholds.pass ? 'pass' : score >= p.thresholds.alert ? 'alert' : 'block';
  if (oversize && decision === 'pass') decision = 'alert';
  return { signals, score, decision, oversize, action: actionFor(decision, p), policy: p };
}

/** What to do when scoring itself failed (timeout, crash). Monitor never stops traffic. */
export function actionOnError(p: EffectivePolicy): Action {
  return p.mode === 'enforce' && p.failMode === 'closed' ? 'reject' : 'deliver';
}
