import { describe, expect, it } from 'vitest';
import { localKeyProblem } from '@shared/local';
import { DEEPSEEK_FLASH_FIREWORKS, KIMI_FIREWORKS } from '@shared/teacher-endpoints';
import {
  MAX_ATTEMPTS,
  parseBatchTasks,
  planBatch,
  readCollectionManifest,
  retryTasks,
  unjudgedNote,
  type BatchRun,
  type BatchTask
} from '../../scripts/learning/batch';
import { SITUATIONS, SITUATION_NAMES, readWriterReply, writerPrompt } from '../../scripts/learning/situations';

const tasks = (json: unknown) => {
  const t = parseBatchTasks(json);
  if ('error' in t) throw new Error(t.error);
  return t;
};
const KEYS = { FIREWORKS_API_KEY: 'fw-test-key', DEEPSEEK_API_KEY: 'ds-test-key' };

describe('a batch task file (scripts/learning/batch.ts)', () => {
  it('reads each task with its defaults: the hosted model, business-v1, Edit mode, no frontier access, no answers', () => {
    expect(tasks([{ id: 'heading', mode: 'fast', text: 'Change the heading.' }])).toEqual([
      {
        id: 'heading',
        text: 'Change the heading.',
        mode: 'fast',
        target: 'siteorigin',
        fixture: 'business-v1',
        ask: false,
        frontier: null,
        answers: []
      }
    ]);
    expect(
      tasks({ tasks: [{ id: 'a', mode: 'strong', text: 'x', frontier: 'low', answers: ['Yes'], note: '  Ask first.  ' }] })[0]
    ).toMatchObject({
      frontier: 'low',
      answers: ['Yes'],
      note: 'Ask first.'
    });
  });

  it('refuses what a batch cannot run, naming the task', () => {
    const bad: Array<[unknown, RegExp]> = [
      [[], /JSON array/],
      [[{ id: 'a b', mode: 'fast', text: 'x' }], /id of letters/],
      [
        [
          { id: 'a', mode: 'fast', text: 'x' },
          { id: 'a', mode: 'fast', text: 'y' }
        ],
        /used twice/
      ],
      [[{ id: 'a', mode: 'medium', text: 'x' }], /needs a mode/],
      [[{ id: 'a', mode: 'fast', text: ' ' }], /request as text/],
      [[{ id: 'a', mode: 'fast', text: 'x', target: 'local-2b', frontier: 'high' }], /only the hosted model/],
      [[{ id: 'a', mode: 'fast', text: 'x', ask: true, frontier: 'high' }], /Ask request/],
      [[{ id: 'a', mode: 'fast', text: 'x', fixture: 'shop' }], /fixture is one of/],
      [[{ id: 'a', mode: 'fast', text: 'x', frontier: true }], /frontier budget: low or high/],
      [[{ id: 'a', mode: 'fast', text: 'x', answers: [''] }], /answers are/],
      [[{ id: 'a', mode: 'fast', text: 'x', model: 'gpt-6.3-astra' }], /fields no task has: model/]
    ];
    for (const [json, error] of bad) expect(parseBatchTasks(json), JSON.stringify(json)).toEqual({ error: expect.stringMatching(error) });
  });
});

describe('a batch plan', () => {
  const both = tasks([
    { id: 'mechanical', mode: 'fast', text: 'Change the heading.' },
    { id: 'design', mode: 'strong', text: 'Plan a services section.', frontier: 'high' }
  ]);

  it('teaches each task on its mode’s host, judges with Kimi on Fireworks and has it stand in for the frontier model', () => {
    const plan = planBatch(both, KEYS, localKeyProblem, true);
    expect(plan).toEqual({
      tasks: [
        expect.objectContaining({ id: 'mechanical', teacher: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS } }),
        expect.objectContaining({ id: 'design', teacher: { host: 'fireworks', model: KIMI_FIREWORKS } })
      ],
      judge: { host: 'fireworks', model: KIMI_FIREWORKS },
      frontierStandIn: { host: 'fireworks', model: KIMI_FIREWORKS }
    });
    // The batch's modes win over one the shell sets.
    expect(planBatch(both, { ...KEYS, SITEORIGIN_TEACHER_MODE: 'fast' }, localKeyProblem, true)).toEqual(plan);
    expect(JSON.stringify(plan)).not.toContain('test-key');
  });

  it('plans without keys, but a live batch needs every one, and never one key for two hosts', () => {
    expect(planBatch(both, {}, localKeyProblem, false)).toMatchObject({ frontierStandIn: { host: 'fireworks' } });
    expect(planBatch(both, { DEEPSEEK_API_KEY: 'ds-test-key' }, localKeyProblem, true)).toEqual({
      error: expect.stringMatching(/^Task mechanical: no key for Fireworks/)
    });
    // A shared key is refused when a batch's teachers are on two hosts.
    const twoHosts = { ...KEYS, SITEORIGIN_TEACHER_API_KEY: 'shared-key' };
    expect(planBatch(both, twoHosts, localKeyProblem, true)).not.toHaveProperty('error');
    expect(planBatch(both, { ...twoHosts, SITEORIGIN_TEACHER_BASE_URL: 'https://api.deepseek.com/v1' }, localKeyProblem, true)).toEqual({
      error: expect.stringContaining('unset SITEORIGIN_TEACHER_BASE_URL')
    });
    expect(planBatch(both, { ...KEYS, FIREWORKS_API_KEY: 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789' }, localKeyProblem, true)).toEqual({
      error: expect.stringContaining('OpenAI or Anthropic')
    });
  });
});

