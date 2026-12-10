import type { EditBatch, ApplyResult } from '@shared/ops';
import type { HistoryExpectation } from '@shared/api';
import { VIEW_AS_LABELS, type ViewAsRole } from '@shared/view-as';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { HOST_PUBLISHED_ENTRY, publishedEntryEdit } from '@engine/guest-edits';
import { getState, setState, transport, type State } from '../store';
import { copyBatchProblem, copyEditing } from './copy-only';
import { settleEdits } from './leave';
import { liveFor } from './live-session';
import { authorSnapshot, beforePreview, viewedSnapshot, type ViewAs } from './view-as-snapshot';

/**
 * View as (#5206): the author previews the editor as someone the site is handed to sees it, Content mode's client or a
 * live session's copy editor, without changing anything about the project. The preview is this window's alone, for
 * one opening of the project: nothing of it is saved, and opening, closing or reloading the project ends it.
 *
 * While it is on, the editor is that role's: the project it shows is the role's (lib/view-as-snapshot.ts), and the
 * views, commands and dialogs follow that role's rules (`viewRole` for a copy editor's, as a live session's guest has
 * them; Content mode's own for a client's). Every way the editor reaches the project is held to it here, at the
 * transport (lib/transport.ts): an edit is checked as the role's editor checks it and sent to be checked again as the
 * role's (BuilderApi.project.apply's `viewAs`); Undo and Redo take only the steps made in the preview; and anything else
 * that would change the project, publish it or start an AI request waits for the author's own editor.
 */

/** The role the author views the editor as now, or null in their own editor (and in a live session guest's). */
export const viewAsRole = (s: Pick<State, 'snapshot'> & Partial<Pick<State, 'viewAs'>>): ViewAsRole | null =>
  s.viewAs && s.snapshot && s.viewAs.opening === s.snapshot.workspaceKey ? s.viewAs.role : null;

/**
 * Why the author can't view the editor as another role now, or null when they can: only this computer's own project,
 * open to edit, with no live session hosted or joined and no AI request making changes.
 */
export function viewAsUnavailable(s: Pick<State, 'snapshot' | 'remote' | 'live' | 'leaving'>): string | null {
  const snap = authorSnapshot(s.snapshot);
  if (!snap?.workspaceKey || isRemoteOpening(snap.workspaceKey) || s.remote.phase !== 'idle' || s.leaving)
    return 'Only a project of your own, open on this computer, can be viewed as another role.';
  if (snap.readOnly) return 'The project is open read-only.';
  if (liveFor(s.live, snap.workspaceKey).phase !== 'idle') return 'Not while a live session is running.';
  if (snap.aiBusy) return 'Not while the AI is making changes.';
  return null;
}

/** What the preview's band and View as say the author is viewing as. */
export const viewAsLabel = (role: ViewAsRole) => VIEW_AS_LABELS[role];

/** What the editor says when something waits for the author's own editor. */
export const viewAsRefusal = (role: ViewAsRole) =>
  `You’re viewing the editor as ${VIEW_AS_LABELS[role]}. Go back to Author view to do that.`;

/** A call refused while a preview is on: its promise is rejected with this, as a live session refuses a guest's. */
export class ViewAsRefused extends Error {
  constructor(readonly role: ViewAsRole) {
    super(viewAsRefusal(role));
    this.name = 'ViewAsRefused';
  }
}

/** The panels the author had open when the preview began, given back when it ends. */
let authorLayout: { opening: string; layout: Pick<State, 'leftTab' | 'rightTab' | 'workspace' | 'aiOpen' | 'dockOpen'> } | null = null;
/** Counts previews, so each names its edits apart (ViewAs.seq), and switches, so only the last one asked lands. */
let previews = 0;
let switches = 0;

/**
 * View the editor as `role`, or as the author again (null). What is being typed lands first, under the rules it was
 * typed under. Whether the editor shows that role now: a switch overtaken by another, or by the project closing, is
 * dropped.
 */
export async function setViewAs(role: ViewAsRole | null): Promise<boolean> {
  const first = getState();
  const opening = authorSnapshot(first.snapshot)?.workspaceKey;
  if (!opening) return false;
  if (viewAsRole(first) === role) return true;
  if (role && viewAsUnavailable(first)) return false;
  const switching = ++switches;
  const { finish } = await settleEdits();
  finish();
  const s = getState();
  const author = authorSnapshot(s.snapshot);
  if (switching !== switches || author?.workspaceKey !== opening) return false;
  if (role && viewAsUnavailable(s)) return false;
  const was = viewAsRole(s);
  if (was === role) return true;
  const update: Partial<State> = {};
  if (!was)
    authorLayout = {
      opening,
      layout: { leftTab: s.leftTab, rightTab: s.rightTab, workspace: s.workspace, aiOpen: s.aiOpen, dockOpen: s.dockOpen }
    };
  // Each role's preview begins afresh: the steps there are now are none of its own.
  const view: ViewAs | null = role ? { opening, role, before: new Set(author.history.entries.map((e) => e.id)), seq: ++previews } : null;
  if (!role && authorLayout?.opening === opening) {
    Object.assign(update, authorLayout.layout);
    authorLayout = null;
  }
  setState({ ...update, viewAs: view, snapshot: viewedSnapshot(author, view) });
  return true;
}

