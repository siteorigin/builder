/**
 * Requests in any conversation are taken while another runs (#5169): each starts at once when nothing it needs is held,
 * and otherwise waits its turn as `queued`, with its place in line. On hosted models a question goes beside anything,
 * while an edit waits for the edit holding the project; on this computer's model one request runs at a time, its
 * whole turn, and those waiting go in the order that keeps the most of the server's cache. Stop cancels one waiting,
 * and a close cancels every one before stopping those going.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiEvent, ChatContext, ChatMessage, Conversation } from '@shared/api';
import type { Recipient } from '@shared/turn-model';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type OrchestratorDeps, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, ModelEvent } from '@agent/types';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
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
  calls = 0;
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
    this.calls++;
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
/** A reply that waits at `gate` before it says `said`. */
const held = (gate: Gate, said: string) => new ScriptAdapter([[gate, text(said), ...done(said)]]);
/** A reply that says `said` at once. */
const says = (said: string) => new ScriptAdapter([[text(said), ...done(said)]]);

const LOCAL_SERVER = 'http://127.0.0.1:8080/v1';
const LOCAL: Recipient = { provider: 'local', model: 'fake', localServer: LOCAL_SERVER };
const HOSTED: Recipient = { provider: 'openai', model: 'fake' };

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

/**
 * A project and an orchestrator for it. Each request is answered by the next of `adapters` as it starts (so the order
 * they are used in is the order the requests started in), on the model it names: a local server on this computer, or a
 * hosted provider.
 */
