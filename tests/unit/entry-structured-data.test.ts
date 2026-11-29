/**
 * The structured data of a collection's pages (#1913): the FAQ and contact sections its layouts show, and the
 * Schema.org entity each entry's page is about.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { archiveGraphScript, documentGraph } from '@generator/structured-data';
import { publishedState } from '@generator/index';
import type { GraphNode, SeoGraph } from '@generator/seo-graph';
import { applyOperations } from '@engine/apply';
import { runSeoAudit } from '@engine/seo-audit';
import { run, seoSite } from './fixtures/seo-site';

const ROOT = 'https://example.com/studio/';
const SPRING = `${ROOT}blog/spring-pottery-classes/`;

const graphOf = (s: ProjectState, collectionId = 'posts', entryId = 'en_spring') => documentGraph(publishedState(s), { kind: 'entry', collectionId, entryId })!;
const node = (g: SeoGraph, id: string) => g['@graph'].find((n) => n['@id'] === id) as GraphNode | undefined;
const types = (n: GraphNode | undefined) => [n?.['@type']].flat();
const archiveGraph = (s: ProjectState, route = '/blog/'): SeoGraph => {
  const script = archiveGraphScript(publishedState(s), 'posts', route)!;
  return JSON.parse(script.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));
};

describe('FAQ and contact sections in a collection’s layouts', () => {
  const faq: EditOperation = { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, componentId: 'faq.list' } as EditOperation;
  const contact: EditOperation = { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, componentId: 'contact.details' } as EditOperation;

  it('makes an entry’s page an FAQ page with the questions its layout shows', () => {
    const before = graphOf(seoSite().state);
    expect(types(node(before, `${SPRING}#webpage`))).not.toContain('FAQPage');

    const g = graphOf(run(seoSite().state, faq));
    const page = node(g, `${SPRING}#webpage`)!;
    expect(types(page)).toContain('FAQPage');
    const asked = page.mainEntity as Array<{ '@type': string; name: string; acceptedAnswer: { text: string } }>;
    expect(asked.length).toBeGreaterThan(0);
    for (const q of asked) {
      expect(q['@type']).toBe('Question');
      expect(q.name).toBeTruthy();
      expect(q.acceptedAnswer.text).toBeTruthy();
    }
    // The entry is still what its page is about.
    expect(types(node(g, `${SPRING}#blogposting`))).toEqual(['BlogPosting']);
  });

  it('names the contact details an entry’s layout shows as a part of its page', () => {
    const g = graphOf(run(seoSite().state, contact));
    const part = node(g, `${SPRING}#contact`);
    expect(part?.['@type']).toBe('WebPageElement');
    expect(part?.isPartOf).toEqual({ '@id': `${SPRING}#webpage` });
  });

  it('makes a collection’s index an FAQ page too, when its archive layout shows one', () => {
    let s = run(seoSite().state, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    expect(types(node(archiveGraph(s), `${ROOT}blog/#webpage`))).not.toContain('FAQPage');
    s = run(s, { type: 'node.insert', owner: { kind: 'archive', id: 'posts' }, parentId: null, componentId: 'faq.list' } as EditOperation);
    const page = node(archiveGraph(s), `${ROOT}blog/#webpage`)!;
    expect(types(page)).toEqual(expect.arrayContaining(['CollectionPage', 'FAQPage']));
    expect((page.mainEntity as unknown[]).length).toBeGreaterThan(0);
  });
});

describe('what an entry’s page is about', () => {
  const fail = (s: ProjectState, op: EditOperation) => applyOperations(s, [op]);
  const products = (structuredData?: unknown) =>
    run(
      seoSite().state,
      {
        type: 'collection.create',
        collectionId: 'products',
        kind: 'structured',
        route: '/products/',
        fields: {
          retailPrice: { type: 'number', label: 'Price' },
          stock: { type: 'enum', label: 'Stock', default: 'InStock', options: [{ value: 'InStock', label: 'In stock' }, { value: 'SoldOut', label: 'Sold out' }] },
          role: { type: 'string', label: 'Role' },
          opens: { type: 'date', label: 'Opens' },
          where: { type: 'string', label: 'Where' },
          office: { type: 'string', label: 'Office' }
        },
        ...(structuredData !== undefined ? { structuredData } : {})
      } as EditOperation,
      { type: 'entry.create', collectionId: 'products', entryId: 'en_bowl', title: 'Large serving bowl', draft: false, publishedAt: '2027-01-05', values: { retailPrice: 129.5, stock: 'SoldOut', role: 'Potter', opens: '2027-06-01', where: '42 Dock Rd', office: '10 Main St' } } as EditOperation
    );
  const BOWL = `${ROOT}products/large-serving-bowl/`;
  const entityOf = (s: ProjectState, fragment: string) => node(graphOf(s, 'products', 'en_bowl'), `${BOWL}#${fragment}`);
  const entities = (s: ProjectState) => graphOf(s, 'products', 'en_bowl')['@graph'].filter((n) => String(n['@id']).startsWith(`${BOWL}#`) && n['@id'] !== `${BOWL}#webpage` && n['@id'] !== `${BOWL}#breadcrumb`);

  it('keeps a blog’s posts blog postings and another editorial collection’s entries articles', () => {
    expect(types(node(graphOf(seoSite().state), `${SPRING}#blogposting`))).toEqual(['BlogPosting']);
    const s = run(
      seoSite().state,
      { type: 'collection.create', collectionId: 'news', route: '/news/' } as EditOperation,
      { type: 'entry.create', collectionId: 'news', entryId: 'en_open', title: 'Open day', draft: false, publishedAt: '2027-01-05' } as EditOperation
    );
    const article = node(graphOf(s, 'news', 'en_open'), `${ROOT}news/open-day/#article`)!;
    expect(article['@type']).toBe('Article');
    expect(article.headline).toBe('Open day');
  });

  it('says a structured collection’s record is only a web page until its collection says what it is', () => {
    expect(entities(products())).toEqual([]);
  });

  it('describes a product with its offer from the fields its collection names, and no seller', () => {
    const s = products({ type: 'Product', currency: 'usd', fields: { Product: { price: 'retailPrice', availability: 'stock' } } });
    expect(s.collections.products.settings.structuredData).toEqual({ type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice', availability: 'stock' } } });
    expect(entityOf(s, 'product')).toEqual({
      '@type': 'Product',
      '@id': `${BOWL}#product`,
      name: 'Large serving bowl',
      mainEntityOfPage: { '@id': `${BOWL}#webpage` },
      offers: { '@type': 'Offer', price: '129.5', priceCurrency: 'USD', availability: 'https://schema.org/SoldOut' }
    });
    expect(node(graphOf(s, 'products', 'en_bowl'), `${BOWL}#article`)).toBeUndefined();
  });

  it('says nothing of a product until its price and currency are there, and reads a field’s default', () => {
    expect(entities(products({ type: 'Product', fields: { Product: { price: 'retailPrice' } } }))).toEqual([]);
    expect(entities(products({ type: 'Product', currency: 'USD' }))).toEqual([]);
    const s = run(products({ type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice', availability: 'stock' } } }), { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', values: { stock: null, retailPrice: 0 } } as EditOperation);
    expect((entityOf(s, 'product')!.offers as Record<string, unknown>).availability).toBe('https://schema.org/InStock');
    expect((entityOf(s, 'product')!.offers as Record<string, unknown>).price).toBe('0');
  });

  it('describes a person, an event, a local business, a service and a course by their own fields', () => {
    const s = products({
      type: 'Person',
      currency: 'USD',
      fields: { Person: { jobTitle: 'role' }, Event: { startDate: 'opens', address: 'where' }, LocalBusiness: { address: 'office' }, Service: { serviceType: 'role' }, Course: { price: 'retailPrice' } }
    });
    expect(entityOf(s, 'person')).toMatchObject({ '@type': 'Person', name: 'Large serving bowl', jobTitle: 'Potter' });
    const as = (structuredType: string) => run(s, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType } as EditOperation);
    expect(entityOf(as('Event'), 'event')).toMatchObject({ '@type': 'Event', startDate: '2027-06-01', location: { '@type': 'Place', address: '42 Dock Rd' } });
    expect(entityOf(as('Event'), 'person')).toBeUndefined();
    expect(entityOf(as('LocalBusiness'), 'localbusiness')).toMatchObject({ '@type': 'LocalBusiness', address: '10 Main St' });
    expect(entityOf(as('Service'), 'service')).toMatchObject({ '@type': 'Service', serviceType: 'Potter' });
    expect(entityOf(as('Course'), 'course')).toMatchObject({ '@type': 'Course', offers: { '@type': 'Offer', price: '129.5', priceCurrency: 'USD' } });
    expect(entities(as('WebPage'))).toEqual([]);
    // Back to its collection's type.
    const back = run(as('Event'), { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType: null } as EditOperation);
    expect(back.collections.products.entries.en_bowl.seo?.structuredType).toBeUndefined();
    expect(entityOf(back, 'person')).toBeDefined();
  });

  it('keeps an event out until it says where it is, and one that ends before it starts', () => {
    expect(entities(products({ type: 'Event', fields: { Event: { startDate: 'opens' } } }))).toEqual([]);
    const s = run(seoSite().state, {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      route: '/events/',
      fields: { starts: { type: 'date', label: 'Starts' }, ends: { type: 'date', label: 'Ends' }, venue: { type: 'string', label: 'Venue' } },
      structuredData: { type: 'Event', fields: { Event: { startDate: 'starts', endDate: 'ends', venue: 'venue' } } }
    } as EditOperation);
    const event = (values: Record<string, string>) =>
      graphOf(run(s, { type: 'entry.create', collectionId: 'events', entryId: 'en_fair', title: 'Craft fair', draft: false, publishedAt: '2027-01-05', values } as EditOperation), 'events', 'en_fair')['@graph'].find((n) => n['@type'] === 'Event');
    expect(event({ starts: '2027-06-02', ends: '2027-06-01', venue: 'Mill Hall' })).toBeUndefined();
    expect(event({ starts: '2027-06-01', ends: '2027-06-02', venue: 'Mill Hall' })).toMatchObject({ startDate: '2027-06-01', endDate: '2027-06-02', location: { '@type': 'Place', name: 'Mill Hall' } });
  });

  it('refuses a fact read from a field that is not there or can’t state it', () => {
    expect(() => fail(products(), { type: 'collection.update', collectionId: 'products', structuredData: { type: 'Product', fields: { Product: { price: 'nothing' } } } } as EditOperation)).toThrow(/not one of the collection’s fields/);
    expect(() => fail(products(), { type: 'collection.update', collectionId: 'products', structuredData: { fields: { Product: { price: 'opens' } } } } as EditOperation)).toThrow(/can’t be read from Opens, a date field/);
    expect(() => fail(products(), { type: 'collection.update', collectionId: 'products', structuredData: { currency: 'XYZ' } } as EditOperation)).toThrow(/not a currency code/);
  });

  it('reads a fact from nothing once its field goes, keeping the type', () => {
    const s = products({ type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice', availability: 'stock' } } });
    const { retailPrice: _gone, ...rest } = s.collections.products.settings.fields;
    const after = run(s, { type: 'collection.update', collectionId: 'products', fields: rest as Record<string, Record<string, unknown>> } as EditOperation);
    expect(after.collections.products.settings.structuredData).toEqual({ type: 'Product', currency: 'USD', fields: { Product: { availability: 'stock' } } });
    expect(entities(after)).toEqual([]);
    const cleared = run(after, { type: 'collection.update', collectionId: 'products', structuredData: null } as EditOperation);
    expect(cleared.collections.products.settings.structuredData).toBeUndefined();
  });

  it('names no entity whose image is only the site’s', () => {
    const s = products({ type: 'Person' });
    expect(entityOf(s, 'person')!.image).toBeUndefined();
    const own = run(s, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', featuredImage: 'img_bowls' } as EditOperation);
    expect(entityOf(own, 'person')!.image).toMatchObject({ '@type': 'ImageObject' });
  });
});

describe('the audit of entries’ structured data', () => {
  const catalogue = (n: number, structuredData: unknown) => {
    let s = run(seoSite().state, {
      type: 'collection.create',
      collectionId: 'products',
      kind: 'structured',
      route: '/products/',
      fields: { retailPrice: { type: 'number', label: 'Price' } },
      structuredData
    } as EditOperation);
    for (let i = 0; i < n; i++) s = run(s, { type: 'entry.create', collectionId: 'products', entryId: `en_p${i}`, title: `Bowl ${i}`, draft: false, publishedAt: '2027-01-05', values: i ? { retailPrice: 10 + i } : {} } as EditOperation);
    return s;
  };
  const findings = (s: ProjectState) => runSeoAudit(s).filter((f) => f.code.startsWith('SEO_ENTRY_STRUCTURED_DATA'));

  it('says once for the collection that a fact it needs is read from no field', () => {
    const f = findings(catalogue(3, { type: 'Product', currency: 'USD' }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(/^3 entries of Products, .* are marked as a product, but their structured data can’t name them until the facts are complete: Add the price: choose the field it is read from\./);
    expect(f[0].destination).toMatchObject({ kind: 'entry', collectionId: 'products', field: 'structuredType' });
  });

  it('names the one entry whose own value is missing', () => {
    const f = findings(catalogue(3, { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe('“Bowl 0” (Products) is marked as a product, but its structured data can’t name it until the facts are complete: Add the price.');
    expect(f[0].owner).toEqual({ kind: 'entry', id: 'en_p0' });
  });

  it('finds nothing once every entry states what it needs', () => {
    const s = run(catalogue(2, { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } }), { type: 'entry.update', collectionId: 'products', entryId: 'en_p0', values: { retailPrice: 5 } } as EditOperation);
    expect(findings(s)).toEqual([]);
  });
});
