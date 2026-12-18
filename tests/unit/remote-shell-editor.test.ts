import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BuilderApi, ProjectSnapshot, RemoteState } from '@shared/api';
import type { InstanceNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { liveSnapshot, type LiveProjectSnapshot } from '@shared/live/snapshot';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import { definitionHash } from '@shared/definition-hash';
import { bundledClippedPictures, shippedHashes } from '@engine/shipped-copy';
import { foundationAs, restorePacks } from './fixtures/packs';

/**
 * The editor as a remote shell (#766): one API whose calls reach this computer's project or, while the editor shows a
 * host's project as a guest in its live session, the host's, by the call; the host's project shown from what guests
 * are sent, read-only whenever the guest cannot edit it now; and the editor back on this computer's own, with nothing
 * of the session left, when it ends. The preload bridge is a stand-in the test drives.
 */

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
const emit = (channel: string, payload: unknown) => handlers.get(channel)?.forEach((h) => h(payload));
const calls = {
  localApply: 0,
  remoteApply: [] as unknown[],
  closes: 0,
  joins: [] as unknown[],
  leaves: 0,
  snapshots: [] as string[],
  /** Of those, the reads that asked the host afresh. */
  fresh: [] as string[],
  presence: [] as unknown[],
  notes: [] as unknown[],
  /** A guest's own Undo and Redo sent to the host (#4648): the join, which way, and the step it was offered. */
  steps: [] as unknown[],
  localNotes: 0
};
/** Holds the host's answer to the next notes read, while set. */
let notesHeld: Promise<unknown> | null = null;
const NOTES = {
  notes: [
    {
      id: 'n1',
      text: 'Swap this photo',
      authorName: 'Ann',
      authorRole: 'viewer',
      createdAt: 1,
      pageId: 'p_home',
      target: null,
      resolved: false
    }
  ],
  guestNotes: true
};
let closeAnswer = { ok: true };
/** What the main process says the join is, when the editor asks. */
let remoteStateAnswer: RemoteState = { phase: 'idle', ended: null };
const APPLIED = { ok: true, revision: 8, results: [{ nodeId: 'n-new' }] };
/** The host's answer to the next edit. */
let remoteApplyAnswer: unknown = APPLIED;
let remoteSnapshot: LiveProjectSnapshot | null = null;
/** What the main process keeps for the join (#4650), by draft ID. */
const keptDrafts = new Map<string, { id: string; kind: string; seq: number; at: number; data: unknown }>();

const state = createStarterState('business', 'Acme', false);
const home = state.site.homePageId;
const live = (revision: number, extra: Partial<LiveProjectSnapshot> = {}): LiveProjectSnapshot => ({
  revision,
  state: state as never,
  readOnly: false,
  aiBusy: false,
  runtime: { state: 'ready' },
  copyEditable: {},
  ...extra
});
const admitted = (extra: Partial<Extract<RemoteState, { phase: 'admitted' }>> = {}): Extract<RemoteState, { phase: 'admitted' }> => ({
  phase: 'admitted',
  joinId: 'join-1',
  relayUrl: 'http://relay.localhost:8787',
  roomId: 'abcdefghijkmnpqrstuvwxyz',
  displayName: 'Sarah',
  hostConnected: true,
  reconnecting: false,
  guestId: 'g-1',
  role: 'collaborator',
  projectName: 'Acme',
  guestExpiresAt: null,
  sessionExpiresAt: Date.now() + 3_600_000,
  relayClockOffsetMs: 0,
  hostRuntime: 'ready',
  previewRevision: null,
  previewUrl: 'http://127.0.0.1:4555',
  previewProblem: null,
  tooLarge: false,
  participants: [],
  history: { undo: null, redo: null },
  ...extra
});

/**
 * The renderer's modules, loaded by path: the Node project's type check (tsconfig.node.json) then never takes in the
 * renderer, which needs the DOM's types, as the other renderer tests do it.
 */
const PATHS = {
  store: '../../src/renderer/src/store',
  session: '../../src/renderer/src/lib/remote-session',
  snapshots: '@shared/remote-snapshot',
  view: '../../src/renderer/src/lib/remote-view',
  transports: '../../src/renderer/src/lib/transport',
  liveHost: '../../src/renderer/src/lib/live-host',
  remoteChat: '../../src/renderer/src/panels/RemoteChat',
  seoPreview: '../../src/renderer/src/panels/SeoPreview',
  notesFeed: '../../src/renderer/src/lib/notes-feed',
  pending: '../../src/renderer/src/lib/pending',
  actions: '../../src/renderer/src/lib/actions'
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loaded = any;
let store: Loaded;
let session: Loaded;
let snapshots: Loaded;
let view: Loaded;
let transports: Loaded;
let liveHost: Loaded;
let notesFeed: Loaded;
let pending: Loaded;

beforeAll(async () => {
  // Leaving settles what is being typed (lib/leave.ts), which looks for the focused field.
  (globalThis as unknown as { HTMLElement: unknown }).HTMLElement ??= class {};
  (globalThis as unknown as { document: unknown }).document = {
    activeElement: null,
    body: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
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
      app: { getSettings: async () => ({}) },
      projects: {
        close: async () => {
          calls.closes++;
          return closeAnswer;
        },
        recents: async () => []
      },
      project: {
        apply: async () => {
          calls.localApply++;
          return { ok: true, revision: 1 };
        },
        snapshot: async () => null,
        saveLocalState: async () => undefined
      },
      ai: { conversations: async () => ({ active: { id: 'local', messages: [] }, list: [] }), providers: async () => [] },
      live: { state: async () => ({ phase: 'idle', lastError: null }) },
      notes: {
        list: async () => {
          calls.localNotes++;
          return null;
        },
        add: async () => {
          calls.localNotes++;
          return { ok: true };
        }
      },
      remote: {
        notes: async (joinId: string) => {
          calls.notes.push(['list', joinId]);
          if (notesHeld) await notesHeld;
          return NOTES;
        },
        addNote: async (joinId: string, draft: unknown) => {
          calls.notes.push(['add', joinId, draft]);
          return { ok: true, notes: NOTES };
        },
        resolveNote: async (joinId: string, id: string, resolved: boolean) => {
          calls.notes.push(['resolve', joinId, id, resolved]);
          return { ok: true };
        },
        deleteNote: async (joinId: string, id: string, onlyResolved?: boolean) => {
          calls.notes.push(onlyResolved === undefined ? ['delete', joinId, id] : ['delete', joinId, id, onlyResolved]);
          return { ok: true };
        },
        join: async (opts: unknown) => {
          calls.joins.push(opts);
          return { ok: true, state: { phase: 'waiting' } };
        },
        leave: async () => void calls.leaves++,
        state: async () => remoteStateAnswer,
        snapshot: async (joinId: string, fresh?: boolean) => {
          calls.snapshots.push(joinId);
          if (fresh) calls.fresh.push(joinId);
          return remoteSnapshot;
        },
        apply: async (joinId: string, batch: unknown) => {
          calls.remoteApply.push({ joinId, batch });
          return remoteApplyAnswer;
        },
        stepHistory: async (joinId: string, direction: string, entryId: string) => {
          calls.steps.push([joinId, direction, entryId]);
          return remoteApplyAnswer;
        },
        drafts: async (joinId: string) => (joinId === 'join-1' ? [...keptDrafts.values()] : []),
        keepDraft: async (joinId: string, draft: { id: string; kind: string; seq: number; at: number; data: unknown }) => {
          if (joinId !== 'join-1') return false;
          keptDrafts.set(draft.id, structuredClone(draft));
          return true;
        },
        dropDraft: async (joinId: string, id: string, upTo?: number) => {
          const was = keptDrafts.get(id);
          if (joinId === 'join-1' && was && (upTo === undefined || was.seq <= upTo)) keptDrafts.delete(id);
        },
        ai: async () => null,
        presence: async (joinId: string, presence: unknown) => {
          calls.presence.push({ joinId, presence });
          return true;
        }
      }
    }
  };
  store = await import(/* @vite-ignore */ PATHS.store);
  session = await import(/* @vite-ignore */ PATHS.session);
  snapshots = await import(/* @vite-ignore */ PATHS.snapshots);
  view = await import(/* @vite-ignore */ PATHS.view);
  transports = await import(/* @vite-ignore */ PATHS.transports);
  liveHost = await import(/* @vite-ignore */ PATHS.liveHost);
  notesFeed = await import(/* @vite-ignore */ PATHS.notesFeed);
  pending = await import(/* @vite-ignore */ PATHS.pending);
});

const offs: Array<() => void> = [];
afterEach(() => {
  // Each case ends with the editor on this computer's own projects again.
  session.applyRemoteState({ phase: 'idle', ended: null });
  offs.splice(0).forEach((off) => off());
  handlers.clear();
  calls.localApply = calls.closes = calls.leaves = 0;
  calls.remoteApply.length = calls.joins.length = calls.snapshots.length = calls.presence.length = calls.notes.length = 0;
  calls.fresh.length = calls.steps.length = 0;
  calls.localNotes = 0;
  closeAnswer = { ok: true };
  remoteSnapshot = null;
  keptDrafts.clear();
  remoteStateAnswer = { phase: 'idle', ended: null };
  remoteApplyAnswer = APPLIED;
  store.setState({
    toasts: [],
    snapshot: null,
    remote: { phase: 'idle', ended: null },
    remotePresence: null,
    remoteAi: null,
    selection: null,
    pageId: null,
    notes: null,
    heldEdits: [],
    unsentTexts: []
  });
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The editor's project events, as App listens for them. */
function listen() {
  const changed: ProjectSnapshot[] = [];
  let closed = 0;
  offs.push(
    store.api.on('project:changed', (s: ProjectSnapshot) => void changed.push(s)),
    store.api.on('project:closed', () => void closed++)
  );
  return { changed, closed: () => closed };
}

/** Admitted to a host's session, with the host's project at revision 7 shown as the editor shows it. */
async function shown(extra: Partial<Extract<RemoteState, { phase: 'admitted' }>> = {}, first: LiveProjectSnapshot = live(7)) {
  const events = listen();
  remoteSnapshot = first;
  remoteStateAnswer = admitted(extra);
  session.applyRemoteState(admitted(extra));
  await flush();
  const snap = events.changed.at(-1)!;
  // As App does with a snapshot of another opening.
  store.setState({ snapshot: snap, pageId: home });
  return events;
}

describe('the transport', () => {
  it('routes each call when it is made, so a method kept before the switch reaches the project shown now', async () => {
    let localCalls = 0;
    const local = {
      platform: 'test',
      project: { apply: async () => ++localCalls },
      app: { info: async () => 'local app' },
      help: { list: async () => 'local Help' },
      on: () => () => undefined
    } as unknown as BuilderApi;
    const t = transports.createTransport(() => local);
    const kept = t.api.project;
    const { apply } = t.api.project;
    await apply({ operations: [] });
    let remoteCalls = 0;
    const remote = { project: { apply: async () => ++remoteCalls } };
    t.use(remote as never);
    await kept.apply({ operations: [] });
    await apply({ operations: [] });
    expect([localCalls, remoteCalls]).toEqual([1, 2]);
    // This computer's own app stays its own, and its Help (#5805).
    expect(await t.api.app.info()).toBe('local app');
    expect(await t.api.help.list('en')).toBe('local Help');
    // A project method the remote shell does not answer is refused, never passed to this computer's project.
    await expect(t.api.project.exportStatic()).rejects.toBeInstanceOf(transports.HostOnlyError);
    t.use(null);
    await kept.apply({ operations: [] });
    expect([localCalls, remoteCalls]).toEqual([2, 2]);
  });

  it('reads this computer’s window zoom while a host’s project is shown, as it is at each call (#3384)', () => {
    let zoom = 1.25;
    const local = { platform: 'test', zoomFactor: () => zoom, on: () => () => undefined } as unknown as BuilderApi;
    const t = transports.createTransport(() => local);
    const { zoomFactor } = t.api;
    t.use({ project: {} } as never);
    expect(zoomFactor()).toBe(1.25);
    zoom = 0.8;
    expect(zoomFactor()).toBe(0.8);
    t.use(null);
    // A bridge without one (or with something that is not one) reads as no zoom.
    expect(transports.createTransport(() => ({ on: () => () => undefined }) as unknown as BuilderApi).api.zoomFactor()).toBe(1);
    expect(
      transports.createTransport(() => ({ zoomFactor: {}, on: () => () => undefined }) as unknown as BuilderApi).api.zoomFactor()
    ).toBe(1);
  });

  it('delivers the shown project’s events only, and this computer’s own events always', () => {
    const listeners = new Map<string, Set<Handler>>();
    const local = {
      on: (ch: string, cb: Handler) => (listeners.set(ch, new Set([...(listeners.get(ch) ?? []), cb])), () => listeners.get(ch)!.delete(cb))
    } as unknown as BuilderApi;
    // This computer's project comes as the main process sends it: here, each one whole (shared/project-feed.ts).
    let seq = 0;
    const fire = (ch: string, p: unknown) =>
      listeners.get(ch)?.forEach((cb) => cb(ch === 'project:changed' ? { seq: ++seq, base: null, revision: seq, snapshot: p } : p));
    const t = transports.createTransport(() => local);
    const got: unknown[] = [];
    const menus: unknown[] = [];
    t.api.on('project:changed', (s: unknown) => void got.push(s));
    t.api.on('menu:command', (m: unknown) => void menus.push(m));
    // Edit → Paste and Match Style is this computer's too, a guest's field included (#2220).
    t.api.on('menu:paste-plain', () => void menus.push('paste plain'));
    fire('project:changed', 'local 1');
    const remote = {};
    const other = {};
    t.use(remote as never);
    fire('project:changed', 'local while remote');
    t.emit(remote as never, 'project:changed', 'remote 1');
    t.emit(other as never, 'project:changed', 'another remote');
    fire('menu:command', 'menu while remote');
    fire('menu:paste-plain', undefined);
    t.use(null);
    t.emit(remote as never, 'project:changed', 'remote after it ended');
    fire('project:changed', 'local 2');
    expect(got).toEqual(['local 1', 'remote 1', 'local 2']);
    expect(menus).toEqual(['menu while remote', 'paste plain']);
  });
});

describe('pinned notes in the remote shell (#770)', () => {
  it('never takes an older read of the notes over a change that came after it', async () => {
    let release!: () => void;
    notesHeld = new Promise<void>((r) => (release = r));
    await shown();
    offs.push(...session.followRemote());
    offs.push(notesFeed.followNotes());
    await flush();
    const newer = { notes: [], guestNotes: false };
    emit('remote:notes', { joinId: 'join-1', notes: newer });
    release();
    notesHeld = null;
    await flush();
    await flush();
    expect(store.getState().notes).toEqual({ ...newer, opening: 'remote:join-1' });
    // Opening Notes asks for them again.
    const asked = calls.notes.length;
    notesFeed.refreshNotes();
    await flush();
    expect(calls.notes.slice(asked)).toEqual([['list', 'join-1']]);
    expect(store.getState().notes).toEqual({ ...NOTES, opening: 'remote:join-1' });
  });

  it('reads and changes the host’s notes, never this computer’s, and follows the host’s changes for the join shown', async () => {
    await shown();
    offs.push(...session.followRemote());
    offs.push(notesFeed.followNotes());
    await flush();
    // The shown project's notes are the host's, read for the join shown.
    expect(calls.notes).toContainEqual(['list', 'join-1']);
    expect(store.getState().notes).toEqual({ ...NOTES, opening: 'remote:join-1' });
    expect(await store.api.notes.add('remote:join-1', { text: 'Hi', pageId: home })).toMatchObject({ ok: true });
    expect(await store.api.notes.resolve('remote:join-1', 'n1', true)).toEqual({ ok: true });
    expect(await store.api.notes.delete('remote:join-1', 'n1')).toEqual({ ok: true });
    // Clear resolved's delete (#4033) carries on to the host only while the note is still resolved.
    expect(await store.api.notes.delete('remote:join-1', 'n2', true)).toEqual({ ok: true });
    expect(calls.notes.slice(-4)).toEqual([
      ['add', 'join-1', { text: 'Hi', pageId: home }],
      ['resolve', 'join-1', 'n1', true],
      ['delete', 'join-1', 'n1'],
      ['delete', 'join-1', 'n2', true]
    ]);
    // A call made for another opening reaches nobody.
    expect(await store.api.notes.add('/sites/acme#1', { text: 'Hi', pageId: home })).toMatchObject({ ok: false });
    expect(calls.localNotes).toBe(0);
    // The host's changes reach the editor as the shown project's; another join's, or this computer's own, do not.
    const later = { notes: [], guestNotes: false };
    emit('remote:notes', { joinId: 'join-0', notes: { notes: [], guestNotes: true } });
    emit('notes:changed', { notes: [], guestNotes: true });
    expect(store.getState().notes).toEqual({ ...NOTES, opening: 'remote:join-1' });
    emit('remote:notes', { joinId: 'join-1', notes: later });
    expect(store.getState().notes).toEqual({ ...later, opening: 'remote:join-1' });
    // Leaving the session leaves no notes of the host's shown, and closes any open popover or pending focus request.
    store.setState({ notesOpen: true, notesFocusRequest: { opening: 'remote:join-1', target: 'notes' } });
    session.applyRemoteState({ phase: 'idle', ended: null });
    store.setState({ snapshot: null });
    expect(store.getState().notes).toBeNull();
    expect(store.getState().notesOpen).toBe(false);
    expect(store.getState().notesFocusRequest).toBeNull();
  });

  it('closes the Notes & tasks popover and clears focus requests when switching openings, ignoring late replies', async () => {
    const notesApi = (globalThis as unknown as { window: { builder: { notes: { list: () => Promise<unknown> } } } }).window.builder.notes;
    const origList = notesApi.list;
    let settleFirst!: (v: typeof NOTES) => void;
    let listCalls = 0;
    notesApi.list = () => {
      listCalls++;
      if (listCalls === 1) return new Promise((resolve) => (settleFirst = resolve));
      return Promise.resolve({ notes: [], guestNotes: true });
    };
    try {
      const snap = (workspaceKey: string) =>
        ({
          dir: '/p',
          state,
          revision: 1,
          history: { canUndo: false, canRedo: false, entries: [] },
          diagnostics: [],
          recoveryNotes: [],
          aiBusy: false,
          assetUsage: {},
          missingAssets: [],
          conflicts: [],
          localState: {},
          recentExports: [],
          runtime: { state: 'stopped' },
          workspaceKey
        }) as never;
      store.setState({ snapshot: snap('open-a') });
      offs.push(notesFeed.followNotes());
      // Open the popover after followNotes has subscribed to open-a so the switch below exercises a real opening change.
      store.setState({ notesOpen: true, notesFocusRequest: { opening: 'open-a', target: 'tasks' } });
      expect(store.getState().notesOpen).toBe(true);
      expect(store.getState().notesFocusRequest).toEqual({ opening: 'open-a', target: 'tasks' });
      // Switching to another opening closes the popover and clears any pending focus request.
      store.setState({ snapshot: snap('open-b') });
      expect(store.getState().notesOpen).toBe(false);
      expect(store.getState().notesFocusRequest).toBeNull();
      await flush();
      expect(store.getState().notes).toEqual({ notes: [], guestNotes: true, opening: 'open-b' });
      // A late notes.list reply from the first opening is ignored and does not reopen the popover.
      settleFirst(NOTES);
      await flush();
      expect(store.getState().notes).toEqual({ notes: [], guestNotes: true, opening: 'open-b' });
      expect(store.getState().notesOpen).toBe(false);
    } finally {
      notesApi.list = origList;
    }
  });
});

describe('the host’s project as the editor shows it', () => {
  it('is editable by a collaborator, with nothing of the host’s own history, folder or AI', () => {
    const snap = snapshots.remoteSnapshot(admitted(), live(7));
    expect(snap).toMatchObject({
      dir: '',
      revision: 7,
      readOnly: null,
      aiBusy: false,
      workspaceKey: 'remote:join-1',
      history: { canUndo: false, canRedo: false, entries: [] },
      conflicts: [],
      runtime: { state: 'ready', url: 'http://127.0.0.1:4555' }
    });
    expect(snapshots.isRemoteOpening(snap.workspaceKey)).toBe(true);
  });

  it('shows Project health as the host found it for the documents it shares (#1797)', () => {
    const host = createStarterState('showcase', 'Harbour', false);
    const found = validateState(host);
    const shared = liveSnapshot(
      { state: host, revision: 7, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped: {}, diagnostics: found },
      ['/Users/ann/Sites/harbour', '/Users/ann']
    );
    // What only the code guests are never sent shows: an empty picture, a form that goes nowhere.
    for (const role of ['collaborator', 'copy-editor', 'viewer'] as const) {
      const snap = snapshots.remoteSnapshot(admitted({ role }), shared);
      expect(snap.diagnostics).toEqual(found);
      for (const code of ['IMAGE_UNFILLED', 'FORM_UNCONNECTED'])
        expect(
          snap.diagnostics.some((d: { code: string }) => d.code === code),
          code
        ).toBe(true);
    }
    // Sent without them (too large for one frame with them): Project health says so, never "No problems".
    expect(snapshots.remoteSnapshot(admitted(), live(7)).diagnostics).toEqual(snapshots.HEALTH_WITHHELD);
    expect(snapshots.HEALTH_WITHHELD).toEqual([expect.objectContaining({ severity: 'warning' })]);
    expect(snapshots.remoteSnapshot(admitted(), live(7, { diagnostics: [] })).diagnostics).toEqual([]);
  });

  it('puts this app’s own copy of a section Foundation ships back, from the host’s word, and once the catalogue arrives (#2184)', async () => {
    let host = createStarterState('blank', 'Shared', false);
    const owner = { kind: 'page' as const, id: host.site.homePageId };
    host = applyOperations(host, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]).state;
    const id = Object.keys(host.components).find((k) => host.components[k].componentId === 'layout.section')!;
    const bundled = host.components[id];
    expect(bundled.source).toEqual(expect.any(String));
    const shared = (shipped: Record<string, string>) =>
      JSON.parse(
        JSON.stringify(
          liveSnapshot(
            { state: host, revision: 7, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped, diagnostics: [] },
            ['/Users/ann/Sites/shared', '/Users/ann']
          )
        )
      ) as LiveProjectSnapshot;
    const hashes = shippedHashes(host);
    expect(Object.keys(hashes)).toContain(id);
    const sent = shared(hashes);
    expect(sent.state.components[id]).not.toHaveProperty('source');
    // Vouched for with the hash of what this app bundles: its own copy, code and all, once for each snapshot.
    const snap = snapshots.remoteSnapshot(admitted({ role: 'copy-editor' }), sent);
    expect(snap.state.components[id]).toEqual(bundled);
    expect(snapshots.remoteSnapshot(admitted({ role: 'copy-editor' }), sent).state).toBe(snap.state);
    // Not vouched for, or with another hash (another release, or a copy the host changed): as sent.
    for (const other of [{}, { [id]: 'sha256:0' }])
      expect(snapshots.remoteSnapshot(admitted(), shared(other)).state.components[id]).not.toHaveProperty('source');

    // The host's project arriving before this app's catalogue shows again once the catalogue has arrived.
    try {
      registerPacks([]);
      store.setState({ packs: { ready: false, refused: [], userDir: '', devDirs: [] } });
      const events = await shown({ role: 'copy-editor' }, sent);
      offs.push(...session.followRemote());
      await flush();
      expect(events.changed.at(-1)!.state.components[id]).not.toHaveProperty('source');
      await restorePacks();
      store.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });
      expect(events.changed.at(-1)!.state.components[id]).toEqual(bundled);
    } finally {
      await restorePacks();
      store.setState({ packs: { ready: false, refused: [], userDir: '', devDirs: [] } });
    }
  });

  it('puts back another bundled theme’s section too, so a guest reads what it declares as the host does (#3809)', () => {
    const acme = foundationAs('acme', ['features.bento']);
    const loaded = listThemes();
    try {
      registerPacks([...loaded, acme]);
      const bento = structuredClone(acme.components[0]);
      const host = { ...createStarterState('blank', 'Shared', false) };
      host.components = { ...host.components, [bento.id]: bento };
      const shared = (shipped: Record<string, string>) =>
        JSON.parse(
          JSON.stringify(
            liveSnapshot(
              { state: host, revision: 7, readOnly: false, aiBusy: false, runtime: 'ready', copyEditable: {}, shipped, diagnostics: [] },
              ['/Users/ann/Sites/shared', '/Users/ann']
            )
          )
        ) as LiveProjectSnapshot;
      const hashes = shippedHashes(host);
      expect(Object.keys(hashes)).toContain(bento.id);
      const sent = shared(hashes);
      // Sent without its code, it declares nothing that counts; put back from this app's own copy, what it declares.
      expect(sent.state.components[bento.id]).not.toHaveProperty('source');
      expect(bundledClippedPictures(sent.state.components[bento.id])).toEqual([]);
      const snap = snapshots.remoteSnapshot(admitted({ role: 'copy-editor' }), sent);
      // This app's own copy itself, code and all.
      expect(snap.state.components[bento.id]).toBe(findTheme('acme')!.components[0]);
      expect(bundledClippedPictures(snap.state.components[bento.id])).toEqual(['featuredImage', 'cardImage']);
      // Another release of it, or a copy the host changed: as sent.
      expect(
        snapshots.remoteSnapshot(admitted(), shared({ [bento.id]: definitionHash({ ...bento, name: 'Bento (mine)' }) })).state.components[
          bento.id
        ]
      ).not.toHaveProperty('source');
      host.components[bento.id] = { ...bento, name: 'Bento (mine)' };
      expect(shippedHashes(host)).not.toHaveProperty(bento.id);
    } finally {
      registerPacks(loaded);
    }
  });

  it('is read-only, saying why, whenever the guest cannot edit it now', () => {
    const reason = (remote: Partial<Extract<RemoteState, { phase: 'admitted' }>>, l: Partial<LiveProjectSnapshot> = {}) =>
      snapshots.remoteSnapshot(admitted(remote), live(7, l)).readOnly?.reason;
    expect(reason({ role: 'viewer' })).toMatch(/as a viewer/);
    expect(reason({ hostConnected: false })).toMatch(/host is reconnecting/);
    expect(reason({ reconnecting: true })).toMatch(/connection to the live session dropped/);
    expect(reason({ tooLarge: true })).toMatch(/too large/);
    expect(reason({}, { readOnly: true })).toMatch(/open read-only/);
    // The host's AI at work is a reason to wait, never a run this editor could stop.
    expect(reason({}, { aiBusy: true })).toMatch(/AI is making changes/);
    expect(snapshots.remoteSnapshot(admitted(), live(7, { aiBusy: true })).aiBusy).toBe(false);
    expect(snapshots.remoteSnapshot(admitted({ role: 'viewer' }), live(7)).readOnly?.canUnlock).toBe(false);
  });

  it('is read-only to a copy editor but for the words and pictures the host grants, paused whenever anyone’s editing is (#1318)', () => {
    const grant = { [Object.keys(state.components)[0]]: ['heading'] };
    const readOnly = (remote: Partial<Extract<RemoteState, { phase: 'admitted' }>>, l: Partial<LiveProjectSnapshot> = {}) =>
      snapshots.remoteSnapshot(admitted({ role: 'copy-editor', ...remote }), live(7, { copyEditable: grant, ...l })).readOnly;
    expect(readOnly({})).toEqual({
      reason: expect.stringMatching(/copy editor.*words and pictures/),
      canUnlock: false,
      copyOnly: { props: grant, paused: false }
    });
    for (const [remote, l, why] of [
      [{ hostConnected: false }, {}, /host is reconnecting/],
      [{ reconnecting: true }, {}, /connection to the live session dropped/],
      [{ tooLarge: true }, {}, /too large/],
      [{}, { readOnly: true }, /open read-only/],
      [{}, { aiBusy: true }, /AI is making changes/]
    ] as const)
      expect(readOnly(remote, l), why.source).toEqual({
        reason: expect.stringMatching(why),
        canUnlock: false,
        copyOnly: { props: grant, paused: true }
      });
    // Nobody else is given a grant.
    expect(snapshots.remoteSnapshot(admitted({ role: 'viewer' }), live(7, { copyEditable: grant })).readOnly).not.toHaveProperty(
      'copyOnly'
    );
  });

  it('shows the preview only once the host’s is running and the cookie is in place', () => {
    expect(snapshots.remoteRuntime(admitted({ previewUrl: null }))).toEqual({ state: 'starting' });
    expect(snapshots.remoteRuntime(admitted({ previewUrl: null, previewProblem: 'Could not open' }))).toEqual({
      state: 'error',
      message: 'Could not open'
    });
    // A grant that could not be renewed is never shown as the page of the one before it.
    expect(snapshots.remoteRuntime(admitted({ previewProblem: 'Could not open' }))).toEqual({ state: 'error', message: 'Could not open' });
    expect(snapshots.remoteRuntime(admitted({ hostRuntime: 'starting' }))).toEqual({ state: 'starting' });
    expect(snapshots.remoteRuntime(admitted({ hostRuntime: 'error' }))).toMatchObject({ state: 'error' });
    expect(snapshots.remoteRuntime(admitted({ hostRuntime: 'unavailable' }))).toMatchObject({ state: 'unavailable' });
  });

  it('reads the host’s answers as the editor reads an edit’s result', () => {
    expect(snapshots.remoteApplyResult({ ok: true, revision: 8, results: [{ pageId: 'p' }] }, 7)).toEqual({
      ok: true,
      revision: 8,
      results: [{ pageId: 'p' }]
    });
    expect(
      snapshots.remoteApplyResult({ ok: false, error: { code: 'STALE_REVISION', message: 'Moved on', recoverable: true } }, 7)
    ).toEqual({ ok: false, revision: 7, error: { code: 'STALE_REVISION', message: 'Moved on', recoverable: true } });
    // A refusal of a live session's own, or the host busy with its AI, is a change not made, in its words: never an AI
    // the guest could stop, nor a conflict that would read this computer's files again.
    for (const code of ['PERMISSION_DENIED', 'BUSY', 'EXPIRED', 'UNAVAILABLE'] as const)
      expect(snapshots.remoteToolError({ code, message: 'No', recoverable: true })).toEqual({
        code: 'CANCELLED',
        message: 'No',
        recoverable: true
      });
    expect(snapshots.remoteToolError({ code: 'VALIDATION_FAILED', message: 'Bad', recoverable: false, operationIndex: 2 })).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Bad',
      recoverable: false,
      operationIndex: 2
    });
  });
});

