/** consult_frontier (frontier-consult.ts): offered only to a teacher run recorded with frontier access, answered by the open model standing in. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatContext } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import { exportTeacher } from '@agent/learning-export';
import { failureKind } from '@agent/learning-judge';
import type { ChatRecord } from '@agent/learning';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import {
  CONSULT_FILES_CHARS,
  CONSULT_GUIDANCE,
  CONSULT_SYSTEM,
  MAX_CONSULTS,
  askConsultant,
  consultItems,
  consultReach,
  frontierLevelOf,
  runConsultFrontier,
  type ConsultToolHost,
  type FrontierLevel
} from '@agent/frontier-consult';
import { KIMI_FIREWORKS, KIMI_TOGETHER, readConsultEndpoint, teacherServerKey } from '@shared/teacher-endpoints';
import { localKeyProblem } from '@shared/local';
import { ProjectSession } from '../../src/main/project/session';
import { stateToDocs } from '../../src/main/project/documents';
import { LearningRecorder, readLearningConfig } from '../../src/main/learning';

type Turn = () => ModelEvent[];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: ModelCapabilities
  ) {}
  capabilities() {
    return this.caps;
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn() : [{ type: 'done' as const, stopReason: 'end' as const, text: 'Done.', toolCalls: [] }]) yield ev;
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

const FRONTIER: ModelCapabilities = {
  toolCalling: 'native',
  streaming: true,
  strictSchemas: true,
  parallelToolCalls: true,
  contextWindowTokens: 200_000,
  maxOutputTokens: 32_000,
  contextWindowKnown: true,
  vision: true,
  prompt: 'full',
  toolSelection: 'all'
};

const dirs: string[] = [];
const scratch = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const APP = { name: 'SiteOrigin Studio', version: '0.1.0', commit: 'a1b2c3d4e5' };
const TEACHER_ID = { host: 'fireworks' as const, model: KIMI_FIREWORKS };
const TEACHER_RECIPIENT = { provider: 'local' as const, model: KIMI_FIREWORKS, localServer: teacherServerKey('fireworks') };
const STAND_IN = { host: 'together' as const, model: KIMI_TOGETHER, baseURL: 'https://api.together.xyz/v1', key: 'tg-consult-key-value' };

const lines = (dir: string): Array<ChatRecord & Record<string, any>> =>
  readdirSync(dir)
    .filter((n) => n.endsWith('.jsonl'))
    .sort()
    .flatMap((n) =>
      readFileSync(join(dir, n), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    );
const recording = (dir: string) => ({ file: 'run.jsonl', jsonl: readFileSync(join(dir, readdirSync(dir)[0]), 'utf8') });
const names = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);

/**
 * One teacher run of `text` for the hosted model, recorded into `dir`, with the stand-in answering consultations when
 * the launch records frontier access (`frontier`) and `answers` scripts it.
 */
async function teach(
  text: string,
  turns: Turn[],
  opts: { dir: string; frontier: FrontierLevel | null; answers?: Turn[]; consultOpens?: boolean }
) {
  const state: ProjectState = createStarterState('business', 'Test', false);
  const session = await ProjectSession.create(scratch('so-consult-project'), structuredClone(state));
  const adapter = new FakeAdapter(turns, FRONTIER);
  const consultant = new FakeAdapter(opts.answers ?? [], FRONTIER);
  const learning = new LearningRecorder({
    dir: opts.dir,
    labels: {},
    app: APP,
    warn: () => undefined,
    teacher: 'siteorigin',
    ...(opts.frontier ? { teacherConsultant: STAND_IN, teacherFrontierLevel: opts.frontier } : {})
  });
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, ...TEACHER_RECIPIENT, teacher: TEACHER_ID }),
    teacher: () => TEACHER_RECIPIENT,
    consultant: async () =>
      opts.consultOpens === false
        ? { error: 'The stand-in could not be reached.' }
        : { adapter: consultant, provider: 'local', model: KIMI_TOGETHER, standIn: { host: 'together', model: KIMI_TOGETHER } },
    projectFiles: stateToDocs,
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    learning: () => learning
  });
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const r = await orch.send(text, ctx);
  expect(r.ok).toBe(true);
  while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
  await learning.flush();
  return { requests: adapter.requests, consulted: consultant.requests, outcome: orch.conversation!.messages.at(-1)!.result };
}

