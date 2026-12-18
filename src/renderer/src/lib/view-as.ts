import type { EditBatch, ApplyResult } from '@shared/ops';
import type { HistoryExpectation, ImportChoices } from '@shared/api';
import { VIEW_AS_LABELS, type ViewAsRole } from '@shared/view-as';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { HOST_PUBLISHED_ENTRY, publishedEntryEdit } from '@engine/guest-edits';
import { getState, setState, switchingIn, SWITCHING, toast, transport, type State } from '../store';
import { trackAssetWrite } from './pending';
import { copyBatchProblem, copyEditing } from './copy-only';
import { settleEdits } from './leave';
import { liveFor } from './live-session';
import { newId } from '@shared/ids';
import { authorSnapshot, notInPreview, previewOwns, viewedSnapshot, type ViewAs } from './view-as-snapshot';
import { remoteLeftTabs, remoteRightTabs } from './guest-reach';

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

/** Why a preview waits for something under way (viewAsUnavailable, unavailableNow). */
const UNDER_WAY = 'Not while the AI or another change to the project is under way.';

/**
 * Why the author can't view the editor as another role now, or null when they can: only this computer's own project,
 * open to edit, with no live session hosted or joined, and nothing the preview would hold back still under way (an AI
 * request or one queued, a conversation's design, a restore, a publish). Not from a design being edited
 * (a component, a collection's layout) or Design Variations either, which neither role opens: the preview would close
 * them, and the author's way back would not find them again.
 */