describe('following the session', () => {
  it('opens the host’s project once admitted and sends the editor’s edits to the host, never to this computer', async () => {
    const events = await shown();
    offs.push(...session.followRemote());
    expect(calls.snapshots).toEqual(['join-1']);
    expect(events.changed.at(-1)).toMatchObject({ workspaceKey: 'remote:join-1', revision: 7 });
    expect(store.transport.remote).toBe(true);
    expect(session.isRemoteShell(store.getState())).toBe(true);
    // An edit is answered once the editor holds the project that has it, as a local one is, so what it made can be selected.
    let answered = false;
    const applying = store.api.project
      .apply(
        { operations: [{ type: 'page.update', pageId: home, title: 'Hi' }], expectedRevision: 7 },
        { label: 'Rename page', opening: 'remote:join-1' }
      )
      .then((r: unknown) => ((answered = true), r));
    await flush();
    expect(answered).toBe(false);
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8) });
    const result = await applying;
    expect(result).toEqual({ ok: true, revision: 8, results: [{ nodeId: 'n-new' }] });
    expect(events.changed.at(-1)?.revision).toBe(8);
    expect(calls.remoteApply).toEqual([
      {
        joinId: 'join-1',
        batch: { operations: [{ type: 'page.update', pageId: home, title: 'Hi' }], expectedRevision: 7, label: 'Rename page' }
      }
    ]);
    expect(calls.localApply).toBe(0);
    // An edit made in another opening (this computer's project, a join that ended) is refused here.
    expect(await store.api.project.apply({ operations: [] }, { opening: '/sites/acme#1' })).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH' }
    });
    // What the editor asks of every project is answered with nothing to show; the host's alone is refused.
    expect(await store.api.project.flush()).toBe(true);
    await expect(store.api.project.saveLocalState({}, 'remote:join-1')).resolves.toBeUndefined();
    expect(await store.api.project.savedComponents('remote:join-1')).toEqual([]);
    expect(await store.api.live.state()).toEqual({ phase: 'idle', lastError: null });
    await expect(store.api.ai.conversations()).rejects.toBeInstanceOf(transports.HostOnlyError);
    await expect(store.api.project.exportStatic()).rejects.toBeInstanceOf(transports.HostOnlyError);
    // Undo and Redo take only the guest's own edits (#4648): with none offered, nothing is sent.
    expect(await store.api.project.undo()).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: 'Nothing of yours to undo.' }
    });
    expect(await store.api.project.undoEntry('h-1', 'remote:join-1')).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/the host’s/) }
    });
    expect(calls.steps).toEqual([]);
  });

  it('undoes and redoes the guest’s own edit the host offers, answered once the editor has it, and offers nothing while it waits (#4648)', async () => {
    const offer = { entryId: 'h-3', label: 'Rename page' };
    const events = await shown({ history: { undo: offer, redo: null } });
    offs.push(...session.followRemote());
    expect(events.changed.at(-1)!.history).toEqual({ canUndo: true, canRedo: false, undoLabel: 'Rename page', entries: [] });
    let answered = false;
    const undoing = store.api.project.undo().then((r: unknown) => ((answered = true), r));
    await flush();
    expect(calls.steps).toEqual([['join-1', 'undo', 'h-3']]);
    expect(answered).toBe(false);
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8) });
    expect(await undoing).toMatchObject({ ok: true, revision: 8 });
    // The host's next offer shows as it comes: the same edit, to redo.
    emit('remote:state', admitted({ history: { undo: null, redo: offer } }));
    await flush();
    expect(events.changed.at(-1)!.history).toEqual({ canUndo: false, canRedo: true, redoLabel: 'Rename page', entries: [] });
    expect(await store.api.project.undo()).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    remoteApplyAnswer = { ...APPLIED, revision: 9 };
    const redoing = store.api.project.redo();
    await flush();
    emit('remote:changed', { joinId: 'join-1', snapshot: live(9) });
    expect(await redoing).toMatchObject({ ok: true, revision: 9 });
    expect(calls.steps).toEqual([
      ['join-1', 'undo', 'h-3'],
      ['join-1', 'redo', 'h-3']
    ]);
    // Refused by the host: said as the host said it, with nothing changed here.
    const refusal = {
      code: 'CONFLICT',
      message: 'Nothing was redone: someone else has changed what “Rename page” changed since you undid it.'
    };
    remoteApplyAnswer = { ok: false, error: { ...refusal, recoverable: false } };
    expect(await store.api.project.redo()).toMatchObject({ ok: false, error: refusal });
    // A viewer is offered nothing; while editing waits, the step is named with why it can't be taken now.
    const both = { history: { undo: offer, redo: offer } };
    expect(snapshots.remoteSnapshot(admitted({ ...both, role: 'viewer' }), live(9)).history).toEqual({
      canUndo: false,
      canRedo: false,
      entries: []
    });
    const waiting = (reason: string) => ({
      canUndo: false,
      canRedo: false,
      undoLabel: 'Rename page',
      redoLabel: 'Rename page',
      undoBlocked: reason,
      redoBlocked: reason,
      entries: []
    });
    expect(snapshots.remoteSnapshot(admitted({ ...both, hostConnected: false }), live(9)).history).toEqual(
      waiting('The host is reconnecting to the live session. Editing resumes when they are back.')
    );
    expect(snapshots.remoteSnapshot(admitted(both), live(9, { aiBusy: true })).history).toEqual(waiting(snapshots.HOST_AI_BUSY_REASON));
    expect(snapshots.remoteSnapshot(admitted({ ...both, role: 'copy-editor' }), live(9)).history).toMatchObject({
      canUndo: true,
      canRedo: true
    });
    // One the host has held back (its access narrowed since that edit) is named with the host's reason, and a press says it.
    const blocked = 'The host changed your access after “Rename page”, so only the host can undo it now.';
    emit('remote:state', admitted({ history: { undo: { ...offer, blocked }, redo: null } }));
    await flush();
    expect(events.changed.at(-1)!.history).toEqual({
      canUndo: false,
      canRedo: false,
      undoLabel: 'Rename page',
      undoBlocked: blocked,
      entries: []
    });
    expect(await store.api.project.undo()).toMatchObject({ ok: false, error: { message: blocked } });
    expect(calls.steps).toHaveLength(3);
  });

  it('answers a guest’s Undo the host took at the project the editor has when the one that has it never comes (#4648)', async () => {
    const offer = { entryId: 'h-3', label: 'Rename page' };
    await shown({ history: { undo: offer, redo: null } });
    offs.push(...session.followRemote());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Taken at revision 8, but the host's project never reaches this editor past 7 (grown too large to share, say).
      remoteSnapshot = live(7);
      const undoing = store.api.project.undo();
      await vi.advanceTimersByTimeAsync(4 * session.REMOTE_EDIT_ARRIVAL_MS);
      expect(await undoing).toMatchObject({ ok: true, revision: 7 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the host’s changes, never an older one or another join’s, and lets the project go at once when made a viewer', async () => {
    const events = await shown();
    offs.push(...session.followRemote());
    emit('remote:changed', { joinId: 'join-1', snapshot: live(9) });
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8) });
    emit('remote:changed', { joinId: 'join-0', snapshot: live(12) });
    expect(events.changed.map((s) => s.revision)).toEqual([7, 9]);
    // A collaborator whose project has not come yet waits in the join's dialog, not the viewer's window.
    expect(session.showsRemotePreview({ ...store.getState(), snapshot: null })).toBe(false);
    // Made a viewer, the guest holds none of the host's project (#4324): the editor closes it, and the window shows the
    // host's preview in its place.
    emit('remote:state', admitted({ role: 'viewer' }));
    expect(events.closed()).toBe(1);
    expect(await store.api.project.snapshot()).toBeNull();
    store.setState({ snapshot: null });
    expect(session.isRemoteViewer(store.getState())).toBe(true);
    expect(session.showsRemotePreview(store.getState())).toBe(true);
    // Nothing of the project is taken while a viewer, even should a change reach it.
    const count = events.changed.length;
    emit('remote:changed', { joinId: 'join-1', snapshot: live(10) });
    emit('remote:state', admitted({ role: 'viewer', sessionExpiresAt: Date.now() + 7_200_000 }));
    expect(events.changed).toHaveLength(count);
    expect(events.closed()).toBe(1);
    // Made a collaborator again, it asks for the project afresh, and the editor opens it as it is now; until then the
    // window goes on showing the host's preview, never the join's waiting room.
    const asked = calls.snapshots.length;
    remoteSnapshot = live(11);
    emit('remote:state', admitted({ role: 'collaborator' }));
    expect(session.showsRemotePreview(store.getState())).toBe(true);
    await flush();
    expect(calls.snapshots.length).toBe(asked + 1);
    expect(events.changed.at(-1)).toMatchObject({ workspaceKey: 'remote:join-1', revision: 11, readOnly: null });
  });

  it('asks the canvas to reload, and counts a page loaded now as the revision the host’s preview serves', async () => {
    await shown();
    offs.push(...session.followRemote());
    emit('remote:reload', { joinId: 'join-1', revision: 9 });
    expect(store.getState().remoteReload).toEqual({ seq: 1, revision: 9 });
    emit('remote:reload', { joinId: 'join-0', revision: 20 });
    expect(store.getState().remoteReload.seq).toBe(1);
    // Before the host has said, a page loaded shows the snapshot's revision; once it has, the one it said.
    expect(session.loadedRevision(store.getState())).toBe(7);
    emit('remote:state', admitted({ previewRevision: 6 }));
    expect(session.loadedRevision(store.getState())).toBe(6);
    // Locally, the editor's own revision.
    expect(
      session.loadedRevision({
        snapshot: { revision: 4, workspaceKey: '/sites/acme#1' } as ProjectSnapshot,
        remote: admitted({ previewRevision: 9 })
      })
    ).toBe(4);
  });

  it('lets the canvas open another of the host’s pages, with no preview here to check its route on first (#1529)', async () => {
    await shown();
    offs.push(...session.followRemote());
    // The canvas asks whether a page it opens is served before sending the frame there. The host's preview is the
    // host's: this computer has none to ask, so the answer is "nothing to check" (null), never a refusal that would
    // leave the frame on the page it was showing. This computer's own main process is not asked either.
    await expect(store.api.project.previewRouteReady('/about/', 7)).resolves.toBeNull();
  });

  it('never answers an edit as made once its join has ended while it waited for the project', async () => {
    await shown();
    const applying = store.api.project.apply(
      { operations: [{ type: 'page.update', pageId: home, title: 'Hi' }] },
      { opening: 'remote:join-1' }
    );
    await flush();
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'kicked', message: 'The host removed you from the live session.' } });
    expect(await applying).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
  });

  it('reads the host’s project as it is now when an edit is refused as out of date, so the retry sees it', async () => {
    await shown();
    remoteApplyAnswer = { ok: false, error: { code: 'STALE_REVISION', message: 'Moved on', recoverable: true } };
    remoteSnapshot = live(9);
    const asked = calls.snapshots.length;
    expect(await store.api.project.apply({ operations: [] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(calls.snapshots.length).toBe(asked + 1);
    expect((await store.api.project.snapshot())?.revision).toBe(9);
  });

  it('sends a copy editor’s copy edits to the host, and refuses anything else, or anything while paused, without asking it (#1318)', async () => {
    const owner = { kind: 'page' as const, id: home };
    const placed = Object.values(state.pages[home].nodes).find((n) => n.kind === 'instance')!;
    if (placed.kind !== 'instance') throw new Error('no placement');
    const prop = Object.keys(state.components[placed.definitionId].properties).find(
      (p) => state.components[placed.definitionId].properties[p].type === 'string'
    )!;
    const copyEditable = { [placed.definitionId]: [prop] };
    await shown({ role: 'copy-editor' }, live(7, { copyEditable }));
    offs.push(...session.followRemote());
    const reword = { type: 'instance.setProp', owner, nodeId: placed.id, prop, value: 'New words' };
    const applying = store.api.project.apply({ operations: [reword], expectedRevision: 7 }, { label: 'Reword', opening: 'remote:join-1' });
    await flush();
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8, { copyEditable }) });
    expect(await applying).toMatchObject({ ok: true, revision: 8 });
    expect(calls.remoteApply).toEqual([{ joinId: 'join-1', batch: { operations: [reword], expectedRevision: 7, label: 'Reword' } }]);
    calls.remoteApply.length = 0;
    // A layout change beside it, or a property the host did not grant: the whole batch refused here, naming the one.
    const other = Object.keys(state.components[placed.definitionId].properties).find((p) => p !== prop) ?? 'nope';
    expect(
      await store.api.project.apply(
        { operations: [reword, { type: 'node.remove', owner, nodeId: placed.id }] },
        { opening: 'remote:join-1' }
      )
    ).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/cannot make "node.remove"/), details: { operationIndex: 1 } }
    });
    expect(await store.api.project.apply({ operations: [{ ...reword, prop: other }] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/Only the host/) }
    });
    // A property the host no longer grants (its design changed) is refused at once.
    emit('remote:changed', { joinId: 'join-1', snapshot: live(9, { copyEditable: { [placed.definitionId]: [other] } }) });
    expect(await store.api.project.apply({ operations: [reword] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/Only the host/) }
    });
    // Paused (the host's AI at work), or made a viewer: nothing goes, and the reason says why.
    emit('remote:changed', { joinId: 'join-1', snapshot: live(10, { copyEditable, aiBusy: true }) });
    expect(await store.api.project.apply({ operations: [reword] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/AI is making changes/) }
    });
    emit('remote:changed', { joinId: 'join-1', snapshot: live(11, { copyEditable }) });
    emit('remote:state', admitted({ role: 'viewer' }));
    expect(await store.api.project.apply({ operations: [reword] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/as a viewer/) }
    });
    expect(calls.remoteApply).toEqual([]);
  });

  it('refuses a guest’s edit to a published entry without asking the host, naming it, and sends a draft’s (#4323)', async () => {
    const posts = applyOperations(state, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_live01', title: 'Spring opening' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', draft: false, publishedAt: '2026-03-01' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans' }
    ]).state;
    await shown({ role: 'collaborator' }, live(7, { state: posts as never }));
    offs.push(...session.followRemote());
    const draftEdit = { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans, revised' };
    const liveEdit = { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', title: 'Spring is here' };
    // With a draft's edit before it: the whole batch held here, naming the published one.
    expect(await store.api.project.apply({ operations: [draftEdit, liveEdit] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: 'Only the host can change a published entry.', details: { operationIndex: 1 } }
    });
    expect(await store.api.project.apply({ operations: [liveEdit, draftEdit] }, { opening: 'remote:join-1' })).toMatchObject({
      error: { code: 'CANCELLED', details: { operationIndex: 0 } }
    });
    expect(calls.remoteApply).toEqual([]);
    // Paused, the pause is what is said.
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8, { state: posts as never, aiBusy: true }) });
    expect(await store.api.project.apply({ operations: [liveEdit] }, { opening: 'remote:join-1' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/AI is making changes/) }
    });
    expect(calls.remoteApply).toEqual([]);
    // A draft's edit, and a new draft written as it is made, go to the host.
    emit('remote:changed', { joinId: 'join-1', snapshot: live(9, { state: posts as never }) });
    const made = [
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_new001', title: 'Autumn fair' },
      draftEdit
    ];
    const applying = store.api.project.apply({ operations: made, expectedRevision: 9 }, { opening: 'remote:join-1' });
    await flush();
    emit('remote:changed', { joinId: 'join-1', snapshot: live(10, { state: posts as never }) });
    expect(await applying).toMatchObject({ ok: true });
    expect(calls.remoteApply).toEqual([{ joinId: 'join-1', batch: { operations: made, expectedRevision: 9 } }]);
  });

  it('offers back what a copy editor typed when it is refused, on the page or in the Inspector (#1318)', async () => {
    const actions = await import(/* @vite-ignore */ PATHS.actions);
    const owner = { kind: 'page' as const, id: home };
    const r = applyOperations(state, [
      { type: 'node.insert', owner, parentId: null, index: 0, primitive: 'paragraph', text: 'Opening hours vary.' }
    ]);
    const paragraph = r.results[0].nodeId as string;
    // Editing paused as the edit is made: the host's AI started.
    await shown({ role: 'copy-editor' }, live(7, { state: r.state as never, aiBusy: true }));
    const lastToast = () => store.getState().toasts.at(-1);
    expect(await actions.commitText({ owner, instancePath: [], nodeId: paragraph }, 'Open every day.')).toBe('restore');
    expect(lastToast()).toMatchObject({
      kind: 'error',
      text: expect.stringMatching(/AI is making changes/),
      action: { label: 'Copy text', copies: { text: 'Open every day.' } }
    });
    const op = { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open on Sundays.' };
    await store.commitDraft(store.getState().snapshot, () => store.commitOps([op], 'Edit text'), 'Open on Sundays.');
    expect(lastToast()).toMatchObject({ kind: 'error', action: { label: 'Copy text', copies: { text: 'Open on Sundays.' } } });
    expect(calls.remoteApply).toEqual([]);
  });

  it('sends nothing before the host’s project has arrived (#1318)', async () => {
    remoteSnapshot = null;
    session.applyRemoteState(admitted({ role: 'copy-editor' }));
    await flush();
    const result = await store.api.project.apply(
      { operations: [{ type: 'page.update', pageId: home, title: 'Hi' }] },
      { opening: 'remote:join-1' }
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'CANCELLED', message: expect.stringMatching(/on its way/) } });
    expect(calls.remoteApply).toEqual([]);
  });

  it('lets a copy editor type on the page only into a page’s own text, and not while editing is paused (#1318)', async () => {
    const actions = await import(/* @vite-ignore */ PATHS.actions);
    const owner = { kind: 'page' as const, id: home };
    const r = applyOperations(state, [
      { type: 'node.insert', owner, parentId: null, index: 0, primitive: 'paragraph', text: 'Opening hours vary.' }
    ]);
    const paragraph = r.results[0].nodeId as string;
    const placed = r.state.pages[home].rootIds.find((id) => r.state.pages[home].nodes[id].kind === 'instance')!;
    const at = (nodeId: string, instancePath: string[] = []) => ({ owner, instancePath, nodeId });
    // A collaborator types into the paragraph as into anything else on the page.
    await shown({}, live(7, { state: r.state as never }));
    expect(actions.canInlineEdit(at(paragraph))).toBe(true);
    await shown({ role: 'copy-editor' }, live(7, { state: r.state as never }));
    expect(actions.canInlineEdit(at(paragraph))).toBe(true);
    // Text inside a placed section is its copy, changed in the Inspector; code's marked text is never typed over here.
    const inner = Object.keys(
      r.state.components[(r.state.pages[home].nodes[placed] as { definitionId: string }).definitionId].tree?.nodes ?? {}
    )[0];
    if (inner) expect(actions.canInlineEdit(at(inner, [placed]))).toBe(false);
    expect(actions.canInlineEditCode({ owner, instancePath: [], nodeId: placed, prop: 'heading' } as never)).toBe(false);
    await shown({ role: 'copy-editor' }, live(7, { state: r.state as never, aiBusy: true }));
    expect(actions.canInlineEdit(at(paragraph))).toBe(false);
  });

  it('lets a copy editor type on the page into the copy of a section the host grants, an item’s field included (#2191)', async () => {
    const actions = await import(/* @vite-ignore */ PATHS.actions);
    const owner = { kind: 'page' as const, id: home };
    const r = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'faq.list' }]);
    const faq = r.results[0].nodeId as string;
    const node = r.state.pages[home].nodes[faq] as InstanceNode;
    const item = (node.props.items as { id: string }[])[0].id;
    const heading = { owner, nodeId: faq, prop: 'heading', rich: false, label: 'Heading' };
    const question = { owner, nodeId: faq, prop: 'items', itemId: item, field: 'question', rich: false, label: 'Question' };
    // Granted the heading and each item's question, not its answer.
    await shown(
      { role: 'copy-editor' },
      live(7, { state: r.state as never, copyEditable: { [node.definitionId]: ['heading', 'items.question'] } })
    );
    expect(actions.canInlineEditCode(heading)).toBe(true);
    expect(actions.canInlineEditCode(question)).toBe(true);
    expect(actions.canInlineEditCode({ ...question, field: 'answer', label: 'Answer' })).toBe(false);
    expect(actions.canInlineEditCode({ ...heading, prop: 'lead', label: 'Supporting text' })).toBe(false);
    // Nor while editing is paused.
    await shown(
      { role: 'copy-editor' },
      live(7, { state: r.state as never, aiBusy: true, copyEditable: { [node.definitionId]: ['heading', 'items.question'] } })
    );
    expect(actions.canInlineEditCode(heading)).toBe(false);
  });

  it('refuses an edit while editing is paused, whatever asked for it, without asking the host', async () => {
    await shown({ role: 'viewer' });
    const result = await store.api.project.apply(
      { operations: [{ type: 'page.update', pageId: home, title: 'Hi' }] },
      { opening: 'remote:join-1' }
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'CANCELLED', message: expect.stringMatching(/as a viewer/) } });
    expect(calls.remoteApply).toEqual([]);
  });

  it('settles what is being typed before leaving the host’s project, and only then leaves', async () => {
    await shown();
    expect(await session.leaveLive()).toBe(true);
    expect(calls.leaves).toBe(1);
  });

  it('closes the host’s project and puts the editor back on this computer’s own when the session ends, saying why', async () => {
    const events = await shown();
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'kicked', message: 'The host removed you from the live session.' } });
    expect(events.closed()).toBe(1);
    expect(store.transport.remote).toBe(false);
    expect(store.getState().toasts.map((t: { text: string }) => t.text)).toEqual(['The host removed you from the live session.']);
    expect(store.getState().remoteReload).toEqual({ seq: 0, revision: null });
    // This computer's project answers again.
    await store.api.project.apply({ operations: [] });
    expect(calls.localApply).toBe(1);
  });

  it('leaves quietly when the guest itself left', async () => {
    const events = await shown();
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'left', message: 'You left the live session.' } });
    expect(events.closed()).toBe(1);
    expect(store.getState().toasts).toEqual([]);
  });

  it('closes a project of this computer’s before joining, and joins nothing when the author keeps it open', async () => {
    store.setState({ snapshot: { workspaceKey: '/sites/acme#1', state } as unknown as ProjectSnapshot });
    closeAnswer = { ok: false };
    expect(await session.joinLive('http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', 'Sarah')).toMatchObject({ ok: false });
    expect(calls.joins).toEqual([]);
    closeAnswer = { ok: true };
    expect(await session.joinLive('http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', 'Sarah')).toEqual({ ok: true });
    expect(calls.closes).toBe(2);
    expect(calls.joins).toEqual([{ inviteLink: 'http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', displayName: 'Sarah' }]);
    // Called off while the project closed: no request reaches the host.
    expect(await session.joinLive('http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', 'Sarah', () => false)).toMatchObject({
      ok: false
    });
    expect(calls.joins).toHaveLength(1);
    // Called off while the request went out: the place is given up again.
    store.setState({ snapshot: null });
    let asks = 0;
    expect(await session.joinLive('http://relay.localhost:8787/s/abcdefghijkmnpqrstuvwxyz', 'Sarah', () => ++asks < 2)).toMatchObject({
      ok: false
    });
    expect(calls.joins).toHaveLength(2);
    expect(calls.leaves).toBe(1);
  });

  it('lets nothing of a join that never showed the host’s project hold the next editor', async () => {
    remoteSnapshot = null;
    session.applyRemoteState(admitted());
    await flush();
    store.setState({ leaving: true });
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'left', message: 'You left the live session.' } });
    expect(store.getState().leaving).toBe(false);
  });

  it('leaves no dialog of the host’s project open for whatever opens next', async () => {
    await shown();
    store.setState({ modal: { kind: 'delete-page', pageId: home } });
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'ended', message: 'The host ended the live session.' } });
    expect(store.getState().modal).toBeNull();
  });
});