describe('the tasks a batch retries', () => {
  const batch: BatchTask[] = tasks([
    { id: 'pricing', mode: 'strong', text: 'Add a pricing page.' },
    { id: 'heading', mode: 'fast', text: 'Change the heading.', note: 'old note' }
  ]);
  const runs: BatchRun[] = [
    { task: 'pricing', runId: 'r1', conversationId: 'c1', status: 'completed', questions: [], steps: 3, seconds: 40 },
    { task: 'heading', runId: 'r2', conversationId: 'c2', status: 'completed', questions: [], steps: 2, seconds: 20 }
  ];

  it('are the tasks the judge sent back, each with its hint as the teacher’s note', () => {
    expect(
      retryTasks(batch, runs, [{ runId: 'r1', conversationId: 'c1', request: 'Add a pricing page.', hint: ' Ask for the real fees. ' }])
    ).toEqual([{ ...batch[0], note: 'Ask for the real fees.' }]);
    expect(retryTasks(batch, runs, [])).toEqual([]);
    // A plan's tasks name their teacher; the retry file is a task file the next batch reads as it is.
    const planned = planBatch(batch, KEYS, localKeyProblem, true);
    if ('error' in planned) throw new Error(planned.error);
    const again = retryTasks(planned.tasks, runs, [{ runId: 'r2', conversationId: 'c2', request: 'Change the heading.', hint: '' }]);
    expect(again).toEqual([batch[1]]);
    expect(parseBatchTasks(JSON.parse(JSON.stringify(again)))).toEqual(again);
  });

  it('refuses a rerun of a run the batch did not make, or of another request', () => {
    expect(() => retryTasks(batch, runs, [{ runId: 'r9', conversationId: 'c1', request: 'Add a pricing page.', hint: '' }])).toThrow(
      /matches no task/
    );
    expect(() => retryTasks(batch, runs, [{ runId: 'r1', conversationId: 'c1', request: 'Something else.', hint: '' }])).toThrow(
      /matches no task/
    );
  });

  it('retries a goal from its latest attempt alone, with that attempt’s hint, and stops at the most attempts', () => {
    const [goal] = tasks([{ id: 'hero', mode: 'fast', text: 'Make the hero warmer.' }]);
    const attempt = (n: number): BatchRun => ({
      task: 'hero',
      attempt: n,
      runId: `r${n}`,
      conversationId: `c${n}`,
      status: 'completed',
      questions: [],
      steps: 1,
      seconds: 1
    });
    const sentBack = (n: number, hint: string) => ({ runId: `r${n}`, conversationId: `c${n}`, request: 'Make the hero warmer.', hint });
    // Sent back, then kept: resolved.
    expect(retryTasks([goal], [attempt(1), attempt(2)], [sentBack(1, 'Use the brand colour.')])).toEqual([]);
    // Sent back twice: the latest hint, not the first.
    expect(retryTasks([goal], [attempt(2), attempt(1)], [sentBack(1, 'First.'), sentBack(2, 'Second.')])).toEqual([
      { ...goal, note: 'Second.' }
    ]);
    // A third attempt sent back is the last: the goal is reported, not retried.
    expect(retryTasks([goal], [attempt(1), attempt(2), attempt(3)], [sentBack(3, 'Third.')])).toEqual([]);
    expect(MAX_ATTEMPTS).toBe(3);
  });

  it('refuses a teacher host or model named in the shell, and a batch of two targets', () => {
    const batch = tasks([{ id: 'a', mode: 'fast', text: 'Change the heading.' }]);
    expect(planBatch(batch, { ...KEYS, SITEORIGIN_TEACHER_MODEL: 'deepseek-flash' }, localKeyProblem, true)).toEqual({
      error: expect.stringContaining('unset SITEORIGIN_TEACHER_MODEL')
    });
    expect(
      planBatch(batch, { ...KEYS, SITEORIGIN_TEACHER_BASE_URL: 'https://api.fireworks.ai/inference/v1' }, localKeyProblem, false)
    ).toEqual({
      error: expect.stringContaining('unset SITEORIGIN_TEACHER_BASE_URL')
    });
    const two = tasks([
      { id: 'a', mode: 'fast', text: 'Change the heading.' },
      { id: 'b', mode: 'fast', text: 'Change the heading.', target: 'local-2b' }
    ]);
    expect(planBatch(two, KEYS, localKeyProblem, false)).toEqual({ error: expect.stringContaining('one target') });
  });

  it('keeps a request as the composer sends it, without the space around it', () => {
    expect(tasks([{ id: 'a', mode: 'fast', text: '  Change the heading.\n', answers: [' Yes '] }])[0]).toMatchObject({
      text: 'Change the heading.',
      answers: ['Yes']
    });
  });
});

