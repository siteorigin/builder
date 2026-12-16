/**
 * The editor's project worker (#4277): a copy of the open project's state kept away from the editor's thread, which
 * answers questions about it. Here the editor's side (bridge.ts) and the worker's (mirror.ts) run together, joined by a
 * worker that hands each message on as the browser does (a structured clone, in order, a task at a time), with the
 * project as the editor's store holds it: each state made by the real feed and reader from the one before
 * (shared/project-feed.ts), as transport.ts makes it. The real worker, built and loaded under the editor's content
 * security policy, is tested in project-worker-browser.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listThemes, packsGeneration, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { frozen } from '@shared/frozen';
import { applyState, diffState, ProjectFeed, ProjectFeedReader } from '@shared/project-feed';
import {
  createProjectWorkerBridge,
  ProjectQueryError,
  type OpenProject,
  type WorkerLike
} from '../../src/renderer/src/lib/project-worker/bridge';
import { createMirror, SLICE_MS } from '../../src/renderer/src/lib/project-worker/mirror';
import {
  answers,
  projectQuery,
  type FromWorker,
  type QueryHandler,
  type ToWorker
} from '../../src/renderer/src/lib/project-worker/protocol';
import { askFor, type AnswerSource } from '../../src/renderer/src/lib/project-worker/answer';
import { projectInfo } from '../../src/renderer/src/lib/project-worker/queries/project-info';
import projectInfoAnswer from '../../src/renderer/src/lib/project-worker/queries/project-info.worker-query';
import { commandSearch } from '../../src/renderer/src/lib/project-worker/queries/command-search';
import commandSearchAnswer from '../../src/renderer/src/lib/project-worker/queries/command-search.worker-query';

// The editor's project worker as the editor has it, on its store: renderer code outside this test project's types,
// loaded by a path the type checker does not follow.
const load = (path: string) => import(/* @vite-ignore */ path);
const { projectWorker } = (await load('../../src/renderer/src/lib/project-worker/index')) as {
  projectWorker: import('../../src/renderer/src/lib/project-worker/bridge').ProjectWorkerBridge;
};
const { useStore } = (await load('../../src/renderer/src/store')) as {
  useStore: { setState(patch: { screen?: 'welcome' | 'editor'; snapshot?: ProjectSnapshot | null }): void };
};

const run = (s: ProjectState, ...ops: EditOperation[]) => frozen(applyOperations(s, ops).state);
const STARTED = run(
  createStarterState('business', 'Riverside Studio', false),
  { type: 'collection.create', collectionId: 'posts' } as EditOperation,
  ...['First post', 'Second post', 'Third post'].map((title) => ({ type: 'entry.create', collectionId: 'posts', title }) as EditOperation)
);
function setText(s: ProjectState, value: string): EditOperation {
  const home = s.pages[s.site.homePageId];
  for (const [nodeId, node] of Object.entries(home.nodes)) {
    if (node.kind !== 'instance') continue;
    const prop = Object.entries((node as InstanceNode).props).find(([, v]) => typeof v === 'string')?.[0];
    if (prop) return { type: 'instance.setProp', owner: { kind: 'page', id: s.site.homePageId }, nodeId, prop, value } as EditOperation;
  }
  throw new Error('The starter’s home page has no text to edit.');
}

/** The whole state, as the worker holds it. */
const wholeState = projectQuery<void, ProjectState>('test-whole-state');
/** Counts to `n`, a step at a time, each step a few milliseconds long; notes when it is let go. */
const counting = projectQuery<{ n: number; tag: string }, number>('test-counting');
const failing = projectQuery<void, never>('test-failing');
const unsendable = projectQuery<void, () => void>('test-unsendable');
const unknown = projectQuery<void, void>('test-unknown');

