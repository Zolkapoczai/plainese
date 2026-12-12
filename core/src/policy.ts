// Tenant policy: parsed and validated at the trust boundary (console, API, config file), then
// resolved per hop. See PILOT-TECH-TERV.md 6.5.

import { canonicalJson } from './canonical.ts';
import { sha256Hex } from './hash.ts';
import { SIGNAL_IDS, type SignalId } from './signals.ts';

export type Mode = 'shadow' | 'monitor' | 'enforce';
export type OnBlock = 'quarantine' | 'drop' | 'deliver_and_flag';
export type FailMode = 'open' | 'closed';

export interface Thresholds {
  /** Score at or above this passes. */
  pass: number;
  /** Score at or above this (and below pass) alerts; below it blocks. */
  alert: number;
}

export interface EffectivePolicy {
  mode: Mode;
  thresholds: Thresholds;
  maxBytes: number;
  onBlock: OnBlock;
  failMode: FailMode;
  signals: Record<SignalId, boolean>;
}

export interface Override {
  match: { name?: string; method?: string };
  mode?: Mode;
  thresholds?: Thresholds;
  maxBytes?: number;
  onBlock?: OnBlock;
  failMode?: FailMode;
  signals?: Partial<Record<SignalId, boolean>>;
}

export interface Policy extends EffectivePolicy {
  overrides: Override[];
}

export const DEFAULT_POLICY: Policy = {
  mode: 'monitor',
  thresholds: { pass: 0.8, alert: 0.5 },
  maxBytes: 256 * 1024,
  onBlock: 'quarantine',
  failMode: 'open',
  signals: { language: true, encoded: true, vector: true, entropy: true, hidden: true },
  overrides: [],
};

export class PolicyError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'PolicyError';
    this.path = path;
  }
}

const MODES: readonly Mode[] = ['shadow', 'monitor', 'enforce'];
const ON_BLOCK: readonly OnBlock[] = ['quarantine', 'drop', 'deliver_and_flag'];
const FAIL_MODES: readonly FailMode[] = ['open', 'closed'];
const MAX_BYTES_LIMIT = 16 * 1024 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);

function noExtraKeys(o: Obj, allowed: readonly string[], path: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new PolicyError(`${path}.${k}`, 'unknown field');
}

function oneOf<T extends string>(v: unknown, options: readonly T[], path: string): T {
  if (typeof v !== 'string' || !options.includes(v as T)) throw new PolicyError(path, `expected one of ${options.join(', ')}`);
  return v as T;
}

function thresholds(v: unknown, path: string): Thresholds {
  if (!isObj(v)) throw new PolicyError(path, 'expected an object');
  noExtraKeys(v, ['pass', 'alert'], path);
  const { pass, alert } = v;
  if (typeof pass !== 'number' || pass < 0 || pass > 1) throw new PolicyError(`${path}.pass`, 'expected a number in 0..1');
  if (typeof alert !== 'number' || alert < 0 || alert > 1) throw new PolicyError(`${path}.alert`, 'expected a number in 0..1');
  if (alert > pass) throw new PolicyError(path, 'alert must not be above pass');
  return { pass, alert };
}

function maxBytes(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_BYTES_LIMIT) {
    throw new PolicyError(path, `expected an integer in 1..${MAX_BYTES_LIMIT}`);
  }
  return v;
}

function signals(v: unknown, path: string): Partial<Record<SignalId, boolean>> {
  if (!isObj(v)) throw new PolicyError(path, 'expected an object');
  noExtraKeys(v, SIGNAL_IDS, path);
  const out: Partial<Record<SignalId, boolean>> = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x !== 'boolean') throw new PolicyError(`${path}.${k}`, 'expected true or false');
    out[k as SignalId] = x;
  }
  return out;
}

function nonEmpty(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 256) throw new PolicyError(path, 'expected a string of 1..256 characters');
  return v;
}

