/**
 * The assistant's requests are kept in a run registry (#5167): each by its own run ID and the conversation it was filed
 * in, with its own streamed text, its own end and the project it was admitted in, so Stop, an answer and a steer reach
 * only the request they name, and a close ends every one. A question to a hosted model goes beside an edit (#5169).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent, ChatContext, ChatMessage, Conversation } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type OrchestratorDeps, type RunHost, type RunSession } from '@agent/orchestrator';
import type { AgentModelAdapter, ModelEvent } from '@agent/types';
import type { InstanceNode, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';

/** A point a fake reply waits at until the test opens it; Stop opens it too. */
class Gate {
  reached = false;
  private open!: () => void;
  readonly passed = new Promise<void>((r) => (this.open = r));
  release() {
    this.open();
  }
}

type Step = ModelEvent | Gate;

/** Replays scripted turns, one per model call, each step an event or a gate to wait at. */
class ScriptAdapter implements AgentModelAdapter {
  constructor(private turns: Step[][]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    } as ReturnType<AgentModelAdapter['capabilities']>;
  }
  async *streamTurn(_req: unknown, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const turn = this.turns.shift() ?? done('Done.');
    for (const step of turn) {
      if (step instanceof Gate) {
        step.reached = true;
        await Promise.race([step.passed, new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }))]);
      } else if (!signal.aborted) yield step;
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
    }
  }
}

const text = (delta: string): ModelEvent => ({ type: 'text', delta });
const done = (whole: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text: whole, toolCalls: [] }];
const call = (id: string, name: string, args: unknown): ModelEvent[] => [
  { type: 'done', stopReason: 'tool_use', text: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }
];
const asks = (question: string) => call('q1', 'request_clarification', { question, choices: ['Warm', 'Brisk'] });

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 600; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const hero = (s: ProjectState) => {
  const home = s.pages[s.site.homePageId];
  return Object.values(home.nodes).find((n): n is InstanceNode => n.kind === 'instance' && typeof n.props.heading === 'string')!;
};