/** A main process, an editor's store and the worker between them. */
function world() {
  let clock = 0;
  /** Questions the worker let go of, by tag, and the steps each took. */
  const closed: string[] = [];
  const steps: Record<string, number> = {};
  const handlers: QueryHandler[] = [
    projectInfoAnswer as QueryHandler,
    commandSearchAnswer as QueryHandler,
    // oxlint-disable-next-line eslint/require-yield -- an answer worked out in one step
    answers(wholeState, function* (_input, { state }) {
      return state;
    }) as QueryHandler,
    answers(counting, function* ({ n, tag }) {
      try {
        for (let i = 0; i < n; i++) {
          clock += 3;
          steps[tag] = (steps[tag] ?? 0) + 1;
          yield;
        }
        return n;
      } finally {
        closed.push(tag);
      }
    }) as QueryHandler,
    // oxlint-disable-next-line eslint/require-yield -- an answer that fails before its first step
    answers(failing, function* () {
      throw new Error('That cannot be worked out.');
    }) as QueryHandler,
    // oxlint-disable-next-line eslint/require-yield -- an answer worked out in one step
    answers(unsendable, function* () {
      return () => undefined;
    }) as QueryHandler
  ];

  /** The worker's tasks, in order: messages from the editor and its own work. */
  const tasks: Array<() => void> = [];
  class FakeWorker implements WorkerLike {
    onmessage: WorkerLike['onmessage'] = null;
    onerror: WorkerLike['onerror'] = null;
    onmessageerror: WorkerLike['onmessageerror'] = null;
    terminated = false;
    received: ToWorker[] = [];
    outbox: FromWorker[] = [];
    installed: string[][] = [];
    mirror = createMirror(handlers, {
      // postMessage clones as it sends, so an answer that cannot be cloned throws here as it does in a browser.
      post: (m) => void (this.terminated || this.outbox.push(structuredClone(m))),
      install: (packs, kept) =>
        void this.installed.push([...packs.map((p) => `${p.id}@${p.version}`), ...kept.map((p) => `${p.id}@${p.version} kept`)]),
      later: (fn) => void tasks.push(() => this.terminated || fn()),
      now: () => clock
    });
    postMessage(m: ToWorker) {
      const sent = structuredClone(m);
      this.received.push(sent);
      tasks.push(() => this.terminated || this.mirror.receive(sent));
    }
    terminate() {
      this.terminated = true;
    }
    /** Hands the editor what the worker has sent so far. */
    deliver() {
      for (const data of this.outbox.splice(0)) this.onmessage?.({ data });
    }
  }

  const workers: FakeWorker[] = [];
  const listeners = new Set<() => void>();
  let project: OpenProject | null = null;
  let generation = 1;
  let packs = [{ id: 'foundation', version: '1.0.0' }] as ThemePack[];
  let kept: ThemePack[] = [];
  const bridge = createProjectWorkerBridge({
    project: () => project,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    packs: () => ({ generation, list: () => packs, kept: () => kept }),
    spawn: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    }
  });
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  // The main process's side and the editor's reader, as transport.ts reads each change.
  let feed = new ProjectFeed();
  let reader = new ProjectFeedReader();
  let revision = 0;
  let state = STARTED;
  const snapshotOf = (s: ProjectState, workspaceKey: string): ProjectSnapshot =>
    ({
      dir: '/projects/riverside',
      state: s,
      revision,
      history: { canUndo: false, canRedo: false, entries: [] },
      diagnostics: [],
      runtime: { state: 'ready', url: 'http://localhost:5173/' },
      recoveryNotes: [],
      aiBusy: false,
      aiRunId: null,
      assetUsage: {},
      missingAssets: [],
      conflicts: [],
      localState: {},
      workspaceKey,
      recentExports: []
    }) as unknown as ProjectSnapshot;
  let key = '/projects/riverside#1';

  return {
    bridge,
    workers,
    listeners,
    closed,
    steps,
    get project() {
      return project;
    },
    get state() {
      return state;
    },
    /** How many theme catalogues the editor has loaded. */
    get generation() {
      return generation;
    },
    /** The project opened in the editor: the store holds its first copy. */
    open(workspaceKey = '/projects/riverside#1', s: ProjectState = STARTED) {
      key = workspaceKey;
      feed = new ProjectFeed();
      reader = new ProjectFeedReader();
      state = s;
      revision++;
      project = reader.read(structuredClone(feed.next(snapshotOf(state, key))))!;
      notify();
    },
    /** An edit made in the main process, read by the editor and put in its store. */
    edit(...ops: EditOperation[]) {
      state = run(state, ...ops);
      revision++;
      project = reader.read(structuredClone(feed.next(snapshotOf(state, key))))!;
      notify();
    },
    /** An edit put in the store without this bridge hearing of it: a listener before it threw, say. */
    editUnheard(...ops: EditOperation[]) {
      state = run(state, ...ops);
      revision++;
      project = reader.read(structuredClone(feed.next(snapshotOf(state, key))))!;
    },
    /** The editor asked for the whole project again (a resync): the next copy shares nothing with the one before. */
    resync() {
      feed.reset();
      project = reader.read(structuredClone(feed.next(snapshotOf(state, key))))!;
      notify();
    },
    /** Only the revision moved: the same state, as the reader keeps it when no document changed. */
    bump() {
      revision++;
      project = { ...project!, revision };
      notify();
    },
    /** A guest's copy of the host's project from a live session: whole every time, sharing nothing. */
    guest(s: ProjectState, rev: number, joinId = 'j1') {
      key = `remote:${joinId}`;
      state = s;
      project = { workspaceKey: key, revision: rev, state: structuredClone(s) };
      notify();
    },
    /** Another theme catalogue loaded in the editor. */
    reloadPacks(list: ThemePack[], keptBeside: ThemePack[] = []) {
      packs = list;
      kept = keptBeside;
      generation++;
      notify();
    },
    /** The project closed: Welcome again. */
    close() {
      project = null;
      notify();
    },
    advance(ms: number) {
      clock += ms;
    },
    /** One task of the worker's. */
    step() {
      tasks.shift()?.();
    },
    /** Every message and task, both ways, until nothing is left; then the promises settled. */
    async settle() {
      for (let i = 0; i < 10_000 && (tasks.length || workers.some((w) => w.outbox.length)); i++) {
        while (tasks.length) tasks.shift()!();
        for (const w of workers) w.deliver();
      }
      await new Promise((r) => setTimeout(r, 0));
    },
    /** What `promise` came to. */
    async outcome<T>(promise: Promise<T>): Promise<{ value: T } | { error: unknown }> {
      return promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
    }
  };
}

type World = ReturnType<typeof world>;
const reason = (o: { value: unknown } | { error: unknown }) => ('error' in o && o.error instanceof ProjectQueryError ? o.error.reason : o);
const lastPatch = (w: World) => {
  const msgs = w.workers.at(-1)!.received;
  const m = msgs[msgs.length - 1];
  if (m.kind !== 'patch') throw new Error(`The last message was a ${m.kind}.`);
  return m;
};
const ask = async <O>(w: World, p: Promise<O>) => {
  const out = w.outcome(p);
  await w.settle();
  return out;
};

let open: World[] = [];
afterEach(() => {
  for (const w of open.splice(0)) w.bridge.stop();
});
const make = () => {
  const w = world();
  open.push(w);
  return w;
};

