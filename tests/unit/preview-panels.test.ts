/**
 * Site Preview gives the canvas the window's width (#4051): entering it puts the sidebar and the right side's panel
 * away, and Edit gives them back as they were. A panel the author opens or closes meanwhile is their choice and stays,
 * the AI column stays while a request runs, and Component Studio's Preview keeps its Inspector beside the component.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { splitHero } from './fixtures/definition-tools-designs';

const win = {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  innerWidth: 1728,
  addEventListener: () => undefined,
  removeEventListener: () => undefined
};
vi.stubGlobal('window', win);
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store & { layoutChange: (p: Record<string, unknown>) => void };
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  openComponentStudio: (id: string) => boolean;
  setMode: (mode: 'edit' | 'preview') => void;
};
const { chosenLeftTab } = (await load('../../src/renderer/src/lib/preview-panels')) as {
  chosenLeftTab: (s: Record<string, unknown>) => string | null;
};

let def: ReturnType<typeof splitHero>;

const panels = () => {
  const s = store.getState();
  return { leftTab: s.leftTab, dockOpen: s.dockOpen, aiOpen: s.aiOpen };
};

beforeEach(() => {
  win.innerWidth = 1728;
  const state = structuredClone(createStarterState('business', 'Panels', false)) as ProjectState;
  def = splitHero();
  def.owner = 'project';
  state.components[def.id] = def;
  store.setState({ screen: 'welcome', previewPanels: null });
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
    runStatus: null,
    post: null,
    postView: 'write',
    selection: null,
    previewReturn: null,
    definitionMode: null,
    templateMode: null,
    modal: null
  });
});

describe('site Preview and the editor panels', () => {
  it('puts both side panels away, and Edit gives them back as they were', () => {
    actions.setMode('preview');
    expect(panels()).toEqual({ leftTab: null, dockOpen: false, aiOpen: false });
    // What the author last chose for the sidebar is still the list Preview put away: that is what is saved.
    expect(chosenLeftTab(store.getState())).toBe('layers');
    // Choosing Preview again while previewing keeps what it put away.
    actions.setMode('preview');
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, aiOpen: false });
    expect(store.getState().previewPanels).toBeNull();
  });

  it('gives the AI column back when it held the right side', () => {
    store.setState({ aiOpen: true, dockOpen: false });
    actions.setMode('preview');
    expect(panels()).toEqual({ leftTab: null, dockOpen: false, aiOpen: false });
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: false, aiOpen: true });
  });

  it('keeps a panel the author opens while previewing, and a side they close stays closed', () => {
    actions.setMode('preview');
    store.setState({ leftTab: 'pages' });
    expect(chosenLeftTab(store.getState())).toBe('pages');
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'pages', dockOpen: true, aiOpen: false });

    actions.setMode('preview');
    store.setState({ dockOpen: true });
    store.setState({ dockOpen: false });
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'pages', dockOpen: false, aiOpen: false });
  });

  it('keeps the AI column while a request runs or waits on a question', () => {
    store.setState({ aiOpen: true, dockOpen: false, runStatus: 'awaiting-input' });
    actions.setMode('preview');
    expect(panels()).toEqual({ leftTab: null, dockOpen: false, aiOpen: true });
    store.setState({ runStatus: null });
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: false, aiOpen: true });
  });

  it('takes no move of the window for a choice of the author', () => {
    actions.setMode('preview');
    store.layoutChange({ aiOpen: false });
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, aiOpen: false });
  });

  it('owes nothing to another project, or to this one opened again', () => {
    actions.setMode('preview');
    store.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', dockOpen: false });
    expect(store.getState().previewPanels).toBeNull();
    expect(panels()).toEqual({ leftTab: 'pages', dockOpen: false, aiOpen: false });
  });

  it('keeps the right side in a one-panel window, without bringing the sidebar over it', () => {
    win.innerWidth = 900;
    store.setState({ leftTab: null, dockOpen: true });
    actions.setMode('preview');
    expect(panels()).toEqual({ leftTab: null, dockOpen: false, aiOpen: false });
    actions.setMode('edit');
    expect(panels()).toEqual({ leftTab: null, dockOpen: true, aiOpen: false });
  });

  it('gives a post previewed from the writer the width too, and the writer still has the dock owed', () => {
    store.setState({ leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write' });
    expect(store.getState()).toMatchObject({ dockOpen: false, dockSteppedAside: true });
    store.setState({ postView: 'preview' });
    store.setState({ mode: 'preview' });
    expect(panels()).toEqual({ leftTab: null, dockOpen: false, aiOpen: false });
    // Back to writing: the Posts list, with the dock still aside for the writer.
    store.setState({ postView: 'write', leftTab: 'posts', mode: 'edit' });
    expect(store.getState()).toMatchObject({ leftTab: 'posts', dockOpen: false, dockSteppedAside: true, previewPanels: null });
    store.setState({ leftTab: 'layers' });
    expect(panels()).toEqual({ leftTab: 'layers', dockOpen: true, aiOpen: false });
  });

  it('leaves Component Studio as it was: its Inspector belongs beside the preview', () => {
    expect(actions.openComponentStudio(def.id)).toBe(true);
    store.setState({ dockOpen: true, rightTab: 'inspect' });
    const before = panels();
    actions.setMode('preview');
    expect(store.getState().definitionMode?.studio).toBeTruthy();
    expect(panels()).toEqual(before);
    expect(store.getState().previewPanels).toBeNull();
    actions.setMode('edit');
    expect(panels()).toEqual(before);
  });
});