describe('edits typed while the connection is down (#4650)', () => {
  const title = (s: typeof state, value: string) => ({ ...s, pages: { ...s.pages, [home]: { ...s.pages[home], title: value } } });
  const rename = { type: 'page.update', pageId: home, title: 'Open Saturdays' };
  /** The editor follows the host's project as App does: each snapshot the transport hands it is the one shown. */
  const follow = () => offs.push(store.api.on('project:changed', (s: ProjectSnapshot) => store.setState({ snapshot: s })));
  /** Type the page's title and leave the field, as the Inspector commits it. */
  const typeTitle = (text = 'Open Saturdays') =>
    store.commitDraft(store.getState().snapshot, () => store.commitOps([{ ...rename, title: text }], 'Rename Home'), text);
  const offline = () =>
    store.getState().heldEdits.filter((h: { cause?: string }) => h.cause === 'offline') as Array<{
      id: number;
      phase: string;
      text: string;
      revision: number;
      uncertain?: boolean;
    }>;
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 50 && !check(); i++) await flush();
    expect(check()).toBe(true);
  };

  it('holds an edit made while the host is away, keeps it for the join, and sends it once they are back', async () => {
    await shown();
    follow();
    offs.push(...session.followRemote());
    // The state the main process answers with is already the editor's.
    await flush();
    session.applyRemoteState(admitted({ hostConnected: false }));
    expect(store.getState().snapshot.readOnly?.reason).toMatch(/host is reconnecting/);
    await typeTitle();
    // Held, not sent, and not merely offered to copy.
    expect(calls.remoteApply).toEqual([]);
    expect(offline()).toMatchObject([{ phase: 'waiting', text: 'Open Saturdays', revision: 7 }]);
    expect(store.getState().toasts.some((t: { action?: { copies?: unknown } }) => t.action?.copies)).toBe(false);
    // Kept for the join by its field and the revision typing began at, and said in the pill.
    await flush();
    expect([...keptDrafts.keys()]).toEqual([expect.stringMatching(/^offline:.+@7#\d+$/)]);
    expect(session.offlineUnsent(store.getState())).toBe(1);
    expect(view.remotePill(admitted({ hostConnected: false }), Date.now(), 1).text).toBe('Offline with unsent changes');
    // The host is back, having changed something else meanwhile: the edit is checked against the project as read now,
    // and sent on its revision.
    remoteSnapshot = live(9, { state: { ...state, site: { ...state.site, name: 'Acme & Co' } } as never });
    remoteApplyAnswer = { ok: true, revision: 10, results: [{}] };
    calls.fresh.length = 0;
    session.applyRemoteState(admitted());
    await until(() => calls.remoteApply.length === 1);
    // Read afresh before it was sent, never sent on the copy kept while the host was away.
    expect(calls.fresh).toEqual(['join-1']);
    // On its way: kept as maybe arrived, so an editor loaded again meanwhile never sends it twice.
    expect([...keptDrafts.values()].map((d) => (d.data as { uncertain?: boolean }).uncertain)).toEqual([true]);
    emit('remote:changed', { joinId: 'join-1', snapshot: live(10) });
    await until(() => offline().length === 0);
    expect(calls.remoteApply).toEqual([{ joinId: 'join-1', batch: { operations: [rename], expectedRevision: 9, label: 'Rename Home' } }]);
    // Sent, so nothing of it stays on this computer.
    await flush();
    expect(keptDrafts.size).toBe(0);
  });

  it('never writes over a field the host changed meanwhile: the edit is kept to copy or discard', async () => {
    await shown();
    follow();
    session.applyRemoteState(admitted({ reconnecting: true }));
    await typeTitle();
    expect(offline()).toHaveLength(1);
    remoteSnapshot = live(9, { state: title(state, 'Welcome home') as never });
    session.applyRemoteState(admitted());
    await until(() => offline()[0]?.phase === 'changed');
    expect(calls.remoteApply).toEqual([]);
    const [held] = store.getState().heldEdits;
    const { heldPrompt } = await import('@shared/held');
    expect(heldPrompt(held, false)).toEqual({
      message: expect.stringMatching(/^Not sent: the host changed this while you were offline and it now holds “Welcome home”/),
      actions: ['copy', 'discard']
    });
    // Replace is never on offer for it.
    await store.applyHeld(held.id, { replace: true });
    expect(calls.remoteApply).toEqual([]);
    store.discardHeld(held.id);
    await flush();
    expect(keptDrafts.size).toBe(0);
  });

  it('never sends on its own a field whose save while typing may have reached the host', async () => {
    store.provideEditing(applyOperations);
    await shown();
    follow();
    remoteApplyAnswer = {
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'The connection dropped.', recoverable: true },
      delivery: 'uncertain'
    };
    // Saved as the author paused, with no answer: the field keeps the text, to send again as it is left.
    const op = { ...rename, title: 'Open Mondays' };
    await store.commitDraft(store.getState().snapshot, () => store.commitOps([op], 'Rename Home'), 'Open Mondays', { tentative: true });
    expect(offline()).toEqual([]);
    // Left while the host is away: held, and since the save before it may have landed, never sent again on its own.
    session.applyRemoteState(admitted({ hostConnected: false }));
    await typeTitle('Open Mondays');
    expect(offline()).toMatchObject([{ phase: 'waiting', uncertain: true }]);
    // The host undid it meanwhile, back to what typing began from: it is offered to copy, not written again.
    remoteSnapshot = live(9);
    session.applyRemoteState(admitted());
    await until(() => offline()[0]?.phase === 'changed');
    expect(calls.remoteApply).toHaveLength(1);
  });

  it('never sends again an edit that was on its way as the connection dropped', async () => {
    store.provideEditing(applyOperations);
    await shown();
    follow();
    remoteApplyAnswer = {
      ok: false,
      error: { code: 'UNAVAILABLE', message: 'The connection dropped.', recoverable: true },
      delivery: 'uncertain'
    };
    // The host had it after all: it goes, unsent again.
    remoteSnapshot = live(8, { state: title(state, 'Open Saturdays') as never });
    await typeTitle();
    expect(calls.remoteApply).toHaveLength(1);
    await until(() => offline().length === 0);
    expect(calls.remoteApply).toHaveLength(1);
    // The host does not have it, and the field still holds what typing began from, so sending it would land: it may
    // have arrived and been undone, so it is kept to copy, saying so, and never sent again.
    remoteSnapshot = live(9, { state: title(state, 'Open Saturdays') as never });
    await typeTitle('Open Sundays');
    await until(() => offline()[0]?.phase === 'changed');
    expect(offline()[0].uncertain).toBe(true);
    expect(calls.remoteApply).toHaveLength(2);
    const { heldPrompt } = await import('@shared/held');
    expect(heldPrompt(store.getState().heldEdits[0], false)).toMatchObject({
      message: expect.stringMatching(/^Not confirmed: the connection dropped as this was sent, so the host may have it/),
      actions: ['copy', 'discard']
    });
  });

  it('puts back what the join kept when the editor is loaded again, and sends it once it can', async () => {
    keptDrafts.set('offline:k@7', {
      id: 'offline:k@7',
      kind: 'live-offline-edit',
      seq: 3,
      at: 1,
      data: {
        key: 'k',
        operations: [rename],
        label: 'Rename Home',
        base: [{ title: state.pages[home].title }],
        place: 'Home',
        text: 'Open Saturdays',
        phase: 'applying',
        seq: 3,
        cause: 'offline',
        revision: 7
      }
    });
    remoteApplyAnswer = { ok: true, revision: 8, results: [{}] };
    follow();
    await shown({ hostConnected: false });
    offs.push(...session.followRemote());
    await until(() => offline().length === 1);
    expect(offline()[0]).toMatchObject({ phase: 'waiting', text: 'Open Saturdays' });
    remoteSnapshot = live(7);
    session.applyRemoteState(admitted());
    await until(() => calls.remoteApply.length === 1);
    emit('remote:changed', { joinId: 'join-1', snapshot: live(8) });
    await until(() => offline().length === 0);
    expect(calls.remoteApply).toHaveLength(1);
    await flush();
    expect(keptDrafts.size).toBe(0);
  });

  it('says in the pill that changes wait while the connection is down, and nothing once it is back', () => {
    for (const down of [{ hostConnected: false }, { reconnecting: true }]) {
      const pill = view.remotePill(admitted(down), Date.now(), 2);
      expect(pill.text).toBe('Offline with unsent changes');
      expect(view.remotePill(admitted(down), Date.now(), 1).detail).toMatch(/One change not sent yet/);
      expect(pill.detail).toMatch(/2 changes not sent yet: sent once the connection is back\.$/);
      expect(pill.label).toMatch(/with changes not sent yet$/);
      expect(view.remotePill(admitted(down), Date.now(), 0).text).not.toMatch(/unsent/);
    }
    expect(view.remotePill(admitted(), Date.now(), 2).text).not.toMatch(/unsent/);
  });

  it('keeps an edit still waiting to copy when the session ends, and nothing for the join', async () => {
    await shown();
    follow();
    session.applyRemoteState(admitted({ hostConnected: false }));
    await typeTitle();
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'expired-session', message: 'The live session ran out of time.' } });
    expect(store.getState().unsentTexts.map((u: { text: string }) => u.text)).toEqual(['Open Saturdays']);
    // The main process lets the join's drafts go with it; the editor asks it to keep nothing more.
    expect(session.offlineUnsent(store.getState())).toBe(0);
  });
});

