import './Health.css';
import './ThemeReleaseCompare.css';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowRightLeft,
  Check,
  CircleAlert,
  CircleCheck,
  Component,
  Copy,
  Download,
  EyeOff,
  FileDiff,
  FileText,
  FolderX,
  Gauge,
  HardDriveDownload,
  Info,
  ListChecks,
  Lock,
  MonitorSmartphone,
  Newspaper,
  Package,
  Palette,
  RefreshCw,
  Search,
  Shapes,
  SquarePen,
  Stethoscope,
  TriangleAlert,
  Wrench
} from 'lucide-react';
import type { ConflictChoice, Diagnostic, EditorDestination, ProjectSnapshot } from '@shared/api';
import { diagnosticKey } from '@pipeline/validate';
import { containerCollapseFix } from '@pipeline/container-collapse';
import { canEditOperation } from '@shared/live/capabilities';
import { isSampleFinding } from '@pipeline/sample-content';
import {
  api,
  commitOps,
  confirmDialog,
  getState,
  keepSamples,
  projectHistory,
  retryUnfinishedSave,
  setState,
  shownAt,
  toast,
  trackHistory,
  undoAction,
  undoAvailable,
  undoSampleKeep,
  useStore,
  type SampleSpot
} from '../../store';
import { themeReleaseOperation } from '@shared/theme-release';
import { refKey, type ElementRef, type ProjectState } from '@shared/types';
import { findEntry } from '@shared/collections';
import { ASSET_ALT_UNCHECKED } from '@shared/asset-alt';
import type { GuestRole } from '@shared/live/limits';
import { breadcrumb } from '@shared/breadcrumb';
import { themeToName } from '../../lib/theme-source';
import { otherReleaseSections } from '../../lib/other-release-sections';
import { themeUpdateLines } from '../../lib/theme-update-description';
import { releaseComponentsLine, releaseStylingLines } from '../../lib/theme-release-description';
import type { ThemeUpdates } from '@engine/theme-updates';
import { saveFailureNotice } from '../../lib/savestate';
import { damagedReply } from '../../lib/damaged-project';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { aiHandoffOffered, guestReachesOwner, isRemoteShell, viewRole } from '../../lib/remote-session';
import { openAsset, openOutline } from '../../lib/actions';
import { destinationForDiagnostic, destinationLabel, diagnosticTarget, relatedTarget } from '../../lib/destinations';
import { diagnosticAltField } from '../../lib/alt-targets';
import { AltRowWriter, type RowAltWriter } from '../../components/AltRowWriter';
import { Thumb } from '../../components/AssetPicture';
import { altName } from '../../lib/alt-text-list';
import { GO_TO_SITE_DETAILS, openEditorDestination, openPublisherField } from '../../lib/open-destination';
import { healthDiagnostics, splitWarnings, sampleGroups, sampleKeyOf, sampleWhere, visitorsWouldSee } from '../../lib/sample-review';
import { diagnosticHandoff } from '@shared/seoHandoff';
import { cloudCopiesHeading } from '../../lib/cloud-copies';
import { AiHandoffButton } from '../../components/AiHandoff';
import { Facts, Modal, Spinner, dialogFocusClaimed, ignoreHeldKey } from '../../components/ui';
import { needsFixing } from '../../lib/seo-health';
import { useSeoReport } from '../../lib/seo-report-cache';
import { plural, runtimeInfo, useHealthAnnouncement } from './status';
import { conflictSubject, keptAs, deletedCodeOf, ConflictRow, CloudCopyRow } from './conflicts';
import {
  capitalise,
  commitWithUndo,
  reachable,
  reachableTarget,
  showPage,
  showElement,
  HealthGroup,
  HealthRow,
  Disclosure,
  ErrorDetails,
  offeredFix,
  ShowMore,
  useRowBatches
} from './parts';
import { SeoReadiness } from './SeoReadiness';
import { PerformanceReadiness, performanceWarnings } from './Performance';
import { SampleContent, focusRetireUndo } from './SampleContent';
import { FormerLinkFix } from './FormerLink';
import { PackagesGroup } from './Packages';
import { RepairFolders } from './RepairFolders';
import { SavedCopies } from './SavedCopies';
import { BackupStatusLine } from '../BackupSettings';
import { ThemeReleaseCompare } from '../Deferred';
import { backupSummary, type BackupStatus } from '@shared/backup';
import { MissingTheme } from './MissingTheme';
import { comparePackVersions } from '@catalogue/pack';
import { CatalogueReleaseActions, CatalogueReleaseProblem, useCatalogueRelease } from '../../components/ThemeReleaseNotice';
import { TurnedOffRules } from './HealthRules';
import { UnusedStyles } from './UnusedStyles';
import { CLEANUP_ROWS, useMigrationCleanup } from './MigrationCleanup';
import { useMigrationParity, WordpressMigration } from './WordpressMigration';
import { migrationSeo } from '../../lib/migration-seo';
import { contentModeOn } from '@shared/content-mode';
import type { EditOperation } from '@shared/ops';
import { contentMode } from '../../lib/content-mode';
import { ResponsiveLayout } from './ResponsiveLayout';
import { HealthNav, type HealthNavGroup, type HealthNavItem } from './HealthNav';
import { useProjectAnswer } from '../../lib/project-worker/use-project-answer';
import { tokenUsage, tokenUsageQuery, unusedStyles } from '../../lib/project-worker/queries/token-uses';
import { healthRulesOf, performanceAsRuled } from '@shared/health-rules';

/** Why a theme component stays as it is, in plain words where the engine's reason is about its stored data. */
/**
 * The files changed in two places, said once for all of them: what settles them (a choice of versions when each has
 * two; settling, when a website file has only the way back or a deleted code component's file is put back or removed),
 * and where the version not used goes, when one is kept (a deleted file leaves none). Read-only, how a choice becomes
 * possible.
 */
function conflictsNote(
  conflicts: ProjectSnapshot['conflicts'],
  state: ProjectState,
  mode: 'editable' | 'unlock' | 'locked',
  codeEnabled: boolean
): string {
  const one = conflicts.length === 1;
  // A design's file that could become a code component is a choice only with Developer mode on.
  const choosing = conflicts.every(
    (c) => ((c.kind ?? 'canonical') === 'canonical' || (!!c.convert && codeEnabled)) && !deletedCodeOf(state, c)
  );
  const act = choosing ? (one ? 'choose a version' : 'choose a version of each') : one ? 'settle it' : 'settle each file';
  // Nothing is kept for a deleted code component's file, or a website file deleted outside (only the way back is left).
  const keeps = (c: ProjectSnapshot['conflicts'][number]) => !deletedCodeOf(state, c) && !(c.diskMissing && c.kind === 'generated');
  // Some files keeping one and some not: said only of the ones that do, each row saying which.
  const kept = conflicts.every(keeps)
    ? ' The version not used is kept under Saved copies.'
    : conflicts.some(keeps)
      ? ' Where there’s a version not used, it’s kept under Saved copies.'
      : '';
  return (
    (mode === 'editable'
      ? `${capitalise(act)} to carry on editing.`
      : mode === 'unlock'
        ? `Unlock the project above to ${act}.`
        : `${capitalise(act)} once the project is editable.`) + kept
  );
}

const keptReason = (reason: string) =>
  reason === 'Its stored definition was changed outside the theme.'
    ? 'The component itself was edited, so updating it would replace those edits.'
    : reason;

type PlaceKind = 'page' | 'component' | 'entry';
/** A theme component's update the project can take, with what it changes. */
type ThemeUpdate = ThemeUpdates['available'][number];

/**
 * The page, component or collection entry a diagnostic is about, when its message opens with that name ("About: …"):
 * such rows are listed under it. An entry is named either way its checks name it, “Title (Collection): …” or
 * “Collection: “Title”: …”, and headed “Title (Collection)” (#2821), so a post's findings never read as the page's above.
 */
function diagnosticPlace(state: ProjectState, d: Diagnostic): { kind: PlaceKind; id: string; name: string; rest: string } | null {
  const { kind, id } = d.owner ?? {};
  if (!id) return null;
  const rest = (prefix: string) => (d.message.startsWith(`${prefix}: `) ? capitalise(d.message.slice(prefix.length + 2)) : null);
  if (kind === 'entry') {
    const found = findEntry(state, id);
    const title = found?.entry.title;
    const collection = found?.collection.settings?.name;
    if (typeof title !== 'string' || !title || typeof collection !== 'string' || !collection) return null;
    const left = rest(`${title} (${collection})`) ?? rest(`${collection}: “${title}”`);
    return left ? { kind, id, name: `${title} (${collection})`, rest: left } : null;
  }
  if (kind !== 'page' && kind !== 'component') return null;
  const name =
    kind === 'page'
      ? Object.hasOwn(state.pages, id)
        ? state.pages[id].title
        : null
      : Object.hasOwn(state.components, id)
        ? state.components[id].name
        : null;
  const left = name ? rest(name) : null;
  return name && left ? { kind, id, name, rest: left } : null;
}

/** An image diagnostic's opening words (the image's name), set apart so a long list can be scanned by them. */
function assetLead(state: ProjectState, d: Diagnostic): { lead: string; rest: string } | null {
  if (d.owner?.kind !== 'asset') return null;
  const id = d.owner.id;
  const name = Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id].name : undefined;
  return typeof name === 'string' && name && d.message.startsWith(`${name} `) ? { lead: name, rest: d.message.slice(name.length) } : null;
}

/**
 * A guest in another computer's live session (#1853) is offered a way to a fix only where its role reaches it there:
 * the destination, or null. This computer's own project offers every one.
 */
/**
 * The heading outline a heading warning is reviewed in: its page's, or the collection entry or index layout's, where
 * the one asking can open it.
 */
function headingOutlineOf(
  d: Diagnostic,
  role: GuestRole | null,
  state: ProjectState
): string | { kind: 'template' | 'archive'; id: string } | null {
  if (!d.code.startsWith('HEADING_') || !d.owner) return null;
  const { kind, id } = d.owner;
  if (kind === 'page') return id;
  if (kind !== 'template' && kind !== 'archive') return null;
  return !role || guestReachesOwner(state, { kind, id }) ? { kind, id } : null;
}

/**
 * Open a page's heading outline on the heading a warning is about, so the fix is the next thing in reach: the flagged
 * row for that heading, the page's own fix for a missing Heading 1, or the outline's first row otherwise.
 */
function showHeadings(of: string | { kind: 'template' | 'archive'; id: string }, d: Diagnostic) {
  if (!openOutline(of)) return;
  const land = () => {
    const view = document.querySelector<HTMLElement>('.outline-view');
    if (!view) return false;
    const summary = view.querySelector<HTMLElement>('.outline-summary button');
    const rows =
      d.nodeId && d.code !== 'HEADING_MISSING_H1'
        ? [...view.querySelectorAll<HTMLElement>(`.outline-row.warn[data-node="${CSS.escape(d.nodeId)}"]`)]
        : [];
    const wanted = d.code === 'HEADING_MULTIPLE_H1' ? rows.filter((r) => r.dataset.level === '1') : rows;
    // One heading is the warning's: select it (the page and Inspector follow) and focus its row. When a placement shows
    // several, or the page has no Heading 1, the outline's summary leads on from there.
    const target = wanted.length === 1 ? wanted[0] : null;
    if (target) {
      target.click();
      target.focus();
      target.scrollIntoView({ block: 'nearest' });
    } else (summary ?? view).focus();
    return true;
  };
  // The outline mounts, then openOutline focuses its first row two frames on: land after that.
  let tries = 0;
  const step = () => (++tries > 2 && land()) || tries > 12 || requestAnimationFrame(step);
  requestAnimationFrame(step);
}

/**
 * A sample contact detail's choices in Project health, as the Export dialog offers them: enter it in Site details while
 * the publisher has none, replace it everywhere it is on a page (Find and Replace), change it where Site settings names
 * the publisher, or keep it on purpose, which this project remembers and the Export dialog respects.
 */
function SampleActions({
  sampleKey,
  state,
  readOnly,
  onKept
}: {
  /** The detail's group, by its key (SampleContactGroup.key). */
  sampleKey: string;
  state: ProjectState;
  readOnly: boolean;
  onKept: (value: string) => void;
}) {
  // Keeping a sample on purpose is the host's to decide: a guest's keep would hide it from the guest alone.
  const role = useStore(viewRole);
  const g = sampleGroups(state).find((x) => x.key === sampleKey);
  if (!g) return null;
  const identity = reachable({ kind: 'site', field: 'identity' } as const, role, state);
  // Keeping one detail hands focus to the next one's first choice: a key still held from Keep it never makes that choice.
  return (
    <>
      {/* First: entering the detail in Site details also gives it to search engines (#4114). */}
      {g.unset && identity && (
        <button className="btn btn-sm" onClick={() => openPublisherField(g.unset!)} {...ignoreHeldKey}>
          {GO_TO_SITE_DETAILS}
        </button>
      )}
      {g.matches.length > 0 && (
        <button
          className="btn btn-sm"
          onClick={() => setState({ modal: { kind: 'find', query: g.value, sample: g.key, ...(readOnly ? {} : { replace: true }) } })}
          {...ignoreHeldKey}
        >
          {/* A project that can't be edited now (locked, or a guest's) finds it on the pages: Find and replace replaces nothing. */}
          {readOnly ? 'Find on pages…' : g.identity ? 'Replace on pages…' : 'Replace everywhere…'}
        </button>
      )}
      {g.identity && identity && (
        <button className="btn btn-sm" onClick={() => openEditorDestination(identity)} {...ignoreHeldKey}>
          {destinationLabel(identity)}
        </button>
      )}
      {/* A read-only project keeps nothing: the group's note says when it can. */}
      {!role && !readOnly && (
        <button className="btn btn-sm btn-ghost" onClick={() => (keepSamples([g.value], true), onKept(g.value))} {...ignoreHeldKey}>
          Keep it
        </button>
      )}
    </>
  );
}

/** Up to this many theme components the update can't bring onto the release installed are named in their row. */
const UPDATES_NAMED = 4;

/** What a list's Show more names its findings, by the list's key. */
const MORE_NAMES: Record<string, string> = { e: 'problems', w: 'warnings', r: 'items to review', n: 'notes' };

/** "Hero", "Hero and Text", "Hero, Text and Contact form". */
const namesText = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');

