/**
 * What the command menu finds of the site's content (#4298), as the project worker works it out: the sections placed
 * on its pages, the collections and entries the search names, and a few of its words, each list cut to what the menu
 * can show with its full length beside it, and only what a live session's guest reaches. The menu's rows from it are
 * tested in the real menu (command-menu-*-browser.test.ts); the worker that runs it in project-worker.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { contentFields, contentFieldsInParts, placedSections } from '@shared/find-content';
import type { Collection, CollectionDoc, EntryDoc, ProjectState } from '@shared/types';
import {
  commandIndex,
  commandSearch,
  CONTENT_MAX,
  type CommandSearchInput,
  type CommandSearchResult
} from '../../src/renderer/src/lib/command-search';

const entry = (id: string, slug: string, title: string, excerpt = ''): EntryDoc => ({
  schemaVersion: 1,
  id,
  slug,
  title,
  publishedAt: '2026-01-01',
  draft: false,
  terms: {},
  values: {},
  ...(excerpt ? { excerpt } : {}),
  body: []
});

const collection = (settings: Partial<CollectionDoc> & { id: string; name: string }, entries: EntryDoc[]): Collection => ({
  settings: { schemaVersion: 1, taxonomies: {}, fields: {}, template: { nodes: {}, rootIds: [] }, ...settings },
  entries: Object.fromEntries(entries.map((e) => [e.id, e]))
});

/** A business site with a news archive whose titles share a word, and a bulk archive past what the menu lists. */
function site(): ProjectState {
  const state = createStarterState('business', 'Harbour Studio', false);
  state.collections = {
    news: collection({ id: 'news', name: 'News', route: '/news/' }, [
      entry('en_lighthouse', 'lighthouse', 'Lighthouse reopens', 'The lighthouse reopens in spring.'),
      entry('en_ferry', 'ferry', 'Ferry timetable')
    ]),
    bulk: collection(
      { id: 'bulk', name: 'Bulk', route: '/bulk/' },
      Array.from({ length: 130 }, (_, i) => entry(`en_bulk${i}`, `item-${i}`, `Item ${i}`))
    )
  };
  return state;
}

/** The search's answer, its steps all taken, and how many there were. */
function answer(state: ProjectState, input: CommandSearchInput, index = commandIndex(state)): CommandSearchResult & { steps: number } {
  const search = commandSearch(state, index, input);
  for (let steps = 0; ; steps++) {
    const step = search.next();
    if (step.done) return { ...step.value, steps };
  }
}

describe('the site’s words, listed a part at a time', () => {
  it('lists exactly what contentFields lists, in the same order, pausing between pages and entries', () => {
    const state = site();
    const parts = contentFieldsInParts(state);
    let pauses = 0;
    let step = parts.next();
    for (; !step.done; step = parts.next()) pauses++;
    expect(step.value).toEqual(contentFields(state));
    // A pause before each page or shared part, and before each of the 132 entries.
    expect(pauses).toBeGreaterThan(132);
  });
});

