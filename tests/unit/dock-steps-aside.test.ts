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
  dockYielded: boolean;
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
let dockStepsAside: (before: Patch, p: Patch, o: { fresh: boolean; layout: boolean; room: boolean; compact: boolean }) => Patch;
const win = { builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } }, innerWidth: 1728, addEventListener: () => {}, removeEventListener: () => {} };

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
  return { open: s.dockOpen, aside: s.dockSteppedAside, yielded: s.dockYielded, tab: s.rightTab };
};

beforeEach(() => {
  win.innerWidth = 1728;
  setState({ modal: null, leaving: false, mode: 'edit', post: null, postView: 'write', seoSubject: null, leftTab: 'pages', workspace: null, aiOpen: false, dockOpen: true, dockYielded: false, rightTab: 'inspect', definitionMode: null, templateMode: null });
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
      expect(dock()).toEqual({ open: false, aside: true, yielded: false, tab: 'styles' });
      // Hiding and showing the workspace's list keeps it waiting.
      sidebarKey();
      sidebarKey();
      expect(dock()).toMatchObject({ open: false, aside: true });
      setState({ leftTab: 'layers' });
      expect(getState().workspace).toBeNull();
      expect(dock()).toEqual({ open: true, aside: false, yielded: false, tab: 'styles' });
    });

    it('stays hidden on leaving when it was hidden on entering', () => {
      setState({ dockOpen: false, rightTab: 'project' });
      setState(enter);
      expect(dock()).toMatchObject({ open: false, aside: false });
      setState({ leftTab: 'pages' });
      expect(dock()).toEqual({ open: false, aside: false, yielded: false, tab: 'project' });
    });

    it('shows when the author asks for it inside the workspace, and stays as they leave it', () => {
      setState({ rightTab: 'styles' });
      setState(enter);
      dockKey();
      expect(dock()).toEqual({ open: true, aside: false, yielded: false, tab: 'styles' });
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
    setState({ rightTab: 'project' });
    setState({ leftTab: 'seo', seoSubject: about });
    setState({ leftTab: 'posts', post: spring, postView: 'write' });
    expect(dock()).toMatchObject({ open: false, aside: true });
    setState({ leftTab: 'assets' });
    expect(dock()).toEqual({ open: true, aside: false, yielded: false, tab: 'project' });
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
      setState({ screen: 'editor', leftTab, dockOpen: true, dockYielded: false, postView: 'write', mode: 'edit' });
      expect(dock()).toMatchObject({ open: false, aside: true });
      leaveSeoView();
      setState({ leftTab: 'pages' });
      expect(dock()).toMatchObject({ open: true, aside: false });
    }
  });
});

