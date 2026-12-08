import type { BuilderApi, EditorDestination, KeptDraft, ProjectSnapshot, RemoteState, RunStatus } from '@shared/api';
import type { GuestRole } from '@shared/live/limits';
import type { ApplyResult, EditBatch } from '@shared/ops';
import type { LibraryFontRef } from '@catalogue/font-library';
import type { Presence } from '@shared/live/messages';
import type { LiveProjectSnapshot } from '@shared/live/snapshot';
import type { LiveNoteResult, NoteDraft } from '@shared/live/notes';
import type { LiveAiTurn } from '@shared/live/ai';
import { LIVE_BATCH_LABEL_MAX } from '@shared/live/limits';
import { readsProject } from '@shared/live/roles';
import { refKey, type ProjectState } from '@shared/types';
import { pageShowing } from '@shared/page-shell';
import { isSyncedCollection } from '@shared/collections';
import {
  api,
  confirmDialog,
  getState,
  keepUnsent,
  memoryRelease,
  offlineHeld,
  replayOfflineHeld,
  restoreOfflineHeld,
  SAID_ELSEWHERE,
  setState,
  toast,
  transport,
  useStore,
  type HeldEdit,
  type State
} from '../store';
import { IDLE_LIVE, sharedSelection } from './live-session';
import { presenceOf } from './live-host';
import {
  remoteApplyResult,
  remoteOffline,
  remoteOpening,
  remoteSnapshot,
  VIEWER_REASON,
  type AdmittedRemote
} from '@shared/remote-snapshot';
import { copyBatchProblem, copyEditing, copyGrant } from './copy-only';
import { HOST_PUBLISHED_ENTRY, publishedEntryEdit } from '@engine/guest-edits';
import { endEditingHold, prepareToLeave } from './leave';
import { readUnsent, sameUnsent, typedBeingSent, type UnsentText } from './pending';
import { fieldKey } from '@shared/held';
import { keptDraftsIn } from './kept-drafts';
import { aiFeaturesOn } from './ai-features';
import { postAt, type PostRef } from './posts';
import type { RemoteApi } from './transport';

/** The AI features switch (#3385) every AI gate here reads; a state without settings counts as on. */
type AiSwitch = { settings?: State['settings'] };

/**
 * The editor's side of being a guest in another computer's live session: the remote shell (#766). The main process
 * holds the connection (src/main/live/guest.ts); this follows it, shows the host's project in the editor while this
 * app is admitted, routes the editor's calls to the host through the transport (lib/transport.ts), and puts the editor
 * back on this computer's own projects, with nothing of the session left, when it ends.
 *
 * Everything is by join: a late answer or event for a join that has ended never reaches the editor.
 */

/** The join the editor shows, with what the host last sent of its project and the editor's snapshot made from it. */
interface Shown {
  joinId: string;
  remote: RemoteApi;
  /**
   * Whether this guest's role reads the host's project (#4324), as the state last said: a viewer's does not, so its
   * editor holds none of it and the window shows the host's preview instead (RemoteViewer).
   */
  reads: boolean;
  /**
   * Counts the times the editor let the host's project go for the guest being made a viewer: an answer to anything
   * asked before that (the project, an edit) is of a time gone, even once the guest is made an editor again.
   */
  period: number;
  /**
   * Whether the window has shown the host's preview in the editor's place in this join (a viewer's, #4324): it goes on
   * doing so, rather than the join's waiting room, while a project the guest may read again is on its way.
   */
  watched: boolean;
  live: LiveProjectSnapshot | null;
  snapshot: ProjectSnapshot | null;
  /** Edits the host has made, waiting for the editor to hold the project at their revision (remoteApi's apply). */
  waiters: Array<{ revision: number; resolve: () => void }>;
  /**
   * Typed text sent to the host, until the edit is done with (#1462): an ending before the host answers leaves it
   * uncertain; one after the host refused it (an out-of-date edit being read again) leaves it known to be unsent.
   */
  sending: Set<Sending>;
  /** Of those, the ones the ending kept to copy: their answer, when it comes, has already been said. */
  keptSending: Set<Sending>;
  /**
   * Edits typed while the connection was down (#4650), as the main process keeps them for the join: by held edit, the
   * draft each is kept as and what was kept, so only a change is sent again and a held edit gone is let go there too.
   */
  offline: Map<number, { draft: KeptDraft; data: string }>;
  /** The editing period whose kept edits have been asked for, once the editor holds the host's project in it. */
  restored: number | null;
  /** Sending the edits typed while the connection was down, and whether more came to send meanwhile. */
  replaying: boolean;
  replayAgain: boolean;
  /** Stops following the editor for those edits, as the join ends. */
  unfollow: () => void;
}

/** Typed text on its way to the host, and whether the host has refused it yet. */
type Sending = UnsentText & { refused?: boolean };
let shown: Shown | null = null;

/** Whether the editor shows another computer's project now. */
export const showsRemote = () => shown !== null;
/** The join the store's remote state names, when it is admitted. */
export const admittedRemote = (s: Pick<State, 'remote'>): AdmittedRemote | null => (s.remote.phase === 'admitted' ? s.remote : null);
/** Whether the editor shows the host's project as a guest (any phase of an admitted join). */
export const isRemoteShell = (s: Pick<State, 'remote' | 'snapshot'>) =>
  s.remote.phase === 'admitted' && s.snapshot?.workspaceKey === remoteOpening(s.remote.joinId);
/** Whether this app is let into another computer's live session as a viewer, which is never sent the host's project (#4324). */
export const isRemoteViewer = (s: Pick<State, 'remote'>) => s.remote.phase === 'admitted' && !readsProject(s.remote.role);
/**
 * Whether the window shows the host's preview, with its notes, in place of an editor (RemoteViewer): let into a live
 * session with no editor of the host's project open, as a viewer, which holds none of the project; or made more than
 * a viewer since, while the project is on its way (or too large to come). A guest let in to edit waits for the
 * project in the join's own dialog instead (JoinLive).
 */
export const showsRemotePreview = (s: Pick<State, 'remote' | 'snapshot'>) =>
  s.remote.phase === 'admitted' &&
  !isRemoteShell(s) &&
  (!readsProject(s.remote.role) || (shown?.joinId === s.remote.joinId && shown.watched));

/**
 * The sidebar views a guest has: the host's pages, their layers, what can be inserted from the host's project, the
 * site's components to browse read-only (#3472), and Site settings (#2894), whose Site details a viewer and a
 * collaborator had in Site styles before.
 */
export const REMOTE_LEFT_TABS: ReadonlySet<string> = new Set(['pages', 'layers', 'insert', 'components', 'site']);
/**
 * A collaborator also writes the host's collections' entries, in the Content view, and pages' and entries' search
 * text, in the SEO view (#2187). A viewer has neither.
 */
export const COLLABORATOR_LEFT_TABS: ReadonlySet<string> = new Set([...REMOTE_LEFT_TABS, 'posts', 'seo']);
/**
 * A copy editor (#1318) inserts nothing: it has the pages and their layers, and the Content and SEO views (#2187). The
 * site's design views are not its own, as Content mode leaves them out (Insert and Components, DESIGN_TABS).
 */
export const COPY_EDITOR_LEFT_TABS: ReadonlySet<string> = new Set(['pages', 'posts', 'layers', 'seo']);
/** The sidebar views a guest holding `role` has. */
export const remoteLeftTabs = (role: GuestRole | null | undefined): ReadonlySet<string> =>
  role === 'copy-editor' ? COPY_EDITOR_LEFT_TABS : role === 'collaborator' ? COLLABORATOR_LEFT_TABS : REMOTE_LEFT_TABS;
/**
 * Whether the sidebar's list, or the workspace held in the centre (#2886), is one a guest holding `role` does not have:
 * a workspace held with its list hidden is the guest's only while its list is.
 */
