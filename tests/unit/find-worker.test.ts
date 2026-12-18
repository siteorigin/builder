/**
 * Find and replace's search and review, worked out by the editor's project worker (#4299): the worker's answers are
 * the ones the editor worked out on its own thread before, cloned as the browser sends them, a search is taken in
 * parts and let go when it is no longer wanted, and an answer of a project since changed is never the editor's.
 */
import { describe, expect, it } from 'vitest';
import { packsGeneration } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { frozen } from '@shared/frozen';
import { copyEditableProps } from '@engine/copy-editor';
import type { ProjectState } from '@shared/types';
import { contentFields, findContent, findContentSteps, planReplace, sampleContactMatches } from '@shared/find-content';
import { guestBatchProblem, guestMatches } from '../../src/renderer/src/lib/find-guest';
import { createMirror } from '../../src/renderer/src/lib/project-worker/mirror';
import {
  createProjectWorkerBridge,
  ProjectQueryError,
  type OpenProject,
  type WorkerLike
} from '../../src/renderer/src/lib/project-worker/bridge';
import type { FromWorker, ProjectQuery, QueryHandler, Stamp, ToWorker } from '../../src/renderer/src/lib/project-worker/protocol';
import { findSiteContent, type SiteFind } from '../../src/renderer/src/lib/project-worker/queries/find-content';
import findAnswer from '../../src/renderer/src/lib/project-worker/queries/find-content.worker-query';
import { reviewReplace } from '../../src/renderer/src/lib/project-worker/queries/plan-replace';
import planAnswer from '../../src/renderer/src/lib/project-worker/queries/plan-replace.worker-query';

const HANDLERS = [findAnswer, planAnswer] as QueryHandler[];

/** The business starter with a paragraph of its own on the home page. */
function site(text = 'Acme fires on Fridays. Visit ACME soon.'): ProjectState {
  const s = createStarterState('business', 'Acme Kilns', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  return frozen(applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'paragraph', text }]).state);
}

const find = (over: Partial<SiteFind>): SiteFind => ({
  query: '',
  matchCase: false,
  wholeWord: false,
  sample: null,
  role: null,
  grant: null,
  ...over
});

/** A worker holding `state`, its tasks run by hand; `sliceMs` 0 takes one step a part. */
function worker(state: ProjectState, sliceMs = 8) {
  const tasks: Array<() => void> = [];
  const posted: FromWorker[] = [];
  let clock = 0;
  const mirror = createMirror(
    HANDLERS,
    {
      post: (m) => void posted.push(structuredClone(m)),
      install: () => undefined,
      later: (fn) => void tasks.push(fn),
      now: () => (clock += 1)
    },
    sliceMs
  );
  const stamp: Stamp = { opening: 'w1', seq: 1, revision: 1, packs: packsGeneration() };
  mirror.receive(structuredClone({ kind: 'seed', stamp, state, packs: [] } satisfies ToWorker));
  let ids = 0;
  return {
    posted,
    tasks,
    send: <I, O>(query: ProjectQuery<I, O>, input: I) => {
      const id = ++ids;
      mirror.receive(structuredClone({ kind: 'query', id, stamp, query: query.id, input } satisfies ToWorker));
      return id;
    },
    cancel: (id: number) => mirror.receive({ kind: 'cancel', id }),
    step: () => tasks.shift()?.(),
    /** `query`'s answer, every part of the work run. */
    ask<I, O>(query: ProjectQuery<I, O>, input: I): O {
      const id = this.send(query, input);
      while (tasks.length) this.step();
      const a = posted.find((m) => m.kind !== 'lost' && m.id === id);
      if (!a || a.kind !== 'answer') throw new Error(`No answer: ${JSON.stringify(a)}`);
      return a.value as O;
    }
  };
}

