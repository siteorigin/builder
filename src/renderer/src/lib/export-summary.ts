import { hasArchivePages, isDraftEntry, type SiteEntry } from '@shared/collections';
import type { SeoFinding } from '@shared/seo';
import type { Diagnostic, ExportBrowserCheck, ExportFormat, ExportLayoutTarget } from '@shared/api';
import type { PageDoc, ProjectState } from '@shared/types';
import { sampleEntries } from './template-view';
import { diagnosticKey } from '@engine/validate';
import { isSampleFinding } from '@engine/sample-content';

/** More pages than this are counted, with the full lists one click away, so they never push the export choices out of view. */
const LONG_PAGE_LIST = 6;
/** Pages whose names (titles, and the addresses that tell alike titles apart) run longer than this in all are counted too, however few there are. */
const LONG_TITLES = 110;

/** More collections than this are totalled ("12 entries from 8 collections") rather than named, so the line stays short. */
const MAX_NAMED_COLLECTIONS = 3;
/** Collection names longer than this in all are totalled too, however few collections there are. */
const MAX_NAME_CHARS = 110;

/** "Posts", "Posts and Case studies", "Posts, News and Case studies". */
const joinAnd = (parts: string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** How many of the entries are in each collection, by the collection's name (and address, for two that share a name). */
function countByCollection(entries: SiteEntry[]): Array<{ name: string; count: number }> {
  const groups = new Map<string, { name: string; route: string; count: number }>();
  for (const { collection } of entries) {
    const found = groups.get(collection.settings.id);
    if (found) found.count++;
    else groups.set(collection.settings.id, { name: (typeof collection.settings.name === 'string' ? collection.settings.name.trim() : '') || collection.settings.id, route: collection.settings.route ?? '', count: 1 });
  }
  const all = [...groups.values()];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return all.map((g) => ({ name: all.some((o) => o !== g && same(o.name, g.name)) ? `${g.name} (${g.route})` : g.name, count: g.count }));
}

/**
 * Collection entries counted by the collection they are in: "3 entries from Posts", "2 entries from Posts and 1 entry
 * from Case studies". Many collections are totalled instead, "12 entries from 8 collections". `kind` says what they
 * are: published entries, or draft entries.
 */
export function entryCounts(entries: SiteEntry[], kind: 'entry' | 'draft entry'): string {
  if (!entries.length) return '';
  const noun = (n: number) => `${n} ${n === 1 ? kind : kind === 'entry' ? 'entries' : 'draft entries'}`;
  const counts = countByCollection(entries);
  const named = counts.length === 1 || (counts.length <= MAX_NAMED_COLLECTIONS && counts.reduce((n, c) => n + c.name.length, 0) <= MAX_NAME_CHARS);
  return named ? joinAnd(counts.map((c) => `${noun(c.count)} from ${c.name}`)) : `${noun(entries.length)} from ${counts.length} collections`;
}

/** What the website publishes besides pages, in the sentence that follows the pages': empty when there are no entries. */
export function publishedEntriesSentence(entries: SiteEntry[]): string {
  return entries.length ? `It also publishes ${entryCounts(entries, 'entry')}.` : '';
}

/** The draft entries the website leaves out; `also` when draft pages are left out in the sentence before it. */
export function draftEntriesSentence(entries: SiteEntry[], also: boolean): string {
  return entries.length ? `${entryCounts(entries, 'draft entry')} ${entries.length === 1 ? 'is' : 'are'} ${also ? 'also ' : ''}left out.` : '';
}

/** "Home", "Home and About", "Home, About and Contact". Pages that share a title are told apart by their address. */
function listTitles(pages: PageDoc[], all: PageDoc[]): string {
  const key = (p: PageDoc) => p.title.trim().toLowerCase();
  return joinAnd(pages.map((p) => (all.some((o) => o.id !== p.id && key(o) === key(p)) ? `${p.title} (${p.route})` : p.title)));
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
 * stay behind. A site without entries reads as its pages alone.
 */
export function pagesSummaryText(plan: { published: PageDoc[]; drafts: PageDoc[]; publishedEntries: SiteEntry[]; draftEntries: SiteEntry[] }): PagesSummaryText {
  const { published, drafts, publishedEntries, draftEntries } = plan;
  const all = [...published, ...drafts];
  // Counted, not named, when there are many pages or their names, as the summary would write them, would run long: the
  // website card it is written on stays in view in the dialog's footer.
  const long = all.length > LONG_PAGE_LIST || listTitles(published, all).length + listTitles(drafts, all).length > LONG_TITLES;
  const alsoPublished = publishedEntriesSentence(publishedEntries);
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
        rest: `${long ? '' : ` ${listTitles(drafts, all)}.`}${alsoLeftOut && ` ${alsoLeftOut}`} Drafts stay in the editable project; hiding a page from search engines doesn’t leave it out.`
      }
    };
  }
  // Only entries are left out: there is no page for the search-engine note to be about.
  return { long, published: line, drafts: draftEntries.length > 0 ? { lead: draftEntriesSentence(draftEntries, false), rest: ' Drafts stay in the editable project.' } : null };
}