describe('text the guest typed when the session ends without them (#1462)', () => {
  const HOST_ENDED = { reason: 'ended', message: 'The host ended the live session.' } as const;
  const kept = () =>
    store.getState().unsentTexts.map((u: { label: string; text: string; project: string; why: string; uncertain?: boolean }) => ({
      label: u.label,
      text: u.text,
      project: u.project,
      why: u.why,
      ...(u.uncertain ? { uncertain: true } : {})
    }));

  it('keeps what a guest typed to copy when the host makes it a viewer, and its AI request for the join (#4324)', async () => {
    const events = await shown();
    offs.push(
      pending.registerUnsent(() => ({ key: 'field-1', label: 'Edit Eyebrow in Split hero on Home', text: 'Open Saturdays 9 till 1' }))
    );
    store.setState({ remoteAiDraft: { joinId: 'join-1', text: 'Make the heading bigger', pinned: null, mode: 'edit' } });
    session.applyRemoteState(admitted({ role: 'viewer' }));
    // The editor closes the host's project, and what was typed in it is kept to copy, with why.
    expect(events.closed()).toBe(1);
    expect(kept()).toEqual([
      {
        label: 'Edit Eyebrow in Split hero on Home',
        text: 'Open Saturdays 9 till 1',
        project: 'Acme',
        why: 'The host made you a viewer, so this wasn’t sent.'
      }
    ]);
    // The request to the host's AI stays the guest's, for the join, as it did before (#1841).
    expect(store.getState().remoteAiDraft?.text).toBe('Make the heading bigger');
    // An edit made now is refused plainly, without asking the host.
    expect(
      await store.api.project.apply({ operations: [{ type: 'page.update', pageId: home, title: 'Again' }] }, { opening: 'remote:join-1' })
    ).toMatchObject({ ok: false, error: { code: 'CANCELLED', message: expect.stringMatching(/as a viewer/) } });
    expect(calls.remoteApply).toEqual([]);
    // The session ending with no editor of the host's project open still keeps the AI request to copy.
    store.setState({ snapshot: null, unsentTexts: [] });
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([{ label: 'AI request', text: 'Make the heading bigger', project: 'Acme', why: HOST_ENDED.message }]);
  });

  it('keeps a held edit, a field being typed in and a Copy text offer to copy, with why, in place of the notice', async () => {
    await shown();
    const off = pending.registerUnsent(() => ({
      key: 'field-1',
      label: 'Edit Eyebrow in Split hero on Home',
      text: 'Open Saturdays 9 till 1'
    }));
    offs.push(off);
    store.setState({
      heldEdits: [
        {
          id: 1,
          key: 'k',
          workspace: 'remote:join-1',
          operations: [],
          label: 'Edit Heading in Split hero on Home',
          base: [],
          place: 'Home',
          text: 'Bring your radios',
          phase: 'changed',
          seq: 1
        }
      ]
    });
    store.toast(
      'What you were typing was not saved, because the field went away.',
      'error',
      store.copyTextAction('A line about valves', 'Edit Text')
    );
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([
      { label: 'Edit Heading in Split hero on Home', text: 'Bring your radios', project: 'Acme', why: HOST_ENDED.message },
      { label: 'Edit Eyebrow in Split hero on Home', text: 'Open Saturdays 9 till 1', project: 'Acme', why: HOST_ENDED.message },
      { label: 'Edit Text', text: 'A line about valves', project: 'Acme', why: HOST_ENDED.message }
    ]);
    // The cards say why it ended, so the ending's notice is not said as well.
    expect(store.getState().toasts.map((t: { text: string }) => t.text)).not.toContain(HOST_ENDED.message);
    // They stay through whatever opens next, until each is discarded.
    store.setState({ snapshot: { workspaceKey: '/sites/other#1', state } as unknown as ProjectSnapshot });
    expect(store.getState().unsentTexts).toHaveLength(3);
    store.discardUnsent(store.getState().unsentTexts[0].id);
    expect(kept().map((k: { text: string }) => k.text)).toEqual(['Open Saturdays 9 till 1', 'A line about valves']);
  });

  it('counts the same words for the same field once, and keeps another version of that field', async () => {
    await shown();
    offs.push(pending.registerUnsent(() => ({ key: 'field-1', label: 'Edit Heading in Split hero on Home', text: 'Same words' })));
    offs.push(pending.registerUnsent(() => ({ key: 'field-1', label: 'Edit Heading', text: 'Same words' })));
    offs.push(pending.registerUnsent(() => ({ key: 'field-2', label: 'Edit Heading in Split hero on Home', text: 'Same words' })));
    offs.push(pending.registerUnsent(() => ({ key: 'field-1', label: 'Edit Heading in Split hero on Home', text: 'Newer words' })));
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept().map((k: { text: string }) => k.text)).toEqual(['Same words', 'Same words', 'Newer words']);
  });

  describe('a refused edit saved later (#5819)', () => {
    const heading = 'Rooms with a view of the mountain';
    const rename = (title: string) => ({ type: 'page.update', pageId: home, title });
    const HELD = 'The host was editing this element when your change came, so it was not made. Select it and take it over to change it.';
    const refuse = () => (remoteApplyAnswer = { ok: false, error: { code: 'CANCELLED', message: HELD, recoverable: true } });
    const type = (op: Record<string, unknown>, label: string, text: string) =>
      store.commitDraft(store.getState().snapshot, () => store.commitOps([op], label), text);
    const save = async (op: Record<string, unknown>, label: string, text: string, revision: number) => {
      remoteApplyAnswer = { ok: true, revision, results: [{}] };
      const saving = type(op, label, text);
      await flush();
      emit('remote:changed', { joinId: 'join-1', snapshot: live(revision) });
      expect(await saving).toMatchObject({ ok: true });
    };
    const offers = () =>
      store
        .getState()
        .toasts.filter((t: { action?: { copies?: unknown } }) => t.action?.copies)
        .map((t: { text: string; action: { copies: { label: string; text: string } } }) => ({ text: t.text, copies: t.action.copies }));

    it('retires its Copy text once the same words are saved to that field, and nothing else does', async () => {
      await shown();
      offs.push(...session.followRemote());
      // The host took the element over before the guest's edit came.
      refuse();
      await type(rename(heading), 'Rename Home', heading);
      // The notice names the edit and says it is about that attempt; Copy text keeps every word.
      expect(offers()).toEqual([{ text: `“Rename Home” was not saved. ${HELD}`, copies: expect.objectContaining({ text: heading }) }]);
      // The same edit refused in another opening is that opening's to keep.
      store.toast(
        'Elsewhere',
        'error',
        store.copyTextAction(heading, 'Rename Home', { operations: [rename(heading)], opening: '/sites/other#1' })
      );
      // A change elsewhere, other words saved to the same field, and the same words to another field leave it: it may
      // still be the only copy.
      await save({ type: 'site.update', name: heading }, 'Rename site', heading, 8);
      await save(rename('Rooms with a view'), 'Rename Home', 'Rooms with a view', 9);
      await save(rename(`${heading} `), 'Rename Home', `${heading} `, 10);
      expect(offers()).toHaveLength(2);
      // Taken over, the same words saved to that field: the host has them, so nothing is left to copy or say.
      await save(rename(heading), 'Rename Home', heading, 11);
      expect(offers()).toEqual([{ text: 'Elsewhere', copies: expect.objectContaining({ opening: '/sites/other#1' }) }]);
      store.setState({ toasts: [] });
      // The session ending offers only what the host never had.
      offs.push(pending.registerUnsent(() => ({ key: 'field-1', label: 'Rename Home', text: 'Rooms with a view of the lake' })));
      session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
      expect(kept().map((k: { text: string }) => k.text)).toEqual(['Rooms with a view of the lake']);
    });

    it('keeps the words of one value of a field when another value of it is saved with the same words', async () => {
      await shown();
      offs.push(...session.followRemote());
      const node = Object.keys(state.pages[home].nodes)[0];
      const attributes = (value: Record<string, string>) => ({
        type: 'node.setContent',
        owner: { kind: 'page', id: home },
        nodeId: node,
        field: 'dataAttributes',
        value
      });
      refuse();
      await type(attributes({ 'data-campaign': 'spring-sale' }), 'Edit data-campaign', 'spring-sale');
      // One field holds both attributes: the other one saved with the same words is another edit.
      await save(attributes({ 'data-tracking': 'spring-sale' }), 'Edit data-tracking', 'spring-sale', 8);
      expect(offers()).toEqual([expect.objectContaining({ copies: expect.objectContaining({ text: 'spring-sale' }) })]);
      await save(attributes({ 'data-campaign': 'spring-sale' }), 'Edit data-campaign', 'spring-sale', 9);
      expect(offers()).toEqual([]);
    });

    it('keeps the words of a refusal that came after the same edit was saved', async () => {
      await shown();
      offs.push(...session.followRemote());
      // Chosen (not typed), the host makes it; its project has not reached the guest yet.
      remoteApplyAnswer = { ok: true, revision: 8, results: [{}] };
      const chosen = store.commitOps([rename(heading)], 'Rename Home');
      await flush();
      // Meanwhile the host took the element over and changed it, and the same words typed again are refused.
      refuse();
      await type(rename(heading), 'Rename Home', heading);
      expect(offers()).toHaveLength(1);
      // The earlier save finishing says nothing about the later attempt: the host may hold something else there now.
      emit('remote:changed', { joinId: 'join-1', snapshot: live(8) });
      expect(await chosen).toMatchObject({ ok: true });
      expect(offers()).toHaveLength(1);
    });

    it('keeps nothing of it when the session ends after the host saved it, before its project arrived', async () => {
      await shown();
      offs.push(...session.followRemote());
      refuse();
      await type(rename(heading), 'Rename Home', heading);
      expect(offers()).toHaveLength(1);
      remoteApplyAnswer = { ok: true, revision: 8, results: [{}] };
      const saving = type(rename(heading), 'Rename Home', heading);
      await flush();
      // The host has it; the session ends before the project that has it reaches the guest.
      session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
      expect(await saving).toBeNull();
      expect(kept()).toEqual([]);
      // Only the ending is said: never that the host may not have had the change it saved, nor its words to copy.
      expect(store.getState().toasts.map((t: { text: string }) => t.text)).toEqual([HOST_ENDED.message]);
    });
  });

  it('keeps an edit on its way once when the guest is made a viewer, and never acts on its late answer (#4324)', async () => {
    const events = await shown();
    offs.push(...session.followRemote());
    let answer: (r: unknown) => void = () => undefined;
    remoteApplyAnswer = new Promise((r) => (answer = r));
    const applying = pending.sendTyped('Repairs while you wait', () =>
      store.api.project.apply(
        { operations: [{ type: 'page.update', pageId: home, title: 'Repairs while you wait' }] },
        { opening: 'remote:join-1', label: 'Rename Home' }
      )
    );
    await flush();
    const why = 'The host made you a viewer, so this wasn’t sent.';
    emit('remote:state', admitted({ role: 'viewer' }));
    expect(kept()).toEqual([{ label: 'Rename Home', text: 'Repairs while you wait', project: 'Acme', why, uncertain: true }]);
    // Made an editor and a viewer again before the host answers: the edit is kept once, not again.
    const reopen = async (revision: number) => {
      remoteSnapshot = live(revision);
      emit('remote:state', admitted({ role: 'collaborator' }));
      await flush();
      store.setState({ snapshot: events.changed.at(-1) });
    };
    await reopen(9);
    emit('remote:state', admitted({ role: 'viewer' }));
    expect(kept()).toHaveLength(1);
    // An editor once more, with the project open again, when the answer comes: it is of a time gone, so it says it was
    // said already, and nothing of it reaches the editor or asks the host for the project again.
    await reopen(10);
    const changes = events.changed.length;
    const asked = calls.snapshots.length;
    answer({ ...APPLIED, revision: 12 });
    expect(await applying).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED', message: expect.stringMatching(/made you a viewer/), details: store.SAID_ELSEWHERE }
    });
    await flush();
    expect(events.changed).toHaveLength(changes);
    expect(calls.snapshots).toHaveLength(asked);
  });

  it('asks nothing more for an edit the host made once the guest is made a viewer while it waits for it (#4324)', async () => {
    const events = await shown();
    offs.push(...session.followRemote());
    // Made at a revision the editor does not hold yet: the edit waits for it to come.
    remoteApplyAnswer = { ...APPLIED, revision: 12 };
    const applying = store.api.project.apply(
      { operations: [{ type: 'page.update', pageId: home, noindex: true }] },
      { opening: 'remote:join-1', label: 'Hide Home from search' }
    );
    await flush();
    const asked = calls.snapshots.length;
    emit('remote:state', admitted({ role: 'viewer' }));
    expect(await applying).toMatchObject({ ok: false, error: { code: 'CANCELLED', message: expect.stringMatching(/made you a viewer/) } });
    await flush();
    expect(calls.snapshots).toHaveLength(asked);
    void events;
  });

  it('goes on showing the host’s preview to a viewer made an editor until the project comes (#4324)', async () => {
    const events = listen();
    // A viewer is answered nothing, as the main process answers it (it never asks the host).
    remoteSnapshot = null;
    session.applyRemoteState(admitted({ role: 'viewer' }));
    await flush();
    expect(events.changed).toEqual([]);
    expect(session.showsRemotePreview(store.getState())).toBe(true);
    // Made a collaborator, the project is asked for again, and takes its time.
    let send: (live: LiveProjectSnapshot) => void = () => undefined;
    remoteSnapshot = new Promise<LiveProjectSnapshot>((r) => (send = r)) as never;
    session.applyRemoteState(admitted({ role: 'collaborator' }));
    await flush();
    expect(calls.snapshots).toEqual(['join-1', 'join-1']);
    expect(session.showsRemotePreview(store.getState())).toBe(true);
    send(live(7));
    await flush();
    store.setState({ snapshot: events.changed.at(-1) });
    expect(session.showsRemotePreview(store.getState())).toBe(false);
    expect(session.isRemoteShell(store.getState())).toBe(true);
  });

  it('says an edit on its way may have reached the host, and says it only once', async () => {
    await shown();
    let answer: (r: unknown) => void = () => undefined;
    remoteApplyAnswer = new Promise((r) => (answer = r));
    // Handed over as typed text, as a typed commit is (store's sendEdit); a toggle or a drag carries none.
    const applying = pending.sendTyped('Repairs while you wait', () =>
      store.api.project.apply(
        { operations: [{ type: 'page.update', pageId: home, title: 'Repairs while you wait' }] },
        { opening: 'remote:join-1', label: 'Rename Home' }
      )
    );
    const toggled = store.api.project.apply(
      { operations: [{ type: 'page.update', pageId: home, noindex: true }] },
      { opening: 'remote:join-1', label: 'Hide Home from search' }
    );
    await flush();
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'expired-guest', message: 'Your access to the live session has ended.' } });
    expect(kept()).toEqual([
      {
        label: 'Rename Home',
        text: 'Repairs while you wait',
        project: 'Acme',
        why: 'Your access to the live session has ended.',
        uncertain: true
      }
    ]);
    answer({ ok: false, error: { code: 'CANCELLED', message: 'The live session ended.', recoverable: false } });
    void toggled;
    // Its late answer carries that it has been said already, so no notice repeats the card.
    expect(await applying).toMatchObject({ ok: false, error: { code: 'CANCELLED', details: store.SAID_ELSEWHERE } });
  });

  it('keeps a request to the host’s AI written before the guest was made a viewer, and starts the next join empty (#1841)', async () => {
    await shown();
    store.setState({ remoteAiDraft: { joinId: 'join-1', text: 'Make the heading bigger', pinned: null, mode: 'edit' } });
    // Made a viewer, the AI panel is gone, but the words are still the guest's.
    session.applyRemoteState(admitted({ role: 'viewer' }));
    expect(store.getState().remoteAiDraft?.text).toBe('Make the heading bigger');
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([{ label: 'AI request', text: 'Make the heading bigger', project: 'Acme', why: HOST_ENDED.message }]);
    expect(store.getState().remoteAiDraft).toBeNull();
    // Another join's words never reach the next one.
    store.setState({ remoteAiDraft: { joinId: 'join-0', text: 'Another join’s words', pinned: null, mode: 'edit' } });
    await shown();
    expect(store.getState().remoteAiDraft).toBeNull();
  });

  it('says a request to the host’s AI on its way may have reached the host, and keeps words written since apart (#1841)', async () => {
    await shown();
    store.setState({
      remoteAiDraft: { joinId: 'join-1', text: 'Also make it red', pinned: null, mode: 'edit', sending: 'Make the heading bigger' }
    });
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([
      { label: 'AI request', text: 'Make the heading bigger', project: 'Acme', why: HOST_ENDED.message, uncertain: true },
      { label: 'AI request', text: 'Also make it red', project: 'Acme', why: HOST_ENDED.message }
    ]);
    // The words being sent, still in the box, count once.
    store.setState({ unsentTexts: [] });
    await shown();
    store.setState({
      remoteAiDraft: { joinId: 'join-1', text: 'Make the heading bigger', pinned: null, mode: 'edit', sending: 'Make the heading bigger' }
    });
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([
      { label: 'AI request', text: 'Make the heading bigger', project: 'Acme', why: HOST_ENDED.message, uncertain: true }
    ]);
  });

  it('keeps nothing when the guest chose to leave, and only the notice when nothing was typed', async () => {
    await shown();
    offs.push(pending.registerUnsent(() => ({ key: 'field-1', label: 'Edit Heading', text: 'Typed then left' })));
    session.applyRemoteState({ phase: 'idle', ended: { reason: 'left', message: 'You left the live session.' } });
    expect(kept()).toEqual([]);
    offs.splice(0).forEach((f) => f());
    await shown();
    session.applyRemoteState({ phase: 'idle', ended: HOST_ENDED });
    expect(kept()).toEqual([]);
    expect(store.getState().toasts.map((t: { text: string }) => t.text)).toEqual([HOST_ENDED.message]);
  });
});

