import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

/*
 * Hide and Show in the menus of the canvas and the Inspector (#4193): the commands Layers' row menu offers, for what Layers
 * can hide, with the same History labels, and none for what it can't.
 */

/** Home: a Section holding a Stack (with a paragraph) and a heading, then an empty Section. */
function page(state = createStarterState('blank', 'Locks', false)) {
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  return applyOperations(state, [
    { type: 'node.insert', owner, newNodeId: 'n_section', componentId: 'layout.section' },
    { type: 'node.insert', owner, newNodeId: 'n_stack', parentId: 'n_section', slot: 'content', primitive: 'stack' },
    { type: 'node.insert', owner, newNodeId: 'n_para', parentId: 'n_stack', primitive: 'paragraph', text: 'Legal words' },
    { type: 'node.insert', owner, newNodeId: 'n_head', parentId: 'n_section', slot: 'content', primitive: 'heading', text: 'Beside it' },
    { type: 'node.insert', owner, newNodeId: 'n_other', componentId: 'layout.section' }
  ]).state;
}

let session: ProjectSession;
const opening = 'opening#visibility';
const bridge = {
  project: {
    apply: (batch: Parameters<ProjectSession['apply']>[0], opts: { label?: string } = {}) =>
      session.apply(batch, { label: opts.label ?? 'Edit', source: 'user' }).then(refresh),
    saveLocalState: async () => {}
  },
  ai: { stop: async () => {} },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });

interface EditorState {
  snapshot: ProjectSnapshot | null;
  selection: ElementRef | null;
  layerSet: unknown;
  pageId: string | null;
  definitionMode: unknown;
  mode: string;
  toasts: Array<{ text: string; kind: string }>;
}
type Lock = { label: string; locked: boolean; run: () => Promise<boolean> } | null;
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as { getState: () => EditorState; setState: (p: Partial<EditorState>) => void };
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  deleteSelection: () => Promise<void>;
  duplicateSelection: () => Promise<void>;
  moveSelection: (dir: -1 | 1) => Promise<void>;
  structuralTarget: (ref: ElementRef | null) => ElementRef | null;
  canInlineEdit: (ref: ElementRef) => boolean;
  deleteLayers: () => Promise<void>;
  heldByLock: (st: ProjectState, ref: ElementRef | null, group: { owner: OwnerRef; ids: string[] } | null) => boolean;
};
const vis = (await load('../../src/renderer/src/lib/visibility-menu')) as {
  selectionVisibilityMenu: (st: ProjectState, ref: ElementRef | null, several?: boolean) => Item[];
};
interface Item {
  label?: string;
  separator?: boolean;
  onSelect?: () => void;
}
const locks = (await load('../../src/renderer/src/lib/locks')) as {
  lockCommand: (st: ProjectState, ref: ElementRef | null) => Lock;
  selectionLock: (st: ProjectState, ref: ElementRef | null) => { own: boolean; node: { id: string } } | null;
};

function refresh<T>(r: T): T {
  store.setState({
    snapshot: {
      state: session.state,
      revision: session.revision,
      history: session.historyInfo(),
      workspaceKey: opening,
      aiBusy: false,
      dir: 'project'
    } as unknown as ProjectSnapshot
  });
  return r;
}

const dirs: string[] = [];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-visibility-menu-'));
  dirs.push(dir);
  session = await ProjectSession.create(dir, page());
  store.setState({
    toasts: [],
    selection: null,
    layerSet: null,
    pageId: session.state.site.homePageId,
    definitionMode: null,
    mode: 'edit'
  });
  refresh(null);
});
afterEach(async () => {
  await session.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const home = (): OwnerRef => ({ kind: 'page', id: session.state.site.homePageId });
const at = (nodeId: string): ElementRef => ({ owner: home(), instancePath: [], nodeId });
const nodes = () => session.state.pages[session.state.site.homePageId].nodes;
const st = () => store.getState().snapshot!.state;
const lastToast = () => store.getState().toasts.at(-1)?.text;

const labels = (items: Item[]) => items.filter((i) => i.label).map((i) => i.label);
const choose = (label: string, nodeId = 'n_section') =>
  vis.selectionVisibilityMenu(st(), at(nodeId)).find((i) => i.label === label)!.onSelect!();
const lastLabel = () => session.historyInfo().entries.at(-1)?.label;

describe('Hide and Show in the selection menus (#4193)', () => {
  it('offers Hide at every size and on the size being previewed for a section that shows', async () => {
    const items = vis.selectionVisibilityMenu(st(), at('n_section'));
    expect(items[0]).toEqual({ separator: true });
    expect(labels(items)).toEqual(['Hide on desktop only', 'Hide at every size']);
    choose('Hide at every size');
    await vi.waitFor(() => expect(lastLabel()).toMatch(/^Hide /));
  });

  it('offers Show, and no Hide, for a section already hidden', async () => {
    choose('Hide at every size');
    await vi.waitFor(() => expect(labels(vis.selectionVisibilityMenu(st(), at('n_section')))).toContain('Show at every size'));
    const shown = labels(vis.selectionVisibilityMenu(st(), at('n_section')));
    expect(shown.some((l) => l?.startsWith('Hide'))).toBe(false);
    choose('Show at every size');
    await vi.waitFor(() => expect(lastLabel()).toMatch(/^Show /));
  });

  it('offers nothing for a locked layer, one inside a locked layer, a read-only project, several layers or no selection', async () => {
    await locks.lockCommand(st(), at('n_stack'))!.run();
    expect(vis.selectionVisibilityMenu(st(), at('n_stack'))).toEqual([]);
    expect(vis.selectionVisibilityMenu(st(), at('n_para'))).toEqual([]);
    expect(vis.selectionVisibilityMenu(st(), at('n_head')).length).toBeGreaterThan(0);
    expect(vis.selectionVisibilityMenu(st(), at('n_head'), true)).toEqual([]);
    expect(vis.selectionVisibilityMenu(st(), null)).toEqual([]);
    store.setState({ snapshot: { ...store.getState().snapshot!, readOnly: { reason: 'Read only' } } as unknown as ProjectSnapshot });
    expect(vis.selectionVisibilityMenu(st(), at('n_head'))).toEqual([]);
  });
});
