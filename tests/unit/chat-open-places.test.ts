/**
 * The places Chat opens in the editor since #1937, as their own controls do: the page outline, Find and replace with
 * what to look for, Insert, a collection's layouts, and the code workspace and Client review pages only where this
 * computer has them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditorOpening, ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

vi.stubGlobal('window', { builder: { project: { saveLocalState: async () => undefined, apply: () => new Promise(() => undefined) } }, platform: 'darwin', addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true });
vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null, activeElement: null });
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
const store = (await load('../../src/renderer/src/store')) as { getState: () => EditorState; setState: (p: Record<string, unknown>) => void };
const { openFromChat } = (await load('../../src/renderer/src/lib/actions')) as { openFromChat: (o: EditorOpening, still: () => boolean) => void };

/** A Journal with an index layout of its own and an entry, and Notes, whose index still shows the ready-made cards. */
function project(): ProjectState {
  return applyOperations(createStarterState('business', 'Test', false), [
    { type: 'collection.create', collectionId: 'journal', name: 'Journal', kind: 'editorial', route: '/journal/', pages: { detail: true, archive: true } },
    { type: 'collection.update', collectionId: 'journal', archiveTemplate: 'start' },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_first', title: 'First' },
    { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages: { detail: true, archive: true } }
  ]).state;
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const lastToast = () => store.getState().toasts.at(-1)?.text;

describe('places Chat opens in the editor (#1937)', () => {
  beforeEach(() => {
    const state = project();
    store.setState({ snapshot: { state, revision: 1, workspaceKey: 'w#1' } as unknown as ProjectSnapshot, pageId: state.site.homePageId, leftTab: 'pages', layersView: 'tree', modal: null, templateMode: null, definitionMode: null, post: null, toasts: [], settings: { developerMode: false }, remote: { phase: 'idle' } });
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

  it('opens no layout once the request has moved on', async () => {
    openFromChat({ kind: 'layout', collectionId: 'journal', archive: false }, () => false);
    await settle();
    expect(store.getState().templateMode).toBeNull();
  });
});
