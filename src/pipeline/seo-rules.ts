/**
 * The baseline SEO and agentic readiness rules (see seo-audit.ts), over what every project already holds: its public
 * URL, the Home page's search setting, each page's and entry's title and description, sharing images and the site
 * icon, links between pages and the words on them, the pictures and headings in collection entries' text, who
 * publishes the site (its identity, and the profiles that confirm it), and the facts of the pages typed for structured data.
 *
 * Titles and descriptions are judged on the documents search engines may list; links and entries' text on everything
 * the website publishes. Drafts are never judged: they are not on the website. A page the author says is a service,
 * product or event is judged on the facts its structured data needs.
 */
import type { EditorDestination } from '@shared/api';
import type { ArchiveSeo, EffectiveSeo, SeoFinding, SeoPillar } from '@shared/seo';
import { checkCanonicalUrl, seoText, siteNoindex } from '@shared/seo';
import { lengthStatus, rangeFor, serpLength } from '@shared/serp';
import type { Collection, EntryDoc, GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { slotChildren } from '@shared/types';
import { isImageBlock, isRichBlock } from '@shared/richtext';
import { archiveAuthorName, archiveNoindex, archivePages, archiveTerms, groupingName, isIndexArchive } from '@shared/archives';
import { archiveDatesOf } from '@shared/archive-sort';
import { entryFieldLabel } from '@shared/entry-fields';
import { isDraftEntry, isSyncedCollection, siteEntries } from '@shared/collections';
import { checkSiteUrl, placeholderHost, publicUrl } from '@shared/public-url';
import { contentModeOn } from '@shared/content-mode';
import { agentDiscovery } from '@shared/llms';
import {
  blocksAiReaders,
  crawlerAction,
  crawlerRules,
  isWholeSitePattern,
  KNOWN_CRAWLERS,
  presetAction,
  type CrawlerKind,
  type CrawlerRules
} from '@shared/crawler-policy';
import { pagesShowing, SHELL_PARTS } from '@shared/page-shell';
import { isHomeVersion, pageLanguage } from '@shared/languages';
import { pageShell } from '@engine/tree';
import { searchPageRoute } from '@generator/structured-data';
import { ownSiteAddress, redirectKey, websiteShowsText, type SiteLink } from '@generator/checks';
import { isLibraryImage } from '@generator/seo-graph';
import { archiveMetadata } from '@generator/seo-metadata';
import { sitePublisher } from '@shared/site-identity';
import { inspectPageStructuredData, typePhrase } from '@shared/page-structured-data';
import { inspectEntryStructuredData, typePhrase as entryTypePhrase, type EntryStructuredIssue } from '@shared/entry-structured-data';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { loopEntries } from '@generator/collection-loops';
import { listedDocuments } from '@generator/llms';
import { bodyImageProblems } from '@engine/collections';
import type { SeoAuditContext, SeoAuditRule } from './seo-audit';

/**
 * The browser title lengths, in Latin characters, that read well in search results: shorter says little about the
 * page; longer is usually cut short, unless its letters are narrow. A Chinese, Japanese or Korean character counts as two (serpLength), as it
 * takes the room of two.
 */
export const SEO_TITLE_RANGE = { min: 15, max: 60 } as const;
/** The description lengths, in Latin characters (a full-width one counting as two), search results show whole and that say enough to choose the page by. */
export const SEO_DESCRIPTION_RANGE = { min: 50, max: 160 } as const;

/**
 * Link words that say nothing of where the link goes, compared lowercased with the punctuation after them left off.
 * Only phrases no destination is named by: a link to a guide called "Go" says where it goes.
 */
export const GENERIC_LINK_TEXT: ReadonlySet<string> = new Set([
  'click here',
  'click',
  'here',
  'read more',
  'learn more',
  'more',
  'more info',
  'more information',
  'find out more',
  'see more',
  'this link',
  'this page'
]);

/** Link words as GENERIC_LINK_TEXT holds them: lowercased, spaces collapsed, and arrows and full stops around them left off. */
export function linkWords(label: string): string {
  return seoText(label)
    .toLowerCase()
    .replace(/^[\s→›»>]+|[\s.!…:→›»>]+$/gu, '');
}

type Owner = NonNullable<SeoFinding['owner']>;

const finding = (pillar: SeoPillar, f: Omit<SeoFinding, 'pillar'>): SeoFinding => ({ pillar, ...f });

/** What a stand-in host is, said after the address it is in: "is on the placeholder host example.com". */
const standIn = (h: { host: string; kind: 'placeholder' | 'local' }) =>
  h.kind === 'local'
    ? `is on ${h.host}, which each visitor’s own computer answers`
    : `is on ${h.host}, a placeholder address that is nobody’s website`;

/** The entry a document is, with its collection, when it is one. */
function entryOf(state: ProjectState, meta: EffectiveSeo): { collection: Collection; entry: EntryDoc } | undefined {
  if (meta.subject.kind !== 'entry') return undefined;
  const collection = state.collections[meta.subject.collectionId];
  return { collection, entry: collection.entries[meta.subject.entryId] };
}

/** A document as the author knows it: a page by its title, an entry by its title and its collection's name. */
function named(state: ProjectState, meta: EffectiveSeo): string {
  const e = entryOf(state, meta);
  if (!e) return `“${seoText(state.pages[(meta.subject as { pageId: string }).pageId].title) || meta.route}”`;
  return `“${seoText(e.entry.title) || meta.route}” (${seoText(e.collection.settings.name) || e.collection.settings.id})`;
}

const ownerOf = (meta: EffectiveSeo): Owner =>
  meta.subject.kind === 'page' ? { kind: 'page', id: meta.subject.pageId } : { kind: 'entry', id: meta.subject.entryId };

/**
 * Where a document's title or description is changed: a page's own Search & sharing field; an entry's own search
 * title or description when it has one (it is what search engines are shown), else its title or excerpt. The AI sets a
 * page's (update_page_seo) and an entry's (upsert_collection_entry), but not a synced entry's.
 */
function fieldFix(
  state: ProjectState,
  meta: EffectiveSeo,
  field: 'title' | 'description'
): { destination: EditorDestination; aiFixable: boolean } {
  if (meta.subject.kind === 'page') return { destination: { kind: 'pageSeo', pageId: meta.subject.pageId, field }, aiFixable: true };
  const at = entryOf(state, meta);
  const seo = at?.entry.seo;
  const own = seo && typeof seo === 'object' && seoText(field === 'title' ? seo.title : seo.description) !== '';
  return {
    destination: {
      kind: 'entry',
      collectionId: meta.subject.collectionId,
      entryId: meta.subject.entryId,
      field: field === 'title' ? (own ? 'seoTitle' : 'title') : own ? 'seoDescription' : 'excerpt'
    },
    aiFixable: !!at && !isSyncedCollection(at.collection.settings)
  };
}

/**
 * Where a first address comes from (#6835): a host gives one, saved as the website is published there (#2641). Not said
 * in Content mode, which keeps the site's settings as they are, so neither a publish nor the reader can set it.
 */
const NO_ADDRESS_YET =
  'No address yet? Leave it empty: when you publish with a supported host, such as Cloudflare, SiteOrigin Studio can use the address the host gives you, and you can use a domain you own later. If you export files or publish with Git, enter the address once you know where the website will be served.';

const baseUrl: SeoAuditRule = {
  id: 'base-url',
  check({ state }) {
    // A value of another kind (a number written by hand) is a URL that can't be used, not a missing one.
    const raw: unknown = state.site.baseUrl;
    const saved = typeof raw === 'string' ? raw.trim() : raw == null ? '' : JSON.stringify(raw);
    const check = checkSiteUrl(saved);
    const destination: EditorDestination = { kind: 'site', field: 'baseUrl' };
    const why =
      'Without it the website has no canonical links, sitemap, sharing image addresses or structured data, so search engines and link previews cannot tell which address is the site’s own.';
    if (!check.ok)
      return [
        finding('technical', {
          severity: 'warning',
          code: 'SEO_BASE_URL_INVALID',
          message: `The public site URL “${saved}” can’t be used. ${check.message}`,
          site: 'baseUrl',
          explanation: why,
          aiFixable: false,
          destination
        })
      ];
    if (!check.url)
      return [
        finding('technical', {
          severity: 'warning',
          code: 'SEO_BASE_URL_MISSING',
          message: 'No public site URL is set.',
          site: 'baseUrl',
          explanation: contentModeOn(state) ? why : `${why} ${NO_ADDRESS_YET}`,
          aiFixable: false,
          destination
        })
      ];
    // A folder alone (#2916) builds the site under it, with no address to link to.
    if (check.url.startsWith('/'))
      return [
        finding('technical', {
          severity: 'warning',
          code: 'SEO_BASE_URL_MISSING',
          message: `The public site URL names only the folder ${check.url}, with no address.`,
          site: 'baseUrl',
          explanation: why,
          aiFixable: false,
          destination
        })
      ];
    const stand = placeholderHost(check.url);
    if (stand)
      return [
        finding('technical', {
          severity: 'warning',
          code: 'SEO_BASE_URL_PLACEHOLDER',
          message: `The public site URL “${check.url}” ${standIn(stand)}.`,
          site: 'baseUrl',
          explanation:
            'Every canonical link, sitemap line, sharing image address and piece of structured data names the public URL, so search engines and link previews would be sent somewhere that is not the website. Enter the address the website is published at.',
          aiFixable: false,
          destination
        })
      ];
    return [];
  }
};

/**
 * The whole site asks search engines not to list it (Site visibility), as a staging site does until it goes live.
 * Every other check still judges the site as it would be listed, so it is ready the day the switch goes off.
 */
const siteHidden: SeoAuditRule = {
  id: 'site-noindex',
  check({ state }) {
    if (!siteNoindex(state.site)) return [];
    return [
      finding('technical', {
        severity: 'warning',
        code: 'SEO_SITE_NOINDEX',
        message: 'The whole site asks search engines not to list it.',
        site: 'noindex',
        explanation:
          'Site visibility hides every page from search engines and leaves out the sitemap and the files for AI agents, as for a staging site or an intranet. Turn it off when the site should be found.',
        aiFixable: false,
        destination: { kind: 'site', field: 'noindex' }
      })
    ];
  }
};

const homeNoindex: SeoAuditRule = {
  id: 'home-noindex',
  check({ state, resolver }) {
    const home = resolver.resolve({ kind: 'page', pageId: state.site.homePageId });
    if (!home?.visibility.website || !home.noindex) return [];
    return [
      finding('technical', {
        severity: 'warning',
        code: 'SEO_HOME_NOINDEX',
        message: 'The Home page asks search engines not to list it.',
        owner: { kind: 'page', id: state.site.homePageId },
        site: 'noindex',
        explanation:
          'The Home page is where search engines and AI answer engines start reading a site; hidden, the site is unlikely to be found by its name.',
        aiFixable: true,
        destination: { kind: 'pageSeo', pageId: state.site.homePageId, field: 'noindex' }
      })
    ];
  }
};

/**
 * What two documents share when they have the same title or description: the same words in one language (documents in
 * different languages may share a name), told apart regardless of case and spacing. Empty for a document with none.
 */
export function seoDuplicateKey(d: Pick<EffectiveSeo, 'language' | 'title' | 'description'>, field: 'title' | 'description'): string {
  const value = seoText(d[field]);
  return value ? `${d.language.toLowerCase()}\n${value.toLowerCase()}` : '';
}

/** A document as the description rule weighs it (descriptionRepeats). */
export interface DescriptionCandidate {
  /** Tells documents apart: none repeats itself. */
  id: string;
  /** What its description shares with others' (seoDuplicateKey); empty when it has none. */
  key: string;
  /** It shows the site's description, having none of its own. */
  borrowed: boolean;
  /** It is Home, or Home in another language, showing the site's description: the words Home is described by. */
  home: boolean;
}

/** A page, an entry or a collection's index as the description rule weighs it. */
export function descriptionCandidate(
  state: ProjectState,
  id: string,
  d: Pick<EffectiveSeo, 'language' | 'title' | 'description' | 'descriptionSource'> & { subject: (EffectiveSeo | ArchiveSeo)['subject'] }
): DescriptionCandidate {
  const borrowed = d.descriptionSource === 'site';
  return {
    id,
    key: seoDuplicateKey(d, 'description'),
    borrowed,
    home: borrowed && d.subject.kind === 'page' && isHomeVersion(state, d.subject.pageId)
  };
}

/**
 * Which of the listed documents a document's description repeats (#4212), for the audit and the SEO view to judge
 * alike. The site's description is the one Home is described by: Home showing it repeats nothing. Any other document
 * showing it has no words of its own, and repeats every listed document with the same words, Home included: it is the
 * one to fix. Words written for a document repeat the words written for another, and what Home shows, but never a
 * document left to the site's description: that one is at fault, not the words it happens to match. Asked of a
 * document search engines can't list (a draft), it says what that document would repeat once listed.
 */
export function descriptionRepeats(listed: readonly DescriptionCandidate[]): (d: DescriptionCandidate) => DescriptionCandidate[] {
  const all = new Map<string, DescriptionCandidate[]>();
  const standing = new Map<string, DescriptionCandidate[]>();
  const add = (groups: Map<string, DescriptionCandidate[]>, d: DescriptionCandidate) => {
    const group = groups.get(d.key);
    if (group) group.push(d);
    else groups.set(d.key, [d]);
  };
  for (const d of listed) {
    if (!d.key) continue;
    add(all, d);
    if (!d.borrowed || d.home) add(standing, d);
  }
  return (d) => (!d.key || d.home ? [] : ((d.borrowed ? all : standing).get(d.key) ?? []).filter((p) => p.id !== d.id));
}

/**
 * The first page of every archive the website publishes and search engines may list (a collection's index, a term's, an
 * author's), judged on its title beside the pages and entries (titleRepeats). Its later pages say the same, numbered.
 * `indexes`: the collections' indexes alone, judged on their descriptions too, since no other archive shows the site's.
 */
export function listedArchives(state: ProjectState, indexes = false): ArchiveSeo[] {
  return archivePages(publishedState(state))
    .filter((p) => p.page === 1 && (!indexes || isIndexArchive(p)))
    .map((p) => archiveMetadata(state, p))
    .filter((m) => m.visibility.website && m.visibility.indexable);
}

/**
 * Which of the listed documents have a document's title (#5949), for the audit and the SEO view to judge alike: every
 * page, entry and archive sharing one repeats the others. Asked of a document search engines can't list (a draft), it
 * says what that document would repeat once listed.
 */
export function titleRepeats<T extends EffectiveSeo | ArchiveSeo>(listed: readonly T[]): (d: EffectiveSeo | ArchiveSeo) => T[] {
  const groups = new Map<string, Array<{ id: string; d: T }>>();
  for (const d of listed) {
    const key = seoDuplicateKey(d, 'title');
    if (!key) continue;
    const one = { id: seoDocumentId(d.subject), d };
    const group = groups.get(key);
    if (group) group.push(one);
    else groups.set(key, [one]);
  }
  return (d) => {
    const id = seoDocumentId(d.subject);
    return (groups.get(seoDuplicateKey(d, 'title')) ?? []).filter((p) => p.id !== id).map((p) => p.d);
  };
}

/** How the audit tells pages, entries and archives apart, as the SEO view does (seoSubjectKey); it lists no author's archive. */
export const seoDocumentId = (subject: (EffectiveSeo | ArchiveSeo)['subject']): string =>
  subject.kind === 'page'
    ? `page:${subject.pageId}`
    : subject.kind === 'entry'
      ? `entry:${subject.collectionId}:${subject.entryId}`
      : `archive:${subject.collectionId}${subject.term ? `:${subject.term.taxonomy}:${subject.term.id}` : subject.authorId ? `@${subject.authorId}` : ''}`;

/**
 * What an archive is of, and what kind it is, as findings name it: “Posts” (index), “Print” (category in Work), “Ana
 * Ruiz” (author in Posts).
 */
export function archiveNaming(
  state: ProjectState,
  { collectionId, term, authorId }: ArchiveSeo['subject']
): { name: string; kind: string } {
  const collection = state.collections[collectionId];
  const of = seoText(collection?.settings.name) || collectionId;
  if (authorId) return { name: archiveAuthorName(state, authorId), kind: `author in ${of}` };
  if (!term) return { name: of, kind: 'index' };
  const name = collection && archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id)?.label;
  const grouping =
    term.taxonomy === 'categories' ? 'category' : term.taxonomy === 'tags' ? 'tag' : seoText(groupingName(collection, term.taxonomy));
  return { name: name ?? term.id, kind: `${grouping} in ${of}` };
}