describe('presence', () => {
  const headline = () => {
    const id = state.pages[home].rootIds[0];
    return { owner: { kind: 'page' as const, id: home }, instancePath: [], nodeId: id };
  };

  it('tells the others where a collaborator is and what it selected, and nothing once a viewer', async () => {
    await shown();
    offs.push(session.syncRemotePresence());
    store.setState({ selection: headline(), viewport: 1024 });
    await new Promise((r) => setTimeout(r, session.REMOTE_PRESENCE_DELAY_MS + 30));
    expect(calls.presence).toEqual([
      { joinId: 'join-1', presence: { pageId: home, viewportWidth: 1024, selection: headline(), previewPath: '/' } }
    ]);
    store.setState({ remote: admitted({ role: 'viewer' }) });
    store.setState({ selection: null });
    await new Promise((r) => setTimeout(r, session.REMOTE_PRESENCE_DELAY_MS + 30));
    expect(calls.presence).toHaveLength(1);
  });

  it('shares a selection only on the page shown, or its header and footer', () => {
    const ref = headline();
    const hostAt = liveHost.hostPresenceOf({
      ...store.getState(),
      snapshot: { state } as ProjectSnapshot,
      pageId: home,
      selection: ref,
      definitionMode: null,
      templateMode: null,
      leftTab: 'pages',
      postView: 'write',
      mode: 'edit',
      post: null,
      postPreviewAt: null,
      viewport: 1280
    });
    expect(hostAt.selection).toEqual(ref);
    const elsewhere = liveHost.hostPresenceOf({
      ...store.getState(),
      snapshot: { state } as ProjectSnapshot,
      pageId: home,
      selection: { ...ref, owner: { kind: 'page', id: 'another-page' } },
      definitionMode: null,
      templateMode: null,
      leftTab: 'pages',
      postView: 'write',
      mode: 'edit',
      post: null,
      postPreviewAt: null,
      viewport: 1280
    });
    expect(elsewhere.selection).toBeNull();
  });

  it('says who is where, the host first, never this guest or anyone no longer a collaborator', () => {
    const at = { pageId: home, viewportWidth: 1280, selection: headline(), previewPath: '/' };
    const remote = admitted({
      participants: [
        { guestId: 'g-1', displayName: 'Sarah', role: 'collaborator', colorSlot: 1, connected: true },
        { guestId: 'g-2', displayName: 'Tom', role: 'collaborator', colorSlot: 2, connected: true },
        { guestId: 'g-3', displayName: 'Ann', role: 'viewer', colorSlot: 3, connected: true }
      ]
    });
    const lines = view.presenceLines(state, remote, {
      joinId: 'join-1',
      host: { ...at, selection: null },
      guests: { 'g-1': at, 'g-2': at, 'g-3': at },
      activity: {}
    });
    expect(lines.map((l: { who: string; pageId: string | null }) => [l.who, l.pageId])).toEqual([
      ['Host', home],
      ['Tom', home]
    ]);
    expect(lines[0].where).toBe(state.pages[home].title);
    expect(lines[1].where).toMatch(new RegExp(` on ${state.pages[home].title}$`));
    expect(view.presenceLines(state, remote, { joinId: 'join-0', host: at, guests: {}, activity: {} })).toEqual([]);
  });

  it('lists everyone else the count counts: the host while connected, collaborators where they are or not yet known, then viewers', () => {
    const at = { pageId: home, viewportWidth: 1280, selection: null, previewPath: '/' };
    const participants = [
      { guestId: 'g-1', displayName: 'Sarah', role: 'collaborator' as const, colorSlot: 4, connected: true },
      { guestId: 'g-2', displayName: 'Tom', role: 'collaborator' as const, colorSlot: 5, connected: true },
      { guestId: 'g-4', displayName: 'Lee', role: 'collaborator' as const, colorSlot: 6, connected: true },
      { guestId: 'g-3', displayName: 'Ann', role: 'viewer' as const, colorSlot: 7, connected: true },
      { guestId: 'g-5', displayName: 'Cy', role: 'copy-editor' as const, colorSlot: 8, connected: true }
    ];
    const roster = view.remoteRoster(state, admitted({ participants }), {
      joinId: 'join-1',
      host: at,
      guests: { 'g-2': at },
      activity: {}
    });
    expect(
      roster.map((l: { who: string; where: string; pageId: string | null; watching: boolean }) => [l.who, l.where, l.pageId, l.watching])
    ).toEqual([
      ['Host', state.pages[home].title, home, false],
      ['Tom', state.pages[home].title, home, false],
      ['Lee', 'Location not known yet', null, false],
      ['Ann', 'Watching', null, true],
      // A copy editor shares no presence, but is no mere watcher (#1318).
      ['Cy', 'Editing copy', null, true]
    ]);
    // A host that is away is not counted as here; presence from another join says nothing about where anyone is.
    expect(
      view
        .remoteRoster(state, admitted({ participants, hostConnected: false }), { joinId: 'join-0', host: at, guests: {}, activity: {} })
        .map((l: { who: string; where: string }) => [l.who, l.where])
    ).toEqual([
      ['Tom', 'Location not known yet'],
      ['Lee', 'Location not known yet'],
      ['Ann', 'Watching'],
      ['Cy', 'Editing copy']
    ]);
  });

  it('shows the role and the time left on the pill, and when the host or the connection is away', () => {
    const now = 1_000_000;
    const remote = admitted({ sessionExpiresAt: now + 90 * 60_000, guestExpiresAt: now + 30 * 60_000 });
    expect(view.remoteLeftMs(remote, now)).toBe(30 * 60_000);
    expect(view.remotePill(remote, now)).toMatchObject({
      kind: 'live',
      text: 'Collaborator, 30m left',
      label: 'Connected to Acme as Collaborator, 30 minutes left'
    });
    expect(view.remotePill(admitted({ role: 'viewer', sessionExpiresAt: now + 60_000 }), now).text).toBe('Viewer, 1m left');
    expect(view.remotePill(admitted({ hostConnected: false }), now).kind).toBe('away');
    expect(view.remotePill(admitted({ reconnecting: true }), now).kind).toBe('reconnecting');
  });
});

