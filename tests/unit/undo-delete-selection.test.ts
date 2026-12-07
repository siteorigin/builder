import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, ProjectState } from '@shared/types';
import type { ApplyResult } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';

// An Undo that brings back what Delete took selects it again (#4199): the editor's actions and Undo run against a real
// project session through a stand-in for the preload bridge, with the project's update sent after each change as the
// main process sends `project:changed`.
let session: ProjectSession;
let opening = 'opening#1';
let openings = 0;
/** Every bridge call made, so a test can wait for what an action started (Undo and Redo fire and forget). */
const calls: Promise<unknown>[] = [];
const track = <T>(p: Promise<T>) => (calls.push(p), p);
/** When set, an Undo or Redo shows before its reply comes (the journal is announced first), and replies only once this resolves. */
let replyGate: Promise<void> | null = null;
/** The same for an edit (a delete): shown, and replied to only once this resolves. */
let applyGate: Promise<void> | null = null;
const step = (run: () => Promise<ApplyResult>) =>
  track(
    run().then(async (r) => {
      refresh();
      if (replyGate) await replyGate;
      return r;
    })
  );
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string; coalesceKey?: string } = {}) =>
      track(
        session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' }).then(async (r) => {
          refresh();
          if (applyGate) await applyGate;
          return r;
        })
      ),
    undo: (_confirmed?: unknown, expected?: { revision: number; entryId: string }) =>
      step(() => session.undo(undefined, undefined, expected)),
    redo: (expected?: { revision: number; entryId: string }) => step(() => session.redo(expected)),
    undoEntry: (entryId: string) => step(() => session.undoEntry(entryId)),
    resync: async () => refresh(null),
    snapshot: async () => current()
  },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge });

// The editor's store and actions are DOM code, outside this test project's types, so they are loaded by a path the
// type checker does not follow, with just the shapes this test uses.
interface LayerSet {
  owner: ElementRef['owner'];
  ids: string[];
  anchor: string;
}
interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
  action?: { label: string; run: () => void };
}
interface EditorState {
  toasts: Toast[];
  snapshot: ProjectSnapshot | null;
  modal: unknown;
  selection: ElementRef | null;
  layerSet: LayerSet | null;
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  mode: 'edit' | 'preview';
}
const load = (path: string) => import(/* @vite-ignore */ path);
const { deleteSelection, deleteLayers } = (await load('../../src/renderer/src/lib/actions')) as {
  deleteSelection: () => Promise<void>;
  deleteLayers: () => Promise<void>;
};
const { getState, setState, projectHistory, shownUpdate, useStore } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  projectHistory: (action: 'undo' | 'redo') => void;
  shownUpdate: (snap: ProjectSnapshot) => Partial<EditorState>;
  useStore: { subscribe: (listener: (s: EditorState) => void) => () => void };
};

const current = () =>
  ({
    state: session.state,
    revision: session.revision,
    history: session.historyInfo(),
    workspaceKey: opening,
    aiBusy: false
  }) as unknown as ProjectSnapshot;

/** What the main process sends after every change (`project:changed`), as the editor applies it (App.tsx). */
function refresh<T>(r?: T): T | undefined {
  setState(shownUpdate(current()));
  return r;
}

/** Let every bridge call started so far, and the editor's follow-up on it, finish. */
async function settle() {
  for (let i = 0; i < 20; i++) {
    await Promise.all(calls.splice(0));
    await new Promise((r) => setTimeout(r, 0));
  }
}

