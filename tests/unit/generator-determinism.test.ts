/**
 * The generator's output is a function of the project's documents alone (#4613): the same state makes the same bytes
 * on every run, whatever order its records' keys were written in and whatever time zone the computer is set to, for
 * the exported website and for the editor's instrumented preview alike. The generation cache and an export's
 * comparison with what it last wrote both rely on it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { definitionKeepsOrder } from '@engine/shipped-copy';
import { FIXTURES, fixtureState } from '../../scripts/perf/fixtures';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const op = (o: Record<string, unknown>) => o as unknown as EditOperation;
const created = (s: ProjectState, o: Record<string, unknown>) => applyOperations(s, [op(o)]);

/**
 * Records whose key order is part of what the project says, so a reordering is a different project, not the same one
 * written another way: in a component's definition, those definitionKeepsOrder names (its properties and their fields,
 * the order the editor offers them in; its variant axes, where a later one's styles win); in a collection's settings,
 * its fields (a card's facts follow them) and its taxonomies and their terms (the order they are offered and archived
 * in). Everything else is a lookup whose order means nothing, an entry's terms among them.
 */
const keepsOrder = (path: readonly string[]): boolean => {
  if (path[0] === 'components' && path.length > 2) return definitionKeepsOrder(path.slice(2));
  if (path[0] !== 'collections' || path[2] !== 'settings') return false;
  const rest = path.slice(3);
  return (
    (rest.length === 1 && (rest[0] === 'fields' || rest[0] === 'taxonomies')) ||
    (rest.length === 3 && rest[0] === 'taxonomies' && rest[2] === 'terms') ||
    // A list field's columns.
    (rest.length === 3 && rest[0] === 'fields' && rest[2] === 'fields')
  );
};

/**
 * `value` with every plain object's keys in reverse order, all the way down, except for the records whose order means
 * something (keepsOrder), whose values are still reordered inside. Arrays keep their order: theirs is always meaningful.
 */
function reversedKeys<T>(value: T, path: readonly string[] = []): T {
  if (Array.isArray(value)) return value.map((v, i) => reversedKeys(v, [...path, String(i)])) as T;
  if (!value || typeof value !== 'object') return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const entries = Object.entries(value as Record<string, unknown>);
  if (!keepsOrder(path)) entries.reverse();
  const out: Record<string, unknown> = Object.create(proto);
  for (const [k, v] of entries)
    Object.defineProperty(out, k, { value: reversedKeys(v, [...path, k]), enumerable: true, writable: true, configurable: true });
  return out as T;
}

/**
 * A website with something of everything: the Business starter's pages and sections, more pages, project components
 * placed on them, library images, a blog, a dated Events collection with taxonomies, a French translation, custom
 * tokens, and old addresses sent on to a page, an entry and an archive.
 */
function richSite(): ProjectState {
  let s = fixtureState({ ...FIXTURES.small, pages: 3, entries: 4, assets: 2, components: 2 }).state;
  s = run(
    s,
    op({ type: 'site.update', baseUrl: 'https://example.com' }),
    op({
      type: 'collection.create',
      collectionId: 'events',
      name: 'Events',
      kind: 'structured',
      route: '/events/',
      pageSize: 2,
      taxonomies: {
        categories: { label: 'Categories', terms: { talks: { label: 'Talks' }, retro: { label: 'Retro' } } },
        audience: { label: 'Audience', terms: { public: { label: 'Public' }, members: { label: 'Members' } } }
      },
      fields: {
        starts: { type: 'date', label: 'Starts', time: true },
        venue: { type: 'string', label: 'Venue' },
        featured: { type: 'boolean', label: 'Featured' }
      },
      archiveSort: { field: 'field.starts', direction: 'asc' }
    }),
    ...[
      ['en_old0', 'Old', '2026-02-01T18:30', ['retro']],
      // The day before NOW's in UTC, and still today in Honolulu an hour after midnight UTC.
      ['en_eve0', 'Eve', '2026-03-09', ['talks']],
      ['en_next', 'Next', '2026-03-11', ['talks']],
      ['en_late', 'Later', '2026-04-01T09:00', ['talks', 'retro']]
    ].map(([entryId, title, starts, terms]) =>
      op({
        type: 'entry.create',
        collectionId: 'events',
        entryId,
        title,
        publishedAt: '2026-01-01',
        draft: false,
        values: { starts, venue: `${title} hall`, featured: title === 'Next' },
        terms: { categories: terms, audience: title === 'Old' ? ['members'] : ['public', 'members'] }
      })
    ),
    op({ type: 'collection.update', collectionId: 'events', archiveDates: { field: 'field.starts', show: 'upcoming' } }),
    op({ type: 'token.create', group: 'color', label: 'Harbour blue', value: '#1d4e89' }),
    op({ type: 'token.create', group: 'space', label: 'Roomy', value: '3rem' })
  );
  const about = Object.values(s.pages).find((p) => p.title === 'About')!.id;
  const copy = created(s, { type: 'page.duplicate', pageId: about, title: 'À propos' });
  const fr = (copy.results[0] as { pageId: string }).pageId;
  s = run(
    copy.state,
    op({ type: 'page.update', pageId: fr, route: '/fr/a-propos/', language: 'fr', linkTranslationTo: about }),
    op({ type: 'redirect.add', from: '/old-about/', pageId: about }),
    op({ type: 'redirect.add', from: '/2024/first-post/', entryId: 'en_fx0001' }),
    op({ type: 'redirect.add', from: '/whats-on/', to: '/events/', archiveOf: 'events' }),
    op({ type: 'redirect.add', from: '/brochure.pdf', to: 'https://example.org/brochure.pdf', temporary: true })
  );
  return s;
}