const REQUEST = 'Plan a new services section for the home page and add it.';
const QUESTION = 'The author wants a services section on the home page. Which layout suits three services best?';

describe('consult_frontier in a teacher run (frontier-consult.ts)', () => {
  it('is offered with frontier access, sends the question and the files it names to the stand-in, and records both', async () => {
    const dir = join(scratch('so-consult-on'), 'learning');
    const { requests, consulted, outcome } = await teach(
      REQUEST,
      [() => call('c1', 'consult_frontier', { question: QUESTION, files: ['siteorigin/site.json'] }), () => finish('Planned it.')],
      { dir, frontier: 'high', answers: [() => finish('Use three cards in a row, stacked on phones.')] }
    );
    expect(outcome?.status).not.toBe('failed');
    expect(names(requests[0])).toContain('consult_frontier');
    expect(requests[0].system).toContain(CONSULT_GUIDANCE.high);
    expect(requests[0].system).not.toContain(CONSULT_GUIDANCE.low);
    // The stand-in sees the question and the file, whole, and nothing else: no tools, no conversation.
    expect(consulted).toHaveLength(1);
    expect(consulted[0]).toMatchObject({ model: KIMI_TOGETHER, system: CONSULT_SYSTEM, tools: [] });
    expect(consulted[0].items).toHaveLength(1);
    const asked = (consulted[0].items[0] as { text: string }).text;
    expect(asked.startsWith(QUESTION)).toBe(true);
    expect(asked).toContain('<file path="siteorigin/site.json">');
    expect(asked).toContain(
      stateToDocs(createStarterState('business', 'Test', false))
        .get('siteorigin/site.json')!
        .slice(0, 200)
    );
    // The teacher's next turn reads the answer as the call's result.
    const result = requests[1].items.find((i) => i.kind === 'tool_result' && i.callId === 'c1') as { content: string } | undefined;
    expect(result?.content).toContain('Use three cards in a row');

    const records = lines(dir);
    expect(records[0]).toMatchObject({
      type: 'header',
      frontierAccess: true,
      frontierLevel: 'high',
      frontierStandIn: { host: 'together', model: KIMI_TOGETHER }
    });
    const turns = records.filter((r) => r.type === 'request' && r.call === 'turn');
    expect(turns.map((r) => [r.teacher.frontierAccess, r.teacher.frontierLevel])).toEqual([
      [true, 'high'],
      [true, 'high']
    ]);
    expect(turns[0].student.tools.map((t: { name: string }) => t.name)).toContain('consult_frontier');
    const child = records.find((r) => r.type === 'request' && r.call === 'frontier_consult')!;
    expect(child).toMatchObject({
      provider: 'local',
      model: KIMI_TOGETHER,
      standIn: { host: 'together', model: KIMI_TOGETHER },
      parentRequestIndex: turns[0].requestIndex,
      toolCallId: 'c1'
    });
    expect(child.teacher).toBeUndefined();
    // The stand-in's key is in no record.
    expect(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')).not.toContain(STAND_IN.key);

    // The export trains the run with its access, the consultation a tool result and never a turn.
    const { examples, trajectories, routerExamples, report } = exportTeacher([recording(dir)]);
    expect(report.totals).toMatchObject({ teacherRequests: 2, exported: 2, rejected: 0 });
    expect(examples.map((e) => e.meta.frontierAccess)).toEqual([true, true]);
    expect(trajectories).toHaveLength(1);
    expect(trajectories[0].meta).toMatchObject({
      frontierAccess: true,
      frontierLevel: 'high',
      frontierStandIn: { host: 'together', model: KIMI_TOGETHER }
    });
    expect(JSON.stringify(trajectories[0].messages)).not.toContain('<file path=');
    expect(routerExamples[0]?.meta.frontierAccess).toBe(true);
  });

  it('is not offered, nor named, without frontier access, and the recording says so', async () => {
    const dir = join(scratch('so-consult-off'), 'learning');
    const { requests, consulted } = await teach(REQUEST, [() => finish('Planned it.')], { dir, frontier: null });
    expect(names(requests[0])).not.toContain('consult_frontier');
    expect(requests[0].system).not.toContain('consult_frontier');
    expect(consulted).toHaveLength(0);
    const records = lines(dir);
    expect(records[0]).toMatchObject({ type: 'header', frontierAccess: false, frontierLevel: null });
    expect(records[0].frontierStandIn).toBeUndefined();
    expect(records.find((r) => r.type === 'request')!.teacher.frontierAccess).toBe(false);
    const { trajectories } = exportTeacher([recording(dir)]);
    expect(trajectories[0]?.meta).toMatchObject({ frontierAccess: false, frontierLevel: null, frontierStandIn: null });
  });

  it('rejects a run whose consultation was answered by anything but an open model standing in', async () => {
    const dir = join(scratch('so-consult-forged'), 'learning');
    await teach(REQUEST, [() => call('c1', 'consult_frontier', { question: QUESTION }), () => finish('Planned it.')], {
      dir,
      frontier: 'high',
      answers: [() => finish('Three cards.')]
    });
    const kept = exportTeacher([recording(dir)]);
    expect(kept.report.totals.rejected).toBe(0);
    const swap = (from: string, to: string) => {
      const r = recording(dir);
      return { ...r, jsonl: (r.jsonl as string).replace(from, to) };
    };
    for (const forged of [
      swap(`"standIn":{"host":"together","model":"${KIMI_TOGETHER}"}`, '"standIn":{"host":"openai","model":"gpt-6.3-astra"}'),
      swap(`"call":"frontier_consult","provider":"local"`, `"call":"frontier_consult","provider":"openai"`)
    ]) {
      const refused = exportTeacher([forged]);
      expect(refused.examples).toHaveLength(0);
      expect(refused.trajectories).toHaveLength(0);
      expect(refused.report.findings.some((f) => f.code === 'unapproved_teacher')).toBe(true);
    }
  });

  it('tells a low-budget run its few occasions, and lets it ask once', async () => {
    const dir = join(scratch('so-consult-low'), 'learning');
    const { requests, consulted } = await teach(
      REQUEST,
      [
        () => call('c1', 'consult_frontier', { question: QUESTION }),
        () => call('c2', 'consult_frontier', { question: `${QUESTION} Again.` }),
        () => finish('Planned it.')
      ],
      { dir, frontier: 'low', answers: [() => finish('Three cards.'), () => finish('Never asked.')] }
    );
    expect(requests[0].system).toContain(CONSULT_GUIDANCE.low);
    expect(requests[0].system).not.toContain(CONSULT_GUIDANCE.high);
    expect(consulted).toHaveLength(MAX_CONSULTS.low);
    const second = requests[2].items.find((i) => i.kind === 'tool_result' && i.callId === 'c2') as { content: string } | undefined;
    expect(second?.content).toContain('1 question already');
    const records = lines(dir);
    expect(records[0]).toMatchObject({ frontierAccess: true, frontierLevel: 'low' });
    const { trajectories, examples } = exportTeacher([recording(dir)]);
    expect(trajectories[0].meta).toMatchObject({ frontierAccess: true, frontierLevel: 'low' });
    expect(new Set(examples.map((e) => e.meta.frontierLevel))).toEqual(new Set(['low']));
  });

  it('names the turn that asked as the parent of each question, however many one reply asks', async () => {
    const dir = join(scratch('so-consult-two'), 'learning');
    const both: ModelEvent[] = [
      {
        type: 'done',
        stopReason: 'tool_use',
        text: '',
        toolCalls: [
          { id: 'c1', name: 'consult_frontier', arguments: JSON.stringify({ question: `${QUESTION} (layout)` }) },
          { id: 'c2', name: 'consult_frontier', arguments: JSON.stringify({ question: `${QUESTION} (wording)` }) }
        ]
      }
    ];
    const { consulted } = await teach(REQUEST, [() => both, () => finish('Planned it.')], {
      dir,
      frontier: 'high',
      answers: [() => finish('Three cards.'), () => finish('Short headings.')]
    });
    expect(consulted).toHaveLength(2);
    const records = lines(dir);
    const turn = records.find((r) => r.type === 'request' && r.call === 'turn')!;
    const children = records.filter((r) => r.type === 'request' && r.call === 'frontier_consult');
    expect(children.map((r) => [r.toolCallId, r.parentRequestIndex])).toEqual([
      ['c1', turn.requestIndex],
      ['c2', turn.requestIndex]
    ]);
    expect(new Set(records.filter((r) => r.type === 'request').map((r) => r.requestIndex)).size).toBe(4);
    expect(exportTeacher([recording(dir)]).report.totals).toMatchObject({ rejectedRuns: 0, trajectories: 1 });
  });

  it('rejects a run whose answer has no record of where it came from, or whose flag says other than its tools', async () => {
    const dir = join(scratch('so-consult-provenance'), 'learning');
    await teach(REQUEST, [() => call('c1', 'consult_frontier', { question: QUESTION }), () => finish('Planned it.')], {
      dir,
      frontier: 'high',
      answers: [() => finish('Three cards.')]
    });
    const jsonl = recording(dir).jsonl as string;
    const rejected = (text: string, code: string) => {
      const r = exportTeacher([{ file: 'run.jsonl', jsonl: text }]);
      expect(r.trajectories, code).toHaveLength(0);
      expect(r.report.findings.map((f) => f.code)).toContain(code);
    };
    // The consultation's own records lost: the answer the next turn read comes from nowhere the export can name.
    const withoutConsult = jsonl
      .split('\n')
      .filter((l) => !l.includes('"call":"frontier_consult"'))
      .join('\n');
    rejected(withoutConsult, 'unapproved_teacher');
    // A consultation that names another call than the one that asked.
    rejected(jsonl.replace('"toolCallId":"c1"', '"toolCallId":"c9"'), 'unapproved_teacher');
    // A request that offered consult_frontier, flagged as having no access.
    rejected(jsonl.replaceAll('"frontierAccess":true', '"frontierAccess":false'), 'unsupported_teacher_record');
    // A level other than the one the student's system message told it.
    rejected(jsonl.replaceAll('"frontierLevel":"high"', '"frontierLevel":"low"'), 'unsupported_teacher_record');

    // The reverse: a run without access flagged as having it.
    const off = join(scratch('so-consult-flag'), 'learning');
    await teach(REQUEST, [() => finish('Planned it.')], { dir: off, frontier: null });
    rejected((recording(off).jsonl as string).replaceAll('"frontierAccess":false', '"frontierAccess":true'), 'unsupported_teacher_record');
  });

  it('never asks the stand-in for a run without access, though the teacher calls the tool anyway', async () => {
    const dir = join(scratch('so-consult-unoffered'), 'learning');
    const { requests, consulted } = await teach(
      REQUEST,
      [() => call('c1', 'consult_frontier', { question: QUESTION }), () => finish('Planned it.')],
      { dir, frontier: null, answers: [() => finish('Three cards.')] }
    );
    expect(consulted).toHaveLength(0);
    const result = requests[1].items.find((i) => i.kind === 'tool_result' && i.callId === 'c1') as { content: string } | undefined;
    expect(result?.content).not.toContain('Three cards');
    expect(lines(dir).some((r) => r.call === 'frontier_consult')).toBe(false);
  });

  it(`asks at most ${MAX_CONSULTS.high} questions a request, and carries on when the stand-in cannot be reached`, async () => {
    const dir = join(scratch('so-consult-limit'), 'learning');
    const asks = Array.from(
      { length: MAX_CONSULTS.high + 1 },
      (_, i) => () => call(`c${i}`, 'consult_frontier', { question: `${QUESTION} (${i})` })
    );
    const { requests, consulted } = await teach(REQUEST, [...asks, () => finish('Planned it.')], {
      dir,
      frontier: 'high',
      answers: Array.from({ length: MAX_CONSULTS.high }, () => () => finish('Three cards.'))
    });
    expect(consulted).toHaveLength(MAX_CONSULTS.high);
    const last = requests[MAX_CONSULTS.high + 1].items.find((i) => i.kind === 'tool_result' && i.callId === `c${MAX_CONSULTS.high}`) as
      { content: string } | undefined;
    expect(last?.content).toContain('the most its budget allows');
    // Asking past the budget is the run's own doing: the judge doesn't read it as a model that could not answer.
    expect(last?.content).toContain('Your frontier budget is spent');
    expect(last?.content).not.toContain('could not answer');
    expect(failureKind(last?.content ?? '')).not.toBe('environment');

    const gone = join(scratch('so-consult-gone'), 'learning');
    const r = await teach(REQUEST, [() => call('c1', 'consult_frontier', { question: QUESTION }), () => finish('Planned it alone.')], {
      dir: gone,
      frontier: 'high',
      consultOpens: false
    });
    const failed = r.requests[1].items.find((i) => i.kind === 'tool_result' && i.callId === 'c1') as { content: string } | undefined;
    expect(failed?.content).toContain('could not answer');
    expect(failed?.content).toContain('Carry on with your own judgment');

    // A question never sent costs nothing: a low budget's one question is still there after a model that didn't open.
    const unsent = join(scratch('so-consult-unsent'), 'learning');
    const again = await teach(
      REQUEST,
      [
        () => call('c1', 'consult_frontier', { question: QUESTION }),
        () => call('c2', 'consult_frontier', { question: QUESTION }),
        () => finish('Planned it alone.')
      ],
      { dir: unsent, frontier: 'low', consultOpens: false }
    );
    const second = again.requests[2].items.find((i) => i.kind === 'tool_result' && i.callId === 'c2') as { content: string } | undefined;
    expect(second?.content).toContain('could not answer');
    expect(second?.content).not.toContain('budget is spent');
  });
});

describe('the budget a system message names', () => {
  it('is the one level whose guidance it carries, and none when it carries both or neither', () => {
    expect(frontierLevelOf(`You edit sites.\n${CONSULT_GUIDANCE.high}`)).toBe('high');
    expect(frontierLevelOf(`You edit sites.\n${CONSULT_GUIDANCE.low}`)).toBe('low');
    expect(frontierLevelOf('You edit sites.')).toBeNull();
    expect(frontierLevelOf(`${CONSULT_GUIDANCE.low}\n${CONSULT_GUIDANCE.high}`)).toBeNull();
    expect(CONSULT_GUIDANCE.high).toContain('up to three questions');
    expect(MAX_CONSULTS.high).toBe(3);
  });
});

describe('the consult_frontier tool', () => {
  const host = (over: Partial<ConsultToolHost> = {}): ConsultToolHost & { sent: unknown[] } => {
    const sent: unknown[] = [];
    return {
      sent,
      consultFiles: (paths) =>
        paths.every((p) => p === 'siteorigin/site.json')
          ? { files: paths.map((path) => ({ path, text: '{"title":"Test"}' })) }
          : { missing: paths.filter((p) => p !== 'siteorigin/site.json') },
      consultFrontier: async (question, files) => {
        sent.push({ question, files });
        return { ok: true, answer: 'Three cards.' };
      },
      ...over
    };
  };

  it('sends the question with the files it names, and returns the answer', async () => {
    const h = host();
    expect(
      await runConsultFrontier({ question: 'Which layout?', files: ['siteorigin/site.json', 'siteorigin/site.json'] }, h, 'c')
    ).toEqual({
      ok: true,
      content: { answer: 'Three cards.' }
    });
    expect(h.sent).toEqual([{ question: 'Which layout?', files: [{ path: 'siteorigin/site.json', text: '{"title":"Test"}' }] }]);
  });

  it('refuses a file the project does not have, or more than a question may send, and sends nothing', async () => {
    const h = host();
    const missing = await runConsultFrontier({ question: 'Which layout?', files: ['siteorigin/pages/nope.json'] }, h, 'c');
    expect(missing).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', details: { missing: ['siteorigin/pages/nope.json'] } } }
    });
    const big = host({ consultFiles: (paths) => ({ files: paths.map((path) => ({ path, text: 'x'.repeat(CONSULT_FILES_CHARS) })) }) });
    const tooMuch = await runConsultFrontier(
      { question: 'Which layout?', files: ['siteorigin/pages/a.json', 'siteorigin/pages/b.json'] },
      big,
      'c'
    );
    expect(tooMuch).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    expect(h.sent).toEqual([]);
    expect(big.sent).toEqual([]);
  });

  it('is refused where the run has no frontier access, and says to carry on alone when used up', async () => {
    expect(await runConsultFrontier({ question: 'Which layout?' }, {}, 'c')).toMatchObject({
      ok: false,
      content: { error: { code: 'SCOPE_MISMATCH', recoverable: false } }
    });
    const spent = host({ consultFrontier: async () => ({ ok: false, reason: 'limit', message: 'No more.' }) });
    expect(await runConsultFrontier({ question: 'Which layout?' }, spent, 'c')).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED', recoverable: false } }
    });
  });

  it('sends only what the run could read: no notes or settings, code in Developer mode alone, and a limited run’s own post', async () => {
    const open = host({ consultFiles: (paths) => ({ files: paths.map((path) => ({ path, text: 'x' })) }) });
    expect(consultReach('siteorigin/pages/p_home.json', open)).toBeNull();
    expect(consultReach('siteorigin/components/c_card/component.json', open)).toBeNull();
    expect(consultReach('siteorigin/notes.json', open)).toMatch(/not a file a question can send/);
    expect(consultReach('src/lib/components/Card.svelte', open)).toMatch(/Developer mode/);
    expect(consultReach('src/lib/components/Card.svelte', { ...open, developerMode: () => true })).toBeNull();
    const limited = { ...open, entryLimit: () => ({ collectionId: 'posts', entryId: 'e_one', label: 'the post “One”' }) };
    expect(consultReach('siteorigin/collections/posts/entries/e_one.json', limited)).toBeNull();
    expect(consultReach('siteorigin/collections/posts/entries/e_two.json', limited)).toMatch(/the post “One” alone/);
    const refused = await runConsultFrontier(
      { question: 'Which layout?', files: ['siteorigin/pages/p_home.json', 'src/lib/X.svelte'] },
      open,
      'c'
    );
    expect(refused).toMatchObject({ ok: false, content: { error: { code: 'SCOPE_MISMATCH' } } });
    expect(open.sent).toEqual([]);
  });

  it('puts each file after the question, whole, tagged with its path', () => {
    expect(consultItems('Which?', [{ path: 'siteorigin/site.json', text: '{}' }])).toEqual([
      { kind: 'user', text: 'Which?\n\n<file path="siteorigin/site.json">\n{}\n</file>' }
    ]);
    expect(consultItems('Which?')).toEqual([{ kind: 'user', text: 'Which?' }]);
  });

  it('takes only a finished answer with no tool calls', async () => {
    const signal = new AbortController().signal;
    const ok = await askConsultant(new FakeAdapter([() => finish(' Three cards. ')], FRONTIER), 'm', 'Which?', [], signal);
    expect(ok).toEqual({ ok: true, answer: 'Three cards.' });
    const cut = new FakeAdapter([() => [{ type: 'done', stopReason: 'max_tokens', text: 'Three', toolCalls: [] }]], FRONTIER);
    expect(await askConsultant(cut, 'm', 'Which?', [], signal)).toMatchObject({ ok: false, reason: 'failed' });
    const tools = new FakeAdapter([() => call('x', 'read_page', {})], FRONTIER);
    expect(await askConsultant(tools, 'm', 'Which?', [], signal)).toMatchObject({ ok: false, reason: 'failed' });
  });
});