describe('Find and replace’s search in the project worker (#4299)', () => {
  it('finds what the editor found on its own thread, cloned whole', () => {
    const s = site();
    const w = worker(s);
    const answer = w.ask(findSiteContent, find({ query: 'acme' }));
    const local = findContent(s, 'acme');
    expect(local.length).toBeGreaterThan(2);
    expect(answer).toEqual({ matches: local, caseless: null });
    // Whole word and Match case reach the worker.
    expect(w.ask(findSiteContent, find({ query: 'ACME', matchCase: true })).matches).toEqual(findContent(s, 'ACME', { matchCase: true }));
    expect(w.ask(findSiteContent, find({ query: 'acm', wholeWord: true })).matches).toEqual([]);
  });

  it('says how many a search without Match case would find, and whether they differ only in capitals', () => {
    const w = worker(site('Acme fires on Fridays.'));
    expect(w.ask(findSiteContent, find({ query: 'FRIDAYS', matchCase: true }))).toEqual({
      matches: [],
      caseless: { count: 1, capitalsOnly: true }
    });
    // Found without Match case: no hint is worked out.
    expect(w.ask(findSiteContent, find({ query: 'FRIDAYS' })).caseless).toBeNull();
    // Accents count as a difference beyond capitals.
    const accented = worker(site('Brunch in Zürich on Fridays.'));
    expect(accented.ask(findSiteContent, find({ query: 'ZURICH', matchCase: true })).caseless).toEqual({ count: 1, capitalsOnly: false });
  });

  it('finds nothing for blank words, and a sample contact detail wherever the website shows it', () => {
    const s = site();
    const w = worker(s);
    expect(w.ask(findSiteContent, find({ query: '   ' }))).toEqual({ matches: [], caseless: null });
    const sample = sampleContactMatches(s).find((g) => g.kind === 'email')!.matches;
    expect(sample.length).toBeGreaterThan(0);
    expect(w.ask(findSiteContent, find({ query: 'anything', sample: 'email' })).matches).toEqual(sample);
  });

  it('holds what a live session guest’s role does not reach', () => {
    const s = site();
    const grant = { props: copyEditableProps(s), paused: false };
    const w = worker(s);
    const found = w.ask(findSiteContent, find({ query: 'acme', role: 'copy-editor', grant })).matches;
    expect(found).toEqual(guestMatches(s, findContent(s, 'acme'), 'copy-editor', grant));
    expect(found.some((m) => m.hostOnly)).toBe(true);
  });

  it('searches a field at a time, and lets a search go when it is cancelled', () => {
    const s = site();
    const fields = contentFields(s);
    const steps = findContentSteps(s, 'acme', {}, fields);
    let yields = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) yields++;
    expect(yields).toBe(fields.length);
    expect(step.value).toEqual(findContent(s, 'acme'));

    // One step a part: the search is still going after a few parts, and once cancelled it never answers.
    const w = worker(s, 0);
    const id = w.send(findSiteContent, find({ query: 'acme' }));
    for (let i = 0; i < 3; i++) w.step();
    expect(w.posted).toEqual([]);
    w.cancel(id);
    while (w.tasks.length) w.step();
    expect(w.posted).toEqual([]);
  });
});

describe('Find and replace’s review in the project worker (#4299)', () => {
  it('dry-runs the replacement the editor would, with the guest check', () => {
    const s = site();
    const w = worker(s);
    const chosen = w.ask(findSiteContent, find({ query: 'acme' })).matches.filter((m) => !m.blocked);
    const review = w.ask(reviewReplace, {
      chosen,
      replacement: 'Birch',
      listed: [],
      listedWords: [],
      calls: [],
      labelsOff: [],
      sample: null,
      role: null,
      grant: null
    });
    const local = planReplace(s, chosen, 'Birch');
    expect(local.error).toBeUndefined();
    expect(review).toEqual({ plan: local, calls: [], labels: [], entries: [], refused: [], remainderOk: false, guestRefusal: null });
    // A copy editor's batch the host would refuse (it changes the site's name, the host's) is said, as the editor said it.
    const grant = { props: copyEditableProps(s), paused: false };
    const asCopyEditor = w.ask(reviewReplace, {
      chosen,
      replacement: 'Birch',
      listed: [],
      listedWords: [],
      calls: [],
      labelsOff: [],
      sample: null,
      role: 'copy-editor',
      grant
    });
    expect(asCopyEditor.guestRefusal).toBeTruthy();
    expect(asCopyEditor.guestRefusal).toBe(guestBatchProblem(s, local, 'copy-editor', grant));
  });

  it('names the links a removal is refused for, and whether the rest goes through without them', () => {
    const s = site();
    // The starter's sample email in its words and its links: emptying a link's address is refused, its words are not.
    const chosen = findContent(s, 'example').filter((m) => !m.blocked);
    const links = chosen.filter((m) => m.kind === 'link');
    expect(links.length).toBeGreaterThan(0);
    expect(chosen.length).toBeGreaterThan(links.length);
    const local = planReplace(s, chosen, '');
    expect(local.error).toBeDefined();
    const refused = links.filter((m) => planReplace(s, [m], '').error).map((m) => m.id);
    expect(refused.length).toBeGreaterThan(0);
    const rest = chosen.filter((m) => !refused.includes(m.id));

    const review = worker(s).ask(reviewReplace, {
      chosen,
      replacement: '',
      listed: [],
      listedWords: [],
      calls: [],
      labelsOff: [],
      sample: null,
      role: null,
      grant: null
    });
    expect(review.plan).toEqual(local);
    expect(review.refused).toEqual(refused);
    expect(review.remainderOk).toBe(!planReplace(s, rest, '').error);
    expect(review.guestRefusal).toBeNull();
  });
});

