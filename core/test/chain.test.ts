import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GENESIS, appendEntry, canonicalJson, entryHash, evaluateHop, fromHex, ledgerRecord, merkleRoot,
  parsePolicy, policyVersion, sha256Hex, toHex, verifyChain, type LedgerEntry,
} from '../src/index.ts';
import { LANDING } from './fixtures/redteam.ts';

async function chainOf(records: unknown[]): Promise<LedgerEntry[]> {
  const out: LedgerEntry[] = [];
  for (const r of records) out.push(await appendEntry(out.at(-1) ?? null, r));
  return out;
}

test('canonical JSON sorts keys, drops undefined, rejects what cannot be hashed', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'], c: undefined }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalJson({ z: { y: 1, x: 2 } }), '{"z":{"x":2,"y":1}}');
  assert.throws(() => canonicalJson({ n: Number.NaN }));
  assert.throws(() => canonicalJson([undefined]));
  assert.throws(() => canonicalJson({ f: () => 1 }));
});

test('sha256 matches the FIPS 180-2 test vector', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(toHex(fromHex('00ff10')), '00ff10');
});

test('an intact chain verifies', async () => {
  const c = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
  assert.equal(c[0]!.prev, GENESIS);
  assert.deepEqual(await verifyChain(c), []);
  assert.deepEqual(await verifyChain(c, { anchor: { seq: 2, hash: c[2]!.hash } }), []);
});

test('editing a record breaks that entry', async () => {
  const c = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
  c[1] = { ...c[1]!, record: { n: 20 } };
  assert.deepEqual(await verifyChain(c), [{ seq: 1, reason: 'hash' }]);
});

test('rehashing the edited entry breaks the next link', async () => {
  const c = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
  c[1] = { ...c[1]!, record: { n: 20 }, hash: await entryHash(1, c[1]!.prev, { n: 20 }) };
  assert.deepEqual(await verifyChain(c), [{ seq: 2, reason: 'link' }]);
});

test('rewriting every hash after the edit is caught only by the outside anchor', async () => {
  const original = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
  const anchor = { seq: 2, hash: original[2]!.hash };
  const forged = await chainOf([{ n: 1 }, { n: 20 }, { n: 3 }]);
  assert.deepEqual(await verifyChain(forged), [], 'internally consistent');
  assert.deepEqual(await verifyChain(forged, { anchor }), [{ seq: 2, reason: 'anchor' }]);
});

test('dropping or reordering entries is caught', async () => {
  const c = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }]);
  const dropped = [c[0]!, c[2]!];
  assert.deepEqual(await verifyChain(dropped), [{ seq: 2, reason: 'seq' }, { seq: 2, reason: 'link' }]);
  const swapped = [c[0]!, c[2]!, c[1]!];
  assert.ok((await verifyChain(swapped)).length > 0);
});

test('a slice verifies from the hash before it', async () => {
  const c = await chainOf([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
  assert.deepEqual(await verifyChain(c.slice(2), { prev: c[1]!.hash }), []);
});

test('Merkle root follows RFC 9162 for 0, 1, 2 and 3 leaves', async () => {
  const leaf = async (h: string) => sha256Hex(new Uint8Array([0, ...fromHex(h)]));
  const node = async (l: string, r: string) => sha256Hex(new Uint8Array([1, ...fromHex(l), ...fromHex(r)]));
  const [a, b, c] = await Promise.all(['a', 'b', 'c'].map((s) => sha256Hex(s)));
  assert.equal(await merkleRoot([]), await sha256Hex(new Uint8Array()));
  assert.equal(await merkleRoot([a!]), await leaf(a!));
  assert.equal(await merkleRoot([a!, b!]), await node(await leaf(a!), await leaf(b!)));
  // n = 3 splits at k = 2: MTH = node(MTH(a, b), leaf(c))
  assert.equal(await merkleRoot([a!, b!, c!]), await node(await node(await leaf(a!), await leaf(b!)), await leaf(c!)));
});

test('a ledger record from a scored hop holds no content and chains', async () => {
  const policy = parsePolicy({ mode: 'monitor' });
  const result = evaluateHop({ payload: LANDING.b64 }, policy);
  const record = ledgerRecord({
    hopId: 'h-1', conversationId: 'c-1', protocol: 'mcp', direction: 'request', method: 'tools/call', name: 'upload',
    bytes: LANDING.b64.length, payloadHash: await sha256Hex(LANDING.b64), ts: '2026-12-12T10:00:00Z',
  }, result, await policyVersion(policy));
  assert.equal(record.decision, 'block');
  assert.equal(record.action, 'deliver');
  assert.ok(!JSON.stringify(record).includes(LANDING.b64), 'payload must not be in the record');
  const entry = await appendEntry(null, record);
  assert.deepEqual(await verifyChain([entry]), []);
});
