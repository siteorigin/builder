/**
 * The structured data a generated page or collection entry carries: one connected Schema.org graph (seo-graph.ts)
 * with what the website itself says about the document. The Home page is about the site's publisher; an entry's page
 * says when it was last revised, and is about a blog posting (or another editorial collection's article) with its
 * headline, dates, author, description and image, or the product, service, event, person, course, local business or
 * creative work its collection says its records are, with the facts its fields state;
 * a page's FAQ makes it an FAQ page with its questions in order, and each contact section it shows is a part of the
 * page with the contact details it gives (who they belong to is not said, since a page can show a venue's box office
 * as well as the publisher's own); a page the author says is an About or Contact page is one, and a page about one of
 * the publisher's own services, products or events names it with the facts it needs; and the website says
 * where it can be searched, once a page shows a search that reads the words it is sent in its address.
 *
 * Only what visitors are shown or the author set for the public is written: nothing from the project's private brief
 * or notes.
 */
import { hasConditionalDefaults, propRuleState, UNKNOWN } from '@shared/prop-rules';
import { formPlacing } from '@engine/form-destinations';
import type { ComponentDefinition, EntryDoc, InstanceNode, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { isBindingRef } from '@shared/types';
import type { EffectiveSeo, SeoSubject } from '@shared/seo';
import { isCalendarDate } from '@shared/dates';
import { partsShown, showsPart, type ShellPart } from '@shared/page-shell';
import { isHomeVersion, pageLanguage, sameLanguage, siteLanguage, translationGroup } from '@shared/languages';
import { pageShell } from '@engine/tree';
import { seoText } from '@shared/seo';
import { inspectEntryStructuredData, PUBLISHER_ROLES } from '@shared/entry-structured-data';
import {
  buildArchiveGraph,
  buildSeoGraph,
  graphScriptText,
  trail,
  type GraphContext,
  type GraphContribution,
  type GraphContributor,
  type GraphNode,
  isLibraryImage,
  type JsonValue,
  type SeoGraph,
  type TrailStep
} from './seo-graph';
import { derived } from './cache';
import { archiveMetadata, createSeoResolver, type SeoResolver } from './seo-metadata';
import { siteArchives } from './archive';
import { archiveNoindex, authorArchiveKey, authorArchiveRoutes, type ArchivePage } from '@shared/archives';
import { AUTHOR_ID_RE, entryCreditNames, projectAuthors } from '@shared/authors';
import { checkProfileUrl } from '@shared/site-identity';
import { routeUrl } from '@shared/routes';
import { publicUrl } from '@shared/public-url';
import {
  archiveLayout,
  codePartsHidden,
  codeReaches,
  entryArticle as entryPageTree,
  shellStructuredContent,
  structuredContent
} from './checks';
import { searchesFromAddress } from './search';
import { inspectPageStructuredData } from '@shared/page-structured-data';

/** One value, or several. */
const oneOrMany = (list: string[]): JsonValue | undefined => (list.length === 1 ? list[0] : list.length ? list : undefined);
/** A property only when it has a value. */
/** The Home page, in every language it is written in, is about whoever publishes the site. Other pages have subjects of their own. */
const homeAbout: GraphContributor = ({ state, meta, ids }) =>
  meta.subject.kind === 'page' && isHomeVersion(state, meta.subject.pageId)
    ? { extend: [{ id: ids.webpage, set: { about: { '@id': ids.publisher } } }] }
    : null;

/** An entry says when it was last revised, when its author says so. A publication date is not a revision. */
const revised: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'entry') return null;
  const { collectionId, entryId } = meta.subject;
  const updatedAt = state.collections[collectionId]?.entries[entryId]?.updatedAt;
  return isCalendarDate(updatedAt) ? { extend: [{ id: ids.webpage, set: { dateModified: updatedAt } }] } : null;
};

