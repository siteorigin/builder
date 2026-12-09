/**
 * Which waiting AI requests may start (#5169): an edit holds the live project, a request on this computer's model holds
 * its one slot, a hosted question holds nothing; a waiting request keeps its place in each line it waits in; and
 * requests for this computer's model go in the order that keeps the most of its cache.
 */
import { describe, expect, it } from 'vitest';
import { localOrder, planRuns, resourcesOf, sharedPrefix, type SchedulerRun } from '@agent/run-scheduler';

let seq = 0;
const run = (id: string, mode: 'edit' | 'ask', lane: 'local' | 'hosted', started = false, prefix: string[] = []): SchedulerRun => ({
  id,
  mode,
  lane,
  started,
  seq: seq++,
  prefix
});

describe('what a request holds', () => {
  it('holds the project for an edit and this computer’s model for a local request, and nothing for a hosted question', () => {
    expect(resourcesOf({ mode: 'ask', lane: 'hosted' })).toEqual([]);
    expect(resourcesOf({ mode: 'edit', lane: 'hosted' })).toEqual(['canvas']);
    expect(resourcesOf({ mode: 'ask', lane: 'local' })).toEqual(['local']);
    expect(resourcesOf({ mode: 'edit', lane: 'local' })).toEqual(['canvas', 'local']);
  });

  it('counts the messages two conversations share from their start', () => {
    expect(sharedPrefix(['a', 'b', 'c'], ['a', 'b', 'x'])).toBe(2);
    expect(sharedPrefix(['a'], ['a', 'b'])).toBe(1);
    expect(sharedPrefix([], ['a'])).toBe(0);
    expect(sharedPrefix(['x'], ['a'])).toBe(0);
  });
});

describe('on hosted models', () => {
  it('starts a question at once beside an edit going', () => {
    const plan = planRuns([run('edit', 'edit', 'hosted', true), run('ask', 'ask', 'hosted')], null);
    expect(plan).toEqual({ start: ['ask'], waiting: [] });
  });

  it('starts several questions at once, and never holds one behind an edit waiting', () => {
    const plan = planRuns(
      [run('edit', 'edit', 'hosted', true), run('edit2', 'edit', 'hosted'), run('ask1', 'ask', 'hosted'), run('ask2', 'ask', 'hosted')],
      null
    );
    expect(plan.start).toEqual(['ask1', 'ask2']);
    expect(plan.waiting).toEqual([{ id: 'edit2', position: 1 }]);
  });

  it('queues an edit behind the edit going, and edits in the order sent', () => {
    const plan = planRuns([run('a', 'edit', 'hosted', true), run('b', 'edit', 'hosted'), run('c', 'edit', 'hosted')], null);
    expect(plan.start).toEqual([]);
    expect(plan.waiting).toEqual([
      { id: 'b', position: 1 },
      { id: 'c', position: 2 }
    ]);
  });

  it('starts only the first waiting edit once the project is free', () => {
    const plan = planRuns([run('b', 'edit', 'hosted'), run('c', 'edit', 'hosted')], null);
    expect(plan.start).toEqual(['b']);
    expect(plan.waiting).toEqual([{ id: 'c', position: 1 }]);
  });
});

describe('on this computer’s model', () => {
  it('runs one request at a time, a question too, while a hosted question goes beside it', () => {
    const plan = planRuns(
      [run('local', 'ask', 'local', true), run('local2', 'ask', 'local'), run('hosted', 'ask', 'hosted'), run('local3', 'edit', 'local')],
      null
    );
    expect(plan.start).toEqual(['hosted']);
    expect(plan.waiting).toEqual([
      { id: 'local2', position: 1 },
      { id: 'local3', position: 2 }
    ]);
  });

  it('lets a local question run beside a hosted edit, which holds only the project', () => {
    const plan = planRuns([run('edit', 'edit', 'hosted', true), run('local', 'ask', 'local')], null);
    expect(plan.start).toEqual(['local']);
  });

  it('keeps a waiting local edit’s place for the model, so a later local question does not take it first', () => {
    // The local edit waits for the project (a hosted edit holds it), and keeps this computer's model for itself.
    const plan = planRuns([run('hosted-edit', 'edit', 'hosted', true), run('local-edit', 'edit', 'local'), run('local-ask', 'ask', 'local')], null);
    expect(plan.start).toEqual([]);
    expect(plan.waiting).toEqual([
      { id: 'local-edit', position: 1 },
      { id: 'local-ask', position: 2 }
    ]);
  });

  it('starts forks of the conversation the model worked on last before an unrelated thread sent earlier', () => {
    const root = ['u1', 'a1', 'u2', 'a2'];
    const plan = planRuns(
      [
        run('unrelated', 'ask', 'local', false, ['x1', 'x2']),
        run('fork-a', 'ask', 'local', false, [...root.slice(0, 2), 'f1', 'f2']),
        run('fork-b', 'ask', 'local', false, [...root, 'g1', 'g2'])
      ],
      root
    );
    // fork-b shares four messages with the last conversation; fork-a two, and so it follows fork-b; the unrelated one last.
    expect(plan.start).toEqual(['fork-b']);
    expect(plan.waiting.map((w) => w.id)).toEqual(['fork-a', 'unrelated']);
  });

  it('weighs the waiting against the request going on the model, not the one before it', () => {
    const going = run('going', 'ask', 'local', true, ['p1', 'p2', 'p3']);
    const plan = planRuns([going, run('other', 'ask', 'local', false, ['q1']), run('sibling', 'ask', 'local', false, ['p1', 'p2', 's'])], [
      'q1'
    ]);
    expect(plan.waiting.map((w) => w.id)).toEqual(['sibling', 'other']);
  });

  it('keeps each family’s forks together, one after another, before going on to the next family in the order sent', () => {
    const famA = ['a1', 'a2'];
    const famB = ['b1', 'b2'];
    const order = localOrder(
      [
        { id: 'a-1', seq: 0, prefix: [...famA, 'x'] },
        { id: 'b-1', seq: 1, prefix: [...famB, 'y'] },
        { id: 'a-2', seq: 2, prefix: [...famA, 'z'] },
        { id: 'b-2', seq: 3, prefix: [...famB, 'w'] }
      ],
      null
    );
    expect(order.map((r) => r.id)).toEqual(['a-1', 'a-2', 'b-1', 'b-2']);
  });

  it('takes the order sent when nothing is shared', () => {
    const order = localOrder(
      [
        { id: 'c', seq: 5, prefix: ['c'] },
        { id: 'a', seq: 1, prefix: ['a'] },
        { id: 'b', seq: 3, prefix: ['b'] }
      ],
      ['z']
    );
    expect(order.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('reorders only the local requests among the places they had, leaving hosted edits where they were', () => {
    const plan = planRuns(
      [
        run('hosted-edit-going', 'edit', 'hosted', true),
        run('local-unrelated', 'ask', 'local', false, ['x']),
        run('hosted-edit', 'edit', 'hosted'),
        run('local-fork', 'ask', 'local', false, ['r1', 'r2'])
      ],
      ['r1', 'r2', 'r3']
    );
    // The fork takes the local place the unrelated request was sent into; the hosted edit keeps its own.
    expect(plan.start).toEqual(['local-fork']);
    expect(plan.waiting).toEqual([
      { id: 'hosted-edit', position: 1 },
      { id: 'local-unrelated', position: 1 }
    ]);
  });
});
