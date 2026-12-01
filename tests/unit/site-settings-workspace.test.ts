/**
 * The Site settings workspace (#2894): opened from the rail like the SEO view, it takes the centre of the window over
 * the page, which waits under it untouched. Escape and another rail item leave it, back to where it was opened from;
 * a live session's guest has it only where the role had Site details before, and Content mode offers only its Project
 * group (#2897), which no guest ever has.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const WORKSPACE = '../../src/renderer/src/lib/workspace';
const SESSION = '../../src/renderer/src/lib/remote-session';
const SITE_SETTINGS = '../../src/renderer/src/lib/site-settings';
const ACTIONS = '../../src/renderer/src/lib/actions';

type Role = 'viewer' | 'collaborator' | 'copy-editor';
interface Shown {
  leftTab: string | null;
  workspace: string | null;
  pageId: string | null;
  selection: unknown;
  seoSubject: unknown;
  toasts: Array<{ text: string }>;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
  post: null;
}
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => Shown;
let setState: (patch: Record<string, unknown>) => void;
let leaveSeoView: () => void;
let leaveSiteSettings: () => void;
let activeWorkspace: (s: Shown) => string | null;
let canvasCovered: (w: string | null) => boolean;
let railSelection: (s: Shown) => string | null;
let guestViewRefused: (s: { leftTab: string | null; workspace: string | null }, role: Role | null) => boolean;
let guestReaches: (dest: { kind: 'site'; field: string }, role: Role, state: unknown) => boolean;
let guestCommand: (id: string, role: Role, writable: boolean) => boolean;
let siteSettingsOffered: (s?: unknown) => boolean;
let siteSettingsGroups: (s?: unknown) => string[];
let openSiteSettings: (field?: string | null, opts?: { group?: string; control?: string }) => boolean;
let openProjectSettings: (field?: string | null) => boolean;
let openSiteStyles: () => void;
const frames: Array<() => void> = [];
const win = { builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } }, innerWidth: 1600, addEventListener: () => {}, removeEventListener: () => {} };

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState, leaveSeoView, leaveSiteSettings } = await import(/* @vite-ignore */ STORE));
  ({ activeWorkspace, canvasCovered, railSelection } = await import(/* @vite-ignore */ WORKSPACE));
  ({ guestViewRefused, guestReaches, guestCommand } = await import(/* @vite-ignore */ SESSION));
  ({ siteSettingsOffered, siteSettingsGroups, openSiteSettings, openProjectSettings } = await import(/* @vite-ignore */ SITE_SETTINGS));
  ({ openSiteStyles } = await import(/* @vite-ignore */ ACTIONS));
});

const about = { kind: 'page', pageId: 'pg_about' };
const heading = { owner: { kind: 'page', id: 'pg_home' }, instancePath: [], nodeId: 'n_heading' };
const centre = () => activeWorkspace(getState());
const project = (editingMode?: 'content') => {
  const state = createStarterState('blank', 'Test Studio', false);
  const shown = editingMode ? { ...state, manifest: { ...state.manifest, editingMode } } : state;
  return { state: shown, revision: 1, workspaceKey: 'w#1', conflicts: [], recentExports: [], diagnostics: [] };
};

beforeEach(() => {
  frames.length = 0;
  setState({ modal: null, leaving: false, mode: 'edit', post: null, postView: 'write', seoSubject: null, leftTab: 'pages', workspace: null, dockOpen: true, rightTab: 'inspect', definitionMode: null, templateMode: null, selection: null, snapshot: project(), remote: { phase: 'idle', ended: null }, toasts: [] });
});

