/**
 * Which of the AI requests waiting may start now (#5169), decided from what each one needs, never from timing.
 *
 * A request holds what it needs from when it starts until it has ended, every model call and tool round of its turn
 * included:
 * - `canvas`: a request that may change the site (an edit) holds the live project, so another edit waits for it. A
 *   question changes nothing and needs no canvas.
 * - `local`: a request whose model runs on a server on this computer (a loopback `local` server, or the model bundled
 *   with the app) holds that server's one working slot, so another one for this computer waits for it whatever it is.
 *   Two threads taking turns on one consumer GPU would push each other's prompt out of its cache at every step.
 *
 * - `variation`: an edit that works on a draft of a conversation branch's design of its own, never the live project
 *   (#5176, a variation tried beside the canvas), holds one of a few slots for such runs on a hosted model, so a
 *   fan-out of variations goes at once, up to MAX_VARIATIONS_AT_ONCE, while the author goes on editing. On this
 *   computer's model it holds that model's slot instead, as any local request does.
 *
 * A question to a hosted model needs none of these, and starts at once beside anything going. A waiting request keeps
 * its place: one that waits for something holds it for itself too, so nothing admitted after it goes ahead in that
 * line, and nothing waits forever behind newer requests.
 *
 * Requests waiting for this computer's model take turns in the order that keeps the most of the server's cache: the
 * one whose conversation shares the longest run of messages with the conversation the server worked on last goes
 * first, so forks of one conversation (#5166), which keep their parent's messages by ID, go one after another before
 * unrelated threads. Ties keep the order they were sent in.
 */

import { checkLocalBaseURL } from '@shared/local';
import type { Recipient } from '@shared/turn-model';

/** Where a request's model runs: on this computer, or a hosted provider's servers. */
export type RunLane = 'local' | 'hosted';

/**
 * Where a request sent to `recipient` runs: a `local` server on this computer is `local`, and so is one whose address
 * can't be read (it may well be). A `local` server the author allowed on another machine is off this computer, as every
 * hosted provider is. The model bundled with the app is this computer's too, whenever a request is sent to it.
 */
export function laneOf(recipient: Pick<Recipient, 'provider' | 'localServer'> | null | undefined): RunLane {
  if (recipient?.provider !== 'local') return 'hosted';
  if (!recipient.localServer) return 'local';
  const check = checkLocalBaseURL(recipient.localServer, true);
  return check.ok && check.remote ? 'hosted' : 'local';
}

/** What a request holds while it runs: the live project, this computer's model, or a slot for a variation's draft. */
export type RunResource = 'canvas' | 'local' | 'variation';

/** How many variations' drafts (#5176) may be worked on at once on hosted models, across every fan-out. */
export const MAX_VARIATIONS_AT_ONCE = 3;

/** How many requests may hold `resource` at once. */
const capacity = (resource: RunResource): number => (resource === 'variation' ? MAX_VARIATIONS_AT_ONCE : 1);

/**
 * Where an edit's changes go (#5176): the live project the canvas shows, or a draft of a conversation branch's design
 * of its own (a variation), which leaves the live project free for the author and every other request.
 */
export type RunTarget = 'canvas' | 'draft';

/** A request as the scheduler weighs it. */
export interface SchedulerRun {
  id: string;
  /** ask: a read-only question; edit: a request that may change the site. */
  mode: 'edit' | 'ask';
  lane: RunLane;
  /** Where an edit's changes go: the live project unless said (RunTarget). */
  target?: RunTarget;
  /** Started (holding what it needs) or still waiting. */
  started: boolean;
  /** When it was admitted, as a count: the lower one was sent first. */
  seq: number;
  /**
   * The IDs of the messages its model is sent before its own request, oldest first: what a local server's cache can
   * keep from one request to the next. Only read for requests on this computer.
   */
  prefix: readonly string[];
}

/** What the scheduler decided: the requests to start now, and where each one still waiting stands. */
export interface SchedulerPlan {
  /** The waiting requests to start now, in the order to start them. */
  start: string[];
  /**
   * Each request still waiting after those start, in the order they will be weighed, with its place in line: 1 when
   * nothing still waiting goes before it in any line it waits in.
   */
  waiting: Array<{ id: string; position: number }>;
  /** The local requests whose order is fixed (see localOrder): pass it to the next plan. */
  batch: string[];
}

/** What request `run` holds while it runs. */
export function resourcesOf(run: Pick<SchedulerRun, 'mode' | 'lane' | 'target'>): RunResource[] {
  const held: RunResource[] = [];
  const draft = run.mode === 'edit' && run.target === 'draft';
  if (run.mode === 'edit' && !draft) held.push('canvas');
  if (run.lane === 'local') held.push('local');
  // On this computer's model, its one slot is all a variation needs: it never takes a hosted variation's place.
  else if (draft) held.push('variation');
  return held;
}