describe('the command menu’s search of the site’s content', () => {
  it('finds nothing, and reads nothing, for a search of only spaces', () => {
    const state = site();
    expect(answer(state, { query: '   ', role: null })).toMatchObject({ sections: [], targets: [], previews: [], steps: 0 });
  });

  it('lists collections and entries by name, cut to what the menu can show, with how many there are', () => {
    const state = site();
    const found = answer(state, { query: 'item', role: null });
    expect(found.targetTotal).toBe(130);
    // One past the most Show more opens up: a fold that would hide one match shows it instead.
    expect(found.targets).toHaveLength(CONTENT_MAX + 1);
    expect(found.targets[0]).toMatchObject({ collectionId: 'bulk', entryId: 'en_bulk0', name: 'Item 0', address: '/bulk/item-0/' });
    // In the collection's own order.
    expect(found.targets.slice(0, 4).map((t) => t.entryId)).toEqual(['en_bulk0', 'en_bulk1', 'en_bulk2', 'en_bulk3']);
    // Every one of them named, listed or not: none of their titles is offered again as words on the site.
    expect(found.previews.filter((p) => p.field.entry?.field === 'title')).toEqual([]);
  });

  it('finds an entry by one character only by its own name, never by its collection’s', () => {
    const state = site();
    // Every bulk entry is in "Bulk", but only the collection is named by "b".
    expect(answer(state, { query: 'b', role: null }).targets.map((t) => t.entryId ?? t.collectionId)).toEqual(['bulk']);
    // "i" is the start of every bulk entry's own name.
    expect(answer(state, { query: 'i', role: null }).targetTotal).toBe(130);
  });

  it('never gives an entry found by name a second row for its title, even one behind Show more', () => {
    const state = site();
    const found = answer(state, { query: 'lighthouse', role: null });
    expect(found.targets.map((t) => t.entryId)).toEqual(['en_lighthouse']);
    // Its excerpt's words are still found; its title is not shown twice.
    expect(found.previews.map((p) => p.field.entry?.field)).toEqual(['excerpt']);
    expect(found.inContent).toBe(true);
  });

  it('lists the sections placed on the site that the search names, closest first, with where each is', () => {
    const state = site();
    const home = state.pages[state.site.homePageId];
    const found = answer(state, { query: home.title, role: null });
    expect(found.sectionTotal).toBeGreaterThan(0);
    expect(found.sections.every((s) => s.where === home.title && s.ref.owner.id === home.id)).toBe(true);
    const ranks = found.sections.map((s) => s.rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('sends a field’s place and never the value it holds, so the answer is small and survives the trip back', () => {
    const state = site();
    const found = answer(state, { query: 'spring', role: null });
    expect(found.previews).toHaveLength(1);
    const [preview] = found.previews;
    expect(preview.field.value).toBeUndefined();
    expect(preview).toMatchObject({ match: 'spring', field: { entry: { entryId: 'en_lighthouse', field: 'excerpt' } } });
    expect(structuredClone(found)).toEqual(found);
  });

  it('gives a guest no collection or entry, and only the words its role is taken to', () => {
    const state = site();
    // A collaborator is taken to the words on the host's pages.
    const page = answer(state, { query: state.site.name, role: 'collaborator' });
    expect(page.inContent).toBe(true);
    expect(page.previews.length).toBeGreaterThan(0);
    expect(page.previews.every((p) => !p.field.entry)).toBe(true);
    const collaborator = answer(state, { query: 'item', role: 'collaborator' });
    expect(collaborator.targets).toEqual([]);
    expect(collaborator.targetTotal).toBe(0);
    // Entries' words are the host's: found only in Find and replace, which the menu says.
    const spring = answer(state, { query: 'spring', role: 'collaborator' });
    expect(spring).toMatchObject({ previews: [], inContent: false, elsewhere: true });
    // A copy editor's Inspector is its own: the menu takes it to no field at all.
    const name = state.site.name;
    expect(answer(state, { query: name, role: 'copy-editor' })).toMatchObject({ previews: [], inContent: false, elsewhere: true });
    expect(answer(state, { query: name, role: null }).inContent).toBe(true);
  });

  it('ranks a section whose name many places share after one named for the search alone', () => {
    const state = site();
    const names = new Map<string, number>();
    for (const x of placedSections(state)) {
      if (x.ref.owner.kind !== 'page') continue;
      names.set(x.name, (names.get(x.name) ?? 0) + 1);
    }
    const shared = [...names].find(([, n]) => n > 1)?.[0];
    expect(shared).toBeTruthy();
    const found = answer(state, { query: shared!.trim(), role: null });
    const same = found.sections.filter((s) => s.name === shared);
    expect(same.length).toBeGreaterThan(1);
    expect(same.every((s) => s.rank >= 2.5)).toBe(true);
  });

  it('names a header or footer section in full, without the words saying where it is (#5298)', () => {
    const state = site();
    for (const part of ['header', 'footer'] as const) {
      const shell = answer(state, { query: part, role: null }).sections.filter(
        (s) => s.ref.owner.kind === 'shell' && s.ref.owner.id === part
      );
      expect(shell.length).toBeGreaterThan(0);
      for (const s of shell) {
        expect(s.where).toBe(part === 'header' ? 'Header' : 'Footer');
        expect(s.label).toBe(`${s.name} in the ${part}`);
      }
    }
    // A page's section keeps its whole name too.
    const page = answer(state, { query: 'split hero', role: null }).sections.find((s) => s.ref.owner.kind === 'page');
    expect(page).toMatchObject({ name: 'Split hero', where: 'Home', label: 'Split hero on Home' });
  });

  it('starts the listing of the site’s words again after one that failed, rather than waiting on it forever', () => {
    const state = site();
    const collections = state.collections;
    let failing = true;
    Object.defineProperty(state, 'collections', {
      configurable: true,
      get: () => {
        if (failing) throw new Error('A document could not be read.');
        return collections;
      }
    });
    const index = commandIndex(state);
    // A guest's search reads no collection of its own, only the site's words.
    expect(() => answer(state, { query: 'spring', role: 'viewer' }, index)).toThrow('A document could not be read.');
    failing = false;
    expect(answer(state, { query: 'spring', role: null }, index).previews).toHaveLength(1);
  });

  it('keeps listing the site’s words where a search given up left off, for the next search of the same copy', () => {
    const state = site();
    const cold = answer(state, { query: 'spring', role: null }).steps;
    const index = commandIndex(state);
    const first = commandSearch(state, index, { query: 'sprin', role: null });
    for (let i = 0; i < cold / 2; i++) first.next();
    // Given up, as a newer keystroke's search makes the worker do.
    first.return(undefined as never);
    const next = answer(state, { query: 'spring', role: null }, index);
    expect(next.previews).toHaveLength(1);
    expect(next.steps).toBeLessThan(cold - cold / 4);
    // Once listed, a search reads only the listing.
    expect(answer(state, { query: 'ferry', role: null }, index).steps).toBeLessThan(cold / 4);
  });
});
