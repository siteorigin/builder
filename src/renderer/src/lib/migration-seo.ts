/**
 * How the search and sharing settings of the posts and pages a WordPress import brought stand now (#5796), for the
 * migration scorecard: each one still as the import wrote it, written by SiteOrigin Studio from what the post or page
 * holds, or missing. Worked out from the import's record (shared/wordpress-migration) and the SEO view's overview of the
 * same saved state (./seo-overview), so a gap listed here is one the SEO view shows where it leads. A setting is
 * WordPress's only while it is the value an import wrote: one the author wrote or rewrote is theirs, and is counted apart.
 *
 * Plain functions over the project, tested without a renderer.
 */
import type { SeoSubject } from '@shared/seo';
import { seoText, storedCanonical } from '@shared/seo';
import type { EntrySeo, PageSeo, ProjectState } from '@shared/types';
import type { WordpressMigrationItem, WordpressSeoField, WordpressSeoPlugin } from '@shared/wordpress-migration';
import { hasMigrationScorecard } from '@generator/migration-parity';
import { findEntry } from '@shared/collections';
import { isHomeVersion } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import type { SeoOverviewRow } from './seo-overview';
import { seoSubjectKey } from './seo-view';

export const COVERAGE_STATES = ['attention', 'preserved', 'generated'] as const;
export type CoverageState = (typeof COVERAGE_STATES)[number];

/**
 * What a setting needs: a search title that is missing or that another page has too, a description of its own (it has
 * none at all, or shows the site's), a sharing image (it has none, or the one chosen has gone from the library).
 */
export type CoverageGap = 'title-missing' | 'title-duplicate' | 'description-missing' | 'description-site' | 'image-missing' | 'image-gone';

/** One setting of an imported post or page: where it stands, with the plugin it came from or what it needs. */
export type CoverageSetting = { field: WordpressSeoField } & (
  | { state: 'preserved'; plugin: WordpressSeoPlugin }
  | { state: 'generated' }
  /** Written or chosen in SiteOrigin Studio: complete, and neither WordPress's nor made by Studio. */
  | { state: 'written' }
  | { state: 'attention'; gap: CoverageGap }
);

export interface CoverageRow {
  /** Tells rows apart, as the SEO view does (seoSubjectKey). */
  key: string;
  subject: SeoSubject;
  /** The post's or page's title, as the SEO view lists it. */
  title: string;
  draft: boolean;
  scheduled: boolean;
  noindex: boolean;
  settings: CoverageSetting[];
}

export interface MigrationSeo {
  /** Each imported post and page once, in the order the imports brought them. */
  rows: CoverageRow[];
  /** How many settings, across every row, are in each state. */
  counts: Record<CoverageState, number>;
  /** How many settings the author has written since. */
  written: number;
  /** The website has no Public URL, so no canonical address is generated yet. */
  noPublicUrl: boolean;
}

/** Where an imported item is now, or undefined once it is gone. An entry is found wherever it has been moved to. */
function subjectOf(state: ProjectState, target: WordpressMigrationItem['target']): SeoSubject | undefined {
  if (target.kind === 'page') return Object.hasOwn(state.pages, target.pageId) ? { kind: 'page', pageId: target.pageId } : undefined;
  const found = findEntry(state, target.entryId);
  return found && { kind: 'entry', collectionId: found.collection.settings.id, entryId: target.entryId };
}

const settingsOf = (state: ProjectState, s: SeoSubject): PageSeo | EntrySeo =>
  (s.kind === 'page' ? state.pages[s.pageId].seo : state.collections[s.collectionId].entries[s.entryId].seo) ?? {};

/**
 * The scorecard's SEO coverage of `state`, whose overview (of that same state) is `overview`, or null with nothing to
 * show: no scorecard, or no post or page an import brought that still has a page of its own.
 */
