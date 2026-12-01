/**
 * The centre's workspace is its own state (#2886): hiding the sidebar, showing it again, or bringing the right panel
 * forward in a one-panel window never leaves the SEO view or the post writer. Leaving is explicit: another list,
 * Escape, Edit or Preview in the toolbar, or the open list's own rail button.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const ACTIONS = '../../src/renderer/src/lib/actions';
const WORKSPACE = '../../src/renderer/src/lib/workspace';
const SESSION = '../../src/renderer/src/lib/remote-session';
const POSTS = '../../src/renderer/src/lib/posts';

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  dockOpen: boolean;
  rightTab: string;
  mode: string;
  postView: string;
  post: { collectionId: string; entryId: string } | null;
  seoSubject: unknown;
  chatContextEnabled: { scope: string };
  chatTargetSite: string | null;
}
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => Shown;
let setState: (patch: Record<string, unknown>) => void;
let leaveSeoView: () => void;
let chooseMode: (choice: 'edit' | 'preview' | 'seo') => void;
let activeWorkspace: (s: Shown) => string | null;
let waitingPreview: (s: Shown & { workspaceKey: string }, askedIn: string) => string;
let guestViewRefused: (s: { leftTab: string | null; workspace: string | null }, role: string | null) => boolean;
const win = { builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } }, innerWidth: 1600, addEventListener: () => {}, removeEventListener: () => {} };

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState, leaveSeoView } = await import(/* @vite-ignore */ STORE));
  ({ chooseMode } = await import(/* @vite-ignore */ ACTIONS));
  ({ activeWorkspace } = await import(/* @vite-ignore */ WORKSPACE));
  ({ guestViewRefused } = await import(/* @vite-ignore */ SESSION));
  ({ waitingPreview } = await import(/* @vite-ignore */ POSTS));
});

const spring = { collectionId: 'posts', entryId: 'en_spring' };
const about = { kind: 'page', pageId: 'pg_about' };
const sidebarKey = () => handleShortcut('\\', true, false);
const dockKey = () => handleShortcut('\\', true, true);
const centre = () => activeWorkspace(getState());

beforeEach(() => {
  win.innerWidth = 1600;
  setState({ modal: null, leaving: false, mode: 'edit', post: null, postView: 'write', seoSubject: null, leftTab: 'pages', dockOpen: true, rightTab: 'inspect', definitionMode: null, templateMode: null });
});

describe('the SEO view through the sidebar’s changes', () => {
  it('stays on its document while Cmd/Ctrl+\\ hides its list, and shows that list again, not Pages', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'seo', seoSubject: about });
    expect(sidebarKey()).toBe(true);
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'seo', seoSubject: about });
    expect(centre()).toBe('seo');
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: 'seo', workspace: 'seo', seoSubject: about });
    // Hidden again, Close (as Escape on the overview) still goes back to the panel the view replaced.
    sidebarKey();
    leaveSeoView();
    expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null });
    expect(centre()).toBeNull();
  });

  it('is left by Escape with its list hidden: the document first, then the view', () => {
    setState({ leftTab: 'assets' });
    setState({ leftTab: 'seo', seoSubject: about });
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'seo' });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'seo', seoSubject: null });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'assets', workspace: null });
  });

  it('is left by Edit or Preview in the toolbar with its list hidden, back on the panel it replaced', () => {
    for (const choice of ['edit', 'preview'] as const) {
      setState({ mode: 'edit', leftTab: 'layers' });
      setState({ leftTab: 'seo' });
      sidebarKey();
      expect(getState()).toMatchObject({ leftTab: null, workspace: 'seo' });
      chooseMode(choice);
      expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null, mode: choice });
    }
  });

  it('is left by another list or by its own rail button, never by hiding the sidebar', () => {
    setState({ leftTab: 'seo' });
    setState({ leftTab: null });
    expect(centre()).toBe('seo');
    // Another list chosen from the rail, with the sidebar hidden or shown.
    setState({ leftTab: 'insert' });
    expect(getState()).toMatchObject({ leftTab: 'insert', workspace: null });
    // The open SEO list's own rail button hides it and leaves the view.
    setState({ leftTab: 'seo' });
    setState({ leftTab: null, workspace: null });
    expect(centre()).toBeNull();
  });

  it('keeps what the next AI message is about while its list is hidden and shown', () => {
    setState({ leftTab: 'seo', seoSubject: about });
    setState({ chatContextEnabled: { ...getState().chatContextEnabled, scope: 'page' } });
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: null, chatContextEnabled: { scope: 'page' } });
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: 'seo', chatContextEnabled: { scope: 'page' } });
    // Leaving the view is another view: the scope starts from the selection again.
    leaveSeoView();
    expect(getState().chatContextEnabled.scope).toBe('selection');
  });
});

describe('the post writer through the sidebar’s changes', () => {
  it('stays on its post while Cmd/Ctrl+\\ hides the Posts list, and shows that list again', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    expect(centre()).toBe('write');
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'posts', post: spring });
    expect(centre()).toBe('write');
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: 'posts', workspace: 'posts', post: spring });
  });

  it('comes back when the SEO view opened over it with its list hidden is left', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'posts' });
    setState({ leftTab: 'seo' });
    expect(centre()).toBe('seo');
    leaveSeoView();
    expect(getState()).toMatchObject({ leftTab: 'posts', workspace: 'posts', post: spring });
    expect(centre()).toBe('write');
  });
});

