/**
 * Where Project health's warning about a collection's empty index leads (#4213): the collection, listed in Content
 * with its entries (one to publish) and its options (the settings that turn its index page off), with the dialog
 * closed and focus on those options. The entry open in the writer is saved first, with the dialog still open: one that
 * can't be, or a new entry still opening, keeps the dialog and the writer as they are. A collection gone since is said,
 * and nothing moves; a guest, who can neither publish an entry nor change a collection's settings, is offered no way there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorDestination, ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { runSeoAudit } from '@pipeline/seo-audit';

// On screen: a button the sidebar shows (one put away for a table has no boxes and is passed over, #5308).
const options = { focus: vi.fn(), getClientRects: () => [{}] };
vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined } },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
vi.stubGlobal('CSS', { escape: (s: string) => s });
// Nothing is drawn here: only the collection's options button is found, once Content shows that collection.
const doc: { activeElement: unknown } = { activeElement: null };
vi.stubGlobal('document', {
  get activeElement() {
    return doc.activeElement;
  },
  querySelector: (selector: string) =>
    selector === '.posts-panel [data-testid="collection-options-journal"]' && store.getState().contentCollection === 'journal'
      ? options
      : null,
  querySelectorAll: () => []
});

interface EditorState {
  snapshot: ProjectSnapshot | null;
  leftTab: string;
  contentCollection: string | null;
  post: { collectionId: string; entryId: string } | null;
  postOpening: unknown;
  modal: unknown;
  toasts: Array<{ text: string }>;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => EditorState;
  setState: (p: Record<string, unknown>) => void;
};
const dest = (await load('../../src/renderer/src/lib/open-destination')) as { openEditorDestination: (d: EditorDestination) => void };
const { destinationLabel } = (await load('../../src/renderer/src/lib/destinations')) as {
  destinationLabel: (d: EditorDestination) => string;
};
const { guestReaches } = (await load('../../src/renderer/src/lib/remote-session')) as {
  guestReaches: (d: EditorDestination, role: string, state: unknown) => boolean;
};
const { setOpenWriter } = (await load('../../src/renderer/src/lib/post-draft')) as {
  setOpenWriter: (flush: () => Promise<boolean>) => () => void;
};
const { OPEN_ENTRY_NOT_SAVED } = (await load('../../src/renderer/src/lib/actions')) as { OPEN_ENTRY_NOT_SAVED: string };

const settle = () => new Promise((r) => setTimeout(r, 5));
const HEALTH = { kind: 'health', section: 'seo' };
const JOURNAL: EditorDestination = { kind: 'collection', collectionId: 'journal' };
/** A Journal holding only a draft, beside Posts with one published: the Journal's index at /journal/ lists nothing. */
const draftOnly = (): ProjectState =>
  applyOperations(createStarterState('business', 'Riverside Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_bbbb1', title: 'Open studio', publishedAt: '2026-01-10', draft: false },
    { type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/journal/' },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_aaaa1', title: 'Spring kilns', publishedAt: '2026-01-12', draft: true }
  ]).state;
/** The writer holding a Posts entry, whose save answers `saved`. */
const writing = (saved: () => Promise<boolean>) => {
  store.setState({ leftTab: 'posts', contentCollection: 'posts', post: { collectionId: 'posts', entryId: 'en_bbbb1' } });
  return setOpenWriter(saved);
};

