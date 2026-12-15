import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

// A new element selected as the canvas shows its stand-in, before its save lands (#4593): the editor's store and actions
// run against a real project session through a stand-in for the preload bridge, whose saves wait for the test to let
// them through, with the project's update sent after each as the main process sends `project:changed`.
let session: ProjectSession;
let opening = 'opening#1';
let openings = 0;
const calls: Promise<unknown>[] = [];
const track = <T>(p: Promise<T>) => (calls.push(p), p);
/** Saves wait for this while it is set. */
let gate: Promise<void> | null = null;
/** A save can answer before the renderer hears project:changed. The test delivers the update itself. */
let holdUpdate = false;
/** A save refused rather than made, while set. */
let refuse = false;
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string; coalesceKey?: string } = {}) =>
      track(
        (async () => {
          if (gate) await gate;
          if (refuse) return { ok: false, revision: session.revision, error: { code: 'INVALID_OPERATION', message: 'No.' } };
          const r = await session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' });
          if (!holdUpdate) refresh();
          return r;
        })()
      ),
    resync: async () => refresh(null),
    snapshot: async () => current(),
    copy: (pageId: string, nodeId: string | string[], rev: number) => session.copy(pageId, nodeId, rev),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null });

interface EditorState {
  toasts: Array<{ text: string }>;
  snapshot: ProjectSnapshot | null;
  modal: unknown;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: { owner: OwnerRef; parentId: string; slot: string } | null;
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  mode: 'edit' | 'preview';
}
interface Sink {
  show(id: string, entries: unknown[]): boolean;
  handoff(id: string, revision: number): void;
  clear(id: string): void;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  deleteSelection: () => Promise<void>;
  insert: (spec: { primitive: string }, label: string) => Promise<string | undefined>;
  duplicateSelection: () => Promise<void>;
  waitsForEarly: () => boolean;
};
const clipboard = (await load('../../src/renderer/src/lib/clipboard')) as {
  copySelection: () => boolean;
  cutSelection: () => boolean;
  pasteCopy: () => boolean;
};
const standIns = (await load('../../src/renderer/src/lib/stand-ins')) as {
  setStandInSink: (s: Sink | null) => void;
  standInReport: (id: string, shown: number[] | null) => void;
  selectedEarly: (ref: ElementRef | null) => boolean;
};
const { getState, setState, shownUpdate } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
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
function refresh<T>(r?: T): T | undefined {
  setState(shownUpdate(current()));
  return r;
}
async function settle() {
  for (let i = 0; i < 20; i++) {
    await Promise.all(calls.splice(0));
    await new Promise((r) => setTimeout(r, 0));
  }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

/** The changes the canvas was asked to show, and what became of each. */
let shownIds: string[] = [];
let said: string[] = [];
const dirs: string[] = [];
let owner: OwnerRef;
let a = '';
let b = '';
const ref = (nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
const children = (id: string, s: ProjectState = session.state) => (s.pages[owner.id].nodes[id] as { children: string[] }).children;
let stack = '';

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-stand-ins-'));
  dirs.push(dir);
  // A page with a Stack holding two paragraphs.
  let state = createStarterState('blank', 'Studio', false);
  owner = { kind: 'page', id: state.site.homePageId };
  const step = (ops: Parameters<typeof applyOperations>[1]) => {
    const out = applyOperations(state, ops);
    state = out.state;
    return out.results.map((r) => r.nodeId as string);
  };
  const [section] = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
  [stack] = step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'stack' }]);
  [a, b] = step([
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Ada' },
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Bo' }
  ]);
  session = await ProjectSession.create(dir, state);
  opening = `opening#${++openings}`;
  gate = null;
  holdUpdate = false;
  refuse = false;
  shownIds = [];
  said = [];
  standIns.setStandInSink({
    show: (id) => (shownIds.push(id), true),
    handoff: (id, revision) => said.push(`handoff ${id === shownIds.at(-1)} ${revision}`),
    clear: (id) => said.push(`clear ${id === shownIds.at(-1)}`)
  });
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
    pageId: owner.id
  });
  refresh();
});
afterEach(async () => {
  try {
    await settle();
  } finally {
    standIns.setStandInSink(null);
    await session.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  }
});

/** Duplicate `a` with its save held back, and the page saying it shows the copy: what is selected meanwhile. */
async function duplicateShown() {
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  setState({ selection: ref(a) });
  const done = actions.duplicateSelection();
  await tick();
  standIns.standInReport(shownIds.at(-1)!, [0]);
  return { done, open, early: getState().selection };
}

