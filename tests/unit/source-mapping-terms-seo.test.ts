/**
 * A source's records read detail by detail into what an entry has beyond its own details (#2169): its text written in
 * Sanity's Portable Text or Strapi's Blocks, the terms it is filed under in the collection's groupings, and its search
 * settings. A converter can give the last two as well. What cannot be read is said, never synced as nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  mapRecord,
  MappingError,
  mappingFieldsProblem,
  missingTermsDetail,
  MissingTermsError,
  richTextOf,
  shapeConverted
} from '../../src/main/sources/mapping';
import { recordProblem, type SyncRequest, type TermNames } from '../../src/main/sources/protocol';
import { runConverter } from '../../src/main/sources/converter';
import { runSync } from '../../src/main/sources/run';
import { mappingProblem } from '@shared/sources';
import { WRITE_SOURCE_ARGS } from '../../src/agent/source-tools';

const TAXONOMIES: TermNames = {
  categories: { news: 'News', 'how-to': 'How-to guides' },
  tags: { beans: 'Beans', peas: 'Peas', '42': 'Answer' }
};

const PORTABLE = [{ _type: 'block', style: 'normal', markDefs: [], children: [{ _type: 'span', text: 'Hello from Sanity', marks: [] }] }];
const STRAPI = [{ type: 'paragraph', children: [{ type: 'text', text: 'Hello from Strapi' }] }];
const SANITY_TEXT = [{ type: 'p', spans: [{ text: 'Hello from Sanity' }] }];
const STRAPI_TEXT = [{ type: 'p', spans: [{ text: 'Hello from Strapi' }] }];

const map = (item: unknown, mapping: Parameters<typeof mapRecord>[1], taxonomies: TermNames = TAXONOMIES) =>
  mapRecord(item, { externalId: 'id', title: 'title', ...mapping }, {}, 0, { dropped: 0 }, taxonomies);

describe('an entry’s text', () => {
  it('reads Portable Text and Strapi Blocks whatever format is given, or the one named', () => {
    for (const format of [undefined, 'text', 'html', 'portabletext'] as const) expect(richTextOf(PORTABLE, format)).toEqual(SANITY_TEXT);
    for (const format of [undefined, 'markdown', 'strapi-blocks'] as const) expect(richTextOf(STRAPI, format)).toEqual(STRAPI_TEXT);
    // A picture or a block of code alone is Portable Text too.
    const pictures = [{ _type: 'image', asset: { url: 'https://cdn.sanity.io/a.jpg' } }];
    for (const format of [undefined, 'portabletext'] as const)
      expect(richTextOf(pictures, format)).toEqual([{ type: 'image', assetId: '$image:https://cdn.sanity.io/a.jpg', alt: '' }]);
    // Blocks only of the author's own kinds: Portable Text when it is named so (with nothing in it to read), else no text.
    const own = [{ _type: 'youtube', url: 'https://youtube.com/x' }];
    expect(richTextOf(own, 'portabletext')).toEqual([]);
    expect(richTextOf(own, undefined)).toBeUndefined();
    expect(richTextOf([], undefined)).toEqual([]);
  });

  it('syncs a record’s Portable Text body, and says a body it cannot read instead of dropping it', () => {
    expect(map({ id: 1, title: 'A', body: PORTABLE }, { body: 'body' }).body).toEqual(SANITY_TEXT);
    expect(map({ id: 1, title: 'A', content: STRAPI }, { body: 'content', bodyFormat: 'strapi-blocks' }).body).toEqual(STRAPI_TEXT);
    expect(() => map({ id: 1, title: 'A', body: [{ kind: 'unknown' }] }, { body: 'body' })).toThrow(
      /record 1’s text at body is not text, HTML, Markdown, Contentful Rich Text, Portable Text or Strapi Blocks/
    );
    expect(() => map({ id: 1, title: 'A', body: { html: '<p>x</p>' } }, { body: 'body' })).toThrow(MappingError);
    // Nothing there is no text, as before.
    expect(map({ id: 1, title: 'A', body: null }, { body: 'body' }).body).toBeUndefined();
    expect(map({ id: 1, title: 'A', body: [] }, { body: 'body' }).body).toBeUndefined();
  });

  it('is named as one of the formats a source’s mapping can keep', () => {
    expect(mappingProblem({ body: 'body', bodyFormat: 'portabletext' })).toBeNull();
    expect(mappingProblem({ body: 'body', bodyFormat: 'strapi-blocks' })).toBeNull();
    expect(mappingProblem({ body: 'body', bodyFormat: 'lexical' })).toMatch(
      /not read as text, html, markdown, contentful, portabletext, strapi-blocks/
    );
  });
});

describe('an entry’s terms', () => {
  it('matches terms by their IDs or names, in any case, as one, a list, or the source’s own terms', () => {
    expect(
      map({ id: 1, title: 'A', cats: 'news', tags: ['Beans', ' PEAS ', 'beans', 42] }, { terms: { categories: 'cats', tags: 'tags' } })
        .terms
    ).toEqual({ categories: ['news'], tags: ['beans', 'peas', '42'] });
    // WordPress's and Sanity's terms by name or slug; Strapi 4's under data and attributes.
    expect(
      map({ id: 1, title: 'A', cats: [{ id: 7, name: 'How-to Guides', slug: 'how-to' }] }, { terms: { categories: 'cats' } }).terms
    ).toEqual({ categories: ['how-to'] });
    expect(map({ id: 1, title: 'A', cats: [{ _id: 'x', slug: { current: 'news' } }] }, { terms: { categories: 'cats' } }).terms).toEqual({
      categories: ['news']
    });
    expect(
      map({ id: 1, title: 'A', cats: { data: [{ id: 3, attributes: { name: 'News' } }] } }, { terms: { categories: 'cats' } }).terms
    ).toEqual({ categories: ['news'] });
    // A term that happens to have a `data` detail is a term, not a relation's wrapper.
    expect(map({ id: 1, title: 'A', cats: { name: 'News', data: null } }, { terms: { categories: 'cats' } }).terms).toEqual({
      categories: ['news']
    });
    // A source's own number for its term is never taken for the collection's ID of another.
    expect(map({ id: 1, title: 'A', tags: [{ id: 42, name: 'Peas' }] }, { terms: { tags: 'tags' } }).terms).toEqual({ tags: ['peas'] });
    // None given: filed under none of them.
    expect(map({ id: 1, title: 'A', cats: [] }, { terms: { categories: 'cats' } }).terms).toBeUndefined();
    expect(map({ id: 1, title: 'A' }, { terms: { categories: 'cats' } }).terms).toBeUndefined();
  });

  it('says a term the grouping does not have, one named two ways, and a grouping the collection lacks', () => {
    expect(() => map({ id: 1, title: 'A', cats: ['News', 'Recipes'] }, { terms: { categories: 'cats' } })).toThrow(
      /^the categories grouping is missing “Recipes”, named at cats in record 1: add it in Content, then sync again$/
    );
    // Its slug is one term, its name another: which one it is cannot be told.
    expect(() => map({ id: 1, title: 'A', cats: [{ slug: 'news', name: 'How-to guides' }] }, { terms: { categories: 'cats' } })).toThrow(
      /one term’s ID and another’s name/
    );
    // So is a word that is one term's ID and another's name.
    expect(() =>
      map(
        { id: 1, title: 'A', cats: 'news' },
        { terms: { categories: 'cats' } },
        { categories: { news: 'Company news', coverage: 'News' } }
      )
    ).toThrow(/record 1’s categories at cats names a term that is one term’s ID and another’s name/);
    expect(() => map({ id: 1, title: 'A', cats: [{ count: 3 }] }, { terms: { categories: 'cats' } })).toThrow(
      /are not terms named by their IDs or names/
    );
    expect(() => map({ id: 1, title: 'A', cats: [{ id: 7 }] }, { terms: { categories: 'cats' } })).toThrow(
      /are not terms named by their IDs or names/
    );
    expect(() => map({ id: 1, title: 'A', cats: 'news' }, { terms: { topics: 'cats' } })).toThrow(/no grouping “topics”/);
    expect(mappingFieldsProblem({ terms: { topics: 'cats' } }, {}, TAXONOMIES)).toMatch(/no grouping “topics”/);
    expect(mappingFieldsProblem({ terms: { tags: 'tags' } }, {}, TAXONOMIES)).toBeNull();
    expect(mappingProblem({ terms: { Tags: 'tags' } })).toMatch(/one of its groupings has an ID no grouping can have/);
    expect(mappingProblem({ terms: { tags: 'tags[' } })).toMatch(/where its tags are read from is not a path/);
  });
});

describe('the terms records name that their groupings do not have (#3038)', () => {
  it('names every one a record names, once whatever its case, as the source names it', () => {
    const cats = [
      'Recipes',
      'News',
      'recipes',
      42,
      { id: 7, name: 'Desserts', slug: 'desserts' },
      { slug: { current: 'mains' } },
      { name: '', slug: '' }
    ];
    expect(() => map({ id: 1, title: 'A', cats }, { terms: { categories: 'cats' } })).toThrow(MissingTermsError);
    expect(() => map({ id: 1, title: 'A', cats }, { terms: { categories: 'cats' } })).toThrow(
      /^the categories grouping is missing “Recipes”, “42”, “Desserts”, “mains” and 1 more, named at cats from record 1: add them in Content, then sync again$/
    );
    // A missing term is said before a later term that cannot be read, or one named two ways.
    expect(() => map({ id: 1, title: 'A', cats: ['Recipes', { count: 3 }] }, { terms: { categories: 'cats' } })).toThrow(
      /is missing “Recipes”/
    );
    expect(() => map({ id: 1, title: 'A', cats: [{ count: 3 }, 'Recipes'] }, { terms: { categories: 'cats' } })).toThrow(
      /are not terms named by their IDs or names/
    );
    // A term with no name at all is still missing, counted rather than said.
    expect(() => map({ id: 1, title: 'A', cats: [{ name: '' }] }, { terms: { categories: 'cats' } })).toThrow(
      /is missing a term, named at cats in record 1: add it in Content/
    );
  });

  it('names those of every record and grouping in one sync, so they are all added at once', async () => {
    const items = [
      { id: 'a', title: 'A', course: 'Mains', diet: ['beans'] },
      { id: 'b', title: 'B', course: 'News', diet: [] },
      { id: 'c', title: 'C', course: 'mains', diet: ['Vegan'] },
      { id: 'd', title: 'D', course: ['Desserts', 'Sides'], diet: ['VEGAN', 'Halal'] }
    ];
    const reply = await runSync(
      {
        id: 1,
        adapter: 'test',
        config: {},
        secrets: {},
        known: {},
        taxonomies: TAXONOMIES,
        mapping: { externalId: 'id', title: 'title', terms: { categories: 'course', tags: 'diet' } }
      },
      {
        adapters: { test: { origin: () => 'https://api.example', items: async () => items } } as never,
        env: {},
        fetchImage: async () => expect.unreachable('no picture')
      }
    );
    expect(reply).toMatchObject({
      ok: false,
      code: 'invalid',
      detail:
        'the categories grouping is missing “Mains”, “Desserts” and “Sides”, named at course from record 1; the tags grouping is missing “Vegan” and “Halal”, named at diet from record 3: add them in Content, then sync again'
    });
  });

  it('reads past what cannot be read in a value for every missing term, and says the record it is in', () => {
    // A term named two ways, or one that cannot be read, between missing ones hides none of them.
    for (const odd of [{ count: 3 }, { slug: 'news', name: 'How-to guides' }])
      expect(missingTermsDetail([{ cats: ['Mains', odd, 'Desserts'] }], { terms: { categories: 'cats' } }, TAXONOMIES)).toBe(
        'the categories grouping is missing “Mains” and “Desserts”, named at cats from record 1: add them in Content, then sync again'
      );
    expect(missingTermsDetail([{}, { cats: [{ count: 3 }] }, { cats: 'Mains' }], { terms: { categories: 'cats' } }, TAXONOMIES)).toBe(
      'the categories grouping is missing “Mains”, named at cats in record 3: add it in Content, then sync again'
    );
    expect(() =>
      mapRecord(
        { id: 5, title: 'E', cats: 'Mains' },
        { externalId: 'id', title: 'title', terms: { categories: 'cats' } },
        {},
        4,
        { dropped: 0 },
        TAXONOMIES
      )
    ).toThrow(/named at cats in record 5:/);
  });

  it('counts names, then whole groupings, until the detail fits, always ending with what to do', () => {
    const tax = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`grouping-with-a-long-identifier-${i + 1}`, {}]));
    const terms = Object.fromEntries(Object.keys(tax).map((t, i) => [t, `records.terms.read.from.a.long.path.${i + 1}`]));
    const item = {
      records: {
        terms: {
          read: {
            from: {
              a: { long: { path: Object.fromEntries(Object.keys(tax).map((_, i) => [i + 1, ['Mains course', 'Desserts course']])) } }
            }
          }
        }
      }
    };
    const detail = missingTermsDetail([item], { terms }, tax);
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail).toMatch(
      /^the grouping-with-a-long-identifier-1 grouping is missing “Mains course” and 1 more, named at records\.terms\.read\.from\.a\.long\.path\.1 from record 1; .*\d other groupings are missing terms too: add them in Content, then sync again$/
    );
  });

  it('fits the detail as it is said once the secrets in it are taken out, so no cut falls inside a name', async () => {
    // Each “ABCD” the source signs in with grows to [secret] when it is taken out; the last name is another secret,
    // one the sync is never sent, so it must reach the app whole to be taken out there.
    const other = 'priv_abcdefghijklmnopqrstuvwxyz1';
    const items = [{ id: 'a', title: 'A', course: [...['a', 'b', 'c'].map((x) => `${'ABCD'.repeat(9)}${x}`), other] }];
    const reply = await runSync(
      {
        id: 1,
        adapter: 'test',
        config: {},
        secrets: { key: 'ABCD' },
        known: {},
        taxonomies: TAXONOMIES,
        mapping: { externalId: 'id', title: 'title', terms: { categories: 'course' } }
      },
      {
        adapters: { test: { origin: () => 'https://api.example', items: async () => items } } as never,
        env: {},
        fetchImage: async () => expect.unreachable('no picture')
      }
    );
    const detail = reply.ok ? '' : (reply.detail ?? '');
    expect(detail).toMatch(/: add them in Content, then sync again$/);
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail).not.toContain('ABCD');
    // Said whole, or not at all.
    expect(detail.replaceAll(other, '')).not.toContain('priv_');
  });

  it('measures the detail at each pass that takes secrets out, and says it without its grouping when even that will not fit', async () => {
    // The first pass grows it past the limit, where it is cut; the second makes it short again.
    const path = 'k'.repeat(60);
    const items = [{ id: 'a', title: 'A', [path]: ['A', 'B', 'C', 'D', 'E'].map((x) => `abcdefg${'Z'.repeat(25)}${x}`) }];
    const reply = await runSync(
      {
        id: 1,
        adapter: 'test',
        config: {},
        secrets: { one: 'abcdefg', two: `[secret]${'Z'.repeat(25)}` },
        known: {},
        taxonomies: TAXONOMIES,
        mapping: { externalId: 'id', title: 'title', terms: { categories: path } }
      },
      {
        adapters: { test: { origin: () => 'https://api.example', items: async () => items } } as never,
        env: {},
        fetchImage: async () => expect.unreachable('no picture')
      }
    );
    expect(reply.ok ? '' : reply.detail).toMatch(/named at k+ from record 1: add them in Content, then sync again$/);
    const long = 'a'.repeat(60);
    expect(missingTermsDetail([{ [long]: 'Mains' }], { terms: { [long]: long } }, { [long]: {} }, { measure: (t) => t.length * 3 })).toBe(
      'the records name terms their groupings do not have: add them in Content, then sync again'
    );
  });

  it('counts names too long to say whole or too many to fit, never cutting one short', () => {
    const long = `Secret-ish ${'x'.repeat(60)}`;
    const many = Array.from({ length: 30 }, (_, i) => `Course number ${i + 1} with a long name`);
    const detail = missingTermsDetail([{ cats: [long, ...many] }], { terms: { categories: 'cats' } }, TAXONOMIES);
    expect(detail).not.toContain('Secret-ish');
    expect(detail.length).toBeLessThanOrEqual(300);
    expect(detail).toMatch(
      /^the categories grouping is missing “Course number 1 with a long name”, .* and \d+ more, named at cats from record 1: add them in Content, then sync again$/
    );
    // Every name said is said whole.
    for (const said of detail.match(/“[^”]*”/g) ?? []) expect(many).toContain(said.slice(1, -1));
  });
});

describe('an entry’s search settings', () => {
  it('reads its search title, description, canonical address and noindex', () => {
    const r = map(
      {
        id: 1,
        title: 'A',
        yoast: {
          title: '  Planting   beans ',
          description: 'All about beans',
          canonical: 'https://old.example/beans',
          robots: { index: 'noindex' }
        }
      },
      { seoTitle: 'yoast.title', description: 'yoast.description', canonical: 'yoast.canonical', noindex: 'yoast.robots.index' }
    );
    expect(r.seo).toEqual({
      title: 'Planting beans',
      description: 'All about beans',
      canonical: 'https://old.example/beans',
      noindex: true
    });
    // Listed: the same as saying nothing.
    expect(map({ id: 1, title: 'A', hide: false }, { noindex: 'hide' }).seo).toBeUndefined();
    expect(map({ id: 1, title: 'A', hide: 'index' }, { noindex: 'hide' }).seo).toBeUndefined();
    // Each is plain text as the record holds it (#5563): what looks like a tag or a character reference is kept.
    const plain = map(
      { id: 1, title: 'Why x <y> &amp; matters', ex: 'AT&amp;T <b>', st: '<br /> &lt;', d: 'Use <p> &#8211; paragraphs' },
      { excerpt: 'ex', seoTitle: 'st', description: 'd' }
    );
    expect(plain).toMatchObject({
      title: 'Why x <y> &amp; matters',
      excerpt: 'AT&amp;T <b>',
      seo: { title: '<br /> &lt;', description: 'Use <p> &#8211; paragraphs' }
    });
    // A title that is only a tag is still a title, never none.
    expect(map({ id: 1, title: '<y>' }, {}).title).toBe('<y>');
    // Too long a title is cut at a word to what an entry holds, as an excerpt is.
    expect(map({ id: 1, title: 'A', t: 'word '.repeat(60) }, { seoTitle: 't' }).seo!.title).toBe(`${'word '.repeat(23).trim()}…`);
  });

  it('says a canonical address or noindex it cannot read', () => {
    expect(() => map({ id: 1, title: 'A', c: '/beans/' }, { canonical: 'c' })).toThrow(
      /record 1’s canonical address at c is not a whole web address/
    );
    expect(() => map({ id: 1, title: 'A', hide: 'sometimes' }, { noindex: 'hide' })).toThrow(
      /record 1’s noindex at hide is not true or false/
    );
    expect(() => map({ id: 1, title: 'A', hide: { index: true } }, { noindex: 'hide' })).toThrow(/is not true or false/);
  });

  it('takes a converter’s, saying nothing where it says nothing', () => {
    const shaped = shapeConverted(
      { externalId: '1', title: 'A', seo: { title: ' Beans ', description: '', canonical: 'https://Old.Example/beans', noindex: false } },
      {}
    );
    expect(shaped).toEqual({ externalId: '1', title: 'A', seo: { title: 'Beans', canonical: 'https://old.example/beans' } });
    expect(shapeConverted({ externalId: '1', title: 'A', seo: { noindex: true } }, {})).toEqual({
      externalId: '1',
      title: 'A',
      seo: { noindex: true }
    });
    expect(recordProblem(shaped)).toBeNull();
    expect(shapeConverted({ externalId: '1', title: 'A', seo: { noindex: false } }, {})).toEqual({ externalId: '1', title: 'A' });
    expect(recordProblem({ externalId: '1', title: 'A', seo: { title: 'x'.repeat(121) } })).toMatch(/search title or description too long/);
    expect(recordProblem({ externalId: '1', title: 'A', seo: { canonical: '/beans/' } })).toMatch(/canonical address/);
    expect(recordProblem({ externalId: '1', title: 'A', seo: { noindex: 'yes' } })).toMatch(/true or false/);
    expect(recordProblem({ externalId: '1', title: 'A', seo: { robots: 'noindex' } })).toMatch(/search setting no entry has/);
  });
});

describe('a sync read detail by detail', () => {
  const items = [
    { id: 'a', title: 'Beans', body: PORTABLE, categories: [{ title: 'News' }], seo: { title: 'All about beans', noindex: true } },
    { id: 'b', title: 'Peas', body: STRAPI, categories: [] }
  ];
  let reads = 0;
  const sync = (req: Partial<SyncRequest>) =>
    runSync(
      { id: 1, adapter: 'test', config: {}, secrets: {}, known: {}, taxonomies: TAXONOMIES, ...req },
      {
        adapters: { test: { origin: () => 'https://api.example', items: async () => (reads++, items) } } as never,
        env: {},
        fetchImage: async () => ({ bytes: new Uint8Array([1]), mime: 'image/png' })
      }
    );

  it('reads every record’s text, terms and search settings', async () => {
    const reply = await sync({
      mapping: {
        externalId: 'id',
        title: 'title',
        body: 'body',
        terms: { categories: 'categories' },
        seoTitle: 'seo.title',
        noindex: 'seo.noindex'
      }
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.records[0]).toMatchObject({
      externalId: 'a',
      terms: { categories: ['news'] },
      seo: { title: 'All about beans', noindex: true }
    });
    expect(reply.records[0].body).toEqual(SANITY_TEXT);
    expect(reply.records[1].body).toEqual(STRAPI_TEXT);
    expect(reply.records[1].terms).toBeUndefined();
  });

  it('refuses a mapping to a grouping the collection lacks before reading a record', async () => {
    reads = 0;
    const reply = await sync({ mapping: { externalId: 'id', title: 'title', terms: { topics: 'categories' } } });
    expect(reads).toBe(0);
    expect(reply).toMatchObject({ ok: false, code: 'invalid' });
    expect(!reply.ok && reply.detail).toMatch(/no grouping “topics”/);
  });
});

describe('a converter’s helpers', () => {
  it('read Portable Text and Strapi Blocks in the worker', async () => {
    const reply = await runSync(
      {
        id: 1,
        adapter: 'test',
        config: {},
        secrets: {},
        known: {},
        converter:
          'export function convert(items, helpers) { return items.map((i) => ({ externalId: i.id, title: i.title, body: i.kind === "pt" ? helpers.richText.fromPortableText(i.body) : helpers.richText.fromStrapiBlocks(i.body) })); }'
      },
      {
        adapters: {
          test: {
            origin: () => 'https://api.example',
            items: async () => [
              { id: 'a', title: 'A', kind: 'pt', body: PORTABLE },
              { id: 'b', title: 'B', kind: 'strapi', body: STRAPI }
            ]
          }
        } as never,
        env: {},
        fetchImage: async () => ({ bytes: new Uint8Array([1]), mime: 'image/png' })
      }
    );
    expect(reply.ok && reply.records.map((r) => r.body)).toEqual([SANITY_TEXT, STRAPI_TEXT]);
  });

  it('ask the worker for each by its own name', async () => {
    const asked: string[] = [];
    const out = await runConverter(
      'export function convert(items, helpers) { return items.map((i) => ({ externalId: i.id, title: i.title, body: i.kind === "pt" ? helpers.richText.fromPortableText(i.body) : helpers.richText.fromStrapiBlocks(i.body) })); }',
      {
        richText: (kind, text) => (asked.push(`${kind}:${JSON.parse(text)[0].children[0].text}`), [{ type: 'p', spans: [{ text: kind }] }])
      },
      async () => [
        { id: 'a', title: 'A', kind: 'pt', body: PORTABLE },
        { id: 'b', title: 'B', kind: 'strapi', body: STRAPI }
      ]
    );
    expect(asked).toEqual(['portabletext:Hello from Sanity', 'strapi-blocks:Hello from Strapi']);
    expect((out.records as Array<{ body: unknown }>).map((r) => r.body)).toEqual([
      [{ type: 'p', spans: [{ text: 'portabletext' }] }],
      [{ type: 'p', spans: [{ text: 'strapi-blocks' }] }]
    ]);
  });
});

describe('the assistant’s mapping', () => {
  it('names groupings, search settings and the new text formats', () => {
    const sent = {
      sourceId: 'news',
      mapping: {
        body: 'content',
        bodyFormat: 'strapi-blocks',
        seoTitle: 'seo.metaTitle',
        canonical: 'seo.canonicalURL',
        terms: [{ taxonomyId: 'categories', path: 'categories' }]
      }
    };
    expect(WRITE_SOURCE_ARGS.safeParse(sent).success).toBe(true);
    expect(WRITE_SOURCE_ARGS.safeParse({ ...sent, mapping: { ...sent.mapping, terms: { categories: 'categories' } } }).success).toBe(false);
  });
});