function namedArchive(state: ProjectState, subject: ArchiveSeo['subject']): string {
  const { name, kind } = archiveNaming(state, subject);
  return `“${name}” (${kind})`;
}

/** "1 other page", "2 other pages": how many documents show the words a finding quotes, whether written or borrowed. */
const otherPages = (n: number) => (n === 1 ? '1 other page' : `${n} other pages`);

/** Quoted words that end a sentence: one full stop, never a second after the closing quote. */
const quotedEnd = (value: string) => `“${value}”${/[.!?…]$/.test(value) ? '' : '.'}`;

const REPEATED_DESCRIPTION =
  'Search engines tell pages apart by their descriptions; pages that share one compete with each other, and the wrong one may be shown.';
const INHERITED_DESCRIPTION =
  'Search engines tell pages apart by their descriptions. A page with none of its own shows the site’s, so it competes with every other page showing the same words, and the wrong one may be shown. Write one of its own.';
/** Where an index's description is written, said after why it matters: it has no field to lead to from here. */
const INDEX_DESCRIPTION_AT = ' An index’s description is written in the SEO view: choose the index in its list.';
/**
 * Where an archive's title is written, likewise, by its address: two archives can have one name. An author's has none of
 * its own to write: two in one collection share it when the authors share a name, or when the site's wording leaves the
 * author out.
 */