export function viewAsUnavailable(
  s: Pick<
    State,
    | 'snapshot'
    | 'remote'
    | 'live'
    | 'leaving'
    | 'definitionMode'
    | 'templateMode'
    | 'mode'
    | 'designVariations'
    | 'chatQueue'
    | 'hostingRun'
    | 'destinationRun'
  >
): string | null {
  const snap = authorSnapshot(s.snapshot);
  if (!snap?.workspaceKey || isRemoteOpening(snap.workspaceKey) || s.remote.phase !== 'idle' || s.leaving)
    return 'Only a project of your own, open on this computer, can be viewed as another role.';
  if (snap.readOnly) return 'The project is open read-only.';
  if (liveFor(s.live, snap.workspaceKey).phase !== 'idle') return 'Not while a live session is running.';
  if (snap.aiBusy) return 'Not while the AI is making changes.';
  // An AI request queued here to go next, or a publish under way. The calls still on their way to main are asked as
  // the role is chosen (unavailableNow); an AI edit main starts later, one that waited its turn there, ends the preview
  // (settleViewAs).
  const opening = snap.workspaceKey;
  if (
    Object.values(s.chatQueue ?? {}).some((q) => q.workspaceKey === opening && q.items.length && !q.paused) ||
    (s.hostingRun?.opening === opening && s.hostingRun.busy) ||
    (s.destinationRun?.opening === opening && s.destinationRun.busy)
  )
    return UNDER_WAY;
  if (s.definitionMode || (s.templateMode && s.mode === 'edit')) return 'Leave the component or layout you’re editing first.';
  if (s.designVariations) return 'Close Design Variations first.';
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
/** Counts switches, so only the last one asked lands. */
let switches = 0;

/**
 * View the editor as `role`, or as the author again (null). What is being typed lands first, under the rules it was
 * typed under. Whether the editor shows that role now: a switch overtaken by another, or by the project closing, is
 * dropped.
 */
export async function setViewAs(role: ViewAsRole | null): Promise<boolean> {
  // An AI edit ending the preview (settleViewAs) goes first: no role chosen meanwhile, or while the AI makes changes,
  // overtakes it or an exit asked for since.
  if (role && (endingFor || authorSnapshot(getState().snapshot)?.aiBusy)) return false;
  // Every other choice overtakes one still settling, the role already shown too.
  const switching = ++switches;
  const first = getState();
  const opening = authorSnapshot(first.snapshot)?.workspaceKey;
  if (!opening) return false;
  if (viewAsRole(first) === role) return true;
  if (role && unavailableNow(first)) return false;
  const { problems, finish } = await settleEdits();
  finish();
  // An edit that did not land (already said) is left with the role it was typed under: no other role's editor opens
  // over it. Back to Author always goes, where Project health can finish it.
  if (problems.length && role) return false;
  const s = getState();
  const author = authorSnapshot(s.snapshot);
  if (switching !== switches || author?.workspaceKey !== opening) return false;
  if (role && unavailableNow(s)) return false;
  const was = viewAsRole(s);
  if (was === role) return true;
  const update: Partial<State> = {};
  if (!was)
    authorLayout = {
      opening,
      layout: { leftTab: s.leftTab, rightTab: s.rightTab, workspace: s.workspace, aiOpen: s.aiOpen, dockOpen: s.dockOpen }
    };
  // Each role's preview begins afresh, with a name of its own: no History step is its own until one of its edits makes it.
  const view: ViewAs | null = role ? { opening, role, id: newId() } : null;
  if (!role && authorLayout?.opening === opening) {
    Object.assign(update, authorLayout.layout);
    authorLayout = null;
  }
  // A copy editor's panels from the first frame, as a live session's guest has them (the editor's own rules keep them).
  if (role === 'copy-editor') {
    if (s.leftTab && !remoteLeftTabs(role).has(s.leftTab)) update.leftTab = 'pages';
    if (!remoteRightTabs(role).has(s.rightTab)) update.rightTab = 'inspect';
  }
  // Comment pin mode ends with the author's editor as well (commentModeRefusal): pins are for the AI, which waits.
  setState({ ...update, viewAs: view, snapshot: viewedSnapshot(author, view) });
  return true;
}

/**
 * Whether a preview can't begin now, said when it can't: View as offers it as the menu opens, which may be stale, and
 * the calls under way (`underWay`) are asked only here, as they are none of the store's.
 */
function unavailableNow(s: State): boolean {
  const opening = authorSnapshot(s.snapshot)?.workspaceKey;
  const why = viewAsUnavailable(s) ?? (opening && busyIn(opening) ? UNDER_WAY : null);
  if (why) toast(why, 'info');
  return !!why;
}

/** The preview being ended because an AI edit started (settleViewAs), so it is ended once. */
let endingFor: string | null = null;

/**
 * An AI edit starting while a preview is on: one the author asked for before it began that waited its turn in main, or
 * one found under way after the window reloaded. The AI changes the author's own project, so the editor goes back to
 * Author view, where its work shows and can be stopped, and says so. Called as the store changes (App).
 */
export function settleViewAs(s: State) {
  const view = s.viewAs;
  if (!view || !viewAsRole(s) || !authorSnapshot(s.snapshot)?.aiBusy || endingFor === view.id) return;
  const ending = (endingFor = view.id);
  void setViewAs(null)
    .then((back) => back && toast('The AI started on your request, so the editor is back in Author view.', 'info'))
    .catch(() => undefined)
    .finally(() => {
      if (endingFor === ending) endingFor = null;
    });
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
  'revision',
  'flush',
  'previewRouteReady',
  'warmPreviewRoute',
  'setPreviewShopView',
  'retryPreview',
  'starterPicture',
  'checkThemeSwitch',
  'copy',
  'copyComponent',
  'reviewAiTurn',
  'reviewVariation',
  'checkVariation',
  'aiTurnCaptures',
  'aiTurnChanges',
  'reviewImport',
  'stagePastedImages',
  'releasePastedImages',
  'downloadImages',
  'savedComponents',
  'savedStyles',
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
  'stopCheck',
  'previewLog',
  'codeIntel',
  'cancelPostImport',
  'cancelRecordImport',
  'stopPostRead',
  'reviewContentImport',
  'hostingProductionUrl',
  'hostingDetectLinks',
  'hostingVisitorAccess',
  'hostingPublishScripts',
  'hostingEnv',
  'hostingDomainDns',
  'gitRemoteCheck',
  'checkPackageUpdates',
  'checkPackageAdvisories'
]);
/** Where the author left the editor: the preview never moves it, so what the project keeps of it stays the author's. */
const PROJECT_KEPT: ReadonlySet<string> = new Set(['saveLocalState', 'keepPage', 'keepPlace']);
/**
 * The AI's methods a preview leaves as they are: this computer's providers and keys, reading conversations, captures
 * and describing a picture (which change nothing), and stopping work under way. Anything else would send a request,
 * whose changes are held to the project's own rules alone, or change the project's conversations (opening one can
 * check out the design it holds).
 */
