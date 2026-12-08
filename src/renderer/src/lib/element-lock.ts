import type { ElementRef } from '@shared/types';
import { refLabel } from '@shared/model';
import { holderName, lockKey, type LockChanged, type LockCommand, type LockHolder, type LockView } from '@shared/live/element-locks';
import { newId } from '@shared/ids';
import { api, getState, setState, toast, useStore, type State } from '../store';
import { activeWorkspace } from './workspace';
import { shownLive } from './live-host';
import { liveRun, sameRun } from './live-session';
import { admittedRemote, isRemoteShell } from './remote-session';

/**
 * Soft edit locks in a live session (#4647), on this editor's side. While the editor hosts a session, or is a
 * collaborator in another computer's, what it has selected in Edit is its claim on editing that element: the host
 * answers who edits it, and while that is someone else the Inspector shows it read-only, naming them, with a way to take
 * it over. The host keeps the locks (main/live/element-locks.ts); this sends each selection as a claim of its own, the
 * moment it is made, and shows an answer only while it is about the claim made last, so an answer about an earlier
 * selection, however late, changes nothing here.
 *
 * Until the host answers, nothing is said and the Inspector stays as it is: a selection never waits on the network.
 * The host refuses a guest's edit of an element someone else edits (host.ts), so an edit made in that moment is not
 * made over theirs.
 */

/** Where a claim is made: the session this editor hosts, or its join of another's. */
type Scope = { kind: 'host'; key: string; run: { workspaceKey: string; runId: string } } | { kind: 'guest'; key: string; joinId: string };

/** This editor's claim, as the editor shows it: the element, and the host's answer once it has come. */
export interface ElementLockClaim {
  scope: string;
  claimId: string;
  /** The element, as lockKey writes it. */
  key: string;
  ref: ElementRef;
  /** The host's latest answer about this claim; null until it comes, or while it could not be asked. */
  view: LockView | null;
}

/** How long a claim the host could not be asked about waits before it is asked again, and how many times. */
export const CLAIM_RETRY_MS = 1000;
export const CLAIM_RETRIES = 3;

/** Where this editor claims what it selects now, if anywhere: a session it hosts, or one it collaborates in while the host is there. */
function scopeOf(s: State): Scope | null {
  if (isRemoteShell(s)) {
    const remote = admittedRemote(s);
    if (!remote || remote.role !== 'collaborator' || !remote.hostConnected || remote.reconnecting) return null;
    return { kind: 'guest', key: `guest\n${remote.joinId}`, joinId: remote.joinId };
  }
  const live = shownLive(s);
  const run = liveRun(live);
  if (!run || live.phase === 'stopping') return null;
  return { kind: 'host', key: `host\n${run.workspaceKey}\n${run.runId}`, run };
}

/**
 * The element this editor's Inspector edits now, as the live contract carries it: what is selected, in Edit, while the
 * Inspector shows it (not under the SEO view, Site settings or a post). Null for anything else.
 */
export function claimedRef(s: Pick<State, 'selection' | 'mode' | 'workspace' | 'postView' | 'post'>): ElementRef | null {
  const ref = s.selection;
  if (!ref || s.mode !== 'edit' || activeWorkspace(s)) return null;
  return {
    owner: { kind: ref.owner.kind, id: ref.owner.id },
    instancePath: [...ref.instancePath],
    nodeId: ref.nodeId,
    ...(ref.partId !== undefined ? { partId: ref.partId } : {}),
    ...(ref.itemPath !== undefined ? { itemPath: [...ref.itemPath] } : {}),
    ...(ref.slot !== undefined ? { slot: ref.slot } : {})
  } as ElementRef;
}

const newClaimId = () => newId('c', 20);

function send(scope: Scope, command: LockCommand): Promise<LockView | null> {
  const asked = scope.kind === 'host' ? api.live.elementLock(scope.run, command) : api.remote.elementLock(scope.joinId, command);
  return asked.catch(() => null);
}

/** The current scope of the editor, when it is still `key`. */
const scopeNow = (key: string): Scope | null => {
  const scope = scopeOf(getState());
  return scope?.key === key ? scope : null;
};

/**
 * Show the host's answer about a claim, while it is the claim this editor made last, in the scope it was made in, and
 * no older than what is shown: true when it was shown.
 */
function showView(scope: string, view: LockView): boolean {
  const claim = getState().elementLock;
  if (!claim || claim.scope !== scope || claim.claimId !== view.claimId) return false;
  if (claim.view && view.version < claim.view.version) return false;
  if (view.ref === null || lockKey(view.ref) !== claim.key) return false;
  setState({ elementLock: { ...claim, view } });
  return true;
}

