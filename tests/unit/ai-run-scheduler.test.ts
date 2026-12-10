/**
 * Which waiting AI requests may start (#5169): an edit holds the live project, a request on this computer's model holds
 * its one slot, a hosted question holds nothing; a waiting request keeps its place in each line it waits in; and
 * requests for this computer's model go in the order that keeps the most of its cache.
 */
import { describe, expect, it } from 'vitest';
import { laneOf, localOrder, MAX_VARIATIONS_AT_ONCE, planRuns, resourcesOf, sharedPrefix, type SchedulerRun } from '@agent/run-scheduler';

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

  it('holds a variation slot, never the project, for an edit of a draft (#5176), and only this computer’s model on it', () => {
    expect(resourcesOf({ mode: 'edit', lane: 'hosted', target: 'draft' })).toEqual(['variation']);
    expect(resourcesOf({ mode: 'edit', lane: 'local', target: 'draft' })).toEqual(['local']);
    expect(resourcesOf({ mode: 'edit', lane: 'hosted', target: 'canvas' })).toEqual(['canvas']);
    // A question changes nothing, wherever it would go.
    expect(resourcesOf({ mode: 'ask', lane: 'hosted', target: 'draft' })).toEqual([]);
  });

  it('runs a request on this computer’s model for a local server on this computer, or one whose address can’t be read', () => {
    expect(laneOf({ provider: 'local', localServer: 'http://127.0.0.1:8080/v1' })).toBe('local');
    expect(laneOf({ provider: 'local', localServer: 'http://localhost:11434/v1' })).toBe('local');
    expect(laneOf({ provider: 'local', localServer: null })).toBe('local');
    expect(laneOf({ provider: 'local', localServer: 'not a url' })).toBe('local');
    // A server the author allowed on another machine is off this computer, as hosted providers are.
    expect(laneOf({ provider: 'local', localServer: 'http://192.168.1.20:8080/v1' })).toBe('hosted');
    expect(laneOf({ provider: 'openai' })).toBe('hosted');
    expect(laneOf({ provider: 'siteorigin' })).toBe('hosted');
    expect(laneOf(null)).toBe('hosted');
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
    expect(plan).toEqual({ start: ['ask'], waiting: [], batch: [] });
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
    const plan = planRuns(
      [run('hosted-edit', 'edit', 'hosted', true), run('local-edit', 'edit', 'local'), run('local-ask', 'ask', 'local')],
      null
    );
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
    const plan = planRuns(
      [going, run('other', 'ask', 'local', false, ['q1']), run('sibling', 'ask', 'local', false, ['p1', 'p2', 's'])],
      ['q1']
    );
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

  it('runs the forks of the conversation going before others, and makes later arrivals wait for that batch', () => {
    // While A runs, B1, A1, B2 and A2 are sent, in that order.
    const a = ['a1', 'a2'];
    const b = ['b1', 'b2'];
    const going = run('A', 'ask', 'local', true, [...a, 'A']);
    const b1 = run('B1', 'ask', 'local', false, [...b, 'B1']);
    const a1 = run('A1', 'ask', 'local', false, [...a, 'A1']);
    const b2 = run('B2', 'ask', 'local', false, [...b, 'B2']);
    const a2 = run('A2', 'ask', 'local', false, [...a, 'A2']);
    const waitingNow = planRuns([going, b1, a1, b2, a2], null);
    expect(waitingNow.waiting.map((w) => w.id)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(waitingNow.batch).toEqual([]);
    // A ends: A1 starts, and the rest are fixed as the batch.
    const next = planRuns([b1, a1, b2, a2], going.prefix, waitingNow.batch);
    expect(next.start).toEqual(['A1']);
    expect(next.batch).toEqual(['A2', 'B1', 'B2']);
    // A3 arrives while A1 runs: it shares the most with A1, but waits behind the batch.
    const a3 = run('A3', 'ask', 'local', false, [...a, 'A3']);
    const later = planRuns([{ ...a1, started: true }, b1, b2, a2, a3], null, next.batch);
    expect(later.waiting.map((w) => w.id)).toEqual(['A2', 'B1', 'B2', 'A3']);
    expect(later.waiting.map((w) => w.position)).toEqual([1, 2, 3, 4]);
    // Once the batch is done, the next one forms from those waiting then.
    const last = planRuns([a3], b2.prefix, []);
    expect(last).toEqual({ start: ['A3'], waiting: [], batch: [] });
  });

  it('never lets a local edit take a place ahead of a hosted edit sent before it, though it shares the most', () => {
    // X, a local edit, goes. A question about another thread, a hosted edit and a fork of X's thread wait, in that order.
    const x = run('X', 'edit', 'local', true, ['x1', 'X']);
    const q = run('Q', 'ask', 'local', false, ['q1', 'Q']);
    const h = run('H', 'edit', 'hosted', false, ['h1', 'H']);
    const f = run('F', 'edit', 'local', false, ['x1', 'X', 'F']);
    const now = planRuns([x, q, h, f], null);
    // The fork would keep the most of the cache, but going in the question's place it would change the site before H.
    expect(now.waiting).toEqual([
      { id: 'Q', position: 1 },
      { id: 'H', position: 1 },
      { id: 'F', position: 3 }
    ]);
    // X ends: the question and the hosted edit start, the fork waits for the edit.
    const next = planRuns([q, h, f], x.prefix, now.batch);
    expect(next.start).toEqual(['Q', 'H']);
    expect(next.waiting).toEqual([{ id: 'F', position: 1 }]);
  });

  it('never puts a local edit behind a hosted edit sent after it, though a question shares more', () => {
    // A local question goes. A local edit, a hosted edit and a question sharing the most with the one going wait.
    const going = run('A', 'ask', 'local', true, ['a1', 'A']);
    const plan = planRuns(
      [
        going,
        run('L', 'edit', 'local', false, ['l1', 'L']),
        run('H', 'edit', 'hosted', false, ['h1', 'H']),
        run('Q', 'ask', 'local', false, ['a1', 'A', 'Q'])
      ],
      null
    );
    // The question may not take the local edit's place: the hosted edit would then change the site first.
    expect(plan.start).toEqual([]);
    expect(plan.waiting.map((w) => w.id)).toEqual(['L', 'H', 'Q']);
  });

  it('counts every request a waiting one waits for, through those it waits behind', () => {
    // A hosted edit goes; a hosted edit, a local edit and a local question wait. The question waits for the local edit,
    // which waits for the hosted one.
    const plan = planRuns(
      [
        run('E', 'edit', 'hosted', true, ['e']),
        run('H', 'edit', 'hosted', false, ['h']),
        run('L', 'edit', 'local', false, ['l']),
        run('Q', 'ask', 'local', false, ['q'])
      ],
      null
    );
    expect(plan.waiting).toEqual([
      { id: 'H', position: 1 },
      { id: 'L', position: 2 },
      { id: 'Q', position: 3 }
    ]);
  });

  it('counts a hosted edit behind the local requests that the local edit ahead of it waits for', () => {
    // A local question goes; a local question, a local edit and a hosted edit wait. The hosted edit waits for the edit,
    // which waits for the question ahead of it on this computer's model.
    const plan = planRuns(
      [
        run('A', 'ask', 'local', true, ['a']),
        run('Q', 'ask', 'local', false, ['q']),
        run('L', 'edit', 'local', false, ['l']),
        run('H', 'edit', 'hosted', false, ['h'])
      ],
      null
    );
    expect(plan.waiting).toEqual([
      { id: 'Q', position: 1 },
      { id: 'L', position: 2 },
      { id: 'H', position: 3 }
    ]);
  });

  it('drops a cancelled request from the batch, and keeps the rest in its order', () => {
    const x = run('X', 'ask', 'local', false, ['x']);
    const y = run('Y', 'ask', 'local', false, ['y']);
    const plan = planRuns([{ ...x }, y, run('going', 'ask', 'local', true, ['g'])], null, ['gone', 'Y', 'X']);
    expect(plan.waiting.map((w) => w.id)).toEqual(['Y', 'X']);
    expect(plan.batch).toEqual(['Y', 'X']);
  });
});

describe('variations on drafts (#5176)', () => {
  const draft = (id: string, lane: 'local' | 'hosted', started = false, prefix: string[] = []): SchedulerRun => ({
    ...run(id, 'edit', lane, started, prefix),
    target: 'draft'
  });

  it('starts as many hosted variations at once as there are slots, and the next waits for one', () => {
    expect(MAX_VARIATIONS_AT_ONCE).toBe(3);
    const plan = planRuns([draft('v1', 'hosted'), draft('v2', 'hosted'), draft('v3', 'hosted'), draft('v4', 'hosted')], null);
    expect(plan.start).toEqual(['v1', 'v2', 'v3']);
    expect(plan.waiting).toEqual([{ id: 'v4', position: 1 }]);
  });

  it('counts the slots variations going hold, from every fan-out', () => {
    const plan = planRuns([draft('a', 'hosted', true), draft('b', 'hosted', true), draft('c', 'hosted'), draft('d', 'hosted')], null);
    expect(plan.start).toEqual(['c']);
    expect(plan.waiting.map((w) => w.id)).toEqual(['d']);
  });

  it('leaves the live project free: an edit of the canvas and a question start beside variations going', () => {
    const plan = planRuns(
      [
        draft('a', 'hosted', true),
        draft('b', 'hosted', true),
        draft('c', 'hosted', true),
        run('edit', 'edit', 'hosted'),
        run('ask', 'ask', 'hosted')
      ],
      null
    );
    expect(plan.start).toEqual(['edit', 'ask']);
    // And a variation is never held behind an edit of the canvas going.
    expect(planRuns([run('edit', 'edit', 'hosted', true), draft('v', 'hosted')], null).start).toEqual(['v']);
  });

  it('takes this computer’s model one variation at a time, whole, in the order that keeps its cache', () => {
    // Siblings forked from one conversation share its messages: the next one goes before an unrelated thread sent earlier.
    const going = draft('v1', 'local', true, ['p', 'q', 'v1']);
    const other = run('other', 'ask', 'local', false, ['x']);
    const v2 = draft('v2', 'local', false, ['p', 'q', 'v2']);
    const plan = planRuns([going, other, v2], null);
    expect(plan.start).toEqual([]);
    expect(plan.waiting.map((w) => w.id)).toEqual(['v2', 'other']);
    // A local variation takes no hosted variation's slot.
    const mixed = planRuns([draft('l', 'local', true, ['l']), draft('h1', 'hosted'), draft('h2', 'hosted'), draft('h3', 'hosted')], null);
    expect(mixed.start).toEqual(['h1', 'h2', 'h3']);
  });
});
