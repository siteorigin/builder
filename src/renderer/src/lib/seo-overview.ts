/**
 * The SEO view's overview (#707): where every page and collection entry stands in search results and link previews,
 * one row per document the view lists, drafts included. The SEO audit (pipeline/seo-audit.ts) reports by finding and
 * judges only what the website publishes; the overview gives every document a status of its own, from the same
 * metadata (the resolver) and the same rules (the length ranges and the duplicate key), so where both speak they agree.
 *
 * A published document search engines may list is judged as the audit judges it: its title or description is
 * missing, repeated or the wrong length exactly when the audit says so. Every other document (a draft, one off the
 * website, one hidden from search engines) is judged on its own words as they would read once listed: missing or the
 * wrong length as they stand, and repeated when a listed document already has the same words, which is what it would
 * compete with. Two such documents never count as repeating each other: neither is in search results.
 *
 * A document search engines can't list (a draft, one off the website, one hidden from them) is `excluded`: what its
 * words would need is still said on its row, but it is not counted among the documents with something to fix, since
 * nothing about it is wrong in search results today. Home hidden from search engines is the exception: that is the
 * problem itself.
 */
import type { EffectiveSeo, SeoSubject } from '@shared/seo';
import { seoText } from '@shared/seo';
import { lengthStatus, serpLength } from '@shared/serp';
import type { ProjectState } from '@shared/types';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { readableState } from '@pipeline/seo-audit';
import { SEO_DESCRIPTION_RANGE, SEO_TITLE_RANGE, seoDuplicateKey } from '@pipeline/seo-rules';
import { archiveOwnDescription, seoDocuments, seoSubjectKey, type SeoViewSubject } from './seo-view';
import type { ArchivePage } from '@shared/archives';
import { auditOnce } from './seo-health';
import { ownSettings } from './seo-preview';
import { siteDescriptionIn } from '@shared/site-text';

/** How a title or description measures up: none at all, shorter or longer than reads well, or within the range. */
export type SeoTextStatus = 'missing' | 'short' | 'long' | 'good';

/** A document's sharing image: its own, its featured image (an entry), the site's, none, or one gone from the library. */
export type SeoImageStatus = 'own' | 'featured' | 'site' | 'none' | 'gone';

/** What the overview says of a document's title or description. */
export interface SeoOverviewText {
  /** The words as search results show them, with every fallback applied; empty when there are none. */
  text: string;
  chars: number;
  status: SeoTextStatus;
  /** Whether the words are a fallback (a page's default title, the site's description, an entry's excerpt). */
  fallback: boolean;
  /**
   * Where fallback words come from: the document's name, the site's description, an entry's excerpt, or a sentence
   * the website writes for an archive (naming it, its collection and the site).
   */
  from?: 'name' | 'site' | 'excerpt' | 'written';
  /** How many other documents search engines may list have the same words in the same language. */
  duplicates: number;
  /** Those documents by name, in the view's order, for a document's findings to say which they are. */
  peers: string[];
}

/** Something that keeps a document from reading well in search results or when shared. */
export type SeoOverviewProblem =
  | 'title-missing'
  | 'title-duplicate'
  | 'title-length'
  | 'description-missing'
  | 'description-duplicate'
  | 'description-length'
  | 'image-missing'
  | 'home-hidden'
  /** A collection's index lists no published entries (the audit's SEO_ARCHIVE_EMPTY). */
  | 'archive-empty'
  /** No link on the rest of the site leads to the collection (the audit's SEO_ARCHIVE_UNLINKED). */
  | 'archive-unlinked';

export interface SeoOverviewRow {
  subject: SeoViewSubject;
  /** Tells rows apart, as the SEO view's list does (seoSubjectKey). */
  key: string;
  /** The document as the author knows it: a page's or entry's own title. */
  name: string;
  /** Where it is published: `/` for Home, else its route. */
  address: string;
  /** The collection an entry or archive belongs to, by name; empty for a page. */
  collection: string;
  home: boolean;
  draft: boolean;
  /** It asks search engines not to list it. */
  noindex: boolean;
  /** It is on the website and search engines may list it: a document the audit judges. */
  listed: boolean;
  title: SeoOverviewText;
  description: SeoOverviewText;
  image: SeoImageStatus;
  problems: SeoOverviewProblem[];
  /**
   * The most its problems ask: `warning` (missing, repeated, no image, Home hidden), `note` (only a length), else
   * `ok`; `excluded` for a document search engines can't list, whatever its words would need once they can.
   */
  level: SeoOverviewLevel;
}

const WARNINGS: ReadonlySet<SeoOverviewProblem> = new Set([
  'title-missing',
  'title-duplicate',
  'description-missing',
  'description-duplicate',
  'image-missing',
  'home-hidden',
  'archive-empty',
  'archive-unlinked'
]);