export const guestViewRefused = (s: { leftTab: string | null; workspace: string | null }, role: GuestRole | null | undefined): boolean => {
  const allowed = remoteLeftTabs(role);
  return (!!s.leftTab && !allowed.has(s.leftTab)) || (!!s.workspace && !allowed.has(s.workspace));
};
/**
 * What of a page's or an entry's search and sharing settings the editor writes (#2187): `all` over this computer's own
 * project; for a collaborator, `sharing` (the search title and description, and the sharing image); for a copy
 * editor, `text` (the search title and description); for a viewer, `none`. Whether search engines and the site's own
 * search list it, its canonical address, its revision date and its structured data stay the host's
 * (shared/live/capabilities.ts).
 */
export type GuestSeoScope = 'all' | 'sharing' | 'text' | 'none';
export function guestSeoScope(s: Pick<State, 'remote' | 'snapshot'>): GuestSeoScope {
  // A copy editor's grant is the project's own word for it, whatever the join says.
  if (copyGrant(s.snapshot)) return 'text';
  if (!isRemoteShell(s)) return 'all';
  const role = shellRole(s);
  return role === 'collaborator' ? 'sharing' : role === 'copy-editor' ? 'text' : 'none';
}
/**
 * Whether a live session's guest can't write the host's project now: a viewer, or a collaborator or copy editor whose
 * editing is paused (the host's AI making changes, the project read-only). False over this computer's own project.
 */
export const guestHeld = (s: Pick<State, 'remote' | 'snapshot'>): boolean =>
  isRemoteShell(s) && !!s.snapshot?.readOnly && !copyEditing(s.snapshot);
/** Whether the editor offers the SEO view: over this computer's own project, or to a guest whose role writes search text (#2187). */
export const seoViewOffered = (s: Pick<State, 'remote' | 'snapshot'>): boolean =>
  !isRemoteShell(s) || remoteLeftTabs(shellRole(s)).has('seo');
/** The right panel's views a guest has: the Inspector and Site styles. The project brief is the host's. */
export const REMOTE_RIGHT_TABS: ReadonlySet<string> = new Set(['inspect', 'styles']);
/**
 * Whether a guest holding `role` has the AI column (#769, #2895): a collaborator, for its own requests to the host's
 * AI, which says when the host has not allowed them. A viewer and a copy editor never have it.
 */
export const remoteAiOffered = (role: GuestRole | null | undefined): boolean => role === 'collaborator';
/** How this collaborator's own request to the host's AI stands, while one runs (#769); null when none does. */
export function remoteRunStatus(s: Pick<State, 'remoteAi'>): RunStatus | null {
  const ai = s.remoteAi;
  if (!ai?.activeRunId) return null;
  const turn = ai.turns.find((t) => t.runId === ai.activeRunId);
  return turn?.result ? null : (turn?.status ?? 'preparing');
}
/** The host's AI as this collaborator may use it in the join shown (#769): null for any other guest or join. */
function guestAi(s: Pick<State, 'remote' | 'snapshot' | 'remoteAi'>): NonNullable<State['remoteAi']> | null {
  const remote = admittedRemote(s);
  if (!remote || remote.role !== 'collaborator' || !isRemoteShell(s)) return null;
  return s.remoteAi?.joinId === remote.joinId && s.remoteAi.access.allowed ? s.remoteAi : null;
}
/**
 * Whether Fix with AI and Write or Improve with AI are offered (#1854). On this computer's own project, unless
 * it is open read-only. In the remote shell, only to a collaborator the host has allowed AI editing, whose AI view takes
 * the request: a viewer and a copy editor have no AI view at all.
 */
export function aiHandoffOffered(s: Pick<State, 'remote' | 'snapshot' | 'remoteAi'> & AiSwitch): boolean {
  // AI features off (#3385) offers none, over this computer's project or the host's.
  if (!aiFeaturesOn(s)) return false;
  if (isRemoteShell(s)) return guestAi(s) !== null;
  return !!s.snapshot && !s.snapshot.readOnly;
}
/**
 * Why a request can't go to the host's AI from a handoff now, or null when it can: the collaborator's own request
 * still running, or none left of the host's allowance. Only for a collaborator offered one (aiHandoffOffered).
 */
export function guestAiWaits(s: Pick<State, 'remote' | 'snapshot' | 'remoteAi'>): string | null {
  const ai = guestAi(s);
  if (!ai) return null;
  if (remoteRunStatus(s)) return 'Your request to the host’s AI is still running. Wait for it to finish, then try again.';
  if (ai.access.turnsLeft === 0) return 'You have used all the AI requests the host allowed in this session.';
  return null;
}
/** A copy editor (#1318) has the Inspector alone: the site's styles are the host's to change. */
export const COPY_EDITOR_RIGHT_TABS: ReadonlySet<string> = new Set(['inspect']);
/** The right panel's views a guest holding `role` has. */
export const remoteRightTabs = (role: GuestRole | null | undefined): ReadonlySet<string> =>
  role === 'copy-editor' ? COPY_EDITOR_RIGHT_TABS : REMOTE_RIGHT_TABS;
/**
 * The dialogs a guest can open over the host's project: this computer's own Settings and column grid, those whose
 * edits a collaborator may make, the Command Menu, and Project health over the findings the host shares (#1797,
 * #1853), each offering only what the guest's role reaches (guestCommand, guestReaches). Every other dialog (export, code, history
 * and versions, components, imports) is the host's, and is never shown in the remote shell.
 */
export const REMOTE_MODALS: ReadonlySet<string> = new Set([
  'settings',
  'find',
  'delete-page',
  'delete-pages',
  'set-home',
  'swap-component',
  'paste-style',
  'cmdk',
  'health',
  // The canvas's column grid (#4514): the guest's own view, kept on this computer.
  'column-grid',
  'alt-text'
]);
/** The guest's role while the editor shows the host's project; null over this computer's own project. */
export const shellRole = (s: Pick<State, 'remote' | 'snapshot'>): GuestRole | null =>
  isRemoteShell(s) && s.remote.phase === 'admitted' ? s.remote.role : null;
/**
 * Whether a live session's writing guest (a collaborator or a copy editor) only reads this post (#4323): it is
 * published, so what visitors read of it is the host's to change. The guest previews it and leaves a note on it instead.
 */
export const guestReadsPost = (s: Pick<State, 'remote' | 'snapshot'>, post: PostRef | null | undefined): boolean => {
  const role = shellRole(s);
  return (role === 'collaborator' || role === 'copy-editor') && !!s.snapshot && postAt(s.snapshot.state, post)?.draft === false;
};
/**
 * Whether the editor offers Edit with AI (#2778): over this computer's own project, or to a guest whose role has the
 * AI view (a collaborator, which says there when the host hasn't allowed it). A viewer and a copy editor have none.
 */
export const aiChatOffered = (s: Pick<State, 'remote' | 'snapshot'> & AiSwitch): boolean =>
  aiFeaturesOn(s) && (!isRemoteShell(s) || remoteAiOffered(shellRole(s)));
/**
 * Whether the editor offers changes to the page's structure and styles (#2778): moving, dragging, duplicating,
 * wrapping, deleting, copying and pasting elements or styles. Over this computer's own project, or to a collaborator,
 * whether or not its editing is paused right now. A viewer changes nothing, and a copy editor only words and pictures.
 */
export const structureOffered = (s: Pick<State, 'remote' | 'snapshot'>): boolean =>
  !copyGrant(s.snapshot) && (!isRemoteShell(s) || shellRole(s) === 'collaborator');
/**
 * Whether Edit with AI is offered for what is selected (#2778): over this computer's own project, or to a collaborator
 * the host has allowed AI editing (aiHandoffOffered). The shortcut still opens a collaborator's AI view, which says
 * when the host hasn't allowed it.
 */
export const editWithAiOffered = (s: Pick<State, 'remote' | 'snapshot' | 'remoteAi'> & AiSwitch): boolean =>
  aiFeaturesOn(s) && (!isRemoteShell(s) || aiHandoffOffered(s));
