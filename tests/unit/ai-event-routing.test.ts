/**
 * A run's messages are shown only in the conversation they belong to (#192): the assistant tags every event with its
 * conversation, and the chat panel ignores message and text events tagged with any other one, so a request filed in
 * another thread can never appear in the thread on screen. Run status stays app-wide: only one request runs at a time.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AiEvent,
  ChatContext,
  ChatMessage,
  ChatMode,
  Conversation,
  ConversationState,
  EditorOpening,
  RunState,
  RunStatus
} from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { AgentModelAdapter, ModelEvent } from '@agent/types';
import { turnState } from '@shared/turns';
import { ProjectSession } from '../../src/main/project/session';
import { undoableId } from '../../src/renderer/src/lib/result';
import { waitingQuestion } from '../../src/renderer/src/lib/chatQuestions';

vi.stubGlobal('window', { builder: { platform: 'test' } });

// The store is renderer code, outside this test project's types: loaded by a path the type checker does not follow,
// with just the shapes this test uses.
interface ChatState {
  aiOpen?: boolean;
  dockOpen?: boolean;
  rightTab?: string;
  conversation: Conversation | null;
  aiRuns?: Record<string, RunState>;
  runStatus: RunStatus | null;
  activeRunId: string | null;
  runMode: ChatMode | null;
  runConversationId: string | null;
  runKeeping?: boolean;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  applyAiEvent: (e: AiEvent) => void;
  getState: () => ChatState;
  setState: (p: Partial<ChatState>) => void;
  shownRun: (s: ChatState) => { runId: string; status: RunStatus; mode: 'edit' | 'ask' } | null;
  questionShownInChat: (s: ChatState) => boolean;
  detachedRun: () => Partial<ChatState>;
  showConversation: (fallback: Conversation, opening: string, current: () => boolean) => Promise<void>;
  openThread: (pick: Promise<Conversation>, opening: string) => Promise<boolean>;
  followSite: (followed: { workspaceKey: string }) => void;
  openRunThread: (id?: string | null) => Promise<boolean>;
  setPageOpener: (open: (pageId: string) => void) => void;
  setEditorOpener: (open: (opening: EditorOpening, still: () => boolean) => void) => void;
};

/**
 * Each model turn streams a line of text and waits until the test releases it, then streams whatever `late` holds
 * and ends. A scripted turn, when one is queued, is answered at once instead.
 */
class GatedAdapter implements AgentModelAdapter {
  private gates: Array<() => void> = [];
  script: ModelEvent[][] = [];
  late = '';
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 100000,
      maxOutputTokens: 32000
    };
  }
  /** A turn is waiting at its gate, its first text already streamed. */
  get waiting() {
    return this.gates.length > 0;
  }
  release() {
    this.gates.splice(0).forEach((r) => r());
  }
  async *streamTurn(): AsyncIterable<ModelEvent> {
    const scripted = this.script.shift();
    if (scripted) return yield* scripted;
    yield { type: 'text', delta: 'Working on it.' };
    await new Promise<void>((r) => this.gates.push(r));
    if (this.late) yield { type: 'text', delta: this.late };
    yield { type: 'done', stopReason: 'end', text: `Working on it.${this.late}`, toolCalls: [] };
  }
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
const orchestrators: Orchestrator[] = [];
afterEach(async () => {
  // Clearing waits for a finished request's transcript write, which would otherwise land in a removed folder.
  for (const o of orchestrators.splice(0)) await o.clearHistory().catch(() => undefined);
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  store.setState({ conversation: null, runStatus: null, activeRunId: null, runMode: null, runConversationId: null });
});

async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'so-ai-events-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('blank', 'Events', false));
  sessions.push(session);
  const adapter = new GatedAdapter();
  /** Every event the assistant sent, as the renderer received it. */
  const events: AiEvent[] = [];
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    // Events reach the store as they reach the renderer: copied across the bridge.
    emit: (e: AiEvent) => {
      events.push(structuredClone(e));
      store.applyAiEvent(structuredClone(e));
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: () => undefined
  });
  orchestrators.push(orch);
  const ctx: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  /** Show a conversation in the chat panel, as the renderer receives it. */
  const show = (c: Conversation) => store.setState({ conversation: structuredClone(c) });
  const streaming = () => until(() => adapter.waiting, 'the request to stream');
  const finished = () => until(() => !orch.busy && store.getState().runStatus === null, 'the request to finish');
  const finish = async () => {
    await streaming();
    adapter.release();
    await finished();
  };
  /** Wait until a conversation's file holds `count` messages. */
  const saved = (id: string, count: number) =>
    until(() => {
      const file = join(dir, '.siteorigin', 'sessions', 'chat', `${id}.json`);
      return existsSync(file) && (JSON.parse(readFileSync(file, 'utf8')) as Conversation).messages.length === count;
    }, 'the transcript to be saved');
  return { session, orch, adapter, events, ctx, show, streaming, finished, finish, saved };
}

const said = (messages: ChatMessage[] | undefined) => (messages ?? []).map((m) => `${m.role}: ${m.text}`);
/** The conversation each kind of event named, for the events of one request. */
const tags = (events: AiEvent[], runId: string) =>
  [...new Set(events.filter((e) => e.runId === runId).map((e) => `${e.kind} ${e.conversationId}`))].sort();