describe('the host’s AI (#769)', () => {
  const ai = (joinId: string, extra: Record<string, unknown> = {}) => ({
    joinId,
    access: { allowed: true, turnsLeft: 2 },
    turns: [],
    activeRunId: null,
    ...extra
  });

  it('gives a collaborator the AI column, and a viewer or copy editor never', () => {
    // The AI is a column of its own (#2895), apart from the right panel's views.
    expect(session.remoteAiOffered('collaborator')).toBe(true);
    expect(session.remoteAiOffered('viewer')).toBe(false);
    expect(session.remoteAiOffered('copy-editor')).toBe(false);
    expect(session.remoteAiOffered(undefined)).toBe(false);
    expect([...session.remoteRightTabs('collaborator')].sort()).toEqual(['inspect', 'styles']);
    expect([...session.remoteRightTabs('viewer')].sort()).toEqual(['inspect', 'styles']);
    expect(session.remoteRightTabs(undefined).has('chat')).toBe(false);
    // A copy editor (#1318) has the Inspector alone, and the pages and their layers with nothing to insert, and both
    // editing roles the Content and SEO views (#2187). A viewer and a collaborator have Site settings, whose Site
    // details they had in Site styles (#2894); a copy editor never had it.
    expect([...session.remoteRightTabs('copy-editor')]).toEqual(['inspect']);
    expect([...session.remoteLeftTabs('copy-editor')].sort()).toEqual(['layers', 'pages', 'posts', 'seo']);
    // A viewer and a collaborator browse Components read-only (#3472); a copy editor, like Content mode, has no design view.
    expect([...session.remoteLeftTabs('collaborator')].sort()).toEqual(['components', 'insert', 'layers', 'pages', 'posts', 'seo', 'site']);
    expect([...session.remoteLeftTabs('viewer')].sort()).toEqual(['components', 'insert', 'layers', 'pages', 'site']);
  });

  it('keeps Components open for a guest made a viewer or a collaborator, and takes it from one made a copy editor (#3472)', () => {
    const at = { leftTab: 'components', workspace: null };
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => session.guestViewRefused(at, r))).toEqual([false, false, true]);
  });

  it('lets a guest open the Command Menu and Project health, and still none of the host’s own dialogs (#1853)', () => {
    for (const kind of ['cmdk', 'health', 'settings', 'help', 'find', 'webflow-paste'])
      expect(session.REMOTE_MODALS.has(kind), kind).toBe(true);
    for (const kind of [
      'export',
      'history',
      'code-workspace',
      'new-component',
      'import-review',
      'source',
      'page-source',
      'edit-definition',
      'rename-component',
      // The column grid's settings are the guest's own, in a toolbar popover rather than a dialog (#4895).
      'column-grid'
    ])
      expect(session.REMOTE_MODALS.has(kind), kind).toBe(false);
  });

  it('offers the selection’s actions to a collaborator who may write, and the Inspector to every guest (#4196)', () => {
    for (const id of ['sel:duplicate', 'sel:delete', 'sel:moveUp', 'sel:moveDown', 'sel:wrap', 'sel:ungroup']) {
      expect(session.guestCommand(id, 'collaborator', true), id).toBe(true);
      expect(session.guestCommand(id, 'collaborator', false), id).toBe(false);
      expect(session.guestCommand(id, 'viewer', false), id).toBe(false);
      expect(session.guestCommand(id, 'copy-editor', true), id).toBe(false);
    }
    for (const role of ['collaborator', 'copy-editor', 'viewer']) expect(session.guestCommand('inspector', role, false), role).toBe(true);
  });

  it('offers each guest only the Command Menu’s commands its role reaches (#1853)', () => {
    const offered = (role: string, writable: boolean, ids: string[]) => ids.filter((id) => session.guestCommand(id, role, writable));
    const ALL = [
      'page:p_home',
      'find',
      'studio-help',
      'preview',
      'edit',
      'desktop',
      'tablet',
      'phone',
      'zoom-in',
      'zoom-out',
      'zoom-fit',
      'zoom-100',
      'column-grid',
      'column-grid-settings',
      'column-grid-snap',
      'compare-sizes',
      'outline',
      'sidebar',
      'dock',
      'settings',
      'health',
      'close',
      'styles',
      'redirects',
      'ai',
      'newpage',
      'ins:e:heading',
      'panel:pages',
      'panel:layers',
      'panel:insert',
      'panel:components',
      'panel:posts',
      'panel:assets',
      'panel:seo',
      'undo',
      'redo',
      'copy',
      'paste',
      'export',
      'history',
      'change-history',
      'save-version',
      'brief',
      'newcomponent',
      'studio:c1',
      'newproject',
      'browsethemes',
      'openproject',
      'getstarted',
      'code-workspace',
      'client-review',
      'share'
    ];
    const EVERY_GUEST = [
      'page:p_home',
      'find',
      'studio-help',
      'preview',
      'edit',
      'desktop',
      'tablet',
      'phone',
      'zoom-in',
      'zoom-out',
      'zoom-fit',
      'zoom-100',
      'column-grid',
      'column-grid-settings',
      'column-grid-snap',
      'compare-sizes',
      'outline',
      'sidebar',
      'dock',
      'settings',
      'health',
      'close'
    ];
    expect(offered('collaborator', true, ALL)).toEqual([
      ...EVERY_GUEST,
      'styles',
      'redirects',
      'ai',
      'newpage',
      'ins:e:heading',
      'panel:pages',
      'panel:layers',
      'panel:insert',
      'panel:components',
      'panel:posts',
      'panel:seo',
      'undo',
      'redo'
    ]);
    // Site styles' site sections go where Site styles goes (#1858).
    expect(offered('collaborator', true, ['site-languages', 'site-code', 'settings-ai'])).toEqual([
      'site-languages',
      'site-code',
      'settings-ai'
    ]);
    // Paused, a collaborator adds and inserts nothing, but keeps its views, and its own Undo and Redo (#4648), which are
    // offered only while there is a step to take.
    expect(offered('collaborator', false, ALL)).toEqual([
      ...EVERY_GUEST,
      'styles',
      'redirects',
      'ai',
      'panel:pages',
      'panel:layers',
      'panel:insert',
      'panel:components',
      'panel:posts',
      'panel:seo',
      'undo',
      'redo'
    ]);
    expect(offered('viewer', false, ALL)).toEqual([
      ...EVERY_GUEST,
      'styles',
      'redirects',
      'panel:pages',
      'panel:layers',
      'panel:insert',
      'panel:components'
    ]);
    expect(offered('copy-editor', false, ALL)).toEqual([
      ...EVERY_GUEST,
      'panel:pages',
      'panel:layers',
      'panel:posts',
      'panel:seo',
      'undo',
      'redo'
    ]);
  });

  it('offers Edit header menu… only to a guest who can edit it now (#2719)', () => {
    expect(session.guestCommand('header-menu', 'collaborator', true)).toBe(true);
    expect(session.guestCommand('header-menu', 'collaborator', false)).toBe(false);
    expect(session.guestCommand('header-menu', 'viewer', false)).toBe(false);
    expect(session.guestCommand('header-menu', 'copy-editor', false)).toBe(false);
  });

  it('refuses a guest the File menu’s version commands, which would open the host’s versions (#4217)', () => {
    for (const cmd of ['version-history', 'save-version']) expect(session.LOCAL_PROJECT_COMMANDS.has(cmd), cmd).toBe(true);
  });

  it('refuses a guest File → Browse Themes, which starts a project of this computer’s (#5145)', () => {
    expect(session.LOCAL_PROJECT_COMMANDS.has('browse-themes')).toBe(true);
  });

  it('takes a guest from Project health only where its role reaches (#1853)', () => {
    const footer = { kind: 'shell', id: 'footer' };
    const page = { kind: 'page', id: home };
    const reaches = (dest: unknown, role = 'collaborator', st = state) => session.guestReaches(dest, role, st);
    // Site styles: a collaborator and a viewer have it; a copy editor does not.
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'site', field: 'description' }, r))).toEqual([
      true,
      true,
      false
    ]);
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'colors', scheme: 'light' }, r))).toEqual([
      true,
      true,
      false
    ]);
    // A page's Search & sharing settings are in the Inspector, a copy editor's with its search title and description
    // alone (#2187).
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'pageSeo', pageId: home, field: 'title' }, r))).toEqual([
      true,
      true,
      true
    ]);
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'pageSeo', pageId: home, field: 'noindex' }, r))).toEqual([
      true,
      true,
      false
    ]);
    expect(reaches({ kind: 'pageSeo', pageId: 'p_gone', field: 'title' })).toBe(false);
    // An entry's words and search text are in the writer, for a role with the Content view (#2187), in a collection
    // kept in the project; its canonical address and type are the host's. Components' and collections' layouts are too.
    const blog = (settings: Record<string, unknown> = {}) =>
      ({
        ...state,
        collections: { blog: { settings: { id: 'blog', name: 'Blog', ...settings }, entries: { e1: { id: 'e1', title: 'Hello' } } } }
      }) as unknown as typeof state;
    expect(
      ['collaborator', 'viewer', 'copy-editor'].map((r) =>
        reaches({ kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' }, r, blog())
      )
    ).toEqual([true, false, true]);
    expect(reaches({ kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'canonical' }, 'collaborator', blog())).toBe(false);
    expect(
      reaches({ kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' }, 'collaborator', blog({ sourceId: 'src_1' }))
    ).toBe(false);
    expect(reaches({ kind: 'entry', collectionId: 'blog', entryId: 'e1', field: 'title' })).toBe(false);
    expect(reaches({ kind: 'element', owner: { kind: 'component', id: 'c1' }, nodeId: 'n1' })).toBe(false);
    expect(reaches({ kind: 'element', owner: { kind: 'template', id: 'blog' }, nodeId: 'n1' })).toBe(false);
    // An element on a page, or in a shared part a page shows, for every role; a field or form setting there is shown
    // to a copy editor on the page instead.
    expect(['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'element', owner: footer, nodeId: 'n1' }, r))).toEqual([
      true,
      true,
      true
    ]);
    expect(
      ['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'prop', owner: page, nodeId: 'n1', prop: 'text' }, r))
    ).toEqual([true, true, false]);
    expect(
      ['collaborator', 'viewer', 'copy-editor'].map((r) => reaches({ kind: 'form', owner: page, nodeId: 'n1', setting: 'connection' }, r))
    ).toEqual([true, true, false]);
    // A footer no page shows only a collection's layout could show: never offered.
    const noFooter = structuredClone(state);
    for (const p of Object.values(noFooter.pages) as Array<{ showFooter?: boolean }>) p.showFooter = false;
    expect(session.guestReachesOwner(noFooter, footer)).toBe(false);
    expect(session.guestReachesOwner(noFooter, footer, 'n1')).toBe(false);
    expect(reaches({ kind: 'element', owner: footer, nodeId: 'n1' }, 'collaborator', noFooter)).toBe(false);
    expect(session.guestReachesOwner(state, footer)).toBe(true);
    expect(session.guestReachesOwner(state, page)).toBe(true);
    expect(session.guestReachesOwner(state, { kind: 'page', id: 'p_gone' })).toBe(false);
  });

  it('knows the guest’s role only while the editor shows the host’s project', () => {
    expect(session.shellRole({ remote: admitted({ role: 'viewer' }), snapshot: { workspaceKey: 'remote:join-1' } })).toBe('viewer');
    expect(session.shellRole({ remote: admitted({ role: 'viewer' }), snapshot: { workspaceKey: 'w1' } })).toBeNull();
    expect(session.shellRole({ remote: { phase: 'idle', ended: null }, snapshot: { workspaceKey: 'remote:join-1' } })).toBeNull();
    // Another join's project, still shown as the next join is admitted, is not this join's.
    expect(session.shellRole({ remote: admitted({ role: 'viewer' }), snapshot: { workspaceKey: 'remote:join-2' } })).toBeNull();
  });

  it('lets a guest insert only on a page, never on a collection’s layout (#1853)', () => {
    expect(session.guestInsertsOn({ kind: 'page', id: home })).toBe(true);
    for (const kind of ['template', 'archive', 'component']) expect(session.guestInsertsOn({ kind, id: 'x' }), kind).toBe(false);
    expect(session.guestInsertsOn(null)).toBe(false);
  });

  it('follows this join’s own AI requests, never another join’s, and lets them go when the join ends', async () => {
    await shown();
    offs.push(...session.followRemote());
    emit('remote:ai', ai('join-0'));
    expect(store.getState().remoteAi).toBeNull();
    emit(
      'remote:ai',
      ai('join-1', {
        activeRunId: 'run-1',
        turns: [
          {
            runId: 'run-1',
            request: 'Bigger',
            reply: '',
            status: 'awaiting-input',
            activities: [],
            question: { id: 'q1', text: 'Which?', choices: [] },
            result: null
          }
        ]
      })
    );
    expect(store.getState().remoteAi).toMatchObject({ joinId: 'join-1', activeRunId: 'run-1' });
    // The AI tab's mark follows this guest's own request on the host.
    expect(session.remoteRunStatus(store.getState())).toBe('awaiting-input');
    emit(
      'remote:ai',
      ai('join-1', {
        activeRunId: null,
        turns: [
          {
            runId: 'run-1',
            request: 'Bigger',
            reply: 'Done',
            status: 'completed',
            activities: [],
            question: null,
            result: { status: 'completed', summary: 'Done', changes: [] }
          }
        ]
      })
    );
    expect(session.remoteRunStatus(store.getState())).toBeNull();
    session.applyRemoteState({ phase: 'idle', ended: null });
    expect(store.getState().remoteAi).toBeNull();
  });

  it('says AI editing is off until the host allows it, then that requests run on the host’s AI, and shows a viewer nothing', async () => {
    const { RemoteChat } = await import(/* @vite-ignore */ PATHS.remoteChat);
    await shown();
    // Rendered on the server, a store hook reads the store's first state: this view reads the state as it is now.
    const view = { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe };
    const render = () => renderToStaticMarkup(createElement(store.StoreViewContext.Provider, { value: view }, createElement(RemoteChat)));
    expect(render()).toContain('AI editing is off');
    expect(render()).not.toContain('Your request to the host’s AI');
    store.setState({
      remoteAi: ai('join-1', {
        turns: [
          {
            runId: 'run-1',
            request: 'Make the heading bigger',
            reply: 'Made it bigger.',
            status: 'completed',
            activities: [],
            question: null,
            result: { status: 'completed', summary: 'Made it bigger.', changes: [{ label: 'Heading size' }] }
          }
        ]
      })
    });
    const html = render();
    expect(html).toContain('Runs on the host’s AI');
    expect(html).toContain('2 requests left');
    expect(html).toContain('Make the heading bigger');
    expect(html).toContain('Heading size');
    expect(html).toContain('aria-label="Your request to the host’s AI"');
    expect(html).toContain('using their AI provider and its quota');
    // With an element selected on the page, the request is about it by default.
    store.setState({ selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: Object.keys(state.pages[home].nodes)[0] } });
    expect(render()).toMatch(/aria-label="What the AI may change: (?!Whole site)[^"]+, Home"[^>]*><svg[^>]*lucide-mouse-pointer-click/);
    // Made a viewer: no AI view at all.
    session.applyRemoteState(admitted({ role: 'viewer' }));
    expect(render()).toBe('');
  });

  describe('Search & sharing in the Inspector (#1854)', () => {
    const about = Object.keys(state.pages).find((id) => id !== home)!;
    const toAbout = { mode: 'edit', scope: 'page', pageId: about, text: 'Improve the search title and meta description of the About page' };
    const reset = () =>
      store.setState({
        remoteAiDraft: null,
        leftTab: 'pages',
        rightTab: 'inspect',
        modal: null,
        conversation: null,
        runStatus: null,
        toasts: []
      });
    const toasts = () => store.getState().toasts.map((t: { text: string }) => t.text);
    const running = () =>
      ai('join-1', {
        activeRunId: 'run-1',
        turns: [{ runId: 'run-1', request: 'Bigger', reply: '', status: 'running', activities: [], question: null, result: null }]
      });
    afterEach(() => store.setState({ leftTab: 'pages', rightTab: 'inspect', remoteAiDraft: null }));

    it('offers neither Write with AI to a guest with no AI view, nor AI to a collaborator not allowed it, and the SEO view to the editing roles (#2187, #3109)', async () => {
      const { SeoInlineActions, SeoFieldAiAction } = await import(/* @vite-ignore */ PATHS.seoPreview);
      const view = { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe };
      const within = (el: ReturnType<typeof createElement>) =>
        renderToStaticMarkup(createElement(store.StoreViewContext.Provider, { value: view }, el));
      const render = () => within(createElement(SeoInlineActions, { subject: { kind: 'page', pageId: home } }));
      const field = (shown?: string) =>
        within(
          createElement(SeoFieldAiAction, {
            state,
            subject: { kind: 'page', pageId: home },
            field: 'description',
            shown,
            ai: { typed: {}, from: 'inline' }
          })
        );
      // A copy editor writes search text in the SEO view (#2187), with no AI. A viewer has no editor of the host's project
      // to offer either in: it is never sent the project (#4324).
      await shown({ role: 'copy-editor' });
      store.setState({ remoteAi: ai('join-1') });
      expect(session.aiHandoffOffered(store.getState())).toBe(false);
      expect(render()).toContain('Open in SEO view');
      expect(field()).toBe('');
      await shown();
      store.setState({ remoteAi: null });
      expect(render()).toContain('Open in SEO view');
      expect(field()).toBe('');
      store.setState({ remoteAi: ai('join-1', { access: { allowed: false, turnsLeft: null } }) });
      expect(field()).toBe('');
      // Another join's allowance is not this one's.
      store.setState({ remoteAi: ai('join-0') });
      expect(field()).toBe('');
      store.setState({ remoteAi: ai('join-1') });
      // Named for its field, and for what the field shows: its default, or the author's own text.
      expect(field()).toMatch(
        /<button type="button" class="link-btn seo-field-ai" aria-label="Write with AI: Description" aria-description="Opens the AI panel[^"]*"><svg[\s\S]*?<\/svg> Write with AI<\/button>/
      );
      expect(field('Our studio in Leeds')).toMatch(
        /aria-label="Improve with AI: Description"[^>]*><svg[\s\S]*?<\/svg> Improve with AI<\/button>/
      );
      // The SEO view's way in has no AI of its own any more.
      expect(render()).not.toMatch(/with AI/);
      // Its own request still running on the host, or none left, it waits, saying why.
      store.setState({ remoteAi: running() });
      expect(field()).toMatch(/<button(?=[^>]*aria-disabled="true")[^>]*aria-description="Your request to the host’s AI is still running/);
      store.setState({ remoteAi: ai('join-1', { access: { allowed: true, turnsLeft: 0 } }) });
      expect(field()).toMatch(/<button(?=[^>]*aria-disabled="true")[^>]*aria-description="You have used all the AI requests/);
    });

    it('opens the SEO view for a guest who writes search text (#2187)', async () => {
      const actions = await import(/* @vite-ignore */ PATHS.actions);
      // A viewer has no editor to open it in: it is never sent the host's project (#4324).
      let left = 0;
      for (const role of ['collaborator', 'copy-editor'] as const) {
        await shown({ role });
        reset();
        expect(actions.openSeoViewFrom({ kind: 'page', pageId: home }, { leave: () => void left++, refused: () => null }), role).toBe(true);
        expect(store.getState().leftTab).toBe('seo');
      }
      expect(left).toBe(2);
    });

    it('writes the request into a collaborator’s request to the host’s AI, never this computer’s conversation', async () => {
      const actions = await import(/* @vite-ignore */ PATHS.actions);
      await shown();
      reset();
      const { RemoteChat } = await import(/* @vite-ignore */ PATHS.remoteChat);
      const view = { getState: store.getState, getInitialState: store.getState, subscribe: store.useStore.subscribe };
      const nodeId = Object.keys(state.pages[about].nodes)[0];
      // From Preview, with a dialog open, the dock closed and an element of the About page selected when it was last shown.
      store.setState({
        remoteAi: ai('join-1'),
        mode: 'preview',
        modal: 'find',
        dockOpen: false,
        pagePlaces: { [about]: { owner: { kind: 'page', id: about }, instancePath: [], nodeId } }
      });
      expect(await actions.openSeoChat(toAbout)).toBe(true);
      expect(toasts()).toEqual([]);
      expect(store.getState()).toMatchObject({ aiOpen: true, mode: 'edit', modal: null, pageId: about, selection: null });
      // The guest's AI view shows it in its box, ready to send, about the About page.
      const html = renderToStaticMarkup(createElement(store.StoreViewContext.Provider, { value: view }, createElement(RemoteChat)));
      expect(html).toMatch(new RegExp(`<textarea[^>]*aria-label="Your request to the host’s AI"[^>]*>${toAbout.text}</textarea>`));
      expect(html).not.toContain('You’ve moved');
      expect(store.getState().remoteAiDraft).toEqual({
        joinId: 'join-1',
        text: toAbout.text,
        mode: 'edit',
        pinned: {
          scope: 'page',
          pageId: about,
          selection: null,
          label: null,
          pageTitle: state.pages[about].title,
          where: null,
          shell: false
        }
      });
      // A whole-site edit starts from the page shown; a question is about the page and changes nothing.
      store.setState({ remoteAiDraft: null, pageId: home });
      expect(await actions.openSeoChat({ mode: 'edit', scope: 'site', text: 'Fix the site' })).toBe(true);
      expect(store.getState().remoteAiDraft).toMatchObject({ mode: 'edit', text: 'Fix the site', pinned: { scope: 'site', pageId: home } });
      expect(store.getState().pageId).toBe(home);
      store.setState({ remoteAiDraft: null });
      expect(await actions.openSeoChat({ mode: 'ask', text: 'Suggest a title' })).toBe(true);
      expect(store.getState().remoteAiDraft).toMatchObject({
        mode: 'ask',
        text: 'Suggest a title',
        pinned: { scope: 'page', pageId: home }
      });
      // Blank words, or a draft of an earlier join, are nothing being written here.
      for (const draft of [
        { joinId: 'join-1', text: '  ', pinned: null, mode: 'edit' },
        { joinId: 'join-0', text: 'Old words', pinned: null, mode: 'edit' }
      ]) {
        store.setState({ remoteAiDraft: draft });
        expect(await actions.openSeoChat({ mode: 'ask', text: 'Suggest a title' })).toBe(true);
        expect(store.getState().remoteAiDraft).toMatchObject({ joinId: 'join-1', text: 'Suggest a title' });
      }
    });

    it('refuses, saying why, over a request being written or sent, while its own runs, with none left, or without the host allowing AI', async () => {
      const actions = await import(/* @vite-ignore */ PATHS.actions);
      await shown();
      reset();
      store.setState({ remoteAi: ai('join-1'), remoteAiDraft: { joinId: 'join-1', text: 'My own words', pinned: null, mode: 'edit' } });
      expect(await actions.openSeoChat(toAbout)).toBe(false);
      expect(store.getState().remoteAiDraft.text).toBe('My own words');
      expect(store.getState().pageId).toBe(home);
      expect(toasts().at(-1)).toMatch(/Send or clear the request/);
      const sending = { joinId: 'join-1', text: '', pinned: null, mode: 'edit', sending: 'Earlier' };
      store.setState({ remoteAiDraft: sending, toasts: [] });
      expect(await actions.openSeoChat(toAbout)).toBe(false);
      expect(store.getState().remoteAiDraft).toEqual(sending);
      expect(toasts()).toEqual(['Send or clear the request you are writing to the host’s AI first.']);
      const refused = async (patch: object, said: RegExp) => {
        store.setState({ remoteAiDraft: null, toasts: [], ...patch });
        expect(await actions.openSeoChat(toAbout)).toBe(false);
        expect(toasts()).toHaveLength(1);
        expect(toasts()[0]).toMatch(said);
        expect(store.getState()).toMatchObject({ remoteAiDraft: null, pageId: home, rightTab: 'inspect' });
      };
      await refused({ remoteAi: running() }, /still running/);
      await refused({ remoteAi: ai('join-1', { access: { allowed: true, turnsLeft: 0 } }) }, /used all the AI requests/);
      await refused({ remoteAi: ai('join-1', { access: { allowed: false, turnsLeft: null } }) }, /hasn’t allowed you to use AI/);
      // A page the host has removed meanwhile.
      store.setState({ remoteAi: ai('join-1'), remoteAiDraft: null, toasts: [] });
      expect(await actions.openSeoChat({ ...toAbout, pageId: 'p_gone' })).toBe(false);
      expect(toasts()).toEqual(['That page is no longer on the site.']);
      expect(store.getState()).toMatchObject({ remoteAiDraft: null, pageId: home, rightTab: 'inspect' });
      // Made a viewer, with the allowance it had as a collaborator still known.
      session.applyRemoteState(admitted({ role: 'viewer' }));
      await refused({ remoteAi: ai('join-1') }, /hasn’t allowed you to use AI/);
      expect(toasts()).not.toContain('The AI conversation is still loading. Try again in a moment.');
    });
  });

  it('never routes the host’s conversations or this computer’s AI runs to the host', async () => {
    await shown();
    for (const call of [
      () => store.api.ai.send('Hi', {}),
      () => store.api.ai.conversations(),
      () => store.api.ai.undoTurn('run-1'),
      () => store.api.ai.stop('run-1'),
      () => store.api.ai.answer('run-1', 'q1', 'Yes')
    ])
      await expect(call()).rejects.toBeInstanceOf(transports.HostOnlyError);
  });
});