/**
 * An entry's page is about the entry it shows, the main thing on that page (shared/entry-structured-data.ts says what
 * it is). A blog's post is a BlogPosting and another editorial collection's entry an Article, published by the site's
 * publisher: its headline is the entry's own title (a browser title may carry the site's name); it was last modified
 * when its author says it was revised, else the day it was published; its image is the one it is shared with. Each
 * property is left out when the entry has nothing to say for it.
 *
 * A record is what its collection (or the entry itself) says it is, named by its title, with the facts its fields
 * state: a Product with its offer, a Service, an Event with its place, a Person with their role, a Course with its
 * offer (its price, or only where to enrol when it states none), a LocalBusiness with its address, a CreativeWork
 * (a portfolio work or case study) with no facts. Who sells, provides
 * or organizes it is said only when its collection says the entries are the publisher's own (`byPublisher`): then the
 * publisher is a product offer's seller, a service's or a course's provider and an event's organizer, as on a page
 * about one of its own (typedPage). Otherwise nothing says so: a collection may list other people's events or a
 * dealer's shops. Its image is the entry's own (its sharing image or
 * featured image) and its description its own (its search description or excerpt), never the site's. It is written only once the facts it needs are there; a web page is about
 * nothing more than itself.
 */
const entryEntity: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'entry') return null;
  const collection = state.collections[meta.subject.collectionId];
  const entry = collection?.entries[meta.subject.entryId];
  if (!entry) return null;
  const { type, facts, ready } = inspectEntryStructuredData(state, collection.settings, entry);
  if (type === 'WebPage' || !ready) return null;
  if (type === 'Article' || type === 'BlogPosting') {
    const modified = meta.modified ?? meta.published;
    const people = entryPeople(state, ids, collection.settings.id, entry);
    return {
      nodes: [
        ...people.nodes,
        {
          '@type': type,
          '@id': ids.page(type.toLowerCase()),
          mainEntityOfPage: { '@id': ids.webpage },
          ...opt('headline', seoText(entry.title) || seoText(meta.socialTitle) || undefined),
          ...opt('description', seoText(meta.description) || undefined),
          ...opt('datePublished', meta.published ?? undefined),
          ...opt('dateModified', modified ?? undefined),
          ...opt('author', people.credits.length ? people.credits : undefined),
          ...opt('image', meta.imageUrl ? { '@type': 'ImageObject', url: meta.imageUrl } : undefined),
          publisher: { '@id': ids.publisher }
        }
      ]
    };
  }
  const name = seoText(entry.title);
  if (!name) return null;
  const sd = collection.settings.structuredData;
  const role = sd && typeof sd === 'object' && sd.byPublisher === true ? PUBLISHER_ROLES[type] : undefined;
  const publisher = (as: typeof role) => (role === as ? { [as!]: { '@id': ids.publisher } } : {});
  const offer = (): Record<string, JsonValue> =>
    facts.price && facts.currency
      ? {
          offers: {
            '@type': 'Offer',
            price: facts.price,
            priceCurrency: facts.currency,
            ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined),
            ...opt('url', facts.offerUrl),
            ...publisher('seller')
          }
        }
      : {};
  const own: Record<Exclude<typeof type, 'WebPage' | 'Article' | 'BlogPosting'>, () => Record<string, JsonValue>> = {
    Product: offer,
    // A course with no price stated is still offered where it is enrolled in.
    Course: () => ({
      ...opt('courseCode', facts.courseCode),
      ...(facts.price && facts.currency ? offer() : facts.offerUrl ? { offers: { '@type': 'Offer', url: facts.offerUrl } } : {}),
      ...publisher('provider')
    }),
    Service: () => ({ serviceType: facts.serviceType!, ...opt('areaServed', facts.areaServed), ...publisher('provider') }),
    // Tickets are optional: a price with its currency, else only where to book or whether tickets are left.
    Event: () => ({
      startDate: facts.startDate!,
      ...opt('endDate', facts.endDate),
      location: { '@type': 'Place', ...opt('name', facts.venue), ...opt('address', facts.address) },
      ...publisher('organizer'),
      ...(facts.price && facts.currency
        ? offer()
        : facts.offerUrl || facts.availability
          ? {
              offers: {
                '@type': 'Offer',
                ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined),
                ...opt('url', facts.offerUrl)
              }
            }
          : {})
    }),
    Person: () => ({ ...opt('jobTitle', facts.jobTitle) }),
    LocalBusiness: () => ({ address: facts.address!, ...opt('telephone', facts.telephone) }),
    // A portfolio work or case study states no facts of its own.
    CreativeWork: () => ({})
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
    if (!page) return null;
    // A page shows the header and footer in its language (src/shared/shell-languages.ts), each worked out once per language.
    const language = pageLanguage(state.site, page).toLowerCase();
    return structuredContent(
      state,
      page,
      (part) => showsPart(page, part),
      (part) => perRun(state, `structured-shell:${part}:${language}`, (s) => shellStructuredContent(s, part, language))
    );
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
      set: {
        mainEntity: found.faq.map((e) => ({ '@type': 'Question', name: e.question, acceptedAnswer: { '@type': 'Answer', text: e.answer } }))
      }
    });
  const nodes = found.businesses
    .filter((b) => b.email.length || b.telephone.length || b.address.length)
    .map((b, i) => {
      const point =
        b.email.length || b.telephone.length
          ? [{ '@type': 'ContactPoint', ...opt('email', oneOrMany(b.email)), ...opt('telephone', oneOrMany(b.telephone)) }]
          : [];
      const places = b.address.map((address) => ({ '@type': 'Place', address }));
      const about = [...point, ...places];
      return {
        '@type': 'WebPageElement',
        '@id': ids.page(i ? `contact-${i + 1}` : 'contact'),
        isPartOf: { '@id': ids.webpage },
        about: about.length === 1 ? about[0] : about
      };
    });
  return { nodes, extend };
};

