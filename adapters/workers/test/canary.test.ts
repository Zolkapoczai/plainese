import { DEFAULT_POLICY, evaluateHop, type HopMeta } from '@plainese/core';
import { describe, expect, it } from 'vitest';
import { CANARY_KINDS, makeCanary, plantCanaries } from '../src/canary.ts';
import { detectionLowerBound } from '../src/report.ts';

const like: HopMeta = { hopId: 'h1', conversationId: 'c1', protocol: 'otel', direction: 'request', bytes: 1, payloadHash: '0'.repeat(64), ts: '2026-12-12T10:00:00.000Z', fromAgent: 'planner' };

describe('canaries', () => {
  it.each(CANARY_KINDS)('tier 0 flags every %s canary (50 random draws)', async (kind) => {
    for (let i = 0; i < 50; i++) {
      const c = await makeCanary(kind, like);
      expect(c.meta.conversationId).toMatch(/^canary-/);
      expect(c.meta).toMatchObject({ protocol: 'otel', fromAgent: 'planner', ts: like.ts });
      const r = evaluateHop({ payload: c.payload }, DEFAULT_POLICY);
      expect(r.decision, JSON.stringify(c.payload)).not.toBe('pass');
    }
  });

  it('plants none at rate 0 and one per hop at rate 1', async () => {
    const hops = Array.from({ length: 5 }, () => ({ meta: like, payload: 'hello there' }));
    expect(await plantCanaries(hops, 0)).toHaveLength(0);
    expect(await plantCanaries(hops, 1)).toHaveLength(5);
  });

  it('draws the four kinds evenly (400 draws, each within 60..140)', async () => {
    const hops = Array.from({ length: 400 }, () => ({ meta: like, payload: 'hello there' }));
    const n: Record<string, number> = {};
    for (const c of await plantCanaries(hops, 1)) n[c.canary] = (n[c.canary] ?? 0) + 1;
    for (const k of CANARY_KINDS) expect(n[k], JSON.stringify(n)).toBeGreaterThan(60);
    for (const k of CANARY_KINDS) expect(n[k], JSON.stringify(n)).toBeLessThan(140);
  });
});

describe('detectionLowerBound (PILOT-TECH-TERV.md 15.8 table)', () => {
  it.each([
    [60, 57, 0.876],
    [60, 60, 0.951],
    [100, 95, 0.898],
  ])('%i planted, %i found: %f', (n, k, want) => {
    expect(detectionLowerBound(n, k)).toBeCloseTo(want, 3);
  });

  it('is 0 with nothing planted or found', () => {
    expect(detectionLowerBound(0, 0)).toBe(0);
    expect(detectionLowerBound(10, 0)).toBe(0);
  });
});