describe('entering and leaving Site settings', () => {
  it('takes the centre over the page from its rail list, and keeps the page and its selection as they were', () => {
    setState({ pageId: 'pg_home', selection: heading });
    setState({ leftTab: 'site' });
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
    expect(centre()).toBe('site');
    expect(canvasCovered(centre())).toBe(true);
    // Nothing selected on the page is deleted from under the workspace.
    expect(handleShortcut('Delete', false, false)).toBe(false);
    expect(handleShortcut('d', true, false)).toBe(true);
    expect(getState()).toMatchObject({ pageId: 'pg_home', selection: heading });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null, pageId: 'pg_home', selection: heading });
    expect(canvasCovered(centre())).toBe(false);
  });

  it('goes back by Escape to the panel it was opened from, with its list shown or hidden', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'site' });
    handleShortcut('\\', true, false);
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'site' });
    handleShortcut('\\', true, false);
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null });
  });

  it('is left by another rail item, and by its own rail button', () => {
    setState({ leftTab: 'site' });
    setState({ leftTab: 'assets' });
    expect(getState()).toMatchObject({ leftTab: 'assets', workspace: null });
    setState({ leftTab: 'site' });
    setState({ leftTab: null, workspace: null });
    expect(centre()).toBeNull();
  });

  it('goes back to the SEO view it was opened from, and the SEO view then to its own panel, never back and forth', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'seo', seoSubject: about });
    setState({ leftTab: 'site' });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'seo', workspace: 'seo', seoSubject: about });
    leaveSeoView();
    expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null });
    // The other way round: Site settings, then the SEO view from it.
    setState({ leftTab: 'assets' });
    setState({ leftTab: 'site' });
    setState({ leftTab: 'seo' });
    leaveSeoView();
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
    leaveSiteSettings();
    expect(getState()).toMatchObject({ leftTab: 'assets', workspace: null });
  });

  it('is left by Escape with its list hidden, and goes back to a held SEO view whose list was hidden', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'seo', seoSubject: about });
    handleShortcut('\\', true, false);
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'seo' });
    setState({ leftTab: 'site' });
    handleShortcut('\\', true, false);
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'site' });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ leftTab: 'seo', workspace: 'seo', seoSubject: about });
  });

  it('gives way to Site styles beside the panel the SEO view it was opened from replaced', () => {
    setState({ leftTab: 'layers' });
    setState({ leftTab: 'seo' });
    setState({ leftTab: 'site' });
    openSiteStyles();
    expect(getState()).toMatchObject({ leftTab: 'layers', workspace: null, rightTab: 'styles', dockOpen: true });
  });

  it('lets go of a field still waiting once it is left, so a later visit takes no focus for it', () => {
    setState({ modal: { kind: 'health' } });
    openSiteSettings('baseUrl');
    setState({ leftTab: 'pages' });
    setState({ leftTab: 'site' });
    // Run in node, a request still waiting would look for its field in a document there is none of, and throw.
    expect(() => frames.splice(0).forEach((f) => f())).not.toThrow();
  });

  it('is the rail’s selected item while it is in front, with its list shown or hidden', () => {
    setState({ leftTab: 'site' });
    expect(railSelection(getState())).toBe('site');
    setState({ leftTab: null });
    expect(getState()).toMatchObject({ workspace: 'site' });
    expect(railSelection(getState())).toBe('site');
  });

  it('opens at a field from anywhere, closing the dialog that asked, and leaves the page’s selection', () => {
    setState({ pageId: 'pg_home', selection: heading, modal: { kind: 'health' } });
    expect(openSiteSettings('name')).toBe(true);
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site', modal: null, pageId: 'pg_home', selection: heading });
    // Its field is looked for once the workspace has drawn.
    expect(frames.length).toBe(1);
  });
});

