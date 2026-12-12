# @plainese/workers

Ingest Worker for shadow mode (`PILOT-TECH-TERV.md` 5.4, 6.1 and week 2 of chapter 9). It takes OTLP traces or JSONL logs, queues every hop, scores it with `@plainese/core` in the queue consumer and stores the ledger record in D1. Message content is scored and dropped, never stored.

| Route | What it does |
|---|---|
| `POST /v1/traces` | OTLP HTTP/JSON (`ExportTraceServiceRequest`), gzip allowed. GenAI spans with content capture on become hops: `gen_ai.tool.call.arguments` / `gen_ai.input.messages` as request, `gen_ai.tool.call.result` / `gen_ai.output.messages` as response. Answers 200 with OTLP partial success for spans without ids |
| `POST /v1/jsonl` | One hop per line: `conversation_id`, `hop_id`, `payload` required; `direction`, `parent_hop_id`, `from_agent`, `to_agent`, `method`, `name`, `ts` optional. One bad line rejects the request with its line number |
| `GET /v1/report?from=YYYY-MM-DD` | Weekly report as HTML (default: the last 7 days) |

Every route needs `Authorization: Bearer <API key>`. Only the key's SHA-256 is stored and looked up.

| Module | What it does |
|---|---|
| `src/index.ts` | Routes, auth, body limit (4 MB, also after gzip), batching within the Queues limits, queue handler |
| `src/otlp.ts`, `src/jsonl.ts` | Map the input to the core hop model |
| `src/score.ts` | Consumer: core policy forced to shadow, score, `INSERT OR IGNORE` (a retried batch is safe) |
| `src/canary.ts` | Planted canaries (15.8): encoded, hidden characters, hidden in a tool call, delegated. Analysed copy only |
| `src/report.ts` | Weekly report and the one-sided Clopper-Pearson lower bound of the detection rate |
| `src/tenant.ts`, `scripts/create-tenant.ts` | New tenant: API key, validated policy, canary rate |

Locally (Miniflare, nothing in the Cloudflare account):

```powershell
npm install
npm run check
npx wrangler d1 migrations apply plainese --local
npm run tenant:create -- "Acme" --canary-rate 0.05
npx wrangler dev
```

The canary rate is canaries per real hop. About 60 canaries a week give a 95% lower bound near 95% when all are found.

Not in this version: OTLP HTTP/protobuf (415, exporters can use `http/json`), a dead letter queue, per-tenant OTel attribute mapping, accuracy from feedback (console, week 4) and ledger roots (week 4).
