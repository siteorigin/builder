import { hasArchivePages, isDraftEntry, routeOwners, type SiteEntry } from '@shared/collections';
import { archivePages, isIndexArchive, type ArchivePage } from '@shared/archives';
import { resolveRedirects } from '@shared/redirects';
import type { SeoFinding } from '@shared/seo';
import type { Diagnostic, ExportBrowserCheck, ExportFormat, ExportLayoutTarget } from '@shared/api';
import type { PageDoc, ProjectState } from '@shared/types';
import { sampleEntries } from '@shared/template-view';
import { diagnosticKey } from '@pipeline/validate';
import { isSampleFinding } from '@pipeline/sample-content';
import { hasStorefront } from '@engine/storefront-templates';
import { runsOnNode } from '@shared/deploy-target';
import { STOREFRONT_PAGES } from '@shared/storefront/routes';
import type { SampleContactKind } from '@shared/sample-contact';
import type { SiteDoc } from '@shared/types';

/** More pages than this are counted, with the full lists one click away, so they never push the export choices out of view. */
const LONG_PAGE_LIST = 6;
/** Pages whose names (titles, and the addresses that tell alike titles apart) run longer than this in all are counted too, however few there are. */
const LONG_TITLES = 110;

/** More collections than this are totalled ("12 entries from 8 collections") rather than named, so the line stays short. */
const MAX_NAMED_COLLECTIONS = 3;
/** Collection names longer than this in all are totalled too, however few collections there are. */
const MAX_NAME_CHARS = 110;

/** "Posts", "Posts and Case studies", "Posts, News and Case studies". */
const joinAnd = (parts: string[]): string =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** How many of the entries are in each collection, by the collection's name (and address, for two that share a name). */
function countByCollection(entries: SiteEntry[]): Array<{ name: string; count: number }> {
  const groups = new Map<string, { name: string; route: string; count: number }>();
  for (const { collection } of entries) {
    const found = groups.get(collection.settings.id);
    if (found) found.count++;
    else
      groups.set(collection.settings.id, {
        name: (typeof collection.settings.name === 'string' ? collection.settings.name.trim() : '') || collection.settings.id,
        route: collection.settings.route ?? '',
        count: 1
      });
  }
  const all = [...groups.values()];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return all.map((g) => ({ name: all.some((o) => o !== g && same(o.name, g.name)) ? `${g.name} (${g.route})` : g.name, count: g.count }));
}

/** What entries are counted as: published, drafts, or scheduled for later (#5839). */
type EntryKind = 'entry' | 'draft entry' | 'scheduled entry';

/**
 * Collection entries counted by the collection they are in: "3 entries from Posts", "2 entries from Posts and 1 entry
 * from Case studies". Many collections are totalled instead, "12 entries from 8 collections". `kind` says what they
 * are: published entries, draft entries, or entries scheduled for later (#5839).
 */
export function entryCounts(entries: SiteEntry[], kind: EntryKind): string {
  return joinAnd(entryCountParts(entries, kind));
}

/** The parts entryCounts joins: one for each collection while they are named, or the total. Empty when there are none. */
function entryCountParts(entries: SiteEntry[], kind: EntryKind): string[] {
  if (!entries.length) return [];
  const noun = (n: number) => `${n} ${n === 1 ? kind : kind.replace(/y$/, 'ies')}`;
  const counts = countByCollection(entries);
  const named =
    counts.length === 1 || (counts.length <= MAX_NAMED_COLLECTIONS && counts.reduce((n, c) => n + c.name.length, 0) <= MAX_NAME_CHARS);
  return named ? counts.map((c) => `${noun(c.count)} from ${c.name}`) : [`${noun(entries.length)} from ${counts.length} collections`];
}

/** What the website publishes besides pages, in the sentence that follows the pages': empty when there are no entries. */
export function publishedEntriesSentence(entries: SiteEntry[]): string {
  return entries.length ? `It also publishes ${entryCounts(entries, 'entry')}.` : '';
}

/**
 * Entries left out of the website (a publication plan's `draftEntries`, or the project's), told apart as Content tells
 * them apart (#5839): drafts, and entries out of drafts whose scheduled time (#5504) has not come. They were judged
 * left out at one moment, so one out of drafts among them is scheduled whatever the clock says now; a damaged entry is
 * a draft.
 */
export function withheldEntries(entries: SiteEntry[]): { drafts: SiteEntry[]; scheduled: SiteEntry[] } {
  const scheduled = (e: SiteEntry) => !!e.entry && typeof e.entry === 'object' && e.entry.draft === false;
  return { drafts: entries.filter((e) => !scheduled(e)), scheduled: entries.filter(scheduled) };
}

/**
 * The entries the website leaves out: drafts, then those scheduled for later (#5839), which a website export after
 * their time includes; `also` when draft pages are left out in the sentence before it.
 */
export function draftEntriesSentence(entries: SiteEntry[], also: boolean): string {
  const { drafts, scheduled } = withheldEntries(entries);
  const are = (n: number) => (n === 1 ? 'is' : 'are');
  const draftsSentence = drafts.length ? `${entryCounts(drafts, 'draft entry')} ${are(drafts.length)} ${also ? 'also ' : ''}left out.` : '';
  const scheduledSentence = scheduled.length
    ? `${entryCounts(scheduled, 'scheduled entry')} ${are(scheduled.length)} ${also || drafts.length ? 'also ' : ''}left out until ${
        scheduled.length === 1 ? 'its scheduled time' : 'their scheduled times'
      }.`
    : '';
  return [draftsSentence, scheduledSentence].filter(Boolean).join(' ');
}

