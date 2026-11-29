/**
 * The structured data a generated page or collection entry carries: one connected Schema.org graph (seo-graph.ts)
 * with what the website itself says about the document. The Home page is about the site's publisher; an entry's page
 * says when it was last revised, and is about a blog posting (or another editorial collection's article) with its
 * headline, dates, author, description and image, or the product, service, event, person, course or local business its
 * collection says its records are, with the facts its fields state;
 * a page's FAQ makes it an FAQ page with its questions in order, and each contact section it shows is a part of the
 * page with the contact details it gives (who they belong to is not said, since a page can show a venue's box office
 * as well as the publisher's own); a page the author says is an About or Contact page is one, and a page about one of
 * the publisher's own services, products, events or guides names it with the facts it needs; and the website says
 * where it can be searched, once a page shows a search that reads the words it is sent in its address.
 *
 * Only what visitors are shown or the author set for the public is written: nothing from the project's private brief
 * or notes.
 */
import type { NodeTree, ProjectState } from '@shared/types';
import type { SeoSubject } from '@shared/seo';
import { isArticleDate } from '@shared/articles';
import { partsShown, showsPart, type ShellPart } from '@shared/page-shell';
import { isHomeVersion } from '@shared/languages';
import { seoText } from '@shared/seo';
import { inspectEntryStructuredData } from '@shared/entry-structured-data';
import { buildArchiveGraph, buildSeoGraph, graphScriptText, type GraphContext, type GraphContribution, type GraphContributor, type JsonValue, type SeoGraph } from './seo-graph';
import { derived } from './cache';
import { archiveMetadata, createSeoResolver, type SeoResolver } from './seo-metadata';
import { siteArchives } from './archive';
import { archiveNoindex, type ArchivePage } from '@shared/archives';
import { publicUrl } from '@shared/public-url';
import { archiveLayout, entryArticle as entryPageTree, shellStructuredContent, structuredContent } from './checks';
import { searchesFromAddress } from './search';
import { inspectPageStructuredData } from '@shared/page-structured-data';

/** One value, or several. */
const oneOrMany = (list: string[]): JsonValue | undefined => (list.length === 1 ? list[0] : list.length ? list : undefined);
/** A property only when it has a value. */
/** The Home page, in every language it is written in, is about whoever publishes the site. Other pages have subjects of their own. */
const homeAbout: GraphContributor = ({ state, meta, ids }) => (meta.subject.kind === 'page' && isHomeVersion(state, meta.subject.pageId) ? { extend: [{ id: ids.webpage, set: { about: { '@id': ids.publisher } } }] } : null);

/** An entry says when it was last revised, when its author says so. A publication date is not a revision. */
const revised: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'entry') return null;
  const { collectionId, entryId } = meta.subject;
  const updatedAt = state.collections[collectionId]?.entries[entryId]?.updatedAt;
  return isArticleDate(updatedAt) ? { extend: [{ id: ids.webpage, set: { dateModified: updatedAt } }] } : null;
};

/**
 * An entry's page is about the entry it shows, the main thing on that page (shared/entry-structured-data.ts says what
 * it is). A blog's post is a BlogPosting and another editorial collection's entry an Article, published by the site's
 * publisher: its headline is the entry's own title (a browser title may carry the site's name); it was last modified
 * when its author says it was revised, else the day it was published; its image is the one it is shared with. Each
 * property is left out when the entry has nothing to say for it.
 *
 * A record is what its collection (or the entry itself) says it is, named by its title, with the facts its fields
 * state: a Product with its offer, a Service, an Event with its place, a Person with their role, a Course, a
 * LocalBusiness with its address. Nothing says the site's publisher sells, provides, organizes or employs it: a
 * collection may list other people's events or a dealer's shops. Its image is the entry's own (its sharing image or
 * featured image) and its description its own (its search description or excerpt), never the site's. It is written only once the facts it needs are there; a web page is about
 * nothing more than itself.
 */
