/**
 * The right panel steps aside for the SEO view and the post writer (#2899): they edit what they show themselves, so the
 * Inspector has nothing of theirs, and their tables and fields get its width. Leaving them brings the panel back as it
 * was, on the same tab. The author can still show it there (its toggle, Shift+Cmd/Ctrl+\), and that choice is kept. A
 * post previewed in the site is on the canvas, so the panel shows there as it does for a page.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  dockSteppedAside: boolean;
  rightTab: string;
  mode: string;
  postView: string;
}
type Patch = Record<string, unknown>;
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => Shown;
let setState: (patch: Patch) => void;
let leaveSeoView: () => void;
let layoutChange: (patch: Patch) => void;
let dockStepsAside: (before: Patch, p: Patch, o: { fresh: boolean; layout: boolean; compact: boolean }) => Patch;
const win = {
  builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } },
  innerWidth: 1728,
  addEventListener: () => {},
  removeEventListener: () => {}
};

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState, leaveSeoView, layoutChange, dockStepsAside } = await import(/* @vite-ignore */ STORE));
});

const spring = { collectionId: 'posts', entryId: 'en_spring' };
const about = { kind: 'page', pageId: 'pg_about' };
const dockKey = () => handleShortcut('\\', true, true);
const sidebarKey = () => handleShortcut('\\', true, false);
const dock = () => {
  const s = getState();
  return { open: s.dockOpen, aside: s.dockSteppedAside, tab: s.rightTab };
};

beforeEach(() => {
  win.innerWidth = 1728;
  setState({
    modal: null,
    leaving: false,
    mode: 'edit',
    post: null,
    postView: 'write',
    seoSubject: null,
    leftTab: 'pages',
    workspace: null,
    aiOpen: false,
    dockOpen: true,
    rightTab: 'inspect',
    definitionMode: null,
    templateMode: null
  });
});

const WORKSPACES = [
  ['the SEO view', { leftTab: 'seo', seoSubject: about }],
  ['the post writer', { leftTab: 'posts', post: spring, postView: 'write' }],
  // Site settings covers the canvas the same way (#2894).
  ['Site settings', { leftTab: 'site' }]
] as const;

for (const [name, enter] of WORKSPACES) {
  describe(`the right panel in ${name}`, () => {
    it('steps aside on entering, and comes back on leaving on the tab it showed', () => {
      setState({ rightTab: 'styles' });
      setState(enter);
      expect(dock()).toEqual({ open: false, aside: true, tab: 'styles' });
      // Hiding and showing the workspace's list keeps it waiting.
      sidebarKey();
      sidebarKey();
      expect(dock()).toMatchObject({ open: false, aside: true });
      setState({ leftTab: 'layers' });
      expect(getState().workspace).toBeNull();
      expect(dock()).toEqual({ open: true, aside: false, tab: 'styles' });
    });

    it('stays hidden on leaving when it was hidden on entering', () => {
      setState({ dockOpen: false, rightTab: 'styles' });
      setState(enter);
      expect(dock()).toMatchObject({ open: false, aside: false });
      setState({ leftTab: 'pages' });
      expect(dock()).toEqual({ open: false, aside: false, tab: 'styles' });
    });

    it('shows when the author asks for it inside the workspace, and stays as they leave it', () => {
      setState({ rightTab: 'styles' });
      setState(enter);
      dockKey();
      expect(dock()).toEqual({ open: true, aside: false, tab: 'styles' });
      expect(getState().workspace).toBe(enter.leftTab);
      setState({ leftTab: 'pages' });
      expect(dock()).toMatchObject({ open: true, aside: false, tab: 'styles' });
    });

    it('stays hidden on leaving when the author shows it and hides it again inside the workspace', () => {
      setState(enter);
      dockKey();
      dockKey();
      expect(dock()).toMatchObject({ open: false, aside: false });
      setState({ leftTab: 'pages' });
      expect(dock()).toMatchObject({ open: false, aside: false });
    });

    it('keeps waiting through a move the window’s room makes', () => {
      setState(enter);
      layoutChange({ dockOpen: false, aiOpen: false });
      expect(dock()).toMatchObject({ open: false, aside: true });
      setState({ leftTab: 'pages' });
      expect(dock()).toMatchObject({ open: true, aside: false });
    });
  });
}