const AI_OPEN: ReadonlySet<string> = new Set([
  'providers',
  'setKey',
  'connect',
  'testProvider',
  'localModels',
  'localContext',
  'conversations',
  'readConversation',
  'shownConversation',
  'forkPoints',
  'chooseTextFiles',
  'choosePageFolder',
  'captureScreenshot',
  'captureFrame',
  'screenshot',
  'stop',
  'cancelFix',
  'describeImage',
  'cancelDescribeImage',
  'describerChoice',
  'bundledModel',
  'cancelPersonalize'
]);
/** The projects' methods that would change the open project itself: repairing it, or deleting a WordPress start. */
const PROJECTS_CHANGES: ReadonlySet<string> = new Set(['repair', 'discardWordPressStart']);
/** A live session hosted from the preview would hand the project over as the author's. */
const LIVE_CHANGES: ReadonlySet<string> = new Set(['start']);
/** The project's notes a copy editor leaves as they are (lib/notes.ts noteRights): a client in Content mode has them. */
const NOTE_CHANGES: ReadonlySet<string> = new Set(['add', 'resolve', 'edit', 'delete']);
/** The author's AI calls that start work on the site's design, or change it (#5403): a request, a turn undone, a repair. */
const AI_CHANGES: ReadonlySet<string> = new Set(['send', 'tryVariations', 'undoTurn', 'fixCode']);
/** The author's calls that put pictures and files into the site's library, or change one there (#5403). */
const ASSET_WRITES: ReadonlySet<string> = new Set(['importAssets', 'editImage']);

/** `target`, followed until it ends as a picture or file on its way into opening `opening`'s library (lib/pending
 *  trackAssetWrite). */
function tracked(opening: string, target: Call): Call {
  return (...args: unknown[]) => {
    const result = target(...args);
    if (result instanceof Promise) trackAssetWrite(opening, result);
    return result;
  };
}

/** Whether a preview would hold this call back (`viewAsCall`): one that changes the project, publishes it or asks the AI. */
function heldInPreview(ns: string, name: string): boolean {
  switch (ns) {
    case 'project':
      return !PROJECT_OPEN.has(name) && !PROJECT_KEPT.has(name);
    case 'ai':
      return !AI_OPEN.has(name);
    case 'projects':
      return PROJECTS_CHANGES.has(name);
    case 'live':
      return LIVE_CHANGES.has(name);
    default:
      return false;
  }
}

/**
 * The calls of that kind the author's own editor has under way, by the opening they were made in: an AI request, a
 * conversation putting its design on the site (#5170), a restore, a publish. A preview begins only once none is, so
 * nothing one of them does lands under it.
 */
const underWay = new Map<string, number>();
const busyIn = (opening: string) => (underWay.get(opening) ?? 0) > 0;

/** `target`, counted under way in `opening` from when it is called (at once, in the order it was asked) until it settles. */
function counted(opening: string, target: Call): Call {
  return (...args: unknown[]) => {
    underWay.set(opening, (underWay.get(opening) ?? 0) + 1);
    const done = () => {
      const left = (underWay.get(opening) ?? 1) - 1;
      if (left > 0) underWay.set(opening, left);
      else underWay.delete(opening);
    };
    let result: unknown;
    try {
      result = target(...args);
    } catch (e) {
      done();
      throw e;
    }
    // Handed back as it is: a wrapper promise would settle a tick after the caller's, so a caller that waits on the
    // call would read the editor before its result (a notice's Undo error, say) was shown.
    if (result instanceof Promise) {
      result.then(done, done);
      return result;
    }
    done();
    return result;
  };
}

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
  return (batch: unknown, opts?: unknown): Promise<unknown> => {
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
    const key = (k: unknown) => (typeof k === 'string' ? `view-as:${view.id}:${k}` : k);
    // A copy editor's batch is one History step, as a guest's is: each step is checked as the batch leaves the project.
    const { steps, ...rest } = o;
    return Promise.resolve(
      target(batch, {
        ...rest,
        ...(o.coalesceKey !== undefined ? { coalesceKey: key(o.coalesceKey) } : {}),
        ...(Array.isArray(steps) && view.role !== 'copy-editor' ? { steps: steps.map(key) } : {}),
        viewAs: view.role,
        preview: view.id
      })
    );
  };
}