/** How many messages `a` and `b` share from their start. */
export function sharedPrefix(a: readonly string[], b: readonly string[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/**
 * The requests waiting for this computer's model, in the order they take it. Those in `batch` (the ones already
 * waiting when the model last went to a new request, in the order they were given then) go first, as they were
 * ordered, so a stream of newer forks of one conversation never holds an older thread back for long. The rest follow,
 * each next one the one sharing the most messages with the conversation before it (the last of the batch, else the
 * server's last, `anchor`), ties in the order sent.
 */
export function localOrder<T extends Pick<SchedulerRun, 'id' | 'seq' | 'prefix'>>(
  waiting: readonly T[],
  anchor: readonly string[] | null,
  batch: readonly string[] = []
): T[] {
  const order = batch.flatMap((id) => waiting.filter((r) => r.id === id));
  const left = waiting.filter((r) => !order.includes(r)).sort((a, b) => a.seq - b.seq);
  let last = order.at(-1)?.prefix ?? anchor ?? [];
  while (left.length) {
    let best = 0;
    let most = -1;
    for (let i = 0; i < left.length; i++) {
      const shared = sharedPrefix(last, left[i].prefix);
      if (shared > most) {
        most = shared;
        best = i;
      }
    }
    const [next] = left.splice(best, 1);
    order.push(next);
    last = next.prefix;
  }
  return order;
}

/**
 * The order waiting requests are weighed in: the order they were sent, except that those for this computer's model
 * take the places those requests had among the rest in the order localOrder gives them. An edit among them never
 * moves past an edit for a hosted model, either way: edits change the project in the order they were sent, whichever
 * model each goes to. So each place goes to the first in localOrder that may take it, and once the places left before
 * the next hosted edit are only enough for the local edits sent before it, those edits take them.
 */
export function waitingOrder<T extends SchedulerRun>(
  waiting: readonly T[],
  anchor: readonly string[] | null,
  batch: readonly string[] = []
): T[] {
  const sent = [...waiting].sort((a, b) => a.seq - b.seq);
  const edit = (r: T) => resourcesOf(r).includes('canvas');
  // Which stretch between hosted edits each local request was sent in.
  const stretch = new Map<T, number>();
  let hosted = 0;
  for (const r of sent) {
    if (r.lane !== 'local') hosted += edit(r) ? 1 : 0;
    else stretch.set(r, hosted);
  }
  const preferred = localOrder([...stretch.keys()], anchor, batch);
  return sent.map((r) => {
    if (r.lane !== 'local') return r;
    const here = stretch.get(r)!;
    const placesLeft = [...stretch.entries()].filter(([o, k]) => k === here && o.seq >= r.seq).length;
    const editsLeft = preferred.filter((o) => edit(o) && stretch.get(o) === here);
    const at =
      placesLeft <= editsLeft.length ? preferred.indexOf(editsLeft[0]) : preferred.findIndex((o) => !edit(o) || stretch.get(o) === here);
    return preferred.splice(at, 1)[0];
  });
}

/**
 * Plan which of `runs`' waiting requests start now. `anchor`: the messages of the conversation this computer's model
 * is working on, or worked on last (null when none), whose cache the next local request may keep. `batch`: the local
 * requests whose order was fixed when the model last went to a new request (see localOrder), which the plan gives back
 * as it now stands.
 */
export function planRuns(runs: readonly SchedulerRun[], anchor: readonly string[] | null, batch: readonly string[] = []): SchedulerPlan {
  // How many of each resource are held: most are held by one request at a time, a variation's slot by a few (capacity).
  const held = new Map<RunResource, number>();
  const take = (r: RunResource) => held.set(r, (held.get(r) ?? 0) + 1);
  const free = (r: RunResource) => (held.get(r) ?? 0) < capacity(r);
  for (const run of runs) if (run.started) for (const r of resourcesOf(run)) take(r);
  // One going on this computer is what its server holds now: the next one is weighed against it.
  const going = runs.find((r) => r.started && r.lane === 'local');
  const order = waitingOrder(
    runs.filter((r) => !r.started),
    going ? going.prefix : anchor,
    batch
  );
  // What a request still waiting has kept its place for: nothing after it in that line goes first.
  const kept = new Set<RunResource>();
  const start: string[] = [];
  const still: SchedulerRun[] = [];
  let localStarted = false;
  for (const run of order) {
    const needs = resourcesOf(run);
    if (needs.every((r) => free(r) && !kept.has(r))) {
      for (const r of needs) take(r);
      start.push(run.id);
      if (run.lane === 'local') localStarted = true;
    } else {
      for (const r of needs) kept.add(r);
      still.push(run);
    }
  }
  // Its place: one after every request ahead that it waits for, itself or through another it waits for.
  const waiting = still.map((run, i) => {
    const waitsOn = new Set<RunResource>(resourcesOf(run));
    let ahead = 0;
    for (let j = i - 1; j >= 0; j--) {
      const needs = resourcesOf(still[j]);
      if (!needs.some((r) => waitsOn.has(r))) continue;
      ahead++;
      for (const r of needs) waitsOn.add(r);
    }
    return { id: run.id, position: ahead + 1 };
  });
  const localStill = still.filter((r) => r.lane === 'local').map((r) => r.id);
  const left = batch.filter((id) => localStill.includes(id));
  // The model went to a request with no batch left to finish: those waiting now are the next batch, in this order.
  return { start, waiting, batch: localStarted && !left.length ? localStill : left };
}