const opt = (key: string, value: JsonValue | undefined) => (value === undefined ? {} : { [key]: value });

/**
 * What the author says a page is (shared/page-structured-data.ts). An About or Contact page is that kind of web page.
 * The page of one of the publisher's own services, products or events is about that entity, named by the
 * page's title and described by its own description: a Service the publisher provides, a Product with the publisher's
 * offer of it, an Event the publisher organizes at its venue. The entity names the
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
  if (type === 'Service')
    return {
      nodes: [{ ...entity('service'), serviceType: facts.serviceType!, ...opt('areaServed', facts.areaServed), provider: publisher }]
    };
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
  return {
    nodes: [
      {
        ...entity('event'),
        startDate: facts.startDate!,
        ...opt('endDate', facts.endDate),
        location: { '@type': 'Place', ...opt('name', facts.venue), ...opt('address', facts.address) },
        organizer: publisher,
        // Tickets are optional: a price with its currency, else only where to book.
        ...(facts.price && facts.currency
          ? {
              offers: {
                '@type': 'Offer',
                price: facts.price,
                priceCurrency: facts.currency,
                ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined),
                ...opt('url', facts.offerUrl)
              }
            }
          : facts.offerUrl || facts.availability
            ? {
                offers: {
                  '@type': 'Offer',
                  ...opt('availability', facts.availability ? `https://schema.org/${facts.availability}` : undefined),
                  ...opt('url', facts.offerUrl)
                }
              }
            : {})
      }
    ]
  };
};

/**
 * Whether a tree places code that `picks` takes, anywhere in it: in its own content, a design inside it, or the code of
 * a design converted to code that places one (which `reaches` takes). A plain scan of what is stored, so it also finds
 * what only shows in a loop, for some visitor state or in an unused slot fallback.
 */
function placesCode(
  state: ProjectState,
  tree: NodeTree | undefined,
  picks: (def: ComponentDefinition, n: InstanceNode) => boolean,
  reaches: (def: ComponentDefinition) => boolean,
  reached = new Map<string, boolean>(),
  seen = new Set<string>()
): boolean {
  for (const n of Object.values(tree?.nodes ?? {})) {
    if (n?.kind !== 'instance' || typeof n.definitionId !== 'string') continue;
    const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (!def) continue;
    if (picks(def, n)) return true;
    if (seen.has(def.id)) continue;
    seen.add(def.id);
    if (def.kind === 'code' ? codeReaches(state, def, reaches, reached) : placesCode(state, def.tree, picks, reaches, reached, seen))
      return true;
  }
  return false;
}