/** The audit's findings about a collection's index, as the problems the overview names them by. */
const ARCHIVE_FINDINGS: Readonly<Record<string, SeoOverviewProblem>> = {
  SEO_ARCHIVE_EMPTY: 'archive-empty',
  SEO_ARCHIVE_UNLINKED: 'archive-unlinked'
};

const levelOf = (problems: readonly SeoOverviewProblem[], listed: boolean): SeoOverviewLevel =>
  problems.includes('home-hidden')
    ? 'warning'
    : !listed
      ? 'excluded'
      : problems.some((p) => WARNINGS.has(p))
        ? 'warning'
        : problems.length
          ? 'note'
          : 'ok';
export type SeoOverviewLevel = 'warning' | 'note' | 'ok' | 'excluded';
const LEVEL_RANK: Record<SeoOverviewLevel, number> = { warning: 0, note: 1, ok: 2, excluded: 3 };

/** A title's or description's words as search results show them, and how their length measures up. */
export function seoTextStatus(value: string, field: 'title' | 'description'): Pick<SeoOverviewText, 'text' | 'chars' | 'status'> {
  const text = seoText(value);
  const length = serpLength(text);
  const range = field === 'title' ? SEO_TITLE_RANGE : SEO_DESCRIPTION_RANGE;
  return { text, chars: length.chars, status: !length.chars ? 'missing' : lengthStatus(range, length) };
}

function imageStatus(meta: Pick<EffectiveSeo, 'imageSource' | 'image'>): SeoImageStatus {
  if (meta.imageSource === 'none') return 'none';
  return meta.image ? meta.imageSource : 'gone';
}

/**
 * Every document the SEO view lists with where it stands, the ones with the most to fix first (a warning, then only a
 * note, then nothing), each level in the view's own order: the pages in page order, then each collection's entries.
 * A record too damaged to read (a page with no address, written by hand) is left out, as the audit leaves it out:
 * Project health reports it.
 */
export function seoOverview(project: ProjectState): SeoOverviewRow[] {
  const state = readableState(project);
  const resolver = createSeoResolver(state);
  // A draft the audit never reads may hold a value damaged by hand that the resolver can't read: it is left out, and
  // never takes the rest of the overview with it.
  const resolve = (subject: SeoSubject): EffectiveSeo | null => {
    try {
      return resolver.resolve(subject);
    } catch {
      return null;
    }
  };
  // The documents search engines may list, as the audit's duplicate rule groups them.
  const counts = { title: new Map<string, number>(), description: new Map<string, number>() };
  for (const d of resolver.published())
    if (d.visibility.indexable)
      for (const field of ['title', 'description'] as const) {
        const key = seoDuplicateKey(d, field);
        if (key) counts[field].set(key, (counts[field].get(key) ?? 0) + 1);
      }

  const rows: SeoOverviewRow[] = [];
  // Each row's duplicate keys, to name the listed documents it shares words with once every row is known.
  const keys = new Map<SeoOverviewRow, { title: string | null; description: string | null }>();
  const seen = new Set<string>();
  for (const group of seoDocuments(state))
    for (const doc of group.documents) {
      // Once each, however often a hand-edited entry order names it.
      if (seen.has(doc.key)) continue;
      seen.add(doc.key);
      if (doc.subject.kind === 'archive') {
        if (doc.archive) rows.push(archiveRow(project, state, doc.subject, doc.archive, doc.title, group.label));
        continue;
      }
      const meta = resolve(doc.subject);
      if (!meta) continue;
      const listed = meta.visibility.website && meta.visibility.indexable;
      const own = ownSettings(state, doc.subject);
      const field = (f: 'title' | 'description'): SeoOverviewText => {
        const key = seoDuplicateKey(meta, f);
        const same = key ? (counts[f].get(key) ?? 0) : 0;
        // A listed document is counted among its own peers; any other is not one of them.
        const from = own[f]
          ? undefined
          : f === 'title'
            ? 'name'
            : doc.subject.kind === 'entry' && entryExcerpt(state, doc.subject)
              ? 'excerpt'
              : 'site';
        return { ...seoTextStatus(meta[f], f), fallback: !own[f], from, duplicates: listed ? Math.max(0, same - 1) : same, peers: [] };
      };
      const title = field('title');
      const description = field('description');
      const image = imageStatus(meta);
      const problems: SeoOverviewProblem[] = [];
      for (const [f, t] of [
        ['title', title],
        ['description', description]
      ] as const) {
        if (t.status === 'missing') {
          problems.push(`${f}-missing`);
          continue;
        }
        if (t.duplicates > 0) problems.push(`${f}-duplicate`);
        if (t.status !== 'good') problems.push(`${f}-length`);
      }
      if (image === 'none' || image === 'gone') problems.push('image-missing');
      if (doc.home && meta.noindex) problems.push('home-hidden');
      const row: SeoOverviewRow = {
        subject: doc.subject,
        key: doc.key,
        name: doc.title,
        address: doc.address,
        collection: group.id === 'pages' ? '' : group.label,
        home: doc.home,
        draft: doc.draft,
        noindex: meta.noindex,
        listed,
        title,
        description,
        image,
        problems,
        level: levelOf(problems, listed)
      };
      rows.push(row);
      keys.set(row, { title: seoDuplicateKey(meta, 'title') || null, description: seoDuplicateKey(meta, 'description') || null });
    }
  for (const row of rows)
    for (const f of ['title', 'description'] as const) {
      const key = keys.get(row)?.[f];
      if (row[f].duplicates > 0 && key)
        row[f].peers = rows.filter((o) => o !== row && o.listed && keys.get(o)?.[f] === key).map((o) => o.name);
    }
  // A stable sort: each level keeps the view's order.
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => LEVEL_RANK[a.row.level] - LEVEL_RANK[b.row.level] || a.i - b.i)
    .map(({ row }) => row);
}