const entryEntity: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'entry') return null;
  const collection = state.collections[meta.subject.collectionId];
  const entry = collection?.entries[meta.subject.entryId];
  if (!entry) return null;
  const { type, facts, ready } = inspectEntryStructuredData(collection.settings, entry);
  if (type === 'WebPage' || !ready) return null;
  if (type === 'Article' || type === 'BlogPosting') {
    const modified = meta.modified ?? meta.published;
    return {
      nodes: [
        {
          '@type': type,
          '@id': ids.page(type.toLowerCase()),
          mainEntityOfPage: { '@id': ids.webpage },
          ...opt('headline', seoText(entry.title) || seoText(meta.socialTitle) || undefined),
          ...opt('description', seoText(meta.description) || undefined),
          ...opt('datePublished', meta.published ?? undefined),
          ...opt('dateModified', modified ?? undefined),
          ...opt('author', meta.author ? { '@type': 'Person', name: meta.author } : undefined),
          ...opt('image', meta.imageUrl ? { '@type': 'ImageObject', url: meta.imageUrl } : undefined),
          publisher: { '@id': ids.publisher }
        }
      ]
    };
  }
  const name = seoText(entry.title);
  if (!name) return null;
  const offer = (): Record<string, JsonValue> =>
    facts.price && facts.currency
      ? { offers: { '@type': 'Offer', price: facts.price, priceCurrency: facts.currency, ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined), ...opt('url', facts.offerUrl) } }
      : {};
  const own: Record<Exclude<typeof type, 'WebPage' | 'Article' | 'BlogPosting'>, () => Record<string, JsonValue>> = {
    Product: offer,
    Course: () => ({ ...opt('courseCode', facts.courseCode), ...offer() }),
    Service: () => ({ serviceType: facts.serviceType!, ...opt('areaServed', facts.areaServed) }),
    Event: () => ({ startDate: facts.startDate!, ...opt('endDate', facts.endDate), location: { '@type': 'Place', ...opt('name', facts.venue), ...opt('address', facts.address) } }),
    Person: () => ({ ...opt('jobTitle', facts.jobTitle) }),
    LocalBusiness: () => ({ address: facts.address!, ...opt('telephone', facts.telephone) })
  };
  return {
    nodes: [
      {
        '@type': type,
        '@id': ids.page(type.toLowerCase()),
        name,
        // Its own words: the site's description, which its page falls back to, describes the site.
        ...opt('description', seoText(entry.seo?.description) || seoText(entry.excerpt) || undefined),
        ...opt('image', meta.imageUrl && meta.imageSource !== 'site' ? { '@type': 'ImageObject', url: meta.imageUrl } : undefined),
        mainEntityOfPage: { '@id': ids.webpage },
        ...own[type]()
      }
    ]
  };
};

/**
 * What a document shows of FAQ and contact sections (`structuredContent`): a page's content; an entry's page, its
 * collection's layout as it is shown for the entry; a page of a collection's index or category archive, the archive
 * layout it shows (the ready-made cards show neither); each with the shared header and footer it shows.
 */
function contentShown(state: ProjectState, subject: GraphContext['meta']['subject']) {
  // The shared header and footer show the same on every document: read once per generator run, not once a page.
  const shell = (part: ShellPart) => perRun(state, `structured-shell:${part}`, (s) => shellStructuredContent(s, part));
  if (subject.kind === 'page') {
    const page = Object.hasOwn(state.pages, subject.pageId) ? state.pages[subject.pageId] : undefined;
    return page ? structuredContent(state, page, (part) => showsPart(page, part), shell) : null;
  }
  const collection = state.collections[subject.collectionId];
  if (!collection) return null;
  if (subject.kind === 'entry') {
    const entry = collection.entries[subject.entryId];
    return entry ? structuredContent(state, entryPageTree(state, collection, entry, { body: true }), undefined, shell) : null;
  }
  return structuredContent(state, archiveLayout(state, subject.collectionId) ?? { rootIds: [], nodes: {} }, undefined, shell);
}

/**
 * A document's FAQ and contact sections, as it shows them (contentShown). Its questions make the page an FAQ page too,
 * with each question and its answer in the order shown. Each contact section is a part of the page (`#contact`,
 * `#contact-2`, …) about the contact point and places it shows.
 */
const pageContent: GraphContributor = ({ state, meta, ids }) => {
  const found = contentShown(state, meta.subject);
  if (!found) return null;
  const extend: NonNullable<GraphContribution['extend']> = [];
  if (found.faq.length)
    extend.push({
      id: ids.webpage,
      add: { '@type': 'FAQPage' },
      set: { mainEntity: found.faq.map((e) => ({ '@type': 'Question', name: e.question, acceptedAnswer: { '@type': 'Answer', text: e.answer } })) }
    });
  const nodes = found.businesses
    .filter((b) => b.email.length || b.telephone.length || b.address.length)
    .map((b, i) => {
      const point = b.email.length || b.telephone.length ? [{ '@type': 'ContactPoint', ...opt('email', oneOrMany(b.email)), ...opt('telephone', oneOrMany(b.telephone)) }] : [];
      const places = b.address.map((address) => ({ '@type': 'Place', address }));
      const about = [...point, ...places];
      return { '@type': 'WebPageElement', '@id': ids.page(i ? `contact-${i + 1}` : 'contact'), isPartOf: { '@id': ids.webpage }, about: about.length === 1 ? about[0] : about };
    });
  return { nodes, extend };
};

const opt = (key: string, value: JsonValue | undefined) => (value === undefined ? {} : { [key]: value });

