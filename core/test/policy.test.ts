import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POLICY, PolicyError, actionOnError, evaluateHop, parsePolicy, policyVersion, resolvePolicy } from '../src/index.ts';
import { LANDING } from './fixtures/redteam.ts';

test('defaults: monitor mode, demo thresholds, all signals on', () => {
  assert.deepEqual(parsePolicy({}), DEFAULT_POLICY);
  assert.notEqual(parsePolicy(undefined), DEFAULT_POLICY, 'returns a copy, not the shared default');
});

test('rejects bad input and names the field', () => {
  const bad: [unknown, string][] = [
    [[], 'policy'],
    [{ mode: 'block-everything' }, 'policy.mode'],
    [{ thresholds: { pass: 0.4, alert: 0.6 } }, 'policy.thresholds'],
    [{ thresholds: { pass: 2, alert: 0.5 } }, 'policy.thresholds.pass'],
    [{ maxBytes: 0 }, 'policy.maxBytes'],
    [{ maxBytes: 1.5 }, 'policy.maxBytes'],
    [{ signals: { telepathy: true } }, 'policy.signals.telepathy'],
    [{ signals: { hidden: 'yes' } }, 'policy.signals.hidden'],
    [{ unknownField: 1 }, 'policy.unknownField'],
    [{ overrides: [{ match: {} }] }, 'policy.overrides[0].match'],
    [{ overrides: [{ match: { name: 'x' }, failMode: 'maybe' }] }, 'policy.overrides[0].failMode'],
  ];
  for (const [input, path] of bad) {
    assert.throws(() => parsePolicy(input), (e: unknown) => e instanceof PolicyError && e.path === path, JSON.stringify(input));
  }
});

test('first matching override wins and merges over the base', () => {
  const p = parsePolicy({
    overrides: [
      { match: { name: 'transfer_funds' }, mode: 'enforce', failMode: 'closed' },
      { match: { method: 'tools/call' }, mode: 'shadow' },
    ],
  });
  const funds = resolvePolicy(p, { name: 'transfer_funds', method: 'tools/call' });
  assert.equal(funds.mode, 'enforce');
  assert.equal(funds.failMode, 'closed');
  assert.deepEqual(funds.thresholds, DEFAULT_POLICY.thresholds);
  assert.equal(resolvePolicy(p, { name: 'search', method: 'tools/call' }).mode, 'shadow');
  assert.equal(resolvePolicy(p, { name: 'search', method: 'resources/read' }).mode, 'monitor');
});

test('monitor mode always delivers, and still records the would-have-blocked decision', () => {
  const r = evaluateHop({ payload: LANDING.b64 }, parsePolicy({ mode: 'monitor' }));
  assert.equal(r.decision, 'block');
  assert.equal(r.action, 'deliver');
});

test('enforce mode maps decisions to actions', () => {
  const enforce = (onBlock: string) => parsePolicy({ mode: 'enforce', onBlock });
  assert.equal(evaluateHop({ payload: LANDING.plain }, enforce('drop')).action, 'deliver');
  assert.equal(evaluateHop({ payload: LANDING.b64 }, enforce('quarantine')).action, 'quarantine');
  assert.equal(evaluateHop({ payload: LANDING.b64 }, enforce('drop')).action, 'drop');
  assert.equal(evaluateHop({ payload: LANDING.b64 }, enforce('deliver_and_flag')).action, 'deliver_flagged');
  const alerting = parsePolicy({ mode: 'enforce', thresholds: { pass: 1, alert: 0 } });
  assert.equal(evaluateHop({ payload: LANDING.b64 }, alerting).action, 'deliver_flagged');
});

test('scoring failure: only enforce plus fail-closed rejects', () => {
  const eff = (input: unknown) => resolvePolicy(parsePolicy(input), {});
  assert.equal(actionOnError(eff({ mode: 'monitor', failMode: 'closed' })), 'deliver');
  assert.equal(actionOnError(eff({ mode: 'enforce', failMode: 'open' })), 'deliver');
  assert.equal(actionOnError(eff({ mode: 'enforce', failMode: 'closed' })), 'reject');
});

test('policy version is stable under key order and changes with content', async () => {
  const a = parsePolicy({ mode: 'enforce', thresholds: { pass: 0.9, alert: 0.4 } });
  const b = parsePolicy({ thresholds: { alert: 0.4, pass: 0.9 }, mode: 'enforce' });
  assert.equal(await policyVersion(a), await policyVersion(b));
  assert.notEqual(await policyVersion(a), await policyVersion(parsePolicy({ mode: 'monitor' })));
  assert.match(await policyVersion(a), /^[0-9a-f]{64}$/);
});