function archiveTitleAt(state: ProjectState, { subject, route }: ArchiveSeo, peers: ReadonlyArray<EffectiveSeo | ArchiveSeo>): string {
  if (!subject.authorId)
    return ` An archive’s search title is written in the SEO view: choose the archive at ${route} in its list. Its name and address stay as they are.`;
  const name = seoText(archiveAuthorName(state, subject.authorId)).toLowerCase();
  const others = peers.flatMap(({ subject: p }) =>
    p.kind === 'archive' && p.authorId && p.collectionId === subject.collectionId ? [archiveAuthorName(state, p.authorId)] : []
  );
  if (others.some((o) => seoText(o).toLowerCase() !== name))
    return ' The site’s own wording for an author’s title leaves the author out, so every author of this collection has one title: put {author} back in Author title, in the site’s visitor text.';
  return others.length
    ? ' An author’s archive is titled by its collection and its author, and two authors of this collection have one name: change the name of one of them.'
    : ' An author’s archive is titled by its collection and its author: change the other page’s search title, or the name of the author or the collection.';
}

/** Missing, repeated and too short or too long titles or descriptions, on the documents search engines may list. */
function textRule(id: string, field: 'title' | 'description'): SeoAuditRule {
  const what = field === 'title' ? 'browser title' : 'description';
  const CODE = field === 'title' ? 'SEO_TITLE' : 'SEO_DESCRIPTION';
  const range = field === 'title' ? SEO_TITLE_RANGE : SEO_DESCRIPTION_RANGE;
  return {
    id,
    check({ state, documents }) {
      const out: SeoFinding[] = [];
      const listed = documents.filter((d) => d.visibility.indexable);
      // Titles: every document sharing one repeats the others, the archives among them.
      const archives = field === 'title' ? listedArchives(state) : [];
      const sameTitle = titleRepeats<EffectiveSeo | ArchiveSeo>(field === 'title' ? [...listed, ...archives] : []);
      // Descriptions: as descriptionRepeats judges them, the collections' indexes among them.
      const indexes = field === 'description' ? listedArchives(state, true) : [];
      const weighed = (field === 'description' ? [...listed, ...indexes] : []).map((d) => ({
        d,
        c: descriptionCandidate(state, seoDocumentId(d.subject), d)
      }));
      const candidateOf = new Map<EffectiveSeo | ArchiveSeo, DescriptionCandidate>(weighed.map(({ d, c }) => [d, c]));
      const byId = new Map(weighed.map(({ d, c }) => [c.id, d]));
      const repeats = descriptionRepeats(weighed.map(({ c }) => c));
      const nameOf = (d: EffectiveSeo | ArchiveSeo) =>
        d.subject.kind === 'archive' ? namedArchive(state, d.subject) : named(state, d as EffectiveSeo);
      /** What a document's or an archive's title repeats, said as a finding still to be placed. */
      const titled = (d: EffectiveSeo | ArchiveSeo, peers: ReadonlyArray<EffectiveSeo | ArchiveSeo>, value: string, at = '') => {
        // Two that read alike (the same term in two groupings of one name) are told apart by their addresses.
        const [name, other] = [nameOf(d), nameOf(peers[0])];
        const of = (x: EffectiveSeo | ArchiveSeo, said: string) => (name === other ? `${said} at ${x.route}` : said);
        return {
          severity: 'warning' as const,
          code: 'SEO_TITLE_DUPLICATE',
          message: `${of(d, name)} has the same browser title as ${of(peers[0], other)}${peers.length > 1 ? ` and ${peers.length - 1} more` : ''}: ${quotedEnd(value)}`,
          explanation: `Search engines tell pages apart by their browser titles; pages that share one compete with each other, and the wrong one may be shown.${at}`
        };
      };
      /** What a document's or an index's description repeats, said as a finding still to be placed; null when nothing. */
      const repeated = (d: EffectiveSeo | ArchiveSeo, value: string, index: boolean) => {
        const c = candidateOf.get(d)!;
        const peers = repeats(c);
        if (!peers.length) return null;
        const at = index ? INDEX_DESCRIPTION_AT : '';
        return c.borrowed
          ? {
              severity: 'warning' as const,
              code: 'SEO_DESCRIPTION_INHERITED',
              message: `${nameOf(d)} has no description of its own, so it shows the site’s, the same words as ${otherPages(peers.length)}: ${quotedEnd(value)}`,
              explanation: INHERITED_DESCRIPTION + at
            }
          : {
              severity: 'warning' as const,
              code: 'SEO_DESCRIPTION_DUPLICATE',
              message: `${nameOf(d)} has the same description as ${nameOf(byId.get(peers[0].id)!)}${peers.length > 1 ? ` and ${peers.length - 1} more` : ''}: ${quotedEnd(value)}`,
              explanation: REPEATED_DESCRIPTION + at
            };
      };
      for (const d of listed) {
        const value = seoText(d[field]);
        const where = { owner: ownerOf(d), site: field, ...fieldFix(state, d, field) };
        if (!value) {
          out.push(
            finding('content', {
              severity: 'warning',
              code: `${CODE}_MISSING`,
              message: `${named(state, d)} has no ${what}.`,
              explanation:
                field === 'title'
                  ? 'The browser title is the link search results show; without one the page is listed by its address.'
                  : 'Search results and AI answers describe a page by its description; without one they pick words from the page themselves.',
              ...where
            })
          );
          continue;
        }
        if (field === 'description') {
          const f = repeated(d, value, false);
          if (f) out.push(finding('content', { ...f, ...where }));
        } else {
          const peers = sameTitle(d);
          // Shared with an archive, an entry is given a search title of its own: its title is the name its page shows.
          const { destination } = where;
          const at =
            destination.kind === 'entry' && peers.some((p) => p.subject.kind === 'archive')
              ? { ...where, destination: { ...destination, field: 'seoTitle' as const } }
              : where;
          if (peers.length) out.push(finding('content', { ...titled(d, peers, value), ...at }));
        }
        const length = serpLength(value);
        const status = lengthStatus(range, length);
        if (status !== 'good') {
          const reads = rangeFor(range, length);
          out.push(
            finding('content', {
              severity: 'info',
              code: `${CODE}_LENGTH`,
              message: `${named(state, d)} has a ${what} of ${length.chars} characters; ${reads.min} to ${reads.max} reads best.`,
              explanation:
                status === 'long'
                  ? `Search results may cut a ${what} this long short. The search preview in the SEO view estimates whether it fits.`
                  : `A ${what} this short says little about the page in search results.`,
              ...where
            })
          );
        }
      }
      // An archive is judged on whether its title repeats another's, as a page is; its length is the SEO view's to say.
      for (const archive of archives) {
        const peers = sameTitle(archive);
        if (!peers.length) continue;
        const { collectionId, term, authorId } = archive.subject;
        out.push(
          finding('content', {
            ...titled(archive, peers, seoText(archive.title), archiveTitleAt(state, archive, peers)),
            owner: { kind: 'collection', id: collectionId },
            // Each archive of the collection is a place of its own.
            site: `title|${seoDocumentId(archive.subject)}`,
            ...(term ? { term } : {}),
            // The AI writes an archive's search title (update_archive_seo), except a synced collection's.
            aiFixable: !authorId && !isSyncedCollection(state.collections[collectionId]?.settings)
          })
        );
      }
      // A collection's index is judged on whether its description repeats another's too.
      for (const index of indexes) {
        const value = seoText(index.description);
        const { collectionId } = index.subject;
        const f = value ? repeated(index, value, true) : null;
        if (f)
          out.push(
            finding('content', {
              ...f,
              owner: { kind: 'collection', id: collectionId },
              site: 'description',
              // The AI writes an index's description (update_archive_seo), except a synced collection's.
              aiFixable: !isSyncedCollection(state.collections[collectionId]?.settings)
            })
          );
      }
      return out;
    }
  };
}

const socialImage: SeoAuditRule = {
  id: 'social-image',
  check({ state, documents }) {
    const out: SeoFinding[] = [];
    const explanation =
      'Links shared in messages and social posts show the sharing image; without one they show only words, and are passed over.';
    // Each collection's index and term archive is shared too, always with the site's image, and counts as one page,
    // its first, as the SEO overview lists it: the rest of its series is shared the same way.
    const archives = archivePages(publishedState(state))
      .filter((p) => p.page === 1)
      .map((p) => archiveMetadata(state, p));
    const shared = [...documents, ...archives];
    // Each document whose own choice has gone from the library is fixed on its own; the rest wait on the site's image.
    const waiting = shared.filter((d) => !d.image && d.imageSource !== 'own');
    for (const d of documents) {
      if (d.image || d.imageSource !== 'own') continue;
      out.push(
        finding('social', {
          severity: 'warning',
          code: 'SEO_SOCIAL_IMAGE_MISSING',
          message: `${named(state, d)}: its sharing image is no longer in the library, so it is shared without one.`,
          owner: ownerOf(d),
          site: 'socialImage',
          explanation,
          aiFixable: false,
          ...(d.subject.kind === 'page' ? { destination: { kind: 'pageSeo', pageId: d.subject.pageId, field: 'socialImage' } } : {})
        })
      );
    }
    // The site's own choice, gone from the library, is said as such: choosing it again is the fix.
    const gone = !!state.site.socialImage && waiting.some((d) => d.imageSource === 'site');
    if (waiting.length)
      out.push(
        finding('social', {
          severity: 'warning',
          code: 'SEO_SOCIAL_IMAGE_MISSING',
          message: gone
            ? `The site’s sharing image is no longer in the library, so ${waiting.length === shared.length ? 'the site is' : `${waiting.length} of its ${shared.length} pages are`} shared without one.`
            : `${waiting.length === shared.length ? 'The site has' : `${waiting.length} of the site’s ${shared.length} pages have`} no sharing image.`,
          site: 'socialImage',
          explanation: `${explanation} The site’s sharing image is used for every page without one of its own.`,
          aiFixable: false,
          destination: { kind: 'site', field: 'socialImage' }
        })
      );
    return out;
  }
};

