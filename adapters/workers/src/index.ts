// Ingest Worker (PILOT-TECH-TERV.md 6.1, A path, shadow mode).
//   POST /v1/traces   OTLP HTTP/JSON (ExportTraceServiceRequest), gzip allowed
//   POST /v1/jsonl    one hop per line
//   GET  /v1/report   weekly report as HTML, ?from=YYYY-MM-DD (default: the last 7 days)
// Every route needs `Authorization: Bearer <tenant API key>`. The key is never logged or stored;
// only its SHA-256 is looked up. Hops go to the queue and are scored by the consumer below.

import { plantCanaries } from './canary.ts';
import { jsonlToHops } from './jsonl.ts';
import { otlpToHops } from './otlp.ts';
import { renderReport, reportData } from './report.ts';
import { scoreBatch } from './score.ts';
import { keyHash } from './tenant.ts';
import { InputError, type Hop, type HopMsg } from './types.ts';

const MAX_BODY = 4 * 1024 * 1024;
// Queues limits: 128 KB per message, 256 KB and 100 messages per sendBatch.
const MAX_MSG = 100 * 1024;
const MAX_BATCH_BYTES = 240 * 1024;
const MAX_BATCH_MSGS = 100;

interface Tenant {
  id: string;
  name: string;
  canary_rate: number;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function authenticate(req: Request, db: D1Database): Promise<Tenant | null> {
  const m = /^Bearer (\S{1,200})$/.exec(req.headers.get('authorization') ?? '');
  if (!m) return null;
  return db.prepare('SELECT id, name, canary_rate FROM tenants WHERE key_hash = ?').bind(await keyHash(m[1]!)).first<Tenant>();
}

/** Reads the body up to MAX_BODY, after gzip if sent so; a gzip bomb stops at the limit too. */
async function readBody(req: Request): Promise<string> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) throw new InputError('body too large', 413);
  const enc = (req.headers.get('content-encoding') ?? 'identity').toLowerCase();
  if (enc !== 'identity' && enc !== 'gzip') throw new InputError(`content-encoding ${enc} not supported`, 415);
  if (!req.body) return '';
  const stream = enc === 'gzip' ? req.body.pipeThrough(new DecompressionStream('gzip')) : req.body;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY) {
      await reader.cancel();
      throw new InputError('body too large', 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return new TextDecoder().decode(out);
}

/** Queues the hops in batches within the Queues limits. A hop too big for a message is scored here. */
async function enqueue(env: Env, msgs: HopMsg[]): Promise<void> {
  const big: HopMsg[] = [];
  let batch: { body: HopMsg }[] = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length) await env.HOPS.sendBatch(batch);
    batch = [];
    bytes = 0;
  };
  for (const m of msgs) {
    const size = new TextEncoder().encode(JSON.stringify(m)).length;
    if (size > MAX_MSG) {
      big.push(m);
      continue;
    }
    if (batch.length === MAX_BATCH_MSGS || bytes + size > MAX_BATCH_BYTES) await flush();
    batch.push({ body: m });
    bytes += size;
  }
  await flush();
  if (big.length) await scoreBatch(env.DB, big);
}

async function ingest(env: Env, tenant: Tenant, hops: Hop[]): Promise<number> {
  const canaries = await plantCanaries(hops, tenant.canary_rate);
  await enqueue(env, [...hops, ...canaries].map((h) => ({ ...h, tenantId: tenant.id })));
  return hops.length;
}

function weekStart(param: string | null): Date {
  if (param === null) return new Date(Date.now() - 7 * 86_400_000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(param) || Number.isNaN(Date.parse(`${param}T00:00:00Z`))) throw new InputError('from must be YYYY-MM-DD');
  return new Date(`${param}T00:00:00Z`);
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;
    if (route !== 'POST /v1/traces' && route !== 'POST /v1/jsonl' && route !== 'GET /v1/report') return json(404, { error: 'not found' });
    const tenant = await authenticate(req, env.DB);
    if (!tenant) return json(401, { error: 'missing or unknown API key' });
    try {
      if (route === 'GET /v1/report') {
        const data = await reportData(env.DB, tenant.id, weekStart(url.searchParams.get('from')));
        return new Response(renderReport(data, tenant.name), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      const type = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (route === 'POST /v1/traces') {
        // shortcut: OTLP HTTP/protobuf is not decoded yet; exporters can set OTEL_EXPORTER_OTLP_PROTOCOL=http/json.
        if (type !== 'application/json') return json(415, { error: 'send OTLP as application/json (http/json)' });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          if (e instanceof InputError) throw e;
          throw new InputError('body is not valid JSON');
        }
        const { hops, rejected } = await otlpToHops(body);
        await ingest(env, tenant, hops);
        // OTLP/HTTP: 200 with ExportTraceServiceResponse; partialSuccess only when something was rejected
        return json(200, rejected ? { partialSuccess: { rejectedSpans: rejected, errorMessage: 'spans without traceId or spanId' } } : {});
      }
      const accepted = await ingest(env, tenant, await jsonlToHops(await readBody(req)));
      return json(202, { accepted });
    } catch (e) {
      if (e instanceof InputError) return json(e.status, { error: e.message });
      throw e;
    }
  },

  // A thrown error retries the whole batch; scoreBatch is idempotent, so that is safe.
  async queue(batch, env): Promise<void> {
    await scoreBatch(env.DB, batch.messages.map((m) => m.body));
  },
} satisfies ExportedHandler<Env, HopMsg>;
