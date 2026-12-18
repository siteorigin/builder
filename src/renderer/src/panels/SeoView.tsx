import './SeoView.css';
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { collectionLanguage, pageDirection, pageLanguage } from '@shared/languages';
import { headerMenu } from '@engine/tree';
import { editHeaderMenu } from '../lib/edit-header-menu';
import { contentLanguage, pageContentLanguage } from '../lib/content-language';
import { ContentLanguageContext } from '../lib/content-language-context';
import {
  ArrowLeft,
  Check,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Info,
  LayoutList,
  Lock,
  X,
  House,
  Newspaper,
  PencilLine,
  Search,
  SearchCheck,
  Settings2,
  TriangleAlert
} from 'lucide-react';
import { publicUrl } from '@shared/public-url';
import { routeUrl } from '@shared/routes';
import { inspectPageStructuredData, PAGE_STRUCTURED_TYPE_LABELS } from '@shared/page-structured-data';
import type { AssetRecord, Collection, EntryDoc, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { siteNoindex, type SeoFinding, type SeoSubject } from '@shared/seo';
import { holdingMode, SITE_VISIBILITY_LABELS } from '@shared/site-visibility';
import { entryProtected, pageProtected } from '@shared/route-protection';
import { commitOps, getState, setState, toast, useStore } from '../store';
import { AssetImage } from '../components/AssetImage';
import { copyText } from '../lib/live-host';
import { openSiteSettings, SITE_SECTION_CONTROLS, siteSettingsGroups } from '../lib/site-settings';
import {
  SEO_KIND_SCOPES,
  archiveOwnDescription,
  docWords,
  seoCollectionScopes,
  seoDocument,
  seoFilterFor,
  seoFiltering,
  seoMatches,
  seoSubjectKey,
  type ArchiveViewSubject,
  type SeoDocument,
  type SeoDocumentGroup,
  type SeoViewSubject
} from '../lib/seo-view';
import { closeWorkspace, openFromSeoView, openSeoView, seoOpenLabel } from '../lib/actions';
import { contentMode } from '../lib/content-mode';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { entryRoute, isScheduledEntry } from '@shared/collections';
import { entrySlugProblem } from '@engine/collections';
import { PageAddressField } from '../components/PageAddressField';
import { entryNounLower } from '@shared/content';
import { isImeComposing } from '../lib/ime';
import { directedText, ltrText } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import {
  allClear,
  ALWAYS_WARNINGS,
  auditProblem,
  lengthFinding,
  seoOverviewProblems,
  withShownLengths,
  type SeoImageStatus,
  type SeoOverviewLevel,
  type SeoOverviewProblem,
  type SeoOverviewRow,
  type SeoOverviewText
} from '../lib/seo-overview';
import { isDraftPage } from '@engine/published-state';
import { isReadOnlyCollection } from '@shared/content';
import { activeWorkspace, closeDestination, viewChoice } from '../lib/workspace';
import { aiHandoffOffered, guestSeoScope, isRemoteShell } from '../lib/remote-session';
import { copyEditing } from '../lib/copy-only';
import { archiveHandoff } from '@shared/seoHandoff';
import { AiHandoffButton } from '../components/AiHandoff';
import { leaveField } from '../lib/leave-field';
import { LengthMeter, SeoPreview, useDocumentPreview, useTypedSeo, type SeoFieldAi, type TypedSeoOn } from './SeoPreview';
import { backToPlatform, ShareDockSlot, SiteSettingLink } from './SharingPreview';
import { previewArchive, resultNoun, type DocumentPreview } from '../lib/seo-preview';
import { StructuredDataFields } from '../components/StructuredDataFields';
import { PageSearchFields, type SeoFieldPart } from './PageSearchFields';
import { pageUpdater } from '../lib/page-settings';
import { Tooltip, quietFocus, untruncated } from '../components/Tooltip';
import { DraftInput, Field, LockedFields, SwitchRow, Tabs, useLockedFields, WorkspaceClose } from '../components/ui';
import { SeoSitemap } from './SeoSitemap';
import { TEXT_LIMITS } from '@shared/text-limits';
import { archiveNoindex, archiveWords, defaultArchiveDescription, ownArchiveTitle } from '@shared/archives';
import { archiveDatesOf, archiveSortOf } from '@shared/archive-sort';
import { entryFieldLabel } from '@shared/entry-fields';
import { browseChoices } from '@shared/collection-browse';
import { POST_LIVE_WORDS, hostOwnsWhy, inNextPublish, postAt, postLive, postsExport, scheduledMoment } from '../lib/posts';
import { savePostSeo, seoSlugKey } from '../lib/post-seo';
import { PostSearchFields } from './PostSearchFields';
import { Hideable, usePanelHidden, useShownValue } from '../lib/hideable';
import { useSeoReport } from '../lib/seo-report-cache';
import { addressCh } from '../lib/address-width';
import { WindowedRows, type RowBlock, type RowShape, type WindowedRowsApi } from '../components/WindowedRows';

/**
 * The SEO view's list (#700), in the sidebar: every page of the site in its page order, then each collection's entries
 * in the collection's order, drafts included. Choosing one makes it the view's document; nothing on the canvas changes.
 * The list is one stop in the Tab order: the chosen row (else the first), and the arrow keys, Home and End move between
 * rows across the groups. Only the rows in and near the panel's view are in the page (#4304).
 */
export function SeoPanel() {
  const snap = useStore((s) => s.snapshot);
  const subject = useStore((s) => s.seoSubject);
  const state = snap?.state;
  // The documents, and where each stands as the overview says it (beside each row), from the project's SEO report
  // (#4300): worked out in the project worker while the list shows, and none until it is ready.
  const seo = useSeoReport(!usePanelHidden());
  const groups = seo?.report.documents ?? NO_GROUPS;
  const noun = state ? docWords(state) : docWords({ collections: {} } as ProjectState);
  const rows = seo?.report.overview ?? NO_ROWS;
  const { filter, change } = useSeoFilter(seo ? groups : null);
  const filtering = seoFiltering(filter);
  // The search and filter are set on the overview: while a document is open, the list says what narrows it, with the
  // way to clear it here, so a list that leaves out the open document never reads as the site having no such page.
  const scopeName =
    filter.scope === 'all'
      ? ''
      : (SEO_KIND_SCOPES.find((k) => k.value === filter.scope)?.label ??
        seoCollectionScopes(groups).find((c) => c.value === filter.scope)?.label ??
        '');
  const query = filter.query.trim();
  const narrowedTo =
    !subject || !filtering ? '' : query ? `Matching “${query}”${scopeName ? ` in ${scopeName}` : ''}` : `Only ${scopeName}`;
  // What the search and filter leave listed. The chosen document stays open whether or not it is among them.
  const listed = filtering
    ? groups.map((g) => ({ ...g, documents: g.documents.filter((d) => seoMatches(d, filter)) })).filter((g) => g.documents.length)
    : groups;
  const found = listed.reduce((n, g) => n + g.documents.length, 0);
  const levels = new Map(rows.map((r) => [r.key, r.level]));
  const toFix = rows.filter((r) => r.level === 'warning').length;
  const listRef = useRef<HTMLDivElement>(null);
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  const chosen = subject ? seoSubjectKey(subject) : OVERVIEW_KEY;
  const keys = [OVERVIEW_KEY, ...listed.flatMap((g) => g.documents.map((d) => d.key))];
  // The row last focused while it is still listed, else the chosen one, else the first.
  const [focused, setFocused] = useState<string | null>(null);
  const stop = focused && keys.includes(focused) ? focused : chosen && keys.includes(chosen) ? chosen : (keys[0] ?? null);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = keys.indexOf((e.target as HTMLElement).dataset.seo ?? '');
    if (i < 0) return;
    const n = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : null;
    if (n === null || n < 0 || n >= keys.length) return;
    e.preventDefault();
    rowsApi.current?.reveal(keys[n]);
    listRef.current?.querySelector<HTMLElement>(`[data-seo="${CSS.escape(keys[n])}"]`)?.focus();
  };
  // A search or filter starts the list again at its first match: where it was scrolled to was a place in another list.
  const narrowedBy = `${filter.scope}\n${filter.query}`;
  const narrowedWas = useRef(narrowedBy);
  // After every render, so a change made while the panel was hidden is acted on once it shows and can scroll. The
  // chosen document's row stays in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list?.offsetParent || narrowedWas.current === narrowedBy) return;
    narrowedWas.current = narrowedBy;
    list.scrollTop = 0;
    list.querySelector<HTMLElement>(`[data-seo="${CSS.escape(chosen)}"]`)?.scrollIntoView({ block: 'nearest' });
  });
  // The chosen document's row is brought into view when another panel opens the view on it, without taking focus.
  useEffect(() => {
    if (!listRef.current?.offsetParent) return;
    listRef.current.querySelector<HTMLElement>(`[data-seo="${CSS.escape(chosen)}"]`)?.scrollIntoView({ block: 'nearest' });
    // And again once the report draws the rows: opened on a document before it was ready, its row was not there yet.
  }, [chosen, !seo]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state) return null;
  // The language a row's title is written in: its page's, or its collection's for an entry or an archive.
  const titleLanguage = ({ subject }: SeoListRow['d']) =>
    subject.kind === 'page'
      ? Object.hasOwn(state.pages, subject.pageId)
        ? pageContentLanguage(state.site, state.pages[subject.pageId])
        : undefined
      : Object.hasOwn(state.collections, subject.collectionId)
        ? contentLanguage(state.site, collectionLanguage(state, state.collections[subject.collectionId].settings))
        : undefined;
  const documentRow = ({ d, place, of }: SeoListRow) => {
    const language = titleLanguage(d);
    return (
      <div
        role="listitem"
        data-row={d.key}
        aria-posinset={place}
        aria-setsize={of}
        className={`seo-row${d.key === chosen ? ' current' : ''}`}
      >
        <Tooltip label={directedText(d.title, language?.dir)} state={ltrText(ltrPath(d.address))} skip={untruncated}>
          <button
            className="seo-open"
            data-seo={d.key}
            tabIndex={d.key === stop ? 0 : -1}
            aria-current={d.key === chosen || undefined}
            onFocus={() => setFocused(d.key)}
            onClick={() => seoDocument(getState().snapshot?.state, d.subject) && setState({ seoSubject: d.subject })}
          >
            <span className="seo-row-title">
              {d.home && <House role="img" aria-label="Home page" />}
              <span className="ellipsis" lang={language?.lang} dir={language?.dir}>
                {d.title}
              </span>
            </span>
            <span className="seo-row-meta">
              <span className="seo-row-address ellipsis" dir="ltr">
                {ltrPath(d.address)}
              </span>
              {d.subject.kind === 'archive' && <span className="badge">{d.archiveKind}</span>}
              {d.draft ? <span className="badge">Draft</span> : d.scheduled && <span className="badge">Scheduled</span>}
              <LevelMark level={levels.get(d.key)} draft={d.draft || !!d.scheduled} />
            </span>
          </button>
        </Tooltip>
      </div>
    );
  };
  const blocks: RowBlock<SeoListRow>[] = [
    {
      key: 'overview',
      node: (
        <div className={`seo-row seo-row-overview${chosen === OVERVIEW_KEY ? ' current' : ''}`}>
          <button
            className="seo-open"
            data-seo={OVERVIEW_KEY}
            tabIndex={stop === OVERVIEW_KEY ? 0 : -1}
            aria-current={chosen === OVERVIEW_KEY || undefined}
            onFocus={() => setFocused(OVERVIEW_KEY)}
            onClick={() => setState({ seoSubject: null })}
          >
            <span className="seo-row-title">
              <LayoutList aria-hidden="true" />
              <span className="ellipsis">Overview</span>
            </span>
            <span className="seo-row-meta">
              <span className="sr-only">, </span>
              {!seo ? 'Checking' : toFix ? `${plural(toFix, noun.one, noun.many)} to fix` : 'Nothing to fix'}
            </span>
          </button>
        </div>
      )
    }
  ];
  if (seo && filtering && !found) blocks.push({ key: 'none', node: <p className="seo-note">No {noun.one} matches.</p> });
  for (const g of listed) {
    const id = `seo-group-${g.id}`;
    blocks.push({
      key: `head:${g.id}`,
      node: (
        <h4 id={id} className="seo-group-head">
          {g.label}
        </h4>
      )
    });
    blocks.push(
      g.documents.length
        ? {
            key: `list:${g.id}`,
            rows: g.documents.map((d, i) => ({ key: d.key, kind: 'document', d, place: i + 1, of: g.documents.length })),
            props: { className: 'seo-list', role: 'list', 'aria-labelledby': id }
          }
        : { key: `empty:${g.id}`, node: <p className="seo-note seo-group-empty">The site has no pages yet.</p> }
    );
  }
  return (
    <div className="seo-panel">
      <div className="panel-head">
        <h3>SEO</h3>
      </div>
      {narrowedTo && (
        <div className="seo-list-filter" data-testid="seo-list-filter">
          <span className="seo-list-filter-text ellipsis" dir="auto">
            {narrowedTo}
          </span>
          <button
            type="button"
            className="link-btn"
            aria-label="Clear the filter"
            onClick={() => {
              change({ query: '', scope: 'all' });
              // Focus goes with the button: to the open document's row, once the whole list draws it.
              requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-seo="${CSS.escape(chosen)}"]`)?.focus());
            }}
          >
            Clear
          </button>
        </div>
      )}
      <div className="panel-body" ref={listRef} onKeyDown={onKey}>
        {/* Each group's first row stays too, so no group's list is ever empty to assistive tech. */}
        <WindowedRows blocks={blocks} row={documentRow} keep={[stop, chosen, ...listed.map((g) => g.documents[0]?.key)]} api={rowsApi} />
      </div>
    </div>
  );
}

/** A document as the windowed sidebar list lays it out: its row, and its place in its group. */
type SeoListRow = RowShape & { d: SeoDocument; place: number; of: number };

const NO_GROUPS: SeoDocumentGroup[] = [];
const NO_ROWS: SeoOverviewRow[] = [];

/**
 * The search and filter in force over the documents `groups` lists (null while they are worked out), and how the
 * controls change them. The list and the overview share them.
 */
function useSeoFilter(groups: readonly SeoDocumentGroup[] | null) {
  const stored = useStore((s) => s.seoFilter);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const filter = useMemo(() => seoFilterFor(stored, workspaceKey, groups), [stored, workspaceKey, groups]);
  const change = (p: Partial<typeof filter>) => setState({ seoFilter: { ...filter, ...p, workspaceKey: workspaceKey ?? '' } });
  return { filter, change };
}

/** Search by title or address, and one kind of document or collection, above the overview table. */
function SeoFilterControls({ groups }: { groups: readonly SeoDocumentGroup[] | null }) {
  const { filter, change } = useSeoFilter(groups);
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    change({ query: '' });
    input.current?.focus();
  };
  const collections = seoCollectionScopes(groups ?? NO_GROUPS);
  return (
    <div className="seo-filter">
      <div className={`search seo-search${filter.query ? ' has-query' : ''}`}>
        <Search aria-hidden="true" />
        <input
          ref={input}
          className="input"
          placeholder="Title or address"
          aria-label="Search by title or address"
          value={filter.query}
          spellCheck={false}
          // Emptied, its Escape steps back or leaves the view (Editor's key handler).
          data-escape-exits
          onChange={(e) => change({ query: e.target.value })}
          // Escape empties the search first, before it steps back or leaves the view.
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !filter.query || isImeComposing(e)) return;
            e.stopPropagation();
            change({ query: '' });
          }}
        />
        {filter.query && (
          <Tooltip label="Clear">
            <button type="button" className="icon-btn sm search-clear" aria-label="Clear search" onClick={clear}>
              <X />
            </button>
          </Tooltip>
        )}
      </div>
      <select className="select sm seo-scope" aria-label="Show" value={filter.scope} onChange={(e) => change({ scope: e.target.value })}>
        <option value="all">All documents</option>
        {SEO_KIND_SCOPES.map((k) => (
          <option key={k.value} value={k.value}>
            {k.label}
          </option>
        ))}
        {collections.length > 0 && (
          <optgroup label="Collections">
            {collections.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </div>
  );
}

/** The sidebar list's first row, the overview, as a key among the documents' keys. */
const OVERVIEW_KEY = 'overview';

/**
 * A row's standing as a mark after its name in the sidebar: nothing when it is fine, or a draft or a scheduled entry
 * (`draft`: its badge says so, and Hidden is for a document asked to be left out of search).
 */
function LevelMark({ level, draft }: { level: SeoOverviewLevel | undefined; draft: boolean }) {
  // Words with the glyph, as every status is said: short, at the end of the row's second line, the address giving way.
  const [Icon, tone, words] =
    level === 'warning'
      ? [TriangleAlert, 'warn', 'To fix']
      : level === 'note'
        ? [Info, 'note', 'Worth a look']
        : level === 'excluded' && !draft
          ? [EyeOff, 'quiet', 'Hidden']
          : [null, '', ''];
  if (!Icon) return null;
  return (
    <span className={`seo-row-state ${tone}`}>
      <Icon className={`seo-mark ${tone}`} aria-hidden="true" />
      {words}
    </span>
  );
}

/**
 * What a document is, in words: the home page, a page, an entry of its collection, or one of its archives. An entry's
 * place on the website is its status badge (entryStatus), never a word here: only postLive can say it is published.
 */
function kindOf(d: SeoDocument, collectionName: string | undefined): string {
  // A draft page's state is its leading Draft badge (entryStatus), which outlasts this label when the bar narrows.
  if (d.subject.kind === 'page') return d.home ? 'Home page' : 'Page';
  const of = collectionName ? ` in ${collectionName}` : '';
  if (d.subject.kind === 'archive')
    return !d.subject.term ? `Index${collectionName ? ` of ${collectionName}` : ''}` : `${d.archiveKind} archive${of}`;
  return collectionName ? `In ${collectionName}` : 'Entry';
}

/**
 * A document's status badge in the bar: a draft page's Draft, or an entry's as the Content list words it: a draft,
 * scheduled for later (#5504), or out of drafts and waiting for the next site publish (inNextPublish). Null for a
 * published page, an archive, or an entry the website already carries, which needs no badge.
 */
function entryStatus(
  d: SeoDocument | undefined,
  state: ProjectState | undefined,
  snap: Pick<ProjectSnapshot, 'publishStatus' | 'unexported' | 'heldExport'> | null
): string | null {
  if (d?.subject.kind === 'page') return d.draft && !d.home ? 'Draft' : null;
  if (!d || d.subject.kind !== 'entry' || !state) return null;
  const { collectionId, entryId } = d.subject;
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const entry = c && Object.hasOwn(c.entries, entryId) ? c.entries[entryId] : undefined;
  if (!entry) return null;
  if (entry.draft !== false) return 'Draft';
  if (isScheduledEntry(entry)) return 'Scheduled';
  return inNextPublish(postLive(entryId, false, snap?.publishStatus, postsExport(snap), false)) ? POST_LIVE_WORDS.queued : null;
}

const plural = (n: number, word: string, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;

/** A problem with a cell's value, said at the value: what the reader sees is wrong with the words just above it. */
interface CellNote {
  id: SeoOverviewProblem;
  tone: 'warn' | 'note';
  label: string;
}

/**
 * What a title or description cell says under its words: where they come from, quietly, then each problem with them,
 * at them: missing or repeated words, and how their length reads in results. The usual needs no caption: a title made
 * from the document's name, as every one's is until it is given one, and a description of its own. A title written for
 * search is captioned, as the exception, and so are borrowed descriptions, unless their problem says they are borrowed.
 */
function textNotes(t: SeoOverviewText, field: 'title' | 'description', listed: boolean): { source: string; notes: CellNote[] } {
  const inherited = field === 'description' && t.duplicates > 0 && t.from === 'site';
  const source = inherited
    ? ''
    : !t.fallback
      ? field === 'title' && t.text
        ? 'Custom title'
        : ''
      : t.from === 'name'
        ? ''
        : t.from === 'excerpt'
          ? 'From the excerpt'
          : t.from === 'written'
            ? field === 'title'
              ? 'Default title'
              : 'Default description'
            : 'Site description';
  // A document search engines can't list has nothing wrong in search results yet: what it would need is a note.
  const warn = listed ? 'warn' : 'note';
  const notes: CellNote[] = [];
  if (t.status === 'missing')
    notes.push({ id: `${field}-missing`, tone: warn, label: field === 'title' ? 'No search title' : 'No description' });
  // Left to the site's description, a document is at fault for having no words of its own, not for repeating another (#4212).
  else if (inherited) notes.push({ id: 'description-inherited', tone: warn, label: 'No description of its own' });
  // A document search engines don't list repeats only the ones they may list: it would compete with them once listed.
  // Those are counted by search eligibility, not by what the host has, so they are others, never "published" ones.
  else if (t.duplicates > 0)
    notes.push({ id: `${field}-duplicate`, tone: warn, label: `Same as ${plural(t.duplicates, 'other', 'others')}` });
  // A length is a note, never amber, said as what a searcher sees: words cut short, or long words that still fit (#5702).
  if (t.status === 'short' || t.status === 'long')
    notes.push({
      id: `${field}-length`,
      tone: 'note',
      label: t.status === 'short' ? 'Too short' : longButFits(t) ? 'Long, but fits in results' : 'May be cut short in results'
    });
  return { source, notes };
}

/** Whether words longer than read well still fit in results on every device. */
const longButFits = (t: SeoOverviewText) => t.status === 'long' && !t.cutOn?.length;

const IMAGE_LABELS: Record<SeoImageStatus, string> = {
  own: 'Its own image',
  featured: 'Featured image',
  field: 'Picture field',
  site: 'Site image',
  none: 'None',
  gone: 'File missing'
};

/**
 * A problem in a few words, as the row's name and the document's findings lead with it. The ones no column of the
 * overview shows (Home hidden aside, which Search engines says) come first, so a row leads with what it can't show
 * elsewhere and the rest stay in sight in their own cells.
 */
const PROBLEM_LABELS: Record<SeoOverviewProblem, string> = {
  'home-hidden': 'Home is hidden from search engines',
  'archive-empty': 'Index lists nothing',
  'archive-unlinked': 'Nothing links to it',
  canonical: 'Canonical URL sends search engines wrong',
  'structured-data': 'Page type details incomplete',
  readiness: 'Search & AI readiness warning',
  'title-missing': 'No search title',
  'title-duplicate': 'Search title repeated',
  'description-missing': 'No description',
  'description-duplicate': 'Description repeated',
  'description-inherited': 'No description of its own',
  'image-missing': 'No sharing image',
  'title-length': 'Search title length',
  'description-length': 'Description length'
};
const PROBLEM_ORDER = Object.keys(PROBLEM_LABELS) as SeoOverviewProblem[];
const WARNING_PROBLEMS: ReadonlySet<SeoOverviewProblem> = new Set([
  'home-hidden',
  'title-missing',
  'title-duplicate',
  'description-missing',
  'description-duplicate',
  'description-inherited',
  'image-missing',
  'archive-empty',
  'archive-unlinked',
  'canonical',
  'structured-data',
  'readiness'
]);

/**
 * The problems that are the audit's own findings (#4109), said in its words, one line each: Project health's warning
 * about the document, word for word. A page type's details are said by structuredFinding where it finds them.
 */
type AuditProblem = 'canonical' | 'structured-data' | 'readiness';
const AUDIT_PROBLEMS: ReadonlySet<SeoOverviewProblem> = new Set<AuditProblem>(['canonical', 'structured-data', 'readiness']);

/** The column a problem shows in, when it has one: the cell then leaves it to the row's name when that leads with it. */
type ProblemCell = 'title' | 'description' | 'image' | 'engines';
const problemCell = (p: SeoOverviewProblem): ProblemCell | null =>
  p.startsWith('title-')
    ? 'title'
    : p.startsWith('description-')
      ? 'description'
      : p === 'image-missing'
        ? 'image'
        : p === 'home-hidden'
          ? 'engines'
          : null;

/**
 * The problem a row is read for first, which alone is said in amber, wherever it shows: the first of its warnings in
 * the overview's order, those no column shows leading. None for a row with only notes, or none search engines can list.
 */
function rowFirst(r: SeoOverviewRow): SeoOverviewProblem | null {
  if (r.level !== 'warning') return null;
  return shownProblems(r).find((p) => shownAsWarning(r, p)) ?? null;
}

/**
 * Whether a row says a problem as a warning rather than a note, as its cells do: a length never; Home hidden and what the
 * audit warns of always; a picture gone from the library always (the audit's warning); anything else only while search
 * engines may list the document.
 */
function shownAsWarning(r: SeoOverviewRow, p: SeoOverviewProblem): boolean {
  if (p === 'title-length' || p === 'description-length') return false;
  if (ALWAYS_WARNINGS.has(p)) return true;
  if (p === 'image-missing' && r.findings.some((f) => f.code === IMAGE_FINDING)) return true;
  return r.listed && WARNING_PROBLEMS.has(p);
}

/** The audit's warning of a document's own sharing image gone from the library (seo-overview.ts IMAGE_FINDING). */
const IMAGE_FINDING = 'SEO_SOCIAL_IMAGE_MISSING';

/**
 * A row's problems in the overview's order, each the way the row shows it: the audit's own once per finding (two
 * placeholder links are two warnings, as Project health counts them), and its warning of a sharing image gone from the
 * library as the picture's own problem, at the picture, whether or not search engines may list the document.
 */
function shownProblems(r: SeoOverviewRow): SeoOverviewProblem[] {
  const lostImage = r.findings.some((f) => f.code === IMAGE_FINDING);
  return PROBLEM_ORDER.flatMap((p) =>
    p === 'image-missing'
      ? r.problems.includes(p) || lostImage
        ? [p]
        : []
      : !r.problems.includes(p)
        ? []
        : AUDIT_PROBLEMS.has(p)
          ? (r.findings.filter((f) => f.code !== IMAGE_FINDING && auditProblem(f.code) === p).map(() => p) as SeoOverviewProblem[])
          : [p]
  );
}

/**
 * What a row says under its name: the problems no column shows (nothing links to an index, a canonical URL, a page
 * type's details, the audit's other warnings), the first in a few words and how many more, quieter. Each problem a
 * column shows is said in its cell, at its value. A document search engines can't list says nothing here: the Search
 * engines column says why.
 */
function rowLead(r: SeoOverviewRow): { tone: 'warn' | 'note'; label: string; first: SeoOverviewProblem; more: string } | null {
  if (r.level === 'excluded') return null;
  const problems = shownProblems(r).filter((p) => !problemCell(p));
  if (!problems.length) return null;
  const first = problems[0];
  // An audit finding leads in its own words, as Project health says it, so the row says what to repair: a link on the
  // page, a heading level skipped. The overview's own problems in a few words.
  const finding = AUDIT_PROBLEMS.has(first)
    ? r.findings.find((f) => f.code !== IMAGE_FINDING && auditProblem(f.code) === first)
    : undefined;
  // As the document's findings rank them: for a document search engines can't list, only what the audit warns of
  // (#4109) is to fix.
  const rest = problems.slice(1);
  const notes = rest.filter((p) => !(ALWAYS_WARNINGS.has(p) || (r.listed && WARNING_PROBLEMS.has(p)))).length;
  const fixes = rest.length - notes;
  // A count stays with its words when the line wraps.
  const said = [fixes ? `${fixes}\u00a0more to\u00a0fix` : '', notes ? `${notes}\u00a0${notes === 1 ? 'note' : 'notes'}` : '']
    .filter(Boolean)
    .join(' and ');
  return {
    tone: ALWAYS_WARNINGS.has(first) || (r.listed && WARNING_PROBLEMS.has(first)) ? 'warn' : 'note',
    label: finding ? finding.message : PROBLEM_LABELS[first],
    first,
    more: said ? `and ${said}` : ''
  };
}

/**
 * A status line with its glyph: words always, a colour only where something is to fix. `muted`: a fix the row's lead
 * already counts, named in ink with the warning's glyph, so each row has one amber diagnosis.
 */
function Status({
  tone,
  muted = false,
  children,
  className = '',
  id,
  spoken
}: {
  tone: 'warn' | 'note' | 'ok' | 'quiet';
  muted?: boolean;
  children: ReactNode;
  className?: string;
  id?: string;
  /** Said first to a screen reader, which hears no glyph: what the words are about and how much they ask. */
  spoken?: string;
}) {
  const Icon = tone === 'warn' ? TriangleAlert : tone === 'note' ? Info : tone === 'ok' ? Check : EyeOff;
  return (
    <span id={id} className={`seo-ov-status ${tone}${muted ? ' muted' : ''} ${className}`}>
      <Icon aria-hidden="true" />
      <span>
        {spoken && <span className="sr-only">{spoken} </span>}
        {children}
      </span>
    </span>
  );
}

/** Whether search engines may list a document, in words. */
function listing(
  r: SeoOverviewRow,
  siteHidden: boolean,
  language: string | undefined
): { tone: 'warn' | 'ok' | 'quiet'; label: string; also?: string } {
  // Short, under a column already named "Search engines"; the row's first cell says what it means for search results.
  // The whole site hidden from search engines (Site visibility) is the cause that counts, whatever the document says
  // itself: a draft or a scheduled entry would not be listed once published either. A document that also asks to be
  // left out says so under it, so turning the site's setting off holds no surprise.
  if (siteHidden)
    return {
      tone: 'quiet',
      label: 'Site hidden',
      ...(r.noindex ? { also: r.home ? 'Home is hidden itself too' : 'Hidden itself too' } : {})
    };
  // Home asked to be left out takes the whole site's front door out of results: said as the problem it is.
  if (r.noindex) return r.home ? { tone: 'warn', label: 'Home is hidden' } : { tone: 'quiet', label: 'Hidden' };
  if (r.draft) return { tone: 'quiet', label: 'After publishing' };
  // Its time alone puts nothing on the website: the first publish after it does, as the writer says.
  if (r.scheduled) return { tone: 'quiet', label: `From the first publish after ${scheduledMoment(r.publishAt, language)}` };
  if (!r.listed) return { tone: 'quiet', label: 'Off the website' };
  // Allowed, not known to be: whether a search engine has listed it is beyond the editor.
  return { tone: 'ok', label: 'Can be listed' };
}

function TextCell({
  t,
  field,
  listed,
  first,
  noteId
}: {
  t: SeoOverviewText;
  field: 'title' | 'description';
  listed: boolean;
  /** The problem the row is read for first (rowFirst), said in amber here when it is this cell's. */
  first: SeoOverviewProblem | null;
  /** The id of the cell's problems, which the row's button is described by. */
  noteId: string;
}) {
  const { source, notes } = textNotes(t, field, listed);
  return (
    <td className="seo-ov-text">
      {/* The words as visitors get them, borrowed or not; clamped, with the whole of them in the row's tooltip and the
          document's previews a click away. Where borrowed words come from, quietly, under them. */}
      {t.text && (
        <span className="seo-ov-words" dir="auto" data-field={field}>
          {t.text}
        </span>
      )}
      {source && <span className="seo-ov-source">{source}</span>}
      {notes.length > 0 && (
        <span className="seo-ov-notes" id={noteId}>
          {notes.map((n) => (
            // A warning that isn't the row's first is named in ink, with the warning's glyph: one amber diagnosis a row.
            <Status
              key={n.id}
              tone={n.tone}
              muted={n.tone === 'warn' && n.id !== first}
              spoken={`${field === 'title' ? 'Search title' : 'Description'}, ${n.tone === 'warn' ? 'to fix' : 'a note'}:`}
            >
              {n.label}
            </Status>
          ))}
        </span>
      )}
    </td>
  );
}

/**
 * A row's sharing picture as links show it, small: the picture itself, described as the library describes it (its
 * checked suggestion, else its own description, else its file's name), so two pictures from the same source can be told
 * apart without seeing them; or a frame for one the editor can't show yet.
 */
function SharingThumb({ asset, devUrl }: { asset: AssetRecord | undefined; devUrl: string | null }) {
  const [failed, setFailed] = useState(false);
  const shown = asset && devUrl && !failed;
  const described = asset
    ? (asset.altSuggestion && !asset.altSuggestionUnchecked ? asset.altSuggestion : '') || asset.description || asset.name
    : '';
  return (
    <span className="seo-ov-thumb" aria-hidden={shown ? undefined : true}>
      {shown ? <AssetImage asset={asset} devUrl={devUrl} cover alt={described} onError={() => setFailed(true)} /> : <ImageIcon />}
    </span>
  );
}

/** Words a row's cell clamps or its button cuts short: overflowing their box. */
const cutShort = (e: Element | null | undefined) => !!e && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1);

/** Whether a row shows all its words: its name and address, and the title and description its cells clamp. */
const rowWhole = (control: HTMLElement): boolean =>
  untruncated(control) && ![...(control.closest('tr')?.querySelectorAll<HTMLElement>('.seo-ov-words') ?? [])].some(cutShort);

/**
 * The SEO view's overview (#707), shown while no document is chosen: every page and post with its search title and
 * description and how each measures up, its sharing image and whether search engines may list it, the ones with
 * something to fix first. "Problems only" leaves out the rest; choosing a row opens that document in the view.
 */
function SeoOverview({
  state,
  problemsOnly,
  onProblemsOnly,
  returnTo,
  reenterTo,
  onFocusRow,
  onOpen,
  siteLocked,
  scroller
}: {
  state: ProjectState;
  /** The view's scroller, which scrolls the table: only the rows in and near it are in the page (#4304). */
  scroller: RefObject<HTMLDivElement | null>;
  /** The site's settings are not this window's to change (read-only, a guest): its notice shows them instead. */
  siteLocked: boolean;
  problemsOnly: boolean;
  onProblemsOnly: (on: boolean) => void;
  returnTo: { current: string | null };
  reenterTo: { current: string | null };
  onFocusRow: (key: string) => void;
  onOpen: (row: SeoOverviewRow) => void;
}) {
  // Every document and where it stands, from the project's SEO report (#4300): none until it is ready.
  const seo = useSeoReport();
  // The preview's address, which a row's sharing picture is loaded from.
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  // Visibility is offered as the bar's Visibility settings is: not in Content mode, nor to a guest without Site settings.
  const visibilityOffered = useStore((s) => siteSettingsGroups(s).includes('visibility'));
  const all = seo?.report.overview ?? NO_ROWS;
  const noun = docWords(state);
  const problems = useMemo(() => seoOverviewProblems(all), [all]);
  const groups = seo?.report.documents ?? NO_GROUPS;
  const { filter, change } = useSeoFilter(seo ? groups : null);
  const filtering = seoFiltering(filter);
  const narrowed = filtering || problemsOnly;
  // The list's own predicate, over the ranked rows. The counts above the table stay the whole site's.
  const matching = filtering ? new Set(groups.flatMap((g) => g.documents.filter((d) => seoMatches(d, filter)).map((d) => d.key))) : null;
  const ranked = problemsOnly ? problems : all;
  const rows = matching ? ranked.filter((r) => matching.has(r.key)) : ranked;
  const excluded = all.filter((r) => !r.listed).length;
  const fixes = all.filter((r) => r.level === 'warning').length;
  const notes = all.filter((r) => r.level === 'note').length;
  const [narrowState, setNarrowState] = useState({ narrowed, total: all.length, restored: false });
  if (narrowState.narrowed !== narrowed || narrowState.total !== all.length) {
    const cleared = narrowState.total === all.length && narrowState.narrowed && !narrowed;
    setNarrowState({ narrowed, total: all.length, restored: cleared });
  }
  const restored = narrowState.restored;
  // Nothing said of matches until the report is ready: an empty list then is no answer.
  const countText = !seo
    ? ''
    : narrowed
      ? rows.length
        ? `Showing ${rows.length} of ${all.length}`
        : matching && !matching.size
          ? `No ${noun.one} matches`
          : matching
            ? `Nothing to fix among the ${noun.many} that match`
            : `No ${noun.any} need a fix`
      : restored
        ? `Showing all ${all.length}`
        : '';
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();
  // What the row under the pointer or the keyboard's focus cuts short, measured as its tooltip would open: the tooltip
  // says those whole, and nothing the row already shows.
  const [cut, setCut] = useState<{ key: string; name: boolean; where: boolean; title: boolean; description: boolean } | null>(null);
  const measureCut = (key: string, control: HTMLElement) => {
    const row = control.closest('tr');
    const next = {
      key,
      name: cutShort(control.querySelector('.seo-ov-name > span:not(.badge)')),
      where: cutShort(control.querySelector('.seo-ov-where')),
      title: cutShort(row?.querySelector('.seo-ov-words[data-field="title"]')),
      description: cutShort(row?.querySelector('.seo-ov-words[data-field="description"]'))
    };
    setCut((c) =>
      c && c.key === key && c.name === next.name && c.where === next.where && c.title === next.title && c.description === next.description
        ? c
        : next
    );
  };
  // The row the keyboard is on, and its neighbours, stay in the page wherever the table is scrolled: each row is a Tab
  // stop, so the next one is always there to go to. So do the first and last, where Tab and Shift+Tab come in.
  const [atRow, setAtRow] = useState<string | null>(null);
  // The row Back or re-entering the view goes to, drawn first and then focused.
  const [sought, setSought] = useState<{ key: string; back: boolean } | null>(null);
  useEffect(() => {
    const backKey = returnTo.current;
    const reenterKey = reenterTo.current;
    returnTo.current = null;
    reenterTo.current = null;
    if (backKey) setSought({ key: backKey, back: true });
    else if (reenterKey) setSought({ key: reenterKey, back: false });
  }, [returnTo, reenterTo]);
  // Back or Escape from a document puts focus on its row while it is still listed, else on what left it out: the search,
  // the kind or collection chosen, else Problems only (or the first row / Search if the document was deleted).
  // Re-entering the view restores the last focused row if it still renders, without falling back to a filter control.
  // Once the report is ready: until then no row is drawn to go back to, and focus the author moves meanwhile (to the
  // search, say) stays where they put it.
  const soughtFocus = useRef<Element | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (!sought || !ref.current) return;
    if (!seo) return void (soughtFocus.current ??= document.activeElement);
    const moved = soughtFocus.current !== undefined && document.activeElement !== soughtFocus.current;
    soughtFocus.current = undefined;
    if (moved) return;
    const { key, back } = sought;
    let at = ref.current.querySelector<HTMLElement>(`[data-seo-row="${CSS.escape(key)}"] .seo-ov-open`);
    if (!at && back) {
      const left = groups.flatMap((g) => g.documents).find((d) => d.key === key);
      const by = !left
        ? '.seo-ov-open, .seo-search input'
        : !matching || matching.has(key)
          ? '.seo-ov-filter input'
          : seoMatches(left, { query: filter.query, scope: 'all' })
            ? '.seo-scope'
            : '.seo-search input';
      at = ref.current.querySelector<HTMLElement>(by);
    }
    if (at) quietFocus(at);
    at?.scrollIntoView({ block: 'nearest' });
  }, [sought, !seo]); // eslint-disable-line react-hooks/exhaustive-deps
  const overviewRow = ({ r, i }: RowShape & { r: SeoOverviewRow; i: number }) => {
    const listed = listing(r, siteNoindex(state.site), state.site.language);
    const imageMissing = r.image === 'none' || r.image === 'gone';
    // A lost sharing image is the audit's warning (#4109) whether or not search engines list the document.
    const imageWarn = r.listed || r.findings.some((f) => f.code === IMAGE_FINDING);
    const first = rowFirst(r);
    const lead = rowLead(r);
    const leadId = `${uid}-lead-${i}`;
    const titleId = `${uid}-title-${i}`;
    const descriptionId = `${uid}-description-${i}`;
    const imageId = `${uid}-image-${i}`;
    const whyId = `${uid}-why-${i}`;
    const asset = r.imageId && Object.hasOwn(state.assets.assets, r.imageId) ? state.assets.assets[r.imageId] : undefined;
    // An index is named for its collection already, and an address says which collection a post is in: the
    // address alone, as the sidebar gives it, and the Index badge.
    const index = r.subject.kind === 'archive' && !r.subject.term;
    const where = r.address;
    // The row's tooltip: whole, what the row cuts short (its address, its title, its description), nothing it shows.
    const mine = cut?.key === r.key ? cut : null;
    const wholeLines = [
      mine?.where && ltrText(where),
      mine?.title && r.title.text && `Search title: ${r.title.text}`,
      mine?.description && r.description.text && `Description: ${r.description.text}`
    ].filter((l): l is string => !!l);
    // Named only while the row cuts its name short: a name shown whole leads with the first of the words that are cut.
    // Until the row is measured the name stands in, so the tooltip always has words to open with.
    const tipLabel = mine && !mine.name && wholeLines.length ? wholeLines[0] : r.name;
    const whole = (tipLabel === r.name ? wholeLines : wholeLines.slice(1)).join('\n') || undefined;
    const imageWords = r.image === 'gone' ? 'Sharing image file missing' : 'No sharing image';
    const imageTone = imageWarn ? 'warn' : 'note';
    const imageMuted = imageWarn && first !== 'image-missing';
    // The row's one Tab stop is described by its whole diagnosis, each problem at the value it is about: what no column
    // shows, then the title's, the description's and the picture's, and why search engines can't list it.
    const { notes: titleNotes } = textNotes(r.title, 'title', r.listed);
    const { notes: descriptionNotes } = textNotes(r.description, 'description', r.listed);
    const describedBy =
      [
        lead && leadId,
        titleNotes.length && titleId,
        descriptionNotes.length && descriptionId,
        imageMissing && imageId,
        (!r.listed || listed.tone === 'warn' || first === 'home-hidden') && whyId
      ]
        .filter(Boolean)
        .join(' ') || undefined;
    return (
      <tr data-row={r.key} data-seo-row={r.key} data-level={r.level} aria-rowindex={i + 2} className="seo-ov-row">
        <th scope="row">
          {/* The row's one action: its hit area covers the whole row (SeoView.css), so the row's highlight never promises more than it does. */}
          {/* Opens on its own only while the row cuts something short: the name, the address, or the words. */}
          {/* Above the row, so it never covers the words it says whole, nor the problems said at them. */}
          <Tooltip label={tipLabel} state={whole} skip={rowWhole} side="top" align="start" className="seo-ov-tip">
            <button
              className="seo-ov-open"
              // Its description is the address alone: the words are in their cells, and the tooltip is for the eye.
              {...{ 'aria-description': where }}
              aria-describedby={describedBy}
              onPointerEnter={(e) => measureCut(r.key, e.currentTarget)}
              onFocus={(e) => {
                measureCut(r.key, e.currentTarget);
                setAtRow(r.key);
                onFocusRow(r.key);
              }}
              onClick={() => onOpen(r)}
            >
              <span className="seo-ov-name">
                {r.home && <House role="img" aria-label="Home page" />}
                {/* Its status first, as every status is said: the name after it may be cut. */}
                {r.draft ? <span className="badge">Draft</span> : r.scheduled && <span className="badge">Scheduled</span>}
                {index && <span className="badge">Index</span>}
                <span dir="auto">{r.name}</span>
              </span>
              <span className="seo-ov-where ellipsis" dir="ltr">
                {where}
              </span>
            </button>
          </Tooltip>
          {lead && (
            <span className="seo-ov-lead" id={leadId}>
              <Status
                tone={lead.tone}
                muted={lead.tone === 'warn' && lead.first !== first}
                spoken={lead.tone === 'warn' ? 'To fix:' : 'A note:'}
              >
                {lead.label}
                {lead.more && <span className="seo-ov-more"> {lead.more}</span>}
              </Status>
            </span>
          )}
          {/* Where the Sharing image column gives way to the words (a narrow view), a missing picture is named under
              the name: for the eye, since the button is described by the column's own words. */}
          {imageMissing && (
            <span className="seo-ov-image-note" aria-hidden="true">
              <Status tone={imageTone} muted={imageMuted}>
                {imageWords}
              </Status>
            </span>
          )}
        </th>
        <TextCell t={r.title} field="title" listed={r.listed} first={first} noteId={titleId} />
        <TextCell t={r.description} field="description" listed={r.listed} first={first} noteId={descriptionId} />
        {/* The picture a shared link shows, and where it comes from; a missing one is the cell's problem. */}
        <td className="seo-ov-image">
          {imageMissing ? (
            <Status tone={imageTone} muted={imageMuted} id={imageId} spoken={`Sharing image, ${imageWarn ? 'to fix' : 'a note'}:`}>
              {imageWords}
            </Status>
          ) : (
            <>
              <SharingThumb key={`${r.imageId}\n${devUrl}`} asset={asset} devUrl={devUrl} />
              <span className="seo-ov-source">{IMAGE_LABELS[r.image]}</span>
            </>
          )}
        </td>
        <td>
          <span id={whyId} className="seo-ov-why">
            <Status
              tone={listed.tone}
              muted={listed.tone === 'warn' && first !== 'home-hidden'}
              spoken={listed.tone === 'warn' ? 'To fix:' : undefined}
            >
              {listed.label}
            </Status>
            {/* Home asking to be left out itself, under the whole site's setting: its own problem, which outlasts the site's. */}
            {listed.also &&
              (r.home ? (
                <Status tone="warn" muted={first !== 'home-hidden'} spoken="To fix:">
                  {listed.also}
                </Status>
              ) : (
                <span className="seo-ov-status ok">{listed.also}</span>
              ))}
          </span>
        </td>
      </tr>
    );
  };
  const held = atRow ? rows.findIndex((r) => r.key === atRow) : -1;
  const kept = [rows[0]?.key, rows.at(-1)?.key, ...(held < 0 ? [] : [rows[held - 1]?.key, atRow, rows[held + 1]?.key]), sought?.key];
  // What holds back every row at once, said once over the table rather than in each: the site has no address yet.
  const noAddress = all.length > 0 && !publicUrl(state.site);
  // The whole site asked to be left out of search results (Site visibility) outranks what any one row says, so it leads,
  // with the way to change it, and the count of rows kept out on their own gives way to it.
  const siteHidden = all.length > 0 && siteNoindex(state.site);
  // While the site is held, the view reads Public's setting, kept for its return, which only Public shows a switch for:
  // the way to it is the choice of who can see the site, never the holding page's own switch.
  const holding = holdingMode(state.site);
  return (
    <div className="seo-ov" ref={ref}>
      {siteHidden && (
        <div className="seo-doc-status seo-ov-site" role="note" data-testid="seo-ov-site-hidden">
          <p className="seo-finding note">
            <EyeOff aria-hidden="true" />
            <span className="seo-finding-text">
              {holding
                ? `${SITE_VISIBILITY_LABELS[holding]} is on, so visitors see the holding page. Once the site is Public again, search engines are asked to leave out the whole site, as its Public setting says, so none of its ${noun.many} can be listed.`
                : `Search engines are asked to leave out the whole site, so none of its ${noun.many} can be listed.`}
            </span>
            {visibilityOffered && (
              <button
                type="button"
                className="link-btn seo-finding-go"
                onClick={() =>
                  openSiteSettings(null, {
                    section: 'site-visibility',
                    control: SITE_SECTION_CONTROLS[holding ? 'visibility' : 'noindex'].focus
                  })
                }
              >
                {siteLocked ? 'Show Visibility' : 'Change in Visibility'}
              </button>
            )}
          </p>
        </div>
      )}
      {noAddress && (
        <div className="seo-doc-status seo-ov-site" role="note">
          <p className="seo-finding note">
            <Info aria-hidden="true" />
            <span className="seo-finding-text">
              The site has no public URL yet, so no search result or shared link can give an address, and shared links can’t show pictures.
            </span>
            <SiteSettingLink
              field="baseUrl"
              className="link-btn seo-finding-go"
              label={siteLocked ? 'Show Site details' : 'Set the public URL'}
            />
          </p>
        </div>
      )}
      <div className="seo-ov-card">
        <div className="seo-ov-head">
          {/* The site's counts, each a word and a glyph, and how many of them the list shows while narrowed: on the left,
            so the search, filter and Problems only to the right never move as the list narrows. */}
          <p className="seo-ov-summary">
            <span className="seo-ov-total">{seo ? plural(all.length, noun.one, noun.many) : `Checking the ${noun.many}`}</span>
            {fixes ? <Status tone="warn">{fixes} to fix</Status> : null}
            {notes ? <Status tone="note">{notes} worth a look</Status> : null}
            {!problems.length && all.length ? <Status tone="ok">Nothing to fix</Status> : null}
            {siteHidden ? (
              <Status tone="quiet">Whole site kept out of search</Status>
            ) : excluded ? (
              <Status tone="quiet">{excluded} kept out of search</Status>
            ) : null}
            {seo && narrowed && (
              <span className="seo-filter-count" aria-hidden="true">
                Showing {rows.length} of {all.length}
              </span>
            )}
          </p>
          <div className="seo-ov-narrow">
            <SeoFilterControls groups={seo ? groups : null} />
            <label className="seo-ov-filter">
              <input type="checkbox" checked={problemsOnly} onChange={(e) => onProblemsOnly(e.target.checked)} /> Problems only
            </label>
          </div>
          <span className="sr-only" aria-live="polite">
            {countText}
          </span>
        </div>
        {rows.length ? (
          <WindowedRows
            table
            scroller={scroller}
            className="seo-ov-table"
            aria-label={`Search status of every ${noun.one.replace(' or ', ' and ')}`}
            aria-rowcount={rows.length + 1}
            keep={kept}
            row={overviewRow}
            blocks={[
              {
                key: 'head',
                node: (
                  <thead>
                    <tr aria-rowindex={1}>
                      <th scope="col">{noun.one === 'page' ? 'Page' : 'Page or post'}</th>
                      <th scope="col">Search title</th>
                      <th scope="col">Description</th>
                      <th scope="col">Sharing image</th>
                      <th scope="col">Search engines</th>
                    </tr>
                  </thead>
                )
              },
              { key: 'rows', rows: rows.map((r, i) => ({ key: r.key, kind: 'row', r, i })), props: {} }
            ]}
          />
        ) : !seo ? null : (
          <p className="seo-ov-empty">
            {!all.length ? (
              'The site has no pages yet.'
            ) : matching ? (
              <>
                {matching.size ? `Nothing to fix among the ${noun.many} that match.` : `No ${noun.one} matches.`}{' '}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    change({ query: '', scope: 'all' });
                    onProblemsOnly(false);
                    ref.current?.querySelector<HTMLElement>('.seo-search input')?.focus();
                  }}
                >
                  Show them all
                </button>
              </>
            ) : siteHidden ? (
              `No ${noun.any} need a fix. Site visibility hides the whole site from search engines until it is turned off.`
            ) : problemsOnly && excluded ? (
              `No ${noun.any} need a fix. Those kept out of search are left out of this list.`
            ) : (
              `Nothing to fix: every ${noun.one === 'page' ? 'page' : 'page and post'} reads well in search results and when shared.`
            )}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * A post's Search & sharing settings in the view (#703), under its previews: the fields the post writer has, saved the
 * same way, whether or not the writer holds the post (savePostSeo). What they show as they are typed reaches the
 * previews and meters through `on`; `preview` is what the previews show now.
 */
function SeoViewPostSettings({
  state,
  subject,
  preview,
  on,
  action,
  ai
}: {
  state: ProjectState;
  subject: Extract<SeoSubject, { kind: 'entry' }>;
  preview: DocumentPreview | null;
  on: TypedSeoOn;
  action: ReactNode;
  ai?: SeoFieldAi;
}) {
  const cardId = useId();
  const post = { collectionId: subject.collectionId, entryId: subject.entryId };
  const collection = Object.hasOwn(state.collections, post.collectionId) ? state.collections[post.collectionId] : undefined;
  const entry = postAt(state, post);
  if (!collection || !entry) return null;
  return (
    <div className="seo-settings">
      <PostSearchFields
        state={state}
        collection={collection}
        entry={entry}
        doc={preview}
        on={on}
        save={(edit) => savePostSeo(post, edit)}
        ids="seo-view"
        ai={ai}
        section={(part, fields) => (
          <SettingsCard id={`${cardId}-${part}`} title={PART_TITLES[part]} action={part === 'search' ? action : undefined}>
            {part === 'search' && <SeoViewEntryAddress state={state} collection={collection} entry={entry} post={post} />}
            {fields}
          </SettingsCard>
        )}
      />
    </div>
  );
}

/**
 * A post's slug in the view, checked as typed with the reason `entry.update` would refuse it with, and saved as its
 * other search settings are. Its refused text is kept apart from the writer's Address field, which stays mounted
 * while hidden.
 */
/** The view on `post` again, at its Address once that shows: text kept there after another document was chosen. */
function reopenEntryAddress(post: { collectionId: string; entryId: string }) {
  const subject = { kind: 'entry' as const, ...post };
  if (!openSeoView(subject)) return;
  const key = seoSubjectKey(subject);
  const at = `.seo-view-holder:not([hidden]) [data-seo-doc="${CSS.escape(key)}"] #seo-view-address`;
  let frames = 30;
  const step = () => {
    // Not once the view has gone on to something else meanwhile.
    const s = getState();
    if (s.workspace !== 'seo' || !s.seoSubject || seoSubjectKey(s.seoSubject) !== key) return;
    const el = document.querySelector<HTMLElement>(at);
    if (el) el.focus();
    else if (--frames > 0) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function SeoViewEntryAddress({
  state,
  collection,
  entry,
  post
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  post: { collectionId: string; entryId: string };
}) {
  const [error, setError] = useState<string | null>(null);
  const noun = entryNounLower(collection);
  // A post's address is the host's in a live session: no guest's role writes it (shared/live/capabilities.ts, #2187).
  const hostOnly = useStore(guestSeoScope) !== 'all';
  return (
    <Field
      label="Address"
      error={hostOnly ? null : error}
      hint={
        hostOnly
          ? `A ${noun}’s address is the host’s to change in a live session.`
          : `The last part of ${entryRoute(collection, entry) ?? ''}`
      }
    >
      <DraftInput
        id="seo-view-address"
        value={entry.slug}
        readOnly={hostOnly}
        keep={seoSlugKey(post)}
        // While the post still has a page of its own, so a row in the view: else its text is offered to copy.
        keepWhile={() => !!seoDocument(getState().snapshot?.state, { kind: 'entry', ...post })}
        reopen={() => reopenEntryAddress(post)}
        check={(v) => {
          const message = entrySlugProblem(getState().snapshot?.state ?? state, post.collectionId, post.entryId, v);
          return message ? { message } : null;
        }}
        onProblem={(p) => setError(p?.message ?? null)}
        onCommit={(v) =>
          v.trim() !== entry.slug ? savePostSeo(post, { fields: { slug: v.trim() }, label: `Change ${noun} address` }) : undefined
        }
      />
    </Field>
  );
}

/** What each part of a document's settings is called on its card. */
const PART_TITLES: Record<SeoFieldPart, string> = {
  search: 'Search result',
  sharing: 'Sharing',
  visibility: 'Search visibility',
  structured: 'Structured data'
};

/**
 * One part of a document's settings, a card of its own as Site settings' are: its title, with its actions at its end
 * (Back to the previews, while they are above rather than beside), and its fields under it.
 */
function SettingsCard({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="seo-card seo-settings-group" aria-labelledby={id}>
      <div className="seo-card-head">
        <h3 id={id}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * A page's Search & sharing and structured data settings in the view (#702): the Inspector's own fields, saving through
 * the same operations under the same labels, with what is typed in them reported through `on` for the previews beside
 * them. They are on screen only while the view is in front, and the Inspector shows the page's fields only while it is
 * not, so the page's text is never in two fields at once: text refused for being too long goes with the field, and
 * comes back wherever the field shows next. While they are away, nothing typed is laid over the previews.
 */
function SeoViewPageSettings({
  state,
  pageId,
  on,
  preview,
  action,
  ai
}: {
  state: ProjectState;
  pageId: string;
  on: TypedSeoOn;
  preview: DocumentPreview | null;
  action: ReactNode;
  ai?: SeoFieldAi;
}) {
  // A page's structured data is the host's in a live session, and its address a collaborator's at most (#2187).
  const outer = useLockedFields();
  const scope = useStore(guestSeoScope);
  const locked = outer || scope !== 'all';
  const content = useStore((s) => contentMode(s.snapshot));
  useEffect(() => () => on.clear(), [on]);
  if (!Object.hasOwn(state.pages, pageId)) return null;
  const page = state.pages[pageId];
  const upd = pageUpdater(page);
  const address = (
    <PageAddressField
      page={page}
      state={state}
      upd={upd}
      id="seo-view-address"
      lockedBecause={
        content
          ? `A page’s address is part of how the site is arranged. ${CONTENT_MODE_UNLOCK}`
          : scope === 'text' || scope === 'none'
            ? 'A page’s address is the host’s to change in a live session.'
            : undefined
      }
    />
  );
  // Typed in the page's language, as the Inspector's are (#2215); its address is a path, in none.
  const language = { lang: pageLanguage(state.site, page), dir: pageDirection(state.site, page) };
  return (
    <div className="seo-settings">
      <PageSearchFields
        page={page}
        state={state}
        draft={isDraftPage(state, page)}
        upd={upd}
        on={on}
        doc={preview}
        ids="seo-view"
        ai={ai}
        section={(part, fields) => (
          <SettingsCard id={`seo-view-${part}-head`} title={PART_TITLES[part]} action={part === 'search' ? action : undefined}>
            {part === 'search' && address}
            <ContentLanguageContext.Provider value={language}>{fields}</ContentLanguageContext.Provider>
          </SettingsCard>
        )}
      />
      <SettingsCard id="seo-view-structured-head" title={PART_TITLES.structured}>
        <fieldset className="seo-field-group" disabled={locked}>
          <StructuredDataFields page={page} upd={upd} />
        </fieldset>
      </SettingsCard>
    </div>
  );
}

/**
 * One document in the view, which holds what is typed for it and not saved yet: one per document and opening (see
 * SeoView's key), so nothing of one document (its surface, its typed text, its structured data) shows for another. Its
 * previews (#701) read the same answers as the previews beside its settings in the Inspector, with that typed text laid
 * over the saved settings; a page's settings sit beside them (#702), and a post's under them (#703).
 */
function SeoViewDocument({
  state,
  doc,
  subject,
  shown,
  locked
}: {
  state: ProjectState;
  doc: SeoDocument;
  subject: SeoSubject;
  shown: boolean;
  locked: boolean;
}) {
  const { typed, on } = useTypedSeo(doc.key);
  // Put away, the view's findings and previews are held as they were (lib/hideable), worked out from the project as it
  // last showed: they are for reading alone, and each change would work them out over the whole site. Its settings stay
  // live, since the post writer reads what they could not save, and they follow what the project saves meanwhile.
  const seen = useShownValue(state, !shown);
  const { overlay, doc: preview } = useDocumentPreview(seen, subject, typed);
  const page = subject.kind === 'page' ? subject.pageId : null;
  // A post synced from an external source is changed there, as the post writer says, whatever the project allows.
  const synced =
    subject.kind === 'entry' &&
    isReadOnlyCollection(Object.hasOwn(state.collections, subject.collectionId) ? state.collections[subject.collectionId] : undefined);
  // A published post is the host's to change in a live session (#4323), as the post writer says: a guest that writes
  // search text reads it here. A viewer's view is locked anyway.
  const writingGuest = useStore((s) => guestSeoScope(s) === 'sharing' || guestSeoScope(s) === 'text');
  const ownEntry = subject.kind === 'entry' ? postAt(state, subject) : null;
  const hostsOwn = writingGuest && ownEntry?.draft === false;
  // Why, worded by where the post stands against the website, as the post bar's badge says it.
  const publishStatus = useStore((s) => s.snapshot?.publishStatus);
  const unexported = useStore((s) => postsExport(s.snapshot));
  const hostsWhy =
    hostsOwn && subject.kind === 'entry' && ownEntry
      ? hostOwnsWhy(postLive(subject.entryId, false, publishStatus, unexported, false, isScheduledEntry(ownEntry)))
      : '';
  const settingsLocked = locked || synced || hostsOwn;
  // Write or Improve with AI on the title and description fields (#3109): left out where they can't be changed
  // (read-only, a synced post), and while the view is put away.
  const ai = useMemo<SeoFieldAi | undefined>(
    () => (settingsLocked || !shown ? undefined : { typed, from: 'view' }),
    [settingsLocked, shown, typed]
  );
  // What the overview says of it, carried here so a finding is in sight, a click from the field that fixes it: from the
  // project's SEO report (#4300), held as it was while the view is put away, as `seen` is. Only the report of the
  // project as it shows (`seen`): one of the project before a save never stands beside the previews of what it saved,
  // so its findings and its all-clear wait for the next.
  const report = useSeoReport(shown);
  const row = useMemo(
    () => (report?.state === seen ? report.report.overview.find((r) => r.key === doc.key) : undefined),
    [report, seen, doc.key]
  );
  // The page type's own details, as its field checks them and in its words (the overview counts the audit's warning
  // about them as `structured-data`), so the all-clear never stands over a Service or Product the page can't describe
  // yet. Warnings first, then notes, each in its own order.
  // Without a page title to name it by, the audit's warning says so as well as what the facts lack, so it is said in its
  // words in place of the view's check of the facts alone.
  const unnamed = !!row?.findings.some((f) => f.destination?.kind === 'pageSeo' && f.destination.field === 'pageTitle');
  const structured = page && row?.listed && !unnamed ? structuredFinding(seen, page) : [];
  const findings = [...(row ? docFindings(withShownLengths(row, preview), docWords(seen), structured.length > 0) : []), ...structured]
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.tone === b.f.tone ? a.i - b.i : a.f.tone === 'warn' ? -1 : 1))
    .map(({ f }) => f);
  // A password protected page or collection (#5515) is left out of search whatever its own switch says: the cause is
  // named, so the switch it leads to is never mistaken for the one that hides it.
  const ownPage = subject.kind === 'page' && Object.hasOwn(seen.pages, subject.pageId) ? seen.pages[subject.pageId] : undefined;
  const passworded = subject.kind === 'page' ? pageProtected(seen, ownPage) : entryProtected(seen, subject.collectionId);
  const ownHidden = subject.kind === 'page' ? !!ownPage?.seo?.noindex : !!ownEntry?.seo?.noindex;
  // While the site is held, the whole site's setting is Public's, kept for its return (shared/seo.ts siteNoindex).
  const held = holdingMode(seen.site);
  const siteHiddenWords = held
    ? `Once the site is Public again, its Public setting asks search engines to leave out the whole site (${SITE_VISIBILITY_LABELS[held]} is on now).`
    : 'Site visibility hides the whole site from search engines.';
  const reason =
    row && !row.listed && !doc.draft
      ? doc.scheduled
        ? `It is scheduled: the website leaves it out until ${scheduledMoment(doc.publishAt, seen.site.language)}, and the first publish after that includes it. Search engines and link previews don’t see it until then. The previews show how it will look.`
        : row.noindex && siteNoindex(seen.site)
          ? `${siteHiddenWords} It asks to be left out itself as well, so the search result shows how it would look if they listed it.`
          : row.noindex && passworded && !ownHidden
            ? `It requires a password, so search engines are asked to leave it out of their results whatever its own setting says. The search result shows how it would look if they listed it.`
            : row.noindex
              ? 'It asks search engines to leave it out of their results, so the search result shows how it would look if they listed it. Shared links to it still show a link preview.'
              : 'It is not on the website, so search engines and link previews don’t see it.'
      : row?.listed && !doc.draft && siteNoindex(seen.site)
        ? `${siteHiddenWords} What follows is how it would show once they may list it.`
        : null;
  // Site-wide, so not one of the document's own findings: without a public URL no result or shared link can give its
  // address. Said once here, with the way to fix it, rather than under every preview.
  const noAddress = !publicUrl(seen.site);
  const clear = !!row && row.listed && !doc.draft && !findings.length && !noAddress && !siteNoindex(seen.site);
  const settingsRef = useRef<HTMLDivElement>(null);
  const previewsRef = useRef<HTMLDivElement>(null);
  /** Bring a field into view and put the cursor in it, as a finding's link does. */
  const goTo = (field: FindingField) => {
    const box = settingsRef.current;
    let el =
      field === 'image'
        ? box?.querySelector<HTMLElement>('[data-seo-field="socialImage"]')
        : field === 'structured'
          ? box?.querySelector<HTMLElement>('#page-structured-type')
          : box?.querySelector<HTMLElement>(`#seo-view-${field}`);
    // The picker's own button, not the ⓘ beside its title.
    if (field === 'image') el = el?.querySelector<HTMLElement>('.insp-image-acts button:not(:disabled)') ?? el;
    // A locked control can't take focus: its row or group does, so the jump still lands on what it shows.
    if (el && (el as HTMLButtonElement).disabled) el = el.closest<HTMLElement>('.switch-row, [data-seo-field], .field') ?? el;
    if (el && el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
    (el ?? box?.querySelector<HTMLElement>('h3'))?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
    // "Choose an image" does what it says: the picker opens, with the field in sight behind it.
    if (field === 'image' && !settingsLocked && el instanceof HTMLButtonElement) el.click();
  };
  /** Back up to the previews from the settings under them (a narrow view), on the tab showing: on the link preview, to
   *  the platform being compared, its card in the stage under the strip (#5951). */
  const toPreviews = () => {
    const root = previewsRef.current;
    const platform = backToPlatform(root);
    const tab = platform ?? root?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!platform) tab?.scrollIntoView({ block: 'start' });
    tab?.focus({ preventScroll: true });
  };
  // The Search & sharing heading's action: the way back up to the previews (while they are above, not beside).
  const action = (
    <span className="seo-settings-actions">
      <button type="button" className="link-btn seo-to-previews" onClick={toPreviews}>
        Back to the previews
      </button>
    </span>
  );
  return (
    <div className="seo-doc" data-seo-doc={doc.key} aria-busy={report?.state !== seen || undefined}>
      <ShareDockSlot />
      <Hideable hidden={!shown}>
        <div className="seo-doc-head">
          {/* Where the document stands, in one card: why search engines don't list it, what locks it, then what to fix,
              each a sentence with the way to its field at its end; else that nothing needs fixing. */}
          {(doc.draft || reason || synced || hostsOwn || findings.length > 0 || noAddress || clear) && (
            <div className="seo-doc-status">
              {doc.draft && (
                <p className="seo-finding">
                  <EyeOff aria-hidden="true" />
                  <span className="seo-finding-text">
                    A draft is left out of the website, so search engines and link previews don’t see it until it’s published. The previews
                    show how it would look once it is.
                  </span>
                </p>
              )}
              {reason && (
                <p className="seo-finding">
                  <EyeOff aria-hidden="true" />
                  <span className="seo-finding-text">{reason}</span>
                  {row?.noindex && !row.home && (
                    <button type="button" className="link-btn seo-finding-go" onClick={() => goTo('noindex')}>
                      {settingsLocked ? 'Show the setting' : 'Review search visibility'}
                    </button>
                  )}
                </p>
              )}
              {synced && (
                <p className="seo-finding" role="note">
                  <Lock aria-hidden="true" />
                  <span className="seo-finding-text">
                    Read-only: this {resultNoun(state, subject)} is synced from an external source. Change it there, or detach the
                    collection to edit it here.
                  </span>
                </p>
              )}
              {hostsOwn && !synced && (
                <p className="seo-finding" role="note" data-testid="seo-host-published">
                  <Lock aria-hidden="true" />
                  <span className="seo-finding-text">
                    Read-only: this {resultNoun(state, subject)} {hostsWhy}, so only the host can change it.
                  </span>
                </p>
              )}
              {(findings.length > 0 || noAddress) && (
                <ul className="seo-findings" aria-label="What to fix">
                  {findings.map((f, i) => (
                    <li key={`${i}:${f.label}`} className={`seo-finding ${f.tone}`}>
                      {f.tone === 'warn' ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
                      <span className="seo-finding-text">{f.label}</span>
                      {/* The header's menu is an archive's remedy (SeoViewArchive), never a field here. */}
                      {f.field && f.field !== 'menu' && (
                        <button type="button" className="link-btn seo-finding-go" onClick={() => goTo(f.field!)}>
                          {settingsLocked
                            ? f.field === 'structured'
                              ? 'Show the page type'
                              : f.field === 'image'
                                ? 'Show the sharing image'
                                : f.field === 'title'
                                  ? 'Show the search title'
                                  : f.field === 'noindex'
                                    ? 'Show the setting'
                                    : f.field === 'canonical'
                                      ? 'Show the canonical URL'
                                      : 'Show the description'
                            : f.field === 'structured'
                              ? 'Edit the page type'
                              : f.field === 'image'
                                ? 'Choose an image'
                                : f.field === 'title'
                                  ? 'Edit the search title'
                                  : f.field === 'noindex'
                                    ? 'Review search visibility'
                                    : f.field === 'canonical'
                                      ? 'Edit the canonical URL'
                                      : 'Edit the description'}
                        </button>
                      )}
                    </li>
                  ))}
                  {noAddress && (
                    <li className="seo-finding note">
                      <Info aria-hidden="true" />
                      <span className="seo-finding-text">
                        The site has no public URL yet, so search results and shared links can’t give this {resultNoun(state, subject)}’s
                        address{preview?.card.image ? ', and shared links can’t show its picture' : ''}.
                      </span>
                      <SiteSettingLink
                        field="baseUrl"
                        className="link-btn seo-finding-go"
                        label={settingsLocked ? 'Show Site details' : 'Set the public URL'}
                      />
                    </li>
                  )}
                </ul>
              )}
              {clear && (
                <p className="seo-clear seo-finding ok">
                  <Check aria-hidden="true" />
                  <span className="seo-finding-text">{allClear(preview)}</span>
                </p>
              )}
            </div>
          )}
          {/* Under the previews while the view is narrow: a way straight down to the fields. */}
          <button type="button" className="link-btn seo-doc-jump" onClick={() => goTo('title')}>
            Go to the settings
          </button>
        </div>
        <div className="seo-doc-previews" ref={previewsRef}>
          <SeoPreview
            state={seen}
            subject={subject}
            overlay={overlay}
            doc={preview}
            shown={shown}
            onEditType={page ? () => goTo('structured') : undefined}
            onSettings={() => goTo('title')}
            stateSaid
          />
        </div>
      </Hideable>
      {/* Locked (a project open read-only, a synced post), the settings stay in sight: their text read-only, still
          focusable, selectable and copyable, every other control disabled, and nothing dropped on them imported. */}
      <div
        ref={settingsRef}
        className="seo-doc-settings"
        data-locked={settingsLocked || undefined}
        onDropCapture={settingsLocked ? (e) => (e.preventDefault(), e.stopPropagation()) : undefined}
        onDragOverCapture={settingsLocked ? (e) => e.stopPropagation() : undefined}
      >
        <LockedFields value={settingsLocked}>
          {page && shown && <SeoViewPageSettings state={state} pageId={page} on={on} preview={preview} action={action} ai={ai} />}
          {subject.kind === 'entry' && (
            <SeoViewPostSettings state={state} subject={subject} preview={preview} on={on} action={action} ai={ai} />
          )}
        </LockedFields>
      </div>
    </div>
  );
}

/**
 * A collection's index, or a term's archive, in the view (#1802): its previews and findings as for any other document,
 * and what it says of itself. Its search title and its description are its collection's (an index) or its term's own, else
 * the wording the website writes for it, and its sharing image the site's. Search
 * engines may list an index while the website publishes it; a term's archive can ask them not to.
 */
function SeoViewArchive({
  state,
  doc,
  subject,
  shown,
  locked
}: {
  state: ProjectState;
  doc: SeoDocument;
  subject: ArchiveViewSubject;
  shown: boolean;
  locked: boolean;
}) {
  const headId = useId();
  const seen = useShownValue(state, !shown);
  const archive = seoDocument(seen, subject)?.archive ?? doc.archive;
  // The title and the description as they are typed, laid over the project for the previews and the meters, as a page's
  // and a post's are: what they would show is in sight before it is saved. The findings stay the saved
  // project's, a length measured as shown.
  const [typed, setTyped] = useState<ArchiveText>({});
  const onTyped = useMemo(() => {
    const on = (field: keyof ArchiveText) => (dirty: boolean, text: string) =>
      setTyped((t) => ({ ...t, [field]: dirty ? text : undefined }));
    return { seoTitle: on('seoTitle'), description: on('description') };
  }, []);
  const shownState = useMemo(() => withArchiveText(seen, subject, typed), [seen, subject, typed]);
  const preview = useMemo(
    () =>
      archive
        ? previewArchive(shownState, archive, {
            title: !!ownArchiveTitle(shownState, subject.collectionId, subject.term),
            description: !!archiveOwnDescription(shownState, subject)
          })
        : null,
    [shownState, archive, subject]
  );
  // From the project's SEO report of the project as it shows (#4300), as a page's and a post's are.
  const report = useSeoReport(shown);
  const row = useMemo(
    () => (report?.state === seen ? report.report.overview.find((r) => r.key === doc.key) : undefined),
    [report, seen, doc.key]
  );
  const findings = row ? docFindings(withShownLengths(row, preview), docWords(seen)) : [];
  const noAddress = !publicUrl(seen.site);
  // As a document: one search engines can't list (a term's archive asked to be left out) isn't "clear", it is left out.
  // Nor is one on a site hidden from search engines as a whole (Site visibility), whose pages all say noindex.
  const clear = !!row && row.listed && !findings.length && !noAddress && !siteNoindex(seen.site);
  const settingsRef = useRef<HTMLDivElement>(null);
  /** Bring the search title or the description into view and put the cursor in it, as a finding's link does. */
  const goTo = (field: 'title' | 'description') => {
    const el = settingsRef.current?.querySelector<HTMLElement>(`#seo-view-${field}`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  };
  const { collectionId, term } = subject;
  // Nothing links to it: the header's menu in the collection's language takes the link, for an author who may edit it;
  // otherwise its address is copied, for a link in a page or a menu elsewhere.
  const menu = locked
    ? null
    : Object.hasOwn(state.collections, collectionId)
      ? (headerMenu(state, collectionLanguage(state, state.collections[collectionId].settings)) ?? headerMenu(state))
      : null;
  const editMenu = () => {
    // The menu is edited on the page, in the Inspector: the view gives the canvas back, as choosing Pages does.
    setState(viewChoice(getState(), 'pages'));
    editHeaderMenu(menu ?? undefined);
  };
  const base = publicUrl(seen.site);
  const fullAddress = base ? base + routeUrl(doc.address) : doc.address;
  // The address a copy was refused for, shown whole in a field of its own, selected, to copy by hand: the editor's text
  // is not selectable, and the address the finding says is the route alone. It stays until the address changes.
  const [uncopied, setUncopied] = useState<string | null>(null);
  const uncopiedRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!uncopied) return;
    uncopiedRef.current?.focus();
    uncopiedRef.current?.select();
  }, [uncopied]);
  const copyAddress = () => {
    const text = fullAddress;
    void copyText(text).then((ok) => {
      if (ok) {
        toast(`Copied ${text}`, 'info');
        return;
      }
      setUncopied(text);
      // The field may be there already from an earlier refusal: focused and selected again either way.
      uncopiedRef.current?.focus();
      uncopiedRef.current?.select();
      toast('Couldn’t copy the address. It’s selected below, ready to copy.', 'error');
    });
  };
  const offersAi = useStore(aiHandoffOffered);
  const content = useStore((s) => contentMode(s.snapshot));
  // Content mode refuses every collection setting, its search text among them.
  const textLocked = locked || content;
  const collection = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  if (!collection) return null;
  const name = collection.settings.name || collectionId;
  const termLabel = term ? doc.title || term.id : '';
  const description = archiveOwnDescription(state, subject);
  const fallback = defaultArchiveDescription(state, collectionId, term);
  const hidden = !!term && archiveNoindex(state, { collectionId, term });
  // A password protected collection's index and archives (#5515) are never listed, as their previews say: the cause is
  // named, so neither the archive's own switch nor its index's Can be listed reads as it being listed.
  const collectionPassword = entryProtected(state, collectionId);
  const termKind = term?.taxonomy === 'tags' ? 'tag' : term?.taxonomy === 'categories' ? 'category' : 'term';
  const ownTitle = ownArchiveTitle(state, collectionId, term);
  const defaultTitle = archiveWords(withArchiveText(state, subject, { seoTitle: '' }), { collectionId, term, page: 1, pages: 1 }).title;
  const keepAt = term
    ? `seo:collection:${collectionId}:${term.taxonomy === 'tags' ? 'tag' : term.taxonomy === 'categories' ? 'category' : `terms:${term.taxonomy}`}:${term.id}`
    : `seo:collection:${collectionId}`;
  const commitText = (text: ArchiveText, what: string) =>
    commitOps(
      [
        term
          ? { type: 'collection.update', collectionId, termSearch: { taxonomyId: term.taxonomy, termId: term.id, ...text } }
          : { type: 'collection.update', collectionId, ...text }
      ],
      term ? `Change the “${termLabel}” archive ${what}` : `Change the ${name} index ${what}`
    );
  // What its findings have the AI write: a title it shares, which results can't tell apart, else its description.
  const aiField =
    !row?.problems.includes('title-duplicate') && row?.problems.some((p) => p.startsWith('description-')) ? 'description' : 'title';
  const order = collection.settings.entryOrder;
  const ordered =
    Array.isArray(order) &&
    (archive
      ? archive.entryIds.some((id) => order.includes(id))
      : order.some((id) => typeof id === 'string' && Object.hasOwn(collection.entries, id) && collection.entries[id]?.draft === false));
  const sort = archiveSortOf(collection.settings);
  const sortedBy = sort && browseChoices(collection.settings).sorts.find((c) => c.key === sort.field)?.label;
  const orderNote = sortedBy
    ? `by “${sortedBy}”, ${sort.direction === 'asc' ? 'ascending' : 'descending'}`
    : ordered
      ? 'in collection order'
      : 'newest first';
  // Only those dated today or later, or before today, as of the day the website is published (#4227).
  const dates = archiveDatesOf(collection.settings);
  const datedNote = dates
    ? ` whose “${entryFieldLabel(collection, dates.field)}” is ${dates.show === 'upcoming' ? 'today or later' : 'before today'} on the day the site is published`
    : '';
  return (
    <div className="seo-doc" data-seo-doc={doc.key} aria-busy={report?.state !== seen || undefined}>
      <ShareDockSlot />
      <Hideable hidden={!shown}>
        <div className="seo-doc-head">
          {/* What the website makes of it, then what to fix, in one card as a page's or a post's are. */}
          <div className="seo-doc-status">
            <p className="seo-finding">
              <LayoutList aria-hidden="true" />
              <span className="seo-finding-text">
                {!term
                  ? `The website writes this page from ${name}: it lists its published entries${datedNote}, ${orderNote}.`
                  : `The website writes this page from ${name}: it lists the published entries in “${termLabel}”${datedNote}, ${orderNote}.`}
                {archive && archive.pages > 1 ? ` Its ${archive.pages} pages say the same, each at its own address.` : ''}
              </span>
            </p>
            {(findings.length > 0 || noAddress) && (
              <ul className="seo-findings" aria-label="What to fix">
                {findings.map((f, i) => (
                  <li key={`${i}:${f.label}`} className={`seo-finding ${f.tone}`}>
                    {f.tone === 'warn' ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
                    <span className="seo-finding-text">
                      {f.label}
                      {f.field === 'menu' && (
                        <>
                          {' '}
                          Its address is{' '}
                          <span className="mono" dir="ltr">
                            {doc.address}
                          </span>
                          .
                        </>
                      )}
                    </span>
                    {(f.field === 'title' || f.field === 'description') && (
                      <button type="button" className="link-btn seo-finding-go" onClick={() => goTo(f.field as 'title' | 'description')}>
                        {`${textLocked ? 'Show' : 'Edit'} the ${f.field === 'title' ? 'search title' : 'description'}`}
                      </button>
                    )}
                    {f.field === 'image' && (
                      <SiteSettingLink
                        field="socialImage"
                        className="link-btn seo-finding-go"
                        label={locked ? 'Show Site details' : 'Set a site image'}
                      />
                    )}
                    {f.field === 'menu' &&
                      (menu ? (
                        <button type="button" className="link-btn seo-finding-go" onClick={editMenu}>
                          Edit header menu
                        </button>
                      ) : (
                        <button type="button" className="link-btn seo-finding-go" onClick={copyAddress}>
                          Copy address
                        </button>
                      ))}
                    {f.field === 'menu' && !menu && uncopied === fullAddress && (
                      <input
                        ref={uncopiedRef}
                        className="input mono seo-uncopied"
                        dir="ltr"
                        readOnly
                        value={uncopied}
                        aria-label="Address to copy"
                        spellCheck={false}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                    )}
                  </li>
                ))}
                {noAddress && (
                  <li className="seo-finding note">
                    <Info aria-hidden="true" />
                    <span className="seo-finding-text">
                      The site has no public URL yet, so search results and shared links can’t give this page’s address
                      {preview?.card.image ? ', and shared links can’t show its picture' : ''}.
                    </span>
                    <SiteSettingLink
                      field="baseUrl"
                      className="link-btn seo-finding-go"
                      label={locked ? 'Show Site details' : 'Set the public URL'}
                    />
                  </li>
                )}
              </ul>
            )}
            {clear && (
              <p className="seo-clear seo-finding ok">
                <Check aria-hidden="true" />
                <span className="seo-finding-text">{allClear(preview)}</span>
              </p>
            )}
          </div>
          {/* The AI writes its description, and a search title of its own when it shares one; its image is the site's. */}
          {offersAi &&
            !textLocked &&
            (aiField === 'description' || row?.problems.includes('title-duplicate')) &&
            archiveHandoff(state, collectionId, term, aiField) && (
              <div className="seo-preview-ai">
                <AiHandoffButton
                  label="Fix with AI"
                  request={() => archiveHandoff(getState().snapshot?.state ?? state, collectionId, term, aiField)}
                />
              </div>
            )}
        </div>
        <div className="seo-doc-previews">
          <SeoPreview state={seen} subject={subject} overlay={seen} doc={preview} shown={shown} />
        </div>
      </Hideable>
      <div className="seo-doc-settings" data-locked={locked || undefined} ref={settingsRef}>
        <LockedFields value={locked}>
          <div className="seo-settings">
            <SettingsCard id={`${headId}-search`} title={PART_TITLES.search}>
              <LockedFields value={textLocked}>
                <Field
                  label="Search title"
                  hint={<LengthMeter kind="title" doc={preview} />}
                  info={`The title search results, link previews and the browser tab show. The ${term ? termKind : 'collection'}’s name and address stay as they are. ${textLocked ? 'With none of its own it uses' : 'Leave empty to use'} “${defaultTitle}”.`}
                >
                  <DraftInput
                    id="seo-view-title"
                    prose
                    wrap
                    className="input input-wrap"
                    quietCount
                    metered
                    limit={TEXT_LIMITS.seoTitle}
                    keep={`${keepAt}:seoTitle`}
                    // As the description's below.
                    keepWhile={() => !!seoDocument(getState().snapshot?.state, subject)}
                    value={ownTitle}
                    placeholder={defaultTitle}
                    onDirty={onTyped.seoTitle}
                    onCommit={(v) => commitText({ seoTitle: v }, 'search title')}
                  />
                </Field>
                <Field
                  label="Description"
                  hint={<LengthMeter kind="description" doc={preview} />}
                  info={`For search results and link previews of ${doc.address}. Left empty, they get the wording shown.`}
                >
                  <DraftInput
                    id="seo-view-description"
                    multiline
                    quietCount
                    limit={TEXT_LIMITS.pageDescription}
                    // A place of its own: the Pages panel's index settings stay mounted while hidden, and two controls of one
                    // place on screen at once could each put back or drop what the other kept.
                    keep={`${keepAt}:description`}
                    // Only while the website still publishes this archive, the one place its draft can be taken up again: once
                    // it goes (its last entry unpublished, its pages turned off), the draft is offered to copy.
                    keepWhile={() => !!seoDocument(getState().snapshot?.state, subject)}
                    value={description}
                    placeholder={fallback}
                    onDirty={onTyped.description}
                    onCommit={(v) => commitText({ description: v }, 'description')}
                  />
                </Field>
              </LockedFields>
              {content && !locked && (
                <p className="field-hint">A collection’s settings are part of how the site is arranged. {CONTENT_MODE_UNLOCK}</p>
              )}
            </SettingsCard>
            <SettingsCard id={`${headId}-sharing`} title={PART_TITLES.sharing}>
              <Field label="Sharing image" info="Every collection index and term archive is shared with the site’s sharing image.">
                <div className="field-hint seo-image-status">
                  <span>{preview?.card.image ? 'The site’s sharing image' : 'None: the site has no sharing image'}</span>
                  {!locked && (
                    <SiteSettingLink field="socialImage" label={preview?.card.image ? 'Change site image' : 'Set a site image'} />
                  )}
                </div>
              </Field>
            </SettingsCard>
            <SettingsCard id={`${headId}-visibility`} title={PART_TITLES.visibility}>
              {term ? (
                <SwitchRow
                  checked={hidden}
                  disabled={locked || content}
                  onChange={(v) =>
                    void commitOps(
                      [{ type: 'collection.update', collectionId, termSearch: { taxonomyId: term.taxonomy, termId: term.id, noindex: v } }],
                      v
                        ? `Hide the “${termLabel}” ${termKind} archive from search engines`
                        : `Let search engines list the “${termLabel}” ${termKind} archive`
                    )
                  }
                  label="Hide from search engines"
                  hint={
                    content
                      ? `A collection’s settings are part of how the site is arranged. ${CONTENT_MODE_UNLOCK}`
                      : collectionPassword
                        ? `${name} requires a password, so search engines are asked not to list this archive whatever this says.`
                        : 'When on, search engines are asked not to list this archive, and the sitemap leaves it out. Visitors can still open it and follow its links.'
                  }
                />
              ) : (
                <Field
                  label="Search engines"
                  info="While the website publishes it, search engines may list it. Turn the collection’s index off in its settings to leave it out of the website."
                >
                  <p className="seo-archive-value">
                    {siteNoindex(state.site)
                      ? 'Asked not to list it: Site visibility hides the whole site'
                      : collectionPassword
                        ? `Asked not to list it: ${name} requires a password (Require a password, in the collection’s settings)`
                        : 'Can be listed'}
                  </p>
                </Field>
              )}
            </SettingsCard>
          </div>
        </LockedFields>
      </div>
    </div>
  );
}

/** The field or place that fixes a finding; `menu`, the header's menu, for an archive nothing links to. */
type FindingField = 'title' | 'description' | 'image' | 'noindex' | 'structured' | 'canonical' | 'menu';

/** What an index or a term's archive says of itself that is typed here: its search title and its description. */
type ArchiveText = { seoTitle?: string; description?: string };

/** The project with an index's or a term archive's words as typed, for its previews while they are not saved yet. */
function withArchiveText(state: ProjectState, subject: ArchiveViewSubject, typed: ArchiveText): ProjectState {
  const text = Object.fromEntries(Object.entries(typed).filter(([, v]) => v !== undefined)) as ArchiveText;
  if (!Object.keys(text).length) return state;
  const collection = Object.hasOwn(state.collections, subject.collectionId) ? state.collections[subject.collectionId] : undefined;
  if (!collection) return state;
  const { settings } = collection;
  let next = settings;
  if (!subject.term) next = { ...settings, ...text };
  else {
    const { taxonomy: taxonomyId, id: termId } = subject.term;
    const taxonomy = settings.taxonomies && Object.hasOwn(settings.taxonomies, taxonomyId) ? settings.taxonomies[taxonomyId] : undefined;
    const term = taxonomy && Object.hasOwn(taxonomy.terms, termId) ? taxonomy.terms[termId] : undefined;
    if (!taxonomy || !term) return state;
    next = {
      ...settings,
      taxonomies: {
        ...settings.taxonomies,
        [taxonomyId]: { ...taxonomy, terms: { ...taxonomy.terms, [termId]: { ...term, ...text } } }
      }
    };
  }
  return { ...state, collections: { ...state.collections, [subject.collectionId]: { ...collection, settings: next } } };
}

/**
 * A page type whose details can't all be used, in the view's words. The audit warns of it (Project health lists it as a
 * warning), so it is one here too (#4109); its row in the overview carries the same warning as `structured-data`.
 */
function structuredFinding(state: ProjectState, pageId: string): Array<{ tone: 'warn'; label: string; field: FindingField }> {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  const found = inspectPageStructuredData(page?.seo?.structuredData);
  if (!found.issues.length) return [];
  const what = PAGE_STRUCTURED_TYPE_LABELS[found.type];
  const label = found.issues.some((i) => i.field === 'type')
    ? 'Its saved page type can’t be used, so search engines are told it is a plain web page.'
    : found.ready
      ? `Some of its ${what} details can’t be used, so search engines get it without them.`
      : `Its ${what} details aren’t complete, so search engines don’t get them yet.`;
  return [{ tone: 'warn', label, field: 'structured' }];
}
const FINDING_FIELDS: Partial<Record<SeoOverviewProblem, FindingField>> = {
  // An archive nobody links to is fixed with a link to it, most often in the header's menu (SeoViewArchive); its other
  // findings are fixed in its collection, not in a field here.
  'archive-unlinked': 'menu',
  'home-hidden': 'noindex',
  'title-missing': 'title',
  'title-duplicate': 'title',
  'title-length': 'title',
  'description-missing': 'description',
  'description-duplicate': 'description',
  'description-inherited': 'description',
  'description-length': 'description',
  'image-missing': 'image',
  canonical: 'canonical'
};

/**
 * A document's findings in full sentences, the ones that count in search results first, each with the field that fixes
 * it. `structuredSaid`: structuredFinding already says what its page type's details lack, in the view's own words; the
 * audit's words stand in where it says nothing (a Product with every fact but no page title to name it by).
 */
function docFindings(
  r: SeoOverviewRow,
  noun: { one: string; many: string },
  structuredSaid = false
): Array<{ tone: 'warn' | 'note'; label: string; field?: FindingField }> {
  // Amber only for what counts in search results now: anything a document search engines can't list would need is a
  // note, Home hidden aside, which is the problem itself, and the audit's own warnings, which Project health lists as
  // warnings however the document is listed (#4109).
  const tone = (p: SeoOverviewProblem) => (ALWAYS_WARNINGS.has(p) ? 'warn' : !r.listed || !WARNING_PROBLEMS.has(p) ? 'note' : 'warn');
  // The documents it shares words with, by name while they are few. They are the ones search engines may list, which says
  // nothing of whether the host has them yet, so they are "other" pages, never "published" ones.
  const otherDocs = (n: number) => plural(n, `other ${noun.one}`, `other ${noun.many}`);
  const others = (t: SeoOverviewText, verb: boolean) => {
    const names = t.peers.length && t.peers.length <= 3 ? t.peers.map((n) => `“${n}”`) : null;
    const who = names
      ? names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      : otherDocs(t.duplicates);
    return `${who}${verb ? (t.duplicates === 1 ? ' has' : ' have') : ''}`;
  };
  const said: Record<Exclude<SeoOverviewProblem, AuditProblem>, string> = {
    'home-hidden': 'Home, the site’s main page, asks search engines to leave it out of their results.',
    'title-missing': 'It has no search title.',
    'title-duplicate': `${others(r.title, true)} the same search title, so results can’t tell them apart.`,
    'title-length': lengthFinding(r.title, 'title'),
    'description-missing': 'It has no description.',
    'description-duplicate': `${others(r.description, true)} the same description${r.description.from === 'excerpt' ? ': this one uses its excerpt, so write one of its own' : ''}.`,
    // Said without naming the others: the site's description is Home's, and this one is what needs words (#4212).
    'description-inherited': `It has no description of its own, so it shows the site’s: the same words as ${otherDocs(r.description.duplicates)}. Write one of its own.`,
    'description-length': lengthFinding(r.description, 'description'),
    'image-missing':
      r.image === 'gone' ? 'Its sharing image is missing from Assets.' : 'It has no sharing image, so shared links show no picture.',
    'archive-empty':
      'It is a page of the website with no published entries to list. Publish an entry, or turn the collection’s index off until it has one.',
    'archive-unlinked':
      'No link on the rest of the site leads to it or to any of its entries, so visitors and search engines may never find it. Link to it from a menu or a page.'
  };
  return PROBLEM_ORDER.filter((p) => r.problems.includes(p)).flatMap<{ tone: 'warn' | 'note'; label: string; field?: FindingField }>((p) =>
    p === 'structured-data' && structuredSaid
      ? []
      : AUDIT_PROBLEMS.has(p)
        ? r.findings.filter((f) => auditProblem(f.code) === p).map((f) => auditFinding(p, f))
        : [{ tone: tone(p) as 'warn' | 'note', label: said[p as Exclude<SeoOverviewProblem, AuditProblem>], field: FINDING_FIELDS[p] }]
  );
}

/**
 * One of the audit's warnings, in its words: with the field here that fixes it, or, with nowhere in the editor to send
 * the author (nothing links to the page), what to do about it, as Project health says it. A finding fixed elsewhere
 * (a link in the text, a picture's alt text) is reached through Open in editor.
 */
function auditFinding(p: SeoOverviewProblem, f: SeoFinding): { tone: 'warn'; label: string; field?: FindingField } {
  const field: FindingField | undefined =
    p === 'canonical'
      ? 'canonical'
      : p === 'structured-data'
        ? f.destination?.kind === 'pageSeo' && f.destination.field === 'structuredData'
          ? 'structured'
          : undefined
        : f.code === 'SEO_SOCIAL_IMAGE_MISSING'
          ? 'image'
          : undefined;
  const label = field || f.destination || !f.explanation ? f.message : `${f.message} ${f.explanation}`;
  return { tone: 'warn', label, field };
}

/**
 * The SEO view (#700), in the canvas's place while its panel shows: the document chosen in the list, by its title and
 * address, with its previews (#701), or the overview of every document (#707) while none is chosen. The canvas stays
 * loaded underneath, as it was. `shown` says whether the view is in front: its structured data and its overview are
 * worked out only then.
 */
/**
 * A page's fields are in one place at a time: the SEO view while it is in front, else the Inspector. A field with focus
 * in the Inspector as the view comes in front (the sidebar's shortcut works from a field) is left first, as a click away
 * would leave it, so what it holds is saved, or kept as refused, by its own control before the view takes its place.
 * The editor runs this, always mounted: the view is built the first time it comes in front, after that change.
 */
export function useLeaveInspectorForSeo(): void {
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        // Site settings (#2894) takes the Inspector's place in front of the page the same way.
        const now = activeWorkspace(s);
        if (activeWorkspace(prev) !== now && (now === 'seo' || now === 'site')) leaveField(document.getElementById('dock-panel-inspect'));
      }),
    []
  );
}

export const SeoView = memo(function SeoView({ shown }: { shown: boolean }) {
  const hidden = !shown;
  const root = useRef<HTMLElement>(null);
  // A field with focus in the view as it goes (another document chosen, the canvas back) is left first, as a click away
  // would leave it; the Inspector's, as the view comes in front, is left by useLeaveInspectorForSeo.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const was = activeWorkspace(prev) === 'seo';
        const is = activeWorkspace(s) === 'seo';
        const subject = (x: SeoViewSubject | null) => (x ? seoSubjectKey(x) : null);
        if (was && (!is || subject(s.seoSubject) !== subject(prev.seoSubject))) leaveField(root.current);
      }),
    []
  );
  const snap = useStore((s) => s.snapshot);
  const guest = useStore(isRemoteShell);
  // Visibility settings are a link only where Site settings is offered (not in Content mode, not to every guest).
  const siteSettings = useStore((s) => siteSettingsGroups(s).includes('visibility'));
  const subject = useStore((s) => s.seoSubject);
  const state = snap?.state;
  const readOnly = snap?.readOnly ?? null;
  // A copy editor writes search text in a project otherwise read-only to it (#2187), while its editing is not paused; a
  // collection's or a grouping's archive is a collection's setting, which is the host's.
  const locked = !!readOnly && !copyEditing(snap);
  const archiveLocked = !!readOnly || guest;
  const doc = seoDocument(state, subject);
  const collection = doc && doc.subject.kind !== 'page' && state ? state.collections[doc.subject.collectionId]?.settings.name : undefined;
  const status = entryStatus(doc, state, snap);
  const openLabel = useStore((s) => (doc ? seoOpenLabel(s, doc.subject) : null));
  const workspaceKey = snap?.workspaceKey ?? '';
  // The overview's filter is kept while a document is open, so Back returns to the list as it was.
  const [problemsOnlyFor, setProblemsOnlyFor] = useState<{ workspaceKey: string; on: boolean }>({ workspaceKey: '', on: false });
  const problemsOnly = problemsOnlyFor.workspaceKey === workspaceKey && problemsOnlyFor.on;
  const setProblemsOnly = (on: boolean) => setProblemsOnlyFor({ workspaceKey, on });
  // Which of the site-wide lists shows while no document is chosen: the overview, or the sitemap's coverage (#4550). Each
  // project starts on the overview, and so does the way back from a document, where focus returns to its row.
  const [siteTabFor, setSiteTabFor] = useState<{ workspaceKey: string; tab: 'overview' | 'sitemap' }>({
    workspaceKey: '',
    tab: 'overview'
  });
  const siteTab = siteTabFor.workspaceKey === workspaceKey ? siteTabFor.tab : 'overview';
  const setSiteTab = (tab: 'overview' | 'sitemap') => setSiteTabFor({ workspaceKey, tab });
  if (doc && siteTab !== 'overview') setSiteTabFor({ workspaceKey, tab: 'overview' });
  const returnTo = useRef<string | null>(null);
  const reenterTo = useRef<string | null>(null);
  const lastOverviewRow = useRef<{ workspaceKey: string; key: string } | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const shownKey = useRef<string | null>(null);
  const shownSubject = useRef<SeoViewSubject | null>(null);
  const viewFocused = useRef(false);
  const wasHidden = useRef(hidden);
  const seenWorkspace = useRef(workspaceKey);
  // Before the overview's own effect, which reads where to put focus:
  // - Leaving a document for the overview (Back, Escape, or the document deleted while focus was in the view) returns
  //   focus to its row or what left it out, unless focus moved to another panel (e.g. clicking Overview in the sidebar).
  // - Re-entering the view on the overview restores the last focused row if it still renders.
  useLayoutEffect(() => {
    const projectChanged = seenWorkspace.current !== workspaceKey;
    seenWorkspace.current = workspaceKey;
    const was = shownKey.current;
    const wasSubject = shownSubject.current;
    shownKey.current = doc?.key ?? null;
    shownSubject.current = doc?.subject ?? null;
    const prevHidden = wasHidden.current;
    wasHidden.current = hidden;
    if (projectChanged) {
      lastOverviewRow.current = null;
      returnTo.current = null;
      reenterTo.current = null;
      return;
    }
    if (hidden) {
      returnTo.current = null;
      reenterTo.current = null;
      viewFocused.current = false;
      return;
    }
    if (!doc && was && !returnTo.current) {
      const active = document.activeElement;
      const inOtherChrome = active instanceof HTMLElement && active !== document.body && !root.current?.contains(active);
      const stillInProject = !!state && !!seoDocument(state, wasSubject);
      if (!inOtherChrome && (stillInProject || viewFocused.current)) returnTo.current = was;
    } else if (!doc && prevHidden && !returnTo.current && lastOverviewRow.current?.workspaceKey === workspaceKey) {
      reenterTo.current = lastOverviewRow.current.key;
    }
  }, [doc?.key, hidden, workspaceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (doc && opened.current && backRef.current) quietFocus(backRef.current);
    opened.current = false;
  }, [doc?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another document opens at its top, its previews in sight, wherever the last one was scrolled to.
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (doc && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [doc?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // The view's height, for the previews beside the settings: they stay in sight as the settings scroll, so they are
  // never taller than the view, and a tab taller than that scrolls inside itself under the tabs (SeoView.css).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => el.style.setProperty('--seo-room', `${el.clientHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const back = () => {
    returnTo.current = doc?.key ?? null;
    setState({ seoSubject: null });
  };
  // Put away (the post writer, another panel): a field being typed in commits now, as leaving it does, before anything
  // that view shows can act on the document (the writer's Publish), rather than whenever the browser lets go of it.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (hidden && at instanceof HTMLElement && root.current?.contains(at)) at.blur();
  }, [hidden]);
  return (
    <section
      className="seo-view"
      aria-label="SEO view"
      ref={root}
      onFocusCapture={() => {
        viewFocused.current = true;
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) viewFocused.current = false;
      }}
    >
      <div className="seo-bar">
        {doc ? (
          <>
            {/* Escape steps back to the overview from a document (Editor's key handler), so its key is shown here, and
                on Close only once the overview is in front. */}
            <Tooltip label="Back to overview" keys={subject ? '⎋' : undefined}>
              <button ref={backRef} className="btn btn-sm btn-ghost seo-back" aria-label="Back to overview" onClick={back}>
                <ArrowLeft aria-hidden="true" />
                <span className="seo-back-words">Overview</span>
              </button>
            </Tooltip>
            <span className="seo-bar-sep" aria-hidden="true" />
            {doc.subject.kind === 'page' ? (
              <FileText aria-hidden="true" />
            ) : doc.subject.kind === 'archive' ? (
              <LayoutList aria-hidden="true" />
            ) : (
              <Newspaper aria-hidden="true" />
            )}
            {/* Its status first, as statuses are, where truncating the title and address never reaches it. */}
            {status && <span className="badge seo-status">{status}</span>}
            <h2 className="seo-title ellipsis">{doc.title}</h2>
            <Tooltip label={ltrText(doc.address)} skip={untruncated}>
              {/* Its floor is never wider than the address itself (SeoView.css). */}
              <span
                className="seo-address ellipsis"
                dir="ltr"
                style={{ '--seo-address-ch': `${addressCh(doc.address)}ch` } as CSSProperties}
              >
                {doc.address}
              </span>
            </Tooltip>
            <span className="seo-kind">{kindOf(doc, collection)}</span>
          </>
        ) : (
          <>
            <SearchCheck aria-hidden="true" />
            <h2 className="seo-title">SEO</h2>
          </>
        )}
        {/* The press leaves focus in a field being typed in, so the click saves it and hears what the project says. */}
        {doc && openLabel && (
          <button
            type="button"
            className="btn btn-sm seo-edit"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void openFromSeoView(doc.subject, root.current)}
          >
            {openLabel === 'Open in editor' ? <PencilLine aria-hidden="true" /> : <LayoutList aria-hidden="true" />}
            {openLabel}
          </button>
        )}
        {/* What crawlers and search engines may see is set in Site settings, not per page (#2896). */}
        {siteSettings && (
          <Tooltip
            label="Visibility settings"
            clipped
            state="Who can see the site, its crawlers, AI agents and search engine verification, in Site settings"
          >
            <button
              type="button"
              className="btn btn-sm seo-visibility"
              onClick={() => openSiteSettings(null, { group: 'visibility', control: '#site-settings-visibility' })}
            >
              <Settings2 aria-hidden="true" />
              <span className="seo-leave-words">Visibility settings</span>
            </button>
          </Tooltip>
        )}
        {/* Close, as Content's and Site settings' bars draw it. Escape steps back to the overview from a document first,
            so only the overview's Close shows its key. */}
        <WorkspaceClose
          name="SEO view"
          destination={closeDestination('seo')}
          escape={!subject}
          className="seo-leave"
          wordsClassName="seo-leave-words"
          onClose={() => closeWorkspace('seo')}
        />
      </div>
      {readOnly && (
        <p className="seo-locked" role="note">
          <Lock aria-hidden="true" />
          <span>{readOnly.reason}</span>
        </p>
      )}
      <div className="seo-scroll" ref={scrollRef}>
        {doc && state && snap ? (
          doc.subject.kind === 'archive' ? (
            <SeoViewArchive
              key={`${snap.workspaceKey}\n${doc.key}`}
              state={state}
              doc={doc}
              subject={doc.subject}
              shown={shown}
              locked={archiveLocked}
            />
          ) : (
            <SeoViewDocument
              key={`${snap.workspaceKey}\n${doc.key}`}
              state={state}
              doc={doc}
              subject={doc.subject}
              shown={shown}
              locked={locked}
            />
          )
        ) : state && !hidden ? (
          <Tabs
            value={siteTab}
            onChange={setSiteTab}
            label="SEO overview"
            idBase="seo-site"
            bar="seo-site-tabs"
            options={[
              {
                value: 'overview',
                label: 'Overview',
                panel: () => (
                  <SeoOverview
                    state={state}
                    scroller={scrollRef}
                    siteLocked={archiveLocked}
                    problemsOnly={problemsOnly}
                    onProblemsOnly={setProblemsOnly}
                    returnTo={returnTo}
                    reenterTo={reenterTo}
                    onFocusRow={(key) => {
                      lastOverviewRow.current = { workspaceKey, key };
                    }}
                    onOpen={(r) => {
                      // A row of the report shown while the next is worked out may be of a document gone since.
                      if (!seoDocument(getState().snapshot?.state, r.subject)) return;
                      lastOverviewRow.current = { workspaceKey, key: r.key };
                      opened.current = true;
                      setState({ seoSubject: r.subject });
                    }}
                  />
                )
              },
              {
                value: 'sitemap',
                label: 'Sitemap',
                panel: () => <SeoSitemap state={state} locked={locked} siteLocked={archiveLocked} root={root} />
              }
            ]}
          />
        ) : null}
      </div>
    </section>
  );
});
