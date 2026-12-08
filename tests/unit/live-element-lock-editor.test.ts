import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LiveHostState, LiveRun, ProjectSnapshot, RemoteState } from '@shared/api';
import type { ElementRef } from '@shared/types';
import type { LockCommand, LockView } from '@shared/live/element-locks';
import { createStarterState } from '@catalogue/starters';
import { remoteOpening } from '@shared/remote-snapshot';

/**
 * The editor's side of soft edit locks in a live session (#4647): each selection claimed at once, an answer shown only
 * while it is about the selection made last (however late an earlier one arrives, A then B then A again included), who
 * edits an element named over a read-only Inspector with a way to take it over, and the editor it was taken from told.
 * The preload bridge is a stand-in the test drives.
 */

interface StoreModule {
  getState(): Record<string, unknown> & { toasts: Array<{ text: string; kind: string }>; elementLock: ClaimShown | null };
  setState(patch: Record<string, unknown>): void;
  StoreViewContext: import('react').Context<unknown>;
  useStore: { subscribe: (listener: () => void) => () => void };
}
interface ClaimShown {
  claimId: string;
  key: string;
  view: LockView | null;
}
interface LockModule {
  syncElementLock(): Array<() => void>;
  heldBy(s: unknown): unknown;
  takeOverElement(): Promise<void>;
}

// Through variables, so the node type check does not take the renderer's DOM code in.
const STORE_PATH = '../../src/renderer/src/store';
const LOCK_PATH = '../../src/renderer/src/lib/element-lock';
const INSPECTOR_PATH = '../../src/renderer/src/panels/Inspector';

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
const emit = (channel: string, payload: unknown) => handlers.get(channel)?.forEach((h) => h(payload));
/** Every claim sent, with the means to answer it when the test chooses. */
const asked: Array<{ via: 'live' | 'remote'; command: LockCommand; answer: (view: LockView | null) => void }> = [];

let store: StoreModule;
let locks: LockModule;
let inspector: { Inspector: () => unknown };

beforeAll(async () => {
  const ask = (via: 'live' | 'remote') => (_scope: unknown, command: LockCommand) =>
    new Promise<LockView | null>((resolve) => asked.push({ via, command, answer: resolve }));
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: {
      platform: 'test',
      on: (channel: string, cb: Handler) => {
        const set = handlers.get(channel) ?? new Set();
        set.add(cb);
        handlers.set(channel, set);
        return () => set.delete(cb);
      },
      live: { elementLock: ask('live'), state: async () => ({ phase: 'idle', lastError: null }) },
      remote: { elementLock: ask('remote') },
      project: { saveLocalState: async () => undefined }
    }
  };
  // The Inspector's sections remember whether they are open.
  const kept = new Map<string, string>();
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key)
  };
  store = (await import(/* @vite-ignore */ STORE_PATH)) as unknown as StoreModule;
  locks = (await import(/* @vite-ignore */ LOCK_PATH)) as unknown as LockModule;
  inspector = (await import(/* @vite-ignore */ INSPECTOR_PATH)) as unknown as typeof inspector;
});

const offs: Array<() => void> = [];
afterEach(() => {
  offs.splice(0).forEach((off) => off());
  asked.length = 0;
  store.setState({
    live: { phase: 'idle', lastError: null },
    remote: { phase: 'idle', ended: null },
    snapshot: null,
    selection: null,
    elementLock: null,
    toasts: [],
    mode: 'edit',
    workspace: null,
    definitionMode: null,
    post: null,
    postView: 'write'
  });
});

const state = createStarterState('business', 'Acme', false);
const homeId = state.site.homePageId;
const [first, second] = state.pages[homeId].rootIds;
const at = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: homeId }, instancePath: [], nodeId });
const A = at(first);
const B = at(second);
const RUN: LiveRun = { workspaceKey: '/sites/acme#1', runId: 'run-1' };
const snap = (workspaceKey = RUN.workspaceKey) =>
  ({ workspaceKey, state, revision: 1, conflicts: [], history: {} }) as unknown as ProjectSnapshot;
const active = { phase: 'active', ...RUN, participants: [], previewReady: true, lastError: null } as unknown as LiveHostState;
const view = (command: LockCommand, ref: ElementRef | null, extra: Partial<LockView> = {}): LockView => ({
  claimId: command.claimId,
  ref,
  own: true,
  holder: null,
  version: 1,
  ...extra
});
const ANN = { kind: 'guest' as const, guestId: 'g1', displayName: 'Ann' };
const flush = () => new Promise((r) => setTimeout(r, 0));

function hosting() {
  store.setState({ snapshot: snap(), pageId: homeId, live: { ...active } });
  offs.push(...locks.syncElementLock());
}