describe('the right panel between workspaces', () => {
  it('stays aside from the SEO view into the writer, and comes back as the writer is left', () => {
    setState({ rightTab: 'styles' });
    setState({ leftTab: 'seo', seoSubject: about });
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    expect(dock()).toMatchObject({ open: false, aside: true });
    setState({ leftTab: 'assets' });
    expect(dock()).toEqual({ open: true, aside: false, tab: 'styles' });
  });

  it('comes back for a post previewed in the site, which is on the canvas, and steps aside again for the writer', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    expect(dock()).toMatchObject({ open: false, aside: true });
    // Preview in site: the post is on the canvas, as a page previewed is.
    setState({ postView: 'preview' });
    setState({ mode: 'preview' });
    expect(dock()).toMatchObject({ open: true, aside: false, tab: 'inspect' });
    // Back to writing.
    setState({ postView: 'write', leftTab: 'posts' });
    expect(dock()).toMatchObject({ open: false, aside: true });
  });

  it('is left by Escape out of the SEO view with the panel back', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'seo', seoSubject: about });
    handleShortcut('Escape', false, false);
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null, dockOpen: true, dockSteppedAside: false });
  });

  it('opens a project into the SEO view or the writer with the panel aside, whatever the last one showed', () => {
    for (const leftTab of ['seo', 'posts']) {
      setState({ leftTab: 'pages', dockOpen: false });
      setState({ screen: 'editor', leftTab, dockOpen: true, postView: 'write', mode: 'edit' });
      expect(dock()).toMatchObject({ open: false, aside: true });
      leaveSeoView();
      setState({ leftTab: 'pages' });
      expect(dock()).toMatchObject({ open: true, aside: false });
    }
  });
});

describe('the right panel aside and the AI column (#3008)', () => {
  it.each([1100, 1728])('keeps the AI column where it shows at %ipx, with no panel owed that never stepped aside', (width) => {
    win.innerWidth = width;
    setState({ rightTab: 'styles' });
    setState({ aiOpen: true });
    expect(dock()).toMatchObject({ open: false, aside: false });
    setState({ leftTab: 'seo', seoSubject: about });
    expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false, dockSteppedAside: false });
    leaveSeoView();
    expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false, dockSteppedAside: false });
    // Hidden, the AI brings nothing back in its place.
    setState({ aiOpen: false });
    expect(dock()).toEqual({ open: false, aside: false, tab: 'styles' });
  });

  it.each([1100, 1728])('gives the panel back on leaving at %ipx, unless the AI opened meanwhile holds the right side', (width) => {
    win.innerWidth = width;
    setState({ rightTab: 'styles' });
    setState({ leftTab: 'seo', seoSubject: about });
    expect(dock()).toMatchObject({ open: false, aside: true });
    setState({ aiOpen: true });
    expect(dock()).toMatchObject({ open: false, aside: true });
    leaveSeoView();
    expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false, dockSteppedAside: false });
    setState({ aiOpen: false });
    expect(dock()).toEqual({ open: false, aside: false, tab: 'styles' });
    // The AI shown and hidden again inside the view leaves the panel owed, and leaving gives it back.
    setState({ dockOpen: true });
    setState({ leftTab: 'seo', seoSubject: about });
    setState({ aiOpen: true });
    setState({ aiOpen: false });
    leaveSeoView();
    expect(getState()).toMatchObject({ aiOpen: false, dockOpen: true, dockSteppedAside: false, rightTab: 'styles' });
  });

  it('brings the panel forward in the AI column’s place inside every workspace', () => {
    for (const [, enter] of WORKSPACES) {
      setState({ leftTab: 'pages', aiOpen: true });
      setState(enter);
      expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false });
      dockKey();
      expect(getState()).toMatchObject({ aiOpen: false, dockOpen: true });
    }
  });

  it('leaves the list asked for its room in a one-panel window, owing no panel the window brings back later', () => {
    win.innerWidth = 800;
    setState({ leftTab: null, dockOpen: true });
    setState({ leftTab: 'seo' });
    expect(getState()).toMatchObject({ leftTab: 'seo', dockOpen: false, dockSteppedAside: true });
    setState({ leftTab: 'pages' });
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null, dockOpen: false, dockSteppedAside: false });
    win.innerWidth = 1600;
    setState({ leftTab: 'layers' });
    expect(getState()).toMatchObject({ leftTab: 'layers', dockOpen: false, dockSteppedAside: false });
  });

  it('comes back for a post previewed from the writer in a one-panel window, taking the slot its list had', () => {
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    expect(dock()).toMatchObject({ open: false, aside: true });
    win.innerWidth = 800;
    // Preview in site asks for no list: the preview's Inspector, with its way back to writing, has the one slot.
    setState({ postView: 'preview' });
    setState({ mode: 'preview' });
    expect(getState()).toMatchObject({ leftTab: null, dockOpen: true, dockSteppedAside: false });
    // Back to writing brings the Posts list back, and the panel steps aside again.
    setState({ postView: 'write', leftTab: 'posts' });
    expect(getState()).toMatchObject({ leftTab: 'posts', dockOpen: false, dockSteppedAside: true });
  });
});