/** Why Edit with AI isn't offered to the guest shown (aiChatOffered), or null when it is. */
export function aiChatUnavailable(s: Pick<State, 'remote' | 'snapshot'>): string | null {
  // A guest's role, only: AI features turned off on this computer hide every way here instead (#3385).
  if (!isRemoteShell(s) || remoteAiOffered(shellRole(s))) return null;
  return shellRole(s) === 'copy-editor'
    ? 'AI isn’t part of a copy editor’s role in this live session. Change the words and pictures in the Inspector, or on the page.'
    : 'AI isn’t part of a viewer’s role in this live session. Ask the host to make you a collaborator.';
}
/**
 * The Command Menu's commands every guest has (#1853): going to a page, looking at it at another width or zoom or in Preview,
 * the panels' toggles, Find and replace, this computer's Settings, Project health, and leaving. Copy and Paste are the
 * host's project's own clipboard, and Undo and Redo a role that edits has for its own edits alone (guestCommand);
 * exporting, versions, the brief, components and opening another project are the host's, or this computer's once the
 * guest has left.
 */
const GUEST_COMMANDS: ReadonlySet<string> = new Set([
  'find',
  // The alt text list (#4143): a guest's holds are said on each image there.
  'alt-text',
  'preview',
  'edit',
  'desktop',
  'tablet',
  'phone',
  // The canvas's zoom (#4198) and its column grid (#4514): the guest's own view of it.
  'zoom-in',
  'zoom-out',
  'zoom-fit',
  'zoom-100',
  'column-grid',
  'column-grid-settings',
  'outline',
  'sidebar',
  'dock',
  'settings',
  'settings-ai',
  'keyboard-shortcuts',
  'health',
  'close'
]);
/**
 * Whether the Command Menu offers the command `id` to a guest holding `role`, which can edit the host's project now
 * when `writable`: the sidebar's and the right panel's views it has, the AI view for a collaborator, and adding a page
 * or inserting only while it can edit and has the Insert view.
 */
export function guestCommand(id: string, role: GuestRole, writable: boolean): boolean {
  if (id.startsWith('page:')) return true;
  if (id.startsWith('panel:')) return remoteLeftTabs(role).has(id.slice('panel:'.length));
  // Site settings, its Site details fields (#2894) and its sections (#2896), for a role with the workspace.
  if (id === 'settings:site' || id.startsWith('details:') || id === 'redirects' || id.startsWith('site-'))
    return remoteLeftTabs(role).has('site');
  if (id === 'styles') return remoteRightTabs(role).has('styles');
  if (id === 'ai') return remoteAiOffered(role);
  if (id === 'header-menu') return writable && remoteRightTabs(role).has('inspect');
  if (id === 'inspector') return remoteRightTabs(role).has('inspect');
  // Changing how a page is arranged (inserting, and the selection's actions) is a collaborator's, while they may write.
  if (id === 'newpage' || id.startsWith('ins:') || id.startsWith('sel:')) return writable && remoteLeftTabs(role).has('insert');
  // Its own edits (#4648): a role that edits undoes and redoes them, offered while there is one to take.
  if (id === 'undo' || id === 'redo') return role !== 'viewer';
  return GUEST_COMMANDS.has(id);
}
/**
 * Whether a guest's insert can land where things go now (#1853): only on a page. A collection's layout, shown in
 * Preview for an entry a visitor went to, is the host's, which refuses anything put there.
 */
export const guestInsertsOn = (owner: { kind: string } | null): boolean => owner?.kind === 'page';
/**
 * Whether a guest reaches the shared header or footer, or a page's element, on one of the host's pages: the editor
 * never opens a collection's layout or a component for a guest to edit (Editor), so a part only a post's page shows
 * is out of reach. With `nodeId`, the shared part's element itself: one in another language's version of it is
 * reached only while a page shows that version.
 */
export function guestReachesOwner(state: ProjectState, owner: { kind: string; id: string }, nodeId?: string): boolean {
  if (owner.kind === 'page') return Object.hasOwn(state.pages, owner.id);
  return owner.kind === 'shell' && pageShowing(state, owner.id, undefined, nodeId) !== undefined;
}
/**
 * Whether a guest holding `role` reaches where Project health, an SEO finding or the Command Menu would take it to
 * fix something (#1853): Site settings and Site styles only with those views; a page's Search & sharing settings in the Inspector, of
 * which a copy editor's shows the search title and description (#2187); an entry's words and search text in the
 * writer, for a role with the Content view, in a collection kept in the project (#2187); and a field or a form's
 * setting on a page or the shared parts, which a copy editor is shown on the page instead (its Inspector is its own).
 */
export function guestReaches(dest: EditorDestination, role: GuestRole, state: ProjectState): boolean {
  switch (dest.kind) {
    // Every site setting is in Site settings (#2894, #2896).
    case 'site':
      return remoteLeftTabs(role).has('site');
    case 'colors':
      return remoteRightTabs(role).has('styles');
    // Deployment and API endpoints are the host's: never shown in the remote shell. So are what puts a collection's empty
    // index right (#4213): publishing an entry, and the collection's settings.
    case 'siteSection':
    case 'collection':
      return false;
    case 'pageSeo':
      return Object.hasOwn(state.pages, dest.pageId) && (role !== 'copy-editor' || dest.field === 'title' || dest.field === 'description');
    case 'entry': {
      const collection = Object.hasOwn(state.collections, dest.collectionId) ? state.collections[dest.collectionId] : undefined;
      return (
        remoteLeftTabs(role).has('posts') &&
        !!collection &&
        !isSyncedCollection(collection.settings) &&
        Object.hasOwn(collection.entries, dest.entryId) &&
        dest.field !== 'canonical' &&
        dest.field !== 'structuredType'
      );
    }
    case 'element':
      return guestReachesOwner(state, dest.owner);
    default:
      return role !== 'copy-editor' && guestReachesOwner(state, dest.owner);
  }
}
/** The File menu's commands that open or act on a project of this computer's: a guest leaves the session first. */
export const LOCAL_PROJECT_COMMANDS: ReadonlySet<string> = new Set([
  'new-project',
  'open-project',
  'open-project-folder',
  'open-recent',
  'open-path',
  'duplicate-project',
  'version-history',
  'save-version',
  'publish',
  'publish-changes',
  'export',
  'import',
  'join-live'
]);

/**
 * The project revision a page the canvas starts loading now will show. Locally the editor's own: its preview serves
 * the project as it is. For the host's project, the revision the host last said its preview serves (a page loaded
 * after that is at least that one), or, before it said one, the snapshot's.
 */
export function loadedRevision(s: Pick<State, 'snapshot' | 'remote'>): number {
  const revision = s.snapshot?.revision ?? 0;
  return isRemoteShell(s) && s.remote.phase === 'admitted' && s.remote.previewRevision !== null ? s.remote.previewRevision : revision;
}

/** What a guest is told when the host undid one of their changes, named as the host's History names it (#2192). */
export const undoneByHost = (label: string) => `The host undid your change “${label}”.`;

/**
 * Follow this app's place in another computer's live session: its state, the host's project, reloads of its preview
 * and the others' presence. Returns the unsubscribers.
 */