describe('frontier access at launch', () => {
  const env = {
    SITEORIGIN_LEARNING: '1',
    SITEORIGIN_LEARNING_DIR: '/data/teacher',
    FIREWORKS_API_KEY: 'fw-test-key',
    SITEORIGIN_TEACHER_FRONTIER: 'high'
  };

  it('has Kimi K3.1 Pro on Fireworks stand in for the frontier model, on its host key alone', () => {
    expect(readConsultEndpoint({ FIREWORKS_API_KEY: 'fw-test-key' }, localKeyProblem)).toEqual({
      host: 'fireworks',
      model: KIMI_FIREWORKS,
      baseURL: 'https://api.fireworks.ai/inference/v1',
      key: 'fw-test-key'
    });
    expect(readConsultEndpoint({ SITEORIGIN_TEACHER_API_KEY: 'fw-test-key' }, localKeyProblem)).toHaveProperty(
      'refused',
      expect.stringContaining('FIREWORKS_API_KEY')
    );
  });

  it('records the hosted model with it, and refuses it for a model on this computer or without the stand-in’s key', () => {
    const on = readLearningConfig(env, '/data/learning', { argv: ['--learning-teacher=siteorigin'] }) as { consultant?: unknown };
    expect(on.consultant).toMatchObject({ host: 'fireworks', model: KIMI_FIREWORKS });
    expect(readLearningConfig(env, '/data/learning', { argv: ['--learning-teacher=local-2b'] })).toHaveProperty(
      'refused',
      expect.stringContaining('never has it')
    );
    const fast = {
      ...env,
      FIREWORKS_API_KEY: '',
      DEEPSEEK_API_KEY: 'ds-test-key',
      SITEORIGIN_TEACHER_BASE_URL: 'https://api.deepseek.com/v1',
      SITEORIGIN_TEACHER_MODE: 'fast'
    };
    expect(readLearningConfig(fast, '/data/learning', { argv: ['--learning-teacher=siteorigin'] })).toHaveProperty(
      'refused',
      expect.stringContaining('stands in for the frontier model')
    );
    const off = readLearningConfig({ ...env, SITEORIGIN_TEACHER_FRONTIER: '' }, '/data/learning', {
      argv: ['--learning-teacher=siteorigin']
    });
    expect(off).not.toHaveProperty('consultant');
    // The budget is named: low or high, and nothing else turns it on.
    const low = readLearningConfig({ ...env, SITEORIGIN_TEACHER_FRONTIER: 'low' }, '/data/learning', {
      argv: ['--learning-teacher=siteorigin']
    });
    expect(low).toMatchObject({ frontierLevel: 'low', consultant: { host: 'fireworks' } });
    expect(on).toMatchObject({ frontierLevel: 'high' });
    for (const value of ['1', 'true', 'medium'])
      expect(
        readLearningConfig({ ...env, SITEORIGIN_TEACHER_FRONTIER: value }, '/data/learning', { argv: ['--learning-teacher=siteorigin'] }),
        value
      ).toHaveProperty('refused', expect.stringContaining('low or high'));
  });
});