const dirs: string[] = [];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-undo-delete-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, createStarterState('business', 'Studio', false));
  opening = `opening#${++openings}`;
  replyGate = null;
  applyGate = null;
  setState({
    mode: 'edit',
    snapshot: null,
    toasts: [],
    selection: null,
    layerSet: null,
    modal: null,
    definitionMode: null,
    templateMode: null,
    pageId: session.state.site.homePageId
  });
  refresh();
});
afterEach(async () => {
  try {
    await settle();
  } finally {
    await session.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
});

const homeId = () => session.state.site.homePageId;
const home = (s: ProjectState = session.state) => s.pages[s.site.homePageId];
const ref = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: homeId() }, instancePath: [], nodeId });
const otherPage = () => Object.keys(session.state.pages).find((id) => id !== homeId() && session.state.pages[id].rootIds.length)!;
const shownOnHome = (s: EditorState) => (s.snapshot ? home(s.snapshot.state).rootIds : []);

/** Wait until the editor shows section `id` on Home. */
async function shows(id: string) {
  await vi.waitFor(() => expect(shownOnHome(getState())).toContain(id), { timeout: 10_000, interval: 5 });
}

/**
 * What is selected in the very update that first shows section `id` on Home again: a key pressed as soon as it
 * shows acts on that. Read once `id` has shown.
 */
function selectedAsShown(id: string): () => ElementRef | null | undefined {
  let seen: ElementRef | null | undefined;
  const stop = useStore.subscribe((s) => {
    if (seen === undefined && shownOnHome(s).includes(id)) seen = s.selection;
  });
  return () => (stop(), seen);
}

async function undo() {
  projectHistory('undo');
  await settle();
}
async function redo() {
  projectHistory('redo');
  await settle();
}

/** Select a top-level section on Home and delete it as the canvas or ⌫ does. */
async function deleteSection(nodeId: string) {
  setState({ selection: ref(nodeId), layerSet: null });
  await deleteSelection();
  await settle();
  expect(home().rootIds).not.toContain(nodeId);
  expect(getState().selection).toBeNull();
}

