/**
 * The layout a collection's entries start with (#1319): records (structured collections) start with a page of their
 * own fields and no blog byline, while articles keep the theme's article layout; a records layout nobody has edited
 * keeps up with the collection's fields, text, kind and theme, and an edited one is the author's.
 */
import { describe, expect, it } from 'vitest';
import type { ElementNode, GraphNode, LinkNode, NodeTree, ProjectState, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { isDefaultLayout, themeArticleTemplate } from '@engine/collection-layouts';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entryNeighbours, materializeTemplate } from '@generator/entry-template';
import { entryFieldValue } from '@shared/entry-fields';
import { recordFacts } from '@shared/entry-feed';
import { schemaDraftOf } from '@shared/content';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = (theme?: string) => createStarterState('business', 'Riverside Studio', false, theme);
const nodes = (t: NodeTree) => Object.values(t.nodes);
/** The entry fields a layout reads anywhere. */
const reads = (t: NodeTree) => new Set([...JSON.stringify(t.nodes).matchAll(/"\$entry":"([^"]+)"/g)].map((m) => m[1]));
const named = (t: NodeTree, name: string) => nodes(t).find((n) => n.name === name);
/** A layout as it shows, without its node IDs: names and kinds in reading order. */
function outline(t: NodeTree): string[] {
  const out: string[] = [];
  const visit = (id: string, depth: number) => {
    const n = t.nodes[id];
    out.push(`${'  '.repeat(depth)}${n.name ?? n.kind}`);
    for (const c of (n as { children?: string[] }).children ?? []) visit(c, depth + 1);
  };
  t.rootIds.forEach((id) => visit(id, 0));
  return out;
}

const FIELDS = {
  price: { type: 'string', label: 'Guide price', default: '' },
  bedrooms: { type: 'number', label: 'Bedrooms', default: 0 },
  status: {
    type: 'enum',
    label: 'Availability',
    default: 'for-sale',
    options: [
      { value: 'for-sale', label: 'For sale' },
      { value: 'under-offer', label: 'Under offer' }
    ]
  },
  pool: { type: 'boolean', label: 'Swimming pool', default: false },
  brochure: { type: 'link', label: 'Brochure', default: { type: 'none', target: '' } },
  highlights: { type: 'richtext', label: 'Highlights', default: [] },
  plan: { type: 'image', label: 'Floor plan', default: { assetId: null, alt: '' } }
} as const;

/** A Properties collection made as the Content tab makes records: the collection, then its fields, then a property. */
function properties(s = site(), ops: { hasBody?: boolean } = {}) {
  return run(
    s,
    {
      type: 'collection.create',
      collectionId: 'properties',
      name: 'Properties',
      kind: 'structured',
      hasBody: ops.hasBody ?? true,
      pages: { detail: true, archive: true },
      route: '/properties/'
    },
    { type: 'collection.update', collectionId: 'properties', fields: structuredClone(FIELDS) as never },
    {
      type: 'entry.create',
      collectionId: 'properties',
      entryId: 'en_bastide',
      title: 'Bastide de Lourmarin',
      draft: false,
      publishedAt: '2026-10-20',
      excerpt: 'A bastide in the Luberon.',
      ...(ops.hasBody === false ? {} : { body: ['Approached along an avenue of cypresses.'] }),
      values: {
        price: '€4,200,000',
        bedrooms: 12500,
        status: 'under-offer',
        pool: true,
        brochure: { type: 'url', target: 'https://example.com/b.pdf' }
      }
    }
  );
}

describe('a records layout', () => {
  it('starts without the blog byline and with every field of the collection, each a block named after it', () => {
    const s = properties();
    const t = s.collections.properties.settings.template;
    const fields = reads(t);
    for (const byline of ['publishedAt', 'updatedAt', 'author', 'readingTime']) expect(fields.has(byline)).toBe(false);
    for (const f of Object.keys(FIELDS)) expect(fields.has(`field.${f}`)).toBe(true);
    expect([...fields]).toEqual(expect.arrayContaining(['title', 'excerpt', 'featuredImage', 'body', 'prevEntry', 'nextEntry']));
    // The facts are one description list in the byline's place, under the name and summary: a div per fact holding
    // its term and its description, shown only when the record has a value.
    const details = named(t, 'Details') as ElementNode;
    expect(details).toMatchObject({ kind: 'element', tag: 'dl', collapseEmpty: true });
    const column = nodes(t).find((n) => (n as ElementNode).children?.includes(details.id)) as ElementNode;
    expect(column.children.map((id) => t.nodes[id].name)).toEqual(['Category', 'Title', 'Excerpt', 'Details', 'Features', 'Links']);
    expect(details.children.map((id) => t.nodes[id].name)).toEqual(['Guide price', 'Bedrooms', 'Availability']);
    const row = t.nodes[details.children[0]] as ElementNode;
    expect(row).toMatchObject({ tag: 'div', when: { $entry: 'field.price' } });
    expect(row.children.map((id) => (t.nodes[id] as TextNode).tag)).toEqual(['dt', 'dd']);
    expect(t.nodes[row.children[0]]).toMatchObject({ text: 'Guide price' });
    expect(t.nodes[row.children[1]]).toMatchObject({ text: { $entry: 'field.price' } });
    // A yes/no field shows its name while it holds; a link field is a button named after it.
    expect(named(t, 'Swimming pool')).toMatchObject({ tag: 'li', when: { $entry: 'field.pool' } });
    expect(named(t, 'Brochure') as LinkNode).toMatchObject({
      kind: 'link',
      label: 'Brochure',
      link: { $entry: 'field.brochure' },
      when: { $entry: 'field.brochure' }
    });
    // Its pictures go with the featured one, its rich text after the text, under its own heading.
    const reading = nodes(t).find((n) => (n as ElementNode).children?.includes(named(t, 'Floor plan')!.id)) as ElementNode;
    expect(reading.children.map((id) => t.nodes[id].name)).toEqual(['Featured image', 'Floor plan', 'Text', 'Highlights']);
    expect(validateState(s).filter((d) => d.owner?.kind === 'template' && d.severity !== 'info')).toEqual([]);
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
  });

  it('publishes a record with its facts as the author wrote them, and no date or reading time', () => {
    const s = properties();
    const c = s.collections.properties;
    const page = materializeTemplate(s, c, c.entries.en_bastide, entryNeighbours(s, 'properties', 'en_bastide'));
    const shown = JSON.stringify(page.nodes);
    // A choice shows its option's label, a number is written as the site's language writes it.
    expect(shown).toContain('"text":"Under offer"');
    expect(shown).toContain('"text":"12,500"');
    expect(shown).not.toContain('min read');
    expect(shown).not.toContain('October 20, 2026');
    // A condition and a placed section's choice still read the value the field stores.
    const read = { state: s, collection: c, entry: c.entries.en_bastide, neighbours: {} };
    expect(entryFieldValue(read, 'field.status', 'raw')).toBe('under-offer');
    expect(entryFieldValue(read, 'field.bedrooms', 'raw')).toBe(12500);
    // A year stays a year.
    expect(entryFieldValue({ ...read, entry: { ...c.entries.en_bastide, values: { bedrooms: 1785 } } }, 'field.bedrooms')).toBe('1785');
    const html = generateProject(publishedState(s)).get('src/routes/properties/bastide-de-lourmarin/+page.svelte')!;
    expect(html).toContain('<dl');
    expect(html).toContain('Under offer');
    expect(html).not.toContain('under-offer');
  });

  it('leaves out the text for records without any, and its containers collapse when a record has nothing in them', () => {
    const s = properties(site(), { hasBody: false });
    const t = s.collections.properties.settings.template;
    expect(reads(t).has('body')).toBe(false);
    expect(
      nodes(t)
        .filter((n): n is ElementNode => n.kind === 'element' && n.children.length > 0)
        .every((n) => n.collapseEmpty)
    ).toBe(true);
    // A data-only collection of records starts with one too, for when it has pages.
    const team = run(site(), {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: { role: { type: 'string', label: 'Role' } }
    });
    expect(outline(team.collections.team.settings.template).join('\n')).toContain('Role');
  });

  it('keeps up with the collection while nobody has edited it', () => {
    let s = properties();
    // A field added later is shown; one removed goes with its block, with no "unbind it first".
    const { bedrooms: _bedrooms, ...kept } = structuredClone(FIELDS);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'properties',
      fields: { ...kept, era: { type: 'string', label: 'Era', default: '' } } as never
    });
    let t = s.collections.properties.settings.template;
    expect(reads(t).has('field.era')).toBe(true);
    expect(reads(t).has('field.bedrooms')).toBe(false);
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
    // A renamed field is shown under its new name.
    s = run(s, {
      type: 'collection.update',
      collectionId: 'properties',
      fields: {
        ...structuredClone(s.collections.properties.settings.fields),
        era: { type: 'string', label: 'Period', default: '' }
      } as never
    });
    t = s.collections.properties.settings.template;
    expect(named(t, 'Period')).toBeDefined();
    expect(named(t, 'Era')).toBeUndefined();
    // Text turned off leaves the layout without it, instead of being refused.
    s = run(
      s,
      { type: 'entry.update', collectionId: 'properties', entryId: 'en_bastide', body: [] },
      { type: 'collection.update', collectionId: 'properties', hasBody: false }
    );
    expect(reads(s.collections.properties.settings.template).has('body')).toBe(false);
    // Made an article collection, it takes the theme's article layout; made records again, a records layout.
    s = run(s, { type: 'collection.update', collectionId: 'properties', kind: 'editorial', hasBody: true });
    expect(outline(s.collections.properties.settings.template)).toEqual(outline(themeArticleTemplate(s)));
    s = run(s, { type: 'collection.update', collectionId: 'properties', kind: 'structured' });
    expect(reads(s.collections.properties.settings.template).has('readingTime')).toBe(false);
  });

  it('is the author’s once edited: later fields are left for them to place, and a shown field is still refused', () => {
    let s = properties();
    const owner = { kind: 'template' as const, id: 'properties' };
    const pool = named(s.collections.properties.settings.template, 'Swimming pool')!;
    s = run(s, { type: 'node.remove', owner, nodeId: pool.id });
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(false);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'properties',
      fields: { ...structuredClone(FIELDS), era: { type: 'string', label: 'Era', default: '' } } as never
    });
    expect(reads(s.collections.properties.settings.template).has('field.era')).toBe(false);
    expect(named(s.collections.properties.settings.template, 'Swimming pool')).toBeUndefined();
    const { price: _price, ...withoutPrice } = structuredClone(FIELDS);
    expect(() => run(s, { type: 'collection.update', collectionId: 'properties', fields: withoutPrice as never })).toThrow(
      /Unbind it in the layout before removing it/
    );
  });

  it('lists its groupings among the facts, after the custom fields, and keeps up with them (#1791)', () => {
    let s = run(properties(), {
      type: 'collection.update',
      collectionId: 'properties',
      taxonomies: { region: { label: 'Cruising regions' } }
    });
    s = run(
      s,
      { type: 'collection.createTerm', collectionId: 'properties', taxonomyId: 'region', label: 'Nordic & Arctic', termId: 'nordic' },
      { type: 'entry.update', collectionId: 'properties', entryId: 'en_bastide', terms: { region: ['nordic'] } }
    );
    let t = s.collections.properties.settings.template;
    const details = named(t, 'Details') as ElementNode;
    expect(details.children.map((id) => t.nodes[id].name)).toEqual(['Guide price', 'Bedrooms', 'Availability', 'Cruising regions']);
    const row = named(t, 'Cruising regions') as ElementNode;
    expect(row).toMatchObject({ tag: 'div', when: { $entry: 'terms.region' } });
    expect(t.nodes[row.children[0]]).toMatchObject({ tag: 'dt', text: 'Cruising regions' });
    // Its terms, each a link to its archive while it has one (#1874).
    const value = t.nodes[row.children[1]] as ElementNode;
    expect(value).toMatchObject({ kind: 'element', tag: 'dd' });
    expect(value.children.map((id) => t.nodes[id])).toMatchObject([
      { kind: 'text', tag: 'div', rich: true, text: { $entry: 'terms.region.links' } }
    ]);
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
    expect(validateState(s).filter((d) => d.owner?.kind === 'template' && d.severity !== 'info')).toEqual([]);
    const html = generateProject(publishedState(s)).get('src/routes/properties/bastide-de-lourmarin/+page.svelte')!;
    expect(html).toContain('Cruising regions');
    expect(html).toMatch(/Nordic (&amp;|&) Arctic/);
    // The first category files a grouping the theme's article already shows over the title: it stays there, listed
    // once, and the layout still follows the collection; tags, which it does not show, join the facts.
    s = run(
      s,
      { type: 'collection.createTerm', collectionId: 'properties', taxonomyId: 'categories', label: 'Provence' },
      { type: 'collection.createTerm', collectionId: 'properties', taxonomyId: 'tags', label: 'Vineyard' }
    );
    t = s.collections.properties.settings.template;
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
    expect((named(t, 'Details') as ElementNode).children.map((id) => t.nodes[id].name)).toEqual([
      'Guide price',
      'Bedrooms',
      'Availability',
      'Cruising regions',
      'Tags'
    ]);
    expect(named(t, 'Categories')).toBeUndefined();
    const provence = Object.keys(s.collections.properties.settings.taxonomies.categories.terms)[0];
    s = run(s, {
      type: 'entry.update',
      collectionId: 'properties',
      entryId: 'en_bastide',
      terms: { region: ['nordic'], categories: [provence] }
    });
    const page = generateProject(publishedState(s)).get('src/routes/properties/bastide-de-lourmarin/+page.svelte')!;
    // Shown once on the page (the head's article section names it too), over the title.
    expect(page.match(/>\{"Provence"\}</g)).toHaveLength(1);
    expect(page.indexOf('>{"Provence"}<')).toBeLessThan(page.indexOf('<h1'));
    // A grouping renamed follows, and one removed goes with its row, with no "unbind it first".
    s = run(s, {
      type: 'collection.update',
      collectionId: 'properties',
      taxonomies: {
        ...structuredClone(s.collections.properties.settings.taxonomies),
        region: { ...structuredClone(s.collections.properties.settings.taxonomies.region), label: 'Waters' }
      }
    });
    expect(named(s.collections.properties.settings.template, 'Waters')).toBeDefined();
    expect(named(s.collections.properties.settings.template, 'Cruising regions')).toBeUndefined();
    const { region: _region, ...rest } = structuredClone(s.collections.properties.settings.taxonomies);
    s = run(s, { type: 'collection.update', collectionId: 'properties', taxonomies: rest });
    t = s.collections.properties.settings.template;
    expect(reads(t).has('terms.region')).toBe(false);
    expect(reads(t).has('terms.region.links')).toBe(false);
    expect((named(t, 'Details') as ElementNode).children.map((id) => t.nodes[id].name)).toEqual([
      'Guide price',
      'Bedrooms',
      'Availability',
      'Tags'
    ]);
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
  });

  it('keeps its node IDs when a first category changes nothing it shows, so later edits in the batch still find them', () => {
    const s = properties();
    const title = nodes(s.collections.properties.settings.template).find(
      (n) => (n as TextNode).text && JSON.stringify((n as TextNode).text) === '{"$entry":"title"}'
    )!;
    const after = run(s, { type: 'collection.createTerm', collectionId: 'properties', taxonomyId: 'categories', label: 'Provence' }, {
      type: 'node.rename',
      owner: { kind: 'template', id: 'properties' },
      nodeId: title.id,
      name: 'Name'
    } as EditOperation);
    expect(after.collections.properties.settings.template.nodes[title.id].name).toBe('Name');
  });

  it('leaves an edited layout alone when a first tag adds the grouping, and refuses to remove a grouping it shows', () => {
    let s = run(properties(), {
      type: 'collection.update',
      collectionId: 'properties',
      taxonomies: { region: { label: 'Cruising regions' } }
    });
    s = run(s, {
      type: 'node.remove',
      owner: { kind: 'template', id: 'properties' },
      nodeId: named(s.collections.properties.settings.template, 'Swimming pool')!.id
    });
    const edited = structuredClone(s.collections.properties.settings.template);
    s = run(s, { type: 'collection.createTerm', collectionId: 'properties', taxonomyId: 'tags', label: 'Vineyard' });
    expect(Object.keys(s.collections.properties.settings.taxonomies)).toContain('tags');
    expect(s.collections.properties.settings.template).toEqual(edited);
    expect(() =>
      run(s, {
        type: 'collection.update',
        collectionId: 'properties',
        taxonomies: { tags: structuredClone(s.collections.properties.settings.taxonomies.tags) }
      })
    ).toThrow(/shows Cruising regions\. Unbind it in the layout before removing it/);
  });

  it('lists the groupings of a collection with no other facts, collapsing for a record in none of them', () => {
    const s = run(site(), {
      type: 'collection.create',
      collectionId: 'vessels',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/vessels/',
      taxonomies: { region: { label: 'Cruising regions' } }
    });
    const t = s.collections.vessels.settings.template;
    const details = named(t, 'Details') as ElementNode;
    expect(details).toMatchObject({ tag: 'dl', collapseEmpty: true });
    expect(details.children.map((id) => t.nodes[id].name)).toEqual(['Cruising regions']);
    // A vessel in no region shows no list; one filed under a region shows it, named.
    const filed = run(
      s,
      { type: 'collection.createTerm', collectionId: 'vessels', taxonomyId: 'region', label: 'Nordic', termId: 'nordic' },
      { type: 'entry.create', collectionId: 'vessels', entryId: 'en_a', title: 'Borealis', draft: false, publishedAt: '2026-10-20' },
      {
        type: 'entry.create',
        collectionId: 'vessels',
        entryId: 'en_b',
        title: 'Aurora',
        draft: false,
        publishedAt: '2026-10-19',
        terms: { region: ['nordic'] }
      }
    );
    const files = generateProject(publishedState(filed));
    const bare = files.get('src/routes/vessels/borealis/+page.svelte')!;
    const shown = files.get('src/routes/vessels/aurora/+page.svelte')!;
    // The page is compiled per record, so what a record has nothing for is left off it, or shown only under a test.
    expect(shown).toContain('Cruising regions');
    expect(shown).toContain('Nordic');
    expect(bare.includes('Nordic')).toBe(false);
  });

  it('follows a change of theme while nobody has edited it', () => {
    let s = properties();
    s = run(s, { type: 'theme.apply', themeId: 'foundation-alt' });
    expect(s.site.themeId).toBe('foundation-alt');
    expect(isDefaultLayout(s, s.collections.properties.settings)).toBe(true);
    // ...and still keeps up with its fields there.
    s = run(s, {
      type: 'collection.update',
      collectionId: 'properties',
      fields: { ...structuredClone(FIELDS), era: { type: 'string', label: 'Era', default: '' } } as never
    });
    expect(reads(s.collections.properties.settings.template).has('field.era')).toBe(true);
  });
});

