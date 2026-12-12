-- Tenants and scored hops (PILOT-TECH-TERV.md 6.3). No message content is stored: only hashes,
-- sizes, signals and the decision. The API key is stored as its SHA-256 hash.

CREATE TABLE tenants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  key_hash    TEXT NOT NULL UNIQUE,
  policy      TEXT NOT NULL,              -- JSON, validated by parsePolicy before insert
  canary_rate REAL NOT NULL DEFAULT 0,    -- canaries planted per real hop, 0..1 (15.8)
  created_at  TEXT NOT NULL
);

CREATE TABLE hops (
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  hop_id          TEXT NOT NULL,
  direction       TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  parent_hop_id   TEXT,
  from_agent      TEXT,
  to_agent        TEXT,
  protocol        TEXT NOT NULL,
  method          TEXT,
  name            TEXT,
  bytes           INTEGER NOT NULL,
  payload_hash    TEXT NOT NULL,
  ts              TEXT NOT NULL,          -- when the hop happened (span start or JSONL ts)
  scored_at       TEXT NOT NULL,
  score           REAL NOT NULL,
  decision        TEXT NOT NULL,
  policy_version  TEXT NOT NULL,
  canary          TEXT,                   -- canary kind; NULL for real traffic
  record          TEXT NOT NULL,          -- the core LedgerRecord, canonical JSON
  -- hop ids are often numbered per conversation (h1, h2, ...), so the conversation is part of the key
  PRIMARY KEY (tenant_id, conversation_id, hop_id, direction)
);

CREATE INDEX hops_tenant_ts ON hops (tenant_id, ts);
