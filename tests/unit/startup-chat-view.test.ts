import { describe, expect, it } from 'vitest';
import type { StartupChatEvent, StartupChatModel, StartupChatState } from '@shared/startup-chat';
import {
  applyStartupEvent,
  clearStartupEnded,
  EMPTY_STARTUP_CHAT,
  refuseStartupMessage,
  startupSteps,
  takeStartupSnapshot,
  type StartupChatView
} from '../../src/renderer/src/lib/startup-chat-view';

const MODEL: StartupChatModel = { source: 'openai', id: 'gpt-a', label: 'GPT A', vision: false, leavesComputer: true };
const user = (runId: string, text: string) => ({ role: 'user' as const, runId, text });
const state = (sequence: number, extra: Partial<StartupChatState> = {}): StartupChatState => ({
  sequence,
  messages: [],
  active: null,
  ...extra
});

/** Every event in turn, as the hook applies them; throws if one leaves the view behind. */
function run(view: StartupChatView, events: StartupChatEvent[]): StartupChatView {
  return events.reduce((v, e) => {
    const next = applyStartupEvent(v, e);
    if (next.behind) throw new Error(`behind at ${JSON.stringify(e)}`);
    return next.view;
  }, view);
}

describe('startup chat view (#5339)', () => {
  it('follows a run from its start to its answer, streaming text and steps', () => {
    const start = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(4));
    const answer = { role: 'assistant' as const, runId: 'r1', text: 'Try Harbor.', model: MODEL, recommendations: [] };
    const streaming = run(start, [
      { type: 'started', sequence: 5, runId: 'r1', user: user('r1', 'A bakery site') },
      { type: 'model', sequence: 6, runId: 'r1', model: MODEL },
      { type: 'tool', sequence: 7, runId: 'r1', step: { callId: 'c1', name: 'search_designs', status: 'running' } },
      { type: 'text', sequence: 8, runId: 'r1', delta: 'Try ' },
      { type: 'tool', sequence: 9, runId: 'r1', step: { callId: 'c1', name: 'search_designs', status: 'done' } },
      { type: 'text', sequence: 10, runId: 'r1', delta: 'Harbor.' }
    ]);
    expect(streaming.active).toMatchObject({ runId: 'r1', model: MODEL, text: 'Try Harbor.' });
    expect(streaming.active?.tools).toEqual([{ callId: 'c1', name: 'search_designs', status: 'done' }]);
    const done = run(streaming, [{ type: 'answer', sequence: 11, runId: 'r1', message: answer }]);
    expect(done.active).toBeNull();
    expect(done.messages).toEqual([user('r1', 'A bakery site'), answer]);
    expect(done.sequence).toBe(11);
    // The steps it took stay with the answer, which main keeps without them.
    expect(done.steps).toEqual({ r1: [{ callId: 'c1', name: 'search_designs', status: 'done' }] });
  });

  it('keeps a run that failed or stopped as the ended exchange, until the next one starts', () => {
    const start = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(0));
    const failed = run(start, [
      { type: 'started', sequence: 1, runId: 'r1', user: user('r1', 'A cafe') },
      { type: 'model', sequence: 2, runId: 'r1', model: MODEL },
      { type: 'failed', sequence: 3, runId: 'r1', error: { code: 'share', message: 'Ask first.' } }
    ]);
    expect(failed.active).toBeNull();
    expect(failed.messages).toEqual([]);
    expect(failed.ended).toMatchObject({
      runId: 'r1',
      user: { text: 'A cafe' },
      model: MODEL,
      outcome: { kind: 'failed', error: { code: 'share' } }
    });
    const again = run(failed, [{ type: 'started', sequence: 4, runId: 'r2', user: user('r2', 'A cafe') }]);
    expect(again.ended).toBeNull();
    const stopped = run(again, [
      { type: 'text', sequence: 5, runId: 'r2', delta: 'Half' },
      { type: 'stopped', sequence: 6, runId: 'r2', reason: 'user' }
    ]);
    expect(stopped.ended).toMatchObject({ runId: 'r2', text: 'Half', outcome: { kind: 'stopped', reason: 'user' } });
  });

  it('drops events the snapshot already covers, and a snapshot older than the events heard', () => {
    // The snapshot's answer comes after the events it covers: they were never applied, so it is taken whole.
    const active = { runId: 'r1', user: user('r1', 'Hi'), model: MODEL, text: 'Hel', tools: [] };
    const view = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(7, { active }));
    expect(applyStartupEvent(view, { type: 'text', sequence: 7, runId: 'r1', delta: 'l' })).toEqual({ view, behind: false });
    const next = run(view, [{ type: 'text', sequence: 8, runId: 'r1', delta: 'lo' }]);
    expect(next.active?.text).toBe('Hello');
    // A snapshot read before the latest event is older than the view, and changes nothing.
    expect(takeStartupSnapshot(next, state(7, { active }))).toBe(next);
  });

  it('says it is behind when an event skips one, or comes before any snapshot', () => {
    expect(applyStartupEvent(EMPTY_STARTUP_CHAT, { type: 'started', sequence: 1, runId: 'r1', user: user('r1', 'Hi') }).behind).toBe(true);
    const view = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(3));
    expect(applyStartupEvent(view, { type: 'started', sequence: 5, runId: 'r1', user: user('r1', 'Hi') }).behind).toBe(true);
    // An event of a run the view never saw start.
    expect(applyStartupEvent(view, { type: 'text', sequence: 4, runId: 'r9', delta: 'x' }).behind).toBe(true);
  });

  it('takes a reset as a snapshot of its own that clears the ended run, and ignores an older one', () => {
    const view: StartupChatView = refuseStartupMessage(takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(9)), 'Hi', {
      code: 'busy',
      message: 'Busy.'
    });
    expect(view.ended).toMatchObject({ runId: null, user: { text: 'Hi' }, outcome: { kind: 'failed', error: { code: 'busy' } } });
    const reset = applyStartupEvent(view, { type: 'state', state: state(10) });
    expect(reset).toEqual({ view: { sequence: 10, messages: [], active: null, ended: null, steps: {} }, behind: false });
    expect(applyStartupEvent(reset.view, { type: 'state', state: state(10) }).view).toBe(reset.view);
  });

  it('keeps the ended run through a newer snapshot with no run under way, and clears it on demand', () => {
    const view = refuseStartupMessage(takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(1)), 'Hi', { code: 'unavailable', message: 'No.' });
    expect(takeStartupSnapshot(view, state(2)).ended).toBe(view.ended);
    expect(
      takeStartupSnapshot(view, state(2, { active: { runId: 'r', user: user('r', 'x'), model: null, text: '', tools: [] } })).ended
    ).toBeNull();
    expect(clearStartupEnded(view).ended).toBeNull();
  });

  it('names each design tool as a step, failed ones as errors', () => {
    expect(
      startupSteps([
        { callId: 'a', name: 'search_designs', status: 'done' },
        { callId: 'b', name: 'read_design', status: 'running' },
        { callId: 'c', name: 'recommend_designs', status: 'failed' },
        { callId: 'd', name: 'something_new', status: 'done' }
      ])
    ).toEqual([
      { id: 'a', label: 'Searched the designs', status: 'done', tool: 'search_designs' },
      { id: 'b', label: 'Reading a design', status: 'running', tool: 'read_design' },
      { id: 'c', label: 'Chose designs to recommend', status: 'error', tool: 'recommend_designs' },
      { id: 'd', label: 'Used a tool', status: 'done', tool: 'something_new' }
    ]);
  });
});