/**
 * Whether a tree places a component that searches from its page's address (placesCode): in its content, a design
 * inside it, or the code of a design converted to code.
 */
function treeSearches(state: ProjectState, tree: NodeTree | undefined, reached = new Map<string, boolean>()): boolean {
  // A search the tree's own placement hides at every size runs for no visitor (#4177): nothing shows it again. One
  // inside a design may be shown again by the design's placement, so it still counts.
  const hidden = (def: ComponentDefinition, n: InstanceNode) => tree?.nodes[n.id] === n && codePartsHidden(def, n, ['root']);
  return placesCode(state, tree, (def, n) => searchesFromAddress(def) && !hidden(def, n), searchesFromAddress, reached);
}

/**
 * The pages the website's search runs on when it is sent words in the address (`…/search/?q=pots`), in site order: each
 * page that shows a search reading them, in its content or the shared header or footer it shows. None when no page on
 * the website shows one.
 */
function searchPages(state: ProjectState, resolver: SeoResolver): EffectiveSeo[] {
  // Nothing installed searches, or leads to code that does: no page can.
  const reached = new Map<string, boolean>();
  if (
    !Object.values(state.components).some(
      (d) => !!d && (searchesFromAddress(d) || (d.kind === 'code' && codeReaches(state, d, searchesFromAddress, reached)))
    )
  )
    return [];
  // The shared header and footer, each version read once for every page that shows it: in the page's language
  // (shared/shell-languages.ts).
  const shell = new Map<string, boolean>();
  const shellSearches = (page: PageDoc, part: ShellPart) => {
    const key = `${part}|${pageLanguage(state.site, page).toLowerCase()}`;
    return shell.get(key) ?? shell.set(key, treeSearches(state, pageShell(state, page, part), reached)).get(key)!;
  };
  const out: EffectiveSeo[] = [];
  for (const doc of resolver.published()) {
    if (doc.subject.kind !== 'page') continue;
    const page = state.pages[doc.subject.pageId];
    if (treeSearches(state, page, reached) || partsShown(page).some((part) => shellSearches(page, part))) out.push(doc);
  }
  return out;
}

/** The first of some search pages, preferring one search engines may list. */
const firstListed = (docs: readonly EffectiveSeo[]): EffectiveSeo | null => docs.find((d) => d.visibility.indexable) ?? docs[0] ?? null;

/**
 * The search page for visitors reading a language (#2211): the site's search page (the first in site order, preferring
 * one search engines may list) in that language, where it has a version there that searches too; else the first search
 * page in that language, chosen the same way; else the site's search page, in whatever language it is. Without a
 * language, the site's search page.
 */
function searchPageIn(state: ProjectState, pages: readonly EffectiveSeo[], language?: string): EffectiveSeo | null {
  const main = firstListed(pages);
  if (!main || language === undefined) return main;
  // Compared as the website's search compares the pages it finds: by the code as written, in any case.
  const inLanguage = pages.filter(
    (d) => d.subject.kind === 'page' && sameLanguage(pageLanguage(state.site, state.pages[d.subject.pageId]), language)
  );
  const group = main.subject.kind === 'page' ? translationGroup(state.pages[main.subject.pageId]) : undefined;
  const version = group && inLanguage.find((d) => d.subject.kind === 'page' && translationGroup(state.pages[d.subject.pageId]) === group);
  return version || firstListed(inLanguage) || main;
}

/** The website's search page for each language, read once for each resolver: every document of its graph asks for one. */
const searchPagesOf = new WeakMap<SeoResolver, { pages: EffectiveSeo[]; urls: Map<string, string | null> }>();

