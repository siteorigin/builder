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
 *
 * Whatever else the audit warns of about one page or post (its canonical URL, its page type's details, a link on it,
 * nothing linking to it) is that document's warning here too (#4109), whether or not search engines may list it, so
 * the view never calls a document fine while Project health lists a warning about it.
 */
import type { EffectiveSeo, SeoFinding, SeoSubject } from '@shared/seo';
import { seoText } from '@shared/seo';
import { lengthStatus, serpLength } from '@shared/serp';
import type { ProjectState } from '@shared/types';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { readableState } from '@pipeline/seo-audit';
import {
  type DescriptionCandidate,
  descriptionCandidate,
  descriptionRepeats,
  listedIndexes,
  SEO_DESCRIPTION_RANGE,
  SEO_TITLE_RANGE,
  seoDocumentId,
  seoDuplicateKey
} from '@pipeline/seo-rules';
import { seoDocuments, seoSubjectKey, type SeoViewSubject } from './seo-view';
import type { ArchivePage } from '@shared/archives';
import { auditOnce, needsFixing } from './seo-health';
import { ownSettings } from './seo-preview';

/** How a title or description measures up: none at all, shorter or longer than reads well, or within the range. */
export type SeoTextStatus = 'missing' | 'short' | 'long' | 'good';

/**
 * A document's sharing image: its own, its featured image (an entry), a record's picture field in its place, the
 * site's, none, or one gone from the library.
 */
export type SeoImageStatus = 'own' | 'featured' | 'field' | 'site' | 'none' | 'gone';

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
  /**
   * How many other documents search engines may list have the same words in the same language. A description counts
   * them as the audit does (descriptionRepeats): Home showing the site's description repeats none, and words written
   * for a document never repeat a document left to the site's description, which is the one at fault.
   */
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
  /** Not Home, with no description of its own, it shows the site's, which another listed document shows too (#4212). */
  | 'description-inherited'
  | 'description-length'
  | 'image-missing'
  | 'home-hidden'
  /** A collection's index lists no published entries (the audit's SEO_ARCHIVE_EMPTY). */
  | 'archive-empty'
  /** No link on the rest of the site leads to the collection (the audit's SEO_ARCHIVE_UNLINKED). */
  | 'archive-unlinked'
  /** Its canonical URL sends search engines wrong (the audit's SEO_CANONICAL_* findings, #4109). */
  | 'canonical'
  /** Its page type's details can't all be used (the audit's SEO_PAGE_STRUCTURED_DATA_* findings). */
  | 'structured-data'
  /** Any other warning the audit makes about it alone: a link on it, nothing linking to it, a heading level skipped. */
  | 'readiness';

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
   * The audit's warnings about this document that the overview doesn't work out itself, as Project health lists them:
   * the ones behind `canonical`, `structured-data` and `readiness`. Empty for an archive, whose own are its problems.
   */
  findings: SeoFinding[];
  /**
   * The most its problems ask: `warning` (missing, repeated, no image, Home hidden, a warning of the audit's), `note`
   * (only a length), else `ok`; `excluded` for a document search engines can't list, whatever its words would need
   * once they can, unless Home is hidden or the audit warns of it (ALWAYS_WARNINGS).
   */
  level: SeoOverviewLevel;
}

const WARNINGS: ReadonlySet<SeoOverviewProblem> = new Set([
  'title-missing',
  'title-duplicate',
  'description-missing',
  'description-duplicate',
  'description-inherited',
  'image-missing',
  'home-hidden',
  'archive-empty',
  'archive-unlinked',
  'canonical',
  'structured-data',
  'readiness'
]);

/**
 * The problems the audit finds that are warnings whatever search engines are told of the document: Home hidden, and
 * what the audit itself warns of, since Project health lists it as a warning however the document is listed.
 */
export const ALWAYS_WARNINGS: ReadonlySet<SeoOverviewProblem> = new Set(['home-hidden', 'canonical', 'structured-data', 'readiness']);

/**
 * The audit's findings about a page or post that the overview works out itself, from the same rules. A missing sharing
 * image is one of them only while search engines may list the document (see IMAGE_FINDING).
 */