describe('a records index (#1857)', () => {
  const index = (s: ProjectState) => generateProject(publishedState(s)).get('src/routes/properties/+page.svelte')!;

  it('lists each record by its facts, never by its publication date or author', () => {
    const s = run(properties(), {
      type: 'entry.update',
      collectionId: 'properties',
      entryId: 'en_bastide',
      authors: [{ credit: 'Ana Ruiz' }]
    } as EditOperation);
    const html = index(s);
    expect(html).toContain('Bastide de Lourmarin');
    expect(html).not.toContain('<time');
    expect(html).not.toContain('2026');
    expect(html).not.toContain('so-archive__meta');
    expect(html).not.toContain('Ana Ruiz');
    // The first three facts it holds, each as its page shows it: a choice by its label, a number as the site writes it.
    expect(html).toContain(
      '<dl class="so-archive__facts"><div><dt>{"Guide price"}</dt><dd>{"€4,200,000"}</dd></div><div><dt>{"Bedrooms"}</dt><dd>{"12,500"}</dd></div><div><dt>{"Availability"}</dt><dd>{"Under offer"}</dd></div></dl>'
    );
    // Its features, links, passages and pictures stay on its page.
    expect(html).not.toContain('Swimming pool');
    expect(html).not.toContain('Brochure');
  });

  it('skips the facts a record leaves empty, shows a date field of its own, and keeps an article\u2019s date', () => {
    let s = run(properties(), {
      type: 'collection.update',
      collectionId: 'properties',
      fields: { ...structuredClone(FIELDS), listed: { type: 'date', label: 'Listed', default: '' } } as never
    });
    s = run(s, {
      type: 'entry.update',
      collectionId: 'properties',
      entryId: 'en_bastide',
      values: { price: '', bedrooms: 0, status: 'for-sale', listed: '2026-09-15' }
    } as EditOperation);
    // A zero the record gives is a fact like any other (#2227), on its card and on its page.
    const facts = (st: ProjectState) => {
      const page = materializeTemplate(st, st.collections.properties, st.collections.properties.entries.en_bastide, {});
      return (named(page, 'Details') as ElementNode).children.map((id) => {
        const value = page.nodes[(page.nodes[id] as ElementNode).children[1]] as { text?: unknown };
        return `${page.nodes[id].name}: ${String(value.text)}`;
      });
    };
    expect(index(s)).toContain(
      '<dl class="so-archive__facts"><div><dt>{"Bedrooms"}</dt><dd>{"0"}</dd></div><div><dt>{"Availability"}</dt><dd>{"For sale"}</dd></div><div><dt>{"Listed"}</dt><dd><time datetime="2026-09-15">{"September 15, 2026"}</time></dd></div></dl>'
    );
    expect(facts(s)).toEqual(['Bedrooms: 0', 'Availability: For sale', 'Listed: September 15, 2026']);
    // A date fact is stated in a <time> as the record's page states it (#4228).
    // Left at the field's default of zero, it is a fact the record never gave: on neither.
    s = run(s, {
      type: 'entry.update',
      collectionId: 'properties',
      entryId: 'en_bastide',
      values: { bedrooms: null }
    } as unknown as EditOperation);
    const html = index(s);
    expect(html).toContain(
      '<dl class="so-archive__facts"><div><dt>{"Availability"}</dt><dd>{"For sale"}</dd></div><div><dt>{"Listed"}</dt><dd><time datetime="2026-09-15">{"September 15, 2026"}</time></dd></div></dl>'
    );
    expect(html).not.toContain('October 20, 2026');
    expect(facts(s)).toEqual(['Availability: For sale', 'Listed: September 15, 2026']);
    // An article's card is as it was: its date, and no facts, whatever fields its collection has.
    const posts = run(
      site(),
      {
        type: 'collection.create',
        collectionId: 'posts',
        fields: { price: { type: 'string', label: 'Price', default: '' } }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_post',
        title: 'Hello',
        draft: false,
        publishedAt: '2026-10-20',
        body: ['Hi.'],
        values: { price: '£5' }
      } as EditOperation
    );
    const blog = generateProject(publishedState(posts)).get('src/routes/blog/+page.svelte')!;
    expect(blog).toContain('<time datetime="2026-10-20">');
    expect(blog).not.toContain('so-archive__facts');
  });

  it('lists records by their facts on every page of the index and on a category\u2019s archive', () => {
    let s = run(
      properties(),
      {
        type: 'collection.update',
        collectionId: 'properties',
        pageSize: 1,
        taxonomies: { categories: { label: 'Categories', terms: { coast: { label: 'Coast' } } } }
      } as never,
      { type: 'entry.update', collectionId: 'properties', entryId: 'en_bastide', terms: { categories: ['coast'] } } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'properties',
        entryId: 'en_mas',
        title: 'Mas des Oliviers',
        draft: false,
        publishedAt: '2026-10-25',
        values: { price: '€900,000' },
        terms: { categories: ['coast'] }
      } as EditOperation
    );
    const files = generateProject(publishedState(s));
    for (const route of ['src/routes/properties/page/2/+page.svelte', 'src/routes/properties/category/coast/page/2/+page.svelte']) {
      const html = files.get(route)!;
      expect(html, route).toContain('Bastide de Lourmarin');
      expect(html, route).toContain('<dt>{"Guide price"}</dt><dd>{"€4,200,000"}</dd>');
      expect(html, route).not.toContain('<time');
      expect(html, route).not.toContain('so-archive__meta');
    }
    expect(files.get('src/routes/properties/+page.svelte')).toContain(
      '<dl class="so-archive__facts"><div><dt>{"Guide price"}</dt><dd>{"€900,000"}</dd></div><div><dt>{"Availability"}</dt><dd>{"For sale"}</dd></div></dl>'
    );
  });

  it('takes as facts only lines of text, numbers, choices, dates and references, at most as many as asked, each as its page shows it', () => {
    let s = run(
      site(),
      {
        type: 'collection.create',
        collectionId: 'team',
        name: 'Team',
        kind: 'structured',
        route: '/team/',
        fields: { role: { type: 'string', label: 'Role', default: '' } }
      } as EditOperation,
      { type: 'entry.create', collectionId: 'team', entryId: 'en_anaruiz', title: 'Ana Ruiz', draft: false } as EditOperation,
      {
        type: 'collection.create',
        collectionId: 'releases',
        name: 'Releases',
        kind: 'structured',
        route: '/releases/',
        fields: {
          notes: { type: 'string', label: 'Notes', multiline: true, default: '' },
          story: { type: 'richtext', label: 'Story', default: [] },
          vinyl: { type: 'boolean', label: 'On vinyl', default: false },
          producer: { type: 'reference', label: 'Producer', collection: 'team', default: '' },
          catalogue: { type: 'string', label: 'Catalogue number', default: '' },
          format: { type: 'enum', label: 'Format', default: 'lp', options: [{ value: 'lp', label: 'Long player' }] },
          out: { type: 'date', label: 'Out', default: '' }
        }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'releases',
        entryId: 'en_tide',
        title: 'Tide',
        draft: false,
        values: {
          notes: 'Recorded live.',
          story: 'A long story.',
          vinyl: true,
          producer: 'en_anaruiz',
          catalogue: 'SO-001',
          out: '2026-09-15'
        }
      } as EditOperation
    );
    const c = s.collections.releases;
    expect(recordFacts(s, c, c.entries.en_tide)).toEqual([
      { label: 'Producer', value: 'Ana Ruiz' },
      { label: 'Catalogue number', value: 'SO-001' },
      { label: 'Format', value: 'Long player' }
    ]);
    expect(recordFacts(s, c, c.entries.en_tide, 5).map((f) => f.value)).toEqual([
      'Ana Ruiz',
      'SO-001',
      'Long player',
      'September 15, 2026'
    ]);
    expect(recordFacts(s, c, c.entries.en_tide, 1)).toEqual([{ label: 'Producer', value: 'Ana Ruiz' }]);
    // An article has none, whatever fields it has.
    s = run(s, { type: 'collection.update', collectionId: 'releases', kind: 'editorial' } as EditOperation);
    expect(recordFacts(s, s.collections.releases, s.collections.releases.entries.en_tide)).toEqual([]);
  });
});

