import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef } from '@shared/types';
import type { ChosenTableFile, FigmaFrameFetch, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { shownSlots } from '@shared/slot-target';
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
/** What Figma sends for a link (#5378), the links asked for, and what runs while it is fetched. */
let fetched: FigmaFrameFetch = { ok: false, problem: 'network', message: 'Figma couldn’t be reached.' };
let links: string[] = [];
/** The token each fetch was given (null: the saved one), the opening it was for, and the fetches called off. */
let tokens: Array<string | null> = [];
let openings: Array<string | undefined> = [];
let cancels = 0;
/** Fetches wait on this while it is set, as a slow reply does. */
let reply: Promise<void> | null = null;
let whileFetching: () => void = () => {};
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
  figma: {
    fetchFrame: async (link: string, token: string | null, forOpening?: string) => {
      links.push(link);
      tokens.push(token);
      openings.push(forOpening);
      whileFetching();
      if (reply) await reply;
      return fetched;
    },
    cancelFetch: async () => {
      cancels++;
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
type LinkImport = { ok: true; entryId?: string } | { ok: false; problem: string; message?: string };
const { importFigma, importFigmaLink, FIGMA_NO_PLACE, FIGMA_BUSY, FIGMA_AI_BUSY } = (await load(
  '../../src/renderer/src/lib/figma-insert'
)) as {
  importFigma: () => Promise<string | undefined>;
  importFigmaLink: (link: string, opts: { token: string | null; signal: AbortSignal; ready: () => void }) => Promise<LinkImport>;
  FIGMA_NO_PLACE: string;
  FIGMA_BUSY: string;
  FIGMA_AI_BUSY: string;
};
const { getState, setState, shownUpdate } = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Partial<EditorState>) => void;
  shownUpdate: (snap: ProjectSnapshot) => Partial<EditorState>;
};

/** The AI run under way, as the snapshot names it. */
let aiRunId: string | null = null;
const current = () =>
  ({
    state: session.state,
    revision: session.revision,
    history: session.historyInfo(),
    workspaceKey: opening,
    aiBusy: false,
    aiRunId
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
  fetched = { ok: false, problem: 'network', message: 'Figma couldn’t be reached.' };
  links = [];
  tokens = [];
  openings = [];
  cancels = 0;
  reply = null;
  aiRunId = null;
  whileFetching = () => {};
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

describe('Import from Figma by link (#5378)', () => {
  const LINK = 'https://www.figma.com/design/AbCdEf1234567890/Site?node-id=1-2';
  const node = frame.nodes['1:2'].document as unknown as Extract<FigmaFrameFetch, { ok: true }>['node'];
  const asked = (token: string | null = null) => {
    const readies: number[] = [];
    const dialog = new AbortController();
    // Each call says how many edits had been sent when it came.
    return { opts: { token, signal: dialog.signal, ready: () => void readies.push(applies) }, readies, dialog };
  };

  it('fetches the frame and puts it where a section goes in one change, selected, with what it left out beside an Undo', async () => {
    setState({ selection: { owner, instancePath: [], nodeId: first } });
    fetched = { ok: true, node };
    const entries = session.historyInfo().entries.length;
    const { opts, readies } = asked('figd_JustTypedToken1234');
    const r = await importFigmaLink(LINK, opts);
    expect(r).toMatchObject({ ok: true, entryId: expect.any(String) });
    expect(links).toEqual([LINK]);
    // A token just typed goes with the request, for the main process to keep once Figma takes it.
    expect(tokens).toEqual(['figd_JustTypedToken1234']);
    // The dialog is told to close once, after the frame is planned and before it is saved.
    expect(readies).toEqual([0]);
    expect(applies).toBe(1);
    expect(session.historyInfo().entries.length).toBe(entries + 1);
    const ids = page().rootIds;
    expect(ids).toEqual([first, ids[1], last]);
    expect(page().nodes[ids[1]]).toMatchObject({ tag: 'section', name: 'Pricing', styles: { base: { layout: 'row', gap: '16px' } } });
    expect(getState().selection).toEqual({ owner, instancePath: [], nodeId: ids[1] });
    const said = getState().toasts.at(-1)!;
    expect(said.text).toBe('Imported “Pricing” from Figma. Left out a layer Builder can’t edit yet: “Squiggle” (a vector).');
    expect(said.action?.undoes?.entryId).toBe((r as { entryId: string }).entryId);
  });

  it('fetches for the project open as it began, and shows the pictures it brought in from their Assets (#5383)', async () => {
    const asset = {
      id: 'a_portrait',
      name: 'Portrait',
      file: 'static/assets/portrait-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 10,
      width: 96,
      height: 64,
      hash: 'h',
      kind: 'image' as const,
      createdAt: 'now'
    };
    expect((await session.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image', source: 'user' })).ok).toBe(true);
    opening = 'opening#7';
    refresh();
    const team = {
      type: 'FRAME',
      name: 'Team',
      layoutMode: 'VERTICAL',
      children: [
        { type: 'RECTANGLE', name: 'Portrait', fills: [{ type: 'IMAGE', imageRef: 'ref-portrait' }] },
        { type: 'RECTANGLE', name: 'Lost', fills: [{ type: 'IMAGE', imageRef: 'ref-lost' }] }
      ]
    } as unknown as Extract<FigmaFrameFetch, { ok: true }>['node'];
    fetched = { ok: true, node: team, images: { 'ref-portrait': 'a_portrait' } };
    const r = await importFigmaLink(LINK, asked().opts);
    expect(r).toMatchObject({ ok: true });
    expect(openings).toEqual(['opening#7']);
    const section = page().nodes[page().rootIds.at(-1)!] as { children: string[] };
    expect(section.children.map((id) => page().nodes[id])).toEqual([
      expect.objectContaining({ kind: 'image', name: 'Portrait', image: expect.objectContaining({ assetId: 'a_portrait' }) })
    ]);
    expect(getState().toasts.at(-1)!.text).toBe(
      'Imported “Team” from Figma. The image on “Lost” couldn’t be brought in from Figma, so it was left out.'
    );
  });

  it('says there is nowhere for a frame to go before Figma is asked', async () => {
    setState({ pageId: null });
    fetched = { ok: true, node };
    const { opts, readies } = asked();
    expect(await importFigmaLink(LINK, opts)).toEqual({ ok: false, problem: 'place', message: FIGMA_NO_PLACE });
    expect(links).toEqual([]);
    expect(readies).toEqual([]);
    expect(applies).toBe(0);
  });

  it('hands back why Figma sent no frame, changing nothing and keeping the dialog', async () => {
    fetched = { ok: false, problem: 'token', message: 'Figma couldn’t open this file with your saved token.' };
    const { opts, readies } = asked();
    expect(await importFigmaLink(LINK, opts)).toEqual(fetched);
    expect(readies).toEqual([]);
    expect(applies).toBe(0);
    expect(getState().toasts).toEqual([]);
  });

  it('refuses a layer that isn’t a frame with what to copy instead', async () => {
    fetched = { ok: true, node: { type: 'TEXT', name: 'Caption', characters: 'Hi' } };
    const { opts, readies } = asked();
    expect(await importFigmaLink(LINK, opts)).toEqual({
      ok: false,
      problem: 'frame',
      message: '“Caption” is a text layer, not a frame. Copy the link to a frame instead.'
    });
    fetched = { ok: true, node: { type: 'CANVAS', name: 'Page 1', children: [] } };
    expect(await importFigmaLink(LINK, opts)).toMatchObject({ problem: 'frame', message: expect.stringMatching(/is a page, not a frame/) });
    fetched = { ok: true, node: { name: 'Mystery' } as never };
    expect(await importFigmaLink(LINK, opts)).toEqual({
      ok: false,
      problem: 'frame',
      message: 'Figma sent a layer that couldn’t be read as a frame. Copy the link to a frame instead.'
    });
    expect(readies).toEqual([]);
    expect(applies).toBe(0);
  });

  it('says a locked place, or the AI at work, before Figma is asked', async () => {
    fetched = { ok: true, node };
    // A locked section's slot, picked in Layers: the engine refuses anything put in it.
    const section = page().nodes[first] as { definitionId: string };
    const slot = shownSlots(session.state, section.definitionId)[0];
    expect(slot).toBeTruthy();
    await session.apply(
      { operations: [{ type: 'node.setLocked', owner, nodeId: first, locked: true }] },
      { label: 'Lock', source: 'user' }
    );
    refresh();
    setState({ slotTarget: { owner, parentId: first, slot } });
    expect(await importFigmaLink(LINK, asked().opts)).toMatchObject({
      ok: false,
      problem: 'place',
      message: expect.stringMatching(/locked/)
    });
    setState({ slotTarget: null });
    aiRunId = 'run-1';
    refresh();
    expect(await importFigmaLink(LINK, asked().opts)).toEqual({ ok: false, problem: 'place', message: FIGMA_AI_BUSY });
    expect(links).toEqual([]);
    expect(applies).toBe(0);
  });

  it('inserts nothing once the dialog that asked has closed, or another project has opened', async () => {
    fetched = { ok: true, node };
    const closed = asked();
    whileFetching = () => closed.dialog.abort();
    expect(await importFigmaLink(LINK, closed.opts)).toEqual({ ok: false, problem: 'gone' });
    whileFetching = () => {
      opening = 'opening#2';
      refresh();
    };
    expect(await importFigmaLink(LINK, asked().opts)).toEqual({ ok: false, problem: 'gone' });
    expect(applies).toBe(0);
    expect(page().rootIds).toEqual([first, last]);
  });

  it('calls off a fetch its dialog gave up on at once, so a file can be imported while Figma has yet to answer', async () => {
    fetched = { ok: true, node };
    reply = new Promise<void>(() => {});
    const closed = asked();
    const link = importFigmaLink(LINK, closed.opts);
    for (let i = 0; i < 5 && !links.length; i++) await new Promise((r) => setTimeout(r, 0));
    closed.dialog.abort();
    expect(await link).toEqual({ ok: false, problem: 'gone' });
    expect(cancels).toBe(1);
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    expect(await importFigma()).toBeTruthy();
    expect(chooses).toBe(1);
    expect(applies).toBe(1);
  });

  it('plans against where a section goes once the frame arrives', async () => {
    fetched = { ok: true, node };
    setState({ selection: { owner, instancePath: [], nodeId: first } });
    whileFetching = () => setState({ selection: { owner, instancePath: [], nodeId: last } });
    expect(await importFigmaLink(LINK, asked().opts)).toMatchObject({ ok: true });
    const ids = page().rootIds;
    expect(ids.slice(0, 2)).toEqual([first, last]);
    expect(ids).toHaveLength(3);
  });

  it('takes one import at a time, a file’s and a link’s alike', async () => {
    fetched = { ok: true, node };
    chosen = { ok: true, name: 'pricing.json', text: JSON.stringify(frame) };
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let during: Promise<LinkImport> | null = null;
    whileChoosing = () => {
      during = importFigmaLink(LINK, asked().opts);
    };
    gate = held;
    const file = importFigma();
    for (let i = 0; i < 5 && !during; i++) await new Promise((r) => setTimeout(r, 0));
    expect(await during).toEqual({ ok: false, problem: 'busy', message: FIGMA_BUSY });
    release();
    expect(await file).toBeTruthy();
    expect(links).toEqual([]);
    expect(applies).toBe(1);
  });
});
