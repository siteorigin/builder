/**
 * Where Project health's warning about a collection's empty index leads (#4213): the collection, listed in Content
 * with its entries (one to publish) and its options (the settings that turn its index page off), with the dialog
 * closed and focus on those options. A collection gone since is said, and nothing moves; a guest, who can neither
 * publish an entry nor change a collection's settings, is offered no way there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorDestination, ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { runSeoAudit } from '@pipeline/seo-audit';

const options = { focus: vi.fn() };
vi.stubGlobal('window', {
  builder: { project: { saveLocalState: async () => undefined } },
  platform: 'darwin',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true
});
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
vi.stubGlobal('CSS', { escape: (s: string) => s });
// Nothing is drawn here: only the collection's options button is found, once Content shows it.
vi.stubGlobal('document', {
  querySelector: (selector: string) =>
    selector === '.posts-panel [data-testid="collection-options-posts"]' && store.getState().contentCollection === 'posts' ? options : null,
  querySelectorAll: () => []
});

interface EditorState {
  snapshot: ProjectSnapshot | null;
  leftTab: string;
  contentCollection: string | null;
  post: unknown;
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

const settle = () => new Promise((r) => setTimeout(r, 5));
/** Posts holding only a draft: its index at /blog/ lists nothing. */
const draftOnly = (): ProjectState =>
  applyOperations(createStarterState('business', 'Riverside Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_aaaa1', title: 'Spring kilns', publishedAt: '2026-01-12', draft: true }
  ]).state;
const emptyIndexWarning = (s: ProjectState) => runSeoAudit(s).find((f) => f.code === 'SEO_ARCHIVE_EMPTY');

describe('the way from an empty index’s warning to its collection (#4213)', () => {
  beforeEach(() => {
    options.focus.mockClear();
    store.setState({
      snapshot: { state: draftOnly(), revision: 1, workspaceKey: 'opening#1' } as unknown as ProjectSnapshot,
      leftTab: 'pages',
      contentCollection: null,
      post: null,
      modal: { kind: 'health', section: 'seo' },
      toasts: []
    });
  });

  it('leads to the collection, said as such', () => {
    const found = emptyIndexWarning(draftOnly());
    expect(found?.destination).toEqual({ kind: 'collection', collectionId: 'posts' });
    expect(destinationLabel(found!.destination!)).toBe('Go to collection');
  });

  it('closes Project health and lists the collection’s entries in Content, with focus on its options', async () => {
    dest.openEditorDestination({ kind: 'collection', collectionId: 'posts' });
    await settle();
    expect(store.getState().modal).toBeNull();
    expect([store.getState().leftTab, store.getState().contentCollection, store.getState().post]).toEqual(['posts', 'posts', null]);
    expect(options.focus).toHaveBeenCalledTimes(1);
  });

  it('says a collection that is gone, and moves nothing', async () => {
    dest.openEditorDestination({ kind: 'collection', collectionId: 'news' });
    await settle();
    expect(store.getState().toasts.at(-1)?.text).toBe('That collection is no longer in the site.');
    expect(store.getState().modal).toEqual({ kind: 'health', section: 'seo' });
    expect(store.getState().leftTab).toBe('pages');
    expect(options.focus).not.toHaveBeenCalled();
  });

  it('is the host’s: no guest is offered it', () => {
    const d: EditorDestination = { kind: 'collection', collectionId: 'posts' };
    for (const role of ['collaborator', 'copy-editor', 'viewer']) expect(guestReaches(d, role, draftOnly()), role).toBe(false);
  });
});
