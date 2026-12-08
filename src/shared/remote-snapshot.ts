import type { ProjectSnapshot, RemoteState, RuntimeState } from '@shared/api';
import type { ApplyResult, ToolErrorCode } from '@shared/ops';
import type { LiveHistoryOffer, RpcError } from '@shared/live/messages';
import type { LiveApplyResult, LiveDelivery, LiveProjectSnapshot } from '@shared/live/snapshot';
import type { ProjectState } from '@shared/types';
import { packsGeneration } from '@catalogue/index';
import { withShippedCode } from '@engine/shipped-copy';

/**
 * The host's project, as the remote shell's editor shows it (#766). A guest is sent the host's documents and what it
 * needs to know about editing them now (shared/live/snapshot.ts), never the host's own snapshot; this makes the
 * editor's snapshot from it, with everything that is the host's alone (its folder, history, conflicts, versions,
 * exports and the place it left each page) empty, and the project read-only whenever this guest cannot edit it now.
 * Project health shows what the host found wrong with the documents (#1797). Pure, so it is tested on its own.
 */

/** The opening of the host's project the editor shows for one join: never one of this computer's own. */
export const remoteOpening = (joinId: string) => `remote:${joinId}`;
export const isRemoteOpening = (key: string | null | undefined) => typeof key === 'string' && key.startsWith('remote:');

export type AdmittedRemote = Extract<RemoteState, { phase: 'admitted' }>;

/** What a copy editor's editor says of the project while it can change the words and pictures on its pages (#1318). */
export const COPY_ONLY_REASON =
  'You’re a copy editor: you can change the words and pictures on the site’s pages. Everything else is the host’s to change.';

/** Why editing waits while the host's AI works: one request at a time, the host's own or a collaborator's. */
export const HOST_AI_BUSY_REASON = 'The host’s AI is making changes. Editing resumes when it finishes.';

/** Why nobody who may edit the host's project can edit it right now, or null when they can. */
function remotePause(remote: AdmittedRemote, live: LiveProjectSnapshot): string | null {
  if (!remote.hostConnected) return 'The host is reconnecting to the live session. Editing resumes when they are back.';
  if (remote.reconnecting) return 'Your connection to the live session dropped. Editing resumes once it is back.';
  if (remote.tooLarge)
    return 'The host’s project has grown too large to share in a live session, so what you see may be out of date and editing is paused.';
  if (live.readOnly) return 'The host’s project is open read-only, so nobody can edit it right now.';
  if (live.aiBusy) return HOST_AI_BUSY_REASON;
  return null;
}

/** Why a viewer edits nothing of the host's project. */
export const VIEWER_REASON =
  'You joined this live session as a viewer: you can follow the host’s work, but not edit it. Ask the host to make you a collaborator.';

/**
 * How this guest can edit the host's project right now: not at all (a viewer, or editing paused, with why), only its
 * copy (a copy editor: read-only but for what its grant names, paused or not), or as the host can (null).
 */
export function remoteReadOnly(remote: AdmittedRemote, live: LiveProjectSnapshot): NonNullable<ProjectSnapshot['readOnly']> | null {
  if (remote.role === 'copy-editor') {
    const pause = remotePause(remote, live);
    return { reason: pause ?? COPY_ONLY_REASON, canUnlock: false, copyOnly: { props: live.copyEditable, paused: pause !== null } };
  }
  const reason = remote.role !== 'collaborator' ? VIEWER_REASON : remotePause(remote, live);
  return reason ? { reason, canUnlock: false } : null;
}

/** The host's preview as the canvas loads it: from this computer's loopback server, once the host's is running. */
export function remoteRuntime(remote: AdmittedRemote): RuntimeState {
  switch (remote.hostRuntime) {
    case 'error':
      return { state: 'error', message: 'The host’s preview has a problem. It shows again once the host fixes it.' };
    case 'unavailable':
      return { state: 'unavailable', message: 'The host’s project has no preview that can be shared.' };
    case 'ready':
      // A preview that could not be let in again shows why, never the page of a grant that has ended.
      if (remote.previewProblem) return { state: 'error', message: remote.previewProblem };
      return remote.previewUrl ? { state: 'ready', url: remote.previewUrl } : { state: 'starting' };
    default:
      return { state: 'starting' };
  }
}

/**
 * What Project health says when the host sent its project without the findings, which would not fit in one frame
 * with it: never "No problems" over problems the host has.
 */
export const HEALTH_WITHHELD: ProjectSnapshot['diagnostics'] = [
  {
    severity: 'warning',
    code: 'LIVE_HEALTH_WITHHELD',
    message:
      'The host’s project is too large to share what Project health finds in it during this live session. The host still sees each problem.'
  }
];

const restored = new WeakMap<LiveProjectSnapshot, { generation: number; state: ProjectState }>();

/**
 * The host's documents as the editor reads them: each definition the host vouches is exactly one the app bundles has
 * this app's own copy, code and all, put back when it bundles the same (engine/shipped-copy.ts withShippedCode), so
 * what the editor works out from that code, such as the words a copy editor may change in a Section (#2184), is what
 * the host works out. Once for each snapshot and catalogue.
 */