/** Sample details named longer than this in all are counted instead, so their line stays one line. */
const MAX_SAMPLE_CHARS = 72;

/**
 * The line the Export dialog's "Visitors can't reach you yet" box gives the starter's sample contact details still on
 * the website: named while they are few and short ("hello@example.com and +1 555 0134 are sample details from the
 * starter."), counted otherwise.
 */
export function sampleContactsLine(values: string[]): string {
  if (values.length === 1) return `${values[0]} is a sample detail from the starter.`;
  if (values.length <= 3 && values.reduce((n, v) => n + v.length, 0) <= MAX_SAMPLE_CHARS) return `${joinAnd(values)} are sample details from the starter.`;
  return `${values.length} sample contact details from the starter are on the website.`;
}

/** The same form problem, however its message names the form's page. */
const formKey = (d: Diagnostic) => `${d.code}|${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}`;

/** What the Export dialog's one line counts of what Project health lists, beside the forms and sample details it shows itself. */
export interface HealthNotes {
  /** The search and sharing findings that keep the website from being found or shared (problems and warnings). */
  seo: number;
  /** Everything else Project health lists: the search audit's suggestions and the project's own diagnostics. */
  other: number;
  /** The project's own problems and warnings among `other`: worth checking before publishing, unlike a suggestion. */
  otherDue: number;
  /**
   * The sample content the website still shows (engine/sample-content.ts), counted apart from `other` as Project health
   * lists it apart: the author's to replace or keep, not a note about something wrong.
   */
  samples: number;
  /**
   * Project health opens at Search & AI readiness: it holds what the line leads with, or all there is. A problem or
   * warning of the project's own comes first, in the summary above it, so the dialog opens there instead.
   */
  atSeo: boolean;
}

/**
 * Count what Project health lists for the Export dialog's line, each once: a diagnostic that is also a search finding
 * is counted with the search findings, a form the dialog already names (`shown`) is not counted again, and conflicts
 * and links to drafts (which stop the export, and the dialog lists) are left out.
 */
