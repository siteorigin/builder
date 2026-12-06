/**
 * The places Chat opens in the editor since #1937, as their own controls do: the page outline, Find and replace with
 * what to look for, Insert, a collection's layouts, and the code workspace and Client review pages only where this
 * computer has them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditorOpening, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined, apply: () => new Promise(() => undefined) }, on: () => () => undefined },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
/** A dialog still in the page (one on its way out after the store let it go), as the DOM would show it. */
let mountedDialog: object | null = null;
vi.stubGlobal('document', {
  querySelector: (q: string) => (q.includes('role="dialog"') ? mountedDialog : null),
  getElementById: () => null,
  activeElement: null
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));

interface EditorState {
  snapshot: ProjectSnapshot | null;
  pageId: string | null;
  leftTab: string | null;
  layersView: string;
  modal: { kind: string; query?: string; section?: string } | null;
  templateMode: { collectionId: string; entryId: string | null; archive?: boolean } | null;
  remote: { phase: string };
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Record<string, unknown>) => void;
};
const { openFromChat } = (await load('../../src/renderer/src/lib/actions')) as {
  openFromChat: (o: EditorOpening, still: () => boolean) => void;
};

/** A Journal with an index layout of its own and an entry, and Notes, whose index still shows the ready-made cards. */
function project(): ProjectState {
  return applyOperations(createStarterState('business', 'Test', false), [
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      kind: 'editorial',
      route: '/journal/',
      pages: { detail: true, archive: true }
    },
    { type: 'collection.update', collectionId: 'journal', archiveTemplate: 'start' },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_first', title: 'First' },
    {
      type: 'collection.create',
      collectionId: 'notes',
      name: 'Notes',
      kind: 'editorial',
      route: '/notes/',
      pages: { detail: true, archive: true }
    }
  ]).state;
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const lastToast = () => store.getState().toasts.at(-1)?.text;

describe('places Chat opens in the editor (#1937)', () => {
  beforeEach(() => {
    mountedDialog = null;
    const state = project();
    store.setState({
      snapshot: { state, revision: 1, workspaceKey: 'w#1' } as unknown as ProjectSnapshot,
      pageId: state.site.homePageId,
      leftTab: 'pages',
      layersView: 'tree',
      modal: null,
      templateMode: null,
      definitionMode: null,
      post: null,
      toasts: [],
      settings: { developerMode: false },
      remote: { phase: 'idle' }
    });
  });

  it('shows the page outline in Layers, not its tree', () => {
    openFromChat({ kind: 'outline' }, () => true);
    expect(store.getState()).toMatchObject({ leftTab: 'layers', layersView: 'outline' });
  });

  it('opens Find and replace looking for what the author named, and Insert', () => {
    openFromChat({ kind: 'find', query: 'Acme Ltd' }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'find', query: 'Acme Ltd' });
    store.setState({ modal: null });
    openFromChat({ kind: 'view', view: 'insert' }, () => true);
    expect(store.getState().leftTab).toBe('insert');
  });

  it('never replaces a dialog the author has open', () => {
    store.setState({ modal: { kind: 'settings' } });
    openFromChat({ kind: 'find', query: 'Acme' }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'settings' });
    expect(lastToast()).toBe('Close the open dialog to see Find and replace.');
  });

  it('opens the code workspace only with Developer mode on, and neither it nor Client review pages for a guest', () => {
    openFromChat({ kind: 'view', view: 'code_workspace' }, () => true);
    expect(store.getState().modal).toBeNull();
    expect(lastToast()).toMatch(/Developer mode on/);
    store.setState({ settings: { developerMode: true } });
    openFromChat({ kind: 'view', view: 'code_workspace' }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'code-workspace' });
    store.setState({ modal: null, remote: { phase: 'admitted' } });
    openFromChat({ kind: 'view', view: 'code_workspace' }, () => true);
    openFromChat({ kind: 'view', view: 'client_review' }, () => true);
    expect(store.getState().modal).toBeNull();
    expect(lastToast()).toMatch(/^Client review pages belong to the project's own computer/);
    store.setState({ remote: { phase: 'idle' } });
    openFromChat({ kind: 'view', view: 'client_review' }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'export', section: 'review' });
  });

  it('opens API endpoints at their variables only with Developer mode on, never for a guest, read again first (#3062)', async () => {
    const said: string[] = [];
    // The window stubbed above: what the editor says on it as Chat opens API endpoints.
    const win = (globalThis as unknown as { window: { dispatchEvent: (e: { type: string }) => boolean } }).window;
    const was = win.dispatchEvent;
    win.dispatchEvent = (e) => (said.push(e.type), true);
    try {
      openFromChat({ kind: 'view', view: 'api_endpoints' }, () => true);
      await settle();
      expect(lastToast()).toBe('API endpoints show with Developer mode on, in App settings > General.');
      store.setState({ settings: { developerMode: true }, remote: { phase: 'admitted' } });
      openFromChat({ kind: 'view', view: 'api_endpoints' }, () => true);
      await settle();
      expect(lastToast()).toBe("API endpoints belong to the project's own computer, not a live session.");
      expect(said).toEqual([]);
      store.setState({ remote: { phase: 'idle' } });
      openFromChat({ kind: 'view', view: 'api_endpoints' }, () => true);
      await vi.waitFor(() => expect(store.getState()).toMatchObject({ leftTab: 'site', siteSettingsGroup: 'deployment' }));
      expect(said).toEqual(['siteorigin:endpoints-shown']);
    } finally {
      win.dispatchEvent = was;
    }
  });

  it("opens a collection's entry and index layouts, and never starts an index layout", async () => {
    openFromChat({ kind: 'layout', collectionId: 'journal', archive: false }, () => true);
    await settle();
    expect(store.getState()).toMatchObject({ leftTab: 'layers', templateMode: { collectionId: 'journal', entryId: 'en_first' } });
    openFromChat({ kind: 'layout', collectionId: 'journal', archive: true }, () => true);
    await settle();
    expect(store.getState().templateMode).toEqual({ collectionId: 'journal', entryId: null, archive: true });
    store.setState({ templateMode: null });
    openFromChat({ kind: 'layout', collectionId: 'notes', archive: true }, () => true);
    await settle();
    expect(store.getState().templateMode).toBeNull();
    expect(lastToast()).toBe('That collection no longer has an index layout of its own.');
  });

  it('shows the outline of the page named, not the one on screen', () => {
    const about = Object.values(store.getState().snapshot!.state.pages).find((p) => p.title === 'About')!.id;
    openFromChat({ kind: 'outline', pageId: about }, () => true);
    expect(store.getState()).toMatchObject({ pageId: about, leftTab: 'layers', layersView: 'outline' });
  });

  it('opens a layout in place of Project health it opened, while that dialog is still leaving the page', async () => {
    openFromChat({ kind: 'view', view: 'project_health' }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'health' });
    mountedDialog = {};
    openFromChat({ kind: 'layout', collectionId: 'journal', archive: false }, () => true);
    await settle();
    expect(store.getState()).toMatchObject({ modal: null, templateMode: { collectionId: 'journal' } });
  });

  it('opens no layout once the request has moved on', async () => {
    openFromChat({ kind: 'layout', collectionId: 'journal', archive: false }, () => false);
    await settle();
    expect(store.getState().templateMode).toBeNull();
  });
});