export function followRemote(): Array<() => void> {
  let events = 0;
  const offs = [
    api.on('remote:state', (state) => {
      events++;
      applyRemoteState(state);
    }),
    api.on('remote:changed', ({ joinId, snapshot }) => {
      if (shown?.joinId === joinId) takeLive(shown, snapshot);
    }),
    api.on('remote:reload', ({ joinId, revision }) => {
      if (shown?.joinId !== joinId) return;
      const at = getState().remoteReload;
      setState({ remoteReload: { seq: at.seq + 1, revision: revision ?? at.revision } });
    }),
    api.on('remote:presence', (presence) => {
      const remote = getState().remote;
      if (remote.phase !== 'idle' && remote.joinId === presence.joinId) setState({ remotePresence: presence });
    }),
    api.on('remote:ai', (ai) => {
      if (shown?.joinId === ai.joinId) setState({ remoteAi: ai });
    }),
    // The host's pinned notes (#770) reach the editor as the shown project's own.
    api.on('remote:notes', ({ joinId, notes }) => {
      if (shown?.joinId === joinId) transport.emit(shown.remote, 'notes:changed', notes);
    }),
    // The host undid one of this guest's changes (#2192): the guest sees it go, and is told why.
    api.on('remote:undone', ({ joinId, label }) => {
      if (shown?.joinId === joinId) toast(undoneByHost(label), 'info');
    })
  ];
  // The host's project as the editor reads it puts this app's own copy of the sections it ships back in
  // (remoteSnapshot): a project that arrived before the theme catalogue is shown again once it has, and again each
  // time this app's themes are reloaded (#3781).
  offs.push(
    useStore.subscribe((s, prev) => {
      if (s.packs.ready && s.packs !== prev.packs && shown?.live) publish(shown, true);
    })
  );
  let gone = false;
  void api.remote
    .state()
    .then((state) => !gone && events === 0 && applyRemoteState(state))
    .catch(() => undefined);
  offs.push(() => {
    gone = true;
  });
  return offs;
}

/** Take a state the main process sent: open the host's project once admitted, follow its changes, and end with it. */
export function applyRemoteState(next: RemoteState): void {
  const prev = getState().remote;
  setState({
    remote: next,
    ...(next.phase === 'idle' || (prev.phase !== 'idle' && prev.joinId !== next.joinId) ? { remotePresence: null } : {})
  });
  if (next.phase === 'admitted') {
    if (shown?.joinId !== next.joinId) return void show(next);
    // Made a viewer, the guest's editor lets the host's project go (#4324); made more than one again, it asks for the
    // project afresh, and opens it once it has arrived.
    const reads = readsProject(next.role);
    const was = shown.reads;
    shown.reads = reads;
    if (!reads) unread(shown, next.projectName);
    else if (!was) void reopen(shown);
    else refresh(shown);
    return;
  }
  if (shown && (next.phase === 'idle' || next.joinId !== shown.joinId))
    end(next.phase === 'idle' ? next.ended : null, prev.phase === 'admitted' && prev.joinId === shown.joinId ? prev.projectName : null);
}

/** Show the host's project for an admitted join: as soon as the host's project has arrived, the editor opens it. */
async function show(admitted: AdmittedRemote): Promise<void> {
  const joinId = admitted.joinId;
  if (shown) end(null);
  const entry: Shown = {
    joinId,
    remote: remoteApi(joinId),
    reads: readsProject(admitted.role),
    period: 0,
    watched: !readsProject(admitted.role),
    live: null,
    snapshot: null,
    waiters: [],
    sending: new Set(),
    keptSending: new Set(),
    offline: new Map(),
    restored: null,
    replaying: false,
    replayAgain: false,
    unfollow: () => undefined
  };
  shown = entry;
  entry.unfollow = useStore.subscribe((s, prev) => followOffline(entry, s, prev));
  transport.use(entry.remote);
  // Nothing of this computer's own live session is shown over the host's project (none runs: no project is open),
  // and no dialog or mode of another opening is left open over it.
  setState({
    live: IDLE_LIVE,
    liveClock: null,
    remoteReload: { seq: 0, revision: null },
    remoteAi: null,
    remoteAiDraft: null,
    modal: null,
    definitionMode: null,
    templateMode: null
  });
  // This join's own AI requests, as the main process holds them (an editor page loaded part way through a join).
  void api.remote
    .ai(joinId)
    .then((ai) => shown === entry && ai && setState({ remoteAi: ai }))
    .catch(() => undefined);
  // A viewer is never sent the project (the main process answers nothing): the window shows the host's preview.
  await reopen(entry);
}

/** Whether `entry` is still the join shown, in the editing period `period`. */
const current = (entry: Shown, period: number) => shown === entry && entry.period === period;

/** Ask for the host's project and show it (made more than a viewer again too, #4324), unless the period it was asked in has gone. */
async function reopen(entry: Shown): Promise<void> {
  const period = entry.period;
  const live = await api.remote.snapshot(entry.joinId).catch(() => null);
  if (current(entry, period) && live) takeLive(entry, live);
}

/**
 * Made a viewer (#4324): the host's project is no longer this guest's to read. The editor closes it, as the session
 * ending closes it, and the window shows the host's preview and its notes for as long as the session goes on
 * (RemoteViewer). What the guest typed that the host never had is kept to copy, since a viewer edits nothing.
 */
function unread(entry: Shown, projectName: string): void {
  // Whatever was asked before now is answered into a period gone, even if nothing had arrived yet.
  entry.period++;
  entry.watched = true;
  if (!entry.live && !entry.snapshot) return;
  // A request to the host's AI being written stays with the join (#1841): it is the guest's again if the host makes it
  // a collaborator once more, and kept to copy if the session ends first.
  const asking = aiRequestsIn(getState(), entry.joinId);
  const unsent = entry.snapshot ? unsentIn(entry).filter((u) => !asking.some((a) => sameUnsent(a, u))) : [];
  for (const t of entry.sending) if (unsent.some((u) => sameUnsent(u, t))) entry.keptSending.add(t);
  const open = entry.snapshot;
  entry.live = null;
  entry.snapshot = null;
  for (const w of entry.waiters.splice(0)) w.resolve();
  if (open) transport.emit(entry.remote, 'project:closed', undefined);
  // No dialog about the host's project is left open over its preview.
  setState({ modal: null });
  if (unsent.length) keepUnsent(unsent, 'The host made you a viewer, so this wasn’t sent.', open?.state.site.name ?? projectName);
}

/** The host's project as it is now, unless it is older than the one shown, and only while this guest reads it (#4324). */
function takeLive(entry: Shown, live: LiveProjectSnapshot): void {
  if (shown !== entry || !entry.reads) return;
  if (entry.live && live.revision < entry.live.revision) return;
  entry.live = live;
  publish(entry, true);
  // Edits whose revision the editor now holds are done.
  const done = entry.waiters.filter((w) => w.revision <= live.revision);
  entry.waiters = entry.waiters.filter((w) => w.revision > live.revision);
  for (const w of done) w.resolve();
}

/**
 * The answer to an edit the join ended before the host answered. Typed text the ending kept to copy already says the
 * host may have it (#1462), so its answer says nothing more.
 */
function endedFirst(entry: Shown, sending: Sending | null): ApplyResult {
  const kept = !!sending && entry.keptSending.has(sending);
  // Still in the session, the guest was made a viewer meanwhile (#4324).
  const viewer = shown === entry;
  return {
    ok: false,
    revision: 0,
    error: {
      code: 'CANCELLED',
      message: viewer
        ? 'The host made you a viewer before it answered. Your change may have been made there.'
        : 'The live session ended before the host answered. Your change may have been made there.',
      recoverable: false,
      ...(kept ? { details: SAID_ELSEWHERE } : {})
    }
  };
}

/** How long an edit the host made waits for its revision to reach the editor before it is answered anyway. */
export const REMOTE_EDIT_ARRIVAL_MS = 5000;

/**
 * Resolves once the editor holds the host's project at `revision` or later (true), or the join ends or a while
 * passes first (false).
 */
function arrival(entry: Shown, revision: number): Promise<boolean> {
  const period = entry.period;
  if (shown !== entry || !entry.reads) return Promise.resolve(false);
  if (entry.live && entry.live.revision >= revision) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiter = { revision, resolve: () => (clearTimeout(timer), resolve(current(entry, period))) };
    const timer = setTimeout(() => {
      entry.waiters = entry.waiters.filter((w) => w !== waiter);
      resolve(false);
    }, REMOTE_EDIT_ARRIVAL_MS);
    entry.waiters.push(waiter);
  });
}

