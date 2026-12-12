/** A listing in Pages is a way to get to an existing address, independent of the page outline and of entry layouts. */
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { archivePages, collectionIndexRoutes, isIndexArchive } from '@shared/archives';
import { collectionPageMenuItems, collectionPages, indexRowId } from '../../src/renderer/src/lib/collection-pages';
import { pageChoices } from '../../src/renderer/src/lib/page-switch';
import { languageFound, pageLanguageMarks } from '../../src/renderer/src/panels/page-language-marks';

const site = createStarterState('business', 'A studio', false);
const state = applyOperations(site, [
  { type: 'collection.create', collectionId: 'services', name: 'Services', route: '/services/', archiveTemplate: 'start' },
  { type: 'collection.create', collectionId: 'people', name: 'People', kind: 'structured', route: '/people/', addToNavigation: true },
  { type: 'collection.create', collectionId: 'clients', name: 'Clients', pages: { detail: false, archive: false } },
  { type: 'collection.create', collectionId: 'cases', name: 'Case studies', route: '/cases/', pages: { detail: true, archive: false } },
  { type: 'collection.create', collectionId: 'posts', addToNavigation: true },
  { type: 'collection.update', collectionId: 'posts', pageSize: 1 },
  { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'First', publishedAt: '2026-01-10', draft: false },
  { type: 'entry.create', collectionId: 'posts', entryId: 'en_second', title: 'Second', publishedAt: '2026-01-11', draft: false }
]).state;

describe('Collection pages in the page switchers', () => {
  it('includes empty, ready-made and custom listings once each, without adding entries, pagination or unlisted collections', () => {
    expect(archivePages(state).some((p) => p.page === 2)).toBe(true);
    const rows = collectionPages(state);
    expect([...rows.values()].map((p) => [p.title, p.route, p.menuLabels])).toEqual([
      ['People', '/people/', ['People']],
      ['Posts', '/blog/', ['Blog']],
      ['Services', '/services/', []]
    ]);
    expect(rows.get(indexRowId('people'))?.collectionId).toBe('people');
    expect(state.site.pageOrder).toEqual(site.site.pageOrder);
    expect(pageChoices(state)).toEqual(pageChoices(site));
    expect(state.collections.people.settings.archiveTemplate).toBeUndefined();
  });

  it('uses only real destinations, tracking a change of address, language or page settings on the next snapshot', () => {
    const before = collectionPages(state);
    const changed = applyOperations(state, [
      { type: 'collection.update', collectionId: 'services', route: '/fr/services/', language: 'fr' },
      { type: 'collection.update', collectionId: 'cases', pages: { detail: true, archive: true } }
    ]).state;
    const rows = collectionPages(changed);
    expect(rows.get(indexRowId('cases'))?.route).toBe('/cases/');
    expect(rows.get(indexRowId('services'))).toMatchObject({ route: '/fr/services/', language: 'fr' });
    expect(before.get(indexRowId('services'))?.route).toBe('/services/');
    const marks = pageLanguageMarks(changed, rows.values());
    expect(languageFound(marks!.get(indexRowId('services'))!, 'french')).toBe(true);
    expect(marks!.get(indexRowId('people'))?.code).toBe('EN');
    const hidden = applyOperations(changed, [
      { type: 'collection.update', collectionId: 'cases', pages: { detail: true, archive: false } }
    ]).state;
    expect(collectionPages(hidden).has(indexRowId('cases'))).toBe(false);
  });

  it('omits an index when another page already owns its address, as the website does', () => {
    const collided = structuredClone(state);
    collided.collections.people.settings.route = Object.values(collided.pages).find((p) => p.route !== '/')!.route;
    expect(collectionPages(collided).has(indexRowId('people'))).toBe(false);
    for (const project of [state, collided]) {
      const generated = archivePages(project).filter((p) => isIndexArchive(p) && p.page === 1);
      expect(collectionIndexRoutes(project)).toEqual(Object.fromEntries(generated.map((p) => [p.collectionId, p.route])));
    }
  });

  it('checks only the current listing and passes the collection ID to the preview action', () => {
    const open = vi.fn();
    expect(collectionPageMenuItems(site, null, open)).toEqual([]);
    const items = collectionPageMenuItems(state, 'people', open);
    expect(items[0]).toEqual({ heading: 'Collection pages' });
    const rows = items.filter((item) => 'checked' in item);
    expect(rows.filter((item) => item.checked).map((item) => item.hint)).toEqual(['/people/']);
    rows.find((item) => item.hint === '/services/')!.onSelect();
    expect(open).toHaveBeenCalledWith('services');
  });
});