/** Back to the author's own editor, from the preview's band, View as, the command menu or its key. */
export const backToAuthor = () => setViewAs(null);

type Call = (...args: unknown[]) => unknown;

/**
 * The project's own methods a preview leaves as they are: those that read or show the project, keep what is being
 * typed, or stop or call off work already under way. Anything else of the project's would change it, its files, where
 * it is published or how it is set up, and waits for the author's own editor.
 */
const PROJECT_OPEN: ReadonlySet<string> = new Set([
  'snapshot',
  'feed',
  'resync',
  'reloadFromDisk',
  'retrySave',
  'flush',
  'previewRouteReady',
  'warmPreviewRoute',
  'retryPreview',
  'starterPicture',
  'checkThemeSwitch',
  'copy',
  'copyComponent',
  'reviewAiTurn',
  'aiTurnCaptures',
  'aiTurnChanges',
  'reviewImport',
  'stagePastedImages',
  'releasePastedImages',
  'downloadImages',
  'savedComponents',
  'savedComponentThumb',
  'fontFile',
  'themeFontFace',
  'fontTypography',
  'fontLibraryPreview',
  'fontsourceFamilies',
  'sanityDraft',
  'sourceSecretNames',
  'sourceSecretLinks',
  'webCopyPlan',
  'photoMetadata',
  'locateEditSource',
  'locateAsset',
  'listEndpoints',
  'readEndpoint',
  'staticExportEndpoints',
  'publicEnv',
  'endpointEnvironment',
  'stopEndpointRequest',
  'shopifyCatalogue',
  'stopShopifyCatalogue',
  'shopifyCatalogueCount',
  'shopifyStatus',
  'shopifyCancel',
  'mediaHosts',
  'mediaHostList',
  'mediaHostPreview',
  'mediaHostPreviewEnd',
  'mediaHostCancel',
  'editorialContributors',
  'editorialTargets',
  'editorialReviewList',
  'editorialReviewDetail',
  'editorialReviewMedia',
  'storage',
  'reviewVersion',
  'versionDiff',
  'cancelVersionDiffs',
  'prepareSavedVersionPage',
  'prepareBranchPagePreview',
  'releaseBranchPagePreview',
  'stopExport',
  'hostingStatus',
  'hostingConnectionUsers',
  'hostingBinding',
  'hostingDestinations',
  'hostingDeployments',
  'hostingDomains',
  'hostingSignInCancel',
  'hostingCancel',
  'gitRemoteStatus',
  'gitRemoteCancel',
  'gitPublicationAuthor',
  'reviewEditions',
  'stopReviewCapture',
  'prepareComponentPreview',
  'releaseComponentPreview',
  'componentThumb',
  'packages',
  'packageDetails',
  'searchPackages',
  'cancelPackageLookups',
  'cancelPackageChecks',
  'cancelPackageChange',
  'packageUsage',
  'readSource',
  'generatedSource',
  'compareConflict',
  'compareCloudCopy',
  'readSavedCopy',
  'missingTheme',
  'keptDrafts',
  'keepDraft',
  'dropDraft',
  'validateSource',
  'draftCopies',
  'keepDraftCopies',
  'codeFiles',
  'readCodeFile',
  'checks',
  'runCheck',
  'stopCheck',
  'previewLog',
  'codeIntel',
  'cancelPostImport',
  'stopPostRead'
]);
/** Where the author left the editor: the preview never moves it, so what the project keeps of it stays the author's. */
const PROJECT_KEPT: ReadonlySet<string> = new Set(['saveLocalState', 'keepPage', 'keepPlace']);
/** The AI requests that change the project: an AI request's changes are held to the project's own rules alone. */
const AI_CHANGES: ReadonlySet<string> = new Set(['send', 'steer', 'answer', 'undoTurn', 'fixCode', 'personalize']);
/** A live session hosted from the preview would hand the project over as the author's. */
const LIVE_CHANGES: ReadonlySet<string> = new Set(['start']);

/** A desktop font file, or one of a collection: the files an import makes fonts of. */
const FONT_FILE = /\.(woff2?|ttf|otf|ttc|otc)$/i;

/**
 * Whether Content mode takes this import (#2403): files of any kind but fonts, which are the site's design. Asked of
 * the kind the import is limited to, or of each file it names.
 */
