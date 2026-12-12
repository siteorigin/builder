/**
 * Which designs Welcome shows (renderer/src/components/welcome-picks.ts): the catalogue's featured designs first, in its
 * curated order (#5566), then a range of kinds of site from as many themes as fit, the higher rated themes first among
 * equals, from the Themes view's Featured order.
 */
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT } from '@catalogue/pack';
import { catalogueEntries } from '@catalogue/theme-catalogue';
import type { ProjectThemeChoice } from '@catalogue/theme-choices';
import { designKey, designThemes, galleryDesigns, type Design } from '../../src/renderer/src/lib/design-gallery';
import { designRanks, sortByPriority } from '@catalogue/design-priority';
import { designDiscovery, sortDesigns } from '../../src/renderer/src/lib/design-order';
import { acrossThemes } from '../../src/renderer/src/components/welcome-picks';
import { galleryCatalogue } from './fixtures/gallery-catalogue';

const NOW = new Date('2026-12-09T12:00:00Z');
const app = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const keys = (picked: readonly { design: Design }[]) => picked.map((p) => `${p.design.theme.id}/${p.design.kit.id}`);

/** A design of theme `theme`, kit `kit`, for the kinds of site `types`: all Welcome's choice reads. */
const design = (theme: string, kit: string, types: string[]) =>
  ({ key: designKey(theme, kit), theme: { id: theme }, kit: { id: kit, siteTypes: types } }) as unknown as Design;

describe('the designs Welcome shows', () => {
  it('shows the featured designs first in their curated order, even two of one kind from one theme', () => {
    const list = [
      design('a', 'one', ['business']),
      design('a', 'two', ['business']),
      design('a', 'three', ['portfolio']),
      design('b', 'one', ['hospitality'])
    ];
    const featured = new Set(list.slice(0, 3).map((d) => d.key));
    // Featured: every slot to them, none skipped for variety.
    expect(keys(acrossThemes(list, 3, featured))).toEqual(['a/one', 'a/two', 'a/three']);
    // Not featured: the range of kinds wins, as it always has.
    expect(keys(acrossThemes(list, 3))).toEqual(['a/one', 'b/one', 'a/three']);
    // Fewer featured than slots: the rest for variety, a theme a featured card came from having had its turn.
    expect(keys(acrossThemes(list, 3, new Set([list[1].key])))).toEqual(['a/two', 'b/one', 'a/three']);
    // Each card says the kind it was chosen for.
    expect(acrossThemes(list, 2, featured).map((p) => p.kind)).toEqual(['business', 'business']);
  });

  it('orders the rest by what is left, not by which theme was featured first', () => {
    // A and B each have a featured kit, A's first, and a portfolio kit left; B is rated higher, so its leads the rest.
    const list = [
      design('a', 'f', ['business']),
      design('b', 'f', ['hospitality']),
      design('b', 'p', ['portfolio']),
      design('a', 'p', ['portfolio'])
    ];
    const featured = new Set([list[0].key, list[1].key]);
    expect(keys(acrossThemes(list, 3, featured))).toEqual(['a/f', 'b/f', 'b/p']);
  });

  it('leads the rest with the higher rated themes where variety doesn’t tell them apart', () => {
    const list = [design('low', 'one', ['business']), design('high', 'one', ['business']), design('own', 'one', ['business'])];
    const pick = (ratings: Record<string, number>) => {
      const ranks = designRanks({ themes: Object.entries(ratings).map(([id, rating]) => ({ id, rating })), featured: [] });
      return keys(
        acrossThemes(
          sortByPriority(list, ranks, (d) => ({ theme: d.theme.id, kit: d.kit.id })),
          2
        )
      );
    };
    expect(pick({ low: 8.91, high: 8.92 })).toEqual(['high/one', 'low/one']);
    expect(pick({ low: 8.92, high: 8.91 })).toEqual(['low/one', 'high/one']);
  });

  it('leads with the catalogue’s six featured designs, in its order, whatever its ratings', () => {
    const { index } = galleryCatalogue(NOW);
    const entries = catalogueEntries(index, app, NOW, { packs: [], committed: new Set() });
    const choices: ProjectThemeChoice[] = entries.map((theme) => ({ kind: 'available', theme, release: theme.releases[0] }));
    const designs = galleryDesigns(designThemes(choices));
    const featured = [
      'atlas/conference',
      'harbor/restaurant',
      'quill/magazine',
      'meadow/wedding',
      'cinder/photographer',
      'juniper/architect'
    ];
    for (const ratings of [{}, { tidal: 9, atlas: 0.5 }] as Record<string, number>[]) {
      const discovery = designDiscovery({
        themes: entries.map((t) => (t.id in ratings ? { ...t, rating: ratings[t.id] } : t)),
        featured: index.featured ?? []
      });
      const sorted = sortDesigns(designs, 'featured', discovery);
      const keysOf = new Set(sorted.filter((d) => discovery.featured.has(d.key)).map((d) => d.key));
      expect(keys(acrossThemes(sorted, 8, keysOf)).slice(0, 6)).toEqual(featured);
    }
  });
});