const favicon: SeoAuditRule = {
  id: 'favicon',
  check({ state }) {
    const id: unknown = state.site.favicon;
    const icon = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    if (icon?.kind === 'image') return [];
    return [
      finding('social', {
        severity: 'info',
        code: 'SEO_FAVICON_MISSING',
        message: 'The site has no icon of its own: browser tabs and search results show a letter in its place.',
        site: 'favicon',
        explanation:
          'Search results and browser tabs show the site’s icon beside its name; one of its own makes the site recognizable at a glance.',
        aiFixable: false,
        destination: { kind: 'site', field: 'favicon' }
      })
    ];
  }
};

/**
 * The links that bring a visitor to a page from somewhere else on the website, each with the page it leads to. A link
 * on the page itself, or in a header or footer only the page itself shows, leads nowhere new.
 */
export function incomingLinks({
  state,
  documents,
  links
}: Pick<SeoAuditContext, 'state' | 'documents' | 'links'>): Array<SiteLink & { pageId: string }> {
  // Anything published besides pages shows both shared parts: an entry's page or a collection's index.
  const others = documents.some((d) => d.subject.kind === 'entry') || archivePages(state).length > 0;
  const published = new Set(documents.flatMap((d) => (d.subject.kind === 'page' ? [d.subject.pageId] : [])));
  const showing = Object.fromEntries(
    SHELL_PARTS.map((part) => [
      part,
      pagesShowing(state, part)
        .filter((p) => published.has(p.id))
        .map((p) => p.id)
    ])
  );
  return links().filter((l): l is SiteLink & { pageId: string } => {
    if (!l.pageId) return false;
    if (l.owner.kind === 'page' && l.owner.id === l.pageId) return false;
    return l.owner.kind !== 'shell' || others || showing[l.owner.id].some((id) => id !== l.pageId);
  });
}

/**
 * The pages the shared header's search icon leads to from another page of the website: the header draws that link
 * itself when its placement has `showSearch` on, so it is not among the links of `incomingLinks`. A page whose own
 * header leads to itself leads nowhere new.
 */
function searchLinked({ state, documents }: Pick<SeoAuditContext, 'state' | 'documents'>): Set<string> {
  const out = new Set<string>();
  const published = new Set(documents.flatMap((d) => (d.subject.kind === 'page' ? [d.subject.pageId] : [])));
  const shows = (tree: NodeTree) =>
    Object.values(tree.nodes).some((n) => {
      if (n?.kind !== 'instance' || n.props?.showSearch !== true) return false;
      const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      return def?.componentId === 'shell.header' || def?.provenance?.componentId === 'shell.header';
    });
  // Worked out once for each language: every page that shows the header asks.
  const targets = new Map<string, string | undefined>();
  const target = (language: string) => {
    const key = language.toLowerCase();
    if (!targets.has(key)) {
      const route = searchPageRoute(state, language);
      targets.set(key, route === null ? undefined : Object.values(state.pages).find((p) => p.route === route && published.has(p.id))?.id);
    }
    return targets.get(key);
  };
  for (const page of pagesShowing(state, 'header')) {
    if (!published.has(page.id) || !shows(pageShell(state, page, 'header'))) continue;
    const id = target(pageLanguage(state.site, page));
    if (id && id !== page.id) out.add(id);
  }
  return out;
}

/** Pages search engines may list that no link on the rest of the website leads to. */
const unlinkedPages: SeoAuditRule = {
  id: 'unlinked-pages',
  check(context) {
    const { state, documents } = context;
    const pages = documents.filter(
      (d) => d.subject.kind === 'page' && d.visibility.indexable && d.subject.pageId !== state.site.homePageId
    );
    if (!pages.length) return [];
    const reached = new Set([...incomingLinks(context).map((l) => l.pageId), ...searchLinked(context)]);
    return pages
      .filter((d) => !reached.has((d.subject as { pageId: string }).pageId))
      .map((d) =>
        finding('content', {
          severity: 'warning',
          code: 'SEO_PAGE_UNLINKED',
          message: `No link on the rest of the site leads to ${named(state, d)}.`,
          owner: ownerOf(d),
          site: 'incoming-links',
          explanation:
            'Search engines and visitors find pages by following links; a page nothing links to may never be found. Link to it from a menu or a related page.',
          aiFixable: false
        })
      );
  }
};

/** Where a link is changed: the element that holds it, or the text of the entry it is in. */
function linkFix(state: ProjectState, l: SiteLink): { owner: Owner; nodeId?: string; site: string; destination?: EditorDestination } {
  if (l.owner.kind === 'entry') {
    const at = Object.values(state.collections).find((c) => Object.hasOwn(c.entries, l.owner.id));
    return {
      owner: l.owner,
      site: `link|${l.key}`,
      ...(at ? { destination: { kind: 'entry', collectionId: at.settings.id, entryId: l.owner.id, field: 'body' } } : {})
    };
  }
  const owner = l.owner as OwnerRef;
  // A layout's link is told apart by the entry whose page shows it, when its words differ from entry to entry.
  const entryId = l.owner.kind === 'template' ? l.entryId : undefined;
  return {
    owner,
    nodeId: l.nodeId,
    site: `link|${l.nodeId}|${l.key}${entryId ? `|${entryId}` : ''}`,
    destination: { kind: 'element', owner, nodeId: l.nodeId, ...(entryId ? { entryId } : {}) }
  };
}

const genericLinkText: SeoAuditRule = {
  id: 'generic-link-text',
  check({ state, links }) {
    const out: SeoFinding[] = [];
    for (const l of links()) {
      if (l.unnamed || !GENERIC_LINK_TEXT.has(linkWords(l.label))) continue;
      out.push(
        finding('content', {
          severity: 'info',
          code: 'SEO_LINK_TEXT_GENERIC',
          message: `A link says only “${seoText(l.label)}”${l.owner.kind === 'shell' ? ` in the shared ${l.owner.id}` : ''}.`,
          explanation:
            'Search engines, screen readers and AI agents read a link’s words to learn where it goes; words that name the destination say so where “read more” cannot.',
          // A page's, the shared header's or footer's, or an entry's link is the AI's to reword (not a synced entry's); a collection's layouts are opened to be changed.
          aiFixable:
            l.owner.kind === 'page' ||
            l.owner.kind === 'shell' ||
            (l.owner.kind === 'entry' &&
              Object.values(state.collections).some((c) => Object.hasOwn(c.entries, l.owner.id) && !isSyncedCollection(c.settings))),
          ...linkFix(state, l)
        })
      );
    }
    return out;
  }
};

/** Query keys a WordPress site read a post, page, category or tag by (`/?p=88`), when they have a value: a static site answers none of them. */
const WORDPRESS_QUERIES = ['p', 'page_id', 'cat', 'tag'];
/** Endings of an old site's page addresses (`/contact.html`, `/index.php`): a page of this website is never at one. */
const PAGE_FILE = /\.(html?|php|aspx?|jsp)$/i;

/** Where a link is, as the author knows the place: a page or an entry by its title, the header or footer, or a layout. */
function linkPlace(state: ProjectState, l: SiteLink): string {
  if (l.owner.kind === 'shell') return `the shared ${l.owner.id}`;
  if (l.owner.kind === 'page') return `“${seoText(state.pages[l.owner.id]?.title) || state.pages[l.owner.id]?.route}”`;
  if (l.owner.kind === 'template') return `the ${seoText(state.collections[l.owner.id]?.settings.name) || l.owner.id} layout`;
  if (l.owner.kind === 'archive') return `the ${seoText(state.collections[l.owner.id]?.settings.name) || l.owner.id} index layout`;
  const at = Object.values(state.collections).find((c) => Object.hasOwn(c.entries, l.owner.id));
  return `“${seoText(at?.entries[l.owner.id]?.title) || l.owner.id}”`;
}

/**
 * Links typed as a full web address on the site's own public URL (one kept from an imported site that this website
 * replaces, say), or the same address over plain http, that lead to an address the website has nothing at: no page,
 * collection entry, collection index or archive page, and no old address kept working that leads somewhere. Once the
 * website is published there, each leads to Page not found. So does an address WordPress read by its query (`/?p=88`)
 * or an old page file (`/contact.html`). A draft's address is left to the export, which already stops at links to a
 * draft. Any other file's address (a PDF, the sitemap) is not judged, since the site's own files are not all in the
 * project. One finding per address, naming where it is linked from, the address linked from the most places first.
 */
