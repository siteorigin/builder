import { projectTasks } from '@shared/tasks';
import { choosesDeployTarget, needsServerRoutes, runsOnNode, settledDeployTarget, type ServerCode } from '@shared/deploy-target';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react';
import { flushSync } from 'react-dom';
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  FileImage,
  FolderCode,
  GitBranch,
  Globe,
  HardDriveDownload,
  Info,
  MapPin,
  MapPinOff,
  TriangleAlert,
  Upload
} from 'lucide-react';
import { describeDraftLink, expiredHeaderNotices, publicUrlNote, publicationIds, withheldTargets, type DraftLink } from '@generator/checks';
import { publishesBuiltinForms } from '@generator/builtin-forms';
import type { OwnerRef, PageDoc, ProjectState, SiteDoc } from '@shared/types';
import {
  BUILD_FAILED_UNPLACED,
  EXPORT_CANCELLED,
  type Diagnostic,
  type EditorDestination,
  type ExportBrowserCheck,
  type ExportFormat,
  type ExportLayoutTarget,
  type ExportNote,
  type ExportNotesConsent,
  type ExportProgress,
  type ExportResult,
  type ExportStage,
  type RecentExport,
  type UnexportedChanges
} from '@shared/api';
import {
  api,
  applyOps,
  confirmDialog,
  editRunStatus,
  getState,
  keepSamples,
  setState,
  toast,
  useStore,
  type PublishTab,
  type State
} from '../store';
import { useOffline } from '../lib/connection';
import { contentMode } from '../lib/content-mode';
import { authorSnapshot } from '../lib/view-as-snapshot';
import {
  Facts,
  Modal,
  Segmented,
  Spinner,
  SwitchRow,
  Tabs,
  claimDialogFocus,
  dialogOpener,
  ignoreHeldKey,
  openSection
} from '../components/ui';
import { Disclosure, DisclosureMark } from '../components/Disclosure';
import { ExportPath, splitExportPath } from './ExportPath';
import { ExportFile, exportFileDescription } from './ExportFile';
import {
  goToShellPart,
  openAsset,
  openCollectionFromDialog,
  pageOutOfSight,
  selectPage,
  openLayout,
  showArchiveLayout
} from '../lib/actions';
import { treeFor } from '@shared/model';
import { goToRefused, settleEdits } from '../lib/leave';
import { afterEditsSettle, refusedTarget, unfinishedDraftNote, type Refocusable } from '../lib/pending';
import type { SampleContactGroup, SampleIdentityField } from '@shared/find-content';
import { neverPublished, reviewBeforePublishing, sampleGroups, sampleWhere, unkeptSamples } from '../lib/sample-review';
import { openContentMatch } from './FindReplace';
import {
  API_ACTION_STATIC_CODE,
  LOCAL_URL_CODE,
  PAGE_PASSWORD_CODE,
  PAYMENT_LINK_CODE,
  websiteFormNotes,
  websiteFormProblems,
  websiteShopProblems,
  websiteTrees
} from '@pipeline/validate';
import { hostFormNotes, pagesRunsForms, withHostFormNotes } from '@pipeline/website-forms';
import { publishedState } from '@engine/published-state';
import {
  holdingStatus,
  isPasswordHost,
  passwordDeliveryStop,
  passwordProtected,
  sitePassword,
  SITE_VISIBILITY_LABELS
} from '@shared/site-visibility';
import { protectsAnyRoute } from '@shared/route-protection';
import { destinationForDiagnostic, destinationLabel, entryTextDestination } from '../lib/destinations';
import { todayDate } from '@shared/dates';
import { showProjectNotes, showProjectTasks } from '../lib/project-tasks';
import { openNotes } from '../lib/notes';
import { refreshNotes } from '../lib/notes-feed';
import { unexportedSentences } from '../lib/unexported';
import { GO_TO_SITE_DETAILS, openEditorDestination, openPublisherField, SITE_SECTION_NAMES } from '../lib/open-destination';
import { siteSectionShown } from '../lib/site-settings';
import {
  browserCheckByHand,
  browserCheckHeadline,
  browserCheckOpen,
  dialogFixLines,
  failedExportLayout,
  failedExportPage,
  editableExtrasText,
  emptyCollectionIndexes,
  healthNotes,
  healthNotesText,
  nothingToFix,
  pagesSummaryText,
  publishedOnlyDraftsText,
  publishChecksText,
  sampleItemsText,
  SEO_UNCHECKED,
  siteOwnRoutes,
  storePagesOf,
  uncheckedAddresses,
  type CatalogueCount,
  type FixLine,
  type HealthNotes
} from '@shared/export-summary';
import { isShopifyConnection } from '@shared/shopify/connection';
import { hasStorefront } from '@engine/storefront-templates';
import { seoReports, useSeoReport, type SeoReportShown } from '../lib/seo-report-cache';
import { applyHealthRules, healthRulesOf, isRuleOff } from '@shared/health-rules';
import { holdHeight } from '../lib/hold-height';
import { BlockedNote, aiAwaiting, aiChanging, readOnlyBlock } from '../components/BlockedNote';
import { GitPublish, type GitBusy } from './GitPublish';
import { BuildDetails } from './BuildDetails';
import {
  contentFacts,
  failedSourceSyncs,
  firstBlocker,
  protectedNotes,
  publishStops,
  websiteReadiness,
  withoutSectionLinkStops,
  type FailedSourceSync,
  type PublishFocus,
  type ReadinessContent
} from '../lib/publish-readiness';
import { SOURCE_SYNC_FAILURES, sourceSyncEnded, sourceSyncFailureCode } from '@shared/sources';
import { SyncTime } from './SourceSyncNote';
import { hostingStageText } from '../lib/hosting-run';
import { PublishPanel, listEndpointRoutes, publishModeOf, useHostingPublish } from './PublishPanel';
import { shownPublishTarget } from '../lib/published-changes';
import { useHostingEnv } from './PublishEnv';
import { PublicUrlNotes, usePublicAddress, type PublishResume } from './PublicAddress';
import type { PublishPress } from './PublishPanel';
import { publicUrlStanding, publicUrlUnset } from '@shared/public-url';
import { connectedAccount, HOSTING_PROVIDER_LABELS, type HostingPublishMode } from '@shared/hosting';
import { ExportNoteLine, beforeSharing } from './ExportNoteLine';
import { useCanvasBranch } from './CanvasBranchStatus';
import { branchName, canvasMayBeBranch, DESIGN_CHANGED } from '../lib/canvas-branch';
import { Tooltip } from '../components/Tooltip';
import './ExportModal.css';
import { PublishedChangesList } from '../components/PublishedChangesList';
import { useScheduleTick } from '../lib/schedule-tick';

type ExportKind = 'static' | 'source';

const NO_EXPORTS: RecentExport[] = [];
const NO_PATHS: string[] = [];
/** The sample contact details, among what an earlier export has already said in full. */
const SAMPLE_CONTACTS = '\u0000sample-contacts';
const NO_ROUTES: string[] = [];
const NO_NOTES: ExportNote[] = [];
/** A host's account row saying it refused the token for a publish (#3073): its first action, Replace token or Try again. */
const refusedRow = (root: HTMLElement | null): HTMLElement | null =>
  root?.querySelector<HTMLElement>('[data-testid="publish-host"] .host-panel-refused button:not([aria-disabled="true"])') ?? null;

/** A link to a missing section the website's build stops on (#6260), as its row says it, with the way to where it is changed. */
interface SectionLinkRow {
  message: string;
  fix?: { text: string; go: () => void };
}

/**
 * Where a link to a missing section is changed: where Project health leads, the writer for one in an entry's text, or
 * else its element, on a page, entry or collection index that shows it.
 */
function sectionLinkRow(state: ProjectState, d: Diagnostic): SectionLinkRow {
  const owner = d.owner;
  const nodeId = d.nodeId;
  const destination: EditorDestination | null =
    destinationForDiagnostic(state, d) ??
    (owner?.kind === 'entry'
      ? entryTextDestination(state, owner.id)
      : owner && nodeId && ['page', 'shell', 'template', 'archive'].includes(owner.kind)
        ? { kind: 'element', owner: owner as OwnerRef, nodeId }
        : null);
  return destination
    ? { message: d.message, fix: { text: destinationLabel(destination), go: () => openEditorDestination(destination) } }
    : { message: d.message };
}
const NO_SECTION_LINKS: SectionLinkRow[] = [];

/** Where each thing Publish changes found in its way is shown in the dialog (#2650), but the target, the Public URL and the outcome. */
const FOCUS_AT: Record<Exclude<PublishFocus, 'target' | 'public-url' | 'outcome'>, string> = {
  'read-only': '#export-blocked-read-only',
  ai: '#export-blocked-ai',
  conflict: '#export-blocked-conflict',
  tools: '[data-testid="export-blocked-tools"]',
  endpoints: '[data-testid="export-server-endpoints"]',
  'draft-links': '[data-testid="export-draft-links"]',
  'section-links': '[data-testid="export-section-links"]',
  forms: '[data-testid="export-form-note"]',
  search: '[data-testid="export-search-note"]',
  shop: '[data-testid="export-shop-review"]',
  'local-urls': '[data-testid="export-local-url-review"]',
  'api-actions': '[data-testid="export-api-action-review"]',
  'payment-links': '[data-testid="export-payment-link-review"]',
  'protected-pages': '[data-testid="export-protected-review"]',
  samples: '[data-testid="export-sample-contacts"] .export-samples-list > li',
  notices: '[data-testid="export-notice-review"]',
  'source-sync': '[data-testid="export-source-sync-review"]',
  'host-password': '[data-testid="publish-host-password"] input',
  // The first variable the host doesn't have, or a static website's public one with no value here (#3041), once they
  // are read; or why they couldn't be.
  env: '[data-testid="publish-env-row"][data-missing], [data-testid="publish-env-problem"]',
  'design-branch': '[data-testid="export-design-branch"]'
};
const NO_SAMPLES: SampleContactGroup[] = [];
const NO_SYNCS: FailedSourceSync[] = [];
/** No project shown: nothing of its content stands in the way. */
const EMPTY_READINESS: ReadinessContent = {
  held: null,
  draftsStopWebsite: false,
  sectionLinkStops: [],
  formNotes: NO_NOTES,
  searchNote: null,
  shopNote: null,
  samples: NO_SAMPLES,
  noticeNotes: NO_NOTES,
  localUrlNotes: NO_NOTES,
  apiActionNotes: NO_NOTES,
  paymentLinkNotes: NO_NOTES,
  protectedNotes: NO_NOTES,
  sourceSyncs: NO_SYNCS
};
/** What Publish changes may stop at inside the Before you publish fold: the fold opens to show it. */
const IN_CHECKS: ReadonlySet<PublishFocus> = new Set<PublishFocus>([
  'forms',
  'search',
  'shop',
  'local-urls',
  'api-actions',
  'payment-links',
  'protected-pages',
  'samples',
  'notices',
  'source-sync'
]);
/** More links to drafts than this are counted, with the list one click away. */
const LONG_LINK_LIST = 3;
/** More notes than this fold into the export's own row, so a success keeps its next step in view. */
const MANY_NOTES = 2;
const UNEXPECTED_FAILURE = 'The export could not be completed.';
/** Why the website card waits while the website tools are set up (#1395), said in the dialog and announced. */
const TOOLS_NOTE =
  'SiteOrigin Studio is still setting up the website tools. The website can be exported once they are ready; the editable project can be exported now.';
const TOOLS_NOTE_SHORT = 'SiteOrigin Studio is still setting up the website tools, and the website export waits for them.';
const NOT_STARTED = 'The export didn’t start, because a change isn’t saved yet. Save or discard it, then export again.';
/** What to do about a change that can't be saved as it is, said before anything is started (#6842). */
const REFUSAL_NEXT = 'Save or discard it before you publish or export.';
let reports = 0;
/** A new export report's id: unique for this editor's lifetime, across every opening of the dialog. */
const newReportId = () => `${Date.now().toString(36)}-${++reports}`;
/** A new website export's ID (#1891): its stages are said with it, and it is called off by it. */
const newRunId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * What the dialog says a website export is doing (#1891): the stage the main process last said it reached (before it
 * says any, its edits are saved and the folder chosen), and once Cancel export was used, that it is being called off.
 * Saving wins over that: a word to stop that crossed it on the way comes too late. `count` is the pages whose check has
 * ended so far, whatever it found (a page that could not be opened is named once the export ends).
 */
export function exportStageText(
  stage: ExportStage | null,
  zip: boolean,
  stopping: boolean
): { title: string; hint: string; count?: string } {
  if (stage?.phase === 'save') return { title: 'Saving the export…', hint: 'Almost done. It can no longer be canceled.' };
  if (stopping) return { title: 'Canceling the export…', hint: 'Nothing is saved, and earlier exports stay as they are.' };
  switch (stage?.phase) {
    case 'build':
      return {
        title: 'Building your website…',
        hint: 'Every page is made from the project. This can take a few minutes for a large site.'
      };
    case 'verify':
      return { title: 'Checking the built files…', hint: 'Every page must be there, with nothing of the editor left in.' };
    case 'browser':
      return {
        title: 'Checking each page in a browser…',
        hint: 'Each page is opened as a visitor’s browser opens it.',
        count: `${stage.done} of ${stage.total} ${stage.total === 1 ? 'page' : 'pages'} done`
      };
    case 'package':
      return { title: zip ? 'Putting the ZIP file together…' : 'Putting the export folder together…', hint: 'Almost done.' };
    default:
      return {
        title: 'Preparing your website…',
        hint: 'Copying the project and its images to build from. This can take a few minutes for a large site.'
      };
  }
}

/** A window too short to spare the room folds even a short list of links to drafts, so the choices stay in view. */
const SHORT_WINDOW = '(max-height: 720px)';
const watchShortWindow = (change: () => void) => {
  const query = window.matchMedia(SHORT_WINDOW);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
};
const useShortWindow = () => useSyncExternalStore(watchShortWindow, () => window.matchMedia(SHORT_WINDOW).matches);

/** Close the dialog on the page a failed build was working on, ready to edit. */
function openFailedPage(pageId: string) {
  const s = getState();
  if (pageOutOfSight(s, pageId)) selectPage(pageId);
  setState({ modal: null, mode: 'edit', rightTab: 'inspect', dockOpen: true });
}

/**
 * Close the dialog on the collection layout a failed build was working in: an entry's layout shown on the entry it was
 * building, or the index layout (#1852).
 */
function openFailedLayout(target: ExportLayoutTarget) {
  if (target.archive) {
    if (!showArchiveLayout(target.collectionId)) return toast('That layout is no longer on the site.', 'info');
  } else openLayout(target.collectionId, target.entryId);
  setState({ modal: null, rightTab: 'inspect', dockOpen: true });
}

/** Select the element that holds a link to a draft, on the page or shared part it is in, so the link can be changed. */
function openDraftLink(l: DraftLink) {
  // A collection entry's text is changed in the writer: its row opens that instead (entryTextDestination).
  if (l.owner.kind === 'entry') return;
  const owner = l.owner as { kind: 'page' | 'shell' | 'template' | 'archive'; id: string };
  const s = getState();
  const st = s.snapshot?.state;
  const tree = st && treeFor(st, owner);
  if (!tree?.nodes[l.nodeId]) return toast('That link is no longer on the site.', 'info');
  // A link in a collection's layout is shown on one of its entries; one in its archive layout, on its index.
  if (owner.kind === 'template' || owner.kind === 'archive') {
    if (owner.kind === 'template') openLayout(owner.id, l.shownOn);
    else if (!showArchiveLayout(owner.id)) return toast('That link is no longer on the site.', 'info');
    setState({ modal: null, selection: { owner, instancePath: [], nodeId: l.nodeId }, rightTab: 'inspect', dockOpen: true });
    setTimeout(() => openSection('content'), 50);
    return;
  }
  if (l.owner.kind === 'shell') {
    if (!goToShellPart(l.owner.id, l.nodeId))
      return toast(`No page shows the shared ${l.owner.id}, so the link is not on any page.`, 'info');
  } else if (pageOutOfSight(s, l.owner.id)) selectPage(l.owner.id);
  setState({
    modal: null,
    mode: 'edit',
    selection: { owner, instancePath: [], nodeId: l.nodeId },
    rightTab: 'inspect',
    dockOpen: true,
    definitionMode: null
  });
  setTimeout(() => openSection('content'), 50);
}

/**
 * The website changes its last export from this computer left out (#2137): when and where that export went, and what
 * changed since. Information, not a fault: Saved says the project is saved, this says the website files are older.
 */
function UnexportedNote({ changes, again, find }: { changes: UnexportedChanges; again: boolean; find?: () => void }) {
  const { changed, removed } = unexportedSentences(changes);
  return (
    <div className="scope-note info export-unexported" data-testid="export-unexported">
      <Info aria-hidden />
      <span className="export-note-body">
        <strong>Website changes not exported yet</strong>
        {/* Named as Recent exports lists it (#6865): its name in the list's type, then the folder it is in. */}
        <span>
          The last website export was{' '}
          <strong className="export-file-name" dir="ltr">
            <bdi dir="ltr">{splitExportPath(changes.path).name}</bdi>
          </strong>
          , made <time dateTime={changes.exportedAt}>{exportedOn(changes.exportedAt)}</time>.
        </span>
        <ExportPath path={changes.path} part="dir" compact />
        {changed && <span data-testid="export-unexported-changed">{changed}</span>}
        {removed && <span data-testid="export-unexported-removed">{removed}</span>}
        {again && <span>Export the website again to include them.</span>}
        {/* The export it speaks of, among Recent exports further down (#6865): its folder and preview are there. */}
        {find && (
          <span>
            <button type="button" className="link-btn export-health-go" onClick={find}>
              See it in Recent exports
              <ChevronRight size={13} aria-hidden />
            </button>
          </span>
        )}
      </span>
    </div>
  );
}

