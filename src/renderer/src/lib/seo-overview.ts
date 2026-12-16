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
import type { ArchiveSeo, EffectiveSeo, SeoFinding, SeoSubject } from '@shared/seo';
import { seoText } from '@shared/seo';
import { lengthStatus, rangeFor, serpLength, serpSnippet, type SerpDevice } from '@shared/serp';
import type { ProjectState } from '@shared/types';
import { archiveMetadata, createSeoResolver } from '@generator/seo-metadata';
import { readableState } from '@pipeline/seo-audit';
import {
  archiveNaming,
  type DescriptionCandidate,
  descriptionCandidate,
  descriptionRepeats,
  listedArchives,
  SEO_DESCRIPTION_RANGE,
  SEO_TITLE_RANGE,
  seoDocumentId,
  titleRepeats
} from '@pipeline/seo-rules';
import { seoDocuments, seoSubjectKey, type SeoViewSubject } from './seo-view';
import { isIndexArchive, ownArchiveTitle, type ArchivePage } from '@shared/archives';
import { auditForHealth, needsFixing, type SeoAuditResult } from './seo-health';
import { cutDevices, ownSettings, resultDate, type DocumentPreview } from './seo-preview';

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
  /**
   * Which devices' results likely cut it short, as its length meter has it, for words longer than read well: narrow
   * letters can be long and still fit, which is none of them (#5702). Left out for any other length.
   */
  cutOn?: SerpDevice[];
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
  /**
   * Those documents by name, in the view's order, for a document's findings to say which they are. A title's archives say
   * what they are too (“Print (category in Work)”): they often have the name of the document they repeat.
   */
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
  /** An entry out of drafts, left out of the website until its scheduled time (SeoDocument's `scheduled`). */
  scheduled?: boolean;
  /** A scheduled entry's stored time (SeoDocument's `publishAt`). */
  publishAt?: string;
  /** It asks search engines not to list it. */
  noindex: boolean;
  /** It is on the website and search engines may list it: a document the audit judges. */
  listed: boolean;
  title: SeoOverviewText;
  description: SeoOverviewText;
  image: SeoImageStatus;
  /** The sharing image's asset, when the library has it as a picture: what the overview shows in its place. */
  imageId: string | null;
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
function documentFindings(project: ProjectState, audit: SeoAuditResult): Map<string, SeoFinding[]> {
  const out = new Map<string, SeoFinding[]>();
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

const RANGES = { title: SEO_TITLE_RANGE, description: SEO_DESCRIPTION_RANGE } as const;

/**
 * A title's or description's words as search results show them, and how their length measures up. `date` is what a
 * dated result opens its description with (resultDate), which takes some of its room.
 */
export function seoTextStatus(
  value: string,
  field: 'title' | 'description',
  date: string | null = null
): Pick<SeoOverviewText, 'text' | 'chars' | 'status' | 'cutOn'> {
  const text = seoText(value);
  const length = serpLength(text);
  const status = !length.chars ? 'missing' : lengthStatus(RANGES[field], length);
  if (status !== 'long') return { text, chars: length.chars, status };
  const serp = serpSnippet({ title: '', description: '', [field]: text, datePrefix: date ?? undefined });
  return { text, chars: length.chars, status, cutOn: cutDevices(serp, field) };
}

/** The devices a cut falls on, in words: "computers and phones". */
const onDevices = (cutOn: readonly SerpDevice[]) => cutOn.map((d) => (d === 'desktop' ? 'computers' : 'phones')).join(' and ');

/**
 * What a document's findings say of a title or description outside the length that reads well. A long one says whether
 * results likely cut it, and on which devices, so it agrees with the length meter under the field (#5702).
 */
export function lengthFinding(t: Pick<SeoOverviewText, 'text' | 'chars' | 'status' | 'cutOn'>, field: 'title' | 'description'): string {
  const at = `Its ${field === 'title' ? 'search title' : 'description'} is ${t.status === 'short' ? 'short' : 'long'} at ${t.chars} character${t.chars === 1 ? '' : 's'}`;
  if (t.status !== 'long') return `${at}.`;
  if (t.cutOn?.length) return `${at}, and may be cut on ${onDevices(t.cutOn)}.`;
  const reads = rangeFor(RANGES[field], serpLength(t.text));
  return `${at}. It fits in results, but ${reads.min} to ${reads.max} reads best.`;
}

/**
 * A row with its length findings measured on the words `preview` shows, as the meters under the fields are, so text
 * typed or refused and not saved never stands beside what is said of the saved words (#5702). The problems stay the
 * saved document's: a length typed back into range keeps its finding until it is saved.
 */
export function withShownLengths(r: SeoOverviewRow, preview: DocumentPreview | null): SeoOverviewRow {
  if (!preview) return r;
  const shown = (t: SeoOverviewText, field: 'title' | 'description'): SeoOverviewText => {
    const now = seoTextStatus(preview.meta[field], field, preview.date);
    return r.problems.includes(`${field}-length`) && (now.status === 'short' || now.status === 'long') ? { ...t, ...now } : t;
  };
  return { ...r, title: shown(r.title, 'title'), description: shown(r.description, 'description') };
}

/**
 * What the view says when nothing is to fix. Words in the length that reads well can still be too wide for results,
 * which their meter says: the all-clear says so too (#5702). A description cut on phones alone is the usual state of a
 * full one, so that is left to its meter.
 */
export function allClear(preview: DocumentPreview | null): string {
  const title = preview ? cutDevices(preview.serp, 'title') : [];
  const description = preview ? cutDevices(preview.serp, 'description') : [];
  const cuts = [
    ...(title.length ? [`its search title may be cut on ${onDevices(title)}`] : []),
    ...(description.includes('desktop') ? [`its description may be cut on ${onDevices(description)}`] : [])
  ];
  return cuts.length ? `Nothing to fix for search or sharing, though ${cuts.join(', and ')}.` : 'Nothing to fix for search or sharing.';
}

function imageStatus(meta: Pick<EffectiveSeo, 'imageSource' | 'image'>): SeoImageStatus {
  if (meta.imageSource === 'none') return 'none';
  return meta.image ? meta.imageSource : 'gone';
}

/**
 * Every document the SEO view lists with where it stands, the ones with the most to fix first (a warning, then only a
 * note, then nothing), each level in the view's own order: the pages in page order, then each collection's entries.
 * A record too damaged to read (a page with no address, written by hand) is left out, as the audit leaves it out:
 * Project health reports it. `audit` is the project's SEO audit as Project health has it (seo-health.ts), passed in where
 * it is already worked out (lib/seo-report.ts), so the overview and Project health read one answer.
 */
export function seoOverview(project: ProjectState, audit: SeoAuditResult = auditForHealth(project)): SeoOverviewRow[] {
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
  // descriptions by who repeats whom, the archives (for a description, the collections' indexes) among them.
  const listedDocs = resolver.published().filter((d) => d.visibility.indexable);
  const archives = listedArchives(state);
  const sameTitle = titleRepeats<EffectiveSeo | ArchiveSeo>([...listedDocs, ...archives]);
  const repeats = descriptionRepeats(
    [...listedDocs, ...archives.filter((a) => isIndexArchive(a.subject))].map((d) =>
      descriptionCandidate(state, seoDocumentId(d.subject), d)
    )
  );
  const audited = documentFindings(project, audit);
  /** The listed documents a description repeats, by key, to name once every row is known. */
  const describedLike = new Map<SeoOverviewRow, Set<string>>();

  const rows: SeoOverviewRow[] = [];
  /** The listed documents a title repeats, to name once every row is known. */
  const titledLike = new Map<SeoOverviewRow, Array<EffectiveSeo | ArchiveSeo>>();
  const seen = new Set<string>();
  for (const group of seoDocuments(state))
    for (const doc of group.documents) {
      // Once each, however often a hand-edited entry order names it.
      if (seen.has(doc.key)) continue;
      seen.add(doc.key);
      if (doc.subject.kind === 'archive') {
        if (!doc.archive) continue;
        const { row, like, same } = archiveRow(audit, state, doc.subject, doc.archive, doc.title, group.label, repeats, sameTitle);
        rows.push(row);
        titledLike.set(row, same);
        describedLike.set(row, new Set(like.map((p) => p.id)));
        continue;
      }
      const meta = resolve(doc.subject);
      if (!meta) continue;
      const listed = meta.visibility.website && meta.visibility.indexable;
      const own = ownSettings(state, doc.subject);
      const same = sameTitle(meta);
      const title: SeoOverviewText = {
        ...seoTextStatus(meta.title, 'title'),
        fallback: !own.title,
        from: own.title ? undefined : 'name',
        duplicates: same.length,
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
        scheduled: doc.scheduled,
        ...(doc.publishAt !== undefined ? { publishAt: doc.publishAt } : {}),
        noindex: meta.noindex,
        listed,
        title,
        description,
        image,
        imageId: meta.image?.id ?? null,
        problems,
        findings,
        level: levelOf(problems, listed)
      };
      rows.push(row);
      titledLike.set(row, same);
      describedLike.set(row, new Set(like.map((p) => p.id)));
    }
  const place = new Map(rows.map((r, i) => [r.key, i]));
  // Each document that shares a title is placed and named once, however many share it.
  const peerOf = new Map<EffectiveSeo | ArchiveSeo, { at: number; name: string }>();
  const placed = (d: EffectiveSeo | ArchiveSeo) => {
    let peer = peerOf.get(d);
    if (!peer) {
      // An author's archive, which the view doesn't list, comes last.
      const at = place.get(seoDocumentId(d.subject)) ?? rows.length;
      const archive = d.subject.kind === 'archive' ? archiveNaming(state, d.subject) : null;
      peer = { at, name: archive ? `${archive.name} (${archive.kind})` : (rows[at]?.name ?? d.route) };
      peerOf.set(d, peer);
    }
    return peer;
  };
  for (const row of rows) {
    row.title.peers = (titledLike.get(row) ?? [])
      .map(placed)
      .sort((a, b) => a.at - b.at)
      .map((p) => p.name);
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
function describedText(
  meta: Pick<EffectiveSeo, 'description' | 'descriptionSource' | 'published' | 'language'>,
  duplicates: number
): SeoOverviewText {
  const from = meta.descriptionSource === 'own' ? undefined : meta.descriptionSource;
  return {
    ...seoTextStatus(meta.description, 'description', resultDate(meta.published, meta.language)),
    fallback: !!from,
    from,
    duplicates,
    peers: []
  };
}

/**
 * A collection's index or a category's or tag's archive as the overview lists it, judged on what its first page says
 * (the rest of its series says the same), with the listed documents its title (#5949) and its description repeat. A
 * collection's index is judged on its description as a page is, since it can show the site's (#4212); a term's archive's
 * description is never counted as repeated. A length is a note, a missing sharing image a warning as on every row, and what
 * the audit finds about a collection's index (nothing published to list, nothing linking to it) is its index's warning.
 */
function archiveRow(
  audit: SeoAuditResult,
  state: ProjectState,
  subject: Extract<SeoViewSubject, { kind: 'archive' }>,
  archive: ArchivePage,
  name: string,
  collection: string,
  repeats: (d: DescriptionCandidate) => DescriptionCandidate[],
  sameTitle: (d: ArchiveSeo) => Array<EffectiveSeo | ArchiveSeo>
): { row: SeoOverviewRow; like: DescriptionCandidate[]; same: Array<EffectiveSeo | ArchiveSeo> } {
  const meta = archiveMetadata(state, archive);
  const like = subject.term ? [] : repeats(descriptionCandidate(state, seoDocumentId(meta.subject), meta));
  const same = sameTitle(meta);
  const written = !ownArchiveTitle(state, subject.collectionId, subject.term);
  const title: SeoOverviewText = {
    ...seoTextStatus(meta.title, 'title'),
    fallback: written,
    from: written ? 'name' : undefined,
    duplicates: same.length,
    peers: []
  };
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
  if (!subject.term) {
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
    imageId: meta.image?.id ?? null,
    problems,
    findings: [],
    level: levelOf(problems, meta.visibility.website && meta.visibility.indexable)
  };
  return { row, like, same };
}