/**
 * What the author says a page is (shared/page-structured-data.ts). An About or Contact page is that kind of web page.
 * The page of one of the publisher's own services, products, events or guides is about that entity, named by the
 * page's title and described by its own description: a Service the publisher provides, a Product with the publisher's
 * offer of it, an Event the publisher organizes at its venue, a HowTo with its steps in order. The entity names the
 * page as the one it is the main entity of, so the page's FAQ and the Home page's subject stay as they are. Nothing is
 * said until the facts it needs are there: a product without a price is no product to compare.
 */
const typedPage: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'page') return null;
  const page = state.pages[meta.subject.pageId];
  const seo = page?.seo && typeof page.seo === 'object' ? page.seo : undefined;
  const { type, facts, ready } = inspectPageStructuredData(seo?.structuredData);
  if (!ready || type === 'WebPage') return null;
  if (type === 'AboutPage' || type === 'ContactPage') return { extend: [{ id: ids.webpage, add: { '@type': type } }] };
  // The entity is named by the page's own title: a browser title may carry the site's name. One left blank by hand names nothing.
  const name = seoText(page.title);
  if (!name) return null;
  const entity = (fragment: string) => ({
    '@type': type,
    '@id': ids.page(fragment),
    name,
    ...opt('description', seoText(seo?.description) || undefined),
    mainEntityOfPage: { '@id': ids.webpage }
  });
  const publisher = { '@id': ids.publisher };
  if (type === 'Service') return { nodes: [{ ...entity('service'), serviceType: facts.serviceType!, ...opt('areaServed', facts.areaServed), provider: publisher }] };
  if (type === 'Product')
    return {
      nodes: [
        {
          ...entity('product'),
          offers: {
            '@type': 'Offer',
            price: facts.price!,
            priceCurrency: facts.currency!,
            ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined),
            ...opt('url', facts.offerUrl),
            seller: publisher
          }
        }
      ]
    };
  if (type === 'Event')
    return {
      nodes: [
        {
          ...entity('event'),
          startDate: facts.startDate!,
          ...opt('endDate', facts.endDate),
          location: { '@type': 'Place', ...opt('name', facts.venue), ...opt('address', facts.address) },
          organizer: publisher
        }
      ]
    };
  return { nodes: [{ ...entity('howto'), step: facts.steps!.map((text, i) => ({ '@type': 'HowToStep', position: i + 1, text })), publisher }] };
};

/** Whether a tree shows a component that searches from its page's address, in its own content or a design inside it. */
function treeSearches(state: ProjectState, tree: NodeTree | undefined, seen = new Set<string>()): boolean {
  for (const n of Object.values(tree?.nodes ?? {})) {
    if (n?.kind !== 'instance' || typeof n.definitionId !== 'string' || seen.has(n.definitionId)) continue;
    seen.add(n.definitionId);
    const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (searchesFromAddress(def) || (def?.tree && treeSearches(state, def.tree, seen))) return true;
  }
  return false;
}

/**
 * The page the website's search runs on when it is sent words in the address (`…/search/?q=pots`): the first page in
 * site order that shows a search reading them, in its content or the shared header or footer it shows, preferring one
 * search engines may list. None when no page on the website shows one.
 */
export function searchPageUrl(state: ProjectState, resolver: SeoResolver): string | null {
  let fallback: string | null = null;
  for (const doc of resolver.published()) {
    if (doc.subject.kind !== 'page' || !doc.url) continue;
    const page = state.pages[doc.subject.pageId];
    if (!treeSearches(state, page) && !partsShown(page).some((part) => treeSearches(state, state.site.shell[part]))) continue;
    if (doc.visibility.indexable) return doc.url;
    fallback ??= doc.url;
  }
  return fallback;
}

/** The search page each resolver's project has, worked out once for all the documents it resolves. */
const searchPages = new WeakMap<SeoResolver, string | null>();

/** The website says how to search it, on the page that runs the search. */
const siteSearch: GraphContributor = ({ state, resolver, ids }) => {
  if (!searchPages.has(resolver)) searchPages.set(resolver, searchPageUrl(state, resolver));
  const at = searchPages.get(resolver)!;
  if (!at) return null;
  return {
    extend: [
      {
        id: ids.website,
        set: { potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: `${at}?q={search_term_string}` }, 'query-input': 'required name=search_term_string' } }
      }
    ]
  };
};

/** A page of a collection's index or category archive is a collection page: a list of the entries it links to. */
const archivePage: GraphContributor = ({ meta, ids }) => (meta.subject.kind === 'archive' ? { extend: [{ id: ids.webpage, add: { '@type': 'CollectionPage' } }] } : null);

/** What the generated website says about its documents, beyond the graph's own entities. */
export const SITE_CONTRIBUTORS: readonly GraphContributor[] = [homeAbout, revised, entryEntity, pageContent, typedPage, archivePage, siteSearch];