describe('external sources and imported posts Chat opens (#1964)', () => {
  beforeEach(() => {
    mountedDialog = null;
    const state = project();
    store.setState({
      snapshot: { state, revision: 1, workspaceKey: 'w#1' } as unknown as ProjectSnapshot,
      pageId: state.site.homePageId,
      leftTab: 'pages',
      layersView: 'tree',
      modal: null,
      templateMode: null,
      definitionMode: null,
      post: null,
      toasts: [],
      settings: { developerMode: false },
      remote: { phase: 'idle' }
    });
  });

  it("opens Connect external source for a collection, with the settings Chat drafted, only on the project's own computer", () => {
    const draft = {
      sourceId: 'journal',
      name: 'Journal feed',
      adapter: 'rest',
      collectionId: 'journal',
      config: { url: 'https://feed.example.test/posts' }
    };
    openFromChat({ kind: 'sourceSettings', collectionId: 'journal', draft }, () => true);
    expect(store.getState().modal).toEqual({ kind: 'source-settings', collectionId: 'journal', opening: 'w#1', draft });
    // A guest in a live session never opens the host's sources.
    store.setState({ modal: null, remote: { phase: 'connected' } });
    openFromChat({ kind: 'sourceSettings', collectionId: 'journal' }, () => true);
    expect(store.getState().modal).toBeNull();
    expect(lastToast()).toMatch(/project's own computer/);
  });

  it("opens Import as Content's Import… does, for the collection asked, and none for a request no longer followed", async () => {
    store.setState({ modal: null });
    openFromChat({ kind: 'import', collectionId: 'journal' }, () => true);
    await vi.waitFor(() => expect(store.getState().modal).toMatchObject({ kind: 'import', target: { collectionId: 'journal' } }));
    store.setState({ modal: null });
    openFromChat({ kind: 'import' }, () => false);
    for (let i = 0; i < 5; i++) await settle();
    expect(store.getState().modal).toBeNull();
    // Posts, when no collection is named.
    openFromChat({ kind: 'import' }, () => true);
    await vi.waitFor(() => expect(store.getState().modal).toMatchObject({ kind: 'import', target: { collectionId: null } }));
    store.setState({ modal: null });
  });
});
