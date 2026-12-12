/**
 * The SEO view's Sitemap tab (#4550): every page, entry and archive page of the project with whether the website's
 * sitemap.xml lists it, why not when it doesn't, and the file itself as it is written. The list and the file come from
 * one answer (generator/sitemap.ts sitemapCoverage), so a row says it is listed exactly when the file lists it.
 */
import './SeoSitemap.css';
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, EyeOff, FileText, LayoutList, Newspaper, PencilLine } from 'lucide-react';
import { sitemapCoverage, type SitemapExclusion, type SitemapRow } from '@generator/sitemap';
import { archiveNoindex } from '@shared/archives';
import { isReadOnlyCollection } from '@shared/content';
import { isScheduledEntry } from '@shared/collections';
import { holdingMode } from '@shared/site-visibility';
import type { ProjectState } from '@shared/types';
import { CopyText } from '../components/CopyText';
import { Tooltip } from '../components/Tooltip';
import { DisclosureMark, Segmented } from '../components/ui';
import { openFromSeoView, seoOpenLabel } from '../lib/actions';
import { contentMode } from '../lib/content-mode';
import { pageUpdater } from '../lib/page-settings';
import { postSeoEdit, savePostSeo } from '../lib/post-seo';
import { postAt } from '../lib/posts';
import { guestSeoScope, isRemoteShell } from '../lib/remote-session';
import { useScheduleTick } from '../lib/schedule-tick';
import { seoDocument, type SeoViewSubject } from '../lib/seo-view';
import { SiteSettingLink } from './SharingPreview';
import { commitOps, getState, useStore } from '../store';

/** Rows shown at a time: a site with thousands of posts pages through them rather than drawing every one. */
const SITEMAP_PAGE_SIZE = 50;

type SitemapFilter = 'listed' | 'page' | 'entry' | 'archive' | 'excluded';

/** The badge an excluded row carries, saying why the sitemap leaves it out. */
const SITEMAP_REASONS: Record<SitemapExclusion, string> = {
  draft: 'Draft',
  hidden: 'Hidden from search',
  closed: 'Closed by robots.txt',
  protected: 'Password protected',
  'no-url': 'No public URL',
  canonical: 'Canonical points elsewhere'
};

const KIND_NAMES: Record<SitemapRow['kind'], string> = { page: 'Page', entry: 'Collection entry', archive: 'Archive' };

function KindIcon({ kind }: { kind: SitemapRow['kind'] }) {
  const Icon = kind === 'page' ? FileText : kind === 'entry' ? Newspaper : LayoutList;
  return <Icon role="img" aria-label={KIND_NAMES[kind]} className="seo-sm-kind" />;
}

/**
 * Which of the SEO view's documents a row opens: an archive page opens its series (its term's archive, else its
 * collection's index, which an author's archive is laid out by too), every page of it alike.
 */
function viewSubject(row: SitemapRow): SeoViewSubject {
  const s = row.subject;
  return s.kind === 'archive' ? { kind: 'archive', collectionId: s.collectionId, ...(s.term ? { term: s.term } : {}) } : s;
}

/**
 * Whether a page, an entry or a term's archive asks search engines not to list it, by its own setting; null for what
 * has none (a collection's index, an author's archive).
 */
function ownNoindex(state: ProjectState, row: SitemapRow): boolean | null {
  const s = row.subject;
  if (s.kind === 'archive') return s.term ? archiveNoindex(state, s) : null;
  if (s.kind === 'page') return Object.hasOwn(state.pages, s.pageId) ? !!state.pages[s.pageId].seo?.noindex : null;
  if (s.kind === 'entry') {
    const entry = postAt(state, s);
    return entry ? !!entry.seo?.noindex : null;
  }
  return null;
}

