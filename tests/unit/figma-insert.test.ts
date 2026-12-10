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
let applies = 0;
const bridge = {
  project: {
    apply: async (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) => {
      applies++;
      const r = await session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' });
      refresh();
      return r;
    },
    resync: async () => refresh(null),
    snapshot: async () => current(),
    saveLocalState: async () => {}
  },
  dialogs: { chooseFigmaFile: async () => chosen },
  ai: { stop: async () => {} }
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null });

interface EditorState {
  toasts: Array<{ text: string; kind: string; action?: { label: string } }>;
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
const { importFigma } = (await load('../../src/renderer/src/lib/figma-insert')) as { importFigma: () => Promise<string | undefined> };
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
    workspaceKey: 'opening#1',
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
  chosen = { ok: false };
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
    const entryId = await importFigma();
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