describe('dockStepsAside', () => {
  const page = {
    workspace: null,
    postView: 'write',
    mode: 'edit',
    post: null,
    leftTab: 'pages',
    dockOpen: true,
    dockSteppedAside: false,
    aiOpen: false
  };
  const seo = { ...page, workspace: 'seo', leftTab: 'seo', dockOpen: false, dockSteppedAside: true };
  const o = { fresh: false, layout: false, compact: false };

  it('puts a showing panel aside on entering, and none the AI column holds the place of', () => {
    expect(dockStepsAside(page, { workspace: 'seo' }, o)).toEqual({ workspace: 'seo', dockOpen: false, dockSteppedAside: true });
    expect(dockStepsAside({ ...page, dockOpen: false, aiOpen: true }, { workspace: 'seo' }, o)).toEqual({
      workspace: 'seo',
      dockSteppedAside: false
    });
    expect(dockStepsAside({ ...page, dockOpen: false }, { workspace: 'seo' }, o)).toEqual({ workspace: 'seo', dockSteppedAside: false });
  });

  it('keeps an author’s dock asked for on the way in or out', () => {
    expect(dockStepsAside(page, { workspace: 'seo', dockOpen: true }, o)).toEqual({
      workspace: 'seo',
      dockOpen: true,
      dockSteppedAside: false
    });
    expect(dockStepsAside(seo, { workspace: null, leftTab: 'layers', dockOpen: false }, o)).toEqual({
      workspace: null,
      leftTab: 'layers',
      dockOpen: false,
      dockSteppedAside: false
    });
  });

  it('gives it back on leaving, unless the AI column holds the right side', () => {
    expect(dockStepsAside(seo, { workspace: null }, o)).toEqual({ workspace: null, dockOpen: true, dockSteppedAside: false });
    expect(dockStepsAside({ ...seo, aiOpen: true }, { workspace: null }, o)).toEqual({ workspace: null, dockSteppedAside: false });
    expect(dockStepsAside({ ...seo, aiOpen: true }, { workspace: null, aiOpen: false }, o)).toEqual({
      workspace: null,
      aiOpen: false,
      dockOpen: true,
      dockSteppedAside: false
    });
  });

  it('owes the panel no more when a one-panel window gives a list asked for on leaving its room', () => {
    expect(dockStepsAside(seo, { workspace: null, leftTab: 'pages' }, { ...o, compact: true })).toEqual({
      workspace: null,
      leftTab: 'pages',
      dockSteppedAside: false
    });
    expect(dockStepsAside(seo, { workspace: null, leftTab: null }, { ...o, compact: true })).toEqual({
      workspace: null,
      leftTab: null,
      dockOpen: true,
      dockSteppedAside: false
    });
    const owed = { ...page, dockOpen: false, dockSteppedAside: true };
    // Nothing else on the page gives it back: only the author.
    expect(dockStepsAside(owed, { mode: 'preview' }, o)).toEqual({ mode: 'preview' });
    expect(dockStepsAside(owed, { dockOpen: false }, { ...o, layout: true })).toEqual({ dockOpen: false });
    expect(dockStepsAside(owed, { dockOpen: false }, o)).toEqual({ dockOpen: false, dockSteppedAside: false });
  });

  // Assets widened over the canvas (#5228) covers it as a workspace does: the Inspector has nothing in sight to inspect.
  const assets = { ...page, leftTab: 'assets', assetsExpanded: null, snapshot: { workspaceKey: 'w1' } };
  const wide = { ...assets, assetsExpanded: 'w1', dockOpen: false, dockSteppedAside: true };

  it('puts the panel aside as Assets widens over the canvas, and gives it back as Assets goes back to the sidebar (#5228)', () => {
    expect(dockStepsAside(assets, { assetsExpanded: 'w1' }, o)).toEqual({ assetsExpanded: 'w1', dockOpen: false, dockSteppedAside: true });
    // Widened in another opening than the one on screen, it covers nothing.
    expect(dockStepsAside(assets, { assetsExpanded: 'w2' }, o)).toEqual({ assetsExpanded: 'w2' });
    expect(dockStepsAside(wide, { assetsExpanded: null }, o)).toEqual({ assetsExpanded: null, dockOpen: true, dockSteppedAside: false });
    // The Assets tab closing (another tab, or the sidebar hidden) puts it back too.
    expect(dockStepsAside(wide, { leftTab: 'layers', assetsExpanded: null }, o)).toEqual({
      leftTab: 'layers',
      assetsExpanded: null,
      dockOpen: true,
      dockSteppedAside: false
    });
    // The AI column holding the right side by then keeps it.
    expect(dockStepsAside({ ...wide, aiOpen: true }, { assetsExpanded: null }, o)).toEqual({
      assetsExpanded: null,
      dockSteppedAside: false
    });
  });

  it('owes the panel no more when Assets, back in a one-panel window’s sidebar, keeps its room (#5228)', () => {
    // An image's details open in the narrow Assets: the dock coming back would take the one panel's room from them.
    expect(dockStepsAside(wide, { assetsExpanded: null }, { ...o, compact: true })).toEqual({
      assetsExpanded: null,
      dockSteppedAside: false
    });
    // The sidebar hidden gives the room back to the dock.
    expect(dockStepsAside(wide, { leftTab: null, assetsExpanded: null }, { ...o, compact: true })).toEqual({
      leftTab: null,
      assetsExpanded: null,
      dockOpen: true,
      dockSteppedAside: false
    });
  });

  it('treats a project opening as a start, not a return', () => {
    expect(dockStepsAside(seo, { screen: 'editor', workspace: 'seo', dockOpen: true }, { ...o, fresh: true })).toEqual({
      screen: 'editor',
      workspace: 'seo',
      dockOpen: false,
      dockSteppedAside: true
    });
    expect(dockStepsAside(seo, { screen: 'editor', workspace: null, dockOpen: true }, { ...o, fresh: true })).toEqual({
      screen: 'editor',
      workspace: null,
      dockOpen: true,
      dockSteppedAside: false
    });
    // Opened with the AI column, the right panel never showed: no panel is owed for leaving the view (#3008, App).
    expect(dockStepsAside(seo, { screen: 'editor', workspace: 'seo', aiOpen: true, dockOpen: false }, { ...o, fresh: true })).toEqual({
      screen: 'editor',
      workspace: 'seo',
      aiOpen: true,
      dockOpen: false,
      dockSteppedAside: false
    });
  });
});