export function migrationSeo(state: ProjectState, overview: readonly SeoOverviewRow[]): MigrationSeo | null {
  if (!hasMigrationScorecard(state)) return null;
  const listed = new Map(overview.map((r) => [r.key, r]));
  const noPublicUrl = !publicUrl(state.site);
  const imported = new Map<string, { row: SeoOverviewRow; subject: SeoSubject; evidence: Array<WordpressMigrationItem['seo']> }>();
  for (const batch of state.wordpressMigration!.batches)
    for (const item of batch.items) {
      const subject = subjectOf(state, item.target);
      const key = subject && seoSubjectKey(subject);
      const row = key && listed.get(key);
      if (!row) continue;
      const known = imported.get(key);
      // The latest import first: where two wrote the same words, they are the latest one's.
      if (known) known.evidence.unshift(item.seo);
      else imported.set(key, { row, subject, evidence: [item.seo] });
    }
  if (!imported.size) return null;
  const counts: Record<CoverageState, number> = { attention: 0, preserved: 0, generated: 0 };
  let written = 0;
  const rows = [...imported].map(([key, { row, subject, evidence }]): CoverageRow => {
    const settings = coverage(state, row, subject, evidence, noPublicUrl);
    for (const s of settings)
      if (s.state === 'written') written++;
      else counts[s.state]++;
    const { name: title, draft, noindex } = row;
    return { key, subject, title, draft, scheduled: !!row.scheduled, noindex, settings };
  });
  return { rows, counts, written, noPublicUrl };
}

function coverage(
  state: ProjectState,
  row: SeoOverviewRow,
  subject: SeoSubject,
  evidence: ReadonlyArray<WordpressMigrationItem['seo']>,
  noPublicUrl: boolean
): CoverageSetting[] {
  const own = settingsOf(state, subject);
  /** A setting with a value of its own: WordPress's while it is what an import wrote, else the author's. */
  const kept = (field: WordpressSeoField, value: string): CoverageSetting => {
    const from = evidence.find((e) => e[field] && seoText(e[field].value) === seoText(value))?.[field];
    return from ? { field, state: 'preserved', plugin: from.plugin } : { field, state: 'written' };
  };
  const needs = (field: WordpressSeoField, gap: CoverageGap): CoverageSetting => ({ field, state: 'attention', gap });
  const out: CoverageSetting[] = [];

  // One search engines are asked to leave out needs no words for them: only what it has is said.
  const titleGap =
    row.title.status === 'missing' || (row.title.fallback && !row.home && !nameOf(state, subject))
      ? 'title-missing'
      : row.title.duplicates > 0
        ? 'title-duplicate'
        : null;
  if (titleGap && !row.noindex) out.push(needs('title', titleGap));
  else if (!row.title.fallback) out.push(kept('title', own.title ?? ''));
  else if (titleGap !== 'title-missing') out.push({ field: 'title', state: 'generated' });

  // Home, in any language, is described by the site's description; any other page showing it has none of its own.
  const { status, from } = row.description;
  const home = subject.kind === 'page' && isHomeVersion(state, subject.pageId);
  const descriptionGap = status === 'missing' ? 'description-missing' : from === 'site' && !home ? 'description-site' : null;
  if (descriptionGap) {
    if (!row.noindex) out.push(needs('description', descriptionGap));
  } else if (!row.description.fallback) out.push(kept('description', own.description ?? ''));
  else out.push({ field: 'description', state: 'generated' });

  if (row.image === 'none' || row.image === 'gone') out.push(needs('socialImage', row.image === 'none' ? 'image-missing' : 'image-gone'));
  else if (row.image === 'own') out.push(kept('socialImage', own.socialImage ?? ''));
  else out.push({ field: 'socialImage', state: 'generated' });

  // With none of its own (the import leaves out one that named the old page itself), the page gives its own new address.
  const canonical = storedCanonical(own.canonical);
  if (canonical) out.push(kept('canonical', canonical));
  else if (!noPublicUrl) out.push({ field: 'canonical', state: 'generated' });

  // Words for shared links alone are extra: a page without them is shared with its title and description.
  for (const field of ['socialTitle', 'socialDescription'] as const) {
    const value = own[field];
    if (typeof value === 'string' && value.trim()) out.push(kept(field, value));
  }
  return out;
}

/** What the author calls the post or page, which its search title is made from when it has none of its own. */
const nameOf = (state: ProjectState, s: SeoSubject): string =>
  seoText(s.kind === 'page' ? state.pages[s.pageId].title : state.collections[s.collectionId].entries[s.entryId].title);