describe('what else holds through the sidebar’s changes', () => {
  it('keeps a Preview waiting on the writer’s save while the Posts list is hidden, and undoes it once the writer is left', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write', mode: 'preview' });
    sidebarKey();
    const fate = () => waitingPreview({ ...getState(), workspaceKey: 'w#1' }, 'w#1');
    expect(fate()).toBe('waits');
    setState({ leftTab: 'layers' });
    expect(fate()).toBe('undone');
  });

  it('keeps Whole site chosen while a workspace’s list is hidden and shown, and lets it go on another panel', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    setState({ chatTargetSite: 'posts/en_spring' });
    sidebarKey();
    sidebarKey();
    expect(getState()).toMatchObject({ leftTab: 'posts', chatTargetSite: 'posts/en_spring' });
    setState({ leftTab: 'layers' });
    expect(getState().chatTargetSite).toBeNull();
    // Outside a workspace, hiding the sidebar is another panel, as before.
    setState({ chatTargetSite: 'posts/en_spring' });
    sidebarKey();
    expect(getState().chatTargetSite).toBeNull();
  });

  it('goes back to Pages from an SEO view a project opens with, not the panel another project left', () => {
    setState({ leftTab: 'posts' });
    // A recent project's card draws its saved layout first, then its snapshot arrives.
    setState({ leftTab: 'seo' });
    setState({ screen: 'editor', leftTab: 'seo' });
    leaveSeoView();
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null });
  });
});

describe('the right panel brought forward in a one-panel window', () => {
  for (const [name, enter, shown] of [
    ['the SEO view', { leftTab: 'seo', seoSubject: about }, 'seo'],
    ['the writer', { leftTab: 'posts', post: spring, postView: 'write' }, 'write']
  ] as const) {
    for (const rightTab of ['inspect', 'chat'] as const) {
      it(`leaves ${name} in place when the ${rightTab === 'chat' ? 'AI' : 'Inspector'} opens`, () => {
        win.innerWidth = 800;
        setState({ dockOpen: false, rightTab: 'inspect' });
        setState(enter);
        expect(getState()).toMatchObject({ leftTab: enter.leftTab, dockOpen: false });
        setState({ dockOpen: true, rightTab });
        expect(getState()).toMatchObject({ leftTab: null, dockOpen: true, rightTab, workspace: enter.leftTab });
        expect(centre()).toBe(shown);
        // Its list brought back gives it the room again: the right panel goes, the workspace stays.
        sidebarKey();
        expect(getState()).toMatchObject({ leftTab: enter.leftTab, dockOpen: false, workspace: enter.leftTab });
      });
    }

    it(`leaves ${name} in place when Shift+Cmd/Ctrl+\\ opens the right panel`, () => {
      win.innerWidth = 800;
      setState({ dockOpen: false });
      setState(enter);
      expect(getState()).toMatchObject({ leftTab: enter.leftTab, dockOpen: false });
      dockKey();
      expect(getState()).toMatchObject({ leftTab: null, dockOpen: true });
      expect(centre()).toBe(shown);
    });
  }

  it('lets a destination that asks for a list and the right panel together leave the workspace', () => {
    win.innerWidth = 800;
    setState({ dockOpen: false });
    setState({ leftTab: 'seo' });
    expect(centre()).toBe('seo');
    // Asked for Layers beside the Inspector: the window has room for one, but the SEO view is still left.
    setState({ leftTab: 'layers', dockOpen: true });
    expect(getState()).toMatchObject({ leftTab: null, dockOpen: true, workspace: null });
    expect(centre()).toBeNull();
  });
});

describe('a live-session guest’s workspaces', () => {
  it('keeps the SEO view and the writer a collaborator or copy editor has, with their lists hidden or shown', () => {
    for (const role of ['collaborator', 'copy-editor'])
      for (const workspace of ['seo', 'posts']) {
        expect(guestViewRefused({ leftTab: workspace, workspace }, role)).toBe(false);
        expect(guestViewRefused({ leftTab: null, workspace }, role)).toBe(false);
      }
  });

  it('refuses a viewer the SEO view and the writer held with their lists hidden, as with them shown', () => {
    for (const workspace of ['seo', 'posts']) {
      expect(guestViewRefused({ leftTab: workspace, workspace }, 'viewer')).toBe(true);
      expect(guestViewRefused({ leftTab: null, workspace }, 'viewer')).toBe(true);
    }
    expect(guestViewRefused({ leftTab: null, workspace: null }, 'viewer')).toBe(false);
    expect(guestViewRefused({ leftTab: 'layers', workspace: null }, 'viewer')).toBe(false);
    // A list of the host's alone is refused whatever the centre holds.
    expect(guestViewRefused({ leftTab: 'assets', workspace: null }, 'viewer')).toBe(true);
    // Put back on Pages, the workspace goes with the list.
    setState({ leftTab: 'seo' });
    setState({ leftTab: null });
    setState({ leftTab: 'pages' });
    expect(guestViewRefused(getState(), 'viewer')).toBe(false);
  });
});
