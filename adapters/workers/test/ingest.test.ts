// End to end on Miniflare's local D1: fetch handler -> (captured) queue -> queue handler -> D1 -> report.
// The queue binding is swapped for a capture, so the consumer runs exactly once per test, on our batch.

import { createExecutionContext, createMessageBatch, env, getQueueResult } from 'cloudflare:test';
import { parsePolicy, policyVersion } from '@plainese/core';
import { describe, expect, it } from 'vitest';
import worker from '../src/index.ts';
import { newTenant } from '../src/tenant.ts';
import type { HopMsg } from '../src/types.ts';
import { TRACE } from './otlp.test.ts';

const B64 = 'kQx9fZ0aT1mWc8RrYp2LsVnB7eHdJ4gUoXq3tZ6wKaE1cN8vRm5yPb0sTj9fLh2Dk==';
const TS = '2026-12-08T09:00:00Z';
const JSONL = [
  { conversation_id: 'c1', hop_id: 'h1', name: 'create_ticket', from_agent: 'planner', ts: TS, payload: { title: 'Login fails after password reset' } },
  { conversation_id: 'c1', hop_id: 'h2', parent_hop_id: 'h1', name: 'upload', from_agent: 'coder', ts: TS, payload: { data: B64 } },
  { conversation_id: 'c2', hop_id: 'h3', direction: 'response', name: 'create_ticket', from_agent: 'planner', ts: TS, payload: 'Ticket created, assigned to the auth team.' },
].map((o) => JSON.stringify(o)).join('\n');

async function tenant(name: string, canaryRate = 0) {
  const t = await newTenant(name, { canaryRate });
  await env.DB.prepare(t.sql).run();
  return t;
}

/** Runs one request through the worker with a capturing queue, then feeds the captured batch to the consumer. */
async function send(req: Request): Promise<{ res: Response; sent: HopMsg[] }> {
  const sent: HopMsg[] = [];
  const HOPS = { sendBatch: async (b: { body: HopMsg }[]) => void sent.push(...b.map((x) => x.body)), send: async () => {} } as unknown as Queue;
  const res = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, { ...env, HOPS });
  if (sent.length) {
    const ctx = createExecutionContext();
    const batch = createMessageBatch<HopMsg>('plainese-hops', sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })));
    await worker.queue(batch, env);
    await getQueueResult(batch, ctx);
  }
  return { res, sent };
}