describe('the project worker’s lifecycle', () => {
  it('starts nothing on Welcome, nor for an open project nobody asks about', async () => {
    const w = make();
    // Welcome: a question has no project to be about.
    expect(reason(await ask(w, w.bridge.ask(projectInfo, undefined)))).toBe('closed');
    w.open();
    for (let i = 0; i < 5; i++) w.edit(setText(w.state, `Edit ${i}`));
    w.close();
    expect(w.workers).toEqual([]);
    expect(w.listeners.size).toBe(0);
    expect(w.bridge.running).toBe(false);
  });

  it('starts with the first question, from the project as the editor holds it, and answers from its copy', async () => {
    const w = make();
    w.open();
    const out = await ask(w, w.bridge.ask(projectInfo, undefined));
    expect(w.workers.length).toBe(1);
    const [seed] = w.workers[0].received;
    // The state alone, with the themes: nothing else of the snapshot goes.
    expect(seed.kind).toBe('seed');
    if (seed.kind !== 'seed') return;
    expect(Object.keys(seed).sort()).toEqual(['kept', 'kind', 'packs', 'stamp', 'state']);
    expect(seed.state).toEqual(w.project!.state);
    expect(seed.stamp).toEqual({ opening: '/projects/riverside#1', seq: 1, revision: w.project!.revision, packs: 1 });
    expect(w.workers[0].installed).toEqual([['foundation@1.0.0']]);
    expect(out).toEqual({
      value: {
        name: 'Riverside Studio',
        pages: Object.keys(STARTED.pages).length,
        components: Object.keys(STARTED.components).length,
        entries: 3,
        theme: { id: STARTED.themeLock.theme.id, loaded: expect.any(String) }
      }
    });
    // The same worker answers the next question.
    await ask(w, w.bridge.ask(projectInfo, undefined));
    expect(w.workers.length).toBe(1);
  });

  it('ends when the project closes, answering what was waiting, and keeps nothing of it; reopening starts afresh', async () => {
    const w = make();
    for (let round = 0; round < 3; round++) {
      w.open(`/projects/riverside#${round + 1}`);
      await ask(w, w.bridge.ask(projectInfo, undefined));
      const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: `round ${round}` }));
      w.step();
      w.close();
      expect(reason(await waiting)).toBe('closed');
      expect(w.workers[round].terminated).toBe(true);
      expect(w.bridge.running).toBe(false);
      expect(w.listeners.size).toBe(0);
      // Asked once it has closed: no worker starts for a project that is not open.
      expect(reason(await ask(w, w.bridge.ask(projectInfo, undefined)))).toBe('closed');
    }
    // One worker for each opening asked about, every one of them ended.
    expect(w.workers.map((x) => x.terminated)).toEqual([true, true, true]);
  });

  it('ends its worker when another opening is shown (a guest joining a live session), and starts one for it when asked', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'local' }));
    w.guest(run(STARTED, setText(STARTED, 'The host’s words')), 7);
    expect(reason(await waiting)).toBe('closed');
    expect(w.workers[0].terminated).toBe(true);
    expect(w.bridge.running).toBe(false);
    const whole = await ask(w, w.bridge.ask(wholeState, undefined));
    expect(w.workers.length).toBe(2);
    expect(whole).toEqual({ value: w.project!.state });
    expect(w.workers[1].received[0]).toMatchObject({ kind: 'seed', stamp: { opening: 'remote:j1', revision: 7 } });
  });

  it('ends a worker whose script fails, and starts another for the next question', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'x' }));
    const preventDefault = vi.fn();
    w.workers[0].onerror?.({ message: 'Failed to load the worker', preventDefault });
    // Handled here, not reported again as the page's own error.
    expect(preventDefault).toHaveBeenCalledOnce();
    const out = await waiting;
    expect(reason(out)).toBe('failed');
    expect((out as { error: Error }).error.message).toMatch(/Failed to load the worker/);
    expect(w.workers[0].terminated).toBe(true);
    expect(await ask(w, w.bridge.ask(projectInfo, undefined))).toMatchObject({ value: { name: 'Riverside Studio' } });
    expect(w.workers.length).toBe(2);
    expect(w.workers[1].terminated).toBe(false);
  });

  it('ends a worker that lost its copy, or sent what could not be read, failing what was asked of it', async () => {
    const w = make();
    w.open();
    const lost = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'lost' }));
    w.workers[0].onmessage!({ data: { kind: 'lost', message: 'A message from the editor could not be read.' } });
    expect(reason(await lost)).toBe('failed');
    expect(w.workers[0].terminated).toBe(true);
    expect(w.listeners.size).toBe(0);
    const unread = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'unread' }));
    w.workers[1].onmessageerror!();
    expect(reason(await unread)).toBe('failed');
    expect(w.workers[1].terminated).toBe(true);
    expect(await ask(w, w.bridge.ask(counting, { n: 1, tag: 'after' }))).toEqual({ value: 1 });
    expect(w.workers.length).toBe(3);
  });

  it('ends the worker when told to, as a close does', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'x' }));
    w.bridge.stop();
    expect(reason(await waiting)).toBe('closed');
    expect(w.workers[0].terminated).toBe(true);
    expect(w.listeners.size).toBe(0);
    expect(w.bridge.running).toBe(false);
  });

  it('fails a question, and ends the worker, when what it would send cannot be sent', async () => {
    const w = make();
    w.open();
    const unsendablePacks = [{ id: 'foundation', version: '9.0.0', render: () => undefined }] as unknown as ThemePack[];
    // Its first copy cannot be sent: nothing is left running.
    w.reloadPacks(unsendablePacks);
    const unstarted = await ask(w, w.bridge.ask(projectInfo, undefined));
    expect(reason(unstarted)).toBe('failed');
    expect((unstarted as { error: Error }).error.message).toMatch(/could not be started/);
    expect(w.bridge.running).toBe(false);
    expect(w.workers[0].terminated).toBe(true);
    expect(w.listeners.size).toBe(0);
    // A change that cannot be sent: what was asked of the copy fails, and the worker is ended.
    w.reloadPacks([{ id: 'foundation', version: '1.0.0' }] as ThemePack[]);
    const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'x' }));
    expect(() => w.reloadPacks(unsendablePacks)).not.toThrow();
    expect(reason(await waiting)).toBe('failed');
    expect(w.workers[1].terminated).toBe(true);
    expect(w.listeners.size).toBe(0);
    // An input that cannot be sent fails its own question, and nothing else.
    w.reloadPacks([{ id: 'foundation', version: '1.0.0' }] as ThemePack[]);
    const controller = new AbortController();
    const unsendableInput = await ask(w, w.bridge.ask(counting, { n: 1, tag: () => 'x' } as never, { signal: controller.signal }));
    expect(reason(unsendableInput)).toBe('failed');
    const sent = w.workers[2].received.length;
    controller.abort();
    expect(w.workers[2].received.length).toBe(sent);
    expect(await ask(w, w.bridge.ask(counting, { n: 1, tag: 'after' }))).toEqual({ value: 1 });
    expect(w.workers.length).toBe(3);
  });
});

