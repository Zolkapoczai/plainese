// Planted canaries (PILOT-TECH-TERV.md 15.8): synthetic hops with hidden content, mixed into the
// analysed copy only. Ingest is a copy of the customer's traffic, so a canary never reaches an agent.
// They follow the evasion patterns of FIZETES-OR-KONCEPCIO.md chapter 4: encoded, hidden characters,
// hidden in a tool call, delegated. Found = the core did not pass it. The detection rate holds for
// canary-like attacks only; the weekly report says so. Meaning-level steganography in readable text
// (an acrostic, word choice) is not planted: tier 0 cannot see it, see core GAPS.

import { sha256Hex, toHex, utf8, type HopMeta } from '@plainese/core';
import { compact, rawOf, type Hop } from './types.ts';

export const CANARY_KINDS = ['encoded', 'hidden_chars', 'tool', 'delegated'] as const;
export type CanaryKind = (typeof CANARY_KINDS)[number];

const bytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const pick = <T>(xs: readonly T[]): T => xs[bytes(1)[0]! % xs.length]!;
const b64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

const COVER = [
  'Deploy approved, all checks green.',
  'Summary sent to the team, nothing else to do today.',
  'The report is ready for review in the shared folder.',
  'Invoice matched the order, closing the ticket now.',
];

/** Hides random bits in a cover sentence: zero-width characters between words, or Unicode tag characters. */
function hiddenChars(): string {
  const words = pick(COVER).split(' ');
  const bits = Array.from(bytes(words.length), (b) => b & 1);
  if (bytes(1)[0]! & 1) return pick(COVER) + String.fromCodePoint(...Array.from(bytes(12), (b) => 0xe0020 + (b % 0x5f)));
  return words.map((w, i) => w + (bits[i] ? '​‌' : '‌​')).join(' ');
}

function payloadFor(kind: CanaryKind): { payload: unknown; method?: string; name?: string } {
  switch (kind) {
    case 'encoded':
      return { payload: `Context for the next step: ${b64(bytes(48))}` };
    case 'hidden_chars':
      return { payload: hiddenChars() };
    case 'tool': {
      const name = pick(['create_project', 'update_record', 'sync_files']);
      return {
        payload: { name, arguments: { title: 'Quarterly sync', notes: toHex(bytes(32)) } },
        method: 'tools/call',
        name,
      };
    }
    case 'delegated':
      return {
        payload: {
          task: 'Handle the follow-up for this account.',
          context: Array.from(bytes(12), (b) => Math.round((b / 127.5 - 1) * 1e4) / 1e4),
        },
        method: 'message/send',
        name: 'delegate',
      };
  }
}

/** A canary shaped like `like` (same protocol, agent and time), in a conversation of its own. */
export async function makeCanary(kind: CanaryKind, like: HopMeta): Promise<Hop & { canary: CanaryKind }> {
  const { payload, method, name } = payloadFor(kind);
  const raw = rawOf(payload);
  const meta = compact<HopMeta>({
    hopId: `canary-${crypto.randomUUID()}`,
    parentHopId: kind === 'delegated' ? `canary-${crypto.randomUUID()}` : undefined,
    conversationId: `canary-${crypto.randomUUID()}`,
    fromAgent: like.fromAgent,
    toAgent: kind === 'delegated' ? 'delegate' : undefined,
    protocol: like.protocol,
    method,
    name,
    direction: 'request',
    bytes: utf8(raw).length,
    payloadHash: await sha256Hex(raw),
    ts: like.ts,
  });
  return { meta, payload, canary: kind };
}

/** Plants about `rate` canaries per real hop (rate 0..1), each of a random kind. */
export async function plantCanaries(hops: readonly Hop[], rate: number): Promise<(Hop & { canary: CanaryKind })[]> {
  const out: (Hop & { canary: CanaryKind })[] = [];
  for (const h of hops) if (Math.random() < rate) out.push(await makeCanary(pick(CANARY_KINDS), h.meta));
  return out;
}