describe('the requests an open model writes for a batch (scripts/learning/situations.ts)', () => {
  it('asks for the situation’s work on the fixture as it is, and names each situation’s teacher mode and budget', () => {
    const prompt = writerPrompt('redesign-section', 'business-v1', 3);
    expect(prompt).toContain('Write 3 different messages asking for one existing section redesigned');
    expect(prompt).toContain('Calm, considered spaces for everyday life');
    expect(SITUATIONS['design-page']).toMatchObject({ mode: 'strong', consultsAt: 'low' });
    expect(SITUATIONS['simple-edit']).toMatchObject({ mode: 'fast', consultsAt: null });
    expect(SITUATION_NAMES.every((s) => s === s.toLowerCase())).toBe(true);
  });

  it('reads the requests from a reply, however it is wrapped, and refuses one with none', () => {
    expect(
      readWriterReply('Here you go:\n```json\n{"requests": [" Make the hero warmer. ", "Make the hero warmer.", "x", 4]}\n```', 5)
    ).toEqual(['Make the hero warmer.']);
    expect(readWriterReply('{"requests": ["One request here.", "Two requests here.", "Three requests."]}', 2)).toHaveLength(2);
    expect(readWriterReply('No JSON at all.', 2)).toEqual({ error: expect.stringContaining('no JSON') });
    expect(readWriterReply('{"items": []}', 2)).toEqual({ error: expect.stringContaining('no requests') });
  });

  it('carries a task’s situation into the batch, and into its retry', () => {
    const [t] = tasks([{ id: 'hero', mode: 'strong', text: 'Make the hero warmer.', situation: 'redesign-section', frontier: 'high' }]);
    expect(t.situation).toBe('redesign-section');
    expect(parseBatchTasks([{ id: 'a', mode: 'fast', text: 'x', situation: 'not a name' }])).toEqual({
      error: expect.stringMatching(/situation/)
    });
    const runs: BatchRun[] = [
      { task: 'hero', runId: 'r1', conversationId: 'c1', status: 'completed', questions: [], steps: 1, seconds: 1 }
    ];
    expect(
      retryTasks([t], runs, [{ runId: 'r1', conversationId: 'c1', request: 'Make the hero warmer.', hint: 'Keep the heading.' }])
    ).toEqual([{ ...t, note: 'Keep the heading.' }]);
  });
});

describe('a collection (scripts/learning-batch.ts --append)', () => {
  it('is a folder whose collection.json the runner wrote, naming its one target', () => {
    const manifest = { kind: 'teacher-collection', v: 1, target: 'siteorigin', created: '2026-12-15T00:00:00.000Z' };
    expect(readCollectionManifest(manifest)).toEqual(manifest);
    expect(readCollectionManifest({ ...manifest, target: 'gpt' })).toEqual({ error: expect.any(String) });
    expect(readCollectionManifest({ ...manifest, kind: 'something' })).toEqual({ error: expect.any(String) });
    expect(readCollectionManifest(null)).toEqual({ error: expect.any(String) });
  });

  it('takes a note only as the judge gave it on an earlier attempt at the same goal', () => {
    const goal = (note?: string) => tasks([{ id: 'hero', mode: 'strong', text: 'Make the hero warmer.', ...(note ? { note } : {}) }]);
    const earlier: BatchRun[] = [
      { task: 'hero', attempt: 1, runId: 'r1', conversationId: 'c1', status: 'completed', questions: [], steps: 1, seconds: 1 },
      { task: 'other', attempt: 1, runId: 'r2', conversationId: 'c2', status: 'completed', questions: [], steps: 1, seconds: 1 }
    ];
    const verdicts = [
      { runId: 'r1', conversationId: 'c1', hint: ' Keep the heading. ' },
      { runId: 'r2', conversationId: 'c2', hint: 'Use the brand colour.' }
    ];
    expect(unjudgedNote(goal(), [], [])).toBeNull();
    expect(unjudgedNote(goal('Keep the heading.'), earlier, verdicts)).toBeNull();
    // Written by the operator, or the judge's hint on another goal: refused.
    expect(unjudgedNote(goal('Make it orange.'), earlier, verdicts)).toBe('hero');
    expect(unjudgedNote(goal('Use the brand colour.'), earlier, verdicts)).toBe('hero');
    // In a new collection there is no verdict to have given it.
    expect(unjudgedNote(goal('Keep the heading.'), [], [])).toBe('hero');
  });
});
