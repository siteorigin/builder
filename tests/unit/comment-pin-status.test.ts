/**
 * Sent comment pins' live status (#4548): once a Send of pins starts its request, the pins stay on the canvas bound to
 * that run, move with its events whichever conversation shows (working, needing the author on a question), end as its
 * turn's result says, and are read again from main when the window may have missed how the request went (it started
 * before the chat heard it had, or the project was opened again).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiEvent, ChatMessage, Conversation, ConversationState, RunState, RunStatus } from '@shared/api';
import { NO_COMMENT_PINS, type CommentPinsState, type PinStatus } from '@shared/comment-pins';
import type { ElementRef } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { keepPin, pinBatch, sendablePins, withNewPin, withPinDraft } from '../../src/renderer/src/lib/comment-pin-state';

vi.stubGlobal('window', {
  builder: { platform: 'test' },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});

// Renderer code, outside this test project's types: loaded by a path the type checker does not follow, with just the
// shapes this test uses.
interface PinsState {
  snapshot: { workspaceKey: string; state: unknown; readOnly?: boolean } | null;
  commentPins: CommentPinsState;
  conversation: Conversation | null;
  openPin: string | null;
  aiOpen: boolean;
  chatReveal: { conversationId: string; runId: string; workspaceKey: string; at: number } | null;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => PinsState;
  setState: (p: Partial<PinsState>) => void;
};
const pins = (await load('../../src/renderer/src/lib/comment-pins')) as {
  pinsSent: (sent: Array<{ id: string; key: string }>, run: { conversationId: string; runId: string }) => void;
  pinRunEvent: (e: AiEvent) => void;
  persistCommentPins: (s: PinsState, prev: PinsState) => void;
  showPinTurn: (pin: { id: string; sent?: { conversationId: string; runId: string } }) => void;
};

const w = (globalThis as unknown as { window: { builder: Record<string, unknown> } }).window;
afterEach(() => {
  delete w.builder.ai;
  delete w.builder.project;
  store.setState({ snapshot: null, commentPins: NO_COMMENT_PINS, conversation: null, openPin: null, chatReveal: null, aiOpen: false });
});

const RUN = { conversationId: 'c_pins', runId: 'run_pins' };

/** A project with two pins kept on its home page, opened as `w1`, and the batch a Send of them makes. */
function opened() {
  const st = createStarterState('business', 'Test', false);
  const pageId = st.site.homePageId;
  const ref = (i: number): ElementRef => ({ owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: st.pages[pageId].rootIds[i] });
  let state = NO_COMMENT_PINS;
  for (const [i, id] of ['pin_aaaaaaaa', 'pin_bbbbbbbb'].entries()) {
    ({ state } = withNewPin(
      state,
      { pageId, target: ref(i), label: 'Section', offset: { x: 0.5, y: 0.5 }, point: { x: 10, y: 10 }, viewport: 1280 },
      id
    ));
    state = keepPin(withPinDraft(state, id, { text: `Change ${i}`, assetIds: [], crop: null }), id);
  }
  const batch = pinBatch(st, pageId, sendablePins(state, pageId), 1280);
  if ('error' in batch) throw new Error(batch.error);
  store.setState({ snapshot: { workspaceKey: 'w1', state: st }, commentPins: state });
  return batch;
}

const statuses = () => store.getState().commentPins.pins.map((p) => p.sent?.status ?? null);
const turn = (runId: string, result?: Partial<NonNullable<ChatMessage['result']>> & { status: RunStatus }): ChatMessage => ({
  id: `m_${runId}`,
  role: 'assistant',
  text: '',
  time: '',
  runId,
  ...(result ? { result: { summary: '', changes: [], validation: [], canUndo: false, ...result } } : {})
});
/** Main's read of the pins' conversation, with another request going beside `run` (#5167: main reads every one). */
const read = (messages: ChatMessage[], run: RunState | null = null): ConversationState => ({
  conversation: { id: RUN.conversationId, messages } as Conversation,
  runs: [{ runId: 'run_beside', status: 'running', mode: 'ask', conversationId: 'c_beside' }, ...(run ? [run] : [])]
});
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!ok()) throw new Error(`Timed out waiting for ${what}`);
};
/** Main's reply to the read a binding makes, given at once. */
const answering = (reply: () => Promise<ConversationState>) => {
  const readConversation = vi.fn(reply);
  w.builder.ai = { readConversation };
  return readConversation;
};

