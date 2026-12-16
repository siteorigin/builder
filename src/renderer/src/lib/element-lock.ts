import type { ElementRef } from '@shared/types';
import { refLabel } from '@shared/model';
import { holderName, lockKey } from '@shared/live/lock-target';
import type { LockChanged, LockCommand, LockHolder, LockView } from '@shared/live/element-locks';
import { GUEST_OWNER_KINDS } from '@shared/live/roles';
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
  /** The host could not be asked about it at all: made again at the next change, the same element selected included. */
  failed?: true;
  /** The version a take-over of it was last said at, so the same word heard twice is said once. */
  announced?: number;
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
 * Inspector shows it (not under the SEO view, Site settings or a post), on a page or the shared header or footer. Null
 * for anything else: a component's design and a collection's layout are the host's alone (Component Studio included,
 * whatever it shows), and an empty slot picked has nothing of its own to edit.
 */
export function claimedRef(s: Pick<State, 'selection' | 'mode' | 'workspace' | 'postView' | 'post' | 'definitionMode'>): ElementRef | null {
  const ref = s.selection;
  if (!ref || s.mode !== 'edit' || activeWorkspace(s) || s.definitionMode || ref.slot !== undefined) return null;
  if (!(GUEST_OWNER_KINDS as readonly string[]).includes(ref.owner.kind)) return null;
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

const heldIn = (view: LockView | null | undefined) => !!view && !view.own && !!view.holder;

/** The claim or release this editor said last: an earlier one, however late its retry, says nothing more. */
let intent: string | null = null;

/** The scope a release was never heard in, after every try: said again at the next change, while nothing is claimed. */
let unsaid: string | null = null;

/** When a field of the Inspector was left as it turned read-only, for the notice to hand its focus on to. */
let displacedAt = -Infinity;

/**
 * Leave the Inspector's field before it turns read-only, so what was being typed is saved (or refused, with the way to
 * copy it) as it is left, not kept in a field that can't be changed. A colour picker open from it closes on its own as
 * its swatch turns read-only (components/ColorPick.tsx).
 */
function leaveInspector(): void {
  if (typeof document === 'undefined') return;
  const el = document.activeElement as HTMLElement | null;
  if (!el?.closest?.('.insp')) return;
  el.blur();
  displacedAt = performance.now();
}

/** Whether a field of the Inspector was just left as it turned read-only: true once, so its focus goes to Take over. */
export function displacedFocus(): boolean {
  const was = performance.now() - displacedAt < 1000;
  displacedAt = -Infinity;
  return was;
}

/**
 * Show the host's answer about a claim, while it is the claim this editor made last, in the scope it was made in, and
 * no older than what is shown: true when it was shown.
 */
function showView(scope: string, view: LockView): boolean {
  const claim = getState().elementLock;
  if (!claim || claim.scope !== scope || claim.claimId !== view.claimId) return false;
  if (claim.view && view.version < claim.view.version) return false;
  if (view.ref === null || lockKey(view.ref) !== claim.key) return false;
  if (!heldIn(claim.view) && heldIn(view)) leaveInspector();
  // An answer at last, for a claim the host could not be asked about: it is no longer to be made again.
  setState({ elementLock: { ...claim, view, failed: undefined } });
  return true;
}

/**
 * Ask the host about the claim, again a few times while it cannot be asked and it is still what this editor said last
 * (a release, `ref` null, too). A claim the host could not be asked about at all is marked so, and made again at the
 * next change of what is selected or of the session; letting go of it is still said.
 */
function ask(scope: Scope, claimId: string, ref: ElementRef | null, tries = 0): void {
  intent = claimId;
  if (!tries) unsaid = null;
  const current = () => {
    if (intent !== claimId || !scopeNow(scope.key)) return false;
    const claim = getState().elementLock;
    return !ref || (claim?.claimId === claimId && !claim.view);
  };
  void send(scope, { kind: 'select', claimId, ref }).then((view) => {
    if (view) return void (ref && showView(scope.key, view));
    if (!current()) return;
    if (tries + 1 >= CLAIM_RETRIES) {
      const claim = getState().elementLock;
      if (!ref) unsaid = scope.key;
      else if (claim) setState({ elementLock: { ...claim, failed: true } });
      return;
    }
    setTimeout(() => {
      const still = scopeNow(scope.key);
      if (still && current()) ask(still, claimId, ref, tries + 1);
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
  const claim = getState().elementLock!;
  if (claim.announced === change.view.version) return;
  setState({ elementLock: { ...claim, announced: change.view.version } });
  const { snapshot, selection } = getState();
  const state = snapshot?.state;
  // Named as it is selected now: the same placement, perhaps another of its parts than the one first claimed.
  const ref = selection && lockKey(selection) === claim.key ? selection : change.view.ref;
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
    if (claim && !claim.failed && scope?.key === claim.scope && key === claim.key) return;
    if (!scope || !ref) {
      if (!claim) {
        if (scope && unsaid === scope.key) ask(scope, newClaimId(), null);
        return;
      }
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
        s.definitionMode !== prev.definitionMode ||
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
      if (scope?.kind !== 'guest' || scope.joinId !== joinId) return;
      if (change) return onChanged(scope.key, change);
      // The host took the room on a new connection and forgot every claim: this one is made afresh.
      if (!getState().elementLock) return;
      setState({ elementLock: null });
      follow();
    })
  ];
}