describe('an Undo of a delete', () => {
  it('selects the section it brings back on the page shown, in the update that shows it', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    const asShown = selectedAsShown(id);
    await undo();
    expect(home().rootIds).toContain(id);
    expect(asShown()).toEqual(ref(id));
    expect(getState().selection).toEqual(ref(id));
    expect(getState().layerSet).toBeNull();
  });

  it('selects it when Undo is pressed as soon as the delete shows, before its reply, and keeps it once that comes', async () => {
    const id = home().rootIds[1];
    setState({ selection: ref(id), layerSet: null });
    let landed!: () => void;
    applyGate = new Promise<void>((r) => (landed = r));
    let deleting: Promise<void> = Promise.resolve();
    try {
      deleting = deleteSelection();
      await vi.waitFor(() => expect(shownOnHome(getState())).not.toContain(id), { timeout: 10_000, interval: 5 });
      expect(getState().selection).toBeNull();
      applyGate = null;
      projectHistory('undo');
      await shows(id);
      expect(getState().selection).toEqual(ref(id));
    } finally {
      landed();
    }
    await deleting;
    await settle();
    expect(home().rootIds).toContain(id);
    expect(getState().selection).toEqual(ref(id));
  });

  it('selects it from the deletion notice’s Undo too', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    const notice = getState().toasts.find((t) => t.text.startsWith('Deleted '));
    expect(notice?.action?.label).toBe('Undo');
    notice!.action!.run();
    await settle();
    expect(home().rootIds).toContain(id);
    expect(getState().selection).toEqual(ref(id));
  });

  it('selects it as soon as it shows, before the Undo’s reply comes', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    const asShown = selectedAsShown(id);
    try {
      projectHistory('undo');
      await shows(id);
      expect(asShown()).toEqual(ref(id));
    } finally {
      reply();
    }
    await settle();
    expect(getState().selection).toEqual(ref(id));
  });

  it('selects an older deletion its notice puts back, as soon as it shows', async () => {
    const [a, b] = home().rootIds.slice(1, 3);
    await deleteSection(a);
    const older = getState().toasts.find((t) => t.text.startsWith('Deleted '))!;
    await deleteSection(b);
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    try {
      older.action!.run();
      await shows(a);
      // Put back as a new change: its own deletion stays in History, applied.
      expect(session.historyInfo().undoLabel).toMatch(/^Restore /);
      expect(getState().selection).toEqual(ref(a));
    } finally {
      reply();
    }
    await settle();
    expect(home().rootIds).not.toContain(b);
    expect(getState().selection).toEqual(ref(a));
  });

  it('selects each deletion in turn as Undo presses made quickly wait their turn', async () => {
    const [a, b] = home().rootIds.slice(1, 3);
    await deleteSection(a);
    await deleteSection(b);
    projectHistory('undo');
    projectHistory('undo');
    await settle();
    expect(home().rootIds).toContain(a);
    expect(home().rootIds).toContain(b);
    expect(getState().selection).toEqual(ref(a));
  });

  it('selects the layers deleted together in Layers together again', async () => {
    const [a, b] = home().rootIds.slice(1, 3);
    const owner = { kind: 'page' as const, id: homeId() };
    setState({ selection: ref(b), layerSet: { owner, ids: [a, b], anchor: a } });
    await deleteLayers();
    await settle();
    expect(home().rootIds).not.toContain(a);
    expect(home().rootIds).not.toContain(b);
    expect(getState().selection).toBeNull();
    await undo();
    expect(getState().selection).toEqual(ref(b));
    expect(getState().layerSet).toEqual({ owner, ids: [a, b], anchor: a });
  });

  it('keeps selecting what ⌘Z brings back when an older deletion’s notice Undo is clicked meanwhile', async () => {
    const other = otherPage();
    const a = session.state.pages[other].rootIds[0];
    setState({ pageId: other, selection: { owner: { kind: 'page', id: other }, instancePath: [], nodeId: a }, layerSet: null });
    await deleteSelection();
    await settle();
    const older = getState().toasts.find((t) => t.text.startsWith('Deleted '))!;
    setState({ pageId: homeId() });
    const b = home().rootIds[1];
    await deleteSection(b);
    projectHistory('undo');
    older.action!.run();
    await settle();
    expect(home().rootIds).toContain(b);
    expect(session.state.pages[other].rootIds).toContain(a);
    expect(getState().selection).toEqual(ref(b));
  });

  it('selects nothing while the page is previewed', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    setState({ mode: 'preview' });
    await undo();
    expect(home().rootIds).toContain(id);
    expect(getState().selection).toBeNull();
  });

  it('leaves the selection alone when it brings the section back on a page that is not shown', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    const other = otherPage();
    const there: ElementRef = { owner: { kind: 'page', id: other }, instancePath: [], nodeId: session.state.pages[other].rootIds[0] };
    setState({ pageId: other, selection: there, layerSet: null });
    await undo();
    expect(home().rootIds).toContain(id);
    expect(getState().selection).toBe(there);
  });

  it('lets the section go again when the delete is redone', async () => {
    const id = home().rootIds[1];
    await deleteSection(id);
    await undo();
    expect(getState().selection).toEqual(ref(id));
    await redo();
    expect(home().rootIds).not.toContain(id);
    expect(getState().selection).toBeNull();
    // Undone again, it comes back selected again.
    await undo();
    expect(getState().selection).toEqual(ref(id));
  });

  it('keeps what the author selects while the Undo is on its way', async () => {
    const [id, other] = home().rootIds.slice(1, 3);
    await deleteSection(id);
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    // Shown only once the author has picked something else.
    const undoNow = bridge.project.undo;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    bridge.project.undo = (...args: Parameters<typeof undoNow>) => track(held.then(() => undoNow(...args)));
    try {
      projectHistory('undo');
      setState({ selection: ref(other) });
      release();
      reply();
      await settle();
    } finally {
      bridge.project.undo = undoNow;
    }
    expect(home().rootIds).toContain(id);
    expect(getState().selection).toEqual(ref(other));
  });
});
