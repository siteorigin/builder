import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, ProjectState } from '@shared/types';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';

// An Undo or Redo of a change on the page shown asks the canvas to bring what it changed into view (#4060), leaving the
// selection where the author has it: the editor's store runs against a real project session through a stand-in for
// the preload bridge, with the project's update sent after each change as the main process sends `project:changed`.
let session: ProjectSession;
let opening = 'opening#1';
let openings = 0;
/** Every bridge call made, so a test can wait for what an action started (Undo and Redo fire and forget). */
const calls: Promise<unknown>[] = [];
const track = <T>(p: Promise<T>) => (calls.push(p), p);
/** When set, an Undo or Redo shows before its reply comes (the journal is announced first), and replies only once this resolves. */
let replyGate: Promise<void> | null = null;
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
        session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' }).then((r) => (refresh(), r))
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
interface ShowChange {
  workspaceKey: string;
  pageId: string;
  revision: number;
  refs: ElementRef[];
  asked: number;
  picked: { selection: ElementRef | null; layerSet: unknown; slotTarget: unknown; showSelection: number };
}
interface EditorState {
  toasts: Array<{ text: string }>;
  snapshot: ProjectSnapshot | null;
  modal: unknown;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: unknown;
  showSelection: number;
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  mode: 'edit' | 'preview';
  showChange: ShowChange | null;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const { deleteSelection } = (await load('../../src/renderer/src/lib/actions')) as { deleteSelection: () => Promise<void> };
const { getState, setState, projectHistory, shownUpdate } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  projectHistory: (action: 'undo' | 'redo') => void;
  shownUpdate: (snap: ProjectSnapshot) => Partial<EditorState>;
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
  const dir = mkdtempSync(join(tmpdir(), 'so-history-change-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, createStarterState('business', 'Studio', false));
  opening = `opening#${++openings}`;
  replyGate = null;
  setState({
    mode: 'edit',
    snapshot: null,
    toasts: [],
    selection: null,
    layerSet: null,
    slotTarget: null,
    modal: null,
    definitionMode: null,
    templateMode: null,
    showChange: null,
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
const ref = (nodeId: string, pageId = homeId()): ElementRef => ({ owner: { kind: 'page', id: pageId }, instancePath: [], nodeId });
const aboutId = () => Object.keys(session.state.pages).find((id) => id !== homeId() && session.state.pages[id].rootIds.length)!;
const heading = (nodeId: string, pageId = homeId()) =>
  (session.state.pages[pageId].nodes[nodeId] as { props?: Record<string, unknown> }).props?.heading;

/** Reword the heading of placement `nodeId`, as the Inspector does. */
async function reword(nodeId: string, value: string, pageId = homeId()) {
  const op = { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId, prop: 'heading', value } as EditOperation;
  await bridge.project.apply({ operations: [op] }, { label: `Edit heading on ${session.state.pages[pageId].title}` });
  await settle();
}
async function undo() {
  projectHistory('undo');
  await settle();
}
/** Press Undo and wait until the editor shows the step, its reply held by `replyGate`. */
async function stepShown() {
  const at = session.revision;
  projectHistory('undo');
  await vi.waitFor(() => expect(getState().snapshot?.revision).toBe(at + 1), { timeout: 5000, interval: 5 });
}
async function redo() {
  projectHistory('redo');
  await settle();
}

describe('an Undo or Redo of a change on the page shown', () => {
  it('asks the canvas to show what it changed, with the section the author picked still selected', async () => {
    const [top] = home().rootIds;
    const last = home().rootIds.at(-1)!;
    const was = heading(top);
    await reword(top, 'Reworded');
    setState({ selection: ref(last), showChange: null });
    await undo();
    expect(heading(top)).toBe(was);
    expect(getState().showChange).toEqual({
      workspaceKey: opening,
      pageId: homeId(),
      revision: session.revision,
      refs: [ref(top)],
      asked: expect.any(Number),
      picked: { selection: ref(last), layerSet: null, slotTarget: null, showSelection: getState().showSelection }
    });
    expect(getState().selection).toEqual(ref(last));
    // The page shows the change itself: no notice says so.
    expect(getState().toasts).toEqual([]);

    setState({ showChange: null });
    await redo();
    expect(heading(top)).toBe('Reworded');
    expect(getState().showChange).toEqual({
      workspaceKey: opening,
      pageId: homeId(),
      revision: session.revision,
      refs: [ref(top)],
      asked: expect.any(Number),
      picked: { selection: ref(last), layerSet: null, slotTarget: null, showSelection: getState().showSelection }
    });
    expect(getState().selection).toEqual(ref(last));
  });

  it('asks for the change once it shows, when the step shows before its reply', async () => {
    const [top] = home().rootIds;
    await reword(top, 'Reworded');
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    await stepShown();
    expect(getState().showChange).toBeNull();
    reply();
    await settle();
    expect(getState().showChange?.refs).toEqual([ref(top)]);
  });

  it('asks nothing of a change on another page, which its notice offers', async () => {
    const about = aboutId();
    const [section] = session.state.pages[about].rootIds;
    await reword(section, 'Reworded', about);
    await undo();
    expect(getState().showChange).toBeNull();
    expect(getState().toasts.map((t) => t.text)).toEqual([expect.stringMatching(/^Undid “Edit heading on .+”\.$/)]);
  });

  it('asks nothing once the author has picked something else while the step was on its way', async () => {
    const [top, second] = home().rootIds;
    const last = home().rootIds.at(-1)!;
    await reword(top, 'Reworded');
    setState({ selection: ref(last) });
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    await stepShown();
    setState({ selection: ref(second) });
    reply();
    await settle();
    expect(getState().showChange).toBeNull();
  });

  it('asks nothing once the author has picked the selected layer alone, out of several, while the step was on its way', async () => {
    const [top, second] = home().rootIds;
    const last = home().rootIds.at(-1)!;
    await reword(top, 'Reworded');
    const owner = { kind: 'page', id: homeId() };
    setState({ selection: ref(last), layerSet: { owner, ids: [second, last], anchor: second } });
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    await stepShown();
    setState({ selection: ref(last), layerSet: null });
    reply();
    await settle();
    expect(getState().showChange).toBeNull();
  });

  it('asks nothing once the author has asked Layers to show the selection again while the step was on its way', async () => {
    const [top] = home().rootIds;
    const last = home().rootIds.at(-1)!;
    await reword(top, 'Reworded');
    setState({ selection: ref(last) });
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    await stepShown();
    setState({ selection: ref(last), showSelection: getState().showSelection + 1 });
    reply();
    await settle();
    expect(getState().showChange).toBeNull();
  });

  it('asks nothing once the author has let the selection go while the step was on its way', async () => {
    const [top] = home().rootIds;
    const last = home().rootIds.at(-1)!;
    await reword(top, 'Reworded');
    setState({ selection: ref(last) });
    let reply!: () => void;
    replyGate = new Promise<void>((r) => (reply = r));
    await stepShown();
    setState({ selection: null });
    reply();
    await settle();
    expect(getState().showChange).toBeNull();
  });

  it('asks nothing while the page is previewed', async () => {
    const [top] = home().rootIds;
    await reword(top, 'Reworded');
    setState({ mode: 'preview' });
    await undo();
    expect(getState().showChange).toBeNull();
  });

  it('leaves a section an Undo brings back to its selection (#4199)', async () => {
    const id = home().rootIds[2];
    setState({ selection: ref(id) });
    await deleteSelection();
    await settle();
    expect(home().rootIds).not.toContain(id);
    await undo();
    expect(getState().selection).toEqual(ref(id));
    expect(getState().showChange).toBeNull();
  });

  it('names the section after one a Redo takes away again, letting go of it selected', async () => {
    const [, second, third] = home().rootIds;
    setState({ selection: ref(second) });
    await deleteSelection();
    await settle();
    await undo();
    // The Undo selected what it brought back (#4199); the Redo takes it away again, and its selection with it.
    expect(getState().selection).toEqual(ref(second));
    setState({ showChange: null });
    await redo();
    expect(home().rootIds).not.toContain(second);
    expect(getState().selection).toBeNull();
    expect(getState().showChange?.refs).toEqual([ref(third)]);
  });
});
