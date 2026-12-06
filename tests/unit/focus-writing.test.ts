/**
 * Focus writing mode in the article writer (#3028): a view over the panels that never changes them, entered only for an
 * article the writer shows, ended by leaving that article and by a panel asked for, and kept through the window's own
 * panel moves.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import type { EditorViewMenuSnapshot, ViewMenuAction } from '@shared/view-menu';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { focusWritingShown, focusWritingTarget } from '../../src/renderer/src/lib/focus-writing';

vi.stubGlobal('window', {
  builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } },
  // Wide: no panel gives way for want of room.
  innerWidth: 1800,
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});

const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => Record<string, any>;
  setState: (p: Record<string, any>) => void;
  layoutChange: (p: Record<string, any>) => void;
  toggleSidebar: () => void;
  toggleRightPanel: () => void;
  toggleFocusWriting: () => boolean;
};
const viewMenu = (await load('../../src/renderer/src/lib/view-menu')) as {
  editorViewMenuSnapshot: (s: Record<string, any>) => EditorViewMenuSnapshot | null;
  runViewMenuAction: (action: ViewMenuAction, target: string) => boolean;
};

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const OPENING = '/site#1';

function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_winter', title: 'Winter hours', publishedAt: '2026-11-14' },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      hasBody: false,
      route: '/team/',
      pages: { detail: true, archive: false }
    } as EditOperation,
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
  );
}

const spring = { collectionId: 'posts', entryId: 'en_spring' };
const snap = (state: ProjectState, workspaceKey = OPENING) =>
  ({ state, revision: 1, workspaceKey, conflicts: [] }) as unknown as ProjectSnapshot;

describe('which writer focus writing mode is offered in', () => {
  const state = blog();
  const writing = { screen: 'editor', workspace: 'posts', postView: 'write', mode: 'edit', post: spring, snapshot: snap(state) } as const;

  it('is the article the writer shows, in its opening', () => {
    expect(focusWritingTarget(writing)).toEqual({ opening: OPENING, post: spring });
    // Preview chosen while the writer saves: the writer still shows the article.
    expect(focusWritingTarget({ ...writing, mode: 'preview' })).toEqual({ opening: OPENING, post: spring });
  });

  it('is never a record’s form, a writer with nothing open, an article gone, the canvas, or the Welcome screen', () => {
    expect(focusWritingTarget({ ...writing, post: { collectionId: 'team', entryId: 'en_ana' } })).toBeNull();
    expect(focusWritingTarget({ ...writing, post: null })).toBeNull();
    expect(focusWritingTarget({ ...writing, post: { collectionId: 'posts', entryId: 'en_gone' } })).toBeNull();
    expect(focusWritingTarget({ ...writing, workspace: null })).toBeNull();
    expect(focusWritingTarget({ ...writing, postView: 'preview', mode: 'preview' })).toBeNull();
    expect(focusWritingTarget({ ...writing, screen: 'welcome' })).toBeNull();
  });

  it('shows only for the article and opening it was entered for', () => {
    const on = { ...writing, focusWriting: { opening: OPENING, post: spring } };
    expect(focusWritingShown(on)).toBe(true);
    expect(focusWritingShown({ ...on, focusWriting: null })).toBe(false);
    expect(focusWritingShown({ ...on, post: { collectionId: 'posts', entryId: 'en_winter' } })).toBe(false);
    expect(focusWritingShown({ ...on, snapshot: snap(state, '/site#2') })).toBe(false);
  });
});

describe('focus writing mode in the editor', () => {
  let state: ProjectState;

  beforeEach(() => {
    state = blog();
    store.setState({
      screen: 'editor',
      leaving: false,
      snapshot: snap(state),
      pageId: state.site.homePageId,
      modal: null,
      focusWriting: null,
      workspace: 'posts',
      leftTab: 'posts',
      rightTab: 'inspect',
      dockOpen: false,
      aiOpen: true,
      leftWidth: 300,
      rightWidth: 360,
      mode: 'edit',
      post: spring,
      postView: 'write',
      remote: { phase: 'idle' },
      remoteAi: null
    });
  });

  const panels = () => {
    const s = store.getState();
    return {
      leftTab: s.leftTab,
      workspace: s.workspace,
      dockOpen: s.dockOpen,
      aiOpen: s.aiOpen,
      rightTab: s.rightTab,
      leftWidth: s.leftWidth,
      rightWidth: s.rightWidth
    };
  };
  const shown = () => focusWritingShown(store.getState() as never);

  it('enters and leaves without touching a panel, so leaving shows exactly what showed before', () => {
    const before = panels();
    expect(store.toggleFocusWriting()).toBe(true);
    expect(shown()).toBe(true);
    expect(panels()).toEqual(before);
    expect(store.toggleFocusWriting()).toBe(false);
    expect(shown()).toBe(false);
    expect(store.getState().focusWriting).toBeNull();
    expect(panels()).toEqual(before);
  });

  it('does not start for a record’s form or a writer with nothing open', () => {
    store.setState({ post: { collectionId: 'team', entryId: 'en_ana' } });
    expect(store.toggleFocusWriting()).toBe(false);
    expect(store.getState().focusWriting).toBeNull();
    store.setState({ post: null });
    expect(store.toggleFocusWriting()).toBe(false);
    expect(store.getState().focusWriting).toBeNull();
  });

  it('stays while Preview waits for the writer’s save, and ends once the post’s preview shows', () => {
    store.toggleFocusWriting();
    store.setState({ mode: 'preview' });
    expect(shown()).toBe(true);
    store.setState({ postView: 'preview' });
    expect(store.getState().focusWriting).toBeNull();
    // Back to writing: the panels as they were, the mode not back on by itself.
    store.setState({ postView: 'write', mode: 'edit' });
    expect(shown()).toBe(false);
    expect(store.getState().focusWriting).toBeNull();
  });

  it.each([
    ['a page', { workspace: null }],
    ['the SEO view', { workspace: 'seo' }],
    ['Site settings', { workspace: 'site' }],
    ['another article', { post: { collectionId: 'posts', entryId: 'en_winter' } }],
    ['no article', { post: null }],
    ['the project closed', { screen: 'welcome' }],
    ['no project', { snapshot: null }],
    ['another opening of the same article', { snapshot: snap(blog(), '/site#2') }]
  ])('ends when the writer is left for %s', (_, change) => {
    store.toggleFocusWriting();
    expect(shown()).toBe(true);
    const before = panels();
    store.setState(change);
    expect(store.getState().focusWriting).toBeNull();
    // Leaving changed only what it named: the panels the mode hid are there as they were.
    const { workspace: _w, ...after } = panels();
    const { workspace: _b, ...was } = before;
    expect(after).toEqual(was);
  });

  it('ends when its article is deleted, so the writer’s recovery shows with the panels', () => {
    store.toggleFocusWriting();
    store.setState({ snapshot: snap(run(state, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' } as EditOperation)) });
    expect(store.getState().focusWriting).toBeNull();
  });

  it('shows a panel open under the mode when its toggle is asked for, rather than hiding it unseen', () => {
    store.setState({ aiOpen: false, dockOpen: true });
    expect(store.getState().dockOpen).toBe(true);
    store.toggleFocusWriting();
    expect(shown()).toBe(true);
    store.toggleRightPanel();
    expect(store.getState().focusWriting).toBeNull();
    // Shown, never toggled off out of sight.
    expect(store.getState().dockOpen).toBe(true);
    store.toggleFocusWriting();
    expect(viewMenu.runViewMenuAction('right-panel', OPENING)).toBe(true);
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().dockOpen).toBe(true);
  });

  it('ends for a panel asked for, which shows rather than toggling out of sight', () => {
    store.toggleFocusWriting();
    expect(shown()).toBe(true);
    // The sidebar is open under the mode: its toggle shows it, never hides it unseen.
    store.toggleSidebar();
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().leftTab).toBe('posts');
    expect(store.getState().workspace).toBe('posts');

    store.toggleFocusWriting();
    store.toggleRightPanel();
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().dockOpen).toBe(true);

    store.toggleFocusWriting();
    store.setState({ aiOpen: true });
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().aiOpen).toBe(true);
  });

  it('stays through the window’s own panel moves and through writes that keep it', () => {
    store.toggleFocusWriting();
    store.layoutChange({ aiOpen: false, dockOpen: true });
    expect(shown()).toBe(true);
    const s = store.getState();
    store.setState({ leftTab: null, focusWriting: s.focusWriting });
    expect(shown()).toBe(true);
  });

  it('leaves the View menu’s panels unchecked, and its choices show them', () => {
    store.toggleFocusWriting();
    expect(viewMenu.editorViewMenuSnapshot(store.getState())).toMatchObject({
      sidebar: false,
      rightPanel: false,
      ai: false,
      mode: 'other'
    });
    expect(viewMenu.runViewMenuAction('sidebar', OPENING)).toBe(true);
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().leftTab).toBe('posts');

    store.toggleFocusWriting();
    expect(viewMenu.runViewMenuAction('right-panel', OPENING)).toBe(true);
    expect(store.getState().focusWriting).toBeNull();
    expect(store.getState().dockOpen).toBe(true);
  });
});
