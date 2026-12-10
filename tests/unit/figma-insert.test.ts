import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef } from '@shared/types';
import type { ChosenTableFile, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

// Insert's Import from Figma (#5377), as the editor runs it: the author chooses a frame's saved JSON, and it lands
// where a section goes now, in one change, selected, with what it left out said beside an Undo. The editor's store and
// actions run against a real project session through a stand-in for the preload bridge.
let session: ProjectSession;
let chosen: ChosenTableFile = { ok: false };
let chooses = 0;
let applies = 0;
let opening = 'opening#1';
/** Run while the chooser is open, as an author can act while it is (open another project, say). */
let whileChoosing: () => void = () => {};
/** Saves wait on this while it is set, as a slow save does. */
let gate: Promise<void> | null = null;
const bridge = {
  project: {
    apply: async (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) => {
      applies++;
      if (gate) await gate;
      const r = await session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' });
      refresh();
      return r;
    },
    resync: async () => refresh(null),
    snapshot: async () => current(),
    saveLocalState: async () => {}
  },
  dialogs: {
    chooseFigmaFile: async () => {
      chooses++;
      whileChoosing();
      return chosen;
    }
  },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null });

interface EditorState {
  toasts: Array<{ text: string; kind: string; action?: { label: string; undoes?: { entryId: string } } }>;
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  slotTarget: unknown;
  pageId: string | null;
  definitionMode: unknown;
  templateMode: unknown;
  modal: unknown;
  mode: 'edit' | 'preview';
}
const load = (path: string) => import(/* @vite-ignore */ path);
const { importFigma, FIGMA_NO_PLACE } = (await load('../../src/renderer/src/lib/figma-insert')) as {
  importFigma: () => Promise<string | undefined>;
  FIGMA_NO_PLACE: string;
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

const dirs: string[] = [];
let owner: OwnerRef;
let first = '';
let last = '';
const page = () => session.state.pages[owner.id];
const frame = {
  name: 'File',
  nodes: {
    '1:2': {
      document: {
        type: 'FRAME',
        name: 'Pricing',
        layoutMode: 'HORIZONTAL',
        itemSpacing: 16,
        children: [
          { type: 'TEXT', name: 'Heading', characters: 'Plans' },
          { type: 'VECTOR', name: 'Squiggle' }
        ]
      }
    }
  }
};

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-figma-insert-'));
  dirs.push(dir);
  // A page with two sections.
  let state = createStarterState('blank', 'Studio', false);
  owner = { kind: 'page', id: state.site.homePageId };
  const add = () => {
    const out = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
    state = out.state;
    return out.results[0].nodeId as string;
  };
  [first, last] = [add(), add()];
  session = await ProjectSession.create(dir, state);
  applies = 0;
  chooses = 0;
  chosen = { ok: false };
  opening = 'opening#1';
  whileChoosing = () => {};
  gate = null;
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
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe('Import from Figma', () => {
  it('puts the frame after the selected section in one change, selects it, and says what it left out beside an Undo', async () => {
    setState({ selection: { owner, instancePath: [], nodeId: first } });
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    const entries = session.historyInfo().entries.length;
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const entryId = await importFigma();
    // A notice that goes by itself goes after 4 seconds; this one has none set.
    const dismissals = timers.mock.calls.filter(([, ms]) => ms === 4000).length;
    timers.mockRestore();
    expect(entryId).toBeTruthy();
    expect(applies).toBe(1);
    expect(session.historyInfo().entries.length).toBe(entries + 1);
    const ids = page().rootIds;
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(first);
    expect(ids[2]).toBe(last);
    expect(page().nodes[ids[1]]).toMatchObject({
      kind: 'element',
      tag: 'section',
      name: 'Pricing',
      styles: { base: { layout: 'row', gap: '16px' } }
    });
    expect(getState().selection).toEqual({ owner, instancePath: [], nodeId: ids[1] });
    const said = getState().toasts.at(-1)!;
    expect(said.text).toBe('Imported “Pricing” from Figma. Left out a layer Builder can’t edit yet: “Squiggle” (a vector).');
    expect(said.action?.label).toBe('Undo');
    // Its Undo takes back this import, and the notice stays until it is read, since a layer was left out.
    expect(said.action?.undoes?.entryId).toBe(entryId);
    expect(dismissals).toBe(0);
  });

  it('lets the notice of an import that left nothing out go by itself', async () => {
    const clean = { type: 'FRAME', name: 'Plain', layoutMode: 'VERTICAL', children: [{ type: 'TEXT', name: 'T', characters: 'Hi' }] };
    chosen = { ok: true, name: 'plain.json', text: JSON.stringify(clean) };
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await importFigma();
    const dismissals = timers.mock.calls.filter(([, ms]) => ms === 4000).length;
    timers.mockRestore();
    expect(getState().toasts.at(-1)?.text).toBe('Imported “Plain” from Figma.');
    expect(dismissals).toBe(1);
  });

  it('takes nothing into a project opened while the chooser was open', async () => {
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    whileChoosing = () => {
      opening = 'opening#2';
      refresh();
    };
    expect(await importFigma()).toBeUndefined();
    expect(applies).toBe(0);
    expect(page().rootIds).toEqual([first, last]);
  });

  it('keeps what the author picked while the import was saved', async () => {
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const done = importFigma();
    for (let i = 0; i < 5 && !applies; i++) await new Promise((r) => setTimeout(r, 0));
    expect(applies).toBe(1);
    const picked = { owner, instancePath: [], nodeId: last };
    setState({ selection: picked });
    open();
    expect(await done).toBeTruthy();
    expect(page().rootIds).toHaveLength(3);
    expect(getState().selection).toBe(picked);
  });

  it('keeps a slot picked while the import was saved, though nothing is selected either side', async () => {
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const done = importFigma();
    for (let i = 0; i < 5 && !applies; i++) await new Promise((r) => setTimeout(r, 0));
    const slot = { owner, parentId: last, slot: 'content' };
    setState({ slotTarget: slot });
    open();
    expect(await done).toBeTruthy();
    expect(page().rootIds).toHaveLength(3);
    expect(getState().selection).toBeNull();
    expect(getState().slotTarget).toBe(slot);
  });

  it('selects nothing once the author has gone to another view of the same collection’s layout while it saved', async () => {
    const posts = applyOperations(session.state, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'One' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_two', title: 'Two' }
    ]);
    const dir = mkdtempSync(join(tmpdir(), 'so-figma-insert-'));
    dirs.push(dir);
    await session.close();
    session = await ProjectSession.create(dir, posts.state);
    setState({ templateMode: { collectionId: 'posts', entryId: 'en_one' }, selection: null });
    refresh();
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const done = importFigma();
    for (let i = 0; i < 5 && !applies; i++) await new Promise((r) => setTimeout(r, 0));
    expect(applies).toBe(1);
    // The same collection, its entry shown changed: followChange reads only the collection.
    setState({ templateMode: { collectionId: 'posts', entryId: 'en_two' } });
    open();
    expect(await done).toBeTruthy();
    expect(getState().selection).toBeNull();
  });

  it('says there is nowhere for a frame to go without opening the chooser', async () => {
    setState({ pageId: null });
    await importFigma();
    expect(chooses).toBe(0);
    expect(getState().toasts.map((t) => t.text)).toEqual([FIGMA_NO_PLACE]);
  });

  it('does nothing when the chooser is closed', async () => {
    await importFigma();
    expect(applies).toBe(0);
    expect(getState().toasts).toEqual([]);
  });

  it('says why a file can’t be imported, changing nothing', async () => {
    chosen = { ok: true, name: 'notes.json', text: '{ nope' };
    await importFigma();
    chosen = { ok: true, name: 'logo.json', text: JSON.stringify({ type: 'VECTOR', name: 'Logo' }) };
    await importFigma();
    chosen = { ok: false, message: 'big.json is larger than 5 MB. Export a single frame and choose it.' };
    await importFigma();
    expect(applies).toBe(0);
    expect(getState().toasts.map((t) => [t.kind, t.text])).toEqual([
      ['error', 'notes.json isn’t JSON. Save the frame’s JSON from Figma and choose it.'],
      ['error', '“Logo” is a vector, not a frame. Export a frame to import.'],
      ['error', 'big.json is larger than 5 MB. Export a single frame and choose it.']
    ]);
  });
});