/**
 * Undo and Redo in the preview: only a step the preview's own edits made (its History entry's `preview`), the one the
 * editor last showed or the one the caller pinned, and pinned to it, so the project's moving on meanwhile refuses it
 * rather than taking another. With no step shown, nothing is taken. Presses sent together (#5305) take the preview's
 * own steps in a row from there, and stop before the first it did not make.
 */
function previewHistory(view: ViewAs, name: 'undo' | 'redo' | 'undoEntry', target: Call): Call {
  return (...args: unknown[]) => {
    const author = authorSnapshot(getState().snapshot);
    if (!author || author.workspaceKey !== view.opening) return Promise.resolve(undefined);
    const refuse = (action: 'undo' | 'redo') => Promise.resolve(refused(author.revision, notInPreview(view.role, action)));
    const entries = author.history.entries;
    const owned = (id: unknown) =>
      typeof id === 'string' &&
      previewOwns(
        view,
        entries.find((e) => e.id === id)
      );
    if (name === 'undoEntry') return owned(args[0]) ? target(...args) : refuse('undo');
    const cursor = entries.filter((e) => e.applied).length;
    const step = name === 'undo' ? entries[cursor - 1] : entries[cursor];
    // A step pinned already (a press that waited behind another) stays as it was asked.
    const given = (name === 'undo' ? args[1] : args[0]) as HistoryExpectation | undefined;
    const id = given?.entryId ?? step?.id;
    if (id === undefined) return Promise.resolve(undefined);
    if (!owned(id)) return refuse(name);
    let pinned: HistoryExpectation = given ?? { workspaceKey: view.opening, revision: author.revision, entryId: id };
    if (pinned.count !== undefined) {
      const at = entries.findIndex((e) => e.id === id);
      const way = name === 'undo' ? -1 : 1;
      let own = 1;
      while (own < pinned.count && owned(entries[at + way * own]?.id)) own++;
      pinned = { ...pinned, count: own };
    }
    return name === 'undo' ? target(args[0], pinned) : target(pinned);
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
  if (!view || !role) {
    // The author's own editor's: counted while under way, so no preview begins meanwhile (viewAsUnavailable).
    const opening = authorSnapshot(s.snapshot)?.workspaceKey;
    if (!opening || isRemoteOpening(opening) || !heldInPreview(ns, name)) return null;
    // Asked for while main opens another conversation (#5403): made on the design shown, it would land on whichever
    // design the site has by then. Refused, as an edit is (store sendEdit).
    if ((ns === 'project' || (ns === 'ai' && AI_CHANGES.has(name))) && switchingIn(opening))
      return () => Promise.reject(new Error(SWITCHING));
    // Pictures and files on their way into the library land on the site's design as it is when they are saved: a move
    // to another conversation waits for them, as for an edit.
    if (ns === 'project' && ASSET_WRITES.has(name)) return counted(opening, tracked(opening, target));
    return counted(opening, target);
  }
  const refuse: Call = () => Promise.reject(new ViewAsRefused(role));
  switch (ns) {
    case 'project':
      if (name === 'apply') return previewApply(view, target);
      if (name === 'undo' || name === 'redo' || name === 'undoEntry') return previewHistory(view, name, target);
      if (PROJECT_KEPT.has(name)) return () => Promise.resolve(undefined);
      if (name === 'importAssets')
        // Its History step is the preview's own (ImportChoices.preview), so Undo in the preview takes it back.
        return (...args: unknown[]) =>
          role === 'content' && contentImport(args[0], args[1])
            ? target(args[0], args[1], {
                ...((args[2] as ImportChoices | undefined) ?? { opening: view.opening, files: [] }),
                preview: view.id
              })
            : refuse();
      return PROJECT_OPEN.has(name) ? null : refuse;
    case 'ai':
      return AI_OPEN.has(name) ? null : refuse;
    case 'projects':
      return PROJECTS_CHANGES.has(name) ? refuse : null;
    case 'live':
      return LIVE_CHANGES.has(name) ? refuse : null;
    case 'notes':
      return role === 'copy-editor' && NOTE_CHANGES.has(name) ? refuse : null;
    default:
      return null;
  }
}

// Every call to this computer's project is asked here while a preview is on: none is made before this module is.
transport.hold(viewAsCall);
