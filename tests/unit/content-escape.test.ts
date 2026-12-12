/**
 * Escape out of Content (#5233), as out of the SEO view and Site settings: an entry's preview goes back to writing it,
 * an open entry closes to its collection's list once what it holds is saved, and with none open Content is left for the
 * page. Never over a menu or dialog, and focus writing mode keeps its own Escape.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const DRAFT = '../../src/renderer/src/lib/post-draft';
const UI = '../../src/renderer/src/components/ui';
const ACTIONS = '../../src/renderer/src/lib/actions';

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  pageId: string | null;
  post: { collectionId: string; entryId: string } | null;
  postView: 'write' | 'preview';
  contentCollection: string | null;
  contentIndex: boolean;
  contentAdding: number;
  toasts: Array<{ text: string }>;
}
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => Shown;
let setState: (patch: Record<string, unknown>) => void;
let setOpenWriter: (flush: () => Promise<boolean>) => () => void;
let openMenus: { count: number };
let openDialogs: unknown[];
let contentChoiceCount: () => number;
let toggleAddCollection: (intent?: 'open' | 'toggle') => Promise<void>;
/** What the stubbed document hands out by selector, and what was focused. */
const focused: string[] = [];
const doc = {
  activeElement: null as unknown,
  body: {},
  querySelector: (sel: string) =>
    sel === '[role="dialog"][aria-modal="true"]' && !openDialogs.length ? null : { focus: () => focused.push(sel) },
  querySelectorAll: () => []
};
const frames: Array<() => void> = [];
const win = {
  builder: { platform: 'darwin', project: { saveLocalState: async () => undefined } },
  innerWidth: 1600,
  addEventListener: () => {},
  removeEventListener: () => {}
};

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', win);
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
  ({ setOpenWriter } = await import(/* @vite-ignore */ DRAFT));
  ({ openMenus, openDialogs } = await import(/* @vite-ignore */ UI));
  ({ contentChoiceCount, toggleAddCollection } = await import(/* @vite-ignore */ ACTIONS));
  // Stepping out notes what has focus, and puts it where the author goes on from once that has drawn.
  vi.stubGlobal('document', doc);
  vi.stubGlobal('CSS', { escape: (s: string) => s });
});

const entry = { collectionId: 'posts', entryId: 'e_hello' };
const project = () => {
  const state = createStarterState('blank', 'Test Studio', false);
  const collections = {
    posts: {
      settings: { id: 'posts', name: 'Posts', kind: 'blog' },
      entries: { e_hello: { id: 'e_hello', title: 'Hello', slug: 'hello', body: [] } }
    }
  };
  return { state: { ...state, collections }, revision: 1, workspaceKey: 'w#1', conflicts: [], recentExports: [], diagnostics: [] };
};
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  frames.length = 0;
  focused.length = 0;
  doc.activeElement = null;
  openMenus.count = 0;
  openDialogs.length = 0;
  setState({
    modal: null,
    leaving: false,
    mode: 'edit',
    post: null,
    postView: 'write',
    postOpening: null,
    focusWriting: null,
    seoSubject: null,
    leftTab: 'pages',
    workspace: null,
    pageId: 'pg_home',
    contentCollection: null,
    contentIndex: false,
    contentAdding: 0,
    definitionMode: null,
    templateMode: null,
    selection: null,
    snapshot: project(),
    remote: { phase: 'idle', ended: null },
    toasts: []
  });
});