/** How many of a kind of the store's pages a static website's build makes, and whether the store has more than it makes. */
export interface CatalogueCount {
  count: number;
  more: boolean;
}

/**
 * How the website makes a connected Shopify store's pages (#3605): a static website's build makes a page for each
 * product and collection (`counts`, while the store has been counted), or leaves them to load in visitors' browsers
 * when its build option is off; a Node.js server makes each from the store as visitors open it. `shop` is whether the
 * storefront makes the shop's own page, which a page of the author's at its address takes the place of.
 */
export type StorePages = { shop: boolean } & (
  { by: 'server' } | { by: 'browser' } | { by: 'build'; counts: { products: CatalogueCount; collections: CatalogueCount } | null }
);

/**
 * The addresses the website `live` (the published site) holds with content of its own, where the store makes no page:
 * its pages, entries and collection archives, and the old addresses it keeps working. An old address that leads
 * nowhere is never written, and holds none.
 */
export function siteOwnRoutes(live: ProjectState): string[] {
  return [
    ...routeOwners(live).flatMap((o) => (o.kind === 'redirect' ? [] : [o.route])),
    ...resolveRedirects(live, 'website').live.map((r) => r.from)
  ];
}

/** The addresses the website's own content holds (siteOwnRoutes), to compare as the build does. */
const ownRoutes = (routes: readonly string[]) => new Set(routes.map((r) => r.toLowerCase()));

/**
 * How the website makes the store's pages, or null for a website without a store. `routes` are the addresses its own
 * content holds (routeOwners of the published site): one at /shop/ takes the place of the shop's own page.
 */
export function storePagesOf(
  site: SiteDoc,
  routes: readonly string[],
  counts: { products: CatalogueCount; collections: CatalogueCount } | null
): StorePages | null {
  if (!hasStorefront(site)) return null;
  const shop = !ownRoutes(routes).has(STOREFRONT_PAGES.shop);
  if (runsOnNode(site)) return { shop, by: 'server' };
  if (site.storefront?.prerender === false) return { shop, by: 'browser' };
  return { shop, by: 'build', counts };
}

/** "48 products and 7 collections", "the first 500 products", leaving out a kind the store has none of. */
function catalogueCounts(counts: { products: CatalogueCount; collections: CatalogueCount }): string {
  const kind = ({ count, more }: CatalogueCount, one: string, many: string) =>
    more ? [`the first ${count} ${many}`] : count ? [`${count} ${count === 1 ? one : many}`] : [];
  return joinAnd([...kind(counts.products, 'product', 'products'), ...kind(counts.collections, 'collection', 'collections')]);
}

/** What the website publishes of the store, after its pages and entries ("the shop, with pages for 48 products"), and what it says of the rest. */
function storeParts(store: StorePages): { published: string; after: string } {
  const pagesFor = (what: string) => (store.shop ? `the shop, with pages for ${what}` : `pages for ${what} from the store`);
  if (store.by === 'server')
    return {
      published: store.shop ? 'the shop' : '',
      after: 'The Node.js server makes the store’s product and collection pages as visitors open them.'
    };
  if (store.by === 'browser')
    return { published: store.shop ? 'the shop' : '', after: 'The store’s product and collection pages load in visitors’ browsers.' };
  // Not counted yet, or the store didn't answer: the build makes what it finds.
  if (!store.counts)
    return {
      published: `${store.shop ? 'the shop, with ' : ''}pages for the store’s products and collections, up to 500 of each`,
      after: ''
    };
  const { products, collections } = store.counts;
  const listed = catalogueCounts(store.counts);
  const rest = joinAnd([...(products.more ? ['products'] : []), ...(collections.more ? ['collections'] : [])]);
  return {
    published: listed ? pagesFor(listed) : store.shop ? 'the shop' : '',
    after: rest ? `The store’s other ${rest} load in visitors’ browsers.` : ''
  };
}

/** "A and B", or "A, and B" when A already has an "and" in it (a collection's name may). */
const andAfter = (a: string, b: string) => (a && b ? `${a}${/ and /i.test(a) ? ',' : ''} and ${b}` : a || b);

/** A collection's index the website publishes with no published entry to list (#4213): the collection's name, and the index's address. */
export interface EmptyIndex {
  name: string;
  route: string;
}

/**
 * The collection indexes the website `live` (the published project) publishes with nothing on them (#4213): each is a
 * page of its own, in the sitemap, though no entry of its collection goes out. Read from the archive pages the build
 * makes (`archives`, when they are read already), so an index whose address something else holds is none.
 */
export function emptyCollectionIndexes(live: ProjectState, archives: readonly ArchivePage[] = archivePages(live)): EmptyIndex[] {
  return archives
    .filter((p) => p.page === 1 && isIndexArchive(p) && !p.entryIds.length)
    .map((p) => {
      const name: unknown = live.collections?.[p.collectionId]?.settings?.name;
      return { name: (typeof name === 'string' ? name.trim() : '') || p.collectionId, route: p.route };
    });
}

/**
 * The empty indexes, as the summary and an export's result name them: "an empty index for Posts at /blog/", "empty
 * indexes for Posts at /blog/ and News at /news/", or counted when there are many or their names run long, "4 empty
 * collection indexes". Empty when there are none.
 */
export function emptyIndexesText(indexes: readonly EmptyIndex[]): string {
  if (!indexes.length) return '';
  const each = indexes.map((i) => `${i.name} at ${i.route}`);
  if (indexes.length === 1) return `an empty index for ${each[0]}`;
  return indexes.length <= MAX_NAMED_COLLECTIONS && each.reduce((n, e) => n + e.length, 0) <= MAX_NAME_CHARS
    ? `empty indexes for ${joinAnd(each)}`
    : `${indexes.length} empty collection indexes`;
}