/** The overview's rows with something to fix, in the same order: never one search engines can't list. */
export const seoOverviewProblems = (rows: readonly SeoOverviewRow[]): SeoOverviewRow[] =>
  rows.filter((r) => r.level === 'warning' || r.level === 'note');

/**
 * A collection's index or a category's or tag's archive as the overview lists it, judged on what its first page says
 * (the rest of its series says the same). The audit judges no archive's words, so neither is ever counted as repeated:
 * a length is a note, a missing sharing image a warning as on every row, and what the audit finds about a collection's
 * index (nothing published to list, nothing linking to it) is its index's warning.
 */
function archiveRow(
  project: ProjectState,
  state: ProjectState,
  subject: Extract<SeoViewSubject, { kind: 'archive' }>,
  archive: ArchivePage,
  name: string,
  collection: string
): SeoOverviewRow {
  const meta = archiveMetadata(state, archive);
  const ownDescription = !!archiveOwnDescription(state, subject);
  const title: SeoOverviewText = { ...seoTextStatus(meta.title, 'title'), fallback: true, from: 'name', duplicates: 0, peers: [] };
  const description: SeoOverviewText = {
    ...seoTextStatus(meta.description, 'description'),
    fallback: !ownDescription,
    from: ownDescription ? undefined : !subject.term && seoText(siteDescriptionIn(state.site, meta.language)) ? 'site' : 'written',
    duplicates: 0,
    peers: []
  };
  const image = imageStatus(meta);
  const problems: SeoOverviewProblem[] = [];
  for (const [f, t] of [
    ['title', title],
    ['description', description]
  ] as const)
    if (t.status === 'missing') problems.push(`${f}-missing`);
    else if (t.status !== 'good') problems.push(`${f}-length`);
  if (image === 'none' || image === 'gone') problems.push('image-missing');
  if (!subject.term) {
    const audit = auditOnce(project);
    if (audit.ok)
      for (const f of audit.findings) {
        const problem = ARCHIVE_FINDINGS[f.code];
        if (problem && f.owner?.kind === 'collection' && f.owner.id === subject.collectionId && !problems.includes(problem))
          problems.push(problem);
      }
  }
  return {
    subject,
    key: seoSubjectKey(subject),
    name,
    address: archive.route,
    collection,
    home: false,
    draft: false,
    noindex: meta.noindex,
    listed: meta.visibility.website && meta.visibility.indexable,
    title,
    description,
    image,
    problems,
    level: levelOf(problems, meta.visibility.website && meta.visibility.indexable)
  };
}

/** Whether an entry has an excerpt of its own, which a post's description falls back to before the site's. */
function entryExcerpt(state: ProjectState, subject: Extract<SeoSubject, { kind: 'entry' }>): boolean {
  const collection = Object.hasOwn(state.collections, subject.collectionId) ? state.collections[subject.collectionId] : undefined;
  const entry = collection && Object.hasOwn(collection.entries, subject.entryId) ? collection.entries[subject.entryId] : undefined;
  return typeof entry?.excerpt === 'string' && entry.excerpt.trim() !== '';
}

const overviews = new WeakMap<ProjectState, SeoOverviewRow[]>();

/** Told of every overview worked out, for the editor's timing marks (lib/perf-panels.tsx); unset otherwise. */
let countOverview: (() => void) | null = null;
export function countSeoOverviews(count: typeof countOverview): void {
  countOverview = count;
}

/** The overview of one saved project state, worked out once: a saved state is never changed, only replaced. */
export function seoOverviewOnce(state: ProjectState): SeoOverviewRow[] {
  let rows = overviews.get(state);
  if (!rows) {
    countOverview?.();
    overviews.set(state, (rows = seoOverview(state)));
  }
  return rows;
}