export function healthNotes({ seo, diagnostics, shown }: { seo: readonly SeoFinding[]; diagnostics: readonly Diagnostic[]; shown: readonly Diagnostic[] }): HealthNotes {
  const seoKeys = new Set(seo.map(diagnosticKey));
  const shownKeys = new Set(shown.map(formKey));
  // Links to drafts the dialog lists itself, above the export they stop.
  const listed = diagnostics.filter((d) => d.code !== 'CONFLICT' && d.code !== 'LINK_TO_DRAFT' && !seoKeys.has(diagnosticKey(d)) && !shownKeys.has(formKey(d)));
  const rest = listed.filter((d) => !isSampleFinding(d));
  const due = seo.filter((f) => f.severity !== 'info').length;
  const restDue = rest.filter((d) => d.severity !== 'info');
  return { seo: due, other: seo.length - due + rest.length, otherDue: restDue.length, samples: listed.length - rest.length, atSeo: !restDue.length && (due > 0 || rest.length === 0) };
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "105 sample items to replace or keep.": the sample content the website still shows, as Project health counts it. */
export function sampleItemsText(n: number): string {
  return n ? `${count(n, 'sample item')} to replace or keep.` : '';
}

/** "2 search and sharing suggestions and 3 more notes.", or whichever of them there are; empty when there are none. */
export function healthNotesText({ seo, other }: Pick<HealthNotes, 'seo' | 'other'>): string {
  const lead = seo ? count(seo, 'search and sharing suggestion') : '';
  const rest = other ? `${other} ${seo ? 'more ' : ''}${other === 1 ? 'note' : 'notes'}` : '';
  return lead || rest ? `${joinAnd([lead, rest].filter(Boolean))}.` : '';
}

/**
 * What the Export dialog still listed to fix when an export started, beside the export's own notes, in the dialog's
 * words: the sample contact details left to review, and the search and sharing findings and the project's own problems
 * and warnings in Project health. Suggestions are not something to fix, so an export's result says "Nothing to fix."
 * over them, and only when this is empty.
 */
export function dialogFixes(listed: { samples: string[]; seo: number; other?: number; content?: number }): string[] {
  return dialogFixLines(listed).map((l) => l.text);
}

/**
 * One of the lines an export's result lists of what is still to check (dialogFixLines): the starter's sample contact
 * details (a warning: visitors who use them reach no one), the search and sharing findings, the project's own notes, or
 * the sample content still on the website, each leading to where it is dealt with.
 */
export interface FixLine {
  kind: 'contacts' | 'seo' | 'notes' | 'samples';
  text: string;
}

/** dialogFixes, each line with what it is about. */
export function dialogFixLines({ samples, seo, other = 0, content = 0 }: { samples: string[]; seo: number; other?: number; content?: number }): FixLine[] {
  const inHealth = (n: number) => (n === 1 ? 'is' : 'are') + ' in Project health.';
  return [
    ...(samples.length ? [{ kind: 'contacts' as const, text: sampleContactsLine(samples) }] : []),
    ...(seo ? [{ kind: 'seo' as const, text: `${count(seo, 'search and sharing suggestion')} ${inHealth(seo)}` }] : []),
    ...(other ? [{ kind: 'notes' as const, text: `${count(other, 'note')} to check ${inHealth(other)}` }] : []),
    // Sample content last, in the words Project health and the status bar count it in.
    ...(content ? [{ kind: 'samples' as const, text: `${count(content, 'sample item')} to replace or keep ${inHealth(content)}` }] : [])
  ];
}

/** What a website export says it published: "3 pages", "3 pages and 3 entries from Posts", as the dialog counts them. */
export function exportedCounts(pages: number, entries: SiteEntry[]): string {
  return `${pages} page${pages === 1 ? '' : 's'}${entries.length ? ` and ${entryCounts(entries, 'entry')}` : ''}`;
}

/**
 * Whether an export's result may say "Nothing to fix.": it finished with no notes, the dialog listed nothing to fix, no
 * edit saved while it was built is missing from it (#1892), and its browser check left no page unchecked or showing an
 * error page (#1890).
 */
export function nothingToFix(result: { ok: boolean; warnings: string[]; fixesListed?: readonly unknown[]; laterEdits?: true; browserCheck?: ExportBrowserCheck }): boolean {
  return result.ok && !result.warnings.length && !result.fixesListed?.length && !result.laterEdits && !browserCheckOpen(result.browserCheck);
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
    const shows = `${failed.length === 1 ? '1 page shows' : `${failed.length} pages show`} an error page in a browser, so visitors would see it. Fix ${failed.length === 1 ? 'it' : 'them'}, then export again.`;
    return unchecked.length ? `${shows} ${pagesCount(unchecked.length)} still ${unchecked.length === 1 ? 'hasn’t' : 'haven’t'} been checked.` : shows;
  }
  if (!unchecked.length) return total === 1 ? 'The page has now been checked in a browser.' : `All ${total} pages have now been checked in a browser.`;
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
  const steps = [...(zip ? ['unzip the file'] : []), check.nodeServer ? 'start the server as its README.md says' : `serve the ${zip ? 'unzipped ' : ''}folder from a web server${check.basePath ? ` at ${check.basePath}/` : ''}`].join(', ');
  const open = check.unchecked.length === 1 ? 'open the page’s path after the server’s address in a browser to check that it shows its content' : 'open each page’s path after the server’s address in a browser to check that it shows its content';
  return `${steps.charAt(0).toUpperCase()}${steps.slice(1)}, then ${open}.`;
}

/**
 * The page a failed website export names as the one it was building, the author's way back to fix it: the page the
 * failure identified (`pageId`), while the project still has it, else, for a result that names none, the one page
 * whose address the message names in brackets. The build names a page at its address on the website, under the site's public address path, so only the
 * id finds it there (#1851).
 */
