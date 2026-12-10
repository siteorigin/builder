/**
 * The Assets panel's views and its widened mode (#4637): Grid, List or Compact is kept per project (Grid when none is,
 * or the stored value is not a view), a List row's name keeps its extension whole for middle truncation, and the panel
 * widened over the canvas goes back to the sidebar as the Assets tab closes or the project changes, and covers the canvas
 * from the editor's shortcuts while it shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import {
  assetsExpandedShown,
  beforeAssetsCollapse,
  pageCanvasCovered,
  listFileName,
  middleParts,
  rememberAssetView,
  rememberedAssetView
} from '../../src/renderer/src/lib/asset-view';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, String(v)),
  removeItem: (k: string) => void kept.delete(k)
});
vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  innerWidth: 1600
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const editor = (await load('../../src/renderer/src/Editor')) as {
  handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
};
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  selectPage: (pageId: string, target?: unknown) => void;
  pageOutOfSight: (s: unknown, pageId: string) => boolean;
  openSiteStyles: () => void;
};
const canvasCommands = (await load('../../src/renderer/src/lib/canvas-commands')) as {
  runCanvasCommand: (command: string) => boolean;
};
const viewMenu = (await load('../../src/renderer/src/lib/view-menu')) as {
  editorViewMenuSnapshot: (s: unknown) => { mode: string } | null;
  runViewMenuAction: (action: string, target: string) => boolean;
};
const previewControl = (await load('../../src/renderer/src/lib/preview-control')) as {
  applyPreviewControl: (req: { pageId?: string }) => unknown;
};

afterEach(() => kept.clear());

describe('the view kept per project', () => {
  it('starts in Grid, and keeps each project’s own view', () => {
    expect(rememberedAssetView('p1')).toBe('grid');
    rememberAssetView('p1', 'list');
    rememberAssetView('p2', 'compact');
    expect(rememberedAssetView('p1')).toBe('list');
    expect(rememberedAssetView('p2')).toBe('compact');
    // Grid is the default, so it is kept by keeping nothing.
    rememberAssetView('p1', 'grid');
    expect(rememberedAssetView('p1')).toBe('grid');
    expect([...kept.keys()]).toEqual(['siteorigin.assets.view.p2']);
  });

  it('reads anything else kept as Grid, and keeps nothing for a project without an ID', () => {
    kept.set('siteorigin.assets.view.p1', 'tiles');
    expect(rememberedAssetView('p1')).toBe('grid');
    rememberAssetView('', 'list');
    expect(rememberedAssetView('')).toBe('grid');
    expect(kept.size).toBe(1);
  });

  it('opens in Grid when storage refuses', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => undefined
    });
    try {
      expect(() => rememberAssetView('p1', 'list')).not.toThrow();
      expect(rememberedAssetView('p1')).toBe('grid');
    } finally {
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void kept.set(k, String(v)),
        removeItem: (k: string) => void kept.delete(k)
      });
    }
  });
});

describe('a List row’s name', () => {
  it('is the image’s name with its stored file’s extension, once', () => {
    expect(listFileName('Harbour at dawn', 'static/assets/a1b2.jpg')).toEqual({ stem: 'Harbour at dawn', ext: '.jpg' });
    // A name that already ends with it is not given it twice, whatever its case.
    expect(listFileName('logo.PNG', 'static/assets/x.png')).toEqual({ stem: 'logo', ext: '.png' });
    // A converted picture shows the format it is stored in now.
    expect(listFileName('holiday.heic', 'static/assets/x.webp')).toEqual({ stem: 'holiday.heic', ext: '.webp' });
    expect(listFileName('Readme', 'static/assets/noext')).toEqual({ stem: 'Readme', ext: '' });
    expect(listFileName('.png', 'static/assets/x.png')).toEqual({ stem: '.png', ext: '.png' });
  });

  it('keeps its ending and extension whole, and gives the rest to the part that is cut', () => {
    expect(middleParts('Team offsite photo 1100', '.jpg')).toEqual({ head: 'Team offsite phot', tail: 'o 1100.jpg' });
    expect(middleParts('logo', '.svg')).toEqual({ head: '', tail: 'logo.svg' });
    const { head, tail } = middleParts('brand selects 03', '.png');
    expect(head + tail).toBe('brand selects 03.png');
    expect(tail.endsWith('s 03.png')).toBe(true);
    // A character made of two code units (an emoji) is never split between the parts.
    expect(middleParts('Trip😀12345', '.png')).toEqual({ head: 'Trip', tail: '😀12345.png' });
    expect(middleParts('ab', '.png', 1)).toEqual({ head: 'a', tail: 'b.png' });
  });
});

describe('Assets widened over the canvas', () => {
  beforeEach(() => {
    const state = createStarterState('blank', 'Wide', false);
    store.setState({
      screen: 'editor',
      leaving: false,
      snapshot: { state, revision: 1, workspaceKey: 'w1', readOnly: null } as unknown as ProjectSnapshot,
      pageId: state.site.homePageId,
      mode: 'edit',
      leftTab: 'assets',
      workspace: null,
      post: null,
      selection: null,
      modal: null,
      definitionMode: null,
      templateMode: null,
      pagePlaces: {},
      assetsExpanded: null
    });
  });

  it('shows only in the opening it was asked in, with the Assets tab open', () => {
    store.setState({ assetsExpanded: 'w1' });
    expect(assetsExpandedShown(store.getState() as never)).toBe(true);
    expect(assetsExpandedShown({ assetsExpanded: 'w1', leftTab: 'assets', snapshot: { workspaceKey: 'w2' } })).toBe(false);
    expect(assetsExpandedShown({ assetsExpanded: 'w1', leftTab: 'pages', snapshot: { workspaceKey: 'w1' } })).toBe(false);
  });

  it('goes back to the sidebar as the tab closes, the sidebar hides or another project opens, and stays there', () => {
    store.setState({ assetsExpanded: 'w1' });
    store.setState({ leftTab: 'layers' });
    expect(store.getState().assetsExpanded).toBeNull();
    store.setState({ leftTab: 'assets' });
    expect(assetsExpandedShown(store.getState() as never)).toBe(false);

    store.setState({ assetsExpanded: 'w1' });
    store.setState({ leftTab: null });
    expect(store.getState().assetsExpanded).toBeNull();

    store.setState({ leftTab: 'assets', assetsExpanded: 'w1' });
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'w2' } });
    expect(store.getState().assetsExpanded).toBeNull();

    // Closing the project.
    const snap = store.getState().snapshot;
    store.setState({ assetsExpanded: 'w2' });
    store.setState({ snapshot: null });
    expect(store.getState().assetsExpanded).toBeNull();
    store.setState({ snapshot: snap });

    // An update about something else leaves it as it is.
    store.setState({ snapshot: { ...store.getState().snapshot, workspaceKey: 'w1' }, assetsExpanded: 'w1' });
    store.setState({ viewport: 900 });
    expect(store.getState().leftTab).toBe('assets');
    expect(store.getState().assetsExpanded).toBe('w1');
  });

  it('goes back to the sidebar as another page is chosen or the editing mode changes, so that canvas shows', () => {
    store.setState({ assetsExpanded: 'w1' });
    store.setState({ pageId: store.getState().pageId });
    expect(store.getState().assetsExpanded).toBe('w1');
    store.setState({ pageId: 'another-page' });
    expect(store.getState().assetsExpanded).toBeNull();
    store.setState({ assetsExpanded: 'w1' });
    store.setState({ mode: 'preview' });
    expect(store.getState().assetsExpanded).toBeNull();
  });

  it('counts as the canvas covered, as a workspace over it does (#5228)', () => {
    expect(pageCanvasCovered(store.getState() as never)).toBe(false);
    store.setState({ assetsExpanded: 'w1' });
    expect(pageCanvasCovered(store.getState() as never)).toBe(true);
    store.setState({ assetsExpanded: null, leftTab: 'seo' });
    expect(pageCanvasCovered(store.getState() as never)).toBe(true);
  });

  it('puts the Inspector aside while it shows, and back as it goes, a page change included (#5228)', () => {
    store.setState({ dockOpen: true, dockSteppedAside: false, aiOpen: false, rightTab: 'inspect' });
    store.setState({ assetsExpanded: 'w1' });
    expect(store.getState()).toMatchObject({ dockOpen: false, dockSteppedAside: true });
    store.setState({ pageId: 'another-page' });
    expect(store.getState()).toMatchObject({ assetsExpanded: null, dockOpen: true, dockSteppedAside: false, rightTab: 'inspect' });
  });

  it('goes back to the sidebar for the page under it chosen again, from the Project menu or the Command menu (#5228)', () => {
    // A site with sections on its home page, so there is a place to open at.
    const state = createStarterState('business', 'Studio', false);
    const home = state.site.homePageId;
    store.setState({ snapshot: { ...store.getState().snapshot, state }, pageId: home });
    const nodeId = state.pages[home].rootIds.at(-1);
    expect(nodeId).toBeTruthy();
    const place = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
    store.setState({ assetsExpanded: 'w1', selection: null, pagePlaces: { [home]: place } });
    expect(actions.pageOutOfSight(store.getState(), home)).toBe(true);
    actions.selectPage(home);
    expect(store.getState()).toMatchObject({ pageId: home, assetsExpanded: null, leftTab: 'assets' });
    // The page was out of sight, so it opens at its place, as from any view over the canvas.
    expect(store.getState().selection).toEqual(place);
    expect(actions.pageOutOfSight(store.getState(), home)).toBe(false);
  });

  it('goes back to the sidebar as the AI asks to show the page under it (#5228)', () => {
    const home = store.getState().pageId;
    store.setState({ assetsExpanded: 'w1' });
    previewControl.applyPreviewControl({ pageId: home });
    expect(store.getState().assetsExpanded).toBeNull();
  });

  it('goes back to the sidebar as a component opens on the canvas, and stays for a change inside it (#5228)', () => {
    const home = store.getState().pageId;
    const definitionId = Object.keys(store.getState().snapshot.state.components)[0] ?? 'c1';
    store.setState({ assetsExpanded: 'w1' });
    store.setState({ definitionMode: { definitionId, returnPageId: home } });
    expect(store.getState().assetsExpanded).toBeNull();
    store.setState({ assetsExpanded: 'w1' });
    store.setState({ definitionMode: { definitionId, returnPageId: home, studio: {} } });
    expect(store.getState().assetsExpanded).toBe('w1');
    store.setState({ definitionMode: null });
    expect(store.getState().assetsExpanded).toBeNull();
  });

  it('goes back to the sidebar as Site styles open from the right rail (#5228)', () => {
    store.setState({ assetsExpanded: 'w1', dockOpen: false, rightTab: 'inspect' });
    actions.openSiteStyles();
    expect(store.getState()).toMatchObject({ assetsExpanded: null, dockOpen: true, rightTab: 'styles' });
  });

  it('takes no zoom or mode key for the canvas under it, from the keys or the View menu (#5228)', () => {
    store.setState({ zoom: 1, assetsExpanded: 'w1' });
    expect(canvasCommands.runCanvasCommand('zoom-in')).toBe(false);
    expect(canvasCommands.runCanvasCommand('switch-mode')).toBe(false);
    expect(store.getState()).toMatchObject({ zoom: 1, mode: 'edit', assetsExpanded: 'w1' });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('other');
    expect(viewMenu.runViewMenuAction('preview', 'w1')).toBe(false);
    expect(store.getState()).toMatchObject({ mode: 'edit', assetsExpanded: 'w1' });
    store.setState({ assetsExpanded: null });
    expect(viewMenu.editorViewMenuSnapshot(store.getState())?.mode).toBe('edit');
  });

  it('keeps the page under it out of reach of the keys that change what is selected, and leaves on Escape', () => {
    const state = store.getState().snapshot.state;
    const nodeId = Object.keys(state.pages[state.site.homePageId].tree?.nodes ?? {})[0] ?? 'n1';
    store.setState({ selection: { owner: { kind: 'page', id: state.site.homePageId }, nodeId } });
    store.setState({ assetsExpanded: 'w1' });
    // Delete removes nothing under it, and Escape puts Assets back in the sidebar with the selection kept.
    editor.handleShortcut('Delete', false, false);
    expect(store.getState().selection?.nodeId).toBe(nodeId);
    // The panel is asked first, so it keeps its picture in view.
    const kept = vi.fn();
    const stop = beforeAssetsCollapse(kept);
    expect(editor.handleShortcut('Escape', false, false)).toBe(true);
    stop();
    expect(kept).toHaveBeenCalledTimes(1);
    expect(store.getState().assetsExpanded).toBeNull();
    expect(store.getState().selection?.nodeId).toBe(nodeId);
  });
});