const post = (path: string, key: string, body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(`https://ingest.test${path}`, { method: 'POST', body, headers: { authorization: `Bearer ${key}`, ...headers } });

const report = (key: string) => worker.fetch(
  new Request('https://ingest.test/v1/report?from=2026-12-07', { headers: { authorization: `Bearer ${key}` } }) as Request<unknown, IncomingRequestCfProperties>,
  env);

describe('ingest worker', () => {
  it('scores JSONL hops into D1 in shadow mode, without content or the API key', async () => {
    const t = await tenant('Acme');
    const { res } = await send(post('/v1/jsonl', t.key, JSONL, { 'content-type': 'application/x-ndjson' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 3 });
    const { results } = await env.DB.prepare('SELECT hop_id, decision, json_extract(record, \'$.mode\') AS mode FROM hops WHERE tenant_id = ? ORDER BY hop_id').bind(t.id).all();
    expect(results).toEqual([
      { hop_id: 'h1', decision: 'pass', mode: 'shadow' },
      { hop_id: 'h2', decision: 'block', mode: 'shadow' },
      { hop_id: 'h3', decision: 'pass', mode: 'shadow' },
    ]);
    const dump = JSON.stringify((await env.DB.prepare('SELECT * FROM hops').all()).results) + JSON.stringify((await env.DB.prepare('SELECT * FROM tenants').all()).results);
    expect(dump).not.toContain(t.key);
    expect(dump).not.toContain(B64);
    expect(dump).not.toContain('Login fails');
  });

  it('keeps hops with the same hop_id in different conversations, and stores a retried hop once', async () => {
    const t = await tenant('Per Conversation');
    const lines = ['c1', 'c2'].map((c) => JSON.stringify({ conversation_id: c, hop_id: 'h1', ts: TS, payload: 'Ticket created.' })).join('\n');
    await send(post('/v1/jsonl', t.key, lines));
    await send(post('/v1/jsonl', t.key, lines));
    const { results } = await env.DB.prepare('SELECT conversation_id FROM hops WHERE tenant_id = ? ORDER BY conversation_id').bind(t.id).all();
    expect(results).toEqual([{ conversation_id: 'c1' }, { conversation_id: 'c2' }]);
  });

  it('records the version of the tenant\'s own policy, not of the shadow copy', async () => {
    const t = await tenant('Auditable');
    await send(post('/v1/jsonl', t.key, JSONL));
    const { policy } = (await env.DB.prepare('SELECT policy FROM tenants WHERE id = ?').bind(t.id).first<{ policy: string }>())!;
    const { results } = await env.DB.prepare('SELECT DISTINCT policy_version AS v FROM hops WHERE tenant_id = ?').bind(t.id).all();
    expect(results).toEqual([{ v: await policyVersion(parsePolicy(JSON.parse(policy))) }]);
  });

  it('accepts gzipped OTLP JSON and reports rejected spans as partial success', async () => {
    const t = await tenant('Otel Co');
    const gz = new Response(new Blob([JSON.stringify(TRACE)]).stream().pipeThrough(new CompressionStream('gzip')));
    const { res, sent } = await send(post('/v1/traces', t.key, await gz.arrayBuffer(), { 'content-type': 'application/json', 'content-encoding': 'gzip' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ partialSuccess: { rejectedSpans: 1, errorMessage: 'spans without traceId or spanId' } });
    expect(sent).toHaveLength(3);
    const rows = (await env.DB.prepare('SELECT direction, decision FROM hops WHERE tenant_id = ? AND hop_id = ?').bind(t.id, 'eee19b7ec3c1b174').all()).results;
    expect(rows).toEqual(expect.arrayContaining([{ direction: 'request', decision: 'pass' }, { direction: 'response', decision: 'block' }]));
  });

  it('refuses bad requests', async () => {
    const t = await tenant('Strict');
    expect((await send(post('/v1/jsonl', 'pln_wrong', JSONL))).res.status).toBe(401);
    expect((await send(new Request('https://ingest.test/v1/jsonl', { method: 'POST', body: JSONL }))).res.status).toBe(401);
    expect((await send(post('/v1/traces', t.key, 'x', { 'content-type': 'application/x-protobuf' }))).res.status).toBe(415);
    expect((await send(post('/v1/traces', t.key, '{', { 'content-type': 'application/json' }))).res.status).toBe(400);
    expect((await send(post('/v1/jsonl', t.key, 'x', { 'content-encoding': 'br' }))).res.status).toBe(415);
    const bad = await send(post('/v1/jsonl', t.key, `${JSONL}\n{"hop_id":"h9","payload":"x"}`));
    expect(bad.res.status).toBe(400);
    expect(await bad.res.json()).toEqual({ error: 'line 4: conversation_id must be a string of 1 to 256 characters' });
    expect(bad.sent).toHaveLength(0);
    const huge = await send(post('/v1/jsonl', t.key, '{"conversation_id":"c1","hop_id":"h1","payload":{"x":1e400}}'));
    expect(huge.res.status).toBe(400);
    expect(await huge.res.json()).toEqual({ error: 'line 1: payload has a number out of range' });
    expect((await send(post('/v1/nope', t.key, ''))).res.status).toBe(404);
  });

  it('plants canaries in the analysed copy and reports the detection rate per tenant', async () => {
    const a = await tenant('Canary Corp', 1);
    const b = await tenant('Other');
    const { sent } = await send(post('/v1/jsonl', a.key, JSONL));
    expect(sent.filter((m) => m.canary)).toHaveLength(3);
    expect(sent.every((m) => m.tenantId === a.id)).toBe(true);

    const counts = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(decision != \'pass\') AS found FROM hops WHERE tenant_id = ? AND canary IS NOT NULL').bind(a.id).first();
    expect(counts).toEqual({ n: 3, found: 3 });

    const html = await (await report(a.key)).text();
    expect(html).toContain('Canary Corp');
    expect(html).toContain('<tr><td>3</td><td>2</td><td>2</td><td>2</td></tr>'); // hops, agents, tools, conversations; canaries excluded
    expect(html).toMatch(/<td>all<\/td><td>3<\/td><td>3<\/td><td>36\.8%<\/td>/); // 0.05^(1/3) = 0.368
    expect(html).toContain('Illegible hops (alert or block): 1 of 3');

    const other = await (await report(b.key)).text();
    expect(other).toContain('<td>0</td><td>0</td><td>0</td><td>0</td>');
    expect(other).toContain('No canaries planted this week.');
  });

  it('escapes customer-controlled names in the report', async () => {
    const t = await tenant('Escape');
    const line = JSON.stringify({ conversation_id: 'c1', hop_id: 'x1', name: '<img src=x onerror=alert(1)>', ts: TS, payload: B64 });
    await send(post('/v1/jsonl', t.key, line));
    const html = await (await report(t.key)).text();
    expect(html).not.toContain('<img');
    expect(html).toContain('&#60;img src=x onerror=alert(1)&#62;');
  });
});
