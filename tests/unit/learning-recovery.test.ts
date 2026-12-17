import { describe, expect, it } from 'vitest';
import type { WireMessage } from '@agent/student-wire';
import { consultationSummary, recoverySummary, stepReviewSummary } from '../../scripts/learning/recovery';

const call = (name: string, id: string, repair = false): WireMessage => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name, arguments: repair ? { repair: true } : {} } }]
});
const result = (id: string, ok: boolean): WireMessage => ({
  role: 'tool',
  tool_call_id: id,
  content: JSON.stringify({ ok })
});
const turn = (messageIndex: number, lossWeight: 0 | 1) => ({
  messageIndex,
  lossWeight,
  overrides: [] as { index: number; message: WireMessage }[]
});

describe('the recovery examples a student actually sees', () => {
  it('counts just the successful next action when two calls failed and the rest of the context still holds both errors', () => {
    const tool = 'upsert_managed_component';
    const t = {
      messages: [
        call(tool, 'x'),
        result('x', false),
        call(tool, 'y', true),
        result('y', false),
        call(tool, 'z', true),
        result('z', true),
        call('inspect_component', 'v'),
        result('v', true)
      ],
      turns: [turn(0, 0), turn(2, 0), turn(4, 1), turn(6, 1)]
    };
    expect(recoverySummary([t])).toEqual({
      runs: 1,
      responses: 1,
      sameTool: 1,
      repairCalls: 1,
      otherTool: 0,
      byFailedTool: { [tool]: 1 }
    });
    // The prompt this step saw overrides the stored result. A failure invisible to the student is not a lesson.
    t.turns[2].overrides.push({ index: 3, message: result('y', true) });
    expect(recoverySummary([t]).responses).toBe(0);
  });

  it('distinguishes a fallback from a same-tool correction and does not count an unrelated successful call in the failed batch', () => {
    const first = call('consult_frontier', 'consult');
    const second = call('read_page', 'read');
    if (first.role !== 'assistant' || second.role !== 'assistant') throw new Error('expected tool calls');
    first.tool_calls!.push(...second.tool_calls!);
    const t = {
      messages: [first, result('consult', false), result('read', true), call('read_page', 'next'), result('next', true)],
      turns: [turn(0, 0), turn(3, 1)]
    };
    expect(recoverySummary([t])).toMatchObject({ runs: 1, responses: 1, sameTool: 0, otherTool: 1, byFailedTool: { consult_frontier: 1 } });
    t.turns[1].lossWeight = 0;
    expect(recoverySummary([t]).responses).toBe(0);
  });

  it('ignores wasted successful reads, failed follow-ups and results belonging to another call', () => {
    for (const [x, y] of [
      [result('a', true), result('b', true)],
      [result('a', false), result('b', false)],
      [result('other', false), result('b', true)]
    ]) {
      const t = { messages: [call('read_page', 'a'), x, call('read_page', 'b'), y], turns: [turn(0, 0), turn(2, 1)] };
      expect(recoverySummary([t]).runs).toBe(0);
    }
  });
});

describe('the final targets and why steps remain context only', () => {
  it('counts each excluded step once across the original export and both independent reviews', () => {
    const input = [
      { lossWeight: 0 },
      { lossWeight: 1 },
      { lossWeight: 1 },
      { lossWeight: 1, changedSite: true },
      { lossWeight: 1, changedSite: true },
      { lossWeight: 1 }
    ] as const;
    const output = input.map((t, i) => ({ ...t, lossWeight: i >= 4 ? (1 as const) : (0 as const) }));
    const record = { candidate: input, judged: output, task: [1, 2, 4], evidence: [1, 3, 4] };
    expect(stepReviewSummary([record, { candidate: [input[5]], judged: [input[5]], task: [], evidence: [] }])).toEqual({
      runsWithExclusions: 1,
      targets: 3,
      excluded: 4,
      alreadyExcluded: 1,
      taskOnly: 1,
      evidenceOnly: 1,
      both: 1,
      editTargets: 1,
      excludedEdits: 1
    });
  });
  it('detects an export that lost, gained or reinstated a target without an explanation', () => {
    const a = { lossWeight: 1 } as const,
      b = { lossWeight: 0 } as const;
    const pair = { candidate: [a], judged: [b], task: [], evidence: [] };
    expect(() => stepReviewSummary([pair])).toThrow(/mask/);
    expect(() => stepReviewSummary([{ ...pair, judged: [] }])).toThrow(/steps/);
    expect(() => stepReviewSummary([{ ...pair, candidate: [b], judged: [a] }])).toThrow(/mask/);
    expect(() => stepReviewSummary([{ ...pair, judged: [a], task: [1] }])).toThrow(/mask/);
  });
});

describe('judged frontier training coverage', () => {
  const answer: WireMessage = { role: 'tool', tool_call_id: 'q', content: JSON.stringify({ ok: true, answer: 'Advice.' }) };
  const meta = {
    frontierAccess: true,
    frontierModel: { host: 'openai', model: 'gpt-6.3-astra' } as const,
    frontierStandIn: null,
    source: {
      file: 'record.jsonl',
      firstLine: 1,
      lastLine: 6,
      consultations: [{ requestIndex: 2, parentRequestIndex: 1, toolCallId: 'q', requestLine: 3, responseLine: 4 }]
    }
  };
  function example() {
    return {
      meta,
      messages: [call('consult_frontier', 'q'), answer, call('apply_operations', 'e'), result('e', true), call('read_page', 'read')],
      turns: [
        { ...turn(0, 1), requestIndex: 1 },
        { ...turn(2, 1), requestIndex: 3 },
        { ...turn(4, 1), requestIndex: 4 }
      ]
    };
  }
  it('counts the question and answer once, even with several positive follow-ups', () => {
    const t = example();
    expect(consultationSummary([t])).toEqual({
      withAccess: 1,
      withoutCall: 0,
      byModel: { 'gpt-6.3-astra': { sent: 1, delivered: 1, questionTargets: 1, answersInInput: 1, paired: 1 } }
    });
    t.turns[0].lossWeight = 0;
    expect(consultationSummary([t]).byModel[meta.frontierModel.model]).toMatchObject({ questionTargets: 0, answersInInput: 1, paired: 0 });
  });
  it('requires an answer visible to a positive-weight turn, including its overrides', () => {
    const t = example();
    t.turns[1].lossWeight = 0;
    t.turns[2].overrides = [{ index: 1, message: result('q', true) }];
    expect(consultationSummary([t]).byModel[meta.frontierModel.model]).toMatchObject({ delivered: 1, answersInInput: 0, paired: 0 });
    t.messages[1] = result('q', false);
    expect(consultationSummary([t]).byModel[meta.frontierModel.model].delivered).toBe(0);
  });
  it('reports declining to consult separately and refuses a consultant target', () => {
    const t = example();
    const declined = { ...t, meta: { ...meta, source: { ...meta.source, consultations: [] } } };
    expect(consultationSummary([declined, { ...declined, meta: { ...declined.meta, frontierAccess: false } }])).toEqual({
      withAccess: 1,
      withoutCall: 1,
      byModel: {}
    });
    t.turns[1].requestIndex = 2;
    expect(() => consultationSummary([t])).toThrow(/consultation/);
    t.turns[1].requestIndex = 3;
    t.turns[1].messageIndex = 1;
    expect(() => consultationSummary([t])).toThrow(/assistant/);
  });
});
