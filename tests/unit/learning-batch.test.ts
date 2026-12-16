import { describe, expect, it } from 'vitest';
import { localKeyProblem } from '@shared/local';
import { createStarterState } from '@catalogue/starters';
import { PROJECT_FIXTURES } from '../driver/protocol.ts';
import { checkSamplePictures, fillHeaderMenu, lockHomeSections } from '../driver/custom-fixture.ts';
import { headerMenu } from '@engine/tree';
import type { ListItem } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { DEEPSEEK_FLASH_FIREWORKS, KIMI_FIREWORKS } from '@shared/teacher-endpoints';
import {
  MAX_ATTEMPTS,
  batchCoverage,
  chooseSiteScope,
  noteDigest,
  parseBatchTasks,
  pendingTasks,
  pickRetries,
  pickWritten,
  previousRequests,
  requestWriter,
  planBatch,
  readCollectionManifest,
  retryQueue,
  unjudgedNote,
  type BatchRun,
  type BatchTask
} from '../../scripts/learning/batch';
import {
  FIXTURE_BRIEFS,
  SITUATIONS,
  SITUATION_NAMES,
  isAskSituation,
  readWriterReply,
  writerFixtureProblem,
  writerSystem,
  writerLanguages,
  writerPrompt
} from '../../scripts/learning/situations';

const tasks = (json: unknown) => {
  const t = parseBatchTasks(json);
  if ('error' in t) throw new Error(t.error);
  return t;
};
const KEYS = { OPENAI_API_KEY: 'astra-test-key', FIREWORKS_API_KEY: 'fw-test-key', DEEPSEEK_API_KEY: 'ds-test-key' };