function setNoindex(state: ProjectState, row: SitemapRow, on: boolean): void {
  const s = row.subject;
  if (s.kind === 'archive') {
    // The term's setting, which every page of its archive follows (the SEO view's own switch for it).
    if (!s.term) return;
    void commitOps(
      [
        {
          type: 'collection.update',
          collectionId: s.collectionId,
          termSearch: { taxonomyId: s.term.taxonomy, termId: s.term.id, noindex: on }
        }
      ],
      on ? `Hide the “${row.label}” archive from search engines` : `Let search engines list the “${row.label}” archive`
    );
  } else if (s.kind === 'page') {
    if (!Object.hasOwn(state.pages, s.pageId)) return;
    pageUpdater(state.pages[s.pageId])({ noindex: on }, on ? 'Hide from search engines' : 'Show to search engines');
  } else if (s.kind === 'entry') {
    const entry = postAt(state, s);
    const edit = entry && postSeoEdit(entry, { kind: 'noindex', on });
    if (edit) void savePostSeo({ collectionId: s.collectionId, entryId: s.entryId }, edit);
  }
}

const count = (n: number) => n.toLocaleString('en');

/** Whether a row is an entry out of drafts but scheduled for later (#5504), which the sitemap leaves out as a draft. */
function isScheduledRow(state: ProjectState, r: SitemapRow): boolean {
  if (r.subject.kind !== 'entry') return false;
  const { collectionId, entryId } = r.subject;
  const collection = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const entry = collection && Object.hasOwn(collection.entries, entryId) ? collection.entries[entryId] : undefined;
  return !!entry && isScheduledEntry(entry);
}

/** The series an archive page belongs to (its collection and term); a page's or an entry's own key otherwise. */
const seriesKey = (r: SitemapRow) =>
  r.subject.kind === 'archive' && r.subject.term ? `${r.subject.collectionId}\n${r.subject.term.taxonomy}\n${r.subject.term.id}` : r.key;