describe('claiming what is selected', () => {
  it('claims each selection at once, and shows only the answer about the one made last, however late another comes', async () => {
    hosting();
    store.setState({ selection: A });
    store.setState({ selection: B });
    store.setState({ selection: { ...A } });
    expect(asked.map((a) => [a.via, a.command.kind, (a.command as { ref: ElementRef }).ref?.nodeId])).toEqual([
      ['live', 'select', first],
      ['live', 'select', second],
      ['live', 'select', first]
    ]);
    const [toA, toB, toAAgain] = asked;
    // Each selection is a claim of its own, A's second one too.
    expect(new Set(asked.map((a) => a.command.claimId)).size).toBe(3);
    // The first answer about A comes last of all, after the answer about A again: it changes nothing.
    toAAgain.answer(view(toAAgain.command, A));
    toB.answer(view(toB.command, B, { own: false, holder: ANN, version: 2 }));
    toA.answer(view(toA.command, A, { own: false, holder: ANN, version: 5 }));
    await flush();
    expect(store.getState().elementLock?.claimId).toBe(toAAgain.command.claimId);
    expect(store.getState().elementLock?.view).toMatchObject({ own: true, holder: null });
    expect(store.getState().selection).toMatchObject({ nodeId: first });
    expect(locks.heldBy(store.getState())).toBeNull();
    // Nor does word of the claim made last about another element, however new.
    emit('live:element-lock', { ...RUN, change: { view: view(toAAgain.command, B, { own: false, holder: ANN, version: 9 }) } });
    expect(store.getState().elementLock?.view).toMatchObject({ own: true, version: 1 });
  });

  it('names who edits the selection while it is someone else, takes it over, and keeps an older answer from undoing that', async () => {
    hosting();
    store.setState({ selection: A });
    const [claim] = asked;
    claim.answer(view(claim.command, A, { own: false, holder: ANN, version: 4 }));
    await flush();
    expect(locks.heldBy(store.getState())).toEqual(ANN);
    const taking = locks.takeOverElement();
    const take = asked[1];
    expect(take.command).toEqual({ kind: 'take', claimId: claim.command.claimId, version: 4 });
    // Ann let go meanwhile, and the host was told it edits it before the answer to its take came, saying it was too late.
    emit('live:element-lock', { ...RUN, change: { view: view(claim.command, A, { version: 7 }) } });
    take.answer(view(claim.command, A, { own: false, holder: ANN, version: 6 }));
    await taking;
    expect(locks.heldBy(store.getState())).toBeNull();
    expect(store.getState().elementLock?.view?.version).toBe(7);
    // A push about the same claim, older than what is shown, is passed over.
    emit('live:element-lock', { ...RUN, change: { view: view(claim.command, A, { own: false, holder: ANN, version: 5 }) } });
    expect(locks.heldBy(store.getState())).toBeNull();
    // Another selection: what was held over the last one says nothing of it.
    store.setState({ selection: B });
    expect(locks.heldBy(store.getState())).toBeNull();
  });

  it('tells the editor it was taken over from, once, for its own session and claim only', async () => {
    hosting();
    store.setState({ selection: A });
    const [claim] = asked;
    claim.answer(view(claim.command, A));
    await flush();
    const taken = { view: view(claim.command, A, { own: false, holder: ANN, version: 3 }), takenBy: ANN };
    emit('live:element-lock', { workspaceKey: RUN.workspaceKey, runId: 'another', change: taken });
    emit('live:element-lock', { workspaceKey: '/sites/other#1', runId: RUN.runId, change: taken });
    emit('live:element-lock', { ...RUN, change: { ...taken, view: { ...taken.view, claimId: 'c_earlier_01' } } });
    expect(store.getState().toasts).toEqual([]);
    expect(locks.heldBy(store.getState())).toBeNull();
    emit('live:element-lock', { ...RUN, change: taken });
    // The same word twice is said once.
    emit('live:element-lock', { ...RUN, change: taken });
    expect(store.getState().toasts.map((t) => t.text)).toEqual([expect.stringMatching(/^Ann took over editing “.+”\.$/)]);
    expect(locks.heldBy(store.getState())).toEqual(ANN);
  });

  it('lets go when nothing is selected, and claims nothing outside Edit, under the SEO view, or with no session', async () => {
    hosting();
    store.setState({ selection: A });
    store.setState({ selection: null });
    expect(asked.map((a) => a.command)).toEqual([
      expect.objectContaining({ kind: 'select', ref: expect.objectContaining({ nodeId: first }) }),
      expect.objectContaining({ kind: 'select', ref: null })
    ]);
    expect(store.getState().elementLock).toBeNull();
    store.setState({ selection: B, mode: 'preview' });
    store.setState({ mode: 'edit', workspace: 'seo' });
    expect(asked).toHaveLength(2);
    store.setState({ workspace: null });
    expect(asked).toHaveLength(3);
    // The session ends: nothing is claimed, nor let go of, in it again.
    store.setState({ live: { phase: 'idle', lastError: null } });
    store.setState({ selection: A });
    expect(asked).toHaveLength(3);
    expect(store.getState().elementLock).toBeNull();
  });

  it('lets go on leaving Edit for Preview, and again on opening the SEO view, claiming it again on coming back', async () => {
    hosting();
    store.setState({ selection: A });
    asked[0].answer(view(asked[0].command, A));
    await flush();
    store.setState({ mode: 'preview' });
    store.setState({ mode: 'edit' });
    store.setState({ workspace: 'seo' });
    expect(asked.map((a) => (a.command as { ref: ElementRef | null }).ref?.nodeId ?? null)).toEqual([first, null, first, null]);
  });

  it('claims nothing in Component Studio, in a component’s design, or for an empty slot picked', async () => {
    hosting();
    store.setState({ selection: { ...A, slot: 'content' } });
    store.setState({ selection: { owner: { kind: 'component', id: 'proj.card-ab12c' }, instancePath: [], nodeId: 'root' } });
    store.setState({ selection: A, definitionMode: { definitionId: 'proj.card-ab12c' } });
    expect(asked).toHaveLength(0);
    store.setState({ definitionMode: null });
    expect(asked.map((a) => a.command)).toEqual([
      expect.objectContaining({ kind: 'select', ref: expect.objectContaining({ nodeId: first }) })
    ]);
  });

  it('says a release again while the host could not be told, until something else is claimed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      hosting();
      store.setState({ selection: A });
      asked[0].answer(view(asked[0].command, A));
      store.setState({ selection: null });
      asked[1].answer(null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked.map((a) => a.command)).toEqual([
        expect.objectContaining({ ref: expect.anything() }),
        expect.objectContaining({ ref: null }),
        asked[1].command
      ]);
      // Something selected before the next try: it is that claim's to say what is let go of.
      asked[2].answer(null);
      store.setState({ selection: B });
      await vi.advanceTimersByTimeAsync(1000);
      expect(asked.map((a) => (a.command as { ref: ElementRef | null }).ref?.nodeId ?? null)).toEqual([first, null, null, second]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a claim the host could not be asked about at all, claims it afresh when selected again, and still lets go of it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const failAll = async (from: number) => {
      for (let i = from; i < from + 3; i++) {
        asked[i].answer(null);
        await vi.advanceTimersByTimeAsync(1000);
      }
    };
    try {
      hosting();
      store.setState({ selection: A });
      await failAll(0);
      expect(asked).toHaveLength(3);
      expect(store.getState().elementLock).toMatchObject({ failed: true, view: null });
      expect(locks.heldBy(store.getState())).toBeNull();
      // The same element selected again: a claim of its own.
      store.setState({ selection: { ...A } });
      expect(asked).toHaveLength(4);
      expect(asked[3].command).toMatchObject({ kind: 'select', ref: { nodeId: first } });
      expect(asked[3].command.claimId).not.toBe(asked[0].command.claimId);
      await failAll(3);
      expect(asked).toHaveLength(6);
      // Nothing selected: letting go of it is said, though the host never answered about it.
      store.setState({ selection: null });
      expect(asked[6].command).toMatchObject({ kind: 'select', ref: null });
      expect(store.getState().elementLock).toBeNull();
      // Never heard either: said again at the next change, while nothing is claimed.
      await failAll(6);
      expect(asked).toHaveLength(9);
      store.setState({ live: { ...active } });
      expect(asked).toHaveLength(10);
      expect(asked[9].command).toMatchObject({ kind: 'select', ref: null });
      asked[9].answer(view(asked[9].command, null, { own: false, holder: null, version: 0 }));
      await vi.advanceTimersByTimeAsync(0);
      store.setState({ live: { ...active } });
      expect(asked).toHaveLength(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the host’s word about a claim it could not ask about, once it comes, and keeps it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      hosting();
      store.setState({ selection: A });
      for (let i = 0; i < 3; i++) {
        asked[i].answer(null);
        await vi.advanceTimersByTimeAsync(1000);
      }
      expect(store.getState().elementLock).toMatchObject({ failed: true });
      // The host had it after all, and says so: shown, and not claimed again at the next change.
      emit('live:element-lock', { ...RUN, change: { view: view(asked[0].command, A, { own: false, holder: ANN, version: 4 }) } });
      expect(locks.heldBy(store.getState())).toEqual(ANN);
      store.setState({ live: { ...active } });
      expect(asked).toHaveLength(3);
      expect(locks.heldBy(store.getState())).toEqual(ANN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks again, a few times, while the host could not be asked about the claim made last', async () => {
    hosting();
    store.setState({ selection: A });
    asked[0].answer(null);
    await new Promise((r) => setTimeout(r, 1100));
    expect(asked).toHaveLength(2);
    expect(asked[1].command).toEqual(asked[0].command);
    asked[1].answer(view(asked[1].command, A, { own: false, holder: ANN }));
    await flush();
    expect(locks.heldBy(store.getState())).toEqual(ANN);
  });
});

describe('as a collaborator in another computer’s session', () => {
  const remote = (extra: Record<string, unknown> = {}) =>
    ({
      phase: 'admitted',
      joinId: 'join-1',
      relayUrl: 'http://relay.localhost:8787',
      roomId: 'abcdefghijkmnpqrstuvwxyz',
      displayName: 'Bea',
      hostConnected: true,
      reconnecting: false,
      guestId: 'g2',
      role: 'collaborator',
      projectName: 'Acme',
      guestExpiresAt: null,
      sessionExpiresAt: Date.now() + 3_600_000,
      relayClockOffsetMs: 0,
      hostRuntime: null,
      previewRevision: null,
      previewUrl: null,
      previewProblem: null,
      tooLarge: false,
      participants: [],
      ...extra
    }) as unknown as RemoteState;

  it('claims through its join, forgets the claim while the host is away, and claims again once it is back', async () => {
    store.setState({ snapshot: snap(remoteOpening('join-1')), pageId: homeId, remote: remote() });
    offs.push(...locks.syncElementLock());
    store.setState({ selection: A });
    expect(asked.map((a) => a.via)).toEqual(['remote']);
    asked[0].answer(view(asked[0].command, A, { own: false, holder: { kind: 'host' } }));
    await flush();
    expect(locks.heldBy(store.getState())).toEqual({ kind: 'host' });
    store.setState({ remote: remote({ hostConnected: false }) });
    expect(store.getState().elementLock).toBeNull();
    store.setState({ remote: remote() });
    expect(asked).toHaveLength(2);
    expect(asked[1].command).toMatchObject({ kind: 'select', ref: { nodeId: first } });
    expect(asked[1].command.claimId).not.toBe(asked[0].command.claimId);
    // Its own connection dropping, with the host still there, is the same: claimed afresh once it is back.
    store.setState({ remote: remote({ reconnecting: true }) });
    expect(store.getState().elementLock).toBeNull();
    store.setState({ remote: remote() });
    expect(asked).toHaveLength(3);
    expect(asked[2].command.claimId).not.toBe(asked[1].command.claimId);
    // The host took the room on a new connection, forgetting every claim, while this app saw it there all along.
    asked[2].answer(view(asked[2].command, A, { own: true }));
    await flush();
    emit('remote:element-lock', { joinId: 'join-0', change: null });
    expect(asked).toHaveLength(3);
    emit('remote:element-lock', { joinId: 'join-1', change: null });
    expect(asked).toHaveLength(4);
    expect(asked[3].command).toMatchObject({ kind: 'select', ref: { nodeId: first } });
    expect(store.getState().elementLock).toMatchObject({ claimId: asked[3].command.claimId, view: null });
    // Made a viewer: nothing is claimed.
    store.setState({ remote: remote({ role: 'viewer' }) });
    expect(store.getState().elementLock).toBeNull();
    emit('remote:element-lock', { joinId: 'join-1', change: { view: view(asked[1].command, A), takenBy: { kind: 'host' } } });
    expect(store.getState().toasts).toEqual([]);
  });
});

describe('the Inspector', () => {
  // Rendered as the store is now: the server renderer reads a store's initial state otherwise.
  const render = () =>
    renderToStaticMarkup(
      createElement(
        store.StoreViewContext.Provider,
        { value: { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe } },
        createElement(inspector.Inspector as never)
      )
    );

  it('shows the selection read-only under who is editing it, with a button to take it over', async () => {
    hosting();
    store.setState({ selection: A });
    asked[0].answer(view(asked[0].command, A, { own: false, holder: ANN, version: 2 }));
    await flush();
    const html = render();
    expect(html).toContain('Ann is editing this, so it can’t be changed here for now.');
    expect(html).toMatch(
      /<button type="button" class="btn btn-sm insp-inline-btn" aria-label="Take over editing from Ann">Take over<\/button>/
    );
    expect(html).toMatch(/<div class="insp-locked" inert="">/);
    // Once it is this editor's, the notice goes and the fields take input.
    emit('live:element-lock', { ...RUN, change: { view: view(asked[0].command, A, { version: 3 }) } });
    const open = render();
    expect(open).not.toContain('is editing this');
    expect(open).not.toContain('inert=""');
  });
});