/** Ask the host for its project as it is now, for the join shown; false when it could not be read. */
async function refreshFrom(entry: Shown): Promise<boolean> {
  const period = entry.period;
  const live = await api.remote.snapshot(entry.joinId, true).catch(() => null);
  if (!current(entry, period)) return false;
  if (live) takeLive(entry, live);
  return !!live;
}

/** Something that decides what the editor may do changed (a role, the host's connection): the snapshot says so again. */
function refresh(entry: Shown): void {
  publish(entry, false);
}

/**
 * Hand the editor the host's project as the editor's snapshot. A change to the documents always goes; anything
 * else only when it changes what the snapshot says (read-only, the preview), so a deadline moving re-renders nothing.
 */
function publish(entry: Shown, changed: boolean): void {
  const remote = admittedRemote(getState());
  if (!entry.live || !entry.reads || !remote || remote.joinId !== entry.joinId || !readsProject(remote.role)) return;
  const snapshot = remoteSnapshot(remote, entry.live);
  const before = entry.snapshot;
  if (
    !changed &&
    before &&
    JSON.stringify(before.readOnly) === JSON.stringify(snapshot.readOnly) &&
    JSON.stringify(before.runtime) === JSON.stringify(snapshot.runtime) &&
    JSON.stringify(before.history) === JSON.stringify(snapshot.history)
  )
    return;
  entry.snapshot = snapshot;
  transport.emit(entry.remote, 'project:changed', snapshot);
}

/**
 * What the guest typed in the host's project that the host does not have: held edits with their text, every field and
 * composer still holding typed text, and text kept for being too long or refused by a field's check. Read while the
 * project is still the editor's, and read only: nothing is committed or sent, since the session has already ended.
 */
function unsentIn(entry: Shown): UnsentText[] {
  const opening = remoteOpening(entry.joinId);
  const s = getState();
  // With no editor of the host's project open (a viewer's window, #4324), only a request to its AI is the guest's.
  if (s.snapshot?.workspaceKey !== opening) return aiRequestsIn(s, entry.joinId);
  const found: UnsentText[] = [
    // On its way to the host as the session ended: unanswered, it may have arrived, so it is said to be uncertain. One
    // already kept to copy (the guest made a viewer meanwhile) is kept once.
    ...[...entry.sending]
      .filter((t) => !entry.keptSending.has(t))
      .map(({ refused, ...t }) => ({ ...t, ...(refused ? {} : { uncertain: true }) })),
    // A held edit being written is the send above while the host has not answered; once it has, the host has it.
    ...s.heldEdits
      .filter((h) => h.workspace === opening && h.text !== null && !(h.writing && ![...entry.sending].some((t) => t.key === h.key)))
      .map((h) => ({ key: h.key, label: h.label, text: h.text!, ...(h.uncertain ? { uncertain: true } : {}) })),
    ...readUnsent(),
    // The request to the host's AI on its way, and the one being written, held for the join whether or not the guest's
    // role has the AI panel (#1841).
    ...aiRequestsIn(s, entry.joinId),
    ...keptDraftsIn(opening).map((k) => ({ key: k.field, label: k.name ? `Edit ${k.name}` : 'Something you typed', text: k.text })),
    // Text already offered to copy (its field went away): the notice goes as the project closes, so the words are kept.
    ...s.toasts.flatMap((t) => (t.action?.copies ? [t.action.copies] : []))
  ];
  // The same text read from two places (a field showing text it keeps, a held edit being written) counts once.
  return found.filter((f, i) => f.text.trim() && found.findIndex((o) => sameUnsent(o, f)) === i);
}

/**
 * A join's requests to the host's AI the host may not have: the one on its way as the session ended (it may have
 * arrived, so it is said to be uncertain), and the words in the composer, unless they are that same request.
 */
export function aiRequestsIn(s: Pick<State, 'remoteAiDraft'>, joinId: string): UnsentText[] {
  const d = s.remoteAiDraft;
  if (d?.joinId !== joinId) return [];
  const sending = d.sending?.trim() ? [{ label: 'AI request', text: d.sending, uncertain: true }] : [];
  return d.text.trim() && d.text.trim() !== d.sending?.trim() ? [...sending, { label: 'AI request', text: d.text }] : sending;
}

/**
 * The join ended: the editor closes the host's project, as it closes one of its own, and goes back to this
 * computer's. Why it ended is said once the editor has left it (closing clears the notices). Ended without the guest
 * choosing it (#1462), what they typed that the host never had is kept to copy, each with why: the host's project
 * and its access stay as the host has them, and only the guest's own words stay here.
 */
function end(ended: { reason: string; message: string } | null, projectName: string | null = null): void {
  const entry = shown;
  if (!entry) return;
  const forced = !!ended && ended.reason !== 'left';
  const unsent = forced ? unsentIn(entry) : [];
  for (const t of entry.sending) if (unsent.some((u) => sameUnsent(u, t))) entry.keptSending.add(t);
  shown = null;
  entry.unfollow();
  for (const w of entry.waiters.splice(0)) w.resolve();
  if (entry.snapshot) transport.emit(entry.remote, 'project:closed', undefined);
  // Never shown, so never closed as a project: nothing it held may keep the next editor from taking input.
  else endEditingHold();
  transport.use(null);
  // A dialog about the host's project (Delete page, say) never stays open for whatever opens next.
  setState({ remotePresence: null, remoteAi: null, remoteAiDraft: null, remoteReload: { seq: 0, revision: null }, modal: null });
  if (!ended || !forced) return;
  // The text says why it was not sent, so it stands in for the notice; with nothing typed, the notice alone.
  if (unsent.length) keepUnsent(unsent, ended.message, projectName ?? entry.live?.state.site.name ?? 'the host’s project');
  else toast(ended.message, 'info');
}

// ---------------------------------------------------------------------------
// Edits typed while the connection was down (#4650)

/** The kind an edit typed while the connection was down is kept as, for the join. */
export const OFFLINE_EDIT_KIND = 'live-offline-edit';
/** How many times sending them waits for the host's project to be read, and how long between. */
const REPLAY_READS = 3;
export const REPLAY_READ_WAIT_MS = 1000;

/** How many edits typed in the host's project wait for the connection to come back. */
export const offlineUnsent = (s: Pick<State, 'remote' | 'heldEdits'>): number => {
  const remote = admittedRemote(s);
  return remote ? offlineHeld(s, remoteOpening(remote.joinId)).length : 0;
};

/** What the main process keeps for the join, read; none when it could not be. */
async function draftsOf(joinId: string): Promise<KeptDraft[]> {
  const read = await Promise.resolve()
    .then(() => api.remote.drafts(joinId))
    .catch(() => []);
  return Array.isArray(read) ? read : [];
}

/**
 * Keep a draft for the join in the main process; whether it was kept. Asked at once, so it reaches the main process
 * before a send made just after it (an edit being sent is kept as maybe arrived first).
 */
