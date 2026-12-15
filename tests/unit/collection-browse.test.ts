/**
 * Visitor browsing of a collection's index (#1402): the setting collection.create and collection.update keep (checked
 * against the collection's fields, dropped with a field that goes), validation of one a hand edit leaves, the browse
 * index the website loads (every published entry, its card and the values the controls read, nothing it does not
 * show), the matching code as the site runs it, and the index page that holds the controls.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import {
  BROWSE_ADDRESS_FILE,
  BROWSE_ADDRESS_JS,
  BROWSE_COMPONENT_FILE,
  BROWSE_HELPER_FILE,
  BROWSE_SVELTE,
  browseControls,
  browseIndexFile,
  browseJs,
  browseParameters,
  buildBrowseIndex,
  buildLayoutBrowseIndex,
  generateBrowseIndex
} from '@generator/collection-browse';
import { archiveFile } from '@generator/archive';
import { archivePages } from '@shared/archives';
import { collectionsSummary } from '@agent/context';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Homes for sale: six published, one a draft, two to a page of the index, filed by region. */
function homes(browse?: Record<string, unknown>): ProjectState {
  const s = run(createStarterState('business', 'Coast Realty', false), {
    type: 'collection.create',
    collectionId: 'homes',
    name: 'Homes',
    kind: 'structured',
    route: '/homes/',
    pageSize: 2,
    fields: {
      price: { type: 'number', label: 'Price' },
      bedrooms: { type: 'number', label: 'Bedrooms' },
      status: {
        type: 'enum',
        label: 'Status',
        options: [
          { value: 'sale', label: 'For sale' },
          { value: 'sold', label: 'Sold' },
          { value: 'let', label: 'To let' }
        ],
        default: 'sale'
      },
      garden: { type: 'boolean', label: 'Garden' },
      agent: { type: 'string', label: 'Agent' },
      listed: { type: 'date', label: 'Listed' },
      motive: {
        type: 'enum',
        label: 'Seller motive',
        options: [
          { value: 'distressed', label: 'Distressed sale' },
          { value: 'normal', label: 'Normal' }
        ],
        default: 'normal'
      }
    },
    taxonomies: {
      region: { label: 'Region', terms: { north: { label: 'North Coast' }, south: { label: 'South Bay' }, east: { label: 'East Hills' } } }
    }
  } as EditOperation);
  const entry = (
    id: string,
    title: string,
    day: string,
    values: Record<string, unknown>,
    region: string[],
    extra: Record<string, unknown> = {}
  ): EditOperation =>
    ({
      type: 'entry.create',
      collectionId: 'homes',
      entryId: id,
      title,
      publishedAt: day,
      draft: false,
      values,
      terms: { region },
      ...extra
    }) as EditOperation;
  const out = run(
    s,
    entry(
      'en_cliff',
      'Cliff Cottage',
      '2026-01-01',
      { price: 450000, bedrooms: 2, status: 'sale', garden: true, agent: 'Zoë', listed: '2026-01-05', motive: 'distressed' },
      ['north'],
      { excerpt: 'Sea views from every room.' }
    ),
    entry('en_harbour', 'Harbour Loft', '2026-02-01', { price: 320000, bedrooms: 1, status: 'sold', agent: 'Ana' }, ['south']),
    entry('en_dune', 'Dune House', '2026-03-01', { price: 780000, bedrooms: 4, garden: true, listed: '2026-03-02' }, ['north', 'south']),
    entry('en_orchard', 'Orchard Farm', '2026-04-01', { bedrooms: 5, status: 'let', garden: false }, []),
    entry('en_quay', 'Quay Flat', '2026-05-01', { price: 0, bedrooms: 0, agent: 'ben' }, ['south']),
    entry('en_cafe', 'Café Corner', '2026-06-01', { price: 610000, bedrooms: 3, status: 'sale' }, ['north']),
    {
      type: 'entry.create',
      collectionId: 'homes',
      entryId: 'en_draft',
      title: 'Secret Draft',
      publishedAt: '2026-07-01',
      draft: true,
      values: { price: 1 },
      terms: { region: ['north'] }
    } as EditOperation
  );
  return browse ? run(out, { type: 'collection.update', collectionId: 'homes', browse } as EditOperation) : out;
}

const FULL = {
  search: true,
  filters: ['terms.region', 'field.status', 'field.garden', 'field.price', 'field.bedrooms'],
  sort: ['field.price', 'publishedAt', 'title', 'field.agent', 'field.listed']
};