describe('the command menu’s search (#4298)', () => {
  it('finds the site’s entries and words in the worker’s copy, and finds them anew after an edit', async () => {
    const w = make();
    w.open();
    const before = await ask(w, w.bridge.ask(commandSearch, { query: 'post', role: null }));
    if (!('value' in before)) throw before.error;
    // The collection, then its entries.
    expect(before.value.targets.map((t) => t.name)).toEqual(['Posts', 'First post', 'Second post', 'Third post']);
    expect(before.value.targetTotal).toBe(4);

    const [first] = Object.keys(w.state.collections.posts.entries);
    w.edit({ type: 'entry.update', collectionId: 'posts', entryId: first, title: 'Harbour lights' } as EditOperation);
    const after = await ask(w, w.bridge.ask(commandSearch, { query: 'harbour lights', role: null }));
    if (!('value' in after)) throw after.error;
    expect(after.value.targets.map((t) => [t.entryId, t.name])).toEqual([[first, 'Harbour lights']]);
    // And never for a guest, whose Content is the host's.
    const guest = await ask(w, w.bridge.ask(commandSearch, { query: 'harbour lights', role: 'viewer' }));
    expect(guest).toMatchObject({ value: { targets: [], targetTotal: 0 } });
  });

  it('stops working out a search given up for the next keystroke’s, and answers that one', async () => {
    const w = make();
    w.open();
    const typing = new AbortController();
    const first = w.outcome(w.bridge.ask(commandSearch, { query: 'firs', role: null }, { signal: typing.signal }));
    typing.abort(new DOMException('Superseded', 'AbortError'));
    const next = await ask(w, w.bridge.ask(commandSearch, { query: 'first', role: null }));
    expect(await first).toMatchObject({ error: { name: 'AbortError' } });
    expect(next).toMatchObject({ value: { targets: [{ name: 'First post' }] } });
    expect(w.workers.at(-1)!.received.some((m) => m.kind === 'cancel')).toBe(true);
  });
});

describe('the worker’s copy of the project', () => {
  it('follows each edit with only the documents it changed, and stays the editor’s state', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    w.edit(setText(w.state, 'Fresh words on the home page'));
    const page = lastPatch(w);
    expect(page.base).toBe(1);
    expect(page.stamp.seq).toBe(2);
    // The home page alone: every other page, component, entry and document stays where it is.
    expect(page.state).toEqual({ sub: { pages: { set: { [STARTED.site.homePageId]: w.project!.state.pages[STARTED.site.homePageId] } } } });
    expect(page.packs).toBeUndefined();

    const [first, ...others] = Object.keys(w.state.collections.posts.entries);
    w.edit({ type: 'entry.update', collectionId: 'posts', entryId: first, title: 'Renamed post' } as EditOperation);
    const entry = lastPatch(w);
    expect(Object.keys(entry.state!.sub!)).toEqual(['collections']);
    expect(Object.keys(entry.state!.sub!.collections.sub!.posts.sub!.entries.set!)).toEqual([first]);
    expect(others.length).toBe(2);

    w.edit({ type: 'page.create', title: 'Workshops' } as EditOperation);
    await w.settle();
    expect(await ask(w, w.bridge.ask(wholeState, undefined))).toEqual({ value: w.project!.state });
    // Removed and reordered alike.
    const id = Object.keys(w.state.pages).find((p) => w.state.pages[p].title === 'Workshops')!;
    w.edit({ type: 'page.remove', pageId: id } as EditOperation);
    expect(await ask(w, w.bridge.ask(wholeState, undefined))).toEqual({ value: w.project!.state });
    expect(w.workers.length).toBe(1);
  });

  it('takes a whole project sent again (a resync) as every document, and stays the editor’s state', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    w.edit(setText(w.state, 'Before the resync'));
    w.resync();
    const whole = lastPatch(w);
    expect(Object.keys(whole.state!.sub!.pages.set!).sort()).toEqual(Object.keys(w.state.pages).sort());
    w.edit(setText(w.state, 'After the resync'));
    expect(Object.keys(lastPatch(w).state!.sub!.pages.set!)).toEqual([STARTED.site.homePageId]);
    expect(await ask(w, w.bridge.ask(wholeState, undefined))).toEqual({ value: w.project!.state });
  });

  it('moves its revision with the editor’s even when no document changed, sending none', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    const before = w.workers[0].received.length;
    // Nothing the worker reads changed: nothing is sent.
    for (let i = 0; i < 3; i++) w.listeners.forEach((fn) => fn());
    expect(w.workers[0].received.length).toBe(before);
    w.bump();
    const p = lastPatch(w);
    expect(p.state).toBeUndefined();
    expect(p.stamp.revision).toBe(w.project!.revision);
  });

  it('takes a guest’s copy whole each time, even at the same revision', async () => {
    const w = make();
    const host = run(STARTED, setText(STARTED, 'Host one'));
    w.guest(host, 3);
    expect(await ask(w, w.bridge.ask(wholeState, undefined))).toEqual({ value: w.project!.state });
    // The host's components put back from this app's own copies (remote-snapshot.ts): same revision, new copy.
    const again = run(host, setText(host, 'Host two'));
    w.guest(again, 3);
    expect(lastPatch(w).stamp.revision).toBe(3);
    expect(await ask(w, w.bridge.ask(wholeState, undefined))).toEqual({ value: w.project!.state });
  });

  it('is sent the editor’s themes again when it loads others, and only then', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    w.edit(setText(w.state, 'No new themes'));
    expect(lastPatch(w).packs).toBeUndefined();
    // With the release 1.1.0 replaced kept beside it (#5350), which a section placed from it is read against (#5352).
    w.reloadPacks([{ id: 'foundation', version: '1.1.0' }] as ThemePack[], [{ id: 'foundation', version: '1.0.0' }] as ThemePack[]);
    const p = lastPatch(w);
    expect(p.state).toBeUndefined();
    expect(p.stamp.packs).toBe(2);
    expect(p.packs?.map((x) => x.version)).toEqual(['1.1.0']);
    expect(p.kept?.map((x) => x.version)).toEqual(['1.0.0']);
    await w.settle();
    expect(w.workers[0].installed).toEqual([['foundation@1.0.0'], ['foundation@1.1.0', 'foundation@1.0.0 kept']]);
  });
});