describe('a new element selected as the canvas shows it', () => {
  it('gives Insert the history entry only once its new element is there to confirm and undo', async () => {
    setState({ selection: ref(a) });
    holdUpdate = true;
    const inserting = actions.insert({ primitive: 'heading' }, 'Heading').then((entryId) => ({ entryId, ...getState() }));
    await settle();
    expect(getState().snapshot!.revision).toBeLessThan(session.revision);
    refresh();
    const { entryId, snapshot, selection } = await inserting;
    expect(entryId).toBeTruthy();
    expect(snapshot!.history.entries.some((e) => e.id === entryId && e.applied)).toBe(true);
    expect(selection!.nodeId).not.toBe(a);
    expect(snapshot!.state.pages[owner.id].nodes[selection!.nodeId]).toMatchObject({ kind: 'text', tag: 'h2' });
  });

  it('leaves a different element picked between an Insert reply and its update selected', async () => {
    setState({ selection: ref(a) });
    holdUpdate = true;
    const inserting = actions.insert({ primitive: 'heading' }, 'Heading');
    await settle();
    setState({ selection: ref(b) });
    refresh();
    await inserting;
    expect(getState().selection).toEqual(ref(b));
  });

  it('is selected as soon as the page shows it, and kept through an update that does not have it yet', async () => {
    const { done, open, early } = await duplicateShown();
    expect(early?.nodeId).not.toBe(a);
    expect(standIns.selectedEarly(early)).toBe(true);
    expect(actions.waitsForEarly()).toBe(true);
    // Another change lands first: its update does not have the copy, which stays selected.
    refresh();
    expect(getState().selection).toBe(early);
    open();
    await done;
    await settle();
    expect(getState().selection).toBe(early);
    expect(children(stack)).toEqual([a, early!.nodeId, b]);
    expect(said).toEqual([`handoff true ${session.revision}`]);
  });

  it('waits for it before Delete acts, and then deletes it, not what was selected before', async () => {
    const { done, open, early } = await duplicateShown();
    const deleting = actions.deleteSelection();
    await tick();
    // Nothing is deleted while the copy's save is on its way.
    expect(children(stack)).toEqual([a, b]);
    open();
    await done;
    await deleting;
    await settle();
    expect(children(stack)).toEqual([a, b]);
    expect(session.historyInfo().entries.map((e) => e.label)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Duplicate /), expect.stringMatching(/^Delete /)])
    );
    expect(early?.nodeId).not.toBe(a);
  });

  it('gives the selection back when the save is refused, or the page’s time for it runs out', async () => {
    refuse = true;
    const first = await duplicateShown();
    first.open();
    await first.done;
    expect(getState().selection?.nodeId).toBe(a);
    expect(said).toEqual(['clear true']);
    refuse = false;
    const second = await duplicateShown();
    // The page took the stand-in away before the save answered.
    standIns.standInReport(shownIds.at(-1)!, null);
    expect(getState().selection?.nodeId).toBe(a);
    // The save lands later: the copy is selected, as nothing else was picked meanwhile.
    second.open();
    await second.done;
    await settle();
    expect(getState().selection?.nodeId).toBe(children(stack)[1]);
  });

  it('leaves what the author picks meanwhile selected when the save lands', async () => {
    const { done, open } = await duplicateShown();
    setState({ selection: ref(b) });
    open();
    await done;
    await settle();
    expect(getState().selection?.nodeId).toBe(b);
  });

  it('is selected only once the page says it shows it', async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    setState({ selection: ref(a) });
    const done = actions.duplicateSelection();
    await tick();
    expect(getState().selection?.nodeId).toBe(a);
    // The page shows nothing of it (nothing it could copy): the selection stays until the save lands.
    standIns.standInReport(shownIds.at(-1)!, []);
    expect(getState().selection?.nodeId).toBe(a);
    open();
    await done;
    await settle();
    expect(getState().selection?.nodeId).toBe(children(stack)[1]);
  });

  it('never deletes what was selected before when the copy Delete waited for is not made, nor once the author picks something else', async () => {
    const before = session.revision;
    refuse = true;
    const first = await duplicateShown();
    const deleting = actions.deleteSelection();
    await tick();
    first.open();
    await first.done;
    await deleting;
    await settle();
    // The copy was not made, and the paragraph selected again is not what Delete was asked for.
    expect(getState().selection?.nodeId).toBe(a);
    expect(children(stack)).toEqual([a, b]);
    expect(session.revision).toBe(before);
    refuse = false;
    const second = await duplicateShown();
    const again = actions.deleteSelection();
    await tick();
    setState({ selection: ref(b) });
    second.open();
    await second.done;
    await again;
    await settle();
    // The copy was made, and nothing deleted: the author moved on from what Delete was asked for.
    expect(children(stack)).toHaveLength(3);
    expect(children(stack)).toEqual(expect.arrayContaining([a, b]));
  });

  it('lets go of a copy selected as it showed once its own save is over, whatever other save is on its way', async () => {
    const { done, open, early } = await duplicateShown();
    open();
    await done;
    await settle();
    expect(getState().selection).toBe(early);
    // Another change on its way, shown with stand-ins the page has not said it shows: the copy stays selected.
    let release!: () => void;
    gate = new Promise((r) => (release = r));
    const other = actions.duplicateSelection();
    await tick();
    expect(getState().selection).toBe(early);
    // The copy goes meanwhile (another window's change): the selection goes with it.
    await session.apply({ operations: [{ type: 'node.remove', owner, nodeId: early!.nodeId }] }, { label: 'Delete', source: 'user' });
    refresh();
    expect(getState().selection).toBeNull();
    release();
    await other;
    await settle();
  });

  it('pastes the copy asked for just before, once the element selected as it showed is there to copy', async () => {
    // An older copy on the clipboard: the second paragraph.
    setState({ selection: ref(b) });
    expect(clipboard.copySelection()).toBe(true);
    await settle();
    const { done, open, early } = await duplicateShown();
    expect(clipboard.copySelection()).toBe(true);
    expect(clipboard.pasteCopy()).toBe(true);
    open();
    await done;
    for (let i = 0; i < 5; i++) await settle();
    const list = children(stack);
    expect(list).toHaveLength(4);
    expect(list.slice(0, 2)).toEqual([a, early!.nodeId]);
    // What was pasted is a copy of the copy (the first paragraph's), not the older copy of the second.
    const text = (id: string) => JSON.stringify(session.state.pages[owner.id].nodes[id]);
    expect(text(list[2])).toContain('Ada');
    expect(text(list[2])).not.toContain('Bo');
  });

  it('deletes the copy once it lands when its selection is written again meanwhile, as a click on its stand-in does', async () => {
    const { done, open, early } = await duplicateShown();
    const deleting = actions.deleteSelection();
    await tick();
    // The same element, named afresh before the project has it: Delete still waits for it.
    setState({ selection: { ...early! } });
    await tick();
    expect(children(stack)).toHaveLength(2);
    open();
    await done;
    await deleting;
    await settle();
    expect(children(stack)).toEqual([a, b]);
    expect(session.historyInfo().entries.at(-1)?.label).toMatch(/^Delete /);
  });

  it('pastes nothing when the copy a Paste waited for is not made', async () => {
    setState({ selection: ref(b) });
    expect(clipboard.copySelection()).toBe(true);
    await settle();
    const before = session.revision;
    refuse = true;
    const { done, open } = await duplicateShown();
    expect(clipboard.copySelection()).toBe(true);
    expect(clipboard.pasteCopy()).toBe(true);
    open();
    await done;
    for (let i = 0; i < 5; i++) await settle();
    expect(children(stack)).toEqual([a, b]);
    expect(session.revision).toBe(before);
  });

  it('gives back the slot picked for Insert when what was inserted there is not made', async () => {
    const [empty] = (
      await session.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert', source: 'user' }
      )
    ).results!.map((r) => r.nodeId as string);
    refresh();
    const picked = { owner, parentId: empty, slot: 'content' };
    setState({ selection: null, slotTarget: picked });
    refuse = true;
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const inserting = actions.insert({ primitive: 'heading' }, 'Heading');
    await tick();
    standIns.standInReport(shownIds.at(-1)!, [0]);
    // Selected as it shows, which lets the slot go meanwhile.
    expect(getState().selection).not.toBeNull();
    expect(getState().slotTarget).toBeNull();
    open();
    await inserting;
    expect(getState().selection).toBeNull();
    expect(getState().slotTarget).toBe(picked);
  });

  it('pastes nothing when the author has left Edit while the copy it waited for was taken', async () => {
    const { done, open } = await duplicateShown();
    expect(clipboard.copySelection()).toBe(true);
    expect(clipboard.pasteCopy()).toBe(true);
    setState({ mode: 'preview' });
    open();
    await done;
    for (let i = 0; i < 5; i++) await settle();
    // The copy was made; nothing was pasted.
    expect(children(stack)).toHaveLength(3);
  });

  it('runs Copy, Paste and Cut asked for on an element selected as it showed in the order asked', async () => {
    const { done, open } = await duplicateShown();
    expect(clipboard.copySelection()).toBe(true);
    expect(clipboard.pasteCopy()).toBe(true);
    expect(clipboard.cutSelection()).toBe(true);
    open();
    await done;
    for (let i = 0; i < 10; i++) await settle();
    const labels = session
      .historyInfo()
      .entries.filter((e) => e.applied)
      .map((e) => e.label.split(' ')[0]);
    // The Paste lands before the Cut takes its turn; the Cut, planned on the page as it was before the Paste, then
    // removes nothing, as a Cut pressed right after a Paste does.
    expect(labels.slice(labels.lastIndexOf('Duplicate'))).toEqual(['Duplicate', 'Paste']);
    expect(children(stack)).toHaveLength(4);
  });

  it('lets go of the slot picked for Insert when it is gone by the time what was inserted there is not made', async () => {
    const [empty] = (
      await session.apply(
        { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
        { label: 'Insert', source: 'user' }
      )
    ).results!.map((r) => r.nodeId as string);
    refresh();
    setState({ selection: null, slotTarget: { owner, parentId: empty, slot: 'content' } });
    refuse = true;
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const inserting = actions.insert({ primitive: 'heading' }, 'Heading');
    await tick();
    standIns.standInReport(shownIds.at(-1)!, [0]);
    // The section goes meanwhile (another window's change).
    await session.apply({ operations: [{ type: 'node.remove', owner, nodeId: empty }] }, { label: 'Delete', source: 'user' });
    refresh();
    open();
    await inserting;
    expect(getState().selection).toBeNull();
    expect(getState().slotTarget).toBeNull();
  });
});