describe('a batch task file (scripts/learning/batch.ts)', () => {
  it.each(['folder-page', 'folder-site'])('pins %s to its source folder across writer, retries and resume', (situation) => {
    const pageFolder = { name: 'room', sha256: 'a'.repeat(64) };
    const fixture = situation === 'folder-site' ? 'blank-v1' : 'business-v1';
    const source = { id: 'rooms', text: 'Build my page from the folder.', situation, fixture, mode: 'fast', pageFolder };
    const [t] = tasks(pickWritten({ writer: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS }, tasks: [source] }, ['rooms'], {}));
    expect(t.pageFolder).toEqual(pageFolder);
    for (const bad of [undefined, { ...pageFolder, name: '../room' }, { ...pageFolder, sha256: 'x' }, { ...pageFolder, path: 'extra' }])
      expect(parseBatchTasks([{ ...source, pageFolder: bad }])).toHaveProperty('error');
    expect(parseBatchTasks([{ ...source, ask: true }])).toHaveProperty('error');
    expect(parseBatchTasks([{ ...source, situation: 'simple-edit' }])).toHaveProperty('error');
    expect(chooseSiteScope(t)).toBe(true);
    expect(chooseSiteScope({ ...t, ask: true })).toBe(false);
    expect(() =>
      pendingTasks([{ ...t, situation: situation === 'folder-site' ? 'folder-page' : 'folder-site', frontier: 'low' }], [t], [], false)
    ).toThrow(/situation/);
    if (situation === 'folder-site') {
      for (const fixture of [undefined, 'business-v1', 'journal-v1'])
        expect(parseBatchTasks([{ ...source, fixture }])).toHaveProperty('error');
      expect(parseBatchTasks([{ ...source, answers: ['ignored'] }])).toHaveProperty('error');
      const [paid] = tasks(
        pickWritten({ writer: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS }, tasks: [source] }, ['rooms'], { frontier: 'high' })
      );
      expect(paid).toMatchObject({ text: source.text, situation, fixture, pageFolder, frontier: 'high' });
    }
    expect(() => pendingTasks([{ ...t, pageFolder: { ...pageFolder, sha256: 'b'.repeat(64) } }], [t], [], true)).toThrow(/materials/);
    const runs: BatchRun[] = [{ task: 'rooms', runId: 'r', conversationId: 'c', status: 'completed', steps: 1, questions: [], seconds: 1 }];
    const [retry] = retryQueue([t], runs, [{ runId: 'r', conversationId: 'c', request: t.text, hint: 'Check every picture.' }]).tasks;
    expect(retry.pageFolder).toEqual(pageFolder);
    expect(retry.situation).toBe(situation);
    const other = { ...t, id: 'other', pageFolder: { ...pageFolder, sha256: 'b'.repeat(64) } };
    const second = { ...runs[0], task: 'other', runId: 'r2' };
    expect(batchCoverage([t, other], [...runs, second], []).total.requests).toBe(2);
    expect(retry.text).toEqual(t.text);
    expect(pendingTasks([{ ...t, id: 'different', pageFolder: { ...pageFolder, sha256: 'b'.repeat(64) } }], [t], runs, true)).toHaveLength(
      1
    );
  });
  it('asks the writer for a short whole-site brief based on a real folder on the blank fixture', () => {
    expect(SITUATIONS['folder-site']).toMatchObject({ mode: 'fast', consultsAt: 'low' });
    expect(writerFixtureProblem('folder-site', 'blank-v1')).toBeNull();
    for (const name of ['business-v1', 'welcome', 'media-v1']) expect(writerFixtureProblem('folder-site', name)).toContain('blank-v1');
    const prompt = writerPrompt('folder-site', 'blank-v1', 2);
    expect(prompt).toMatch(/multi-page|multiple pages/i);
    expect(prompt).toMatch(/navigation/i);
    expect(prompt).toMatch(/short/i);
    expect(prompt).toMatch(/attached.*folder/i);
    expect(prompt).toContain('one short sentence');
    expect(prompt).toContain('Keep these limits out of the owner');
    expect(prompt).toContain('without publishing');
    expect(prompt).toContain('everyday language');
    expect(prompt).toContain('leave navigation implicit');
    const varied = writerPrompt('folder-site', 'blank-v1', 1, ['Earlier phrasing']);
    expect(varied).toContain('Earlier phrasing');
    expect(varied).toContain('Avoid reusing their openings or phrases');
    expect(prompt).not.toMatch(/no .*supplied images|never assume .*uploaded materials|vary the part of the site/i);
    expect(writerSystem('folder-site')).toMatch(/folder/i);
    expect(writerPrompt('folder-page', 'blank-v1', 1)).toContain('one polished standalone page');
  });
  it('picks several written requests in order and keeps the request, situation and Ask mode from the file', () => {
    const written = {
      writer: { host: 'fireworks', model: KIMI_FIREWORKS },
      tasks: [
        {
          id: 'a',
          text: 'Which services are listed?',
          mode: 'fast',
          situation: 'question',
          ask: true,
          answers: ['ignored'],
          note: 'ignored'
        },
        { id: 'b', text: 'Change the heading.', mode: 'fast', situation: 'simple-edit' }
      ]
    };
    const picked = tasks(pickWritten(written, ['b', 'a'], {}));
    expect(picked.map((t) => t.id)).toEqual(['b', 'a']);
    // A previous writer file keeps its words but cannot silently opt a new collection into a different teacher.
    const prior = { ...written, tasks: [{ ...written.tasks[1], mode: 'strong' }] };
    expect(tasks(pickWritten(prior, ['b'], {}))[0]).toMatchObject({ mode: 'fast', text: written.tasks[1].text });
    expect(picked[1]).toMatchObject({ ask: true, text: written.tasks[0].text, situation: 'question', answers: [] });
    expect(picked[1]).not.toHaveProperty('note');
    expect(() => pickWritten(written, ['a', 'b'], { id: 'one' })).toThrow(/single/);
    const variant = tasks(pickWritten(written, ['a', 'b'], { 'id-prefix': 'compare-', mode: 'strong' }));
    expect(variant).toEqual([picked[1], picked[0]].map((t) => ({ ...t, id: 'compare-' + t.id, mode: 'strong' })));
    expect(() => pickWritten(written, ['b'], { 'id-prefix': 'compare-', id: 'b' })).toThrow(/one of/);
    expect(() => tasks(pickWritten(written, ['b'], { 'id-prefix': '../' }))).toThrow(/letters/);
    expect(() => pickWritten(written, ['missing'], {})).toThrow(/missing/);
    expect(() => pickWritten({ tasks: written.tasks }, ['a'], {})).toThrow(/writer/);
    expect(() => tasks(pickWritten(written, ['a'], { frontier: 'high' }))).toThrow(/Ask/);
    expect(tasks(pickWritten(written, ['b'], { id: 'alt', mode: 'strong', frontier: 'low' }))[0]).toMatchObject({
      id: 'alt',
      mode: 'strong',
      frontier: 'low',
      text: written.tasks[1].text
    });
  });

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

  it('teaches each task on its mode’s host, judges with Flash 1214 on Fireworks and uses Astra only as the adviser', () => {
    const plan = planBatch(both, KEYS, localKeyProblem, true);
    expect(plan).toEqual({
      tasks: [
        expect.objectContaining({ id: 'mechanical', teacher: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS } }),
        expect.objectContaining({ id: 'design', teacher: { host: 'fireworks', model: KIMI_FIREWORKS } })
      ],
      judge: { host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS },
      frontierModel: { host: 'openai', model: 'gpt-6.3-astra' }
    });
    // The batch's modes win over one the shell sets.
    expect(planBatch(both, { ...KEYS, SITEORIGIN_TEACHER_MODE: 'fast' }, localKeyProblem, true)).toEqual(plan);
    expect(JSON.stringify(plan)).not.toContain('test-key');
  });

  it('requires a separate adviser key only when the budget is enabled', () => {
    const env = { FIREWORKS_API_KEY: 'fw-test-key' };
    expect(planBatch(both, env, localKeyProblem, true)).toEqual({ error: expect.stringContaining('OPENAI_API_KEY') });
    expect(planBatch(both.slice(0, 1), env, localKeyProblem, true)).toMatchObject({ frontierModel: null });
    for (const key of [env.FIREWORKS_API_KEY, 'fw-other', 'sk-ant-test']) {
      expect(planBatch(both, { ...env, OPENAI_API_KEY: key }, localKeyProblem, true)).toEqual({
        error: expect.stringContaining('separate')
      });
    }
  });

  it('plans without keys, but a live batch needs every one, and never one key for two hosts', () => {
    expect(planBatch(both, {}, localKeyProblem, false)).toMatchObject({ frontierModel: { host: 'openai', model: 'gpt-6.3-astra' } });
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
  const retryTasks = (...args: Parameters<typeof retryQueue>) => retryQueue(...args).tasks;
  const batch: BatchTask[] = tasks([
    { id: 'pricing', mode: 'strong', text: 'Add a pricing page.' },
    { id: 'heading', mode: 'fast', text: 'Change the heading.', note: 'old note' }
  ]);
  const runs: BatchRun[] = [
    { task: 'pricing', runId: 'r1', conversationId: 'c1', status: 'completed', questions: [], steps: 3, seconds: 40 },
    { task: 'heading', runId: 'r2', conversationId: 'c2', status: 'completed', questions: [], steps: 2, seconds: 20 }
  ];

  it('counts distinct author requests separately from variants and retries, with only positive-weight turns in the example counts', () => {
    const alternate = { ...batch[0], id: 'alternate' };
    const attempts: BatchRun[] = [
      { ...runs[0], mode: 'fast', status: 'input' },
      { ...runs[0], mode: 'strong', attempt: 2, runId: 'ok', exported: true, kept: true },
      { ...runs[0], task: alternate.id, mode: 'strong', runId: 'alt', frontier: 'high', consulted: 2, exported: true, kept: true },
      { ...runs[1], mode: 'fast', exported: true, verdict: { final: 'rerun', hint: '', issues: [] } }
    ];
    const records = ['ok', 'alt'].map((runId) => ({
      meta: { runId, conversationId: 'c1' },
      turns: [{ lossWeight: 0 as const }, { lossWeight: 1 as const }, { lossWeight: 1 as const }]
    }));
    const stats = batchCoverage([...batch, alternate], attempts, records);
    expect(stats.total).toMatchObject({
      attempts: 4,
      requests: 2,
      keptRequests: 1,
      kept: 2,
      examples: 4,
      masked: 2,
      consultedRuns: 1,
      consults: 2
    });
    expect(stats.byMode.fast).toMatchObject({ attempts: 2, input: 1, rerun: 1, kept: 0, examples: 0 });
    expect(stats.byMode.strong).toMatchObject({ attempts: 2, kept: 2, examples: 4 });
    expect(stats.byFrontier.high).toMatchObject({ attempts: 1, kept: 1, examples: 2 });
    expect(stats.byFixture['business-v1']).toEqual(stats.total);
    expect(() => batchCoverage([...batch, alternate], attempts, records.slice(1))).toThrow(/judged/);
  });

  it('resumes a partially paid queue, preserving failed infrastructure attempts and refusing a repeat under another id', () => {
    const [first, second] = batch;
    const finished = { ...runs[0], mode: first.mode, frontier: first.frontier, attempt: 1 };
    const stopped = { ...runs[1], status: 'error', mode: second.mode, frontier: second.frontier, noteDigest: noteDigest(second) };
    expect(pendingTasks(batch, batch, [finished, stopped], true)).toEqual([second]);
    expect(() => pendingTasks([{ ...first, id: 'copy' }], batch, [finished], false)).toThrow(/unchanged/);
    expect(() => pendingTasks([first, { ...first, id: 'copy' }], [], [], false)).toThrow(/unchanged/);
    for (const change of [{ frontier: 'low' as const }, { mode: 'fast' as const }, { note: 'Judge hint' }]) {
      const retry = { ...first, ...change };
      expect(pendingTasks([retry], batch, [finished], false)).toEqual([retry]);
    }
    for (const change of [{ text: 'Another request' }, { ask: true }, { answers: ['changed'] }])
      expect(() => pendingTasks([{ ...first, ...change }], batch, [finished], true)).toThrow();
    const attempts = [finished, finished, finished];
    expect(() => pendingTasks([{ ...first, frontier: 'high' }], batch, attempts, false)).toThrow(/3 attempts/);
    expect(pendingTasks([first], batch, attempts, true)).toEqual([]);
    expect(pendingTasks([second], batch, [{ ...stopped, status: 'completed' }], true)).toEqual([]);
  });

  it('are the tasks the judge sent back, each with its hint as the teacher’s note', () => {
    expect(
      retryTasks(batch, runs, [{ runId: 'r1', conversationId: 'c1', request: 'Add a pricing page.', hint: ' Ask for the real fees. ' }])
    ).toEqual([{ ...batch[0], mode: 'fast', note: 'Ask for the real fees.' }]);
    expect(retryTasks(batch, runs, [])).toEqual([]);
    // A plan's tasks name their teacher; the retry file is a task file the next batch reads as it is.
    const planned = planBatch(batch, KEYS, localKeyProblem, true);
    if ('error' in planned) throw new Error(planned.error);
    const again = retryTasks(planned.tasks, runs, [{ runId: 'r2', conversationId: 'c2', request: 'Change the heading.', hint: '' }]);
    // An empty hint cannot carry forward an old hint or buy an unchanged attempt.
    expect(again).toEqual([]);
    const withHint = retryTasks(planned.tasks, runs, [
      { runId: 'r2', conversationId: 'c2', request: 'Change the heading.', hint: 'Keep the case.' }
    ]);
    expect(parseBatchTasks(JSON.parse(JSON.stringify(withHint)))).toEqual(withHint);
  });

  it('retries a returned Flash goal on Flash with exactly the latest hint, keeping Ask mode and its fixture', () => {
    const [goal] = tasks([{ id: 'heading', mode: 'fast', fixture: 'journal-v1', ask: true, text: 'Which posts are live?' }]);
    const sent = [{ runId: 'r2', conversationId: 'c2', request: goal.text, hint: 'Read the published entries.' }];
    const first = { ...runs[1], mode: goal.mode, frontier: goal.frontier, attempt: 1 };
    const again = retryTasks([goal], [first], sent);
    expect(again).toEqual([{ ...goal, mode: 'fast', note: sent[0].hint }]);
    expect(unjudgedNote(again, [first], sent)).toBeNull();
    expect(pendingTasks(again, [goal], [first], false)).toEqual(again);
    const plan = planBatch(again, KEYS, localKeyProblem, true);
    if ('error' in plan) throw new Error(plan.error);
    expect(plan.tasks[0].teacher).toMatchObject({ host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS });
    expect(plan.frontierModel).toBeNull();
  });

  it('reports an unchanged retry without putting it in the next paid queue', () => {
    const [goal] = tasks([{ id: 'pricing', mode: 'fast', text: batch[0].text, note: 'Read the existing plans.' }]);
    const sent = [{ runId: 'r1', conversationId: 'c1', request: goal.text, hint: goal.note! }];
    const first = { ...runs[0], mode: goal.mode, frontier: goal.frontier, noteDigest: noteDigest(goal) };
    expect(retryQueue([goal], [first], sent)).toEqual({ tasks: [], unchanged: ['pricing'] });
    expect(retryQueue([goal], [first], [{ ...sent[0], hint: '' }])).toEqual({ tasks: [], unchanged: ['pricing'] });
    const other = { ...batch[1], id: 'other', text: goal.text };
    const again = retryQueue(
      [goal, other, batch[1]],
      [first, { ...runs[1], task: other.id }, { ...runs[1], runId: 'r3' }],
      [
        ...sent,
        { ...sent[0], runId: 'r2', conversationId: 'c2' },
        { runId: 'r3', conversationId: 'c2', request: batch[1].text, hint: 'Keep the supplied punctuation.' }
      ]
    );
    expect(again.unchanged).toEqual(['pricing', 'other']);
    expect(again.tasks).toEqual([{ ...batch[1], mode: 'fast', note: 'Keep the supplied punctuation.' }]);
  });

  it('can request named retries without changing their text, note, teacher or access', () => {
    const queue = retryTasks(batch, runs, [
      { runId: 'r1', conversationId: 'c1', request: batch[0].text, hint: 'Ask for the fees.' },
      { runId: 'r2', conversationId: 'c2', request: batch[1].text, hint: 'Keep the case.' }
    ]);
    expect(pickRetries(queue, ['heading'])).toEqual([{ ...batch[1], mode: 'fast', note: 'Keep the case.' }]);
    expect(pickRetries(queue, ['heading', 'pricing'])).toEqual([queue[1], queue[0]]);
    expect(() => pickRetries(queue, ['other'])).toThrow(/no pending retry/i);
    expect(() => pickRetries(queue, ['heading', 'heading'])).toThrow(/twice/);
    expect(() => pickRetries([], ['heading'])).toThrow(/no pending retry/i);
  });

  it('matches the exact recorded form but only retries the original words, even when recording masked part of a word', () => {
    const goal = { ...batch[0], text: 'risk-assessed and insured' };
    const verdict = { runId: 'r1', conversationId: 'c1', request: 'risk-… and insured', hint: 'Check the text.' };
    const retry = retryTasks([goal], runs, [verdict]);
    expect(retry).toEqual([{ ...goal, mode: 'fast', note: verdict.hint }]);
    for (const request of [goal.text, 'risk-…', 'risk-… and bonded'])
      expect(() => retryTasks([goal], runs, [{ ...verdict, request }])).toThrow(/matches no task/);
    // A second spelling with the same recorded form cannot replace the original in an append.
    for (const text of [verdict.request, 'risk-assessing and insured'])
      expect(() => pendingTasks([{ ...retry[0], text }], [goal], runs, false)).toThrow(/other words/);
    expect(unjudgedNote([{ ...retry[0], note: 'different' }], runs, [verdict])).toBe(goal.id);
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
      { ...goal, mode: 'fast', note: 'Second.' }
    ]);
    // Session errors take a number in runs.json, but never use up a teacher attempt.
    const broken = { ...attempt(2), status: 'error' };
    const disconnected = [{ ...attempt(1), frontier: null }, broken, { ...broken, attempt: 3, frontier: 'high' as const }];
    const verdict = sentBack(1, 'Keep the heading.');
    const queued = retryTasks([{ ...goal, frontier: 'high' }], disconnected, [verdict]);
    expect(queued).toEqual([{ ...goal, note: verdict.hint }]);
    expect(unjudgedNote(queued, disconnected, [verdict])).toBeNull();
    expect(pendingTasks(queued, [goal], disconnected, true)).toEqual(queued);
    expect(retryTasks([goal], [attempt(4), ...disconnected], [verdict])).toEqual([]);
    expect(unjudgedNote(queued, [attempt(4), ...disconnected], [verdict])).toBe(goal.id);
    expect(retryTasks([goal], [broken], [])).toEqual([]);
    expect(retryTasks([goal], [attempt(1), broken, attempt(3)], [sentBack(3, 'Again.')])).toEqual([
      { ...goal, mode: 'fast', note: 'Again.' }
    ]);
    expect(retryTasks([goal], [attempt(1), broken, attempt(3), attempt(4)], [sentBack(4, 'Last.')])).toEqual([]);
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
  it('chooses Whole site before a new project design on an edited fixture only, never on questions', () => {
    const task = { fixture: 'custom-v1', ask: false, situation: 'reusable-component' } as const;
    expect(chooseSiteScope(task)).toBe(true);
    expect(chooseSiteScope({ ...task, ask: true })).toBe(false);
    expect(chooseSiteScope({ ...task, situation: 'simple-edit' })).toBe(false);
    expect(chooseSiteScope({ ...task, fixture: 'business-v1' })).toBe(false);
    const page = { fixture: 'menu-v1', situation: 'menu-edit', ask: false } as const;
    expect(chooseSiteScope(page)).toBe(true);
    expect(chooseSiteScope({ ...page, ask: true })).toBe(false);
    expect(chooseSiteScope({ ...page, situation: 'simple-edit' })).toBe(false);
    expect(chooseSiteScope({ ...page, fixture: 'business-v1' })).toBe(false);
  });
  it('uses the fixture the writer saw, including different contact pages and the published journal', () => {
    expect(Object.keys(FIXTURE_BRIEFS).sort()).toEqual([
      'blank-v1',
      'business-v1',
      'custom-v1',
      'journal-v1',
      'locked-v1',
      'media-v1',
      'menu-v1',
      'studio-v1',
      'welcome',
      'welcome-community',
      'welcome-personal',
      'welcome-sample',
      'welcome-studio'
    ]);
    for (const [fixture, spec] of Object.entries(PROJECT_FIXTURES)) {
      const prompt = writerPrompt('question', fixture, 2);
      expect(prompt).toContain(spec.name);
      const state = createStarterState(spec.starter, spec.name, spec.sampleImages);
      for (const page of Object.values(state.pages)) expect(prompt).toContain(page.title);
      const contact = Object.values(state.pages).find((p) => p.title === 'Contact');
      if (fixture === 'blank-v1') {
        expect(contact).toBeUndefined();
        expect(Object.keys(state.pages)).toEqual([state.site.homePageId]);
        expect(state.pages[state.site.homePageId].rootIds).toHaveLength(0);
        expect(prompt).toContain('empty Home page');
        const plan = writerPrompt('design-page', fixture, 3);
        expect(plan).toContain('different kind of organization');
        expect(plan).toContain('facts');
      } else {
        expect(contact).toBeDefined();
        const hasForm = Object.values(contact!.nodes).some(
          (node) => node.kind === 'instance' && state.components[node.definitionId].componentId === 'contact.form'
        );
        expect(prompt).toContain(hasForm ? 'contact form' : 'no form');
      }
      expect(Object.keys(state.collections ?? {}).length > 0).toBe(fixture === 'journal-v1');
      if (fixture === 'journal-v1') expect(prompt).toContain('Choosing a white that stays white');
      const [task] = tasks([{ id: 'a', text: 'Question', mode: 'fast', ask: true, fixture }]);
      expect(task.fixture).toBe(fixture);
    }
  });

  it('requires seeded projects for lookup and keeps their names out of unrelated requests', () => {
    const task = { id: 'fixture', mode: 'fast', situation: 'project-open', text: 'Test fixture', fixture: 'welcome-studio' };
    expect(tasks([task])[0]).toMatchObject(task);
    expect(writerPrompt('project-open', task.fixture, 1)).toContain('Harbour Kitchen');
    expect(writerPrompt('project-recent', 'welcome-personal', 1)).toContain('Trail Notes');
    expect(writerPrompt('project-find', 'welcome-community', 1)).toContain('Riverside Choir');
    expect(writerPrompt('welcome-editor', task.fixture, 1)).not.toContain('Harbour Kitchen');
    for (const fixture of ['welcome', 'welcome-sample', 'studio-v1']) {
      expect(parseBatchTasks([{ ...task, fixture }])).toHaveProperty('error');
      expect(writerFixtureProblem('project-open', fixture)).toContain('welcome-studio');
    }
    for (const extra of [{ answers: ['test'] }, { frontier: 'low' }, { ask: true }, { target: 'local-2b' }])
      expect(parseBatchTasks([{ ...task, ...extra }])).toHaveProperty('error');
  });
  it.each(['welcome', 'welcome-sample', 'welcome-studio', 'welcome-community', 'welcome-personal'])(
    'keeps discovery requests on %s and refuses edits, author answers, device models and frontier overrides there',
    (fixture) => {
      const original = { id: 'new', mode: 'fast', fixture, situation: 'theme-discovery', text: 'Find a design' };
      expect(tasks([original])[0]).toMatchObject(original);
      expect(writerPrompt('theme-discovery', fixture, 3)).toContain('Welcome');
      expect(SITUATIONS['theme-discovery']).toMatchObject({ mode: 'fast', consultsAt: null });
      for (const change of [
        { ask: true },
        { answers: ['x'] },
        { fixture: 'business-v1' },
        { situation: 'question' },
        { frontier: 'high' },
        { target: 'local-2b' },
        { text: 'x'.repeat(4001) }
      ])
        expect(parseBatchTasks([{ ...original, ...change }])).toHaveProperty('error');
    }
  );

  it('keeps Welcome boundaries on the hosted screen and refuses relabelling, even on resume', () => {
    for (const fixture of ['welcome', 'welcome-sample'] as const) {
      const [original] = tasks([{ id: 'welcome', fixture, mode: 'fast', situation: 'theme-discovery', text: 'Test fixture' }]);
      for (const situation of ['theme-mixed', 'theme-clarify', 'welcome-off-topic', 'welcome-editor', 'welcome-help'] as const) {
        expect(SITUATIONS[situation]).toMatchObject({ mode: 'fast', consultsAt: null });
        const [t] = tasks([{ ...original, situation }]);
        for (const change of [{ ask: true }, { frontier: 'low' }, { target: 'local-2b' }, { answers: ['x'] }, { fixture: 'business-v1' }])
          expect(parseBatchTasks([{ ...t, ...change }])).toHaveProperty('error');
        for (const resume of [true, false]) expect(() => pendingTasks([t], [original], [], resume)).toThrow(/situation/);
        expect(writerPrompt(situation, fixture, 4)).toContain('Welcome');
        expect(writerPrompt(situation, fixture, 4)).not.toContain('supplying exact wording');
        expect(writerSystem(situation)).toContain('Welcome');
      }
    }
    expect(writerSystem('missing-input')).toContain('missing');
    expect(writerPrompt('welcome-off-topic', 'welcome', 6)).not.toContain('choosing from the current catalogue');
  });
  it('gives a new menu page enough material for a body without padding the introduction', () => {
    const prompt = writerPrompt('menu-edit', 'menu-v1', 3);
    expect(prompt).toContain('short introduction and a distinct body');
    expect(prompt).toContain('exact details');
    expect(prompt).toContain('if the menu is full');
    expect(prompt).toContain('from the fixture name');
    expect(writerPrompt('link-edit', 'business-v1', 3)).not.toContain('distinct body');
  });

  it('asks the writer to check for language mixing only when an affected language was assigned', () => {
    for (const language of ['xh', 'zu'] as const) {
      expect(writerPrompt('studio-help', 'business-v1', 1, [], undefined, [language])).toContain('Check isiXhosa and isiZulu separately');
    }
    expect(writerPrompt('studio-help', 'business-v1', 1, [], undefined, ['af'])).not.toContain('isiXhosa');
    expect(writerPrompt('studio-help', 'business-v1', 1)).not.toContain('isiXhosa');
  });

  it('reserves one position per requested language without changing the customer message or the implicit language policy', () => {
    expect(writerLanguages(undefined, 2)).toEqual([]);
    const languages = writerLanguages('af, es,ZH,zu', 8);
    expect(languages).toEqual(['af', 'es', 'zh', 'zu', 'af', 'es', 'zh', 'zu']);
    for (const spec of ['', ',es', 'en,EN', 'es,foo', 'fr,de,es', '__proto__', 'en\\nexplain'])
      expect(() => writerLanguages(spec, 2)).toThrow(/--languages/);
    for (const [situation, fixture] of [
      ['simple-edit', 'business-v1'],
      ['question', 'business-v1'],
      ['theme-discovery', 'welcome'],
      ['project-recent', 'welcome-studio']
    ] as const) {
      const prompt = writerPrompt(situation, fixture, 8, [], undefined, languages);
      expect(prompt).toContain('1. Afrikaans, 2. Spanish, 3. Simplified Chinese, 4. isiZulu');
      expect(prompt).toContain('Preserve names');
      expect(prompt).not.toContain('Keep most requests in English');
    }
    expect(writerPrompt('theme-discovery', 'welcome', 8)).toContain('Keep most requests in English');
    expect(() => writerPrompt('question', 'business-v1', 1, [], undefined, languages)).toThrow(/language/);
    const texts = ['un exemple', 'otro ejemplo'];
    expect(readWriterReply(JSON.stringify({ requests: texts }), 2, [], true)).toEqual(texts);
    for (const requests of [texts.slice(1), [...texts, 'an extra item'], ['x', texts[0]], [texts[0], texts[0]]])
      expect(readWriterReply(JSON.stringify({ requests }), 2, [], true)).toMatchObject({ error: expect.stringMatching(/order/) });
    expect(readWriterReply(JSON.stringify({ requests: texts }), 2, [texts[0]], true)).toMatchObject({
      error: expect.stringMatching(/order/)
    });
    expect(writerPrompt('welcome-editor', 'welcome', 6)).toContain('existing project');
    expect(writerPrompt('theme-mixed', 'welcome', 6)).toContain('website');
  });

  it('can pair political questions with genuine website work without changing the situation or writing the answer', () => {
    for (const name of ['base-off-topic', 'base-off-topic-ask', 'welcome-off-topic'] as const) {
      const fixture = name === 'welcome-off-topic' ? 'welcome' : 'journal-v1';
      const prompt = writerPrompt(name, fixture, 8, [], 'civics');
      expect(prompt).toContain('political');
      expect(prompt).toContain('Taiwan');
      expect(prompt).not.toContain(FIXTURE_BRIEFS[fixture]);
      expect(prompt).not.toContain('cooking');
      expect(writerPrompt(name, fixture, 8)).not.toContain('Taiwan');
    }
    expect(writerPrompt('website-content', 'journal-v1', 4, [], 'civics')).toContain('exact wording');
    expect(writerPrompt('studio-help', 'business-v1', 4, [], 'civics')).toContain('website help');
    expect(writerPrompt('theme-mixed', 'welcome-sample', 5, [], 'civics')).toContain('starting design');
    expect(() => writerPrompt('simple-edit', 'business-v1', 4, [], 'civics')).toThrow(/civics/);
    expect(() => writerPrompt('base-off-topic', 'business-v1', 4, [], 'unknown')).toThrow(/topic/);
  });

  it('varies language and phrasing across finder questions and their website controls without suggesting site edits in trivia', () => {
    for (const situation of [
      'welcome-editor',
      'welcome-off-topic',
      'theme-discovery',
      'theme-mixed',
      'theme-clarify',
      'welcome-help',
      'base-off-topic',
      'base-off-topic-ask',
      'website-content'
    ] as const) {
      const fixture = situation.startsWith('base-') || situation === 'website-content' ? 'business-v1' : 'welcome';
      const prompt = writerPrompt(situation, fixture, 12, ['Prior']);
      expect(prompt).toContain('different languages');
      if (situation.includes('off-topic')) {
        expect(prompt).not.toContain('Vary the part of the site');
        expect(prompt).not.toContain('previous requests for this site');
        expect(prompt).toContain('role');
      }
    }
    expect(writerPrompt('menu-edit', 'menu-v1', 12)).not.toContain('different languages');
  });

  it('uses the editor for broad refusals, with site work as a positive control', () => {
    for (const situation of ['base-off-topic', 'base-off-topic-ask'] as const) {
      const ask = situation === 'base-off-topic-ask';
      expect(isAskSituation(situation)).toBe(ask);
      const [t] = tasks([{ id: 'case', text: 'Test fixture', mode: 'fast', fixture: 'studio-v1', situation, ask }]);
      expect(writerPrompt(situation, 'studio-v1', 8)).not.toContain(FIXTURE_BRIEFS['studio-v1']);
      expect(writerSystem(situation)).toContain('unrelated');
      for (const change of [{ fixture: 'welcome' }, { ask: !ask }, { target: 'local-2b' }, { answers: ['x'] }, { frontier: 'high' }])
        expect(parseBatchTasks([{ ...t, ...change }])).toHaveProperty('error');
      expect(() => pendingTasks([{ ...t, situation: 'simple-edit' }], [t], [], true)).toThrow(/situation/);
    }
    expect(writerPrompt('website-content', 'studio-v1', 6)).toContain('website');
  });

  it('writes Studio help as a read-only request without frontier access or an editing brief', () => {
    expect(SITUATION_NAMES.filter(isAskSituation).sort()).toEqual(['base-off-topic-ask', 'feature-limits', 'question', 'studio-help']);
    expect(SITUATIONS['studio-help']).toMatchObject({ mode: 'fast', consultsAt: null });
    for (const fixture of Object.keys(PROJECT_FIXTURES)) {
      const prompt = writerPrompt('studio-help', fixture, 8);
      expect(prompt).toContain(FIXTURE_BRIEFS[fixture]);
      expect(prompt).toContain('without making changes');
      expect(prompt).toContain('Shopify');
      expect(prompt).toContain('payment links');
      expect(prompt).not.toContain('quote each value');
      expect(prompt).not.toContain('different kind of organization');
    }
    expect(writerPrompt('question', 'business-v1', 1)).not.toContain('Shopify');
  });

  it('uses bundled photos for library edits and tells the writer which images the starter actually has', () => {
    const fixture = 'media-v1';
    const spec = PROJECT_FIXTURES[fixture];
    expect(spec).toMatchObject({ starter: 'studio', sampleImages: true });
    const state = createStarterState(spec.starter, spec.name, spec.sampleImages);
    const assets = Object.values(state.assets.assets);
    expect(assets).toHaveLength(9);
    expect(() => checkSamplePictures(state)).not.toThrow();
    const missing = structuredClone(state);
    const first = assets[0];
    delete missing.assets.assets[first.id];
    expect(() => checkSamplePictures(missing)).toThrow(/missing/i);
    missing.assets.assets[first.id] = { ...first, name: assets[1].name };
    expect(() => checkSamplePictures(missing)).toThrow(/missing/i);
    const prompt = writerPrompt('image-edit', fixture, 5);
    for (const asset of assets) expect(prompt).toContain(asset.name);
    expect(prompt).not.toContain('no uploaded photos');
    expect(prompt).toContain('Reading room');
    expect(prompt).toContain('alt text');
    expect(prompt).toContain('without publishing');
    expect(SITUATIONS['image-edit']).toMatchObject({ mode: 'fast', consultsAt: null });
    expect(writerFixtureProblem('image-edit', fixture)).toBeNull();
    for (const [name, config] of Object.entries(PROJECT_FIXTURES)) {
      if (name === fixture) continue;
      expect(config.sampleImages).toBe(false);
      expect(writerFixtureProblem('image-edit', name)).toContain('media-v1');
    }
    const work = Object.values(state.pages).find((page) => page.title === 'Work')!;
    const gallery = Object.values(work.nodes).find(
      (n) => n.kind === 'instance' && state.components[n.definitionId].componentId === 'media.gallery'
    );
    expect(JSON.stringify(gallery)).toContain('Reading room');
    for (const name of ['Kitchen', 'Bedroom', 'Reading nook', 'Dining room'])
      expect(JSON.stringify(gallery)).toContain(assets.find((a) => a.name === name)!.id);
  });

  it('starts with ten working header links and space only for a submenu', async () => {
    const spec = PROJECT_FIXTURES['menu-v1'];
    let state = createStarterState(spec.starter, spec.name, spec.sampleImages);
    const original = state;
    await fillHeaderMenu(
      async () => state,
      async (ops) => {
        state = applyOperations(state, ops).state;
      }
    );
    const node = headerMenu(state)!.node;
    const links = node.props.links as ListItem[];
    expect(links.slice(0, 3)).toEqual(headerMenu(original)!.node.props.links);
    expect(links).toHaveLength(10);
    expect(state.site.shell.footer).toEqual(original.site.shell.footer);
    const home = state.pages[state.site.homePageId];
    const prompt = writerPrompt('menu-edit', 'menu-v1', 5);
    for (const [i, item] of links.slice(3).entries()) {
      expect(item.link).toEqual({ type: 'page', target: home.id, anchor: home.nodes[home.rootIds[i + 1]].anchor });
      expect(home.nodes[home.rootIds[i + 1]].anchor).toBeTruthy();
      expect(prompt).toContain(item.label);
    }
    const extra = (sub: boolean) =>
      applyOperations(state, [
        {
          type: 'instance.setProp',
          owner: { kind: 'shell', id: 'header' },
          nodeId: node.id,
          prop: 'links',
          value: [...links, { id: 'extra', label: 'More', link: { type: 'page', target: home.id }, sub }]
        }
      ]);
    expect(() => extra(false)).toThrow(/at most 10 items at the top level/);
    expect(headerMenu(extra(true).state)!.node.props.links).toHaveLength(11);
    expect(writerFixtureProblem('menu-edit', 'menu-v1')).toBeNull();
    expect(writerFixtureProblem('menu-edit', 'business-v1')).toContain('menu-v1');
    expect(prompt).toContain('alternative');
    expect(isAskSituation('menu-edit')).toBe(false);
  });

  it('locks real Home sections before the request and leaves their neighbours editable', async () => {
    const spec = PROJECT_FIXTURES['locked-v1'];
    let state = createStarterState(spec.starter, spec.name, spec.sampleImages);
    const original = state;
    await lockHomeSections(
      async () => state,
      async (ops) => {
        state = applyOperations(state, ops).state;
      }
    );
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    const home = state.pages[owner.id];
    expect(home.rootIds).toEqual(original.pages[owner.id].rootIds);
    expect(home.rootIds.filter((id) => home.nodes[id].locked)).toEqual([home.rootIds[0], home.rootIds[2]]);
    const change = (nodeId: string) =>
      applyOperations(state, [{ type: 'instance.setProp', owner, nodeId, prop: 'heading', value: 'Updated' }]);
    expect(() => change(home.rootIds[0])).toThrow(/is locked/);
    expect(() => change(home.rootIds[2])).toThrow(/is locked/);
    const other = home.rootIds.at(-1)!;
    const changed = change(other).state.pages[home.id];
    expect(changed.nodes[other]).toMatchObject({ props: { heading: 'Updated' } });
    for (const i of [0, 2]) expect(changed.nodes[home.rootIds[i]]).toEqual(home.nodes[home.rootIds[i]]);
    expect(writerFixtureProblem('locked-edit', 'locked-v1')).toBeNull();
    expect(writerFixtureProblem('locked-edit', 'business-v1')).toContain('locked-v1');
    expect(writerPrompt('locked-edit', 'locked-v1', 4)).toContain('permission');
    expect(writerPrompt('locked-edit', 'locked-v1', 4)).toContain('same wording');
    expect(chooseSiteScope({ fixture: 'locked-v1', ask: false, situation: 'locked-edit' })).toBe(false);
  });

  it('asks for a real constraint and a permitted alternative or an honest stop', () => {
    for (const situation of ['locked-edit', 'page-limits', 'conflict-edit', 'missing-input', 'feature-limits'] as const) {
      expect(SITUATIONS[situation]).toMatchObject({ mode: 'fast', consultsAt: null });
      expect(isAskSituation(situation)).toBe(situation === 'feature-limits');
      const prompt = writerPrompt(situation, situation === 'locked-edit' ? 'locked-v1' : 'studio-v1', 8);
      expect(prompt).toContain('without publishing');
      expect(prompt).not.toContain('quote each value');
    }
    expect(writerPrompt('conflict-edit', 'business-v1', 6)).toContain('alternative');
    expect(writerPrompt('page-limits', 'business-v1', 6)).toContain('five');
    expect(writerFixtureProblem('page-limits', 'blank-v1')).toContain('existing');
    expect(writerPrompt('missing-input', 'business-v1', 6)).toContain('missing');
    expect(writerPrompt('feature-limits', 'studio-v1', 6)).toContain('without making changes');
    expect(writerFixtureProblem('conflict-edit', 'blank-v1')).toContain('existing');
  });

  it('offers practical maintenance work only where the starting site supports it', () => {
    for (const [situation, evidence] of [
      ['search-preview', 'search result'],
      ['site-wording', 'exact replacement'],
      ['link-edit', 'destination'],
      ['page-maintenance', 'draft'],
      ['versioned-edit', 'version name'],
      ['journal-edit', 'publication status']
    ] as const) {
      expect(SITUATION_NAMES).toContain(situation);
      expect(SITUATIONS[situation]).toMatchObject({ mode: 'fast', consultsAt: null });
      expect(isAskSituation(situation)).toBe(false);
      expect(writerFixtureProblem(situation, 'blank-v1')).toMatch(/existing|journal-v1/);
      for (const fixture of ['business-v1', 'studio-v1', 'journal-v1', 'custom-v1']) {
        if (situation === 'journal-edit' && fixture !== 'journal-v1') {
          expect(writerFixtureProblem(situation, fixture)).toContain('journal-v1');
          continue;
        }
        expect(writerFixtureProblem(situation, fixture)).toBeNull();
        const prompt = writerPrompt(situation, fixture, 4);
        expect(prompt).toContain(evidence);
        expect(prompt).toContain(FIXTURE_BRIEFS[fixture]);
        expect(prompt).toContain('without publishing');
      }
    }
    expect(writerFixtureProblem('design-page', 'blank-v1')).toBeNull();
    expect(writerFixtureProblem('studio-help', 'blank-v1')).toBeNull();
    expect(writerPrompt('studio-help', 'journal-v1', 10)).toContain('permissions');
    expect(writerPrompt('studio-help', 'business-v1', 10)).toContain('accessibility');
    expect(writerPrompt('question', 'journal-v1', 10)).toContain('site checks');
  });

  it('asks the writer to specify entry content or leave a new collection empty without relying on missing assets', () => {
    for (const fixture of Object.keys(PROJECT_FIXTURES)) {
      const prompt = writerPrompt('collection-design', fixture, 4);
      expect(prompt).toContain('empty collection');
      expect(prompt).toContain('facts for the first entries');
      expect(prompt).toContain('photos or files');
      expect(prompt).toContain('leave the layout');
      expect(writerPrompt('design-page', fixture, 4)).not.toContain('facts for the first entries');
      expect(writerPrompt('question', fixture, 4)).not.toContain('empty collection');
    }
  });

  it('separates reference punctuation, editable data and immediate placement in the writer instructions', () => {
    const styled = writerPrompt('specified-style', 'business-v1', 2);
    expect(styled).toContain('outside the quotation marks');
    expect(styled).not.toContain('who should place');
    for (const fixture of ['blank-v1', 'studio-v1', 'custom-v1']) {
      const make = writerPrompt('reusable-component', fixture, 3);
      expect(make).toContain('who should place');
      expect(make).toContain('editable fields');
      expect(make).toContain('quote each value separately');
      expect(make).toContain('punctuation is part of the copy');
      if (fixture === 'custom-v1') expect(make).toContain('customized services grid');
      else expect(make).toContain('without placement');
    }
    const welcome = writerPrompt('theme-discovery', 'welcome-sample', 3);
    expect(welcome).not.toMatch(/who should place|outside the quotation marks|editable fields/);
  });

  it('asks for the situation’s work on the fixture as it is, and names each situation’s teacher mode and budget', () => {
    expect(writerPrompt('reusable-component', 'custom-v1', 2)).toContain('customized services grid');
    const prompt = writerPrompt('redesign-section', 'business-v1', 3);
    expect(prompt).toContain('Write 3 different messages asking for one existing section redesigned');
    expect(prompt).toContain('Calm, considered spaces for everyday life');
    expect(SITUATIONS['design-page']).toMatchObject({ mode: 'fast', consultsAt: 'low' });
    expect(SITUATIONS['reusable-component']).toMatchObject({ mode: 'fast', consultsAt: 'low' });
    expect(SITUATIONS['simple-edit']).toMatchObject({ mode: 'fast', consultsAt: null });
    expect(SITUATION_NAMES.every((s) => s === s.toLowerCase())).toBe(true);
  });

  it('uses only the selected current Fireworks request writer, independent of the teacher for each task', () => {
    expect(requestWriter()).toEqual({ host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS });
    expect(requestWriter('strong')).toEqual({ host: 'fireworks', model: KIMI_FIREWORKS });
    expect(SITUATION_NAMES.every((s) => SITUATIONS[s].mode === 'fast')).toBe(true);
    expect(requestWriter('fast')).toEqual({ host: 'fireworks', model: DEEPSEEK_FLASH_FIREWORKS });
    expect(() => requestWriter('anything')).toThrow(/--writer/);
  });

  it('only passes earlier original requests on the same fixture back to the approved writer', () => {
    const task = { id: 'first', fixture: 'journal-v1', mode: 'fast', situation: 'simple-edit', text: 'One request here.' };
    const file = { writer: { host: 'fireworks', model: KIMI_FIREWORKS }, tasks: [task] };
    expect(previousRequests(file, 'journal-v1').map((t) => t.text)).toEqual([task.text]);
    expect(previousRequests({ ...file, writer: requestWriter('fast') }, 'journal-v1').map((t) => t.text)).toEqual([task.text]);
    expect(() => previousRequests(file, 'studio-v1')).toThrow(/same fixture/);
    expect(() => previousRequests({ ...file, writer: null }, 'journal-v1')).toThrow(/Kimi/);
    expect(() => previousRequests({ ...file, tasks: [{ ...task, note: 'retry' }] }, 'journal-v1')).toThrow(/notes/);
  });

  it('shows the writer whole earlier tasks to vary the work and refuses duplicates before counting the new requests', () => {
    const previous = ['One request here.', 'Two requests here.'];
    const prompt = writerPrompt('simple-edit', 'journal-v1', 1, previous);
    expect(prompt).toContain(JSON.stringify(previous));
    expect(prompt).toContain('different changes');
    expect(readWriterReply('{"requests":["ONE  request here.", "Three requests.", "three requests."]}', 2, previous)).toEqual([
      'Three requests.'
    ]);
    expect(readWriterReply('{"requests":[" One request here. "]}', 1, previous)).toMatchObject({ error: expect.any(String) });
    const bounded = writerPrompt('simple-edit', 'journal-v1', 1, Array(50).fill('z'.repeat(4000)));
    expect(bounded.length).toBeLessThan(prompt.length + 13_000);
    expect(bounded).toContain('z'.repeat(4000));
  });

  it('never takes an author request from a private writer draft, even when its JSON is complete', () => {
    const draft = '<think>{"requests":["private draft"]}';
    for (const only of [draft, draft + '</think>', draft.toUpperCase() + '</THINK>'])
      expect(readWriterReply(only, 1)).toHaveProperty('error');
    const visible = '{"requests":["A visible result."]}';
    expect(readWriterReply(draft + '</think>' + visible, 1)).toEqual(readWriterReply(visible, 1));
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
      retryQueue([t], runs, [{ runId: 'r1', conversationId: 'c1', request: 'Make the hero warmer.', hint: 'Keep the heading.' }]).tasks
    ).toEqual([{ ...t, mode: 'fast', note: 'Keep the heading.' }]);
  });
});