describe('AI events reach only their own conversation', () => {
  it('a request running in another conversation never shows in the new one on screen', async () => {
    const { orch, events, ctx, show, streaming, finish } = await setup();
    const first = (await orch.loadConversations()).active;
    show(first);
    const one = await orch.send('First request', ctx, first.id);
    expect(one.ok).toBe(true);
    // The conversation on screen shows its own request, and its reply as it streams.
    await streaming();
    expect(said(store.getState().conversation?.messages)).toEqual(['user: First request', 'assistant: Working on it.']);
    await finish();
    expect(tags(events, one.runId!)).toEqual([`message ${first.id}`, `status ${first.id}`, `text ${first.id}`]);
    // Its status said which request ran, and in which thread, from the start: before the model streamed anything.
    expect(
      events
        .filter((e) => e.runId === one.runId)
        .map((e) => e.kind)
        .slice(0, 3)
    ).toEqual(['message', 'message', 'status']);
    expect(events.find((e) => e.runId === one.runId && e.kind === 'status')?.status).toBe('preparing');

    // New conversation: the panel shows the empty thread, while the assistant is bound to the earlier one (as when
    // listing Earlier conversations used to rebind it), so the next request is filed in that earlier thread.
    const fresh = await orch.newConversation();
    show(fresh);
    await orch.openConversation(first.id);
    const two = await orch.send('Second request', ctx, first.id);
    expect(two.ok).toBe(true);
    await finish();
    // Every event of it names the thread it was filed in.
    expect(tags(events, two.runId!)).toEqual([`message ${first.id}`, `status ${first.id}`, `text ${first.id}`]);

    // The empty thread stays empty: nothing from the earlier conversation was streamed into it.
    expect(store.getState().conversation?.id).toBe(fresh.id);
    expect(store.getState().conversation?.messages).toEqual([]);
    // The request still finished, so the composer is free again.
    expect(store.getState().activeRunId).toBeNull();
    // And it went to the earlier thread, which shows it when opened.
    expect(said((await orch.openConversation(first.id)).messages)).toEqual([
      'user: First request',
      'assistant: Working on it.',
      'user: Second request',
      'assistant: Working on it.'
    ]);
  });

  it('a request still ending when its project closed shows nothing in the project opened next, even the same thread', async () => {
    const { orch, adapter, events, ctx, show, streaming, finish, finished, saved } = await setup();
    const first = (await orch.loadConversations()).active;
    show(first);
    expect((await orch.send('First request', ctx, first.id)).ok).toBe(true);
    await finish();
    await saved(first.id, 2);
    const two = await orch.send('Second request', ctx, first.id);
    expect(two.ok).toBe(true);
    await streaming();
    expect(tags(events, two.runId!)).toEqual([`message ${first.id}`, `status ${first.id}`, `text ${first.id}`]);

    // Closing gives up waiting for the request and lets the project go; the same project opens again, on the same
    // conversation as its file has it.
    orch.reset();
    // The window forgets the project as App does when it closes: the request still holds the app, in no thread.
    store.setState({ conversation: null, aiOutcome: null, ...store.detachedRun() } as Partial<ChatState>);
    const reopened = (await orch.loadConversations()).active;
    expect(reopened.id).toBe(first.id);
    show(reopened);
    const before = store.getState().conversation;
    expect(said(before?.messages)).toEqual(['user: First request', 'assistant: Working on it.']);
    // The same thread is on screen again, but the request is not its: it is neither shown nor stopped from there.
    expect(store.getState()).toMatchObject({ runStatus: 'running', activeRunId: two.runId });
    expect(store.shownRun(store.getState())).toBeNull();

    // The old request streams more, then ends: its status still frees the composer, but nothing else it sends is
    // this opening's, so every event it sends from here on names no conversation.
    const mark = events.length;
    adapter.late = ' Still working.';
    adapter.release();
    await finished();
    expect(tags(events.slice(mark), two.runId!)).toEqual(['message ', 'status ', 'text ']);
    // Detached, its text goes whole again: nothing names the copy it would follow.
    expect(
      events
        .slice(mark)
        .filter((e) => e.kind === 'text')
        .map((e) => [e.text, e.at])
    ).toEqual([['Working on it. Still working.', undefined]]);
    expect(store.getState().conversation).toBe(before);
    expect(store.getState()).toMatchObject({ activeRunId: null, runConversationId: null });
    // Its end is no outcome of this opening's.
    expect((store.getState() as unknown as { aiOutcome: unknown }).aiOutcome).toBeNull();
  });

  it('an Undo beside a finished request updates it in the conversation on screen', async () => {
    const { session, orch, adapter, events, ctx, show, finished } = await setup();
    const homeId = session.state.site.homePageId;
    adapter.script = [
      [
        {
          type: 'done',
          stopReason: 'tool_use',
          text: '',
          toolCalls: [
            {
              id: 't1',
              name: 'apply_operations',
              arguments: JSON.stringify({
                expectedRevision: 0,
                scope: { kind: 'site', targetIds: [] },
                operations: [{ type: 'page.update', pageId: homeId, seoTitle: 'Welcome home' }]
              })
            }
          ]
        }
      ],
      [{ type: 'done', stopReason: 'end', text: 'Renamed it.', toolCalls: [] }]
    ];
    const open = (await orch.loadConversations()).active;
    show(open);
    const run = await orch.send('Retitle the home page', ctx, open.id);
    expect(run.ok).toBe(true);
    await finished();
    const messages = () => store.getState().conversation?.messages ?? [];
    const reply = () => messages().find((m) => m.runId === run.runId && m.role === 'assistant');
    /** History as the panel receives it in the project's snapshot, copied across the bridge. */
    const history = () => structuredClone(session.historyInfo());
    expect(reply()?.result?.canUndo).toBe(true);
    expect(turnState(reply()!, history())?.standing).toBe('applied');
    expect(undoableId(messages(), history())).toBe(reply()!.id);

    // The Undo is not part of any request, and the transcript keeps the turn as it was said (issue 276): it sends no
    // event, so nothing of it can show in another conversation. The conversation on screen reads it from History.
    const said = structuredClone(reply());
    const mark = events.length;
    expect((await orch.undoTurn(run.runId!)).ok).toBe(true);
    expect(events.slice(mark)).toEqual([]);
    expect(store.getState().conversation?.id).toBe(open.id);
    expect(reply()).toEqual(said);
    expect(turnState(reply()!, history())?.standing).toBe('undone');
    expect(undoableId(messages(), history())).toBeUndefined();

    // A Redo from the toolbar puts it back in the same conversation, offered Undo turn again.
    expect((await session.redo()).ok).toBe(true);
    expect(events.slice(mark)).toEqual([]);
    expect(turnState(reply()!, history())?.standing).toBe('applied');
    expect(undoableId(messages(), history())).toBe(reply()!.id);
  });

  it('ignores message and text events tagged with another conversation, or with none', () => {
    const shown: Conversation = {
      id: 'c_shown',
      title: 'Shown',
      createdAt: '2026-11-24T00:00:00.000Z',
      messages: [{ id: 'm_mine', role: 'assistant', text: 'Mine', time: '2026-11-24T00:00:00.000Z', runId: 'r_mine' }]
    };
    store.setState({ conversation: shown, runStatus: null, activeRunId: null });
    const foreign: ChatMessage = { id: 'm_other', role: 'assistant', text: 'Elsewhere', time: '2026-11-24T00:00:01.000Z', runId: 'r_mine' };
    store.applyAiEvent({ runId: 'r_mine', conversationId: 'c_other', kind: 'message', message: foreign });
    store.applyAiEvent({
      runId: 'r_mine',
      conversationId: 'c_other',
      kind: 'message',
      message: { ...shown.messages[0], text: 'Overwritten' }
    });
    store.applyAiEvent({ runId: 'r_mine', conversationId: 'c_other', kind: 'text', text: 'Streamed elsewhere' });
    // A project closed mid-run tags its last events with no conversation at all.
    store.applyAiEvent({ runId: 'r_mine', conversationId: '', kind: 'message', message: foreign });
    store.applyAiEvent({ runId: 'r_mine', conversationId: '', kind: 'text', text: 'Streamed nowhere' });
    expect(store.getState().conversation).toBe(shown);
    expect(store.getState().activeRunId).toBeNull();

    // Run status is the app's, whichever conversation the run belongs to.
    store.applyAiEvent({ runId: 'r_other', conversationId: 'c_other', kind: 'status', status: 'running', mode: 'edit' });
    expect(store.getState().runStatus).toBe('running');
    store.applyAiEvent({ runId: 'r_other', conversationId: '', kind: 'status', status: 'completed', mode: 'edit' });
    expect(store.getState().runStatus).toBeNull();

    // Its own conversation's events still apply. Which request runs is its status's to say, never a message's.
    store.applyAiEvent({ runId: 'r_mine', conversationId: 'c_shown', kind: 'text', text: 'Mine, streamed' });
    store.applyAiEvent({ runId: 'r_mine', conversationId: 'c_shown', kind: 'message', message: { ...foreign, id: 'm_next' } });
    expect(said(store.getState().conversation?.messages)).toEqual(['assistant: Mine, streamed', 'assistant: Elsewhere']);
    expect(store.getState().activeRunId).toBeNull();
    store.applyAiEvent({ runId: 'r_mine', conversationId: 'c_shown', kind: 'status', status: 'running', mode: 'edit' });
    expect(store.getState()).toMatchObject({ activeRunId: 'r_mine', runConversationId: 'c_shown' });
    store.setState({ runStatus: null, activeRunId: null, runConversationId: null });
  });

  it('keeps what each request’s working time counts from beside the other requests, until it stops working (#6942)', () => {
    store.setState({ conversation: null, ...store.detachedRun() });
    const clock = (runId: string) => store.getState().aiRuns?.[runId]?.workingSince;
    store.applyAiEvent({
      runId: 'r_clocked',
      conversationId: 'c_one',
      kind: 'status',
      status: 'running',
      mode: 'edit',
      workingSince: 1000
    });
    // Another's status rebuilds the registry, the request holding the app read back from the run fields.
    store.applyAiEvent({
      runId: 'r_clocked_ask',
      conversationId: 'c_two',
      kind: 'status',
      status: 'running',
      mode: 'ask',
      workingSince: 2000
    });
    expect([clock('r_clocked'), clock('r_clocked_ask')]).toEqual([1000, 2000]);
    store.applyAiEvent({ runId: 'r_clocked', conversationId: 'c_one', kind: 'status', status: 'awaiting-input', mode: 'edit' });
    expect([clock('r_clocked'), clock('r_clocked_ask')]).toEqual([undefined, 2000]);
    for (const [runId, conversationId] of [
      ['r_clocked', 'c_one'],
      ['r_clocked_ask', 'c_two']
    ])
      store.applyAiEvent({ runId, conversationId, kind: 'status', status: 'cancelled', mode: 'edit' });
    expect(store.getState().aiRuns).toEqual({});
  });

  it('shows a request waiting its turn only in its own thread, holding nothing, and ends it quietly if cancelled (#5169)', () => {
    const shown: Conversation = { id: 'c_shown', title: 'Shown', createdAt: '2026-11-24T00:00:00.000Z', messages: [] };
    const state = () => store.getState() as ChatState & { aiOutcome?: unknown };
    store.setState({ conversation: shown, aiOutcome: null, ...store.detachedRun() } as Partial<ChatState>);
    // An edit holds the project in another thread; one sent here waits behind it.
    store.applyAiEvent({ runId: 'r_going', conversationId: 'c_other', kind: 'status', status: 'running', mode: 'edit' });
    store.applyAiEvent({ runId: 'r_waits', conversationId: 'c_shown', kind: 'status', status: 'queued', mode: 'edit', position: 1 });
    // The app-wide fields still name the one going; the thread on screen shows its own, with its place in line.
    expect(state()).toMatchObject({ runStatus: 'running', activeRunId: 'r_going', runConversationId: 'c_other' });
    expect(store.shownRun(state())).toEqual({ runId: 'r_waits', status: 'queued', mode: 'edit', position: 1 });
    expect(state().aiRuns?.r_waits).toMatchObject({ status: 'queued', position: 1, conversationId: 'c_shown' });

    // With nothing going, one waiting is still not the app's.
    store.applyAiEvent({ runId: 'r_going', conversationId: 'c_other', kind: 'status', status: 'completed', mode: 'edit' });
    expect(state()).toMatchObject({ runStatus: null, activeRunId: null });
    expect(store.shownRun(state())).toMatchObject({ runId: 'r_waits', status: 'queued' });
    store.setState({ aiOutcome: null } as Partial<ChatState>);

    // A request this window never heard of ends in another thread while this one is tracked (a reloaded window): it
    // ends none tracked here, but its thread has something new to read.
    store.setState({ chatUnread: {} } as Partial<ChatState>);
    store.applyAiEvent({ runId: 'r_unheard', conversationId: 'c_third', kind: 'status', status: 'completed', mode: 'edit' });
    expect((state() as unknown as { chatUnread: Record<string, true> }).chatUnread).toEqual({ c_third: true });
    // One the author stopped there has nothing new to read.
    store.applyAiEvent({ runId: 'r_stopped', conversationId: 'c_fourth', kind: 'status', status: 'cancelled', mode: 'ask' });
    expect((state() as unknown as { chatUnread: Record<string, true> }).chatUnread).toEqual({ c_third: true });
    expect(state().aiRuns?.r_waits).toMatchObject({ status: 'queued' });

    // Canceled before it started: it leaves, with no outcome to report, as it never changed anything.
    store.applyAiEvent({ runId: 'r_waits', conversationId: 'c_shown', kind: 'status', status: 'cancelled', mode: 'edit' });
    expect(state().aiRuns).toEqual({});
    expect(store.shownRun(state())).toBeNull();
    expect(state().aiOutcome).toBeNull();
  });
});