/** Ask the host about the claim, again a few times while it cannot be asked and the claim is still the one made last. */
function ask(scope: Scope, claimId: string, ref: ElementRef | null, tries = 0): void {
  void send(scope, { kind: 'select', claimId, ref }).then((view) => {
    if (view) return void (ref && showView(scope.key, view));
    const claim = getState().elementLock;
    if (!ref || tries + 1 >= CLAIM_RETRIES || claim?.claimId !== claimId || claim.scope !== scope.key) return;
    setTimeout(() => {
      const now = getState().elementLock;
      const still = scopeNow(scope.key);
      if (still && now?.claimId === claimId && !now.view) ask(still, claimId, ref, tries + 1);
    }, CLAIM_RETRY_MS);
  });
}

/**
 * Who edits what the Inspector shows, when it is someone else: this editor's claim is on the selection shown, and the
 * host answered that another editor has it. Null otherwise.
 */
export function heldBy(s: Pick<State, 'elementLock' | 'selection'>): LockHolder | null {
  const claim = s.elementLock;
  const view = claim?.view;
  if (!view || view.own || !view.holder || !s.selection || claim.key !== lockKey(s.selection)) return null;
  return view.holder;
}

/** Take over the element the Inspector shows from whoever edits it, as the host last said who that is. */
export async function takeOverElement(): Promise<void> {
  const claim = getState().elementLock;
  const view = claim?.view;
  const scope = claim ? scopeNow(claim.scope) : null;
  if (!claim || !view || view.own || !view.holder || !scope) return;
  const answer = await send(scope, { kind: 'take', claimId: claim.claimId, version: view.version });
  if (answer) showView(claim.scope, answer);
  else if (getState().elementLock?.claimId === claim.claimId)
    toast('The host could not be asked just now. Try again in a moment.', 'error');
}

/** The host said this editor's claim changed without its asking: shown, and a take-over said once. */
function onChanged(scope: string, change: LockChanged): void {
  if (!showView(scope, change.view) || !change.takenBy) return;
  const state = getState().snapshot?.state;
  const ref = change.view.ref;
  let label = 'this element';
  try {
    if (state && ref) label = `“${refLabel(state, ref as ElementRef)}”`;
  } catch {
    // An element the project no longer has is named as one.
  }
  toast(`${holderName(change.takenBy)} took over editing ${label}.`, 'info');
}

/**
 * Keep this editor's claim on what it selects, while it hosts a session or collaborates in one: a new claim for each
 * selection, the moment it is made, and nothing claimed once nothing is selected (or the Inspector shows something
 * else). Each claim is made again when the host is back from being away, or this editor from a dropped connection: the
 * host forgets claims it cannot know to be true. Returns the unsubscriber.
 */
export function syncElementLock(): Array<() => void> {
  const follow = () => {
    const s = getState();
    const scope = scopeOf(s);
    const ref = scope ? claimedRef(s) : null;
    const key = ref ? lockKey(ref) : null;
    const claim = s.elementLock;
    if (claim && scope?.key === claim.scope && key === claim.key) return;
    if (!scope || !ref) {
      if (!claim) return;
      setState({ elementLock: null });
      // Let go of what was claimed in a session this editor is still in; one it has left forgets it anyway.
      if (scope && scope.key === claim.scope) ask(scope, newClaimId(), null);
      return;
    }
    const claimId = newClaimId();
    setState({ elementLock: { scope: scope.key, claimId, key: key!, ref, view: null } });
    ask(scope, claimId, ref);
  };
  follow();
  return [
    useStore.subscribe((s, prev) => {
      if (
        s.selection !== prev.selection ||
        s.mode !== prev.mode ||
        s.workspace !== prev.workspace ||
        s.postView !== prev.postView ||
        s.post !== prev.post ||
        s.live !== prev.live ||
        s.remote !== prev.remote ||
        s.snapshot?.workspaceKey !== prev.snapshot?.workspaceKey
      )
        follow();
    }),
    api.on('live:element-lock', ({ workspaceKey, runId, change }) => {
      const claim = getState().elementLock;
      const scope = scopeOf(getState());
      if (claim && scope?.kind === 'host' && sameRun(scope.run, { workspaceKey, runId })) onChanged(scope.key, change);
    }),
    api.on('remote:element-lock', ({ joinId, change }) => {
      const scope = scopeOf(getState());
      if (scope?.kind === 'guest' && scope.joinId === joinId) onChanged(scope.key, change);
    })
  ];
}