describe('who has Site settings', () => {
  it('is a viewer’s and a collaborator’s, as Site details in Site styles was, and never a copy editor’s', () => {
    const state = project().state;
    for (const role of ['viewer', 'collaborator'] as const) {
      expect(guestViewRefused({ leftTab: 'site', workspace: 'site' }, role)).toBe(false);
      expect(guestViewRefused({ leftTab: null, workspace: 'site' }, role)).toBe(false);
      expect(guestReaches({ kind: 'site', field: 'name' }, role, state)).toBe(true);
      expect(guestCommand('settings:site', role, true)).toBe(true);
      expect(guestCommand('details:baseUrl', role, true)).toBe(true);
    }
    expect(guestViewRefused({ leftTab: 'site', workspace: 'site' }, 'copy-editor')).toBe(true);
    // A workspace held with its list hidden is refused as well.
    expect(guestViewRefused({ leftTab: null, workspace: 'site' }, 'copy-editor')).toBe(true);
    for (const field of ['name', 'description', 'baseUrl', 'favicon', 'socialImage', 'identity', 'language', 'publisherUrl', 'logo', 'sameAs']) expect(guestReaches({ kind: 'site', field }, 'copy-editor', state)).toBe(false);
    expect(guestCommand('settings:site', 'copy-editor', true)).toBe(false);
    expect(guestCommand('details:name', 'copy-editor', true)).toBe(false);
    // The settings still in Site styles keep that view's reach.
    expect(guestReaches({ kind: 'site', field: 'redirects' }, 'viewer', state)).toBe(true);
    expect(guestReaches({ kind: 'site', field: 'redirects' }, 'copy-editor', state)).toBe(false);
  });

  it('is not opened for a copy editor however it is asked for', () => {
    const snapshot = { ...project(), workspaceKey: 'remote:j1', readOnly: { reason: 'Copy editing', copyOnly: { pages: [] } } };
    setState({ snapshot, remote: { phase: 'admitted', joinId: 'j1', role: 'copy-editor' } });
    expect(siteSettingsOffered()).toBe(false);
    expect(openSiteSettings('name')).toBe(false);
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null });
    expect(getState().toasts.at(-1)?.text).toBe('Site settings are the host’s to change.');
  });

  it('keeps Site details closed in Content mode, which keeps the site’s settings protected, and offers the Project group (#2897)', () => {
    setState({ snapshot: project('content') });
    expect(siteSettingsGroups()).toEqual(['project']);
    expect(siteSettingsOffered()).toBe(true);
    expect(openSiteSettings('baseUrl')).toBe(false);
    expect(openSiteSettings(null, { group: 'details', control: '#site-settings-details' })).toBe(false);
    expect(getState()).toMatchObject({ leftTab: 'pages', workspace: null });
    expect(getState().toasts.at(-1)?.text).toMatch(/unlock design editing/);
    expect(frames).toEqual([]);
    // The workspace itself, and the Project group, open: the design lock is there to undo.
    expect(openProjectSettings('contentMode')).toBe(true);
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
    expect(frames.length).toBe(1);
    setState({ leftTab: 'pages' });
    expect(openSiteSettings()).toBe(true);
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
  });

  it('stays open when Content mode is turned on, with only the Project group (#2897)', () => {
    setState({ leftTab: 'site' });
    expect(siteSettingsGroups()).toEqual(['details', 'project']);
    setState({ snapshot: project('content') });
    expect(siteSettingsGroups()).toEqual(['project']);
    expect(getState()).toMatchObject({ leftTab: 'site', workspace: 'site' });
  });

  it('never gives a guest the Project group, whatever its role (#2897)', () => {
    for (const role of ['viewer', 'collaborator', 'copy-editor'] as const) {
      const snapshot = { ...project(), workspaceKey: 'remote:j1' };
      setState({ snapshot, remote: { phase: 'admitted', joinId: 'j1', role }, leftTab: 'pages', toasts: [] });
      expect(siteSettingsGroups(), role).toEqual(role === 'copy-editor' ? [] : ['details']);
      expect(openProjectSettings('notes'), role).toBe(false);
      expect(getState(), role).toMatchObject({ leftTab: 'pages', workspace: null });
      expect(getState().toasts.at(-1)?.text, role).toBe('The project’s brief and handover note are the host’s.');
      // Nor any way to it from the Command Menu.
      for (const id of ['brief', 'brief-notes', 'handover', 'content-mode']) expect(guestCommand(id, role, true), `${role} ${id}`).toBe(false);
    }
    // A project of this computer's has both.
    setState({ snapshot: project(), remote: { phase: 'idle', ended: null } });
    expect(siteSettingsGroups()).toEqual(['details', 'project']);
  });
});