/**
 * What the website publishes besides pages, in the sentences that follow the pages': its entries, the collection
 * indexes it publishes with nothing on them (#4213), and the store's pages (#3605), and how the store's other pages
 * are made. Empty when there are none of them.
 */
export function alsoPublishedText(entries: SiteEntry[], store: StorePages | null, indexes: readonly EmptyIndex[] = []): string {
  const parts = store ? storeParts(store) : { published: '', after: '' };
  const also = andAfter(andAfter(entries.length ? entryCounts(entries, 'entry') : '', emptyIndexesText(indexes)), parts.published);
  return [also ? `It also publishes ${also}.` : '', parts.after].filter(Boolean).join(' ');
}

/** "Home", "Home and About", "Home, About and Contact". Pages that share a title are told apart by their address. */
function listTitles(pages: PageDoc[], all: PageDoc[]): string {
  const key = (p: PageDoc) => p.title.trim().toLowerCase();
  return joinAnd(pages.map((p) => (all.some((o) => o.id !== p.id && key(o) === key(p)) ? `${p.title} (${p.route})` : p.title)));
}

/**
 * Where the drafts the website leaves out go (#5830): they stay in the author's own project, and the editable project
 * carries them too unless its Published content only switch (`publishedOnly`) leaves them out of it as well. Named by
 * what is left out (#5839): drafts (`draftPages`, or draft `entries`), entries scheduled for later, or both.
 */
function draftsNote(publishedOnly: boolean, entries: SiteEntry[] = [], draftPages = true): string {
  // Scheduled entries (#5839) are named with the drafts, or alone when nothing else is left out.
  const { drafts, scheduled } = withheldEntries(entries);
  const kinds = draftPages || drafts.length ? (scheduled.length ? 'Drafts and scheduled entries' : 'Drafts') : 'Scheduled entries';
  return publishedOnly
    ? `${kinds} stay in your project; the editable project leaves them out too.`
    : `${kinds} stay in your project and go in the editable project.`;
}

/**
 * The drafts the editable project with published content only leaves out (#5830), as the export leaves them out
 * (publishedState): every draft page but the home page, and every draft, scheduled or damaged entry of every collection,
 * those without pages of their own included.
 */
export function projectDrafts(state: ProjectState): { pages: number; entries: SiteEntry[] } {
  // As isDraftPage (engine/published-state.ts) has it: the home page is never left out.
  const pages = Object.values(state.pages).filter((p) => p.draft === true && p.id !== state.site.homePageId).length;
  // A malformed collection holds nothing the export could leave out, as publishedState reads it.
  const entries = Object.values(state.collections ?? {}).flatMap((collection) =>
    collection?.settings && collection.entries && typeof collection.entries === 'object'
      ? Object.values(collection.entries)
          .filter((entry) => !entry || typeof entry !== 'object' || isDraftEntry(entry))
          .map((entry): SiteEntry => ({ collection, entry, route: '' }))
      : []
  );
  return { pages, entries };
}

/**
 * What the editable project with published content only leaves out of the project (#5830), counted so a sender can
 * check it without unpacking the copy: "Leaves out 2 draft pages, 19 draft entries from Posts and 3 draft entries from
 * Projects. Your project keeps them." Entries scheduled for later are counted apart (#5839). Empty when there are no drafts.
 */
export function publishedOnlyDraftsText(state: ProjectState): string {
  const { pages, entries } = projectDrafts(state);
  const { drafts, scheduled } = withheldEntries(entries);
  const parts = [
    ...(pages ? [`${pages} draft ${pages === 1 ? 'page' : 'pages'}`] : []),
    ...entryCountParts(drafts, 'draft entry'),
    ...entryCountParts(scheduled, 'scheduled entry')
  ];
  if (!parts.length) return '';
  return `Leaves out ${joinAnd(parts)}. Your project keeps ${pages + entries.length === 1 ? 'it' : 'them'}.`;
}

/** A line of the summary: its lead is set in bold, and what follows (a space first, when there is any) is not. */
export interface SummaryLine {
  lead: string;
  rest: string;
}

/** The Export dialog's summary of what the website publishes and leaves out. */
export interface PagesSummaryText {
  /** Pages are counted, not named, and the lists of them are one click away. */
  long: boolean;
  published: SummaryLine;
  /** Null when nothing is left out. */
  drafts: SummaryLine | null;
}

/**
 * The words of the summary: pages named when the list is short and counted when it is long, and collection entries
 * (blog posts, say) counted by their collection after them, so a published post is seen to go out and a draft post to
 * stay behind. A collection index published with no entry on it (`indexes`, #4213) is named with them, so a collection
 * whose entries are all drafts is not taken to publish nothing. A site without entries reads as its pages alone.
 */