export function failedExportPage(result: { ok: boolean; message?: string; pageId?: string; layout?: ExportLayoutTarget }, pages: Record<string, PageDoc>): PageDoc | null {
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
export function failedExportLayout(result: { ok: boolean; layout?: ExportLayoutTarget }, state: ProjectState): (ExportLayoutTarget & { label: string }) | null {
  const target = result.ok ? undefined : result.layout;
  if (!target || !Object.hasOwn(state.collections ?? {}, target.collectionId)) return null;
  const settings = state.collections[target.collectionId].settings;
  if (target.archive) return settings.archiveTemplate && hasArchivePages(settings) ? { ...target, label: `${settings.name} index layout` } : null;
  return sampleEntries(state, target.collectionId).some((e) => e.id === target.entryId) ? { ...target, label: `${settings.name} layout` } : null;
}

/**
 * What the complete editable project carries that the website keeps back (#2140), said on its card before it is
 * exported: draft pages and entries, library files nothing in the project's documents uses (code of the author's
 * own may still use one by its path), and the originals cropped or rotated images keep. Null when it carries none.
 */
export function editableExtrasText(state: ProjectState, assetUsage: Readonly<Record<string, number>> | undefined): string | null {
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  const draftPages = Object.values(state.pages).filter((p) => p.draft).length;
  const draftEntries = Object.values(state.collections ?? {}).reduce((n, c) => n + Object.values(c.entries).filter((e) => isDraftEntry(e)).length, 0);
  const assets = Object.values(state.assets.assets);
  // A font is used by the styles, by its family, which no count of uses sees.
  // Uses not counted yet are none known.
  const unused = assetUsage ? assets.filter((a) => a.kind !== 'font' && !(assetUsage[a.id] > 0)).length : 0;
  const originals = assets.filter((a) => !!a.edit).length;
  const parts = [...count(draftPages, 'draft page', 'draft pages'), ...count(draftEntries, 'draft entry', 'draft entries'), ...count(unused, 'unused library file', 'unused library files'), ...(originals ? [`the original${originals === 1 ? '' : 's'} of ${originals} cropped or rotated image${originals === 1 ? '' : 's'}`] : [])];
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Also includes ${list}.`;
}

/** What the Publish dialog lists to check before publishing, counted by kind, for its one folded line. */
export interface PublishChecks {
  /** Forms on the website visitors cannot send. */
  forms: number;
  /** The starter's sample contact details still on the website, not kept on purpose. */
  sampleContacts: number;
  /** A Site search visitors can't use. */
  search: boolean;
  /** Code component properties using a local address no visitor can reach (#3042). */
  localUrls?: number;
  /** Header notices past their end date. */
  notices: number;
  /** Collections whose source's last sync failed (#2812). */
  sourceSyncs: number;
  /** Open tasks on the project's to-do list. */
  tasks: number;
  /** Search and sharing suggestions, other notes, and sample items, as Project health counts them. */
  seo: number;
  other: number;
  samples: number;
}

/**
 * The folded summary of what to check before publishing: a lead sentence for what matters most (what keeps visitors
 * from reaching the author, else the first thing listed), and the rest counted on a quieter line. `kinds` is how many
 * kinds there are; `text` is both, for a reader that takes one line.
 */
export function publishChecksText(c: PublishChecks): { kinds: number; lead: string; also: string[]; text: string; reach: boolean } {
  const reach = [c.forms ? `${count(c.forms, 'form')} visitors can’t send yet` : '', c.sampleContacts ? `${count(c.sampleContacts, 'contact detail')} ${c.sampleContacts === 1 ? 'is' : 'are'} still from the starter` : '', c.search ? 'site search doesn’t work yet' : '', c.localUrls ? `${c.localUrls === 1 ? '1 code component setting uses a local address' : `${c.localUrls} code component settings use local addresses`} visitors can’t reach` : ''].filter(Boolean);
  const rest = [c.sourceSyncs ? count(c.sourceSyncs, 'failed source sync') : '', c.notices ? count(c.notices, 'expired header notice') : '', c.tasks ? count(c.tasks, 'open task') : '', c.seo ? count(c.seo, 'search suggestion') : '', c.other ? count(c.other, 'note') : '', c.samples ? `${count(c.samples, 'sample item')} to replace or keep` : ''].filter(Boolean);
  const head = reach.length ? joinAnd(reach) : (rest[0] ?? '');
  const also = reach.length ? rest : rest.slice(1);
  const lead = head ? `${head[0].toUpperCase()}${head.slice(1)}.` : '';
  return { kinds: reach.length + rest.length, lead, also, text: [lead, also.length ? `Also ${joinAnd(also)}.` : ''].filter(Boolean).join(' '), reach: reach.length > 0 };
}
