/**
 * On a laptop the sidebar and the Inspector together leave the page too small to judge (#6781). Hide sidebar and fit page
 * puts the sidebar's list away as a view and fits the page beside the Inspector, giving back the list and the zoom as it
 * ends; Insert in a cramped window puts the Inspector aside until it closes. Neither changes the author's saved layout.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';

const saved: Record<string, unknown>[] = [];
const win = {
  builder: {
    project: {
      saveLocalState: async (p: Record<string, unknown>) => {
        saved.push(p);
      }
    },
    platform: 'darwin'
  },
  innerWidth: 1280,
  addEventListener: () => undefined,
  removeEventListener: () => undefined
};
vi.stubGlobal('window', win);
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store & {
  togglePageRoom: () => boolean;
  toggleSidebar: () => void;
  setZoom: (z: number | 'fit') => void;
  leaveSeoView: () => void;
};
const actions = (await load('../../src/renderer/src/lib/actions')) as { setMode: (mode: 'edit' | 'preview') => void };
const commands = (await load('../../src/renderer/src/lib/canvas-commands')) as { runCanvasCommand: (c: string) => boolean };
const room = (await load('../../src/renderer/src/lib/page-room')) as {
  pageRoomHelps: (s: Record<string, unknown>, w: number) => boolean;
  pageRoomOffered: (s: Record<string, unknown>) => boolean;
  pageRoomShown: (s: Record<string, unknown>) => boolean;
  fitWith: (w: number, viewport: number, prefs: { left: number | null; right: number | null }) => number;
};
const { chosenLeftTab } = (await load('../../src/renderer/src/lib/preview-panels')) as {
  chosenLeftTab: (s: Record<string, unknown>) => string | null;
};

const panels = () => {
  const s = store.getState();
  return { leftTab: s.leftTab, dockOpen: s.dockOpen, zoom: s.zoom };
};

beforeEach(() => {
  win.innerWidth = 1280;
  saved.length = 0;
  const state = structuredClone(createStarterState('business', 'Room', false)) as ProjectState;
  store.setState({ screen: 'welcome', previewPanels: null, pageRoom: null, insertTookDock: false });
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state, revision: 1, workspaceKey: 'w1' } as unknown as ProjectSnapshot,
    pageId: state.site.homePageId,
    mode: 'edit',
    workspace: null,
    leftTab: 'layers',
    rightTab: 'inspect',
    dockOpen: true,
    aiOpen: false,
    leftWidth: 260,
    rightWidth: 320,
    viewport: 1280,
    zoom: 1,
    compareSizes: false,
    runStatus: null,
    remoteAi: null,
    post: null,
    postView: 'write',
    selection: null,
    definitionMode: null,
    templateMode: null,
    designVariations: null,
    componentPreview: null,
    assetsExpanded: null,
    focusWriting: null,
    modal: null
  });
  saved.length = 0;
});

describe('Hide sidebar and fit page', () => {
  it('puts the list away at Fit, saves neither, and gives back the list and the zoom', () => {
    expect(store.togglePageRoom()).toBe(true);
    expect(panels()).toEqual({ leftTab: null, dockOpen: true, zoom: 'fit' });
    expect(room.pageRoomShown(store.getState())).toBe(true);
    // The author's list is still Layers, and the temporary Fit is never the project's zoom.
    expect(chosenLeftTab(store.getState())).toBe('layers');
    expect(saved.some((p) => 'zoom' in p)).toBe(false);
    expect(store.togglePageRoom()).toBe(true);
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, zoom: 1 });
    expect(store.getState().pageRoom).toBeNull();
  });

  it('ends as a list is asked for, which shows instead', () => {
    store.togglePageRoom();
    store.setState({ leftTab: 'insert' });
    expect(store.getState().pageRoom).toBeNull();
    expect(store.getState().leftTab).toBe('insert');
    expect(store.getState().zoom).toBe(1);
  });

  it('gives back its own list to ⌘\\, not Pages', () => {
    store.togglePageRoom();
    store.toggleSidebar();
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, zoom: 1 });
  });

  it('keeps a zoom the author chose meanwhile, and an explicit Fit', () => {
    store.togglePageRoom();
    store.setZoom(0.75);
    store.togglePageRoom();
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, zoom: 0.75 });

    store.togglePageRoom();
    commands.runCanvasCommand('zoom-fit');
    store.togglePageRoom();
    expect(store.getState().zoom).toBe('fit');
  });

  it('shows the selection again however it ends', () => {
    store.setState({ selection: { owner: { kind: 'page', id: 'p' }, instancePath: [], nodeId: 'n' } });
    const before = store.getState().showSelection;
    store.togglePageRoom();
    store.setState({ leftTab: 'layers' });
    expect(store.getState().showSelection).toBe(before + 2);
  });

  it('gives the list back to Preview, which puts it away and gives it back', () => {
    store.togglePageRoom();
    actions.setMode('preview');
    expect(store.getState().pageRoom).toBeNull();
    expect(store.getState().leftTab).toBeNull();
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, zoom: 1 });
  });

  it('is offered only with a list beside the page in Edit', () => {
    expect(room.pageRoomOffered(store.getState())).toBe(true);
    store.setState({ leftTab: null });
    expect(room.pageRoomOffered(store.getState())).toBe(false);
    expect(commands.runCanvasCommand('page-room')).toBe(false);
    store.setState({ leftTab: 'layers', mode: 'preview' });
    expect(room.pageRoomOffered(store.getState())).toBe(false);
  });

  it('helps where the panels leave the page under half its size, unrounded and at any zoom', () => {
    const s = { leftTab: 'layers', dockOpen: true, aiOpen: false, leftWidth: 260, rightWidth: 320, viewport: 1280 };
    expect(room.fitWith(1280, 1280, { left: 260, right: 320 })).toBeCloseTo(584 / 1280);
    expect(room.pageRoomHelps(s, 1280)).toBe(true);
    // Zoom names 1366's Fit 50%, but it is 49.5%.
    expect(room.pageRoomHelps(s, 1366)).toBe(true);
    expect(room.pageRoomHelps(s, 1680)).toBe(false);
    // A phone's width fits whole beside both panels.
    expect(room.pageRoomHelps({ ...s, viewport: 390 }, 1280)).toBe(false);
    expect(room.pageRoomHelps({ ...s, compareSizes: true }, 1280)).toBe(false);
  });
});

describe('Insert in a cramped window', () => {
  beforeEach(() => {
    win.innerWidth = 1152;
    store.setState({ zoom: 'fit' });
  });

  it('puts the Inspector aside while sections are chosen, and gives it back as Insert closes', () => {
    store.setState({ leftTab: 'insert' });
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: false, zoom: 'fit' });
    expect(store.getState().insertTookDock).toBe(true);
    // More room would bring the Inspector back and shrink the page.
    expect(room.pageRoomOffered(store.getState())).toBe(false);
    store.setState({ leftTab: 'layers' });
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, zoom: 'fit' });
    expect(store.getState().insertTookDock).toBe(false);
  });

  it('leaves the Inspector to the author once they show or hide it', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ dockOpen: true });
    expect(store.getState().insertTookDock).toBe(false);
    store.setState({ leftTab: 'layers' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('keeps both panels in a roomy window or at a zoom of the author’s own', () => {
    win.innerWidth = 1680;
    store.setState({ leftTab: 'insert' });
    expect(store.getState().dockOpen).toBe(true);
    store.setState({ leftTab: 'layers' });
    win.innerWidth = 1152;
    store.setState({ zoom: 1 });
    store.setState({ leftTab: 'insert' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('hands its claim to the SEO view, and takes it again as the view returns to Insert', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ leftTab: 'seo' });
    expect(store.getState().dockOpen).toBe(false);
    expect(store.getState().dockSteppedAside).toBe(true);
    store.leaveSeoView();
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: false, zoom: 'fit' });
    store.setState({ leftTab: 'layers' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('keeps its claim through Preview, which gives back the panels as they were', () => {
    store.setState({ leftTab: 'insert' });
    actions.setMode('preview');
    expect(store.getState().dockOpen).toBe(false);
    // The canvas measured again under Preview is no closing of Insert.
    store.setState({ fitScale: 71 });
    expect(store.getState().dockOpen).toBe(false);
    expect(store.getState().insertTookDock).toBe(true);
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: false, zoom: 'fit' });
    expect(store.getState().insertTookDock).toBe(true);
    store.setState({ leftTab: 'layers' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('gives Insert back from Hide sidebar and fit page with the Inspector the author brought back', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ dockOpen: true });
    expect(store.togglePageRoom()).toBe(true);
    expect(panels()).toEqual({ leftTab: null, dockOpen: true, zoom: 'fit' });
    store.togglePageRoom();
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: true, zoom: 'fit' });
    expect(store.getState().insertTookDock).toBe(false);
  });

  it('keeps its claim through Compare sizes, which leaves room for one side panel', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ compareSizes: true });
    store.setState({ compareSizes: false });
    expect(store.getState().insertTookDock).toBe(true);
    store.setState({ leftTab: 'layers' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('steps the Inspector aside again as Site settings or the SEO view gives Insert back', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ leftTab: 'site' });
    store.setState({ leftTab: 'insert' });
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: false, zoom: 'fit' });
    expect(store.getState().insertTookDock).toBe(true);
    store.setState({ leftTab: 'seo' });
    store.setState({ leftTab: 'insert' });
    expect(store.getState().dockOpen).toBe(false);
    store.setState({ leftTab: 'layers' });
    expect(store.getState().dockOpen).toBe(true);
  });

  it('keeps an Inspector the author asks for as Insert comes back', () => {
    store.setState({ leftTab: 'insert' });
    store.setState({ leftTab: 'site' });
    store.setState({ leftTab: 'insert', dockOpen: true });
    expect(panels()).toEqual({ leftTab: 'insert', dockOpen: true, zoom: 'fit' });
  });
});