export function pagesSummaryText(
  plan: { published: PageDoc[]; drafts: PageDoc[]; publishedEntries: SiteEntry[]; draftEntries: SiteEntry[] },
  store: StorePages | null = null,
  indexes: readonly EmptyIndex[] = [],
  publishedOnly = false
): PagesSummaryText {
  const { published, drafts, publishedEntries, draftEntries } = plan;
  const all = [...published, ...drafts];
  // Counted, not named, when there are many pages or their names, as the summary would write them, would run long: the
  // website card it is written on stays in view in the dialog's footer.
  const long = all.length > LONG_PAGE_LIST || listTitles(published, all).length + listTitles(drafts, all).length > LONG_TITLES;
  const alsoPublished = alsoPublishedText(publishedEntries, store, indexes);
  const line: SummaryLine = {
    lead: `The website publishes ${published.length === 1 ? '1 page' : `${published.length} pages`}${long ? '.' : ':'}`,
    rest: `${long ? '' : ` ${listTitles(published, all)}.`}${alsoPublished && ` ${alsoPublished}`}`
  };
  if (drafts.length > 0) {
    const alsoLeftOut = draftEntriesSentence(draftEntries, true);
    return {
      long,
      published: line,
      drafts: {
        lead: `${drafts.length === 1 ? '1 draft is' : `${drafts.length} drafts are`} left out${long ? '.' : ':'}`,
        rest: `${long ? '' : ` ${listTitles(drafts, all)}.`}${alsoLeftOut && ` ${alsoLeftOut}`} ${draftsNote(publishedOnly, draftEntries)} Hiding a page from search engines doesn’t leave it out.`
      }
    };
  }
  // Only entries are left out: there is no page for the search-engine note to be about.
  return {
    long,
    published: line,
    drafts:
      draftEntries.length > 0
        ? { lead: draftEntriesSentence(draftEntries, false), rest: ` ${draftsNote(publishedOnly, draftEntries, false)}` }
        : null
  };
}

/** Sample details named longer than this in all are counted instead, so their line stays one line. */
const MAX_SAMPLE_CHARS = 72;

/** A sample contact detail still on the website, as the export dialog and its result name it. */
export interface SampleDetail {
  kind: SampleContactKind;
  value: string;
}

const SAMPLE_NOUNS: Record<SampleContactKind, [one: string, many: string]> = {
  email: ['email address', 'email addresses'],
  phone: ['phone number', 'phone numbers'],
  address: ['street address', 'street addresses']
};

/**
 * What of the starter's the website still includes ("Your website still includes a sample street address."): never that
 * visitors can't reach the business, as other ways to get in touch may well work. Details of several kinds are not each
 * named, so the sentence stays one line and Before you publish leaves both exports in reach (#2194).
 */
export function sampleContactsLead(samples: readonly Pick<SampleDetail, 'kind'>[]): string {
  const [first] = samples;
  if (!first || samples.some((s) => s.kind !== first.kind)) return 'Your website still includes sample contact details.';
  const [one, many] = SAMPLE_NOUNS[first.kind];
  return `Your website still includes ${samples.length === 1 ? `a sample ${one}` : `${samples.length} sample ${many}`}.`;
}

/**
 * What follows that lead in an export's result: the details named while they are few and short, what a sample email
 * or phone number costs, and, for a street address, that a business customers don't visit can do without one.
 */
export function sampleContactsLine(samples: readonly SampleDetail[]): string {
  const values = samples.map((s) => s.value);
  // A single detail is always named, however long it is.
  const short = values.length === 1 || (values.length <= 3 && values.reduce((n, v) => n + v.length, 0) <= MAX_SAMPLE_CHARS);
  const named = `${short ? joinAnd(values) : 'They'} came with the starter.`;
  const address = samples.some((s) => s.kind === 'address');
  if (address && samples.length === 1) return `${named} Replace it with your own, or remove it if customers don’t visit you.`;
  // Only of the sample details themselves: the business's own may well work beside them.
  if (!address) return `${named} Visitors who use ${samples.length === 1 ? 'it' : 'them'} may not reach you.`;
  return `${named} Visitors who use the sample email or phone details may not reach you. If customers don’t visit you, you can remove the street address.`;
}

/** The same problem of a form or shop section, however its message names the page it is on. */
const formKey = (d: Diagnostic) => `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}`;

/** What the Export dialog's one line counts of what Project health lists, beside the forms and sample details it shows itself. */
export interface HealthNotes {
  /** The search and sharing findings that keep the website from being found or shared (problems and warnings). */
  seo: number;
  /** Everything else Project health lists as a note: the search audit's suggestions and the project's own notes. */
  other: number;
  /**
   * The project's own problems and warnings (#4050), apart from the notes: worth checking before publishing, unlike a
   * suggestion, and said in the words Project health and the status bar count them in.
   */
  problems: number;
  warnings: number;
  /**
   * The sample content the website still shows (pipeline/sample-content.ts), counted apart from `other` as Project health
   * lists it apart: the author's to replace or keep, not a note about something wrong.
   */
  samples: number;
  /**
   * Project health opens at Search & AI readiness: it holds what the line leads with, or all there is. A problem or
   * warning of the project's own comes first, in the summary above it, so the dialog opens there instead.
   */
  atSeo: boolean;
  /**
   * Project health opens at its Warnings (#4050): the line leads with them and no problem of the project's own is listed
   * above them. With a problem too, it opens at the summary, which leads to both.
   */
  atWarnings: boolean;
  /**
   * The search and AI audit failed: it found nothing, which is not the same as finding nothing wrong, so nothing that
   * reads these counts may give the all-clear over it.
   */
  seoUnchecked?: boolean;
}

/**
 * Count what Project health lists for the Export dialog's line, each once: a diagnostic that is also a search finding
 * is counted with the search findings, a form or shop section the dialog already names (`shown`) is not counted again, and conflicts
 * and links to drafts (which stop the export, and the dialog lists) are left out.
 */