export function SeoSitemap({
  state,
  locked,
  siteLocked,
  root
}: {
  state: ProjectState;
  locked: boolean;
  /** Site details can't be changed here (read-only, or a guest): its public URL is shown rather than set, as Overview says. */
  siteLocked: boolean;
  root: { readonly current: HTMLElement | null };
}) {
  // Worked out again as a scheduled entry's time comes (#5504), with nothing edited meanwhile: the sitemap lists it then.
  const scheduleTick = useScheduleTick();
  const coverage = useMemo(() => sitemapCoverage(state), [state, scheduleTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const holding = holdingMode(state.site);
  // The filter the author chose; until then, the one that shows something (below).
  const [chosen, setChosen] = useState<SitemapFilter | null>(null);
  const [page, setPage] = useState(0);
  const [showXml, setShowXml] = useState(false);
  const scope = useStore(guestSeoScope);
  // Opening in the editor is offered as the document's own Open button is (seoOpenLabel): not read-only, not to a guest.
  const canOpen = useStore((s) => !!s.snapshot && !s.snapshot.readOnly && !isRemoteShell(s));
  // Search settings are the host's to change in a live session, as the document's own fields say (PageSearchFields).
  const canEdit = !locked && scope === 'all';
  // A term's archive is a collection's setting, which Content mode leaves alone (the archive's own switch).
  const content = useStore((s) => contentMode(s.snapshot));

  const listed = coverage.rows.filter((r) => !r.excluded);
  // A term's archive is shown to search engines as one series: its Show waits until no page of it would stay out.
  const seriesHeld = useMemo(
    () =>
      new Set(coverage.rows.filter((r) => r.subject.kind === 'archive' && r.subject.term && r.whenShown !== null).map((r) => seriesKey(r))),
    [coverage]
  );
  const counts: Record<SitemapFilter, number> = {
    listed: listed.length,
    page: listed.filter((r) => r.kind === 'page').length,
    entry: listed.filter((r) => r.kind === 'entry').length,
    archive: listed.filter((r) => r.kind === 'archive').length,
    excluded: coverage.rows.length - listed.length
  };
  // While the site has no sitemap it lists nothing: the pages and entries it leaves out are shown instead of an empty
  // list, so they can be checked before the public URL or visibility lets them in (#5232).
  const filter: SitemapFilter = chosen ?? (coverage.blocked && !counts.listed && counts.excluded ? 'excluded' : 'listed');
  const rows =
    filter === 'listed'
      ? listed
      : filter === 'excluded'
        ? coverage.rows.filter((r) => r.excluded)
        : listed.filter((r) => r.kind === filter);
  const pages = Math.max(1, Math.ceil(rows.length / SITEMAP_PAGE_SIZE));
  // An edit that empties the last page shows the one before it.
  const at = Math.min(page, pages - 1);
  if (at !== page) setPage(at);
  const shown = rows.slice(at * SITEMAP_PAGE_SIZE, (at + 1) * SITEMAP_PAGE_SIZE);
  const first = at * SITEMAP_PAGE_SIZE + 1;
  const range =
    rows.length > SITEMAP_PAGE_SIZE ? `Showing ${count(first)} to ${count(first + shown.length - 1)} of ${count(rows.length)}` : '';

  const choose = (f: SitemapFilter) => {
    setChosen(f);
    setPage(0);
  };
  const options: Array<{ value: SitemapFilter; label: string }> = [
    { value: 'listed', label: `${count(counts.listed)} listed` },
    { value: 'page', label: `${count(counts.page)} ${counts.page === 1 ? 'page' : 'pages'}` },
    { value: 'entry', label: `${count(counts.entry)} collection ${counts.entry === 1 ? 'entry' : 'entries'}` },
    { value: 'archive', label: `${count(counts.archive)} ${counts.archive === 1 ? 'archive' : 'archives'}` },
    { value: 'excluded', label: `${count(counts.excluded)} excluded` }
  ];
  const empty =
    filter === 'excluded'
      ? 'The sitemap leaves nothing out.'
      : coverage.blocked
        ? 'The website has no sitemap, so it lists nothing.'
        : filter === 'listed'
          ? 'The sitemap lists nothing yet.'
          : `The sitemap lists no ${filter === 'page' ? 'pages' : filter === 'entry' ? 'collection entries' : 'archives'}.`;

  return (
    <div className="seo-ov seo-sm">
      {/* Coming soon or Maintenance publishes the holding page in the site's place (generator/holding.ts): what follows is
          the site's own sitemap, as it is published once the site is Public. */}
      {holding && !coverage.blocked && (
        <p className="seo-sm-blocked" role="note">
          {holding === 'maintenance'
            ? 'The site shows its Maintenance page, so publishing delivers that page alone. This is the sitemap the site has once it is Public again.'
            : 'The site shows its Coming soon page, so publishing delivers that page alone. This is the sitemap the site has once it is Public.'}
        </p>
      )}
      {coverage.blocked && (
        <p className="seo-sm-blocked" role="note">
          {coverage.blocked === 'site-hidden' ? (
            'Site visibility hides the whole site from search engines, so the website has no sitemap.xml.'
          ) : (
            <>
              The site has no public URL yet, so the website has no sitemap.xml: a sitemap lists full addresses.{' '}
              {/* The remedy where the reason is, as the rest of SEO offers it. */}
              <SiteSettingLink field="baseUrl" label={siteLocked ? 'Show Site details' : 'Set the public URL'} />
            </>
          )}
        </p>
      )}
      <div className="seo-ov-card">
        <div className="seo-ov-head seo-sm-head">
          <Segmented value={filter} options={options} onChange={choose} label="Show in the sitemap list" />
          <span className="seo-sm-range" aria-live="polite">
            {range}
          </span>
        </div>
        {shown.length ? (
          <div className="seo-sm-scroll">
            <table className="seo-sm-table" aria-label="Sitemap coverage">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Path</th>
                  <th scope="col">Last modified</th>
                  <th scope="col">Sitemap</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const noindex = ownNoindex(state, r);
                  const synced =
                    r.subject.kind === 'entry' &&
                    isReadOnlyCollection(
                      Object.hasOwn(state.collections, r.subject.collectionId) ? state.collections[r.subject.collectionId] : undefined
                    );
                  // Indexing changes what the sitemap lists only for a row it lists, or leaves out for that setting alone: never
                  // while the site itself has no sitemap.
                  const toggles =
                    canEdit &&
                    !synced &&
                    !(r.kind === 'archive' && content) &&
                    !coverage.blocked &&
                    noindex !== null &&
                    (r.excluded === null || (r.excluded === 'hidden' && noindex && r.whenShown === null && !seriesHeld.has(seriesKey(r))));
                  const series = r.kind === 'archive' && r.subject.kind === 'archive' && r.subject.pages > 1;
                  const toggleWords = noindex
                    ? series
                      ? 'Show every page of this archive to search engines'
                      : 'Show to search engines'
                    : series
                      ? 'Hide every page of this archive from search engines'
                      : 'Hide from search engines';
                  const opens = canOpen && !!seoDocument(state, viewSubject(r));
                  const openWords = opens ? seoOpenLabel(getState(), viewSubject(r)) : null;
                  const pageNo = r.subject.kind === 'archive' && r.subject.pages > 1 ? r.subject.page : null;
                  // The sitemap leaves a scheduled entry out as it does a draft (#5504), but it is no draft: its badge
                  // says Scheduled, as the rest of the editor does.
                  const scheduled = r.excluded === 'draft' && isScheduledRow(state, r);
                  return (
                    <tr key={r.key} data-sitemap-row={r.key}>
                      <th scope="row">
                        <span className="seo-sm-name">
                          <KindIcon kind={r.kind} />
                          <span dir="auto" className="ellipsis">
                            {r.label}
                          </span>
                          {pageNo !== null && <span className="badge">Page {pageNo}</span>}
                        </span>
                      </th>
                      <td className="seo-sm-path">
                        {r.path === null ? <span className="seo-sm-none">No page of its own</span> : <code dir="ltr">{r.path}</code>}
                      </td>
                      <td className="seo-sm-date">{r.lastmod ?? <span className="seo-sm-none">Not dated</span>}</td>
                      <td>
                        {r.excluded ? (
                          scheduled ? (
                            <span className="badge seo-sm-reason" data-reason="scheduled">
                              Scheduled
                            </span>
                          ) : (
                            <span className="badge seo-sm-reason" data-reason={r.excluded}>
                              {SITEMAP_REASONS[r.excluded]}
                            </span>
                          )
                        ) : (
                          <span className="seo-sm-listed">Listed</span>
                        )}
                      </td>
                      <td className="seo-sm-actions">
                        {openWords && (
                          <Tooltip label={openWords}>
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`${openWords}: ${r.label}`}
                              onClick={() => void openFromSeoView(viewSubject(r), root.current, 'overview')}
                            >
                              <PencilLine aria-hidden="true" />
                            </button>
                          </Tooltip>
                        )}
                        {r.url && <CopyText compact text={r.url} what={`the canonical URL of ${r.label}`} />}
                        {toggles && (
                          <Tooltip label={toggleWords}>
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`${toggleWords}: ${r.label}`}
                              onClick={() => setNoindex(state, r, !noindex)}
                            >
                              {noindex ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                            </button>
                          </Tooltip>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="seo-ov-empty">{empty}</p>
        )}
        {pages > 1 && (
          <nav className="seo-sm-pager" aria-label="Sitemap list pages">
            <button type="button" className="btn btn-sm" disabled={at === 0} onClick={() => setPage(at - 1)}>
              <ChevronLeft aria-hidden="true" />
              Previous
            </button>
            <span className="seo-sm-pages">
              Page {at + 1} of {pages}
            </span>
            <button type="button" className="btn btn-sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
              Next
              <ChevronRight aria-hidden="true" />
            </button>
          </nav>
        )}
      </div>
      {coverage.xml !== null && (
        <div className="seo-ov-card seo-sm-file">
          <div className="seo-sm-file-head">
            <button
              type="button"
              className="disclosure-trigger"
              aria-expanded={showXml}
              aria-controls="seo-sitemap-xml"
              onClick={() => setShowXml(!showXml)}
            >
              <DisclosureMark />
              {holding ? 'sitemap.xml once the site is Public' : 'sitemap.xml as written'}
            </button>
            <CopyText text={coverage.xml} what="sitemap.xml" />
          </div>
          <div id="seo-sitemap-xml" hidden={!showXml}>
            {showXml && (
              <pre
                className="code-view seo-sm-xml"
                tabIndex={0}
                aria-label={holding ? 'sitemap.xml as the website writes it once it is Public' : 'sitemap.xml as the website writes it'}
                data-testid="sitemap-xml"
              >
                {coverage.xml}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