describe('a sent pin’s status', () => {
  it('moves with its request’s events in any conversation, and ends as its turn’s result says', async () => {
    const batch = opened();
    // Main still has the request going when the binding reads it.
    answering(async () =>
      read([turn(RUN.runId)], { runId: RUN.runId, status: 'running', mode: 'edit', conversationId: RUN.conversationId })
    );
    pins.pinsSent(batch.sent, RUN);
    expect(statuses()).toEqual(['working', 'working']);
    await until(
      () => (w.builder.ai as { readConversation: { mock: { calls: unknown[] } } }).readConversation.mock.calls.length === 1,
      'the read'
    );
    // Another conversation shows: the pins still hear their request.
    store.setState({ conversation: { id: 'c_elsewhere', messages: [] } as unknown as Conversation });
    const event = (e: Partial<AiEvent>) => pins.pinRunEvent({ runId: RUN.runId, conversationId: RUN.conversationId, kind: 'status', ...e });
    event({ status: 'awaiting-input' });
    expect(statuses()).toEqual(['needs-you', 'needs-you']);
    event({ status: 'running' });
    expect(statuses()).toEqual(['working', 'working']);
    // A request whose project closed while it ended (filed in no conversation) moves nothing of the next opening's (#5167).
    pins.pinRunEvent({ runId: RUN.runId, conversationId: '', kind: 'status', status: 'awaiting-input' });
    event({ kind: 'message', conversationId: '', message: turn(RUN.runId, { status: 'cancelled' }) });
    expect(statuses()).toEqual(['working', 'working']);
    // Another request's events are not theirs, nor is a turn of another run.
    pins.pinRunEvent({ runId: 'run_other', conversationId: RUN.conversationId, kind: 'status', status: 'awaiting-input' });
    expect(statuses()).toEqual(['working', 'working']);
    event({ kind: 'message', message: turn('run_other', { status: 'failed' }) });
    expect(statuses()).toEqual(['working', 'working']);
    // The status that ends a run decides nothing: `completed` can still be unfinished, as its result says.
    event({ status: 'completed' });
    expect(statuses()).toEqual(['working', 'working']);
    event({ kind: 'message', message: turn(RUN.runId, { status: 'completed', incomplete: true }) });
    expect(statuses()).toEqual(['unfinished', 'unfinished']);
    // A late event never takes it back to working.
    event({ status: 'running' });
    expect(statuses()).toEqual(['unfinished', 'unfinished']);
  });

  it('is read from main once bound, as the request may have ended before the chat heard it started', async () => {
    const cases: Array<[ConversationState, PinStatus]> = [
      [read([turn(RUN.runId, { status: 'completed' })]), 'done'],
      [read([turn(RUN.runId, { status: 'cancelled' })]), 'stopped'],
      [
        read([turn(RUN.runId)], { runId: RUN.runId, status: 'awaiting-input', mode: 'edit', conversationId: RUN.conversationId }),
        'needs-you'
      ],
      // Neither a result nor the request going: it ended with none.
      [read([turn(RUN.runId)]), 'interrupted'],
      // Going still, but from a closing of the project (filed in no conversation): the pins were left by how it was.
      [read([turn(RUN.runId)], { runId: RUN.runId, status: 'running', mode: 'edit', conversationId: '' }), 'interrupted']
    ];
    for (const [reply, status] of cases) {
      const batch = opened();
      const readConversation = answering(async () => reply);
      pins.pinsSent(batch.sent, RUN);
      await until(() => statuses()[0] === status, status);
      expect(statuses()).toEqual([status, status]);
      expect(readConversation).toHaveBeenCalledWith(RUN.conversationId, 'w1');
    }
  });

  it('is left as it was when the read fails, or comes back for another opening', async () => {
    let batch = opened();
    answering(() => Promise.reject(new Error('No project open')));
    pins.pinsSent(batch.sent, RUN);
    await new Promise((r) => setTimeout(r, 20));
    expect(statuses()).toEqual(['working', 'working']);

    batch = opened();
    let answer!: (r: ConversationState) => void;
    answering(() => new Promise((r) => (answer = r)));
    pins.pinsSent(batch.sent, RUN);
    await until(() => !!answer, 'the read');
    // Another project opened meanwhile.
    store.setState({ snapshot: { workspaceKey: 'w2', state: store.getState().snapshot!.state } });
    answer(read([turn(RUN.runId, { status: 'failed' })]));
    await new Promise((r) => setTimeout(r, 20));
    expect(statuses()).toEqual(['working', 'working']);
  });

  it('is read again when a project opens with pins whose request was still going when it last closed', async () => {
    const batch = opened();
    w.builder.project = { saveLocalState: vi.fn(async () => true) };
    answering(async () => read([turn(RUN.runId)]));
    pins.pinsSent(batch.sent, RUN);
    await until(() => statuses()[0] === 'interrupted', 'the first read');
    // The project closes with them working (as the file had them), and opens again.
    const saved = store.getState();
    const working = {
      ...saved.commentPins,
      pins: saved.commentPins.pins.map((p) => ({ ...p, sent: { ...p.sent!, status: 'working' as const } }))
    };
    const before = { ...saved, snapshot: null };
    const readConversation = answering(async () => read([turn(RUN.runId, { status: 'completed' })]));
    store.setState({ commentPins: working, snapshot: { workspaceKey: 'w3', state: saved.snapshot!.state } });
    pins.persistCommentPins(store.getState(), before);
    await until(() => statuses()[0] === 'done', 'the read on opening');
    expect(readConversation).toHaveBeenCalledWith(RUN.conversationId, 'w3');
  });
});