function refusal(s: ProjectState, op: EditOperation): string {
  try {
    run(s, op);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('Expected the change to be refused.');
}

describe('the browse setting', () => {
  it('keeps what the collection offers, each key once, and removes it with null or with nothing in it', () => {
    const s = homes({ search: true, filters: ['field.price', 'terms.region', 'field.price'], sort: [] });
    expect(s.collections.homes.settings.browse).toEqual({ search: true, filters: ['field.price', 'terms.region'] });
    expect(
      run(s, { type: 'collection.update', collectionId: 'homes', browse: null } as EditOperation).collections.homes.settings.browse
    ).toBeUndefined();
    expect(
      run(s, { type: 'collection.update', collectionId: 'homes', browse: { search: false } } as EditOperation).collections.homes.settings
        .browse
    ).toBeUndefined();
    // A setting given replaces the whole of the one it has.
    expect(
      run(s, { type: 'collection.update', collectionId: 'homes', browse: { sort: ['title', 'title'] } } as EditOperation).collections.homes
        .settings.browse
    ).toEqual({ sort: ['title'] });
    // A change of something else keeps it.
    expect(
      run(s, { type: 'collection.update', collectionId: 'homes', pageSize: 5 } as EditOperation).collections.homes.settings.browse
    ).toEqual({ search: true, filters: ['field.price', 'terms.region'] });
  });

  it('is set when the collection is made, against the fields it is made with', () => {
    const s = run(createStarterState('business', 'Coast Realty', false), {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      fields: { senior: { type: 'boolean', label: 'Senior' } },
      browse: { search: true, filters: ['field.senior'], sort: ['title'] }
    } as EditOperation);
    expect(s.collections.team.settings.browse).toEqual({ search: true, filters: ['field.senior'], sort: ['title'] });
    // A field it is not made with is refused, and so is the collection.
    expect(() =>
      run(createStarterState('business', 'Coast Realty', false), {
        type: 'collection.create',
        collectionId: 'team',
        fields: { senior: { type: 'boolean', label: 'Senior' } },
        browse: { filters: ['field.senior', 'field.age'] }
      } as EditOperation)
    ).toThrow(/"field.age" is none of those/);
  });

  it('refuses a filter or sort its fields give no control for, naming the field', () => {
    const s = homes();
    expect(refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { filters: ['field.agent'] } } as EditOperation)).toMatch(
      /filter Homes .*“Agent” is none of those/
    );
    expect(refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { filters: ['field.nope'] } } as EditOperation)).toMatch(
      /"field.nope" is none of those/
    );
    expect(refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { sort: ['terms.region'] } } as EditOperation)).toMatch(
      /sort Homes .*“Region” is none of those/
    );
    expect(refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { sort: ['field.garden'] } } as EditOperation)).toMatch(
      /“Garden” is none of those/
    );
    // Every key is checked, not only the first.
    expect(
      refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { filters: ['field.price', 'field.agent'] } } as EditOperation)
    ).toMatch(/“Agent” is none of those/);
    expect(
      refusal(s, { type: 'collection.update', collectionId: 'homes', browse: { sort: ['title', 'field.nope'] } } as EditOperation)
    ).toMatch(/sort Homes .*"field.nope" is none of those/);
    // Checked against the fields the same change gives it: one it adds can be chosen, one it removes cannot.
    const fields = structuredClone(s.collections.homes.settings.fields);
    const added = run(s, {
      type: 'collection.update',
      collectionId: 'homes',
      fields: { ...fields, beds: { type: 'number', label: 'Beds' } },
      browse: { filters: ['field.beds'] }
    } as unknown as EditOperation);
    expect(added.collections.homes.settings.browse).toEqual({ filters: ['field.beds'] });
    const { garden: _garden, ...rest } = fields;
    expect(
      refusal(s, {
        type: 'collection.update',
        collectionId: 'homes',
        fields: rest,
        browse: { filters: ['field.garden'] }
      } as unknown as EditOperation)
    ).toMatch(/"field.garden" is none of those/);
  });

  it('drops a filter or sort whose field goes or stops giving that control, and the setting with the last of them', () => {
    let s = homes();
    const fields = structuredClone(s.collections.homes.settings.fields);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'homes',
      fields: { ...fields, size: { type: 'number', label: 'Size' } }
    } as unknown as EditOperation);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'homes',
      browse: { filters: ['field.size', 'terms.region'], sort: ['field.size', 'title'] }
    } as EditOperation);
    // Size becomes a choice: still a filter (now its options), no longer a sort.
    const chosen = run(s, {
      type: 'collection.update',
      collectionId: 'homes',
      fields: { ...fields, size: { type: 'enum', label: 'Size', options: [{ value: 'big', label: 'Big' }], default: 'big' } }
    } as unknown as EditOperation);
    expect(chosen.collections.homes.settings.browse).toEqual({ filters: ['field.size', 'terms.region'], sort: ['title'] });
    // The grouping goes: its filter goes with it.
    const ungrouped = run(s, { type: 'collection.update', collectionId: 'homes', taxonomies: {} } as EditOperation);
    expect(ungrouped.collections.homes.settings.browse).toEqual({ filters: ['field.size'], sort: ['field.size', 'title'] });
    // A browse setting given with the change is checked against the fields it makes.
    const swapped = run(ungrouped, {
      type: 'collection.update',
      collectionId: 'homes',
      fields,
      browse: { filters: ['field.status'] }
    } as unknown as EditOperation);
    expect(swapped.collections.homes.settings.browse).toEqual({ filters: ['field.status'] });
    const none = run(
      run(ungrouped, { type: 'collection.update', collectionId: 'homes', browse: { filters: ['field.size'] } } as EditOperation),
      { type: 'collection.update', collectionId: 'homes', fields } as unknown as EditOperation
    );
    expect(none.collections.homes.settings.browse).toBeUndefined();
  });

  it("is shown to the assistant, which replaces it whole, with whether the index's own design keeps it off", () => {
    const s = homes({ search: true, filters: ['terms.region'] });
    expect(collectionsSummary(s).find((c) => c.id === 'homes')).toMatchObject({ browse: { search: true, filters: ['terms.region'] } });
    expect(collectionsSummary(s).find((c) => c.id === 'homes')).not.toHaveProperty('browseOff');
    // A design of its own browses in its loop over the page's entries (#1730); one with no such loop keeps it off.
    const designed = run(s, { type: 'collection.update', collectionId: 'homes', archiveTemplate: 'start' } as EditOperation);
    expect(collectionsSummary(designed).find((c) => c.id === 'homes')).not.toHaveProperty('browseOff');
    const layout = designed.collections.homes.settings.archiveTemplate!;
    for (const n of Object.values(layout.nodes)) if (n.kind === 'repeat') delete layout.nodes[n.id];
    expect(collectionsSummary(designed).find((c) => c.id === 'homes')).toMatchObject({
      browseOff: "the index's own design has no loop over the page's entries"
    });
    expect(collectionsSummary(homes()).find((c) => c.id === 'homes')).not.toHaveProperty('browse');
  });

  it('is reported when a hand edit names a field it cannot use, and the index leaves that out', () => {
    const s = homes(FULL);
    s.collections.homes.settings.browse = { filters: ['field.agent', 'terms.region'], sort: ['title'] };
    const problems = validateState(s).filter((d) => d.code === 'COLLECTION_INVALID');
    expect(problems.map((d) => d.message)).toEqual([
      'The Homes collection: visitors cannot filter by "field.agent", so its index leaves that out.'
    ]);
    expect(browseControls(s, 'homes').filters.map((f) => f.key)).toEqual(['terms.region']);
    s.collections.homes.settings.browse = 'yes' as never;
    expect(
      validateState(s)
        .filter((d) => d.code === 'COLLECTION_INVALID')
        .map((d) => d.message)
    ).toEqual(['The Homes collection: its visitor browsing is damaged.']);
    expect(generateProject(s).has(`${RUNTIME_DIR}/${BROWSE_HELPER_FILE}`)).toBe(false);
  });
});