async function setup(adapters: ScriptAdapter[], deps: Partial<OrchestratorDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'so-run-queue-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Queue', false));
  sessions.push(session);
  const events: AiEvent[] = [];
  /** Called with each event as it is sent, as the editor hears it. */
  let heard: ((e: AiEvent) => void) | null = null;
  const busy: boolean[] = [];
  /** The adapters opened so far, in order. */
  const opened: ScriptAdapter[] = [];
  const orch = new Orchestrator({
    session: () => session,
    adapter: async (_signal, want) => {
      const adapter = adapters.shift()!;
      opened.push(adapter);
      return want?.provider === 'local'
        ? { adapter, model: 'fake', provider: 'local', localServer: LOCAL_SERVER }
        : { adapter, model: 'fake', provider: 'openai' };
    },
    emit: (e) => {
      events.push(structuredClone(e));
      heard?.(e);
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => busy.push(b),
    ...deps
  });
  const ctx = (mode?: 'ask', extra: Partial<ChatContext> = {}): ChatContext => ({
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    ...(mode ? { mode } : {}),
    ...extra
  });
  /** Send `said` in a new conversation (or the one `conv` names, opened first), to the model `to`. */
  const start = async (said: string, opts: { mode?: 'ask'; to?: Recipient; conv?: string; context?: Partial<ChatContext> } = {}) => {
    const conv = opts.conv ? (await orch.openConversation(opts.conv)).id : (await orch.newConversation()).id;
    const sent = await orch.send(said, ctx(opts.mode, opts.context), conv, opts.to ?? HOSTED);
    expect(sent).toMatchObject({ ok: true });
    return { runId: sent.runId!, conv };
  };
  const statuses = (runId: string) => events.filter((e) => e.runId === runId && e.kind === 'status').map((e) => e.status);
  const status = (runId: string) => statuses(runId).at(-1);
  const position = (runId: string) => events.findLast((e) => e.runId === runId && e.kind === 'status')?.position;
  /** The newest copy of run `runId`'s turn the editor was sent. */
  const turn = (runId: string) =>
    events.findLast((e) => e.runId === runId && e.kind === 'message' && e.message?.role === 'assistant')?.message as ChatMessage;
  const question = (runId: string) => turn(runId)?.questions?.at(-1);
  const ended = (runId: string) => !!turn(runId)?.result;
  /** The order the runs started in, by their first `preparing` status. */
  const startOrder = () => [...new Set(events.filter((e) => e.kind === 'status' && e.status === 'preparing').map((e) => e.runId))];
  const stored = (id: string) =>
    JSON.parse(readFileSync(join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`), 'utf8')) as Conversation;
  const hear = (f: (e: AiEvent) => void) => (heard = f);
  return { session, orch, events, busy, opened, ctx, start, statuses, status, position, turn, question, ended, startOrder, stored, hear };
}

describe('hosted models (#5169)', () => {
  it('runs a question at once beside an edit going in another conversation', async () => {
    const editing = new Gate();
    const asking = new Gate();
    const env = await setup([held(editing, 'Edited.'), held(asking, 'The page has a hero.')]);
    const edit = await env.start('Tidy the hero');
    await until(() => editing.reached, 'the edit to reach its model');
    const ask = await env.start('What is on this page?', { mode: 'ask' });
    await until(() => asking.reached, 'the question to reach its model');

    // Both are going: the question never waited, and never queued.
    expect(env.statuses(ask.runId)).not.toContain('queued');
    expect(env.orch.editRunId).toBe(edit.runId);
    asking.release();
    await until(() => env.ended(ask.runId), 'the question to end');
    expect(env.turn(ask.runId).text).toBe('The page has a hero.');
    // The edit goes on, still holding the project.
    expect(env.ended(edit.runId)).toBe(false);
    expect(env.orch.editRunId).toBe(edit.runId);
    editing.release();
    await until(() => !env.orch.busy, 'the edit to end');
  });

  it('queues an edit behind the edit holding the project, holding nothing until it starts', async () => {
    const first = new Gate();
    const env = await setup([held(first, 'First.'), says('Second.')]);
    const a = await env.start('Tidy the hero');
    await until(() => first.reached, 'the first edit to reach its model');
    const b = await env.start('Make the footer darker');

    // Waiting, first in line, with nothing opened for it and the project still the first edit's.
    expect(env.status(b.runId)).toBe('queued');
    expect(env.position(b.runId)).toBe(1);
    expect(env.opened).toHaveLength(1);
    expect(env.orch.editRunId).toBe(a.runId);
    expect(env.orch.runId).toBe(a.runId);
    // Its turn is in its own conversation already, waiting, and the list says so.
    const read = await env.orch.readConversation(b.conv);
    expect(read.conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(read.runs).toEqual(
      expect.arrayContaining([expect.objectContaining({ runId: b.runId, conversationId: b.conv, status: 'queued', position: 1 })])
    );
    const list = (await env.orch.loadConversations()).list;
    expect(list.find((c) => c.id === a.conv)?.run).toEqual({ runId: a.runId, status: 'running' });
    expect(list.find((c) => c.id === b.conv)?.run).toEqual({ runId: b.runId, status: 'queued', position: 1 });
    // A message into it waits for it to start; another request in its conversation waits for it to end.
    expect(env.orch.steer(b.runId, 'And the header')).toEqual({ ok: false, message: expect.stringMatching(/hasn’t started yet/) });
    expect(await env.orch.send('Also the header', env.ctx(), b.conv, HOSTED)).toEqual({
      ok: false,
      message: 'The AI is already working on a request in this conversation.'
    });

    first.release();
    await until(() => env.ended(b.runId), 'the second edit to end');
    expect(env.startOrder()).toEqual([a.runId, b.runId]);
    expect(env.statuses(b.runId).slice(0, 2)).toEqual(['queued', 'preparing']);
    expect(env.turn(b.runId).text).toBe('Second.');
    expect(env.ended(a.runId)).toBe(true);
    await until(() => !env.orch.busy, 'both to end');
    expect(env.busy.at(-1)).toBe(false);
  });

  it('takes a follow-up sent the moment its thread hears the result, once that request has let go', async () => {
    const env = await setup([says('First.'), says('Second.')]);
    const conv = (await env.orch.newConversation()).id;
    let followUp: ReturnType<Orchestrator['send']> | null = null;
    // As the editor's queued follow-up does: sent as soon as the result arrives, while the request is still ending.
    env.hear((e) => {
      if (!followUp && e.kind === 'status' && e.status === 'no-changes' && e.conversationId === conv)
        followUp = env.orch.send('And the footer', env.ctx(), conv, HOSTED);
    });
    expect(await env.orch.send('Tidy the hero', env.ctx(), conv, HOSTED)).toMatchObject({ ok: true });
    await until(() => !!followUp, 'the first request to end');
    const sent = await followUp!;
    expect(sent).toMatchObject({ ok: true });
    await until(() => !env.orch.busy, 'the follow-up to end');
    expect(env.turn(sent.runId!).text).toBe('Second.');
  });

  it('admits a request that waits even when telling the editor where it stands fails', async () => {
    const first = new Gate();
    const env = await setup([held(first, 'First.'), says('Second.')]);
    await env.start('Tidy the hero');
    await until(() => first.reached, 'the first edit');
    env.hear((e) => {
      if (e.kind === 'status' && e.status === 'queued') throw new Error('The window went away');
    });
    const conv = (await env.orch.newConversation()).id;
    const sent = await env.orch.send('Make the footer darker', env.ctx(), conv, HOSTED);
    expect(sent).toMatchObject({ ok: true });
    env.hear(() => undefined);
    first.release();
    await until(() => env.ended(sent.runId!), 'the second edit to end');
    expect(env.turn(sent.runId!).text).toBe('Second.');
  });

  it('moves those waiting up as each one starts, and says where each stands', async () => {
    const first = new Gate();
    const second = new Gate();
    const env = await setup([held(first, 'One.'), held(second, 'Two.'), says('Three.')]);
    const a = await env.start('Edit one');
    await until(() => first.reached, 'the first edit');
    const b = await env.start('Edit two');
    const c = await env.start('Edit three');
    expect([env.position(b.runId), env.position(c.runId)]).toEqual([1, 2]);
    first.release();
    await until(() => second.reached, 'the second edit');
    expect(env.status(c.runId)).toBe('queued');
    expect(env.position(c.runId)).toBe(1);
    second.release();
    await until(() => !env.orch.busy, 'all three to end');
    expect(env.startOrder()).toEqual([a.runId, b.runId, c.runId]);
  });
});

describe('this computer’s model (#5169)', () => {
  it('runs one request at a time, its whole turn, a question it waits on included, while hosted work goes beside it', async () => {
    const hostedGate = new Gate();
    const env = await setup([
      // The first local request asks the author, then answers once it has heard.
      new ScriptAdapter([asks('Which tone?'), [text('Warm it is.'), ...done('Warm it is.')]]),
      held(hostedGate, 'Hosted answer.'),
      says('Second local.')
    ]);
    const a = await env.start('Which tone suits the site?', { mode: 'ask', to: LOCAL });
    await until(() => env.status(a.runId) === 'awaiting-input', 'the local question to ask');
    // A hosted question goes beside it; a second local one waits for the whole of the first turn.
    const h = await env.start('What is on this page?', { mode: 'ask', to: HOSTED });
    const b = await env.start('Summarise the site', { mode: 'ask', to: LOCAL });
    await until(() => hostedGate.reached, 'the hosted question to reach its model');
    expect(env.status(b.runId)).toBe('queued');
    expect(env.position(b.runId)).toBe(1);
    expect(env.opened).toHaveLength(2);

    // Answered, the first goes on to its next model call, still holding the server.
    const q = env.question(a.runId)!;
    expect(env.orch.answer(a.runId, q.id!, 'Warm')).toBe(true);
    await until(() => env.ended(a.runId), 'the first local request to end');
    await until(() => env.ended(b.runId), 'the second local request to end');
    expect(env.opened[0].calls).toBe(2);
    expect(env.turn(b.runId).text).toBe('Second local.');
    // The second started only once the first had ended.
    const aEnd = env.events.findIndex((e) => e.runId === a.runId && e.kind === 'status' && e.status === 'no-changes');
    const bStart = env.events.findIndex((e) => e.runId === b.runId && e.kind === 'status' && e.status === 'preparing');
    expect(aEnd).toBeGreaterThan(-1);
    expect(bStart).toBeGreaterThan(aEnd);
    hostedGate.release();
    await until(() => !env.orch.busy, 'everything to end');
    expect(env.statuses(h.runId)).not.toContain('queued');
  });

  it('runs the forks of the conversation going before an unrelated thread sent earlier', async () => {
    const going = new Gate();
    const env = await setup([says('Root answer.'), held(going, 'Root again.'), says('A'), says('B'), says('C')]);
    // A conversation with a settled turn, forked twice from it.
    const root = await env.start('Describe the site', { mode: 'ask', to: LOCAL });
    await until(() => !env.orch.busy, 'the root turn to end');
    const forkA = await env.orch.forkConversation(root.conv);
    const forkB = await env.orch.forkConversation(root.conv);
    // The root takes another request on the local model; meanwhile an unrelated thread, then both forks, are sent.
    const again = await env.start('And the footer?', { mode: 'ask', to: LOCAL, conv: root.conv });
    await until(() => going.reached, 'the root follow-up to reach its model');
    const unrelated = await env.start('What fonts does it use?', { mode: 'ask', to: LOCAL });
    const a = await env.start('Make it warmer?', { mode: 'ask', to: LOCAL, conv: forkA.id });
    const b = await env.start('Make it cooler?', { mode: 'ask', to: LOCAL, conv: forkB.id });
    // The forks share the root's messages, so they go first, together; the unrelated thread after them.
    expect([env.position(a.runId), env.position(b.runId), env.position(unrelated.runId)]).toEqual([1, 2, 3]);
    going.release();
    await until(() => !env.orch.busy, 'every request to end');
    expect(env.startOrder()).toEqual([root.runId, again.runId, a.runId, b.runId, unrelated.runId]);
  });

  it('schedules a routed chat by the tier its route starts on', async () => {
    const going = new Gate();
    const routes = async () => ({ local: LOCAL, hosted: null, frontier: null });
    const env = await setup([held(going, 'Local one.'), says('Local two.')], { routes });
    const routed: Recipient = { provider: 'siteorigin', model: 'siteorigin', routed: true };
    const a = await env.start('What is on this page?', { mode: 'ask', to: routed });
    await until(() => going.reached, 'the first routed question to reach the local model');
    const b = await env.start('What fonts does it use?', { mode: 'ask', to: routed });
    expect(env.status(b.runId)).toBe('queued');
    going.release();
    await until(() => !env.orch.busy, 'both to end');
    expect(env.startOrder()).toEqual([a.runId, b.runId]);
    expect(env.turn(a.runId).model).toMatchObject({ provider: 'local', tier: 'local' });
  });
});

describe('cancelling and closing (#5169)', () => {
  it('cancels a request waiting its turn: nothing is sent, its turn says so and is saved, and those after it move up', async () => {
    const first = new Gate();
    const env = await setup([held(first, 'First.'), says('Third.')]);
    const a = await env.start('Edit one');
    await until(() => first.reached, 'the first edit');
    const b = await env.start('Edit two');
    const c = await env.start('Edit three');
    expect(env.position(c.runId)).toBe(2);

    expect(await env.orch.stopRun(b.runId)).toEqual({ stopped: true, status: 'cancelled' });
    expect(env.statuses(b.runId)).toEqual(['queued', 'cancelled']);
    expect(env.turn(b.runId).result).toMatchObject({ status: 'cancelled', summary: 'Cancelled before it started.' });
    expect(env.position(c.runId)).toBe(1);
    expect(env.opened).toHaveLength(1);
    // Saved with its cancelled turn, and nothing new to read there: the author cancelled it.
    expect(env.stored(b.conv).messages.at(-1)?.result?.status).toBe('cancelled');
    expect((await env.orch.loadConversations()).list.find((x) => x.id === b.conv)).not.toHaveProperty('unread');
    // Stopping it again stops nothing.
    expect(await env.orch.stopRun(b.runId)).toEqual({ stopped: false });

    first.release();
    await until(() => !env.orch.busy, 'the rest to end');
    expect(env.startOrder()).toEqual([a.runId, c.runId]);
  });

  it('cancels every request waiting before stopping those going as the project closes, none of them starting', async () => {
    const editing = new Gate();
    const asking = new Gate();
    const env = await setup([held(editing, 'Edited.'), held(asking, 'Answer.'), says('Never.'), says('Never.')]);
    const edit = await env.start('Tidy the hero');
    await until(() => editing.reached, 'the edit');
    const ask = await env.start('What is on this page?', { mode: 'ask' });
    await until(() => asking.reached, 'the question');
    const waitingEdit = await env.start('Make the footer darker');
    const waitingLocal = await env.start('Summarise the site', { mode: 'ask', to: LOCAL });
    // The local question waits for nothing held: it went at once, beside the hosted question and the edit.
    expect(env.status(waitingEdit.runId)).toBe('queued');

    await env.orch.close();
    expect(env.orch.busy).toBe(false);
    expect(env.turn(waitingEdit.runId).result?.status).toBe('cancelled');
    expect(env.statuses(waitingEdit.runId)).not.toContain('preparing');
    for (const r of [edit, ask, waitingLocal]) expect(env.ended(r.runId)).toBe(true);
    // Only the three that had started ever reached a model.
    expect(env.opened).toHaveLength(3);
    expect(env.busy.at(-1)).toBe(false);
  });

  it('cancels every request waiting as the project resets, none started by what a cancelled one let go', async () => {
    const asking = new Gate();
    const env = await setup([held(asking, 'Answer.'), says('Never.'), says('Never.')]);
    // A local question holds this computer's model; a local edit waits for it, and holds the project's place for itself,
    // so a hosted edit sent next waits behind it.
    const ask = await env.start('What is on this page?', { mode: 'ask', to: LOCAL });
    await until(() => asking.reached, 'the question');
    const local = await env.start('Tidy the hero', { to: LOCAL });
    const hosted = await env.start('Make the footer darker');
    expect([env.status(local.runId), env.status(hosted.runId)]).toEqual(['queued', 'queued']);

    // Cancelling the local edit frees the project's place: the hosted edit must not start in the opening going away.
    env.orch.reset();
    for (const r of [local, hosted]) {
      expect(env.statuses(r.runId)).not.toContain('preparing');
      expect(env.turn(r.runId).result?.status).toBe('cancelled');
    }
    expect(env.opened).toHaveLength(1);
    expect(env.orch.editRunId).toBeNull();
    asking.release();
    await until(() => env.ended(ask.runId), 'the question to end');
    expect(env.opened).toHaveLength(1);
  });

  it('holds this computer’s model for a request whose model Settings could not name', async () => {
    const asking = new Gate();
    const env = await setup([held(asking, 'Answer.'), says('Then this.')], { defaultRecipient: async () => null });
    const ask = await env.start('What is on this page?', { mode: 'ask', to: LOCAL });
    await until(() => asking.reached, 'the question');
    // Named no model, and Settings name none either: it may yet go to the local server, so it waits for it.
    const conv = (await env.orch.newConversation()).id;
    const unnamed = await env.orch.send('And the footer?', env.ctx('ask'), conv);
    expect(unnamed).toMatchObject({ ok: true });
    expect(env.status(unnamed.runId!)).toBe('queued');
    asking.release();
    await until(() => env.ended(unnamed.runId!), 'the unnamed question to end');
    expect(env.startOrder()).toEqual([ask.runId, unnamed.runId]);
  });

  it('marks a thread unread when its request ends while another is open, until it is opened', async () => {
    const asking = new Gate();
    const env = await setup([held(asking, 'Answer.')]);
    const ask = await env.start('What is on this page?', { mode: 'ask' });
    await until(() => asking.reached, 'the question');
    // The author moves to another thread while it runs.
    await env.orch.newConversation();
    asking.release();
    await until(() => !env.orch.busy, 'the question to end');
    const listed = (await env.orch.loadConversations()).list.find((c) => c.id === ask.conv);
    expect(listed?.unread).toBe(true);
    expect(listed).not.toHaveProperty('run');
    expect((await env.orch.readConversation(ask.conv)).unread).toBe(true);
    await env.orch.openConversation(ask.conv);
    expect((await env.orch.loadConversations()).list.find((c) => c.id === ask.conv)).not.toHaveProperty('unread');
  });

  it('takes a collaborator’s request only when nothing else is going', async () => {
    const editing = new Gate();
    const env = await setup([held(editing, 'Edited.')]);
    await env.start('Tidy the hero');
    await until(() => editing.reached, 'the author’s edit');
    let accepted = 0;
    const guest: RunDelegation = { guestName: 'Sam', grantId: 'g1', accept: () => (accepted++, null), check: () => null };
    const conv = (await env.orch.newConversation()).id;
    expect(await env.orch.send('What is on this page?', env.ctx('ask'), conv, undefined, guest)).toEqual({
      ok: false,
      message: 'The AI is already working on a request.'
    });
    expect(accepted).toBe(0);
    editing.release();
    await until(() => !env.orch.busy, 'the edit to end');
  });
});

describe('an edit that waited its turn (#5169)', () => {
  it('ends without changing anything when the element it was about is gone by the time it starts', async () => {
    const asking = new Gate();
    const env = await setup([held(asking, 'Answer.'), says('Never sent.')]);
    // A local question holds this computer's model, not the project: a local edit waits for the model.
    await env.start('What is on this page?', { mode: 'ask', to: LOCAL });
    await until(() => asking.reached, 'the local question');
    const node = hero(env.session.state);
    const home = env.session.state.site.homePageId;
    const selection: ElementRef = { owner: { kind: 'page', id: home }, nodeId: node.id, instancePath: [] };
    const waiting = await env.start('Make this bigger', {
      to: LOCAL,
      context: { selection, selectionLabel: 'Hero', scope: 'selection' }
    });
    expect(env.status(waiting.runId)).toBe('queued');
    // The author removes the hero meanwhile: nothing holds the project, so the change lands.
    await env.session.apply(
      { operations: [{ type: 'node.remove', owner: { kind: 'page', id: home }, nodeId: node.id }] },
      { label: 'Remove hero', source: 'user' }
    );
    expect(Object.hasOwn(env.session.state.pages[home].nodes, node.id)).toBe(false);
    asking.release();
    await until(() => env.ended(waiting.runId), 'the waiting edit to end');
    expect(env.turn(waiting.runId).result).toMatchObject({
      status: 'failed',
      summary: expect.stringMatching(/^Hero is no longer where it was\./)
    });
    await until(() => !env.orch.busy, 'both to end');
    // The project is let go: a manual edit lands again.
    expect(env.orch.editing).toBe(false);
  });

  it('carries out an edit that waited when what it is about is still there', async () => {
    const asking = new Gate();
    const env = await setup([held(asking, 'Answer.'), says('Bigger now.')]);
    await env.start('What is on this page?', { mode: 'ask', to: LOCAL });
    await until(() => asking.reached, 'the local question');
    const node = hero(env.session.state);
    const home = env.session.state.site.homePageId;
    const selection: ElementRef = { owner: { kind: 'page', id: home }, nodeId: node.id, instancePath: [] };
    const waiting = await env.start('Make this bigger', {
      to: LOCAL,
      context: { selection, selectionLabel: 'Hero', scope: 'selection' }
    });
    asking.release();
    await until(() => env.ended(waiting.runId), 'the waiting edit to end');
    expect(env.turn(waiting.runId).result?.status).not.toBe('failed');
    expect(env.opened).toHaveLength(2);
  });
});
