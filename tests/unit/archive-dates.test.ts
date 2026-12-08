/**
 * A collection's index that lists only entries dated today or later, or only those before today (#4227): its later
 * pages, page count and term archives follow, whichever layout it shows; the generated website is worked out on the
 * day it is generated, and made again for the same project on a later day; entries left out keep their own pages.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { browseControls, browseIndexFile } from '@generator/collection-browse';
import { GenerationCache } from '@generator/cache';
import { ValidationCache } from '@engine/validation-cache';
import { archivePages, deliveredArchives, termArchiveAwaiter } from '@shared/archives';
import { archiveDatesOf, archiveEntries } from '@shared/archive-sort';
import { publishedEntries } from '@shared/entry-feed';
import { projectSummary } from '@agent/context';
import { DEFINE_COLLECTION_ARGS } from '@agent/collection-tools';
import { ProjectSession } from '../../src/main/project/session';
import { leaveOutDrafts } from '../../src/main/export';
import { exportDay, onExportDay } from '../../src/main/export-day';
import { changedParts, websitePrint } from '../../src/main/later-edits';
import { eachStateDay } from '@generator/collection-query';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const op = (o: Record<string, unknown>) => o as unknown as EditOperation;
const TODAY = '2026-03-10';

const event = (id: string, title: string, starts: string, extra: Record<string, unknown> = {}) =>
  op({
    type: 'entry.create',
    collectionId: 'events',
    entryId: id,
    title,
    publishedAt: '2026-01-01',
    draft: false,
    values: { starts },
    ...extra
  });

/**
 * Events two to a page, listed by their start: two in the past (Old, the only one filed under Retro, and Eve, the day
 * before), two today (Daylong, a day alone, and Morning, at 00:01, which a day alone sorts before), two to come (Next,
 * tomorrow, and Later) and one with no start (Undated), plus a draft to come. Their own order runs against their starts,
 * so only the sort orders them.
 */
function events(): ProjectState {
  return run(
    createStarterState('business', 'Studio', false),
    op({ type: 'site.update', baseUrl: 'https://example.com' }),
    op({
      type: 'collection.create',
      collectionId: 'events',
      name: 'Events',
      kind: 'structured',
      route: '/events/',
      pageSize: 2,
      taxonomies: {
        categories: { label: 'Categories', terms: { talks: { label: 'Talks' }, retro: { label: 'Retro' } } }
      },
      fields: {
        starts: { type: 'date', label: 'Starts', time: true },
        ends: { type: 'date', label: 'Ends' },
        featured: { type: 'boolean', label: 'Featured' }
      },
      browse: { search: true, filters: ['terms.categories'] },
      archiveSort: { field: 'field.starts', direction: 'asc' }
    }),
    event('en_old0', 'Old', '2026-03-01', { terms: { categories: ['retro'] } }),
    event('en_eve0', 'Eve', '2026-03-09', { terms: { categories: ['talks'] } }),
    event('en_morn', 'Morning', '2026-03-10T00:01', { terms: { categories: ['talks'] } }),
    event('en_noon', 'Daylong', '2026-03-10', { terms: { categories: ['talks'] } }),
    event('en_next', 'Next', '2026-03-11', { terms: { categories: ['talks'] } }),
    event('en_late', 'Later', '2026-04-01'),
    event('en_none', 'Undated', ''),
    event('en_draft', 'Draft', '2026-03-20', { draft: true }),
    op({
      type: 'entry.reorder',
      collectionId: 'events',
      entryIds: ['en_none', 'en_late', 'en_next', 'en_noon', 'en_morn', 'en_eve0', 'en_old0', 'en_draft']
    })
  );
}

const dated = (s: ProjectState, show: 'upcoming' | 'past' | null, field = 'field.starts') =>
  run(s, op({ type: 'collection.update', collectionId: 'events', archiveDates: show && { field, show } }));