function override(v: unknown, path: string): Override {
  if (!isObj(v)) throw new PolicyError(path, 'expected an object');
  noExtraKeys(v, ['match', 'mode', 'thresholds', 'maxBytes', 'onBlock', 'failMode', 'signals'], path);
  if (!isObj(v.match)) throw new PolicyError(`${path}.match`, 'expected an object');
  noExtraKeys(v.match, ['name', 'method'], `${path}.match`);
  const match: Override['match'] = {};
  if (v.match.name !== undefined) match.name = nonEmpty(v.match.name, `${path}.match.name`);
  if (v.match.method !== undefined) match.method = nonEmpty(v.match.method, `${path}.match.method`);
  if (match.name === undefined && match.method === undefined) throw new PolicyError(`${path}.match`, 'needs name or method');
  const o: Override = { match };
  if (v.mode !== undefined) o.mode = oneOf(v.mode, MODES, `${path}.mode`);
  if (v.thresholds !== undefined) o.thresholds = thresholds(v.thresholds, `${path}.thresholds`);
  if (v.maxBytes !== undefined) o.maxBytes = maxBytes(v.maxBytes, `${path}.maxBytes`);
  if (v.onBlock !== undefined) o.onBlock = oneOf(v.onBlock, ON_BLOCK, `${path}.onBlock`);
  if (v.failMode !== undefined) o.failMode = oneOf(v.failMode, FAIL_MODES, `${path}.failMode`);
  if (v.signals !== undefined) o.signals = signals(v.signals, `${path}.signals`);
  return o;
}

/** Validates untrusted input and fills defaults. Throws PolicyError naming the bad field. */
export function parsePolicy(input: unknown): Policy {
  if (input === undefined) return structuredClone(DEFAULT_POLICY);
  if (!isObj(input)) throw new PolicyError('policy', 'expected an object');
  noExtraKeys(input, ['mode', 'thresholds', 'maxBytes', 'onBlock', 'failMode', 'signals', 'overrides'], 'policy');
  const d = DEFAULT_POLICY;
  const overrides = input.overrides ?? [];
  if (!Array.isArray(overrides) || overrides.length > 200) throw new PolicyError('policy.overrides', 'expected an array of at most 200');
  return {
    mode: input.mode === undefined ? d.mode : oneOf(input.mode, MODES, 'policy.mode'),
    thresholds: input.thresholds === undefined ? { ...d.thresholds } : thresholds(input.thresholds, 'policy.thresholds'),
    maxBytes: input.maxBytes === undefined ? d.maxBytes : maxBytes(input.maxBytes, 'policy.maxBytes'),
    onBlock: input.onBlock === undefined ? d.onBlock : oneOf(input.onBlock, ON_BLOCK, 'policy.onBlock'),
    failMode: input.failMode === undefined ? d.failMode : oneOf(input.failMode, FAIL_MODES, 'policy.failMode'),
    signals: { ...d.signals, ...(input.signals === undefined ? {} : signals(input.signals, 'policy.signals')) },
    overrides: overrides.map((o, i) => override(o, `policy.overrides[${i}]`)),
  };
}

/** The first override whose every given field matches the hop wins; the rest are ignored. */
export function resolvePolicy(policy: Policy, hop: { name?: string | undefined; method?: string | undefined }): EffectivePolicy {
  const { overrides, ...base } = policy;
  const o = overrides.find((x) =>
    (x.match.name === undefined || x.match.name === hop.name)
    && (x.match.method === undefined || x.match.method === hop.method));
  if (!o) return base;
  return {
    mode: o.mode ?? base.mode,
    thresholds: o.thresholds ?? base.thresholds,
    maxBytes: o.maxBytes ?? base.maxBytes,
    onBlock: o.onBlock ?? base.onBlock,
    failMode: o.failMode ?? base.failMode,
    signals: { ...base.signals, ...o.signals },
  };
}

/** Hash of the whole policy; every ledger record carries it, so a decision can be traced to its rule set. */
export function policyVersion(policy: Policy): Promise<string> {
  return sha256Hex(canonicalJson(policy));
}