describe('a read of main’s copy', () => {
  it('never puts back a status older than an event heard while it was read', async () => {
    const batch = opened();
    let answer!: (r: ConversationState) => void;
    answering(() => new Promise((r) => (answer = r)));
    pins.pinsSent(batch.sent, RUN);
    await until(() => !!answer, 'the read');
    // The request asks the author something while main's copy, read before, still has it running.
    pins.pinRunEvent({ ...RUN, kind: 'status', status: 'awaiting-input' });
    answer(read([turn(RUN.runId)], { runId: RUN.runId, status: 'running', mode: 'edit', conversationId: RUN.conversationId }));
    await new Promise((r) => setTimeout(r, 20));
    expect(statuses()).toEqual(['needs-you', 'needs-you']);
  });

  it('ends the pins as interrupted when their conversation is gone, and starts only when a project opens', async () => {
    const batch = opened();
    w.builder.project = { saveLocalState: vi.fn(async () => true) };
    answering(() => Promise.reject(new Error('Unknown conversation.')));
    pins.pinsSent(batch.sent, RUN);
    await until(() => statuses()[0] === 'interrupted', 'interrupted');
    // Deleted since, the same.
    const again = opened();
    answering(() => Promise.reject(new Error('That conversation was deleted.')));
    pins.pinsSent(again.sent, RUN);
    await until(() => statuses()[0] === 'interrupted', 'interrupted after deletion');
    // An ordinary change of the same opening reads nothing again.
    const readConversation = answering(async () => read([]));
    const s = store.getState();
    const working = { ...s.commentPins, pins: s.commentPins.pins.map((p) => ({ ...p, sent: { ...p.sent!, status: 'working' as const } })) };
    store.setState({ commentPins: working });
    pins.persistCommentPins(store.getState(), s);
    await new Promise((r) => setTimeout(r, 20));
    expect(readConversation).not.toHaveBeenCalled();
  });
});

describe('Show in chat', () => {
  it('asks the chat for the pin’s turn, opening its conversation when another one shows', async () => {
    opened();
    const openConversation = vi.fn(async () => ({ id: RUN.conversationId, messages: [] }));
    const readConversation = vi.fn(async () => read([]));
    w.builder.ai = { openConversation, readConversation };
    store.setState({ conversation: { id: 'c_elsewhere', messages: [] } as unknown as Conversation });
    pins.showPinTurn({ id: 'pin_aaaaaaaa', sent: RUN });
    expect(store.getState()).toMatchObject({ aiOpen: true, chatReveal: { ...RUN, workspaceKey: 'w1' } });
    await until(() => openConversation.mock.calls.length === 1, 'the conversation opening');
    expect(openConversation).toHaveBeenCalledWith(RUN.conversationId);

    // Its conversation already showing: it is opened again all the same, so a switch elsewhere under way never wins,
    // and the pin's card closes.
    openConversation.mockClear();
    store.setState({
      conversation: { id: RUN.conversationId, messages: [] } as unknown as Conversation,
      chatReveal: null,
      openPin: 'pin_aaaaaaaa'
    });
    pins.showPinTurn({ id: 'pin_aaaaaaaa', sent: RUN });
    expect(store.getState()).toMatchObject({ openPin: null, chatReveal: RUN });
    await until(() => openConversation.mock.calls.length === 1, 'the conversation opening again');

    // One that can't be opened (deleted since) lets the request go.
    openConversation.mockImplementation(async () => {
      throw new Error('That conversation was deleted.');
    });
    pins.showPinTurn({ id: 'pin_aaaaaaaa', sent: RUN });
    await until(() => store.getState().chatReveal === null, 'the request let go');
  });
});