/**
 * The search page's public URL (searchPageIn), for the SearchAction of a document in `language`: none without a public
 * URL.
 */
export function searchPageUrl(state: ProjectState, resolver: SeoResolver, language?: string): string | null {
  let found = searchPagesOf.get(resolver);
  if (!found) searchPagesOf.set(resolver, (found = { pages: searchPages(state, resolver), urls: new Map() }));
  const key = language === undefined ? '' : `:${language.toLowerCase()}`;
  if (!found.urls.has(key)) found.urls.set(key, searchPageIn(state, found.pages, language)?.url ?? null);
  return found.urls.get(key)!;
}

/** Where the site's search pages are, by the language of the visitors they are for (searchPageRoutes). */
export interface SearchPageRoutes {
  /** The site's search page: the first in site order, preferring one search engines may list. Null while none. */
  route: string | null;
  /**
   * Each language the site's pages are in whose visitors search somewhere else, by lower-case code, as the site's
   * layout names a page's language: the search page in that language (searchPageIn).
   */
  languages: Record<string, string>;
}

/**
 * The website's search pages by language, whether or not the site has a public URL yet: where the shared header's
 * search link and the not-found page's search box send a visitor reading each language.
 */
export function searchPageRoutes(state: ProjectState): SearchPageRoutes {
  return derived(
    state,
    'search-page-routes',
    (t) => {
      const pages = searchPages(t, resolverFor(t));
      const route = firstListed(pages)?.route ?? null;
      const languages: Record<string, string> = {};
      if (route) {
        const codes = new Set(
          [
            siteLanguage(t.site),
            ...t.site.pageOrder.filter((id) => Object.hasOwn(t.pages, id)).map((id) => pageLanguage(t.site, t.pages[id]))
          ].map((c) => c.toLowerCase())
        );
        for (const code of [...codes].sort()) {
          const there = searchPageIn(t, pages, code)?.route;
          if (there && there !== route) languages[code] = there;
        }
      }
      return { route, languages };
    },
    { opaque: true }
  );
}

/**
 * The search page's address on the site ("/search/") for visitors reading `language` (the site's search page without
 * one), whether or not the site has a public URL yet. Null when no page on the website shows a search that reads the
 * words in its address.
 */
export function searchPageRoute(state: ProjectState, language?: string): string | null {
  const { route, languages } = searchPageRoutes(state);
  if (language === undefined) return route;
  const code = language.toLowerCase();
  return Object.hasOwn(languages, code) ? languages[code] : route;
}