export function healthNotes({
  seo,
  diagnostics,
  shown,
  review,
  seoUnchecked = false
}: {
  seo: readonly SeoFinding[];
  /** The search and AI audit couldn't be worked out, so `seo` is empty for want of an answer. */
  seoUnchecked?: boolean;
  diagnostics: readonly Diagnostic[];
  shown: readonly Diagnostic[];
  /**
   * A warning the status bar and Project health set apart as review before publishing, not a warning (#4080): a new
   * site's empty Home page, say. Counted with the notes, in neutral ink, as they list it.
   */
  review?: (d: Diagnostic) => boolean;
}): HealthNotes {
  const seoKeys = new Set(seo.map(diagnosticKey));
  const shownKeys = new Set(shown.map(formKey));
  // Links to drafts the dialog lists itself, above the export they stop.
  const listed = diagnostics.filter(
    (d) => d.code !== 'CONFLICT' && d.code !== 'LINK_TO_DRAFT' && !seoKeys.has(diagnosticKey(d)) && !shownKeys.has(formKey(d))
  );
  const rest = listed.filter((d) => !isSampleFinding(d));
  const due = seo.filter((f) => f.severity !== 'info').length;
  const problems = rest.filter((d) => d.severity === 'error').length;
  const warnings = rest.filter((d) => d.severity === 'warning' && !review?.(d)).length;
  return {
    seo: due,
    other: seo.length - due + rest.length - problems - warnings,
    problems,
    warnings,
    samples: listed.length - rest.length,
    atSeo: !problems && !warnings && (due > 0 || seoUnchecked || rest.length === 0),
    atWarnings: !problems && warnings > 0,
    ...(seoUnchecked ? { seoUnchecked: true } : {})
  };
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The forms visitors can't send, by kind when there are one or two kinds ("3 signup and 3 contact forms", "a signup
 * form"), else counted ("7 forms").
 */
function formsSaid(forms: number, kinds: PublishChecks['formKinds']): string {
  if (!kinds?.length || kinds.length > 2 || kinds.reduce((n, k) => n + k.count, 0) !== forms) return count(forms, 'form');
  if (kinds.length === 1) return kinds[0].count === 1 ? `a ${kinds[0].subject}` : count(kinds[0].count, kinds[0].subject);
  // Two kinds of form share the noun: "3 signup and 3 contact forms".
  const bare = kinds.map((k) => k.subject.match(/^(.+) form$/)?.[1]);
  if (bare.every(Boolean)) return `${kinds[0].count} ${bare[0]} and ${kinds[1].count} ${bare[1]} form${kinds[1].count === 1 ? '' : 's'}`;
  return joinAnd(kinds.map((k) => (k.count === 1 ? `a ${k.subject}` : count(k.count, k.subject))));
}

/** A search and AI audit that failed, said as Project health says it. */
export const SEO_UNCHECKED = 'Search and AI readiness couldn’t be checked.';

/** "105 sample items to replace or keep.": the sample content the website still shows, as Project health counts it. */
export function sampleItemsText(n: number): string {
  return n ? `${count(n, 'sample item')} to replace or keep.` : '';
}

/** "1 problem and 3 warnings": the project's own, as the status bar and Project health count them; empty with neither. */
export function dueText({ problems, warnings }: Pick<HealthNotes, 'problems' | 'warnings'>): string {
  return joinAnd([problems ? count(problems, 'problem') : '', warnings ? count(warnings, 'warning') : ''].filter(Boolean));
}

/**
 * "3 warnings, 2 search and sharing suggestions and 3 more notes.", or whichever of them there are; empty when there
 * are none. The project's own problems and warnings lead (#4050): they are what Project health says needs fixing.
 */
export function healthNotesText({ seo, other, problems, warnings }: Pick<HealthNotes, 'seo' | 'other' | 'problems' | 'warnings'>): string {
  const lead = [
    problems ? count(problems, 'problem') : '',
    warnings ? count(warnings, 'warning') : '',
    seo ? count(seo, 'search and sharing suggestion') : ''
  ].filter(Boolean);
  const rest = other ? `${other} ${lead.length ? 'more ' : ''}${other === 1 ? 'note' : 'notes'}` : '';
  return lead.length || rest ? `${joinAnd([...lead, rest].filter(Boolean))}.` : '';
}

/**
 * What the Export dialog still listed to fix when an export started, beside the export's own notes, in the dialog's
 * words: the sample contact details left to review, and the search and sharing findings and the project's own problems
 * and warnings in Project health. Suggestions are not something to fix, so an export's result says "Nothing to fix."
 * over them, and only when this is empty.
 */
export function dialogFixes(listed: {
  samples: SampleDetail[];
  seo: number;
  problems?: number;
  warnings?: number;
  content?: number;
  seoUnchecked?: boolean;
}): string[] {
  return dialogFixLines(listed).map((l) => l.text);
}

/**
 * One of the lines an export's result lists of what is still to check (dialogFixLines): the starter's sample contact
 * details (a warning), the search and sharing findings, the project's own problems
 * and warnings, or the sample content still on the website, each leading to where it is dealt with. `count` is what
 * Project health counts, without saying where ("7 search and sharing suggestions"), for a list under its name.
 */
export type FixLine =
  /** `lead` is the line's bold first sentence. */
  { kind: 'contacts'; lead: string; text: string; count?: string } | { kind: 'seo' | 'warnings' | 'samples'; text: string; count?: string };

/** dialogFixes, each line with what it is about. */
export function dialogFixLines({
  samples,
  seo,
  problems = 0,
  warnings = 0,
  content = 0,
  seoUnchecked = false
}: {
  samples: SampleDetail[];
  seo: number;
  problems?: number;
  warnings?: number;
  content?: number;
  /** The search and AI audit failed: said as a line of its own, so the result never reads as nothing to fix over it. */
  seoUnchecked?: boolean;
}): FixLine[] {
  const inHealth = (n: number) => (n === 1 ? 'is' : 'are') + ' in Project health.';
  // The project's own, called what the status bar and Project health call them (#4050).
  const due = dueText({ problems, warnings });
  return [
    ...(samples.length ? [{ kind: 'contacts' as const, lead: sampleContactsLead(samples), text: sampleContactsLine(samples) }] : []),
    ...(seo
      ? [
          {
            kind: 'seo' as const,
            text: `${count(seo, 'search and sharing suggestion')} ${inHealth(seo)}`,
            count: count(seo, 'search and sharing suggestion')
          }
        ]
      : []),
    ...(seoUnchecked ? [{ kind: 'seo' as const, text: SEO_UNCHECKED }] : []),
    ...(due ? [{ kind: 'warnings' as const, text: `${due} to check ${inHealth(problems + warnings)}`, count: `${due} to check` }] : []),
    // Sample content last, in the words Project health and the status bar count it in.
    ...(content
      ? [
          {
            kind: 'samples' as const,
            text: `${count(content, 'sample item')} to replace or keep ${inHealth(content)}`,
            count: `${count(content, 'sample item')} to replace or keep`
          }
        ]
      : [])
  ];
}

/**
 * The store's pages a website export delivered (#3605): whether it has the storefront's shop page, and how many
 * product and collection pages its build made (none for a Node.js server, which makes them as visitors open them).
 */
export interface BuiltStore {
  shop: boolean;
  products: number;
  collections: number;
}

/**
 * The store's pages a website build made (#3605), read from its built pages, each by its file under the folder its
 * pages are in ("products/linen-throw/index.html"): the product and collection pages, apart from any address the site's
 * own content holds (`routes`: its pages, entries, archives and old addresses), and the shop's own page unless the site
 * has its own there. Null for a website without a store.
 */
export function builtStore(site: SiteDoc, routes: readonly string[], built: Iterable<string>): BuiltStore | null {
  if (!hasStorefront(site)) return null;
  const own = ownRoutes(routes);
  const made = { products: 0, collections: 0 };
  for (const file of built) {
    const found = /^(products|collections)\/([^/]+)\/index\.html$/.exec(file);
    if (found && !own.has(`/${found[1]}/${found[2]}/`.toLowerCase())) made[found[1] as keyof typeof made]++;
  }
  return { shop: !own.has(STOREFRONT_PAGES.shop), ...made };
}

/**
 * What a website export says it published: "3 pages", "3 pages and 3 entries from Posts", as the dialog counts them,
 * the collection indexes it published with nothing on them, "4 pages and an empty index for Posts at /blog/" (#4213),
 * and the store's pages the build made: "3 pages and the shop, with pages for 48 products and 7 collections".
 */
export function exportedCounts(
  pages: number,
  entries: SiteEntry[],
  store: BuiltStore | null = null,
  indexes: readonly EmptyIndex[] = []
): string {
  const counted = andAfter(
    `${pages} page${pages === 1 ? '' : 's'}${entries.length ? ` and ${entryCounts(entries, 'entry')}` : ''}`,
    emptyIndexesText(indexes)
  );
  if (!store) return counted;
  const made = catalogueCounts({
    products: { count: store.products, more: false },
    collections: { count: store.collections, more: false }
  });
  return andAfter(
    counted,
    store.shop ? `the shop${made ? `, with pages for ${made}` : ''}` : made ? `pages for ${made} from the store` : ''
  );
}

/**
 * Whether an export's result may say "Nothing to fix.": it finished with no notes, the dialog listed nothing to fix, no
 * edit saved while it was built is missing from it (#1892), and its browser check left no page unchecked or showing an
 * error page (#1890).
 */
export function nothingToFix(result: {
  ok: boolean;
  warnings: string[];
  fixesListed?: readonly unknown[];
  laterEdits?: true;
  browserCheck?: ExportBrowserCheck;
}): boolean {
  return (
    result.ok && !result.warnings.length && !result.fixesListed?.length && !result.laterEdits && !browserCheckOpen(result.browserCheck)
  );
}

/** Whether a delivered website's browser check still has pages to check or fix. */
export function browserCheckOpen(check: ExportBrowserCheck | undefined): boolean {
  return !!check && (check.unchecked.length > 0 || check.failed.length > 0);
}

const pagesCount = (n: number) => `${n} page${n === 1 ? '' : 's'}`;

/**
 * What an export's result says of its browser check, apart from what it delivered (#1890): how many of the website's
 * pages were not opened in a browser, those that showed an error page when checked again, or that every page is now
 * checked.
 */
export function browserCheckHeadline(check: ExportBrowserCheck): string {
  const { unchecked, failed, total } = check;
  if (failed.length) {
    // One page is named, so the author knows what to fix without opening the list: by its title and address, or by its
    // address alone when that is all the title is.
    const one = failed.length === 1 ? failed[0] : null;
    const at = one && `${check.basePath}${one.route}`;
    const which = one
      ? `${one.title && one.title !== one.route && one.title !== at ? `${one.title} (${at})` : at} shows`
      : `${failed.length} pages show`;
    const shows = `${which} an error page in a browser, so visitors would see it. Fix ${failed.length === 1 ? 'it' : 'them'}, then export again.`;
    return unchecked.length
      ? `${shows} ${pagesCount(unchecked.length)} still ${unchecked.length === 1 ? 'hasn’t' : 'haven’t'} been checked.`
      : shows;
  }
  if (!unchecked.length)
    return total === 1 ? 'The page has now been checked in a browser.' : `All ${total} pages have now been checked in a browser.`;
  if (total === 1) return 'Browser check incomplete: the page wasn’t confirmed to show its content in a browser. The files were delivered.';
  return `Browser check incomplete: ${unchecked.length} of ${pagesCount(total)} ${unchecked.length === 1 ? 'wasn’t' : 'weren’t'} confirmed to show ${unchecked.length === 1 ? 'its' : 'their'} content in a browser. The files were delivered.`;
}

/** The paths of the pages a browser check left unchecked, on the website as served (under its base path), one a line. */
export function uncheckedAddresses(check: ExportBrowserCheck): string {
  return check.unchecked.map((p) => `${check.basePath}${p.route}`).join('\n');
}

/**
 * How to check the pages left unchecked by hand, when the export has no preview to check them from: a ZIP file, a
 * Node.js server (which only starting it serves), or a folder whose preview didn't start.
 */
export function browserCheckByHand(check: ExportBrowserCheck, format: ExportFormat): string {
  const zip = format === 'zip';
  const steps = [
    ...(zip ? ['unzip the file'] : []),
    check.nodeServer
      ? 'start the server as its README.md says'
      : `serve the ${zip ? 'unzipped ' : ''}folder from a web server${check.basePath ? ` at ${check.basePath}/` : ''}`
  ].join(', ');
  const open =
    check.unchecked.length === 1
      ? 'open the page’s path after the server’s address in a browser to check that it shows its content'
      : 'open each page’s path after the server’s address in a browser to check that it shows its content';
  return `${steps.charAt(0).toUpperCase()}${steps.slice(1)}, then ${open}.`;
}

/**
 * The page a failed website export names as the one it was building, the author's way back to fix it: the page the
 * failure identified (`pageId`), while the project still has it, else, for a result that names none, the one page
 * whose address the message names in brackets. The build names a page at its address on the website, under the site's public address path, so only the
 * id finds it there (#1851).
 */
export function failedExportPage(
  result: { ok: boolean; message?: string; pageId?: string; layout?: ExportLayoutTarget },
  pages: Record<string, PageDoc>
): PageDoc | null {
  // A failure in a collection's layout is never a page's, whatever page the message's address may name now.
  if (result.ok || result.layout) return null;
  // An id is the page itself: once it is deleted, another page at the address the message names is not the one.
  if (result.pageId) return Object.hasOwn(pages, result.pageId) ? pages[result.pageId] : null;
  const message = result.message ?? '';
  const named = Object.values(pages).filter((p) => message.includes(`(${p.route})`));
  return named.length === 1 ? named[0] : null;
}

/**
 * The collection layout a failed website build was working in (ExportResult.layout), while the project still has it to
 * open: an entry's layout shown on that very entry (never another in its place), or the index layout while the
 * collection has one and an index to show it on. Its label names it as the layout's own band does.
 */
export function failedExportLayout(
  result: { ok: boolean; layout?: ExportLayoutTarget },
  state: ProjectState
): (ExportLayoutTarget & { label: string }) | null {
  const target = result.ok ? undefined : result.layout;
  if (!target || !Object.hasOwn(state.collections ?? {}, target.collectionId)) return null;
  const settings = state.collections[target.collectionId].settings;
  if (target.archive)
    return settings.archiveTemplate && hasArchivePages(settings) ? { ...target, label: `${settings.name} index layout` } : null;
  return sampleEntries(state, target.collectionId).some((e) => e.id === target.entryId)
    ? { ...target, label: `${settings.name} layout` }
    : null;
}

/**
 * What the complete editable project carries that the website keeps back (#2140), said on its card before it is
 * exported: draft pages and entries, entries scheduled for later (#5839), library files nothing in the project's documents uses (code of the author's
 * own may still use one by its path), and the originals cropped or rotated images keep. Null when it carries none.
 */
export function editableExtrasText(state: ProjectState, assetUsage: Readonly<Record<string, number>> | undefined): string | null {
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  // Counted as Published content only leaves them out (#5830), so the two switch positions name the same drafts.
  const { pages: draftPages, entries } = projectDrafts(state);
  // Drafts and entries scheduled for later (#5839) are counted apart, as Content counts them.
  const { drafts, scheduled } = withheldEntries(entries);
  const assets = Object.values(state.assets.assets);
  // A font is used by the styles, by its family, which no count of uses sees.
  // Uses not counted yet are none known.
  const unused = assetUsage ? assets.filter((a) => a.kind !== 'font' && !(assetUsage[a.id] > 0)).length : 0;
  const originals = assets.filter((a) => !!a.edit).length;
  const parts = [
    ...count(draftPages, 'draft page', 'draft pages'),
    ...count(drafts.length, 'draft entry', 'draft entries'),
    ...count(scheduled.length, 'scheduled entry', 'scheduled entries'),
    ...count(unused, 'unused library file', 'unused library files'),
    ...(originals
      ? [`the original${originals === 1 ? '' : 's'} of ${originals} cropped or rotated image${originals === 1 ? '' : 's'}`]
      : [])
  ];
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Also includes ${list}.`;
}

/** What the Publish dialog lists to check before publishing, counted by kind, for its one folded line. */
export interface PublishChecks {
  /** Forms on the website visitors cannot send. */
  forms: number;
  /** The same forms by kind ("signup form"), when the summary may name them (#5946). */
  formKinds?: Array<{ subject: string; count: number }>;
  /** The starter's sample contact details still on the website, not kept on purpose. */
  sampleContacts: readonly Pick<SampleDetail, 'kind'>[];
  /** A Site search visitors can't use. */
  search: boolean;
  /** The website has shop sections and no Shopify store to read, so they show visitors no products (#5881). */
  shop?: boolean;
  /** Code component properties using a local address no visitor can reach (#3042). */
  localUrls?: number;
  /** Buttons that call the site's API on a site built without its server (#5392). */
  apiActions?: number;
  /** Payment links with no real checkout yet: a placeholder, a test-mode link or one that goes nowhere (#5508). */
  paymentLinks?: number;
  /** Notes about password protected pages: those the website goes out without a check for, and the like (#5515). */
  protectedPages?: number;
  /** Header notices past their end date. */
  notices: number;
  /** Collections whose source's last sync failed (#2812). */
  sourceSyncs: number;
  /** The Public URL is none, or can't be used, so the website files leave out what needs it (#4214). */
  publicUrl?: boolean;
  /** Open tasks on the project's to-do list. */
  tasks: number;
  /** Pinned notes not yet resolved (#4037). */
  openNotes?: number;
  /** The project's own problems and warnings, as Project health and the status bar count them (#4050). */
  problems: number;
  warnings: number;
  /** Search and sharing suggestions, other notes, and sample items, as Project health counts them. */
  seo: number;
  other: number;
  samples: number;
  /** The search and AI audit failed, so its findings are not counted for want of an answer, not for want of any. */
  seoUnchecked?: boolean;
  /** Something already said above stops the website or an export, so what is optional is never said to be all that remains (#6842). */
  blocked?: boolean;
}

/**
 * The folded summary of what to check before publishing: a lead sentence for what visitors would meet (#4050): the
 * project's own problems and warnings and what keeps visitors from reaching the author; else the sample content the
 * pages still show; else the first thing listed. The rest is counted on a quieter line. `sample` is the sample content
 * when something else leads: said on that quieter line, so a long count of sample items never outweighs the fact that
 * visitors would reach nobody. `kinds` is how many kinds there are; `text` is all of it, for a reader that takes one
 * line. `advisory` is whether the lead carries a warning's weight: sample content alone does not, as the status bar sets
 * it apart from its warnings.
 */
export function publishChecksText(c: PublishChecks): {
  kinds: number;
  lead: string;
  /** The lead's sentences, one for each kind of thing visitors would meet, for a reader that sets each on its line. */
  leads: string[];
  sample: string;
  optional: string;
  also: string[];
  unchecked: string;
  text: string;
  advisory: boolean;
} {
  const due = [c.problems ? count(c.problems, 'problem') : '', c.warnings ? count(c.warnings, 'warning') : ''].filter(Boolean);
  const reach = [
    c.forms ? `visitors can’t send ${formsSaid(c.forms, c.formKinds)}` : '',
    // Said as the export's result says it, its full stop left to `sentence` below.
    c.sampleContacts.length ? sampleContactsLead(c.sampleContacts).slice(0, -1) : '',
    c.search ? 'site search doesn’t work yet' : '',
    c.shop ? 'the shop has no store connected' : '',
    c.localUrls
      ? `${c.localUrls === 1 ? '1 code component setting uses a local address' : `${c.localUrls} code component settings use local addresses`} visitors can’t reach`
      : '',
    c.apiActions
      ? `${c.apiActions === 1 ? '1 button calls' : `${c.apiActions} buttons call`} the site’s API, which needs a site with its server`
      : '',
    c.paymentLinks ? `${c.paymentLinks === 1 ? '1 payment link has' : `${c.paymentLinks} payment links have`} no real checkout yet` : '',
    c.protectedPages ? `${count(c.protectedPages, 'note')} about password protected pages` : ''
  ].filter(Boolean);
  // In the order the fold lists them under Optional (#5946).
  const rest = [
    c.publicUrl ? 'no usable Public URL' : '',
    c.notices ? count(c.notices, 'expired header notice') : '',
    c.sourceSyncs ? count(c.sourceSyncs, 'failed source sync') : '',
    c.tasks ? count(c.tasks, 'open task') : '',
    c.openNotes ? count(c.openNotes, 'open pinned note') : '',
    c.seo ? `${c.seo} search and sharing suggestion${c.seo === 1 ? '' : 's'}` : '',
    c.other ? count(c.other, 'note') : ''
  ].filter(Boolean);
  // The sample content is counted with the rest of what is optional, last, as the fold lists it.
  const sample = c.samples ? count(c.samples, 'sample item') : '';
  const named = [...due, ...reach];
  const sentence = (t: string) => `${t[0].toUpperCase()}${t.slice(1)}.`;
  // What visitors would meet leads, a sentence for each kind, then the project's own problems and warnings, said as
  // where they are listed (#5946): the dialog lists the first itself, and Project health the second.
  const heads = [...reach, ...(due.length ? [`${joinAnd(due)} in Project health`] : [])];
  const also = rest;
  // What is optional, in the order the fold lists it, every kind counted while the line stays short.
  const optionals = [...also, sample].filter(Boolean);
  const optionalList =
    optionals.length > 4 ? `${optionals.slice(0, 3).join(', ')} and ${optionals.length - 3} more kinds of check` : joinAnd(optionals);
  // A search and AI audit that failed leads only when nothing else does: the line then says so rather than giving the
  // all-clear. Behind anything else it is still said, as `unchecked`, a sentence of its own after the lead: it was not a
  // choice, so it is never folded into the optional count.
  const lead = heads.length
    ? heads.map(sentence).join(' ')
    : optionals.length
      ? `${c.blocked ? 'Optional' : 'Only optional checks remain'}: ${optionalList}.`
      : c.seoUnchecked
        ? SEO_UNCHECKED
        : '';
  const unchecked = (heads.length || optionals.length) && c.seoUnchecked ? SEO_UNCHECKED : '';
  const quiet = heads.length && sample ? sentence(sample) : '';
  const optional = heads.length && optionals.length ? `Optional: ${optionalList}.` : '';
  return {
    kinds: named.length + (sample ? 1 : 0) + rest.length + (c.seoUnchecked ? 1 : 0),
    lead,
    leads: heads.length ? heads.map(sentence) : lead ? [lead] : [],
    sample: quiet,
    optional,
    also,
    unchecked,
    text: [lead, unchecked, optional].filter(Boolean).join(' '),
    advisory: due.length + reach.length > 0
  };
}