const short = (id: string) => id.slice(3).replace(/0$/, '');
const ids = (s: ProjectState, today = TODAY) => archiveEntries(s, s.collections.events, today).map((e) => short(e.id));
const pages = (s: ProjectState, term?: string, today = TODAY) =>
  archivePages(s, today)
    .filter((p) => p.collectionId === 'events' && !p.authorId && p.term?.id === term)
    .map((p) => [p.route, p.entryIds.map(short)]);
const browsePath = `${RUNTIME_DIR}/${browseIndexFile('events')}`;
const browseIds = (source: string) =>
  (JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1)) as Array<{ id: string }>).map((r) => short(r.id));
const cardTitles = (source: string) => [...source.matchAll(/class="so-archive__title"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
const routeFile = (route: string) => `src/routes/${route.replace(/^\/|\/$/g, '')}/+page.svelte`;
const card = (files: Map<string, string>, route: string) => cardTitles(files.get(routeFile(route))!);
const authorPages = (s: ProjectState, today = TODAY) =>
  archivePages(s, today)
    .filter((p) => p.collectionId === 'events' && p.authorId)
    .map((p) => [p.route, p.entryIds.map(short)]);
const sitemap = (files: Map<string, string>) =>
  [...files.get('static/sitemap.xml')!.matchAll(/<loc>[^<]*?(\/events\/[^<]*)<\/loc>/g)].map((m) => m[1]);
/** Noon on a day of March 2026, on this computer's calendar. */
const onDay = (day: number, hour = 12, minute = 0) => vi.setSystemTime(new Date(2026, 2, day, hour, minute));

afterEach(() => {
  vi.useRealTimers();
});

describe('archive dates (#4227)', () => {
  it('lists every published entry while none are chosen', () => {
    const s = events();
    expect(ids(s)).toEqual(['old', 'eve', 'noon', 'morn', 'next', 'late', 'none']);
    expect(
      archiveEntries(s, s.collections.events, TODAY)
        .map((e) => e.id)
        .sort()
    ).toEqual(
      publishedEntries(s, s.collections.events)
        .map((e) => e.id)
        .sort()
    );
    expect(pages(s).map(([route]) => route)).toEqual(['/events/', '/events/page/2/', '/events/page/3/', '/events/page/4/']);
  });

  it('keeps only entries dated today or later, a time today counting as today, and none without a date', () => {
    const s = dated(events(), 'upcoming');
    expect(s.collections.events.settings.archiveDates).toEqual({ field: 'field.starts', show: 'upcoming' });
    expect(s.collections.events.entries.en_morn.values.starts).toBe('2026-03-10T00:01');
    expect(ids(s)).toEqual(['noon', 'morn', 'next', 'late']);
    // Late in the evening, then the next day, by the date given.
    expect(ids(s, '2026-03-11')).toEqual(['next', 'late']);
    expect(ids(s, '2026-04-02')).toEqual([]);
  });

  it('keeps only entries dated before today, none of today’s', () => {
    const s = dated(events(), 'past');
    expect(ids(s)).toEqual(['old', 'eve']);
    expect(ids(s, '2026-03-11')).toEqual(['old', 'eve', 'noon', 'morn']);
    // Ordered as the sort says, whichever way.
    const latest = run(
      s,
      op({ type: 'collection.update', collectionId: 'events', archiveSort: { field: 'field.starts', direction: 'desc' } })
    );
    expect(ids(latest, '2026-03-11')).toEqual(['morn', 'noon', 'eve', 'old']);
  });

  it('pages the index and its term archives by the entries that remain, and a term with none left has no archive', () => {
    const s = events();
    const up = dated(s, 'upcoming');
    expect(pages(up)).toEqual([
      ['/events/', ['noon', 'morn']],
      ['/events/page/2/', ['next', 'late']]
    ]);
    expect(pages(up, 'talks')).toEqual([
      ['/events/category/talks/', ['noon', 'morn']],
      ['/events/category/talks/page/2/', ['next']]
    ]);
    expect(pages(up, 'retro')).toEqual([]);
    // Each page of a series links to the pages beside it, and says how many there are.
    const series = (...routes: string[]) =>
      archivePages(up, TODAY)
        .filter((p) => routes.includes(p.route))
        .map((p) => [p.page, p.pages, p.prev, p.next]);
    expect(series('/events/', '/events/page/2/')).toEqual([
      [1, 2, undefined, '/events/page/2/'],
      [2, 2, '/events/', undefined]
    ]);
    expect(series('/events/category/talks/', '/events/category/talks/page/2/')).toEqual([
      [1, 2, undefined, '/events/category/talks/page/2/'],
      [2, 2, '/events/category/talks/', undefined]
    ]);
    const past = dated(s, 'past');
    expect(pages(past)).toEqual([['/events/', ['old', 'eve']]]);
    expect(pages(past, 'retro')).toEqual([['/events/category/retro/', ['old']]]);
    expect(pages(past, 'talks')).toEqual([['/events/category/talks/', ['eve']]]);
    // An index with nothing to list keeps its first page.
    expect(pages(up, undefined, '2026-05-01')).toEqual([['/events/', []]]);
  });

  it('waits for a term’s archive while every entry filed under it is left out, as for one with none published', () => {
    const up = dated(events(), 'upcoming');
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    expect(termArchiveAwaiter(up)('events', '/events/category/retro/')).toEqual({ taxonomy: 'categories', id: 'retro' });
    expect(termArchiveAwaiter(up)('events', '/events/category/talks/')).toBeUndefined();
    expect(termArchiveAwaiter(dated(up, 'past'))('events', '/events/category/retro/')).toBeUndefined();
    // As one filed only under a draft, which is dated for the index.
    const drafted = run(up, op({ type: 'entry.update', collectionId: 'events', entryId: 'en_draft', terms: { categories: ['retro'] } }));
    expect(termArchiveAwaiter(drafted)('events', '/events/category/retro/')).toEqual({ taxonomy: 'categories', id: 'retro' });
  });

  it('writes the website’s index, its pages, browsing and sitemap for the day it is generated on, and entries left out keep their pages', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const s = dated(events(), 'upcoming');
    const files = generateProject(publishedState(s));
    expect(card(files, '/events/')).toEqual(['Daylong', 'Morning']);
    expect(card(files, '/events/page/2/')).toEqual(['Next', 'Later']);
    expect(files.has(routeFile('/events/page/3/'))).toBe(false);
    expect(files.has(routeFile('/events/category/retro/'))).toBe(false);
    expect(card(files, '/events/category/talks/')).toEqual(['Daylong', 'Morning']);
    expect(card(files, '/events/category/talks/page/2/')).toEqual(['Next']);
    expect(browseIds(files.get(browsePath)!)).toEqual(['noon', 'morn', 'next', 'late']);
    // Browsing offers only the categories an entry it lists has.
    expect(browseControls(s, 'events').filters.flatMap((f) => (f.kind === 'choice' ? f.options.map((o) => o.value) : []))).toEqual([
      'talks'
    ]);
    const listed = sitemap(files);
    expect(listed).toEqual(
      expect.arrayContaining(['/events/', '/events/page/2/', '/events/category/talks/', '/events/category/talks/page/2/'])
    );
    expect(listed).not.toContain('/events/category/retro/');
    expect(listed).not.toContain('/events/page/3/');
    // Every entry left out still has its own page, listed in the sitemap.
    for (const slug of ['old', 'eve', 'undated']) {
      expect(files.has(routeFile(`/events/${slug}/`))).toBe(true);
      expect(listed).toContain(`/events/${slug}/`);
    }
    // With nothing to pick by, every entry again.
    const all = generateProject(publishedState(dated(s, null)));
    expect(card(all, '/events/')).toEqual(['Old', 'Eve']);
    expect(all.has(routeFile('/events/page/4/'))).toBe(true);
  });

  it('lists the same entries in an index with a design of its own', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const s = run(dated(events(), 'past'), op({ type: 'collection.update', collectionId: 'events', archiveTemplate: 'start' }));
    expect(s.collections.events.settings.archiveDates).toEqual({ field: 'field.starts', show: 'past' });
    const files = generateProject(publishedState(s));
    const index = files.get(routeFile('/events/'))!;
    expect(index.indexOf('"Old"')).toBeGreaterThan(-1);
    expect(index.indexOf('"Old"')).toBeLessThan(index.indexOf('"Eve"'));
    for (const title of ['Daylong', 'Morning', 'Next', 'Later', 'Undated']) expect(index).not.toContain(`"${title}"`);
    expect(browseIds(files.get(browsePath)!)).toEqual(['old', 'eve']);
  });

  it('makes the index again for the very same project in a cached run on a later day, as a cold run would', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cache = new GenerationCache();
    const s = dated(events(), 'upcoming');
    onDay(10, 23, 59);
    let files = generateProject(s, { instrument: false }, cache);
    expect(card(files, '/events/')).toEqual(['Daylong', 'Morning']);
    expect(cache.day).toBe('2026-03-10');
    generateProject(s, { instrument: false }, cache);
    expect(cache.made).toEqual([]);
    onDay(11, 0, 1);
    files = generateProject(s, { instrument: false }, cache);
    expect(cache.day).toBe('2026-03-11');
    expect(card(files, '/events/')).toEqual(['Next', 'Later']);
    expect(files.has(routeFile('/events/page/2/'))).toBe(false);
    expect(sitemap(files)).not.toContain('/events/page/2/');
    expect(card(files, '/events/category/talks/')).toEqual(['Next']);
    expect(files.has(routeFile('/events/category/talks/page/2/'))).toBe(false);
    expect(browseIds(files.get(browsePath)!)).toEqual(['next', 'late']);
    const cold = generateProject(s, { instrument: false });
    for (const path of [routeFile('/events/'), routeFile('/events/category/talks/'), browsePath, 'static/sitemap.xml'])
      expect(files.get(path)).toBe(cold.get(path));
    // What reads nothing of the date is kept.
    expect(cache.made).not.toContain('app.html');
  });

  it('refuses a field that is not one of its date fields, and null lists every entry again', () => {
    const s = events();
    expect(() => dated(s, 'upcoming', 'field.featured')).toThrow(/date fields.*“Featured” is not one/);
    expect(() => dated(s, 'upcoming', 'publishedAt')).toThrow(/“Publication date” is not one/);
    expect(() => dated(s, 'upcoming', 'field.nothing')).toThrow(/"field.nothing" is not one/);
    const update = (archiveDates: unknown) => validateOperation(op({ type: 'collection.update', collectionId: 'events', archiveDates }));
    expect(update({ field: 'field.ends', show: 'past' }).ok).toBe(true);
    expect(update(null).ok).toBe(true);
    expect(update({ field: 'field.ends', show: 'soon' }).ok).toBe(false);
    expect(update({ field: 'field.ends' }).ok).toBe(false);
    expect(update({ field: 'field.ends', show: 'past', today: '2026-01-01' }).ok).toBe(false);
    const cleared = dated(dated(s, 'upcoming'), null);
    expect(cleared.collections.events.settings.archiveDates).toBeUndefined();
    expect(ids(cleared)).toEqual(['old', 'eve', 'noon', 'morn', 'next', 'late', 'none']);
    // By another date field: only Old and Eve end today or later (Old ends long after it starts, Eve today).
    expect(ids(dated(s, 'upcoming', 'field.ends'))).toEqual([]);
    const ending = run(
      s,
      op({ type: 'entry.update', collectionId: 'events', entryId: 'en_old0', values: { starts: '2026-03-01', ends: '2026-03-31' } }),
      op({ type: 'entry.update', collectionId: 'events', entryId: 'en_eve0', values: { starts: '2026-03-09', ends: '2026-03-10' } }),
      op({ type: 'entry.update', collectionId: 'events', entryId: 'en_next', values: { starts: '2026-03-11', ends: '2026-03-09' } })
    );
    expect(ids(dated(ending, 'upcoming', 'field.ends'))).toEqual(['old', 'eve']);
    expect(ids(dated(ending, 'past', 'field.ends'))).toEqual(['next']);
    // Chosen when the collection is made, checked against the fields it is made with.
    const made = (fields: Record<string, unknown>) =>
      run(
        createStarterState('business', 'Studio', false),
        op({
          type: 'collection.create',
          collectionId: 'gigs',
          kind: 'structured',
          route: '/gigs/',
          fields,
          archiveDates: { field: 'field.on', show: 'upcoming' }
        })
      );
    expect(made({ on: { type: 'date', label: 'On' } }).collections.gigs.settings.archiveDates).toEqual({
      field: 'field.on',
      show: 'upcoming'
    });
    expect(() => made({})).toThrow(/is not one/);
  });

  it('goes when its field is removed or stops being a date, and stays when another field changes', () => {
    const s = dated(events(), 'upcoming', 'field.ends');
    const fields = s.collections.events.settings.fields;
    const other = run(
      s,
      op({ type: 'collection.update', collectionId: 'events', fields: { ...fields, featured: { ...fields.featured, label: 'Promoted' } } })
    );
    expect(other.collections.events.settings.archiveDates).toEqual({ field: 'field.ends', show: 'upcoming' });
    const { ends: _gone, ...rest } = fields;
    const removed = run(s, op({ type: 'collection.update', collectionId: 'events', fields: rest }));
    expect(removed.collections.events.settings.archiveDates).toBeUndefined();
    expect(validateState(removed).filter((d) => d.code === 'COLLECTION_INVALID')).toEqual([]);
    // Ends holds no value, so it can become text.
    const text = run(
      s,
      op({ type: 'collection.update', collectionId: 'events', fields: { ...fields, ends: { type: 'string', label: 'Ends' } } })
    );
    expect(text.collections.events.settings.archiveDates).toBeUndefined();
    // Its only date field gone, the collection lists every published entry again.
    const { starts: _starts, ends: _ends, ...undated } = fields;
    const none = run(dated(events(), 'upcoming'), op({ type: 'collection.update', collectionId: 'events', fields: undated }));
    expect(none.collections.events.settings.archiveDates).toBeUndefined();
    expect(none.collections.events.settings.archiveSort).toBeUndefined();
    expect(
      archiveEntries(none, none.collections.events, TODAY)
        .map((e) => short(e.id))
        .sort()
    ).toEqual(['eve', 'late', 'morn', 'next', 'none', 'noon', 'old'].sort());
  });

  it('reports what a hand edit left that its fields cannot give, and lists every entry meanwhile', () => {
    const hand = structuredClone(events());
    const settings = hand.collections.events.settings as unknown as Record<string, unknown>;
    const problems = () =>
      validateState(hand)
        .filter((d) => d.code === 'COLLECTION_INVALID')
        .map((d) => d.message);
    const every = ['old', 'eve', 'noon', 'morn', 'next', 'late', 'none'];
    settings.archiveDates = { field: 'field.starts', show: 'upcoming' };
    expect(problems()).toEqual([]);
    expect(ids(hand)).toEqual(['noon', 'morn', 'next', 'late']);
    settings.archiveDates = { field: 'field.featured', show: 'upcoming' };
    expect(problems()).toEqual([expect.stringContaining('cannot pick entries by "field.featured"')]);
    expect(ids(hand)).toEqual(every);
    for (const damaged of [
      { field: 'field.starts', show: 'soon' },
      { field: 'field.starts', show: 'upcoming', today: TODAY },
      { field: 7, show: 'past' },
      'upcoming',
      ['field.starts', 'upcoming']
    ]) {
      settings.archiveDates = damaged;
      expect(problems()).toEqual([expect.stringContaining('which entries its index lists is damaged')]);
      expect(archiveDatesOf(hand.collections.events.settings)).toBeUndefined();
      expect(ids(hand)).toEqual(every);
    }
  });

  it('gives an author a page for the entries the index lists, and none for one credited only on entries it leaves out', () => {
    const credited = (s: ProjectState) =>
      run(
        s,
        op({ type: 'author.create', authorId: 'au_ana1', name: 'Ana', slug: 'ana' }),
        op({ type: 'author.create', authorId: 'au_sam1', name: 'Sam', slug: 'sam' }),
        op({ type: 'collection.update', collectionId: 'events', authorArchives: true }),
        ...['en_old0', 'en_next', 'en_late', 'en_noon'].map((entryId) =>
          op({ type: 'entry.update', collectionId: 'events', entryId, authors: [{ authorId: 'au_ana1' }] })
        ),
        op({ type: 'entry.update', collectionId: 'events', entryId: 'en_eve0', authors: [{ authorId: 'au_sam1' }] })
      );
    const up = credited(dated(events(), 'upcoming'));
    expect(authorPages(up)).toEqual([
      ['/events/author/ana/', ['noon', 'next']],
      ['/events/author/ana/page/2/', ['late']]
    ]);
    const past = credited(dated(events(), 'past'));
    expect(authorPages(past)).toEqual([
      ['/events/author/ana/', ['old']],
      ['/events/author/sam/', ['eve']]
    ]);
    // Every entry, with the choice cleared.
    expect(authorPages(dated(up, null)).map(([route]) => route)).toEqual([
      '/events/author/ana/',
      '/events/author/ana/page/2/',
      '/events/author/sam/'
    ]);
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const listed = sitemap(generateProject(publishedState(up)));
    expect(listed).toEqual(expect.arrayContaining(['/events/author/ana/', '/events/author/ana/page/2/']));
    expect(listed).not.toContain('/events/author/sam/');
  });

  it('lists an index’s entries on the day a run is given, whatever this computer’s date, and records the archives of that day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const live = publishedState(dated(events(), 'upcoming'));
    expect(card(generateProject(live, { today: '2026-03-11' }), '/events/')).toEqual(['Next', 'Later']);
    const cache = new GenerationCache();
    expect(card(generateProject(live, { instrument: false, today: '2026-03-11' }, cache), '/events/')).toEqual(['Next', 'Later']);
    expect(card(generateProject(live, { instrument: false }, cache), '/events/')).toEqual(['Daylong', 'Morning']);
    // What an export delivered on a day, whichever day it is recorded on.
    const routes = (day?: string) => deliveredArchives(live, day).map((a) => a.route);
    expect(routes('2026-03-11')).toEqual(['/events/', '/events/category/talks/']);
    expect(routes()).toEqual(['/events/', '/events/page/2/', '/events/category/talks/', '/events/category/talks/page/2/']);
  });

  it('keeps what validation worked out of a project for the day it was worked out on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = dated(events(), 'upcoming');
    const cache = new ValidationCache();
    const places = () => archivePages(s).map((p) => p.route);
    onDay(10, 23, 59);
    const before = cache.keeper(s).shared('archivePlaces', places);
    expect(cache.keeper(s).shared('archivePlaces', () => [])).toBe(before);
    // Past midnight the same project, kept parts and all, is checked again.
    onDay(11, 0, 1);
    expect(cache.keeper(s).shared('archivePlaces', places)).toEqual(['/events/', '/events/category/talks/']);
    expect(before).toContain('/events/page/2/');
    // While an export runs on a day of its own, its checks are that day's, and today's again after.
    await onExportDay('2026-03-10', async () => expect(cache.keeper(s).shared('archivePlaces', places)).toEqual(before));
    expect(cache.keeper(s).shared('archivePlaces', places)).toEqual(['/events/', '/events/category/talks/']);
  });

  it('works out again on another day what it keeps for each state, and keeps it on the same day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = events();
    const kept = eachStateDay<number>();
    let made = 0;
    onDay(10, 23, 59);
    expect([kept(s, () => ++made), kept(s, () => ++made)]).toEqual([1, 1]);
    onDay(11, 0, 1);
    expect(kept(s, () => ++made)).toBe(2);
    // An export's day is the day it is listed on while the export runs, and today's again after.
    return onExportDay('2026-03-10', async () => expect(kept(s, () => ++made)).toBe(3)).then(() => expect(kept(s, () => ++made)).toBe(4));
  });

  it('leaves the website’s print, which the publish status compares, to the documents whatever the day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = dated(events(), 'upcoming');
    onDay(10);
    const [published, routes] = [websitePrint(s), archivePages(s).map((p) => p.route)];
    // The day after, the index lists fewer pages, yet nothing the author edited has changed: the published lists stay
    // as they are until the next publish, as the Show info tip says.
    onDay(11);
    expect(archivePages(s).map((p) => p.route)).not.toEqual(routes);
    expect(changedParts(published, websitePrint({ ...s }))).toEqual([]);
  });

  it('shows the choice to the AI in read_project, and define_collection takes it', () => {
    const s = dated(events(), 'past');
    const summary = projectSummary(s, 1) as unknown as { collections: Array<{ id: string; archiveDates?: unknown }> };
    expect(summary.collections.find((c) => c.id === 'events')?.archiveDates).toEqual({ field: 'field.starts', show: 'past' });
    const define = (archiveDates: unknown) =>
      DEFINE_COLLECTION_ARGS.safeParse({ action: 'update', collectionId: 'events', archiveDates }).success;
    expect(define({ field: 'field.starts', show: 'upcoming' })).toBe(true);
    expect(define(null)).toBe(true);
    expect(define({ field: 'field.starts', show: 'soon' })).toBe(false);
  });
});