describe('the right panel aside beside the AI column', () => {
  it('stays hidden as the AI is hidden in a window without room for both, and is put away for the AI on leaving', () => {
    win.innerWidth = 1100;
    setState({ rightTab: 'styles' });
    setState({ aiOpen: true });
    expect(dock()).toMatchObject({ open: false, yielded: true });
    setState({ leftTab: 'seo', seoSubject: about });
    expect(dock()).toMatchObject({ open: false, aside: true, yielded: false });
    // The AI hidden and shown again inside the view brings no panel with it.
    setState({ aiOpen: false });
    expect(dock()).toMatchObject({ open: false, aside: true });
    setState({ aiOpen: true });
    expect(dock()).toMatchObject({ open: false, aside: true });
    // Left with the AI showing: the panel is the AI's to give back, on its tab.
    leaveSeoView();
    expect(getState().aiOpen).toBe(true);
    expect(dock()).toEqual({ open: false, aside: false, yielded: true, tab: 'styles' });
    setState({ aiOpen: false });
    expect(dock()).toEqual({ open: true, aside: false, yielded: false, tab: 'styles' });
  });

  it('keeps the AI column open in both workspaces, beside a panel the author shows', () => {
    for (const [, enter] of WORKSPACES) {
      setState({ leftTab: 'pages', aiOpen: true, dockOpen: true });
      setState(enter);
      expect(getState()).toMatchObject({ aiOpen: true, dockOpen: false, dockSteppedAside: true });
      dockKey();
      expect(getState()).toMatchObject({ aiOpen: true, dockOpen: true });
    }
  });

  it('leaves the list asked for its room in a one-panel window', () => {
    win.innerWidth = 800;
    setState({ leftTab: null, dockOpen: true });
    setState({ leftTab: 'seo' });
    expect(getState()).toMatchObject({ leftTab: 'seo', dockOpen: false });
    setState({ leftTab: 'pages' });
    // Still owed: the window given room for both brings it back (Editor), as does the author's own toggle now.
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null, dockOpen: false, dockSteppedAside: true });
    // Entering a workspace again keeps it owed, and leaving with room for it gives it back.
    setState({ leftTab: 'seo' });
    expect(getState()).toMatchObject({ dockOpen: false, dockSteppedAside: true });
    win.innerWidth = 1600;
    setState({ leftTab: 'layers' });
    expect(getState()).toMatchObject({ leftTab: 'layers', dockOpen: true, dockSteppedAside: false });
  });

  it('lets the author’s own toggle settle a panel still owed from a one-panel window', () => {
    win.innerWidth = 800;
    setState({ leftTab: null, dockOpen: true });
    setState({ leftTab: 'seo' });
    setState({ leftTab: 'pages' });
    expect(getState()).toMatchObject({ dockOpen: false, dockSteppedAside: true });
    dockKey();
    expect(getState()).toMatchObject({ dockOpen: true, dockSteppedAside: false });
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
  const page = { workspace: null, postView: 'write', mode: 'edit', post: null, leftTab: 'pages', dockOpen: true, dockYielded: false, dockSteppedAside: false, aiOpen: false };
  const seo = { ...page, workspace: 'seo', leftTab: 'seo', dockOpen: false, dockSteppedAside: true };
  const o = { fresh: false, layout: false, room: true, compact: false };

  it('puts a showing panel, or one put away for the AI, aside on entering', () => {
    expect(dockStepsAside(page, { workspace: 'seo' }, o)).toEqual({ workspace: 'seo', dockOpen: false, dockYielded: false, dockSteppedAside: true });
    expect(dockStepsAside({ ...page, dockOpen: false, dockYielded: true, aiOpen: true }, { workspace: 'seo' }, o)).toEqual({ workspace: 'seo', dockOpen: false, dockYielded: false, dockSteppedAside: true });
    expect(dockStepsAside({ ...page, dockOpen: false }, { workspace: 'seo' }, o)).toEqual({ workspace: 'seo', dockSteppedAside: false });
  });

  it('keeps an author’s dock asked for on the way in or out', () => {
    expect(dockStepsAside(page, { workspace: 'seo', dockOpen: true }, o)).toEqual({ workspace: 'seo', dockOpen: true, dockSteppedAside: false });
    expect(dockStepsAside(seo, { workspace: null, leftTab: 'layers', dockOpen: false }, o)).toEqual({ workspace: null, leftTab: 'layers', dockOpen: false, dockSteppedAside: false });
  });

  it('gives it back on leaving, put away for the AI where both do not fit', () => {
    expect(dockStepsAside(seo, { workspace: null }, o)).toEqual({ workspace: null, dockOpen: true, dockSteppedAside: false });
    expect(dockStepsAside({ ...seo, aiOpen: true }, { workspace: null }, { ...o, room: false })).toEqual({ workspace: null, dockYielded: true, dockSteppedAside: false });
    expect(dockStepsAside({ ...seo, aiOpen: true }, { workspace: null, aiOpen: false }, { ...o, room: false })).toEqual({ workspace: null, aiOpen: false, dockOpen: true, dockSteppedAside: false });
  });

  it('keeps the panel owed when a one-panel window gives a list asked for on leaving its room', () => {
    expect(dockStepsAside(seo, { workspace: null, leftTab: 'pages' }, { ...o, compact: true })).toEqual({ workspace: null, leftTab: 'pages' });
    expect(dockStepsAside(seo, { workspace: null, leftTab: null }, { ...o, compact: true })).toEqual({ workspace: null, leftTab: null, dockOpen: true, dockSteppedAside: false });
    const owed = { ...page, dockOpen: false, dockSteppedAside: true };
    // Nothing else on the page gives it back: only the room for both (Editor), or the author.
    expect(dockStepsAside(owed, { mode: 'preview' }, o)).toEqual({ mode: 'preview' });
    expect(dockStepsAside(owed, { dockOpen: false }, { ...o, layout: true })).toEqual({ dockOpen: false });
    expect(dockStepsAside(owed, { dockOpen: false }, o)).toEqual({ dockOpen: false, dockSteppedAside: false });
  });

  it('treats a project opening as a start, not a return', () => {
    expect(dockStepsAside(seo, { screen: 'editor', workspace: 'seo', dockOpen: true, dockYielded: false }, { ...o, fresh: true })).toEqual({ screen: 'editor', workspace: 'seo', dockOpen: false, dockYielded: false, dockSteppedAside: true });
    expect(dockStepsAside(seo, { screen: 'editor', workspace: null, dockOpen: true }, { ...o, fresh: true })).toEqual({ screen: 'editor', workspace: null, dockOpen: true, dockSteppedAside: false });
  });
});