describe('a streamed reply is sent as the pieces it gains (#974)', () => {
  const texts = (events: AiEvent[], runId: string) =>
    events
      .filter((e) => e.runId === runId && e.kind === 'text')
      .map((e) => (e.at === undefined ? { text: e.text } : { text: e.text, at: e.at }));

  it('sends each piece once after the text before it, and the whole text again after it was cleared', async () => {
    const { orch, adapter, events, ctx, show, finished } = await setup();
    show((await orch.loadConversations()).active);
    const done = (text: string): ModelEvent => ({ type: 'done', stopReason: 'end', text, toolCalls: [] });
    // An answer that points through labels it never located is sent back once, its text cleared, and asked again.
    adapter.script = [
      [{ type: 'text', delta: 'Open Site styles ' }, { type: 'text', delta: '→ Colors' }, done('Open Site styles → Colors')],
      [{ type: 'text', delta: 'Use the ' }, { type: 'text', delta: 'Inspector' }, { type: 'text', delta: '.' }, done('Use the Inspector.')]
    ];
    const r = await orch.send('Where do I change the hours?', { ...ctx, mode: 'ask' });
    expect(r.ok).toBe(true);
    await finished();
    expect(texts(events, r.runId!)).toEqual([
      { text: 'Open Site styles ' },
      { text: '→ Colors', at: 17 },
      { text: 'Use the ' },
      { text: 'Inspector', at: 8 },
      { text: '.', at: 17 }
    ]);
    // What was sent grows with the answer: every character once.
    const sent = texts(events, r.runId!).reduce((n, e) => n + (e.text ?? '').length, 0);
    expect(sent).toBe('Open Site styles → Colors'.length + 'Use the Inspector.'.length);
    // The second answer linked nothing, so the first one stands (#1949).
    const reply = store.getState().conversation?.messages.at(-1);
    expect(reply?.result?.summary).toBe('Open Site styles → Colors');
  });

  it('puts the pieces together in the panel, and reads the turn from main when one does not follow what is shown', async () => {
    const base = { runId: 'r_live', conversationId: 'c_live' };
    const time = '2026-11-24T00:00:00.000Z';
    const reply: ChatMessage = { id: 'm_reply', role: 'assistant', text: '', time, runId: 'r_live' };
    const shown: Conversation = {
      id: 'c_live',
      title: 'Live',
      createdAt: time,
      messages: [{ id: 'm_q', role: 'user', text: 'Hi', time }, reply]
    };
    store.setState({ conversation: structuredClone(shown), snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    const before = store.getState().conversation!.messages[0];
    store.applyAiEvent({ ...base, kind: 'text', text: 'Hel' });
    store.applyAiEvent({ ...base, kind: 'text', text: 'lo', at: 3 });
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Hi', 'assistant: Hello']);
    // A message that did not change keeps its identity, so it is not rendered again.
    expect(store.getState().conversation!.messages[0]).toBe(before);

    // Main's answers, each held until the test lets it go.
    const answers: Array<(c: Conversation) => void> = [];
    const readConversation = vi.fn(
      (_id: string, _key: string) =>
        new Promise<ConversationState>((resolve) => answers.push((conversation) => resolve({ conversation, runs: [] })))
    );
    const openConversation = vi.fn();
    const w = (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
    // Read by this opening and this conversation's ID, never as whichever thread main has open.
    w.builder.ai = { readConversation, openConversation };
    const asked = (n: number) => until(() => readConversation.mock.calls.length === n, `read ${n} of the conversation`);
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const withText = (text: string, more: Partial<ChatMessage> = {}): Conversation => ({
      ...shown,
      messages: [shown.messages[0], { ...reply, text, ...more }]
    });
    try {
      // A piece after text this window never got (it was reloaded meanwhile) is not placed: main's copy is read instead,
      // without opening anything there, and once at a time.
      store.applyAiEvent({ ...base, kind: 'text', text: 'wor', at: 7 });
      store.applyAiEvent({ ...base, kind: 'text', text: 'ld', at: 10 });
      await asked(1);
      await settle();
      expect(readConversation).toHaveBeenCalledTimes(1);
      expect(readConversation).toHaveBeenCalledWith('c_live', 'w1');
      expect(said(store.getState().conversation?.messages)).toEqual(['user: Hi', 'assistant: Hello']);
      answers[0](withText('Hello, world'));
      await until(() => said(store.getState().conversation?.messages).at(-1) === 'assistant: Hello, world', 'main’s copy to be shown');
      expect(openConversation).not.toHaveBeenCalled();
      // The piece that did not fit while it was read is read for again, after it.
      await asked(2);
      answers[1](withText('Hello, world'));
      await settle();
      expect(readConversation).toHaveBeenCalledTimes(2);
      // The pieces after it follow main's copy.
      store.applyAiEvent({ ...base, kind: 'text', text: '.', at: 12 });
      expect(said(store.getState().conversation?.messages)).toEqual(['user: Hi', 'assistant: Hello, world.']);

      // An answer that arrives after the turn's final message is older than it: the final message stays.
      store.applyAiEvent({ ...base, kind: 'text', text: 'xx', at: 5 });
      await asked(3);
      const final = {
        ...reply,
        text: 'Hello, world.',
        result: { status: 'no-changes' as const, summary: 'Hello, world.', changes: [], validation: [], canUndo: false }
      };
      store.applyAiEvent({ ...base, kind: 'message', message: final });
      answers[2](withText('Hello, wo'));
      await settle();
      expect(store.getState().conversation?.messages).toEqual([shown.messages[0], final]);

      // Nor is an answer about another conversation, or one for another opening of the project, shown.
      const current = store.getState().conversation;
      store.applyAiEvent({ ...base, kind: 'text', text: 'yy', at: 3 });
      await asked(4);
      answers[3]({ ...withText('Elsewhere'), id: 'c_other' });
      await settle();
      expect(store.getState().conversation).toBe(current);
      store.applyAiEvent({ ...base, kind: 'text', text: 'zz', at: 3 });
      await asked(5);
      store.setState({ snapshot: { workspaceKey: 'w2' } } as Partial<ChatState>);
      answers[4](withText('Reopened'));
      await settle();
      expect(store.getState().conversation).toBe(current);

      // Text, whole or a piece, for a turn this window does not show is read from main too. A final message that arrives
      // meanwhile is kept, and main's copy fills in the rest (the request this window never got).
      store.setState({ snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
      store.setState({ conversation: { ...shown, messages: [] } });
      store.applyAiEvent({ ...base, kind: 'text', text: 'Hello' });
      await asked(6);
      store.applyAiEvent({ ...base, kind: 'message', message: final });
      answers[5](withText('Hello'));
      await until(() => store.getState().conversation?.messages.length === 2, 'the turn to be shown');
      expect(store.getState().conversation?.messages).toEqual([shown.messages[0], final]);
    } finally {
      delete w.builder.ai;
      store.setState({ snapshot: null } as Partial<ChatState>);
    }
  });
});

describe('a background run reaches only its own thread (#1124)', () => {
  const time = '2026-11-27T00:00:00.000Z';
  const mine: Conversation = {
    id: 'c_shown',
    title: 'Shown',
    createdAt: time,
    messages: [{ id: 'm_old', role: 'assistant', text: 'Earlier reply', time, runId: 'r_old' }]
  };
  const bg = { runId: 'r_bg', conversationId: 'c_bg' };
  const request: ChatMessage = { id: 'm_bg_q', role: 'user', text: 'Elsewhere', time };
  const turn: ChatMessage = { id: 'm_bg_a', role: 'assistant', text: '', time, runId: 'r_bg' };
  const final: ChatMessage = {
    ...turn,
    text: 'Done there.',
    result: { status: 'no-changes', summary: 'Done there.', changes: [], validation: [], canUndo: false }
  };
  const run = () => store.shownRun(store.getState());
  const ended = (runId: string) => ({ runId, conversationId: 'c_bg', kind: 'status', status: 'completed', mode: 'edit' }) as AiEvent;

  it('keeps status, pieces, its question and its end off the conversation on screen, and the run state its own', async () => {
    store.setState({
      conversation: structuredClone(mine),
      runStatus: null,
      activeRunId: null,
      runConversationId: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    const shown = store.getState().conversation;
    const conversations = vi.fn(() => Promise.resolve({ active: { ...mine, id: 'c_bg' }, list: [] }));
    const w = (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
    w.builder.ai = { conversations };
    try {
      // The request starts in the other thread: its messages, then its status at once, before the model is set up.
      store.applyAiEvent({ ...bg, kind: 'message', message: request });
      store.applyAiEvent({ ...bg, kind: 'message', message: turn });
      store.applyAiEvent({ ...bg, kind: 'status', status: 'preparing', mode: 'edit' });
      // Its status holds the app, but belongs to its own thread: the one on screen has no run to show or stop.
      expect(store.getState()).toMatchObject({ runStatus: 'preparing', activeRunId: 'r_bg', runConversationId: 'c_bg' });
      expect(run()).toBeNull();
      store.applyAiEvent({ ...bg, kind: 'status', status: 'running', mode: 'edit' });
      expect(store.getState()).toMatchObject({ runStatus: 'running', activeRunId: 'r_bg', runMode: 'edit', runConversationId: 'c_bg' });
      expect(run()).toBeNull();
      // Its text, whole or a piece, never lands here, and is never read for from main as if this thread missed it.
      store.applyAiEvent({ ...bg, kind: 'text', text: 'Working' });
      store.applyAiEvent({ ...bg, kind: 'text', text: ' on it', at: 7 });
      // Its question waits there, not here.
      store.applyAiEvent({ ...bg, kind: 'message', message: { ...turn, questions: [{ id: 'q1', text: 'Which page?', choices: [] }] } });
      store.applyAiEvent({ ...bg, kind: 'status', status: 'awaiting-input', mode: 'edit' });
      expect(store.getState().runStatus).toBe('awaiting-input');
      expect(run()).toBeNull();
      expect(store.getState().conversation).toBe(shown);
      // A read for missed text would be under way by now.
      await new Promise((r) => setTimeout(r, 10));
      expect(conversations).not.toHaveBeenCalled();

      // The end of a run that is not the one running never ends it.
      store.applyAiEvent(ended('r_stale'));
      expect(store.getState()).toMatchObject({ runStatus: 'awaiting-input', activeRunId: 'r_bg', runConversationId: 'c_bg' });

      // Its own end does, and its final message, which follows the end, never starts it again.
      store.applyAiEvent(ended('r_bg'));
      store.applyAiEvent({ ...bg, kind: 'message', message: final });
      expect(store.getState()).toMatchObject({ runStatus: null, activeRunId: null, runMode: null, runConversationId: null });
      // Nor does a status it sends after it ended.
      store.applyAiEvent({ ...bg, kind: 'status', status: 'running', mode: 'edit' });
      expect(store.getState()).toMatchObject({ runStatus: null, activeRunId: null, runConversationId: null });
      expect(store.getState().conversation).toBe(shown);
    } finally {
      delete w.builder.ai;
      store.setState({ snapshot: null, runConversationId: null } as Partial<ChatState>);
    }
  });

  it('shows the run in its own thread only, whichever thread is on screen as it goes', () => {
    const next = { runId: 'r_next', conversationId: 'c_bg' };
    const other: Conversation = { id: 'c_bg', title: 'Other', createdAt: time, messages: [request, { ...turn, runId: 'r_next' }] };
    store.setState({
      conversation: structuredClone(other),
      runStatus: null,
      activeRunId: null,
      runConversationId: null
    } as Partial<ChatState>);
    store.applyAiEvent({ ...next, kind: 'status', status: 'running', mode: 'ask' });
    expect(run()).toEqual({ runId: 'r_next', status: 'running', mode: 'ask' });
    store.applyAiEvent({ ...next, kind: 'text', text: 'Read' });
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Elsewhere', 'assistant: Read']);

    // Another thread on screen: the run goes on, but not there.
    store.setState({ conversation: structuredClone(mine) });
    expect(run()).toBeNull();
    expect(store.getState().runStatus).toBe('running');
    // Back on its own thread, it shows again.
    store.setState({ conversation: structuredClone(other) });
    expect(run()?.runId).toBe('r_next');

    // A run its project's closing cut off from its thread (its events tagged with none) shows in no thread.
    store.applyAiEvent({ runId: 'r_next', conversationId: '', kind: 'status', status: 'stopping', mode: 'ask' });
    expect(run()).toBeNull();
    expect(store.getState().runStatus).toBe('stopping');
    store.applyAiEvent({ runId: 'r_next', conversationId: '', kind: 'status', status: 'cancelled', mode: 'ask' });
    expect(store.getState()).toMatchObject({ runStatus: null, activeRunId: null, runConversationId: null });

    // Text that arrives for it after its end, even tagged with its own thread on screen, is no piece of it.
    const after = store.getState().conversation;
    store.applyAiEvent({ ...next, kind: 'text', text: 'Late' });
    expect(store.getState().conversation).toBe(after);
  });
});

describe('a request that ends in another thread leaves it unread (#4546)', () => {
  const at = '2026-12-08T09:00:00.000Z';
  const thread = (id: string): Conversation => ({ id, title: id, createdAt: at, messages: [] });
  const unread = () => (store.getState() as ChatState & { chatUnread: Record<string, true> }).chatUnread;
  const end = (runId: string, conversationId: string, status: RunStatus) => {
    store.applyAiEvent({ runId, conversationId, kind: 'status', status: 'running', mode: 'edit' });
    store.applyAiEvent({ runId, conversationId, kind: 'status', status, mode: 'edit' });
  };

  it('marks a thread whose request ended off screen, and not the one on screen, a stopped one or a detached one', () => {
    store.setState({
      conversation: thread('c_here'),
      runStatus: null,
      activeRunId: null,
      runConversationId: null,
      chatUnread: {}
    } as Partial<ChatState>);
    end('r_unread1', 'c_away', 'completed');
    expect(unread()).toEqual({ c_away: true });
    end('r_unread2', 'c_failed', 'failed');
    end('r_unread3', 'c_here', 'completed');
    end('r_unread4', 'c_stopped', 'cancelled');
    end('r_unread5', '', 'completed');
    expect(unread()).toEqual({ c_away: true, c_failed: true });
    // Shown, it is read.
    store.setState({ conversation: thread('c_away') });
    expect(unread()).toEqual({ c_failed: true });
  });
});

describe('a reloaded window shows the conversation by its ID, with the request running in it (#1123)', () => {
  const w = () => (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
  afterEach(() => {
    delete w().builder.ai;
    store.setState({ snapshot: null } as Partial<ChatState>);
  });

  it('shows a new conversation’s unsaved first turn as it streams, with its status, and follows it to its end', async () => {
    const env = await setup();
    const id = (await env.orch.loadConversations()).active.id;
    const r = await env.orch.send('Write an About page', env.ctx, id);
    await env.streaming();
    // The window reloads: nothing on screen, no status, and the turn has no file yet.
    store.setState({
      conversation: null,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    expect(existsSync(join(env.session.dir, '.siteorigin', 'sessions', 'chat', `${id}.json`))).toBe(false);
    const asked: Array<[string, string]> = [];
    w().builder.ai = {
      readConversation: async (cid: string, key: string) => {
        asked.push([cid, key]);
        return structuredClone(await env.orch.readConversation(cid));
      }
    };
    await store.showConversation({ id, title: 'New conversation', createdAt: '', messages: [] }, 'w1', () => true);
    expect(asked).toEqual([[id, 'w1']]);
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Write an About page', 'assistant: Working on it.']);
    expect(store.getState()).toMatchObject({ runStatus: 'running', activeRunId: r.runId, runMode: 'edit', runConversationId: id });
    expect(store.shownRun(store.getState())?.runId).toBe(r.runId);

    // The rest of the reply lands in it, and the run ends there.
    env.adapter.late = ' Done.';
    env.adapter.release();
    await env.finished();
    expect(store.getState().conversation?.messages.at(-1)).toMatchObject({
      text: 'Working on it. Done.',
      result: { status: 'no-changes' }
    });
    expect(store.getState().runStatus).toBeNull();
  });

  it('a read answered after the run ended never brings it back: the newer status stays, and the final turn is read again', async () => {
    const time = '2026-11-24T00:00:00.000Z';
    const user: ChatMessage = { id: 'm_q', role: 'user', text: 'Hi', time };
    const streaming: ChatMessage = { id: 'm_reply', role: 'assistant', text: 'Hel', time, runId: 'r_live' };
    const final: ChatMessage = {
      ...streaming,
      text: 'Hello.',
      result: { status: 'no-changes', summary: 'Hello.', changes: [], validation: [], canUndo: false }
    };
    const conv = (messages: ChatMessage[]): Conversation => ({ id: 'c_live', title: 'Live', createdAt: time, messages });
    store.setState({
      conversation: null,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    const answers: Array<(s: ConversationState) => void> = [];
    const readConversation = vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve)));
    w().builder.ai = { readConversation };
    const showing = store.showConversation(conv([]), 'w1', () => true);
    await until(() => answers.length === 1, 'the read');
    // Main read the turn mid-reply; before its answer arrives, the run ends and its final turn is sent, with nothing shown.
    store.applyAiEvent({ runId: 'r_live', conversationId: 'c_live', kind: 'status', status: 'no-changes', mode: 'edit' });
    store.applyAiEvent({ runId: 'r_live', conversationId: 'c_live', kind: 'message', message: final });
    answers[0]({
      conversation: conv([user, streaming]),
      runs: [{ runId: 'r_live', status: 'running', mode: 'edit', conversationId: 'c_live' }]
    });
    await showing;
    expect(store.getState()).toMatchObject({ runStatus: null, activeRunId: null });
    // The final turn it missed is read again, as main has it now.
    await until(() => answers.length === 2, 'the read again');
    answers[1]({ conversation: conv([user, final]), runs: [] });
    await until(() => store.getState().conversation?.messages.at(-1)?.text === 'Hello.', 'the final turn');
    expect(store.getState().conversation?.messages).toEqual([user, final]);
    expect(store.getState().runStatus).toBeNull();
  });

  it('keeps text streamed after it shows over the older copy the read again brings', async () => {
    // Its own run ID: an earlier test ended r_live, and pieces of a run that has ended are dropped (#1124).
    const time = '2026-11-24T00:00:00.000Z';
    const user: ChatMessage = { id: 'm_q', role: 'user', text: 'Hi', time };
    const reply = (text: string): ChatMessage => ({ id: 'm_reply', role: 'assistant', text, time, runId: 'r_stream' });
    const conv = (messages: ChatMessage[]): Conversation => ({ id: 'c_live', title: 'Live', createdAt: time, messages });
    store.setState({
      conversation: null,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    const answers: Array<(s: ConversationState) => void> = [];
    w().builder.ai = { readConversation: vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve))) };
    const showing = store.showConversation(conv([]), 'w1', () => true);
    await until(() => answers.length === 1, 'the read');
    // Text arrives while it is read, with nothing to land in; main's answer already has it.
    store.applyAiEvent({ runId: 'r_stream', conversationId: 'c_live', kind: 'text', text: 'Hel' });
    answers[0]({
      conversation: conv([user, reply('Hel')]),
      runs: [{ runId: 'r_stream', status: 'running', mode: 'edit', conversationId: 'c_live' }]
    });
    await showing;
    expect(store.getState()).toMatchObject({ runStatus: 'running', activeRunId: 'r_stream' });
    await until(() => answers.length === 2, 'the read again');
    // The next piece follows what is shown; the read again, taken before it, is older and leaves it.
    store.applyAiEvent({ runId: 'r_stream', conversationId: 'c_live', kind: 'text', text: 'lo', at: 3 });
    answers[1]({
      conversation: conv([user, reply('Hel')]),
      runs: [{ runId: 'r_stream', status: 'running', mode: 'edit', conversationId: 'c_live' }]
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Hi', 'assistant: Hello']);
  });

  it('shows a question waiting for an answer as waiting, and nothing from another opening or a read that failed', async () => {
    const time = '2026-11-24T00:00:00.000Z';
    const asking: Conversation = {
      id: 'c_live',
      title: 'Live',
      createdAt: time,
      messages: [
        {
          id: 'm_reply',
          role: 'assistant',
          text: '',
          time,
          runId: 'r_ask',
          questions: [{ id: 'q_1', text: 'Which page?', choices: ['Home', 'About'] }]
        }
      ]
    };
    store.setState({
      conversation: null,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    w().builder.ai = {
      readConversation: async () => ({
        conversation: asking,
        runs: [{ runId: 'r_ask', status: 'awaiting-input', mode: 'ask', conversationId: 'c_live' }]
      })
    };
    await store.showConversation({ ...asking, messages: [] }, 'w1', () => true);
    expect(store.getState()).toMatchObject({
      conversation: asking,
      runStatus: 'awaiting-input',
      activeRunId: 'r_ask',
      runMode: 'ask',
      runConversationId: 'c_live'
    });
    // Restored in its own thread, so the run shows there with its answer box (#1124).
    expect(store.shownRun(store.getState())).toEqual({ runId: 'r_ask', status: 'awaiting-input', mode: 'ask' });
    // The canvas's notice leaves only while the AI column shows, on that thread (#1328, #2895): whatever the dock shows.
    const view = (p: Partial<ChatState>) => store.questionShownInChat({ ...store.getState(), ...p });
    expect(view({ aiOpen: true, dockOpen: true, rightTab: 'inspect' })).toBe(true);
    expect(view({ aiOpen: true, dockOpen: false })).toBe(true);
    expect(view({ aiOpen: false, dockOpen: true })).toBe(false);
    expect(view({ aiOpen: true, runConversationId: 'c_other' })).toBe(false);
    expect(view({ aiOpen: true, runStatus: 'running' })).toBe(false);
    // The status can land before the question's message: the notice stays until the card exists.
    expect(view({ aiOpen: true, conversation: { ...asking, messages: [] } as Conversation })).toBe(false);
    // The composer answers it again.
    const s = store.getState();
    expect(waitingQuestion(s.conversation, s.activeRunId, s.runStatus)).toMatchObject({
      runId: 'r_ask',
      messageId: 'm_reply',
      question: { id: 'q_1' }
    });

    // A restore overtaken by a newer one, or by another opening, shows nothing.
    store.setState({ conversation: null, runStatus: null, activeRunId: null, runMode: null });
    await store.showConversation({ ...asking, messages: [] }, 'w1', () => false);
    await store.showConversation({ ...asking, messages: [] }, 'w0', () => true);
    expect(store.getState()).toMatchObject({ conversation: null, runStatus: null });

    // One that cannot be read shows what the restore had, with no run.
    w().builder.ai = { readConversation: async () => Promise.reject(new Error('The project changed, so the conversation was not read.')) };
    await store.showConversation({ ...asking, messages: [] }, 'w1', () => true);
    expect(store.getState()).toMatchObject({ conversation: { id: 'c_live', messages: [] }, runStatus: null });
  });
});

describe('conversations switch while a request goes on in its own (#1125)', () => {
  const w = () => (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
  afterEach(() => {
    delete w().builder.ai;
    store.setState({ snapshot: null } as Partial<ChatState>);
  });
  /** The bridge to a real assistant, every answer copied across it as the renderer receives it. */
  const bridge = (orch: Orchestrator) => ({
    openConversation: async (id: string) => structuredClone(await orch.openConversation(id)),
    newConversation: async () => structuredClone(await orch.newConversation()),
    readConversation: async (id: string) => structuredClone(await orch.readConversation(id))
  });

  it('back in a thread whose request ended while it opened, shows its final turn once, from main', async () => {
    const env = await setup();
    const ai = bridge(env.orch);
    w().builder.ai = ai;
    const id = (await env.orch.loadConversations()).active.id;
    store.setState({ conversation: structuredClone(env.orch.conversation!), snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    await env.orch.send('Write an About page', env.ctx, id);
    await env.streaming();
    // A new conversation while it runs: the request goes on, shown in neither its text nor its status here.
    expect(await store.openThread(ai.newConversation(), 'w1')).toBe(true);
    const blank = store.getState().conversation!;
    expect(blank.id).not.toBe(id);
    expect(store.getState()).toMatchObject({ runStatus: 'running', runConversationId: id });
    expect(store.shownRun(store.getState())).toBeNull();
    // Earlier conversations picks the running thread: main answers mid-reply, and before that answer shows, the request
    // ends and sends its end and final turn, which land nowhere (another thread is on screen).
    const reply = await ai.openConversation(id);
    expect(reply.messages.at(-1)?.result).toBeUndefined();
    env.adapter.late = ' Done.';
    env.adapter.release();
    await env.finished();
    expect(store.getState().conversation).toBe(blank);
    expect(await store.openThread(Promise.resolve(reply), 'w1')).toBe(true);
    // Read again as main has it (its save queued ahead of the read): the final turn, once, and nothing running.
    const shown = store.getState().conversation!;
    expect(shown.id).toBe(id);
    expect(said(shown.messages)).toEqual(['user: Write an About page', 'assistant: Working on it. Done.']);
    expect(shown.messages[1].result).toMatchObject({ status: 'no-changes' });
    expect(store.getState()).toMatchObject({ runStatus: null, activeRunId: null });
    // Main has that thread open again: the next message goes on in it.
    expect(env.orch.conversation?.id).toBe(id);
  });

  it('a window reloaded on another thread knows the request holds the app, and goes back to its question', async () => {
    const env = await setup();
    const ai = bridge(env.orch);
    w().builder.ai = ai;
    const id = (await env.orch.loadConversations()).active.id;
    const r = await env.orch.send('Write an About page', env.ctx, id);
    await env.streaming();
    const other = await env.orch.newConversation();
    // Reloaded on the new thread: nothing on screen, no status (none is sent until it changes).
    store.setState({
      conversation: null,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    await store.showConversation(structuredClone(other), 'w1', () => true);
    expect(store.getState()).toMatchObject({
      conversation: { id: other.id },
      runStatus: 'running',
      activeRunId: r.runId,
      runMode: 'edit',
      runConversationId: id
    });
    expect(store.shownRun(store.getState())).toBeNull();
    // Its way back opens its thread in main and shows it with its run.
    expect(await store.openRunThread()).toBe(true);
    expect(store.getState().conversation?.id).toBe(id);
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Write an About page', 'assistant: Working on it.']);
    expect(store.shownRun(store.getState())).toEqual({ runId: r.runId, status: 'running', mode: 'edit' });
    expect(env.orch.conversation?.id).toBe(id);
    await env.finish();
  });

  it('a read for the thread on screen that a switch overtook never replaces what the switch showed', async () => {
    const time = '2026-11-27T00:00:00.000Z';
    const user: ChatMessage = { id: 'm_cq', role: 'user', text: 'Hi', time };
    const reply = (text: string, more: Partial<ChatMessage> = {}): ChatMessage => ({
      id: 'm_cr',
      role: 'assistant',
      text,
      time,
      runId: 'r_cu',
      ...more
    });
    const a = (m: ChatMessage): Conversation => ({ id: 'c_a', title: 'A', createdAt: time, messages: [user, m] });
    const b: Conversation = { id: 'c_b', title: 'B', createdAt: time, messages: [] };
    const answers: Array<(s: ConversationState) => void> = [];
    w().builder.ai = { readConversation: vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve))) };
    store.setState({ conversation: a(reply('Hel')), snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    // A piece that does not follow what is shown: main's copy is read for.
    store.applyAiEvent({ runId: 'r_cu', conversationId: 'c_a', kind: 'text', text: 'xx', at: 9 });
    await until(() => answers.length === 1, 'the read');
    // Left for B and back, the request having ended meanwhile: its final turn shows.
    const final = a(reply('Hello.', { result: { status: 'no-changes', summary: 'Hello.', changes: [], validation: [], canUndo: false } }));
    expect(await store.openThread(Promise.resolve(b), 'w1')).toBe(true);
    expect(await store.openThread(Promise.resolve(final), 'w1')).toBe(true);
    // The read from before the switch answers with the turn mid-reply: it is older, and is dropped.
    answers[0]({ conversation: a(reply('Hel lo')), runs: [] });
    await new Promise((r) => setTimeout(r, 10));
    expect(said(store.getState().conversation?.messages)).toEqual(['user: Hi', 'assistant: Hello.']);
  });

  it('the way back to the run’s thread is a switch of its own, even while that thread is on screen', async () => {
    const time = '2026-11-27T00:00:00.000Z';
    const a: Conversation = { id: 'c_a', title: 'A', createdAt: time, messages: [] };
    const b: Conversation = { id: 'c_b', title: 'B', createdAt: time, messages: [] };
    let answerB!: (c: Conversation) => void;
    const openConversation = vi.fn((id: string) => (id === 'c_b' ? new Promise<Conversation>((r) => (answerB = r)) : Promise.resolve(a)));
    w().builder.ai = { openConversation };
    store.setState({
      conversation: a,
      runStatus: 'awaiting-input',
      activeRunId: 'r_way',
      runMode: 'edit',
      runConversationId: 'c_a',
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
    // B is still loading when Answer asks for the run's thread, which is the one on screen.
    const toB = store.openThread(openConversation('c_b'), 'w1');
    expect(await store.openRunThread()).toBe(true);
    expect(openConversation.mock.calls.map((c) => c[0])).toEqual(['c_b', 'c_a']);
    answerB(b);
    expect(await toB).toBe(false);
    expect(store.getState().conversation?.id).toBe('c_a');
    store.setState({ runStatus: null, activeRunId: null, runMode: null, runConversationId: null });
  });

  it('shows only the latest switch: one answered after it, or after the project changed, shows nothing', async () => {
    const time = '2026-11-27T00:00:00.000Z';
    const a: Conversation = { id: 'c_a', title: 'A', createdAt: time, messages: [] };
    const b: Conversation = { id: 'c_b', title: 'B', createdAt: time, messages: [] };
    store.setState({ conversation: null, snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    let answerA!: (c: Conversation) => void;
    const slow = store.openThread(new Promise<Conversation>((r) => (answerA = r)), 'w1');
    expect(await store.openThread(Promise.resolve(b), 'w1')).toBe(true);
    answerA(a);
    expect(await slow).toBe(false);
    expect(store.getState().conversation?.id).toBe('c_b');
    // An overtaken switch that fails says nothing; the latest one's failure is the caller's to say.
    let failA!: (e: Error) => void;
    const failing = store.openThread(new Promise<Conversation>((_, f) => (failA = f)), 'w1');
    expect(await store.openThread(Promise.resolve(a), 'w1')).toBe(true);
    failA(new Error('Unknown conversation.'));
    expect(await failing).toBe(false);
    await expect(store.openThread(Promise.reject(new Error('Unknown conversation.')), 'w1')).rejects.toThrow('Unknown conversation.');
    // Another opening by the time it answers.
    expect(await store.openThread(Promise.resolve(b), 'w0')).toBe(false);
    expect(store.getState().conversation?.id).toBe('c_a');
  });
});

describe('the conversation main follows as History puts its design on the site (#5397)', () => {
  const w = () => (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
  const time = '2026-12-10T00:00:00.000Z';
  const a: Conversation = { id: 'c_a', title: 'A', createdAt: time, messages: [] };
  const b: Conversation = { id: 'c_b', title: 'B', createdAt: time, messages: [] };
  const c: Conversation = { id: 'c_c', title: 'C', createdAt: time, messages: [] };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('shows what main shows once its moves are done, and only in the opening it is for', async () => {
    const shownConversation = vi.fn(async (key: string) => (key === 'w1' ? a : Promise.reject(new Error('The project changed.'))));
    w().builder.ai = { shownConversation };
    store.setState({ conversation: b, snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    store.followSite({ workspaceKey: 'w0' });
    await settle();
    expect(shownConversation).not.toHaveBeenCalled();
    expect(store.getState().conversation?.id).toBe('c_b');
    store.followSite({ workspaceKey: 'w1' });
    await settle();
    expect(shownConversation.mock.calls).toEqual([['w1']]);
    expect(store.getState().conversation?.id).toBe('c_a');
  });

  it('gives way to a move asked for after it, and overtakes one asked for before it', async () => {
    let answer!: (c: Conversation) => void;
    w().builder.ai = { shownConversation: vi.fn(() => new Promise<Conversation>((r) => (answer = r))) };
    store.setState({ conversation: b, snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    // Asked for before: main answered it before what it shows after its moves, which shows.
    let answerC!: (c: Conversation) => void;
    const toC = store.openThread(new Promise<Conversation>((r) => (answerC = r)), 'w1');
    store.followSite({ workspaceKey: 'w1' });
    answerC(c);
    expect(await toC).toBe(false);
    answer(a);
    await settle();
    expect(store.getState().conversation?.id).toBe('c_a');
    // Asked for after: it is newer than what main showed when the follow was answered.
    store.followSite({ workspaceKey: 'w1' });
    expect(await store.openThread(Promise.resolve(c), 'w1')).toBe(true);
    answer(a);
    await settle();
    expect(store.getState().conversation?.id).toBe('c_c');
    // Overtaken by a move main refuses: main is asked again, and what it shows shows.
    let calls = 0;
    w().builder.ai = { shownConversation: vi.fn(async () => (++calls, a)) };
    store.followSite({ workspaceKey: 'w1' });
    await expect(store.openThread(Promise.reject(new Error('Unknown conversation.')), 'w1')).rejects.toThrow();
    await settle();
    expect([calls, store.getState().conversation?.id]).toEqual([2, 'c_a']);
    // Overtaken while it reads a thread whose request is still going, by a move main refuses: main is asked again.
    const running: Conversation = {
      ...a,
      messages: [{ id: 'm1', role: 'assistant', text: '', time, runId: 'r_going' } as Conversation['messages'][number]]
    };
    let reads = 0;
    w().builder.ai = {
      shownConversation: vi.fn(async () => (++reads, running)),
      readConversation: vi.fn(() => new Promise(() => undefined))
    };
    store.followSite({ workspaceKey: 'w1' });
    await settle();
    await expect(store.openThread(Promise.reject(new Error('Unknown conversation.')), 'w1')).rejects.toThrow();
    await settle();
    expect(reads).toBe(2);
    // Not when a newer move began after the refusal: that one shows what main shows.
    reads = 0;
    w().builder.ai = { shownConversation: vi.fn(async () => (++reads, a)) };
    store.followSite({ workspaceKey: 'w1' });
    const refusal = Promise.reject(new Error('Unknown conversation.'));
    const refused = store.openThread(refusal, 'w1');
    let newer: Promise<boolean> | null = null;
    // Begun as the refusal is heard, before main could be asked again.
    void refusal.catch(() => (newer = store.openThread(Promise.resolve(c), 'w1')));
    await refused.catch(() => undefined);
    expect(await newer).toBe(true);
    await settle();
    expect([reads, store.getState().conversation?.id]).toEqual([1, 'c_c']);
    // A follow main can't answer (the project changed) shows nothing and says nothing.
    w().builder.ai = { shownConversation: vi.fn(() => Promise.reject(new Error('The project changed.'))) };
    store.setState({ conversation: c } as Partial<ChatState>);
    store.followSite({ workspaceKey: 'w1' });
    await settle();
    expect(store.getState().conversation?.id).toBe('c_c');
  });
});

describe('a page the author asked Chat to go to (#1357)', () => {
  const conv = (id: string): Conversation => ({ id, title: '', messages: [], createdAt: '', updatedAt: '' }) as unknown as Conversation;
  const state = createStarterState('business', 'Pages', false);
  const about = Object.values(state.pages).find((p) => p.title === 'About')!;
  const opened: string[] = [];
  const event = (over: Partial<AiEvent> = {}): AiEvent => ({
    runId: 'r1',
    conversationId: 'c1',
    kind: 'open-page',
    pageId: about.id,
    ...over
  });
  const prime = (over: Record<string, unknown> = {}) => {
    opened.length = 0;
    store.setPageOpener((id) => opened.push(id));
    store.setState({
      conversation: conv('c1'),
      activeRunId: 'r1',
      runStatus: 'running',
      snapshot: { state },
      ...over
    } as Partial<ChatState>);
  };
  afterEach(() => store.setState({ snapshot: null } as Partial<ChatState>));

  it('opens the page while its request runs in the conversation on screen', () => {
    prime();
    store.applyAiEvent(event());
    expect(opened).toEqual([about.id]);
  });

  it('moves nothing for another conversation, a request that is not running, or a page the site no longer has', () => {
    prime();
    store.applyAiEvent(event({ conversationId: 'c2' }));
    store.applyAiEvent(event({ runId: 'r0' }));
    store.applyAiEvent(event({ pageId: 'pg_gone' }));
    store.applyAiEvent(event({ conversationId: '' }));
    expect(opened).toEqual([]);
    prime({ activeRunId: null, runStatus: null });
    store.applyAiEvent(event());
    expect(opened).toEqual([]);
  });

  it('moves nothing once its request has ended', () => {
    prime();
    store.applyAiEvent({ runId: 'r1', conversationId: 'c1', kind: 'status', status: 'no-changes', mode: 'ask' });
    store.applyAiEvent(event());
    expect(opened).toEqual([]);
  });
});

describe('an entry, a section or an editor view the author asked Chat to open (#1406)', () => {
  const conv = (id: string): Conversation => ({ id, title: '', messages: [], createdAt: '', updatedAt: '' }) as unknown as Conversation;
  const state = createStarterState('business', 'Views', false);
  state.collections = {
    journal: { settings: { id: 'journal', name: 'Journal' }, entries: { en_one: { id: 'en_one', title: 'One', slug: 'one' } } }
  } as never;
  const home = state.pages[state.site.homePageId];
  const section: EditorOpening = {
    kind: 'section',
    pageId: home.id,
    ref: { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] }
  };
  const entry: EditorOpening = { kind: 'entry', collectionId: 'journal', entryId: 'en_one' };
  const opened: Array<{ opening: EditorOpening; still: () => boolean }> = [];
  const event = (opening: EditorOpening, over: Partial<AiEvent> = {}): AiEvent => ({
    runId: 'r1',
    conversationId: 'c1',
    kind: 'open-editor',
    opening,
    ...over
  });
  const prime = (over: Record<string, unknown> = {}) => {
    opened.length = 0;
    store.setEditorOpener((opening, still) => opened.push({ opening, still }));
    store.setState({
      conversation: conv('c1'),
      activeRunId: 'r1',
      runStatus: 'running',
      snapshot: { state, workspaceKey: 'w1' },
      ...over
    } as Partial<ChatState>);
  };
  afterEach(() => store.setState({ snapshot: null } as Partial<ChatState>));

  it('opens it while its request runs in the conversation on screen', () => {
    prime();
    store.applyAiEvent(event(entry));
    store.applyAiEvent(event(section));
    store.applyAiEvent(event({ kind: 'view', view: 'share' }));
    expect(opened.map((o) => o.opening)).toEqual([entry, section, { kind: 'view', view: 'share' }]);
  });

  it('opens nothing for another conversation, another request, or an entry or section the site no longer has', () => {
    prime();
    store.applyAiEvent(event(entry, { conversationId: 'c2' }));
    store.applyAiEvent(event(entry, { runId: 'r0' }));
    store.applyAiEvent(event({ ...entry, entryId: 'en_gone' }));
    store.applyAiEvent(event({ ...section, ref: { ...section.ref, nodeId: 'n_gone' } } as EditorOpening));
    store.applyAiEvent(event({ ...section, pageId: 'pg_gone' } as EditorOpening));
    // The shared footer, on a page that has stopped showing it.
    const footer = state.site.shell.footer.rootIds[0];
    const hidden = structuredClone(state);
    hidden.pages[home.id].showFooter = false;
    store.setState({ snapshot: { state: hidden, workspaceKey: 'w1' } } as Partial<ChatState>);
    store.applyAiEvent(
      event({ kind: 'section', pageId: home.id, ref: { owner: { kind: 'shell', id: 'footer' }, instancePath: [], nodeId: footer } })
    );
    expect(opened).toEqual([]);
    store.setState({ snapshot: { state, workspaceKey: 'w1' } } as Partial<ChatState>);
    store.applyAiEvent(
      event({ kind: 'section', pageId: home.id, ref: { owner: { kind: 'shell', id: 'footer' }, instancePath: [], nodeId: footer } })
    );
    expect(opened).toHaveLength(1);
  });

  it('stops holding once the author moves on while the opening waits (another thread, the request ended, another project)', () => {
    prime();
    store.applyAiEvent(event(entry));
    const [{ still }] = opened;
    expect(still()).toBe(true);
    store.setState({ conversation: conv('c2') } as Partial<ChatState>);
    expect(still()).toBe(false);
    store.setState({ conversation: conv('c1'), activeRunId: null } as Partial<ChatState>);
    expect(still()).toBe(false);
    store.setState({ activeRunId: 'r1', snapshot: { state, workspaceKey: 'w2' } } as Partial<ChatState>);
    expect(still()).toBe(false);
    // Stop pressed: the request still names itself the active one while it stops, and opens nothing more.
    store.setState({ snapshot: { state, workspaceKey: 'w1' }, runStatus: 'stopping' } as Partial<ChatState>);
    expect(still()).toBe(false);
    store.setState({ runStatus: 'running' } as Partial<ChatState>);
    expect(still()).toBe(true);
  });
});

describe('the editor tracks each request by its own ID (#5167)', () => {
  const at = '2026-12-09T09:00:00.000Z';
  const thread = (id: string, messages: ChatMessage[] = []): Conversation => ({ id, title: id, createdAt: at, messages });
  const status = (runId: string, conversationId: string, s: RunStatus, mode: ChatMode = 'edit') =>
    store.applyAiEvent({ runId, conversationId, kind: 'status', status: s, mode });
  const outcome = () => (store.getState() as ChatState & { aiOutcome: { run: RunStatus | null; runId?: string } | null }).aiOutcome;
  const reset = () =>
    store.setState({
      conversation: thread('c_here'),
      aiRuns: {},
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      aiOutcome: null,
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);
  const w = () => (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
  afterEach(() => {
    delete w().builder.ai;
  });

  it('ends only the request a status names, and shows the one holding the app', () => {
    reset();
    // A question first, then an edit: the edit holds the app, whichever started first.
    status('r_reg_ask', 'c_b', 'running', 'ask');
    status('r_reg_edit', 'c_a', 'running');
    expect(Object.keys(store.getState().aiRuns!)).toEqual(['r_reg_ask', 'r_reg_edit']);
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_edit', runMode: 'edit', runConversationId: 'c_a', runStatus: 'running' });
    // The question's end leaves the edit as it was.
    status('r_reg_ask', 'c_b', 'no-changes', 'ask');
    expect(store.getState().aiRuns).toEqual({
      r_reg_edit: { runId: 'r_reg_edit', status: 'running', mode: 'edit', conversationId: 'c_a' }
    });
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_edit', runStatus: 'running' });
    expect(outcome()).toBeNull();
    // An end the window never saw start ends nothing it tracks, and is no outcome.
    status('r_reg_unseen', 'c_a', 'failed');
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_edit', runStatus: 'running' });
    expect(outcome()).toBeNull();
    status('r_reg_edit', 'c_a', 'completed');
    expect(store.getState()).toMatchObject({ aiRuns: {}, activeRunId: null, runStatus: null, runConversationId: null });
    expect(outcome()).toEqual({ run: 'completed', runId: 'r_reg_edit' });

    // With the edit ending first, the question still going is the one the app shows.
    status('r_reg_edit2', 'c_a', 'running');
    status('r_reg_ask2', 'c_b', 'awaiting-input', 'ask');
    status('r_reg_edit2', 'c_a', 'cancelled');
    expect(store.getState()).toMatchObject({
      activeRunId: 'r_reg_ask2',
      runMode: 'ask',
      runStatus: 'awaiting-input',
      runConversationId: 'c_b'
    });
    // A project closing files every request still going in no thread, each ending alone.
    status('r_reg_ask3', 'c_c', 'running', 'ask');
    store.setState(store.detachedRun());
    expect(store.getState().aiRuns).toEqual({
      r_reg_ask2: expect.objectContaining({ conversationId: '' }),
      r_reg_ask3: expect.objectContaining({ conversationId: '' })
    });
    expect(store.getState().runConversationId).toBe('');
    status('r_reg_ask2', '', 'cancelled', 'ask');
    expect(store.getState().aiRuns).toEqual({ r_reg_ask3: expect.objectContaining({ conversationId: '' }) });
    status('r_reg_ask3', '', 'cancelled', 'ask');
    expect(store.getState().aiRuns).toEqual({});
  });

  it('lands each request’s text on its own turn, even two in one thread', () => {
    reset();
    const turn = (id: string, runId: string, text: string): ChatMessage => ({ id, role: 'assistant', text, time: at, runId });
    store.setState({ conversation: thread('c_two', [turn('m_1', 'r_reg_t1', 'Hel'), turn('m_2', 'r_reg_t2', 'Wor')]) });
    status('r_reg_t1', 'c_two', 'running', 'ask');
    status('r_reg_t2', 'c_two', 'running', 'ask');
    store.applyAiEvent({ runId: 'r_reg_t1', conversationId: 'c_two', kind: 'text', text: 'lo', at: 3 });
    store.applyAiEvent({ runId: 'r_reg_t2', conversationId: 'c_two', kind: 'text', text: 'ld', at: 3 });
    expect(said(store.getState().conversation?.messages)).toEqual(['assistant: Hello', 'assistant: World']);
  });

  it('takes from a read only the requests whose status it has not heard since, and never one that has ended', async () => {
    reset();
    status('r_reg_a', 'c_live', 'running');
    status('r_reg_b', 'c_b', 'running', 'ask');
    const answers: Array<(s: ConversationState) => void> = [];
    w().builder.ai = { readConversation: vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve))) };
    const showing = store.showConversation(thread('c_live'), 'w1', () => true);
    await until(() => answers.length === 1, 'the read');
    // While it is read, one request ends and another asks: what the read says of either is older.
    status('r_reg_a', 'c_live', 'completed');
    status('r_reg_b', 'c_b', 'awaiting-input', 'ask');
    answers[0]({
      conversation: thread('c_live'),
      runs: [
        { runId: 'r_reg_a', status: 'running', mode: 'edit', conversationId: 'c_live' },
        { runId: 'r_reg_b', status: 'running', mode: 'ask', conversationId: 'c_b' },
        { runId: 'r_reg_c', status: 'running', mode: 'ask', conversationId: 'c_c' }
      ]
    });
    await showing;
    // The one it had not heard of is tracked from the read; the others stay as their own statuses left them.
    expect(store.getState().aiRuns).toEqual({
      r_reg_b: { runId: 'r_reg_b', status: 'awaiting-input', mode: 'ask', conversationId: 'c_b' },
      r_reg_c: { runId: 'r_reg_c', status: 'running', mode: 'ask', conversationId: 'c_c' }
    });
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_b', runStatus: 'awaiting-input' });
  });

  it('shows a request being stopped and kept as such until it ends or is undone, and holds what was queued behind it (#6943)', () => {
    reset();
    const keeping = (s: RunStatus) =>
      store.applyAiEvent({ runId: 'r_keep', conversationId: 'c_here', kind: 'status', status: s, mode: 'edit', keeping: true });
    const queue = { afterRunId: 'r_keep', asked: 0, items: [{ id: 'q1', text: 'Next', context: {}, recipient: null }] };
    store.setState({ chatQueue: { c_here: queue } } as unknown as Partial<ChatState>);
    status('r_keep', 'c_here', 'running');
    expect(store.getState()).toMatchObject({ runKeeping: false, chatQueue: { c_here: queue } });
    keeping('running');
    expect(store.getState()).toMatchObject({ runKeeping: true, runStatus: 'running' });
    expect(store.shownRun(store.getState())).toMatchObject({ runId: 'r_keep', keeping: true });
    expect((store.getState() as unknown as { chatQueue: Record<string, { paused?: string }> }).chatQueue.c_here.paused).toBe(
      'You stopped the request before it.'
    );
    keeping('validating');
    expect(store.getState().aiRuns).toEqual({
      r_keep: { runId: 'r_keep', status: 'validating', mode: 'edit', conversationId: 'c_here', keeping: true }
    });
    // Stop and undo after it: undoing, no longer keeping.
    status('r_keep', 'c_here', 'stopping');
    expect(store.getState()).toMatchObject({ runKeeping: false, runStatus: 'stopping' });
    status('r_keep', 'c_here', 'cancelled');
    expect(store.getState()).toMatchObject({ runKeeping: false, runStatus: null });
    store.setState({ chatQueue: {} } as unknown as Partial<ChatState>);
  });

  it('learns from a read that a request is being stopped and kept, when the event saying so was missed (#6943)', async () => {
    reset();
    status('r_keep_read', 'c_live', 'validating');
    expect(store.getState()).toMatchObject({ runKeeping: false, runStatus: 'validating' });
    const run = { runId: 'r_keep_read', status: 'validating' as const, mode: 'edit' as const, conversationId: 'c_live', keeping: true };
    w().builder.ai = { readConversation: vi.fn(() => Promise.resolve({ conversation: thread('c_live'), runs: [run] })) };
    await store.showConversation(thread('c_live'), 'w1', () => true);
    await until(() => store.getState().runKeeping === true, 'the read to say it is keeping');
    status('r_keep_read', 'c_live', 'partial');
  });

  it('lets go of a request main no longer has once a read says so, unless its status came while it was read', async () => {
    reset();
    // One whose project closed while it ended, its end heard by no window (one joined to another computer's session).
    status('r_reg_lost', 'c_old', 'running');
    store.setState(store.detachedRun());
    // One that ended before the read: a read that still has it never brings it back.
    status('r_reg_over', 'c_live', 'running', 'ask');
    status('r_reg_over', 'c_live', 'no-changes', 'ask');
    // One still ending from the project before, as main has it.
    status('r_reg_left', '', 'stopping', 'ask');
    const answers: Array<(s: ConversationState) => void> = [];
    w().builder.ai = { readConversation: vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve))) };
    const showing = store.showConversation(thread('c_live'), 'w1', () => true);
    await until(() => answers.length === 1, 'the read');
    // One that starts while it is read is newer than the read, which may not have it.
    status('r_reg_new', 'c_live', 'running');
    answers[0]({
      conversation: thread('c_live'),
      runs: [
        { runId: 'r_reg_over', status: 'running', mode: 'ask', conversationId: 'c_live' },
        { runId: 'r_reg_left', status: 'stopping', mode: 'ask', conversationId: '' }
      ]
    });
    await showing;
    expect(store.getState().aiRuns).toEqual({
      r_reg_left: { runId: 'r_reg_left', status: 'stopping', mode: 'ask', conversationId: '' },
      r_reg_new: { runId: 'r_reg_new', status: 'running', mode: 'edit', conversationId: 'c_live' }
    });
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_new', runConversationId: 'c_live' });

    // A read that fails says nothing of what main has: every request shown stays.
    w().builder.ai = { readConversation: vi.fn(() => Promise.reject(new Error('gone'))) };
    await store.showConversation(thread('c_live'), 'w1', () => true);
    expect(Object.keys(store.getState().aiRuns!).sort()).toEqual(['r_reg_left', 'r_reg_new']);
    // Nor does a read of another opening's, answered after the project changed.
    w().builder.ai = { readConversation: vi.fn(() => Promise.resolve({ conversation: thread('c_live'), runs: [] })) };
    await store.showConversation(thread('c_live'), 'w0', () => true);
    expect(Object.keys(store.getState().aiRuns!).sort()).toEqual(['r_reg_left', 'r_reg_new']);
    // Main having neither, the app is free again.
    await store.showConversation(thread('c_live'), 'w1', () => true);
    expect(store.getState()).toMatchObject({ aiRuns: {}, activeRunId: null, runStatus: null });
  });

  it('ends a request a read let go of as its own when its end arrives after the read', async () => {
    reset();
    status('r_reg_late', 'c_live', 'running');
    store.setState({
      heldEdits: [{ id: 'h_1', phase: 'waiting', text: 'x', waitsForEnd: true, note: 'Waiting.' }]
    } as unknown as Partial<ChatState>);
    const answers: Array<(s: ConversationState) => void> = [];
    w().builder.ai = { readConversation: vi.fn(() => new Promise<ConversationState>((resolve) => answers.push(resolve))) };
    const showing = store.showConversation(thread('c_live'), 'w1', () => true);
    await until(() => answers.length === 1, 'the read');
    // Main ended the edit and took a question after it; its read reaches the window before the edit's end does.
    answers[0]({ conversation: thread('c_live'), runs: [{ runId: 'r_reg_next', status: 'running', mode: 'ask', conversationId: 'c_b' }] });
    await showing;
    expect(Object.keys(store.getState().aiRuns!)).toEqual(['r_reg_next']);
    status('r_reg_late', 'c_live', 'completed');
    // Still the edit's end: its outcome shows, and the edit held for it is free; the question goes on.
    expect(outcome()).toEqual({ run: 'completed', runId: 'r_reg_late' });
    expect((store.getState() as unknown as { heldEdits: Array<{ waitsForEnd?: boolean }> }).heldEdits[0].waitsForEnd).toBeUndefined();
    expect(store.getState()).toMatchObject({ activeRunId: 'r_reg_next', runStatus: 'running' });
    store.setState({ heldEdits: [] } as unknown as Partial<ChatState>);
  });
});

describe('how each conversation’s last request ended is kept, for its branch’s artboard (#5402)', () => {
  const at = '2026-12-10T09:00:00.000Z';
  const thread = (id: string): Conversation => ({ id, title: id, createdAt: at, messages: [] });
  type End = { runId: string; status: RunStatus; summary?: string };
  const ends = () => (store.getState() as ChatState & { aiRunEnds: Record<string, End> }).aiRunEnds;
  const status = (runId: string, conversationId: string, s: RunStatus, target?: 'draft', mode: ChatMode = 'edit') =>
    store.applyAiEvent({ runId, conversationId, kind: 'status', status: s, mode, ...(target ? { target } : {}) });
  const result = (runId: string, conversationId: string, s: RunStatus, summary: string, incomplete = false) =>
    store.applyAiEvent({
      runId,
      conversationId,
      kind: 'message',
      message: {
        id: `m_${runId}`,
        role: 'assistant',
        text: '',
        time: at,
        runId,
        result: { status: s, summary, changes: [], validation: [], canUndo: false, ...(incomplete ? { incomplete: true } : {}) }
      }
    });
  const reset = () =>
    store.setState({
      conversation: thread('c_here'),
      aiRuns: {},
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      aiRunEnds: {},
      chatUnread: {},
      snapshot: { workspaceKey: 'w1' }
    } as Partial<ChatState>);

  it('keeps each request’s end and its reason by conversation, until another is filed there or the opening changes', () => {
    reset();
    status('r_end1', 'c_a', 'running', 'draft');
    status('r_end2', 'c_b', 'queued', 'draft');
    expect(ends()).toEqual({});
    status('r_end1', 'c_a', 'failed', 'draft');
    // Stopped before it started.
    status('r_end2', 'c_b', 'cancelled', 'draft');
    expect(ends()).toEqual({ c_a: { runId: 'r_end1', status: 'failed' }, c_b: { runId: 'r_end2', status: 'cancelled' } });
    // Its turn's result says why, for that request alone, whichever conversation shows.
    result('r_end1', 'c_a', 'failed', '  The design could not be kept.  ');
    result('r_other', 'c_b', 'completed', 'Done.');
    expect(ends()).toEqual({
      c_a: { runId: 'r_end1', status: 'failed', summary: 'The design could not be kept.' },
      c_b: { runId: 'r_end2', status: 'cancelled' }
    });
    // Another request filed there speaks for it from then: the late result of the one before changes nothing.
    status('r_end3', 'c_a', 'queued', 'draft');
    result('r_end1', 'c_a', 'failed', 'Late.');
    expect(ends()).toEqual({ c_b: { runId: 'r_end2', status: 'cancelled' } });
    status('r_end3', 'c_a', 'running', 'draft');
    status('r_end3', 'c_a', 'completed', 'draft');
    expect(ends()).toEqual({ c_b: { runId: 'r_end2', status: 'cancelled' }, c_a: { runId: 'r_end3', status: 'completed' } });
    // A request whose project closed ends in no conversation of this opening.
    status('r_end4', '', 'failed');
    expect(ends()).toEqual({ c_b: { runId: 'r_end2', status: 'cancelled' }, c_a: { runId: 'r_end3', status: 'completed' } });
    // Nor is any of it the next opening's.
    store.setState({ snapshot: { workspaceKey: 'w2' } } as Partial<ChatState>);
    expect(ends()).toEqual({});
  });

  it('keeps whether a request left what was asked unfinished, and nothing of a question’s or a detached request’s', () => {
    reset();
    status('r_end7', 'c_a', 'running', 'draft');
    status('r_end7', 'c_a', 'no-changes', 'draft');
    result('r_end7', 'c_a', 'no-changes', 'This request is not finished: nothing was changed.', true);
    expect(ends()).toEqual({
      c_a: { runId: 'r_end7', status: 'no-changes', summary: 'This request is not finished: nothing was changed.', incomplete: true }
    });
    // A question asked there after it changes no design: its end neither replaces that one nor is kept.
    status('r_end8', 'c_a', 'running', undefined, 'ask');
    status('r_end8', 'c_a', 'failed', undefined, 'ask');
    expect(Object.keys(ends())).toEqual(['c_a']);
    expect(ends().c_a!.runId).toBe('r_end7');
    // A request this window filed in no conversation as its project closed ends in none, whatever its end says.
    status('r_end9', 'c_b', 'running', 'draft');
    store.setState(store.detachedRun());
    status('r_end9', 'c_b', 'failed', 'draft');
    expect(Object.keys(ends())).toEqual(['c_a']);
  });

  it('keeps an end heard before any project shows, as a window reloaded on one hears it, and clears it for the next', () => {
    reset();
    store.setState({ snapshot: null } as unknown as Partial<ChatState>);
    status('r_end10', 'c_a', 'cancelled', 'draft');
    store.setState({ snapshot: { workspaceKey: 'w1' } } as Partial<ChatState>);
    expect(ends()).toEqual({ c_a: { runId: 'r_end10', status: 'cancelled' } });
    store.setState({ snapshot: null } as unknown as Partial<ChatState>);
    expect(ends()).toEqual({});
  });

  it('keeps the end of a request this window never tracked, leaving the ones it does going', () => {
    reset();
    status('r_end5', 'c_a', 'running');
    status('r_end6', 'c_b', 'failed', 'draft');
    expect(ends()).toEqual({ c_b: { runId: 'r_end6', status: 'failed' } });
    expect(Object.keys(store.getState().aiRuns!)).toEqual(['r_end5']);
    status('r_end5', 'c_a', 'completed');
    expect(ends()).toEqual({ c_b: { runId: 'r_end6', status: 'failed' }, c_a: { runId: 'r_end5', status: 'completed' } });
  });
});
