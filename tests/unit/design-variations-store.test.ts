/**
 * Design Variations over the centre (#5175) as the sidebar and the editor's modes change under it (#5404): another
 * page chosen leaves it open (the stage follows the page), and a change of the canvas's view (Edit or Preview, a
 * component opened, a collection's layout, the design lock) takes it away, so the view asked for shows, as does a
 * component's studio or a layout opened again while it is the view under the stage. A stage asked for while the
 * canvas changed view meanwhile never opens over it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { designVariationsShown } from '../../src/renderer/src/lib/design-variations';
import { splitHero } from './fixtures/definition-tools-designs';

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
  setMode: (mode: 'edit' | 'preview') => void;
  openComponentStudio: (id: string) => boolean;
  openLayout: (collectionId: string, entryId?: string) => void;
  openDesignVariations: (opts?: { select?: string[] }) => Promise<boolean>;
  keepDesignVariationsSelection: (opening: string, family: string, ids: string[]) => void;
};

// A site with a second page, a component of the project's own and a collection of two entries.
const state = applyOperations(createStarterState('business', 'Studio', false), [
  { type: 'collection.create', collectionId: 'posts' },
  ...['en_one', 'en_two'].map((entryId, i) => ({
    type: 'entry.create' as const,
    collectionId: 'posts',
    entryId,
    title: `Entry ${i + 1}`,
    publishedAt: `2027-03-0${i + 1}`,
    draft: false
  }))
]).state as ProjectState;
const card = splitHero();
card.owner = 'project';
state.components[card.id] = card;
const home = state.site.homePageId;
const other = Object.keys(state.pages).find((id) => id !== home)!;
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
const stage = () => store.getState().designVariations;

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
    postView: 'write',
    selection: null,
    previewReturn: null,
    modal: null,
    viewAs: null,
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
  it('stays open as another page is chosen in Pages, which the canvas under it opens at its place', () => {
    actions.selectPage(other);
    expect(store.getState()).toMatchObject({ pageId: other, designVariations: STAGE });
    expect(shown()).toBe(true);
    // The page under it, chosen again, opens at its place as under any view over the canvas: nothing is forgotten.
    const place = { owner: { kind: 'page', id: other }, instancePath: [], nodeId: state.pages[other]!.rootIds[0] };
    store.setState({ pagePlaces: { [other]: place }, selection: null });
    const went = store.getState().pageReveal;
    actions.selectPage(other);
    expect(store.getState().pagePlaces).toEqual({ [other]: place });
    expect(store.getState().selection).toEqual(place);
    // Pages is told again, a new ask the stage follows (DesignVariations).
    expect(store.getState().pageReveal).toEqual({ opening: 'w1', pageId: other });
    expect(store.getState().pageReveal).not.toBe(went);
    expect(shown()).toBe(true);
  });

  it('goes as Preview or Edit is chosen, so that mode shows, and stays for a write of the same mode', () => {
    store.setState({ mode: 'edit' });
    expect(shown()).toBe(true);
    actions.setMode('preview');
    expect(store.getState()).toMatchObject({ mode: 'preview', designVariations: null });
    store.setState({ designVariations: STAGE });
    expect(shown()).toBe(true);
    actions.setMode('edit');
    expect(store.getState()).toMatchObject({ mode: 'edit', designVariations: null });
  });

  it('goes as a component opens on the canvas, and as Component Studio opens on it, and stays for a change inside the studio', () => {
    store.setState({ definitionMode: { definitionId: card.id, returnPageId: home } });
    expect(stage()).toBeNull();
    // From editing it on its placement to the studio: the same component, another view.
    store.setState({ designVariations: STAGE });
    store.setState({ definitionMode: { definitionId: card.id, returnPageId: home, studio: { variants: {}, sample: 'defaults' } } });
    expect(stage()).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ definitionMode: { definitionId: card.id, returnPageId: home, studio: { variants: {}, sample: 'long' } } });
    expect(stage()).toEqual(STAGE);
    store.setState({ definitionMode: null });
    expect(stage()).toBeNull();
  });

  it('goes as a component’s studio is opened, the one under it included', () => {
    expect(actions.openComponentStudio(card.id)).toBe(true);
    expect(store.getState().definitionMode).toMatchObject({ definitionId: card.id, studio: expect.any(Object) });
    expect(stage()).toBeNull();
    store.setState({ designVariations: STAGE });
    expect(shown()).toBe(true);
    expect(actions.openComponentStudio(card.id)).toBe(true);
    expect(stage()).toBeNull();
  });

  it('goes as a collection’s layout opens, the one under it included, as it moves to another entry or to its index, and as it is left for a page', () => {
    actions.openLayout('posts', 'en_one');
    expect(store.getState().templateMode).toEqual({ collectionId: 'posts', entryId: 'en_one' });
    expect(stage()).toBeNull();
    store.setState({ designVariations: STAGE });
    // The same layout written again (a save) is no new view; opened again, it is brought forward.
    store.setState({ templateMode: { collectionId: 'posts', entryId: 'en_one' } });
    expect(stage()).toEqual(STAGE);
    actions.openLayout('posts', 'en_one');
    expect(stage()).toBeNull();
    // The layout's sample moved to another entry, or the index's layout.
    store.setState({ designVariations: STAGE });
    store.setState({ templateMode: { collectionId: 'posts', entryId: 'en_two' } });
    expect(stage()).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ templateMode: { collectionId: 'posts', entryId: null, archive: true } });
    expect(stage()).toBeNull();
    // Another page shown puts the layout away (the store's one view): the canvas shows a page again, not the layout.
    store.setState({ designVariations: STAGE });
    store.setState({ pageId: other });
    expect(store.getState()).toMatchObject({ templateMode: null, designVariations: null });
  });

  it('goes as the design is locked or unlocked, and stays for a save that leaves the lock as it was', () => {
    store.setState({ snapshot: { ...snapshot(), revision: 2 } });
    expect(shown()).toBe(true);
    store.setState({ snapshot: snapshot('content') });
    expect(stage()).toBeNull();
    store.setState({ designVariations: STAGE });
    store.setState({ snapshot: { ...snapshot('content'), revision: 3 } });
    expect(shown()).toBe(true);
    store.setState({ snapshot: snapshot() });
    expect(stage()).toBeNull();
  });

  it('never opens over a view the canvas changed to while the conversations were being read', async () => {
    const asked = async (meanwhile: () => void) => {
      store.setState({ designVariations: null });
      listed = null;
      const opened = actions.openDesignVariations();
      await vi.waitFor(() => expect(listed).not.toBeNull());
      meanwhile();
      listed!.resolve({ active: bold, list: [root, bold], revision: 0 });
      return opened;
    };
    expect(await asked(() => store.setState({ mode: 'preview' }))).toBe(false);
    expect(store.getState()).toMatchObject({ mode: 'preview', designVariations: null });
    // Nor over the editor viewed as another role, started meanwhile.
    expect(await asked(() => store.setState({ viewAs: { id: 'v1', opening: 'w1', role: 'copy-editor' } }))).toBe(false);
    expect(stage()).toBeNull();
    store.setState({ viewAs: null });
    // Asked for with the canvas as it stays, it opens.
    expect(await asked(() => undefined)).toBe(true);
    expect(shown()).toBe(true);
  });

  it('says how to make variations when the conversation has none to compare yet (#5432)', async () => {
    const said = async (meanwhile: Record<string, unknown>) => {
      store.setState({ designVariations: null, conversation: root, toasts: [], chatMode: 'edit', ...meanwhile });
      listed = null;
      const opened = actions.openDesignVariations();
      await vi.waitFor(() => expect(listed).not.toBeNull());
      listed!.resolve({ active: root, list: [root], revision: 0 });
      expect(await opened).toBe(false);
      expect(stage()).toBeNull();
      return store.getState().toasts.map((t: { text: string }) => t.text);
    };
    expect(await said({})).toEqual([
      'This conversation has no variations to compare yet. To make some, ask the AI for design directions, or use Try variations beside Send.'
    ]);
    // Try variations is offered in Edit mode only.
    expect(await said({ chatMode: 'ask' })).toEqual([
      'This conversation has no variations to compare yet. To make some, ask the AI for design directions, or use Try variations beside Send in Edit mode.'
    ]);
    // A project open read-only can't make any.
    expect(await said({ snapshot: { ...snapshot(), readOnly: { reason: 'Open elsewhere.' } } })).toEqual([
      'This conversation has no variations to compare yet.'
    ]);
  });
});

describe('The branches Design Variations remembers (#5434)', () => {
  it('keeps each family’s own, and only for the opening they were shown in', () => {
    actions.keepDesignVariationsSelection('w1', 'c_root', ['a', 'b', 'c', 'd']);
    actions.keepDesignVariationsSelection('w1', 'c_other', ['x', 'y']);
    expect(store.getState().designVariationsKept).toEqual({
      opening: 'w1',
      families: { c_root: ['a', 'b', 'c', 'd'], c_other: ['x', 'y'] }
    });
    actions.keepDesignVariationsSelection('w2', 'c_root', ['a', 'b']);
    expect(store.getState().designVariationsKept).toEqual({ opening: 'w2', families: { c_root: ['a', 'b'] } });
  });
});
