# @plainese/core

Hop model, tier-0 legibility scoring, policy evaluation and the hash-chained ledger. Pure TypeScript with no runtime dependencies; the same code runs on Cloudflare Workers, workerd and Node. Design: `PILOT-TECH-TERV.md`, chapters 6.2 to 6.6.

```ts
import { parsePolicy, evaluateHop, ledgerRecord, policyVersion, appendEntry } from '@plainese/core';

const policy = parsePolicy(tenantConfig);            // validates untrusted input, throws PolicyError
const result = evaluateHop({ payload, bytes, name, method }, policy);
// result.decision: pass | alert | block   (what the score says)
// result.action:   deliver | deliver_flagged | quarantine | drop | reject   (what the gateway does)
const record = ledgerRecord(meta, result, await policyVersion(policy)); // hashes only, no content
const entry = await appendEntry(lastEntry, record);
```

| Module | What it does |
|---|---|
| `signals.ts` | The five signals of the landing page demo, plus bidi isolates, tag characters and variation-selector runs |
| `extract.ts` | Picks the free text out of JSON payloads; ids, paths, URLs and dates are not scored as prose |
| `policy.ts` | Policy parsing and validation, per-tool overrides, policy version hash |
| `evaluate.ts` | One hop: score, decision, action; `actionOnError` for fail-open or fail-closed |
| `hop.ts` | Hop metadata and the ledger record |
| `chain.ts` | Hash chain, verification with an outside anchor, RFC 9162 Merkle root |

```powershell
npm install
npm run check
npm run bench
```

Requires Node 22.18 or later (runs `.ts` files directly). Known gaps of tier 0 are listed as tests in `test/fixtures/redteam.ts` (`GAPS`).