function contentImport(paths: unknown, only: unknown): boolean {
  if (only !== undefined) return only !== 'font';
  return Array.isArray(paths) && paths.length > 0 && paths.every((p) => typeof p === 'string' && !FONT_FILE.test(p));
}

const refused = (revision: number, message: string, operationIndex?: number): ApplyResult => ({
  ok: false,
  revision,
  error: {
    code: 'CANCELLED',
    message,
    recoverable: false,
    ...(operationIndex !== undefined ? { details: { operationIndex } } : {})
  }
});

/**
 * An edit made in the preview, as the role's editor sends it: a copy editor's checked first as a guest's editor checks
 * it (lib/remote-session.ts), then every edit sent to be checked again as the role's. Its History steps never join one
 * made outside the preview.
 */
function previewApply(view: ViewAs, target: Call): Call {
  return (batch: unknown, opts?: unknown) => {
    const s = getState();
    const snap = s.snapshot;
    const o = (opts && typeof opts === 'object' ? opts : {}) as { coalesceKey?: unknown; steps?: unknown };
    const operations = (batch as Partial<EditBatch> | null)?.operations;
    if (snap && view.role === 'copy-editor' && Array.isArray(operations)) {
      const grant = copyEditing(snap);
      const many = operations.length > 1;
      if (!grant) return Promise.resolve(refused(snap.revision, snap.readOnly?.reason ?? viewAsRefusal(view.role)));
      const problem = copyBatchProblem(snap.state, grant, operations);
      if (problem) return Promise.resolve(refused(snap.revision, problem.message, many ? problem.operationIndex : undefined));
      const published = publishedEntryEdit(snap.state, operations);
      if (published >= 0) return Promise.resolve(refused(snap.revision, HOST_PUBLISHED_ENTRY, many ? published : undefined));
    }
    const key = (k: unknown) => (typeof k === 'string' ? `view-as:${view.seq}:${k}` : k);
    return target(batch, {
      ...o,
      ...(o.coalesceKey !== undefined ? { coalesceKey: key(o.coalesceKey) } : {}),
      ...(Array.isArray(o.steps) ? { steps: o.steps.map(key) } : {}),
      viewAs: view.role
    });
  };
}

/**
 * Undo and Redo in the preview: the step they would take, as the editor last had History, only while it was made in
 * the preview, and pinned to that step, so the project's moving on meanwhile refuses it rather than taking another.
 */
function previewHistory(view: ViewAs, name: 'undo' | 'redo' | 'undoEntry', target: Call): Call {
  return (...args: unknown[]) => {
    const author = authorSnapshot(getState().snapshot);
    if (!author || author.workspaceKey !== view.opening) return target(...args);
    if (name === 'undoEntry') {
      const [entryId] = args;
      return typeof entryId === 'string' && !view.before.has(entryId)
        ? target(...args)
        : Promise.resolve(refused(author.revision, beforePreview(view.role, 'undo')));
    }
    const entries = author.history.entries;
    const cursor = entries.filter((e) => e.applied).length;
    const step = name === 'undo' ? entries[cursor - 1] : entries[cursor];
    if (!step) return target(...args);
    if (view.before.has(step.id)) return Promise.resolve(refused(author.revision, beforePreview(view.role, name)));
    const pinned: HistoryExpectation = { workspaceKey: view.opening, revision: author.revision, entryId: step.id };
    // A step pinned already (a press that waited behind another) stays as it was asked.
    if (name === 'undo') {
      const [confirmed, expected] = args;
      return target(confirmed, expected ?? pinned);
    }
    return target(args[0] ?? pinned);
  };
}

/**
 * The transport's hold on this computer's own project while a preview is on (lib/transport.ts): the call as it goes,
 * held to the role, or null to leave it as it is.
 */
export function viewAsCall(ns: string, name: string, target: Call): Call | null {
  const s = getState();
  const view = s.viewAs;
  const role = viewAsRole(s);
  if (!view || !role) return null;
  const refuse: Call = () => Promise.reject(new ViewAsRefused(role));
  switch (ns) {
    case 'project':
      if (name === 'apply') return previewApply(view, target);
      if (name === 'undo' || name === 'redo' || name === 'undoEntry') return previewHistory(view, name, target);
      if (PROJECT_KEPT.has(name)) return () => Promise.resolve(undefined);
      if (name === 'importAssets')
        return (...args: unknown[]) => (role === 'content' && contentImport(args[0], args[1]) ? target(...args) : refuse());
      return PROJECT_OPEN.has(name) ? null : refuse;
    case 'ai':
      return AI_CHANGES.has(name) ? refuse : null;
    case 'live':
      return LIVE_CHANGES.has(name) ? refuse : null;
    default:
      return null;
  }
}

// Every call to this computer's project is asked here while a preview is on: none is made before this module is.
transport.hold(viewAsCall);
