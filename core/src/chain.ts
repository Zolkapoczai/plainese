// Hash-chained ledger and Merkle root (PILOT-TECH-TERV.md 6.6).
// Each entry commits to its sequence number, the previous entry's hash and the canonical JSON of
// its record. The chain alone shows edits that were not covered up; an attacker who rewrites every
// hash after the edit is caught only by an anchor kept outside our systems (the root or head hash
// sent to the customer), which is why verifyChain takes one.

import { canonicalJson } from './canonical.ts';
import { fromHex, sha256, sha256Hex, toHex } from './hash.ts';

export const GENESIS = '0'.repeat(64);
const DOMAIN = 'plainese-ledger-v1';

export interface LedgerEntry<R = unknown> {
  seq: number;
  prev: string;
  hash: string;
  record: R;
}

export function entryHash(seq: number, prev: string, record: unknown): Promise<string> {
  return sha256Hex(`${DOMAIN}\n${seq}\n${prev}\n${canonicalJson(record)}`);
}

/** Appends to a chain whose last entry is `last` (null for a new chain). */
export async function appendEntry<R>(last: LedgerEntry | null, record: R): Promise<LedgerEntry<R>> {
  const seq = last ? last.seq + 1 : 0;
  const prev = last ? last.hash : GENESIS;
  return { seq, prev, hash: await entryHash(seq, prev, record), record };
}

export type Break = { seq: number; reason: 'hash' | 'link' | 'seq' | 'anchor' };

export interface VerifyOptions {
  /** Hash the first entry should link to (the hash before this slice). Default GENESIS. */
  prev?: string;
  /** Head hash kept outside our systems: the entry with this seq must have this hash. */
  anchor?: { seq: number; hash: string };
}

/** Returns every break, in order. An empty list means the slice is intact (and matches the anchor). */
export async function verifyChain(entries: readonly LedgerEntry[], opts: VerifyOptions = {}): Promise<Break[]> {
  const breaks: Break[] = [];
  let prev = opts.prev ?? GENESIS;
  let expectedSeq = entries[0]?.seq ?? 0;
  for (const e of entries) {
    if (e.seq !== expectedSeq) breaks.push({ seq: e.seq, reason: 'seq' });
    if (e.prev !== prev) breaks.push({ seq: e.seq, reason: 'link' });
    if ((await entryHash(e.seq, e.prev, e.record)) !== e.hash) breaks.push({ seq: e.seq, reason: 'hash' });
    prev = e.hash;
    expectedSeq = e.seq + 1;
  }
  if (opts.anchor) {
    const a = opts.anchor;
    const e = entries.find((x) => x.seq === a.seq);
    if (!e || e.hash !== a.hash) breaks.push({ seq: a.seq, reason: 'anchor' });
  }
  return breaks;
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

// RFC 9162 section 2.1.1: MTH({}) = SHA-256(), leaf = SHA-256(0x00 || d), node = SHA-256(0x01 || l || r),
// split at the largest power of two smaller than n.
async function mth(leaves: readonly Uint8Array[]): Promise<Uint8Array> {
  const n = leaves.length;
  if (n === 0) return sha256(new Uint8Array());
  if (n === 1) return sha256(concat(new Uint8Array([0]), leaves[0]!));
  let k = 1;
  while (k * 2 < n) k *= 2;
  return sha256(concat(new Uint8Array([1]), await mth(leaves.slice(0, k)), await mth(leaves.slice(k))));
}

/** Merkle tree head over entry hashes (hex), as RFC 9162 defines it. */
export async function merkleRoot(hashes: readonly string[]): Promise<string> {
  return toHex(await mth(hashes.map(fromHex)));
}