describe('the facts chosen for a record’s card', () => {
  /** Case studies as the issue has them: an anonymized one with no client, whose card would otherwise show the credits. */
  const studies = () =>
    run(
      site(),
      {
        type: 'collection.create',
        collectionId: 'studies',
        name: 'Case studies',
        kind: 'structured',
        route: '/studies/',
        fields: {
          client: { type: 'string', label: 'Client', default: '' },
          credits: { type: 'string', label: 'Credits', default: '' },
          completed: { type: 'string', label: 'Completed', default: '' },
          contribution: { type: 'string', label: 'Contribution', default: '' },
          year: { type: 'string', label: 'Year', default: '' }
        }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'studies',
        entryId: 'en_house',
        title: 'A house',
        draft: false,
        values: { credits: 'Ana Ruiz, Ben Okafor', completed: 'Spring', contribution: 'Lead', year: '2025' }
      } as EditOperation
    );
  const labels = (s: ProjectState) => recordFacts(s, s.collections.studies, s.collections.studies.entries.en_house).map((f) => f.label);
  const choose = (s: ProjectState, cardFields: string[] | null) =>
    run(s, { type: 'collection.update', collectionId: 'studies', cardFields } as EditOperation);

  it('shows only the chosen fields the record holds, in the collection’s order, with none taking a missing one’s place', () => {
    let s = studies();
    expect(labels(s)).toEqual(['Credits', 'Completed', 'Contribution']);
    s = choose(s, ['year', 'client']);
    expect(s.collections.studies.settings.cardFields).toEqual(['client', 'year']);
    expect(labels(s)).toEqual(['Year']);
    const page = generateProject(publishedState(s)).get('src/routes/studies/+page.svelte')!;
    expect(page).toContain('<dl class="so-archive__facts"><div><dt>{"Year"}</dt><dd>{"2025"}</dd></div></dl>');
    expect(page).not.toContain('Ben Okafor');
    // Two held, chosen backwards: shown in the collection's order.
    expect(labels(choose(s, ['year', 'completed']))).toEqual(['Completed', 'Year']);
    const bare = generateProject(publishedState(choose(s, []))).get('src/routes/studies/+page.svelte')!;
    expect(bare).not.toContain('so-archive__facts');
    // None chosen: the cards have no facts. null goes back to the first three each record holds.
    expect(labels(choose(s, []))).toEqual([]);
    s = choose(s, null);
    expect(Object.hasOwn(s.collections.studies.settings, 'cardFields')).toBe(false);
    expect(labels(s)).toEqual(['Credits', 'Completed', 'Contribution']);
  });

  it('takes at most three of the fields that can be facts, each once, and only for records', () => {
    let s = studies();
    expect(() => choose(s, ['client', 'credits', 'completed', 'year'])).toThrow();
    expect(() => choose(s, ['year', 'year'])).toThrow(/each once/);
    expect(() => choose(s, ['nope'])).toThrow(/"nope" is none of those/);
    expect(() =>
      run(s, { type: 'collection.update', collectionId: 'studies', kind: 'editorial', cardFields: ['year'] } as EditOperation)
    ).toThrow(/only a collection of records/);
    expect(() => run(s, { type: 'collection.create', collectionId: 'notes', cardFields: [] } as EditOperation)).toThrow(
      /only a collection of records/
    );
    expect(choose(s, ['year', 'completed', 'client']).collections.studies.settings.cardFields).toEqual(['client', 'completed', 'year']);
    // Checked against what the same change makes of the fields.
    const fields = structuredClone(s.collections.studies.settings.fields) as unknown as Record<string, Record<string, unknown>>;
    fields.credits.multiline = true;
    expect(() => run(s, { type: 'collection.update', collectionId: 'studies', fields, cardFields: ['credits'] } as EditOperation)).toThrow(
      /“Credits” is none of those/
    );
    s = run(s, {
      type: 'collection.create',
      collectionId: 'awards',
      kind: 'structured',
      fields: { year: { type: 'number', label: 'Year' } },
      cardFields: ['year']
    } as EditOperation);
    expect(s.collections.awards.settings.cardFields).toEqual(['year']);
  });

  it('keeps the choice, even of none, as a chosen field goes or stops being a fact, follows a reorder, and drops it for articles', () => {
    let s = choose(studies(), ['client', 'year']);
    const refield = (names: string[], patch: Record<string, unknown> = {}) => {
      const had = s.collections.studies.settings.fields as unknown as Record<string, Record<string, unknown>>;
      s = run(s, {
        type: 'collection.update',
        collectionId: 'studies',
        fields: Object.fromEntries(names.map((n) => [n, { ...had[n], ...(n === 'client' ? patch : {}) }]))
      } as EditOperation);
      return s.collections.studies.settings.cardFields;
    };
    expect(refield(['year', 'client', 'credits'])).toEqual(['year', 'client']);
    expect(refield(['client', 'credits'])).toEqual(['client']);
    // A line that becomes several is no longer a fact: the card shows none, not the credits.
    expect(refield(['client', 'credits'], { multiline: true })).toEqual([]);
    expect(labels(s)).toEqual([]);
    expect(validateState(s).filter((p) => p.code === 'COLLECTION_INVALID')).toEqual([]);
    s = run(s, { type: 'collection.update', collectionId: 'studies', kind: 'editorial' } as EditOperation);
    expect(Object.hasOwn(s.collections.studies.settings, 'cardFields')).toBe(false);
  });

  it('shows none, rather than choosing again, once every chosen field is removed', () => {
    const s = choose(studies(), ['client']);
    const { client: _gone, ...fields } = s.collections.studies.settings.fields;
    const after = run(s, { type: 'collection.update', collectionId: 'studies', fields } as unknown as EditOperation);
    expect(after.collections.studies.settings.cardFields).toEqual([]);
    expect(labels(after)).toEqual([]);
  });

  it('says a hand-edited choice the website can’t use is damaged, and shows nothing that was not chosen', () => {
    const s = choose(studies(), ['year']);
    s.collections.studies.settings.cardFields = ['gone'];
    expect(
      validateState(s)
        .filter((p) => p.code === 'COLLECTION_INVALID')
        .map((p) => p.message)
    ).toEqual([expect.stringMatching(/"gone" is none of those/)]);
    expect(labels(s)).toEqual([]);
    // Whatever a hand edit puts there is diagnosed, never thrown.
    for (const odd of ['year', null, [{ toString: null }], [7]]) {
      s.collections.studies.settings.cardFields = odd as never;
      expect(
        validateState(s).filter((p) => p.code === 'COLLECTION_INVALID'),
        JSON.stringify(odd)
      ).toHaveLength(1);
      expect(labels(s)).toEqual([]);
    }
  });

  it('never fills a missing fact from past the third of a longer hand-edited choice', () => {
    const s = studies();
    s.collections.studies.settings.cardFields = ['client', 'credits', 'completed', 'year'];
    expect(labels(s)).toEqual(['Credits', 'Completed']);
    expect(schemaDraftOf(s.collections.studies).cardFields).toEqual(['client', 'credits', 'completed']);
  });
});