/** When an earlier export finished, for a sentence: "today at 10:42", or "on 14 Sept 2026 at 10:42". */
function exportedOn(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today at ${time}`
    : `on ${d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })} at ${time}`;
}

/** Where a website export is now, and the ways to get a link to it (#6840): the files alone are not online. */
function onlineLead({ path, nodeServer, pagesWorker, passwordUnchecked }: ExportResult): string {
  // Read off the file delivered: the export's history can arrive after its result.
  const zip = !!path?.endsWith('.zip');
  const unzip = zip ? 'extract the ZIP file and ' : '';
  const yourself = nodeServer
    ? `${unzip}run this server on your own host`
    : pagesWorker
      ? `${unzip}upload the whole folder to a Cloudflare Pages project, since these files are made for it`
      : `${unzip}upload what is inside ${zip ? 'it' : 'the folder'} to your web host`;
  const password = passwordUnchecked
    ? ' These files check no password, so turn on your host’s own password protection before you upload them.'
    : '';
  return `These files are on your computer. To get a link for customers, use Publish to web, or ${yourself}. Without a web host, Publish to web offers free hosting services.${password}`;
}

function PageList({ title, pages }: { title: string; pages: PageDoc[] }) {
  return (
    <div>
      <h3>{title}</h3>
      <ul>
        {pages.map((p) => (
          <li key={p.id}>
            {p.title} <span>{p.route}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Every page the website publishes and leaves out, one click away, for a site whose pages the website card counts
 * rather than names: the lists can't go in the card, which is itself the button that starts the export.
 */
function PageLists({ published, drafts }: { published: PageDoc[]; drafts: PageDoc[] }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="export-pages" data-testid="export-page-lists">
      <button type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <DisclosureMark />
        {drafts.length > 0 ? 'Published pages and drafts' : 'Published pages'}
      </button>
      <div id={listId} className="export-pages-all" hidden={!open}>
        <PageList title="Published" pages={published} />
        {drafts.length > 0 && <PageList title="Left out as drafts" pages={drafts} />}
      </div>
    </div>
  );
}

/** Where the site's publisher's contact details are set: Site settings, under Published by. */
const IDENTITY = { kind: 'site', field: 'identity' } as const;
/** Where the status line of a site that isn't Public leads (#2616): Who can see the site, in Site visibility. */
const SITE_VISIBILITY = { kind: 'site', field: 'visibility' } as const;
const IDENTITY_NAMES: Record<SampleIdentityField, string> = { email: 'Email', telephone: 'Telephone', address: 'Address' };
const SAMPLE_KIND_NAMES: Record<SampleContactGroup['kind'], string> = { email: 'Email', phone: 'Phone', address: 'Address' };
const sentenceStart = (t: string) => `${t[0]?.toUpperCase() ?? ''}${t.slice(1)}`;

/**
 * A sample detail's places, by the page or shared part that shows them, in reading order: as Find and replace groups
 * them (#5946), each with its fields named from the page down. Site settings' Published by is a place of its own.
 */
function samplePlaces(
  g: SampleContactGroup
): Array<{ key: string; name: string; rows: Array<{ id: string; path: string; open: () => void; spoken: string }> }> {
  const places = new Map<
    string,
    { key: string; name: string; rows: Array<{ id: string; path: string; open: () => void; spoken: string }> }
  >();
  for (const m of g.matches) {
    const f = m.field;
    const key = `${f.owner.kind}:${'id' in f.owner ? f.owner.id : ''}`;
    const name = f.owner.kind === 'shell' ? `Shared ${f.owner.id}` : f.where;
    const path =
      f.section === f.where || f.label === f.section || f.label.startsWith(`${f.section} › `) ? f.label : `${f.section} › ${f.label}`;
    const place = places.get(key) ?? { key, name, rows: [] };
    place.rows.push({ id: m.id, path, open: () => void openContentMatch(f), spoken: '' });
    places.set(key, place);
  }
  if (g.identity) {
    const path = `Published by › ${IDENTITY_NAMES[g.identity]}`;
    places.set('site', {
      key: 'site',
      name: 'Site settings',
      rows: [{ id: 'identity', path, open: () => openEditorDestination(IDENTITY), spoken: '' }]
    });
  }
  // Two pages with one title, and two fields with one path on a page, are told apart by their order, in what is shown
  // and what is spoken alike.
  const all = [...places.values()];
  const numbered = <T,>(items: T[], nameOf: (t: T) => string) =>
    items.map((t) => {
      const same = items.filter((u) => nameOf(u) === nameOf(t));
      return same.length > 1 ? `${nameOf(t)} (${same.indexOf(t) + 1})` : nameOf(t);
    });
  const names = numbered(all, (p) => p.name);
  return all.map((p, i) => {
    const paths = numbered(p.rows, (r) => r.path);
    return { ...p, name: names[i], rows: p.rows.map((r, j) => ({ ...r, path: paths[j], spoken: `${names[i]} › ${paths[j]}` })) };
  });
}

/**
 * What keeps visitors from reaching the author, said by what it is and how it is put right (#5946). The forms visitors
 * cannot send, one row for each kind of form and finding however many pages show it, its explanation said once and each
 * page leading to its own form's settings; a Site search visitors can't use (SearchSocket with no address that works);
 * then the starter's sample contact details still on the website, each with where it is, page by page, and the ways to
 * replace it everywhere at once or keep it, which this project remembers. None stops the export: a work in progress can
 * still go out on purpose.
 */
function VisitorReview({
  forms,
  search,
  groups,
  kept,
  disabled,
  readOnly,
  onSettle,
  children
}: {
  forms: ExportNote[];
  /** A Site search whose every search fails (searchSocketNote). */ search: ExportNote | null;
  groups: SampleContactGroup[];
  kept: SampleContactGroup[];
  disabled: boolean;
  readOnly: boolean;
  onSettle: () => void;
  /** The rest of what visitors would meet, and the project's own warnings: listed before the details kept on purpose. */
  children?: ReactNode;
}) {
  const baseId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  // The one detail whose places are open, and the page or part of them shown.
  const [open, setOpen] = useState<string | null>(null);
  const [at, setAt] = useState<Record<string, string>>({});
  const formGroups = useMemo(() => groupedNotes(forms), [forms]);
  // The control pressed goes away with its group: focus moves to what took its place, here or in the dialog.
  // Only a control that is shown and usable can take focus.
  const usable = (selector: string) =>
    [...(rootRef.current?.querySelectorAll<HTMLElement>(selector) ?? [])].filter(
      (c) => c.offsetParent !== null && !(c as HTMLButtonElement).disabled
    );
  const settle = (pick: () => HTMLElement | undefined) =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const el = pick();
      if (el) el.focus();
      else onSettle();
    });
  // A kept detail goes away: focus moves to the same decision on the detail that took its place, else the one above it,
  // else the way to review the kept details again.
  const keepAt = (i: number) => {
    const keeps = usable('.export-samples-list > li .export-review-keep');
    const next = keeps[i] ?? keeps[i - 1];
    if (next) return next;
    // The last one kept, the list is gone and the body is left scrolled past where it was: the way back is shown at
    // the foot of the view, so what is above it, the exports included, comes back into reach (#1288).
    const back = usable('.export-samples-kept button')[0];
    back?.scrollIntoView({ block: 'end' });
    return back;
  };
  const keptLine = kept.length > 0 && (
    <p className="export-samples-kept" data-testid="export-samples-kept">
      <CircleCheck aria-hidden />
      <span>
        <span id={`${baseId}-kept`}>
          {kept.length === 1 ? `${kept[0].value} is kept as you chose.` : `${kept.length} sample contact details are kept as you chose.`}
        </span>{' '}
        <button
          className="link-btn"
          disabled={disabled || readOnly}
          aria-describedby={`${baseId}-kept`}
          onClick={() => (
            keepSamples(
              kept.map((g) => g.value),
              false
            ),
            settle(
              () =>
                usable(`.export-samples-list > [data-testid="export-sample-${kept[0].key}"] .export-review-actions .btn`)[0] ??
                usable('.export-samples-list .btn')[0]
            )
          )}
          {...ignoreHeldKey}
        >
          {/* Says what it does: the choice to keep is undone, and the details are listed to decide again. */}
          {kept.length === 1 ? 'Stop keeping it' : 'Stop keeping them'}
        </button>
      </span>
    </p>
  );
  const formsHead = `${baseId}-forms`;
  const searchHead = `${baseId}-search-head`;
  const samplesHead = `${baseId}-samples-head`;
  // Forms, not findings: a form with two findings is one form visitors can't send.
  const formCount = new Set(forms.map(formKeyOf)).size;
  return (
    <div
      ref={rootRef}
      className="export-visitors"
      data-testid={formCount > 0 || search || groups.length > 0 ? 'export-visitor-review' : undefined}
    >
      {formCount > 0 && (
        <section className="export-review is-flat" data-testid="export-form-review" aria-labelledby={formsHead}>
          <h3 className="export-review-head" id={formsHead}>
            <TriangleAlert aria-hidden />
            <span className="grow">
              {formCount === 1 ? 'A form visitors can’t send' : 'Forms visitors can’t send'}
              {formCount > 1 ? <Count n={formCount} /> : null}
            </span>
          </h3>
          {formGroups.map((finding, i) => {
            const whatId = `${baseId}-form-${i}`;
            const several = finding.kinds.some((k) => k.notes.length > 1) || finding.kinds.length > 1;
            // Said for several forms, what to do says to open each: connecting one never connects its translations.
            const words =
              finding.cause && finding.remedy
                ? several && finding.kinds.every((k) => k.notes.every((x) => x.destination))
                  ? `${finding.cause} ${
                      finding.remedySeveral ?? `Open each form below, then ${lowerFirst(finding.remedy).replace(/\bthis form\b/g, 'it')}`
                    }`
                  : `${finding.cause} ${finding.remedy}`
                : undefined;
            return (
              <div
                key={finding.key}
                className="export-form-finding"
                // Several forms' ways in are a group the finding names, so each says only where it is.
                role={several && words ? 'group' : undefined}
                aria-labelledby={several && words ? whatId : undefined}
              >
                {/* What is wrong and what to do, said once for every form it is true of; then each kind of form, and
                    each place it is, with the way to its own settings. */}
                {words && (
                  <p className="export-review-lede" id={whatId}>
                    {words}
                  </p>
                )}
                <ul className="export-review-list">
                  {finding.kinds.map((kind) => {
                    const n = kind.notes.length;
                    const first = kind.notes[0];
                    // Places are told apart by what they are, not their titles: two pages may share one.
                    const placeOf = (x: ExportNote) =>
                      x.destination?.kind === 'form' ? `${x.destination.owner.kind}:${x.destination.owner.id}` : `name:${x.place}`;
                    const places = new Set(kind.notes.map(placeOf));
                    const pages = kind.notes.every((x) => x.destination?.kind === 'form' && x.destination.owner.kind === 'page');
                    const where = places.size === 1 ? `on ${first.place}` : pages ? `on ${places.size} pages` : `in ${places.size} places`;
                    const seen = new Map<string | undefined, number>();
                    return (
                      <li key={kind.key} data-testid="export-form-group">
                        <div className="export-review-row">
                          {kind.subject ? (
                            <span className="export-review-what export-form-kind" id={`${whatId}-${kind.key}`}>
                              <strong>{n > 1 && places.size < n ? `${n} ${pluralForm(kind.subject)}` : sentenceStart(kind.subject)}</strong>{' '}
                              <span className="export-review-where">{where}</span>
                            </span>
                          ) : (
                            <span className="export-review-what" id={`${whatId}-${kind.key}`}>
                              {first.message}
                            </span>
                          )}
                          {n === 1 && first.destination && (
                            <div className="export-review-actions" data-testid="export-form-note">
                              <button
                                className="btn btn-sm"
                                disabled={disabled}
                                aria-label={formRouteName(first)}
                                aria-describedby={words && !several ? whatId : undefined}
                                onClick={() => openEditorDestination(first.destination!)}
                              >
                                {destinationLabel(first.destination)}
                              </button>
                            </div>
                          )}
                        </div>
                        {n > 1 && (
                          <ul className="export-form-places" aria-label={`Each ${kind.subject ?? 'form'}`}>
                            {kind.notes.map((x) => {
                              // Two forms under one name, on one page or two pages with one title, are told apart by
                              // their order in the list.
                              const k = (seen.get(x.place) ?? 0) + 1;
                              seen.set(x.place, k);
                              const label = `${x.place ?? 'Form'}${kind.notes.filter((y) => y.place === x.place).length > 1 ? ` (${k})` : ''}`;
                              return (
                                <li key={formKeyOf(x)} data-testid="export-form-note">
                                  {x.destination ? (
                                    <button
                                      className="btn btn-sm"
                                      disabled={disabled}
                                      aria-label={`${label}, go to ${kind.subject ?? 'form'}`}
                                      onClick={() => openEditorDestination(x.destination!)}
                                    >
                                      {label}
                                      <ChevronRight size={13} aria-hidden />
                                    </button>
                                  ) : (
                                    // A form in a component's design is changed in the component: named, with nothing to open.
                                    <span className="export-form-place">{label}</span>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </section>
      )}
      {search && (
        <section className="export-review is-flat" data-testid="export-search-review" aria-labelledby={searchHead}>
          <h3 className="export-review-head" id={searchHead}>
            <TriangleAlert aria-hidden />
            <span className="grow">Site search visitors can’t use</span>
          </h3>
          <ul className="export-review-list">
            <li data-testid="export-search-note">
              <div className="export-review-row">
                <span className="export-review-what" id={`${baseId}-search`}>
                  {search.message}
                </span>
                <div className="export-review-actions">
                  {search.destination && (
                    <button
                      className="btn btn-sm"
                      disabled={disabled}
                      aria-describedby={`${baseId}-search`}
                      onClick={() => openEditorDestination(search.destination!)}
                    >
                      {destinationLabel(search.destination)}
                    </button>
                  )}
                </div>
              </div>
            </li>
          </ul>
        </section>
      )}
      {groups.length > 0 && (
        <section className="export-review is-flat" data-testid="export-sample-contacts" aria-labelledby={samplesHead}>
          <h3 className="export-review-head" id={samplesHead}>
            <TriangleAlert aria-hidden />
            <span className="grow">
              {groups.length === 1 ? 'A sample contact detail' : 'Sample contact details'}
              {groups.length > 1 && <Count n={groups.length} />}
            </span>
          </h3>
          <p className="export-review-lede">
            {groups.length === 1
              ? 'It came with the starter, so visitors who use it reach no one. Replace it with your own, or keep it if it’s meant to be there.'
              : 'They came with the starter, so visitors who use them reach no one. Replace each with your own, or keep it if it’s meant to be there.'}
          </p>
          <ul className="export-samples-list">
            {groups.map((g, row) => {
              // A kit's own detail is keyed by its address or number, which no element ID may hold: its row names it.
              const listId = `${baseId}-s${row}`;
              const nameId = `${listId}-name`;
              const shown = open === g.key;
              const places = samplePlaces(g);
              const current = places.find((p) => p.key === at[g.key]) ?? places[0];
              const count = g.matches.length + (g.identity ? 1 : 0);
              return (
                <li key={g.key} data-testid={`export-sample-${g.key}`}>
                  <div className="export-review-row">
                    <p className="export-review-what" id={nameId}>
                      <span className="export-sample-kind">{SAMPLE_KIND_NAMES[g.kind]}</span> <strong>{g.value}</strong>
                    </p>
                    <div className="export-review-actions">
                      {/* Site settings' Published by is changed there, not by Find and Replace. */}
                      {g.matches.length > 0 && (
                        <button
                          className="btn btn-sm"
                          disabled={disabled}
                          aria-label={`${g.identity ? 'Replace on pages…' : 'Replace everywhere…'}, ${g.value}`}
                          onClick={() => setState({ modal: { kind: 'find', query: g.value, sample: g.key, replace: true } })}
                        >
                          {g.identity ? 'Replace on pages…' : 'Replace everywhere…'}
                        </button>
                      )}
                      {/* Entering the detail in Site details also gives it to search engines (#4114). */}
                      {g.unset && (
                        <button
                          className="btn btn-sm"
                          disabled={disabled}
                          aria-label={`${GO_TO_SITE_DETAILS}, ${g.value}`}
                          onClick={() => openPublisherField(g.unset!)}
                        >
                          {GO_TO_SITE_DETAILS}
                        </button>
                      )}
                      {g.identity && (
                        <button
                          className="btn btn-sm"
                          disabled={disabled}
                          aria-label={`${destinationLabel(IDENTITY)}, ${g.value}`}
                          onClick={() => openEditorDestination(IDENTITY)}
                        >
                          {destinationLabel(IDENTITY)}
                        </button>
                      )}
                      {/* A read-only project keeps nothing, and exports nothing either. */}
                      <button
                        className="btn btn-sm btn-ghost export-review-keep"
                        disabled={disabled || readOnly}
                        aria-label={`Keep it, ${g.value}`}
                        onClick={() => (keepSamples([g.value], true), settle(() => keepAt(row)))}
                        {...ignoreHeldKey}
                      >
                        Keep it
                      </button>
                    </div>
                  </div>
                  {/* Where it is, led by the house mark like every fold in the dialog: page by page once open. */}
                  {count > 0 && (
                    <button
                      type="button"
                      className="disclosure-trigger export-where-toggle"
                      aria-expanded={shown}
                      aria-controls={listId}
                      aria-label={`${sentenceStart(sampleWhere(g, true))}, ${g.value}`}
                      onClick={() => setOpen(shown ? null : g.key)}
                    >
                      <DisclosureMark />
                      {sentenceStart(sampleWhere(g, true))}
                    </button>
                  )}
                  <div className="export-samples-places" id={listId} hidden={!shown}>
                    {places.length > 1 && (
                      <div className="export-place-picker" role="group" aria-label={`Where ${g.value} appears`}>
                        {places.map((p) => (
                          <button
                            key={p.key}
                            type="button"
                            className="export-place-chip"
                            aria-pressed={p.key === current?.key}
                            aria-label={`${p.name}, ${p.rows.length === 1 ? '1 place' : `${p.rows.length} places`}`}
                            onClick={() => setAt({ ...at, [g.key]: p.key })}
                          >
                            <span className="export-place-name">{p.name}</span>
                            <span className="export-place-count">{p.rows.length}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {current && (
                      <ul aria-label={`${current.name}: where ${g.value} appears`}>
                        {current.rows.map((r) => (
                          <li key={r.id}>
                            <span className="grow">{r.path}</span>
                            <button
                              className="link-btn export-health-go"
                              disabled={disabled}
                              aria-label={`Open, ${r.spoken}`}
                              onClick={r.open}
                            >
                              Open
                              <ChevronRight size={13} aria-hidden />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {children}
      {keptLine}
    </div>
  );
}

/** A form note's own place in the dialog: its form, by where it is. */
const formKeyOf = (n: ExportNote) =>
  n.destination?.kind === 'form' ? `${n.destination.owner.kind}:${n.destination.owner.id}:${n.destination.nodeId}` : n.message;

/** A way to one form, named for a list of them: what it does, then which form and where ("Go to form, signup form on Home"). */
const formRouteName = (n: ExportNote) =>
  `${n.destination ? destinationLabel(n.destination) : 'Go to form'}${n.subject ? `, ${n.subject}` : ''}${n.place ? ` on ${n.place}` : ''}`;

/** Several of one kind of form ("3 signup forms"), a named one's name after it ("contact forms “Enquiry”"). */
const pluralForm = (subject: string) => subject.replace(/\bform\b/, 'forms');

/** The forms visitors can't send, by kind, for the summary to name them; none when one isn't said in parts. */
function formKindsOf(notes: ExportNote[]): Array<{ subject: string; count: number }> | undefined {
  if (!notes.every((n) => n.subject && n.cause && !n.subject.includes('“'))) return undefined;
  // Forms, not findings: a form with two findings is counted once.
  const kinds = new Map<string, Set<string>>();
  for (const n of notes) kinds.set(n.subject!, (kinds.get(n.subject!) ?? new Set()).add(formKeyOf(n)));
  return [...kinds].map(([subject, forms]) => ({ subject, count: forms.size }));
}

interface FormFinding {
  key: string;
  /** What is wrong and what to do, said once; none for a note not said in parts. */
  cause?: string;
  remedy?: string;
  remedySeveral?: string;
  kinds: Array<{ key: string; subject?: string; notes: ExportNote[] }>;
}

const lowerFirst = (t: string) => (/^[A-Z][a-z]/.test(t) ? `${t[0].toLowerCase()}${t.slice(1)}` : t);

/**
 * Form notes by what they say (#5946): the same cause with the same remedy is one finding, said once, with its forms by
 * kind, each kind's places in the order the website lists them (a form shown on three language versions of a page is one
 * fix, made three times). A note not said in parts is a finding of its own, in its own words.
 */
function groupedNotes(notes: ExportNote[]): FormFinding[] {
  const out = new Map<string, FormFinding>();
  notes.forEach((n, i) => {
    const parts = !!(n.cause && n.remedy && n.place);
    const key = parts ? `${n.cause}\u0000${n.remedy}` : `${i}\u0000${n.message}`;
    const finding = out.get(key) ?? {
      key,
      cause: parts ? n.cause : undefined,
      remedy: parts ? n.remedy : undefined,
      remedySeveral: parts ? n.remedySeveral : undefined,
      kinds: []
    };
    const kindKey = parts ? (n.subject ?? '') : String(i);
    const kind = finding.kinds.find((k) => k.key === kindKey);
    if (kind) kind.notes.push(n);
    else finding.kinds.push({ key: kindKey, subject: parts ? n.subject : undefined, notes: [n] });
    out.set(key, finding);
  });
  return [...out.values()];
}

/** A heading's count, in a badge, said apart from the heading's words. */
const Count = ({ n }: { n: number }) => (
  <span className="badge export-review-count">
    <span className="sr-only">, </span>
    {n}
  </span>
);

/** What a note is about, as it names it first ("Contact: …"), or its own place. */
const aboutOf = (n: ExportNote) => n.place ?? (n.message.includes(': ') ? n.message.slice(0, n.message.indexOf(': ')) : undefined);

/**
 * Notes the dialog lists each with the way to where it is fixed, none of which stops the export: the header notices the
 * website still shows past their end date (#2136), each leading to its End date in the Header's Notice settings (the
 * author may mean to leave a notice up a while longer), and the code component properties that use a local address
 * (#3042), each leading to its field (a local test export may mean it).
 */
function ReviewNotes({
  notes,
  heading,
  testId,
  noteTestId,
  disabled,
  flat = false,
  quiet = false
}: {
  notes: ExportNote[];
  /** The section's heading. */ heading: string;
  testId: string;
  noteTestId: string;
  disabled: boolean;
  /** Inside the Before you publish fold, as one of its rows. */ flat?: boolean;
  /** Not something visitors would meet, as the fold's summary counts it: no warning's mark. */ quiet?: boolean;
}) {
  const baseId = useId();
  if (!notes.length) return null;
  const Head = quiet ? 'h4' : 'h3';
  return (
    <section
      className={`export-review${flat ? ' is-flat' : ''}${quiet ? ' is-quiet' : ''}`}
      data-testid={testId}
      aria-labelledby={`${baseId}-head`}
    >
      {/* A quiet note sits under the fold's Optional heading, a level below it. */}
      <Head className="export-review-head" id={`${baseId}-head`}>
        <TriangleAlert aria-hidden />
        <span className="grow">{heading}</span>
      </Head>
      <ul className="export-review-list">
        {notes.map((n, i) => (
          <li
            key={
              n.destination?.kind === 'prop'
                ? `${n.destination.owner.kind}:${n.destination.owner.id}|${n.destination.nodeId}|${n.destination.prop}`
                : i
            }
            data-testid={noteTestId}
          >
            <div className="export-review-row">
              <span className="export-review-what" id={`${baseId}-${i}`}>
                {n.message}
              </span>
              <div className="export-review-actions">
                {n.destination && (
                  <button
                    className="btn btn-sm"
                    disabled={disabled}
                    // Among several, each named for what it is about too, as its message names it first.
                    aria-label={
                      aboutOf(n)
                        ? `${destinationLabel(n.destination)}, ${aboutOf(n)}${
                            notes.filter((m) => aboutOf(m) === aboutOf(n)).length > 1
                              ? ` (${notes.slice(0, i + 1).filter((m) => aboutOf(m) === aboutOf(n)).length})`
                              : ''
                          }`
                        : undefined
                    }
                    aria-describedby={`${baseId}-${i}`}
                    onClick={() => openEditorDestination(n.destination!)}
                  >
                    {destinationLabel(n.destination)}
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The collections whose external source's last sync failed (#2812), as Content says it under each one's head: both
 * exports publish the entries an earlier sync brought in, so the website may be out of date with the source. None
 * stops the export: the author may mean to publish the last entries that came through. Each leads to its collection in
 * Content, where the sync can be tried again.
 */
function FailedSyncs({
  syncs,
  held,
  disabled,
  flat = false
}: {
  syncs: readonly FailedSourceSync[];
  /** Coming soon or Maintenance: the website is the holding page alone. */ held: boolean;
  disabled: boolean;
  /** Inside the Before you publish fold, as one of its rows. */ flat?: boolean;
}) {
  const baseId = useId();
  if (!syncs.length) return null;
  // As the command menu goes to a collection (openCollectionFromDialog).
  const open = (collectionId: string) => void openCollectionFromDialog(collectionId);
  return (
    <section
      className={`export-review${flat ? ' is-flat is-quiet' : ''}`}
      data-testid="export-source-sync-review"
      aria-labelledby={`${baseId}-head`}
    >
      <h4 className="export-review-head" id={`${baseId}-head`}>
        <TriangleAlert aria-hidden />
        <span className="grow">
          {syncs.length === 1
            ? `A source’s last sync ${sourceSyncEnded(syncs[0].code)}`
            : syncs.some((f) => f.code === 'no-records')
              ? 'Sources’ last syncs didn’t go through'
              : 'Sources’ last syncs failed'}
        </span>
      </h4>
      <ul className="export-review-list">
        {syncs.map((f, i) => (
          <li key={`${f.collectionId}:${f.sourceId}`} data-testid="export-source-sync-note">
            <div className="export-review-row">
              <span className="export-review-what" id={`${baseId}-${i}`}>
                {f.collectionName}: the last sync from {f.sourceName} {sourceSyncEnded(f.code)} on <SyncTime at={f.failedAt} />.{' '}
                {SOURCE_SYNC_FAILURES[sourceSyncFailureCode(f.code)]}{' '}
                {!f.attached ? (
                  'No entries from the source have come through yet.'
                ) : (
                  <>
                    {held ? 'Exported project files keep' : 'Publishing uses'} the entries from{' '}
                    {f.lastSuccessAt ? (
                      <>
                        the last sync that succeeded, on <SyncTime at={f.lastSuccessAt} />
                      </>
                    ) : (
                      'an earlier sync'
                    )}
                    .{held ? ' The website shows the holding page alone while it is on.' : ''}
                  </>
                )}
              </span>
              <div className="export-review-actions">
                <button
                  className="btn btn-sm"
                  disabled={disabled}
                  aria-label={`Open collection, ${f.collectionName}`}
                  aria-describedby={`${baseId}-${i}`}
                  onClick={() => open(f.collectionId)}
                >
                  Open collection
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Whether Project health has anything optional to count: suggestions, notes, sample content, or an audit it couldn't do. */
const healthOptional = (n: HealthNotes) => n.seo + n.other + n.samples > 0 || !!n.seoUnchecked;

/**
 * Everything else Project health lists, as counted lines with the way there, in two parts (#5946). `due`: the project's
 * own problems and warnings (#4050), with a warning's mark, said as being in Project health, beside what visitors would
 * meet. `optional`: the search and sharing findings and the project's other notes, then the sample content the website
 * still shows, in the words Project health and the status bar count it in, leading to its own list. Each is dealt with
 * in Project health, and none of them stops the export. With nothing to count, there is no line.
 */
function HealthSummary({ notes, part, disabled }: { notes: HealthNotes; part: 'due' | 'optional'; disabled: boolean }) {
  const lineId = useId();
  const sampleId = useId();
  if (part === 'due') {
    const due = healthNotesText({ problems: notes.problems, warnings: notes.warnings, seo: 0, other: 0 });
    if (!due) return null;
    return (
      <p className="export-health is-due" data-testid="export-health-due">
        <span id={lineId}>
          <TriangleAlert className="export-health-mark" aria-hidden />
          {`${due.slice(0, -1)} in Project health.`}
        </span>
        <button
          type="button"
          className="link-btn export-health-go"
          disabled={disabled}
          aria-describedby={lineId}
          onClick={() => setState({ modal: notes.problems ? { kind: 'health' } : { kind: 'health', section: 'warnings' } })}
        >
          {notes.problems ? 'Review problems' : 'Review warnings'}
          <ChevronRight size={13} aria-hidden />
        </button>
      </p>
    );
  }
  // A search and AI audit that failed is said after the counts, so a count of the rest never reads as all of it.
  const text = [healthNotesText({ problems: 0, warnings: 0, seo: notes.seo, other: notes.other }), notes.seoUnchecked ? SEO_UNCHECKED : '']
    .filter(Boolean)
    .join(' ');
  const samples = sampleItemsText(notes.samples);
  if (!text && !samples) return null;
  return (
    <>
      {text && (
        <p className="export-health" data-testid="export-health-summary">
          <span id={lineId}>{text}</span>
          <button
            type="button"
            className="link-btn export-health-go"
            disabled={disabled}
            aria-describedby={lineId}
            onClick={() => setState({ modal: notes.seo || notes.seoUnchecked ? { kind: 'health', section: 'seo' } : { kind: 'health' } })}
          >
            Review in Project health
            <ChevronRight size={13} aria-hidden />
          </button>
        </p>
      )}
      {samples && (
        <p className="export-health" data-testid="export-sample-summary">
          <span id={sampleId}>{samples}</span>
          <button
            type="button"
            className="link-btn export-health-go"
            disabled={disabled}
            aria-describedby={sampleId}
            onClick={() => setState({ modal: { kind: 'health', section: 'samples' } })}
          >
            Review sample content
            <ChevronRight size={13} aria-hidden />
          </button>
        </p>
      )}
    </>
  );
}

/** More pages than this a browser check left to do are listed behind a disclosure. */
const FEW_PAGES = 3;

/**
 * The pages a delivered website's browser check left to do (#1890), every one of them with why: those it could not
 * open, which can be copied as addresses and, from a folder's preview, checked again, and those a later check found
 * showing the site's error page. Without a preview, it says how to check them by hand.
 */
function BrowserCheckPages({
  check,
  record,
  disabled,
  sitePages
}: {
  check: ExportBrowserCheck;
  record?: RecentExport;
  disabled: boolean;
  /** The project's pages, so a page that showed the error page can be opened to fix it. */
  sitePages?: Record<string, PageDoc>;
}) {
  const listId = useId();
  const pages = [...check.failed.map((p) => ({ ...p, failed: true })), ...check.unchecked.map((p) => ({ ...p, failed: false }))];
  const [open, setOpen] = useState(pages.length <= FEW_PAGES);
  const [said, setSaid] = useState('');
  const [checking, setChecking] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(uncheckedAddresses(check));
      setSaid(`Copied ${check.unchecked.length === 1 ? 'the page path' : `${check.unchecked.length} page paths`} to the clipboard.`);
    } catch {
      setOpen(true);
      setSaid('Could not copy. Select the page paths and copy them.');
    }
  };
  const again = async () => {
    setChecking(true);
    setSaid('Opening the pages in a browser…');
    try {
      const r = await api.project.recheckExportPages(check.id);
      if (!r.ok) return setSaid(r.message);
      const left = r.check.unchecked.length;
      // Its button goes with the last page to check: focus that was on it stays with what the check said.
      const at = document.activeElement;
      if (!left && (at === document.body || rootRef.current?.contains(at))) rootRef.current?.focus();
      setSaid(
        `${r.passed === 1 ? '1 page opened as it should' : `${r.passed} pages opened as they should`}.${left ? ` ${left === 1 ? '1 page is' : `${left} pages are`} still to check.` : ''}`
      );
    } catch (e) {
      setSaid((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const fromPreview = !!record?.previewUrl;
  const left = check.unchecked.length;
  const row = (p: { route: string; title?: string; detail: string; failed?: boolean }) => {
    // A page that showed the error page is opened from its row, as the failed build's page is: the way to fix it.
    const page = p.failed && sitePages ? Object.values(sitePages).find((pg) => pg.route === p.route) : undefined;
    return (
      <li key={p.route}>
        {/* The page, its address and what the check found, told apart by type and spacing (docs/ui-copy.md). */}
        <Facts className="export-browser-check-page">
          {p.title && p.title !== p.route ? <span>{p.title}</span> : ''}
          <code>{`${check.basePath}${p.route}`}</code>
          <span className="export-browser-check-why">{p.detail}</span>
        </Facts>
        {page && (
          <>
            {' '}
            <button
              type="button"
              className="link-btn export-health-go"
              disabled={disabled}
              aria-label={`Open the ${page.title || p.title || 'failed'} page`}
              onClick={() => openFailedPage(page.id)}
            >
              Open
              <ChevronRight size={13} aria-hidden />
            </button>
          </>
        )}
      </li>
    );
  };
  return (
    <div className="export-browser-check" data-testid="export-browser-check" ref={rootRef} tabIndex={-1}>
      {pages.length > 0 && (
        <button type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
          <DisclosureMark />
          {pages.length === 1 ? 'The page' : `The ${pages.length} pages`}
        </button>
      )}
      {/* The page visitors would see fail first, then those the check never reached, each under what it means. A stop
          of its own while open, so a long list scrolls from the keyboard. */}
      <div
        id={listId}
        hidden={!open || !pages.length}
        className="export-browser-check-list"
        tabIndex={open ? 0 : -1}
        role="group"
        aria-label="Pages to check"
      >
        {check.failed.length > 0 && (
          <section>
            <h4>
              <TriangleAlert aria-hidden /> {check.failed.length === 1 ? 'Shows an error page' : 'Show an error page'}
            </h4>
            <ul>{check.failed.map((p) => row({ ...p, failed: true }))}</ul>
          </section>
        )}
        {left > 0 && (
          <section>
            <h4>Still to check</h4>
            <ul>{check.unchecked.map(row)}</ul>
          </section>
        )}
      </div>
      {(left > 0 || said) && (
        <div className="row wrap export-browser-check-actions">
          {left > 0 && fromPreview && (
            <button type="button" className="btn btn-sm" disabled={disabled || checking} onClick={() => void again()}>
              {checking ? 'Checking…' : left === 1 ? 'Check it again' : 'Check these pages again'}
            </button>
          )}
          {left > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => void copy()}>
              <Copy size={13} /> {left === 1 ? 'Copy the path still to check' : `Copy the ${left} paths still to check`}
            </button>
          )}
          <span className="faint" role="status" style={{ fontSize: 12 }}>
            {said}
          </span>
        </div>
      )}
      {left > 0 && !fromPreview && record && <p className="export-browser-check-how">{browserCheckByHand(check, record.format)}</p>}
    </div>
  );
}

/**
 * What the dialog lists to fix besides the export's own notes: the starter's sample contact details not kept on purpose,
 * and what keeps the website from being found or shared. A result never says "Nothing to fix." over them.
 */
function listedFixes(
  state: ProjectState,
  kept: readonly string[],
  diagnostics: readonly Diagnostic[],
  unpublished: boolean,
  seo: SeoReportShown | null
): FixLine[] {
  // A header notice past its end date (#2136) is worked out here, on this computer's today, not in the project's findings.
  const notes = healthNotesOf(state, [...diagnostics, ...expiredHeaderNotices(state, todayDate())], unpublished, seo);
  return dialogFixLines({
    samples: unkeptSamples(state, kept),
    seo: notes.seo,
    problems: notes.problems,
    warnings: notes.warnings,
    content: notes.samples,
    seoUnchecked: notes.seoUnchecked
  });
}

/**
 * What Project health lists beside what the dialog shows itself, counted once each (healthNotes), its warnings as the
 * status bar counts them: what it sets apart as review before publishing while the website has never gone out is not
 * one (#4080). Both as the project's Project health rules have them (#4553), as Project health lists them. The SEO
 * audit's findings are the project's shared report's (lib/seo-report-cache.ts, #4300): none while it is worked out.
 */
function healthNotesOf(
  state: ProjectState,
  diagnostics: readonly Diagnostic[],
  unpublished: boolean,
  seo: SeoReportShown | null
): HealthNotes {
  const audit = seo?.report.audit;
  return healthNotes({
    seo: audit?.ok ? audit.findings : [],
    // A report that came back failed is not a clean one: said as unchecked, never counted as nothing found.
    seoUnchecked: !!audit && !audit.ok,
    diagnostics: applyHealthRules(diagnostics, healthRulesOf(state.manifest)),
    shown: [...websiteFormProblems(state), ...websiteShopProblems(state)],
    review: (d) => reviewBeforePublishing(d, state, unpublished)
  });
}

/** Endpoint routes as the warning names them: all of a short list, the first few and a count of the rest otherwise. */
/** Where a fix leads, said as its button: one in a section Developer mode shows says it turns that on first (#2141). */
const STATIC_ENDPOINT_FIXES: EditorDestination[] = [
  { kind: 'siteSection', section: 'site-deployment' },
  { kind: 'siteSection', section: 'site-endpoints' }
];
function fixLabel(d: EditorDestination, s: State): string {
  if (d.kind !== 'siteSection' || siteSectionShown(d.section, s)) return destinationLabel(d);
  return `Turn on Developer mode and open ${SITE_SECTION_NAMES[d.section]}`;
}

/**
 * The routes of the project's own endpoints a static website's build would stop at (#2141), asked of the main process
 * when the dialog opens and each time the app comes back into focus (an endpoint added in another editor). Asked for a
 * site set to run as a server too, as Publish to web says why Static site is unavailable for it (#2525). Empty until
 * the answer comes.
 */
/**
 * The words of Export files' switch for Cloudflare Pages: what the files get there, for a Password protected website
 * (`gated`, #3101), one with built-in forms (`forms`, #5509), or both; or for a Public website with password protected
 * pages (`pages`, #5516), with or without the forms.
 */
export function pagesSwitchWords(gated: boolean, forms: boolean, pages = false): { label: string; hint: string } {
  if (pages && !gated)
    return forms
      ? {
          label: 'Check the protected pages’ password and run the forms on Cloudflare Pages',
          hint: 'Adds _worker.js, which asks for the password at the password protected pages’ addresses on Cloudflare Pages, sends the rest of the site as it is, and runs the handler the site’s forms send to. It holds the password’s hash, so upload these files only there. Without it, anyone with those pages’ addresses can open them, and the forms send nowhere.'
        }
      : {
          label: 'Check the protected pages’ password on Cloudflare Pages',
          hint: 'Adds _worker.js, which asks for the password at the password protected pages’ addresses on Cloudflare Pages and sends the rest of the site as it is. It holds the password’s hash, so upload these files only there. Without it, anyone with those pages’ addresses can open them.'
        };
  if (gated && forms)
    return {
      label: 'Check the password and run the forms on Cloudflare Pages',
      hint: 'Adds _worker.js, which asks for the password on Cloudflare Pages and runs the handler the site’s forms send to. It holds the password’s hash, so upload these files only there. Without it, the files check no password and the forms send nowhere: turn on your host’s own protection, or choose a form service.'
    };
  if (forms)
    return {
      label: 'Run the forms on Cloudflare Pages',
      hint: 'Adds _worker.js and _routes.json, which run the handler the site’s forms send to on Cloudflare Pages. Without them, the forms send nowhere: export the site as a Node.js server, or choose a form service.'
    };
  return {
    label: 'Check the password on Cloudflare Pages',
    hint: 'Adds _worker.js, which asks for the password on Cloudflare Pages. It holds the password’s hash, so upload these files only there. Without it, the files check no password: turn on your host’s own protection.'
  };
}

/** The site's server code with its built-in forms (#5503), which need a server too: the scan's, as it is, without any. */
function withBuiltinForms<T extends ServerCode>(code: T | null, forms: boolean): T | null {
  return code && forms ? { ...code, forms: true } : code;
}

/** Whether the project as it is now places a form that sends with the site's built-in form handler. */
function builtinFormsNow(): boolean {
  const state = getState().snapshot?.state;
  return !!state && publishesBuiltinForms(state);
}

const serverPaths = (code: ScannedCode | null) =>
  code?.pageModules?.length ? [...code.routes, ...code.pageModules] : (code?.routes ?? NO_ROUTES);

function useStaticExportEndpoints(opening: string | undefined): {
  code: ScannedCode | null;
  scan: (opts?: { strict?: boolean }) => Promise<ScannedCode | null>;
  show: (code: ScannedCode) => void;
} {
  const [found, setFound] = useState<({ opening: string } & ScannedCode) | null>(null);
  // Each scan's number: an answer to one asked before a later scan is dropped, so a slow one never overwrites a newer one.
  const asked = useRef(0);
  const live = useRef(opening);
  live.current = opening;
  /**
   * Ask the main process now, keeping and returning its answer; null when it could not say, or is no longer wanted.
   * `strict`: null too for an answer that could not look everywhere, or that a later scan has overtaken (one choosing
   * Static site goes only on a whole, current answer).
   */
  const scan = useCallback(async ({ strict = false }: { strict?: boolean } = {}): Promise<ScannedCode | null> => {
    const at = live.current;
    if (!at) return { routes: [], complete: true };
    const n = ++asked.current;
    const r = await Promise.resolve()
      .then(() => api.project.staticExportEndpoints(at))
      .catch(() => null);
    if (live.current !== at || r?.ok !== true || !Array.isArray(r.routes)) return null;
    // With the project's own server hook, the other server code Publish to web picks a site with a server for (#2798).
    const code: ScannedCode = {
      routes: r.routes.filter((x): x is string => typeof x === 'string'),
      ...(Array.isArray(r.pageModules) ? { pageModules: r.pageModules.filter((x): x is string => typeof x === 'string') } : {}),
      complete: r.complete === true,
      ...(typeof r.hook === 'string' && r.hook ? { hook: r.hook } : {})
    };
    if (strict && (!code.complete || n !== asked.current)) {
      if (n === asked.current) setFound({ opening: at, ...code });
      return null;
    }
    // Shown only when no later scan was asked for since; the answer still goes to whoever asked (an export waiting on it).
    if (n === asked.current) setFound({ opening: at, ...code });
    return code;
  }, []);
  /** Show the warning that stopped an export, over any scan still on its way. */
  const show = useCallback((code: ScannedCode) => {
    const at = live.current;
    if (!at) return;
    asked.current++;
    setFound({ opening: at, ...code, complete: false });
  }, []);
  useEffect(() => {
    if (!opening) return;
    const ask = () => void scan();
    ask();
    window.addEventListener('focus', ask);
    return () => {
      // An answer still on its way is for a dialog, a project or a target that has gone.
      asked.current++;
      window.removeEventListener('focus', ask);
    };
  }, [opening, scan]);
  const now = found && found.opening === opening ? found : null;
  return { code: now, scan, show };
}

type CatalogueCounts = { products: CatalogueCount; collections: CatalogueCount };

/**
 * How many of the store's products and collections a static website's build would make pages of (#3605), asked of the
 * store once for each opening and connection while the dialog is open and the build makes them (`wanted`): null until
 * the store answers, and when it can't, so the summary names them uncounted. Closing the dialog stops the count.
 */
function useCatalogueCount(opening: string | null | undefined, site: SiteDoc | undefined, wanted: boolean): CatalogueCounts | null {
  const connection = site?.shopify;
  const key = wanted && opening && isShopifyConnection(connection) ? JSON.stringify([opening, connection]) : null;
  const [found, setFound] = useState<{ key: string; counts: CatalogueCounts } | null>(null);
  useEffect(() => {
    if (!key || !opening) return;
    const id = `export-count-${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
    let current = true;
    void api.project.shopifyCatalogueCount(opening, id).then(
      (r) => void (current && r.ok && setFound({ key, counts: { products: r.products, collections: r.collections } })),
      () => undefined
    );
    return () => {
      current = false;
      // A count from before is not shown again when the same store is counted once more (the build option turned off
      // and back on): it may be out of date, and the new count may fail.
      setFound((f) => (f?.key === key ? null : f));
      void api.project.stopShopifyCatalogue(id).catch(() => undefined);
    };
  }, [key, opening]);
  return found && found.key === key ? found.counts : null;
}

