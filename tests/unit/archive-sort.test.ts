/**
 * A collection's index sorted by one of its fields (#3116): the archive sort orders the index, its term archives and
 * the browse index, whichever layout the index shows, is checked against the collection's fields, and goes when its
 * field does.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { validateState } from '@engine/validate';
import { RUNTIME_DIR, generateProject, publishedState } from '@generator/index';
import { browseIndexFile } from '@generator/collection-browse';
import { GenerationCache } from '@generator/cache';
import { archivePages } from '@shared/archives';
import { archiveEntries } from '@shared/archive-sort';
import { publishedEntries } from '@shared/entry-feed';
import { projectSummary } from '@agent/context';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const op = (o: Record<string, unknown>) => o as unknown as EditOperation;

/**
 * Five published projects and one draft. Their manual order (Ash, Birch, Cedar, Dogwood, Elm) differs from their
 * display order (Elm 5, Cedar 10, Ash 20, Birch 30, Dogwood 40), their start dates and their titles (Dogwood has no
 * start date and blank text); the draft has the lowest display order. Two to a page, so a move crosses a page boundary.
 */
function projects(): ProjectState {
  return run(
    createStarterState('business', 'Studio', false),
    op({
      type: 'collection.create',
      collectionId: 'work',
      name: 'Work',
      kind: 'structured',
      route: '/work/',
      pageSize: 2,
      taxonomies: { categories: { label: 'Categories', terms: { wood: { label: 'Wood' } } } },
      fields: { displayOrder: { type: 'number', label: 'Display order' }, starts: { type: 'date', label: 'Starts' }, client: { type: 'string', label: 'Client' }, featured: { type: 'boolean', label: 'Featured' } },
      browse: { search: true }
    }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_ash', title: 'Ash', publishedAt: '2026-01-01', draft: false, values: { displayOrder: 20, starts: '2026-03-01', client: 'beta' }, terms: { categories: ['wood'] } }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_birch', title: 'Birch', publishedAt: '2026-01-02', draft: false, values: { displayOrder: 30, starts: '2026-01-01', client: 'Alpha' }, terms: { categories: ['wood'] } }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_cedar', title: 'Cedar', publishedAt: '2026-01-03', draft: false, values: { displayOrder: 10, starts: '2026-02-01', client: 'client 10' }, terms: { categories: ['wood'] } }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_dogwood', title: 'Dogwood', publishedAt: '2026-01-04', draft: false, values: { displayOrder: 40, client: '  ' }, terms: { categories: ['wood'] } }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_elm', title: 'Elm', publishedAt: '2026-01-05', draft: false, values: { displayOrder: 5, starts: '2026-04-01', client: 'client 9' } }),
    op({ type: 'entry.create', collectionId: 'work', entryId: 'en_draft', title: 'Draft', publishedAt: '2026-01-06', draft: true, values: { displayOrder: -1 }, terms: { categories: ['wood'] } }),
    op({ type: 'entry.reorder', collectionId: 'work', entryIds: ['en_ash', 'en_birch', 'en_cedar', 'en_dogwood', 'en_elm', 'en_draft'] })
  );
}

const sorted = (s: ProjectState, field: string, direction: 'asc' | 'desc') => run(s, op({ type: 'collection.update', collectionId: 'work', archiveSort: { field, direction } }));
const ids = (s: ProjectState) => archiveEntries(s, s.collections.work).map((e) => e.id.slice(3));
const pages = (s: ProjectState, term?: string) =>
  archivePages(publishedState(s))
    .filter((p) => p.collectionId === 'work' && p.term?.id === term)
    .map((p) => [p.route, p.entryIds.map((id) => id.slice(3))]);
const browseIds = (source: string) => (JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1)) as Array<{ id: string }>).map((r) => r.id.slice(3));
const browsePath = `${RUNTIME_DIR}/${browseIndexFile('work')}`;