/** A fresh copy, so nothing remembered of one state's objects (by identity) carries over to the next run. */
const copyOf = (s: ProjectState): ProjectState => structuredClone(s);

const ZONES = ['UTC', 'Pacific/Honolulu', 'Asia/Kolkata'];
/** Noon in UTC: the same date in every zone above, so the day the run lists dated entries on is the same in each. */
const NOW = new Date('2026-03-10T12:00:00Z');

/** Every file `make` writes, under `TZ` set to `zone` and the clock held at NOW. */
function inZone<T>(zone: string, make: () => T): T {
  const before = process.env.TZ;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  process.env.TZ = zone;
  try {
    return make();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
    vi.useRealTimers();
  }
}

/** The paths that differ between two file maps, and how: a missing path, or the first line that differs. */
function differences(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const path of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(path);
    const y = b.get(path);
    if (x === y) continue;
    if (x === undefined || y === undefined) {
      out.push(`${path}: only in the ${x === undefined ? 'second' : 'first'}`);
      continue;
    }
    let at = 0;
    while (at < x.length && x[at] === y[at]) at++;
    const line = x.slice(0, at).split('\n').length;
    const near = (t: string) => JSON.stringify(t.slice(Math.max(0, at - 40), at + 80));
    out.push(`${path}:${line}: ${near(x)} vs ${near(y)}`);
  }
  return out.sort();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('generator determinism (#4613)', () => {
  const site = richSite();

  it('builds a fixture with something of everything', () => {
    const files = inZone('UTC', () => generateProject(copyOf(site)));
    const paths = [...files.keys()];
    expect(Object.keys(site.pages).length).toBeGreaterThanOrEqual(7);
    expect(Object.keys(site.collections).sort()).toEqual(['events', 'posts']);
    expect(site.tokens.custom.length).toBe(2);
    expect(site.site.redirects!.length).toBe(4);
    expect(Object.keys(site.assets.assets).length).toBe(2);
    expect(paths).toContain('src/routes/fr/a-propos/+page.svelte');
    expect(paths).toContain('src/routes/events/+page.svelte');
    expect(paths).toContain('src/routes/old-about/+page.svelte');
    expect(paths).toContain('src/routes/2024/first-post/+page.svelte');
    expect(paths).toContain('src/routes/whats-on/+page.svelte');
    // What the generator gives only a bundled section it recognises: the Contact page's FAQ as structured data.
    expect(files.get('src/routes/contact/+page.svelte')).toContain('FAQPage');
    const blog = `src/routes${site.collections.posts.settings.route}`;
    expect(paths.filter((p) => p.startsWith(blog) && p.endsWith('/+page.svelte')).length).toBeGreaterThan(4);
    // The custom tokens, as CSS variables.
    expect([...files.values()].some((f) => f.includes('#1d4e89') && f.includes('3rem'))).toBe(true);
    expect([...files.values()].some((f) => f.includes('fixture-001.png'))).toBe(true);
    // The editor's variant is marked for it, and the exported one is not.
    const dev = inZone('UTC', () => generateProject(copyOf(site), { instrument: true }));
    expect([...dev.values()].some((f) => f.includes('data-so-node='))).toBe(true);
    // And the editor's cue for the gallery's empty list.
    expect(dev.get('src/lib/siteorigin/generated/foundation-media-gallery.svelte')).toContain("empty list's placeholder");
    expect([...files.values()].some((f) => f.includes('data-so-node='))).toBe(false);
  });

  it('reorders the keys it means to, and keeps every array in order', () => {
    const turned = reversedKeys(site);
    expect(Object.keys(turned.pages)).toEqual(Object.keys(site.pages).reverse());
    expect(Object.keys(turned.collections)).toEqual(Object.keys(site.collections).reverse());
    expect(Object.keys(turned.site)).toEqual(Object.keys(site.site).reverse());
    expect(Object.keys(turned.collections.events.entries)).toEqual(Object.keys(site.collections.events.entries).reverse());
    expect(Object.keys(turned.collections.events.settings.fields)).toEqual(Object.keys(site.collections.events.settings.fields));
    expect(Object.keys(turned.collections.events.settings.taxonomies!)).toEqual(['categories', 'audience']);
    // An entry's terms are a lookup by taxonomy, so they are turned round.
    expect(Object.keys(turned.collections.events.entries.en_late.terms!)).toEqual(['audience', 'categories']);
    // Every definition is turned round too, the bundled ones the generator recognises among them, but its properties
    // keep the order the editor offers them in.
    const ids = Object.keys(site.components);
    expect(ids.some((id) => site.components[id].owner === 'theme')).toBe(true);
    for (const id of ids) {
      expect(Object.keys(turned.components[id]), id).toEqual(Object.keys(site.components[id]).reverse());
      expect(Object.keys(turned.components[id].properties), id).toEqual(Object.keys(site.components[id].properties));
    }
    const home = site.pages[site.site.homePageId];
    expect(Object.keys(turned.pages[home.id].nodes)).toEqual(Object.keys(home.nodes).reverse());
    expect(turned.site.pageOrder).toEqual(site.site.pageOrder);
    expect(turned.site.redirects).toEqual(site.site.redirects);
    expect(turned).toEqual(site);
  });

  for (const instrument of [false, true]) {
    const mode = instrument ? 'instrumented' : 'clean';

    it(`makes the same ${mode} files on every run, in every key order and time zone`, () => {
      const first = inZone('UTC', () => generateProject(copyOf(site), { instrument }));
      // The same state object again, as the editor regenerates the one it holds.
      const again = inZone('UTC', () => generateProject(site, { instrument }));
      const twice = inZone('UTC', () => generateProject(site, { instrument }));
      expect(differences(first, again), 'a repeated run').toEqual([]);
      expect(differences(first, twice), 'a third run').toEqual([]);
      for (const zone of ZONES)
        for (const [order, state] of [
          ['as written', copyOf(site)],
          ['reversed keys', reversedKeys(site)]
        ] as const) {
          const files = inZone(zone, () => generateProject(state, { instrument }));
          expect(differences(first, files), `${order} in ${zone}`).toEqual([]);
          expect([...files.keys()].sort()).toEqual([...first.keys()].sort());
        }
    });
  }

  it('lists dated entries alike in every time zone once the day is given, even where it is another date there', () => {
    // 01:00 UTC is still the day before in Honolulu: the run's day is an input, and with it fixed the bytes are too.
    const late = new Date('2026-03-10T01:00:00Z');
    const at = (zone: string, instrument: boolean, today: string | null = '2026-03-10') =>
      inZone(zone, () => {
        vi.setSystemTime(late);
        return generateProject(reversedKeys(site), today === null ? { instrument } : { instrument, today });
      });
    // Left to the computer's own date, Honolulu's is still the 9th, and Eve, that day, is still to come there.
    const upcoming = (files: Map<string, string>) =>
      [...files.get('src/routes/events/+page.svelte')!.matchAll(/class="so-archive__title"><a [^>]*>\{"([^"]+)"\}/g)].map((m) => m[1]);
    expect(upcoming(at('Pacific/Honolulu', false, null))).toEqual(['Eve', 'Next']);
    expect(upcoming(at('UTC', false, null))).toEqual(['Next', 'Later']);
    expect(upcoming(at('Pacific/Honolulu', false))).toEqual(['Next', 'Later']);
    for (const instrument of [false, true]) {
      const utc = at('UTC', instrument);
      for (const zone of ZONES.slice(1)) expect(differences(utc, at(zone, instrument)), `${zone}, instrument ${instrument}`).toEqual([]);
    }
  });
});
