// JSONL ingest: one hop per line, for customers who export their own agent logs.
// {"conversation_id":"c1","hop_id":"h1","payload":...,"direction":"request","parent_hop_id":"h0",
//  "from_agent":"planner","to_agent":"coder","method":"tools/call","name":"create_ticket","ts":"2026-12-12T10:00:00Z"}
// All or nothing: one bad line rejects the request with its line number.

import { sha256Hex, utf8, type Direction, type HopMeta } from '@plainese/core';
import { compact, InputError, rawOf, type Hop } from './types.ts';

const MAX_ID = 256;
const OPTIONAL = ['parent_hop_id', 'from_agent', 'to_agent', 'method', 'name'] as const;
const KNOWN = new Set<string>(['conversation_id', 'hop_id', 'payload', 'direction', 'ts', ...OPTIONAL]);

function id(o: Record<string, unknown>, k: string, line: number, required: boolean): string | undefined {
  const v = o[k];
  if (v === undefined && !required) return undefined;
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_ID) throw new InputError(`line ${line}: ${k} must be a string of 1 to ${MAX_ID} characters`);
  return v;
}

export async function jsonlToHops(text: string, now: () => string = () => new Date().toISOString()): Promise<Hop[]> {
  const hops: Hop[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!.trim();
    if (lineText === '') continue;
    const line = i + 1;
    let o: unknown;
    try {
      o = JSON.parse(lineText);
    } catch {
      throw new InputError(`line ${line}: not valid JSON`);
    }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new InputError(`line ${line}: expected an object`);
    const r = o as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!KNOWN.has(k)) throw new InputError(`line ${line}: unknown field ${k}`);
    if (r.payload === undefined) throw new InputError(`line ${line}: payload is required`);
    const direction = (r.direction ?? 'request') as Direction;
    if (direction !== 'request' && direction !== 'response') throw new InputError(`line ${line}: direction must be request or response`);
    let ts = now();
    if (r.ts !== undefined) {
      const t = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN;
      if (Number.isNaN(t)) throw new InputError(`line ${line}: ts must be an ISO 8601 time`);
      ts = new Date(t).toISOString();
    }
    let raw: string;
    try {
      raw = rawOf(r.payload);
    } catch {
      throw new InputError(`line ${line}: payload has a number out of range`); // JSON.parse turns 1e400 into Infinity
    }
    const meta = compact<HopMeta>({
      hopId: id(r, 'hop_id', line, true)!,
      parentHopId: id(r, 'parent_hop_id', line, false),
      conversationId: id(r, 'conversation_id', line, true)!,
      fromAgent: id(r, 'from_agent', line, false),
      toAgent: id(r, 'to_agent', line, false),
      protocol: 'jsonl',
      method: id(r, 'method', line, false),
      name: id(r, 'name', line, false),
      direction,
      bytes: utf8(raw).length,
      payloadHash: await sha256Hex(raw),
      ts,
    });
    hops.push({ meta, payload: r.payload });
  }
  return hops;
}