/**
 * The resolver of each project state a generator run is working from, while one is (`inGenerationRun`): every page's
 * graph reads the same documents (its breadcrumb trail, the search page), so they are resolved once per run, not once
 * per page. A state never changes while it is generated from; between runs it may (edited in place), so nothing is
 * kept once the run ends.
 */
let runResolvers: WeakMap<ProjectState, SeoResolver> | null = null;
/** Other values every document of a run reads, by state and name, kept as the resolvers are (see perRun). */
let runValues: WeakMap<ProjectState, Map<string, unknown>> | null = null;

/** Runs `generate` as one generator run, sharing what every document's structured data reads. */
export function inGenerationRun<T>(generate: () => T): T {
  if (runResolvers) return generate();
  runResolvers = new WeakMap();
  runValues = new WeakMap();
  try {
    return generate();
  } finally {
    runResolvers = null;
    runValues = null;
  }
}

/** A value of `state` worked out once per generator run (and each time outside one), as every document reads it. */
export function perRun<T>(state: ProjectState, name: string, compute: (state: ProjectState) => T): T {
  if (!runValues) return compute(state);
  let values = runValues.get(state);
  if (!values) runValues.set(state, (values = new Map()));
  if (!values.has(name)) values.set(name, compute(state));
  return values.get(name) as T;
}

function resolverFor(state: ProjectState): SeoResolver {
  if (!runResolvers) return createSeoResolver(state);
  let resolver = runResolvers.get(state);
  if (!resolver) runResolvers.set(state, (resolver = createSeoResolver(state)));
  return resolver;
}

/** The connected graph a generated page or entry carries, or null when it carries none (seo-graph.ts says when). */
export function documentGraph(state: ProjectState, subject: SeoSubject): SeoGraph | null {
  return buildSeoGraph(state, resolverFor(state), subject, SITE_CONTRIBUTORS);
}

/**
 * The graph's script for a generated page or entry, or null when it carries none. In a cached run of the generator
 * it is worked out once per project state, and a page's file depends on this text alone, not on everything the graph
 * read (every page's title and address, for breadcrumbs and the search page), so an edit elsewhere rewrites only the
 * pages whose graph it changes.
 */
export function graphScript(state: ProjectState, subject: SeoSubject): string | null {
  const key = subject.kind === 'page' ? `seo-graph:page:${subject.pageId}` : `seo-graph:entry:${subject.collectionId}:${subject.entryId}`;
  // Without a public URL there is no graph (graphOf): only the site's address is read. With one, each document's graph
  // reads the whole site's listing for its trail, so it is worked out for every state.
  return derived(state, key, (s) =>
    publicUrl(s.site)
      ? derived(
          s,
          `${key}:script`,
          (t) => {
            const graph = documentGraph(t, subject);
            return graph ? `<script type="application/ld+json">${graphScriptText(graph)}</script>` : null;
          },
          { opaque: true }
        )
      : null
  );
}

/**
 * Each resolver's archive pages by collection and address, worked out once for every archive page's graph of a run:
 * a resolver lasts one generator run, and a state may be edited in place between runs.
 */
const archivesByRoute = new WeakMap<SeoResolver, Map<string, ArchivePage>>();
function archiveAt(state: ProjectState, resolver: SeoResolver, collectionId: string, route: string): ArchivePage | undefined {
  let byRoute = archivesByRoute.get(resolver);
  if (!byRoute) archivesByRoute.set(resolver, (byRoute = new Map(siteArchives(state).map((p) => [`${p.collectionId}\n${p.route}`, p]))));
  return byRoute.get(`${collectionId}\n${route}`);
}

/**
 * The graph's script for one page of a collection's index or category archive, or null when it carries none, worked
 * out once per project state in a cached run as a page's is. The archive page is looked up in the state the script is
 * made from, so a run never reuses another state's series.
 */
export function archiveGraphScript(state: ProjectState, collectionId: string, route: string): string | null {
  const key = `seo-graph:archive:${collectionId}:${route}`;
  // Without a public URL there is no graph, and the series need not be worked out at all. With one, the graph reads
  // the whole site's listing, so it is worked out for every state.
  return derived(state, key, (s) =>
    publicUrl(s.site)
      ? derived(
          s,
          `${key}:script`,
          (t) => {
            const resolver = resolverFor(t);
            const archive = archiveAt(t, resolver, collectionId, route);
            const graph = archive && !archiveNoindex(t, archive) ? buildArchiveGraph(t, resolver, archiveMetadata(t, archive), SITE_CONTRIBUTORS) : null;
            return graph ? `<script type="application/ld+json">${graphScriptText(graph)}</script>` : null;
          },
          { opaque: true }
        )
      : null
  );
}