describe('archive sort (#3116)', () => {
  it('lists the index in the collection’s own order until a sort is chosen', () => {
    const s = projects();
    expect(ids(s)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(archiveEntries(s, s.collections.work)).toEqual(publishedEntries(s, s.collections.work));
  });

  it('sorts by a number field either way, and leaves feeds in the collection’s order', () => {
    const s = projects();
    expect(ids(sorted(s, 'field.displayOrder', 'asc'))).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);
    expect(ids(sorted(s, 'field.displayOrder', 'desc'))).toEqual(['dogwood', 'birch', 'ash', 'cedar', 'elm']);
    // The collection's own order is everywhere else's: entry feeds, the editor's lists.
    const up = sorted(s, 'field.displayOrder', 'asc');
    expect(publishedEntries(up, up.collections.work).map((e) => e.id.slice(3))).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
  });

  it('sorts by a date field and by text in natural order, entries without a value last either way, and by title and by publication date', () => {
    const s = projects();
    expect(ids(sorted(s, 'field.starts', 'asc'))).toEqual(['birch', 'cedar', 'ash', 'elm', 'dogwood']);
    expect(ids(sorted(s, 'field.starts', 'desc'))).toEqual(['elm', 'ash', 'cedar', 'birch', 'dogwood']);
    // Case aside, and "client 9" before "client 10"; blank text is no value.
    expect(ids(sorted(s, 'field.client', 'asc'))).toEqual(['birch', 'ash', 'elm', 'cedar', 'dogwood']);
    expect(ids(sorted(s, 'title', 'desc'))).toEqual(['elm', 'dogwood', 'cedar', 'birch', 'ash']);
    expect(ids(sorted(s, 'publishedAt', 'asc'))).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
  });

  it('keeps the collection’s own order among entries that tie', () => {
    const s = run(projects(), op({ type: 'entry.update', collectionId: 'work', entryId: 'en_elm', values: { displayOrder: 20 } }), op({ type: 'entry.update', collectionId: 'work', entryId: 'en_cedar', values: { displayOrder: 20 } }));
    expect(ids(sorted(s, 'field.displayOrder', 'asc'))).toEqual(['ash', 'cedar', 'elm', 'birch', 'dogwood']);
    expect(ids(sorted(s, 'field.displayOrder', 'desc'))).toEqual(['dogwood', 'birch', 'ash', 'cedar', 'elm']);
  });

  it('pages the index and its term archives by the sort, and an edited value moves its entry across pages', () => {
    let s = sorted(projects(), 'field.displayOrder', 'asc');
    expect(pages(s)).toEqual([
      ['/work/', ['elm', 'cedar']],
      ['/work/page/2/', ['ash', 'birch']],
      ['/work/page/3/', ['dogwood']]
    ]);
    expect(pages(s, 'wood')).toEqual([
      ['/work/category/wood/', ['cedar', 'ash']],
      ['/work/category/wood/page/2/', ['birch', 'dogwood']]
    ]);
    s = run(s, op({ type: 'entry.update', collectionId: 'work', entryId: 'en_birch', values: { displayOrder: 0 } }));
    expect(pages(s)[0]).toEqual(['/work/', ['birch', 'elm']]);
    expect(pages(s, 'wood')[0]).toEqual(['/work/category/wood/', ['birch', 'cedar']]);
    // A new entry takes its place by its value, without being dragged there.
    s = run(s, op({ type: 'entry.create', collectionId: 'work', entryId: 'en_fir', title: 'Fir', publishedAt: '2026-01-07', draft: false, values: { displayOrder: 7 } }));
    expect(ids(s)).toEqual(['birch', 'elm', 'fir', 'cedar', 'ash', 'dogwood']);
  });

  it('writes the generated index, its browse index and a designed index in the sort’s order, and follows edits in a cached run', () => {
    const cache = new GenerationCache();
    const cardTitles = (source: string) => [...source.matchAll(/class="so-archive__title"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
    let s = sorted(projects(), 'field.displayOrder', 'asc');
    let files = generateProject(publishedState(s), {}, cache);
    expect(cardTitles(files.get('src/routes/work/+page.svelte')!)).toEqual(['Elm', 'Cedar']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);

    s = run(s, op({ type: 'entry.update', collectionId: 'work', entryId: 'en_dogwood', values: { displayOrder: 1 } }));
    files = generateProject(publishedState(s), {}, cache);
    expect(cardTitles(files.get('src/routes/work/+page.svelte')!)).toEqual(['Dogwood', 'Elm']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['dogwood', 'elm', 'cedar', 'ash', 'birch']);

    // An index with a design of its own lists the same entries in the same order.
    const designed = run(s, op({ type: 'collection.update', collectionId: 'work', archiveTemplate: 'start' }));
    expect(designed.collections.work.settings.archiveSort).toEqual({ field: 'field.displayOrder', direction: 'asc' });
    expect(pages(designed)[0]).toEqual(['/work/', ['dogwood', 'elm']]);
    expect(browseIds(generateProject(publishedState(designed)).get(browsePath)!)).toEqual(['dogwood', 'elm', 'cedar', 'ash', 'birch']);
  });

  it('refuses a field the index cannot sort by, and null goes back to the collection’s own order', () => {
    const s = projects();
    expect(() => sorted(s, 'field.featured', 'asc')).toThrow(/text, number or date field.*“Featured”/);
    expect(() => sorted(s, 'field.nothing', 'asc')).toThrow(/"field.nothing" is none of those/);
    expect(() => sorted(s, 'terms.categories', 'asc')).toThrow(/none of those/);
    expect(validateOperation(op({ type: 'collection.update', collectionId: 'work', archiveSort: { field: 'title', direction: 'up' } })).ok).toBe(false);
    const cleared = run(sorted(s, 'title', 'desc'), op({ type: 'collection.update', collectionId: 'work', archiveSort: null }));
    expect(cleared.collections.work.settings.archiveSort).toBeUndefined();
    expect(ids(cleared)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    // Chosen when the collection is made, checked against the fields it is made with.
    const made = run(createStarterState('business', 'Studio', false), op({ type: 'collection.create', collectionId: 'events', kind: 'structured', route: '/events/', fields: { starts: { type: 'date', label: 'Starts' } }, archiveSort: { field: 'field.starts', direction: 'desc' } }));
    expect(made.collections.events.settings.archiveSort).toEqual({ field: 'field.starts', direction: 'desc' });
  });

  it('goes when its field is removed, and stays when another field changes', () => {
    const s = sorted(projects(), 'field.displayOrder', 'asc');
    const fields = s.collections.work.settings.fields;
    const other = run(s, op({ type: 'collection.update', collectionId: 'work', fields: { ...fields, client: { ...fields.client, label: 'Customer' } } }));
    expect(other.collections.work.settings.archiveSort).toEqual({ field: 'field.displayOrder', direction: 'asc' });
    const { displayOrder: _gone, ...rest } = fields;
    const removed = run(s, op({ type: 'collection.update', collectionId: 'work', fields: rest }));
    expect(removed.collections.work.settings.archiveSort).toBeUndefined();
    expect(ids(removed)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(validateState(removed).filter((d) => d.code === 'COLLECTION_INVALID')).toEqual([]);
  });

  it('reports a sort a hand edit left that the collection’s fields cannot give', () => {
    const s = projects();
    const hand = structuredClone(s);
    hand.collections.work.settings.archiveSort = { field: 'field.featured', direction: 'asc' };
    expect(validateState(hand).filter((d) => d.code === 'COLLECTION_INVALID').map((d) => d.message)).toEqual([expect.stringContaining('cannot be sorted by "field.featured"')]);
    // And lists in the collection's own order meanwhile.
    expect(ids(hand)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    (hand.collections.work.settings as unknown as Record<string, unknown>).archiveSort = { field: 'title', direction: 'sideways' };
    expect(validateState(hand).filter((d) => d.code === 'COLLECTION_INVALID').map((d) => d.message)).toEqual([expect.stringContaining('order of its index is damaged')]);
  });

  it('shows the sort to the AI in read_project', () => {
    const s = sorted(projects(), 'field.starts', 'desc');
    expect(JSON.stringify(projectSummary(s))).toContain('"archiveSort":{"field":"field.starts","direction":"desc"}');
  });
});
