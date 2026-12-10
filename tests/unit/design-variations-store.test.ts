/**
 * Design Variations over the centre (#5175) as the sidebar and the editor's modes change under it (#5404): another
 * page chosen leaves it open (the stage follows the page), and a change of the canvas's view (Edit or Preview, a
 * component opened, a collection's layout, the design lock) takes it away, so the view asked for shows. A stage asked
 * for while the canvas changed view meanwhile never opens over it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { designVariationsShown } from '../../src/renderer/src/lib/design-variations';

/** The conversation list main gives, answered when the test says. */
let listed: { resolve: (r: unknown) => void } | null = null;
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal('window', {
  builder: {
    project: { saveLocalState: async () => undefined },
    ai: { conversations: () => new Promise((resolve) => (listed = { resolve })) },
    platform: 'darwin'
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  innerWidth: 1600
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  selectPage: (pageId: string, target?: unknown) => void;
  openDesignVariations: (opts?: { select?: string[] }) => Promise<boolean>;
};

const state = createStarterState('business', 'Studio', false);
const home = state.site.homePageId;
const other = Object.keys(state.pages).find((id) => id !== home)!;
const collection = 'posts';
const STAGE = { opening: 'w1', family: 'c_root' };
const root = { id: 'c_root', title: 'Brand refresh', createdAt: '2026-12-01T00:00:00.000Z', messages: [] };
const bold = { ...root, id: 'c_bold', title: 'Bold', lineage: { rootId: 'c_root', parentId: 'c_root' } };
const snapshot = (editingMode?: 'content') =>
  ({
    state: { ...state, manifest: { ...state.manifest, ...(editingMode ? { editingMode } : {}) } },
    revision: 1,
    workspaceKey: 'w1',
    readOnly: null
  }) as unknown as ProjectSnapshot;
const shown = () => designVariationsShown(store.getState() as never);

beforeEach(() => {
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: snapshot(),
    pageId: home,
    mode: 'edit',
    leftTab: 'pages',
    workspace: null,
    post: null,
    selection: null,
    modal: null,
    definitionMode: null,
    templateMode: null,
    pagePlaces: {},
    assetsExpanded: null,
    componentPreview: null,
    aiOpen: true,
    conversation: bold,
    designVariations: null
  });
  store.setState({ designVariations: STAGE });
  expect(shown()).toBe(true);
});

describe('Design Variations as the canvas under it changes (#5404)', () => {
  it('stays open as another page is chosen in Pages, which the canvas under it opens', () => {
    actions.selectPage(other);
    expect(store.getState()).toMatchObject({ pageId: other, designVariations: STAGE });
    expect(shown()).toBe(true);
    // The page under it, chosen again, opens at its place as under any view over the canvas: nothing is forgotten.
    const place = { owner: { kind: 'page', id: other }, instancePath: [], nodeId: state.pages[other]!.rootIds[0] };
    store.setState({ pagePlaces: { [other]: place } });
    actions.selectPage(other);
    expect(store.getState().pagePlaces).toEqual({ [other]: place });
    expect(shown()).toBe(true);
  });

  it('goes as the editing mode changes, so Preview shows, and stays for a write of the same mode', () => {
    store.setState({ mode: 'edit' });
    expect(shown()).toBe(true);
    store.setState({ mode: 'preview' });
    expect(store.getState()).toMatchObject({ mode: 'preview', designVariations: null });
  });

  it('goes as a component opens on the canvas, and as Component Studio opens on it, and stays for a change inside the studio', () => {
    store.setState({ definitionMode: { definitionId: 'card', returnPageId: home } });
    expect(store.getState().designVariations).toBeNull();
    // From editing it on its placement to the studio: the same component, another view.
    store.setState({ designVariations: STAGE });
    store.setState({ definitionMode: { definitionId: 'card', returnPageId: home, studio: { variants: {}, sample: 'defaults' } } });
    expect(store.getState().designVariations).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ definitionMode: { definitionId: 'card', returnPageId: home, studio: { variants: {}, sample: 'long' } } });
    expect(store.getState().designVariations).toEqual(STAGE);
    store.setState({ definitionMode: null });
    expect(store.getState().designVariations).toBeNull();
  });

  it('goes as a collection’s layout opens, as it moves to another entry or to its index, and as it is left for a page', () => {
    store.setState({ templateMode: { collectionId: collection, entryId: 'e1' } });
    expect(store.getState().designVariations).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ templateMode: { collectionId: collection, entryId: 'e1' } });
    expect(store.getState().designVariations).toEqual(STAGE);
    store.setState({ templateMode: { collectionId: collection, entryId: 'e2' } });
    expect(store.getState().designVariations).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ templateMode: { collectionId: collection, entryId: 'e2', archive: true } });
    expect(store.getState().designVariations).toBeNull();
    // Another page shown puts the layout away (the store's one view): the canvas shows a page again, not the layout.
    store.setState({ designVariations: STAGE });
    store.setState({ pageId: other });
    expect(store.getState()).toMatchObject({ templateMode: null, designVariations: null });
  });

  it('goes as the design is locked or unlocked, and stays for a save that leaves the lock as it was', () => {
    store.setState({ snapshot: { ...snapshot(), revision: 2 } });
    expect(shown()).toBe(true);
    store.setState({ snapshot: snapshot('content') });
    expect(store.getState().designVariations).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ snapshot: snapshot() });
    expect(store.getState().designVariations).toBeNull();
  });

  it('never opens over a view the canvas changed to while the conversations were being read', async () => {
    store.setState({ designVariations: null });
    const opened = actions.openDesignVariations();
    await vi.waitFor(() => expect(listed).not.toBeNull());
    store.setState({ mode: 'preview' });
    listed!.resolve({ active: bold, list: [root, bold], revision: 0 });
    expect(await opened).toBe(false);
    expect(store.getState()).toMatchObject({ mode: 'preview', designVariations: null });
    // Asked for with the canvas as it stays, it opens.
    listed = null;
    const again = actions.openDesignVariations();
    await vi.waitFor(() => expect(listed).not.toBeNull());
    listed!.resolve({ active: bold, list: [root, bold], revision: 0 });
    expect(await again).toBe(true);
    expect(shown()).toBe(true);
  });
});