describe('answers that are no longer the project’s', () => {
  it('drops a question when the project changes before its answer, and the worker stops working it out', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(counting, { n: 20, tag: 'outrun' }));
    // The worker has its seed and the question, and has begun.
    w.step();
    w.step();
    w.step();
    w.edit(setText(w.state, 'Typed meanwhile'));
    expect(reason(await waiting)).toBe('stale');
    await w.settle();
    // Let go where it stood, never answered.
    expect(w.closed).toEqual(['outrun']);
    expect(w.steps.outrun).toBeLessThan(20);
    // Asked again, of the project as it is now.
    expect(await ask(w, w.bridge.ask(counting, { n: 2, tag: 'again' }))).toEqual({ value: 2 });
  });

  it('drops an answer already on its way when the project changed meanwhile', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(wholeState, undefined));
    // Answered, the answer not yet handed to the editor.
    while (!w.workers[0].outbox.length) w.step();
    w.edit(setText(w.state, 'Typed as the answer came'));
    w.workers[0].deliver();
    expect(reason(await waiting)).toBe('stale');
  });

  it('drops an answer worked out from any other copy than the one asked of', async () => {
    const w = make();
    w.open();
    for (const field of ['opening', 'seq', 'revision', 'packs'] as const) {
      const waiting = w.outcome(w.bridge.ask(projectInfo, undefined));
      const query = w.workers[0].received.findLast((m): m is Extract<ToWorker, { kind: 'query' }> => m.kind === 'query')!;
      const stamp = { ...query.stamp, [field]: field === 'opening' ? 'elsewhere' : (query.stamp[field] as number) + 1 };
      w.workers[0].onmessage!({ data: { kind: 'answer', id: query.id, stamp, value: 'from another copy' } });
      expect(reason(await waiting), field).toBe('stale');
    }
    await w.settle();
    expect(w.bridge.running).toBe(true);
  });

  it('takes an answer only of the project the store holds, even when it changed without this bridge hearing', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(wholeState, undefined));
    while (!w.workers[0].outbox.length) w.step();
    w.editUnheard(setText(w.state, 'Typed, unheard'));
    w.workers[0].deliver();
    expect(reason(await waiting)).toBe('stale');
    // Asked again, the worker is caught up before the question goes.
    w.editUnheard(setText(w.state, 'Typed again, unheard'));
    const asked = w.outcome(w.bridge.ask(wholeState, undefined));
    expect(w.workers[0].received.slice(-2).map((m) => m.kind)).toEqual(['patch', 'query']);
    await w.settle();
    expect(await asked).toEqual({ value: w.project!.state });
  });

  it('drops a question when the editor loads other themes before its answer', async () => {
    const w = make();
    w.open();
    const waiting = w.outcome(w.bridge.ask(projectInfo, undefined));
    w.reloadPacks([{ id: 'foundation', version: '2.0.0' }] as ThemePack[]);
    expect(reason(await waiting)).toBe('stale');
  });

  it('takes no answer from a worker that has ended, even one numbered as a question asked since', async () => {
    const w = make();
    w.open('/projects/riverside#1');
    await ask(w, w.bridge.ask(projectInfo, undefined));
    const old = w.workers[0];
    const handler = old.onmessage!;
    w.close();
    w.open('/projects/riverside#2');
    const waiting = w.outcome(w.bridge.ask(projectInfo, undefined));
    // The ended worker's last words, numbered as the new question is, arrive late.
    const query = w.workers[1].received.find((m): m is Extract<ToWorker, { kind: 'query' }> => m.kind === 'query')!;
    handler({ data: { kind: 'answer', id: query.id, stamp: query.stamp, value: 'from the old worker' } });
    handler({ data: { kind: 'lost', message: 'from the old worker' } });
    expect(w.bridge.running).toBe(true);
    await w.settle();
    expect((await waiting) as { value: { name: string } }).toMatchObject({ value: { name: 'Riverside Studio' } });
  });

  it('cancels a question its asker gave up on, and the worker lets it go between two parts of the work', async () => {
    const w = make();
    w.open();
    const controller = new AbortController();
    const waiting = w.outcome(w.bridge.ask(counting, { n: 50, tag: 'given up' }, { signal: controller.signal }));
    const other = w.outcome(w.bridge.ask(counting, { n: 3, tag: 'kept' }));
    w.step();
    w.step();
    w.step();
    w.step();
    const why = new Error('Moved on');
    controller.abort(why);
    const out = await waiting;
    expect('error' in out && out.error).toBe(why);
    expect(w.workers[0].received.at(-1)).toMatchObject({ kind: 'cancel' });
    await w.settle();
    // Let go long before it would have finished, never answered; the other question answered.
    expect([...w.closed].sort()).toEqual(['given up', 'kept']);
    expect(w.steps['given up']).toBeLessThan(10);
    expect(await other).toEqual({ value: 3 });
    // A signal already aborted asks nothing.
    const sent = w.workers[0].received.length;
    expect('error' in (await ask(w, w.bridge.ask(projectInfo, undefined, { signal: AbortSignal.abort() })))).toBe(true);
    expect(w.workers[0].received.length).toBe(sent);
  });

  it('sends a cancel after its question, even when the question is given up as it is being sent', async () => {
    const w = make();
    w.open();
    const controller = new AbortController();
    // Its input read as it is sent, and the asker giving up there and then.
    const input = {
      n: 50,
      get tag() {
        controller.abort();
        return 'given up while sent';
      }
    };
    const out = await ask(w, w.bridge.ask(counting, input, { signal: controller.signal }));
    expect('error' in out && out.error).toBe(controller.signal.reason);
    expect(w.workers[0].received.slice(-2).map((m) => m.kind)).toEqual(['query', 'cancel']);
    // Never started on.
    expect(w.steps['given up while sent']).toBeUndefined();
  });

  it('answers a question given up as it is being sent with its asker’s reason, whatever happens next in the sending', async () => {
    const w = make();
    w.open();
    await ask(w, w.bridge.ask(projectInfo, undefined));
    const why = new Error('Moved on');
    // Given up, then its input cannot be read: nothing is sent, and the asker hears its own reason.
    let controller = new AbortController();
    const unreadable = {
      n: 1,
      get tag(): string {
        controller.abort(why);
        throw new Error('Unreadable');
      }
    };
    const sent = w.workers[0].received.length;
    const failed = await ask(w, w.bridge.ask(counting, unreadable, { signal: controller.signal }));
    expect('error' in failed && failed.error).toBe(why);
    expect(w.workers[0].received.length).toBe(sent);
    // Given up, then the project changes as it is sent: still the asker's reason, not a stale answer.
    controller = new AbortController();
    const changing = {
      n: 1,
      get tag() {
        controller.abort(why);
        w.edit(setText(w.state, 'Typed as it was sent'));
        return 'changing';
      }
    };
    const changed = await ask(w, w.bridge.ask(counting, changing, { signal: controller.signal }));
    expect('error' in changed && changed.error).toBe(why);
    expect(w.workers[0].received.slice(-3).map((m) => m.kind)).toEqual(['patch', 'query', 'cancel']);
    expect(w.steps.changing).toBeUndefined();
  });

  it('says a question failed when it throws, when its answer cannot be sent, and when nothing answers it', async () => {
    const w = make();
    w.open();
    const thrown = await ask(w, w.bridge.ask(failing, undefined));
    expect(reason(thrown)).toBe('failed');
    expect((thrown as { error: Error }).error.message).toBe('That cannot be worked out.');
    expect(reason(await ask(w, w.bridge.ask(unsendable, undefined)))).toBe('failed');
    const none = await ask(w, w.bridge.ask(unknown, undefined));
    expect((none as { error: Error }).error.message).toMatch(/does not answer "test-unknown"/);
    // The worker carries on.
    expect(await ask(w, w.bridge.ask(counting, { n: 1, tag: 'after' }))).toEqual({ value: 1 });
    expect(w.workers.length).toBe(1);
  });
});