/** The Svelte context a document hands its trail from Home to the sections that show it (see breadcrumbContext). */
export const BREADCRUMB_CONTEXT = 'siteorigin:breadcrumb';
/** Code that reads the trail: it names the context, however it quotes it. */
const READS_TRAIL = /['"`]siteorigin:breadcrumb['"`]/;

/** Whether a code component shows its document's trail from Home: its code reads BREADCRUMB_CONTEXT. */
export function readsBreadcrumb(def: ComponentDefinition | undefined): boolean {
  return !!def && def.kind === 'code' && typeof def.source === 'string' && READS_TRAIL.test(def.source);
}

/**
 * Whether a tree shows a breadcrumb: it places a component that reads its document's trail (placesCode), switched on
 * where it has a Show breadcrumb switch (theme's intro.page). A switch bound to anything (a design's property, state)
 * counts as on, and so does a reader placed by a design converted to code, whatever that code sets.
 */
export function treeShowsBreadcrumb(state: ProjectState, tree: NodeTree | undefined): boolean {
  const on = (def: ComponentDefinition, n: InstanceNode) => {
    if (!readsBreadcrumb(def)) return false;
    const schema = Object.hasOwn(def.properties ?? {}, BREADCRUMB_SWITCH) ? def.properties[BREADCRUMB_SWITCH] : undefined;
    if (!schema) return true;
    // Without its own value, the default it shows: one that follows a choice the site makes as it runs counts as on.
    const value = Object.hasOwn(n.props ?? {}, BREADCRUMB_SWITCH)
      ? n.props[BREADCRUMB_SWITCH]
      : hasConditionalDefaults(schema) && formPlacing(state).has(def.id)
        ? schema.default
        : propRuleState(def, { props: n.props, variants: n.variants }).defaultOf(BREADCRUMB_SWITCH);
    return value === true || value === UNKNOWN || isBindingRef(value);
  };
  return placesCode(state, tree, on, readsBreadcrumb);
}

/** The switch that shows a theme component's breadcrumb. */
const BREADCRUMB_SWITCH = 'showBreadcrumbs';

/**
 * The trail from Home a page or entry shows its visitors (seo-graph.ts trail, the same steps as its BreadcrumbList),
 * with or without a public URL, drafts included so the editor shows a draft's. Empty on Home, which has nowhere above
 * it to lead back to. Worked out once per project state in a cached run, as the graph is.
 */
export function documentTrail(state: ProjectState, subject: SeoSubject): TrailStep[] {
  const key = subject.kind === 'page' ? `trail:page:${subject.pageId}` : `trail:entry:${subject.collectionId}:${subject.entryId}`;
  return derived(
    state,
    key,
    (t) => {
      const resolver = resolverFor(t);
      const meta = resolver.resolve(subject);
      const steps = meta ? trail(t, resolver, meta) : [];
      return steps.length > 1 ? steps : [];
    },
    { opaque: true }
  );
}

/** The trail from Home one page of a collection's index or category archive shows, as documentTrail's. */
export function archiveTrail(state: ProjectState, collectionId: string, route: string): TrailStep[] {
  return derived(
    state,
    `trail:archive:${collectionId}:${route}`,
    (t) => {
      const resolver = resolverFor(t);
      const archive = archiveAt(t, resolver, collectionId, route);
      const steps = archive ? trail(t, resolver, archiveMetadata(t, archive)) : [];
      return steps.length > 1 ? steps : [];
    },
    { opaque: true }
  );
}

/** The website says how to search it, on the page that runs the search: in the language of the document it is on. */
const siteSearch: GraphContributor = ({ state, resolver, meta, ids }) => {
  const at = searchPageUrl(state, resolver, meta.language);
  if (!at) return null;
  return {
    extend: [
      {
        id: ids.website,
        set: {
          potentialAction: {
            '@type': 'SearchAction',
            target: { '@type': 'EntryPoint', urlTemplate: `${at}?q={search_term_string}` },
            'query-input': 'required name=search_term_string'
          }
        }
      }
    ]
  };
};

/**
 * A page of a collection's index or category archive is a collection page: a list of the entries it links to. An
 * author's archive (#4333) is the author's profile page too, about the author: the same Person, by the same ID, as every
 * entry crediting them says wrote it (#4338).
 */
const archivePage: GraphContributor = ({ state, meta, ids }) => {
  if (meta.subject.kind !== 'archive') return null;
  const { authorId, collectionId } = meta.subject;
  const person = authorId ? personNode(state, ids, collectionId, authorId) : null;
  if (!person) return { extend: [{ id: ids.webpage, add: { '@type': 'CollectionPage' } }] };
  // A profile page is about one person alone. One whose layout shows a FAQ is a FAQ page about its questions (see
  // pageContent), so it says it is about the author instead of claiming to be their profile.
  if (contentShown(state, meta.subject)?.faq.length)
    return { nodes: [person], extend: [{ id: ids.webpage, add: { '@type': 'CollectionPage' }, set: { about: { '@id': person['@id'] } } }] };
  return {
    nodes: [person],
    extend: [{ id: ids.webpage, add: { '@type': ['CollectionPage', 'ProfilePage'] }, set: { mainEntity: { '@id': person['@id'] } } }]
  };
};

/** An author's ID in the graph (#4338): of the whole site, from their directory ID, which never changes. */
const personId = (ids: GraphContext['ids'], authorId: string) => ids.site(`author-${authorId.slice(3)}`);

/**
 * An author of the site's directory as a Person (#4338): their name; their archive in the collection at `collectionId`
 * while they have one there, else their own website, as where to find them; their portrait as a full address; their
 * role as their job title; and their profiles elsewhere (their website among them when the archive is their address).
 * Null for an author the directory does not have, or with an ID no graph ID can be made from (a hand edit).
 */
function personNode(state: ProjectState, ids: GraphContext['ids'], collectionId: string, authorId: string): GraphNode | null {
  const authors = projectAuthors(state);
  const a = Object.hasOwn(authors, authorId) ? authors[authorId] : undefined;
  const name = typeof a?.name === 'string' ? seoText(a.name) : '';
  const base = publicUrl(state.site);
  if (!a || !name || !AUTHOR_ID_RE.test(authorId) || !base) return null;
  const routes = perRun(state, 'structured-author-archives', (s) => authorArchiveRoutes(siteArchives(s)));
  // Their archive in this collection, else the first they have in another (collections by ID), so the same Person has an
  // address on the site wherever it can.
  const key = authorArchiveKey(collectionId, authorId);
  const route = Object.hasOwn(routes, key) ? routes[key] : Object.entries(routes).find(([k]) => k.endsWith(`\n${authorId}`))?.[1];
  const archive = route ? base + routeUrl(route) : undefined;
  const checked = (u: unknown) => {
    const c = typeof u === 'string' ? checkProfileUrl(u) : undefined;
    return c?.ok && c.value ? c.value : undefined;
  };
  const website = checked(a.url);
  const url = archive ?? website;
  const sameAs: string[] = [];
  for (const u of [website, ...(Array.isArray(a.sameAs) ? a.sameAs.map(checked) : [])])
    if (u && u !== url && !sameAs.includes(u)) sameAs.push(u);
  const portrait = typeof a.avatar === 'string' && isLibraryImage(state)(a.avatar) ? state.assets.assets[a.avatar] : undefined;
  const role = typeof a.role === 'string' ? seoText(a.role) : '';
  return {
    '@type': 'Person',
    '@id': personId(ids, authorId),
    name,
    ...opt('url', url),
    ...opt('image', portrait ? { '@type': 'ImageObject', url: `${base}/${portrait.file.replace(/^static\//, '')}` } : undefined),
    ...opt('jobTitle', role || undefined),
    ...opt('sameAs', sameAs.length ? sameAs : undefined)
  };
}

/**
 * Who an entry credits, in its byline's order, as an article's `author` (#4338): each author of the directory by
 * reference to their Person (in `nodes`, see personNode), each name written out as a Person of that name alone.
 * Credits that read as no one are left out.
 */
function entryPeople(
  state: ProjectState,
  ids: GraphContext['ids'],
  collectionId: string,
  entry: EntryDoc
): { credits: JsonValue[]; nodes: GraphNode[] } {
  const credits: JsonValue[] = [];
  const nodes: GraphNode[] = [];
  for (const { name, authorId } of entryCreditNames(state, entry)) {
    const person = authorId ? personNode(state, ids, collectionId, authorId) : null;
    // An author credited twice (a hand edit) is one Person, named once.
    if (person && nodes.some((n) => n['@id'] === person['@id'])) continue;
    if (person) {
      nodes.push(person);
      credits.push({ '@id': person['@id'] });
    } else if (seoText(name)) credits.push({ '@type': 'Person', name: seoText(name) });
  }
  return { credits, nodes };
}

/** What the generated website says about its documents, beyond the graph's own entities. */
export const SITE_CONTRIBUTORS: readonly GraphContributor[] = [
  homeAbout,
  revised,
  entryEntity,
  pageContent,
  typedPage,
  archivePage,
  siteSearch
];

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
            const graph =
              archive && !archiveNoindex(t, archive)
                ? buildArchiveGraph(t, resolver, archiveMetadata(t, archive), SITE_CONTRIBUTORS)
                : null;
            return graph ? `<script type="application/ld+json">${graphScriptText(graph)}</script>` : null;
          },
          { opaque: true }
        )
      : null
  );
}
