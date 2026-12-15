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
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { browseIndexFile } from '@generator/collection-browse';
import { GenerationCache } from '@generator/cache';
import { archivePages } from '@shared/archives';
import { archiveEntries } from '@shared/archive-sort';
import { listedEntries, publishedEntries } from '@shared/entry-feed';
import { projectSummary } from '@agent/context';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const op = (o: Record<string, unknown>) => o as unknown as EditOperation;

/**
 * Five published projects and one draft, two to a page so a move crosses a page boundary. Their manual order (Ash,
 * Birch, Cedar, Dogwood, Elm), titles, publication dates (Cedar, Elm, Birch, Dogwood, Ash), display order (Elm 5,
 * Cedar 10, Ash 20, Birch 30, Dogwood 40), start dates and clients all order them differently. Dogwood has no start date
 * and a blank client; the clients differ in case ("alpha", "Beta") and hold numbers ("client 9", "client 10"). The draft
 * has the lowest display order. Cards show only the client, so nothing but the sort reads the display order.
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
      fields: {
        displayOrder: { type: 'number', label: 'Display order' },
        starts: { type: 'date', label: 'Starts' },
        client: { type: 'string', label: 'Client' },
        rank: { type: 'number', label: 'Rank' },
        featured: { type: 'boolean', label: 'Featured' }
      },
      cardFields: ['client'],
      browse: { search: true }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_ash0',
      title: 'Ash',
      publishedAt: '2026-01-05',
      draft: false,
      values: { displayOrder: 20, starts: '2026-03-01', client: 'alpha' },
      terms: { categories: ['wood'] }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_birch',
      title: 'Birch',
      publishedAt: '2026-01-03',
      draft: false,
      values: { displayOrder: 30, starts: '2026-01-01', client: 'Beta' },
      terms: { categories: ['wood'] }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_cedar',
      title: 'Cedar',
      publishedAt: '2026-01-01',
      draft: false,
      values: { displayOrder: 10, starts: '2026-02-01', client: 'client 10' },
      terms: { categories: ['wood'] }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_dogwood',
      title: 'Dogwood',
      publishedAt: '2026-01-04',
      draft: false,
      values: { displayOrder: 40, client: '  ' },
      terms: { categories: ['wood'] }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_elm0',
      title: 'Elm',
      publishedAt: '2026-01-02',
      draft: false,
      values: { displayOrder: 5, starts: '2026-04-01', client: 'client 9' }
    }),
    op({
      type: 'entry.create',
      collectionId: 'work',
      entryId: 'en_draft',
      title: 'Draft',
      publishedAt: '2026-01-06',
      draft: true,
      values: { displayOrder: -1 },
      terms: { categories: ['wood'] }
    }),
    op({ type: 'entry.reorder', collectionId: 'work', entryIds: ['en_ash0', 'en_birch', 'en_cedar', 'en_dogwood', 'en_elm0', 'en_draft'] })
  );
}

const sorted = (s: ProjectState, field: string, direction: 'asc' | 'desc') =>
  run(s, op({ type: 'collection.update', collectionId: 'work', archiveSort: { field, direction } }));
const short = (id: string) => id.slice(3).replace(/0$/, '');
const ids = (s: ProjectState) => archiveEntries(s, s.collections.work).map((e) => short(e.id));
const pages = (s: ProjectState, term?: string) =>
  archivePages(s)
    .filter((p) => p.collectionId === 'work' && p.term?.id === term)
    .map((p) => [p.route, p.entryIds.map(short)]);
const browseIds = (source: string) =>
  (JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1)) as Array<{ id: string }>).map((r) => short(r.id));
const browsePath = `${RUNTIME_DIR}/${browseIndexFile('work')}`;
const cardTitles = (source: string) => [...source.matchAll(/class="so-archive__title"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
const card = (files: Map<string, string>, route: string) =>
  cardTitles(files.get(`src/routes/${route.replace(/^\/|\/$/g, '')}/+page.svelte`)!);

describe('archive sort (#3116)', () => {
  it('lists the index in the collection’s own order until a sort is chosen: its manual order, else newest first', () => {
    const s = projects();
    expect(ids(s)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(archiveEntries(s, s.collections.work)).toEqual(publishedEntries(s, s.collections.work));
    expect(ids(run(s, op({ type: 'entry.reorder', collectionId: 'work', entryIds: null })))).toEqual([
      'ash',
      'dogwood',
      'birch',
      'elm',
      'cedar'
    ]);
  });

  it('sorts by a number field either way, and leaves feeds in the collection’s order', () => {
    const s = projects();
    expect(ids(sorted(s, 'field.displayOrder', 'asc'))).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);
    expect(ids(sorted(s, 'field.displayOrder', 'desc'))).toEqual(['dogwood', 'birch', 'ash', 'cedar', 'elm']);
    // The collection's own order is everywhere else's: entry feeds, the editor's lists.
    const up = sorted(s, 'field.displayOrder', 'asc');
    expect(publishedEntries(up, up.collections.work).map((e) => short(e.id))).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(listedEntries(up, { collection: 'work', category: '', tag: '' }).entries.map((e) => short(e.id))).toEqual([
      'ash',
      'birch',
      'cedar',
      'dogwood',
      'elm'
    ]);
  });

  it('puts a number never filled in last either way, and keeps a zero the entry gives as zero (#6412)', () => {
    const s = run(
      projects(),
      op({ type: 'entry.update', collectionId: 'work', entryId: 'en_ash0', values: { rank: 0 } }),
      op({ type: 'entry.update', collectionId: 'work', entryId: 'en_birch', values: { rank: 2 } })
    );
    expect(ids(sorted(s, 'field.rank', 'asc'))).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(ids(sorted(s, 'field.rank', 'desc'))).toEqual(['birch', 'ash', 'cedar', 'dogwood', 'elm']);
  });

  it('sorts by a date field, by text whatever its case and in natural order, entries without a value last either way', () => {
    const s = projects();
    expect(ids(sorted(s, 'field.starts', 'asc'))).toEqual(['birch', 'cedar', 'ash', 'elm', 'dogwood']);
    expect(ids(sorted(s, 'field.starts', 'desc'))).toEqual(['elm', 'ash', 'cedar', 'birch', 'dogwood']);
    expect(ids(sorted(s, 'field.client', 'asc'))).toEqual(['ash', 'birch', 'elm', 'cedar', 'dogwood']);
    expect(ids(sorted(s, 'field.client', 'desc'))).toEqual(['cedar', 'elm', 'birch', 'ash', 'dogwood']);
  });

  it('sorts by title and by publication date either way', () => {
    const s = projects();
    expect(ids(sorted(s, 'title', 'desc'))).toEqual(['elm', 'dogwood', 'cedar', 'birch', 'ash']);
    const byTitle = run(
      s,
      op({
        type: 'entry.reorder',
        collectionId: 'work',
        entryIds: ['en_elm0', 'en_cedar', 'en_ash0', 'en_birch', 'en_dogwood', 'en_draft']
      }),
      op({ type: 'collection.update', collectionId: 'work', archiveSort: { field: 'title', direction: 'asc' } })
    );
    expect(ids(byTitle)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(ids(sorted(s, 'publishedAt', 'asc'))).toEqual(['cedar', 'elm', 'birch', 'dogwood', 'ash']);
    expect(ids(sorted(s, 'publishedAt', 'desc'))).toEqual(['ash', 'dogwood', 'birch', 'elm', 'cedar']);
  });

  it('keeps the collection’s own order among entries that tie', () => {
    const s = run(
      projects(),
      op({
        type: 'entry.reorder',
        collectionId: 'work',
        entryIds: ['en_elm0', 'en_dogwood', 'en_cedar', 'en_birch', 'en_ash0', 'en_draft']
      }),
      op({ type: 'entry.update', collectionId: 'work', entryId: 'en_elm0', values: { displayOrder: 20 } }),
      op({ type: 'entry.update', collectionId: 'work', entryId: 'en_cedar', values: { displayOrder: 20 } })
    );
    expect(ids(sorted(s, 'field.displayOrder', 'asc'))).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);
    expect(ids(sorted(s, 'field.displayOrder', 'desc'))).toEqual(['dogwood', 'birch', 'elm', 'cedar', 'ash']);
    // Entries without a value keep it among themselves too.
    const blank = run(s, op({ type: 'entry.update', collectionId: 'work', entryId: 'en_ash0', values: { starts: '' } }));
    expect(ids(sorted(blank, 'field.starts', 'desc'))).toEqual(['elm', 'cedar', 'birch', 'dogwood', 'ash']);
  });

  it('pages the index and its term archives by the sort, and a new or edited value moves its entry across pages', () => {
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
    expect(pages(s)).toEqual([
      ['/work/', ['birch', 'elm']],
      ['/work/page/2/', ['cedar', 'ash']],
      ['/work/page/3/', ['dogwood']]
    ]);
    expect(pages(s, 'wood')).toEqual([
      ['/work/category/wood/', ['birch', 'cedar']],
      ['/work/category/wood/page/2/', ['ash', 'dogwood']]
    ]);
    // A new entry takes its place by its value, without being dragged there.
    s = run(
      s,
      op({
        type: 'entry.create',
        collectionId: 'work',
        entryId: 'en_fir0',
        title: 'Fir',
        publishedAt: '2026-01-07',
        draft: false,
        values: { displayOrder: 7 }
      })
    );
    expect(pages(s)).toEqual([
      ['/work/', ['birch', 'elm']],
      ['/work/page/2/', ['fir', 'cedar']],
      ['/work/page/3/', ['ash', 'dogwood']]
    ]);
  });

  it('writes the generated index and its browse index in the sort’s order, and the live preview follows edits', () => {
    const cache = new GenerationCache();
    let s = sorted(projects(), 'field.displayOrder', 'asc');
    let files = generateProject(s, { instrument: true }, cache);
    expect(card(files, '/work/')).toEqual(['Elm', 'Cedar']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);
    generateProject(s, { instrument: true }, cache);
    expect(cache.made).toEqual([]);

    const step = (...ops: EditOperation[]) => {
      s = run(s, ...ops);
      files = generateProject(s, { instrument: true }, cache);
      // As a cold run writes them.
      const cold = generateProject(s, { instrument: true });
      for (const path of ['src/routes/work/+page.svelte', 'src/routes/work/page/2/+page.svelte', browsePath])
        expect(files.get(path)).toBe(cold.get(path));
    };
    step(op({ type: 'entry.update', collectionId: 'work', entryId: 'en_dogwood', values: { displayOrder: 1 } }));
    expect(card(files, '/work/')).toEqual(['Dogwood', 'Elm']);
    expect(card(files, '/work/page/2/')).toEqual(['Cedar', 'Ash']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['dogwood', 'elm', 'cedar', 'ash', 'birch']);
    step(op({ type: 'collection.update', collectionId: 'work', archiveSort: { field: 'field.displayOrder', direction: 'desc' } }));
    expect(card(files, '/work/')).toEqual(['Birch', 'Ash']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['birch', 'ash', 'cedar', 'elm', 'dogwood']);
    step(
      op({
        type: 'entry.create',
        collectionId: 'work',
        entryId: 'en_fir0',
        title: 'Fir',
        publishedAt: '2026-01-07',
        draft: false,
        values: { displayOrder: 99 }
      })
    );
    expect(card(files, '/work/')).toEqual(['Fir', 'Birch']);
  });

  it('orders an index with a design of its own the same way: its list of the page’s entries and its browse rows', () => {
    const s = run(
      sorted(projects(), 'field.displayOrder', 'asc'),
      op({ type: 'collection.update', collectionId: 'work', archiveTemplate: 'start' })
    );
    expect(s.collections.work.settings.archiveSort).toEqual({ field: 'field.displayOrder', direction: 'asc' });
    expect(pages(s)[0]).toEqual(['/work/', ['elm', 'cedar']]);
    const files = generateProject(publishedState(s));
    const index = files.get('src/routes/work/+page.svelte')!;
    // The design's list shows the page's entries in that order.
    expect(index.indexOf('"Elm"')).toBeGreaterThan(-1);
    expect(index.indexOf('"Elm"')).toBeLessThan(index.indexOf('"Cedar"'));
    expect(index).not.toContain('"Ash"');
    const rows = JSON.parse(
      files.get(browsePath)!.slice(files.get(browsePath)!.indexOf('['), files.get(browsePath)!.lastIndexOf(']') + 1)
    ) as Array<{ id: string; loops?: unknown[] }>;
    expect(rows.map((r) => short(r.id))).toEqual(['elm', 'cedar', 'ash', 'birch', 'dogwood']);
    expect(rows.every((r) => Array.isArray(r.loops))).toBe(true);
  });

  it('refuses a field the index cannot sort by, and null goes back to the collection’s own order', () => {
    const s = projects();
    expect(() => sorted(s, 'field.featured', 'asc')).toThrow(/text, number or date field.*“Featured”/);
    expect(() => sorted(s, 'field.nothing', 'asc')).toThrow(/"field.nothing" is none of those/);
    expect(() => sorted(s, 'terms.categories', 'asc')).toThrow(/none of those/);
    const update = (archiveSort: unknown) => validateOperation(op({ type: 'collection.update', collectionId: 'work', archiveSort }));
    expect(update({ field: 'title', direction: 'asc' }).ok).toBe(true);
    expect(update(null).ok).toBe(true);
    expect(update({ field: 'title', direction: 'up' }).ok).toBe(false);
    expect(update({ field: 'title' }).ok).toBe(false);
    const cleared = run(sorted(s, 'title', 'desc'), op({ type: 'collection.update', collectionId: 'work', archiveSort: null }));
    expect(cleared.collections.work.settings.archiveSort).toBeUndefined();
    expect(ids(cleared)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    // A field added in the same change can be the one it sorts by.
    const fields = s.collections.work.settings.fields;
    const added = run(
      s,
      op({
        type: 'collection.update',
        collectionId: 'work',
        fields: { ...fields, size: { type: 'number', label: 'Size' } },
        archiveSort: { field: 'field.size', direction: 'desc' }
      })
    );
    expect(added.collections.work.settings.archiveSort).toEqual({ field: 'field.size', direction: 'desc' });
    // Chosen when the collection is made, checked against the fields it is made with.
    const made = run(
      createStarterState('business', 'Studio', false),
      op({
        type: 'collection.create',
        collectionId: 'events',
        kind: 'structured',
        route: '/events/',
        fields: { starts: { type: 'date', label: 'Starts' } },
        archiveSort: { field: 'field.starts', direction: 'desc' }
      })
    );
    expect(made.collections.events.settings.archiveSort).toEqual({ field: 'field.starts', direction: 'desc' });
    expect(() =>
      run(
        createStarterState('business', 'Studio', false),
        op({
          type: 'collection.create',
          collectionId: 'events',
          kind: 'structured',
          route: '/events/',
          archiveSort: { field: 'field.starts', direction: 'desc' }
        })
      )
    ).toThrow(/none of those/);
  });

  it('goes when its field is removed or becomes a kind that cannot sort, and stays when another field changes', () => {
    const s = sorted(projects(), 'field.displayOrder', 'asc');
    const fields = s.collections.work.settings.fields;
    const other = run(
      s,
      op({ type: 'collection.update', collectionId: 'work', fields: { ...fields, client: { ...fields.client, label: 'Customer' } } })
    );
    expect(other.collections.work.settings.archiveSort).toEqual({ field: 'field.displayOrder', direction: 'asc' });
    const { displayOrder: _gone, ...rest } = fields;
    const removed = run(s, op({ type: 'collection.update', collectionId: 'work', fields: rest }));
    expect(removed.collections.work.settings.archiveSort).toBeUndefined();
    expect(ids(removed)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    expect(validateState(removed).filter((d) => d.code === 'COLLECTION_INVALID')).toEqual([]);
    // Rank holds no value, so it can become yes/no.
    const byRank = sorted(s, 'field.rank', 'desc');
    const yesNo = run(
      byRank,
      op({ type: 'collection.update', collectionId: 'work', fields: { ...fields, rank: { type: 'boolean', label: 'Rank' } } })
    );
    expect(yesNo.collections.work.settings.archiveSort).toBeUndefined();
  });

  it('reports a sort a hand edit left that the collection’s fields cannot give, and lists in its own order meanwhile', () => {
    const hand = structuredClone(projects());
    const settings = hand.collections.work.settings as unknown as Record<string, unknown>;
    const problems = () =>
      validateState(hand)
        .filter((d) => d.code === 'COLLECTION_INVALID')
        .map((d) => d.message);
    settings.archiveSort = { field: 'field.featured', direction: 'asc' };
    expect(problems()).toEqual([expect.stringContaining('cannot be sorted by "field.featured"')]);
    expect(ids(hand)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    settings.archiveSort = { field: 'field.displayOrder', direction: 'sideways' };
    expect(problems()).toEqual([expect.stringContaining('order of its index is damaged')]);
    expect(ids(hand)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    // Anything else in it is damage too, and it is not applied.
    settings.archiveSort = { field: 'field.displayOrder', direction: 'asc', by: 'hand' };
    expect(problems()).toEqual([expect.stringContaining('order of its index is damaged')]);
    expect(ids(hand)).toEqual(['ash', 'birch', 'cedar', 'dogwood', 'elm']);
    settings.archiveSort = { field: { toString: null }, direction: 'asc' };
    expect(problems()).toEqual([expect.stringContaining('order of its index is damaged')]);
    expect(validateState(hand).filter((d) => d.code === 'ENTRY_INVALID')).toEqual([]);
  });

  it('sorts text by the runtime’s own collation when Intl refuses the collection’s language code', () => {
    const s = run(sorted(projects(), 'field.client', 'asc'), op({ type: 'collection.update', collectionId: 'work', language: 'zh-yue' }));
    expect(s.collections.work.settings.language).toBe('zh-yue');
    expect(ids(s)).toEqual(['ash', 'birch', 'elm', 'cedar', 'dogwood']);
    expect(card(generateProject(publishedState(s)), '/work/')).toEqual(['Ash', 'Birch']);
  });

  it('shows the sort to the AI in read_project', () => {
    const s = sorted(projects(), 'field.starts', 'desc');
    const work = (projectSummary(s, 1) as unknown as { collections: Array<{ id: string; archiveSort?: unknown }> }).collections.find(
      (c) => c.id === 'work'
    );
    expect(work?.archiveSort).toEqual({ field: 'field.starts', direction: 'desc' });
  });
});
