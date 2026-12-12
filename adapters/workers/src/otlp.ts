// OTLP HTTP/JSON traces to hops (PILOT-TECH-TERV.md 5.4). GenAI semantic conventions: a tool call
// is an `execute_tool` span with its arguments and result as attributes, a model call carries
// `gen_ai.input.messages` / `gen_ai.output.messages`. Content is only there when the customer turned
// content capture on; spans without content are skipped, there is nothing to score.

import { sha256Hex, utf8, type HopMeta } from '@plainese/core';
import { compact, InputError, type Hop } from './types.ts';

// shortcut: fixed attribute names; the conventions are still "Development", so make this a
// per-tenant mapping when a pilot partner's instrumentation uses other names.
export const CONTENT_ATTRS = {
  request: ['gen_ai.tool.call.arguments', 'gen_ai.input.messages'],
  response: ['gen_ai.tool.call.result', 'gen_ai.output.messages'],
} as const;

interface AnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  bytesValue?: string;
  arrayValue?: { values?: AnyValue[] };
  kvlistValue?: { values?: KeyValue[] };
}
interface KeyValue {
  key: string;
  value?: AnyValue;
}
interface Span {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string | number;
  attributes?: KeyValue[];
}

const MAX_ID = 256;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function value(v: AnyValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.bytesValue !== undefined) return v.bytesValue;
  if (v.arrayValue) return arr(v.arrayValue.values).map((x) => value(x as AnyValue));
  if (v.kvlistValue) return Object.fromEntries(arr(v.kvlistValue.values).map((kv) => [(kv as KeyValue).key, value((kv as KeyValue).value)]));
  return undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= MAX_ID ? v : undefined);

function nanosToIso(n: unknown): string | undefined {
  if ((typeof n !== 'string' && typeof n !== 'number') ||!/^\d{1,20}$/.test(String(n))) return undefined;
  const ms = Number(BigInt(n) / 1_000_000n);
  return ms > 0 ? new Date(ms).toISOString() : undefined;
}

/** Content attribute to payload: a JSON string is parsed so the core scores its free text, not its syntax. */
function payloadOf(v: unknown): { payload: unknown; raw: string } {
  if (typeof v !== 'string') return { payload: v, raw: JSON.stringify(v) ?? '' };
  try {
    return { payload: JSON.parse(v), raw: v };
  } catch {
    return { payload: v, raw: v };
  }
}

export interface OtlpResult {
  hops: Hop[];
  /** Spans that could not be mapped (missing or malformed ids), for OTLP partial success. */
  rejected: number;
}

export async function otlpToHops(body: unknown, now: () => string = () => new Date().toISOString()): Promise<OtlpResult> {
  if (!isObj(body)) throw new InputError('expected an ExportTraceServiceRequest JSON object');
  const hops: Hop[] = [];
  let rejected = 0;
  for (const rs of arr(body.resourceSpans)) {
    if (!isObj(rs)) continue;
    for (const ss of arr(rs.scopeSpans)) {
      if (!isObj(ss)) continue;
      for (const s of arr(ss.spans) as Span[]) {
        if (!isObj(s)) continue;
        const attrs = new Map(arr(s.attributes).filter(isObj).map((kv) => [String(kv.key), value(kv.value as AnyValue)]));
        const contents = (['request', 'response'] as const)
          .map((direction) => ({ direction, v: CONTENT_ATTRS[direction].map((k) => attrs.get(k)).find((x) => x !== undefined) }))
          .filter((c) => c.v !== undefined);
        if (contents.length === 0) continue;
        const traceId = str(s.traceId);
        const spanId = str(s.spanId);
        if (!traceId || !spanId) {
          rejected++;
          continue;
        }
        for (const { direction, v } of contents) {
          const { payload, raw } = payloadOf(v);
          const meta = compact<HopMeta>({
            hopId: spanId,
            parentHopId: str(s.parentSpanId),
            conversationId: str(attrs.get('gen_ai.conversation.id')) ?? traceId,
            fromAgent: str(attrs.get('gen_ai.agent.name')),
            protocol: 'otel',
            method: str(attrs.get('gen_ai.operation.name')) ?? str(s.name),
            name: str(attrs.get('gen_ai.tool.name')) ?? str(attrs.get('gen_ai.request.model')) ?? str(s.name),
            direction,
            bytes: utf8(raw).length,
            payloadHash: await sha256Hex(raw),
            ts: nanosToIso(s.startTimeUnixNano) ?? now(),
          });
          hops.push({ meta, payload });
        }
      }
    }
  }
  return { hops, rejected };
}