function keepKept(joinId: string, draft: KeptDraft): Promise<boolean> {
  try {
    return api.remote.keepDraft(joinId, draft).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

/** Let a draft kept for the join go, up to version `upTo`. */
const dropKept = (joinId: string, id: string, upTo?: number): Promise<void> =>
  Promise.resolve()
    .then(() => api.remote.dropDraft(joinId, id, upTo))
    .catch(() => undefined);

/** A held edit as it is kept for the join: by its fields and the revision typing began at, without this editor's own ids. */
function offlineDraft(h: HeldEdit): { draft: KeptDraft; data: string } {
  const kept: Partial<HeldEdit> = { ...h };
  for (const own of ['id', 'workspace', 'attempt', 'stopping', 'writing', 'kept'] as const) delete kept[own];
  // On its way to the host: put back after the editor is loaded again, it may have arrived, so it is never sent again.
  if (h.writing) kept.uncertain = true;
  return {
    // By its fields, the revision typing began at, and its place among this editor's commits: two edits of one field
    // (one being sent, a newer one held meanwhile) are kept apart.
    draft: { id: `offline:${h.key}@${h.revision ?? 0}#${h.seq}`, kind: OFFLINE_EDIT_KIND, seq: h.seq, at: Date.now(), data: kept },
    data: JSON.stringify(kept)
  };
}

/** A kept edit read back, when it is one. */
function keptOffline(d: KeptDraft): Omit<HeldEdit, 'id' | 'workspace'> | null {
  const e = d.kind === OFFLINE_EDIT_KIND ? (d.data as Partial<HeldEdit> | null) : null;
  if (!e || typeof e !== 'object' || typeof e.key !== 'string' || !Array.isArray(e.operations) || !Array.isArray(e.base)) return null;
  if (typeof e.label !== 'string' || typeof e.place !== 'string' || typeof e.seq !== 'number' || typeof e.phase !== 'string') return null;
  return e as Omit<HeldEdit, 'id' | 'workspace'>;
}

/** Whether the edits typed while the connection was down can be sent now: it is back, and the guest can edit. */
function canReplay(entry: Shown, s: State): boolean {
  const remote = admittedRemote(s);
  const opening = remoteOpening(entry.joinId);
  return (
    !!remote &&
    remote.joinId === entry.joinId &&
    !remoteOffline(remote) &&
    s.snapshot?.workspaceKey === opening &&
    !guestHeld(s) &&
    offlineHeld(s, opening).length > 0
  );
}

/**
 * Follow the editor for the edits typed while the connection was down: each is kept for the join as it changes and let
 * go there as it goes; those kept before the editor was loaded again are put back; and they are sent once the
 * connection is back, or once one is held while it is.
 */
function followOffline(entry: Shown, s: State, prev: State): void {
  const opening = remoteOpening(entry.joinId);
  if (shown !== entry || !entry.reads || s.snapshot?.workspaceKey !== opening) return;
  if (entry.restored !== entry.period) restoreOffline(entry);
  if (s.heldEdits !== prev.heldEdits) keepOffline(entry, s);
  if (!canReplay(entry, s)) return;
  // Once it can, and again whenever one more is held or the host's project moves on (a read that failed before may
  // not now).
  const was = new Set(offlineHeld(prev, opening).map((h) => h.id));
  if (!canReplay(entry, prev) || s.snapshot?.revision !== prev.snapshot?.revision || offlineHeld(s, opening).some((h) => !was.has(h.id)))
    void replayOffline(entry);
}

/** Keep each edit typed while the connection was down for the join as it changes, and let each go as it goes. */
function keepOffline(entry: Shown, s: State): void {
  const opening = remoteOpening(entry.joinId);
  const now = new Map(s.heldEdits.filter((h) => h.workspace === opening && h.cause === 'offline').map((h) => [h.id, h]));
  for (const [id, was] of entry.offline)
    if (!now.has(id)) {
      entry.offline.delete(id);
      void dropKept(entry.joinId, was.draft.id, was.draft.seq);
    }
  for (const [id, h] of now) {
    const next = offlineDraft(h);
    const was = entry.offline.get(id);
    if (was?.data === next.data) continue;
    entry.offline.set(id, next);
    if (was && was.draft.id !== next.draft.id) void dropKept(entry.joinId, was.draft.id, was.draft.seq);
    void keepKept(entry.joinId, next.draft);
  }
}

/** Put back the edits the main process kept for the join (the editor was loaded again), once per editing period. */
function restoreOffline(entry: Shown): void {
  const period = entry.period;
  entry.restored = period;
  const opening = remoteOpening(entry.joinId);
  void draftsOf(entry.joinId).then((drafts) => {
    if (!current(entry, period) || getState().snapshot?.workspaceKey !== opening) return;
    // The latest kept of each field's, should two revisions of it have been kept.
    const kept = drafts
      .flatMap((d) => {
        const e = keptOffline(d);
        return e ? [{ d, e }] : [];
      })
      .sort((a, b) => b.d.at - a.d.at)
      .filter((k, i, all) => all.findIndex((o) => o.e.key === k.e.key) === i);
    restoreOfflineHeld(
      opening,
      kept.map((k) => k.e)
    );
    // Any the editor holds a newer edit of the same fields for, or kept twice, is let go.
    const held = new Set(getState().heldEdits.map((h) => (h.cause === 'offline' ? offlineDraft(h).draft.id : '')));
    for (const d of drafts) if (d.kind === OFFLINE_EDIT_KIND && !held.has(d.id)) void dropKept(entry.joinId, d.id, d.seq);
  });
}

/**
 * Send the edits typed while the connection was down, one at a time, against the host's project as read now: never the
 * copy kept while the connection was down, which may not have the host's changes made meanwhile. More held meanwhile
 * are sent after.
 */
async function replayOffline(entry: Shown): Promise<void> {
  if (entry.replaying) {
    entry.replayAgain = true;
    return;
  }
  entry.replaying = true;
  const period = entry.period;
  try {
    do {
      entry.replayAgain = false;
      let read = false;
      for (let tries = 0; tries < REPLAY_READS && !read && current(entry, period) && canReplay(entry, getState()); tries++) {
        if (tries) await new Promise((r) => setTimeout(r, REPLAY_READ_WAIT_MS));
        read = current(entry, period) && (await refreshFrom(entry));
      }
      // Not now: unless something asked again meanwhile, the next change of the connection or the host's project does.
      if (!read || !current(entry, period) || !canReplay(entry, getState())) continue;
      await replayOfflineHeld(remoteOpening(entry.joinId), () => current(entry, period) && canReplay(entry, getState()));
    } while (entry.replayAgain && current(entry, period));
  } finally {
    entry.replaying = false;
  }
}

// ---------------------------------------------------------------------------
// Joining and leaving

/**
 * Join the live session an invite link names. A project of this computer's that is open is closed first, through the
 * usual close (it saves what is being typed, or asks); one the author keeps open keeps the join from starting, and so
 * does the author calling the join off meanwhile (`wanted` false once it is).
 */
export async function joinLive(
  inviteLink: string,
  displayName: string,
  wanted: () => boolean = () => true
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (getState().snapshot && !showsRemote()) {
    const closed = await api.projects.close().catch(() => ({ ok: false }));
    if (!closed.ok) return { ok: false, message: 'The open project was kept open, so the live session was not joined.' };
  }
  if (!wanted()) return { ok: false, message: 'Joining was called off.' };
  // Nothing a closed project left is given back while the host's project opens here (lib/release-memory.ts).
  memoryRelease.forgone();
  try {
    const result = await api.remote.join({ inviteLink, displayName });
    // Called off while the request went out: the place is given up again rather than kept for a dialog now gone.
    if (result.ok && !wanted()) {
      await api.remote.leave().catch(() => undefined);
      return { ok: false, message: 'Joining was called off.' };
    }
    return result.ok ? { ok: true } : { ok: false, message: result.message };
  } catch (e) {
    return { ok: false, message: `The live session could not be joined: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Leave the live session, or stop asking to join one. Leaving the host's project settles what is being typed first,
 * as closing a project does: it is sent to the host, or the author is asked; Keep editing stays in the session.
 */
export async function leaveLive(): Promise<boolean> {
  // Only an editor showing the host's project has typing to settle; one still opening it has none.
  if (isRemoteShell(getState()) && !(await prepareToLeave(() => undefined).catch(() => false))) return false;
  await api.remote.leave().catch(() => undefined);
  return true;
}

/**
 * Leave the live session the editor shows, once the guest says so. Every way out of the remote shell asks first (the
 * Leave session button, the session menu, the toolbar's App menu and Close Project), as the host's End
 * session does: a place the host let this guest into is only had back by asking the host again.
 */
export async function confirmLeaveLive(): Promise<boolean> {
  const remote = admittedRemote(getState());
  if (remote) {
    const ok = await confirmDialog({
      title: 'Leave the live session?',
      body: `You stop seeing ${remote.projectName}. To come back, you ask the host to let you in again.`,
      details: [
        {
          kind: 'keep',
          text:
            remote.role !== 'viewer' ? 'Changes already sent to the host’s project stay there.' : 'Nothing in the host’s project changes.'
        }
      ],
      confirmLabel: 'Leave session',
      cancelLabel: 'Stay in session',
      tone: 'caution',
      icon: 'leave'
    });
    if (!ok) return false;
  }
  return leaveLive();
}

// ---------------------------------------------------------------------------
// What the editor may ask of the host's project

/**
 * The remote shell's answers to the editor, for one join. Edits go to the host, which makes them through its own
 * pipeline; what the editor asks of a project as a matter of course (its saved state, the library, thumbnails, fonts)
 * is answered with nothing to show; everything else the host alone does is refused (lib/transport.ts), and the
 * editor never offers it while a remote project is shown.
 */
export function remoteApi(joinId: string): RemoteApi {
  const opening = remoteOpening(joinId);
  const mine = () => (shown?.joinId === joinId ? shown : null);
  const revision = () => mine()?.snapshot?.revision ?? 0;
  const local = () => window.builder;
  const ended = async (): Promise<LiveNoteResult> => ({ ok: false, message: 'That live session has ended.' });
  const historyRefused = async (): Promise<ApplyResult> => ({
    ok: false,
    revision: revision(),
    error: {
      code: 'CONFLICT',
      message: 'The host’s History is the host’s in a live session: Undo and Redo take back only your own changes, one at a time.',
      recoverable: false
    }
  });
  /**
   * Undo or Redo (#4648): this guest's own edit the host last offered (RemoteState's `history`), taken back or put back
   * on the host's computer, followed until the editor has the project it leaves, as an edit is. Never anyone else's.
   */
  const stepHistory = (direction: 'undo' | 'redo') => async (): Promise<ApplyResult> => {
    const entry = mine();
    const remote = admittedRemote(getState());
    const offered = remote?.joinId === joinId ? entry?.snapshot?.history : undefined;
    const step = (direction === 'undo' ? offered?.canUndo : offered?.canRedo) ? remote!.history[direction] : null;
    if (!entry || !entry.reads || !entry.snapshot || !step) {
      // Said as the control says it (remoteHistory): editing waits, or the host has narrowed this guest's access.
      const blocked = direction === 'undo' ? offered?.undoBlocked : offered?.redoBlocked;
      return {
        ok: false,
        revision: revision(),
        error: blocked
          ? { code: 'CANCELLED', message: blocked, recoverable: true }
          : { code: 'INVALID_ARGUMENT', message: `Nothing of yours to ${direction}.`, recoverable: true }
      };
    }
    const period = entry.period;
    const gone = () => mine() !== entry || entry.period !== period;
    const ended = (): ApplyResult => ({
      ok: false,
      revision: revision(),
      error: { code: 'SCOPE_MISMATCH', message: 'That live session has ended.', recoverable: false }
    });
    const result = await api.remote.stepHistory(joinId, direction, step.entryId);
    if (gone()) return ended();
    // As an edit's answer: the project that has it, read again when it does not come in time.
    if (result.ok)
      for (let tries = 0; tries < 3 && !gone() && !(await arrival(entry, result.revision)) && !gone(); tries++)
        if (await refreshFrom(entry)) break;
    if (!result.ok && result.error.code === 'STALE_REVISION' && !gone()) await refreshFrom(entry);
    if (gone()) return ended();
    // Taken, but the project that has it never came (grown too large to share, say): answered at the project the editor
    // has, so Undo and Redo (stepShown) never wait on what will not come.
    if (result.ok && revision() < result.revision) return remoteApplyResult({ ...result, revision: revision() }, revision());
    return remoteApplyResult(result, revision());
  };
  return {
    project: {
      snapshot: async () => mine()?.snapshot ?? null,
      apply: async (batch: EditBatch, opts?: { label?: string; opening?: string }): Promise<ApplyResult> => {
        const entry = mine();
        if (!entry || (opts?.opening !== undefined && opts.opening !== opening))
          return {
            ok: false,
            revision: revision(),
            error: { code: 'SCOPE_MISMATCH', message: 'That change was made in a live session that has ended.', recoverable: false }
          };
        // Whatever reaches here (a shortcut, a drag) is held to what the editor shows: no edit while editing is paused,
        // a copy editor's only to the words and pictures its editor offers (#1318), and no guest's to an entry published
        // in the project as this editor last had it (#4323), which the host checks again as it saves.
        // A viewer edits nothing, and holds none of the project to edit (#4324).
        if (!entry.reads)
          return { ok: false, revision: revision(), error: { code: 'CANCELLED', message: VIEWER_REASON, recoverable: false } };
        // Nothing goes before the host's project has arrived: what may be changed is not known yet.
        if (!entry.snapshot)
          return {
            ok: false,
            revision: revision(),
            error: { code: 'CANCELLED', message: 'The host’s project is still on its way. Try again in a moment.', recoverable: true }
          };
        const readOnly = entry.snapshot.readOnly;
        const grant = copyEditing(entry.snapshot);
        const published = publishedEntryEdit(entry.snapshot.state, batch.operations);
        const refused =
          (grant ? copyBatchProblem(entry.snapshot.state, grant, batch.operations) : null) ??
          (published >= 0 ? { message: HOST_PUBLISHED_ENTRY, operationIndex: published } : null);
        const held = readOnly && !grant ? { message: readOnly.reason } : refused;
        // Paused for the connection (the host away, this computer reconnecting): never sent, so it can be sent once the
        // connection is back (#4650).
        const at = admittedRemote(getState());
        const offline = readOnly && !grant && at?.joinId === joinId && remoteOffline(at);
        if (held)
          return {
            ok: false,
            revision: revision(),
            error: {
              code: 'CANCELLED',
              message: held.message,
              recoverable: false,
              ...(offline
                ? { details: { delivery: 'unsent' } }
                : 'operationIndex' in held && batch.operations.length > 1
                  ? { details: { operationIndex: held.operationIndex } }
                  : {})
            }
          };
        const label = opts?.label?.slice(0, LIVE_BATCH_LABEL_MAX);
        // Typed text on its way: kept until the edit is done with, so an ending meanwhile keeps it to copy. Unanswered,
        // it may have been made there; refused (and the project being read again), it was not.
        const typed = typedBeingSent();
        const sending: Sending | null = typed?.trim()
          ? { key: fieldKey(batch.operations), label: opts?.label ?? 'Something you typed', text: typed }
          : null;
        if (sending) entry.sending.add(sending);
        // An answer that comes once the guest has been made a viewer (#4324), or the session has ended, is not acted on.
        const period = entry.period;
        const gone = () => mine() !== entry || entry.period !== period;
        try {
          const result = await api.remote.apply(joinId, {
            operations: batch.operations,
            ...(batch.expectedRevision !== undefined ? { expectedRevision: batch.expectedRevision } : {}),
            ...(label ? { label } : {})
          });
          // An answer for a join that has ended meanwhile is never acted on as this computer's project's.
          if (gone()) return endedFirst(entry, sending);
          // The host has it: nothing is left to keep.
          if (sending && result.ok) entry.sending.delete(sending);
          else if (sending) sending.refused = true;
          // As a local edit's answer comes with the project that has it, so the caller can select what it made. A
          // project that does not come in time, or an edit refused as out of date, is read from the host as it is now.
          // Tried a few times over: a change event lost and a read that failed should not leave the caller without it.
          if (result.ok)
            for (let tries = 0; tries < 3 && !gone() && !(await arrival(entry, result.revision)) && !gone(); tries++)
              if (await refreshFrom(entry)) break;
          if (!result.ok && result.error.code === 'STALE_REVISION' && !gone()) await refreshFrom(entry);
          if (gone()) return endedFirst(entry, sending);
          return remoteApplyResult(result, revision());
        } finally {
          if (sending) entry.sending.delete(sending);
        }
      },
      undo: stepHistory('undo'),
      redo: stepHistory('redo'),
      undoEntry: historyRefused,
      stepHistory: historyRefused,
      // Nothing of the host's project is saved on this computer: there is nothing to wait for.
      flush: async () => true,
      saveLocalState: async () => undefined,
      // Text typed for the host's project is kept for the join alone, in the main process's memory, never on this
      // computer's disk (#3839), and only until the join ends (#4650).
      keptDrafts: async (key: string) => (key === opening ? draftsOf(joinId) : []),
      keepDraft: async (key: string, draft: KeptDraft) => key === opening && !!mine() && keepKept(joinId, draft),
      dropDraft: async (key: string, id: string, upTo?: number) => {
        if (key === opening) await dropKept(joinId, id, upTo);
      },
      // An edit refused as out of date reads the host's project again, as the host has it now.
      reloadFromDisk: async () => {
        const entry = mine();
        return entry && (await refreshFrom(entry)) ? { ok: true } : { ok: false, message: 'The host’s project could not be read.' };
      },
      // A save on the host's computer that did not finish is the host's to retry.
      retrySave: async () => ({ ok: false as const, message: 'Only the host can finish a save on their computer.' }),
      retryPreview: async () => {
        const at = getState().remoteReload;
        setState({ remoteReload: { seq: at.seq + 1, revision: at.revision } });
      },
      // The host's preview is the host's: this computer has none to check a page on before the canvas opens it (#1529),
      // so the page is opened unchecked, and one the host's preview did not have yet is loaded again on its next reload.
      previewRouteReady: async () => null,
      warmPreviewRoute: async () => undefined,
      savedComponents: async () => [],
      savedComponentThumb: async () => null,
      componentThumb: async () => ({ state: 'unavailable' as const }),
      prepareComponentPreview: async () => ({ ok: false as const, message: 'Component previews are the host’s in a live session.' }),
      releaseComponentPreview: async () => undefined,
      storage: async () => null,
      fontFile: async () => null,
      themeFontFace: async () => null,
      // The font library (#1916): a family is added to the project by the host; previews and Fontsource's list are this
      // computer's own, since they read no project.
      addLibraryFont: async () => ({ ok: false, message: 'In a live session, the host adds fonts to the project.' }),
      fontLibraryPreview: (ref: LibraryFontRef, text?: string) => local().project.fontLibraryPreview(ref, text),
      fontsourceFamilies: () => local().project.fontsourceFamilies(),
      photoMetadata: async () => null,
      webCopyPlan: async () => null,
      // The host's store is read by the host's computer, so its products are chosen there.
      shopifyCatalogue: async () => ({
        ok: false as const,
        message: 'In a live session, the host chooses the store’s products and collections.'
      }),
      stopShopifyCatalogue: async () => undefined,
      shopifyCatalogueCount: async () => ({ ok: false as const, message: 'In a live session, the host exports the website.' }),
      sourceSecretNames: async () => [],
      // A Sanity source's drafts are edited with the host's secret, on the host's computer (#4651).
      sanityDraft: async () => ({
        ok: false as const,
        code: 'unavailable',
        message: 'In a live session, the host edits its Sanity drafts.'
      }),
      // The secrets a source signs in with are the host's, kept on the host's computer: none is linked from here.
      sourceSecretLinks: async () => ({ links: [], variables: null }),
      linkSourceSecret: async () => ({ ok: false, message: 'In a live session, the host keeps the secrets its sources sign in with.' })
    },
    projects: {
      // Closing the host's project is leaving the session; Keep editing stays in it.
      close: async () => ({ ok: await leaveLive() }),
      recents: () => local().projects.recents()
    },
    ai: {
      // This computer's own AI settings and keys stay its own; conversations and runs are the host's.
      providers: () => local().ai.providers(),
      setKey: (...args: Parameters<BuilderApi['ai']['setKey']>) => local().ai.setKey(...args),
      connect: (...args: Parameters<BuilderApi['ai']['connect']>) => local().ai.connect(...args),
      testProvider: (...args: Parameters<BuilderApi['ai']['testProvider']>) => local().ai.testProvider(...args),
      localModels: () => local().ai.localModels(),
      localContext: (model: string) => local().ai.localContext(model)
    },
    live: {
      state: async () => IDLE_LIVE,
      presence: async () => ({ ok: true as const })
    },
    // The host's pinned notes (#770), as far as this guest's role allows; the host checks every call again.
    notes: {
      list: async (key: string) => (key === opening ? api.remote.notes(joinId) : null),
      add: (key: string, draft: NoteDraft) => (key === opening ? api.remote.addNote(joinId, draft) : ended()),
      resolve: (key: string, id: string, resolved: boolean) => (key === opening ? api.remote.resolveNote(joinId, id, resolved) : ended()),
      // A guest never edits a note: the host's own are the host's to change (#4036).
      edit: async () => ({ ok: false as const, message: 'Only the host can edit a note.' }),
      delete: (key: string, id: string, onlyResolved?: boolean) =>
        key === opening ? api.remote.deleteNote(joinId, id, onlyResolved) : ended()
    }
  } as unknown as RemoteApi;
}

// ---------------------------------------------------------------------------
// Where this guest is, for the others

/** How long a burst of moves waits before the others are told where this guest ended up. */
export const REMOTE_PRESENCE_DELAY_MS = 150;

/** Where this guest is: what the canvas shows, at its width, and what is selected there. */
export function remotePresenceOf(s: Parameters<typeof presenceOf>[0] & Pick<State, 'selection'>): Presence {
  const at = presenceOf(s);
  return { ...at, selection: sharedSelection(s.selection, at.pageId) };
}

/**
 * Tell the others where this guest is while it is a collaborator in the session shown: once on joining, and after
 * every change of page, width or selection, a moment after the changes stop. Returns the unsubscriber.
 */
export function syncRemotePresence(): () => void {
  let sent: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const s = getState();
    const remote = admittedRemote(s);
    if (!remote || remote.role !== 'collaborator' || !isRemoteShell(s)) return;
    const presence = remotePresenceOf(s);
    const key = `${remote.joinId}|${JSON.stringify(presence)}`;
    if (key === sent) return;
    sent = key;
    void api.remote.presence(remote.joinId, presence).catch(() => undefined);
  };
  const off = useStore.subscribe((s, prev) => {
    const remote = admittedRemote(s);
    if (!remote || remote.role !== 'collaborator') {
      sent = null;
      return;
    }
    const changed =
      admittedRemote(prev)?.role !== 'collaborator' ||
      s.snapshot?.workspaceKey !== prev.snapshot?.workspaceKey ||
      s.pageId !== prev.pageId ||
      s.templateMode !== prev.templateMode ||
      s.viewport !== prev.viewport ||
      (s.selection ? refKey(s.selection) : '') !== (prev.selection ? refKey(prev.selection) : '');
    if (!changed || timer) return;
    timer = setTimeout(flush, REMOTE_PRESENCE_DELAY_MS);
  });
  return () => {
    off();
    if (timer) clearTimeout(timer);
    timer = null;
  };
}

/**
 * What becomes of a sent AI request's words as its turn stands (#1805): kept while it runs, or while it was only
 * stopped (its real ending may still replace that), offered back when the host's AI setup stopped it, and let go once
 * it ended any other way.
 */
export function sentDraftOutcome(turn: LiveAiTurn | undefined): 'wait' | 'restore' | 'drop' {
  if (!turn?.result || turn.result.status === 'cancelled') return 'wait';
  return turn.result.setupFailure ? 'restore' : 'drop';
}