describe('New collection from the command menu', () => {
  it('opens the starter chooser once, leaving the usual button free to close it', async () => {
    await toggleAddCollection('open');
    const opened = getState().contentAdding;
    expect(opened).toBeGreaterThan(0);
    expect(getState()).toMatchObject({ workspace: 'posts', contentIndex: true, post: null });
    await toggleAddCollection('open');
    expect(getState().contentAdding).toBe(opened);
    await toggleAddCollection();
    expect(getState().contentAdding).toBe(0);
  });

  it('keeps an unsaved entry in the writer and the starter chooser closed', async () => {
    const off = setOpenWriter(async () => false);
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    await toggleAddCollection('open');
    expect(getState()).toMatchObject({ workspace: 'posts', post: entry, contentAdding: 0 });
    expect(getState().toasts.at(-1)?.text).toMatch(/not saved yet/);
    off();
  });

  it('leaves the entry alone when a dialog opened while its save was in flight', async () => {
    const off = setOpenWriter(async () => {
      openDialogs.push({});
      return true;
    });
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    await toggleAddCollection('open');
    expect(getState()).toMatchObject({ post: entry, contentAdding: 0 });
    off();
  });

  it('never opens the chooser while the project design is protected', async () => {
    const snapshot = project();
    snapshot.state.manifest.editingMode = 'content';
    setState({ snapshot });
    await toggleAddCollection('open');
    expect(getState()).toMatchObject({ workspace: null, leftTab: 'pages', contentAdding: 0 });
  });
});

describe('Escape in Content', () => {
  it('leaves Content for the page when no entry is open, as Close Content does', () => {
    setState({ leftTab: 'posts', contentCollection: 'posts' });
    expect(getState().workspace).toBe('posts');
    const choices = contentChoiceCount();
    expect(handleShortcut('Escape', false, false)).toBe(true);
    expect(getState()).toMatchObject({ workspace: null, leftTab: 'pages', pageId: 'pg_home' });
    // A save on its way to somewhere else in Content gives way, and focus lands on the rail's Content button.
    expect(contentChoiceCount()).toBe(choices + 1);
    frames.splice(0).forEach((f) => f());
    expect(focused).toEqual(['.rail [data-rail="posts"]']);
  });

  it('leaves Content with its sidebar hidden too', () => {
    setState({ leftTab: 'posts', contentCollection: 'posts' });
    handleShortcut('\\', true, false);
    expect(getState()).toMatchObject({ leftTab: null, workspace: 'posts' });
    handleShortcut('Escape', false, false);
    expect(getState().workspace).toBeNull();
  });

  it('waits while a new entry is on its way, which holds what is typed ahead for it', () => {
    setState({ leftTab: 'posts', contentCollection: 'posts', postOpening: { label: 'New post' } });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', leftTab: 'posts' });
  });

  it('leaves Content from its collections, as on Add a collection', () => {
    setState({ leftTab: 'posts', contentIndex: true });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: null, leftTab: 'pages' });
  });

  it('closes an open entry to its collection list once it is saved, then leaves Content', async () => {
    let saves = 0;
    const off = setOpenWriter(async () => (saves++, true));
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    handleShortcut('Escape', false, false);
    await settle();
    expect(saves).toBe(1);
    expect(getState()).toMatchObject({ workspace: 'posts', post: null, contentCollection: 'posts', contentIndex: false });
    off();
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: null, leftTab: 'pages' });
  });

  it('keeps the entry open when what it holds could not be saved', async () => {
    const off = setOpenWriter(async () => false);
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    handleShortcut('Escape', false, false);
    await settle();
    expect(getState()).toMatchObject({ workspace: 'posts', post: entry });
    expect(getState().toasts.at(-1)?.text).toMatch(/not saved yet/);
    off();
  });

  it("goes back to writing from an entry's preview, with the sidebar back", () => {
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    setState({ postView: 'preview', mode: 'preview', leftTab: null });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', leftTab: 'posts', post: entry, postView: 'write' });
  });

  it("leaves Escape forwarded from an entry's preview frame to the visitor", () => {
    setState({ leftTab: 'posts', post: entry, contentCollection: 'posts' });
    setState({ postView: 'preview', mode: 'preview' });
    doc.activeElement = { tagName: 'IFRAME' };
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', post: entry, postView: 'preview' });
  });

  it('does nothing over an open menu or dialog, or while focus writing mode shows', () => {
    setState({ leftTab: 'posts', contentCollection: 'posts' });
    openMenus.count = 1;
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', leftTab: 'posts' });
    openMenus.count = 0;
    openDialogs.push({});
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', leftTab: 'posts' });
    openDialogs.length = 0;
    setState({ screen: 'editor', post: entry, focusWriting: { opening: 'w#1', post: entry } });
    handleShortcut('Escape', false, false);
    expect(getState()).toMatchObject({ workspace: 'posts', post: entry });
  });
});
