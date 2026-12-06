/**
 * Preview inside Component Studio (#2206): the component stays on its own, to be used as a visitor would, and Edit
 * comes back to it as it was left. Preview of anything else (a post from the writer) still leaves the studio.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { splitHero } from './fixtures/definition-tools-designs';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined }, platform: 'darwin' },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

type Store = { getState: () => Record<string, any>; setState: (p: Record<string, unknown>) => void };
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as Store;
const actions = (await load('../../src/renderer/src/lib/actions')) as {
  openComponentStudio: (id: string) => boolean;
  setStudioView: (patch: Record<string, unknown>) => void;
  setMode: (mode: 'edit' | 'preview') => void;
  leaveStudio: () => void;
  leaveStudioToEdit: () => void;
};

let home: string;
let def: ReturnType<typeof splitHero>;

beforeEach(() => {
  const state = structuredClone(createStarterState('business', 'Studio', false)) as ProjectState;
  def = splitHero();
  def.owner = 'project';
  state.components[def.id] = def;
  home = state.site.homePageId;
  store.setState({
    screen: 'editor',
    leaving: false,
    snapshot: { state, revision: 1, workspaceKey: 'w1' } as unknown as ProjectSnapshot,
    pageId: home,
    mode: 'edit',
    leftTab: 'pages',
    post: null,
    postView: 'write',
    selection: null,
    previewReturn: null,
    definitionMode: null,
    templateMode: null,
    modal: null
  });
  expect(actions.openComponentStudio(def.id)).toBe(true);
});

const part = (): ElementRef => ({
  owner: { kind: 'component', id: def.id },
  instancePath: [],
  nodeId: (def as { tree: { rootIds: string[] } }).tree.rootIds[0]
});

describe('Preview in Component Studio', () => {
  it('keeps the component open as it was shown, and Edit returns to what was selected', () => {
    actions.setStudioView({ sample: 'long', variants: { tone: 'inverse' }, states: { open: true } });
    const chosen: ElementRef = {
      ...part(),
      nodeId: Object.values(def.parts)
        .map((p) => p.nodeId)
        .find((id) => id !== part().nodeId)!
    };
    store.setState({ selection: chosen });
    const studio = store.getState().definitionMode;
    actions.setMode('preview');
    expect(store.getState()).toMatchObject({ mode: 'preview', selection: null, pageId: home });
    expect(store.getState().definitionMode).toEqual(studio);
    // The preview bar still works while previewing, to try another sample live.
    actions.setStudioView({ sample: 'empty' });
    expect(store.getState().definitionMode.studio.sample).toBe('empty');
    actions.setMode('edit');
    expect(store.getState()).toMatchObject({
      mode: 'edit',
      selection: chosen,
      definitionMode: { definitionId: def.id, studio: { sample: 'empty', variants: { tone: 'inverse' }, states: { open: true } } }
    });
  });

  it('keeps it open from the toolbar, also once the SEO view over it is left', () => {
    actions.setMode('preview');
    expect(store.getState().definitionMode?.studio).toBeTruthy();
    actions.setMode('edit');
    store.setState({ leftTab: 'seo' });
    (store as unknown as { leaveSeoView: () => void }).leaveSeoView();
    actions.setMode('preview');
    expect(store.getState().mode).toBe('preview');
    expect(store.getState().definitionMode?.studio).toBeTruthy();
  });

  it('ends the studio when the Posts workspace is what gets previewed', () => {
    store.setState({ leftTab: 'posts', postView: 'write' });
    actions.setMode('preview');
    expect(store.getState()).toMatchObject({ mode: 'preview', definitionMode: null, pageId: home });
  });

  it('is left, for the page it was opened from, when the site is what gets previewed', () => {
    store.setState({
      pageId: 'elsewhere',
      selection: part(),
      previewReturn: { pageId: home, ref: part(), revision: 1, definitionId: def.id }
    });
    actions.leaveStudio();
    expect(store.getState()).toMatchObject({ definitionMode: null, pageId: home, selection: null, previewReturn: null });
  });

  it('is done from Preview by going back to editing the page', () => {
    actions.setMode('preview');
    actions.leaveStudioToEdit();
    expect(store.getState()).toMatchObject({ mode: 'edit', definitionMode: null, pageId: home, selection: null });
  });
});
