import { describe, expect, it } from 'vitest';
import { DEEPSEEK_FLASH_FIREWORKS, KIMI_FIREWORKS } from '@shared/teacher-endpoints';
import { refusedTeachingRequest, TeacherLimits } from '@shared/teacher-limits';
import { charge, ReasoningCounts, hostCharge, pauseForSpend, recordingUsage, usageSummary } from '../../scripts/learning/usage';

describe('paid teaching', () => {
  it('retains a collection threshold across paid appends and refuses to assume a missing charge was free', () => {
    const previous = { estimatedUsd: 2.95, unpriced: 0, verdictsWithoutUsage: 0 };
    const paid = charge('teacher', KIMI_FIREWORKS, { inputTokens: 25_000, outputTokens: 0 });
    const total = { limit: 3, previous };
    expect(pauseForSpend([], 1, total)).toBeUndefined();
    expect(pauseForSpend([paid], 1, total)).toMatch(/collection/);
    expect(pauseForSpend([paid], undefined, total)).toMatch(/collection/);
    expect(pauseForSpend([paid], 0.03, total)).toMatch(/command/);
    expect(pauseForSpend([], undefined, { limit: 2, previous })).toMatch(/collection/);
    expect(pauseForSpend([], undefined, { limit: 3, previous: { ...previous, verdictsWithoutUsage: 1 } })).toMatch(/incomplete/);
    expect(pauseForSpend([], undefined, { limit: 3, previous: { ...previous, unpriced: 1 } })).toMatch(/incomplete/);
    expect(pauseForSpend([charge('teacher', 'x')], undefined, total)).toMatch(/priced/);
  });

  it('counts reasoning returned on teacher streams separately from charges and never reports the text', () => {
    const header = { runId: 'r', conversationId: 'c', model: DEEPSEEK_FLASH_FIREWORKS, call: 'turn', requestIndex: 1 };
    const records = [
      { ...header, type: 'request' },
      { ...header, type: 'teacher_reasoning', runId: 'other', trace: { text: 'unrelated', tokens: 88 } },
      { ...header, type: 'teacher_reasoning', call: 'frontier_consult', trace: { text: 'unrelated', tokens: 88 } },
      { ...header, type: 'teacher_reasoning', trace: { text: 'private', tokens: 4 } },
      { ...header, type: 'teacher_reasoning', trace: { text: '', tokens: 0 } },
      { ...header, type: 'teacher_reasoning', trace: { text: 'unmetered' } },
      { ...header, type: 'response', reply: { usage: { inputTokens: 100, outputTokens: 10 } } }
    ];
    const totals = new ReasoningCounts();
    const result = recordingUsage(
      records.map((x) => JSON.stringify(x)),
      'r',
      'c',
      totals
    );
    expect(result.charges).toHaveLength(1);
    expect(result.charges[0].outputTokens).toBe(10);
    expect(totals).toMatchObject({ generations: 3, withText: 2, withTokenCount: 2, reportedTokens: 4 });
    expect(JSON.stringify([totals, result])).not.toContain('private');
  });

  it('prices the actual adviser separately from the teacher, including cached and long input', () => {
    const usage = { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 500 };
    expect(charge('consultant', 'gpt-6.3-astra', usage).estimatedUsd).toBe(0.0284);
    expect(charge('consultant', 'gpt-6.3-astra', { ...usage, inputTokens: 300000 }).estimatedUsd).toBe(4.8148);
    expect(charge('teacher', 'gpt-6.3-astra', usage).estimatedUsd).toBeNull();
  });

  it('uses the serverless price of the 1214 release for each token class across the writer, teacher and reviews', () => {
    const million = 1_000_000;
    const input = hostCharge('writer', DEEPSEEK_FLASH_FIREWORKS, { prompt_tokens: million, completion_tokens: 0 });
    const cached = hostCharge('judge', DEEPSEEK_FLASH_FIREWORKS, {
      prompt_tokens: million,
      prompt_tokens_details: { cached_tokens: million },
      completion_tokens: 0
    });
    const generated = charge('teacher', DEEPSEEK_FLASH_FIREWORKS, { inputTokens: million, outputTokens: million });
    expect(input.estimatedUsd).toBe(0.15);
    expect(cached.estimatedUsd).toBe(0.003);
    expect(generated.estimatedUsd).toBe(0.75);
    const charges = [input, cached, generated];
    expect(usageSummary(charges).estimatedUsd).toBe(0.903);
    expect(pauseForSpend(charges, 0.904)).toBeUndefined();
    expect(pauseForSpend(charges, 0.903)).toMatch(/command/);
    expect(
      pauseForSpend(charges, undefined, { limit: 1, previous: { estimatedUsd: 0.097, unpriced: 0, verdictsWithoutUsage: 0 } })
    ).toMatch(/collection/);
  });

  it('counts cached inputs once, and pauses after the attempt or judge reply that reaches the estimate', () => {
    const fast = charge('teacher', DEEPSEEK_FLASH_FIREWORKS, { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 500 });
    const judge = hostCharge('judge', KIMI_FIREWORKS, {
      prompt_tokens: 1500,
      prompt_tokens_details: { cached_tokens: 1000 },
      completion_tokens: 200
    });
    expect(fast.estimatedUsd).toBe(0.000453);
    expect(judge.estimatedUsd).toBe(0.0032);
    const charges = [fast, judge, judge];
    expect(usageSummary(charges)).toMatchObject({
      estimatedUsd: 0.006853,
      unpriced: 0,
      byModel: [
        { calls: 1, role: 'teacher' },
        { calls: 2, role: 'judge', outputTokens: 400 }
      ]
    });
    expect(pauseForSpend(charges, 0.01)).toBeUndefined();
    expect(pauseForSpend(charges, 0.006853)).toContain('threshold');
    expect(pauseForSpend(charges, 0.007)).toBeUndefined();
    expect(pauseForSpend(charges, 0.0068)).toContain('threshold');
  });

  it('does not guess another model’s price or assume a missing count is free', () => {
    const charges = [
      charge('teacher', KIMI_FIREWORKS),
      charge('teacher', 'unlisted', { inputTokens: 10, outputTokens: 1 }),
      charge('teacher', KIMI_FIREWORKS, { inputTokens: 10, outputTokens: 1, cachedInputTokens: 11 })
    ];
    expect(usageSummary(charges).unpriced).toBe(3);
    expect(pauseForSpend(charges, 10)).toContain('could not be priced');
    expect(pauseForSpend(charges)).toBeUndefined();
  });

  it('separates billed questions from answers the editor actually received', () => {
    const consult = { type: 'request', runId: 'r', conversationId: 'c', call: 'frontier_consult', model: KIMI_FIREWORKS };
    const result = { type: 'tool_result', runId: 'r', conversationId: 'c', ok: true, call: { name: 'consult_frontier', id: 'first' } };
    const usage = { inputTokens: 3352, outputTokens: 8000 };
    const lines = [
      { ...consult, requestIndex: 1, toolCallId: 'first' },
      { ...consult, requestIndex: 1, type: 'response', reply: { usage, stopReason: 'end' } },
      result,
      { ...consult, requestIndex: 2, toolCallId: 'second' },
      { ...consult, requestIndex: 2, type: 'response', reply: { usage, stopReason: 'max_tokens' } },
      { ...result, call: { ...result.call, id: 'second' }, ok: false },
      { ...result, call: { ...result.call, id: 'unrelated' } },
      { ...result, call: { ...result.call, id: 'second' }, runId: 'different' }
    ];
    const measured = recordingUsage(
      lines.map((l) => JSON.stringify(l)),
      'r',
      'c'
    );
    expect(measured).toMatchObject({ consulted: 2, answered: 1 });
    expect(measured.charges).toHaveLength(2);
  });

  it('pauses on an exhausted teacher connection, never on a recovered error or an adviser outage', () => {
    const request = { type: 'request', call: 'turn', requestIndex: 1, runId: 'r', conversationId: 'c', model: KIMI_FIREWORKS };
    const error = { ...request, type: 'response', error: { code: 'network', message: 'PRIVATE' } };
    const retry = { ...request, requestIndex: 2 };
    const read = (data: unknown[]) =>
      recordingUsage(
        data.map((x) => JSON.stringify(x)),
        'r',
        'c'
      );
    expect(read([request, error]).stop).toMatch(/teacher host/i);
    expect(read([request, error]).stop).not.toContain('PRIVATE');
    const overload = { ...retry, type: 'response', error: { code: 'overloaded', message: 'PRIVATE' } };
    expect(read([request, error, retry, overload]).stop).toMatch(/teacher host/i);
    expect(read([request, error, retry, overload]).stop).not.toContain('PRIVATE');
    expect(
      read([retry, overload, request, { ...request, type: 'response', reply: { usage: { inputTokens: 10, outputTokens: 1 } } }]).stop
    ).toBeUndefined();
    expect(
      read([request, error, retry, { ...retry, type: 'response', reply: { usage: { inputTokens: 10, outputTokens: 1 } } }]).stop
    ).toBeUndefined();
    expect(
      read([
        { ...request, call: 'frontier_consult' },
        { ...error, call: 'frontier_consult' }
      ]).stop
    ).toBeUndefined();
    const refused = { ...error, error: new TeacherLimits().refusal(429, '') };
    expect(read([request, refused, retry, { ...retry, type: 'response', reply: {} }]).stop).toMatch(/429/);
  });

  it('reads only provider usage and stops for a refused consult, never on a model quoting the error', async () => {
    const stop = new TeacherLimits().refusal(429, '')!;
    const req = { type: 'request', runId: 'r', conversationId: 'c', requestIndex: 1, call: 'turn', model: DEEPSEEK_FLASH_FIREWORKS };
    const consult = { ...req, requestIndex: 2, call: 'frontier_consult', model: KIMI_FIREWORKS };
    const usage = { inputTokens: 20, outputTokens: 2 };
    const lines = [req, { ...req, type: 'response', reply: { text: stop.message, usage } }, consult];
    const read = (more: unknown[]) =>
      recordingUsage(
        [...lines, ...more].map((r) => JSON.stringify(r)),
        'r',
        'c'
      );
    const answered = read([{ ...consult, type: 'response', reply: { usage } }]);
    expect(answered.stop).toBeUndefined();
    expect(answered.consulted).toBe(1);
    expect(answered.charges.map((c) => c.role)).toEqual(['teacher', 'consultant']);
    expect(read([]).charges[1].estimatedUsd).toBeNull();
    const refused = read([{ ...consult, type: 'response', error: stop }]);
    expect(refused.stop).toBe(stop.message);
    expect(refused.charges).toHaveLength(1);
    expect(await refusedTeachingRequest(new Response('Credit limit exceeded PRIVATE', { status: 400 }))).toMatch(/credit limit.*402/);
    expect(await refusedTeachingRequest(new Response('PRIVATE', { status: 429 }))).toBe(stop.message);
    expect(await refusedTeachingRequest(new Response('busy', { status: 503 }))).toBeUndefined();
  });
});