describe('an open project on a later day (#4227)', () => {
  it('makes its website’s files again for today when asked, so an export carries today’s index', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const d = mkdtempSync(join(tmpdir(), 'so-archive-dates-'));
    const s = await ProjectSession.create(d, dated(events(), 'upcoming'));
    try {
      const index = join(d, routeFile('/events/'));
      expect(cardTitles(readFileSync(index, 'utf8'))).toEqual(['Daylong', 'Morning']);
      // Made today already: nothing to do.
      expect(s.filesDay).toBe('2026-03-10');
      expect(await s.followToday()).toBe(false);
      const events: unknown[] = [];
      s.on('changed', (e) => events.push(e));
      const revision = s.revision;
      const state = s.state;
      onDay(11);
      // Files made only in memory (as a check of the code makes them) leave those on disk as they were.
      expect(card(s.websiteFiles(), '/events/')).toEqual(['Next', 'Later']);
      expect(s.filesDay).toBe('2026-03-10');
      expect(cardTitles(readFileSync(index, 'utf8'))).toEqual(['Daylong', 'Morning']);
      expect(await s.followToday()).toBe(true);
      expect(s.filesDay).toBe('2026-03-11');
      expect(cardTitles(readFileSync(index, 'utf8'))).toEqual(['Next', 'Later']);
      // Nothing of the project changed: the same state, said as a change of its files at the same revision.
      expect(s.state).toBe(state);
      expect(events).toEqual([
        expect.objectContaining({
          revision,
          changedDocs: [],
          source: 'system',
          changedFiles: expect.arrayContaining([routeFile('/events/')])
        })
      ]);
      expect(await s.followToday()).toBe(false);
      expect(events).toHaveLength(1);
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('has an export read its own day for its archives throughout, while generation and everything else keep today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const live = publishedState(dated(events(), 'upcoming'));
    const routes = () => archivePages(live).map((p) => p.route);
    const today = ['/events/', '/events/page/2/', '/events/category/talks/', '/events/category/talks/page/2/'];
    // A preview's day, the next one, across the export's awaits; an export inside it keeps it.
    const seen = await onExportDay('2026-03-11', async () => {
      await new Promise((r) => setImmediate(r));
      const inner = await onExportDay('2026-03-12', async () => exportDay());
      return {
        routes: routes(),
        delivered: deliveredArchives(live).map((a) => a.route),
        inner,
        index: card(generateProject(live), '/events/')
      };
    });
    expect(seen.routes).toEqual(['/events/', '/events/category/talks/']);
    expect(seen.delivered).toEqual(seen.routes);
    expect(seen.inner).toBe('2026-03-11');
    // The project's own files follow today, inside an export too.
    expect(seen.index).toEqual(['Daylong', 'Morning']);
    // Outside it, today; an export with no day of its own takes today's.
    expect(routes()).toEqual(today);
    expect(exportDay()).toBeUndefined();
    expect(await onExportDay(undefined, async () => routes())).toEqual(today);
  });

  it('saves the project on today’s date whatever export queued the save, and records what the export delivered on its day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const d = mkdtempSync(join(tmpdir(), 'so-archive-dates-'));
    const s = await ProjectSession.create(d, dated(events(), 'upcoming'));
    try {
      const seen: Array<string | undefined> = [];
      s.on('changed', () => seen.push(exportDay()));
      onDay(11);
      // A preview of the day before, published live today: its export brings the project's own files to today.
      await onExportDay('2026-03-10', async () => {
        expect(await s.followToday()).toBe(true);
        expect(await s.recordPublished(publishedState(s.state), exportDay())).toBeNull();
      });
      expect(s.filesDay).toBe('2026-03-11');
      expect(cardTitles(readFileSync(join(d, routeFile('/events/')), 'utf8'))).toEqual(['Next', 'Later']);
      // What the editor was told of both, outside the export's day.
      expect(seen).toEqual([undefined, undefined]);
      // The addresses that export delivered: those of the day it was built for.
      expect(Object.keys(s.state.published?.archives ?? {})).toEqual(
        expect.arrayContaining(['/events/', '/events/page/2/', '/events/category/talks/page/2/'])
      );
    } finally {
      await s.close();
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('brings a staged copy made on one day to the day its website is built for, either way, drafts left out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    onDay(10);
    const d = mkdtempSync(join(tmpdir(), 'so-archive-dates-'));
    const state = dated(events(), 'upcoming');
    const s = await ProjectSession.create(d, state);
    await s.close();
    try {
      const at = (route: string) => join(d, routeFile(route));
      const manifest = () =>
        JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')) as { files: Record<string, string> };
      const listed = (route: string) => Object.hasOwn(manifest().files, routeFile(route));
      expect(cardTitles(readFileSync(at('/events/'), 'utf8'))).toEqual(['Daylong', 'Morning']);
      expect(listed('/events/page/2/')).toBe(true);
      expect(existsSync(at('/events/draft/'))).toBe(true);
      // Built the next day: the files list that day's entries, and the draft's page goes.
      await leaveOutDrafts(d, state, publishedState(state), undefined, { made: '2026-03-10', built: '2026-03-11' });
      expect(cardTitles(readFileSync(at('/events/'), 'utf8'))).toEqual(['Next', 'Later']);
      expect(existsSync(at('/events/page/2/'))).toBe(false);
      expect(listed('/events/page/2/')).toBe(false);
      expect(cardTitles(readFileSync(at('/events/category/talks/'), 'utf8'))).toEqual(['Next']);
      expect(existsSync(at('/events/draft/'))).toBe(false);
      // And back to the day before, as a preview published live the next day is built.
      const live = publishedState(state);
      await leaveOutDrafts(d, live, live, undefined, { made: '2026-03-11', built: '2026-03-10' });
      expect(cardTitles(readFileSync(at('/events/'), 'utf8'))).toEqual(['Daylong', 'Morning']);
      expect(cardTitles(readFileSync(at('/events/page/2/'), 'utf8'))).toEqual(['Next', 'Later']);
      expect(listed('/events/page/2/')).toBe(true);
      expect(cardTitles(readFileSync(at('/events/category/talks/page/2/'), 'utf8'))).toEqual(['Next']);
      // Made on the day it is built for, with nothing to leave out: left as it is, its manifest too.
      const before = [readFileSync(at('/events/'), 'utf8'), readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')];
      await leaveOutDrafts(d, live, live, undefined, { made: '2026-03-10', built: '2026-03-10' });
      expect([readFileSync(at('/events/'), 'utf8'), readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')]).toEqual(before);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