export function remoteState(live: LiveProjectSnapshot): ProjectState {
  const generation = packsGeneration();
  const known = restored.get(live);
  if (known && known.generation === generation) return known.state;
  const sent = live.state as ProjectState;
  const components = withShippedCode(sent.components, live.shipped);
  const state = components === sent.components ? sent : { ...sent, components: { ...components } };
  restored.set(live, { generation, state });
  return state;
}

/**
 * What this guest's own Undo and Redo would take in the host's project (#4648), as the host last said, offered while it
 * can edit it: never a viewer's, and named with why while editing waits or the host has narrowed its access since. The steps of the host's History are the host's, so none is
 * listed: the guest undoes and redoes only its own edits, one at a time.
 */
export function remoteHistory(remote: AdmittedRemote, live: LiveProjectSnapshot): ProjectSnapshot['history'] {
  if (remote.role === 'viewer') return { canUndo: false, canRedo: false, entries: [] };
  // Named while it waits too, with why: the host's access narrowed since that edit, or editing paused.
  const pause = remotePause(remote, live);
  const side = (o: LiveHistoryOffer | null | undefined) => (o ? { label: o.label, blocked: pause ?? o.blocked } : null);
  const undo = side(remote.history?.undo);
  const redo = side(remote.history?.redo);
  return {
    canUndo: !!undo && !undo.blocked,
    canRedo: !!redo && !redo.blocked,
    ...(undo ? { undoLabel: undo.label } : {}),
    ...(redo ? { redoLabel: redo.label } : {}),
    ...(undo?.blocked ? { undoBlocked: undo.blocked } : {}),
    ...(redo?.blocked ? { redoBlocked: redo.blocked } : {}),
    entries: []
  };
}

/**
 * The editor's snapshot of the host's project. The guest edits only through the host, so nothing here can export,
 * version or save anything locally, and its Undo and Redo take only its own edits (remoteHistory); the host's AI never
 * shows as this editor's own (it would offer a Stop for a run that is not this computer's), only as a reason editing
 * waits.
 */
export function remoteSnapshot(remote: AdmittedRemote, live: LiveProjectSnapshot): ProjectSnapshot {
  return {
    dir: '',
    state: remoteState(live),
    revision: live.revision,
    history: remoteHistory(remote, live),
    // The host's findings for these documents: some read code guests are never sent, so only the host can find them.
    diagnostics: live.diagnostics ?? HEALTH_WITHHELD,
    runtime: remoteRuntime(remote),
    recoveryNotes: [],
    aiBusy: false,
    aiRunId: null,
    assetUsage: {},
    missingAssets: [],
    conflicts: [],
    readOnly: remoteReadOnly(remote, live),
    localState: {},
    workspaceKey: remoteOpening(remote.joinId),
    recentExports: []
  };
}

/** Engine refusals the editor knows by their own code; a live session's own are said in words. */
const EDITOR_CODES: ReadonlySet<string> = new Set<ToolErrorCode>([
  'INVALID_ARGUMENT',
  'STALE_REVISION',
  'SCOPE_MISMATCH',
  'PATH_DENIED',
  'VALIDATION_FAILED',
  'CONFLICT',
  'CANCELLED',
  'BUSY'
]);

/**
 * A refusal from the host or the relay as the editor's own: the engine's codes as they are, and the rest (a live
 * session's own, and a host busy with its AI, which is no reason to offer this guest a Stop) as a change not made,
 * with what they said. Never a conflict, which would have the editor read this computer's files again.
 */
export function remoteToolError(error: RpcError): NonNullable<ApplyResult['error']> {
  const code = (EDITOR_CODES.has(error.code) && error.code !== 'BUSY' ? error.code : 'CANCELLED') as ToolErrorCode;
  return {
    code,
    message: error.message,
    recoverable: error.recoverable,
    ...(error.operationIndex !== undefined ? { operationIndex: error.operationIndex } : {})
  };
}

/** The host's answer to an edit, as the editor reads an edit's result. A refusal keeps the revision the editor holds. */
export function remoteApplyResult(result: LiveApplyResult, revision: number): ApplyResult {
  if (result.ok) return { ok: true, revision: result.revision, results: result.results };
  const error = remoteToolError(result.error);
  return { ok: false, revision, error: result.delivery ? { ...error, details: { delivery: result.delivery } } : error };
}

/**
 * Whether an edit was refused because the live session's connection let it down (#4650), and whether it left this
 * computer: `unsent` it never did, `uncertain` the host may have it. Null for any other refusal.
 */
export function liveDelivery(error: { details?: unknown } | undefined): LiveDelivery | null {
  const delivery = (error?.details as { delivery?: unknown } | undefined)?.delivery;
  return delivery === 'unsent' || delivery === 'uncertain' ? delivery : null;
}

/** Whether the guest's editing waits on the live session's connection now: the host away, or this computer reconnecting. */
export const remoteOffline = (remote: Pick<AdmittedRemote, 'hostConnected' | 'reconnecting'>): boolean =>
  !remote.hostConnected || remote.reconnecting;