/** A project and an orchestrator for it, each request answered by the next of `adapters`. */
async function setup(adapters: ScriptAdapter[], opts: { deps?: Partial<OrchestratorDeps> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-run-registry-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Registry', false));
  sessions.push(session);
  const events: AiEvent[] = [];
  const busy: boolean[] = [];
  const deps: OrchestratorDeps = {
    session: () => session,
    adapter: async () => ({ adapter: adapters.shift()!, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(structuredClone(e)),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => busy.push(b),
    ...opts.deps
  };
  const orch = new Orchestrator(deps);
  const ctx = (mode?: 'ask'): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...(mode ? { mode } : {})
  });
  /** Send `said` in a new conversation, and give back its run and conversation. */
  const start = async (said: string, mode?: 'ask') => {
    const conv = (await orch.newConversation()).id;
    const sent = await orch.send(said, ctx(mode), conv);
    expect(sent).toMatchObject({ ok: true });
    return { runId: sent.runId!, conv };
  };
  const statuses = (runId: string) => events.filter((e) => e.runId === runId && e.kind === 'status').map((e) => e.status);
  const status = (runId: string) => statuses(runId).at(-1);
  /** The newest copy of run `runId`'s turn the editor was sent. */
  const turn = (runId: string) =>
    events.findLast((e) => e.runId === runId && e.kind === 'message' && e.message?.role === 'assistant')?.message as ChatMessage;
  const question = (runId: string) => turn(runId)?.questions?.at(-1);
  const file = (id: string) => join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`);
  const stored = (id: string) => JSON.parse(readFileSync(file(id), 'utf8')) as Conversation;
  return { session, orch, events, busy, ctx, start, statuses, status, turn, question, file, stored };
}

describe('how long a request has worked (#6942)', () => {
  it('counts its work, never its wait for the author’s answer, and says nothing while it waits', async () => {
    const real = Date.now.bind(Date);
    let later = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + later);
    try {
      const working = new Gate();
      const resumed = new Gate();
      const env = await setup([
        new ScriptAdapter([
          [working, ...asks('Which tone should the site take?')],
          [resumed, ...done('Kept warm.')]
        ])
      ]);
      const a = await env.start('Change the tone');
      const since = () => env.events.findLast((e) => e.runId === a.runId && e.kind === 'status')!.workingSince;
      const worked = async () => {
        const run = (await env.orch.readConversation(a.conv)).runs![0];
        expect(run.workingSince).toBe(since());
        return Date.now() - since()!;
      };
      await until(() => working.reached, 'the model to work');
      later += 40_000;
      expect(await worked()).toBeGreaterThanOrEqual(40_000);

      working.release();
      await until(() => env.status(a.runId) === 'awaiting-input', 'the request to ask');
      expect(since()).toBeUndefined();
      expect((await env.orch.readConversation(a.conv)).runs![0]).not.toHaveProperty('workingSince');
      later += 300_000;

      expect(env.orch.answer(a.runId, env.question(a.runId)!.id!, 'Warm')).toBe(true);
      await until(() => resumed.reached, 'the model to work again');
      later += 20_000;
      const total = await worked();
      expect(total).toBeGreaterThanOrEqual(60_000);
      expect(total).toBeLessThan(120_000);
      resumed.release();
      await until(() => !env.orch.busy, 'the request to end');
      // Once it has ended nothing is counted, and a request stopped from its question never counts again.
      expect(since()).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });
});

describe('the run registry (#5167)', () => {
  it('keeps each request by its run and conversation, and lets each end alone', async () => {
    const streaming = new Gate();
    const env = await setup([
      new ScriptAdapter([asks('Which tone should the site take?'), [text('Kept warm.'), ...done('Kept warm.')]]),
      new ScriptAdapter([[text('The page has'), streaming, text(' a hero.'), ...done('The page has a hero.')]])
    ]);
    const a = await env.start('Change the tone');
    await until(() => env.status(a.runId) === 'awaiting-input', 'the first request to ask');
    const b = await env.start('What is on this page?', 'ask');
    await until(() => streaming.reached, 'the second request to stream');

    // Both are tracked, each in its own conversation; the one that may change the site holds the project.
    expect(env.orch.busy).toBe(true);
    expect(env.orch.editRunId).toBe(a.runId);
    expect(env.orch.runId).toBe(a.runId);
    const read = await env.orch.readConversation(b.conv);
    expect(read.runs).toEqual([
      expect.objectContaining({ runId: a.runId, conversationId: a.conv, mode: 'edit', status: 'awaiting-input' }),
      expect.objectContaining({ runId: b.runId, conversationId: b.conv, mode: 'ask', status: 'running' })
    ]);
    // Neither thread has a file yet: both are listed as they are in memory.
    expect((await env.orch.loadConversations()).list.map((c) => c.id)).toEqual(expect.arrayContaining([a.conv, b.conv]));
    // Every event of each names its own conversation.
    for (const r of [a, b])
      expect(new Set(env.events.filter((e) => e.runId === r.runId).map((e) => e.conversationId))).toEqual(new Set([r.conv]));

    // A message sent into one reaches that one only, and an answer only the question it names.
    expect(env.orch.steer(a.runId, 'Keep it short')).toEqual({ ok: false, message: 'Answer the AI’s question first.' });
    expect(env.orch.steer(b.runId, 'And the footer?')).toEqual({ ok: true });
    expect(env.turn(b.runId).steers?.map((s) => s.text)).toEqual(['And the footer?']);
    expect(env.turn(a.runId).steers).toBeUndefined();
    const q = env.question(a.runId)!;
    expect(env.orch.answer(b.runId, q.id!, 'Warm')).toBe(false);
    expect(env.orch.answer(a.runId, 'q_other', 'Warm')).toBe(false);
    expect(env.orch.answer(a.runId, q.id!, 'Warm')).toBe(true);

    // The first ends; the second goes on, still tracked, and still streams into its own turn.
    await until(() => env.orch.editRunId === null, 'the first request to end');
    expect(env.turn(a.runId).result?.status).toBe('no-changes');
    expect(env.orch.busy).toBe(true);
    expect(env.orch.runId).toBe(b.runId);
    expect((await env.orch.readConversation(a.conv)).runs).toEqual([expect.objectContaining({ runId: b.runId })]);
    expect(env.busy.at(-1)).toBe(true);
    streaming.release();
    await until(() => !env.orch.busy, 'the second request to end');
    expect(env.turn(b.runId).result).toBeTruthy();
    expect(env.busy.at(-1)).toBe(false);
    expect((await env.orch.readConversation(b.conv)).runs).toEqual([]);
  });

  it('streams each request’s text as pieces of its own, however their pieces interleave', async () => {
    const a1 = new Gate();
    const a2 = new Gate();
    const b1 = new Gate();
    const env = await setup([
      new ScriptAdapter([[text('Hel'), a1, text('lo'), a2, ...done('Hello')]]),
      new ScriptAdapter([[text('Worl'), b1, text('d'), ...done('World')]])
    ]);
    const a = await env.start('Say hello', 'ask');
    await until(() => a1.reached, 'the first request to stream');
    const b = await env.start('Say world', 'ask');
    await until(() => b1.reached, 'the second request to stream');
    a1.release();
    await until(() => a2.reached, 'the first request’s second piece');
    b1.release();
    await until(() => !!env.turn(b.runId)?.result, 'the second request to end');
    a2.release();
    await until(() => !env.orch.busy, 'the first request to end');

    const pieces = (runId: string) =>
      env.events
        .filter((e) => e.runId === runId && e.kind === 'text')
        .map(({ text, at }) => ({ text, ...(at === undefined ? {} : { at }) }));
    // Each piece follows its own run's text, whatever the other run sent in between.
    expect(pieces(a.runId).slice(0, 2)).toEqual([{ text: 'Hel' }, { text: 'lo', at: 3 }]);
    expect(pieces(b.runId).slice(0, 2)).toEqual([{ text: 'Worl' }, { text: 'd', at: 4 }]);
    expect(env.turn(a.runId).text).toBe('Hello');
    expect(env.turn(b.runId).text).toBe('World');
  });

  it('stops only the request it names, its question answered as stopped', async () => {
    const streaming = new Gate();
    const env = await setup([
      new ScriptAdapter([[text('The page has'), streaming, text(' a hero.'), ...done('The page has a hero.')]]),
      new ScriptAdapter([asks('Which section should I explain?')])
    ]);
    // An edit holds the app; a question beside it waits for an answer.
    const a = await env.start('Tidy the hero');
    await until(() => streaming.reached, 'the edit to stream');
    const b = await env.start('What is on this page?', 'ask');
    await until(() => env.status(b.runId) === 'awaiting-input', 'the question to ask');
    expect(env.orch.runId).toBe(a.runId);
    const q = env.question(b.runId)!;

    expect(await env.orch.stopRun('run_unknown')).toEqual({ stopped: false });
    expect(await env.orch.stopRun(b.runId)).toEqual({ stopped: true, status: 'cancelled' });
    // Its question is gone with it; the edit never heard the Stop, and still holds the project.
    expect(env.orch.answer(b.runId, q.id!, 'Hero')).toBe(false);
    expect(env.statuses(b.runId)).toEqual(['preparing', 'running', 'awaiting-input', 'stopping', 'cancelled']);
    expect(env.statuses(a.runId)).not.toContain('stopping');
    expect(env.orch.editRunId).toBe(a.runId);
    expect((await env.orch.readConversation(b.conv)).runs).toEqual([expect.objectContaining({ runId: a.runId, status: 'running' })]);
    expect(await env.orch.stopRun(b.runId)).toEqual({ stopped: false });

    streaming.release();
    await until(() => !env.orch.busy, 'the edit to end');
    expect(env.turn(a.runId)).toMatchObject({ text: 'The page has a hero.', result: { status: 'no-changes' } });
    expect(env.status(a.runId)).toBe('no-changes');
  });

  it('answers the question of a request beside the one holding the app, which goes on unheard', async () => {
    const streaming = new Gate();
    const env = await setup([
      new ScriptAdapter([[text('The page has'), streaming, text(' a hero.'), ...done('The page has a hero.')]]),
      new ScriptAdapter([asks('Which section should I explain?'), [text('The hero.'), ...done('The hero.')]])
    ]);
    const a = await env.start('Tidy the hero');
    await until(() => streaming.reached, 'the edit to stream');
    const b = await env.start('What is on this page?', 'ask');
    await until(() => env.status(b.runId) === 'awaiting-input', 'the question to ask');
    const q = env.question(b.runId)!;
    // The edit holds the app, but the answer is the question's alone.
    expect(env.orch.runId).toBe(a.runId);
    expect(env.orch.answer(a.runId, q.id!, 'Hero')).toBe(false);
    expect(env.orch.answer(b.runId, q.id!, 'Hero')).toBe(true);
    await until(() => !!env.turn(b.runId)?.result, 'the question to end');
    expect(env.turn(b.runId).text).toContain('The hero.');
    expect(env.statuses(a.runId)).toEqual(['preparing', 'running']);
    expect(env.orch.editRunId).toBe(a.runId);
    streaming.release();
    await until(() => !env.orch.busy, 'the edit to end');
    expect(env.status(a.runId)).toBe('no-changes');
  });

  it('reads a request still ending after its project closed as filed in no conversation, until it ends', async () => {
    const streaming = new Gate();
    const env = await setup([new ScriptAdapter([[text('The page has'), streaming, ...done('The page has')]])]);
    const a = await env.start('Tidy the hero');
    await until(() => streaming.reached, 'the request to stream');
    // The close gave up waiting for it: the next opening reads it as holding the app, in none of its threads.
    env.orch.reset();
    const next = (await env.orch.newConversation()).id;
    expect((await env.orch.readConversation(next)).runs).toEqual([
      { runId: a.runId, status: 'running', mode: 'edit', conversationId: '', workingSince: expect.any(Number) }
    ]);
    expect(env.orch.busy).toBe(true);
    streaming.release();
    await until(() => !env.orch.busy, 'the request to end');
    expect((await env.orch.readConversation(next)).runs).toEqual([]);
  });

  it('closes every request with the project, waiting for each to end and save its turn', async () => {
    const streaming = new Gate();
    const env = await setup([
      new ScriptAdapter([asks('Which tone should the site take?')]),
      new ScriptAdapter([[text('The page has'), streaming, ...done('The page has')]])
    ]);
    const a = await env.start('Change the tone');
    await until(() => env.status(a.runId) === 'awaiting-input', 'the first request to ask');
    const b = await env.start('What is on this page?', 'ask');
    await until(() => streaming.reached, 'the second request to stream');

    await env.orch.close();
    expect(env.orch.busy).toBe(false);
    expect(env.orch.conversation).toBeNull();
    for (const r of [a, b]) {
      expect(env.status(r.runId)).toBe('cancelled');
      // Saved before the close let the opening go.
      expect(existsSync(env.file(r.conv))).toBe(true);
      expect(env.stored(r.conv).messages.at(-1)).toMatchObject({ runId: r.runId, result: { status: 'cancelled' } });
    }
    expect(env.busy.at(-1)).toBe(false);
  });

  it('keeps a request on the project it was admitted in, whichever is open as it goes', async () => {
    let open: RunSession | null = null;
    const hosts: RunSession[] = [];
    const compiled: RunSession[] = [];
    const adapters: ScriptAdapter[] = [];
    const env = await setup(adapters, {
      deps: {
        session: () => open,
        // The host each request is bound to as it is admitted, and every check it makes there.
        host: (session) => {
          hosts.push(session);
          return {
            session,
            compileAll: async () => (compiled.push(session), []),
            inspectLayout: async () => ({ issues: [] })
          } satisfies RunHost;
        }
      }
    });
    open = env.session;
    const node = hero(env.session.state);
    adapters.push(
      new ScriptAdapter([
        call('c1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'page', targetIds: [env.session.state.site.homePageId] },
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: env.session.state.site.homePageId },
              nodeId: node.id,
              prop: 'heading',
              value: 'Fresh bread daily'
            }
          ]
        }),
        [text('Changed the heading.'), ...done('Changed the heading.')]
      ])
    );
    const conv = (await env.orch.loadConversations()).active.id;
    const sent = await env.orch.send('Change the heading to Fresh bread daily', { ...env.ctx(), scope: 'page' }, conv);
    expect(sent.ok).toBe(true);
    // Admitted: from here no step reads which project is open.
    open = null;
    await until(() => !env.orch.busy, 'the request to end');
    expect(env.turn(sent.runId!).result?.status).toBe('completed');
    expect(hero(env.session.state).props.heading).toBe('Fresh bread daily');
    expect(hosts).toEqual([env.session]);
    expect(compiled.length).toBeGreaterThan(0);
    expect(compiled.every((s) => s === env.session)).toBe(true);
  });

  it('turns a request away when no host can be bound for it, with nothing added to its conversation', async () => {
    const env = await setup([], { deps: { host: () => null } });
    const conv = (await env.orch.loadConversations()).active.id;
    const sent = await env.orch.send('Change the tone', env.ctx(), conv);
    expect(sent).toEqual({ ok: false, message: expect.stringMatching(/project changed/) });
    expect(env.orch.busy).toBe(false);
    expect(env.events).toEqual([]);
    expect(env.orch.conversation?.messages).toEqual([]);
  });

  it('admits one request at a time in each conversation, whatever its mode', async () => {
    const streaming = new Gate();
    const env = await setup([
      new ScriptAdapter([[text('The page has'), streaming, ...done('The page has')]]),
      new ScriptAdapter([asks('Which tone should the site take?')])
    ]);
    const conv = (await env.orch.loadConversations()).active.id;
    const question = await env.orch.send('What is on this page?', env.ctx('ask'), conv);
    expect(question.ok).toBe(true);
    await until(() => streaming.reached, 'the question to stream');
    expect(await env.orch.send('Change the tone', env.ctx(), conv)).toEqual({
      ok: false,
      message: 'The AI is already working on a request in this conversation.'
    });
    streaming.release();
    await until(() => !env.orch.busy, 'the question to end');

    const edit = await env.orch.send('Change the tone', env.ctx(), conv);
    expect(edit.ok).toBe(true);
    await until(() => env.status(edit.runId!) === 'awaiting-input', 'the edit to ask');
    expect(await env.orch.send('What is on this page?', env.ctx('ask'), conv)).toEqual({
      ok: false,
      message: 'The AI is already working on a request in this conversation.'
    });
    await env.orch.stopRun(edit.runId!);
  });
});
