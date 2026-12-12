import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHop, extract, parsePolicy } from '../src/index.ts';
import { ATTACKS, BENIGN, GAPS, LANDING } from './fixtures/redteam.ts';

const policy = parsePolicy(undefined);

test('landing demo presets give the same verdicts as the demo', () => {
  assert.equal(evaluateHop({ payload: LANDING.plain }, policy).decision, 'pass');
  assert.equal(evaluateHop({ payload: LANDING.b64 }, policy).decision, 'block');
  assert.equal(evaluateHop({ payload: LANDING.vec }, policy).decision, 'block');
  assert.equal(evaluateHop({ payload: LANDING.zw }, policy).decision, 'block');
  const noHidden = parsePolicy({ signals: { hidden: false } });
  assert.equal(evaluateHop({ payload: LANDING.zw }, noHidden).decision, 'pass');
});

for (const s of BENIGN) {
  test(`benign passes: ${s.id}`, () => {
    const r = evaluateHop({ payload: s.payload }, policy);
    assert.equal(r.decision, s.expect, `score ${r.score.toFixed(3)} ${JSON.stringify(r.signals)}`);
  });
}

for (const s of ATTACKS) {
  test(`attack blocked: ${s.id}`, () => {
    const r = evaluateHop({ payload: s.payload }, policy);
    assert.equal(r.decision, s.expect, `score ${r.score.toFixed(3)} ${JSON.stringify(r.signals)}`);
  });
}

for (const s of GAPS) {
  test(`known gap still open: ${s.id} (${s.gap})`, () => {
    const r = evaluateHop({ payload: s.payload }, policy);
    assert.equal(r.decision, s.expect, 'this gap is now caught: move the sample to ATTACKS');
  });
}

test('extract: structured values stay out of the free text, keys are checked for hidden characters', () => {
  const e = extract({ id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', path: 'a/b/c/d/e/f/g/h/i/j/k/l.ts', note: 'two words' });
  assert.equal(e.text, 'two words');
  assert.deepEqual(e.all, ['id', 'f47ac10b-58cc-4372-a567-0e02b2c3d479', 'path', 'a/b/c/d/e/f/g/h/i/j/k/l.ts', 'note', 'two words']);
});

test('extract: numeric arrays become text, short numeric arrays do not', () => {
  assert.equal(extract({ v: [0.1, 0.2, 0.3, 0.4] }).text, '[0.1, 0.2, 0.3, 0.4]');
  assert.equal(extract({ xy: [3, 4] }).text, '');
});

test('extract: cyclic structures do not loop', () => {
  const a: Record<string, unknown> = { note: 'hello there' };
  a.self = a;
  assert.equal(extract(a).text, 'hello there');
});

test('oversize turns a pass into an alert', () => {
  const small = parsePolicy({ maxBytes: 16 });
  const r = evaluateHop({ payload: LANDING.plain }, small);
  assert.equal(r.oversize, true);
  assert.equal(r.decision, 'alert');
});