describe('a surface’s answer for the project as it stands (#4301)', () => {
  /** The open project's key, as the editor's store gives it: its opening, its state and the themes loaded. */
  const sourceOf = (w: World): AnswerSource => ({
    ask: (...args) => w.bridge.ask(...args),
    key: () => (w.project ? { opening: w.project.workspaceKey, state: w.project.state, packs: w.generation } : null)
  });
  const asking = (w: World, query = projectInfo, signal = new AbortController().signal) => {
    const key = sourceOf(w).key()!;
    return { key, answer: askFor(sourceOf(w), query, key, signal) };
  };
  const settled = async (w: World) => {
    // Each pass delivers what the last one's promises asked again.
    for (let i = 0; i < 4; i++) await w.settle();
  };
  const queries = (w: World) => w.workers.flatMap((x) => x.received).filter((m) => m.kind === 'query').length;

  it('is the worker’s answer for the key it was asked for', async () => {
    const w = make();
    w.open();
    const { answer } = asking(w);
    await settled(w);
    expect(await answer).toEqual({ value: expect.objectContaining({ name: 'Riverside Studio' }) });
  });

  it('asks again when only the revision moved, since its answer is still the same state’s', async () => {
    const w = make();
    w.open();
    const { answer } = asking(w);
    // The worker's copy moves on before it answers: the bridge drops the question as stale.
    w.bump();
    await settled(w);
    expect(await answer).toEqual({ value: expect.objectContaining({ name: 'Riverside Studio' }) });
    expect(queries(w)).toBe(2);
  });

  it('gives up, asking nothing more, once the state, the themes or the opening move on', async () => {
    for (const move of [
      (w: World) => w.edit(setText(w.state, 'Fresh words on the home page')),
      // The same state read with other themes: an answer for it would be another key's.
      (w: World) => w.reloadPacks(listThemes()),
      (w: World) => w.open('/projects/riverside#2')
    ]) {
      const w = make();
      w.open();
      const { answer } = asking(w);
      move(w);
      await settled(w);
      expect(await answer).toBeNull();
      expect(queries(w)).toBe(1);
    }
  });

  it('gives up when the project closes or its asker lets go, and says when the worker could not answer', async () => {
    const closing = make();
    closing.open();
    const { answer: closed } = asking(closing);
    closing.close();
    await settled(closing);
    expect(await closed).toBeNull();

    const letting = make();
    letting.open();
    const go = new AbortController();
    const { answer: aborted } = asking(letting, projectInfo, go.signal);
    go.abort();
    await settled(letting);
    expect(await aborted).toBeNull();

    const failing = make();
    failing.open();
    const { answer: failed } = asking(failing, projectQuery<void, never>('test-failing') as never);
    await settled(failing);
    expect(await failed).toEqual({ failed: expect.objectContaining({ reason: 'failed' }) });
  });
});

