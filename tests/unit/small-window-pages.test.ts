/**
 * In a window under 1360px, an edit that brings a right panel forward gives the canvas the Pages list's width, and
 * closing that panel gives the list back (#5214). A pick that opens no right panel (text typed over on the page) leaves
 * the list, and the page, where they are.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';

const win = {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  innerWidth: 1280,
  addEventListener: () => undefined,
  removeEventListener: () => undefined
};
vi.stubGlobal('window', win);
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const actions = (await load('../../src/renderer/src/lib/actions')) as { setMode: (mode: 'edit' | 'preview') => void };
const rail = (await load('../../src/renderer/src/lib/right-rail')) as {
  clickPickPanel: (s: Record<string, unknown>, onText?: boolean) => Record<string, unknown> | null;
};
const smallWindow = (await load('../../src/renderer/src/lib/small-window-pages')) as {
  followSmallWindowEdits: () => () => void;
  keepingPages: (move: () => void) => void;
};

let ref: Record<string, unknown>;
let stop: () => void = () => undefined;

/** A pick on the page as the canvas makes it: the selection, then what it asks of the right side. */
function pick(onText: boolean) {
  store.setState({ selection: ref });
  const panel = rail.clickPickPanel(store.getState(), onText);
  if (panel) store.setState(panel);
}

const left = () => store.getState().leftTab;

beforeEach(() => {
  win.innerWidth = 1280;
  const state = structuredClone(createStarterState('business', 'Small', false)) as ProjectState;
  const pageId = state.site.homePageId;
  ref = { owner: { kind: 'page', id: pageId }, instancePath: [], nodeId: state.pages[pageId]!.rootIds[0] };
  store.setState({ screen: 'welcome', previewPanels: null });
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state, revision: 1, workspaceKey: 'w1' } as unknown as ProjectSnapshot,
    pageId,
    mode: 'edit',
    workspace: null,
    leftTab: 'pages',
    rightTab: 'inspect',
    dockOpen: false,
    aiOpen: false,
    dockAwaitsPick: true,
    runStatus: null,
    remoteAi: null,
    post: null,
    postView: 'write',
    selection: null,
    previewReturn: null,
    definitionMode: null,
    templateMode: null,
    modal: null
  });
  stop = smallWindow.followSmallWindowEdits();
});

afterEach(() => stop());

describe('the Pages list in a small window', () => {
  it('stays open for a pick on text that leaves the right panel waiting', () => {
    pick(true);
    expect(store.getState().dockOpen).toBe(false);
    expect(left()).toBe('pages');
  });

  it('stays open for a pick while the right side is hidden', () => {
    store.setState({ dockAwaitsPick: false });
    pick(false);
    expect(store.getState().dockOpen).toBe(false);
    expect(left()).toBe('pages');
  });

  it('gives its room to the right panel a pick brings forward, and comes back when that panel closes', () => {
    pick(false);
    expect(store.getState().dockOpen).toBe(true);
    expect(left()).toBe(null);
    store.setState({ dockOpen: false });
    expect(left()).toBe('pages');
  });

  it('comes back when the AI column the selection opened with closes', () => {
    store.setState({ aiOpen: true, dockAwaitsPick: false });
    pick(false);
    expect(left()).toBe(null);
    store.setState({ aiOpen: false });
    expect(left()).toBe('pages');
  });

  it('stays away while AI turned off in Settings swaps the dock in for the AI column', () => {
    const settings = store.getState().settings;
    store.setState({ aiOpen: true, dockAwaitsPick: false });
    pick(false);
    expect(left()).toBe(null);
    try {
      store.setState({ settings: { ...settings, ai: { ...settings?.ai, enabled: false } } });
      expect(left()).toBe(null);
      store.setState({ dockOpen: true });
      expect(left()).toBe(null);
      store.setState({ dockOpen: false });
      expect(left()).toBe('pages');
    } finally {
      store.setState({ settings });
    }
  });

  it('gives its room to a right panel opened after a pick on text, and comes back when it closes', () => {
    pick(true);
    expect(left()).toBe('pages');
    store.setState({ dockOpen: true });
    expect(left()).toBe(null);
    store.setState({ dockOpen: false });
    expect(left()).toBe('pages');
  });

  it('stays as the author left the sidebar when the right panel closes', () => {
    pick(false);
    expect(left()).toBe(null);
    store.setState({ leftTab: 'layers' });
    store.setState({ leftTab: null });
    store.setState({ dockOpen: false });
    expect(left()).toBe(null);
  });

  it('is not given back by Site Preview putting the right panel away', () => {
    pick(false);
    actions.setMode('preview');
    expect(left()).toBe(null);
    actions.setMode('edit');
    expect(store.getState().dockOpen).toBe(true);
    expect(left()).toBe(null);
    store.setState({ dockOpen: false });
    expect(left()).toBe('pages');
  });

  it('is not given back over the SEO view chosen while previewing', () => {
    pick(false);
    actions.setMode('preview');
    store.setState({ leftTab: 'seo' });
    expect(store.getState().workspace).toBe('seo');
    store.setState({ leftTab: null });
    store.setState({ dockOpen: true });
    store.setState({ dockOpen: false });
    expect(left()).toBe(null);
    expect(store.getState().workspace).toBe('seo');
  });

  it('stays open for another project opening with a selection and the AI column', () => {
    pick(true);
    const snapshot = store.getState().snapshot;
    store.setState({ snapshot: { ...snapshot, workspaceKey: 'w2' }, selection: { ...ref }, aiOpen: true });
    expect(left()).toBe('pages');
  });

  it('stays open in a wide window, and for a move made from the Pages view', () => {
    smallWindow.keepingPages(() => store.setState({ selection: ref, dockOpen: true }));
    expect(left()).toBe('pages');
    store.setState({ selection: null, dockOpen: false });
    win.innerWidth = 1440;
    pick(false);
    expect(left()).toBe('pages');
  });

  it('closes again for the next edit after coming back', () => {
    pick(false);
    store.setState({ dockOpen: false });
    expect(left()).toBe('pages');
    store.setState({ selection: null });
    store.setState({ selection: ref, dockOpen: true });
    expect(left()).toBe(null);
  });
});