describe('the browse index', () => {
  it('lists every published entry in the index order, with its card and the values its controls read', () => {
    const s = homes(FULL);
    const rows = buildBrowseIndex(s, 'homes');
    expect(rows.map((r) => r.id)).toEqual(['en_cafe', 'en_quay', 'en_orchard', 'en_dune', 'en_harbour', 'en_cliff']);
    const cliff = rows.find((r) => r.id === 'en_cliff')!;
    // A record's card shows its first facts, never its publication date (#1857); a number as the site writes it.
    expect(cliff).toMatchObject({
      route: '/homes/cliff-cottage/',
      title: 'Cliff Cottage',
      excerpt: 'Sea views from every room.',
      date: '',
      dateLabel: '',
      byline: '',
      image: null
    });
    expect(cliff.facts).toEqual([
      { label: 'Price', value: '450,000' },
      { label: 'Bedrooms', value: '2' },
      { label: 'Status', value: 'For sale' }
    ]);
    // No price (the field's default, zero) is left out, as its page leaves it out, and the next fact takes its place.
    expect(rows.find((r) => r.id === 'en_orchard')!.facts.map((f) => f.label)).toEqual(['Bedrooms', 'Status', 'Seller motive']);
    // A zero the entry gives is a value like any other (#2227): a free home with no bedrooms says so.
    expect(rows.find((r) => r.id === 'en_quay')!.facts).toEqual([
      { label: 'Price', value: '0' },
      { label: 'Bedrooms', value: '0' },
      { label: 'Status', value: 'For sale' }
    ]);
    expect(cliff.values).toEqual({
      'terms.region': ['north'],
      'field.status': ['sale'],
      'field.garden': true,
      'field.price': 450000,
      'field.bedrooms': 2,
      publishedAt: '2026-01-01',
      title: 'Cliff Cottage',
      'field.agent': 'Zoë',
      'field.listed': '2026-01-05'
    });
    // Defaults read as the entry's own: no status is the default, no garden is no.
    expect(rows.find((r) => r.id === 'en_dune')!.values).toMatchObject({
      'field.status': ['sale'],
      'field.garden': true,
      'field.agent': '',
      'field.listed': '2026-03-02'
    });
    expect(rows.find((r) => r.id === 'en_harbour')!.values).toMatchObject({ 'field.garden': false });
    // A price never filled in is unknown to the controls, as its card shows none (#6412); a zero the entry gives is a price.
    expect(rows.find((r) => r.id === 'en_orchard')!.values['field.price']).toBeNull();
    expect(rows.find((r) => r.id === 'en_quay')!.values['field.price']).toBe(0);
  });

  it('reads a blank number as none under a sort alone, and as the default when that is not zero (#6412)', () => {
    const s = homes({ sort: ['field.price'] });
    const orchard = (state: ProjectState) => buildBrowseIndex(state, 'homes').find((r) => r.id === 'en_orchard')!.values['field.price'];
    expect(orchard(s)).toBeNull();
    (s.collections.homes.settings.fields.price as { default: unknown }).default = 5;
    expect(orchard(s)).toBe(5);
  });

  it('gives a record no author, and keeps an article\u2019s date and author with no facts, in the index and its results (#1857)', () => {
    const s = run(homes(FULL), {
      type: 'entry.update',
      collectionId: 'homes',
      entryId: 'en_cliff',
      authors: [{ credit: 'Zoë Lane' }]
    } as EditOperation);
    expect(buildBrowseIndex(s, 'homes').find((r) => r.id === 'en_cliff')).toMatchObject({ byline: '', date: '' });
    const records = generateProject(s).get(archiveFile('/homes/'))!;
    expect(records).toContain('{#each entry.facts as fact');
    expect(records).not.toContain('{#if entry.date || entry.byline}');
    const posts = run(
      createStarterState('business', 'Coast Realty', false),
      {
        type: 'collection.create',
        collectionId: 'posts',
        fields: { price: { type: 'string', label: 'Price', default: '' } }
      } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', browse: { search: true } } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_hello',
        title: 'Hello',
        draft: false,
        publishedAt: '2026-03-01',
        authors: [{ credit: 'Ana' }],
        body: ['Hi.'],
        values: { price: '£5' }
      } as EditOperation
    );
    expect(buildBrowseIndex(posts, 'posts')[0]).toMatchObject({
      date: '2026-03-01',
      dateLabel: expect.stringContaining('2026'),
      byline: 'Ana',
      facts: []
    });
    const blog = generateProject(posts).get(archiveFile('/blog/'))!;
    expect(blog).toContain('{#if entry.date || entry.byline}');
    expect(blog).not.toContain('entry.facts');
    expect(blog).not.toContain('so-archive__facts');
  });

  it('finds an entry by what the site shows of it: never by a field no control shows', () => {
    const s = homes(FULL);
    const text = buildBrowseIndex(s, 'homes').find((r) => r.id === 'en_cliff')!.text!;
    // Its card's facts (a number as the card writes it), then the options its filters show.
    expect(text.split('\n')).toEqual(['Cliff Cottage', 'Sea views from every room.', '450,000', '2', 'For sale', 'North Coast']);
    expect(text).not.toMatch(/Distressed|Zoë/);
    // Without a search, no words at all.
    expect(buildBrowseIndex(homes({ filters: ['terms.region'] }), 'homes').some((r) => 'text' in r)).toBe(false);
  });

  it('leaves the words out of an entry hidden from search, which a filter still lists', () => {
    let s = homes(FULL);
    s = run(s, { type: 'entry.update', collectionId: 'homes', entryId: 'en_cliff', searchHidden: true } as EditOperation);
    expect(s.collections.homes.entries.en_cliff.seo?.searchHidden).toBe(true);
    const cliff = buildBrowseIndex(s, 'homes').find((r) => r.id === 'en_cliff')!;
    expect(cliff.text).toBeUndefined();
    expect(cliff.values['terms.region']).toEqual(['north']);
  });

  it('offers only the options an entry has, and no range without a number', () => {
    const s = homes({ filters: ['field.status', 'terms.region', 'field.price'] });
    const controls = browseControls(s, 'homes');
    expect(controls.filters).toEqual([
      {
        key: 'field.status',
        kind: 'choice',
        label: 'Status',
        options: [
          { value: 'sale', label: 'For sale' },
          { value: 'sold', label: 'Sold' },
          { value: 'let', label: 'To let' }
        ]
      },
      {
        key: 'terms.region',
        kind: 'choice',
        label: 'Region',
        options: [
          { value: 'north', label: 'North Coast' },
          { value: 'south', label: 'South Bay' }
        ]
      },
      { key: 'field.price', kind: 'range', label: 'Price' }
    ]);
    // A hand edit that leaves no entry a number (nor the field a default that is one).
    const unpriced = structuredClone(s);
    (unpriced.collections.homes.settings.fields.price as { default: unknown }).default = 'none';
    for (const e of Object.values(unpriced.collections.homes.entries)) delete e.values.price;
    expect(browseControls(unpriced, 'homes').filters.map((f) => f.key)).toEqual(['field.status', 'terms.region']);
  });
});

