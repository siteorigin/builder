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
  it('follows a run from its start to its answer, streaming text and steps, after the answers before it', () => {
    const earlier = { role: 'assistant' as const, runId: 'r0', text: 'Hello.', model: MODEL, recommendations: [] };
    const seeded: StartupChatView = {
      ...takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(4, { messages: [user('r0', 'Hi'), earlier] })),
      steps: { r0: [{ callId: 'c0', name: 'read_design', status: 'done' }] }
    };
    const answer = { role: 'assistant' as const, runId: 'r1', text: 'Try Harbor.', model: MODEL, recommendations: [] };
    const streaming = run(seeded, [
      { type: 'started', sequence: 5, runId: 'r1', user: user('r1', 'A bakery site') },
      { type: 'model', sequence: 6, runId: 'r1', model: MODEL },
      { type: 'tool', sequence: 7, runId: 'r1', step: { callId: 'c1', name: 'search_designs', status: 'running' } },
      { type: 'text', sequence: 8, runId: 'r1', delta: 'Try ' },
      { type: 'tool', sequence: 9, runId: 'r1', step: { callId: 'c1', name: 'search_designs', status: 'done' } },
      // A later reply may use the same call ID: main keeps a step for each call.
      { type: 'tool', sequence: 10, runId: 'r1', step: { callId: 'c1', name: 'read_design', status: 'running' } }
    ]);
    expect(streaming.active?.tools).toEqual([
      { callId: 'c1', name: 'search_designs', status: 'done' },
      { callId: 'c1', name: 'read_design', status: 'running' }
    ]);
    const finished = run(streaming, [
      { type: 'tool', sequence: 11, runId: 'r1', step: { callId: 'c1', name: 'read_design', status: 'failed' } },
      { type: 'text', sequence: 12, runId: 'r1', delta: 'Harbor.' }
    ]);
    expect(finished.active).toMatchObject({ runId: 'r1', model: MODEL, text: 'Try Harbor.' });
    const steps = [
      { callId: 'c1', name: 'search_designs', status: 'done' },
      { callId: 'c1', name: 'read_design', status: 'failed' }
    ];
    expect(finished.active?.tools).toEqual(steps);
    const done = run(finished, [{ type: 'answer', sequence: 13, runId: 'r1', message: answer }]);
    expect(done.active).toBeNull();
    expect(done.messages).toEqual([user('r0', 'Hi'), earlier, user('r1', 'A bakery site'), answer]);
    expect(done.sequence).toBe(13);
    // The steps it took stay with the answer, which main keeps without them, beside the earlier answer's.
    expect(done.steps).toEqual({ r0: seeded.steps.r0, r1: steps });
  });

  it('keeps a run that failed or stopped as the ended exchange, with what it had written, until the next one starts', () => {
    const start = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(0));
    const tool = { callId: 'c1', name: 'search_designs', status: 'running' as const };
    const failed = run(start, [
      { type: 'started', sequence: 1, runId: 'r1', user: user('r1', 'A cafe') },
      { type: 'model', sequence: 2, runId: 'r1', model: MODEL },
      { type: 'tool', sequence: 3, runId: 'r1', step: tool },
      { type: 'text', sequence: 4, runId: 'r1', delta: 'Looking' },
      { type: 'failed', sequence: 5, runId: 'r1', error: { code: 'share', message: 'Ask first.' } }
    ]);
    expect(failed.active).toBeNull();
    expect(failed.messages).toEqual([]);
    expect(failed.ended).toEqual({
      runId: 'r1',
      user: user('r1', 'A cafe'),
      text: 'Looking',
      tools: [tool],
      model: MODEL,
      outcome: { kind: 'failed', error: { code: 'share', message: 'Ask first.' } }
    });
    const again = run(failed, [{ type: 'started', sequence: 6, runId: 'r2', user: user('r2', 'A cafe') }]);
    expect(again.ended).toBeNull();
    const stopped = run(again, [
      { type: 'text', sequence: 7, runId: 'r2', delta: 'Half' },
      { type: 'stopped', sequence: 8, runId: 'r2', reason: 'user' }
    ]);
    expect(stopped.active).toBeNull();
    expect(stopped.ended).toEqual({
      runId: 'r2',
      user: user('r2', 'A cafe'),
      text: 'Half',
      tools: [],
      model: null,
      outcome: { kind: 'stopped', reason: 'user' }
    });
  });

  it('drops events the snapshot already covers, and a snapshot no newer than the events heard', () => {
    // The snapshot's answer comes after the events it covers: they were never applied, so it is taken whole.
    const active = { runId: 'r1', user: user('r1', 'Hi'), model: MODEL, text: 'Hel', tools: [] };
    const view = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(7, { active }));
    expect(applyStartupEvent(view, { type: 'text', sequence: 7, runId: 'r1', delta: 'l' })).toEqual({ view, behind: false });
    expect(applyStartupEvent(view, { type: 'text', sequence: 6, runId: 'r1', delta: 'l' })).toEqual({ view, behind: false });
    const next = run(view, [{ type: 'text', sequence: 8, runId: 'r1', delta: 'lo' }]);
    expect(next.active?.text).toBe('Hello');
    // A snapshot read before the latest event, or at it, changes nothing.
    expect(takeStartupSnapshot(next, state(7, { active }))).toBe(next);
    expect(takeStartupSnapshot(next, state(8, { active: { ...active, text: 'stale' } }))).toBe(next);
  });

  it('says it is behind when an event skips one, comes before any snapshot, or is of a run it never saw start', () => {
    // Before a snapshot even the first event can't be placed.
    expect(applyStartupEvent(EMPTY_STARTUP_CHAT, { type: 'started', sequence: 0, runId: 'r1', user: user('r1', 'Hi') }).behind).toBe(true);
    const view = takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(3));
    expect(applyStartupEvent(view, { type: 'started', sequence: 5, runId: 'r1', user: user('r1', 'Hi') }).behind).toBe(true);
    expect(applyStartupEvent(view, { type: 'started', sequence: 4, runId: 'r1', user: user('r1', 'Hi') }).behind).toBe(false);
    // The next event, of another run than the one under way.
    const going = run(view, [{ type: 'started', sequence: 4, runId: 'r1', user: user('r1', 'Hi') }]);
    expect(applyStartupEvent(going, { type: 'text', sequence: 5, runId: 'r9', delta: 'x' }).behind).toBe(true);
    expect(applyStartupEvent(going, { type: 'text', sequence: 5, runId: 'r1', delta: 'x' }).behind).toBe(false);
  });

  it('takes a reset as a snapshot of its own that clears everything, and ignores one no newer than the view', () => {
    const answer = { role: 'assistant' as const, runId: 'r1', text: 'Yes.', model: MODEL, recommendations: [] };
    const full: StartupChatView = {
      sequence: 9,
      messages: [user('r1', 'Hi'), answer],
      active: { runId: 'r2', user: user('r2', 'More'), model: MODEL, text: 'Wor', tools: [] },
      ended: null,
      steps: { r1: [{ callId: 'c1', name: 'search_designs', status: 'done' }] }
    };
    const view = refuseStartupMessage(full, 'Hi', { code: 'busy', message: 'Busy.' });
    expect(view.ended).toMatchObject({ runId: null, user: { text: 'Hi' }, outcome: { kind: 'failed', error: { code: 'busy' } } });
    const reset = applyStartupEvent(view, { type: 'state', state: state(10) });
    expect(reset).toEqual({ view: { sequence: 10, messages: [], active: null, ended: null, steps: {} }, behind: false });
    expect(applyStartupEvent(reset.view, { type: 'state', state: state(10) }).view).toBe(reset.view);
    expect(applyStartupEvent(view, { type: 'state', state: state(8) }).view).toBe(view);
  });

  it('keeps the ended run through a newer snapshot with no run under way, and puts it away on its own', () => {
    const view = refuseStartupMessage(takeStartupSnapshot(EMPTY_STARTUP_CHAT, state(1)), 'Hi', { code: 'unavailable', message: 'No.' });
    const answered = state(2, {
      messages: [user('r', 'x'), { role: 'assistant', runId: 'r', text: 'y', model: MODEL, recommendations: [] }]
    });
    const newer = takeStartupSnapshot(view, answered);
    expect(newer).toEqual({ ...view, sequence: 2, messages: answered.messages });
    expect(
      takeStartupSnapshot(view, state(2, { active: { runId: 'r', user: user('r', 'x'), model: null, text: '', tools: [] } })).ended
    ).toBeNull();
    expect(clearStartupEnded(newer)).toEqual({ ...newer, ended: null });
  });

  it('names each design tool as a step while it runs and once done, and a step cut short by the run’s end', () => {
    const names = ['search_designs', 'read_design', 'recommend_designs', 'something_new'];
    expect(startupSteps(names.map((name, i) => ({ callId: `c${i}`, name, status: 'running' as const }))).map((s) => s.label)).toEqual([
      'Searching the designs',
      'Reading a design',
      'Choosing designs to recommend',
      'Using a tool'
    ]);
    expect(startupSteps(names.map((name, i) => ({ callId: `c${i}`, name, status: 'done' as const }))).map((s) => s.label)).toEqual([
      'Searched the designs',
      'Read a design',
      'Chose designs to recommend',
      'Used a tool'
    ]);
    const tools = [
      { callId: 'a', name: 'search_designs', status: 'done' as const },
      { callId: 'a', name: 'read_design', status: 'failed' as const },
      { callId: 'b', name: 'read_design', status: 'running' as const }
    ];
    expect(startupSteps(tools)).toEqual([
      { id: '0:a', label: 'Searched the designs', status: 'done', tool: 'search_designs' },
      { id: '1:a', label: 'Read a design', status: 'error', tool: 'read_design' },
      { id: '2:b', label: 'Reading a design', status: 'running', tool: 'read_design' }
    ]);
    // Once the run has ended, a step still going was cut short: `Steps` shows it stopped (or failed with the run).
    expect(startupSteps(tools, true).map((s) => s.status)).toEqual(['done', 'error', 'error']);
  });
});
