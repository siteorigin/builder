/**
 * The structured data of a collection's pages (#1913): the FAQ and contact sections its layouts show, and the
 * Schema.org entity each entry's page is about.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { archiveGraphScript, documentGraph } from '@generator/structured-data';
import { publishedState } from '@engine/published-state';
import type { GraphNode, SeoGraph } from '@generator/seo-graph';
import { applyOperations } from '@pipeline/apply';
import { runSeoAudit } from '@pipeline/seo-audit';
import { typePhrase, inspectEntryStructuredData } from '@shared/entry-structured-data';
import { run, seoSite } from './fixtures/seo-site';

const ROOT = 'https://example.com/studio/';
const SPRING = `${ROOT}blog/spring-pottery-classes/`;

const graphOf = (s: ProjectState, collectionId = 'posts', entryId = 'en_spring') =>
  documentGraph(publishedState(s), { kind: 'entry', collectionId, entryId })!;
const node = (g: SeoGraph, id: string) => g['@graph'].find((n) => n['@id'] === id) as GraphNode | undefined;
const types = (n: GraphNode | undefined) => [n?.['@type']].flat();
const archiveGraph = (s: ProjectState, route = '/blog/'): SeoGraph => {
  const script = archiveGraphScript(publishedState(s), 'posts', route)!;
  return JSON.parse(script.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));
};

describe('FAQ and contact sections in a collection’s layouts', () => {
  const faq: EditOperation = {
    type: 'node.insert',
    owner: { kind: 'template', id: 'posts' },
    parentId: null,
    componentId: 'faq.list'
  } as EditOperation;
  const contact: EditOperation = {
    type: 'node.insert',
    owner: { kind: 'template', id: 'posts' },
    parentId: null,
    componentId: 'contact.details'
  } as EditOperation;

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
          stock: {
            type: 'enum',
            label: 'Stock',
            default: 'InStock',
            options: [
              { value: 'InStock', label: 'In stock' },
              { value: 'SoldOut', label: 'Sold out' }
            ]
          },
          role: { type: 'string', label: 'Role' },
          opens: { type: 'date', label: 'Opens' },
          where: { type: 'string', label: 'Where' },
          office: { type: 'string', label: 'Office' }
        },
        ...(structuredData !== undefined ? { structuredData } : {})
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'products',
        entryId: 'en_bowl',
        title: 'Large serving bowl',
        draft: false,
        publishedAt: '2027-01-05',
        values: { retailPrice: 129.5, stock: 'SoldOut', role: 'Potter', opens: '2027-06-01', where: '42 Dock Rd', office: '10 Main St' }
      } as EditOperation
    );
  const BOWL = `${ROOT}products/large-serving-bowl/`;
  const entityOf = (s: ProjectState, fragment: string) => node(graphOf(s, 'products', 'en_bowl'), `${BOWL}#${fragment}`);
  const entities = (s: ProjectState) =>
    graphOf(s, 'products', 'en_bowl')['@graph'].filter(
      (n) => String(n['@id']).startsWith(`${BOWL}#`) && n['@id'] !== `${BOWL}#webpage` && n['@id'] !== `${BOWL}#breadcrumb`
    );

  it('keeps a blog’s posts blog postings and another editorial collection’s entries articles', () => {
    expect(types(node(graphOf(seoSite().state), `${SPRING}#blogposting`))).toEqual(['BlogPosting']);
    const s = run(
      seoSite().state,
      { type: 'collection.create', collectionId: 'news', route: '/news/' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'news',
        entryId: 'en_open',
        title: 'Open day',
        draft: false,
        publishedAt: '2027-01-05'
      } as EditOperation
    );
    const article = node(graphOf(s, 'news', 'en_open'), `${ROOT}news/open-day/#article`)!;
    expect(article['@type']).toBe('Article');
    expect(article.headline).toBe('Open day');
  });

  it('says a structured collection’s record is only a web page until its collection says what it is', () => {
    expect(entities(products())).toEqual([]);
    expect(node(graphOf(products(), 'products', 'en_bowl'), `${BOWL}#webpage`)?.['@type']).toBe('WebPage');
  });

  it('reads each fact from its own field, checked as a page’s is', () => {
    const s = run(
      products({
        type: 'Product',
        currency: 'USD',
        fields: {
          Product: { price: 'retailPrice', availability: 'where' },
          Service: { serviceType: 'office' },
          LocalBusiness: { address: 'office', telephone: 'role' },
          Course: { price: 'retailPrice' }
        }
      }),
      // A choice saves its option as a slug of its label.
      {
        type: 'entry.update',
        collectionId: 'products',
        entryId: 'en_bowl',
        values: { where: 'in-stock', retailPrice: 12.25 }
      } as EditOperation
    );
    expect(entityOf(s, 'product')!.offers).toMatchObject({ price: '12.25', availability: 'https://schema.org/InStock' });
    // Neither a price written with an exponent nor a stock status with more in it than its words is guessed at.
    const odd = run(s, {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      values: { where: '0 in stock', retailPrice: 1e-21 }
    } as EditOperation);
    expect(entities(odd)).toEqual([]);
    expect(
      inspectEntryStructuredData(odd, odd.collections.products.settings, odd.collections.products.entries.en_bowl).issues.map((i) => i.fact)
    ).toEqual(['price', 'availability', 'price']);
    const as = (structuredType: string, state = s) =>
      run(state, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType } as EditOperation);
    expect(entityOf(as('Service'), 'service')).toMatchObject({ serviceType: '10 Main St' });
    // "Potter" is no telephone number: the business is described without one.
    expect(entityOf(as('LocalBusiness'), 'localbusiness')).toEqual(expect.not.objectContaining({ telephone: expect.anything() }));
    expect(
      inspectEntryStructuredData(
        as('LocalBusiness'),
        as('LocalBusiness').collections.products.settings,
        as('LocalBusiness').collections.products.entries.en_bowl
      ).issues
    ).toEqual([expect.objectContaining({ fact: 'telephone', blocking: false })]);
    // A course without its currency is still a course, with no offer.
    const noCurrency = run(s, {
      type: 'collection.update',
      collectionId: 'products',
      structuredData: { type: 'Course', fields: { Course: { price: 'retailPrice' } } }
    } as EditOperation);
    expect(entityOf(noCurrency, 'course')).toBeDefined();
    expect(entityOf(noCurrency, 'course')!.offers).toBeUndefined();
  });

  it('states a number field’s own default, but not the 0 every number field starts with', () => {
    const typed = { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } };
    const unset = run(products(typed), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      values: { retailPrice: null }
    } as EditOperation);
    expect(entities(unset)).toEqual([]);
    const fields = { ...unset.collections.products.settings.fields, retailPrice: { type: 'number', label: 'Price', default: 25 } };
    const priced = run(unset, {
      type: 'collection.update',
      collectionId: 'products',
      fields: fields as unknown as Record<string, Record<string, unknown>>
    } as EditOperation);
    expect((entityOf(priced, 'product')!.offers as Record<string, unknown>).price).toBe('25');
  });

  describe('an offer address that links to a page or entry of the site', () => {
    const shop = (buy: unknown, ...more: EditOperation[]) =>
      run(
        seoSite().state,
        {
          type: 'collection.create',
          collectionId: 'shop',
          kind: 'structured',
          route: '/shop/',
          fields: { cost: { type: 'number', label: 'Cost' }, buy: { type: 'link', label: 'Buy' } },
          structuredData: {
            type: 'Product',
            currency: 'USD',
            fields: { Product: { price: 'cost', offerUrl: 'buy' }, Course: { price: 'cost', offerUrl: 'buy' } }
          }
        } as EditOperation,
        ...more,
        {
          type: 'entry.create',
          collectionId: 'shop',
          entryId: 'en_cup',
          title: 'Cup',
          draft: false,
          publishedAt: '2027-01-05',
          values: { cost: 9, buy }
        } as EditOperation
      );
    const CUP = `${ROOT}shop/cup/`;
    const offerOf = (s: ProjectState) =>
      node(graphOf(s, 'shop', 'en_cup'), `${CUP}#product`)?.offers as Record<string, unknown> | undefined;
    const inspect = (s: ProjectState) => inspectEntryStructuredData(s, s.collections.shop.settings, s.collections.shop.entries.en_cup);

    it('states a page’s full web address, with the section it links to', () => {
      const s = shop({ type: 'page', target: 'pg_services', anchor: 'prices' });
      expect(inspect(s).issues).toEqual([]);
      expect(offerOf(s)?.url).toBe(`${ROOT}services/#prices`);
    });

    it('states the full address of a page whose address is long, as its own pages name it', () => {
      const route = `/${'講'.repeat(32)}/`;
      const s = shop({ type: 'page', target: 'pg_long' }, {
        type: 'page.create',
        pageId: 'pg_long',
        title: 'Long',
        route
      } as EditOperation);
      expect(inspect(s).issues).toEqual([]);
      expect(offerOf(s)?.url).toBe(`${ROOT}${encodeURI(route.slice(1))}`);
      expect((offerOf(s)?.url as string).length).toBeGreaterThan(300);
    });

    it('still states an address on the web as it is', () => {
      expect(offerOf(shop({ type: 'url', target: 'https://shop.example/cup' }))?.url).toBe('https://shop.example/cup');
    });

    it('says a section that can’t be spelled in an address goes nowhere, rather than failing', () => {
      const s = structuredClone(shop({ type: 'page', target: 'pg_services' }));
      (s.collections.shop.entries.en_cup.values as Record<string, unknown>).buy = { type: 'page', target: 'pg_services', anchor: '\uD800' };
      expect(inspect(s).issues).toEqual([expect.objectContaining({ fact: 'offerUrl', blocking: false })]);
    });

    it('states an entry’s full web address, with its query', () => {
      const s = shop({ type: 'entry', target: 'en_spring', query: '?mode=book' });
      expect(inspect(s).issues).toEqual([]);
      expect(offerOf(s)?.url).toBe(`${SPRING}?mode=book`);
    });

    it('says a link to a page the site doesn’t publish can’t be used, and leaves it out', () => {
      const drafted = shop({ type: 'page', target: 'pg_draft' }, {
        type: 'page.create',
        pageId: 'pg_draft',
        title: 'Draft',
        route: '/draft/',
        draft: true
      } as EditOperation);
      const draftEntry = shop({ type: 'entry', target: 'en_later' }, {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_later',
        title: 'Later',
        draft: true
      } as EditOperation);
      for (const s of [drafted, draftEntry]) {
        const found = inspect(s);
        expect(found.ready).toBe(true);
        expect(found.issues).toEqual([
          expect.objectContaining({ fact: 'offerUrl', blocking: false, message: expect.stringMatching(/doesn’t publish/) })
        ]);
        expect(offerOf(s)).toBeDefined();
        expect(offerOf(s)?.url).toBeUndefined();
        // The audit, which reads the project with its drafts, says so too.
        expect(
          runSeoAudit(s)
            .filter((f) => f.code === 'SEO_ENTRY_STRUCTURED_DATA_UNUSABLE')
            .map((f) => f.message)
        ).toEqual([expect.stringMatching(/Cup.*doesn’t publish/)]);
      }
    });

    it('states the address of a page of the connected store, and says one without a store can’t be used (#3219)', () => {
      const s = shop({ type: 'url', target: 'https://shop.example/cup' });
      (s.collections.shop.entries.en_cup.values as Record<string, unknown>).buy = { type: 'storefront', target: 'products/cup' };
      expect(inspect(s).issues).toEqual([
        expect.objectContaining({ fact: 'offerUrl', message: expect.stringMatching(/store page the site doesn’t have/) })
      ]);
      s.site.shopify = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };
      expect(inspect({ ...s }).issues).toEqual([]);
      expect(offerOf({ ...s })?.url).toBe(`${ROOT}products/cup/`);
    });

    it('says a link that is no web page can’t be used', () => {
      const found = inspect(shop({ type: 'email', target: 'shop@example.com' }));
      expect(found.issues).toEqual([
        expect.objectContaining({ fact: 'offerUrl', blocking: false, message: expect.stringMatching(/is a web page/) })
      ]);
    });

    it('says nothing of a page link while the site has no public URL', () => {
      const s = shop({ type: 'page', target: 'pg_services' }, { type: 'site.update', baseUrl: '' } as EditOperation);
      expect(s.site.baseUrl).toBeFalsy();
      expect(inspect(s)).toMatchObject({ ready: true, issues: [] });
      expect(inspect(s).facts.offerUrl).toBeUndefined();
    });

    it('offers a course with no price where it is enrolled in', () => {
      const course = run(shop({ type: 'page', target: 'pg_services' }), {
        type: 'entry.update',
        collectionId: 'shop',
        entryId: 'en_cup',
        structuredType: 'Course'
      } as EditOperation);
      const offers = (s: ProjectState) => node(graphOf(s, 'shop', 'en_cup'), `${CUP}#course`)?.offers;
      // Priced, its offer keeps the price beside the address.
      expect(offers(course)).toEqual({ '@type': 'Offer', price: '9', priceCurrency: 'USD', url: `${ROOT}services/` });
      const free = run(course, { type: 'entry.update', collectionId: 'shop', entryId: 'en_cup', values: { cost: null } } as EditOperation);
      expect(offers(free)).toEqual({ '@type': 'Offer', url: `${ROOT}services/` });
    });
  });

  it('describes a product with its offer from the fields its collection names, and no seller', () => {
    const s = products({ type: 'Product', currency: 'usd', fields: { Product: { price: 'retailPrice', availability: 'stock' } } });
    expect(s.collections.products.settings.structuredData).toEqual({
      type: 'Product',
      currency: 'USD',
      fields: { Product: { price: 'retailPrice', availability: 'stock' } }
    });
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
    const s = run(products({ type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice', availability: 'stock' } } }), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      values: { stock: null, retailPrice: 0 }
    } as EditOperation);
    expect((entityOf(s, 'product')!.offers as Record<string, unknown>).availability).toBe('https://schema.org/InStock');
    expect((entityOf(s, 'product')!.offers as Record<string, unknown>).price).toBe('0');
  });

  it('describes a person, an event, a local business, a service and a course by their own fields', () => {
    const s = products({
      type: 'Person',
      currency: 'USD',
      fields: {
        Person: { jobTitle: 'role' },
        Event: { startDate: 'opens', address: 'where' },
        LocalBusiness: { address: 'office' },
        Service: { serviceType: 'role' },
        Course: { price: 'retailPrice' }
      }
    });
    expect(entityOf(s, 'person')).toMatchObject({ '@type': 'Person', name: 'Large serving bowl', jobTitle: 'Potter' });
    const as = (structuredType: string) =>
      run(s, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType } as EditOperation);
    expect(entityOf(as('Event'), 'event')).toMatchObject({
      '@type': 'Event',
      startDate: '2027-06-01',
      location: { '@type': 'Place', address: '42 Dock Rd' }
    });
    expect(entityOf(as('Event'), 'person')).toBeUndefined();
    expect(entityOf(as('LocalBusiness'), 'localbusiness')).toMatchObject({ '@type': 'LocalBusiness', address: '10 Main St' });
    expect(entityOf(as('Service'), 'service')).toMatchObject({ '@type': 'Service', serviceType: 'Potter' });
    expect(entityOf(as('Course'), 'course')).toMatchObject({
      '@type': 'Course',
      offers: { '@type': 'Offer', price: '129.5', priceCurrency: 'USD' }
    });
    expect(entities(as('WebPage'))).toEqual([]);
    // Back to its collection's type.
    const back = run(as('Event'), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      structuredType: null
    } as EditOperation);
    expect(back.collections.products.entries.en_bowl.seo?.structuredType).toBeUndefined();
    expect(entityOf(back, 'person')).toBeDefined();
  });

  it('describes a record as a creative work by its own words and no facts, claiming no creator', () => {
    const s = run(products({ type: 'CreativeWork', byPublisher: true }), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      excerpt: 'A bowl thrown for a harbour kitchen.'
    } as EditOperation);
    expect(entities(s)).toEqual([
      {
        '@type': 'CreativeWork',
        '@id': `${BOWL}#creativework`,
        name: 'Large serving bowl',
        description: 'A bowl thrown for a harbour kitchen.',
        mainEntityOfPage: { '@id': `${BOWL}#webpage` }
      }
    ]);
    expect(runSeoAudit(s).filter((f) => f.code.startsWith('SEO_ENTRY_STRUCTURED_DATA'))).toEqual([]);
    expect(typePhrase('CreativeWork')).toBe('a creative work');
    expect(() =>
      fail(s, {
        type: 'collection.update',
        collectionId: 'products',
        structuredData: { type: 'CreativeWork', fields: { CreativeWork: {} } }
      } as unknown as EditOperation)
    ).toThrow(/not a type whose facts are read from fields/);
    // One product among the works is still sold by the publisher, and goes back to a creative work.
    const mixed = run(s, {
      type: 'collection.update',
      collectionId: 'products',
      structuredData: { type: 'CreativeWork', byPublisher: true, currency: 'USD', fields: { Product: { price: 'retailPrice' } } }
    } as EditOperation);
    const product = run(mixed, {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      structuredType: 'Product'
    } as EditOperation);
    expect(entityOf(product, 'product')).toMatchObject({ offers: { seller: { '@id': `${ROOT}#organization` } } });
    expect(
      entityOf(
        run(product, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType: null } as EditOperation),
        'creativework'
      )
    ).toBeDefined();
    // And one work among products is a creative work by its own choice.
    const own = run(products({ type: 'Product' }), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_bowl',
      structuredType: 'CreativeWork'
    } as EditOperation);
    expect(entities(own)).toEqual([expect.objectContaining({ '@type': 'CreativeWork', name: 'Large serving bowl' })]);
  });

  it('keeps an event out until it says when and where it is, and one that ends before it starts', () => {
    expect(entities(products({ type: 'Event', fields: { Event: { startDate: 'opens' } } }))).toEqual([]);
    expect(entities(products({ type: 'Event', fields: { Event: { address: 'where' } } }))).toEqual([]);
    const s = run(seoSite().state, {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      route: '/events/',
      fields: {
        starts: { type: 'date', label: 'Starts' },
        ends: { type: 'date', label: 'Ends' },
        venue: { type: 'string', label: 'Venue' }
      },
      structuredData: { type: 'Event', fields: { Event: { startDate: 'starts', endDate: 'ends', venue: 'venue' } } }
    } as EditOperation);
    const event = (values: Record<string, string>) =>
      graphOf(
        run(s, {
          type: 'entry.create',
          collectionId: 'events',
          entryId: 'en_fair',
          title: 'Craft fair',
          draft: false,
          publishedAt: '2027-01-05',
          values
        } as EditOperation),
        'events',
        'en_fair'
      )['@graph'].find((n) => n['@type'] === 'Event');
    expect(event({ starts: '2027-06-02', ends: '2027-06-01', venue: 'Mill Hall' })).toBeUndefined();
    expect(event({ starts: '2027-06-01', ends: '2027-06-02', venue: 'Mill Hall' })).toMatchObject({
      startDate: '2027-06-01',
      endDate: '2027-06-02',
      location: { '@type': 'Place', name: 'Mill Hall' }
    });
    expect(event({ starts: '2027-06-01', ends: '2027-06-02', venue: 'Mill Hall' })).not.toHaveProperty('offers');
  });

  it('offers an event’s tickets from its price, availability and booking address', () => {
    const tickets = (structuredData: Record<string, unknown>) =>
      run(seoSite().state, {
        type: 'collection.create',
        collectionId: 'events',
        kind: 'structured',
        route: '/events/',
        fields: {
          starts: { type: 'date', label: 'Starts' },
          venue: { type: 'string', label: 'Venue' },
          cost: { type: 'number', label: 'Cost' },
          status: { type: 'string', label: 'Status' },
          book: { type: 'link', label: 'Book' }
        },
        structuredData
      } as EditOperation);
    const fields = { Event: { startDate: 'starts', venue: 'venue', price: 'cost', availability: 'status', offerUrl: 'book' } };
    const event = (s: ProjectState, values: Record<string, unknown>) =>
      graphOf(
        run(s, {
          type: 'entry.create',
          collectionId: 'events',
          entryId: 'en_gig',
          title: 'Gig',
          draft: false,
          publishedAt: '2027-01-05',
          values
        } as EditOperation),
        'events',
        'en_gig'
      )['@graph'].find((n) => n['@type'] === 'Event');
    const values = { starts: '2027-06-01', venue: 'Mill Hall', cost: 20, status: 'PreOrder', book: 'https://example.com/book' };
    expect(event(tickets({ type: 'Event', currency: 'EUR', fields }), values)?.offers).toEqual({
      '@type': 'Offer',
      price: '20',
      priceCurrency: 'EUR',
      availability: 'https://schema.org/PreOrder',
      url: 'https://example.com/book'
    });
    // No currency: the price is left out, the booking address stays.
    expect(event(tickets({ type: 'Event', fields }), values)?.offers).toEqual({
      '@type': 'Offer',
      availability: 'https://schema.org/PreOrder',
      url: 'https://example.com/book'
    });
    expect(event(tickets({ type: 'Event', fields }), { starts: '2027-06-01', venue: 'Mill Hall', status: 'SoldOut' })?.offers).toEqual({
      '@type': 'Offer',
      availability: 'https://schema.org/SoldOut'
    });
    expect(
      event(tickets({ type: 'Event', currency: 'EUR', fields }), { starts: '2027-06-01', venue: 'Mill Hall', cost: 0 })?.offers
    ).toEqual({ '@type': 'Offer', price: '0', priceCurrency: 'EUR' });
  });

  it('refuses a fact read from a field that is not there or can’t state it', () => {
    expect(() =>
      fail(products(), {
        type: 'collection.update',
        collectionId: 'products',
        structuredData: { type: 'Product', fields: { Product: { price: 'nothing' } } }
      } as EditOperation)
    ).toThrow(/not one of the collection’s fields/);
    expect(() =>
      fail(products(), {
        type: 'collection.update',
        collectionId: 'products',
        structuredData: { fields: { Product: { price: 'opens' } } }
      } as EditOperation)
    ).toThrow(/can’t be read from Opens, a date field/);
    expect(() =>
      fail(products(), { type: 'collection.update', collectionId: 'products', structuredData: { currency: 'XYZ' } } as EditOperation)
    ).toThrow(/not a currency code/);
  });

  it('reads a fact from nothing once its field goes, keeping the type', () => {
    const s = products({ type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice', availability: 'stock' } } });
    const { retailPrice: _gone, ...rest } = s.collections.products.settings.fields;
    const after = run(s, {
      type: 'collection.update',
      collectionId: 'products',
      fields: rest as unknown as Record<string, Record<string, unknown>>
    } as EditOperation);
    expect(after.collections.products.settings.structuredData).toEqual({
      type: 'Product',
      currency: 'USD',
      fields: { Product: { availability: 'stock' } }
    });
    // A field that becomes a kind that can't state its fact likewise, the others kept.
    const retyped = run(
      s,
      { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', values: { retailPrice: null } } as EditOperation,
      {
        type: 'collection.update',
        collectionId: 'products',
        fields: { ...s.collections.products.settings.fields, retailPrice: { type: 'date', label: 'Price' } } as unknown as Record<
          string,
          Record<string, unknown>
        >
      } as EditOperation
    );
    expect(retyped.collections.products.settings.structuredData).toEqual({
      type: 'Product',
      currency: 'USD',
      fields: { Product: { availability: 'stock' } }
    });
    expect(entities(after)).toEqual([]);
    const cleared = run(after, { type: 'collection.update', collectionId: 'products', structuredData: null } as EditOperation);
    expect(cleared.collections.products.settings.structuredData).toBeUndefined();
  });

  it('names the publisher as seller, provider or organizer only once its collection says the entries are its own', () => {
    const fields = {
      Product: { price: 'retailPrice' },
      Service: { serviceType: 'role' },
      Event: { startDate: 'opens', address: 'where' },
      Course: { price: 'retailPrice' },
      Person: { jobTitle: 'role' }
    };
    const publisher = { '@id': `${ROOT}#organization` };
    const as = (s: ProjectState, structuredType: string) =>
      run(s, { type: 'entry.update', collectionId: 'products', entryId: 'en_bowl', structuredType } as EditOperation);
    const theirs = products({ type: 'Product', currency: 'USD', fields });
    const said = (s: ProjectState) => [
      (entityOf(s, 'product')!.offers as Record<string, unknown>).seller,
      entityOf(as(s, 'Service'), 'service')!.provider,
      entityOf(as(s, 'Course'), 'course')!.provider,
      entityOf(as(s, 'Event'), 'event')!.organizer
    ];
    expect(said(theirs)).toEqual([undefined, undefined, undefined, undefined]);
    const roles = (n: GraphNode) => Object.keys(n).filter((k) => ['seller', 'provider', 'organizer', 'publisher'].includes(k));
    const ours = products({ type: 'Product', currency: 'USD', byPublisher: true, fields });
    expect(ours.collections.products.settings.structuredData?.byPublisher).toBe(true);
    expect(said(ours)).toEqual([publisher, publisher, publisher, publisher]);
    // Each in its one role, and nothing else claimed.
    expect([
      roles(entityOf(ours, 'product')!),
      roles(entityOf(as(ours, 'Service'), 'service')!),
      roles(entityOf(as(ours, 'Course'), 'course')!),
      roles(entityOf(as(ours, 'Event'), 'event')!)
    ]).toEqual([[], ['provider'], ['provider'], ['organizer']]);
    // A course's own offer names no seller, and a person is employed by no one it says.
    expect((entityOf(as(ours, 'Course'), 'course')!.offers as Record<string, unknown>).seller).toBeUndefined();
    expect(Object.keys(entityOf(as(ours, 'Person'), 'person')!)).not.toEqual(expect.arrayContaining(['worksFor']));
    // false is no setting at all; anything else is refused.
    expect(products({ type: 'Product', byPublisher: false }).collections.products.settings.structuredData).toEqual({ type: 'Product' });
    expect(() =>
      fail(products(), {
        type: 'collection.update',
        collectionId: 'products',
        structuredData: { byPublisher: 'yes' }
      } as unknown as EditOperation)
    ).toThrow();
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
    for (let i = 0; i < n; i++)
      s = run(s, {
        type: 'entry.create',
        collectionId: 'products',
        entryId: `en_p${i}`,
        title: `Bowl ${i}`,
        draft: false,
        publishedAt: '2027-01-05',
        values: i ? { retailPrice: 10 + i } : {}
      } as EditOperation);
    return s;
  };
  const findings = (s: ProjectState) => runSeoAudit(s).filter((f) => f.code.startsWith('SEO_ENTRY_STRUCTURED_DATA'));

  it('says once for the collection that a fact it needs is read from no field', () => {
    const f = findings(catalogue(3, { type: 'Product', currency: 'USD' }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(
      /^3 entries of Products, .* are marked as a product, but their structured data can’t name them until the facts are complete: Add the price: choose the field it is read from\./
    );
    // Only the collection's settings put it right: no single entry's control is offered as the fix.
    expect(f[0].destination).toBeUndefined();
    expect(f[0].explanation).toMatch(/chosen in the Products collection’s settings/);
  });

  it('says an entry’s own gap and its collection’s apart, though the same entry has both', () => {
    let s = run(seoSite().state, {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      route: '/events/',
      fields: { starts: { type: 'date', label: 'Starts' } },
      structuredData: { type: 'Event', fields: { Event: { startDate: 'starts' } } }
    } as EditOperation);
    s = run(
      s,
      {
        type: 'entry.create',
        collectionId: 'events',
        entryId: 'en_fair1',
        title: 'Fair',
        draft: false,
        publishedAt: '2027-01-05'
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'events',
        entryId: 'en_fair2',
        title: 'Market',
        draft: false,
        publishedAt: '2027-01-06',
        values: { starts: '2027-06-01' }
      } as EditOperation
    );
    const f = findings(s);
    expect(f.map((x) => x.message).sort()).toEqual([
      '2 entries of Events, “Market” (Events) among them, are marked as an event, but their structured data can’t name them until the facts are complete: Add where it takes place: a venue or an address: choose the field they are read from.',
      '“Fair” (Events) is marked as an event, but its structured data can’t name it until the facts are complete: Add when it starts.'
    ]);
  });

  it('asks for a product’s currency at once, beside its price', () => {
    const f = findings(catalogue(1, { type: 'Product', fields: { Product: { price: 'retailPrice' } } }));
    expect(f.map((x) => x.message).join(' ')).toMatch(/Add the price\./);
    expect(f.map((x) => x.message).join(' ')).toMatch(/Choose the currency its prices are in\./);
  });

  it('names the one entry whose own value is missing', () => {
    const f = findings(catalogue(3, { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } }));
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe(
      '“Bowl 0” (Products) is marked as a product, but its structured data can’t name it until the facts are complete: Add the price.'
    );
    expect(f[0].owner).toEqual({ kind: 'entry', id: 'en_p0' });
  });

  it('finds nothing once every entry states what it needs', () => {
    expect(findings(catalogue(2, { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } }))).toHaveLength(1);
    const s = run(catalogue(2, { type: 'Product', currency: 'USD', fields: { Product: { price: 'retailPrice' } } }), {
      type: 'entry.update',
      collectionId: 'products',
      entryId: 'en_p0',
      values: { retailPrice: 5 }
    } as EditOperation);
    expect(findings(s)).toEqual([]);
  });
});