describe('the way from an empty index’s warning to its collection (#4213)', () => {
  let unregister: () => void = () => undefined;
  beforeEach(() => {
    unregister();
    unregister = () => undefined;
    options.focus.mockClear();
    doc.activeElement = null;
    store.setState({
      snapshot: { state: draftOnly(), revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
      leftTab: 'pages',
      contentCollection: null,
      post: null,
      postOpening: null,
      modal: HEALTH,
      toasts: []
    });
  });

  it('leads to the collection whose index is empty, said as such', () => {
    const found = runSeoAudit(draftOnly()).filter((f) => f.code === 'SEO_ARCHIVE_EMPTY');
    expect(found.map((f) => f.destination)).toEqual([JOURNAL]);
    expect(destinationLabel(found[0].destination!)).toBe('Go to collection');
  });

  it('closes Project health and lists the collection’s entries in Content, with focus on its options', async () => {
    dest.openEditorDestination(JOURNAL);
    // Focus follows a frame after the list shows: waited for, as a loaded machine may take longer than a settle.
    await vi.waitFor(() => expect(options.focus).toHaveBeenCalledTimes(1));
    expect(store.getState().modal).toBeNull();
    expect([store.getState().leftTab, store.getState().contentCollection, store.getState().post]).toEqual(['posts', 'journal', null]);
  });

  it('saves the entry open in the writer first, and lets it go once saved', async () => {
    const saves: string[] = [];
    unregister = writing(async () => (saves.push('saved'), true));
    dest.openEditorDestination(JOURNAL);
    await vi.waitFor(() => expect(store.getState().contentCollection).toBe('journal'));
    expect(saves.length).toBeGreaterThan(0);
    expect([store.getState().modal, store.getState().post]).toEqual([null, null]);
  });

  it('keeps Project health and the entry open when the entry can’t be saved', async () => {
    unregister = writing(async () => false);
    dest.openEditorDestination(JOURNAL);
    await settle();
    expect(store.getState().toasts.at(-1)?.text).toBe(OPEN_ENTRY_NOT_SAVED);
    expect(store.getState().modal).toBe(HEALTH);
    expect([store.getState().contentCollection, store.getState().post]).toEqual(['posts', { collectionId: 'posts', entryId: 'en_bbbb1' }]);
    expect(options.focus).not.toHaveBeenCalled();
  });

  it('goes nowhere once Project health is closed while the entry saves', async () => {
    // The first save waits; any later one is done at once, so only the check after the first keeps it from going.
    let release: (ok: boolean) => void = () => undefined;
    let saves = 0;
    unregister = writing(() => (saves++ ? Promise.resolve(true) : new Promise<boolean>((r) => (release = r))));
    dest.openEditorDestination(JOURNAL);
    store.setState({ modal: null });
    release(true);
    await settle();
    expect([store.getState().contentCollection, store.getState().post]).toEqual(['posts', { collectionId: 'posts', entryId: 'en_bbbb1' }]);
    expect(options.focus).not.toHaveBeenCalled();
  });

  it('goes nowhere once the author goes on in the dialog while the entry saves', async () => {
    let release: (ok: boolean) => void = () => undefined;
    let saves = 0;
    unregister = writing(() => (saves++ ? Promise.resolve(true) : new Promise<boolean>((r) => (release = r))));
    doc.activeElement = { id: 'go-to-collection' };
    dest.openEditorDestination(JOURNAL);
    // Another control in the dialog (an export starting, say) takes focus.
    doc.activeElement = { id: 'export-website' };
    release(true);
    await settle();
    expect(store.getState().modal).toBe(HEALTH);
    expect([store.getState().contentCollection, store.getState().post]).toEqual(['posts', { collectionId: 'posts', entryId: 'en_bbbb1' }]);
  });

  it('waits for a new entry still opening, keeping Project health', async () => {
    store.setState({ postOpening: { collectionId: 'posts' } });
    dest.openEditorDestination(JOURNAL);
    await settle();
    expect(store.getState().toasts.at(-1)?.text).toBe('A new entry is still opening. Try again once it has.');
    expect([store.getState().modal, store.getState().leftTab]).toEqual([HEALTH, 'pages']);
  });

  it('says a collection that is gone, and moves nothing', async () => {
    dest.openEditorDestination({ kind: 'collection', collectionId: 'news' });
    await settle();
    expect(store.getState().toasts.at(-1)?.text).toBe('That collection is no longer in the site.');
    expect(store.getState().modal).toBe(HEALTH);
    expect(store.getState().leftTab).toBe('pages');
    expect(options.focus).not.toHaveBeenCalled();
  });

  it('is the host’s: no guest is offered it', () => {
    for (const role of ['collaborator', 'copy-editor', 'viewer']) expect(guestReaches(JOURNAL, role, draftOnly()), role).toBe(false);
  });
});