/** The site's own server code as a scan found it (#2798), and whether it could look everywhere. */
type ScannedCode = ServerCode & { routes: string[]; complete: boolean };

export function ExportModal() {
  // A site built as a Node.js server (shared/deploy-target.ts) is exported as one, to start rather than upload.
  const node = useStore((s) => (s.snapshot ? runsOnNode(s.snapshot.state.site) : false));
  // A read-only question changes nothing, so exporting goes on while it runs.
  // An edit request in the chat, or the project held for the AI: either way the export waits for it.
  const aiBusy = useStore((s) => !!editRunStatus(s) || !!s.snapshot?.aiBusy);
  const awaiting = useStore((s) => s.runStatus === 'awaiting-input');
  const conflicts = useStore((s) => s.snapshot?.conflicts.length ?? 0);
  // A code component whose file was deleted outside the app is named (#1540), not left as "a project file".
  const deletedCode = useStore((s) => {
    const components = s.snapshot?.state.components;
    if (!components) return null;
    const held = s.snapshot!.conflicts.find(
      (c) =>
        c.deletedCode &&
        Object.hasOwn(components, c.deletedCode.definitionId) &&
        components[c.deletedCode.definitionId].sourcePath === c.path
    );
    return held ? components[held.deletedCode!.definitionId].name : null;
  });
  // One opened without its file is named too, and holds both exports back as a conflict does.
  const missingCode = useStore((s) => s.snapshot?.diagnostics.find((d) => d.code === 'CODE_SOURCE_MISSING')?.message ?? null);
  const heldBack = conflicts > 0 || !!missingCode;
  const conflictText =
    missingCode && !deletedCode && !conflicts
      ? missingCode
      : deletedCode
        ? `The file of the code component “${deletedCode}” was deleted outside SiteOrigin Studio. Put it back or remove the component in Project health first.`
        : 'A project file changed outside SiteOrigin Studio. Resolve it in Project health first.';
  // Kept by the project, not this dialog: closing and reopening it still shows what was handed off.
  const recent = useStore((s) => s.snapshot?.recentExports ?? NO_EXPORTS);
  // What the website has that its last export from this computer left out (#2137), kept across openings.
  const unexported = useStore((s) => s.snapshot?.unexported ?? null);
  const outdatedExports = useStore((s) => s.snapshot?.outdatedExports ?? NO_PATHS);
  // What changed since the last publish to the target the toolbar speaks of (#5310): the one way to it for a project
  // that publishes to a Git repository alone, whose Edits waiting opens this dialog.
  const publishStatus = useStore((s) => s.snapshot?.publishStatus);
  const sincePublish = useMemo(() => {
    const target = shownPublishTarget(publishStatus);
    return target?.state === 'changes' ? (target.changes ?? null) : null;
  }, [publishStatus]);
  const state = useStore((s) => s.snapshot?.state);
  // A Password protected static website, which may be exported with Cloudflare Pages' check (#3101); and one that
  // places a built-in form, which may be exported with its handler for Cloudflare Pages (#5509). Either is offered the
  // files for Pages.
  const pagesGated = !node && passwordProtected(state?.site);
  const pagesForms = useMemo(() => !node && !!state && publishesBuiltinForms(state), [node, state]);
  // A Public static website with password protected pages (#5516): Cloudflare Pages' check asks for it at their addresses.
  const pagesRoutes = useMemo(() => !node && !!state && protectsAnyRoute(state), [node, state]);
  const pagesGateOffer = pagesGated || pagesForms || pagesRoutes;
  // What stops the website or should be seen to before it goes out, worked out as Publish changes works it out (#2650).
  // The header notices shown past their end date are those on this computer's today (#2136).
  const today = todayDate();
  // And again once a scheduled entry's time comes (#5504): the website publishes it then.
  const scheduleTick = useScheduleTick();
  const readiness = useMemo(() => (state ? websiteReadiness(state, today) : null), [state, today, scheduleTick]);
  // The sources whose last sync failed (#2812), kept on this computer: a sync that succeeds since clears its note here.
  const syncStatus = useStore((s) => s.snapshot?.sourceSyncStatus);
  const sourceSyncs = useMemo(() => (state ? failedSourceSyncs(state, syncStatus) : NO_SYNCS), [state, syncStatus]);
  // What the website export publishes, worked out the way the export itself does.
  const plan = readiness?.plan ?? null;
  const openTasks = state ? projectTasks(state).filter((t) => !t.done).length : 0;
  const holdsTasks = !!state && projectTasks(state).length > 0;
  // The pinned notes still open, guests' feedback among them (#4037): only those read for this opening of the project.
  const openNoteCount = useStore((s) => (s.notes && s.notes.opening === s.snapshot?.workspaceKey ? openNotes(s.notes.notes).length : 0));
  const draftLinks = plan?.draftLinks ?? [];
  // Coming soon or Maintenance (#2616): the website is the holding page alone, so nothing on the whole site's pages stops it.
  const held = readiness?.held ?? null;
  const draftsStopWebsite = !!readiness?.draftsStopWebsite;
  // Links to sections their pages do not have (#6260): the website's build stops on each, so they are said above the
  // tabs as what will stop it, before a folder is chosen, rather than among what is only worth checking. They don't
  // disable the website card or Publish: the build is the last word on IDs the editor can't read (code a project wrote,
  // a route of its own), and a build that does stop names the link in plain words.
  const sectionLinkStops = readiness?.sectionLinkStops;
  const sectionLinks = useMemo(
    () => (state && sectionLinkStops?.length ? sectionLinkStops.map((d) => sectionLinkRow(state, d)) : NO_SECTION_LINKS),
    [state, sectionLinkStops]
  );
  const sectionsStopWebsite = sectionLinks.length > 0;
  // Drafts are published, scheduled entries waited for (#6021), so each is named as what it is.
  const withheld = state ? withheldTargets(state, draftLinks) : { drafts: 0, scheduled: 0, until: '' };
  const draftTargets = withheld.drafts + withheld.scheduled;
  const linkedTo = !withheld.scheduled
    ? draftTargets === 1
      ? 'a draft'
      : 'drafts'
    : withheld.drafts
      ? 'drafts and scheduled entries'
      : draftTargets === 1
        ? 'a scheduled entry'
        : 'scheduled entries';
  // The starter's sample contact details the website would publish: reviewed, apart from those kept on purpose.
  const keptValues = useStore((s) => s.keptSamples);
  // Export builds from the project folder and needs its lock, so a read-only project exports nothing (controller.ts).
  const readOnlyReason = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  const readOnly = readOnlyReason !== null;
  // The website is built with the project's website tools, so its export waits while they are set up or reinstalled
  // (#1395); the editable project needs none. Only that: a preview still starting has its tools ready. (A read-only
  // project is preparing a copy to preview, and exports nothing anyway.)
  const toolsSettingUp = useStore((s) => s.runtime.state === 'preparing') && !readOnly;
  const samples = readiness?.samples ?? NO_SAMPLES;
  const samplesToReview = samples.filter((g) => !keptValues.includes(g.value));
  const samplesKept = samples.filter((g) => keptValues.includes(g.value));
  // The website's contact forms visitors cannot send, as the website export would name them, and where to fix each.
  const formNotes = readiness?.formNotes ?? NO_NOTES;
  // A Site search visitors can't use: SearchSocket chosen with no address that works, as the website export names it.
  const searchNote = readiness?.searchNote ?? null;
  // The website's shop sections with no Shopify store to read (#5881), said once: none while the holding page is all the
  // website shows.
  const shopNotes = useMemo(() => (readiness?.shopNote && !readiness.held ? [readiness.shopNote] : NO_NOTES), [readiness]);
  // The header notices shown past their end date on this computer's today (#2136), each leading to its End date.
  const noticeNotes = readiness?.noticeNotes ?? NO_NOTES;
  // Code component properties that use a local address (#3042), each leading to its field: none while the holding
  // page is all the website shows.
  const localUrlNotes = (!readiness?.held && readiness?.localUrlNotes) || NO_NOTES;
  // Buttons that call the site's API while it is built as a static site (#5392), each leading to its button: none while
  // the holding page is all the website shows.
  const apiActionNotes = (!readiness?.held && readiness?.apiActionNotes) || NO_NOTES;
  // Payment links with no real checkout yet (#5508), each leading to its field: none while the holding page is all the
  // website shows.
  const paymentLinkNotes = (!readiness?.held && readiness?.paymentLinkNotes) || NO_NOTES;
  // What the website files will leave out with no usable Public URL (#4214), said before they are exported: the same
  // words as the note after the export, leading to the Public URL field. Not while the holding page is all there is.
  const publicUrlBefore = useMemo(() => (state && !readiness?.held ? publicUrlNote(state, true) : null), [state, readiness?.held]);
  // What else Project health lists, counted once each beside the forms named here: what keeps the website from being
  // found or shared (as its Search & AI readiness says it), its suggestions, and the project's other notes.
  const diagnostics = useStore((s) => s.snapshot?.diagnostics);
  const unpublished = useStore((s) => neverPublished(s.snapshot));
  // The site's search and AI readiness, worked out in the project worker and shared with Project health (#4300).
  const seoReport = useSeoReport();
  // The local addresses listed here are not counted again among Project health's notes, nor while the holding page is
  // all the website shows, when no code component of the site's goes out.
  const health = useMemo(
    () =>
      state
        ? healthNotesOf(
            state,
            // The links to missing sections said above as stopping the website (#6260) are not counted again as advice.
            withoutSectionLinkStops(
              (diagnostics ?? []).filter(
                (d) =>
                  d.code !== LOCAL_URL_CODE &&
                  d.code !== API_ACTION_STATIC_CODE &&
                  d.code !== PAYMENT_LINK_CODE &&
                  d.code !== PAGE_PASSWORD_CODE
              ),
              sectionLinkStops ?? []
            ),
            unpublished,
            seoReport
          )
        : null,
    [state, diagnostics, unpublished, seoReport, sectionLinkStops]
  );
  // What the website card says it publishes: pages named when the list is short and counted when it is long, and a
  // connected store's pages after them (#3605), counted when a static website's build makes them.
  const site = state?.site;
  const catalogue = useCatalogueCount(
    useStore((s) => s.snapshot?.workspaceKey),
    site,
    !node && !held && site?.storefront?.prerender !== false
  );
  // The addresses the website's own content holds, as the build gives them the place of the store's pages.
  const ownRoutes = useMemo(() => (state && hasStorefront(state.site) ? siteOwnRoutes(publishedState(state)) : []), [state]);
  // The collection indexes the website publishes with no entry on them (#4213), said with what else it publishes.
  const emptyIndexes = useMemo(() => (state ? emptyCollectionIndexes(publishedState(state)) : []), [state]);
  // Published content only (#2140): the editable project without what the website keeps back. Chosen for this dialog
  // alone, so a later export starts from the complete project again.
  const [publishedOnly, setPublishedOnly] = useState(false);
  // Content mode for the editable project alone (#6992), chosen for this dialog as Published content only is. The
  // project's own lock, whatever role the author views the editor as (#5206), goes with every copy.
  const [lockCopy, setLockCopy] = useState(false);
  const designLocked = useStore((s) => contentMode(authorSnapshot(s.snapshot)));
  const pagesText = useMemo(
    () => (plan ? pagesSummaryText(plan, site ? storePagesOf(site, ownRoutes, catalogue) : null, emptyIndexes, publishedOnly) : null),
    [plan, site, ownRoutes, catalogue, emptyIndexes, publishedOnly]
  );
  // What Published content only leaves out of the editable project, counted (#5830).
  // A scheduled entry stops being a draft when its time comes, so the count is read again then.
  const publishedOnlyDrafts = useMemo(() => (state ? publishedOnlyDraftsText(state) : ''), [state, scheduleTick]);
  // What the website shows now, read once for every note about an earlier export.
  const liveTrees = useMemo(() => (state ? websiteTrees(publishedState(state)) : []), [state]);
  // What an earlier export's notes are read against: every form visitors can't send, a check turned off in Project health
  // since (#4553) included, so a note is said fixed only when its form is.
  const receiptForms = useMemo(() => (state ? websiteFormNotes(state) : NO_NOTES), [state]);
  const offline = useOffline();
  const [busy, setBusy] = useState<ExportKind | null>(null);
  // The website export under way (#1891): its ID, whether the main process has been asked for it yet (its edits are
  // saved first), and whether the author called it off. The stage it last said it reached, and that it is being called off.
  const siteRun = useRef<{ id: string; asked: boolean; stopAsked: boolean } | null>(null);
  const [stage, setStage] = useState<ExportStage | null>(null);
  const [stopping, setStopping] = useState(false);
  // What a website export the author called off said, until the next export or the options are shown again.
  const [cancelled, setCancelled] = useState('');
  // Only the export under way's stages: one that has ended, or another editor's, says nothing here.
  useEffect(
    () =>
      api.on('export:progress', ({ id, ...p }: ExportProgress) => void (id && id === siteRun.current?.id && setStage(p as ExportStage))),
    []
  );
  // Client review pages (#1134) work on their own, in their own section; nothing else starts while they do.
  // Publishing to a Git repository (#2289) works in its own section too, and likewise holds everything else back.
  const [gitBusy, setGitBusy] = useState<GitBusy | null>(null);
  const sideBusy = !!gitBusy;
  // Why a change can't be saved (#6842), known before anything is started: text a field's check refused, text too long, or
  // something only its own Save or Discard settles (a page being added). An edit that will save as it is left is none.
  // Followed too so an export it stopped leads back only while it is there.
  const refusal = useStore((s) => s.checkRefusal ?? (s.refusedDrafts ? s.refusedNote : undefined) ?? unfinishedDraftNote());
  const refusalShown = useStore((s) => s.checkRefusalShown);
  const saveFailed = useStore((s) => !!s.snapshot?.saveFailure);
  // How the Git section stops its publish, for Escape while it runs.
  const gitStop = useRef<(() => void) | null>(null);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // Read again as the dialog opens, so a read that failed earlier doesn't leave the open notes unsaid.
  useEffect(() => refreshNotes(), [workspaceKey]);
  // Publishing straight to a host (#2497): the hosts, the project's target, and the publish under way.
  // The way it publishes (#2525): Site settings › Deployment's, a site set to run as a server going out as a full site.
  const mode: HostingPublishMode = node ? 'full' : 'static';
  const hosting = useHostingPublish(workspaceKey, mode);
  // A full site's variables on its host (#2526), reviewed and set before it is published; a static website's public
  // ones on this computer (#3041), which it has built in.
  const env = useHostingEnv(workspaceKey, hosting, mode);
  // The target's address, to set or check the Public URL against (#2641): read while its host can be asked.
  const boundConnection = hosting.binding ? hosting.connections?.find((c) => c.provider === hosting.binding!.provider) : undefined;
  // Each time the address question asks for the web server folder's Website address to change (#4728).
  const [changeAddress, setChangeAddress] = useState(0);
  const publicAddress = usePublicAddress(
    workspaceKey,
    hosting.binding,
    !!boundConnection?.available &&
      (!!hosting.binding?.server || !!connectedAccount(boundConnection, hosting.binding?.connectionId)) &&
      !hosting.refused.includes(boundConnection.provider),
    hosting.outcome?.kind === 'live' ? hosting.outcome.receipt.deployId : undefined,
    hosting.outcome?.report
  );
  // A publish from the toolbar this dialog was opened during held the variables' read back (#2650): read once it ends.
  const envRead = env.refresh;
  const envActive = env.active;
  const wasBusy = useRef(hosting.busy);
  useEffect(() => {
    if (wasBusy.current && !hosting.busy && envActive) envRead();
    wasBusy.current = hosting.busy;
  }, [hosting.busy, envActive, envRead]);
  const { code: scannedCode, scan: scanServerCode, show: showServerEndpoints } = useStaticExportEndpoints(workspaceKey);
  // A form that sends with the site's built-in form handler (#5503) needs a server as the site's own code does: the
  // pick reads it from the project as it is, beside the scan of its code.
  const builtinForms = useMemo(() => !!state && publishesBuiltinForms(state), [state]);
  const serverCode = useMemo(() => withBuiltinForms(scannedCode, builtinForms), [scannedCode, builtinForms]);
  // The export's warning is a static website's alone: a Node.js server answers the endpoints.
  const staticRoutes = serverPaths(scannedCode);
  const serverEndpoints = node ? NO_ROUTES : staticRoutes;
  // Read for each fix's label: Developer mode turned on since shows the section, and its button says so.
  const developerMode = useStore((s) => !!s.settings?.developerMode);
  // The way Publish to web publishes the site, picked from what it contains (#2798): known once a scan could look
  // everywhere. Outside Developer mode it is the pick; in Developer mode, the developer's own choice unless an endpoint
  // needs a server. The dialog brings Site settings › Deployment into line with it (below), so that what is built,
  // and every target read for it, follows the one setting.
  const storedTarget = useStore((s) => s.snapshot?.state.site.deployTarget);
  const shopify = useStore((s) => s.snapshot?.state.site.shopify);
  const wantedTarget = serverCode ? settledDeployTarget({ deployTarget: storedTarget, shopify }, serverCode, developerMode) : null;
  const wantedMode: HostingPublishMode | null = wantedTarget && (wantedTarget === 'node' ? 'full' : 'static');
  // Each report carries its own id, shown on the result (data-report): the same report drawn again after a cancelled
  // retry keeps its id, a new one (even with the same words) gets another, so a test can tell them apart.
  // `refused`: the field whose refused text stopped the export before it started (#4098), to go back to.
  const [result, setResult] = useState<
    | (ExportResult & {
        report: string;
        /** What was exported and how, for the result's file (ExportFile): the result itself doesn't say. */
        exportKind?: ExportKind;
        exportFormat?: ExportFormat;
        fixesListed?: FixLine[];
        /** The SEO report the lines read is still being worked out: they are added once it is ready (#4300). */
        fixesPending?: true;
        refused?: Refocusable;
      })
    | null
  >(null);
  const [format, setFormat] = useState<ExportFormat>('folder');
  // A Password protected static website exported with the check Cloudflare Pages runs (#3101), asked for each time:
  // never carried over to another project, or past the site leaving Password protected or becoming a Node.js server.
  const [forPages, setForPages] = useState(false);
  // Offered again, or for more (the password check besides the forms, or no longer), it starts off once more.
  useLayoutEffect(() => setForPages(false), [workspaceKey, pagesGateOffer, pagesGated, pagesForms, pagesRoutes]);
  const assetUsage = useStore((s) => s.snapshot?.assetUsage);
  // What the complete editable project carries beyond the website, said on its card before it goes.
  // A scheduled entry (#5839) is counted as one until its time comes, and then as nothing the website leaves out.
  const extrasText = useMemo(() => (state ? editableExtrasText(state, assetUsage) : null), [state, assetUsage, scheduleTick]);
  // The author's word to send the brief and to-do list with the editable project (#2194). It holds for the opening and
  // the documents the tick named, and is off again once an export has carried them.
  const [consent, setConsent] = useState<ExportNotesConsent | null>(null);
  const holdsBrief = !!state?.brief;
  const includeNotes = !!consent && consent.workspaceKey === workspaceKey && consent.brief === holdsBrief && consent.tasks === holdsTasks;
  // Withdrawn for good once what it named changes: a brief or list that comes back never ticks itself again.
  useEffect(() => {
    if (consent && !includeNotes) setConsent(null);
  }, [consent, includeNotes]);
  // The tick as it stands, for an export that asks the main process only after the edits still saving have landed.
  const standing = useRef<ExportNotesConsent | null>(null);
  standing.current = includeNotes ? consent : null;
  const notesOffer = holdsBrief
    ? holdsTasks
      ? 'the project brief and to-do list'
      : 'the project brief'
    : holdsTasks
      ? 'the to-do list'
      : '';
  const notesHintId = useId();
  // Each export card is named by its title and status alone; what it holds is its description, so the two cards can be
  // compared by name without listening through their paragraphs.
  const cardId = useId();
  const linksId = useId();
  const whyId = useId();
  const [linksOpen, setLinksOpen] = useState(false);
  // A long list, or a window too short to spare the room, folds behind a disclosure; otherwise there is none to focus.
  const shortWindow = useShortWindow();
  const longLinks = draftLinks.length > LONG_LINK_LIST || shortWindow;
  // Anything that would close or replace the dialog, or change what an export makes, waits for either kind of work.
  // A variable being set on the host holds the rest too: no publish starts, and the dialog stays, until the host answers.
  const locked = !!busy || sideBusy || hosting.busy || !!env.saving;
  const close = () => !locked && setState({ modal: null });
  const blocked = readOnly || aiBusy || heldBack;
  // A change of the way it publishes being saved from Publish to web, and Content mode, which keeps it as it is (#2525).
  const [modeSaving, setModeSaving] = useState(false);
  const contentOn = useStore((s) => contentMode(s.snapshot));
  // The last report stays until a new one replaces it, so cancelling the save picker on a retry keeps it to copy.
  const shown = !busy && result?.message ? result : null;
  const succeeded = !!shown?.ok;
  // A success's notes go with the export they describe, under its actions, so the result stays a short verdict.
  // The record of the export just made, which the result shows with its way to the files instead of Recent exports.
  const receipt = succeeded && recent[0]?.path === shown!.path ? recent[0] : undefined;
  // The export just made: all its notes, split by what they cost visitors (#6865). Its later rows, once the dialog is
  // opened again, keep those that lead to something to fix, so a fix made since says the files need exporting again.
  const shownNotes: ExportNote[] = succeeded ? (shown!.notes ?? shown!.warnings.map((message) => ({ message }))) : NO_NOTES;
  const notesId = useId();
  const hostingId = useId();
  // What the shown export's browser check left to do (#1890), as it is now: checking its pages again updates its record.
  const shownRecord =
    succeeded && shown!.browserCheck ? (recent.find((e) => e.browserCheck?.id === shown!.browserCheck!.id) ?? receipt) : undefined;
  const shownCheck = succeeded ? (shownRecord?.browserCheck ?? shown!.browserCheck) : undefined;
  // The page a failed build was working on: the author's way back to fix it.
  const failedPage = useMemo(() => {
    if (!shown || shown.ok || !state) return null;
    return failedExportPage(shown, state.pages);
  }, [shown, state]);
  // Or the collection layout it was working in, for an entry's page or an index page.
  const failedLayout = useMemo(() => (shown && !shown.ok && state ? failedExportLayout(shown, state) : null), [shown, state]);
  /** Close the dialog on the field keeping text it refused, found again as it is chosen (see refusedTarget). */
  const backToRefused = (target?: Refocusable) => {
    const field = refusedTarget(target);
    if (!field) return;
    claimDialogFocus();
    setState({ modal: null });
    void goToRefused(field);
  };
  // The settings a failed build names as the cause (#1867) lead, the most direct one as the primary action: a page it
  // was building is only where the build stopped, not what to change.
  const leadsToRefused = !!shown && !shown.ok && shown.refused?.draftKey !== undefined && !!refusedTarget(shown.refused);
  const fix =
    shown && leadsToRefused ? (
      // Text a field refused and keeps stopped it: the field, wherever it is (a panel that is closed, a page not
      // selected), found again as it is chosen (its field may have handed over to its place since). Nothing is closed
      // when none is left. Text the project refused (no draft to follow) is put back once the export has stopped.
      <button className="btn btn-sm btn-primary export-fix" disabled={sideBusy} onClick={() => backToRefused(shown.refused)}>
        Go to the field
      </button>
    ) : shown && !shown.ok && shown.fixes?.length ? (
      <>
        {shown.fixes.map((d, i) => (
          <button
            key={i}
            className={`btn btn-sm export-fix${i ? '' : ' btn-primary'}`}
            disabled={sideBusy}
            onClick={() => openEditorDestination(d)}
          >
            {fixLabel(d, getState())}
          </button>
        ))}
      </>
    ) : failedLayout ? (
      <button className="btn btn-sm btn-primary export-fix" disabled={sideBusy} onClick={() => openFailedLayout(failedLayout)}>
        Open the {failedLayout.label}
      </button>
    ) : failedPage ? (
      <button className="btn btn-sm btn-primary export-fix" disabled={sideBusy} onClick={() => openFailedPage(failedPage.id)}>
        Open the {failedPage.title} page
      </button>
    ) : shown && !shown.ok && shown.assetId ? (
      <button className="btn btn-sm btn-primary export-fix" disabled={sideBusy} onClick={() => openAsset(shown.assetId!)}>
        Open in Assets
      </button>
    ) : null;
  // Which exports' folded notes are open, by the key their notes go under.
  const [notesOpen, setNotesOpenState] = useState<ReadonlySet<string>>(() => new Set());
  const setNotesOpen = (open: false) => void (open || setNotesOpenState(new Set()));
  const toggleNotes = (key: string) =>
    setNotesOpenState((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const rootRef = useRef<HTMLDivElement>(null);
  const choiceRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // The dialog fits what it holds and, once the author acts in it, never shrinks (#3430): Close moves down when something
  // taller than anything shown since appears, and never bounces back up as a tab or a state changes.
  useEffect(() => {
    const modal = rootRef.current?.closest<HTMLElement>('.modal');
    return modal ? holdHeight(modal) : undefined;
  }, []);
  // The first control the author can see and use: never one folded away or unavailable. What the body lists to see to
  // comes first; with nothing there (the recent exports are further down, not a place to start, and Publish to web
  // starts a publish), the format the exports save as, then the tab shown, then Close. Never a card, which would start
  // an export.
  const firstControl = () =>
    [
      ...[...(rootRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])') ?? [])].filter(
        (b) => !b.closest('.export-history, .export-client-review, .git-publish, .publish-panel, .publish-checks, [role="tablist"]')
      ),
      ...(choiceRef.current?.querySelectorAll<HTMLElement>('[role="radio"][aria-checked="true"]:not(:disabled)') ?? []),
      ...(rootRef.current?.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]') ?? []),
      ...(closeButtonRef.current && !closeButtonRef.current.disabled ? [closeButtonRef.current] : [])
    ].find((b) => b.offsetParent !== null);
  // The dialog opens on its first control in the body, which can be a recent export below everything the body says.
  const asked = useStore.getState().modal;
  // Opened by Publish changes at what stopped it, or at what its publish came to (#2650): focus goes there once it shows.
  const focusAsked = useRef<PublishFocus | null>(asked?.kind === 'export' ? (asked.focus ?? null) : null);
  // The tab it opens on (#2497): the one asked for, else Publish to web, for a static site and a full site alike (#2525).
  // It stays for this opening.
  // Handed over from another dialog (Settings › Hosting, #5249): focus goes back to what opened that one.
  // What opened Publish, read before the dialog takes focus: Client review, handed over to from here, returns there too.
  const [opener] = useState(() => (asked?.kind === 'export' && asked.opener ? asked.opener : dialogOpener()));
  const [tab, setTab] = useState<PublishTab>(() => (asked?.kind === 'export' && asked.tab ? asked.tab : 'publish'));
  // A forked conversation's design on the canvas (#5406): what is published or exported is that branch, said first.
  const branch = useCanvasBranch();
  // Main names a conversation whose lineage isn't known here yet: it may be a branch, and is said to be unknown.
  const maybeBranch = useStore(canvasMayBeBranch);
  // The forms whose service can't work on the host this project publishes to (#2657), with those visitors can't send:
  // on Publish to web, which goes there. Files exported go wherever the author puts them.
  const boundHost = tab === 'publish' ? hosting.binding?.provider : undefined;
  const hostNotes = useMemo(() => (state ? hostFormNotes(state, boundHost) : []), [state, boundHost]);
  // Going to Cloudflare Pages, a static website's built-in forms send to the handler it runs there (#5509): published to
  // a Pages project, or exported for one.
  const pagesFormsRun = !!state && (tab === 'publish' ? pagesRunsForms(boundHost, state.site) : pagesForms && forPages);
  const pagesFormNotes = useMemo(
    () => (state && pagesFormsRun ? websiteFormNotes(state, { ruled: true, pagesForms: true }) : null),
    [state, pagesFormsRun]
  );
  const visitorForms = useMemo(() => withHostFormNotes(pagesFormNotes ?? formNotes, hostNotes), [pagesFormNotes, formNotes, hostNotes]);
  // Password protected pages the website goes out without a check for (#5515): on a static website, or a full site
  // published to a host, where nothing checks the password yet. None while the holding page is all there is.
  // Files exported for Cloudflare Pages carry its check of them (#5516), as a website published to a Pages project does.
  const protectedHost = boundHost ?? (tab === 'files' && forPages && pagesRoutes ? 'cloudflare' : undefined);
  const protectedPageNotes = useMemo(
    () => (state && !readiness?.held ? protectedNotes(state, protectedHost) : NO_NOTES),
    [state, readiness?.held, protectedHost]
  );
  const tabsId = useId();
  // Each tab keeps its own place in the body they share, so a long checklist scrolled through never drops the author
  // partway into the other tab, past its first decision: a tab not yet seen starts at its beginning, just under the
  // stuck band (or where the body is, while the band hasn't reached the top), and one seen before comes back where it
  // was left. Only a tab the author chooses: what takes the dialog to something it asked for scrolls there itself.
  const tabScroll = useRef<Partial<Record<PublishTab, number>>>({});
  const tabScrollTo = useRef<number | null>(null);
  // Another tab chosen: an item Publish changes asked for and not yet shown is the author's to find now.
  const chooseTab = (next: PublishTab) => {
    if (locked) return;
    focusAsked.current = null;
    const body = rootRef.current?.parentElement;
    const band = rootRef.current?.querySelector<HTMLElement>(':scope > .publish-tab-band');
    const panel = document.getElementById(`${tabsId}-panel-${tab}`);
    if (next !== tab && body && band && panel) {
      tabScroll.current[tab] = body.scrollTop;
      // Where the panels begin, less the band that stands over them once it sticks.
      const start = body.scrollTop + panel.getBoundingClientRect().top - body.getBoundingClientRect().top - band.offsetHeight;
      tabScrollTo.current = tabScroll.current[next] ?? Math.min(body.scrollTop, Math.max(0, Math.floor(start)));
    }
    setTab(next);
  };
  // From the export's receipt (#6840): the tab is chosen as if pressed, and the focus goes with it.
  const openPublishTab = () => {
    flushSync(() => chooseTab('publish'));
    document.getElementById(`${tabsId}-tab-publish`)?.focus();
  };
  useLayoutEffect(() => {
    const top = tabScrollTo.current;
    tabScrollTo.current = null;
    if (top !== null) rootRef.current?.parentElement?.scrollTo({ top });
  }, [tab]);
  // Asked again while open (Publish changes stopped at something once this dialog was already up): focus goes there.
  const askedNow = useStore((s) => (s.modal?.kind === 'export' ? s.modal.focus : undefined));
  useEffect(() => {
    if (!askedNow) return;
    focusAsked.current = askedNow;
    // What sits on Publish to web (its target, variables and outcome) is shown there, whichever tab was open; so are
    // the forms that can't work on its host (#2657), which only that tab names.
    if (
      askedNow === 'env' ||
      askedNow === 'host-password' ||
      askedNow === 'target' ||
      askedNow === 'public-url' ||
      askedNow === 'outcome' ||
      askedNow === 'forms'
    )
      setTab('publish');
    // What to check before publishing is folded: it opens to show what was asked for.
    if (IN_CHECKS.has(askedNow)) setChecksOpen(true);
  }, [askedNow]);
  useEffect(() => {
    // The tab shown is where the dialog lands only when nothing above it or in it is a better start (firstControl).
    if (!document.activeElement?.closest('.export-history, .export-client-review, .git-publish, .publish-checks, [role="tablist"]')) return;
    firstControl()?.focus();
    rootRef.current?.parentElement?.scrollTo({ top: 0 });
  }, []);
  // Said once when it changes: a note that simply appears or disappears is not reliably announced.
  // With something else also in the way, the AI's note can't promise an export once it finishes: it says the export
  // waits, and the other note says what else to do.
  // What the links to change go to, and the other way past links that only await their times (#6021).
  const linksTo = withheld.scheduled ? linkedTo : 'drafts';
  const orDue = withheld.scheduled && !withheld.drafts ? ', or until the scheduled time has come' : '';
  // Links to drafts stop the website (unless it is held) and the editable project with published content only.
  const draftsShown = draftsStopWebsite || (publishedOnly && draftLinks.length > 0);
  const otherBlocker = heldBack || !!refusal || draftsShown || toolsSettingUp;
  const aiNote = otherBlocker
    ? awaiting
      ? 'The AI is waiting for your answer in the AI panel. Exporting waits until you answer and it finishes.'
      : 'The AI is making changes. Exporting waits until it finishes.'
    : awaiting
      ? aiAwaiting('export')
      : aiChanging('export');
  const availability =
    readOnlyReason ??
    (aiBusy
      ? aiNote
      : heldBack
        ? deletedCode || !conflicts
          ? conflictText
          : 'A project file changed outside SiteOrigin Studio. Resolve it in Project health before exporting.'
        : refusal
          ? `A change isn’t saved yet. ${refusal} ${REFUSAL_NEXT}`
          : draftsStopWebsite
            ? publishedOnly
              ? `Neither the website nor the published content can be exported until the links to ${linksTo} are changed${orDue}.`
              : `The website cannot be exported until its links to ${linksTo} are changed${orDue}. The editable project can still be exported.`
            : draftsShown
              ? `The published content cannot be exported until the links to ${linksTo} are changed${orDue}. The website can still be exported.`
              : toolsSettingUp
                ? TOOLS_NOTE
                : sectionsStopWebsite
                  ? 'Both exports are available. The website’s build will stop on its links to missing sections until they are changed.'
                  : 'Both exports are available.');
  const [announced, setAnnounced] = useState('');
  const lastAvailability = useRef(availability);
  useEffect(() => {
    if (lastAvailability.current !== availability) {
      lastAvailability.current = availability;
      setAnnounced(availability);
    }
    // A control that went away with its blocker, or with what a note or the form review named (fixed meanwhile), leaves
    // focus nowhere.
    if (document.activeElement === document.body) firstControl()?.focus();
    // The count line goes too once Project health has nothing left, which can change without the project (a missing
    // file restored on disk).
  }, [availability, longLinks, state, openNoteCount, health?.problems, health?.warnings, health?.seo, health?.other, health?.samples]);
  const resultRef = useRef<HTMLDivElement>(null);
  const buttons = useRef<Record<ExportKind, HTMLButtonElement | null>>({ static: null, source: null });
  // Where focus goes once the job ends: the result when there is one to read, else back on the button used.
  // Going back to the options lands on the first control, never on a card that would start an export.
  const settle = useRef<ExportKind | 'result' | 'setup' | 'contacts' | 'later' | 'endpoints' | null>(null);
  // Asked for by a link with no export to finish (a row's Review contact details, #6865), which changes neither below.
  const [settleAsked, askSettle] = useState(0);
  // A receipt's Export updated website (#1892): where focus goes back to when its folder picker is cancelled.
  const laterButton = useRef<HTMLButtonElement>(null);
  // The pages and entries the last website export was started on, as the dialog showed them: the receipt's retry exports
  // those, so a page published meanwhile (which the receipt does not show) stops it rather than going out unseen.
  const shownPublication = useRef<string[] | undefined>(undefined);
  useEffect(() => {
    if (busy || !settle.current) return;
    // From a result's sample contact details: their review, open, at its first choice.
    const contacts =
      settle.current === 'contacts' ? rootRef.current?.querySelector<HTMLElement>('.export-samples-list .btn:not(:disabled)') : null;
    const target =
      settle.current === 'result'
        ? resultRef.current
        : settle.current === 'contacts'
          ? (contacts ?? firstControl())
          : settle.current === 'setup'
            ? firstControl()
            : settle.current === 'endpoints'
              ? (rootRef.current?.querySelector<HTMLElement>('[data-testid="export-server-endpoints"] button') ?? buttons.current.static)
              : settle.current === 'later'
                ? laterButton.current && !laterButton.current.disabled
                  ? laterButton.current
                  : resultRef.current
                : buttons.current[settle.current];
    settle.current = null;
    target?.focus();
  }, [busy, result, settleAsked]);
  /** `from`: the receipt's Export updated website, which the receipt keeps when its picker is cancelled. */
  const run = async (kind: ExportKind, from?: 'later') => {
    if (
      busy ||
      sideBusy ||
      hosting.busy ||
      blocked ||
      (kind === 'static' && (draftsStopWebsite || toolsSettingUp || modeSaving)) ||
      (kind === 'source' && publishedOnly && draftLinks.length)
    )
      return;
    setBusy(kind);
    setCancelled('');
    const job = kind === 'static' ? { id: newRunId(), asked: false, stopAsked: false } : null;
    siteRun.current = job;
    setStage(null);
    setStopping(false);
    const opening = getState().snapshot?.workspaceKey;
    // The design it is asked for on (#5406): main stops it if another lands before its capture.
    const designSeen = getState().snapshot?.designPuts;
    const seen = designSeen !== undefined ? { designSeen } : {};
    // The endpoints the warning named when the export was asked for (#2141): none from a receipt, which hides it.
    const warned = succeeded ? [] : serverEndpoints;
    // The dialog the export was asked for in: one closed, or closed and opened again, meanwhile has none of its controls.
    const dialog = getState().modal;
    try {
      // What is still being typed (an edit on the canvas, a field) is saved first, so the export holds what is on
      // screen. Something that can't be saved stops it before anything is asked or written, and is said here. Called off
      // while they are saved, the main process is never asked for it.
      const started = await afterEditsSettle(
        () => settleEdits(),
        async (): Promise<(ExportResult & { endpointsWarned?: true }) | null> => {
          if (getState().snapshot?.workspaceKey !== opening) return null;
          // Asked for only while the project is unlocked: a locked one's copy is locked already.
          const lock = lockCopy && !designLocked ? { lockDesign: true } : {};
          if (!job && (publishedOnly || lock.lockDesign))
            return await api.project.exportSource(format, standing.current ?? undefined, {
              ...(publishedOnly ? { publishedOnly: true } : {}),
              ...lock,
              ...seen
            });
          if (!job && designSeen !== undefined) return await api.project.exportSource(format, standing.current ?? undefined, seen);
          if (!job) return await api.project.exportSource(format, ...(standing.current ? [standing.current] : []));
          if (job.stopAsked) return { ok: false, cancelled: true, message: EXPORT_CANCELLED, warnings: [] };
          // Checked again once the edits are saved (#2141): an endpoint the warning did not name when the export was
          // asked for (its scan still on its way, or a save that just took away its prerender) stops it before the
          // folder is chosen, the warning now naming it, so the author starts it again knowing.
          // A site set to run as a server exports as one, which answers them.
          // Read again once it answers: set to run as a server meanwhile, it exports as one, which answers them too.
          const scanned = publishModeOf(getState().snapshot) === 'full' ? null : await scanServerCode();
          const now = publishModeOf(getState().snapshot) === 'full' ? null : scanned;
          if (job.stopAsked) return { ok: false, cancelled: true, message: EXPORT_CANCELLED, warnings: [] };
          // The project, or the dialog, gone while it was checked: nothing is exported.
          if (getState().snapshot?.workspaceKey !== opening || getState().modal !== dialog) return null;
          if (now && serverPaths(now).some((r) => !warned.includes(r))) {
            // Shown with the warning that stopped it, the receipt before it put away.
            showServerEndpoints(now);
            return { ok: false, cancelled: true, message: '', warnings: [], endpointsWarned: true };
          }
          job.asked = true;
          // The website is built only if it still publishes the pages and entries counted here.
          const listed = from === 'later' ? shownPublication.current : plan ? publicationIds(plan) : undefined;
          shownPublication.current = listed;
          return await api.project.exportStatic(format, listed, job.id, {
            ...(pagesGateOffer && forPages ? { cloudflarePages: true } : {}),
            ...seen
          });
        }
      );
      // Called off while a change that could not be saved held it: said as called off, with what was not saved.
      if (!started.ok && job?.stopAsked) {
        setResult(null);
        setCancelled(`${EXPORT_CANCELLED} A change isn’t saved yet. ${started.problems.join(' ')}`.trim());
        settle.current = kind;
        return;
      }
      if (!started.ok) {
        settle.current = 'result';
        setResult({
          ok: false,
          message: NOT_STARTED,
          warnings: started.problems,
          report: newReportId(),
          refused: started.refused ?? undefined
        });
        return;
      }
      const r = started.value;
      // The project closed while its edits were being saved: nothing was exported.
      if (!r) return;
      // Called off: said beside the options, which are as they were, with the website card focused to export again. An
      // earlier report goes: shown again, it would be announced as if it were this attempt's.
      // Stopped before it started by an endpoint the warning names now: focus goes to the warning.
      if (r.cancelled && r.endpointsWarned) {
        setResult(null);
        setNotesOpen(false);
        settle.current = 'endpoints';
        return;
      }
      if (r.cancelled) {
        setResult(null);
        setNotesOpen(false);
        setCancelled(r.message || EXPORT_CANCELLED);
        settle.current = kind;
        return;
      }
      // Asked once: the next editable export leaves them out again unless ticked again.
      if (kind === 'source' && r.ok) setConsent(null);
      // What the dialog lists to fix beside the export's own notes, said with its result in the dialog's words. It is
      // read once the export returns, from the project as it is then, so an edit made while the folder was being chosen
      // or the edits were saving (which the export carries) is never contradicted. Its search and AI findings are the
      // shared report of the project as it is then (#4300): when that is still being worked out, the result is said at
      // once and its lines are added once the report is ready, never "Nothing to fix" meanwhile.
      const now = getState();
      const fixesFor = (seo: SeoReportShown | null) => {
        const at = getState();
        return at.snapshot && at.snapshot.workspaceKey === opening
          ? listedFixes(seo?.state ?? at.snapshot.state, at.keptSamples, at.snapshot.diagnostics, neverPublished(at.snapshot), seo)
          : undefined;
      };
      const ready = seoReports.snapshot().current;
      const seoNow = ready && seoReports.live(ready) ? ready : null;
      const report = newReportId();
      const listing = r.ok && !!now.snapshot && !!r.message;
      if (r.message)
        setResult({
          ...r,
          report,
          exportKind: kind,
          exportFormat: format,
          fixesListed: listing && seoNow ? fixesFor(seoNow) : undefined,
          ...(listing && !seoNow ? { fixesPending: true as const } : {})
        });
      if (listing && !seoNow)
        void seoReports.settled().then((seo) =>
          setResult((was) => {
            // A project closed or another opened first: the receipt is left saying nothing of what to fix, never that
            // there is nothing.
            const fixesListed = seo ? fixesFor(seo) : undefined;
            return was?.report === report && fixesListed ? { ...was, fixesListed, fixesPending: undefined } : was;
          })
        );
      settle.current = r.message ? 'result' : (from ?? kind);
    } catch (e) {
      settle.current = 'result';
      setResult({ ok: false, message: UNEXPECTED_FAILURE, warnings: [], details: (e as Error).message, report: newReportId() });
    } finally {
      if (siteRun.current === job) siteRun.current = null;
      setStage(null);
      setStopping(false);
      setBusy(null);
    }
  };
  // Cancel export, or Escape (#1891): the website export stops where it is, unless it is already saving. Asked of the
  // main process once, by its ID; one whose edits are still being saved has not been asked for yet, and never will be.
  const cancel = () => {
    const job = siteRun.current;
    if (busy !== 'static' || !job || job.stopAsked || stage?.phase === 'save') return;
    job.stopAsked = true;
    setStopping(true);
    // Not asked for yet (its edits are being saved): it never will be.
    if (!job.asked) return;
    void api.project.stopExport(job.id).catch(() => {
      // Not heard: Cancel export can be used again, while this is still the export under way.
      if (siteRun.current !== job) return;
      job.stopAsked = false;
      setStopping(false);
    });
  };
  const said = busy === 'static' ? exportStageText(stage, format === 'zip', stopping) : null;
  // Once the host has it (its finalize stage, or a Cancel publish answered too late), it is being recorded.
  // A full site's check at the host (its smoke stage) says itself: the host has it then too.
  const previewing = useStore((s) => !!s.hostingRun?.busy && !!s.hostingRun.preview);
  // So does a rollback (#3880) while the host is asked to put the earlier deployment back.
  const publishSaid = hosting.busy
    ? hostingStageText(
        hosting.finalizing &&
          hosting.progress?.stage !== 'smoke' &&
          hosting.progress?.stage !== 'rollback' &&
          hosting.progress?.stage !== 'after-scripts'
          ? { stage: 'finalize' }
          : hosting.progress,
        hosting.host,
        hosting.stopping,
        previewing
      )
    : null;
  // What to check before publishing, folded to one line (it informs, it never stops a publish): open when asked, or
  // when a result's contact details lead back to it.
  const [checksOpen, setChecksOpen] = useState(() => !!focusAsked.current && IN_CHECKS.has(focusAsked.current));
  // Put away while a job runs (what it lists waits for it), and folded again after.
  useEffect(() => {
    if (locked) setChecksOpen(false);
  }, [locked]);
  const checksShown = checksOpen && !locked;
  // Once the website has gone out, what is listed is worth checking on it rather than before it.
  const publishedOnce = !!hosting.binding?.receipt || hosting.outcome?.kind === 'live';
  const backToOptions = (contacts = false) => {
    settle.current = contacts ? 'contacts' : 'setup';
    askSettle((n) => n + 1);
    // A result's contact details lead to their review, opened, each time.
    if (contacts) setChecksOpen(true);
    setNotesOpen(false);
    setResult(null);
    setCancelled('');
  };
  // Said above the tabs, unless the export it just stopped says it below, with the way back to the field where there is one.
  const refusalSaid =
    tab === 'files' && shown?.message === NOT_STARTED && !!refusal && shown.warnings.includes(refusal) && (leadsToRefused || !refusalShown);
  const refusalNoted = !!refusal && !refusalSaid;
  const blockedBy = [
    readOnly && 'export-blocked-read-only',
    aiBusy && !readOnly && 'export-blocked-ai',
    heldBack && 'export-blocked-conflict',
    refusalNoted && 'export-blocked-unsaved'
  ].filter(Boolean) as string[];
  const websiteBlockedBy = [
    ...blockedBy,
    ...(draftsStopWebsite ? ['export-draft-links-summary'] : []),
    ...(sectionsStopWebsite ? ['export-section-links-summary'] : []),
    ...(toolsSettingUp ? ['export-blocked-tools'] : [])
  ];
  // A change of the way it publishes being saved: what the website card builds is not settled yet (#2525).
  // Whatever stops the website stops it here as it stops Publish changes (lib/publish-readiness.ts): the same blockers,
  // but links to missing sections, which Publish changes opens the dialog at and the dialog says above the tabs (#6260).
  const websiteUnavailable =
    !!firstBlocker(
      publishStops({
        readOnly,
        aiBusy,
        heldBack,
        toolsSettingUp,
        ...contentFacts(readiness ? { ...readiness, protectedNotes: protectedPageNotes, sourceSyncs } : EMPTY_READINESS, keptValues)
      }),
      true
    ) || modeSaving;
  // Published content only leaves the drafts out too, so links to them stop it as they stop the website (#2140).
  const sourceUnavailable = blocked || (publishedOnly && draftLinks.length > 0);
  const sourceBlockedBy = [...blockedBy, ...(publishedOnly && draftLinks.length ? ['export-draft-links-summary'] : [])];
  const cardState = (kind: ExportKind) => (busy === kind ? ' is-running' : '');
  // Publish (#2497): to the site the project publishes to, the website built from the pages and entries counted here.
  // Focus goes to its outcome once it ends, or to the endpoint warning that stopped it before anything was asked.
  const publishRef = useRef<HTMLButtonElement>(null);
  const publishOutcomeRef = useRef<HTMLDivElement>(null);
  const publishSettle = useRef(false);
  // The Public URL Publish changes stopped at (#2641): its note once the site's address is read and differs; with none
  // set, Publish, which sets it to that address and says so, or asks for it.
  const publicUrlFocus = (root: HTMLElement): HTMLElement | null =>
    root.querySelector<HTMLElement>('[data-testid="publish-url-mismatch"]') ??
    (publicUrlUnset(state?.site.baseUrl) || publicAddress.live ? publishRef.current : null);
  // Publish changes' item, focused once it is shown: some are known only once a read lands (the target, the endpoints).
  useEffect(() => {
    const at = focusAsked.current;
    const root = rootRef.current;
    if (!at || !root) return;
    const found =
      at === 'outcome'
        ? (publishOutcomeRef.current ?? refusedRow(root))
        : at === 'target'
          ? (publishRef.current ??
            (hosting.connections && !hosting.binding && !hosting.problem
              ? root.querySelector<HTMLElement>('[data-testid="publish-hosts"]')
              : null))
          : at === 'public-url'
            ? publicUrlFocus(root)
            : root.querySelector<HTMLElement>(FOCUS_AT[at]);
    const item = found?.closest<HTMLElement>('.export-blocker, .export-review, li') ?? found;
    // Not shown yet (a tab put away, a list still folded): it waits until it is.
    if (!item || item.offsetParent === null) return;
    focusAsked.current = null;
    // An outcome that asks something consequential marks its safe answer, and opening on it from the toolbar lands
    // there as the settle effect does, never on the action being asked about.
    const control = item.matches('button')
      ? item
      : (item.querySelector<HTMLElement>('[data-autofocus]') ??
        item.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"]):not([hidden] *)') ??
        item);
    if (control === item && !item.matches('button, input, [tabindex]')) item.tabIndex = -1;
    control.focus();
    control.scrollIntoView({ block: 'nearest' });
  });
  // The way it publishes, changed here as Site settings › Deployment changes it: an edit like any other, undone and kept
  // in versions as one (#2525). Not while the project can't be edited, or its design is protected (Content mode).
  const modeOff = readOnly || aiBusy || contentOn;
  // `picked`: brought into line with the way SiteOrigin Studio picked (#2798), rather than chosen by a developer: a
  // static site goes back to being picked each time (no deployTarget), and the change is said in the tab.
  // Whether the edit was asked for: false when a check on the way (a later scan, the project moved on) stopped it first.
  const changeMode = async (next: HostingPublishMode, picked = false): Promise<boolean> => {
    const snap = getState().snapshot;
    if (locked || modeOff || modeSaving || !snap || snap.workspaceKey !== workspaceKey || publishModeOf(snap) === next) return false;
    // Static site stays unavailable while an endpoint of the site's own needs a server: asked afresh before it is
    // chosen, so a scan still on its way (or one that failed) never lets it through.
    if (next === 'static' && staticRoutes.length) return false;
    // The dialog it was chosen in: one closed (or closed and opened again) while its scan ran changes nothing.
    const dialog = getState().modal;
    setModeSaving(true);
    try {
      if (next === 'static') {
        const now = withBuiltinForms(await scanServerCode({ strict: true }), builtinFormsNow());
        if (now === null || needsServerRoutes(now)) return false;
        // Picked: the site's server code as it is now, a server hook come back meanwhile among it, still picks it.
        const state = getState();
        if (picked && settledDeployTarget(state.snapshot?.state.site ?? {}, now, !!state.settings?.developerMode) !== 'static')
          return false;
      }
      const at = getState().snapshot;
      if (getState().modal !== dialog || !at || at.workspaceKey !== snap.workspaceKey || publishModeOf(at) === next) return false;
      // Applied only to the project as the author saw it when choosing: an undo, or another window's change, since refuses it.
      const from = publishModeOf(at);
      // A developer's own choice since is no change of the pick's: the notice of one goes.
      if (!picked) setFlipped(null);
      const done = await applyOps(
        [{ type: 'site.update', deployTarget: next === 'full' ? 'node' : picked ? null : 'static' }],
        next === 'full' ? 'Publish with a server' : 'Publish as a static site',
        undefined,
        snap.revision
      );
      if (picked && done && from) setFlipped({ opening: snap.workspaceKey, from, to: next });
      return true;
    } finally {
      setModeSaving(false);
    }
  };
  // The pick changed since the site was last set (an endpoint or a server hook added, or the last one taken away):
  // Deployment follows it once, as an edit like any other, and the tab says so and where Publish goes now. Once for
  // each pick in an opening of the dialog, so an undo of it is not fought; while it can't be changed (Content mode, an
  // undo), Publish waits, saying why.
  const [flipped, setFlipped] = useState<{ opening: string; from: HostingPublishMode; to: HostingPublishMode } | null>(null);
  // How many times each pick has been followed in this opening: twice at most, so a check that keeps failing (a scan
  // the main process can't answer) is never asked again and again.
  const followed = useRef(new Map<string, number>());
  const pickKey =
    wantedMode && serverCode
      ? `${workspaceKey}\n${wantedMode}\n${staticRoutes.join('\n')}\n${serverCode.hook ?? ''}\n${serverCode.forms ? 'forms' : ''}`
      : '';
  useEffect(() => {
    // Not while a host's controls are at work (a site being made and chosen for the way it goes out now).
    const tries = followed.current.get(pickKey) ?? 0;
    if (tab !== 'publish' || !wantedMode || wantedMode === mode || locked || modeOff || modeSaving || hosting.held || tries >= 2) return;
    const key = pickKey;
    // Asked for: never again for this pick, so an undo of it is not fought. Stopped before it was (a later scan, the
    // project moved on): followed once more when the dialog settles.
    followed.current.set(key, tries + 1);
    void changeMode(wantedMode, true).then((asked) => void (asked && followed.current.set(key, 2)));
  });
  const pickPending = !!wantedMode && wantedMode !== mode;
  // A password the delivery chosen here would check, with none set, or a host that can't check one (main/controller/export.ts):
  // the whole site's (#2618), or that of its protected pages (#5515), which a full site on a host goes out without.
  const gatedFiles = node || (pagesGateOffer && forPages);
  const sitePasswordStops =
    tab === 'files'
      ? gatedFiles && !!passwordDeliveryStop(state?.site, node ? 'node' : 'static')
      : !!boundHost && !isPasswordHost(boundHost) && !!passwordDeliveryStop(state?.site, 'host', boundHost);
  const pagePasswordMissing =
    !!state && !sitePassword(state.site) && (tab === 'files' ? gatedFiles : !node && boundHost === 'cloudflare') && protectsAnyRoute(state);
  // Anything that stops the website, or the export chosen here, keeps the checks' summary from giving the all-clear
  // (#6842): what the notes above the tabs say, a save that failed, a password it waits for, or Deployment yet to follow its pick.
  const stopped =
    !!refusal ||
    saveFailed ||
    websiteUnavailable ||
    (tab === 'files' && draftsShown) ||
    sectionsStopWebsite ||
    serverEndpoints.length > 0 ||
    sitePasswordStops ||
    pagePasswordMissing ||
    (tab === 'publish' && pickPending);
  const checks = publishChecksText({
    forms: new Set(visitorForms.map(formKeyOf)).size,
    formKinds: formKindsOf(visitorForms),
    sampleContacts: samplesToReview,
    search: !!searchNote,
    shop: shopNotes.length > 0,
    localUrls: localUrlNotes.length,
    apiActions: apiActionNotes.length,
    paymentLinks: paymentLinkNotes.length,
    protectedPages: protectedPageNotes.length,
    notices: noticeNotes.length,
    sourceSyncs: sourceSyncs.length,
    publicUrl: tab === 'files' && !!publicUrlBefore,
    tasks: openTasks,
    openNotes: openNoteCount,
    problems: health?.problems ?? 0,
    warnings: health?.warnings ?? 0,
    seo: health?.seo ?? 0,
    other: health?.other ?? 0,
    samples: health?.samples ?? 0,
    seoUnchecked: !!health?.seoUnchecked,
    blocked: stopped
  });
  // Password protected, published to Vercel or Netlify (#2620): the author confirms the host's own protection is on, for
  // this project's opening, target and way of publishing. Kept through an attempt that put nothing live; asked again
  // once one did, or once any of those changed.
  const passwordHost = passwordProtected(state?.site) && isPasswordHost(hosting.binding?.provider) ? hosting.binding.provider : null;
  const confirmKey = passwordHost ? `${workspaceKey}\n${hosting.binding!.id}\n${mode}` : null;
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null);
  useEffect(() => setConfirmedFor(null), [confirmKey]);
  const wentLive =
    hosting.outcome?.kind === 'live' || (hosting.outcome?.kind === 'checked' && hosting.outcome.status === 'recorded')
      ? hosting.outcome.report
      : null;
  useEffect(() => {
    if (wentLive) setConfirmedFor(null);
  }, [wentLive]);
  const hostPassword = passwordHost
    ? {
        provider: passwordHost,
        confirmed: confirmedFor === confirmKey,
        onConfirm: (on: boolean) => setConfirmedFor(on ? confirmKey : null)
      }
    : null;
  // A full site published to such a host has no check of its own there: the line doesn't promise one.
  // Nor do a static website's files exported for any host but Cloudflare Pages (#3101).
  const statusLine =
    passwordHost && tab === 'publish' && mode === 'full'
      ? `Password protected is on: published to ${HOSTING_PROVIDER_LABELS[passwordHost]}, only ${HOSTING_PROVIDER_LABELS[passwordHost]}’s own protection checks a password.`
      : pagesGated && tab === 'files' && !forPages
        ? 'Password protected is on, but the website’s files check no password unless they are exported for Cloudflare Pages: anywhere else, only the host’s own protection checks one.'
        : holdingStatus(state?.site);
  /**
   * Publish: over the deployment the author confirmed replacing (`replaceLive`, #2656), with `force` Publish anyway,
   * sent even when the host already serves the website as it builds (#2651), or with `replaceSite` over the website
   * already in a web server folder, backed up first (#2659). `resume`: from the Public URL asked for (#2641), for the
   * target it was asked about and no other, the way Publish was pressed then.
   */
  // A domain removal is in flight: pause Publish until it finishes and the live address refresh starts.
  const [domainRemoving, setDomainRemoving] = useState(false);
  const domainRemovingRef = useRef(false);
  const setRemovingDomain = useCallback((removing: boolean) => {
    domainRemovingRef.current = removing;
    setDomainRemoving(removing);
  }, []);
  const publishNow = (
    { replaceLive, force, replaceSite, intent }: PublishPress = {},
    resume?: PublishResume,
    confirmed?: { key: string; url: string }
  ) => {
    if (resume && resume.key !== publicAddress.key) return;
    // A domain made the Public URL from Your own domain (#2645): for the target it was confirmed for, and no other.
    if (confirmed && confirmed.key !== publicAddress.key) return;
    if (
      locked ||
      websiteUnavailable ||
      domainRemovingRef.current ||
      modeSaving ||
      hosting.checking ||
      !hosting.binding ||
      !hosting.publishable
    )
      return;
    if ((mode === 'static' && staticRoutes.length) || pickPending) return;
    if (hostPassword && !hostPassword.confirmed) {
      // Unticked while the Public URL was asked about: to the box, so nothing seems to have been published.
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-host-password"] input')?.focus();
      return;
    }
    publishSettle.current = true;
    const asked = mode;
    const bindingId = hosting.binding.id;
    // How Publish was pressed: a publish resumed from the Public URL it asked for goes the way that one was pressed, a
    // preview or a preview published live (#3882) included, whatever was pressed since.
    const how: PublishPress = resume
      ? (resume.press ?? {})
      : {
          ...(replaceLive ? { replaceLive } : {}),
          ...(force ? { force: true } : {}),
          ...(replaceSite ? { replaceSite } : {}),
          ...(intent ? { intent } : {})
        };
    // What the author has seen of the Public URL as they ask (#2641).
    const urlAsked = publicAddress.asked(resume?.without ?? null, how);
    // The author has just confirmed that address as the Public URL: it is what they saw, whatever the host names first.
    if (confirmed) urlAsked.seen = confirmed.url;
    void hosting.publish({
      ...(hostPassword ? { hostProtected: true } : {}),
      // The deployment live at the site that the author confirmed replacing (#2656), Publish anyway (#2651), or the
      // website already in the web server folder that the author confirmed replacing, backed up first (#2659).
      ...how,
      published: () => (plan ? publicationIds(plan) : undefined),
      // Checked again once the edits are saved, as an export does (#2141): a static site goes nowhere while any endpoint
      // of the site's own needs a server, Static site being unavailable then. A full site's server answers them. A full
      // site's variables are read again too: one the host lacks asks first (#2526). Then the Public URL the website is
      // built with (#2641): set to the target's address when it has none.
      ready: async (stopped) => {
        // The site's server code again (#2798): one added or taken away since the tab last looked changes the way it
        // publishes, so nothing goes to the target shown until the tab has followed it and said where Publish goes now.
        const code = withBuiltinForms(await scanServerCode(), builtinFormsNow());
        const now = getState();
        const settled = code && settledDeployTarget(now.snapshot?.state.site ?? {}, code, !!now.settings?.developerMode);
        // The scan is kept as found, so the tab follows it at once.
        if (settled && (settled === 'node' ? 'full' : 'static') !== asked) return null;
        // The variables the website reads where it goes: a full site's on its host, a static website's public ones on
        // this computer, which it has built in (#3041). One missing asks first.
        if (!(await env.confirmMissing(bindingId))) return null;
        const publicUrl = await publicAddress.prepare(urlAsked, stopped);
        return publicUrl === null ? null : { publicUrl };
      }
    });
  };
  useEffect(() => {
    if (hosting.busy || !publishSettle.current) return;
    publishSettle.current = false;
    // The site's server code again: a publish the main process refused for a server hook that came meanwhile (#2798)
    // is followed at once, and the tab says where Publish goes now.
    void scanServerCode();
    // Refused before it started for an endpoint that needs a server: to the tab's own note saying Static site is
    // unavailable. Stopped to ask for the website's address, or to say its Public URL is another: to what does. Refused
    // the token: to the host's account row, which says so in place of a result (#3073). A result: its first control
    // (Open live site, View details…), whose words its own regions announce; a status message is never focused. A
    // result that asks something consequential (replace the live site, trust a server's new identity) marks its safe
    // answer instead, as Delete and Discard do, so Enter never does the thing being asked about.
    (
      publishOutcomeRef.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      publishOutcomeRef.current?.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"]), a[href]') ??
      publishOutcomeRef.current ??
      refusedRow(rootRef.current) ??
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-ask-url"] :is(input, button)') ??
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-change-address"] button:not(:disabled)') ??
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-url-mismatch"] button:not(:disabled)') ??
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-static-blocked"]') ??
      rootRef.current?.querySelector<HTMLElement>('[data-testid="publish-mode-picked"]') ??
      publishRef.current
    )?.focus();
  }, [hosting.busy]);
  // What asks to publish once a save has landed publishes as the dialog stands then, not as it did when it was asked.
  const publishLatest = useRef(publishNow);
  publishLatest.current = publishNow;
  // The target's address as the dialog has it now, for an answer that lands after it changed.
  const addressNow = useRef(publicAddress);
  addressNow.current = publicAddress;
  // What stops a publish as Publish would see it: the offer to publish with a domain waits for it too.
  const domainPublishBlocked =
    websiteUnavailable ||
    modeSaving ||
    pickPending ||
    !hosting.binding ||
    !hosting.publishable ||
    (mode === 'static' && staticRoutes.length > 0)
      ? 'Clear what stops the website from publishing first, then use this as the Public URL.'
      : '';
  // And once the question is answered: a publish or a host's controls begun meanwhile stop it too.
  const blockedNow = useRef(false);
  blockedNow.current = !!domainPublishBlocked || locked || hosting.held || domainRemoving;
  /**
   * A domain live at the host made the Public URL (#2645), asked first: then set as an edit like any other, and the
   * website published again, to the target it was asked about and no other.
   */
  const domainAsPublicUrl = async (url: string) => {
    const at = publicAddress.key;
    if (!at || domainPublishBlocked) return;
    // The design it was asked on (#5406): another put on the canvas meanwhile publishes nothing.
    const seen = getState().snapshot?.designPuts;
    const answer = await confirmDialog({
      title: 'Make this the Public URL and publish?',
      body: 'Canonical links, social previews, the sitemap and RSS use the Public URL. The website is published again so they use the new address.',
      subject: url,
      subjectKind: 'web',
      details: [
        { kind: 'undo', text: 'Undo takes the Public URL back.' },
        { kind: 'keep', text: 'The live site stays as it is until the publish finishes.' }
      ],
      confirmLabel: 'Use it and publish',
      cancelLabel: 'Not now',
      key: 'publish-domain-public-url'
    });
    // As the dialog stands once answered: another target shown meanwhile, or publishing stopped, asks nothing more.
    const now = addressNow.current;
    if (answer !== true || now.key !== at || blockedNow.current) return;
    if (!(await now.save(url)) || addressNow.current.key !== at) return;
    // The address on hand was read before the domain went live: asked again, so whatever becomes of the publish, the
    // choice just made is compared with where the host serves the website now (#6871).
    addressNow.current.refresh();
    if (getState().snapshot?.designPuts !== seen) return void toast(DESIGN_CHANGED, 'info');
    publishLatest.current({}, undefined, { key: at, url });
  };
  /**
   * Check now under Your own domain: the address is asked for again too, unless it is the Public URL already (#6871).
   * One offered in its place may have moved on, and one that couldn't be read may be read now.
   */
  const recheckAddress = () => {
    const { live, refresh } = addressNow.current;
    const saved = getState().snapshot?.state.site.baseUrl;
    if (live ? publicUrlStanding(saved, live) === 'other' : !publicUrlUnset(saved)) refresh();
  };
  const formatWords = format === 'zip' ? 'in one ZIP file' : 'as a folder';
  /** What the end of a card says it will do: start, work, or nothing until its blocker is cleared. Its name says the rest. */
  const cardEnd = (kind: ExportKind, unavailable: boolean) => (
    <span id={`${cardId}-${kind}-end`} className={`export-card-end${!busy && !sideBusy && !unavailable ? ' is-ready' : ''}`}>
      {busy === kind ? (
        kind === 'static' ? (
          'Building…'
        ) : (
          'Copying…'
        )
      ) : busy || sideBusy ? null : unavailable ? (
        'Unavailable'
      ) : (
        <>
          {format === 'zip' ? 'Export ZIP' : 'Export folder'} <ChevronRight size={14} />
        </>
      )}
    </span>
  );

  // What clears a link to a draft: the writer for one in an entry's text (entryTextDestination), else its element in the
  // inspector. Offered on the banner's row, and above the cards when it is the only link.
  const draftLinkFix = (l: DraftLink) => {
    const said = describeDraftLink(state!, l);
    const entry = l.owner.kind === 'entry' ? entryTextDestination(state!, l.owner.id) : null;
    if (entry)
      return { said, text: destinationLabel(entry), name: `${destinationLabel(entry)}: ${said}`, go: () => openEditorDestination(entry) };
    return l.owner.kind === 'entry' ? null : { said, text: 'Open', name: `Open ${said} in the inspector`, go: () => openDraftLink(l) };
  };
  // The banner's rows, brought into view from above the cards: its list unfolded, and focus on the first row's button.
  const showDraftLinks = () => {
    flushSync(() => setLinksOpen(true));
    const note = rootRef.current?.querySelector<HTMLElement>('[data-testid="export-draft-links"]');
    note?.scrollIntoView({ block: 'start' });
    note?.querySelector<HTMLElement>('li button:not(:disabled)')?.focus();
  };

  // The links to missing sections, brought into view from above the cards, focus on the first one's button.
  const showSectionLinks = () => {
    const note = rootRef.current?.querySelector<HTMLElement>('[data-testid="export-section-links"]');
    note?.scrollIntoView({ block: 'start' });
    note?.querySelector<HTMLElement>('li button:not(:disabled)')?.focus();
  };

  // Why a card can't start, said directly above the cards (#2752): the banners that say so sit higher in the body, which
  // can have scrolled them out of sight while the cards are in view. One line for each cause, the one that has to be
  // cleared first alone, naming what it stops.
  const whyUnavailable = (): { key: string; text: string; danger?: boolean; fix?: { text: string; name?: string; go: () => void } }[] => {
    if (busy) return [];
    if (readOnly) return [{ key: 'read-only', text: 'The project is open read-only, so neither export can start.' }];
    if (aiBusy)
      return [
        {
          key: 'ai',
          text: awaiting
            ? 'Exporting waits until you answer the AI in the AI panel and it finishes.'
            : 'Exporting waits until the AI finishes its changes.'
        }
      ];
    if (heldBack) {
      return [
        {
          key: 'conflict',
          danger: true,
          text: 'A problem with the project’s files stops both exports.',
          fix: { text: 'Open project health', go: () => setState({ modal: { kind: 'health' } }) }
        }
      ];
    }
    const lines: ReturnType<typeof whyUnavailable> = [];
    if (state && draftsShown) {
      const source = publishedOnly;
      const what = draftsStopWebsite
        ? source
          ? 'both exports'
          : 'the website export'
        : 'the editable project with published content only';
      const only = draftLinks.length === 1 ? draftLinkFix(draftLinks[0]) : null;
      lines.push({
        key: 'draft-links',
        danger: true,
        text: draftLinks.length === 1 ? `A link to ${linkedTo} stops ${what}.` : `${draftLinks.length} links to ${linkedTo} stop ${what}.`,
        fix: only
          ? { text: only.text, name: `${only.text} to fix: ${only.said}`, go: only.go }
          : { text: 'Show links', name: `Show links to ${linksTo}`, go: showDraftLinks }
      });
    }
    if (state && sectionsStopWebsite) {
      const only = sectionLinks.length === 1 ? sectionLinks[0].fix : undefined;
      lines.push({
        key: 'section-links',
        danger: true,
        text:
          sectionLinks.length === 1
            ? 'A link to a missing section will stop the website export.'
            : `${sectionLinks.length} links to missing sections will stop the website export.`,
        fix: only
          ? { text: only.text, name: `${only.text} to fix: ${sectionLinks[0].message}`, go: only.go }
          : { text: 'Show links', name: 'Show links to missing sections', go: showSectionLinks }
      });
    }
    // The website's own waits, which a link that stops it outlasts.
    if (!draftsStopWebsite && toolsSettingUp)
      lines.push({ key: 'tools', text: 'The website export waits for the website tools to be set up.' });
    else if (!draftsStopWebsite && modeSaving)
      lines.push({ key: 'saving', text: 'The website export waits while the way it publishes is saved.' });
    return lines;
  };

  /**
   * An export's notes (#6865): what to know before the files go to anyone first, each with its warning mark and never
   * folded; the rest after them, folded behind a count once there are more than a couple. `key` keeps each export's
   * fold its own. `said` holds the notes already said in full above, which are said again without their remedy.
   */
  const exportNotes = (
    notes: readonly ExportNote[],
    key: string,
    {
      headed = true,
      part,
      said,
      folded,
      inView,
      lead,
      record
    }: {
      headed?: boolean;
      part?: 'visitors' | 'rest';
      said?: ReadonlySet<string>;
      folded?: boolean;
      /** Which of the rest stay in view, the others folded under them: else all in view, or folded past MANY_NOTES. */
      inView?: (note: ExportNote) => boolean;
      lead?: ReactNode;
      /** Notes kept with an export in Recent exports: what is wrong, the way to it leading to what to do. */
      record?: boolean;
    } = {}
  ) => {
    const visitors = part === 'rest' ? NO_NOTES : notes.filter(beforeSharing);
    const rest = part === 'visitors' ? NO_NOTES : notes.filter((n) => !beforeSharing(n));
    const fold = folded || (!inView && rest.length > MANY_NOTES);
    const seen = fold ? NO_NOTES : inView ? rest.filter(inView) : rest;
    const tucked = fold ? rest : inView ? rest.filter((n) => !inView(n)) : NO_NOTES;
    const open = notesOpen.has(key);
    const id = `${notesId}-${key}`;
    const more = visitors.length > 0 || seen.length > 0 || (part === 'rest' && notes.some(beforeSharing));
    const line = (note: ExportNote, n: number, warn: boolean) => (
      <ExportNoteLine
        key={n}
        note={note}
        project={state}
        forms={receiptForms}
        trees={liveTrees}
        disabled={locked}
        warn={warn}
        brief={warn && (record || !!said?.has(note.message))}
        repeat={warn && !!said?.has(note.message)}
      />
    );
    return (
      <>
        {(visitors.length > 0 || !!lead) && (
          <div className="export-row-notes is-visitors">
            {lead}
            {visitors.map((note, n) => line(note, n, true))}
          </div>
        )}
        {seen.length > 0 && headed && (
          <h4 className="export-row-notes-title">
            {seen.length === 1
              ? visitors.length
                ? 'Another note about this export'
                : 'A note about this export'
              : visitors.length
                ? 'More notes about this export'
                : 'Notes about this export'}
          </h4>
        )}
        {/* Not a list: the history's list items are its exports, one each. */}
        {seen.length > 0 && <div className="export-row-notes">{seen.map((note, n) => line(note, n, false))}</div>}
        {tucked.length > 0 && (
          <>
            <button type="button" className="disclosure-trigger" aria-expanded={open} aria-controls={id} onClick={() => toggleNotes(key)}>
              <DisclosureMark />
              {tucked.length === 1
                ? more
                  ? '1 more note about this export'
                  : '1 note about this export'
                : more
                  ? `${tucked.length} more notes about this export`
                  : `${tucked.length} notes about this export`}
            </button>
            <div className="export-row-notes" id={id} hidden={!open}>
              {tucked.map((note, n) => line(note, n, false))}
            </div>
          </>
        )}
      </>
    );
  };
  // What is still to check besides the export's own notes, in Project health's words and weights: the sample contact
  // details keep their warning glyph and come first, as what keeps visitors from reaching the author.
  const shownFixes = {
    contacts: (succeeded && shown!.fixesListed?.filter((line) => line.kind === 'contacts')) || [],
    checks: (succeeded && shown!.fixesListed?.filter((line) => line.kind !== 'contacts')) || []
  };
  // Project health's counts, under its name once: each count with the way to it, in a column of their own.
  const healthChecks = (lines: readonly FixLine[]) => (
    <div className="export-health-checks">
      {lines.map((line, i) =>
        line.count ? (
          <Fragment key={`check-${i}`}>
            <span className="export-health-count" id={`${hostingId}-check-${i}`}>
              {line.count}
            </span>
            <span className="export-health-link">{fixGo(line, `${hostingId}-check-${i}`)}</span>
          </Fragment>
        ) : (
          <span className="export-health-line" key={`check-${i}`}>
            {line.text} {fixGo(line)}
          </span>
        )
      )}
    </div>
  );
  const fixGo = (line: FixLine, describedBy?: string) => (
    <button
      type="button"
      className="link-btn export-health-go"
      aria-describedby={describedBy}
      onClick={() =>
        line.kind === 'contacts'
          ? backToOptions(true)
          : setState({
              modal:
                line.kind === 'samples'
                  ? { kind: 'health', section: 'samples' }
                  : line.kind === 'seo'
                    ? { kind: 'health', section: 'seo' }
                    : { kind: 'health' }
            })
      }
    >
      {line.kind === 'contacts'
        ? 'Review contact details'
        : line.kind === 'samples'
          ? 'Review sample content'
          : line.kind === 'seo'
            ? 'Review search and sharing'
            : 'Review in Project health'}
      <ChevronRight size={13} aria-hidden />
    </button>
  );
  const fixLine = (line: FixLine, i: number) => (
    <span className={`export-note-line${line.kind === 'contacts' ? ' warn' : ''}`} key={`listed-${i}`}>
      {line.kind === 'contacts' && (
        <>
          <TriangleAlert aria-hidden />
          <strong>{line.lead}</strong>{' '}
        </>
      )}
      {line.text} {fixGo(line)}
    </span>
  );
  const listed = receipt ? recent.slice(1) : recent;
  // Said of the website as it is now, never of what happened while an export was built: Undo can clear it (#6865). Each
  // export is judged by the website it holds (outdatedExports), whatever was exported after it.
  const outdated = new Set(outdatedExports);
  const isStale = (e: RecentExport) => outdated.has(`${e.path}\n${e.exportedAt}`);
  const staleRow = listed.findIndex(
    (e) => e.kind === 'site' && !!unexported && e.path === unexported.path && e.exportedAt === unexported.exportedAt
  );
  // The website export Website changes not exported yet speaks of, found among the rows: shown, with focus on its folder.
  const findStale = () => {
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-export-row="${staleRow}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    row?.querySelector<HTMLElement>('button')?.focus();
  };
  // Once the dialog is opened again, the newest export of each kind keeps its notes with it, as it did just after it
  // finished: the same notes, on the same export (#6865). Older ones were made before them.
  const notesShownAt = new Set(
    succeeded ? [] : (['site', 'source'] as const).map((kind) => listed.findIndex((e) => e.kind === kind)).filter((i) => i >= 0)
  );
  // What to know before sharing stays with every export it is true of, whatever came after it (#6865): what went out
  // never changes. Said in full the first time, newest first, and without its remedy on the exports after that.
  const saidInFull = new Set<string>(succeeded ? shownNotes.filter(beforeSharing).map((n) => n.message) : []);
  if (succeeded && shownFixes.contacts.length) saidInFull.add(SAMPLE_CONTACTS);
  const rowNotes = listed.map((e, i) => {
    const own = e.notes ?? NO_NOTES;
    const sharing = own.filter(beforeSharing);
    const before: ReadonlySet<string> = new Set(saidInFull);
    for (const n of sharing) saidInFull.add(n.message);
    if (e.sampleContacts?.length) saidInFull.add(SAMPLE_CONTACTS);
    return {
      notes: own,
      said: before,
      warned: sharing.length > 0 || !!e.sampleContacts?.length,
      // The rest of what it said, folded but for what leads to a fix on the newest export of each kind, so a fix made
      // since says the files need exporting again.
      folded: !notesShownAt.has(i)
    };
  });
  // The starter's sample contact details an export holds, whatever was replaced since (#6865): still to review, kept on
  // purpose since, or replaced, which only another export puts right.
  const samplesNow = state && !isRuleOff(state.manifest, 'SAMPLE_CONTACT') ? sampleGroups(state) : null;
  const sampleContactsLine = (values: readonly string[], said: ReadonlySet<string>) => {
    if (!samplesNow) return null;
    const present = new Set(samplesNow.map((g) => g.value));
    if (values.some((v) => present.has(v) && !keptValues.includes(v)))
      return (
        <p className={`export-note-line warn${said.has(SAMPLE_CONTACTS) ? ' is-repeat' : ''}`}>
          <TriangleAlert aria-hidden />
          It has the starter’s sample contact details.{' '}
          <button type="button" className="link-btn export-note-go" disabled={locked} onClick={() => backToOptions(true)}>
            Review contact details
            <ChevronRight size={13} aria-hidden />
          </button>
        </p>
      );
    return values.some((v) => !present.has(v)) ? (
      <p className="export-note-line">
        It has the starter’s sample contact details.{' '}
        <span className="export-note-since">
          <CircleCheck aria-hidden /> Replaced since this export. Export again to update the files.
        </span>
      </p>
    ) : (
      <p className="export-note-line">It has the starter’s sample contact details, which you have chosen to keep.</p>
    );
  };
  const history = listed.length > 0 && (
    <section className="export-history" aria-labelledby="export-history-title">
      <div className="export-history-title">
        <h3 id="export-history-title">Recent exports</h3>
      </div>
      <ul>
        {listed.map((e, i) => {
          const rowId = `export-history-${i}`;
          const { notes, said: saidAbove, warned, folded } = rowNotes[i];
          return (
            <li key={`${e.path}\n${e.exportedAt}`} data-export-row={i}>
              <ExportFile
                id={rowId}
                kind={e.kind}
                format={e.format}
                path={e.path}
                exportedAt={e.exportedAt}
                revision={e.revision}
                publishedOnly={e.publishedOnly}
                privateNotes={e.privateNotes}
                server={e.server}
                holding={e.holding}
                stale={isStale(e)}
              >
                {/* At the row's end, beside its name: the list reads down its names, not down its buttons. */}
                <div className="export-history-actions">
                  <button
                    className="btn btn-sm"
                    aria-describedby={exportFileDescription(rowId)}
                    onClick={() => void api.projects.reveal(e.path)}
                  >
                    Show in folder
                  </button>
                  {e.previewUrl && (
                    <Tooltip state={e.previewUrl}>
                      <button
                        data-external-link
                        className="btn btn-sm"
                        aria-describedby={`${rowId}-title ${rowId}-kind ${rowId}-preview`}
                        onClick={() => void api.app.openExternal(e.previewUrl!)}
                      >
                        Preview in browser
                      </button>
                    </Tooltip>
                  )}
                </div>
                {e.previewUrl && (
                  <span className="export-history-hint" id={`${rowId}-preview`}>
                    This preview is only on this computer, and runs until you close this project.
                    {e.netlifyForms && ' It can’t send Netlify forms: to test delivery, send them from the site published on Netlify.'}
                  </span>
                )}
                {/* An earlier export's browser check, still to finish: the shown result already lists its own. */}
                {e.browserCheck && e.browserCheck.id !== shownCheck?.id && (
                  <div className="export-row-notes-wrap">
                    <h4 className={`export-row-notes-title${browserCheckOpen(e.browserCheck) ? ' warn' : ''}`}>
                      {browserCheckOpen(e.browserCheck) && <TriangleAlert aria-hidden />}
                      {browserCheckHeadline(e.browserCheck)}
                    </h4>
                    <BrowserCheckPages
                      key={e.browserCheck.id}
                      check={e.browserCheck}
                      record={e}
                      disabled={locked}
                      sitePages={state?.pages}
                    />
                  </div>
                )}
                {(notes.length > 0 || !!e.sampleContacts?.length) && (
                  <div className="export-row-notes-wrap">
                    {exportNotes(notes, rowId, {
                      headed: !warned,
                      said: saidAbove,
                      folded,
                      inView: (n) => !!n.destination,
                      record: true,
                      lead: e.sampleContacts?.length ? sampleContactsLine(e.sampleContacts, saidAbove) : undefined
                    })}
                  </div>
                )}
              </ExportFile>
            </li>
          );
        })}
      </ul>
    </section>
  );

  // The two exports and the format they save as. They sit in the dialog's footer, so they stay in view and in reach
  // however much the body lists above them. With a fix to make first, the website card's export is no longer the primary
  // action.
  const choice = (
    <div className={`export-choice${fix ? ' has-fix' : ''}`} role="group" aria-labelledby="export-choice-title" ref={choiceRef}>
      <div className="export-choice-head">
        <h3 id="export-choice-title">What to export</h3>
        <div className="export-format">
          <span id="export-format-label">Save as</span>
          {/* A fieldset locks both format buttons during a build, and while a conflict stops both exports. */}
          <fieldset className="export-format-control" role="presentation" disabled={locked || heldBack}>
            <Segmented
              radio
              labelledBy="export-format-label"
              describedBy="export-format-hint"
              value={format}
              onChange={(v) => !locked && setFormat(v)}
              options={[
                { value: 'folder', label: 'Folder' },
                { value: 'zip', label: 'ZIP file' }
              ]}
            />
          </fieldset>
        </div>
        <span className="export-format-hint" id="export-format-hint">
          {format === 'zip'
            ? 'Each export is saved as one .zip file, easy to send or attach.'
            : 'Each export is saved as a folder of files, ready to upload or open.'}
        </span>
      </div>
      {whyUnavailable().map((why) => (
        <div
          key={why.key}
          className={`scope-note export-why ${why.danger ? 'danger' : 'info'}`}
          data-testid="export-why"
          data-why={why.key}
        >
          {why.danger ? <CircleAlert aria-hidden /> : <Info aria-hidden />}
          <span id={`${whyId}-${why.key}`}>{why.text}</span>
          {why.fix && (
            <button
              type="button"
              className="btn btn-sm"
              aria-disabled={locked || undefined}
              aria-label={why.fix.name}
              aria-describedby={`${whyId}-${why.key}`}
              onClick={() => !locked && why.fix!.go()}
            >
              {why.fix.text}
            </button>
          )}
        </div>
      ))}
      {/* The website's column: its card, every page it counts by name, and its own switch, kept together in one column
          however the cards are laid out, in reading and Tab order. */}
      <div className="export-site-group">
        <button
          ref={(el) => void (buttons.current.static = el)}
          className={`action-card export-card${cardState('static')}`}
          aria-disabled={!!busy || sideBusy || websiteUnavailable || undefined}
          aria-labelledby={`${cardId}-static-title ${cardId}-static-end`}
          aria-describedby={[
            ...websiteBlockedBy,
            ...(serverEndpoints.length && !succeeded ? ['export-server-endpoints-summary'] : []),
            `${cardId}-static-body`
          ].join(' ')}
          onClick={() => void run('static')}
        >
          <span className="ico">
            <Globe size={18} />
          </span>
          <span className="grow">
            <span className="export-card-title">
              <strong id={`${cardId}-static-title`}>{node ? 'Node.js server, ready to run' : 'Website files, ready to upload'}</strong>
              {cardEnd('static', websiteUnavailable)}
            </span>
            <span className="export-card-body" id={`${cardId}-static-body`}>
              {held ? (
                <span className="export-card-line" data-testid="export-pages">
                  The holding page alone, at every address, while {SITE_VISIBILITY_LABELS[held]} is on.
                </span>
              ) : pagesText ? (
                <>
                  <span className="export-card-line" data-testid="export-pages">
                    {pagesText.published.lead}
                    {pagesText.published.rest}
                  </span>
                  {pagesText.drafts && (
                    <span className="export-card-line export-card-drafts" data-testid="export-drafts">
                      {pagesText.drafts.lead}
                      {pagesText.drafts.rest}
                    </span>
                  )}
                </>
              ) : (
                <span className="export-card-line">
                  {node
                    ? `Every published page and your API endpoints, as a server for any Node.js host, ${formatWords}.`
                    : `Every published page as a finished website for any web host, ${formatWords}.`}
                </span>
              )}
              <span className="export-card-line export-card-photos" data-testid="export-photo-privacy">
                <MapPinOff aria-hidden />{' '}
                <span>
                  Removes where photos, videos and recordings were made, and the camera and device details. Credits, copyright, orientation
                  and color stay.
                </span>
              </span>
            </span>
          </span>
        </button>
        {plan && pagesText?.long && !held && <PageLists published={plan.published} drafts={plan.drafts} />}
        {/* Password protected (#3101): the website's files leave the password to the host unless they carry the check
          Cloudflare Pages runs, which holds the password's hash, so they go only there. Built-in forms (#5509) send only
          where their handler runs: Cloudflare Pages runs it from the files. */}
        {pagesGateOffer && (
          <div className="export-pages-gate" data-testid="export-pages-gate">
            <SwitchRow
              checked={forPages}
              onChange={setForPages}
              {...pagesSwitchWords(pagesGated, pagesForms, pagesRoutes)}
              disabled={!!busy || sideBusy || blocked}
            />
          </div>
        )}
      </div>
      <div className="export-source-group">
        <button
          ref={(el) => void (buttons.current.source = el)}
          className={`action-card export-card secondary${cardState('source')}`}
          aria-disabled={!!busy || sideBusy || sourceUnavailable || undefined}
          aria-labelledby={`${cardId}-source-title ${cardId}-source-end`}
          aria-describedby={[...sourceBlockedBy, `${cardId}-source-body`, ...(includeNotes ? [`${notesHintId}-title`] : [])].join(' ')}
          onClick={() => void run('source')}
        >
          <span className="ico">
            <FolderCode size={18} />
          </span>
          <span className="grow">
            <span className="export-card-title">
              <strong id={`${cardId}-source-title`}>Editable project</strong>
              {cardEnd('source', sourceUnavailable)}
            </span>
            <span className="export-card-body" id={`${cardId}-source-body`}>
              {publishedOnly ? (
                <>
                  <span className="export-card-line">
                    Your site’s published pages and entries as an editable project, {formatWords}. Edit visually in SiteOrigin Studio, or
                    edit and build the source code with standard developer tools. Drafts, unused library files and the originals of cropped
                    images are left out.
                  </span>
                  {publishedOnlyDrafts && (
                    <span className="export-card-line" data-testid="export-source-drafts">
                      {publishedOnlyDrafts}
                    </span>
                  )}
                  <span className="export-card-line export-card-photos" data-testid="export-source-photo-privacy">
                    <MapPinOff aria-hidden />{' '}
                    <span>Removes where photos, videos and recordings were made, and the camera and device details.</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="export-card-line">
                    Your site’s editable project, {formatWords}. Edit visually in SiteOrigin Studio, or edit and build the source code with
                    standard developer tools.
                  </span>
                  {extrasText && (
                    <span className="export-card-line" data-testid="export-source-extras">
                      {extrasText}
                    </span>
                  )}
                  <span className="export-card-line export-card-photos" data-testid="export-source-photo-privacy">
                    <MapPin aria-hidden /> <span>Photos stay exactly as imported, including any location they record.</span>
                  </span>
                </>
              )}
            </span>
          </span>
        </button>
        <div className="export-source-options" role="group" aria-labelledby="export-source-options-title">
          <h4 id="export-source-options-title">Options for the editable project</h4>
          {/* What goes with the editable project only when asked for (#2194): the author's own notes, off each time. */}
          {notesOffer && (
            <label className="export-private-notes">
              <input
                type="checkbox"
                checked={includeNotes}
                disabled={locked || blocked}
                aria-labelledby={`${notesHintId}-title`}
                aria-describedby={[notesHintId, ...blockedBy].join(' ')}
                onChange={(e) =>
                  setConsent(e.target.checked && workspaceKey ? { workspaceKey, brief: holdsBrief, tasks: holdsTasks } : null)
                }
              />
              <span>
                <span id={`${notesHintId}-title`}>Include {notesOffer} in the editable project</span>{' '}
                <span className="export-private-notes-hint" id={notesHintId}>
                  Anyone with that copy can read {notesOffer.includes(' and ') ? 'them' : 'it'}.
                </span>
              </span>
            </label>
          )}
          <SwitchRow
            checked={publishedOnly}
            onChange={setPublishedOnly}
            label="Published content only"
            hint="For a handoff: the editable project leaves out drafts, unused library files and the originals of cropped images, and removes where photos were taken."
            disabled={!!busy || sideBusy || blocked}
          />
          {/* Content mode (#2403) for the copy alone (#6992): the editable project opens with its design locked, the open
              project left as it is, so a client edits the words and pictures while the working copy stays ready for
              design changes. A project already locked hands its lock on: shown here, changed in Site settings › Project. */}
          <SwitchRow
            checked={designLocked || lockCopy}
            onChange={setLockCopy}
            label="Lock design in the exported copy"
            hint={
              designLocked
                ? 'This project’s design is locked, so the copy opens locked too. Unlock it in Site settings › Project.'
                : 'The copy opens with its layout and styles locked, for a client to change the words and pictures. This project stays as it is.'
            }
            disabled={designLocked || !!busy || sideBusy || blocked}
          />
        </div>
      </div>
    </div>
  );

  // Export files (#2497): the two exports' results and history, and Client review pages, as they were before the tabs.
  const filesPanel = () => (
    <div className="export-files-panel">
      {/* Always mounted, so a canceled export is announced (#1891); the options below are as they were, to export again. */}
      <p className="export-cancelled" role="status" data-testid="export-cancelled">
        {!busy && !!cancelled && (
          <>
            <Info aria-hidden /> <span>{cancelled}</span>
          </>
        )}
      </p>
      {shown?.ok && (
        // A success is the file it made (#6865): the verdict, the file as Recent exports will list it, and the way to it,
        // on green; then what to see to before it goes to anyone, and what else is worth checking, on the card's plain
        // ground, so nothing that holds visitors back reads as part of the verdict.
        <div className="export-outcome export-done">
          <div className="export-receipt-top">
            {/* The announcement is the verdict and the file: the actions and the lists below it stay out of it, so a
                line added once the search report is ready never has the result said again. */}
            <div
              ref={resultRef}
              tabIndex={-1}
              className="export-result export-receipt-status"
              role="status"
              data-report={shown.report}
              aria-describedby={shown.hosting ? `${hostingId}-lead` : undefined}
            >
              <span className="export-receipt-verdict">
                <CircleCheck />
                <strong>{shown.message}</strong>
              </span>
              {/* The export holds the project as it was when it started: an edit saved since, by the author or a
                  collaborator, is said here, before anything else, with the way to an export that has it (#1892). */}
              {shown.laterEdits && (
                <span className="export-note-line warn export-receipt-later" data-testid="export-later-edits">
                  <TriangleAlert aria-hidden />
                  <strong>Later edits are missing.</strong> Changes saved while the website was being built aren’t in these files.{' '}
                  {/* Exported again from here, with the notices above it hidden: the branch it would export is said (#5406). */}
                  {maybeBranch && (
                    <span data-testid="export-later-branch">
                      {branch ? (
                        <>It exports the design branch {branchName(branch)} on the canvas, not the main design.</>
                      ) : (
                        'It exports the design on the canvas, which may be a design branch’s.'
                      )}{' '}
                    </span>
                  )}
                  <button
                    ref={laterButton}
                    type="button"
                    className="link-btn export-health-go"
                    disabled={locked || websiteUnavailable}
                    onClick={() => void run('static', 'later')}
                  >
                    Export updated website
                    <ChevronRight size={13} aria-hidden />
                  </button>
                </span>
              )}
              {/* Where it went, as Recent exports will list it: the export it just made leaves Recent exports for here. */}
              {shown.path && (
                <ExportFile
                  id={hostingId}
                  kind={receipt?.kind ?? (shown.exportKind === 'source' ? 'source' : 'site')}
                  format={receipt?.format ?? shown.exportFormat ?? 'folder'}
                  path={shown.path}
                  exportedAt={receipt?.exportedAt}
                  revision={receipt?.revision ?? shown.revision}
                  publishedOnly={shown.publishedOnly ?? receipt?.publishedOnly}
                  privateNotes={receipt?.privateNotes}
                  server={receipt?.server}
                  holding={receipt?.holding}
                  stale={!!receipt && isStale(receipt)}
                  full
                />
              )}
              {shownNotes.length > 0 && (
                <span className="sr-only">
                  {shownNotes.length === 1 ? '1 note to review below.' : `${shownNotes.length} notes to review below.`}
                </span>
              )}
            </div>
            {/* Show in folder, and the preview beside it: the dialog's one primary action once the export is done. */}
            {shown.path && (
              <span className="export-receipt">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-describedby={exportFileDescription(hostingId)}
                  onClick={() => void api.projects.reveal(shown.path!)}
                >
                  Show in folder
                </button>
                {receipt?.previewUrl && (
                  <>
                    <Tooltip state={receipt.previewUrl}>
                      <button
                        data-external-link
                        type="button"
                        className="btn btn-sm"
                        aria-describedby={`${hostingId}-title ${hostingId}-kind ${hostingId}-preview`}
                        onClick={() => void api.app.openExternal(receipt.previewUrl!)}
                      >
                        Preview in browser
                      </button>
                    </Tooltip>
                    <span className="export-history-hint" id={`${hostingId}-preview`}>
                      This preview is only on this computer, and runs until you close this project.
                      {receipt.netlifyForms &&
                        ' It can’t send Netlify forms: to test delivery, send them from the site published on Netlify.'}
                    </span>
                  </>
                )}
              </span>
            )}
            {/* What an editable project holds and leaves out, after the way to it: statements, not notes to review. */}
            {!!shown.contents?.length && (
              <div className="export-receipt-contents">
                {shown.contents.map((line, i) => (
                  <span className="export-file-contents" key={i}>
                    {line}
                  </span>
                ))}
              </div>
            )}
            {/* Outside the announcement: it can only be said once every finding is in, after the result was. */}
            {shownNotes.length === 0 && !shown.fixesPending && nothingToFix({ ...shown, browserCheck: shownCheck }) && (
              <span className="export-clean">Nothing to fix.</span>
            )}
          </div>
          {/* What the browser check left to do, apart from what was delivered (#1890): a section of its own after the
              receipt, so a page visitors would see fail never reads as part of the green verdict. Its pages, and the
              ways to copy or check them again, sit with it, outside the result's announcement: opening the list or
              copying it must not make the result announce itself again. */}
          {shownCheck && (
            <div className={`export-result-browser export-outcome-section${browserCheckOpen(shownCheck) ? ' is-open' : ''}`}>
              <span
                className={`export-note-line export-browser-check-line${browserCheckOpen(shownCheck) ? ' warn' : ''}`}
                data-testid="export-browser-check-status"
              >
                {browserCheckOpen(shownCheck) && <TriangleAlert aria-hidden />}
                <strong>{browserCheckHeadline(shownCheck)}</strong>
              </span>
              <div aria-live="off" className="export-result-check">
                <BrowserCheckPages key={shownCheck.id} check={shownCheck} record={shownRecord} disabled={locked} sitePages={state?.pages} />
              </div>
            </div>
          )}
          {/* What to see to before the files go to anyone (#6865): what keeps visitors from reaching the author or using the
              site, each with its way to the fix. Never folded. */}
          {(shownFixes.contacts.length > 0 || shownNotes.some(beforeSharing)) && (
            <section className="export-outcome-section export-before" aria-labelledby={`${hostingId}-before`}>
              <h4 className="export-outcome-title" id={`${hostingId}-before`}>
                Before you share it
              </h4>
              {shownFixes.contacts.map((line, i) => fixLine(line, i))}
              {exportNotes(shownNotes, 'receipt', { part: 'visitors' })}
            </section>
          )}
          {/* The rest: what Project health counts, under its name once, then the export's other notes. */}
          {(shownFixes.checks.length > 0 || shownNotes.some((n) => !beforeSharing(n))) && (
            <section className="export-outcome-section export-also" aria-labelledby={`${hostingId}-also`}>
              <h4 className="export-outcome-title" id={`${hostingId}-also`}>
                Also worth checking
              </h4>
              {shownFixes.checks.length > 0 && (
                <>
                  <span className="export-health-intro">In Project health:</span>
                  {healthChecks(shownFixes.checks)}
                </>
              )}
              {exportNotes(shownNotes, 'receipt', { part: 'rest', headed: false })}
            </section>
          )}
        </div>
      )}
      {shown && !shown.ok && (
        // A failure and its report read as one card; the report stays outside the alert itself.
        <div className="export-outcome export-failure">
          <div ref={resultRef} tabIndex={-1} className="scope-note export-result danger" role="alert" data-report={shown.report}>
            <CircleAlert />
            <div className="export-note-body">
              <strong>{shown.message}</strong>
              {shown.path && <ExportPath path={shown.path} id={`${hostingId}-path`} />}
              {shown.warnings.map((w, i) => (
                <span className="export-note-line" key={i}>
                  {w}
                </span>
              ))}
              {shown.details && (
                <span className="export-note-next">
                  {shown.message === UNEXPECTED_FAILURE || shown.message === BUILD_FAILED_UNPLACED
                    ? 'Try exporting again. If it keeps failing, use Copy details and send the report to your developer or support.'
                    : shown.fixes?.length
                      ? 'If you can’t fix it, use Copy details and send the report to your developer or support.'
                      : 'Check the page or component named above in the editor, then export again. If you can’t fix it, use Copy details and send the report to your developer or support.'}
                </span>
              )}
            </div>
          </div>
          {/* Outside the alert: opening the report or copying it must not make the result announce itself again. The fix,
              when there is one, leads the row as the dialog's primary action, and is the next stop after the result. */}
          {shown.details ? (
            <BuildDetails text={shown.details} fix={fix} />
          ) : (
            fix && (
              <div className="build-details">
                <div className="row wrap">{fix}</div>
              </div>
            )
          )}
        </div>
      )}
      {/* Guidance for the host, not a note about the website: it is never counted among the notes to review. */}
      {shown?.ok && shown.hosting && (
        <div className="scope-note info export-hosting-guide" id={hostingId} data-testid="export-hosting">
          <Info aria-hidden />
          <div className="export-note-body">
            <strong>Put it online</strong>
            <span id={`${hostingId}-lead`}>{onlineLead(shown)}</span>
            <button type="button" className="btn btn-sm export-hosting-publish" disabled={locked} onClick={openPublishTab}>
              Open Publish to web
            </button>
            {/* A server's start instructions are how it runs at all: never folded away. */}
            {shown.nodeServer ? (
              <span>{shown.hosting}</span>
            ) : (
              <Disclosure summary="cPanel, subfolder and not-found page steps" className="export-hosting-steps">
                <span>{shown.hosting}</span>
              </Disclosure>
            )}
          </div>
        </div>
      )}
      {succeeded ? (
        <>
          {/* An editable-project export, or an edit saved since a website export's receipt (which says one saved during it). */}
          {unexported && !shown!.laterEdits && (
            <UnexportedNote changes={unexported} again={false} find={staleRow >= 0 ? findStale : undefined} />
          )}
          {history}
        </>
      ) : (
        <>
          {!shown && !busy && (
            <p className="export-intro">Save your website files for hosting, or an editable project for backup or handoff.</p>
          )}
          {choice}
          {unexported && <UnexportedNote changes={unexported} again={!readOnly} find={staleRow >= 0 ? findStale : undefined} />}
          {/* The address question and what is worth checking follow the export's own choices, rather than standing above
              the tabs: the tab strip stays where it is on both tabs. */}
          {tab === 'files' && !targetFirst && !succeeded && <div className="publish-readiness export-files-after">{afterTarget}</div>}
          {history}
          {/* Client review has a dialog of its own (#5931): pointed to here, among the ways to hand the site over. */}
          {workspaceKey && (
            <div className="export-client-review">
              <FileImage aria-hidden="true" />
              <span className="grow">
                <strong>Client review</strong>
                <span>Pictures of chosen pages in one file, for a client without SiteOrigin Studio</span>
              </span>
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={locked || undefined}
                onClick={() => !locked && setState({ modal: { kind: 'client-review', opening: workspaceKey, opener } })}
              >
                Open Client review
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );

  // On Publish to web the task leads (#2866): the address question and what is worth checking follow the target card, or
  // the destination being set up, instead of standing above the tabs before it. Blockers stay above: they stop Publish.
  const targetFirst = tab === 'publish';
  // The Public URL a publish just set, said with the receipt of that publish rather than among the notes under it, so
  // what changed with it reads as one result: while that receipt is the one shown, for the target it went to.
  const urlSetInReceipt =
    tab === 'publish' &&
    !!publicAddress.told &&
    publicAddress.told === (state?.site.baseUrl ?? '') &&
    hosting.outcome?.kind === 'live' &&
    // Not set since that publish, nor followed by a rollback, whose files were built before it (#6871).
    hosting.outcome.report !== publicAddress.toldAfter &&
    !hosting.outcome.rolledBack &&
    hosting.outcome.bindingId === hosting.binding?.id &&
    hosting.outcome.mode === mode
      ? publicAddress.told
      : null;
  const afterTarget = (
    <>
      {/* The Public URL to set before a publish builds (#2641): a step, not a suggestion, so never folded away. */}
      <PublicUrlNotes
        address={publicAddress}
        editable={!readOnly && !aiBusy}
        disabled={locked || hosting.held || domainRemoving}
        publishing={tab === 'publish'}
        inReceipt={!!urlSetInReceipt}
        onPublish={(resume) => publishLatest.current({}, resume)}
        onChangeAddress={() => setChangeAddress((n) => n + 1)}
      />
      {!locked && (checks.kinds > 0 || samplesKept.length > 0 || (plan && pagesText?.long && !held && tab === 'publish')) ? (
        <section
          className={`publish-checks${checks.advisory ? ' is-advisory' : checks.lead !== SEO_UNCHECKED ? ' is-quiet' : ''}`}
          data-testid="publish-checks"
          aria-labelledby="publish-checks-title"
        >
          <button
            type="button"
            className="publish-checks-toggle"
            aria-expanded={checksShown}
            aria-controls="publish-checks-body"
            aria-labelledby="publish-checks-title"
            aria-describedby="publish-checks-line"
            disabled={locked}
            onClick={() => setChecksOpen(!checksShown)}
          >
            {/* A whole-row fold led by the house mark, as every fold in the dialog is; the title and the overview under it
                stay the same open or closed (#5946), and an advisory keeps its amber mark beside it. */}
            <DisclosureMark />
            {checks.advisory && <TriangleAlert className="publish-checks-mark" aria-hidden />}
            <span className="publish-checks-text">
              <strong id="publish-checks-title">{publishedOnce ? 'Worth checking on your website' : 'Before you publish'}</strong>
              <span id="publish-checks-line">
                <span className="publish-checks-lead">
                  {(checks.leads.length
                    ? checks.leads
                    : [
                        state && !seoReport
                          ? 'Search and AI readiness is still being checked.'
                          : `Nothing ${stopped ? 'else' : 'left'} to check.${samplesKept.length ? ' Sample contact details are kept as you chose.' : ''}`
                      ]
                  ).map((line, i) => (
                    <span key={i}>{line} </span>
                  ))}
                </span>
                {/* A failed search and AI check behind another finding is still said, in the lead's ink, before the
                    quieter line: it was not a choice, so it is never folded into what is optional. */}
                {checks.unchecked && (
                  <>
                    {' '}
                    <span className="publish-checks-unchecked" data-testid="publish-checks-unchecked">
                      {checks.unchecked}
                    </span>
                  </>
                )}
                {/* Behind what visitors would meet, a quieter line of its own: that none of it stops the website going
                    out, then what is optional, named, so a long count of suggestions never reads as work standing
                    between the author and Publish. */}
                {checks.advisory && (!stopped || checks.optional) && (
                  <>
                    {' '}
                    <span className="publish-checks-also is-own-line" data-testid="publish-checks-optional">
                      {[
                        !stopped && (tab === 'files' ? 'These checks don’t prevent exporting.' : 'These checks don’t prevent publishing.'),
                        checks.optional
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    </span>
                  </>
                )}
              </span>
            </span>
          </button>
          <div className="publish-checks-body" id="publish-checks-body" hidden={!checksShown}>
            {/* What visitors would meet first, each kind under its own heading, then the project's own warnings, then
                the sample details kept on purpose; what is the author's call last, under its own name (#5946). */}
            {state && (
              <VisitorReview
                forms={visitorForms}
                search={searchNote}
                groups={samplesToReview}
                kept={samplesKept}
                disabled={locked}
                readOnly={readOnly}
                onSettle={() => firstControl()?.focus()}
              >
                <ReviewNotes
                  notes={shopNotes}
                  heading="The shop has no store connected"
                  testId="export-shop-review"
                  noteTestId="export-shop-note"
                  disabled={locked}
                  flat
                />
                <ReviewNotes
                  notes={localUrlNotes}
                  heading={localUrlNotes.length === 1 ? 'A code component uses a local address' : 'Code components use local addresses'}
                  testId="export-local-url-review"
                  noteTestId="export-local-url-note"
                  disabled={locked}
                  flat
                />
                <ReviewNotes
                  notes={protectedPageNotes}
                  heading="Password protected pages"
                  testId="export-protected-review"
                  noteTestId="export-protected-note"
                  disabled={locked}
                  flat
                />
                <ReviewNotes
                  notes={apiActionNotes}
                  heading={
                    apiActionNotes.length === 1
                      ? 'A button calls the site’s API, which needs its server'
                      : 'Buttons call the site’s API, which needs its server'
                  }
                  testId="export-api-action-review"
                  noteTestId="export-api-action-note"
                  disabled={locked}
                  flat
                />
                <ReviewNotes
                  notes={paymentLinkNotes}
                  heading={
                    paymentLinkNotes.length === 1 ? 'A payment link has no real checkout yet' : 'Payment links have no real checkout yet'
                  }
                  testId="export-payment-link-review"
                  noteTestId="export-payment-link-note"
                  disabled={locked}
                  flat
                />
                {health && <HealthSummary notes={health} part="due" disabled={locked} />}
              </VisitorReview>
            )}
            {(noticeNotes.length > 0 ||
              sourceSyncs.length > 0 ||
              (tab === 'files' && !!publicUrlBefore) ||
              openTasks > 0 ||
              openNoteCount > 0 ||
              (health && healthOptional(health))) && (
              <section
                className="publish-checks-optional"
                data-testid="publish-checks-optional-list"
                aria-labelledby="publish-checks-optional-title"
              >
                <h3 id="publish-checks-optional-title">Optional</h3>
                <ReviewNotes
                  notes={tab === 'files' && publicUrlBefore ? [publicUrlBefore] : NO_NOTES}
                  heading="Website files without a Public URL"
                  testId="export-public-url-review"
                  noteTestId="export-public-url-note"
                  disabled={locked}
                  flat
                  quiet
                />
                <ReviewNotes
                  notes={noticeNotes}
                  heading={
                    noticeNotes.length === 1 ? 'A header notice has passed its end date' : 'Header notices have passed their end dates'
                  }
                  testId="export-notice-review"
                  noteTestId="export-notice-note"
                  disabled={locked}
                  flat
                  quiet
                />
                <FailedSyncs syncs={sourceSyncs} held={!!held} disabled={locked} flat />
                {openTasks > 0 && (
                  <p className="export-health" data-testid="export-tasks-summary">
                    <span id="export-tasks-line">
                      {openTasks === 1
                        ? '1 open task is still on your project to-do list.'
                        : `${openTasks} open tasks are still on your project to-do list.`}
                    </span>
                    <button
                      type="button"
                      className="link-btn export-health-go"
                      disabled={locked}
                      aria-describedby="export-tasks-line"
                      onClick={() => (claimDialogFocus(), setState({ modal: null }), showProjectTasks(false))}
                    >
                      View tasks
                      <ChevronRight size={13} aria-hidden />
                    </button>
                  </p>
                )}
                {openNoteCount > 0 && (
                  <p className="export-health" data-testid="export-notes-summary">
                    <span id="export-notes-line">
                      {openNoteCount === 1 ? '1 pinned note is still open.' : `${openNoteCount} pinned notes are still open.`}
                    </span>
                    <button
                      type="button"
                      className="link-btn export-health-go"
                      disabled={locked}
                      aria-describedby="export-notes-line"
                      onClick={() => (claimDialogFocus(), setState({ modal: null }), showProjectNotes())}
                    >
                      View notes
                      <ChevronRight size={13} aria-hidden />
                    </button>
                  </p>
                )}
                {health && <HealthSummary notes={health} part="optional" disabled={locked} />}
              </section>
            )}
            {plan && pagesText?.long && !held && tab === 'publish' && <PageLists published={plan.published} drafts={plan.drafts} />}
          </div>
        </section>
      ) : null}
    </>
  );

  return (
    <Modal
      title="Publish your website"
      icon={<Upload />}
      describedBy={
        succeeded && tab === 'files'
          ? undefined
          : readOnly
            ? 'export-blocked-read-only'
            : aiBusy
              ? 'export-blocked-ai'
              : heldBack
                ? 'export-blocked-conflict'
                : refusalNoted
                  ? 'export-blocked-unsaved'
                  : draftsShown
                    ? 'export-draft-links-summary'
                    : sectionsStopWebsite
                      ? 'export-section-links-summary'
                      : toolsSettingUp
                        ? 'export-blocked-tools'
                        : undefined
      }
      onClose={close}
      opener={opener}
      busy={locked}
      onBusyEscape={
        busy === 'static'
          ? cancel
          : hosting.busy
            ? hosting.cancel
            : gitBusy === 'publish' || gitBusy === 'pull'
              ? () => gitStop.current?.()
              : undefined
      }
      footer={
        <>
          <span className="spacer" />
          {tab === 'files' && succeeded && (
            <button className="btn" onClick={() => backToOptions()}>
              Back to export options
            </button>
          )}
          {/* In Close's place while the website is exported or published, and still there (unavailable) as it is called
              off or saved, so the focus on it stays put. Escape does the same. */}
          {busy === 'static' ? (
            <Tooltip side="top" state={stopping ? 'Stopping…' : stage?.phase === 'save' ? 'Too late to cancel: it is saving' : undefined}>
              <button
                className="btn export-cancel"
                aria-disabled={stopping || stage?.phase === 'save' || undefined}
                {...ignoreHeldKey}
                onClick={cancel}
              >
                Cancel export
              </button>
            </Tooltip>
          ) : hosting.busy ? (
            <Tooltip
              side="top"
              state={hosting.stopping ? 'Stopping…' : hosting.finalizing ? 'Too late to cancel: it is finishing' : undefined}
            >
              <button
                className="btn export-cancel"
                aria-disabled={hosting.stopping || hosting.finalizing || undefined}
                // Focus comes here as Publish steps aside: the Enter that started the publish, still held, never
                // calls it off. Only a fresh press does.
                {...ignoreHeldKey}
                onClick={hosting.cancel}
              >
                Cancel publish
              </button>
            </Tooltip>
          ) : (
            <button ref={closeButtonRef} className="btn" onClick={close} disabled={locked}>
              Close
            </button>
          )}
        </>
      }
    >
      <div className="export-dialog" data-tab={tab} ref={rootRef}>
        {/* Always mounted, so the start of a job is announced. It stays in view while the body scrolls. */}
        <div className="sr-only" role="status">
          {announced}
        </div>
        {/* The report kept, by its id, while it is hidden by a running export: what a test compares a new report with. A
            publish says its stages here too, the same for every host. */}
        <div
          className={`export-progress${busy || (hosting.busy && tab !== 'publish') ? '' : ' is-idle'}`}
          data-kept-report={result?.report}
          data-publish-stage={hosting.busy ? (hosting.progress?.stage ?? 'prepare') : undefined}
        >
          {(busy || hosting.busy) && <Spinner decorative />}
          <span className="export-progress-text">
            {/* Always mounted, so each stage is announced as it starts. */}
            <span role="status">
              {busy && (
                <>
                  <strong>{said ? said.title : 'Copying the editable project…'}</strong>{' '}
                  <span>{said ? said.hint : 'The dialog stays open until it finishes.'}</span>
                </>
              )}
              {publishSaid && (
                <>
                  <strong>{publishSaid.title}</strong> <span>{publishSaid.hint}</span>
                </>
              )}
            </span>
            {/* Outside the announcements, which would otherwise come page by page: read when the banner is read. */}
            {busy && said?.count && <span className="export-progress-count">{said.count}</span>}
            {publishSaid?.count && tab !== 'publish' && <span className="export-progress-count">{publishSaid.count}</span>}
          </span>
        </div>
        {/* What stops the website, or should be seen to before it goes out, whichever way it goes: shared by both tabs. A
            website export's success lists what is left to fix itself, in its own place. */}
        {!(tab === 'files' && succeeded) && (
          <div className="publish-readiness" data-testid="publish-readiness">
            {/* Who can see the site, while it is anything but Public (#2616, #2618): one line, leading back to Site visibility. */}
            {statusLine && (
              <p className="export-health" data-testid="export-site-visibility">
                <span id="export-site-visibility-line">{statusLine}</span>
                <button
                  type="button"
                  className="link-btn export-health-go"
                  disabled={locked}
                  aria-describedby="export-site-visibility-line"
                  onClick={() => openEditorDestination(SITE_VISIBILITY)}
                >
                  Change
                  <ChevronRight size={13} aria-hidden />
                </button>
              </p>
            )}
            {branch ? (
              <div className="scope-note site export-blocker" data-testid="export-design-branch">
                <GitBranch aria-hidden />
                <span className="export-note-body export-blocker-text" id="export-design-branch">
                  <strong>
                    {tab === 'publish' ? 'Publishing' : 'Exporting'} the design branch {branchName(branch)}, not the main design.
                  </strong>
                  <span>
                    The canvas shows this branch. To {tab === 'publish' ? 'publish' : 'export'} another design, switch to it from the branch
                    in the status bar first.
                  </span>
                </span>
              </div>
            ) : (
              maybeBranch && (
                <div className="scope-note site export-blocker" data-testid="export-design-branch">
                  <GitBranch aria-hidden />
                  <span className="export-note-body export-blocker-text" id="export-design-branch">
                    <strong>The design on the canvas may be a design branch’s.</strong>
                    <span>Whose design it is isn’t known yet, so it may not be the main design.</span>
                  </span>
                </div>
              )
            )}
            {/* A state, not a fault: read-only or the AI at work, said as every dialog says it; `availability` announces the change. */}
            {readOnly ? (
              <BlockedNote
                block={readOnlyBlock({ readOnly: { reason: readOnlyReason } })!}
                id="export-blocked-read-only"
                live={false}
                className="export-blocker"
              />
            ) : (
              aiBusy && <BlockedNote block={{ kind: 'ai', text: aiNote }} id="export-blocked-ai" live={false} className="export-blocker" />
            )}
            {heldBack && (
              <div className="scope-note danger export-blocker">
                <CircleAlert />
                <span className="export-note-body export-blocker-text" id="export-blocked-conflict">
                  <strong>{tab === 'publish' ? 'The website can’t be published or exported.' : 'Both exports are unavailable.'}</strong>
                  <span>
                    {conflictText}
                    {aiBusy && ' You can open Project health once the AI finishes.'}
                  </span>
                </span>
                {!aiBusy && !locked && (
                  <button
                    className="btn btn-sm btn-primary"
                    aria-describedby="export-blocked-conflict"
                    onClick={() => setState({ modal: { kind: 'health' } })}
                  >
                    Open project health
                  </button>
                )}
              </div>
            )}
            {refusalNoted && (
              <div className="scope-note danger export-blocker" data-testid="export-blocked-unsaved">
                <CircleAlert aria-hidden />
                <span className="export-note-body export-blocker-text" id="export-blocked-unsaved">
                  <strong>A change isn’t saved yet.</strong>
                  <span>
                    {refusal} {REFUSAL_NEXT}
                  </span>
                </span>
                {refusalShown && !locked && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    aria-describedby="export-blocked-unsaved"
                    onClick={() => backToRefused()}
                  >
                    Go to the field
                  </button>
                )}
              </div>
            )}
            {toolsSettingUp && (
              <div className="scope-note info export-blocker" data-testid="export-blocked-tools">
                <Info aria-hidden />
                <span className="export-note-body export-blocker-text" id="export-blocked-tools">
                  {/* With something else in the way too, its own note says what else waits. */}
                  {blocked || refusal || draftsShown ? TOOLS_NOTE_SHORT : TOOLS_NOTE}
                </span>
              </div>
            )}
            {serverEndpoints.length > 0 && (
              <div
                className="scope-note info export-blocker"
                data-testid="export-server-endpoints"
                data-developer-mode={developerMode || undefined}
              >
                <TriangleAlert aria-hidden />
                <div className="export-note-body">
                  <span className="export-blocker-text" id="export-server-endpoints-summary">
                    {scannedCode?.pageModules?.length ? (
                      <>
                        <strong>Some routes need a server.</strong> Choose Site with server under Deployment to include{' '}
                        {listEndpointRoutes(serverEndpoints)}. Other pages can still be built ahead of time.
                      </>
                    ) : (
                      <>
                        <strong>
                          {serverEndpoints.length === 1
                            ? 'An API endpoint may need a server.'
                            : `${serverEndpoints.length} API endpoints may need a server.`}
                        </strong>{' '}
                        <span>
                          {listEndpointRoutes(serverEndpoints)} {serverEndpoints.length === 1 ? 'isn’t' : 'aren’t'} set to prerender, so
                          building a static website stops at {serverEndpoints.length === 1 ? 'it' : 'them'} unless a prerendered page
                          fetches {serverEndpoints.length === 1 ? 'it' : 'them'}. Choose Site with server under Deployment, or add{' '}
                          <code>export const prerender = true</code> to an endpoint that answers the same every time.
                        </span>
                      </>
                    )}
                  </span>
                  <span className="export-blocker-actions">
                    {STATIC_ENDPOINT_FIXES.filter((_, i) => i === 0 || scannedCode?.routes.length).map((d, i) => (
                      <button
                        key={i}
                        type="button"
                        className="btn btn-sm"
                        disabled={locked}
                        aria-describedby="export-server-endpoints-summary"
                        onClick={() => openEditorDestination(d)}
                      >
                        {fixLabel(d, getState())}
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            )}
            {state && draftsShown && (
              <div className="scope-note danger export-blocker" data-testid="export-draft-links">
                <CircleAlert />
                <div className="export-note-body">
                  <div className="export-blocker-head">
                    <span className="export-blocker-text" id="export-draft-links-summary">
                      <strong>
                        {draftLinks.length === 1
                          ? `A link to ${linkedTo} stops the ${held ? 'editable project with published content only' : tab === 'publish' ? 'website being published' : 'website export'}.`
                          : `${draftLinks.length} links to ${linkedTo} stop the ${held ? 'editable project with published content only' : tab === 'publish' ? 'website being published' : 'website export'}.`}
                      </strong>{' '}
                      <span>
                        Change {draftLinks.length === 1 ? 'it' : 'them'}, or{' '}
                        {!withheld.scheduled
                          ? `publish ${draftTargets === 1 ? 'the draft' : 'those drafts'}.`
                          : withheld.drafts
                            ? `publish ${withheld.drafts === 1 ? 'the draft' : 'those drafts'} and wait until ${withheld.until}, when the last scheduled entry is due.`
                            : `wait until ${withheld.until}${draftTargets === 1 ? '.' : ', when the last scheduled entry is due.'}`}
                        {!blocked &&
                          !refusal &&
                          !held &&
                          (publishedOnly
                            ? ' They stop the editable project with published content only too.'
                            : ' The editable project can still be exported.')}
                      </span>
                    </span>
                  </div>
                  {/* Only a folded list has a disclosure, so nothing hidden can take focus. It sits before the list it opens,
                      led by the house mark as every fold in the dialog is. */}
                  {longLinks && (
                    <button
                      type="button"
                      className="disclosure-trigger export-blocker-toggle"
                      aria-expanded={linksOpen}
                      aria-controls={linksId}
                      aria-describedby="export-draft-links-summary"
                      onClick={() => setLinksOpen(!linksOpen)}
                    >
                      <DisclosureMark />
                      The {draftLinks.length} links
                    </button>
                  )}
                  <ul className="export-draft-links" id={linksId} hidden={longLinks && !linksOpen}>
                    {draftLinks.map((l, i) => {
                      const fixing = draftLinkFix(l);
                      return (
                        <li key={i}>
                          <span className="grow">{describeDraftLink(state, l)}</span>
                          {fixing && (
                            <button
                              className="btn btn-sm"
                              disabled={locked}
                              aria-label={fixing.name}
                              aria-describedby="export-draft-links-summary"
                              onClick={fixing.go}
                            >
                              {fixing.text}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}
            {state && sectionsStopWebsite && (
              <div className="scope-note danger export-blocker" data-testid="export-section-links">
                <CircleAlert />
                <div className="export-note-body">
                  <div className="export-blocker-head">
                    <span className="export-blocker-text" id="export-section-links-summary">
                      <strong>
                        {sectionLinks.length === 1
                          ? `A link to a missing section will stop the ${tab === 'publish' ? 'website being published' : 'website export'}.`
                          : `${sectionLinks.length} links to missing sections will stop the ${tab === 'publish' ? 'website being published' : 'website export'}.`}
                      </strong>{' '}
                      <span>
                        The website’s build checks every link to a section, and stops on one whose page has no section with that ID. Change{' '}
                        {sectionLinks.length === 1 ? 'it' : 'them'}, or give the page that section.
                        {!blocked && !refusal && ' The editable project isn’t affected.'}
                      </span>
                    </span>
                  </div>
                  <ul className="export-draft-links">
                    {sectionLinks.map((n, i) => (
                      <li key={i} data-testid="export-section-link">
                        <span className="grow" id={`export-section-link-${i}`}>
                          {n.message}
                        </span>
                        {n.fix && (
                          <button className="btn btn-sm" disabled={locked} aria-describedby={`export-section-link-${i}`} onClick={n.fix.go}>
                            {n.fix.text}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}
        <Tabs<PublishTab>
          value={tab}
          onChange={chooseTab}
          label="Publish your website"
          idBase={tabsId}
          bar="publish-tab-band"
          keepMounted
          disabled={locked}
          panelClassName="publish-tab-panel"
          options={[
            {
              value: 'publish',
              label: 'Publish to web',
              icon: <Globe size={14} aria-hidden />,
              // Publishing to a Git repository (#2289) is publishing too: it sits with the hosts.
              panel: () => (
                <>
                  {offline && !locked && (
                    <div className="scope-note info" role="status">
                      <Info aria-hidden="true" />
                      <span className="grow">You’re offline. Publishing to a web host needs a connection.</span>
                      <button type="button" className="btn btn-sm" onClick={() => chooseTab('files')}>
                        Export files
                      </button>
                    </div>
                  )}
                  {sincePublish && !locked && (
                    <PublishedChangesList
                      changes={sincePublish}
                      onOpen={() => setState({ modal: null })}
                      className="export-published-changes"
                    />
                  )}
                  <PublishPanel
                    key={`publish-${workspaceKey}`}
                    hosting={hosting}
                    address={publicAddress.live}
                    urlSet={urlSetInReceipt}
                    env={env}
                    envDisabled={readOnly || modeSaving}
                    domains={{
                      opening: workspaceKey,
                      readOnly,
                      editable: !readOnly && !aiBusy,
                      publishBlocked: domainPublishBlocked,
                      onUseAsPublicUrl: (url) => void domainAsPublicUrl(url),
                      onDomainRemoved: publicAddress.refresh,
                      onChecked: recheckAddress,
                      onRemovingChange: setRemovingDomain,
                      ...(publicAddress.live ? { askedAddress: publicAddress.live } : {})
                    }}
                    choice={{
                      mode,
                      onChange: (m) => void changeMode(m),
                      disabled: modeOff,
                      reason: contentOn && !readOnly ? 'Content mode is on, so how the website is published can’t be changed here.' : null,
                      saving: modeSaving,
                      staticRoutes,
                      developer: choosesDeployTarget({ shopify }, developerMode),
                      code: serverCode && wantedTarget ? serverCode : null,
                      pending: pickPending ? wantedMode : null,
                      onFollow: modeOff ? null : () => wantedMode && void changeMode(wantedMode, true),
                      flipped: flipped && flipped.opening === workspaceKey && flipped.to === mode ? flipped.from : null
                    }}
                    unavailable={websiteUnavailable || domainRemoving}
                    describedBy={websiteBlockedBy}
                    locked={locked}
                    hostPassword={hostPassword}
                    onPublish={(press) => publishNow(press)}
                    publishRef={publishRef}
                    outcomeRef={publishOutcomeRef}
                    gitBusy={!!gitBusy}
                    afterTarget={targetFirst ? afterTarget : null}
                    changeAddress={changeAddress}
                    changeAddressTaken={() => setChangeAddress(0)}
                    git={
                      state
                        ? (shown, onConnected) => (
                            <GitPublish
                              key={`git-${workspaceKey}`}
                              shown={shown && tab === 'publish'}
                              onConnected={onConnected}
                              workspaceKey={workspaceKey}
                              readOnly={readOnly}
                              blocked={blocked}
                              otherBusy={!!busy || hosting.busy || !!env.saving}
                              busy={gitBusy}
                              onBusy={setGitBusy}
                              stopper={gitStop}
                            />
                          )
                        : undefined
                    }
                  />
                </>
              )
            },
            { value: 'files', label: 'Export files', icon: <HardDriveDownload size={14} aria-hidden />, panel: filesPanel }
          ]}
        />
      </div>
    </Modal>
  );
}