const brokenOwnLinks: SeoAuditRule = {
  id: 'broken-own-links',
  check({ state, links }) {
    const own = links().flatMap((l) => {
      if (l.link.type !== 'url') return [];
      const at =
        ownSiteAddress(state, l.link.target) ??
        (/^http:/i.test(l.link.target) ? ownSiteAddress(state, l.link.target.replace(/^http:/i, 'https:')) : null);
      return at ? [{ l, at }] : [];
    });
    if (!own.length) return [];
    const answered = new Set<string>(['/']);
    for (const p of Object.values(state.pages)) if (typeof p.route === 'string') answered.add(p.route.toLowerCase());
    for (const e of siteEntries(state)) answered.add(e.route.toLowerCase());
    for (const p of archivePages(publishedState(state))) answered.add(p.route.toLowerCase());
    // An old address answers only while it leads somewhere (a draft included, which the export already stops at).
    for (const r of liveRedirects(state)) answered.add(redirectKey(r.from));
    const broken = new Map<string, SiteLink[]>();
    for (const { l, at } of own) {
      const last = at.route.slice(0, -1).split('/').pop() ?? '';
      const byQuery = WORDPRESS_QUERIES.some((k) => !!at.url.searchParams.get(k)?.trim());
      if (!byQuery && last.includes('.') && !PAGE_FILE.test(last)) continue;
      if (!byQuery && answered.has(at.route.toLowerCase())) continue;
      const list = broken.get(l.link.target) ?? [];
      list.push(l);
      broken.set(l.link.target, list);
    }
    // The address linked from the most places first, as the import's review lists them. A place is a page, an entry,
    // the header or footer, or a layout: two posts of the same title are two.
    const grouped = [...broken].map(([url, list]) => {
      const owners = [...new Map(list.map((l) => [`${l.owner.kind}:${l.owner.id}`, l])).values()];
      return { url, list, count: owners.length, first: linkPlace(state, owners[0]) };
    });
    grouped.sort((a, b) => b.count - a.count || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
    return grouped.map(({ url, list, count, first }) => {
      const from = count === 1 ? first : `${first} and ${count - 1} other ${count === 2 ? 'place' : 'places'}`;
      return finding('content', {
        severity: 'warning',
        code: 'SEO_LINK_OWN_MISSING',
        message: `${from.charAt(0).toUpperCase()}${from.slice(1)} ${count === 1 ? 'links' : 'link'} to ${url}, where the website has no page.`,
        explanation:
          'The link is on the site’s own web address, so once the website is published there, visitors who follow it don’t reach what it named: they find Page not found, or for an address an old site read by its query (/?p=88), the page at its path. Point it at a page or post of the site, or keep the address working with a redirect in Site settings.',
        aiFixable: false,
        ...linkFix(state, list[0]),
        site: `own-link|${url}`
      });
    });
  }
};

/** The published entries whose text the website shows, as it shows it, each with its collection and a name for messages. */
function shownEntries(state: ProjectState, documents: readonly EffectiveSeo[]) {
  const live = publishedState(state);
  return documents.flatMap((d) => {
    const e = entryOf(state, d);
    // Damaged text (a block that is not one) is Project health's to report.
    return e &&
      Array.isArray(e.entry.body) &&
      e.entry.body.every(isRichBlock) &&
      websiteShowsText(live, live.collections[e.collection.settings.id] ?? e.collection, e.entry)
      ? [{ ...e, what: `${e.collection.settings.name}: “${e.entry.title}”` }]
      : [];
  });
}

const entryImages: SeoAuditRule = {
  id: 'entry-image-alt',
  check({ state, documents }) {
    const out: SeoFinding[] = [];
    for (const { collection, entry, what } of shownEntries(state, documents))
      for (const d of bodyImageProblems(state, entry.body, what, { kind: 'entry', id: entry.id })) {
        if (d.code !== 'ALT_MISSING') continue;
        const picture = Number(d.site?.split('|')[2]);
        out.push(
          finding('agentic', {
            ...d,
            explanation:
              'Search engines, screen readers and AI agents know a picture only by its alt text. Mark it decorative if it adds nothing to the text.',
            aiFixable: false,
            destination: {
              kind: 'entry',
              collectionId: collection.settings.id,
              entryId: entry.id,
              field: 'body',
              ...(picture ? { picture } : {})
            }
          })
        );
      }
    return out;
  }
};

const HEADING_LEVEL: Record<string, number> = { h2: 2, h3: 3, h4: 4 };

/**
 * Headings in an entry's text that skip a level below the one before them (a Heading 4 straight after a Heading 2).
 * The first is not judged: what comes before it is the entry's layout, which may give it a heading of its own.
 */
const entryHeadings: SeoAuditRule = {
  id: 'entry-headings',
  check({ state, documents }) {
    const out: SeoFinding[] = [];
    for (const { collection, entry, what } of shownEntries(state, documents)) {
      let level = 0;
      entry.body.forEach((b, i) => {
        if (isImageBlock(b) || !Object.hasOwn(HEADING_LEVEL, b.type)) return;
        const next = HEADING_LEVEL[b.type];
        if (level && next > level + 1) {
          const words =
            'spans' in b && Array.isArray(b.spans)
              ? seoText(b.spans.map((sp) => (typeof sp?.text === 'string' ? sp.text : '')).join(''))
              : '';
          out.push(
            finding('agentic', {
              severity: 'warning',
              code: 'SEO_ENTRY_HEADING_SKIP',
              message: `${what}: the heading${words ? ` “${words}”` : ''} is a Heading ${next} after a Heading ${level}, skipping a level.`,
              owner: { kind: 'entry', id: entry.id },
              site: `body|heading|${i}`,
              explanation:
                'Search engines, screen readers and AI agents read headings as the outline of the text; a skipped level makes that outline look like something is missing.',
              aiFixable: !isSyncedCollection(collection.settings),
              destination: { kind: 'entry', collectionId: collection.settings.id, entryId: entry.id, field: 'body' }
            })
          );
        }
        level = next;
      });
    }
    return out;
  }
};

/**
 * What the website offers AI agents beside its pages (shared/llms.ts): its llms.txt index, which the author may have
 * turned off (never reported: that is the author's choice), and the pages and posts that index lists, which may be none.
 */
const agenticDiscovery: SeoAuditRule = {
  id: 'agentic-discovery',
  check({ state, documents }) {
    // An index the author turned off is their choice, and is never reported.
    if (!agentDiscovery(state.site).llmsTxt) return [];
    // So is hiding the whole site from search engines (Site visibility), which leaves llms.txt out on purpose.
    if (siteNoindex(state.site)) return [];
    // A collection's index the website publishes is listed too (generator/llms.ts).
    if (documents.some((d) => d.visibility.llms) || listedDocuments(state).length) return [];
    return [
      finding('agentic', {
        severity: 'warning',
        code: 'SEO_LLMS_TXT_EMPTY',
        message:
          'llms.txt lists no pages or posts: every one is a draft, hidden from search engines, a copy of another address, or under a path Crawlers closes.',
        site: 'llmsTxt',
        explanation:
          'llms.txt lists only what search engines may list and crawlers may fetch, so AI agents are told of nothing on the site. Let search engines list the pages you want found, and open their paths to crawlers.',
        aiFixable: false
      })
    ];
  }
};

/**
 * Whether robots.txt keeps a crawler out of the whole site when its preset would let it in: Custom keeps it out by
 * name or with its whole group, or closes every path ("/") to every crawler it lets in. A crawler the preset itself keeps out (Traditional
 * search engines only keeps out AI search) is the author's choice, and is never reported.
 */
function unexpectedlyBlocked(rules: CrawlerRules, token: string): 'named' | 'group' | 'path' | null {
  const { action, from } = crawlerAction(rules, token);
  if (action === 'disallow') return presetAction(rules.base, token) === 'allow' ? (from === 'group' ? 'group' : 'named') : null;
  return rules.paths.some(isWholeSitePattern) ? 'path' : null;
}

/**
 * Search engines, and AI search engines, robots.txt keeps out of the whole site without its preset saying so. AI search
 * kept out by name along with every AI assistant is the author opting out of AI tools, as Traditional search engines
 * only does, and is not reported.
 */
const crawlerPolicy: SeoAuditRule = {
  id: 'crawler-policy',
  check({ state }) {
    const rules = crawlerRules(state.site);
    const found: SeoFinding[] = [];
    const report = (kind: CrawlerKind, pillar: SeoPillar, code: string, who: string, explanation: string) => {
      const blocked = KNOWN_CRAWLERS.filter((c) => c.kind === kind)
        .map((c) => ({ token: c.token, why: unexpectedlyBlocked(rules, c.token) }))
        .filter((c) => c.why);
      if (!blocked.length) return;
      const why = blocked.some((c) => c.why === 'path')
        ? 'a path closes every page to all crawlers'
        : !blocked.some((c) => c.why === 'group')
          ? 'Custom keeps them out by name'
          : blocked.some((c) => c.why === 'named')
            ? 'Custom keeps them out by name and with their whole group'
            : 'Custom keeps their whole group out';
      found.push(
        finding(pillar, {
          severity: 'warning',
          code,
          message: `robots.txt keeps ${who} out of the whole website (${blocked.map((c) => c.token).join(', ')}): ${why}.`,
          site: 'crawlerPolicy',
          explanation,
          aiFixable: true,
          destination: { kind: 'site', field: 'crawlerPolicy' }
        })
      );
    };
    report(
      'search',
      'technical',
      'SEO_SEARCH_CRAWLERS_BLOCKED',
      'search engines',
      'A search engine kept out of every page can’t crawl the website: its results show the pages without their titles and descriptions, if at all. Let it in, or close only the paths you mean to.'
    );
    if (!blocksAiReaders(rules))
      report(
        'ai-search',
        'agentic',
        'SEO_AI_SEARCH_CRAWLERS_BLOCKED',
        'AI search engines',
        'AI answer engines kept out of every page can’t read or cite the website when people ask about what it covers. Let them in, or choose “Traditional search engines only” if keeping them out is the intent.'
      );
    return found;
  }
};

/**
 * Whether the site says who publishes it: its kind (organization, local business or person) and a name, and the
 * addresses of profiles elsewhere that confirm who that is. AI answer engines and search engines match an entity across
 * the web by those links, so without them the site's own claims stand alone. Neither can be filled in for the author:
 * only they know who they are and which profiles are theirs. A missing publisher is a warning; no profiles is a note,
 * since many publishers (a sole trader, a club, an intranet) keep none and have nothing to fix.
 */
const entityReadiness: SeoAuditRule = {
  id: 'entity-readiness',
  check({ state }) {
    const who = sitePublisher(state.site, isLibraryImage(state));
    if (!who.chosen || !seoText(who.name))
      return [
        finding('entity', {
          severity: 'warning',
          code: 'SEO_ENTITY_IDENTITY_MISSING',
          message: who.chosen
            ? 'The site’s publisher has no name.'
            : 'No publisher is named yet: choose an organization, a local business or a person.',
          site: 'identity',
          explanation:
            'Search engines and AI answer engines describe a site by the entity behind it. Saying who that is, by name, lets them connect the site to the business or person people ask about.',
          aiFixable: false,
          destination: { kind: 'site', field: 'identity' }
        })
      ];
    if (who.sameAs.length) return [];
    return [
      finding('entity', {
        severity: 'info',
        code: 'SEO_ENTITY_SAME_AS_MISSING',
        message: `The site names ${who.kind === 'Person' ? 'its author' : 'its publisher'} but links to no profile that confirms who that is.`,
        site: 'sameAs',
        explanation:
          'Profiles elsewhere (Wikidata, LinkedIn, GitHub, X, YouTube) let search engines and AI answer engines confirm the publisher is the one they know, rather than another with the same name.',
        aiFixable: false,
        destination: { kind: 'site', field: 'sameAs' }
      })
    ];
  }
};

/**
 * What the audit says of one document's typed structured data (shared/page-structured-data.ts), or null: a page the
 * author says is a service, a product or an event whose structured data can't say so yet (a fact it needs is
 * missing, two contradict each other, or the page has no title to name it by), or one saved by hand that can't be used. Only the author knows the facts, so the
 * AI is not offered to fill them in. Judged on the pages whose structured data the website writes, or will once it has
 * a public URL. The editor's structured data preview says the same.
 */
export function pageStructuredDataFinding(state: ProjectState, d: EffectiveSeo): SeoFinding | null {
  if (d.subject.kind !== 'page' || !d.visibility.indexable) return null;
  const page = state.pages[d.subject.pageId];
  const seo = page.seo && typeof page.seo === 'object' ? page.seo : undefined;
  const found = inspectPageStructuredData(seo?.structuredData);
  // A service, product or event is named by the page's own title (generator/structured-data.ts): with a blank
  // one the entity is left out, however complete its facts are.
  const unnamed =
    found.ready && found.type !== 'WebPage' && found.type !== 'AboutPage' && found.type !== 'ContactPage' && !seoText(page.title);
  if (!found.issues.length && !unnamed) return null;
  const ready = found.ready && !unnamed;
  return finding('entity', {
    severity: 'warning',
    code: ready ? 'SEO_PAGE_STRUCTURED_DATA_UNUSABLE' : 'SEO_PAGE_STRUCTURED_DATA_INCOMPLETE',
    message: unnamed
      ? `${named(state, d)} is marked as ${typePhrase(found.type)}, but its structured data can’t name it until the page has a title: ${['Add the page’s title.', ...found.issues.map((i) => i.message)].join(' ')}`
      : ready
        ? `${named(state, d)} has structured data that can’t all be used: ${found.issues.map((i) => i.message).join(' ')}`
        : found.type === 'WebPage'
          ? `${named(state, d)} has a page type that can’t be used: ${found.issues.map((i) => i.message).join(' ')}`
          : `${named(state, d)} is marked as ${typePhrase(found.type)}, but its structured data can’t name it until its facts are complete: ${found.issues.map((i) => i.message).join(' ')}`,
    owner: ownerOf(d),
    site: 'structuredData',
    explanation: ready
      ? 'Search engines and AI answer engines compare services, products and events by the facts their pages state. A fact that can’t be used is left out on its own; the rest is written as before.'
      : 'Search engines and AI answer engines compare services, products and events by the facts their pages state. Until the facts it needs (a price, a start date) are there, the page’s structured data leaves the entity out; the rest of it is written as before.',
    aiFixable: false,
    destination: { kind: 'pageSeo', pageId: d.subject.pageId, field: unnamed ? 'pageTitle' : 'structuredData' }
  });
}

const pageStructuredData: SeoAuditRule = {
  id: 'page-structured-data',
  check({ state, documents }) {
    return documents.flatMap((d) => pageStructuredDataFinding(state, d) ?? []);
  }
};

/**
 * What the audit says of one entry's structured data (shared/entry-structured-data.ts), or null: an entry its
 * collection (or the entry itself) says is a product, an event, a local business or another entity whose structured
 * data can't say so yet, because a fact it needs is read from no field, left empty, or contradicts another, or one of
 * its values can't be used. `only` keeps the issues that are the collection's or the entry's own. Only the author knows
 * the facts, so the AI is not offered to fill them in.
 */
export function entryStructuredDataFinding(
  state: ProjectState,
  d: EffectiveSeo,
  only?: (i: EntryStructuredIssue) => boolean,
  count = 1
): SeoFinding | null {
  if (d.subject.kind !== 'entry' || !d.visibility.indexable) return null;
  const e = entryOf(state, d);
  if (!e?.entry || !e.collection?.settings) return null;
  const found = inspectEntryStructuredData(state, e.collection.settings, e.entry);
  const issues = found.issues.filter((i) => !only || only(i));
  if (!issues.length) return null;
  // Whether these issues keep the entity out; and whether anything does (another of its issues, said apart).
  const ready = !issues.some((i) => i.blocking);
  const what = entryTypePhrase(found.type);
  const collectionName = seoText(e.collection.settings.name) || e.collection.settings.id;
  const several = count > 1;
  const whose = several ? `${count} entries of ${collectionName}, ${named(state, d)} among them,` : named(state, d);
  // Only the collection's settings put right what every entry of it lacks: the field a fact is read from, the currency.
  const shared = issues.every((i) => i.collection);
  return finding('entity', {
    severity: 'warning',
    code: ready ? 'SEO_ENTRY_STRUCTURED_DATA_UNUSABLE' : 'SEO_ENTRY_STRUCTURED_DATA_INCOMPLETE',
    message: ready
      ? `${whose} ${several ? 'have' : 'has'} structured data that can’t all be used: ${issues.map((i) => i.message).join(' ')}`
      : `${whose} ${several ? 'are' : 'is'} marked as ${what}, but ${several ? 'their' : 'its'} structured data can’t name ${several ? 'them' : 'it'} until the facts are complete: ${issues.map((i) => i.message).join(' ')}`,
    owner: ownerOf(d),
    // Apart from the entry's own issues, which the same entry may have too.
    site: shared ? `structuredData|${e.collection.settings.id}` : 'structuredType',
    explanation: `Search engines and AI answer engines compare products, events, courses and places by the facts their pages state. ${
      found.ready
        ? 'A fact that can’t be used is left out on its own; the rest is written as before.'
        : 'Until the facts it needs (a price and its currency, a start date, an address) are there, the page’s structured data leaves the entity out; the rest of it is written as before.'
    }${shared ? ` The type, the field each fact is read from and the currency are chosen in the ${collectionName} collection’s settings.` : ''}`,
    aiFixable: false,
    ...(shared
      ? {}
      : {
          destination: {
            kind: 'entry' as const,
            collectionId: e.collection.settings.id,
            entryId: e.entry.id,
            field: issues.some((i) => i.fact === 'title') ? ('title' as const) : ('structuredType' as const)
          }
        })
  });
}

/**
 * Entries whose structured data can't name what they are. A fact read from no field (or a currency left unchosen) is
 * the collection's to put right: it is said once for every entry of the type it keeps out, on the first of them, not
 * once an entry. A value an entry leaves empty or can't use is said of that entry.
 */
const entryStructuredData: SeoAuditRule = {
  id: 'entry-structured-data',
  check({ state, documents }) {
    const out: SeoFinding[] = [];
    const shared = new Map<string, EffectiveSeo[]>();
    for (const d of documents) {
      const own = entryStructuredDataFinding(state, d, (i) => !i.collection);
      if (own) out.push(own);
      const e = entryOf(state, d);
      if (!e?.entry || !e.collection?.settings || !d.visibility.indexable) continue;
      const found = inspectEntryStructuredData(state, e.collection.settings, e.entry);
      const gaps = found.issues.filter((i) => i.collection);
      if (!gaps.length) continue;
      const key = `${e.collection.settings.id}\n${found.type}\n${gaps.map((i) => i.message).join('\n')}`;
      shared.set(key, [...(shared.get(key) ?? []), d]);
    }
    for (const docs of shared.values()) {
      const f = entryStructuredDataFinding(state, docs[0], (i) => i.collection, docs.length);
      if (f) out.push(f);
    }
    return out;
  }
};

/**
 * Links the website shows to a stand-in address: a reserved example or test domain (`example.com`, `shop.test`) left
 * from a template or a draft, or this computer (`localhost`, `127.0.0.1`), which only ever worked on the author's own.
 * Visitors who follow one reach nothing, or whatever their own computer answers. Email and telephone links are not
 * web addresses, and are never judged.
 */
const placeholderLinks: SeoAuditRule = {
  id: 'placeholder-links',
  check({ state, links }) {
    const out: SeoFinding[] = [];
    for (const l of links()) {
      if (l.link.type !== 'url' || !/^https?:\/\//i.test(l.link.target)) continue;
      const stand = placeholderHost(l.link.target);
      if (!stand) continue;
      const place = linkPlace(state, l);
      out.push(
        finding('content', {
          severity: 'warning',
          code: 'SEO_LINK_PLACEHOLDER',
          message: `${place.charAt(0).toUpperCase()}${place.slice(1)} links to ${l.link.target}, which ${standIn(stand)}.`,
          explanation:
            stand.kind === 'local'
              ? 'An address on this computer works only while it is the one opening it: visitors who follow the link reach nothing, and search engines count it as broken. Point it at the published address.'
              : 'Example and test addresses are reserved so that they never lead to a real website: visitors who follow the link reach nothing, and search engines count it as broken. Point it at the real address.',
          aiFixable: false,
          ...linkFix(state, l)
        })
      );
    }
    return out;
  }
};

/**
 * The publisher's own web address and its profiles elsewhere, when one is a stand-in (see placeholderLinks): the
 * structured data of every page names them, so search engines and AI answer engines would match the site to nothing.
 * Judged as the website writes them (sitePublisher), so a value it leaves out is not reported twice.
 */
const publisherAddresses: SeoAuditRule = {
  id: 'publisher-addresses',
  check({ state }) {
    const who = sitePublisher(state.site, isLibraryImage(state));
    const out: SeoFinding[] = [];
    const explanation =
      'The pages’ structured data names these addresses as the publisher’s, so search engines and AI answer engines would try to confirm who publishes the site at an address that is nobody’s. Enter the real address, or clear it.';
    const own = who.url ? placeholderHost(who.url) : null;
    if (who.url && own)
      out.push(
        finding('entity', {
          severity: 'warning',
          code: 'SEO_PUBLISHER_URL_PLACEHOLDER',
          message: `The publisher’s web address ${who.url} ${standIn(own)}.`,
          site: 'identity.url',
          explanation,
          aiFixable: false,
          destination: { kind: 'site', field: 'publisherUrl' }
        })
      );
    for (const profile of who.sameAs) {
      const stand = placeholderHost(profile);
      if (stand)
        out.push(
          finding('entity', {
            severity: 'warning',
            code: 'SEO_PUBLISHER_PROFILE_PLACEHOLDER',
            message: `The publisher’s profile ${profile} ${standIn(stand)}.`,
            site: `sameAs|${profile}`,
            explanation,
            aiFixable: false,
            destination: { kind: 'site', field: 'sameAs' }
          })
        );
    }
    return out;
  }
};

/**
 * A local business that says neither where it is nor how to reach it: its structured data needs an address or the
 * areas it serves (a plumber working from home gives no street address), and a telephone number or opening hours, for
 * search engines and maps to show it to people nearby. Only the author knows them.
 */
const localBusinessDetails: SeoAuditRule = {
  id: 'local-business-details',
  check({ state }) {
    const who = sitePublisher(state.site, isLibraryImage(state));
    if (!who.chosen || who.kind !== 'LocalBusiness') return [];
    // The parts of a postal address place it when they say more than its region or country (#4107).
    const parts = who.postalAddress;
    const placed = !!(parts?.streetAddress || parts?.addressLocality || parts?.postalCode);
    const address = !!seoText(who.address) || placed || who.areaServed.length > 0;
    const contact = !!seoText(who.telephone) || who.openingHours.length > 0;
    if (address && contact) return [];
    const missing =
      !address && !contact
        ? 'no address or service area, and no telephone number or opening hours'
        : !address
          ? 'no address or service area'
          : 'no telephone number or opening hours';
    return [
      finding('entity', {
        severity: 'warning',
        code: 'SEO_LOCAL_BUSINESS_DETAILS_MISSING',
        message: `The site is published by a local business with ${missing}.`,
        site: 'identity.local',
        explanation:
          'The site’s structured data tells search engines and maps where a local business is, by its address or, for one that works at its customers’ homes, the areas it serves, and how to reach it, by its telephone number or opening hours. Without them it names a business no one can find. Some rich results, such as Google’s business details, still need a street address.',
        aiFixable: false,
        destination: { kind: 'site', field: 'identity' }
      })
    ];
  }
};

/** A document's canonical URL as the author saved it, before the website drops one that can't be used. */
function savedCanonical(state: ProjectState, d: EffectiveSeo): unknown {
  const seo: unknown = d.subject.kind === 'page' ? state.pages[d.subject.pageId]?.seo : entryOf(state, d)?.entry.seo;
  return seo && typeof seo === 'object' ? (seo as { canonical?: unknown }).canonical : undefined;
}

/**
 * Canonical URLs a page or an entry search engines may list was given that send search engines wrong: one the website
 * can't use (and so leaves out for the document's own address), one over plain http while the website is on https, or
 * one on the site's own public URL where the website has no page, has only a draft, or has a page that asks search
 * engines not to list it. Another website's address is the author's to name, and is never judged; so is a file of the
 * site's own (a PDF), since its files are not all in the project.
 */
const canonicalOverrides: SeoAuditRule = {
  id: 'canonical-overrides',
  check({ state, documents }) {
    const out: SeoFinding[] = [];
    const base = publicUrl(state.site) ?? null;
    let answer: ((route: string) => 'listed' | 'noindex' | 'draft' | 'missing') | undefined;
    const lookup = () => {
      // What the website has at each address: its documents (as listed or not), its archive pages, and the old
      // addresses it keeps working, which answer as what they lead to.
      const live = publishedState(state);
      const at = new Map<string, boolean>();
      for (const d of documents) at.set(d.route.toLowerCase(), d.noindex);
      for (const p of archivePages(live)) if (!at.has(p.route.toLowerCase())) at.set(p.route.toLowerCase(), archiveNoindex(live, p));
      const kept = new Map(liveRedirects(live).map((r) => [redirectKey(r.from), r.to.toLowerCase()]));
      const drafts = new Set<string>();
      for (const p of Object.values(state.pages))
        if (typeof p.route === 'string' && p.draft === true && p.id !== state.site.homePageId) drafts.add(p.route.toLowerCase());
      for (const e of siteEntries(state)) if (isDraftEntry(e.entry)) drafts.add(e.route.toLowerCase());
      return (route: string) => {
        const key = route.toLowerCase();
        const to = at.has(key) ? key : (kept.get(key) ?? key);
        if (at.has(to)) return at.get(to) ? 'noindex' : 'listed';
        return drafts.has(key) || drafts.has(to) ? 'draft' : 'missing';
      };
    };
    for (const d of documents) {
      if (!d.visibility.indexable) continue;
      const saved = savedCanonical(state, d);
      if (saved === undefined || saved === null || (typeof saved === 'string' && !saved.trim())) continue;
      const where = {
        owner: ownerOf(d),
        site: 'canonical',
        aiFixable: false,
        destination: (d.subject.kind === 'page'
          ? { kind: 'pageSeo', pageId: d.subject.pageId, field: 'canonical' }
          : { kind: 'entry', collectionId: d.subject.collectionId, entryId: d.subject.entryId, field: 'canonical' }) as EditorDestination
      };
      const check = typeof saved === 'string' ? checkCanonicalUrl(saved) : null;
      if (!check?.ok || !check.url) {
        out.push(
          finding('technical', {
            severity: 'warning',
            code: 'SEO_CANONICAL_INVALID',
            message: `${named(state, d)} has a canonical URL that can’t be used${check && !check.ok ? `: ${check.message}` : '.'}`,
            explanation:
              'The website leaves a canonical URL it can’t use out, and names the page’s own address instead, so search engines are not told the original the author meant. Correct it, or clear it.',
            ...where
          })
        );
        continue;
      }
      const url = check.url;
      if (base?.startsWith('https:') && /^http:/i.test(url)) {
        out.push(
          finding('technical', {
            severity: 'warning',
            code: 'SEO_CANONICAL_INSECURE',
            message: `${named(state, d)} names ${url} as its canonical URL, over plain http while the website is on https.`,
            explanation:
              'Search engines prefer the secure address, and a canonical URL over http asks them to list the insecure one instead, or to ignore the canonical URL as a mistake. Write it with https://.',
            ...where
          })
        );
        continue;
      }
      const at = ownSiteAddress(state, url);
      if (!at) continue;
      // A file's address (a PDF) is not judged; a folder's, whatever its name ("/release-1.2/"), is.
      const last = at.url.pathname.endsWith('/') ? '' : (at.url.pathname.split('/').pop() ?? '');
      if (last.includes('.') && !PAGE_FILE.test(last)) continue;
      answer ??= lookup();
      const found = answer(at.route);
      if (found === 'listed') continue;
      const what =
        found === 'noindex'
          ? 'a page that asks search engines not to list it'
          : found === 'draft'
            ? 'a draft, which is not on the website'
            : 'an address where the website has no page';
      out.push(
        finding('technical', {
          severity: 'warning',
          code:
            found === 'noindex'
              ? 'SEO_CANONICAL_TARGET_NOINDEX'
              : found === 'draft'
                ? 'SEO_CANONICAL_TARGET_DRAFT'
                : 'SEO_CANONICAL_TARGET_MISSING',
          message: `${named(state, d)} names ${url} as its canonical URL: ${what}.`,
          explanation:
            'A canonical URL tells search engines to list that address in this page’s place. When they can’t list it either, neither may be shown in search results. Point it at a page search engines may list, or clear it so the page is its own.',
          ...where
        })
      );
    }
    return out;
  }
};

/** Whether a value binds to the row's own `entryLink`: the row's page, as a link. */
const isEntryLink = (v: unknown) => !!v && typeof v === 'object' && (v as { $item?: unknown }).$item === 'entryLink';

/**
 * Whether the nodes under a collection loop link each row to its entry's page: an element's link, or a placement's
 * property, bound to the row's `entryLink`, in the loop's children or a placement's slots. A condition that reads it
 * shows something, and links nowhere.
 */
function linksEntries(nodes: Record<string, GraphNode>, children: readonly string[], seen = new Set<string>()): boolean {
  return children.some((id) => {
    if (seen.has(id) || !Object.hasOwn(nodes, id)) return false;
    seen.add(id);
    const n = nodes[id] as GraphNode & {
      link?: unknown;
      props?: Record<string, unknown>;
      children?: unknown;
      slots?: Record<string, string[]>;
    };
    if (isEntryLink(n.link) || (n.kind === 'instance' && Object.values(n.props ?? {}).some(isEntryLink))) return true;
    const inner = [
      ...(Array.isArray(n.children) ? (n.children as string[]) : []),
      ...Object.keys(n.slots ?? {}).flatMap((slot) => slotChildren(n, slot))
    ];
    return linksEntries(nodes, inner, seen);
  });
}

/**
 * Collections whose index the website publishes (shared/archives.ts) with nothing on it, or with entries no link
 * from the rest of the site leads to. An empty index is a page in the sitemap that lists nothing. A collection is
 * reached by a link to its index, to one of its archive pages or to one of its published entries, from anywhere but
 * the collection itself: its own layout and entries' text bring no one in.
 */
const collectionArchives: SeoAuditRule = {
  id: 'collection-archives',
  check({ state, links }) {
    const live = publishedState(state);
    const pages = archivePages(live);
    const indexes = pages.filter((p) => p.page === 1 && isIndexArchive(p));
    if (!indexes.length) return [];
    const name = (id: string) => `“${seoText(state.collections[id]?.settings.name) || id}”`;
    const out: SeoFinding[] = [];
    let reached: Set<string> | undefined;
    const reach = () => {
      const entries = siteEntries(live);
      const entryCollection = new Map(entries.map((e) => [e.entry.id, e.collection.settings.id]));
      const routeCollection = new Map<string, string>([
        ...entries.map((e) => [e.route.toLowerCase(), e.collection.settings.id] as const),
        ...pages.map((p) => [p.route.toLowerCase(), p.collectionId] as const)
      ]);
      const kept = new Map(liveRedirects(live).map((r) => [redirectKey(r.from), r.to.toLowerCase()]));
      const found = new Set<string>();
      // The shared header and footer bring visitors in from wherever else they show: a page that shows them, or another
      // collection's pages.
      const pagesWith = Object.fromEntries(
        SHELL_PARTS.map((part) => [part, pagesShowing(live, part).some((p) => Object.hasOwn(live.pages, p.id))])
      );
      const collectionsShown = new Set([...entries.map((e) => e.collection.settings.id), ...pages.map((p) => p.collectionId)]);
      const shownOutside = (part: string, collectionId: string) =>
        pagesWith[part] || [...collectionsShown].some((id) => id !== collectionId);
      // A collection loop (a repeat over a query, outside any component) on a page or the header or footer links to the
      // entries it lists when its rows carry their links: siteLinks reads only components' lists.
      const loopSources: Array<{ tree: NodeTree; part?: string }> = [
        ...live.site.pageOrder.flatMap((id) =>
          Object.hasOwn(live.pages, id) && typeof live.pages[id]?.route === 'string' ? [{ tree: live.pages[id] as NodeTree }] : []
        ),
        ...SHELL_PARTS.map((part) => ({ tree: live.site.shell[part], part }))
      ];
      for (const { tree, part } of loopSources) {
        const nodes = tree?.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
        for (const n of Object.values(nodes)) {
          if (n?.kind !== 'repeat' || !n.list || typeof n.list !== 'object' || !Object.hasOwn(n.list, '$query')) continue;
          const { collection, entries: listed } = loopEntries(live, n, {});
          const id = collection?.settings.id;
          if (!id || !listed.length || (part && !shownOutside(part, id)) || !linksEntries(nodes, n.children)) continue;
          found.add(id);
        }
      }
      for (const l of links()) {
        let to: string | undefined;
        if (l.link.type === 'collection') to = l.link.target;
        else if (l.link.type === 'entry') to = entryCollection.get(l.link.target);
        else if (l.link.type === 'url') {
          const at =
            ownSiteAddress(state, l.link.target) ??
            (/^http:/i.test(l.link.target) ? ownSiteAddress(state, l.link.target.replace(/^http:/i, 'https:')) : null);
          const route = at?.route.toLowerCase();
          if (route) to = routeCollection.get(route) ?? routeCollection.get(kept.get(route) ?? '');
        }
        if (!to) continue;
        // The collection's own layouts and entries' text bring no one in from elsewhere.
        if (
          l.owner.kind === 'template' || l.owner.kind === 'archive'
            ? l.owner.id === to
            : l.owner.kind === 'entry'
              ? entryCollection.get(l.owner.id) === to
              : false
        )
          continue;
        if (l.owner.kind === 'shell' && !shownOutside(l.owner.id, to)) continue;
        found.add(to);
      }
      return found;
    };
    for (const index of indexes) {
      const owner = { kind: 'collection', id: index.collectionId };
      if (!index.entryIds.length) {
        // An index listing entries by date (#4227) can be empty with entries published: none is on the side of today it shows.
        const collection = live.collections[index.collectionId];
        const dates = collection && archiveDatesOf(collection.settings);
        const dated =
          dates && `“${entryFieldLabel(collection, dates.field)}” ${dates.show === 'upcoming' ? 'today or later' : 'before today'}`;
        out.push(
          finding('content', {
            severity: 'warning',
            code: 'SEO_ARCHIVE_EMPTY',
            message: dated
              ? `${name(index.collectionId)} publishes an index at ${index.route} that lists only entries with a ${dated}, and no published entry has one.`
              : `${name(index.collectionId)} publishes an index at ${index.route} with no published entries to list.`,
            owner,
            site: 'archive',
            explanation: dated
              ? `The index is a page of the website and is listed in the sitemap, so search engines and visitors find a page with nothing on it. Publish an entry with a ${dated}, change Show in the collection’s Index settings, or turn its index page off until it has one.`
              : 'The index is a page of the website and is listed in the sitemap, so search engines and visitors find a page with nothing on it. Publish an entry, or turn the collection’s index page off until it has one.',
            aiFixable: false,
            // Its entries, to publish one, and its settings, where its index page is turned off (#4213).
            destination: { kind: 'collection', collectionId: index.collectionId }
          })
        );
        continue;
      }
      reached ??= reach();
      if (reached.has(index.collectionId)) continue;
      out.push(
        finding('content', {
          severity: 'warning',
          code: 'SEO_ARCHIVE_UNLINKED',
          message: `No link on the rest of the site leads to ${name(index.collectionId)}: neither its index at ${index.route} nor any of its entries.`,
          owner,
          site: 'incoming-links',
          explanation:
            'Search engines and visitors find pages by following links; a collection nothing links to may never be found, beyond its line in the sitemap. Link to its index from a menu, or to its entries from a page.',
          aiFixable: true
        })
      );
    }
    return out;
  }
};

/** Every baseline rule, in the order their findings are listed within a pillar. */
export const BASELINE_SEO_RULES: readonly SeoAuditRule[] = [
  baseUrl,
  canonicalOverrides,
  siteHidden,
  homeNoindex,
  textRule('titles', 'title'),
  textRule('descriptions', 'description'),
  unlinkedPages,
  collectionArchives,
  genericLinkText,
  brokenOwnLinks,
  placeholderLinks,
  socialImage,
  favicon,
  entryImages,
  entryHeadings,
  entityReadiness,
  publisherAddresses,
  localBusinessDetails,
  pageStructuredData,
  entryStructuredData,
  agenticDiscovery,
  crawlerPolicy
];