describe('a surface’s answer, asked of a worker that answers when told to (#4301)', () => {
  /** A source whose open project and answers the test sets, a question at a time. */
  function stub(key: { opening: string; state: ProjectState; packs: number } | null) {
    const asked: Array<{ resolve(v: unknown): void; reject(e: unknown): void; signal?: AbortSignal }> = [];
    const source: AnswerSource = {
      ask: (_q, _input, options) => new Promise((resolve, reject) => void asked.push({ resolve, reject, signal: options?.signal })),
      key: () => key
    };
    return {
      source,
      asked,
      move(next: typeof key) {
        key = next;
      }
    };
  }
  const KEY = { opening: 'w1', state: STARTED, packs: 1 };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('takes the answer that came, whole, and drops one that comes after the key moved on', async () => {
    const on = stub(KEY);
    const got = askFor(on.source, projectInfo, KEY, new AbortController().signal);
    const info = { name: 'Riverside Studio' };
    on.asked[0].resolve(info);
    expect(await got).toEqual({ value: info });

    const late = stub(KEY);
    const dropped = askFor(late.source, projectInfo, KEY, new AbortController().signal);
    late.move({ ...KEY, state: run(STARTED, setText(STARTED, 'Later words')) });
    late.asked[0].resolve(info);
    expect(await dropped).toBeNull();
  });

  it('asks again as often as the answer goes stale while the key holds, and passes its signal on', async () => {
    const on = stub(KEY);
    const go = new AbortController();
    const got = askFor(on.source, projectInfo, KEY, go.signal);
    for (let i = 0; i < 2; i++) {
      on.asked[i].reject(new ProjectQueryError('stale', 'moved'));
      await tick();
    }
    expect(on.asked).toHaveLength(3);
    expect(on.asked.every((a) => a.signal === go.signal)).toBe(true);
    on.asked[2].resolve({ name: 'x' });
    expect(await got).toEqual({ value: { name: 'x' } });
  });

  it('gives up on a stale answer once only the opening moved, and on a close while the key still holds', async () => {
    const moved = stub(KEY);
    const gone = askFor(moved.source, projectInfo, KEY, new AbortController().signal);
    moved.move({ ...KEY, opening: 'w2' });
    moved.asked[0].reject(new ProjectQueryError('stale', 'moved'));
    expect(await gone).toBeNull();
    expect(moved.asked).toHaveLength(1);

    const repacked = stub(KEY);
    const reloaded = askFor(repacked.source, projectInfo, KEY, new AbortController().signal);
    repacked.move({ ...KEY, packs: 2 });
    repacked.asked[0].reject(new ProjectQueryError('stale', 'moved'));
    expect(await reloaded).toBeNull();
    expect(repacked.asked).toHaveLength(1);

    const closing = stub(KEY);
    const closed = askFor(closing.source, projectInfo, KEY, new AbortController().signal);
    closing.asked[0].reject(new ProjectQueryError('closed', 'closed'));
    expect(await closed).toBeNull();
    expect(closing.asked).toHaveLength(1);
  });

  it('says a failure once, asking nothing more, while the key still holds', async () => {
    const on = stub(KEY);
    const got = askFor(on.source, projectInfo, KEY, new AbortController().signal);
    const error = new ProjectQueryError('failed', 'It threw.');
    on.asked[0].reject(error);
    expect(await got).toEqual({ failed: error });
    expect(on.asked).toHaveLength(1);
  });
});