describe('an answer of a project since changed (#4299)', () => {
  it('is never the editor’s: a review asked as the site changes is refused as stale, and one asked again keeps the change', async () => {
    let project: OpenProject = { workspaceKey: 'w1', revision: 1, state: site('Acme Friday.') };
    const listeners = new Set<() => void>();
    const tasks: Array<() => void> = [];
    class Fake implements WorkerLike {
      onmessage: WorkerLike['onmessage'] = null;
      onerror: WorkerLike['onerror'] = null;
      onmessageerror: WorkerLike['onmessageerror'] = null;
      mirror = createMirror(HANDLERS, {
        post: (m) => void tasks.push(() => this.onmessage?.({ data: structuredClone(m) })),
        install: () => undefined,
        later: (fn) => void tasks.push(fn),
        now: () => performance.now()
      });
      postMessage(m: ToWorker) {
        const sent = structuredClone(m);
        tasks.push(() => this.mirror.receive(sent));
      }
      terminate() {}
    }
    const bridge = createProjectWorkerBridge({
      project: () => project,
      subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
      packs: () => ({ generation: packsGeneration(), list: () => [] }),
      spawn: () => new Fake()
    });
    const drain = async () => {
      while (tasks.length) tasks.shift()!();
      await Promise.resolve();
    };
    const found = bridge.ask(findSiteContent, find({ query: 'Acme Friday' }));
    await drain();
    const chosen = (await found).matches.filter((m) => !m.blocked && m.field.owner.kind === 'page');
    expect(chosen).toHaveLength(1);

    // The review is asked, and the paragraph changes to Acme Saturday before it is answered.
    const review = bridge.ask(reviewReplace, {
      chosen,
      replacement: 'Birch',
      listed: [],
      listedWords: [],
      calls: [],
      labelsOff: [],
      sample: null,
      role: null,
      grant: null
    });
    const m = chosen[0];
    const friday = findContent(project.state, 'Friday').filter((x) => x.field.nodeId === m.field.nodeId);
    const changed = frozen(applyOperations(project.state, planReplace(project.state, friday, 'Saturday').operations).state);
    project = { ...project, revision: 2, state: changed };
    for (const fn of listeners) fn();
    await drain();
    await expect(review).rejects.toEqual(new ProjectQueryError('stale', 'The project changed before its question was answered.'));

    // Asked again, of the project as it is now: what Friday was is found no more, and Saturday stays.
    const again = bridge.ask(findSiteContent, find({ query: 'Acme Friday' }));
    await drain();
    expect((await again).matches.filter((x) => x.field.owner.kind === 'page')).toEqual([]);
    const now = bridge.ask(findSiteContent, find({ query: 'Acme' }));
    await drain();
    const fresh = (await now).matches.filter((x) => !x.blocked && x.field.nodeId === m.field.nodeId);
    const plan = bridge.ask(reviewReplace, {
      chosen: fresh,
      replacement: 'Birch',
      listed: [],
      listedWords: [],
      calls: [],
      labelsOff: [],
      sample: null,
      role: null,
      grant: null
    });
    await drain();
    expect(JSON.stringify((await plan).plan.operations)).toContain('Birch Saturday.');
  });
});