const OWN_FINDINGS = /^SEO_(TITLE|DESCRIPTION)_|^SEO_HOME_NOINDEX$/;
/**
 * The audit warns of a document's own sharing image gone from the library whether or not search engines may list it.
 * On a listed document that is the overview's own `image-missing` warning; on one they can't list, where the overview's
 * is only a note, the audit's warning takes its place.
 */
const IMAGE_FINDING = 'SEO_SOCIAL_IMAGE_MISSING';

/** The problem an audit finding about one document is, among those the overview doesn't work out itself. */
export const auditProblem = (code: string): SeoOverviewProblem =>
  code.startsWith('SEO_CANONICAL_') ? 'canonical' : code.startsWith('SEO_PAGE_STRUCTURED_DATA_') ? 'structured-data' : 'readiness';

/**
 * The audit's warnings about each page and post, by the overview's row key, leaving out what the overview works out
 * itself. An entry is found by its collection where the finding says it, else by its id (unique across collections).
 */
function documentFindings(project: ProjectState): Map<string, SeoFinding[]> {
  const out = new Map<string, SeoFinding[]>();
  const audit = auditOnce(project);
  if (!audit.ok) return out;
  for (const f of audit.findings) {
    if (!needsFixing(f) || !f.owner || OWN_FINDINGS.test(f.code)) continue;
    let key: string | null = null;
    if (f.owner.kind === 'page') key = `page:${f.owner.id}`;
    else if (f.owner.kind === 'entry') {
      const id = f.owner.id;
      const collectionId =
        f.destination?.kind === 'entry' && f.destination.entryId === id
          ? f.destination.collectionId
          : Object.values(project.collections ?? {}).find((c) => c?.entries && Object.hasOwn(c.entries, id))?.settings.id;
      if (collectionId) key = `entry:${collectionId}:${id}`;
    }
    if (!key) continue;
    const list = out.get(key);
    if (list) list.push(f);
    else out.set(key, [f]);
  }
  return out;
}

/** The audit's findings about a collection's index, as the problems the overview names them by. */
const ARCHIVE_FINDINGS: Readonly<Record<string, SeoOverviewProblem>> = {
  SEO_ARCHIVE_EMPTY: 'archive-empty',
  SEO_ARCHIVE_UNLINKED: 'archive-unlinked'
};