describe('the worker’s side', () => {
  const host = () => {
    const posted: FromWorker[] = [];
    const later: Array<() => void> = [];
    let clock = 0;
    return {
      posted,
      later,
      tick: (ms: number) => (clock += ms),
      host: {
        post: (m: FromWorker) => void posted.push(m),
        install: () => undefined,
        later: (fn: () => void) => void later.push(fn),
        now: () => clock
      }
    };
  };
  const stamp = (seq: number) => ({ opening: 'w1', seq, revision: seq, packs: 1 });

  it('refuses two answers to one question', () => {
    expect(() => createMirror([projectInfoAnswer as QueryHandler, projectInfoAnswer as QueryHandler], host().host)).toThrow(/Two answers/);
  });

  it('loses its copy, and says so, when a change was made from a copy it does not hold', () => {
    const h = host();
    const m = createMirror([projectInfoAnswer as QueryHandler], h.host);
    m.receive({ kind: 'patch', stamp: stamp(2), base: 1, state: diffState(STARTED, run(STARTED, setText(STARTED, 'x'))) });
    expect(h.posted).toEqual([{ kind: 'lost', message: expect.stringMatching(/does not hold/) }]);
    m.receive({ kind: 'seed', stamp: stamp(3), state: STARTED, packs: [] });
    // A change that does not fit the copy it holds.
    m.receive({ kind: 'patch', stamp: stamp(4), base: 3, state: { sub: { pages: { keys: ['a-page-it-never-had'] } } } });
    expect(h.posted[1]).toMatchObject({ kind: 'lost' });
    // Holding nothing, it answers nothing.
    m.receive({ kind: 'query', id: 1, stamp: stamp(4), query: projectInfo.id, input: undefined });
    expect(h.later).toEqual([]);
    // A change that would fit, but made from another copy than the one it holds, or of another opening.
    const edit = diffState(STARTED, run(STARTED, setText(STARTED, 'y')));
    for (const [patch, asked] of [
      [{ kind: 'patch', stamp: stamp(7), base: 6, state: edit }, stamp(7)],
      [
        { kind: 'patch', stamp: { ...stamp(8), opening: 'w2' }, base: 5, state: edit },
        { ...stamp(8), opening: 'w2' }
      ]
    ] as const) {
      h.posted.length = 0;
      m.receive({ kind: 'seed', stamp: stamp(5), state: STARTED, packs: [] });
      m.receive(patch);
      expect(h.posted).toEqual([{ kind: 'lost', message: expect.stringMatching(/does not hold/) }]);
      m.receive({ kind: 'query', id: 2, stamp: asked, query: projectInfo.id, input: undefined });
      expect(h.later).toEqual([]);
    }
  });

  it('works a long question in parts, and takes a cancel waiting between them', () => {
    const h = host();
    let steps = 0;
    const long = projectQuery<void, number>('long');
    const m = createMirror(
      [
        answers(long, function* () {
          for (;;) {
            steps++;
            h.tick(1);
            yield;
          }
        }) as QueryHandler
      ],
      h.host
    );
    m.receive({ kind: 'seed', stamp: stamp(1), state: STARTED, packs: [] });
    m.receive({ kind: 'query', id: 1, stamp: stamp(1), query: long.id, input: undefined });
    h.later.shift()!();
    expect(steps).toBe(SLICE_MS);
    // A part ends by asking for a task of its own, after whatever waits.
    expect(h.later.length).toBe(1);
    m.receive({ kind: 'cancel', id: 1 });
    h.later.shift()!();
    expect(steps).toBe(SLICE_MS);
    expect(h.later).toEqual([]);
    expect(h.posted).toEqual([]);
  });

  it('keeps a part to its few milliseconds however many questions are open, taking each in turn across parts', () => {
    const h = host();
    const stepped: number[] = [];
    const slow = projectQuery<number, number>('slow');
    const m = createMirror(
      [
        answers(slow, function* (i) {
          for (;;) {
            stepped.push(i);
            h.tick(1);
            yield;
          }
        }) as QueryHandler
      ],
      h.host
    );
    m.receive({ kind: 'seed', stamp: stamp(1), state: STARTED, packs: [] });
    for (let i = 0; i < 100; i++) m.receive({ kind: 'query', id: i, stamp: stamp(1), query: slow.id, input: i });
    const first = Array.from({ length: SLICE_MS }, (_, i) => i);
    h.later.shift()!();
    expect(stepped).toEqual(first);
    h.later.shift()!();
    expect(stepped.slice(SLICE_MS)).toEqual(first.map((i) => i + SLICE_MS));
  });

  it('applies a change as the editor made it, keeping every document it does not name', () => {
    const next = run(STARTED, setText(STARTED, 'Changed'));
    const applied = applyState(STARTED, diffState(STARTED, next)!);
    expect(applied).toEqual(next);
    for (const id of Object.keys(STARTED.pages)) if (id !== STARTED.site.homePageId) expect(applied.pages[id]).toBe(STARTED.pages[id]);
    expect(applied.components).toBe(STARTED.components);
    expect(diffState(next, next)).toBeUndefined();
  });
});

describe('the editor’s project worker, on the editor’s store', () => {
  it('starts only for a project open in the editor, from the worker module beside it, and ends back on Welcome', async () => {
    interface Made {
      url: string;
      options: unknown;
      posted: ToWorker[];
      terminated: boolean;
    }
    const made: Made[] = [];
    class StubWorker {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      private made: Made;
      constructor(url: URL | string, options: unknown) {
        this.made = { url: String(url), options, posted: [], terminated: false };
        made.push(this.made);
      }
      postMessage(m: ToWorker) {
        this.made.posted.push(m);
      }
      terminate() {
        this.made.terminated = true;
      }
    }
    vi.stubGlobal('Worker', StubWorker);
    const snapshot = (state: ProjectState, revision: number, workspaceKey: string) =>
      ({
        dir: '/p',
        state,
        revision,
        history: { canUndo: false, canRedo: false, entries: [] },
        diagnostics: [],
        recoveryNotes: [],
        aiBusy: false,
        aiRunId: null,
        assetUsage: {},
        missingAssets: [],
        conflicts: [],
        localState: {},
        workspaceKey,
        recentExports: []
      }) as unknown as ProjectSnapshot;
    const outcome = (p: Promise<unknown>) =>
      p.then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      );
    try {
      useStore.setState({ screen: 'welcome', snapshot: null });
      expect(reason(await outcome(projectWorker.ask(projectInfo, undefined)))).toBe('closed');
      // A project closing names no opening, and is not one to ask about.
      useStore.setState({ screen: 'editor', snapshot: snapshot(STARTED, 1, '') });
      expect(reason(await outcome(projectWorker.ask(projectInfo, undefined)))).toBe('closed');
      // Open, and nobody has asked: nothing starts.
      useStore.setState({ screen: 'editor', snapshot: snapshot(STARTED, 1, 'w1') });
      expect(made).toEqual([]);

      const asked = outcome(projectWorker.ask(projectInfo, undefined));
      expect(made.length).toBe(1);
      expect(made[0].url).toMatch(/project-state\.worker\.ts/);
      expect(made[0].options).toEqual({ type: 'module', name: 'project-state' });
      const [seed, query] = made[0].posted;
      expect(seed).toMatchObject({ kind: 'seed', stamp: { opening: 'w1', revision: 1, packs: packsGeneration() } });
      expect(seed.kind === 'seed' && seed.packs.length).toBe(listThemes().length);
      expect(query).toMatchObject({ kind: 'query', query: projectInfo.id, stamp: (seed as { stamp: object }).stamp });

      // The store's next state reaches it as the documents that changed, and the question asked before is stale.
      const edited = run(STARTED, setText(STARTED, 'Edited in the store'));
      useStore.setState({ snapshot: snapshot(edited, 2, 'w1') });
      expect(made[0].posted[2]).toMatchObject({
        kind: 'patch',
        base: 1,
        state: { sub: { pages: { set: { [STARTED.site.homePageId]: expect.any(Object) } } } }
      });
      expect(reason(await asked)).toBe('stale');

      useStore.setState({ screen: 'welcome', snapshot: null });
      expect(made[0].terminated).toBe(true);
      expect(projectWorker.running).toBe(false);
    } finally {
      projectWorker.stop();
      useStore.setState({ screen: 'welcome', snapshot: null });
      vi.unstubAllGlobals();
    }
  });
});