describe('the matching code', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  type Helper = {
    browse: (entries: unknown[], controls: unknown, criteria: unknown, locale?: string) => Array<{ id: string }>;
    isActive: (c: unknown) => boolean;
    sharedCriteria: (controls: unknown, search: string, at?: string) => Record<string, unknown>;
    sharedUnavailable: (controls: unknown, search: string, at?: string) => boolean;
    shareSearch: (controls: unknown, criteria: unknown, search: string, at?: string) => string;
    sortChoices: (
      c: unknown,
      text: Record<string, string>,
      fill: (t: string, v: Record<string, string>) => string
    ) => Array<{ value: string; label: string }>;
  };
  async function helper(): Promise<Helper> {
    const dir = mkdtempSync(join(tmpdir(), 'browse-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'collection-browse.mjs'), browseJs());
    return import(/* @vite-ignore */ pathToFileURL(join(dir, 'collection-browse.mjs')).href);
  }
  const s = homes(FULL);
  const entries = buildBrowseIndex(s, 'homes');
  const controls = browseControls(s, 'homes');
  const none = { query: '', choices: {}, yesno: {}, min: {}, max: {}, sort: '' };
  const ids = (h: Helper, c: Partial<typeof none>) => h.browse(entries, controls, { ...none, ...c }, 'en').map((e) => e.id);

  it('hints the index on exactly the index pages and parameter names the controls share', async () => {
    const h = await helper();
    const view = {
      query: 'home',
      choices: { 'terms.region': ['north'], 'field.status': ['sold'] },
      yesno: { 'field.garden': 'no' },
      min: { 'field.price': '0', 'field.bedrooms': '1' },
      max: { 'field.price': '100', 'field.bedrooms': '3' },
      sort: 'title:asc'
    };
    const search = h.shareSearch(controls, view, '');
    const params = [...new URLSearchParams(search).keys()];
    expect(h.sharedCriteria(controls, search)).toEqual(view);
    expect(browseParameters(controls)).toEqual(params);
    const paths = (state: ProjectState) => JSON.parse(generateProject(publishedState(state)).get('src/lib/siteorigin/paths.json')!);
    expect(paths(s).browse).toEqual([
      {
        pages: ['/homes/', '/homes/page/2/', '/homes/page/3/'],
        source: `${RUNTIME_DIR}/${browseIndexFile('homes')}`,
        params
      }
    ]);
    expect(paths(homes({ search: true })).browse[0].params).toEqual(['browse.q']);
    expect(paths(homes())).not.toHaveProperty('browse');
  });

  it('searches every word, ignoring case and accents, in the words the index gives', async () => {
    const h = await helper();
    expect(ids(h, { query: 'cafe' })).toEqual(['en_cafe']);
    expect(ids(h, { query: 'NORTH coast' })).toEqual(['en_cafe', 'en_dune', 'en_cliff']);
    expect(ids(h, { query: 'north zeppelin' })).toEqual([]);
    expect(ids(h, { query: 'distressed' })).toEqual([]);
  });

  it('matches words as site search does: ss as ß, and Japanese typed without spaces (#2213)', async () => {
    const h = await helper();
    const rows = [
      { id: 'ch', text: 'Gefäßchirurgie, Bahnhofstraße' },
      { id: 'ja', text: '小児科の診療時間とWeb予約' },
      { id: 'de', text: 'Strasse' },
      { id: 'hours', text: '内科の診療時間' }
    ];
    const found = (query: string) => h.browse(rows, controls, { ...none, query }, 'en').map((e) => e.id);
    expect(found('Gefässchirurgie bahnhofstrasse')).toEqual(['ch']);
    expect(found('straße')).toEqual(['ch', 'de']);
    expect(found('診療時間予約')).toEqual(['ja']);
    expect(found('小児科予約')).toEqual(['ja']);
    expect(found('小児科駐車場')).toEqual([]);
  });

  it('combines filters: any option picked within one, every filter across them', async () => {
    const h = await helper();
    expect(ids(h, { choices: { 'terms.region': ['north', 'south'] } })).toEqual([
      'en_cafe',
      'en_quay',
      'en_dune',
      'en_harbour',
      'en_cliff'
    ]);
    expect(ids(h, { choices: { 'terms.region': ['south'], 'field.status': ['sale'] } })).toEqual(['en_quay', 'en_dune']);
    expect(ids(h, { yesno: { 'field.garden': 'yes' } })).toEqual(['en_dune', 'en_cliff']);
    expect(ids(h, { yesno: { 'field.garden': 'no' } })).toEqual(['en_cafe', 'en_quay', 'en_orchard', 'en_harbour']);
    // A range is inclusive, open at either end, and an entry without the number is outside every range.
    expect(ids(h, { min: { 'field.price': '450000' } })).toEqual(['en_cafe', 'en_dune', 'en_cliff']);
    expect(ids(h, { max: { 'field.price': '0' } })).toEqual(['en_quay']);
    expect(ids(h, { min: { 'field.price': '0' } })).toEqual(['en_cafe', 'en_quay', 'en_dune', 'en_harbour', 'en_cliff']);
    expect(ids(h, { min: { 'field.bedrooms': '3' }, max: { 'field.bedrooms': '4.5' } })).toEqual(['en_cafe', 'en_dune']);
    expect(ids(h, { min: { 'field.price': 'x' } })).toEqual(entries.map((e) => e.id));
    expect(h.isActive({ ...none, min: { 'field.price': ' ' } })).toBe(false);
    expect(h.isActive({ ...none, min: { 'field.price': '0' } })).toBe(true);
    expect(h.isActive({ ...none, query: '   ' })).toBe(false);
  });

  it('keeps a saved range view matching nothing once no entry has the number (#6412)', async () => {
    const h = await helper();
    const s = homes({ filters: ['field.price'] });
    for (const e of Object.values(s.collections.homes.entries)) delete e.values.price;
    const controls = browseControls(s, 'homes');
    expect(controls.filters.map((f) => f.key)).toEqual(['field.price']);
    const view = h.sharedCriteria(controls, '?browse.field.price.max=0');
    expect(h.browse(buildBrowseIndex(s, 'homes'), controls, view, 'en')).toEqual([]);
    expect(h.sharedUnavailable(controls, '?browse.field.price.max=0')).toBe(false);
  });

  it('sorts both ways, entries without a value last either way, ties in the index order', async () => {
    const h = await helper();
    expect(ids(h, { sort: 'field.price:asc' })).toEqual(['en_quay', 'en_harbour', 'en_cliff', 'en_cafe', 'en_dune', 'en_orchard']);
    expect(ids(h, { sort: 'field.price:desc' })).toEqual(['en_dune', 'en_cafe', 'en_cliff', 'en_harbour', 'en_quay', 'en_orchard']);
    expect(ids(h, { sort: 'title:asc' })).toEqual(['en_cafe', 'en_cliff', 'en_dune', 'en_harbour', 'en_orchard', 'en_quay']);
    expect(ids(h, { sort: 'publishedAt:asc' })).toEqual(['en_cliff', 'en_harbour', 'en_dune', 'en_orchard', 'en_quay', 'en_cafe']);
    // Text sorts ignore case; blank text is no value.
    expect(ids(h, { sort: 'field.agent:asc' })).toEqual(['en_harbour', 'en_quay', 'en_cliff', 'en_cafe', 'en_orchard', 'en_dune']);
    expect(ids(h, { sort: 'field.listed:desc' })).toEqual(['en_dune', 'en_cliff', 'en_cafe', 'en_quay', 'en_orchard', 'en_harbour']);
    // Spaces alone are no value either, and go last with the blanks.
    const spaced = entries.map((e) => (e.id === 'en_orchard' ? { ...e, values: { ...e.values, 'field.agent': '   ' } } : e));
    expect(h.browse(spaced, controls, { ...none, sort: 'field.agent:asc' }, 'en').map((e) => e.id)).toEqual([
      'en_harbour',
      'en_quay',
      'en_cliff',
      'en_cafe',
      'en_orchard',
      'en_dune'
    ]);
    // A page language the browser cannot sort by sorts as the browser does, and sorting by a number never asks.
    expect(h.browse(entries, controls, { ...none, sort: 'title:asc' }, 'en_US').map((e) => e.id)).toEqual([
      'en_cafe',
      'en_cliff',
      'en_dune',
      'en_harbour',
      'en_orchard',
      'en_quay'
    ]);
    expect(h.browse(entries, controls, { ...none, sort: 'field.price:desc' }, 'en_US')[0].id).toBe('en_dune');
    // A sort the page does not offer is the index's order.
    expect(ids(h, { sort: 'field.motive:asc' })).toEqual(entries.map((e) => e.id));
  });

  it('reads the view a shared address names as far as the controls offer it, and writes a view into an address (#1895)', async () => {
    const h = await helper();
    const view = {
      query: ' north  coast ',
      choices: { 'terms.region': ['south', 'north'], 'field.status': [] },
      yesno: { 'field.garden': 'no' },
      min: { 'field.price': '0', 'field.bedrooms': ' ' },
      max: { 'field.price': '8.50' },
      sort: 'field.price:desc'
    };
    const written = h.shareSearch(controls, view, '?ref=mail&browse.terms.region=old&browse.gone=1');
    // Its other parameters stay; the options follow the controls' order; a number is written as one.
    expect(written).toBe(
      '?ref=mail&browse.q=north++coast&browse.terms.region=north&browse.terms.region=south&browse.field.garden=no&browse.field.price.min=0&browse.field.price.max=8.5&browse.sort=field.price%3Adesc'
    );
    expect(h.sharedCriteria(controls, written)).toEqual({
      query: 'north  coast',
      choices: { 'terms.region': ['north', 'south'] },
      yesno: { 'field.garden': 'no' },
      min: { 'field.price': '0' },
      max: { 'field.price': '8.5' },
      sort: 'field.price:desc'
    });
    // A view of nothing leaves the address its own, and an address that names nothing is no view.
    expect(h.shareSearch(controls, { ...none, query: '  ' }, '?browse.q=x')).toBe('');
    // The other parameters stay as they were written.
    expect(h.shareSearch(controls, { ...none, sort: 'title:asc' }, '?ref=a%20b&flag&mark=~')).toBe(
      '?ref=a%20b&flag&mark=~&browse.sort=title%3Aasc'
    );
    expect(h.shareSearch(controls, none, '?ref=a%20b&flag&browse.q=x&mark=~&?browse.q=keep')).toBe('?ref=a%20b&flag&mark=~&?browse.q=keep');
    // Words on several lines are the words on one, as the search box shows them.
    expect(h.sharedCriteria(controls, '?browse.q=north%0D%0Acoast').query).toBe('north coast');
    expect(h.sharedCriteria(controls, '?browse.q=north%0Acoast%0Dside').query).toBe('north coast side');
    expect(h.sharedCriteria(controls, '')).toEqual(none);
    // Whatever the controls do not offer is left out: an option, a filter, a number that is none, a sort.
    expect(
      h.sharedCriteria(
        controls,
        '?browse.terms.region=nowhere&browse.terms.region=north&browse.terms.region=north&browse.field.garden=maybe&browse.field.price.min=lots&browse.field.price.max=Infinity&browse.field.motive=1&browse.sort=field.motive%3Aasc'
      )
    ).toEqual({ ...none, choices: { 'terms.region': ['north'] } });
    // A number written another way is read as the number field shows it, and a reversed range is kept, to be pointed out.
    expect(h.sharedCriteria(controls, '?browse.field.price.min=0x10&browse.field.price.max=-1e3')).toEqual({
      ...none,
      min: { 'field.price': '16' },
      max: { 'field.price': '-1000' }
    });
    // Without a search box, words are no part of the view.
    const unsearched = { ...controls, search: false };
    expect(h.sharedCriteria(unsearched, '?browse.q=north')).toEqual(none);
    expect(h.shareSearch(unsearched, { ...none, query: 'north' }, '')).toBe('');
  });

  it("keeps each listing's part of an address apart from the others', the index's and everything else's (#6490)", async () => {
    const h = await helper();
    const north = { ...none, query: 'cliff', choices: { 'terms.region': ['north'] } };
    const index = h.shareSearch(controls, { ...none, query: 'index' }, '?ref=mail');
    const first = h.shareSearch(controls, north, index, 'n_a');
    const both = h.shareSearch(controls, { ...none, sort: 'title:asc' }, first, 'n_a-people');
    expect(both).toBe('?ref=mail&browse.q=index&browse-n_a.q=cliff&browse-n_a.terms.region=north&browse-n_a-people.sort=title%3Aasc');
    // Each reads its own, and no other's is a part of it that is no longer offered.
    expect(h.sharedCriteria(controls, both)).toEqual({ ...none, query: 'index' });
    expect(h.sharedCriteria(controls, both, 'n_a')).toEqual(north);
    expect(h.sharedCriteria(controls, both, 'n_a-people')).toEqual({ ...none, sort: 'title:asc' });
    expect(h.sharedCriteria(controls, both, 'n_b')).toEqual(none);
    const bare = { search: false, filters: [], sorts: [] };
    expect([undefined, 'n_a', 'n_a-people', 'n_b'].map((at) => h.sharedUnavailable(controls, both, at))).toEqual(Array(4).fill(false));
    expect(['n_a', 'n_b'].map((at) => h.sharedUnavailable(bare, both, at))).toEqual([true, false]);
    // An item's ID may hold a dot: the name it is in still starts no other's.
    const dotted = h.shareSearch(controls, north, '?browse-west-n_a.q=dune', 'west-n_a.east-n_a');
    expect(h.sharedCriteria(controls, dotted, 'west-n_a.east-n_a')).toEqual(north);
    expect(h.sharedUnavailable(controls, dotted, 'west-n_a')).toBe(false);
    expect(h.sharedCriteria(controls, h.shareSearch(controls, none, dotted, 'west-n_a'), 'west-n_a.east-n_a')).toEqual(north);
    // Cleared, one takes only its own with it.
    expect(h.shareSearch(controls, none, both, 'n_a')).toBe('?ref=mail&browse.q=index&browse-n_a-people.sort=title%3Aasc');
    expect(h.shareSearch(controls, none, both)).toBe(
      '?ref=mail&browse-n_a.q=cliff&browse-n_a.terms.region=north&browse-n_a-people.sort=title%3Aasc'
    );
  });

  it('changes the address one change at a time, each from what the one before left (#6490)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'browse-address-'));
    dirs.push(dir);
    // SvelteKit finds the address's route before it changes the address, and tells of no navigation.
    const at = { href: 'https://homes.test/?ref=mail', pathname: '/' };
    const kit = { hooks: [] as Array<(n: { type: string; shallow: boolean }) => void>, writes: [] as string[], refuse: false };
    vi.stubGlobal('location', at);
    vi.stubGlobal('kitStub', {
      ...kit,
      navigating: { type: null },
      replaceState: async (url: URL) => {
        await new Promise((done) => setTimeout(done, 5));
        if (kit.refuse) throw new Error('Refused.');
        kit.writes.push((at.href = url.href));
      }
    });
    try {
      writeFileSync(
        join(dir, 'address.mjs'),
        BROWSE_ADDRESS_JS.replace(
          /^import .*navigation';\n^import .*state';$/m,
          'const { hooks, replaceState, navigating } = globalThis.kitStub;\nconst page = { state: {} };\nconst afterNavigate = (fn) => hooks.push(fn);'
        )
      );
      const { browseAddress } = await import(/* @vite-ignore */ pathToFileURL(join(dir, 'address.mjs')).href);
      const [one, two] = [browseAddress(), browseAddress()];
      one.write((search: string) => `${search}&a=1`);
      two.write((search: string) => `${search}&b=1`);
      await expect.poll(() => at.href).toBe('https://homes.test/?ref=mail&a=1&b=1');
      // One the browser refuses holds up no other, and one that changes nothing writes nothing.
      kit.refuse = true;
      one.write((search: string) => `${search}&c=1`);
      await new Promise((done) => setTimeout(done, 30));
      kit.refuse = false;
      one.write((search: string) => search);
      two.write((search: string) => `${search}&d=1`);
      await expect.poll(() => at.href).toBe('https://homes.test/?ref=mail&a=1&b=1&d=1');
      expect(kit.writes).toHaveLength(3);
      // On the way to another page it changes nothing.
      const { navigating } = (globalThis as unknown as { kitStub: { navigating: { type: string | null } } }).kitStub;
      navigating.type = 'link';
      one.write((search: string) => `${search}&e=1`);
      await new Promise((done) => setTimeout(done, 30));
      expect(kit.writes).toHaveLength(3);
      // Back within the page keeps it; a header that stays from page to page follows the page it is on.
      const heard: string[] = [];
      const stop = one.arrived((type: string) => heard.push(type));
      expect(one.stays()).toBe(true);
      at.pathname = '/about/';
      expect(one.stays()).toBe(false);
      kit.hooks.forEach((fn) => fn({ type: 'link', shallow: false }));
      kit.hooks.forEach((fn) => fn({ type: 'goto', shallow: true }));
      expect(one.stays()).toBe(true);
      stop();
      kit.hooks.forEach((fn) => fn({ type: 'link', shallow: false }));
      expect(heard).toEqual(['link']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a shared view of a renamed term, and says when a link names what the index no longer offers (#6418)', async () => {
    const h = await helper();
    const rename = (state: ProjectState, termId: string, label: string, newTermId?: string) =>
      run(state, { type: 'collection.renameTerm', collectionId: 'homes', taxonomyId: 'region', termId, label, newTermId } as EditOperation);
    const shared = '?ref=notes&browse.terms.region=north&browse.field.status=sale&browse.sort=field.price%3Aasc';
    const view = { ...none, choices: { 'terms.region': ['north'], 'field.status': ['sale'] }, sort: 'field.price:asc' };
    expect(h.sharedCriteria(controls, shared)).toEqual(view);
    expect(h.sharedUnavailable(controls, shared)).toBe(false);
    const before = ids(h, view);
    expect(before).toEqual(['en_cliff', 'en_cafe', 'en_dune']);
    const matching = (state: ProjectState) => {
      const now = browseControls(state, 'homes');
      return { view: h.sharedCriteria(now, shared), unavailable: h.sharedUnavailable(now, shared), now };
    };
    // Renamed, the link still selects it, with its other criteria, and lists the same entries in the same order.
    const once = rename(s, 'north', 'Northern Shore');
    expect(once.collections.homes.settings.taxonomies.region.terms['northern-shore']).toMatchObject({
      label: 'Northern Shore',
      formerIds: ['north']
    });
    const first = matching(once);
    expect(first.view).toEqual({ ...view, choices: { 'terms.region': ['northern-shore'], 'field.status': ['sale'] } });
    expect(first.unavailable).toBe(false);
    expect(h.browse(buildBrowseIndex(once, 'homes'), first.now, first.view, 'en').map((e) => e.id)).toEqual(before);
    // The address it writes next names the term by its ID now.
    expect(h.shareSearch(first.now, first.view, '?ref=notes')).toBe(
      '?ref=notes&browse.terms.region=northern-shore&browse.field.status=sale&browse.sort=field.price%3Aasc'
    );
    // Renamed again, a link from before either rename selects it.
    const twice = rename(once, 'northern-shore', 'Upper Coast');
    expect(twice.collections.homes.settings.taxonomies.region.terms['upper-coast'].formerIds).toEqual(['north', 'northern-shore']);
    expect(matching(twice).view.choices).toEqual({ 'terms.region': ['upper-coast'], 'field.status': ['sale'] });
    expect(h.sharedCriteria(browseControls(twice, 'homes'), '?browse.terms.region=northern-shore').choices).toEqual({
      'terms.region': ['upper-coast']
    });
    // Renamed back, the ID it has again is its own, not a former one.
    const back = rename(once, 'northern-shore', 'North Coast', 'north');
    expect(back.collections.homes.settings.taxonomies.region.terms.north.formerIds).toEqual(['northern-shore']);
    expect(matching(back)).toMatchObject({ view, unavailable: false });
    // A term given the old ID afterwards is what the ID names now.
    const reused = run(once, {
      type: 'collection.createTerm',
      collectionId: 'homes',
      taxonomyId: 'region',
      termId: 'north',
      label: 'North'
    } as EditOperation);
    const shadowed = browseControls(reused, 'homes').filters.find((f) => f.key === 'terms.region');
    expect(shadowed).not.toHaveProperty('renamed');
    // Deleted, the link says it asks for what the index no longer offers, and lists the rest of its view.
    const gone = run(once, {
      type: 'collection.removeTerm',
      collectionId: 'homes',
      taxonomyId: 'region',
      termId: 'northern-shore'
    } as EditOperation);
    expect(matching(gone)).toMatchObject({
      view: { ...none, choices: { 'field.status': ['sale'] }, sort: 'field.price:asc' },
      unavailable: true
    });
    // So does a filter, a search or a sort no longer offered, but no parameter the view never had, and no blank one.
    expect(h.sharedUnavailable(controls, '?browse.field.motive=normal')).toBe(true);
    expect(h.sharedUnavailable({ ...controls, search: false }, '?browse.q=north')).toBe(true);
    expect(h.sharedUnavailable(controls, '?browse.sort=field.motive%3Aasc')).toBe(true);
    expect(h.sharedUnavailable(controls, '?ref=a&browse.q=&browse.sort=')).toBe(false);
    expect(h.sharedUnavailable(controls, '?browse.field.price.min=lots&browse.field.garden=maybe')).toBe(false);
    expect(h.sharedUnavailable(controls, '?browse.terms.region=&browse.terms.region=%20&browse.field.motive.min=lots')).toBe(false);
    expect(h.sharedUnavailable(controls, '?browse.field.motive.min=3')).toBe(true);
    // A choice field's empty option is one a link can name: no longer offered, it is said.
    expect(h.sharedUnavailable(controls, '?browse.field.status=')).toBe(true);
    // A term that takes an old ID takes it from the term that had it: deleted later, its links name no other term.
    const retaken = run(reused, {
      type: 'collection.removeTerm',
      collectionId: 'homes',
      taxonomyId: 'region',
      termId: 'north'
    } as EditOperation);
    expect(retaken.collections.homes.settings.taxonomies.region.terms['northern-shore']).toEqual({ label: 'Northern Shore' });
    expect(matching(retaken)).toMatchObject({
      view: { ...none, choices: { 'field.status': ['sale'] }, sort: 'field.price:asc' },
      unavailable: true
    });
    // So does one renamed to it.
    const taken = rename(once, 'south', 'North', 'north');
    expect(taken.collections.homes.settings.taxonomies.region.terms['northern-shore']).toEqual({ label: 'Northern Shore' });
    // An old ID two terms claim (a file edited by hand) names neither, and one that is no term ID is none.
    const claimed = structuredClone(once);
    const region = claimed.collections.homes.settings.taxonomies.region.terms;
    region.south.formerIds = ['north', 'Not_An_ID', '__proto__'];
    expect(browseControls(claimed, 'homes').filters.find((f) => f.key === 'terms.region')).not.toHaveProperty('renamed');
    region.south.formerIds = ['Not_An_ID', 'coast'];
    expect(browseControls(claimed, 'homes').filters.find((f) => f.key === 'terms.region')).toMatchObject({
      renamed: { north: 'northern-shore', coast: 'south' }
    });
    // A history stored as something else is none: a rename still works.
    (region.south as { formerIds: unknown }).formerIds = 'coast';
    expect(
      run(claimed, {
        type: 'collection.renameTerm',
        collectionId: 'homes',
        taxonomyId: 'region',
        termId: 'south',
        label: 'Bay'
      } as EditOperation).collections.homes.settings.taxonomies.region.terms.bay
    ).toEqual({ label: 'Bay', formerIds: ['south'] });
  });

  it('names each sort with the field and its direction', async () => {
    const h = await helper();
    const text = {
      browseAscending: 'A to Z',
      browseDescending: 'Z to A',
      browseLowest: 'Lowest first',
      browseHighest: 'Highest first',
      browseOldest: 'Oldest first',
      browseNewest: 'Newest first',
      browseSortOption: '{field}: {order}',
      browseTitle: 'Title',
      browseDate: 'Date'
    };
    const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
    expect(h.sortChoices(controls, text, fill).map((o) => o.label)).toEqual([
      'Price: Lowest first',
      'Price: Highest first',
      'Date: Oldest first',
      'Date: Newest first',
      'Title: A to Z',
      'Title: Z to A',
      'Agent: A to Z',
      'Agent: Z to A',
      'Listed: Oldest first',
      'Listed: Newest first'
    ]);
  });
});

describe('the index page', () => {
  const svelteWarnings = (source: string, filename: string) =>
    compile(source, { filename, generate: 'client', runes: true }).warnings.map((w) => `${w.code}: ${w.message}`);

  it('gives the first page of the index the controls, over its own cards and page links, and writes what they load', () => {
    const files = generateProject(publishedState(homes(FULL)));
    const page = files.get(archiveFile('/homes/'))!;
    expect(page).toContain(`import SoBrowse from "../../lib/siteorigin/runtime/${BROWSE_COMPONENT_FILE}";`);
    expect(page).toContain(`load={() => import("../../lib/siteorigin/runtime/${browseIndexFile('homes')}")}`);
    expect(page).toContain('size={2}');
    // The page as written stays inside: its lead, its grid and its page links.
    const inside = page.slice(page.indexOf('<SoBrowse'), page.indexOf('</SoBrowse>'));
    expect(inside).toContain('so-archive__card--lead');
    expect(inside).toContain('so-archive__pages');
    expect(inside).toContain('{#snippet results(entries)}');
    expect(svelteWarnings(page, 'src/routes/homes/+page.svelte')).toEqual([]);
    expect(svelteWarnings(files.get(`${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`)!, BROWSE_COMPONENT_FILE)).toEqual([]);
    expect(files.get(`${RUNTIME_DIR}/${BROWSE_HELPER_FILE}`)).toBe(browseJs());
    expect(files.get(`${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`)).toBe(BROWSE_SVELTE);
    // Its address names the view a visitor chose (#1895), through SvelteKit's navigation, made as the page starts.
    expect(page).toContain(`import { browseAddress } from "../../lib/siteorigin/runtime/${BROWSE_ADDRESS_FILE}";`);
    expect(page).toContain('const so_address = browseAddress();');
    expect(page).toContain(' address={so_address} ');
    expect(files.get(`${RUNTIME_DIR}/${BROWSE_ADDRESS_FILE}`)).toBe(BROWSE_ADDRESS_JS);
    // SvelteKit's replaceState, which runs no navigation hooks (a dialog the visitor has open stays open).
    expect(BROWSE_ADDRESS_JS).toContain('replaceState(url, page.state)');
    expect(BROWSE_ADDRESS_JS).not.toContain('goto(');
    const index = files.get(`${RUNTIME_DIR}/${browseIndexFile('homes')}`)!;
    expect(index).toContain('"en_cliff"');
    expect(index).not.toContain('Secret Draft');
    // Every later page of the index keeps the same controls over the whole collection, around its own share of the
    // entries and its page links, so a visitor who follows Next or opens a shared page 2 can still browse (#1894).
    for (const later of ['/homes/page/2/', '/homes/page/3/']) {
      const other = files.get(archiveFile(later))!;
      expect(other, later).toContain(`<SoBrowse controls={${JSON.stringify(browseControls(publishedState(homes(FULL)), 'homes'))}}`);
      expect(other, later).toContain(`load={() => import("../../../../lib/siteorigin/runtime/${browseIndexFile('homes')}")}`);
      expect(other, later).toContain('size={2}');
      const within = other.slice(other.indexOf('<SoBrowse'), other.indexOf('</SoBrowse>'));
      expect(within, later).toContain('so-archive__grid');
      expect(within, later).toContain('so-archive__pages');
      expect(within, later).toContain('{#snippet results(entries)}');
      // Only the first page leads with a large card.
      expect(within, later).not.toContain('so-archive__card--lead');
      // Its count of pages sits in the same section as the controls, and hides while they list matches.
      expect(other, later).toContain('.so-archive:has(:global(.so-browse[data-matching])) .so-archive__count');
      expect(other.indexOf('so-archive__count'), later).toBeLessThan(other.indexOf('<SoBrowse'));
      expect(other.slice(other.indexOf('so-archive__count'), other.indexOf('<SoBrowse')), later).not.toContain('</section>');
      expect(svelteWarnings(other, `src/routes${later}+page.svelte`), later).toEqual([]);
    }
    // Nothing the site ships names SiteOrigin Studio's own code.
    for (const f of [page, index, files.get(`${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`)!, browseJs()])
      expect(f).not.toMatch(/@shared|@generator|siteorigin\/cache/);
  });

  it("keeps every term's archive pages without the index's controls: a category's, a tag's and another grouping's", () => {
    let s = run(homes(FULL), {
      type: 'collection.update',
      collectionId: 'homes',
      taxonomies: {
        region: {
          label: 'Region',
          terms: { north: { label: 'North Coast' }, south: { label: 'South Bay' }, east: { label: 'East Hills' } }
        },
        categories: { label: 'Categories', terms: { coastal: { label: 'Coastal' } } },
        tags: { label: 'Tags', terms: { views: { label: 'Views' } } }
      }
    } as EditOperation);
    for (const entryId of ['en_cliff', 'en_harbour', 'en_dune'])
      s = run(s, {
        type: 'entry.update',
        collectionId: 'homes',
        entryId,
        terms: { categories: ['coastal'], tags: ['views'] }
      } as EditOperation);
    const published = publishedState(s);
    const files = generateProject(published);
    const terms = archivePages(published).filter((p) => p.collectionId === 'homes' && p.term);
    expect(terms.map((p) => `${p.term!.taxonomy}:${p.page}`).sort()).toEqual([
      'categories:1',
      'categories:2',
      'region:1',
      'region:1',
      'region:2',
      'region:2',
      'tags:1',
      'tags:2'
    ]);
    for (const p of terms) expect(files.get(archiveFile(p.route)), p.route).not.toContain('SoBrowse');
    expect(files.get(archiveFile('/homes/page/2/'))).toContain('<SoBrowse ');
  });

  it('styles the matches it may list, even when the page itself shows no picture or category', () => {
    const page = generateProject(homes({ filters: ['field.garden'] })).get(archiveFile('/homes/'))!;
    expect(page).toContain(':global(.so-archive__image)');
    expect(page).toContain('.so-archive__category a');
    expect(page).toContain('import SoImage');
    expect(svelteWarnings(page, 'src/routes/homes/+page.svelte')).toEqual([]);
  });

  it('has no controls when none would do anything: a filter whose grouping no published entry is filed under', () => {
    const s = homes({ filters: ['terms.region'] });
    for (const e of Object.values(s.collections.homes.entries)) e.terms.region = [];
    expect(generateProject(s).get(archiveFile('/homes/'))).not.toContain('SoBrowse');
  });

  it('has no controls and no browse files without the setting, or with a design of its own that lists no page entries', () => {
    const plain = generateProject(homes());
    expect(plain.get(archiveFile('/homes/'))).not.toContain('SoBrowse');
    expect(
      [...plain.keys()].some((f) => f.includes('collection-browse') || f.includes(BROWSE_COMPONENT_FILE) || f.includes('/collections/'))
    ).toBe(false);
    const designed = run(homes(FULL), { type: 'collection.update', collectionId: 'homes', archiveTemplate: 'start' } as EditOperation);
    const layout = designed.collections.homes.settings.archiveTemplate!;
    const loop = Object.values(layout.nodes).find((n) => n.kind === 'repeat')!;
    for (const n of Object.values(layout.nodes)) if (n.kind === 'element') n.children = n.children.filter((c) => c !== loop.id);
    delete layout.nodes[loop.id];
    const files = generateProject(designed);
    expect(files.get(archiveFile('/homes/'))).not.toContain('SoBrowse');
    expect(files.has(`${RUNTIME_DIR}/${BROWSE_HELPER_FILE}`)).toBe(false);
  });
});

describe('a structured collection with a reference and facts on its cards (#2228)', () => {
  /** Wheel workshops, each led by an instructor (a record of a data-only collection, one a draft), and the glaze its pots get. */
  function workshops(browse: Record<string, unknown>): ProjectState {
    const s = run(
      createStarterState('business', 'Clay Studio', false),
      {
        type: 'collection.create',
        collectionId: 'instructors',
        name: 'Instructors',
        kind: 'structured',
        pages: { detail: false, archive: false },
        fields: {}
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'instructors',
        entryId: 'en_meiling',
        title: 'Mei-Ling Zhou',
        publishedAt: '2026-01-01',
        draft: false,
        values: {}
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'instructors',
        entryId: 'en_tomr',
        title: 'Tom Reyes',
        publishedAt: '2026-01-02',
        draft: false,
        values: {}
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'instructors',
        entryId: 'en_anas',
        title: 'Ana Silva',
        publishedAt: '2026-01-03',
        draft: false,
        values: {}
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'instructors',
        entryId: 'en_zeddraft',
        title: 'Zed Draft',
        publishedAt: '2026-01-04',
        draft: true,
        values: {}
      } as EditOperation,
      {
        type: 'collection.create',
        collectionId: 'workshops',
        name: 'Workshops',
        kind: 'structured',
        route: '/wheel-workshops/',
        fields: {
          instructor: { type: 'reference', label: 'Instructor', collection: 'instructors', default: '' },
          assistants: { type: 'reference', label: 'Assistants', collection: 'instructors', multiple: true, default: [] },
          glaze: { type: 'string', label: 'Glaze' }
        }
      } as EditOperation
    );
    const entry = (id: string, title: string, day: string, values: Record<string, unknown>): EditOperation =>
      ({ type: 'entry.create', collectionId: 'workshops', entryId: id, title, publishedAt: day, draft: false, values }) as EditOperation;
    const out = run(
      s,
      entry('en_bowls', 'Throwing Bowls', '2026-02-01', { instructor: 'en_meiling', assistants: ['en_tomr'], glaze: 'Celadon' }),
      entry('en_mugs', 'Pulling Handles', '2026-02-02', { instructor: 'en_tomr', assistants: [], glaze: 'Tenmoku' }),
      entry('en_vases', 'Tall Vases', '2026-02-03', { instructor: 'en_meiling', assistants: ['en_tomr', 'en_zeddraft', 'en_anas'] }),
      entry('en_open', 'Open Studio', '2026-02-04', {})
    );
    return run(out, { type: 'collection.update', collectionId: 'workshops', browse } as EditOperation);
  }

  it('shows and finds by only the facts the collection chose for its cards (#2165)', () => {
    const s = run(workshops({ search: true }), {
      type: 'collection.update',
      collectionId: 'workshops',
      cardFields: ['glaze']
    } as EditOperation);
    const bowls = buildBrowseIndex(publishedState(s), 'workshops').find((r) => r.id === 'en_bowls')!;
    expect(bowls.facts).toEqual([{ label: 'Glaze', value: 'Celadon' }]);
    expect(bowls.text).toContain('Celadon');
    expect(bowls.text).not.toContain('Mei-Ling Zhou');
    const two = run(s, { type: 'collection.update', collectionId: 'workshops', cardFields: ['glaze', 'instructor'] } as EditOperation);
    const both = buildBrowseIndex(publishedState(two), 'workshops').find((r) => r.id === 'en_bowls')!;
    expect(both.text).toContain('Celadon');
    expect(both.text).toContain('Mei-Ling Zhou');
  });

  it('lets visitors filter by the entry a reference field names', () => {
    const s = workshops({ filters: ['field.instructor', 'field.assistants'] });
    expect(s.collections.workshops.settings.browse).toEqual({ filters: ['field.instructor', 'field.assistants'] });
    expect(validateState(s).filter((p) => /brows/i.test(p.message))).toEqual([]);
    // Only the published entries some workshop names, by title in title order: never the draft, though one names it.
    expect(browseControls(s, 'workshops').filters).toEqual([
      {
        key: 'field.instructor',
        kind: 'choice',
        label: 'Instructor',
        options: [
          { value: 'en_meiling', label: 'Mei-Ling Zhou' },
          { value: 'en_tomr', label: 'Tom Reyes' }
        ]
      },
      {
        key: 'field.assistants',
        kind: 'choice',
        label: 'Assistants',
        options: [
          { value: 'en_anas', label: 'Ana Silva' },
          { value: 'en_tomr', label: 'Tom Reyes' }
        ]
      }
    ]);
    // As the website has it, with the draft gone.
    const rows = buildBrowseIndex(publishedState(s), 'workshops');
    expect(Object.fromEntries(rows.map((r) => [r.id, r.values]))).toEqual({
      en_open: { 'field.instructor': [], 'field.assistants': [] },
      en_vases: { 'field.instructor': ['en_meiling'], 'field.assistants': ['en_tomr', 'en_anas'] },
      en_mugs: { 'field.instructor': ['en_tomr'], 'field.assistants': [] },
      en_bowls: { 'field.instructor': ['en_meiling'], 'field.assistants': ['en_tomr'] }
    });
  });

  it('finds an entry by the facts its card shows, a referenced entry by its title', () => {
    const s = workshops({ search: true });
    const rows = buildBrowseIndex(publishedState(s), 'workshops');
    const bowls = rows.find((r) => r.id === 'en_bowls')!;
    expect(bowls.facts).toEqual([
      { label: 'Instructor', value: 'Mei-Ling Zhou' },
      { label: 'Assistants', value: 'Tom Reyes' },
      { label: 'Glaze', value: 'Celadon' }
    ]);
    expect(bowls.text!.split('\n')).toEqual(['Throwing Bowls', 'Mei-Ling Zhou', 'Tom Reyes', 'Celadon']);
    // The labels the card puts over its facts find nothing on their own: every card has them.
    expect(rows.find((r) => r.id === 'en_open')!.text).toBe('Open Studio');
    // A draft the card leaves out is not searched for either.
    expect(rows.find((r) => r.id === 'en_vases')!.text!.split('\n')).toEqual(['Tall Vases', 'Mei-Ling Zhou', 'Tom Reyes, Ana Silva']);
  });

  it('sorts the entries a reference names in any language the site accepts, even one the runtime does not know', () => {
    for (const language of ['zh-yue', 'sv']) {
      const s = workshops({ filters: ['field.assistants'] });
      s.site.language = language;
      expect(() => generateProject(s)).not.toThrow();
      expect(browseControls(s, 'workshops').filters[0]).toMatchObject({
        key: 'field.assistants',
        options: [{ label: 'Ana Silva' }, { label: 'Tom Reyes' }]
      });
    }
  });

  it('keeps an empty option a choice field offers, while a reference that names nothing has none', () => {
    const s = homes({ filters: ['field.status'] });
    const fields = s.collections.homes.settings.fields;
    (fields.status as { options: Array<{ value: string; label: string }> }).options.push({ value: '', label: 'Unlisted' });
    s.collections.homes.entries.en_quay.values.status = '';
    expect(browseControls(s, 'homes').filters[0]).toMatchObject({
      key: 'field.status',
      options: expect.arrayContaining([{ value: '', label: 'Unlisted' }])
    });
    expect(buildBrowseIndex(s, 'homes').find((r) => r.id === 'en_quay')!.values['field.status']).toEqual(['']);
  });

  it('lists what a visitor searches for or picks, as the site runs it', async () => {
    const s = publishedState(workshops({ search: true, filters: ['field.instructor', 'field.assistants'] }));
    const dir = mkdtempSync(join(tmpdir(), 'browse-'));
    try {
      writeFileSync(join(dir, 'collection-browse.mjs'), browseJs());
      const h = (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'collection-browse.mjs')).href)) as {
        browse: (e: unknown[], c: unknown, q: unknown, l: string) => Array<{ id: string }>;
      };
      const entries = buildBrowseIndex(s, 'workshops');
      const controls = browseControls(s, 'workshops');
      const ids = (c: Record<string, unknown>) =>
        h.browse(entries, controls, { query: '', choices: {}, yesno: {}, min: {}, max: {}, sort: '', ...c }, 'en').map((e) => e.id);
      expect(ids({ query: 'Mei-Ling' })).toEqual(['en_vases', 'en_bowls']);
      expect(ids({ query: 'tenmoku' })).toEqual(['en_mugs']);
      expect(ids({ choices: { 'field.instructor': ['en_tomr'] } })).toEqual(['en_mugs']);
      expect(ids({ choices: { 'field.assistants': ['en_tomr', 'en_anas'] } })).toEqual(['en_vases', 'en_bowls']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('orders ready-made and custom archive browse indexes by entryOrder when set, and by date when unset (#2835)', () => {
    const parseModule = (source: string) =>
      JSON.parse(source.slice(source.indexOf('['), source.lastIndexOf(']') + 1)) as Array<{ id: string; loops?: unknown[] }>;
    const chrono = ['en_cafe', 'en_quay', 'en_orchard', 'en_dune', 'en_harbour', 'en_cliff'];
    const base = homes(FULL);
    // Without entryOrder: newest first by publishedAt.
    expect(buildBrowseIndex(base, 'homes').map((r) => r.id)).toEqual(chrono);

    const manual = ['en_cliff', 'en_dune', 'en_draft', 'en_cafe', 'en_harbour', 'en_quay', 'en_orchard'];
    const ordered = run(base, { type: 'entry.reorder', collectionId: 'homes', entryIds: manual } as EditOperation);
    const expected = ['en_cliff', 'en_dune', 'en_cafe', 'en_harbour', 'en_quay', 'en_orchard'];
    expect(buildBrowseIndex(ordered, 'homes').map((r) => r.id)).toEqual(expected);

    const readyRows = parseModule(generateBrowseIndex(ordered, 'homes'));
    expect(readyRows.map((r) => r.id)).toEqual(expected);
    expect(readyRows.every((r) => !('loops' in r))).toBe(true);

    // Custom archive layout browse index follows the same entryOrder with $archive loop payloads and excludes drafts.
    const designed = run(ordered, { type: 'collection.update', collectionId: 'homes', archiveTemplate: 'start' } as EditOperation);
    expect(buildLayoutBrowseIndex(designed, 'homes').map((r) => r.id)).toEqual(expected);
    const layoutRows = parseModule(generateBrowseIndex(designed, 'homes'));
    expect(layoutRows.map((r) => r.id)).toEqual(expected);
    expect(layoutRows.every((r) => Array.isArray(r.loops) && r.loops.length > 0)).toBe(true);

    // Resetting entryOrder goes back to newest first in both ready-made and custom archive browse modules.
    const reset = run(ordered, { type: 'entry.reorder', collectionId: 'homes', entryIds: null } as EditOperation);
    expect(parseModule(generateBrowseIndex(reset, 'homes')).map((r) => r.id)).toEqual(chrono);
    const resetDesigned = run(designed, { type: 'entry.reorder', collectionId: 'homes', entryIds: null } as EditOperation);
    const resetLayoutRows = parseModule(generateBrowseIndex(resetDesigned, 'homes'));
    expect(resetLayoutRows.map((r) => r.id)).toEqual(chrono);
    expect(resetLayoutRows.every((r) => Array.isArray(r.loops) && r.loops.length > 0)).toBe(true);
  });
});