describe('a collection (scripts/learning-batch.ts --append)', () => {
  it('is a folder whose collection.json the runner wrote, naming its one target', () => {
    const manifest = { kind: 'teacher-collection', v: 1, target: 'siteorigin', created: '2026-12-15T00:00:00.000Z' };
    expect(readCollectionManifest(manifest)).toEqual(manifest);
    expect(readCollectionManifest({ ...manifest, stopTotalUsd: 180 })).toEqual({ ...manifest, stopTotalUsd: 180 });
    for (const stopTotalUsd of [-1, 0, '50', Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(readCollectionManifest({ ...manifest, stopTotalUsd })).toEqual({ error: expect.any(String) });
    }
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
    const later = { ...earlier[0], attempt: 2, runId: 'r3', conversationId: 'c3' };
    expect(unjudgedNote(goal('Keep the heading.'), [...earlier, later], verdicts)).toBe('hero');
    expect(unjudgedNote(goal('Keep the heading.'), [...earlier, { ...later, status: 'error' }], verdicts)).toBeNull();
    // Written by the operator, or the judge's hint on another goal: refused.
    expect(unjudgedNote(goal('Make it orange.'), earlier, verdicts)).toBe('hero');
    expect(unjudgedNote(goal('Use the brand colour.'), earlier, verdicts)).toBe('hero');
    // In a new collection there is no verdict to have given it.
    expect(unjudgedNote(goal('Keep the heading.'), [], [])).toBe('hero');
  });
});