describe('an articles layout', () => {
  it('is the theme’s article layout, with its date, author and reading time, whatever fields it has', () => {
    let s = run(site(), { type: 'collection.create', collectionId: 'posts' });
    const before = s.collections.posts.settings.template;
    expect(outline(before)).toEqual(outline(themeArticleTemplate(s)));
    expect([...reads(before)]).toEqual(expect.arrayContaining(['publishedAt', 'author', 'readingTime']));
    s = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      fields: { price: { type: 'string', label: 'Price', default: '' } } as never
    });
    expect(s.collections.posts.settings.template).toEqual(before);
  });
});

describe('a button in a layout going where an entry field says', () => {
  it('is not reported as having no link: the layout has no destination of its own', () => {
    const s = properties();
    expect(validateState(s).filter((d) => d.code === 'BUTTON_UNLINKED')).toEqual([]);
    // One with a fixed destination still is.
    const owner = { kind: 'template' as const, id: 'properties' };
    const brochure = named(s.collections.properties.settings.template, 'Brochure') as GraphNode;
    const fixed = run(s, { type: 'node.setBinding', owner, nodeId: brochure.id, field: 'link', binding: null });
    expect(validateState(fixed).filter((d) => d.code === 'BUTTON_UNLINKED')).toHaveLength(1);
  });
});