export function HealthModal() {
  const snap = useStore((s) => s.snapshot);
  // Converting a design's edited file makes code, which needs Developer mode as all code does.
  const codeEnabled = useStore((s) => !!s.settings?.developerMode);
  const runtime = useStore((s) => s.runtime);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  // A guest in another computer's live session (#1853): the host's findings, with only the ways to a fix its role
  // reaches; the website tools, and keeping a sample on purpose, are the host's.
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const pageIssue = useStore((s) => s.previewIssue);
  const frameReady = useStore((s) => s.frameReady);
  // Opened at Search & AI readiness (from the export dialog's preflight): its heading takes focus, not the summary.
  const atSeo = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'seo');
  // Or at its warnings (from the export dialog's line, when it leads with them: #4050).
  const atWarnings = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'warnings');
  // Or at its sample content (from the export dialog's line about it).
  const atSamples = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'samples');
  // Or at the first of the starter's contact details still to review (from Get started, #6855).
  const atContacts = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'contacts');
  // Or at the theme's updates (from the Components tab).
  const askedUpdates = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'updates');
  // Or at the WordPress migration scorecard (from Redirects).
  const askedMigration = useStore((s) => s.modal?.kind === 'health' && s.modal.section === 'wordpress-migration');
  // The last keep of sample content, offered back in the footer until undone, in the project it was made in.
  const sampleKeep = useStore((s) => (s.sampleKeep && s.sampleKeep.workspaceKey === s.snapshot?.workspaceKey ? s.sampleKeep : null));
  // Or the last change to the project's rules made here (#4553), or a page or entries retired from its sample content
  // (#6940), offered back in the same place. Gone once History can't
  // take it back: undone some other way, or no longer the newest step (a rule change is only ever undone as the newest).
  const ruleReceipt = useStore((s) => {
    const r = s.healthRuleReceipt;
    const now = s.snapshot;
    if (!r || !now || r.workspaceKey !== now.workspaceKey) return null;
    if (!r.entryId) return r;
    const t = { entryId: r.entryId, workspaceKey: r.workspaceKey, revision: r.revision ?? 0 };
    if (!undoAvailable(t, now)) return null;
    // Until the project's snapshot reaches the change, its History doesn't list it yet.
    if (now.revision < t.revision) return r;
    return now.history.entries.findLast((e) => e.applied)?.id === r.entryId ? r : null;
  });
  // The project's findings with the starter's sample contact details not kept on purpose, as the status bar counts them.
  const diagnostics = useStore((s) => healthDiagnostics(s.snapshot?.state, s.snapshot?.diagnostics, s.keptSamples));
  // Sample content is listed on its own, after everything that needs fixing (SampleContent).
  const samples = useMemo(() => diagnostics.filter(isSampleFinding), [diagnostics]);
  // The SEO audit reads the project as it is now, while the dialog is open.
  const projectState = snap?.state;
  // How the addresses a WordPress import found fare on the website now (#5783): none for any other project.
  const migration = useMigrationParity(projectState ?? null);
  // And what the import could not bring of its posts and pages, done and to do (#5797).
  const cleanup = useMigrationCleanup(projectState ?? null);
  const cleanupDue = cleanup.filter((r) => !r.resolved).length;
  // Its sections from another release of a first-party theme than the one installed (#4997), which offer no copy editing
  // or outlines: those the theme update brings onto it, and those it can't. Read again whenever the themes are loaded.
  const packs = useStore((s) => s.packs);
  const themeUpdates = snap?.themeUpdates;
  const components = projectState?.components;
  const themeLock = projectState?.themeLock;
  const otherRelease = useMemo(
    () => (components && themeLock && themeUpdates ? otherReleaseSections({ components, themeLock }, themeUpdates) : null),
    [components, themeLock, themeUpdates, packs] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Once for each state and day (an index listing entries by date lists others on another, #4227), worked out in the
  // project worker and shared with every other surface that reads it (#4300): none until it is ready.
  const seoReport = useSeoReport();
  const seoAudit = projectState ? (seoReport?.report.audit ?? null) : null;
  // How the search settings of what a WordPress import brought stand (#5796), read with the state its report is of, so the
  // two never disagree: the last report's until the next is ready. Undefined until the first, when the import brought any.
  const scored = !!migration;
  const migrationItems = !!projectState?.wordpressMigration?.batches.some((b) => b.items.length);
  const coverage = useMemo(
    () => (!scored || !migrationItems ? null : seoReport ? migrationSeo(seoReport.state, seoReport.report.overview) : undefined),
    [scored, migrationItems, seoReport]
  );
  // An audit finding that is also one of the project's own (an entry's picture without a description) leads to the same place.
  const seoDestinations = useMemo(
    () =>
      new Map<string, EditorDestination>(
        seoAudit?.ok ? seoAudit.findings.flatMap((f) => (f.destination ? [[diagnosticKey(f), f.destination] as const] : [])) : []
      ),
    [seoAudit]
  );
  // The project's own styles nothing uses (#5307), from the worker's walk Site styles reads too. Remove asks the engine,
  // which refuses one something has come to use since the walk.
  const usage = useProjectAnswer(tokenUsageQuery, projectState ?? null, tokenUsage, 'tokenUses');
  // Until the project as it is now has been walked, the list is the last walk's: none is removed meanwhile (UnusedStyles).
  // With the design locked (Content mode) there is nothing to do with them: none is listed, nor jumped to.
  const unusedTokens = useMemo(
    () => (projectState && usage.value && !contentModeOn(projectState) ? unusedStyles(projectState, usage.value) : []),
    [projectState, usage.value]
  );
  // Opened at the scorecard before the search audit is in, whose list then comes above it: the scorecard stays in view
  // while its heading still has the focus it opened with.
  const audited = !!seoAudit;
  useEffect(() => {
    const heading = askedMigration && bodyRef.current?.querySelector<HTMLElement>('[data-group="wordpress-migration"] h3');
    if (heading && document.activeElement === heading) heading.scrollIntoView({ block: 'start' });
  }, [askedMigration, audited]);
  const [busy, setBusy] = useState<string | null>(null);
  // How many rows each list of findings shows (#5315): a large site's findings are not all drawn as the dialog opens.
  // Counts and the summary still say every one.
  const batches = useRowBatches();
  const summaryRef = useRef<HTMLDivElement>(null);
  // A rule change's Undo, said done only once History has taken the step back; a refusal is said in its place.
  const [undoingRule, setUndoingRule] = useState(false);
  const undoRule = async (receipt: { entryId?: string; workspaceKey: string }) => {
    if (!receipt.entryId) return;
    const entryId = receipt.entryId;
    setUndoingRule(true);
    const res = await trackHistory(() => api.project.undoEntry(entryId, receipt.workspaceKey)).catch(() => null);
    setUndoingRule(false);
    if (getState().healthRuleReceipt?.entryId !== entryId) return;
    if (res?.ok) {
      setState({ healthRuleReceipt: null });
      setStatus('Change undone.');
    } else
      setState({
        healthRuleReceipt: { text: res?.error?.message ?? 'That change could not be undone.', workspaceKey: receipt.workspaceKey }
      });
    // Either way the Undo goes: focus it held carries on from the summary; focus taken elsewhere meanwhile stays there.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || !at.isConnected) summaryRef.current?.focus();
    });
  };
  // The last export's measurement as the project's rules have it (#4553): a check turned off is gone, one changed is at its level.
  const manifest = snap?.state.manifest;
  const performance = useMemo(
    () => (snap?.performance === undefined ? undefined : performanceAsRuled(snap.performance, healthRulesOf(manifest))),
    [snap?.performance, manifest]
  );
  const recoveryNote = useId();
  const cloudCopiesNote = useId();
  // The conflict being settled here: its own removal is said by this dialog, not again as a count. Any other conflict
  // appearing or clearing meanwhile is still said.
  const settling = useRef<{ path: string; before: string[] } | null>(null);
  // Reinstalling the website tools: held while asked, and a failure said beside the action, with its details closed.
  const [repair, setRepair] = useState<'asking' | { failed: string } | null>(null);
  // Retry of a save that did not finish (#3840) while it runs, and why the last one did not run when main never got to
  // try (the AI still working, the project's lock): why one that ran failed is in the save's failure (retryError).
  const [retrying, setRetrying] = useState(false);
  const [retryRefused, setRetryRefused] = useState<{ opening: string; message: string } | null>(null);
  // Marking the files of a save set aside part way as checked (#6425) while it runs.
  const [markingChecked, setMarkingChecked] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  // What the last action did, said in the footer: its row may be gone by the time it finishes. `saved`: the file whose
  // version it put under Saved copies, which the receipt leads to; `undo`: how to take it back, offered beside it.
  const [status, setStatusText] = useState('');
  const [statusSaved, setStatusSaved] = useState<string | null>(null);
  const [statusUndo, setStatusUndo] = useState<{ run: () => void } | null>(null);
  const setStatus = (text: string, then: { saved?: string | null; undo?: () => void } = {}) => {
    setStatusText(text);
    setStatusSaved(then.saved ?? null);
    setStatusUndo(then.undo ? { run: then.undo } : null);
  };
  const summaryId = useId();
  // A rule change made here (#4553) is History's newest step: an Undo offered before it (a removed component's, which
  // takes back History's newest step) would take the rule change back instead, so it goes.
  const ruleEntry = useStore((s) => s.healthRuleReceipt?.entryId);
  useEffect(() => {
    if (ruleEntry) setStatusUndo(null);
  }, [ruleEntry]);
  // Where the row just settled sat among its kind (`conflict:`, `cloud:`, `contact:`): focus carries on from the one
  // that took its place. `back`: an undone choice's row, awaited (for a moment) until it is listed again, and focused.
  const settledAt = useRef<{ rows: string; at: number; back?: { item: string; until: number } } | null>(null);
  // Give it room (#6920) while its change is being made, so it is made once.
  const givingRoom = useRef(false);
  // A newer release of the site's theme only the theme catalogue offers (#5460), to download before it can be taken.
  const catalogueRelease = useCatalogueRelease();
  // Sample content's place-keeping: the summary's way to it lands where the author left off (SampleContent sets it).
  const samplesResume = useRef<((to?: SampleSpot) => boolean) | null>(null);
  // Once the keyboard reaches a sample item's actions, the footer says how Up and Down move through them, until a keep.
  const [arrowHint, setArrowHint] = useState(false);
  const arrowHintGone = useRef(false);
  // Reviewing by keyboard: the sample Undo shows its key, F6.
  const [byKeyboard, setByKeyboard] = useState(false);
  // An Undo of the last sample item's keep: where it lands once Sample content is listed again, within its two seconds
  // and while focus stays where the Undo left it.
  const sampleBack = useRef<{ to: SampleSpot; from: Element | null } | null>(null);
  // Opened at its sample content (from Get started, or the export dialog) once the author has gone from it to rewrite an
  // item: it carries on from there (#6367), as the summary's Resume sample content does. Run after the dialog has put
  // focus on the heading, which is where it stays when there is nowhere to carry on from.
  // Opened there with no item to carry on from, before the checks above it are all in (#6783): each one that comes in
  // (contact details, Search & AI readiness) grows the list above, so the heading is brought back to the top, with the
  // start of its list below, for as long as it keeps the focus it opened with and the author hasn't scrolled.
  useEffect(() => {
    const body = bodyRef.current;
    // Back from retiring the last sample place in a dialog (#6940): with nothing left to carry on at, the footer's Undo
    // of it, and the place is passed over for good (Sample content, when listed, does both in its resume).
    const review = getState().sampleReview;
    if (atSamples && !samplesResume.current && review?.at?.retired && review.workspaceKey === getState().snapshot?.workspaceKey) {
      setState({ sampleReview: { ...review, at: { ...review.at, retired: undefined } } });
      focusRetireUndo(review.workspaceKey, getState().healthRuleReceipt?.text, document.activeElement);
    }
    if (!atSamples || samplesResume.current?.() || !body) return;
    const heading = body.querySelector<HTMLElement>('[data-group="samples"] h3');
    if (!heading) return;
    let frame = 0;
    let held = false;
    const keep = () => {
      // Not until the dialog has put focus there; once it has gone elsewhere, never again.
      if (document.activeElement !== heading) return void (held && stop());
      held = true;
      // The dialog's own scrolling is smooth: each correction lands at once, so the next never restarts an animation.
      heading.scrollIntoView({ block: 'start', behavior: 'instant' });
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(keep);
    };
    const sizes = new ResizeObserver(later);
    const watch = () => {
      [body, ...body.children].forEach((el) => sizes.observe(el));
      later();
    };
    // A group mounted or gone: watched too, and the heading put back.
    const added = new MutationObserver(watch);
    const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    const onKey = (e: KeyboardEvent) => void (scrollKeys.has(e.key) && stop());
    const onBlur = (e: FocusEvent) => void (e.target === heading && stop());
    const intents = ['wheel', 'touchstart', 'pointerdown'] as const;
    function stop() {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      added.disconnect();
      intents.forEach((t) => body!.removeEventListener(t, stop));
      body!.removeEventListener('keydown', onKey);
      body!.removeEventListener('focusout', onBlur);
    }
    watch();
    added.observe(body, { childList: true });
    intents.forEach((t) => body.addEventListener(t, stop, { passive: true }));
    body.addEventListener('keydown', onKey);
    body.addEventListener('focusout', onBlur);
    return stop;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened at the starter's contact details (#6855): the first of them, ready to act on, in whichever list has it (Review
  // before publishing until the website first goes out, Warnings after, or the level its rule gives it). Run after the
  // dialog has put focus on the summary, where it stays when none is left.
  const toFirstContact = useRef<() => void>(undefined);
  useEffect(() => {
    if (atContacts) toFirstContact.current?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // F6 goes from a sample item to the footer's Undo and back (#5886): the item it came from.
  const undoFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F6' || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const undo = document.querySelector<HTMLElement>('.health-receipt .sample-undo');
      const at = document.activeElement as HTMLElement | null;
      if (!undo || !at) return;
      if (at === undo) {
        const back = undoFrom.current?.isConnected
          ? undoFrom.current
          : bodyRef.current?.querySelector<HTMLElement>('[data-group="samples"] h3');
        if (!back) return;
        e.preventDefault();
        back.focus();
      } else if (at.closest('[data-group="samples"]')) {
        e.preventDefault();
        undoFrom.current = at;
        undo.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const sampleAt = useStore((s) => (s.sampleReview && s.sampleReview.workspaceKey === s.snapshot?.workspaceKey ? s.sampleReview.at : null));
  // A keep here says what it did and what is left (the footer's receipt): the count it was expected to leave is not said
  // again when it arrives. Anything else (an Undo, whose result depends on what was replaced since, or an edit made
  // meanwhile) is said as the count it leaves.
  const sampleKeepNow = useStore((s) => s.sampleKeep);
  const sampleActed = useRef<{ last: typeof sampleKeepNow; expect: number | null }>({ last: sampleKeepNow, expect: null });
  useEffect(() => {
    const back = sampleBack.current;
    if (!back || !samplesResume.current) return;
    sampleBack.current = null;
    // Not once its time is up, nor once the author has moved on.
    if (Date.now() < back.to.until! && document.activeElement === back.from) samplesResume.current(back.to);
  }, [samples.length]);
  useEffect(() => {
    if (!sampleKeepNow) return;
    arrowHintGone.current = true;
    setArrowHint(false);
  }, [sampleKeepNow]);
  if (sampleActed.current.last !== sampleKeepNow)
    sampleActed.current = { last: sampleKeepNow, expect: sampleKeepNow ? samples.length - sampleKeepNow.keys.length : null };
  const previewNews = useHealthAnnouncement(
    () => {
      const was = settling.current;
      if (!was) return false;
      // Quiet only when exactly the settled file left the list and nothing else about it changed.
      const now = (getState().snapshot?.conflicts ?? []).map((c) => c.path);
      const left = was.before.filter((p) => p !== was.path);
      settling.current = null;
      return now.length === left.length && left.every((p) => now.includes(p));
    },
    (count) => {
      // The first change after a keep settles it: when another change came with it, the count is said as it now is.
      const hit = sampleActed.current.expect === count;
      sampleActed.current.expect = null;
      return hit;
    }
  );
  // Opened from a status-bar item that is gone by the time the dialog closes (a preview that recovered): carry on from
  // the Project health count, which is always there. One still there (Get started's way to the sample content) takes
  // focus back itself (useDialogFocus).
  const openedFrom = useRef(document.activeElement);
  useEffect(
    () => () => {
      // Not when it closed on the way to a fix, which takes focus there (claimDialogFocus): read as it closes.
      if (dialogFocusClaimed()) return;
      requestAnimationFrame(() => {
        const from = openedFrom.current;
        if (from && from !== document.body && from.isConnected && from.checkVisibility()) return;
        if (!document.activeElement || document.activeElement === document.body)
          document.querySelector<HTMLElement>('.status-bar .problems')?.focus();
      });
    },
    []
  );
  // Where the author was in the list (#6777): the row last pressed or focused, so leaving the dialog from it (Show on
  // page, Go to Site details) lets reopening it carry on there. Closing it on purpose forgets the place.
  const closedHere = useRef(false);
  const lastAt = useRef<{ group: string; index: number; text: string; words: string; place?: string; via?: string } | null>(null);
  const resume = useStore((s) => (s.healthResume && s.healthResume.workspaceKey === s.snapshot?.workspaceKey ? s.healthResume : null));
  const hasSnap = !!snap;
  // The responsive check runs on this computer, on one of the site's pages: none in another computer's live session.
  const responsiveHere = useStore(
    (s) => !isRemoteShell(s) && !isRemoteOpening(s.snapshot?.workspaceKey) && !!s.snapshot?.state.site.pageOrder.length
  );
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    // Noted as one of a row's own actions is chosen, before it runs: an action that takes the author away closes the
    // dialog, and the place is kept then. Anything else chosen since (a fold, another list's control) forgets it.
    const note = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      // A row's own actions, and the ways to each page a repeated finding is on (`.health-places`, Search & AI's pages).
      const action = t?.closest('.health-row button:not(.health-rule-menu):not(.link-btn)');
      const row = action?.closest<HTMLElement>('.health-row');
      const group = row?.closest<HTMLElement>('[data-group]');
      lastAt.current =
        row && group?.dataset.group
          ? {
              group: group.dataset.group,
              index: [...group.querySelectorAll('.health-row')].indexOf(row),
              text: rowIdentity(row),
              words: rowWords(row),
              ...(rowPlace(row) ? { place: rowPlace(row) } : {}),
              // Which of the row's ways out it was (one page of several), to be the one focused again.
              ...(action instanceof HTMLElement ? { via: action.textContent?.trim() ?? '' } : {})
            }
          : null;
    };
    body.addEventListener('click', note, true);
    return () => body.removeEventListener('click', note, true);
  }, [hasSnap]);
  useEffect(
    () => () => {
      const at = lastAt.current;
      const workspaceKey = getState().snapshot?.workspaceKey;
      if (closedHere.current || !at || !workspaceKey) return;
      setState({ healthResume: { workspaceKey, ...at } });
    },
    []
  );
  // The words of the first item of the first list to check, which the summary's next step starts with.
  const firstKey = useRef<string | null>(null);
  const [firstWords, setFirstWords] = useState('');
  useEffect(() => {
    const key = firstKey.current;
    const row =
      key && key !== 'samples' ? bodyRef.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"] .health-row`) : null;
    setFirstWords(row ? rowWords(row) : '');
  });
  // Whether the item the author left to fix is still listed: once it isn't, carrying on starts at the one after it.
  const [resumeGone, setResumeGone] = useState(false);
  const findResumed = () => {
    if (!resume) return;
    const group = bodyRef.current?.querySelector(`[data-group="${CSS.escape(resume.group)}"]`);
    const rows = [...(group?.querySelectorAll<HTMLElement>('.health-row') ?? [])];
    // A long list shows its first rows (Show more): one not among them may still be listed further on. The responsive
    // check lists nothing while it measures, so what it finds is not known yet.
    const partial = !!group?.querySelector('.health-more') || (resume.group === 'responsive' && !rows.length);
    setResumeGone(!partial && !rows.some((r) => rowIdentity(r) === resume.text));
  };
  useEffect(findResumed);
  // Settling a problem (or removing a saved copy) removes the row holding the focused button, and one that failed may
  // have left focus nowhere: a settled file's place goes to the next file still to settle (its Compare versions), so
  // working down the list keeps its place; otherwise focus carries on from the summary, which says what is left.
  // The Search & AI readiness count too: the summary's jump to it goes once its last finding is fixed.
  const listed = [
    diagnostics.length,
    snap?.conflicts.length ?? 0,
    snap?.cloudCopies?.length ?? 0,
    // By ID: an update taken as another is offered leaves the count as it was.
    snap?.themeUpdates?.available.map((u) => u.id).join(' ') ?? '',
    // A newer release of the site's theme, offered whole (#5353).
    snap?.themeUpdates?.release?.digest ?? '',
    // And one only the theme catalogue offers, downloaded from here (#5460).
    catalogueRelease?.digest ?? '',
    otherRelease?.held.length ?? 0,
    snap?.savedCopies?.length ?? 0,
    !!snap?.saveFailure,
    runtime.state,
    !!pageIssue,
    unusedTokens.length,
    // Dismissed, the scorecard takes its Dismiss button with it.
    // Likewise an address given its redirect, its Add 301 redirect (#5795).
    !!migration,
    migration?.counts.unmapped ?? 0,
    // An item marked resolved, or put back to do, leaves the list it was in.
    cleanupDue,
    seoAudit?.ok ? seoAudit.findings.length : -1,
    // The last export's findings as the project's rules have them (#4553): one turned off takes its row with it.
    performance ? performance.report.findings.length + performance.report.pages.reduce((n, p) => n + p.findings.length, 0) : -1
  ].join();
  useEffect(() => {
    const active = document.activeElement;
    const settled = settledAt.current;
    // The dialog may already have caught the focus the settled row let go of, at the summary: the hand-off goes on.
    if (active && active !== document.body && !(settled && active === summaryRef.current)) return;
    if (settled?.back) {
      const row = bodyRef.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(settled.back.item)}"]`);
      if (!row && Date.now() < settled.back.until) return;
      if (row) {
        settledAt.current = null;
        return (row.querySelector<HTMLElement>('.health-actions button:not(:disabled)') ?? summaryRef.current)?.focus();
      }
    }
    settledAt.current = null;
    const rows = settled ? [...(bodyRef.current?.querySelectorAll<HTMLElement>(`[data-item^="${settled.rows}"]`) ?? [])] : [];
    // A button the same change disabled (updates wait on a file conflict) can't take focus: the summary does.
    const next = rows.length
      ? rows[Math.min(settled!.at, rows.length - 1)].querySelector<HTMLElement>('.health-actions button:not(:disabled)')
      : null;
    (next ?? summaryRef.current)?.focus();
  }, [listed, status, busy]);
  // A release downloaded from the catalogue row (#5460), until the project lists its update (or a later one's): focus
  // goes to that update's button then, if it was lost with the download's row (to the page, or the summary the settle
  // above gave it). Never to an older release's row, and not once the moment has passed.
  const releaseFocus = useRef<{ version: string; until: number } | null>(null);
  const [releaseFocusAsked, setReleaseFocusAsked] = useState(0);
  const listedRelease = snap?.themeUpdates?.release?.version;
  useEffect(() => {
    const want = releaseFocus.current;
    if (!want) return;
    if (Date.now() > want.until) return void (releaseFocus.current = null);
    if (!listedRelease || comparePackVersions(listedRelease, want.version) < 0) return;
    releaseFocus.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && active !== summaryRef.current) return;
    const row = bodyRef.current?.querySelector<HTMLElement>('[data-item="release"]');
    row?.querySelector<HTMLElement>('.health-actions button:not(:disabled)')?.focus();
  }, [listedRelease, releaseFocusAsked]);
  // The site's pages before and after the release offered (#6335), over this dialog while that update can be taken from
  // it: gone with the offer, once it is taken, and never back by itself with an Undo.
  const [comparing, setComparing] = useState(false);
  const comparable = !!themeUpdates?.release && !themeUpdates.release.blocked.length && !snap?.readOnly;
  useEffect(() => {
    if (!comparable) setComparing(false);
  }, [comparable]);
  // A new keep of sample content takes the footer's receipt over from what was said before it.
  useEffect(() => {
    if (sampleKeepNow) setStatus('');
  }, [sampleKeepNow]);
  if (!snap) return null;
  const st = snap.state;
  const readOnly = !!snap.readOnly;
  // Whether this computer looks after the project's website tools: never the host's project, shown to a guest.
  const maintains = !readOnly && !role;
  // The tools line describes the website tools only; a page problem is listed separately.
  const { label } = runtimeInfo(runtime, null, true);
  // Until the page itself has loaded (a restart after a failure, say), nothing is settled yet.
  const phase = runtimeInfo(runtime, pageIssue, frameReady).phase;
  const close = () => {
    closedHere.current = true;
    setState({ modal: null, healthResume: null });
  };
  /**
   * Settle a conflict. The dialog is held from the moment a choice is pressed, through `check` (the compared versions
   * read again, giving what a conversion or a merge expects to find, and a merge's file), so no other choice can start
   * meanwhile. A conversion's or a merge's refusal is the row's to show, beside its choice (`onRefused`, told whether
   * the file changed since it was compared); Keep's and Restore's are said as before.
   */
  const resolve = async (
    path: string,
    choice: ConflictChoice,
    check?: () => Promise<false | { expect?: string; content?: string }>,
    onRefused?: (message: string, changed?: boolean) => void,
    diskDeleted = false
  ) => {
    if (busy) return;
    setBusy(path);
    try {
      const checked: false | { expect?: string; content?: string } = check ? await check() : {};
      if (!checked) return;
      settling.current = { path, before: snap.conflicts.map((c) => c.path) };
      settledAt.current = { rows: 'conflict:', at: snap.conflicts.findIndex((c) => c.path === path) };
      const subject = conflictSubject(st, path);
      const held = snap.conflicts.find((c) => c.path === path);
      const deleted = held ? deletedCodeOf(st, held) : null;
      // A conversion, a merge or a removal names the opening it was chosen in; a conversion and a merge, the bytes they
      // were compared as, and a merge its file.
      const r = await api.project.resolveConflict(
        path,
        choice,
        choice === 'convert'
          ? { opening: snap.workspaceKey, ...(checked.expect ? { expect: checked.expect } : {}) }
          : choice === 'merge'
            ? { opening: snap.workspaceKey, expect: checked.expect, content: checked.content }
            : choice === 'remove'
              ? { opening: snap.workspaceKey }
              : undefined
      );
      if (!r.ok) {
        settling.current = null;
        settledAt.current = null;
        const message =
          r.message ??
          (choice === 'convert'
            ? 'The file could not be converted.'
            : choice === 'merge'
              ? 'The merged version could not be used.'
              : undefined);
        if (message && (choice === 'convert' || choice === 'merge') && onRefused) onRefused(message, r.changed);
        else if (message) toast(message, 'error');
      } else if (choice === 'convert')
        setStatus(
          r.message ??
            `${subject} is now a code component, which the component’s placements use. The edited file is also under Saved copies.`,
          { saved: path }
        );
      else if (choice === 'remove')
        // The removal is the project's latest step: Undo here takes it back, as Edit › Undo would.
        setStatus(`${deleted?.name ?? 'The component'}${deleted?.placements ? ' and its placements were' : ' was'} removed.`, {
          undo: () => {
            // Its conflict comes back with it: focus goes there once it is listed, not to whatever is first meanwhile.
            settledAt.current = { rows: 'conflict:', at: 0, back: { item: `conflict:${path}`, until: Date.now() + 3000 } };
            projectHistory('undo');
            setStatus(`${deleted?.name ?? 'The component'} is back.`);
          }
        });
      else if (deleted && choice === 'restore') setStatus(`${subject} is back, with the code SiteOrigin Studio last loaded.`);
      else if (choice === 'merge')
        setStatus(`${subject} now uses the merged version.${keptAs(r.saved ?? [])}`, { saved: r.saved?.length ? path : null });
      else
        setStatus(
          `${subject} ${
            choice !== 'keep'
              ? 'uses SiteOrigin Studio’s version again.'
              : diskDeleted && !held?.builderMissing
                ? 'stays deleted.'
                : 'now uses the file on disk.'
          }${keptAs(r.saved ?? [])}`,
          { saved: r.saved?.length ? path : null }
        );
    } catch (e) {
      settling.current = null;
      settledAt.current = null;
      if (choice === 'convert' && onRefused) onRefused(`The file could not be converted: ${(e as Error).message}`);
      else if (choice === 'merge' && onRefused) onRefused(`The merged version could not be used: ${(e as Error).message}`);
      else toast(`The conflict could not be resolved: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(null);
    }
  };
  /**
   * Take the updates listed, or `one` of them (at `at` among its rows), each at the version its row described: one its
   * theme has changed since (a release installed meanwhile) is refused, to be looked at again, never taken unseen. Focus
   * carries on from the next update once its row goes.
   */
  const updateTheme = async (one?: ThemeUpdate, at = 0) => {
    const list = one ? [one] : (snap.themeUpdates?.available ?? []);
    if (!list.length) return;
    const what = one ? withTheme(one) : plural(list.length, 'component');
    const pressed = document.activeElement;
    setBusy(one ? `theme:${one.id}` : 'theme');
    setStatus(`Updating ${what}…`);
    if (one) settledAt.current = { rows: 'update:', at };
    try {
      const r = await commitOps(
        [
          {
            type: 'theme.refresh',
            definitionIds: list.map((u) => u.id),
            expected: Object.fromEntries(list.map((u) => [u.id, { from: u.from, to: u.to }]))
          }
        ],
        one ? `Update ${one.name}` : 'Update theme components'
      );
      // Said as main answers, so a receipt given while the editor catches up (Keep it's, with its Undo) stays the newest.
      setStatus(r?.ok ? `${capitalise(what)} updated.` : '');
      // Held until the editor shows what it made (main's reply comes before its snapshot): until then its row is still
      // listed, and is not taken again. A snapshot that slow means main is busy with more than this.
      if (r?.ok) await shownAt(r.revision, r.workspaceKey, 15_000);
      // Refused, or the author has moved on while it saved: focus stays where it is.
      const now = document.activeElement;
      if (!r?.ok || (now && now !== pressed && now !== document.body && !now.closest('[data-item^="update:"]'))) settledAt.current = null;
    } catch (e) {
      settledAt.current = null;
      setStatus('');
      throw e;
    } finally {
      setBusy(null);
    }
  };
  /**
   * Move the site onto the newer release of its theme offered (#5353), as its row described it: the release it is on and
   * the one offered, and the components that update with it, each at the version listed. A release installed since, or
   * a component's update changed meanwhile, is refused, to be looked at again, never taken unseen.
   */
  const updateRelease = async () => {
    const offer = snap.themeUpdates?.release;
    if (!offer) return;
    const what = `${offer.name} ${offer.version}`;
    const pressed = document.activeElement;
    setBusy('release');
    setStatus(`Updating the site to ${what}…`);
    // Focus carries on from the first component update left once the release's row goes, as a component's does.
    settledAt.current = { rows: 'update:', at: 0 };
    try {
      const r = await commitOps(
        [themeReleaseOperation(offer)],
        `Update the site to ${what}`,
        undefined,
        // Against the project as the row described it: a change since (a style reset, say) changes what it said.
        snap.revision
      );
      const said = r?.ok ? `The site uses ${what} now.` : '';
      if (!comparing) setStatus(said);
      // Held until the editor shows what it made, as a component's update is.
      if (r?.ok) await shownAt(r.revision, r.workspaceKey, 15_000);
      // Taken from the comparison, it is said once that has gone and this dialog can be heard again.
      if (comparing) {
        if (r?.ok) setComparing(false);
        setStatus(said);
      }
      const now = document.activeElement;
      if (!r?.ok || (now && now !== pressed && now !== document.body && !now.closest('[data-item="release"]'))) settledAt.current = null;
    } catch (e) {
      settledAt.current = null;
      setStatus('');
      throw e;
    } finally {
      setBusy(null);
    }
  };
  /** The Read-only notice's Unlock…, brought into view and focused. */
  const goToUnlock = () => {
    const button = bodyRef.current?.querySelector<HTMLElement>('[data-lock] .btn');
    button?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    button?.focus({ preventScroll: true });
  };
  const unlock = async () => {
    const ok = await confirmDialog({
      title: 'Unlock this project?',
      body: 'Only unlock it once the other copy of SiteOrigin Studio has closed this project.',
      details: [
        { kind: 'risk', text: 'If both copies stay open, each can overwrite the other’s changes.' },
        { kind: 'keep', text: 'Unlocking deletes nothing.' }
      ],
      confirmLabel: 'Unlock and edit',
      cancelLabel: 'Keep read-only',
      tone: 'danger',
      icon: 'unlock'
    });
    if (ok !== true) return;
    // Unlocking reopens the project, which closes it first: what stops that is said once this dialog is gone.
    const sayDamaged = damagedReply(getState().snapshot?.workspaceKey);
    const r: Awaited<ReturnType<typeof api.project.unlock>> = await api.project
      .unlock()
      .catch((e: Error) => ({ ok: false, message: e.message }));
    if (r.damaged) {
      if (getState().modal?.kind === 'health') close();
      sayDamaged(r.damaged);
    } else if (!r.ok && r.message) toast(r.message, 'error');
    else close();
  };
  const repairTools = async () => {
    if (repair === 'asking') return;
    setRepair('asking');
    try {
      await api.project.repairDependencies();
      setRepair(null);
    } catch (e) {
      setRepair({ failed: (e as Error).message || String(e) });
    }
  };
  const retrySave = async () => {
    if (retrying) return;
    const opening = snap.workspaceKey;
    setRetrying(true);
    setRetryRefused(null);
    try {
      const r = await retryUnfinishedSave();
      if (!r.ok) setRetryRefused({ opening, message: r.message });
    } finally {
      setRetrying(false);
    }
  };
  const settlePartial = async () => {
    if (markingChecked) return;
    setMarkingChecked(true);
    try {
      const r = await api.project
        .settlePartialSave(snap.workspaceKey)
        .catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
      if (!r.ok) toast(r.message ?? 'That could not be marked as checked. Try again.', 'error');
    } finally {
      setMarkingChecked(false);
    }
  };
  // What the last attempt here was told leads (a refusal main gave without trying, for this opening alone, cleared as the
  // next attempt starts); otherwise the save's own account of its last Retry.
  const retryWhy = (retryRefused?.opening === snap.workspaceKey ? retryRefused.message : null) ?? snap.saveFailure?.retryError ?? null;
  const repairFailed =
    repair && repair !== 'asking' ? (
      <div className="health-inline-result" role="status">
        <p className="health-hint">The website tools couldn’t be reinstalled. Try again, or check the details.</p>
        <ErrorDetails text={repair.failed} />
      </div>
    ) : (
      <span className="sr-only" role="status" />
    );
  const reinstall = (text: string, kind: 'primary' | 'quiet') => (
    <button
      className={`btn btn-sm${kind === 'primary' ? ' btn-primary' : ' btn-ghost'}${repair === 'asking' ? ' running' : ''}`}
      disabled={runtime.state === 'preparing'}
      aria-disabled={repair === 'asking' || undefined}
      onClick={() => void repairTools()}
    >
      {repair === 'asking' ? <Spinner decorative /> : kind === 'quiet' && <RefreshCw aria-hidden="true" />}
      {text}
    </button>
  );

  // Conflicts are listed with their actions, so their diagnostic copies are skipped. The counts are the status bar's,
  // with what it sets apart as review before publishing counted here too.
  const listedDiagnostics = diagnostics.filter((d) => d.code !== 'CONFLICT' && !isSampleFinding(d));
  const errors = listedDiagnostics.filter((d) => d.severity === 'error');
  // What the status bar sets apart as review before publishing (#3763, #4080) is its own group here, not warnings, so the
  // warning count and headline are the status bar's.
  const { warnings, review: reviewItems } = splitWarnings(listedDiagnostics, snap);
  // Cloud drives' conflict copies (#3836), each a choice, listed with the warnings and counted with them.
  const copies = snap.cloudCopies ?? [];
  const warned = warnings.length + copies.length;
  const notes = listedDiagnostics.filter((d) => d.severity === 'info');
  const toolsFailed = runtime.state === 'error';
  const pageFailed = !!pageIssue && runtime.state === 'ready';
  const starting = !toolsFailed && (phase === 'starting' || phase === 'opening');
  // The website tools' own state (the page loading is the summary's to say).
  const toolsBusy = runtime.state === 'preparing' || runtime.state === 'starting';
  const failure = snap.saveFailure ? saveFailureNotice(snap.saveFailure, !readOnly) : null;
  const problems = errors.length + snap.conflicts.length + (toolsFailed || pageFailed ? 1 : 0) + (failure ? 1 : 0);
  // Opened at the warnings while there are some, and no problem above them it would scroll past: at the summary, which
  // leads to both, otherwise.
  const toWarnings = atWarnings && warned > 0 && problems === 0;
  const updates = snap.themeUpdates?.available ?? [];
  // Sections from another release of their theme that the update can't bring onto the one installed: listed apart, with
  // why, so the update's own list of what it leaves alone doesn't say it twice.
  const stranded = otherRelease?.held ?? [];
  const kept = (snap.themeUpdates?.kept ?? []).filter((k) => !stranded.some((h) => h.id === k.id));
  // A newer release of the site's own theme, offered whole, with its components (#5353).
  const release = snap.themeUpdates?.release;
  const updatesListed = updates.length + stranded.length + (release ? 1 : 0) + (catalogueRelease ? 1 : 0);
  // Opened at them (the Components tab's link) while the group lists any, its sections from another release included.
  const atUpdates = askedUpdates && updatesListed > 0;
  const atMigration = askedMigration && !!migration;
  // Two themes' "Hero split" read the same, so a component says its theme once the site mixes themes (#3802).
  const withTheme = (c: { id: string; name: string }) => {
    const def = projectState?.components[c.id];
    const src = projectState && def ? themeToName(projectState, def) : undefined;
    return src ? `${c.name} (${src.removed ? `${src.name}, theme not installed` : src.name})` : c.name;
  };
  const saved = snap.savedCopies ?? [];
  const seoFindings = seoAudit?.ok ? seoAudit.findings : [];
  const seoDue = seoFindings.filter(needsFixing);
  // Search & AI readiness is still being worked out (#4300): nothing is said to check out until it is.
  const seoPending = !!projectState && !seoAudit;
  // Nor once it couldn't be worked out: a check that failed found nothing, which is not the same as finding nothing
  // wrong, so the summary never gives the all-clear over it and says it in its own line.
  const seoFailed = !!seoAudit && !seoAudit.ok;
  const seoUnchecked = seoFailed ? ' Search and AI readiness couldn’t be checked.' : '';
  const perfWarnings = performanceWarnings(performance ?? null);
  // The last export's warnings are checked before publishing while they still measure the project; once it has changed
  // since, the report is for reference until it is measured again.
  const perfStale = !!snap.performance?.stale;
  const perfDue = perfStale ? 0 : perfWarnings;
  // Something to look at before the website goes out, though nothing in the project is wrong: the SEO audit's warnings,
  // the starter's contact details, its sample content, the last export's performance warnings, and the old WordPress site's
  // addresses that lead nowhere, with what its import could not bring.
  const migrationDue = (migration?.counts.unmapped ?? 0) + cleanupDue;
  const beforePublishing = seoDue.length > 0 || samples.length > 0 || reviewItems.length > 0 || perfDue > 0 || migrationDue > 0;
  const toCheck = [seoDue.length, samples.length, reviewItems.length, perfDue, migrationDue].filter((n) => n > 0).length;
  const checkBelow = beforePublishing ? ` Check ${toCheck === 1 ? 'the list' : 'the lists'} below before you publish.` : '';
  // What visitors would meet that the starter put there (its contact details, its sample content, an empty Home page):
  // said in so many words, since nothing in the project is wrong but the website isn't ready for them yet.
  const visitorsSee = visitorsWouldSee(reviewItems, samples.length);
  // Green only once there is nothing left to check: lists still to review, or a Search & AI check not yet done or not
  // able to run, take a neutral face rather than a tick (#6777).
  const tone = problems ? 'danger' : warned ? 'warn' : starting ? 'busy' : beforePublishing || seoPending || seoFailed ? 'review' : 'ok';
  // The headline answers whether anything is wrong; how many of each is said once, by the Go to buttons (or the one
  // list's heading), never again here. With things still to review, it says only that none of them blocks publishing:
  // the checks are advisory, and "no problems" would read as ready for visitors.
  const headline = problems
    ? problems === 1
      ? 'One problem to fix'
      : 'Problems to fix'
    : warned
      ? warned === 1
        ? 'One warning to check'
        : 'Warnings to check'
      : starting || seoPending
        ? 'No problems so far'
        : beforePublishing || seoFailed
          ? 'No blocking problems'
          : 'No problems found';
  // With problems, the lists' order says where to start: the line says only that there is more after them. A failed
  // Search & AI check is said behind them too, so problems or warnings never hide that it found nothing.
  const guidance = problems
    ? warned || beforePublishing
      ? `Fix the problems first, then check the rest before you publish.${seoUnchecked}`
      : seoUnchecked.trim()
    : warned
      ? beforePublishing
        ? `Check the warnings first, then the rest before you publish.${seoUnchecked}`
        : `Worth checking before you publish.${seoUnchecked}`
      : starting
        ? 'The preview is still starting. This list updates once it’s running.'
        : seoPending && !beforePublishing
          ? 'Search and AI readiness is still being checked. This list updates once it’s done.'
          : phase === 'unavailable'
            ? `The preview can’t run here: ${runtime.state === 'unavailable' ? runtime.message : ''}${checkBelow}${seoUnchecked}`
            : phase === 'stopped'
              ? `The preview is paused; it starts again when you edit a page.${checkBelow}${seoUnchecked}`
              : beforePublishing
                ? `${visitorsSee ? `${visitorsSee} ` : ''}${checkBelow.trim()}${seoUnchecked}`
                : seoFailed
                  ? seoUnchecked.trim()
                  : updatesListed || saved.length || seoFindings.length || perfStale
                    ? `Everything below is optional${notes.length ? ', or for your information' : ''}.`
                    : notes.length
                      ? `${notes.length === 1 ? 'A note below is' : 'The notes below are'} for your information.`
                      : 'Every page, component and style in this project checks out.';
  // What to fix or check before publishing, in the order the lists have it: the first is the summary's next step.
  // A check that couldn't run (Search & AI's) is still one to go to, with no count.
  const checks: Array<{ key: string; label: string; count: number | null }> = [
    { key: 'problems', label: 'Problems', count: problems },
    { key: 'warnings', label: 'Warnings', count: warned },
    { key: 'review', label: 'Review before publishing', count: reviewItems.length },
    { key: 'seo', label: 'Search & AI', count: seoFailed ? null : seoDue.length },
    { key: 'performance', label: 'Performance', count: perfDue },
    // Once the author has gone from it to rewrite an item, it carries on from there, and says so.
    {
      key: 'samples',
      label:
        sampleAt &&
        (sampleAt.placeIndex !== undefined || samples.some((d) => (d.owner ? `${d.owner.kind}:${d.owner.id}` : 'site') === sampleAt.area))
          ? 'Resume sample content'
          : 'Sample content',
      count: samples.length
    },
    { key: 'wordpress-migration', label: 'WordPress migration', count: migrationDue }
  ].filter((j) => j.count !== 0);
  /** To a list's heading; Sample content's, unless asked to carry on where its review left off. */
  const jumpTo = (key: string, resumeSamples = true) => {
    if (resumeSamples && key === 'samples' && samplesResume.current?.()) return;
    // A section with no heading of its own (the checks turned off, a fold) is gone to by its first control.
    const heading = bodyRef.current?.querySelector<HTMLElement>(
      key === 'conflicts'
        ? '[data-anchor="conflicts"]'
        : `[data-group="${key}"] h3, [data-group="${key}"] summary, [data-group="${key}"] button`
    );
    heading?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    heading?.focus({ preventScroll: true });
  };

  // The overview (#6777): every section listed, by whom it is for, in the order the list has them. What visitors will
  // meet comes first, with what to fix or check counted; then the checks the author runs or reads when they choose to;
  // then what keeps this copy of the project well. Only sections that are listed are offered.
  const seoListed = !!seoAudit && !!projectState;
  const sampleLabel = checks.find((c) => c.key === 'samples')?.label ?? 'Sample content';
  const visitorItems: HealthNavItem[] = [
    ...(problems > 0
      ? [{ key: 'problems', label: 'Problems', count: problems, tone: 'danger' as const, icon: <CircleAlert aria-hidden="true" /> }]
      : []),
    ...(warned > 0
      ? [{ key: 'warnings', label: 'Warnings', count: warned, tone: 'warn' as const, icon: <TriangleAlert aria-hidden="true" /> }]
      : []),
    ...(reviewItems.length > 0
      ? [{ key: 'review', label: 'Review before publishing', count: reviewItems.length, icon: <SquarePen aria-hidden="true" /> }]
      : []),
    ...(seoListed
      ? [
          {
            key: 'seo',
            label: 'Search & AI',
            // What to fix when there is any, else its notes, as its heading counts them.
            count: seoFailed ? null : seoDue.length || seoFindings.length,
            tone: seoDue.length ? ('warn' as const) : undefined,
            icon: <Search aria-hidden="true" />
          }
        ]
      : []),
    ...(samples.length > 0
      ? [{ key: 'samples', label: 'Sample content', count: samples.length, icon: <Shapes aria-hidden="true" /> }]
      : []),
    ...(migration
      ? [
          {
            key: 'wordpress-migration',
            label: 'WordPress migration',
            count: migrationDue || null,
            icon: <ArrowRightLeft aria-hidden="true" />
          }
        ]
      : []),
    ...(notes.length > 0 ? [{ key: 'notes', label: 'Notes', count: notes.length, icon: <Info aria-hidden="true" /> }] : [])
  ];
  const onDemandItems: HealthNavItem[] = [
    ...(responsiveHere ? [{ key: 'responsive', label: 'Responsive layout', icon: <MonitorSmartphone aria-hidden="true" /> }] : []),
    ...(performance !== undefined
      ? [
          {
            key: 'performance',
            label: 'Performance',
            count: perfDue,
            tone: perfDue ? ('warn' as const) : undefined,
            icon: <Gauge aria-hidden="true" />
          }
        ]
      : [])
  ];
  const projectItems: HealthNavItem[] = [
    ...(unusedTokens.length > 0
      ? [{ key: 'unused-styles', label: 'Unused styles', count: unusedTokens.length, icon: <Palette aria-hidden="true" /> }]
      : []),
    ...(updatesListed > 0 ? [{ key: 'updates', label: 'Updates', count: updatesListed, icon: <RefreshCw aria-hidden="true" /> }] : []),
    ...(saved.length > 0 ? [{ key: 'saved', label: 'Saved copies', count: saved.length, icon: <Copy aria-hidden="true" /> }] : []),
    ...(snap.repairFolders?.length
      ? [{ key: 'repairs', label: 'Folders to repair', count: snap.repairFolders.length, icon: <FolderX aria-hidden="true" /> }]
      : []),
    ...(snap.backup && !snap.backup.checking && !role
      ? [{ key: 'backup', label: 'Backup', icon: <HardDriveDownload aria-hidden="true" /> }]
      : []),
    ...(toolsFailed ? [] : [{ key: 'tools', label: 'Website tools', icon: <Wrench aria-hidden="true" /> }]),
    // Shown in the overview only while the list has them (HealthNav leaves out a section with nothing in it).
    ...(codeEnabled && !isRemoteOpening(snap.workspaceKey)
      ? [{ key: 'packages', label: 'Packages', icon: <Package aria-hidden="true" /> }]
      : []),
    { key: 'turned-off', label: 'Checks turned off', icon: <EyeOff aria-hidden="true" /> }
  ];
  const navGroups: HealthNavGroup[] = [
    { title: 'What visitors will meet', items: visitorItems, empty: starting || seoPending ? undefined : 'Nothing to fix' },
    { title: 'Checks to run', items: onDemandItems },
    { title: 'Project upkeep', items: projectItems }
  ];
  // The one thing to do next (#6777): carry on where the author left off, or else the first list to fix or check, with
  // what comes after it said in a line. With nothing to fix, the check worth running before publishing.
  const resumeItem = resume ? [...visitorItems, ...onDemandItems, ...projectItems].find((i) => i.key === resume.group) : undefined;
  const sampleContacts = reviewItems.length > 0 && reviewItems.every((d) => !!sampleKeyOf(d));
  const firstCheck = checks[0];
  firstKey.current = firstCheck?.key ?? null;
  const nextLabel = !firstCheck
    ? null
    : firstCheck.key === 'problems'
      ? problems === 1
        ? 'Fix the problem'
        : 'Fix the problems'
      : firstCheck.key === 'warnings'
        ? warned === 1
          ? 'Check the warning'
          : 'Check the warnings'
        : firstCheck.key === 'review'
          ? sampleContacts
            ? 'Review the contact details'
            : 'Review before publishing'
          : firstCheck.key === 'seo'
            ? 'Check Search & AI'
            : firstCheck.key === 'performance'
              ? 'Check performance'
              : firstCheck.key === 'samples'
                ? sampleLabel === 'Resume sample content'
                  ? sampleLabel
                  : 'Review sample content'
                : 'Check the WordPress migration';
  const laterWords = (c: { key: string; count: number | null }) => {
    const n = c.count ?? 0;
    if (!n) return '';
    switch (c.key) {
      case 'warnings':
        return plural(n, 'warning');
      case 'review':
        return sampleContacts ? plural(n, 'contact detail') : `${plural(n, 'item')} to review`;
      case 'seo':
        return plural(n, 'Search & AI finding');
      case 'performance':
        return plural(n, 'performance warning');
      case 'samples':
        return plural(n, 'sample item');
      case 'wordpress-migration':
        return plural(n, 'WordPress migration item');
      default:
        return '';
    }
  };
  // Back after leaving to fix something: carry on there, unless a problem has been found since, which comes first.
  // A list with nothing left to act on (Search & AI down to its optional notes) is done with: the next check comes first.
  const resumeOpen = !!resume && !!resumeItem && (resume.group !== 'seo' || seoDue.length > 0);
  const resumeActive = resumeOpen && !(problems > 0 && resume!.group !== 'problems');
  const settledPhase = !starting && phase !== 'unavailable' && phase !== 'stopped';
  const later = checks
    .filter((c) => (resumeActive ? c.key !== resume!.group : c !== firstCheck))
    .map(laterWords)
    .filter(Boolean);
  const laterList = later.length === 1 ? later[0] : `${later.slice(0, -1).join(', ')} and ${later[later.length - 1]}`;
  const leadIsItem = resumeActive || (!!firstCheck && !!firstWords);
  const lead = resumeActive
    ? resumeGone
      ? 'What you went to fix is no longer listed, so carry on with the next one.'
      : resume!.place && ['problems', 'warnings', 'notes'].includes(resume!.group)
        ? `You went to fix this on the ${resume!.place}: ${resume!.words}`
        : `You went to fix this: ${resume!.words}`
    : firstCheck && firstWords
      ? firstCheck.key === 'review' && sampleContacts
        ? `${firstWords} came with the starter and is still on the website, so visitors who use it reach no one.`
        : firstWords
      : firstCheck && settledPhase && !problems && !warned && visitorsSee
        ? visitorsSee
        : guidance;
  // What comes after the next step, said once: never again when the lead is already the summary's guidance.
  const after =
    lead === guidance || !settledPhase
      ? ''
      : later.length
        ? `After that, review ${laterList} before you publish.${seoUnchecked}`
        : seoUnchecked.trim();
  /**
   * Take the author to a row from the summary: brought into view, its meaningful action focused, and marked as where they
   * have arrived (a tint and ring) until they move on, since a row already in view would otherwise give no sign.
   */
  const arrive = (row: HTMLElement, action?: HTMLElement, opening = false) => {
    const still = opening || matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ block: 'center', behavior: still ? 'instant' : 'smooth' });
    (action ?? rowAction(row) ?? row.closest('[data-group]')?.querySelector<HTMLElement>('h3'))?.focus({
      preventScroll: true,
      focusVisible: true
    });
    for (const was of bodyRef.current?.querySelectorAll('.health-row.arrived') ?? []) was.classList.remove('arrived');
    row.classList.add('arrived');
    const leave = (e: Event) => {
      if (e.type === 'focusout' && row.contains((e as FocusEvent).relatedTarget as Node | null)) return;
      row.classList.remove('arrived');
      row.removeEventListener('focusout', leave);
      bodyRef.current?.removeEventListener('wheel', leave);
    };
    row.addEventListener('focusout', leave);
    bodyRef.current?.addEventListener('wheel', leave, { passive: true, once: true });
  };
  toFirstContact.current = () => {
    const row = bodyRef.current?.querySelector<HTMLElement>('[data-item^="contact:"]');
    if (row) arrive(row, undefined, true);
  };
  /** The next step: the list's first item, its first action focused; a list with no actions in reach, its heading. */
  const startAt = (key: string) => {
    if (key === 'samples' && samplesResume.current?.()) return;
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"] .health-row`);
    if (!row || !rowAction(row)) return jumpTo(key);
    arrive(row);
  };
  const carryOn = (r: NonNullable<typeof resume>, tries = 0) => {
    setState({ healthResume: null });
    if (r.group === 'samples' && samplesResume.current?.()) return;
    const group = bodyRef.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(r.group)}"]`);
    const rows = [...(group?.querySelectorAll<HTMLElement>('.health-row') ?? [])];
    // The row in the same place first: in some lists several say the same (two pages of one title).
    const found = [rows[r.index], ...rows].find((x) => x && rowIdentity(x) === r.text);
    // Further down a long list than it first shows: its rows are shown a batch at a time until the item, or its place,
    // is among them.
    const more = [...(group?.querySelectorAll<HTMLElement>('.health-more button') ?? [])].find((b) => !b.closest('.health-row'));
    if (!found && more && rows.length <= r.index && tries < 200) {
      more.click();
      return void requestAnimationFrame(() => carryOn(r, tries + 1));
    }
    const row = found ?? rows[Math.min(r.index, rows.length - 1)];
    if (!row) return jumpTo(r.group);
    // The way out the author took, when the row is still the one they left from: one page of several, say.
    const via =
      found && r.via ? [...row.querySelectorAll<HTMLElement>('button:not(:disabled)')].find((b) => b.textContent?.trim() === r.via) : null;
    arrive(row, via ?? undefined);
  };

  /** The saved copy a receipt is about, its newest for that file: its row's first action, or the list's heading. */
  const showSaved = (path: string) => {
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-item="saved:${CSS.escape(path)}"]`);
    if (!row) return jumpTo('saved');
    row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    row.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  };
  /**
   * A starter contact detail kept on purpose: its row goes, focus carries on from the next one, and the receipt offers
   * it back (to the same place in the list) until the next thing done here.
   */
  const keptContact = (value: string) => {
    const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-item^="contact:"]') ?? [])];
    const at = rows.findIndex((r) => r.contains(document.activeElement));
    if (at >= 0) settledAt.current = { rows: 'contact:', at };
    setStatus(`${value} is kept as you chose.`, {
      undo: () => {
        keepSamples([value], false);
        if (at >= 0) settledAt.current = { rows: 'contact:', at };
        setStatus(`${value} is back on the list to review.`);
      }
    });
  };

  /**
   * The library image a picture with no description shows when no field of its own holds it (a card showing its page's
   * sharing image, #4270): it is opened in Assets, where its suggested alt text is written.
   */
  const pictureOf = (d: Diagnostic): string | null =>
    // Assets is the host's in a live session: a guest is shown the card on the page instead.
    !role && d.code === 'ALT_MISSING' && !d.at && d.assetId && Object.hasOwn(st.assets.assets, d.assetId) ? d.assetId : null;
  /** The element an item's row would show on the page: only when nothing else (Assets, the outline, a setting) fixes it. */
  const elementOf = (d: Diagnostic): ElementRef | null => {
    if (d.code === 'ASSET_FILE_MISSING' && d.owner?.kind === 'asset') return null;
    if (pictureOf(d)) return null;
    if (headingOutlineOf(d, role, st)) return null;
    if (reachable(destinationForDiagnostic(st, d) ?? seoDestinations.get(diagnosticKey(d)), role, st)) return null;
    return reachableTarget(diagnosticTarget(st, d), role, st);
  };
  /** Fix with AI for a warning the AI can settle, about `places` elements of its page when they are listed as one. */
  const aiFix = (d: Diagnostic, places = 1) =>
    // A design change Content mode refuses, from the AI as from Give it room.
    !(d.code === 'CONTAINER_COLLAPSE' && contentMode(snap)) && offeredFix(offersAi, role, () => diagnosticHandoff(st, d, places)) ? (
      <AiHandoffButton label="Fix with AI" request={() => diagnosticHandoff(getState().snapshot?.state ?? st, d, places)} />
    ) : null;
  /** The change that gives a squeezed box its room (#6920), when it can be changed here. */
  const roomOps = (d: Diagnostic, state: ProjectState): EditOperation[] | null =>
    readOnly ||
    contentMode(snap) ||
    !d.owner ||
    (role && !(canEditOperation(role, 'node.setStyle') && guestReachesOwner(state, d.owner, d.nodeId)))
      ? null
      : containerCollapseFix(state, d);
  /** Give it room, for a box that can squeeze its text out, or every one of several that can be: one change, undone as one. */
  const roomFix = (ds: Diagnostic[], unit?: string) => {
    if (ds[0].code !== 'CONTAINER_COLLAPSE' || !ds.some((d) => roomOps(d, st))) return null;
    const give = async () => {
      const now = getState().snapshot;
      if (givingRoom.current || !now || now.workspaceKey !== snap.workspaceKey) return;
      const fixes = ds.map((d) => roomOps(d, now.state)).filter((ops) => ops !== null);
      if (!fixes.length) return;
      givingRoom.current = true;
      // Read before the change, which takes the row away: focus carries on from the one in its place.
      const rows = unit ? unit.slice(0, unit.lastIndexOf(':') + 1) : '';
      const at = unit
        ? [...(bodyRef.current?.querySelectorAll<HTMLElement>(`[data-item^="${rows}"]`) ?? [])].findIndex((el) => el.dataset.item === unit)
        : -1;
      if (at >= 0) settledAt.current = { rows, at };
      const undoing = 'Undoing…';
      const many = fixes.length > 1;
      try {
        const made = await commitWithUndo(
          fixes.flat(),
          many ? `Give ${fixes.length} boxes room` : 'Give a box room',
          {
            done: many ? `${fixes.length} boxes now take the room around them.` : 'The box now takes the room around it.',
            undone: 'Change undone.'
          },
          (text, undo) => {
            // An Undo refused brings no row back to wait for.
            if (!undo && text !== undoing && text !== 'Change undone.') settledAt.current = null;
            setStatus(text, { undo });
          },
          () => {
            if (unit && at >= 0) settledAt.current = { rows, at, back: { item: unit, until: Date.now() + 3000 } };
          },
          now.revision
        );
        if (!made) settledAt.current = null;
      } finally {
        givingRoom.current = false;
      }
    };
    return (
      <button className="btn btn-sm" onClick={() => void give()}>
        {ds.length > 1 ? 'Give them room' : 'Give it room'}
      </button>
    );
  };
  /**
   * One item's row. `review`: listed under Review before publishing (#3763), in neutral ink with the review mark rather
   * than as a warning, and a starter contact detail said by its value and where it is: the group says once why.
   */
  const diagnosticRow = (d: Diagnostic, i: number, rest?: string, review = false, unit?: string) => {
    // An image whose files are missing keeps its uses: say how many, and open it where it can be fixed. A file too
    // large for fast pages is opened there too, to be replaced, and an image with AI's alt text to be checked (#4263).
    const missing = d.code === 'ASSET_FILE_MISSING';
    const asset =
      (missing || d.code === 'ASSET_PIXEL_LIMIT' || d.code === 'ASSET_LARGE' || d.code === ASSET_ALT_UNCHECKED) && d.owner?.kind === 'asset'
        ? d.owner.id
        : pictureOf(d);
    const uses = asset ? (snap.assetUsage[asset] ?? 0) : 0;
    // A page's heading outline is reviewed (and fixed) in its outline, beside the page.
    const outlinePage = headingOutlineOf(d, role, st);
    // A page with nothing on it has no element to show: the page itself is opened.
    const blankPage = d.code === 'PAGE_EMPTY' && d.owner?.kind === 'page' ? d.owner.id : null;
    // A code component that breaks prerendering (#2823): its code, for whoever may edit code here.
    const code =
      d.code === 'CODE_BROWSER_GLOBAL' &&
      d.owner?.kind === 'component' &&
      !role &&
      codeEnabled &&
      !readOnly &&
      Object.hasOwn(st.components, d.owner.id)
        ? d.owner.id
        : null;
    // What a code component renders (#4555): its code at that line, for whoever may edit code here. Otherwise the
    // element that shows it, as for any other finding.
    const line =
      d.codeLocation && !role && codeEnabled && !readOnly && Object.hasOwn(st.components, d.codeLocation.definitionId)
        ? d.codeLocation
        : null;
    // A sample contact detail from the starter: replaced everywhere at once, changed in Site settings, or kept.
    const sample = sampleKeyOf(d);
    // A form's settings or a site setting: opened where it is fixed, as an export's notes do.
    const dest =
      asset || outlinePage || code || line
        ? null
        : reachable(destinationForDiagnostic(st, d) ?? seoDestinations.get(diagnosticKey(d)), role, st);
    const target = asset || outlinePage || line || dest ? null : reachableTarget(diagnosticTarget(st, d), role, st);
    const lead = rest === undefined ? assetLead(st, d) : null;
    // A link to a section hidden where the link shows: the section too, as either one can be changed (#6028).
    const related = reachableTarget(relatedTarget(st, d), role, st);
    const open = sample ? (
      <SampleActions sampleKey={sample} state={st} readOnly={readOnly} onKept={keptContact} />
    ) : asset ? (
      // Assets is the host's in a live session.
      role ? undefined : (
        <button className="btn btn-sm" onClick={() => openAsset(asset)}>
          Open in Assets
        </button>
      )
    ) : outlinePage ? (
      <button className="btn btn-sm" onClick={() => showHeadings(outlinePage, d)}>
        Show headings
      </button>
    ) : blankPage ? (
      <button className="btn btn-sm" onClick={() => showPage(blankPage)}>
        Open page
      </button>
    ) : code ? (
      <button className="btn btn-sm" onClick={() => setState({ modal: { kind: 'source', definitionId: code } })}>
        Edit code
      </button>
    ) : line ? (
      <button
        className="btn btn-sm"
        onClick={() => setState({ modal: { kind: 'code-workspace', component: line.definitionId, line: line.line, column: line.column } })}
      >
        Edit code
      </button>
    ) : dest ? (
      <button className="btn btn-sm" onClick={() => openEditorDestination(dest)}>
        {destinationLabel(dest)}
      </button>
    ) : target ? (
      <button className="btn btn-sm" onClick={() => showElement(target)}>
        Show on page
      </button>
    ) : undefined;
    // An image with no alt text that a field holds is described here, for where it sits (#4270), in place of the chat.
    // A live session's guest has no describer of its own: the host's AI is offered as before.
    const altField = d.code === 'ALT_MISSING' && !role ? diagnosticAltField(st, d) : null;
    // Each image with no alt text is known by its picture and its name (#5908), for a guest too, not as the same sentence.
    // One with no field of its own (a card showing its page's sharing image) is known by its library picture.
    const pictured = d.code === 'ALT_MISSING' ? (altField ?? diagnosticAltField(st, d)) : null;
    const pictureId =
      typeof pictured?.alt?.image?.assetId === 'string'
        ? pictured.alt.image.assetId
        : d.code === 'ALT_MISSING' && d.assetId && Object.hasOwn(st.assets.assets, d.assetId)
          ? d.assetId
          : null;
    const fix = altField ? null : (roomFix([d], unit) ?? aiFix(d));
    const contact = review && sample ? sampleGroups(st).find((g) => g.key === sample) : undefined;
    // A row describing its image is known by the field, not its place in the list: another row going leaves it running.
    const key = sample
      ? d.site
      : altField || d.formerPageId
        ? `${d.code}:${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}:${d.nodeId ?? ''}:${JSON.stringify(d.at ?? d.site ?? null)}`
        : `${d.code}:${d.owner?.id ?? ''}:${d.nodeId ?? ''}:${i}`;
    // A link a redesign left going nowhere (#5933) is given another page here, by the host: focus carries on to the next.
    const relink = d.formerPageId && !role && !readOnly ? `relink:${d.owner?.id ?? ''}:${d.site ?? ''}` : undefined;
    // Its place is read before the change, which can take the row away before the reply does.
    const relinking = () => {
      const rows = [...(bodyRef.current?.querySelectorAll<HTMLElement>('[data-item^="relink:"]') ?? [])];
      const at = rows.findIndex((el) => el.dataset.item === relink);
      settledAt.current = { rows: 'relink:', at: Math.max(0, at) };
      return () => void (settledAt.current = null);
    };
    const relinked = (text: string, r: { entryId?: string; revision: number; workspaceKey: string }) => {
      const undo = undoAction(r);
      setStatus(text, undo ? { undo: () => (setStatus(''), undo.run()) } : {});
    };
    const row = (ai?: RowAltWriter) => (
      <HealthRow
        key={key}
        item={sample ? `contact:${sample}` : (relink ?? unit)}
        rule={d}
        tone={review ? 'quiet' : d.severity === 'error' ? 'danger' : d.severity === 'warning' ? 'warn' : 'quiet'}
        icon={review ? <SquarePen /> : d.severity === 'error' ? <CircleAlert /> : d.severity === 'warning' ? <TriangleAlert /> : <Info />}
        picture={
          pictured || pictureId ? (
            <Thumb a={pictureId && Object.hasOwn(st.assets.assets, pictureId) ? st.assets.assets[pictureId] : null} devUrl={devUrl} />
          ) : undefined
        }
        actions={
          fix || ai?.action || related ? (
            <>
              {open}
              {related && (
                <button className="btn btn-sm" onClick={() => showElement(related, d.related?.entryId)}>
                  Show section
                </button>
              )}
              {fix}
              {ai?.action}
            </>
          ) : (
            open
          )
        }
        details={relink ? <FormerLinkFix state={st} d={d} formerId={d.formerPageId!} onStart={relinking} onFixed={relinked} /> : ai?.panel}
      >
        {review && <span className="sr-only">To review: </span>}
        {!pictured && pictureId ? (
          <>
            <span className="health-picture-name">{altName(st, { label: '', assetId: pictureId })}</span>
            {/* With no field of its own, where it is shown is the warning's to say ("the “Kitchens” card shows…"). */}
            <span className="health-picture-line">{d.message}</span>
          </>
        ) : pictured ? (
          <>
            <span className="health-picture-name">
              {altName(st, { label: pictured.label.replace(/ › Alt text$/, ''), assetId: pictureId })}
            </span>
            <span className="health-picture-line">
              <span className="health-picture-state">No alt text</span> in {pictured.section}
            </span>
          </>
        ) : contact ? (
          <>
            <strong>{contact.value}</strong>
            <span className="health-hint">
              <Facts>
                {contact.label}
                {sampleWhere(contact)}
              </Facts>
            </span>
          </>
        ) : rest !== undefined ? (
          rest
        ) : lead ? (
          <>
            <strong>{lead.lead}</strong>
            {lead.rest}
          </>
        ) : (
          d.message
        )}
        {asset && missing && (
          <>
            {' '}
            {uses
              ? `It is used ${uses === 1 ? 'once' : uses === 2 ? 'twice' : `${uses} times`}, and every use is kept.`
              : 'Nothing uses it.'}
          </>
        )}
        {ai?.held && <span className="health-hint">{ai.held}</span>}
      </HealthRow>
    );
    if (altField)
      return (
        <AltRowWriter
          key={key}
          find={(s) => diagnosticAltField(s, d)}
          name={(f) =>
            `${altName(st, { label: f.label.replace(/ › Alt text$/, ''), assetId: typeof f.alt?.image?.assetId === 'string' ? f.alt.image.assetId : null })} on ${f.where}`
          }
        >
          {(ai) => row(ai)}
        </AltRowWriter>
      );
    return row();
  };
  /**
   * The same item said about several elements of one page (three sections' "Start a project" buttons, say): one row,
   * with the sections it is in, each leading to its own element. Read as one thing to fix in several places, not as
   * several things.
   */
  const repeatedRow = (items: { d: Diagnostic; i: number }[], rest?: string, review = false, unit?: string) => {
    const first = items[0].d;
    const targets = items.map(({ d }) => elementOf(d)!);
    // Each list numbers its items from the first, so the list is part of the row's name.
    const rowId = `${recoveryNote}-${review ? 'review' : first.severity}-r${items[0].i}`;
    const names = targets.map((t) => {
      const crumbs = breadcrumb(st, t!);
      return (crumbs[1] ?? crumbs[crumbs.length - 1]).label;
    });
    // Sections with the same name are told apart by their order on the page.
    const labels = names.map((n, k) =>
      names.filter((m) => m === n).length > 1 ? `${n} ${names.slice(0, k + 1).filter((m) => m === n).length}` : n
    );
    return (
      <HealthRow
        key={`${first.code}:${first.owner?.id ?? ''}:${items[0].i}:x${items.length}`}
        item={unit}
        rule={first}
        tone={review ? 'quiet' : first.severity === 'error' ? 'danger' : first.severity === 'warning' ? 'warn' : 'quiet'}
        icon={
          review ? (
            <SquarePen />
          ) : first.severity === 'error' ? (
            <CircleAlert />
          ) : first.severity === 'warning' ? (
            <TriangleAlert />
          ) : (
            <Info />
          )
        }
        actions={
          roomFix(
            items.map(({ d }) => d),
            unit
          ) ??
          aiFix(first, items.length) ??
          undefined
        }
        details={
          <div className="health-places" role="group" aria-labelledby={`${rowId} ${rowId}-p`}>
            <span className="health-places-label" id={`${rowId}-p`}>
              In {items.length} places
            </span>
            {/* One finding on a great many elements lists its first places, and the rest on request (#5315). */}
            {targets.slice(0, batches.limit(`places:${rowId}`)).map((t, k) => (
              <button key={k} className="btn btn-sm" aria-label={`Show ${labels[k]} on the page`} onClick={() => showElement(t!)}>
                {labels[k]}
              </button>
            ))}
            {targets.length > batches.limit(`places:${rowId}`) && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  const from = batches.limit(`places:${rowId}`);
                  batches.more(
                    `places:${rowId}`,
                    () => document.getElementById(`${rowId}-p`)?.parentElement?.querySelectorAll('button')[from]
                  );
                }}
              >
                Show more places{' '}
                <span className="health-more-count">
                  {batches.limit(`places:${rowId}`)} of {targets.length} shown
                </span>
              </button>
            )}
          </div>
        }
      >
        <span id={rowId}>{rest ?? first.message}</span>
      </HealthRow>
    );
  };
  type Entry = { d: Diagnostic; i: number; rest?: string };
  /**
   * Items in their order, those saying exactly the same thing collected into one row: each returned list of items is
   * one row.
   */
  const collected = (entries: Entry[]): { items: Entry[]; count: number }[] => {
    const groups = new Map<string, Entry[]>();
    for (const e of entries) {
      const key = `${e.d.code}\n${e.d.owner?.kind ?? ''}:${e.d.owner?.id ?? ''}\n${e.rest ?? e.d.message}`;
      const group = groups.get(key);
      if (group) group.push(e);
      else groups.set(key, [e]);
    }
    // Collected only when every one leads to an element; anything else is listed as it is, one row each. Several said
    // about the same element are one place, so the row offers one way to each element.
    return [...groups.values()].flatMap((g) => {
      if (g.length < 2 || !g.every((e) => elementOf(e.d))) return g.map((e) => ({ items: [e], count: 1 }));
      const seen = new Set<string>();
      const places = g.filter((e) => {
        const key = refKey(elementOf(e.d)!);
        return !seen.has(key) && !!seen.add(key);
      });
      // Counted as the findings it says, as the heading counts them.
      return [{ items: places.length > 1 ? places : [g[0]], count: g.length }];
    });
  };
  /** One collected row; `unit` names it for finding it again (the first row Show more adds takes focus). */
  const collectedRow = (items: Entry[], review: boolean, unit: string) =>
    items.length > 1 ? repeatedRow(items, items[0].rest, review, unit) : diagnosticRow(items[0].d, items[0].i, items[0].rest, review, unit);
  /**
   * A severity's items, with those about one page, component or entry listed together under its name. A long list
   * shows its first rows and a way to the rest (#5315), so a large site's findings don't all go into the dialog at
   * once; a starter's contact detail to decide on is always shown, since keeping it lands on its row.
   */
  const diagnosticRows = (list: Diagnostic[], keyPrefix: string, review = false) => {
    const places = new Map<string, { kind: PlaceKind; name: string; entries: Entry[] }>();
    const out: Array<Entry | string> = [];
    list.forEach((d, i) => {
      const place = diagnosticPlace(st, d);
      if (!place) return out.push({ d, i });
      const key = `${place.kind}:${place.id}`;
      if (!places.has(key)) {
        places.set(key, { kind: place.kind, name: place.name, entries: [] });
        out.push(key);
      }
      places.get(key)!.entries.push({ d, i, rest: place.rest });
    });
    // Each row in the order the list shows them, with the place it is listed under. Standalone items are collected
    // too, each run of them between the places in its own order.
    const units: { place: string | null; items: Entry[]; count: number }[] = [];
    let loose: Entry[] = [];
    const flush = () => (units.push(...collected(loose).map((u) => ({ place: null, ...u }))), (loose = []));
    for (const item of out) {
      if (typeof item !== 'string') {
        loose.push(item);
        continue;
      }
      flush();
      units.push(...collected(places.get(item)!.entries).map((u) => ({ place: item, ...u })));
    }
    flush();
    const limit = batches.limit(keyPrefix);
    const shown = units.flatMap((u, k) => (k < limit || u.items.some((e) => sampleKeyOf(e.d)) ? [{ ...u, k }] : []));
    const rendered: ReactNode[] = [];
    // A place listed again further down (a contact detail shown past the rows above) is keyed apart by how many times.
    const listedAt = new Map<string, number>();
    for (let k = 0; k < shown.length;) {
      const { place } = shown[k];
      let j = k;
      while (j < shown.length && shown[j].place === place) j++;
      const rows = shown.slice(k, j).map((u) => collectedRow(u.items, review, `finding:${keyPrefix}:${u.k}`));
      if (place) {
        const n = listedAt.get(place) ?? 0;
        listedAt.set(place, n + 1);
        rendered.push(placeGroup(place, rows, n));
      } else rendered.push(...rows);
      k = j;
    }
    if (units.length > shown.length) {
      const findings = (us: { count: number }[]) => us.reduce((n, u) => n + u.count, 0);
      const next = units.findIndex((u, k) => k >= limit && !u.items.some((e) => sampleKeyOf(e.d)));
      rendered.push(
        <ShowMore
          key={`${keyPrefix}:more`}
          label={`Show more ${MORE_NAMES[keyPrefix] ?? 'findings'}`}
          shown={findings(shown)}
          total={findings(units)}
          onMore={() =>
            batches.more(keyPrefix, () => bodyRef.current?.querySelector<HTMLElement>(`[data-item="finding:${keyPrefix}:${next}"]`))
          }
        />
      );
    }
    return rendered;
    function placeGroup(item: string, rows: ReactNode[], again: number) {
      const p = places.get(item)!;
      return (
        <li key={`${keyPrefix}:${item}${again ? `:${again}` : ''}`} className="health-place">
          <h4>
            {p.kind === 'page' ? (
              <FileText aria-hidden="true" />
            ) : p.kind === 'entry' ? (
              <Newspaper aria-hidden="true" />
            ) : (
              <Component aria-hidden="true" />
            )}
            {p.kind === 'page' ? `${p.name} page` : p.kind === 'entry' ? p.name : `${p.name} component`}
          </h4>
          <ul>{rows}</ul>
        </li>
      );
    }
  };

  return (
    <Modal
      title="Project health"
      icon={<Stethoscope />}
      onClose={() => close()}
      wide={
        problems + warned + reviewItems.length + notes.length + samples.length + updatesListed + saved.length + seoFindings.length > 0 ||
        !!migration
      }
      footer={
        <>
          {/* What the last action here did, where it stays in view wherever the list is scrolled: a settled file with
              its way to the version kept, and (untimed) the last keep of sample content, which can be taken back until
              the next one, here or after reopening. */}
          <div className="health-receipt">
            {/* Each receipt's text is its own live region, said as it changes and only then; its buttons sit beside it,
                described by it, so two Undos say which is which. Kept mounted while empty, so the first one is said.
                A bulk keep hands focus to the first of them, so each acts on a fresh press only. */}
            <span className={`health-receipt-item${status ? '' : ' empty'}`}>
              {status && !status.endsWith('…') && <Check aria-hidden="true" />}
              {/* The actions follow the text on its last line, so a receipt that wraps keeps them with it. */}
              <span className="health-receipt-line">
                <span id={`${summaryId}-did`} className="health-receipt-text" role="status">
                  {status}
                </span>
                {status && statusSaved && saved.some((c) => c.path === statusSaved) && (
                  <button
                    className="btn btn-sm btn-ghost"
                    aria-describedby={`${summaryId}-did`}
                    onClick={() => showSaved(statusSaved)}
                    {...ignoreHeldKey}
                  >
                    Show in Saved copies
                    <ArrowDown aria-hidden="true" />
                  </button>
                )}
                {status && statusUndo && (
                  <button
                    className="btn btn-sm btn-ghost"
                    aria-describedby={`${summaryId}-did`}
                    onClick={statusUndo.run}
                    {...ignoreHeldKey}
                  >
                    Undo
                  </button>
                )}
              </span>
            </span>
            {/* Said once, as the keyboard first reaches a sample item's actions, until the first keep. */}
            {arrowHint && !status && !ruleReceipt && !sampleKeep && (
              <span className="health-receipt-hint">Up and Down move between items, and Tab between their actions.</span>
            )}
            {/* The last change to the project's rules made here (#4553), or a page or entries retired from its sample
                content (#6940), takes the keep's place while it can be undone. */}
            <span className={`health-receipt-item${ruleReceipt || sampleKeep ? '' : ' empty'}`}>
              {(ruleReceipt ? !!ruleReceipt.entryId : !!sampleKeep) && <Check aria-hidden="true" />}
              <span className="health-receipt-line">
                <span id={`${summaryId}-kept`} className="health-receipt-text" role="status">
                  {ruleReceipt ? ruleReceipt.text : sampleKeep?.text}
                </span>
                {ruleReceipt?.entryId && (
                  <button
                    className="btn btn-sm btn-ghost health-receipt-undo"
                    aria-describedby={`${summaryId}-kept`}
                    disabled={undoingRule}
                    onClick={() => void undoRule(ruleReceipt)}
                    {...ignoreHeldKey}
                  >
                    Undo
                  </button>
                )}
                {!ruleReceipt && sampleKeep && (
                  <button
                    className="btn btn-sm btn-ghost sample-undo"
                    aria-describedby={`${summaryId}-kept`}
                    aria-keyshortcuts="F6"
                    onClick={() => {
                      const back = sampleKeep.back;
                      const undone = sampleKeep.undone;
                      undoSampleKeep();
                      // What comes back depends on what was replaced since: the count says it once it arrives.
                      setStatus(undone ?? 'Keeping undone.');
                      // Back on what came back, where it is listed again: the item's Keep, or its place. Otherwise
                      // Sample content's heading once the project lists it, and until then the summary.
                      requestAnimationFrame(() => {
                        if (back && samplesResume.current?.(back)) return;
                        const to = bodyRef.current?.querySelector<HTMLElement>('[data-group="samples"] h3') ?? summaryRef.current;
                        to?.focus();
                        if (back && !samplesResume.current) sampleBack.current = { to: { ...back, until: Date.now() + 2000 }, from: to };
                      });
                    }}
                    {...ignoreHeldKey}
                  >
                    Undo
                    {byKeyboard && (
                      <kbd className="kbd" aria-hidden="true">
                        F6
                      </kbd>
                    )}
                  </button>
                )}
              </span>
            </span>
          </div>
          <button className="btn" onClick={() => close()}>
            Close
          </button>
        </>
      }
    >
      <div className="health-layout">
        <HealthNav groups={navGroups} scroller={bodyRef} onGo={(key) => jumpTo(key, false)} />
        <div className="health-body" ref={bodyRef}>
          <div
            ref={summaryRef}
            className={`health-summary ${tone}`}
            tabIndex={-1}
            role="group"
            aria-labelledby={`${summaryId}-head`}
            aria-describedby={`${summaryId}-text`}
            data-autofocus={((!atSeo || seoPending) && !toWarnings && !atSamples && !atUpdates && !atMigration) || undefined}
          >
            <span className="health-badge" aria-hidden="true">
              {tone === 'danger' ? (
                <CircleAlert />
              ) : tone === 'warn' ? (
                <TriangleAlert />
              ) : tone === 'busy' ? (
                <Spinner decorative />
              ) : tone === 'review' ? (
                <ListChecks />
              ) : (
                <CircleCheck />
              )}
            </span>
            <div className="health-summary-text">
              <p>
                <strong id={`${summaryId}-head`}>{headline}</strong>
                {/* What the next step is about, in full: the item it starts with, or the one the author went to fix. */}
                <span id={`${summaryId}-text`} className={leadIsItem ? 'health-review-line' : undefined}>
                  {lead}
                </span>
              </p>
              {resumeActive ? (
                <div className="health-next">
                  <button className="btn btn-sm btn-primary" onClick={() => carryOn(resume!)}>
                    Carry on in {resumeItem!.label}
                  </button>
                </div>
              ) : firstCheck && nextLabel ? (
                <div className="health-next">
                  <button className="btn btn-sm btn-primary" onClick={() => startAt(firstCheck.key)}>
                    {nextLabel}
                  </button>
                  {/* A problem found since the author left comes first; where they were is still a click away. */}
                  {resume && resumeItem && resumeOpen && (
                    <button className="btn btn-sm btn-ghost" onClick={() => carryOn(resume)}>
                      Carry on in {resumeItem.label}
                    </button>
                  )}
                </div>
              ) : (
                responsiveHere &&
                !starting &&
                !seoPending && (
                  <div className="health-next">
                    <button className="btn btn-sm" onClick={() => jumpTo('responsive')}>
                      Check responsive layout
                    </button>
                  </div>
                )
              )}
              {after && <p className="health-after">{after}</p>}
            </div>
          </div>
          <span className="sr-only" role="status">
            {previewNews}
          </span>
          {snap.readOnly && (
            <div className="scope-note site health-callout" data-lock>
              <Lock aria-hidden="true" />
              <div className="grow">
                <strong>Read-only.</strong> {snap.readOnly.reason}
                {snap.readOnly.themeMissing && <MissingTheme opening={snap.workspaceKey} />}
              </div>
              {snap.readOnly.canUnlock && (
                <button className="btn btn-sm" onClick={() => void unlock()}>
                  Unlock…
                </button>
              )}
            </div>
          )}
          {problems > 0 && (
            <HealthGroup title="Problems" count={problems} tone="danger" anchor="problems">
              {/* First: until a save succeeds again, the project on disk is behind what the editor shows. */}
              {failure && (
                <HealthRow
                  tone="danger"
                  icon={<CircleAlert />}
                  // Where the save stopped, it is finished in place, as reopening the project would finish it (#3840).
                  actions={
                    snap.saveFailure!.kind === 'unfinished' && !readOnly ? (
                      <button
                        className={`btn btn-sm btn-primary${retrying ? ' running' : ''}`}
                        aria-disabled={retrying || undefined}
                        onClick={() => void retrySave()}
                      >
                        {retrying && <Spinner decorative />}
                        {retrying ? 'Retrying…' : 'Retry'}
                      </button>
                    ) : snap.saveFailure!.kind === 'partial' && !readOnly ? (
                      <button
                        className={`btn btn-sm${markingChecked ? ' running' : ''}`}
                        aria-disabled={markingChecked || undefined}
                        onClick={() => void settlePartial()}
                      >
                        {markingChecked && <Spinner decorative />}
                        Mark as checked
                      </button>
                    ) : undefined
                  }
                  details={
                    snap.saveFailure!.kind !== 'unfinished' ? (
                      <ErrorDetails text={snap.saveFailure!.message} />
                    ) : (
                      <div className="health-inline-result" role="status">
                        {retryWhy && <p className="health-hint">{retryWhy}</p>}
                      </div>
                    )
                  }
                >
                  <strong>{failure.what}</strong> {failure.next}
                </HealthRow>
              )}
              {toolsFailed && (
                <HealthRow
                  tone="danger"
                  icon={<CircleAlert />}
                  actions={maintains ? reinstall('Reinstall website tools', 'primary') : undefined}
                  details={
                    <>
                      {runtime.detail || runtime.message ? <ErrorDetails text={runtime.detail || runtime.message} /> : null}
                      {maintains && repairFailed}
                    </>
                  }
                >
                  <strong>The preview couldn’t start.</strong>{' '}
                  {!maintains
                    ? 'The error details show what went wrong.'
                    : 'Reinstalling the website tools may help. If it doesn’t, the error details show what went wrong.'}
                </HealthRow>
              )}
              {pageFailed && (
                <HealthRow tone="danger" icon={<CircleAlert />} details={<ErrorDetails text={pageIssue!} />}>
                  <strong>This page couldn’t be previewed.</strong> Something on it failed to show.{' '}
                  {readOnly || role
                    ? 'The error details show what went wrong.'
                    : 'Undo your last change, or choose Try again on the preview.'}
                </HealthRow>
              )}
              {diagnosticRows(errors, 'e')}
              {/* Conflicts come after the problems that stand alone: each is a decision, and they take more room. */}
              {snap.conflicts.length > 0 && (
                <li className="health-place">
                  {/* Where Updates' way to the files lands. */}
                  <h4 tabIndex={-1} data-anchor="conflicts">
                    <FileDiff aria-hidden="true" />
                    {snap.conflicts.length === 1 ? 'A file changed in two places' : `${snap.conflicts.length} files changed in two places`}
                  </h4>
                  <p className="health-place-note" id={recoveryNote}>
                    {/* Said once for every file: read-only, the rows offer only their comparisons. */}
                    {conflictsNote(
                      snap.conflicts,
                      st,
                      readOnly ? (snap.readOnly?.canUnlock ? 'unlock' : 'locked') : 'editable',
                      codeEnabled
                    )}
                    {/* The lock is above the lists, and a long Problems list can have scrolled it away: the way back to it. */}
                    {readOnly && snap.readOnly?.canUnlock && (
                      <>
                        {' '}
                        <button type="button" className="link-btn" onClick={goToUnlock}>
                          Go to Unlock
                        </button>
                      </>
                    )}
                  </p>
                  <ul>
                    {snap.conflicts.map((c) => (
                      <ConflictRow
                        // A deleted code component's file that turns into a changed one (or back) is a new decision: what was compared goes.
                        key={`${c.path}:${c.deletedCode ? 'deleted' : 'changed'}`}
                        conflict={c}
                        state={st}
                        dir={snap.dir}
                        busy={!!busy}
                        settling={busy === c.path}
                        readOnly={readOnly}
                        codeEnabled={codeEnabled}
                        recoveryNote={recoveryNote}
                        onResolve={(choice, check, onRefused, diskDeleted) => void resolve(c.path, choice, check, onRefused, diskDeleted)}
                      />
                    ))}
                  </ul>
                </li>
              )}
            </HealthGroup>
          )}
          {warned > 0 && (
            <HealthGroup
              title="Warnings"
              count={warned}
              tone="warn"
              anchor="warnings"
              focusOnOpen={toWarnings}
              note={
                // An image without alt text is one warning here; every image's words, right or not, are in one list (#4143).
                warnings.some((d) => d.code === 'ALT_MISSING') ? (
                  <>
                    {warnings.filter((d) => d.code === 'ALT_MISSING').length === 1 ? 'An image has' : 'Images have'} no alt text.{' '}
                    <button type="button" className="link-btn" onClick={() => setState({ modal: { kind: 'alt-text', missing: true } })}>
                      Review every image’s alt text
                    </button>
                  </>
                ) : undefined
              }
            >
              {diagnosticRows(warnings, 'w')}
              {copies.length > 0 && (
                <li className="health-place">
                  <h4>
                    <Copy aria-hidden="true" />
                    {cloudCopiesHeading(copies.length)}
                  </h4>
                  <p className="health-place-note" id={cloudCopiesNote}>
                    {/* Said once for every copy: what happened, and what choosing does. Each row names its file, each choice
                      where the version not kept goes. */}
                    {copies.length === 1
                      ? 'It changed on two computers before the drive synced.'
                      : 'Each changed on two computers before the drive synced.'}{' '}
                    {!readOnly
                      ? `Choose which to keep${copies.length === 1 ? '' : ' for each'}: the other isn’t deleted.`
                      : snap.readOnly?.canUnlock
                        ? 'Unlock the project above to choose which to keep.'
                        : 'Which to keep can be chosen once the project is editable.'}
                  </p>
                  <ul>
                    {copies.map((c, i) => (
                      <CloudCopyRow
                        key={c.path}
                        copy={c}
                        state={st}
                        dir={snap.dir}
                        readOnly={readOnly}
                        note={cloudCopiesNote}
                        busy={!!busy}
                        onSettling={(going) => {
                          // One decision at a time across the dialog: a file conflict waits for this copy, and it for them.
                          settledAt.current = going ? { rows: 'cloud:', at: i } : null;
                          setBusy(going ? `cloud:${c.path}` : null);
                        }}
                        onSettled={(text, savedOriginal) => {
                          setBusy(null);
                          setStatus(text, { saved: savedOriginal ? c.original : null });
                        }}
                      />
                    ))}
                  </ul>
                </li>
              )}
            </HealthGroup>
          )}
          {reviewItems.length > 0 && (
            <HealthGroup
              title="Review before publishing"
              count={reviewItems.length}
              tone="quiet"
              anchor="review"
              // Why each starter contact detail is listed is said once, for all of them.
              note={
                reviewItems.some((d) => sampleKeyOf(d))
                  ? reviewItems.length === 1
                    ? `This contact detail came with the starter and is still on the website, so visitors who use it reach no one. ${
                        readOnly
                          ? 'It can be replaced or kept once the project is editable.'
                          : 'Replace it with your own, or keep it if it is meant to be there.'
                      }`
                    : `These contact details came with the starter and are still on the website, so visitors who use them reach no one. ${
                        readOnly
                          ? 'They can be replaced or kept once the project is editable.'
                          : 'Replace each with your own, or keep it if it is meant to be there.'
                      }`
                  : undefined
              }
            >
              {diagnosticRows(reviewItems, 'r', true)}
            </HealthGroup>
          )}
          {/* Search & AI keeps its place among what visitors meet, whether it has findings to fix or only notes. */}
          {seoAudit && projectState && <SeoReadiness audit={seoAudit} state={projectState} focusOnOpen={atSeo} />}
          {samples.length > 0 && (
            <SampleContent
              samples={samples}
              state={st}
              readOnly={readOnly}
              focusOnOpen={atSamples}
              resume={samplesResume}
              onArrowKeys={() => {
                setByKeyboard(true);
                if (!arrowHintGone.current) setArrowHint(true);
              }}
            />
          )}
          {/* How the old site's addresses fare, to look over before the domain moves (#5783). */}
          {migration && (
            <WordpressMigration
              parity={migration}
              seo={coverage}
              seoUpdating={!!seoReport && seoReport.state !== projectState}
              cleanup={cleanup}
              readOnly={readOnly}
              focusOnOpen={atMigration}
              said={(text, undo) => setStatus(text, { undo })}
              settling={(at) => (settledAt.current = at === null ? null : { rows: 'migration-url:', at })}
              // Focus carries on from the item that took the marked one's place, or goes back to the one its Undo returns.
              leaving={(to) => {
                const back = to?.back ? { back: { item: to.back, until: Date.now() + 3000 } } : {};
                settledAt.current = to && { rows: CLEANUP_ROWS, at: to.at, ...back };
              }}
            />
          )}
          {notes.length > 0 && (
            <HealthGroup title="Notes" count={notes.length} tone="quiet" anchor="notes">
              {diagnosticRows(notes, 'n')}
            </HealthGroup>
          )}
          {/* Checks to run (#6777): a page measured at every width, only when asked (#5307), and the last export's
            performance, measured as the website is exported. Each keeps its place whatever it found. */}
          <ResponsiveLayout state={st} onListed={findResumed} />
          {performance !== undefined && <PerformanceReadiness status={performance} />}
          <UnusedStyles
            styles={unusedTokens}
            checking={!usage.current}
            onRemoved={(text, undo, at) => {
              // Focus carries on from the style that took the removed one's place, as a settled file's does.
              if (at >= 0) settledAt.current = { rows: 'style:', at };
              setStatus(text, { undo });
            }}
          />
          {updatesListed > 0 && (
            <HealthGroup title="Updates" count={updatesListed} tone="quiet" anchor="updates" focusOnOpen={atUpdates}>
              {release && (
                // The site keeps the release it adopted until its author takes this one (#5351, #5353): what moves is said first.
                <HealthRow
                  tone="quiet"
                  item="release"
                  icon={<RefreshCw />}
                  actions={
                    readOnly || release.blocked.length ? undefined : (
                      <>
                        {/* Held, not disabled, while busy: focus stays on it. */}
                        <button
                          className={`btn btn-sm${busy === 'release' ? ' running' : ''}`}
                          aria-disabled={!!busy || undefined}
                          disabled={!!snap.conflicts.length}
                          onClick={() => !busy && void updateRelease()}
                        >
                          {busy === 'release' && <Spinner decorative />}
                          Update to {release.name} {release.version}
                        </button>
                        <button className="btn btn-sm" aria-disabled={!!busy || undefined} onClick={() => !busy && setComparing(true)}>
                          Compare your pages
                        </button>
                      </>
                    )
                  }
                  details={
                    <Disclosure label={`What updating to ${release.version} changes`}>
                      <ul className="health-hint health-changes">
                        {releaseStylingLines(release).map((line, k) => (
                          <li key={k}>{line}</li>
                        ))}
                        <li>{releaseComponentsLine(release)}</li>
                      </ul>
                      {release.available.length > 0 && (
                        // Each that updates with it, by name, with what it changes.
                        <ul className="health-kept">
                          {release.available.map((u) => (
                            <li key={u.id}>
                              <strong>{withTheme(u)}.</strong> {themeUpdateLines(u.changes).join(' ')}
                            </li>
                          ))}
                        </ul>
                      )}
                      {release.kept.length > 0 && (
                        <ul className="health-kept">
                          {release.kept.map((k) => (
                            <li key={k.id}>
                              <strong>{withTheme(k)}.</strong> {keptReason(k.reason)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Disclosure>
                  }
                >
                  <strong>
                    {release.name} {release.version} is available.
                  </strong>{' '}
                  {release.blocked.length
                    ? `Before this site can update to it: ${release.blocked.join(' ')}`
                    : readOnly
                      ? `This site uses ${release.from}, and can be updated once the project is editable.`
                      : `This site uses ${release.from}, and keeps its look until you update it. Your pages’ content and settings stay, and you can undo this.`}
                  {!!snap.conflicts.length && !readOnly && !release.blocked.length && (
                    <span className="health-hint">
                      Updating waits until each file changed in two places is settled.{' '}
                      <button type="button" className="link-btn" onClick={() => jumpTo('conflicts')}>
                        Go to file conflicts
                      </button>
                    </span>
                  )}
                </HealthRow>
              )}
              {catalogueRelease && (
                // Downloaded beside the project's own release, it is offered as the release above is (#5460).
                <HealthRow
                  tone="quiet"
                  item="catalogue-release"
                  icon={<Download />}
                  actions={
                    <CatalogueReleaseActions
                      offer={catalogueRelease}
                      // Once the release is in, focus goes on to its update when that is listed (releaseFocus).
                      onDone={(version) => {
                        if (!version) return;
                        releaseFocus.current = { version, until: Date.now() + 15_000 };
                        setReleaseFocusAsked((n) => n + 1);
                      }}
                    />
                  }
                >
                  <strong>
                    {catalogueRelease.name} {catalogueRelease.version} is in the theme catalog.
                  </strong>{' '}
                  This site uses {catalogueRelease.from}. Download it to see what updating to it changes. The site keeps its look until you
                  update it.
                  <CatalogueReleaseProblem offer={catalogueRelease} />
                </HealthRow>
              )}
              {updates.length > 0 && (
                <HealthRow
                  tone="quiet"
                  icon={<RefreshCw />}
                  actions={
                    // One update is taken from its own row below; more can be taken all at once here.
                    readOnly || updates.length < 2 ? undefined : (
                      // Held, not disabled, while busy: focus stays on it.
                      <button
                        className={`btn btn-sm${busy === 'theme' ? ' running' : ''}`}
                        aria-disabled={!!busy || undefined}
                        disabled={!!snap.conflicts.length}
                        onClick={() => !busy && void updateTheme()}
                      >
                        {busy === 'theme' && <Spinner decorative />}
                        Update {plural(updates.length, 'component')}
                      </button>
                    )
                  }
                  details={
                    // What the update leaves alone says why; what each one changes is listed below.
                    kept.length ? (
                      <Disclosure
                        label={
                          kept.length === 1
                            ? `Why ${withTheme(kept[0])} is left as it is`
                            : `Why ${kept.length} components are left as they are`
                        }
                      >
                        {kept.length === 1 ? (
                          // The fold's label names it: what is left is why.
                          <p className="health-kept">{keptReason(kept[0].reason)}</p>
                        ) : (
                          <ul className="health-kept">
                            {kept.map((k) => (
                              <li key={k.id}>
                                <strong>{withTheme(k)}.</strong> {keptReason(k.reason)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </Disclosure>
                    ) : undefined
                  }
                >
                  <strong>
                    {plural(updates.length, 'theme component')} {updates.length === 1 ? 'has' : 'have'} an update.
                  </strong>{' '}
                  {readOnly
                    ? `${updates.length === 1 ? 'It' : 'They'} can be updated once the project is editable.`
                    : 'Your pages’ content and settings stay, and you can undo this.'}
                  {/* A theme updated in App settings left them on its older release (#4997): what they lack until then. */}
                  {!!otherRelease?.updatable.length &&
                    ` Until then, ${otherRelease.updatable.length === updates.length ? (updates.length === 1 ? 'its sections' : 'their sections') : `the sections of ${namesText(otherRelease.updatable.map((u) => withTheme(u)))}`} don’t offer copy editing or outlines, since they come from another release of their theme than the one installed.`}
                  {/* Held by the files changed in two places, with the way to them. */}
                  {!!snap.conflicts.length && !readOnly && (
                    <span className="health-hint">
                      Updating waits until each file changed in two places is settled.{' '}
                      <button type="button" className="link-btn" onClick={() => jumpTo('conflicts')}>
                        Go to file conflicts
                      </button>
                    </span>
                  )}
                </HealthRow>
              )}
              {/* Each update with what it changes (#5358), to take on its own: a long list a batch at a time. */}
              {updates.slice(0, batches.limit('u')).map((u, i) => {
                const lines = themeUpdateLines(u.changes);
                return (
                  <HealthRow
                    key={u.id}
                    item={`update:${u.id}`}
                    tone="quiet"
                    icon={<RefreshCw />}
                    actions={
                      readOnly ? undefined : (
                        <button
                          className={`btn btn-sm${busy === `theme:${u.id}` ? ' running' : ''}`}
                          aria-label={`Update ${withTheme(u)}`}
                          aria-disabled={!!busy || undefined}
                          disabled={!!snap.conflicts.length}
                          onClick={() => !busy && void updateTheme(u, i)}
                        >
                          {busy === `theme:${u.id}` && <Spinner decorative />}
                          Update
                        </button>
                      )
                    }
                  >
                    <strong>{withTheme(u)}</strong>
                    {lines.length === 1 ? (
                      <span className="health-hint">{lines[0]}</span>
                    ) : (
                      <ul className="health-hint health-changes">
                        {lines.map((line, k) => (
                          <li key={k}>{line}</li>
                        ))}
                      </ul>
                    )}
                  </HealthRow>
                );
              })}
              {updates.length > batches.limit('u') && (
                <ShowMore
                  label="Show more updates"
                  shown={batches.limit('u')}
                  total={updates.length}
                  onMore={() => {
                    const next = updates[batches.limit('u')].id;
                    batches.more('u', () => bodyRef.current?.querySelector<HTMLElement>(`[data-item="update:${CSS.escape(next)}"]`));
                  }}
                />
              )}
              {stranded.length > 0 && (
                // Never lost without a word (#4997): the update can't bring these onto the release installed.
                <HealthRow
                  tone="quiet"
                  icon={<Info />}
                  details={
                    <Disclosure
                      label={
                        stranded.length === 1
                          ? `Why ${withTheme(stranded[0])} can’t be updated`
                          : `Why ${stranded.length} components can’t be updated`
                      }
                    >
                      {stranded.length === 1 ? (
                        <p className="health-kept">{keptReason(stranded[0].reason)}</p>
                      ) : (
                        <ul className="health-kept">
                          {stranded.map((k) => (
                            <li key={k.id}>
                              <strong>{withTheme(k)}.</strong> {keptReason(k.reason)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Disclosure>
                  }
                >
                  <strong>
                    {stranded.length > UPDATES_NAMED ? `${stranded.length} theme components` : namesText(stranded.map((k) => withTheme(k)))}{' '}
                    {stranded.length === 1 ? 'comes' : 'come'} from another release of {stranded.length === 1 ? 'its' : 'their'} theme than
                    the one installed, and can’t be updated.
                  </strong>{' '}
                  {stranded.length === 1 ? 'Its sections don’t' : 'Their sections don’t'} offer copy editing or outlines.
                </HealthRow>
              )}
            </HealthGroup>
          )}
          {/* Kept mounted with no copies: one just taken off the list keeps its Undo in its place. */}
          <SavedCopies copies={saved} state={st} dir={snap.dir} readOnly={readOnly} />
          <RepairFolders folders={snap.repairFolders ?? []} dir={snap.dir} />
          {/* Whether the editable project has a copy off this computer (#5514): this computer's own, never a guest's. */}
          {snap.backup && !snap.backup.checking && !role && (
            <HealthGroup title="Backups" tone={backupTone(snap.backup)} anchor="backup">
              <li className="health-row backup-row">
                <BackupStatusLine status={snap.backup} onOpenSettings={() => setState({ modal: null })} />
              </li>
            </HealthGroup>
          )}
          {!toolsFailed && (
            <HealthGroup title="Website tools" tone="quiet" anchor="tools">
              <HealthRow
                tone="quiet"
                icon={toolsBusy ? <Spinner decorative /> : <Wrench />}
                actions={maintains && runtime.state !== 'unavailable' && !toolsBusy ? reinstall('Reinstall', 'quiet') : undefined}
                details={maintains && repair && repair !== 'asking' ? repairFailed : undefined}
              >
                <strong>{runtime.state === 'ready' ? 'Ready' : label}.</strong>{' '}
                {toolsBusy
                  ? 'This can take a minute.'
                  : runtime.state === 'unavailable'
                    ? runtime.message
                    : role
                      ? 'The website tools run on the host’s computer.'
                      : readOnly
                        ? 'The website tools are set up inside this project folder.'
                        : 'The website tools are set up inside this project folder. Reinstall them if the preview won’t start.'}
              </HealthRow>
            </HealthGroup>
          )}
          {/* Outside the tools' group: a package whose setup failed keeps the controls that can take it out again. */}
          {codeEnabled && !isRemoteOpening(snap.workspaceKey) && <PackagesGroup opening={snap.workspaceKey} />}
          {/* The checks this project has turned off (#4553), last: each can be turned on again here. */}
          <div data-group="turned-off">
            <TurnedOffRules fallbackFocus={() => summaryRef.current} />
          </div>
        </div>
      </div>
      {comparing && comparable && release && (
        <ThemeReleaseCompare
          offer={release}
          revision={snap.revision}
          workspaceKey={snap.workspaceKey}
          held={snap.conflicts.length ? 'Updating waits until each file changed in two places is settled.' : null}
          busy={busy === 'release'}
          onUpdate={() => void updateRelease()}
          onClose={() => setComparing(false)}
        />
      )}
    </Modal>
  );
}

/**
 * A row's own words, as they read on screen: what it is about, without the hint under it, its controls or what only a
 * screen reader hears. What the author left Project health to fix is known again by them.
 */
function rowWords(row: HTMLElement): string {
  const text = row.querySelector<HTMLElement>('.health-text')?.cloneNode(true) as HTMLElement | undefined;
  if (!text) return '';
  for (const el of text.querySelectorAll('.sr-only, .health-hint, .facts, button, details')) el.remove();
  // Words in elements of their own (a picture's name, then its description) are words apart.
  for (const el of text.querySelectorAll('*')) el.after(' ');
  return (text.textContent ?? '')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,:;!?”’)])/g, '$1')
    .trim();
}

/**
 * A row as it is known again: its words, after the place it is listed under when it has one (the same words on two
 * pages). A responsive finding is known by its page and element: two can say the same (two small “Read more” buttons).
 */
function rowIdentity(row: HTMLElement): string {
  if (row.dataset.item?.startsWith('responsive:')) return row.dataset.item;
  const place = rowPlace(row);
  return `${place ? `${place}: ` : ''}${rowWords(row)}`;
}

/** The place a row is listed under (a page, a component, an area of the site), when its list groups rows by place. */
function rowPlace(row: HTMLElement): string | undefined {
  return row.closest('.health-place')?.querySelector('h4')?.textContent?.trim() || undefined;
}

/** A row's meaningful action: its first, never the menu that turns its check off. */
function rowAction(row: HTMLElement | null | undefined): HTMLElement | null {
  // Its own actions first; else the first of the pages it is on (a repeated finding, Search & AI's shared ones).
  return (
    row?.querySelector<HTMLElement>('.health-actions button:not(:disabled):not(.health-rule-menu)') ??
    row?.querySelector<HTMLElement>('.health-places button:not(:disabled), .seo-shared-actions button:not(:disabled)') ??
    null
  );
}

/** The Backup group's face: quiet once a copy is kept off this computer, a warning otherwise. */
function backupTone(status: BackupStatus): 'danger' | 'warn' | 'quiet' {
  const tone = backupSummary(status).tone;
  return tone === 'ok' ? 'quiet' : tone;
}
