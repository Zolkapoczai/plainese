// Tier-0 latency on typical message sizes. Target (PILOT-TECH-TERV.md 6.4): under 1 ms per message.
import { evaluateHop, parsePolicy } from '../src/index.ts';

const policy = parsePolicy(undefined);
const sentence = 'Refactor the auth module and keep the public API stable, then run the tests again. ';
const cases: [string, unknown][] = [
  ['1 KB text', sentence.repeat(12)],
  ['8 KB text', sentence.repeat(96)],
  ['64 KB text', sentence.repeat(780)],
  ['MCP tool call', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_ticket', arguments: { title: sentence, body: sentence.repeat(20), id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' } } }],
];

for (const [label, payload] of cases) {
  for (let i = 0; i < 50; i++) evaluateHop({ payload }, policy);
  const times: number[] = [];
  for (let i = 0; i < 500; i++) {
    const t = performance.now();
    evaluateHop({ payload }, policy);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const q = (p: number) => times[Math.floor(p * (times.length - 1))]!.toFixed(3);
  console.log(`${label.padEnd(14)} p50 ${q(0.5)} ms   p99 ${q(0.99)} ms`);
}