const levelOf = (problems: readonly SeoOverviewProblem[], listed: boolean): SeoOverviewLevel =>
  problems.some((p) => ALWAYS_WARNINGS.has(p))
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
  // The documents search engines may list, as the audit's duplicate rules weigh them: titles by how many share each,
  // descriptions by who repeats whom, the collections' indexes among them.
  const listedDocs = resolver.published().filter((d) => d.visibility.indexable);
  const titles = new Map<string, number>();
  for (const d of listedDocs) {
    const key = seoDuplicateKey(d, 'title');
    if (key) titles.set(key, (titles.get(key) ?? 0) + 1);
  }
  const repeats = descriptionRepeats(
    [...listedDocs, ...listedIndexes(state)].map((d) => descriptionCandidate(state, seoDocumentId(d.subject), d))
  );
  const audited = documentFindings(project);
  /** The listed documents a description repeats, by key, to name once every row is known. */
  const describedLike = new Map<SeoOverviewRow, Set<string>>();

  const rows: SeoOverviewRow[] = [];
  // Each row's title key, to name the listed documents it shares a title with once every row is known.
  const keys = new Map<SeoOverviewRow, string | null>();
  const seen = new Set<string>();
  for (const group of seoDocuments(state))
    for (const doc of group.documents) {
      // Once each, however often a hand-edited entry order names it.
      if (seen.has(doc.key)) continue;
      seen.add(doc.key);
      if (doc.subject.kind === 'archive') {
        if (!doc.archive) continue;
        const { row, like } = archiveRow(project, state, doc.subject, doc.archive, doc.title, group.label, repeats);
        rows.push(row);
        describedLike.set(row, new Set(like.map((p) => p.id)));
        continue;
      }
      const meta = resolve(doc.subject);
      if (!meta) continue;
      const listed = meta.visibility.website && meta.visibility.indexable;
      const own = ownSettings(state, doc.subject);
      const key = seoDuplicateKey(meta, 'title');
      const same = key ? (titles.get(key) ?? 0) : 0;
      // A listed document is counted among its own peers; any other is not one of them.
      const title: SeoOverviewText = {
        ...seoTextStatus(meta.title, 'title'),
        fallback: !own.title,
        from: own.title ? undefined : 'name',
        duplicates: listed ? Math.max(0, same - 1) : same,
        peers: []
      };
      const like = repeats(descriptionCandidate(state, seoDocumentId(meta.subject), meta));
      const description = describedText(meta, like.length);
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
        if (t.duplicates > 0) problems.push(f === 'description' && t.from === 'site' ? 'description-inherited' : `${f}-duplicate`);
        if (t.status !== 'good') problems.push(`${f}-length`);
      }
      if (image === 'none' || image === 'gone') problems.push('image-missing');
      if (doc.home && meta.noindex) problems.push('home-hidden');
      const findings = (audited.get(doc.key) ?? []).filter((f) => !(listed && f.code === IMAGE_FINDING));
      const imageAt = findings.some((f) => f.code === IMAGE_FINDING) ? problems.indexOf('image-missing') : -1;
      if (imageAt >= 0) problems.splice(imageAt, 1);
      for (const f of findings) {
        const problem = auditProblem(f.code);
        if (!problems.includes(problem)) problems.push(problem);
      }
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
        findings,
        level: levelOf(problems, listed)
      };
      rows.push(row);
      keys.set(row, seoDuplicateKey(meta, 'title') || null);
      describedLike.set(row, new Set(like.map((p) => p.id)));
    }
  for (const row of rows) {
    const key = keys.get(row);
    if (row.title.duplicates > 0 && key)
      row.title.peers = rows.filter((o) => o !== row && o.listed && keys.get(o) === key).map((o) => o.name);
    const like = describedLike.get(row);
    if (row.description.duplicates > 0 && like) row.description.peers = rows.filter((o) => o !== row && like.has(o.key)).map((o) => o.name);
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

/** A description as the overview says it: its words, where they come from, and how many listed documents they repeat. */
function describedText(meta: Pick<EffectiveSeo, 'description' | 'descriptionSource'>, duplicates: number): SeoOverviewText {
  const from = meta.descriptionSource === 'own' ? undefined : meta.descriptionSource;
  return { ...seoTextStatus(meta.description, 'description'), fallback: !!from, from, duplicates, peers: [] };
}

/**
 * A collection's index or a category's or tag's archive as the overview lists it, judged on what its first page says
 * (the rest of its series says the same), with the listed documents its description repeats. A collection's index is
 * judged on its description as a page is, since it can show the site's (#4212); a term's archive is never counted as
 * repeated, and no archive's title is. A length is a note, a missing sharing image a warning as on every row, and what
 * the audit finds about a collection's index (nothing published to list, nothing linking to it) is its index's warning.
 */
function archiveRow(
  project: ProjectState,
  state: ProjectState,
  subject: Extract<SeoViewSubject, { kind: 'archive' }>,
  archive: ArchivePage,
  name: string,
  collection: string,
  repeats: (d: DescriptionCandidate) => DescriptionCandidate[]
): { row: SeoOverviewRow; like: DescriptionCandidate[] } {
  const meta = archiveMetadata(state, archive);
  const like = subject.term ? [] : repeats(descriptionCandidate(state, seoDocumentId(meta.subject), meta));
  const title: SeoOverviewText = { ...seoTextStatus(meta.title, 'title'), fallback: true, from: 'name', duplicates: 0, peers: [] };
  const description = describedText(meta, like.length);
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
    if (f === 'description' && t.duplicates > 0) problems.push(t.from === 'site' ? 'description-inherited' : 'description-duplicate');
    if (t.status !== 'good') problems.push(`${f}-length`);
  }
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
  const row: SeoOverviewRow = {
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
    findings: [],
    level: levelOf(problems, meta.visibility.website && meta.visibility.indexable)
  };
  return { row, like };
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
