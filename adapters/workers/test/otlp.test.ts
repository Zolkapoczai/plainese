import { describe, expect, it } from 'vitest';
import { otlpToHops } from '../src/otlp.ts';

const s = (key: string, v: string) => ({ key, value: { stringValue: v } });

export const TRACE = {
  resourceSpans: [{
    resource: { attributes: [s('service.name', 'planner')] },
    scopeSpans: [{
      spans: [
        {
          traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b174', parentSpanId: 'eee19b7ec3c1b173',
          name: 'execute_tool create_ticket', startTimeUnixNano: '1765533600000000000',
          attributes: [
            s('gen_ai.operation.name', 'execute_tool'), s('gen_ai.tool.name', 'create_ticket'), s('gen_ai.agent.name', 'planner'),
            s('gen_ai.tool.call.arguments', '{"title":"Login fails after password reset","priority":"high"}'),
            s('gen_ai.tool.call.result', '{"status":"created","note":"kQx9fZ0aT1mWc8RrYp2LsVnB7eHdJ4gUoXq3tZ6wKaE1cN8vRm5yPb0sTj9fLh2Dk=="}'),
          ],
        },
        { traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b175', name: 'chat', attributes: [s('gen_ai.operation.name', 'chat')] },
        { traceId: '5b8efff798038103d269b633813fc60c', name: 'execute_tool', attributes: [s('gen_ai.tool.call.arguments', '{}')] },
        {
          traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b176', name: 'chat gpt',
          attributes: [s('gen_ai.conversation.id', 'conv-1'), s('gen_ai.request.model', 'some-model'),
            s('gen_ai.input.messages', '[{"role":"user","parts":[{"type":"text","content":"Summarise the ticket."}]}]')],
        },
      ],
    }],
  }],
};

describe('otlpToHops', () => {
  it('maps content-carrying GenAI spans to hops and skips spans without content', async () => {
    const { hops, rejected } = await otlpToHops(TRACE);
    expect(rejected).toBe(1); // the span without spanId
    expect(hops.map((h) => `${h.meta.hopId}/${h.meta.direction}`)).toEqual([
      'eee19b7ec3c1b174/request', 'eee19b7ec3c1b174/response', 'eee19b7ec3c1b176/request',
    ]);
    const [req, , chat] = hops;
    expect(req!.meta).toMatchObject({
      conversationId: '5b8efff798038103d269b633813fc60c', parentHopId: 'eee19b7ec3c1b173', fromAgent: 'planner',
      protocol: 'otel', method: 'execute_tool', name: 'create_ticket', ts: '2025-12-12T10:00:00.000Z',
    });
    expect(req!.payload).toEqual({ title: 'Login fails after password reset', priority: 'high' });
    expect(req!.meta.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(chat!.meta).toMatchObject({ conversationId: 'conv-1', name: 'some-model', method: 'chat gpt' });
    expect('toAgent' in chat!.meta).toBe(false);
  });

  it('rejects a body that is not an object', async () => {
    await expect(otlpToHops([])).rejects.toThrow(/ExportTraceServiceRequest/);
  });
});
