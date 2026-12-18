import type { ApplyResult, EditOperation } from '@shared/ops';
import { attachedCopyFor } from './chatCopiedComponent';
import type { ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState, PropSchema, RichText } from '@shared/types';
import { newId } from '@shared/ids';
import { richTextToMarkdown, sameRichText, toRichText } from '@shared/richtext';
import { propBindingSchema } from '@shared/bindings';
import { DEFAULT_TEXT_MAX, MAX_RICH_CHARS } from '@engine/values';
import { tooLongMessage } from '@shared/text-limits';
import { isBinding, refKey, sameRef } from '@shared/types';
import { typedText } from '@shared/typed-text';
import { childLists, findParent } from '@engine/tree';
import { copiesWrong, originalUnusable, type ConversationLineage, type EditorOpening, type ProjectSnapshot } from '@shared/api';
import { MAX_MENTIONS } from '@shared/chat-mentions';
import { isShellPart, pageShowing } from '@shared/page-shell';
import { collectionLanguage, siteLanguage } from '@shared/languages';
import { shellLanguages, shellMarkFor, shellMarkOf } from '@shared/shell-languages';
import { hasArchivePages } from '@shared/collections';
import { applyOperations, ungroupRefusal } from '@pipeline/apply';
import { missingSectionLinks } from '@generator/checks';
import {
  canvasTarget,
  api,
  applyOps,
  claimRefusals,
  commitOps,
  copyTextAction,
  refusedEditText,
  errorText,
  openThread,
  openConversationAfterEdits,
  EditsNotSaved,
  shownAt,
  shownRun,
  SAID_ELSEWHERE,
  setEditorOpener,
  setPageOpener,
  getState,
  leaveSeoView,
  leaveSiteSettings,
  inspectorFocusRequest,
  noteDeletion,
  ownSince,
  saveLocal,
  typedLanded,
  setState,
  toast,
  undoAction,
  useStore,
  type ImportTool,
  type Modal,
  type PostTextAt,
  type RemoteAiPin,
  type State,
  variationsKey
} from '../store';
import { connectionOpened } from './connect-pending';
import { findTheme } from '@catalogue/index';
import { focusWritingShown } from './focus-writing';
import { activeWorkspace, canvasCovered, panelAfter, viewChoice, workspaceFor } from './workspace';
import { previewAddress } from './preview-place';
import type { ImportPlatformId } from '@shared/import-routes';
import { assetsExpandedShown } from './asset-view';
import { designVariationsShown, familyMembers, familyOf, hasBranches, sameCanvasView } from './design-variations';
import { focusInspector } from './inspector-focus';
import { sameSubject, seoDocument, type SeoViewSubject } from './seo-view';
import { leaveField } from './leave-field';
import { listedCollection, postAt, postWorkspace } from './posts';
import { mainView } from './content-scope';
import { withTypedSeo, type TypedSeo } from './seo-preview';
import type { SeoSubject } from '@shared/seo';
import { imageDropOps, imageInsertOps, type ImageTarget } from './image-drop';
import { flushOpenPost, saveOpenPost, savePostIfOpen } from './post-draft';
import { OPENING_NOW } from './new-entry';
import { EARLIER_MS, appliesLanded, refusedWithin, trackApply, within, type ApplyOutcome } from './pending';
import { keepUnshownLinks } from './richtext';
import { linkShown } from '@shared/archives';
import { perfWork } from './perf';
import { siteFeedGap } from '@generator/rss';
import { COPYRIGHT_PROP, keptCopyrightYear, shownCopyright } from '@shared/site-name';
import { showAsset } from './place';
import { endArrival, markArrival } from './arrival';
import { saveWithStandIns, selectEarly, selectedEarly, shownDesc } from './stand-ins';
import { showDeletion } from './delete-preview';
import { claimForInsert } from './clip-keys';
import type { InsertSpec } from '@shared/insert-search';
import {
  elementWhere,
  insertAt,
  insertOps,
  insertRole,
  insertSelection,
  specPlace,
  nodeBefore,
  nodeLabel,
  slotInsertAt,
  whereFor,
  whereText,
  type InsertAt,
  type InsertRole,
  type Where
} from '@shared/insert-at';
import { SLOT_NO_PLACE } from './slot-contract';
import { clearSlotOps, moveOutOps, slotTitle } from './slot-overview';
import {
  boundaryOf,
  codeTextFollowsPage,
  codeTextShown,
  codeTextTarget,
  codeTextDesc,
  computedAt,
  followsPageAt,
  inDefinition,
  keepPagesValid,
  listPropFor,
  refExists,
  refLabel,
  resolveRef,
  shownOrDefault,
  treeFor,
  type BridgeDesc,
  type CodeTextTarget
} from '@shared/model';
import { NEW_STUDIO, type StudioCapture, type StudioSurround, type StudioView } from '@shared/studio';
import { forgetPlace, placeOn, selectionBack } from './page-place';
import { sampleEntries, templateOwner } from '@shared/template-view';
import { entryAt } from './entry-source';
import {
  duplicateOps,
  groupOf,
  layerRef,
  liveSet,
  moveIntoOps,
  moveStepOps,
  moveToPageOps,
  removeOps,
  type Group,
  type LayerSet
} from './layer-set';
import { editLabel, fieldLabel, placeWords, subjectWords } from './edit-label';
import { listEditLabel } from './list-editor';
import { heldItems, keptByUngroup, removalKey } from './delete-content';
import { draftFor, imagesFor, screenshotsFor, textFilesFor, withDraft } from './chatDrafts';
import { conversationChip, handoffTarget, withChips } from './branch-handoff';
import { panelsCompact } from './size-compare';
import { draftPending } from './chat-drop';
import { guestCanSend, previewHandoff, type SeoHandoff, type SeoTextField } from '@shared/seoHandoff';
import { aiFeaturesOn } from './ai-features';
import {
  admittedRemote,
  aiChatOffered,
  aiChatUnavailable,
  aiHandoffOffered,
  editWithAiOffered,
  guestAiWaits,
  guestEditorShown,
  isRemoteShell,
  seoViewOffered,
  shellRole
} from './remote-session';
import { openProjectSettings, openSiteSettings } from './site-settings';
import { slotTargetHolds, type SlotTarget } from '@shared/slot-target';
import { aiRunning, projectBlock } from './blocked';
import { copyEditableCode, copyEditableText, copyEditing, copyGrant } from './copy-only';
import { contentMode } from './content-mode';
import { inspectUnlessAi, placedPanel, rightSideKey } from './right-rail';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { saidLocked, selectionLock, structuralLockWhy } from './locks';
import { partDelete, sameField, type PartOffer } from './part-delete';
import { EMPTY_LIST_ACTIONS } from './entry-list';

export type { InsertSpec, Primitive } from '@shared/insert-search';

export function currentOwner(s: Pick<State, 'definitionMode' | 'templateMode' | 'pageId'> = getState()): OwnerRef | null {
  if (s.definitionMode) return { kind: 'component', id: s.definitionMode.definitionId };
  if (s.templateMode) return templateOwner(s.templateMode);
  return s.pageId ? { kind: 'page', id: s.pageId } : null;
}

/** Only nodes in the owner tree itself (not inside component definitions) can be moved, duplicated or removed.
 *  While a component is edited everywhere its own nodes can, except its root, which is the component itself. */
export function structuralTarget(ref: ElementRef | null, { state }: { state?: ProjectState } = {}): ElementRef | null {
  // A slot of a placement is a place to put content, never the placement to move, duplicate or remove.
  if (!ref || ref.slot !== undefined) return null;
  // Content mode (#2403) moves, duplicates and removes nothing: how the site is arranged is protected.
  if (contentMode(getState().snapshot)) return null;
  const st = state ?? getState().snapshot!.state;
  const b = boundaryOf(st, ref);
  if (b.instancePath.length) return null;
  if (b.owner.kind === 'component' && st.components[b.owner.id]?.tree?.rootIds[0] === b.nodeId) return null;
  return b;
}

/** Whether `ref` is `target`, or inside it, in `state`'s tree of their owner. */
function holds(state: ProjectState, target: ElementRef, ref: ElementRef | null): boolean {
  const tree = ref && ref.owner.kind === target.owner.kind && ref.owner.id === target.owner.id ? treeFor(state, ref.owner) : undefined;
  const seen = new Set<string>();
  for (
    let id = tree && ref ? (ref.instancePath[0] ?? ref.nodeId) : null;
    tree && id && !seen.has(id);
    id = findParent(tree, id)?.parentId ?? null
  ) {
    if (id === target.nodeId) return true;
    seen.add(id);
  }
  return false;
}

/** A deletion on its way, by opening and target: Delete pressed again for it meanwhile (a held key) sends nothing
 *  twice, while another layer picked meanwhile is deleted as asked. */
const deleting = new Set<string>();

/**
 * Delete one part of a placed section (#3356): the optional property it shows is emptied, one change and one Undo, and
 * its section is selected, whose fields still offer it, empty. One that can't be deleted says why. `offer`: what a menu
 * offered to delete (partOffer); a part changed since by anything but the author's own edits is refused, to be looked at
 * again. Text the author typed first is saved first, to the end: text typed on the canvas, handed back as the menu took
 * the focus, lands before the part goes, so one Undo brings it back as typed (#4099). Other changes already on their way
 * go first briefly. `inLayers`: asked for from a Layers menu, which holds the focus until it closes and gives it back to
 * the part's row.
 */
export async function deletePart(ref: ElementRef | null = getState().selection, offer: PartOffer | null = null, inLayers = false) {
  const s = getState();
  if (!s.snapshot || !ref) return;
  const opening = s.snapshot.workspaceKey;
  const key = [opening, refKey(ref)].join('\n');
  if (deleting.has(key)) return;
  deleting.add(key);
  // Taken before this deletion is followed, so it never waits on itself.
  const earlier = appliesLanded();
  const follow = inLayers || focusInLayers();
  const watch = followChange(opening);
  const here = (k: string | undefined) => k === opening && getState().snapshot?.workspaceKey === opening;
  // Followed from its first send until it lands or is given up, its plans again included: saving and leaving wait for it.
  let done: ((o: ApplyOutcome) => void) | null = null;
  const giveUp = (message: string) => {
    done?.({ ok: false, message });
    done = null;
    toast(message, 'error');
  };
  try {
    // Typed saves are answered, and recorded as the author's own, only once they finish: one the project shows already
    // may not have been. Each waits for the one before it, so one held up behind another is waited for too.
    await Promise.all([within(earlier, EARLIER_MS), typedLanded(opening)]);
    let snap = getState().snapshot;
    for (let tries = 0; snap && here(snap.workspaceKey); tries++) {
      const found = partDelete({ ...getState(), snapshot: snap }, ref);
      if (!found) return;
      if ('why' in found) return giveUp(found.why);
      const name = refLabel(snap.state, ref);
      const changed = `${name} changed before it could be deleted. Check it, then delete it again.`;
      // The same field, changed since it was offered only by the author's own saves (text typed on the canvas, landing as
      // the menu opened): what they see is what they chose. Anything else is theirs to look at again.
      if (offer && found.seen !== offer.seen && !(sameField(found.seen, offer.seen) && ownSince(opening, offer.revision, snap.revision)))
        return giveUp(changed);
      offer = { seen: found.seen, revision: snap.revision };
      // One that has moved on meanwhile (another save on its way) is planned again on the project's own copy.
      if (!done) trackApply(new Promise<ApplyOutcome>((d) => (done = d)));
      const r = await commitOps([found.op], found.label, undefined, snap.revision, { replanStale: true });
      if (r && !r.ok) {
        const again = tries < 2 ? await api.project.snapshot().catch(() => null) : null;
        if (!here(opening)) return;
        if (!again || !here(again.workspaceKey))
          return giveUp(`${name} was not deleted: the project changed while it was. Delete it again.`);
        snap = again;
        continue;
      }
      // A reply that arrives after its project closed has nothing left here to select or announce.
      if (!r || !here(r.workspaceKey)) return;
      if (watch.still()) {
        setState({ selection: { owner: ref.owner, instancePath: [], nodeId: ref.instancePath[0] }, layerSet: null });
        // Focus goes on with the selection: the part's own row is still there, and ⌫ on it would take the section.
        if (follow) focusSelectedRow();
      }
      return toast(`Deleted ${name}`, 'info', undoAction(r));
    }
  } finally {
    (done as ((o: ApplyOutcome) => void) | null)?.({ ok: true });
    deleting.delete(key);
    watch.stop();
  }
}

/**
 * Whether the selection is a new element selected as the canvas shows it (lib/stand-ins, #4593) that the project this
 * window has does not hold yet, its save on its way: what acts on the selection waits for it (afterEarly) rather than
 * acting on nothing, or on where an element it cannot find would put things.
 */
export function waitsForEarly(s: State = getState()): boolean {
  return !!s.selection && selectedEarly(s.selection) && !!s.snapshot && !refExists(s.snapshot.state, s.selection);
}
/**
 * Whether the action asked for now may go on with the selection it was asked for: at once when that is no new element
 * waiting for its save, else once the project has it (true), or not at all (false) when it was not made, the author
 * picks something else meanwhile, or 10 s pass. An action awaits this only when `waitsForEarly()`, so otherwise it
 * reads the selection in the same task it was asked in, before the author can pick something else.
 */
export function afterEarly(): Promise<boolean> {
  const asked = getState().selection;
  if (!waitsForEarly()) return Promise.resolve(true);
  return new Promise((done) => {
    const stop = (ok: boolean) => {
      clearTimeout(timer);
      off();
      done(ok);
    };
    const timer = setTimeout(() => stop(false), 10000);
    const off = useStore.subscribe((s) => {
      if (!s.snapshot || !s.selection || !sameRef(s.selection, asked)) stop(false);
      else if (refExists(s.snapshot.state, s.selection)) stop(true);
    });
  });
}

/** What was picked before a new element was selected as it showed, given back as far as the project still has it: the
 *  selection with the layers picked with it, and a slot picked for Insert. */
function pickedBack(s: Pick<State, 'selection' | 'layerSet' | 'slotTarget'>): Partial<State> {
  const st = getState().snapshot?.state;
  const selection = s.selection && st && refExists(st, s.selection) ? s.selection : null;
  return {
    selection,
    layerSet: selection ? s.layerSet : null,
    slotTarget: s.slotTarget && slotTargetHolds(st, s.slotTarget) ? s.slotTarget : null
  };
}

/**
 * Delete the selection: a part of a placed section by deletePart, anything else with everything it holds, at once and
 * without asking, as one change one Undo takes back, said with an Undo beside it. Keeping what it holds is Ungroup's
 * (ungroupLayers), never a question Delete asks.
 */
export async function deleteSelection() {
  if (waitsForEarly() && !(await afterEarly())) return;
  const s = getState();
  const t = structuralTarget(s.selection);
  let snap = s.snapshot;
  if (!t && s.selection?.instancePath.length) return deletePart(s.selection);
  if (!t || !snap) return;
  // Locked content (#2404), what sits in it and what holds it are never deleted: say why.
  if (saidLocked(t)) return;
  if (t.owner.kind === 'shell')
    return toast('The shared header and footer cannot be deleted. Hide either one on a page in its page settings instead.', 'error');
  const opening = snap.workspaceKey;
  const key = [opening, t.owner.kind, t.owner.id, t.nodeId].join('\n');
  if (deleting.has(key)) return;
  const remove: EditOperation = { type: 'node.remove', owner: t.owner, nodeId: t.nodeId };
  const here = (key: string | undefined) => key === opening && getState().snapshot?.workspaceKey === opening;
  // A reply that arrives after its project closed has nothing left here to select or announce.
  const landed = (r: Awaited<ReturnType<typeof commitOps>>): r is NonNullable<typeof r> => !!r?.ok && here(r.workspaceKey);
  /** Lets go of a selection that went with the change: `t`, or anything inside it, in `st`. */
  const letGo = (st: ProjectState) => {
    if (holds(st, t, getState().selection)) setState({ selection: null });
  };
  deleting.add(key);
  /** What the author saw of it: a deletion planned again goes ahead only while that is unchanged. */
  let seen: string | null = null;
  // Followed from its first send until it lands or is given up, its plans again included, so saving and leaving wait
  // for all of it.
  const tracked: { done: ((o: ApplyOutcome) => void) | null } = { done: null };
  const settle = (o: ApplyOutcome = { ok: true }) => {
    tracked.done?.(o);
    tracked.done = null;
  };
  /** Gives the deletion up, saying why here and to a save or leave waiting for it. */
  const giveUp = (message: string) => {
    settle({ ok: false, message });
    toast(message, 'error');
  };
  // An Undo of it selects it again (#4199): noted as it is sent, since it can show, and be undone, before its reply.
  const noted = noteDeletion(opening, { owner: t.owner, ids: [t.nodeId], selection: t, layerSet: null });
  let entry: { entryId?: string; revision: number } | undefined;
  // Off the canvas at once (#4506), through every try, and back if none lands.
  const shown = showDeletion(snap.state, t.owner, [t.nodeId]);
  try {
    for (let tries = 0; ; tries++) {
      const st = snap.state;
      const tree = treeFor(st, t.owner);
      // Gone already (the AI, an Undo, another window's change): nothing left to delete.
      if (!tree || !Object.hasOwn(tree.nodes, t.nodeId)) return;
      const label = refLabel(st, t);
      // Said with its name, and that what it held went too, so the notice never reads as the layer alone.
      const said = `Deleted ${label}${heldItems(tree, t.nodeId).length ? ' and its contents' : ''}`;
      const now = removalKey(st, t.owner, tree, t.nodeId);
      // Changed since the author chose it (swapped for another component, given new content): theirs to look at again.
      if (seen !== null && now !== seen) return giveUp(`${label} changed before it could be deleted. Check it, then delete it again.`);
      seen = now;
      if (!tracked.done) trackApply(new Promise<ApplyOutcome>((done) => (tracked.done = done)));
      // Sent for the project as this window has it: one that has moved on meanwhile (an Undo, a save still on its way)
      // is planned again on the project's own copy, quietly.
      const r = await commitOps([remove], editLabel(st, 'Delete', t), undefined, snap.revision, { replanStale: true });
      if (r && !r.ok) {
        const again = tries < 2 ? await api.project.snapshot().catch(() => null) : null;
        if (!here(opening)) return;
        if (!again || !here(again.workspaceKey))
          return giveUp(`${label} was not deleted: the project changed while it was. Delete it again.`);
        snap = again;
        continue;
      }
      if (!landed(r)) return;
      entry = r;
      // What went with it goes, also picked again meanwhile; what the author selected elsewhere (another page) stays.
      // Not once a later change is shown, which kept the selection valid already: an Undo shown before this reply has
      // brought it back, selected.
      if ((getState().snapshot?.revision ?? 0) <= r.revision) letGo(st);
      return toast(said, 'info', undoAction(r));
    }
  } finally {
    shown(entry ? { ok: true, revision: entry.revision } : null);
    noted(entry);
    settle();
    deleting.delete(key);
  }
}

/**
 * Duplicate the selection, as one change, and select the copy: on the canvas at once, a copy of what the page shows of
 * it standing in for the copy until the page renders it (lib/stand-ins, #4593).
 */
export async function duplicateSelection() {
  if (waitsForEarly() && !(await afterEarly())) return;
  const s = getState();
  const t = structuralTarget(s.selection);
  const snap = s.snapshot;
  if (!t || t.owner.kind === 'shell' || !snap) return;
  // Named here, so the canvas can show the copy and select it before the save lands.
  const copy: ElementRef = { owner: t.owner, instancePath: [], nodeId: newId('n') };
  const ops: EditOperation[] = [{ type: 'node.duplicate', owner: t.owner, nodeId: t.nodeId, newNodeId: copy.nodeId }];
  // What was selected before is again, unless the author has picked something else meanwhile: the copy was not made,
  // or the page no longer shows it.
  const back = () => getState().selection === copy && setState(pickedBack(s));
  const r = await saveWithStandIns(
    snap.state,
    ops,
    () => commitOps(ops, editLabel(snap.state, 'Duplicate', t)),
    (shown) => {
      const d = shownDesc(shown, copy.nodeId);
      if (d && getState().selection === s.selection) setState({ selection: selectEarly(copy, d) });
    },
    back
  );
  const id = r?.ok ? (r.results?.[0]?.nodeId as string | undefined) : undefined;
  const now = getState().selection;
  // Made: selected, unless the author has picked something else meanwhile.
  if (id && (now === s.selection || now === copy))
    setState({ selection: id === copy.nodeId ? copy : { owner: t.owner, instancePath: [], nodeId: id } });
  else if (!id) back();
}

/**
 * The placement a menu offers to detach: a managed component placed on a page, named by the menu itself (a part of it
 * or a component inside its design is not), so the action acts on exactly what the menu names.
 */
export function detachable(st: ProjectState, ref: ElementRef | null): ElementRef | null {
  if (!ref || ref.instancePath.length || ref.partId || ref.slot !== undefined || ref.owner.kind !== 'page') return null;
  const n = resolveRef(st, ref).node;
  if (n?.kind !== 'instance') return null;
  const def = st.components[n.definitionId];
  return def?.kind === 'managed' && def.tree ? ref : null;
}

/**
 * Replace a component placed on a page with the elements it renders, one change, and select what replaced it: unless
 * the author has picked something else while it was saved (a live session's round trip can take a while, #4647).
 */
export async function detachPlacement(ref: ElementRef | null = getState().selection) {
  const snap = getState().snapshot;
  const st = snap?.state;
  const t = st ? detachable(st, ref) : null;
  if (!t || !st || !snap) return;
  const label = refLabel(st, t);
  const watch = followChange(snap.workspaceKey);
  const r = await commitOps([{ type: 'component.detachInstance', owner: t.owner, nodeId: t.nodeId }], editLabel(st, 'Detach', t)).finally(
    watch.stop
  );
  // A reply that arrives after its project closed has nothing left here to select or announce.
  if (!r?.ok || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
  const id = r.results?.[0]?.nodeId as string | undefined;
  if (id && watch.still()) setState({ selection: { owner: t.owner, instancePath: [], nodeId: id }, layerSet: null });
  toast(`Detached ${label}. Its elements are now part of this page.`, 'info', undoAction(r));
}

export async function moveSelection(dir: -1 | 1) {
  if (waitsForEarly() && !(await afterEarly())) return;
  const s = getState();
  const t = structuralTarget(s.selection);
  if (!t || !s.snapshot || saidLocked(t)) return;
  const tree = treeFor(s.snapshot.state, t.owner);
  if (!tree) return;
  const info = findParent(tree, t.nodeId);
  if (!info) return;
  const index = info.index + dir;
  if (index < 0 || index >= info.list.length) return;
  const r = await commitOps(
    [{ type: 'node.move', owner: t.owner, nodeId: t.nodeId, parentId: info.parentId, slot: info.slot, index }],
    editLabel(s.snapshot.state, 'Move', t, dir < 0 ? 'up' : 'down')
  );
  showMovedSelection(s.selection, r, dir);
}

/**
 * After a move from the keyboard or a menu, the selection is shown where it went (issue #902), on the page and in
 * Layers (#4169), once each has the move: unless the author has picked something else, or left the project, meanwhile.
 */
function showMovedSelection(ref: ElementRef | null, r: (ApplyResult & { workspaceKey: string }) | null, dir: -1 | 1) {
  const now = getState();
  if (!ref || !r?.ok || now.selection !== ref || now.snapshot?.workspaceKey !== r.workspaceKey) return;
  // A press sent before the one before it landed can ask for the same place again, and change nothing: nothing to show.
  if (r.changed?.length === 0) return;
  setState({ showMoved: { ref, revision: r.revision, dir } });
}

// ---------------------------------------------------------------------------
// Several layers selected together in Layers (lib/layer-set): each action is one change, so one Undo.
// ---------------------------------------------------------------------------

/**
 * What an action from Layers or a shortcut acts on, planned on the project as this window has it: the layers
 * selected together (`several`), or the selection alone (a part counts as its placement). `selection` is the
 * selection it was planned for, to tell whether the author has moved on by the time it lands.
 */
export interface LayersPlan {
  snap: ProjectSnapshot;
  group: Group;
  several: boolean;
  selection: ElementRef | null;
  /** The layers selected with it then, as the store had them (null for one). */
  layerSet: LayerSet | null;
  /** Where the next Shift pick starts, among the layers selected together. */
  anchor?: string;
}

type EditorPlace = Pick<ReturnType<typeof getState>, 'snapshot' | 'selection' | 'layerSet' | 'pageId' | 'definitionMode'> & {
  templateMode?: ReturnType<typeof getState>['templateMode'];
};

/**
 * The layers selected together, while they apply: the selection is one of them, they still sit side by side, and
 * they are in what Layers shows (the page open, or the component being edited everywhere). An Undo can bring back a
 * page whose layers were selected while another page is open: they are not acted on from there.
 */
export function liveGroup(
  s: Omit<EditorPlace, 'snapshot'> & { snapshot: Pick<ProjectSnapshot, 'state'> | null } = getState()
): Group | null {
  const set = s.layerSet;
  if (!set || !s.snapshot) return null;
  const shown = s.definitionMode
    ? set.owner.kind === 'component' && set.owner.id === s.definitionMode.definitionId
    : s.templateMode
      ? set.owner.kind === templateOwner(s.templateMode).kind && set.owner.id === s.templateMode.collectionId
      : set.owner.kind === 'page' && set.owner.id === s.pageId;
  return shown ? liveSet(treeFor(s.snapshot.state, set.owner), s.selection, set) : null;
}

export function planLayers(s: EditorPlace = getState()): LayersPlan | null {
  const snap = s.snapshot;
  if (!snap) return null;
  const live = liveGroup(s);
  // The range starts at its anchor while that is still one of them, else at the selection.
  if (live)
    return {
      snap,
      group: live,
      several: true,
      selection: s.selection,
      layerSet: s.layerSet,
      anchor: live.ids.includes(s.layerSet?.anchor ?? '') ? s.layerSet!.anchor : s.selection!.nodeId
    };
  const t = structuralTarget(s.selection, { state: snap.state });
  const tree = t ? treeFor(snap.state, t.owner) : undefined;
  const group = t && tree ? groupOf(tree, t.owner, [t.nodeId]) : null;
  return group ? { snap, group, several: false, selection: s.selection, layerSet: s.layerSet } : null;
}

/** "2 sections", or "3 layers" inside a section or a component. */
export function groupCount(g: Group): string {
  const noun = g.owner.kind === 'page' && g.parentId === null ? 'section' : 'layer';
  return `${g.ids.length} ${noun}${g.ids.length === 1 ? '' : 's'}`;
}

/** "Gallery", "Gallery and Testimonials", or "3 sections". */
export function groupName(st: ProjectState, g: Group): string {
  if (g.ids.length > 2) return groupCount(g);
  return g.ids.map((id) => nodeLabel(st, g.owner, id)).join(' and ');
}

/** A change to the layers selected together, as History names it: "Move Gallery and Testimonials up on Home". */
function groupLabel(st: ProjectState, verb: string, g: Group, detail?: string): string {
  return `${verb} ${groupName(st, g)}${detail ? ` ${detail}` : ''} ${placeWords(st, g.owner)}`;
}

/**
 * Why the layers can't be moved, duplicated or deleted, or null when they can. `moving`: moved, wrapped, ungrouped or
 * deleted, which a locked layer (#2404) never is; a copy of one is the author's (the project refuses one into a locked layer).
 */
export function lockedGroup(st: ProjectState, g: Group, moving = true): string | null {
  if (g.owner.kind === 'shell')
    return 'The shared header and footer cannot be moved, duplicated or deleted here. Hide either one on a page in its page settings instead.';
  if (g.owner.kind === 'component' && g.ids.includes(treeFor(st, g.owner)?.rootIds[0] ?? ''))
    return 'This is the component itself. Select layers inside it.';
  // A locked layer (#2404), one inside one, or one holding one.
  for (const id of moving ? g.ids : []) {
    const why = structuralLockWhy(st, layerRef(g.owner, id));
    if (why) return why;
  }
  return null;
}

/**
 * Whether a lock (#2404) holds where they are what a move or delete would act on: the layers selected together (one
 * locked, inside a locked layer or holding one holds them all), else `ref`. Their move controls are then not offered.
 */
export function heldByLock(st: ProjectState, ref: ElementRef | null, group: Group | null): boolean {
  return (group ? group.ids.map((id) => layerRef(group.owner, id)) : [ref]).some((r) => !!structuralLockWhy(st, r));
}

/** Whether the author is still where `plan` was made: the same selection (and the same layers with it: an Escape
 *  meanwhile kept just one), in the same opening of the project. */
const stillOn = (plan: LayersPlan) =>
  getState().selection === plan.selection &&
  getState().layerSet === plan.layerSet &&
  getState().snapshot?.workspaceKey === plan.snap.workspaceKey;

/**
 * Once the rows have caught up with a change made from Layers (copies made, a page opened), move keyboard focus to
 * the selection's row: only while focus is still in Layers (or nowhere), so a Tab away meanwhile keeps its place.
 */
export function focusSelectedRow(tries = 10) {
  setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.layers-tree, .layers-picked')) return;
    const row = document.querySelector<HTMLElement>('.layers-tree [role="treeitem"][data-primary="true"]');
    if (row) row.focus();
    else if (tries > 1) focusSelectedRow(tries - 1);
  }, 60);
}

/** Whether keyboard focus is in Layers as a change is asked for, so focus goes on to what it selects. */
export const focusInLayers = () => typeof document !== 'undefined' && !!document.activeElement?.closest('.layers-tree, .layers-picked');

/** The selection that stands for `plan`'s layers once a change has made `ids` of them (in order): the same one selected, and the same anchor. */
function resultSelection(plan: LayersPlan, ids: string[], owner: OwnerRef = plan.group.owner) {
  const at = (id: string | undefined) => Math.max(0, plan.group.ids.indexOf(id ?? ''));
  return {
    selection: layerRef(owner, ids[at(plan.selection?.nodeId)]),
    layerSet: ids.length > 1 ? { owner, ids, anchor: ids[at(plan.anchor)] } : null
  };
}

/**
 * A menu command for the layers the menu was built for, planned again as it is chosen (a typed field saved while the
 * menu was open changes nothing it acts on). If the layers selected together changed meanwhile, it says so instead.
 */
export const asPlanned = (shown: LayersPlan | null, act: (plan: LayersPlan | null) => Promise<void>) => (): Promise<void> | void => {
  if (!shown?.several) return act(shown);
  const now = planLayers();
  const same =
    !!now?.several &&
    now.snap.workspaceKey === shown.snap.workspaceKey &&
    now.group.owner.id === shown.group.owner.id &&
    now.group.ids.join() === shown.group.ids.join();
  if (!same) return toast('The layers selected changed while the menu was open. Choose again.', 'error');
  return act(now);
};

/** Move the layers selected together one place up or down, in one change (the selection alone: moveSelection). */
export async function moveLayers(dir: -1 | 1, plan = planLayers()): Promise<void> {
  if (waitsForEarly()) {
    const set = getState().layerSet;
    return afterEarly().then((ok) => (ok && getState().layerSet === set ? moveLayers(dir) : undefined));
  }
  if (!plan?.several) return moveSelection(dir);
  const why = lockedGroup(plan.snap.state, plan.group);
  if (why) return toast(why, 'error');
  const ops = moveStepOps(plan.group, dir);
  if (!ops) return;
  const r = await commitOps(ops, groupLabel(plan.snap.state, 'Move', plan.group, dir < 0 ? 'up' : 'down'), undefined, plan.snap.revision);
  showMovedSelection(plan.selection, r, dir);
}

/** Duplicate the layers selected together: the copies go together after the last of them, and are selected (with
 *  keyboard focus, when `follow`: asked for from Layers). */
export async function duplicateLayers(plan = planLayers(), follow = focusInLayers()): Promise<void> {
  if (waitsForEarly()) {
    const set = getState().layerSet;
    return afterEarly().then((ok) => (ok && getState().layerSet === set ? duplicateLayers(planLayers(), follow) : undefined));
  }
  if (!plan?.several) return duplicateSelection();
  const why = lockedGroup(plan.snap.state, plan.group, false);
  if (why) return toast(why, 'error');
  const ops = duplicateOps(plan.group);
  // Each copy is named (duplicateOps), so the canvas shows the copies at once and they are selected there (#4593).
  const named = ops.map((op) => (op.type === 'node.duplicate' ? op.newNodeId : undefined));
  let early: ReturnType<typeof resultSelection> | null = null;
  const kept = () => {
    const now = getState();
    return early !== null && now.selection === early.selection && now.layerSet === early.layerSet;
  };
  // The layers selected before are again, unless the author has picked something else meanwhile: the copies were not
  // made, or the page no longer shows them.
  const back = () => {
    if (kept()) setState({ selection: plan.selection, layerSet: plan.layerSet });
    early = null;
  };
  const r = await saveWithStandIns(
    plan.snap.state,
    ops,
    () => commitOps(ops, groupLabel(plan.snap.state, 'Duplicate', plan.group), undefined, plan.snap.revision),
    (shown) => {
      if (!stillOn(plan) || !named.every((id): id is string => !!id)) return;
      const next = resultSelection(plan, named);
      const d = next.selection && shownDesc(shown, next.selection.nodeId);
      if (!d) return;
      early = next;
      selectEarly(next.selection, d);
      setState(next);
    },
    back
  );
  const ids = r?.ok ? r.results?.map((x) => x.nodeId) : undefined;
  if (ids?.length !== plan.group.ids.length || !ids.every((id): id is string => typeof id === 'string') || !(stillOn(plan) || kept())) {
    if (!r?.ok) back();
    return;
  }
  if (!kept()) setState(resultSelection(plan, ids));
  if (follow) focusSelectedRow();
}

/** Delete the layers selected together, in one change, with an Undo beside its notice (the selection alone: deleteSelection). */
export async function deleteLayers(plan = planLayers()): Promise<void> {
  if (waitsForEarly()) {
    const set = getState().layerSet;
    return afterEarly().then((ok) => (ok && getState().layerSet === set ? deleteLayers() : undefined));
  }
  if (!plan?.several) return deleteSelection();
  const why = lockedGroup(plan.snap.state, plan.group);
  if (why) return toast(why, 'error');
  const name = groupName(plan.snap.state, plan.group);
  const tree = treeFor(plan.snap.state, plan.group.owner);
  // What they held went too, said so the notice never reads as the layers alone.
  const held = !!tree && plan.group.ids.some((id) => heldItems(tree, id).length);
  // An Undo of them selects them together again, the same one leading (#4199): noted as it is sent, as deleteSelection.
  const noted = noteDeletion(plan.snap.workspaceKey, {
    owner: plan.group.owner,
    ids: plan.group.ids,
    ...resultSelection(plan, plan.group.ids)
  });
  let r: Awaited<ReturnType<typeof commitOps>> = null;
  // Off the canvas at once (#4506), and back if the save does not land.
  const shown = showDeletion(plan.snap.state, plan.group.owner, plan.group.ids);
  try {
    r = await commitOps(removeOps(plan.group), groupLabel(plan.snap.state, 'Delete', plan.group), undefined, plan.snap.revision);
  } finally {
    shown(r);
    noted(r?.ok ? r : undefined);
  }
  if (!r || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
  if (stillOn(plan)) setState({ selection: null });
  toast(`Deleted ${name}${held ? ' and their contents' : ''}`, 'info', undoAction(r));
}

/**
 * The second half of Cut (#4170, lib/clipboard cutSelection): remove `plan`'s layers once their copy has been taken, in
 * one change, with an Undo beside its notice. Planned against the project as it was copied: a change landing meanwhile
 * leaves them where they are (copied all the same), and says so, rather than removing what the copy no longer matches.
 */
export async function removeCut(plan: LayersPlan): Promise<boolean> {
  const st = plan.snap.state;
  const g = plan.group;
  const why = lockedGroup(st, g);
  if (why) return (toast(why, 'error'), false);
  const name = groupName(st, g);
  // An Undo of it selects them again, as a Delete's does (#4199).
  const noted = noteDeletion(plan.snap.workspaceKey, { owner: g.owner, ids: g.ids, ...resultSelection(plan, g.ids) });
  let r: Awaited<ReturnType<typeof commitOps>> = null;
  // Off the canvas at once (#4506), and back if the save does not land.
  const shown = showDeletion(st, g.owner, g.ids);
  try {
    r = await commitOps(removeOps(g), groupLabel(st, 'Cut', g), undefined, plan.snap.revision, { replanStale: true });
  } finally {
    shown(r);
    noted(r?.ok ? r : undefined);
  }
  if (!r || getState().snapshot?.workspaceKey !== r.workspaceKey) return false;
  if (!r.ok) {
    toast(
      `The page changed before ${name} could be cut, so nothing was removed. ${g.ids.length > 1 ? 'They are' : 'It is'} copied: cut again to remove ${g.ids.length > 1 ? 'them' : 'it'}.`,
      'error'
    );
    return false;
  }
  if (stillOn(plan)) setState({ selection: null });
  toast(`Cut ${name}. Paste ${g.ids.length > 1 ? 'them' : 'it'} on any page with ⌘V.`, 'info', undoAction(r));
  return true;
}

/** Move the layers into another container or slot (or the top level), at `to.index`, keeping their order. */
export async function moveLayersInto(to: { parentId: string | null; slot?: string; index: number }, plan = planLayers()): Promise<boolean> {
  if (!plan) return false;
  const why = lockedGroup(plan.snap.state, plan.group);
  if (why) return (toast(why, 'error'), false);
  return !!(await applyOps(moveIntoOps(plan.group, to), groupLabel(plan.snap.state, 'Move', plan.group), undefined, plan.snap.revision));
}

// ---------------------------------------------------------------------------
// Wrap in Stack, Row or Grid, and Ungroup (#386): one operation each, so one change and one Undo.
// ---------------------------------------------------------------------------

export type WrapKind = 'stack' | 'row' | 'grid';
export const WRAP_NAMES: Record<WrapKind, string> = { stack: 'Stack', row: 'Row', grid: 'Grid' };

/**
 * What a menu naming `ref` acts on: the layers selected together when it is one of them (as the shortcuts do), else
 * `ref` alone, whatever is selected (the Inspector of a design's node reached through its placement names the node).
 */
export function planFor(ref: ElementRef | null, s: EditorPlace = getState()): LayersPlan | null {
  const live = planLayers(s);
  if (
    live?.several &&
    ref &&
    !ref.instancePath.length &&
    ref.owner.kind === live.group.owner.kind &&
    ref.owner.id === live.group.owner.id &&
    live.group.ids.includes(ref.nodeId)
  )
    return live;
  return planOne(ref, s);
}

/** What a menu naming `ref` alone acts on (the canvas's: it lets go of the layers selected with it). */
export const planOne = (ref: ElementRef | null, s: EditorPlace = getState()): LayersPlan | null =>
  planLayers({ ...s, selection: ref, layerSet: null });

/**
 * Which of Wrap and Ungroup a menu offers for `plan`'s layers: Wrap for anything but a page's (or layout's) sections and
 * a component's root, Ungroup for containers holding something, there too, and for a placement whose slots hold
 * something (keptByUngroup). What the project refuses beyond that (layers picked apart, a container that links, what a
 * placement holds that can't go where it is) is said when chosen.
 */
export function wrapOffers(plan: LayersPlan | null): { wrap: boolean; ungroup: boolean; placement?: boolean } {
  const none = { wrap: false, ungroup: false };
  if (!plan || plan.snap.readOnly) return none;
  const g = plan.group;
  const st = plan.snap.state;
  if (lockedGroup(st, g)) return none;
  const wrap = g.parentId !== null || g.owner.kind === 'component';
  const tree = treeFor(st, g.owner);
  const kept = g.ids.length === 1 && tree ? keptByUngroup(st, tree, g.ids[0]) : null;
  // Only containers that can go (plain ones, not a component's root): one that links, say, is never offered. A page's
  // sections never: what one holds would only go into a new Section. Either only when what it holds can take its place
  // (the slot holding it may take one item, or a component only).
  if (g.parentId === null || !tree) return { wrap, ungroup: false };
  if (kept)
    return {
      wrap,
      ungroup: kept.length > 0 && lands(st, tree, g.ids[0], { type: 'node.removeKeepContent', owner: g.owner, nodeId: g.ids[0] }),
      placement: true
    };
  return {
    wrap,
    ungroup: !ungroupRefusal(st, g.owner, g.ids) && lands(st, tree, g.ids[0], { type: 'node.unwrap', owner: g.owner, nodeIds: g.ids })
  };
}

/** What `lands` found, per project state and change: menus are built on every render, the project changes far less. */
const landings = new WeakMap<ProjectState, Map<string, boolean>>();

/**
 * Whether `op`, taking `id` away for what it holds, lands where `id` is. Only a slot measures what lands in it (its
 * contract: how many items, which kinds), so only there is it tried, on a copy of the project, once per project state;
 * anywhere else the checks before it decide (ungroupRefusal, keptByUngroup), and the project says the rest when chosen.
 */
function lands(st: ProjectState, tree: NodeTree, id: string, op: EditOperation): boolean {
  const at = findParent(tree, id);
  if (!at || (at.slot === undefined && tree.nodes[at.parentId ?? '']?.kind !== 'slot')) return true;
  const key = JSON.stringify(op);
  let seen = landings.get(st);
  if (!seen) landings.set(st, (seen = new Map()));
  let ok = seen.get(key);
  if (ok === undefined) {
    try {
      applyOperations(st, [op]);
      ok = true;
    } catch {
      ok = false;
    }
    seen.set(key, ok);
  }
  return ok;
}

/** Why there is nothing to wrap or ungroup with the selection, when a shortcut asks: the component's own root says so. */
function nothingPlanned(verb: string) {
  const s = getState();
  const st = s.snapshot?.state;
  const sel = s.selection;
  if (st && sel && !sel.instancePath.length && sel.owner.kind === 'component' && treeFor(st, sel.owner)?.rootIds[0] === sel.nodeId)
    toast(`This is the component itself, so it can’t be ${verb}. Select layers inside it.`, 'error');
}

/**
 * Follows whether the author stays where a change was asked for while it lands, to select what takes the selection's
 * place only then. The change's own snapshot can arrive before its reply and let go of a selection it took away (an
 * ungrouped container): that is not the author moving on. Any other new selection, layers or slot picked, page,
 * component, layout, mode or opening is.
 * (What is selected then follows a change that landed: one refused selects nothing.)
 */
export function followChange(workspaceKey: string): { still: () => boolean; stop: () => void } {
  const start = getState();
  const view = (s: State) =>
    [
      s.pageId,
      s.definitionMode?.definitionId ?? null,
      s.templateMode?.collectionId ?? null,
      s.mode,
      activeWorkspace(s),
      s.snapshot?.workspaceKey
    ].join('\n');
  let follow = start.snapshot?.workspaceKey === workspaceKey;
  const stop = useStore.subscribe((now, prev) => {
    if (!follow) return;
    // A slot picked for Insert leaves the selection empty, and is moving on all the same.
    if (view(now) !== view(start) || (now.slotTarget && now.slotTarget !== prev.slotTarget)) follow = false;
    else if (now.selection !== prev.selection || now.layerSet !== prev.layerSet)
      follow =
        now.snapshot !== prev.snapshot &&
        prev.selection === start.selection &&
        prev.layerSet === start.layerSet &&
        !now.selection &&
        !now.layerSet;
  });
  return { still: () => follow, stop };
}

/**
 * Wrap the layers selected together (or the selection alone) in a new Stack, Row or Grid where they are, as one change,
 * and select it (with keyboard focus on its row, when `follow`: asked for from Layers). Said with an Undo beside it.
 */
export async function wrapLayers(kind: WrapKind, plan = planLayers(), follow = focusInLayers()): Promise<boolean> {
  if (!plan) return (nothingPlanned('wrapped'), false);
  const g = plan.group;
  const st = plan.snap.state;
  const why = lockedGroup(st, g);
  if (why) return (toast(why, 'error'), false);
  // The project says why it refuses one (layers picked apart, a component's root), in the notice commitOps shows.
  const op: EditOperation = { type: 'node.wrap', owner: g.owner, nodeIds: g.ids, primitive: kind };
  const name = groupName(st, g);
  const watch = followChange(plan.snap.workspaceKey);
  const r = await commitOps([op], `Wrap ${name} in ${WRAP_NAMES[kind]} ${placeWords(st, g.owner)}`, undefined, plan.snap.revision).finally(
    watch.stop
  );
  if (!r?.ok || getState().snapshot?.workspaceKey !== r.workspaceKey) return false;
  const id = r.results?.[0]?.nodeId;
  if (typeof id === 'string' && watch.still()) {
    setState({ selection: layerRef(g.owner, id), layerSet: null });
    if (follow) focusSelectedRow();
  }
  toast(`Wrapped ${name} in a ${WRAP_NAMES[kind]}.`, 'info', undoAction(r));
  return true;
}

/**
 * Ungroup the containers selected together (or the selected one), or a placement holding content in its slots: what
 * each holds takes its place, in order, as one change, and a placement's own design goes with it (keptByUngroup). What
 * they held is selected, together when there are several. Said with an Undo beside it.
 */
export async function ungroupLayers(plan = planLayers(), follow = focusInLayers()): Promise<boolean> {
  if (!plan) return (nothingPlanned('ungrouped'), false);
  const g = plan.group;
  const st = plan.snap.state;
  const why = lockedGroup(st, g);
  if (why) return (toast(why, 'error'), false);
  const name = groupName(st, g);
  const tree = treeFor(st, g.owner);
  const kept = !plan.several && tree ? keptByUngroup(st, tree, g.ids[0]) : null;
  // A page's or layout's sections are never ungrouped, placements among them: the project says so (node.unwrap), as it
  // would for containers there. Inside a section, a placement keeps what its own slots hold, one at a time.
  const inside = g.parentId !== null && !!tree;
  if (inside) {
    const keeps = (id: string) => (keptByUngroup(st, tree, id)?.length ?? 0) > 0;
    if (plan.several && g.ids.some(keeps))
      return (toast('Components are ungrouped one at a time. Select one on its own, then ungroup it.', 'error'), false);
    if (kept && !kept.length)
      return (toast(`${name} holds nothing of its own, so there is nothing to ungroup. Delete it instead.`, 'error'), false);
    // One with no slots of its own, or empty ones, holds nothing to keep; one managed by its design can be detached into
    // elements instead, as the project says.
    const bare = g.ids.find((id) => tree.nodes[id]?.kind === 'instance' && !keeps(id) && !detachable(st, layerRef(g.owner, id)));
    if (bare) return (toast(`${nodeLabel(st, g.owner, bare)} holds nothing of its own, so there is nothing to ungroup.`, 'error'), false);
  }
  const op: EditOperation =
    kept && inside
      ? { type: 'node.removeKeepContent', owner: g.owner, nodeId: g.ids[0] }
      : { type: 'node.unwrap', owner: g.owner, nodeIds: g.ids };
  const watch = followChange(plan.snap.workspaceKey);
  const r = await commitOps([op], `Ungroup ${name} ${placeWords(st, g.owner)}`, undefined, plan.snap.revision).finally(watch.stop);
  if (!r?.ok || getState().snapshot?.workspaceKey !== r.workspaceKey) return false;
  const ids = r.results?.[0]?.nodeIds;
  if (Array.isArray(ids) && ids.length && ids.every((id): id is string => typeof id === 'string') && watch.still()) {
    setState({ selection: layerRef(g.owner, ids[0]), layerSet: ids.length > 1 ? { owner: g.owner, ids, anchor: ids[0] } : null });
    if (follow) focusSelectedRow();
  }
  // A placement's own design goes with it: what was placed in it is what stays.
  toast(
    op.type === 'node.removeKeepContent' ? `Ungrouped ${name} and kept what was placed in it.` : `Ungrouped ${name}.`,
    'info',
    undoAction(r)
  );
  return true;
}

/** The pages a page's sections can be moved to: every other page, in the site's order. */
export function otherPages(st: ProjectState, pageId: string): Array<{ id: string; title: string }> {
  return st.site.pageOrder.filter((id) => id !== pageId && Object.hasOwn(st.pages, id)).map((id) => ({ id, title: st.pages[id].title }));
}

/**
 * Move sections (the ones selected together, or the one selected) to the end of another page, as one change. That
 * page opens with them selected, unless the author has moved on meanwhile. Section IDs go with them where the page
 * has no section by that ID; a link that jumped to one on the page they left is named in the notice. Returns the
 * moved sections' new IDs, or null when nothing moved.
 */
export async function moveToPage(pageId: string, plan = planLayers(), follow = focusInLayers()): Promise<string[] | null> {
  if (!plan) return null;
  const g = plan.group;
  const st = plan.snap.state;
  const dest = Object.hasOwn(st.pages, pageId) ? st.pages[pageId] : undefined;
  if (g.owner.kind !== 'page' || g.parentId !== null || !dest || pageId === g.owner.id) return null;
  const locked = lockedGroup(st, g);
  if (locked) return (toast(locked, 'error'), null);
  const from = st.pages[g.owner.id]?.title ?? 'this page';
  const ops = moveToPageOps(g, pageId, dest.rootIds.length);
  // Links the move leaves going to a section that isn't there (one that jumped to these sections where they were, or
  // one they carry to a section of the page they left), found on a copy of the project before it is sent.
  let broken = 0;
  try {
    const out = applyOperations(st, ops);
    // Each moved node's copy, back to the node it was copied from: a break a moved link already had is not new.
    const source = new Map<string, string>();
    const pair = (from: string, to: string) => {
      source.set(to, from);
      const a = st.pages[g.owner.id].nodes[from];
      const b = out.state.pages[pageId].nodes[to];
      if (!a || !b) return;
      const lb = childLists(b);
      childLists(a).forEach((l, i) => l.ids.forEach((id, j) => lb[i]?.ids[j] && pair(id, lb[i].ids[j])));
    };
    g.ids.forEach((id, i) => typeof out.results[i]?.nodeId === 'string' && pair(id, out.results[i].nodeId as string));
    const moved = new Set(source.values());
    type Issue = ReturnType<typeof missingSectionLinks>[number];
    // A link that stays put counts again when it breaks on one more page (a shared header's); one that moves, by itself.
    const key = (i: Issue, after: boolean) => {
      const from = after && i.owner.kind === 'page' && i.owner.id === pageId ? source.get(i.nodeId) : undefined;
      const owner = from ? g.owner : i.owner;
      const nodeId = from ?? i.nodeId;
      const travels = owner.kind === 'page' && owner.id === g.owner.id && moved.has(nodeId);
      return JSON.stringify([owner, nodeId, i.fragment, i.pageId ?? null, i.label, travels ? null : [...(i.pages ?? [])].sort()]);
    };
    const before = new Set(missingSectionLinks(st).map((i) => key(i, false)));
    broken = missingSectionLinks(out.state).filter((i) => !before.has(key(i, true))).length;
  } catch {
    // The project refuses it, and says why.
  }
  const name = groupName(st, g);
  const start = getState();
  let followMove = stillOn(plan) && start.pageId === g.owner.id && !start.definitionMode && start.mode === 'edit';
  const stopWatching = useStore.subscribe((now, prev) => {
    if (!followMove) return;
    // The post writer or the SEO view opened meanwhile is where the author went (#578, #700).
    if (
      now.pageId !== start.pageId ||
      now.definitionMode ||
      now.mode !== start.mode ||
      activeWorkspace(now) ||
      now.snapshot?.workspaceKey !== plan.snap.workspaceKey
    ) {
      followMove = false;
    } else if (now.selection !== prev.selection || now.layerSet !== prev.layerSet) {
      // The move's snapshot clears the old selection before the apply reply supplies the new IDs.
      followMove =
        now.snapshot !== prev.snapshot &&
        now.snapshot?.revision === plan.snap.revision + 1 &&
        prev.selection === plan.selection &&
        prev.layerSet === plan.layerSet &&
        !now.selection &&
        !now.layerSet;
    }
  });
  const r = await commitOps(
    ops,
    `Move ${plan.several ? groupCount(g) : name} from ${from} to ${dest.title}`,
    undefined,
    plan.snap.revision
  ).finally(stopWatching);
  if (!r?.ok) return null;
  const ids = (r.results ?? []).slice(0, g.ids.length).map((x) => x.nodeId);
  if (ids.length !== g.ids.length || !ids.every((id): id is string => typeof id === 'string')) return null;
  if (getState().snapshot?.workspaceKey !== r.workspaceKey) return ids;
  // Followed to their page, selected as they were, unless the author has moved on meanwhile.
  if (followMove) {
    const { selection, layerSet } = resultSelection(plan, ids, { kind: 'page', id: pageId });
    selectPage(pageId, selection);
    setState({ layerSet });
    if (follow) focusSelectedRow();
  }
  const note = broken
    ? ` ${broken === 1 ? 'A link now goes' : `${broken} links now go`} to a section that isn’t there (moved from ${from}): Project health lists ${broken === 1 ? 'it' : 'them'}.`
    : '';
  toast(`Moved ${name} to the end of ${dest.title}.${note}`, broken ? 'error' : 'info', undoAction(r));
  return ids;
}

export type { InsertAt, Where } from '@shared/insert-at';
export { elementWhere, nodeBefore, nodeLabel } from '@shared/insert-at';

/** Work out where an inserted section or element should go, relative to the selection (or to `from`; a part of a
 *  placed component counts as the placement, see insertAt), in the project as this window has it (or as `snapshot`
 *  has it). `definitionId`: the component being inserted (see placeFor). `target`: a slot picked for Insert to fill,
 *  which takes everything (see insertAt). */
export function insertionPoint(
  kind: InsertRole,
  from: ElementRef | null = getState().selection,
  snapshot: ProjectSnapshot | null = getState().snapshot,
  definitionId?: string,
  target: SlotTarget | null = null
): InsertAt | null {
  const owner = currentOwner();
  if (!snapshot || !owner) return null;
  return insertAt(snapshot.state, owner, kind, from, definitionId, target);
}

/**
 * Where `spec` goes when its tile is clicked now: how it is placed, and the place (a slot picked for Insert, if one
 * is). A slot's placeholder goes where the Slots section puts a new one (see slotInsertAt), in the design being edited
 * only.
 */
export function insertPlan(
  spec: InsertSpec,
  snapshot: ProjectSnapshot | null = getState().snapshot
): { role: InsertRole; at: InsertAt | null } {
  if (spec.primitive === 'slot') {
    const owner = currentOwner();
    return {
      role: 'element',
      at: snapshot && owner?.kind === 'component' ? slotInsertAt(snapshot.state, owner.id, getState().selection) : null
    };
  }
  const role = snapshot ? insertRole(snapshot.state, spec) : spec.primitive ? 'element' : 'section';
  const at = insertionPoint(role, getState().selection, snapshot, spec.definitionId, getState().slotTarget);
  return { role, at: snapshot ? specPlace(snapshot.state, at, spec) : at };
}

/**
 * On Windows the save can answer before project:changed arrives. Keep the insert pending until the editor has
 * its revision, so the panel can find the new element and offer Undo when it hears the result.
 */
async function commitInsertion(ops: EditOperation[], label: string, expectedRevision?: number) {
  const result = await commitOps(ops, label, undefined, expectedRevision);
  if (result?.ok && !(await shownAt(result.revision, result.workspaceKey))) return null;
  return result;
}

/**
 * Insert `spec` where its tile says (see insertPlan), as one change, and select it. Resolves to the history entry the
 * change made, for an Undo beside it, once it has landed. `tile`: the Insert tile it was added from, which then takes
 * Delete and Copy for it (see claimForInsert). `checked`: the place was said beside the button (the Components tab's
 * preview, #3470), so the insert is refused if the project has moved on since, and what it made is selected only
 * while the author is still where it went and has chosen nothing else meanwhile. `selected`: told what it selected, when
 * it does (also for a live session's guest, which gets no history entry back).
 */
export async function insert(
  spec: InsertSpec,
  label: string,
  tile?: unknown,
  checked = false,
  selected?: (ref: ElementRef) => void
): Promise<string | undefined> {
  // Placed by the selection: a new element selected before its save landed is waited for, so this goes beside it.
  if (waitsForEarly() && !(await afterEarly())) return;
  const planned = getState().snapshot;
  const { role, at } = insertPlan(spec, planned);
  const st = planned?.state;
  // A slot's placeholder has a place only in some of the design: said, rather than nothing happening.
  if (!at && st && spec.primitive === 'slot') toast(SLOT_NO_PLACE, 'info');
  if (!at || !st) return;
  // Named here, so what is selected is the thing inserted (or a new Grid's first column), not the last node the
  // change made.
  const id = newId('n');
  const ops = insertOps(at, spec, role, id);
  const from = getState();
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: insertSelection(ops, id) };
  // Shown on the canvas at once (lib/stand-ins, #4593), and selected there with the arrival cue, unless the place was
  // said beside the button and must be checked first. Not made, or no longer shown: what was selected before is again,
  // unless the author has picked something else meanwhile.
  const back = () => getState().selection === ref && setState(pickedBack(from));
  const view = (v: State) =>
    [
      v.snapshot?.workspaceKey,
      v.pageId,
      v.templateMode?.collectionId,
      v.templateMode?.entryId,
      v.templateMode?.archive,
      v.definitionMode?.definitionId,
      activeWorkspace(v)
    ].join('\u0000');
  const done = await saveWithStandIns(
    st,
    ops,
    () => commitInsertion(ops, `Insert ${label} ${placeWords(st, at.owner)}`, checked ? planned?.revision : undefined),
    (shown) => {
      const d = shownDesc(shown, ref.nodeId);
      const s = getState();
      if (checked || s.mode !== 'edit' || !d || s.selection !== from.selection || s.slotTarget !== from.slotTarget) return;
      if (view(s) !== view(from)) return;
      markArrival(ref);
      setState({ selection: selectEarly(ref, d) });
    },
    back
  );
  const r = done?.ok ? (done.results ?? []) : null;
  if (!r?.some((x) => x?.nodeId === id)) {
    back();
    return;
  }
  // Selected, and outlined with the arrival cue once the page shows it (scrolled to as it mounts). Inserted while
  // previewing (the command menu), it is just selected: Edit shows it as the author left it. Checked, not once the
  // author has gone to another project or view while it landed (opened a component in Component Studio, say) or chosen
  // something else: what they chose stays chosen.
  const now = getState();
  if (checked && (view(now) !== view(from) || !sameRef(now.selection, from.selection))) return done?.entryId;
  // Nor once the author has picked something else while it showed.
  const early = now.selection === ref;
  if (!early && !sameRef(now.selection, from.selection)) return done?.entryId;
  // Selected already as it showed: its cue went with it.
  if (now.mode === 'edit' && !early) markArrival(ref);
  setState({ selection: ref, ...placedPanel(getState()) });
  selected?.(ref);
  if (now.pageId === from.pageId && now.templateMode === from.templateMode && now.definitionMode === from.definitionMode)
    claimForInsert(tile, ref);
  return done?.entryId;
}

/**
 * Insert one of an installed theme's patterns where a section goes now (catalogue/content.ts): its sections placed as
 * one change, with the sample pictures they show added to the library in it (#4055), and the first of them selected.
 * Resolves to the history entry the change made.
 */
export async function insertPattern(
  packId: string,
  patternId: string,
  label: string,
  selected?: (ref: ElementRef) => void
): Promise<string | undefined> {
  const snap = getState().snapshot;
  const at = insertionPoint('section', getState().selection, snap, undefined, getState().slotTarget);
  if (!snap || !at) return;
  if (at.owner.kind === 'shell') return void toast('Patterns go on a page. Select a section on the page to add it after.', 'info');
  const pack = findTheme(packId);
  const pattern = pack?.patterns?.find((p) => p.id === patternId);
  if (!pack || !pattern) return;
  const from = getState();
  // What the author picks while it is saved stays picked (a live session's round trip can take a while, #4647).
  const watch = followChange(snap.workspaceKey);
  const op: EditOperation = {
    type: 'pattern.insert',
    owner: at.owner,
    parentId: at.parentId,
    ...(at.slot !== undefined ? { slot: at.slot } : {}),
    ...(at.index !== undefined ? { index: at.index } : {}),
    patternId,
    ...(packId === snap.state.site.themeId ? {} : { packId })
  };
  const done = await commitInsertion([op], `Insert ${label} ${placeWords(snap.state, at.owner)}`).finally(watch.stop);
  if (done?.samplePicturesProblem) toast(`The pattern’s sample pictures couldn’t be added: ${done.samplePicturesProblem}`, 'info');
  const first = done?.ok ? (done.results?.[0]?.nodeId as string | undefined) : undefined;
  if (!first || !watch.still() || getState().snapshot?.workspaceKey !== done?.workspaceKey) return done?.entryId;
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: first };
  const now = getState();
  if (now.mode === 'edit' && now.pageId === from.pageId && now.templateMode === from.templateMode) markArrival(ref);
  setState({ selection: ref, ...placedPanel(getState()) });
  selected?.(ref);
  return done?.entryId;
}

/**
 * Insert `spec` (called `name`) at `at`, a place the author pointed at (a drop from Insert onto the canvas, one of its
 * Add buttons, or a slot's Add in the Inspector), as one change planned on the project as `snap` had it: refused if the
 * project has moved on since. Selected while the author is still on the page (or layout) it went on, with the arrival
 * cue once the page shows it, and said where it went, with an Undo. Returns whether it was inserted. `tile`: the Insert
 * tile dragged from, if any (see claimForInsert).
 */
export async function insertHere(
  spec: InsertSpec,
  name: string,
  role: InsertRole,
  at: InsertAt,
  snap: ProjectSnapshot,
  tile?: unknown,
  onSelected?: (ref: ElementRef) => void
): Promise<boolean> {
  // Named here, so what is selected is the thing inserted (or a new Grid's first column), not the last node the
  // change made.
  const named = newId('n');
  const ops = insertOps(at, spec, role, named);
  return insertMade(ops, named, insertSelection(ops, named), name, role, at, snap, { tile, onSelected });
}

/**
 * Insert what `ops` make at `at` as insertHere does, `named` the node they insert there and `select` the one selected
 * once it lands: planned on the project as `snap` had it, selected with the arrival cue, and said where it went with an
 * Undo. `tile`: as insertHere's. `note`: said after where it went (what a paste from Webflow left out, #5385).
 * `studio`: selected in the design Component Studio edits too, while the author is still in it, as a click on an
 * Insert tile there is (a canvas drop there leaves the selection as it was). `onStale`: heard, rather than said, when
 * the project moved on from `snap` before the change reached it, for the caller to plan it again (#5389).
 */
export async function insertMade(
  ops: EditOperation[],
  named: string,
  select: string,
  name: string,
  role: InsertRole,
  at: InsertAt,
  snap: ProjectSnapshot,
  {
    tile,
    note = '',
    studio = false,
    onStale,
    onSelected
  }: { tile?: unknown; note?: string; studio?: boolean; onStale?: () => void; onSelected?: (ref: ElementRef) => void } = {}
): Promise<boolean> {
  if (getState().snapshot?.workspaceKey !== snap.workspaceKey) return false;
  const w = whereFor(snap.state, at, role);
  const from = getState();
  // Still in the design it went into, in Component Studio, when that is where it is selected.
  const inStudio = (v: State) => studio && at.owner.kind === 'component' && v.definitionMode?.definitionId === at.owner.id;
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: select };
  // Shown on the canvas at once (lib/stand-ins, #4593), and selected there with the arrival cue. Not made, or no longer
  // shown: what was selected before is again, unless the author has picked something else meanwhile.
  const back = () => getState().selection === ref && setState(pickedBack(from));
  const r = await saveWithStandIns(
    snap.state,
    ops,
    () =>
      commitOps(ops, `Insert ${name} ${placeWords(snap.state, at.owner)}`, undefined, snap.revision, onStale ? { replanStale: true } : {}),
    (shown) => {
      const d = shownDesc(shown, ref.nodeId);
      const s = getState();
      if (s.mode !== 'edit' || (s.definitionMode && !inStudio(s)) || activeWorkspace(s) || !d || s.selection !== from.selection) return;
      if (s.pageId !== from.pageId || s.templateMode !== from.templateMode || s.slotTarget !== from.slotTarget) return;
      markArrival(ref);
      setState({ selection: selectEarly(ref, d) });
    },
    back
  );
  if (!r?.ok || getState().snapshot?.workspaceKey !== r.workspaceKey) {
    back();
    if (r && !r.ok && r.error?.code === 'STALE_REVISION') onStale?.();
    return false;
  }
  const id = r.results?.some((x) => x?.nodeId === named) ? select : undefined;
  const now = getState();
  const owner = at.owner;
  // The shared header and footer show on whatever page or layout the author is on: still on the one they added from.
  const here =
    owner.kind === 'component'
      ? inStudio(now)
      : owner.kind === 'template' || owner.kind === 'archive'
        ? !!now.templateMode && templateOwner(now.templateMode).kind === owner.kind && now.templateMode.collectionId === owner.id
        : owner.kind === 'shell'
          ? now.pageId === from.pageId && now.templateMode?.collectionId === from.templateMode?.collectionId
          : now.pageId === owner.id && !now.templateMode;
  const early = now.selection === ref;
  // Not once the author has picked something else while it showed.
  if (
    id &&
    here &&
    (early || sameRef(now.selection, from.selection)) &&
    now.mode === 'edit' &&
    (!now.definitionMode || inStudio(now)) &&
    !activeWorkspace(now)
  ) {
    // Selected already as it showed: its cue went with it.
    if (!early) markArrival(ref);
    setState({ selection: ref, ...placedPanel(now) });
    claimForInsert(tile, ref);
    onSelected?.(ref);
  }
  toast(`Added ${name}${w ? ` ${whereText(w)}` : ''}.${note ? ` ${note}` : ''}`, 'info', undoAction(r));
  return true;
}

/**
 * Take out what the slot `slot` of the placement `ref` holds, as one change (#654): `clear` deletes it, `move` puts it
 * just after the placement (see moveOutOps). Planned on the project as this window has it and refused if that has moved
 * on; a change the project refuses leaves it all where it was, with the engine's reason. The placement stays selected.
 */
export async function emptySlot(ref: ElementRef, slot: string, how: 'move' | 'clear'): Promise<void> {
  const snap = getState().snapshot;
  if (!snap) return;
  const ops = (how === 'move' ? moveOutOps : clearSlotOps)(snap.state, ref.owner, ref.nodeId, slot);
  if (!ops.length) return;
  const node = treeFor(snap.state, ref.owner)?.nodes[ref.nodeId];
  const def = node?.kind === 'instance' ? snap.state.components[node.definitionId] : undefined;
  const label = slotTitle(def, slot);
  const what = subjectWords(snap.state, ref);
  const r = await commitOps(
    ops,
    how === 'move' ? `Move ${label} content out of ${what}` : `Clear ${label} of ${what}`,
    undefined,
    snap.revision
  );
  if (!r?.ok || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
  toast(how === 'move' ? `Moved what “${label}” held to just after ${what}.` : `Cleared “${label}” of ${what}.`, 'info', undoAction(r));
}

/** Where Place on page puts a library image (`key` tells two placements apart), or why it can't be placed now. */
export type ImagePlacement = { at: InsertAt; where: NonNullable<Where>; page: string; key: string } | { at: null; reason: string };

/** Why no library image can be put on a page now, wherever it would go (null when one can). */
function placingRefusal(snap: ProjectSnapshot | null): string | null {
  const s = getState();
  if (!snap) return 'No project is open.';
  const held = projectBlock(snap, 'place the image', s.runStatus);
  if (held) return held.text;
  if (s.definitionMode) return 'Finish editing this component to place the image on a page.';
  if (s.mode === 'preview') return 'Switch to Edit to place the image on a page.';
  if (s.templateMode) return 'To add an image to a collection layout, open Insert. To place it on a page, finish editing the layout.';
  return null;
}

/**
 * Why a library image can't be dragged onto the page being edited now, in the words Place on page uses (null when it
 * can): Preview, a component edited everywhere, the AI working, a read-only project, no page on the canvas (a
 * collection's layout is not one), or the picture gone from Assets or any of its files missing. As on the Place on page
 * button, a picture whose smaller copies are missing waits for them to be made again: the page shows those copies.
 */
export function assetDropRefusal(assetId: string, snap: ProjectSnapshot | null = getState().snapshot): string | null {
  const why = placingRefusal(snap);
  if (why || !snap) return why ?? 'No project is open.';
  const s = getState();
  if (!s.pageId || !Object.hasOwn(snap.state.pages, s.pageId)) return 'Open a page to place the image on it.';
  const asset = Object.hasOwn(snap.state.assets.assets, assetId) ? snap.state.assets.assets[assetId] : undefined;
  if (asset?.kind !== 'image') return 'That image is no longer in Assets.';
  const gone = snap.missingAssets?.find((m) => m.assetId === assetId);
  if (gone?.original) return 'Locate the file to place this image.';
  if (gone?.originalProblem) return `Its original file is ${gone.originalProblem}. Fix it in Assets to place this image.`;
  if (gone) return `Make the ${copiesWrong(gone)} ${gone.variants.length === 1 ? 'copy' : 'copies'} again to place this image.`;
  return null;
}

/**
 * Put a library image in one image on the page (see lib/image-drop): an empty one is filled, a chosen one replaced for
 * that use alone, with the image's suggested alt text. One change, written only on `revision`, the project the drag
 * found the image in; the element is then selected with its inspector open at the field, while the author is still
 * where it was dropped. A drop on the image it shows already changes nothing. Returns whether the image is there.
 */
export async function dropAsset(assetId: string, target: ImageTarget, revision: number): Promise<boolean> {
  const start = getState();
  const snap = start.snapshot;
  const why = assetDropRefusal(assetId, snap);
  if (why || !snap) {
    toast(why ?? 'No project is open.', 'error');
    return false;
  }
  const field = target.field;
  if (!field) return false;
  // The picture it shows already is left alone, as the image picker leaves it: the ID written again would take the
  // library's suggested alt text in place of this use's own, and its Decorative choice with it.
  if (target.shows === assetId) return true;
  const owner = target.owner;
  const name = snap.state.assets.assets[assetId].name.trim() || 'the image';
  const r = await commitOps(
    imageDropOps(owner, field, assetId),
    target.unfilled ? `Place ${name}` : `Replace with ${name}`,
    undefined,
    revision
  );
  // Refused, and said why (the project changed meanwhile, the AI started): that change's own record reports it.
  if (!r) return false;
  const now = getState();
  if (
    now.snapshot?.workspaceKey === r.workspaceKey &&
    now.pageId === start.pageId &&
    now.mode === 'edit' &&
    !now.definitionMode &&
    !now.templateMode &&
    now.selection === start.selection
  ) {
    const ref: ElementRef = { owner, instancePath: [], nodeId: field.nodeId };
    markArrival(ref);
    // Its inspector opens, at the field (in a gallery or team, the changed item's row), only if the author has not
    // moved the dock meanwhile (to another view, or the AI column in its place, say).
    const dock = now.rightTab === start.rightTab && now.dockOpen === start.dockOpen && now.aiOpen === start.aiOpen;
    const focus =
      dock && field.prop !== undefined
        ? inspectorFocusRequest({
            opening: r.workspaceKey,
            owner,
            nodeId: field.nodeId,
            prop: field.prop,
            ...(field.itemId !== undefined ? { itemId: field.itemId } : {}),
            ...(field.field !== undefined ? { field: field.field } : {}),
            label: target.label
          })
        : undefined;
    setState({
      selection: ref,
      ...(dock ? { rightTab: 'inspect' as const, dockOpen: true } : {}),
      ...(focus ? { inspectorFocus: focus } : {})
    });
  }
  toast(target.unfilled ? `Placed “${name}” as ${target.label}.` : `Replaced ${target.label} with “${name}”.`, 'info', undoAction(r));
  return true;
}

/**
 * Put a library image on the page being edited as a new Image element at `at`, the place between content it was
 * dropped on (#506), with the image's suggested alt text: in a Section of its own at the page's top level, as Place on
 * page puts it. Refused, and said why, as a drop on an image is (see assetDropRefusal). One change, written only on
 * `revision`, the project the drag found the place in; the new image is then selected with its inspector open, while
 * the author is still where it was dropped. Returns whether it was placed.
 */
export async function dropAssetAt(assetId: string, at: InsertAt, revision: number): Promise<boolean> {
  const start = getState();
  const snap = start.snapshot;
  const why = assetDropRefusal(assetId, snap);
  if (why || !snap) {
    toast(why ?? 'No project is open.', 'error');
    return false;
  }
  const owner = at.owner;
  // A drop goes on the page the drag was on; one that has moved on (another page opened) places nothing.
  if (owner.kind !== 'page' || owner.id !== start.pageId) return false;
  const name = snap.state.assets.assets[assetId].name.trim() || 'the image';
  const w = elementWhere(snap.state, at);
  const nodeId = newId('n');
  const r = await commitOps(imageInsertOps(at, assetId, nodeId), `Place ${name} ${placeWords(snap.state, owner)}`, undefined, revision);
  // Refused, and said why (the project changed meanwhile, the AI started): that change's own record reports it.
  if (!r) return false;
  const now = getState();
  if (
    r.results?.some((x) => x?.nodeId === nodeId) &&
    now.snapshot?.workspaceKey === r.workspaceKey &&
    now.pageId === owner.id &&
    now.mode === 'edit' &&
    !now.definitionMode &&
    !now.templateMode &&
    now.selection === start.selection
  ) {
    const ref: ElementRef = { owner, instancePath: [], nodeId };
    markArrival(ref);
    // Its inspector opens only if the author has not moved the dock meanwhile (to the AI, say), and not over the AI
    // column showing: the new image is then what the AI's next message is about (#3357).
    setState({ selection: ref, ...(rightSideKey(now) === rightSideKey(start) ? inspectUnlessAi(now) : {}) });
  }
  const page = snap.state.pages[owner.id]?.title ?? '';
  toast(`Placed “${name}”${w ? ` ${whereText(w)}${w.node && page ? ` on ${page}` : ''}` : ''}.`, 'info', undoAction(r));
  return true;
}

/**
 * Where Place on page puts a library image: on the page being edited, by the rule an inserted image element follows,
 * in the project as this window has it (or as `snap` has it). A picture or part inside a placed component counts as
 * that component, so the image goes beside it (after the Gallery a picture belongs to). A header or footer selection
 * is not on the page, so the page's own rule applies.
 */
export function imagePlacement(snap: ProjectSnapshot | null = getState().snapshot): ImagePlacement {
  const s = getState();
  const why = placingRefusal(snap);
  if (why || !snap) return { at: null, reason: why ?? 'No project is open.' };
  const page = s.pageId ? snap.state.pages[s.pageId] : undefined;
  if (!page) return { at: null, reason: 'Open a page to place the image on it.' };
  const sel = s.selection;
  const onPage = sel?.owner.kind === 'page' && sel.owner.id === page.id;
  const at = insertionPoint('element', onPage ? sel : null, snap);
  const where = elementWhere(snap.state, at);
  if (!at || !where || at.owner.kind !== 'page') return { at: null, reason: 'Open a page to place the image on it.' };
  // The node it goes after is named by ID: two Galleries side by side share a label, and can trade places.
  const before = nodeBefore(snap.state, at.owner, at.parentId, at.slot, at.index);
  // The words Assets shows; the container's name is the Insert panel's, and renaming it moves nothing.
  return {
    at,
    where,
    page: page.title,
    key: JSON.stringify([snap.workspaceKey, at, before, { lead: where.lead, target: where.target, node: where.node }])
  };
}

/**
 * Place a library image on the page being edited, as a new image element with the image's suggested alt text,
 * where `imagePlacement` says. Its other uses stay as they are. `shown` is the placement's `key` as the author saw it.
 * Changes already on their way go first (briefly). The image then goes there only on the revision it was planned
 * on: when the project has moved on meanwhile (a change this window has not heard of yet), it is planned again on
 * the project's own copy and placed only if it still goes where the author was shown, up to twice. One change, so
 * one Undo takes it (and a section made for it) away again. The whole placement counts as a save in flight until it
 * ends, so saving or leaving the project waits for it. Returns whether the image was placed.
 */
export async function placeAsset(assetId: string, shown: string): Promise<boolean> {
  // Where the author is as they click: the opening the image is for, and the selection and dock it may change.
  const start = getState();
  const opening = start.snapshot?.workspaceKey;
  const earlier = appliesLanded();
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (landed = r)));
  setState({ pendingSave: getState().pendingSave + 1 });
  let outcome: ApplyOutcome = { ok: true };
  const refuse = (message: string, kind: 'error' | 'info' = 'error') => {
    toast(message, kind);
    outcome = { ok: false, message };
    return false;
  };
  try {
    await within(earlier, EARLIER_MS);
    let snap = getState().snapshot;
    // Planned on this window's copy, then on the project's own; never once the project has closed or opened again.
    for (let tries = 0; snap && opening && snap.workspaceKey === opening && getState().snapshot?.workspaceKey === opening; tries++) {
      const asset = Object.hasOwn(snap.state.assets.assets, assetId) ? snap.state.assets.assets[assetId] : undefined;
      if (asset?.kind !== 'image') return refuse('That image is no longer in Assets.');
      const gone = snap.missingAssets?.find((m) => m.assetId === assetId);
      if (originalUnusable(gone))
        return refuse(
          gone!.original
            ? 'Locate the file to place this image.'
            : `Its original file is ${gone!.originalProblem}. Fix it in Assets to place this image.`
        );
      const p = imagePlacement(snap);
      if (!p.at) return refuse(p.reason);
      // The page, the selection or what is around it changed: the panel now shows where it would go.
      if (p.key !== shown) return refuse('Where the image would go has changed. Check the new place, then place it again.', 'info');
      const name = asset.name.trim() || 'the image';
      const nodeId = newId('n');
      const owner = p.at.owner;
      const r = await commitOps(
        imageInsertOps(p.at, asset.id, nodeId),
        `Place ${name} ${placeWords(snap.state, owner)}`,
        undefined,
        snap.revision,
        { replanStale: tries < 2 }
      );
      // Refused, and said why (the AI started, the project changed again): that change's own record reports it.
      if (!r) return false;
      if (!r.ok) {
        snap = await api.project.snapshot().catch(() => null);
        if (!snap && getState().snapshot?.workspaceKey === opening)
          return refuse('The image was not placed: the project could not be checked again. Try placing it again.');
        continue;
      }
      const now = getState();
      // Selected only while the author is still where it was placed and has not selected something else; its
      // inspector opens only if the author has not moved the dock meanwhile (to the AI, say), and not over the AI column
      // showing: the new image is then what the AI's next message is about (#3357).
      if (
        now.snapshot?.workspaceKey === r.workspaceKey &&
        now.pageId === owner.id &&
        now.mode === 'edit' &&
        !now.definitionMode &&
        now.selection === start.selection
      ) {
        const ref: ElementRef = { owner, instancePath: [], nodeId };
        markArrival(ref);
        setState({ selection: ref, ...(rightSideKey(now) === rightSideKey(start) ? inspectUnlessAi(now) : {}) });
      }
      toast(`Placed “${name}” ${whereText(p.where)}${p.where.node ? ` on ${p.page}` : ''}.`, 'info', undoAction(r));
      return true;
    }
    // The project closed or was opened again before the image could be placed in it.
    outcome = { ok: false, message: 'The image was not placed: the project was closed while it was being placed.' };
    return false;
  } finally {
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
    landed(outcome);
  }
}

/** The field an inline edit on the canvas writes: a text node's text, or a link's (button's) label. */
function inlineField(node: GraphNode | undefined): { field: 'text' | 'label'; value: unknown } | null {
  if (node?.kind === 'text') return { field: 'text', value: node.text };
  if (node?.kind === 'link') return { field: 'label', value: node.label };
  return null;
}

/**
 * Apply a text edit typed on the canvas. The page puts its old text back when the edit is refused, so a refusal of the
 * text itself (longer than its field takes, say), or of the edit by a live session's host (a copy editor's edit that
 * changes more than its words, or one made just as editing paused: #1318), is said with the text offered back to
 * copy, never only dropped (#1447). One whose ending has been said elsewhere already keeps what was typed there.
 */
function applyTyped(operations: EditOperation[], label: string, text: string | RichText, state: ProjectState) {
  // `text` is what the author typed, before it is put in its stored form (a copyright line's `{year}`).
  const typed = typeof text === 'string' ? text : richTextToMarkdown(text, state.pages);
  // The edit and opening the words are for: made there later, an offer to copy them refused before goes (#5819).
  const refused = { operations, opening: getState().snapshot?.workspaceKey ?? '' };
  return claimRefusals(
    (e) => {
      if (
        (e.code !== 'INVALID_ARGUMENT' && e.code !== 'CANCELLED') ||
        (e.details as { said?: string } | undefined)?.said === SAID_ELSEWHERE.said ||
        !typed.trim()
      )
        return false;
      toast(e.code === 'CANCELLED' ? refusedEditText(label, e.message) : e.message, 'error', copyTextAction(typed, label, refused));
      return true;
    },
    () => applyOps(operations, label)
  );
}

/** The most characters a field takes: a plain text property's limit, rich text's, or null when nothing limits it. */
function schemaTextLimit(schema: PropSchema | undefined, rich: boolean): number | null {
  if (schema?.type === 'string') return schema.maxLength ?? DEFAULT_TEXT_MAX;
  return schema?.type === 'richtext' || (!schema && rich) ? MAX_RICH_CHARS : null;
}

/**
 * The field a canvas text edit writes, as `snapshot` holds it: the property or list field a placement's text shows
 * (`schema`), or none for the element's own text, and whether that text is rich.
 */
function canvasTextField(
  snapshot: ProjectSnapshot,
  edit: { ref: ElementRef; code?: CodeTextTarget }
): { schema?: PropSchema; rich: boolean } | null {
  const state = snapshot.state;
  if (edit.code) {
    const t = edit.code;
    const placement = treeFor(state, t.owner)?.nodes[t.nodeId];
    const def =
      placement?.kind === 'instance' && Object.hasOwn(state.components, placement.definitionId)
        ? state.components[placement.definitionId]
        : undefined;
    const prop = def && Object.hasOwn(def.properties, t.prop) ? def.properties[t.prop] : undefined;
    // A field of one of its lists' items, or of its object property.
    const fields = prop?.type === 'list' || prop?.type === 'object' ? prop.fields : undefined;
    const schema = t.field === undefined ? prop : fields && Object.hasOwn(fields, t.field) ? fields[t.field] : undefined;
    return { schema, rich: t.rich };
  }
  const ref = edit.ref;
  const r = resolveRef(state, ref);
  const node = r.node as GraphNode | undefined;
  const target = inlineField(node);
  if (!target) return null;
  const rich = node?.kind === 'text' && !!node.rich;
  if (!isBinding(target.value)) return { rich };
  // A placement's text shows its property; a component's own design, edited everywhere, its property's default.
  const def = ref.instancePath.length
    ? r.def
    : ref.owner.kind === 'component' && Object.hasOwn(state.components, ref.owner.id)
      ? state.components[ref.owner.id]
      : undefined;
  if (!def) return null;
  const binding = target.value;
  if ('$prop' in binding) return { schema: propBindingSchema(def.properties, binding), rich };
  if (!('$item' in binding)) return null;
  const listProp = listPropFor(def, ref.nodeId);
  const list = listProp && Object.hasOwn(def.properties, listProp) ? def.properties[listProp] : undefined;
  return list?.type === 'list' && Object.hasOwn(list.fields, binding.$item) ? { schema: list.fields[binding.$item], rich } : null;
}

/**
 * The most characters the field a canvas text edit writes takes, as `snapshot` holds it: the property or list field
 * a placement's text shows, or the element's own text. Null when nothing limits it (an element's own plain text).
 */
export function canvasTextLimit(snapshot: ProjectSnapshot, edit: { ref: ElementRef; code?: CodeTextTarget }): number | null {
  const field = canvasTextField(snapshot, edit);
  if (!field) return null;
  // A code placement's text whose field is gone is held to rich text's limit when it is rich.
  if (edit.code && !field.schema) return field.rich ? MAX_RICH_CHARS : null;
  return schemaTextLimit(field.schema, field.rich);
}

/**
 * Whether the plain text a canvas edit writes keeps its line breaks (#6329): its field is a string that declares
 * `multiline`, as the Inspector's own field for it does. The page then types and hands back its lines as they show.
 */
export function canvasTextMultiline(snapshot: ProjectSnapshot, edit: { ref: ElementRef; code?: CodeTextTarget }): boolean {
  const field = canvasTextField(snapshot, edit);
  return !!field && !field.rich && field.schema?.type === 'string' && !!field.schema.multiline;
}

/**
 * What the canvas says of text its page could not send (see the bridge's commitEdit): longer than the field takes
 * (`limit`, when the field has one), too long to send at all, or formatted too intricately to copy (`structure`).
 */
export function canvasTooLargeReport(cancel: { length?: unknown; structure?: unknown }, limit: number | null): string {
  if (cancel.structure === true)
    return 'That text has too much formatting to keep, so it was not kept. Paste it in smaller parts, or with Paste and Match Style.';
  const length = typeof cancel.length === 'number' && Number.isInteger(cancel.length) && cancel.length > 0 ? cancel.length : null;
  if (length !== null && limit !== null && length > limit) return `That text was not kept: ${tooLongMessage(length, limit)}`;
  return `That text is too long to send from the page${length !== null ? ` (${length} characters)` : ''}, so it was not kept.`;
}

/** Whether a text shows a placement's copyright line, which the page shows with its `{year}` as the year. */
const showsCopyright = (value: unknown): boolean =>
  isBinding(value) && '$prop' in value && value.$prop === COPYRIGHT_PROP && value.field === undefined;

/**
 * Whether an edit leaves the field as it was. Rich text compares as canonical blocks, plain text as a string. Text
 * whose field keeps its lines (`multiline`) also compares as the page reads it (shared/typed-text), so an edit that
 * changes nothing does not rewrite spacing the page cannot show, such as a Windows line ending (#6329).
 */
function sameValue(current: unknown, next: string | RichText, multiline = false): boolean {
  if (!Array.isArray(next)) return typeof current === 'string' && (current === next || (multiline && typedText(current, true) === next));
  return sameRichText(toRichText(current), next);
}

/**
 * Whether the plain text a canvas element showed (`shown`, as the preview read it) is what its field holds in
 * `snapshot`: an edit begun before the page caught up with the project was typed over something else.
 */
export function showsInlineText(snapshot: ProjectSnapshot, ref: ElementRef, shown: string): boolean {
  const target = inlineField(resolveRef(snapshot.state, ref).node as GraphNode | undefined);
  if (!target) return false;
  const v = shownOrDefault(snapshot.state, ref, target.value);
  // Read as the page reads it, its lines kept: a field that keeps them (#6329) holds other text when only they differ.
  const words = (t: string) => typedText(t, true);
  return typeof v === 'string' ? words(showsCopyright(target.value) ? shownCopyright(v) : v) === words(shown) : !v && !words(shown);
}

/**
 * Commit inline text from the canvas to the right document field, as that field is in `snapshot` (by default
 * the project now; the project when editing began, for a typed edit, checked before it is applied). Text that
 * ends up as it was makes no edit. 'restore' asks the page to put back the text it showed: the edit made no
 * change, or was not saved (it was held, or refused).
 */
export async function commitText(ref: ElementRef, text: string | RichText, snapshot = getState().snapshot): Promise<'restore' | void> {
  if (!snapshot) return;
  const r = resolveRef(snapshot.state, ref);
  const target = inlineField(r.node as GraphNode | undefined);
  if (!target) return 'restore';
  // Offered back as typed if the field refuses it.
  const typed = text;
  // A repeated item without the field shows the field's default, which is what the edit started from.
  const current = shownOrDefault(snapshot.state, ref, target.value);
  // The links the page showed as words alone come back on them: the edit could not carry them (#2278).
  if (Array.isArray(text))
    text = keepUnshownLinks(
      current,
      text,
      linkShown(snapshot.state, () => !siteFeedGap(snapshot.state))
    );
  // A copyright line showing the current year keeps its `{year}` where the edit left the year it showed.
  if (showsCopyright(target.value)) text = keptCopyrightYear(current, text);
  // Nothing to store (an empty line added at the end, say): the page shows the text as stored again.
  if (sameValue(current, text, typeof text === 'string' && canvasTextMultiline(snapshot, { ref }))) return 'restore';
  // A computed list's card shows an entry's own words: typing over it would change nothing, so it goes back.
  if (computedAt(snapshot.state, ref, target.value)) {
    toast('This comes from an entry the list shows. Change it in that entry, under Content.', 'info');
    return 'restore';
  }
  // Erasing a card's text that comes from its page leaves the card as it was (it has no text of its own to clear):
  // the page puts its text back.
  if (typeof text === 'string' && !text.trim() && followsPageAt(snapshot.state, ref, target.value)) {
    toast('This card shows its page’s text while it has none of its own. Type different text to show it here instead.', 'info');
    return 'restore';
  }
  // The element as the page shows it ("Edit Heading on About"), in a component's design when edited everywhere.
  const label = editLabel(snapshot.state, 'Edit', ref);
  if (!ref.instancePath.length)
    return (await applyTyped(
      [{ type: 'node.setContent', owner: ref.owner, nodeId: ref.nodeId, field: target.field, value: text }],
      label,
      typed,
      snapshot.state
    ))
      ? undefined
      : 'restore';
  if (ref.instancePath.length > 1) {
    toast('Edit nested component text from the inspector.', 'error');
    return 'restore';
  }
  const instId = ref.instancePath[0];
  const binding = target.value;
  if (!isBinding(binding) || '$entry' in binding) {
    toast('This text is part of the component design. Use Edit everywhere or Make unique to change it.', 'error');
    return 'restore';
  }
  if ('$prop' in binding) {
    // Text bound to one field of an object property changes that field alone.
    if (
      !(await applyTyped(
        [
          {
            type: 'instance.setProp',
            owner: ref.owner,
            nodeId: instId,
            prop: binding.$prop,
            ...(binding.field !== undefined ? { field: binding.field } : {}),
            value: text
          }
        ],
        label,
        typed,
        snapshot.state
      ))
    )
      return 'restore';
  } else {
    // The list the repeated item belongs to: the one the enclosing repeat shows (matching field names alone
    // cannot tell a footer's links from its contact links).
    const listProp = listPropFor(r.def!, ref.nodeId);
    const itemId = ref.itemPath?.[ref.itemPath.length - 1];
    if (!listProp || !itemId) return 'restore';
    if (
      !(await applyTyped(
        [{ type: 'instance.setProp', owner: ref.owner, nodeId: instId, prop: listProp, itemId, field: binding.$item, value: text }],
        label,
        typed,
        snapshot.state
      ))
    )
      return 'restore';
  }
}

/**
 * A code placement's marked text as `snapshot` holds it (see codeTextTarget): the same property, list and item, still
 * text the page can be typed into. Null once it is not.
 */
function codeTextIn(snapshot: ProjectSnapshot, t: CodeTextTarget): CodeTextTarget | null {
  const now = codeTextTarget(snapshot.state, codeTextDesc(t));
  return now && now.rich === t.rich ? now : null;
}

/** Whether a code placement's list is connected to a collection in the project as it is now. */
function connectedNow(t: CodeTextTarget): boolean {
  const node = getState().snapshot ? treeFor(getState().snapshot!.state, t.owner)?.nodes[t.nodeId] : undefined;
  return node?.kind === 'instance' && Object.hasOwn(node.listSources ?? {}, t.prop);
}

/** Whether the plain text a code placement's marked element showed (`shown`) is what its property holds in `snapshot`. */
export function showsCodeText(snapshot: ProjectSnapshot, t: CodeTextTarget, shown: string): boolean {
  if (!codeTextIn(snapshot, t)) return false;
  const v = codeTextShown(snapshot.state, t);
  // Its lines kept, as showsInlineText reads them.
  const words = (x: string) => typedText(x, true);
  return typeof v === 'string' ? words(v) === words(shown) : !v && !words(shown);
}

/**
 * Commit text typed over a code placement's marked element to the property or list item field it shows, as that is
 * in `snapshot` (see commitText): the inspector's own operation, one change. 'restore' asks the page to put back the
 * text it showed.
 */
export async function commitCodeText(
  t: CodeTextTarget,
  text: string | RichText,
  snapshot = getState().snapshot
): Promise<'restore' | void> {
  if (!snapshot) return;
  const now = codeTextIn(snapshot, t);
  if (!now) return 'restore';
  // A list connected to a collection since the edit began keeps its stored items, which the engine would still
  // write, but shows the collection's entries: the words typed would change items no one sees.
  if (t.itemId !== undefined && connectedNow(t)) {
    toast('This list now shows entries from a collection, so its words are changed in the collection.', 'info');
    return 'restore';
  }
  const current = codeTextShown(snapshot.state, t);
  // The links the page showed as words alone come back on them, as in any other text (#2278).
  if (Array.isArray(text))
    text = keepUnshownLinks(
      current,
      text,
      linkShown(snapshot.state, () => !siteFeedGap(snapshot.state))
    );
  // Whether it keeps its lines as its field is declared now, not as it was when a kept draft was typed.
  if (sameValue(current, text, !!now.multiline)) return 'restore';
  if (typeof text === 'string' && !text.trim() && codeTextFollowsPage(snapshot.state, t)) {
    toast('This card shows its page’s text while it has none of its own. Type different text to show it here instead.', 'info');
    return 'restore';
  }
  // Named as the inspector names the same change: a list item's field by its item and list. An object's field is set
  // alone, the object's other fields kept as they are.
  const placement = { owner: t.owner, instancePath: [], nodeId: t.nodeId };
  const label =
    t.itemId === undefined
      ? fieldLabel(snapshot.state, t.label, placement)
      : listEditLabel(
          snapshot.state,
          t.owner,
          t.nodeId,
          t.prop,
          { kind: 'field', itemId: t.itemId, field: t.field! },
          fieldLabel(snapshot.state, t.label, placement)
        );
  const op: EditOperation =
    t.field === undefined
      ? { type: 'instance.setProp', owner: t.owner, nodeId: t.nodeId, prop: t.prop, value: text }
      : {
          type: 'instance.setProp',
          owner: t.owner,
          nodeId: t.nodeId,
          prop: t.prop,
          ...(t.itemId !== undefined ? { itemId: t.itemId } : {}),
          field: t.field,
          value: text
        };
  if (!(await applyTyped([op], label, text, snapshot.state))) return 'restore';
}

/**
 * Where text typed on the canvas would be written in `snapshot`, and what that field shows there now, read as a commit
 * reads them (commitText, commitCodeText): `key` names the field written (the element's own text, or the property, list
 * item or object field a placement's text shows), so text kept through a crash (#3839) can tell its element still
 * writes where it did. Null when the element no longer has text to write.
 */
export function canvasTextAt(
  snapshot: ProjectSnapshot,
  edit: { ref: ElementRef; code?: CodeTextTarget }
): { key: string; value: unknown } | null {
  if (edit.code) {
    const t = codeTextIn(snapshot, edit.code);
    return t
      ? {
          key: JSON.stringify(['code', t.owner, t.nodeId, t.prop, t.itemId ?? null, t.field ?? null, t.rich]),
          value: codeTextShown(snapshot.state, t)
        }
      : null;
  }
  const ref = edit.ref;
  const r = resolveRef(snapshot.state, ref);
  const node = r.node as GraphNode | undefined;
  const target = inlineField(node);
  if (!target) return null;
  const value = shownOrDefault(snapshot.state, ref, target.value);
  const rich = node?.kind === 'text' && !!node.rich;
  if (!ref.instancePath.length)
    return {
      key: JSON.stringify(['node', ref.owner, ref.nodeId, target.field, rich, isBinding(target.value) ? target.value : null]),
      value
    };
  const binding = target.value;
  if (!isBinding(binding) || '$entry' in binding)
    return { key: JSON.stringify(['design', ref.owner, ref.instancePath, ref.nodeId, rich]), value };
  if ('$prop' in binding)
    return { key: JSON.stringify(['prop', ref.owner, ref.instancePath, binding.$prop, binding.field ?? null, rich]), value };
  return {
    key: JSON.stringify([
      'item',
      ref.owner,
      ref.instancePath,
      r.def ? (listPropFor(r.def, ref.nodeId) ?? null) : null,
      ref.itemPath ?? null,
      binding.$item,
      rich
    ]),
    value
  };
}

/** Whether `next`, text typed on the canvas, is what a field showing `current` holds (see sameValue). */
export const sameCanvasText = (current: unknown, next: string | RichText): boolean => sameValue(current, next);

/** Whether a code placement's marked text can be typed over on the canvas now. */
export function canInlineEditCode(t: CodeTextTarget | null | undefined): t is CodeTextTarget {
  const s = getState();
  if (
    !t ||
    !s.snapshot ||
    !codeTextIn(s.snapshot, t) ||
    selectionLock(s.snapshot.state, { owner: t.owner, instancePath: [], nodeId: t.nodeId })
  )
    return false;
  // A live session's viewer types nothing on the host's page (#2778).
  if (shellRole(s) === 'viewer') return false;
  // A live session's copy editor types on the page only into the copy the host lets it change (#1318, #2191), and
  // none while editing is paused; the rest is in the Inspector.
  const grant = copyGrant(s.snapshot);
  return !grant || (!!copyEditing(s.snapshot) && copyEditableCode(s.snapshot.state, grant, t));
}

/**
 * The first of a code placement's marked texts, as the page reports them for the selection (see payload's
 * selectedTextsOf), that can be typed over on the canvas now, shown as the kind of text its property is: what the
 * editor's Edit text begins on when the selection is a code placement or one of its parts (#2263). Null when none is,
 * and while a component is edited everywhere, where a double-click types over none either.
 */
export function chromeCodeText(
  texts: readonly (BridgeDesc & { bind: string; rich: boolean })[]
): { desc: BridgeDesc; code: CodeTextTarget } | null {
  const s = getState();
  if (!s.snapshot || s.definitionMode) return null;
  for (const { rich, ...desc } of texts) {
    const code = codeTextTarget(s.snapshot.state, desc);
    if (canInlineEditCode(code) && code.rich === rich) return { desc, code };
  }
  return null;
}

/**
 * The marked text a press of the pointer on the page landed on as it selected the code placement (or part) around it
 * (#6360): a click on a later card's words that selects the whole section has Edit text begin on those words, as a
 * double-click there would, and not on the section's heading. Held, with the selection the press made, until the
 * selection changes or the next press on the page: a section selected any other way (Layers, say) still begins on its
 * heading (#4948).
 */
let textHit: { key: string; desc: BridgeDesc & { bind: string }; release: () => void } | null = null;

/**
 * Hold `desc`, the marked text a press on the page landed on, for the selection it made (see textHit); null, or text
 * no code placement marked, lets go. Let go of too when the same section is picked again elsewhere (in Layers, say),
 * which shows it with a selection of its own: showing the one there is again (at another width) keeps it.
 */
export function holdTextHit(desc: BridgeDesc | null): void {
  textHit?.release();
  textHit = null;
  const sel = getState().selection;
  if (!desc || typeof desc.bind !== 'string' || !desc.bind || !sel) return;
  const key = refKey(sel);
  const held = {
    key,
    desc: { ctx: desc.ctx, node: desc.node, items: desc.items, bind: desc.bind },
    release: () => unsubscribe()
  };
  const unsubscribe = useStore.subscribe((s, prev) => {
    const again = s.showSelection !== prev.showSelection && s.selection !== prev.selection;
    if (textHit === held && (again || !s.selection || refKey(s.selection) !== key)) {
      unsubscribe();
      textHit = null;
    }
  });
  textHit = held;
}

/**
 * The marked text a press on the page landed on as it selected `ref` (see textHit), while `ref` is still the selection
 * and those words can be typed over on the canvas now: what Edit text begins on, before the selection's first text.
 */
export function heldCodeText(ref: ElementRef | null): { desc: BridgeDesc; code: CodeTextTarget } | null {
  const s = getState();
  if (!textHit || !ref || !s.snapshot || s.definitionMode || !s.selection) return null;
  if (refKey(ref) !== textHit.key || refKey(s.selection) !== textHit.key) return null;
  const code = codeTextTarget(s.snapshot.state, textHit.desc);
  // Words of another placement, in a slot of the one selected, are not the selection's own.
  if (!canInlineEditCode(code) || code.nodeId !== (ref.instancePath[0] ?? ref.nodeId)) return null;
  return { desc: textHit.desc, code };
}

/**
 * Text and button labels can be edited on the canvas when they are the page's own, or a placement's content. A live
 * session's copy editor edits only the words of a page's own text elements there (#1318), and none while editing is
 * paused.
 */
export function canInlineEdit(ref: ElementRef): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  // Locked content (#2404) is not typed into, by the author or a live session's copy editor.
  if (selectionLock(s.snapshot.state, ref)) return false;
  // A live session's viewer types nothing on the host's page (#2778).
  if (shellRole(s) === 'viewer') return false;
  if (copyGrant(s.snapshot)) return !!copyEditing(s.snapshot) && copyEditableText(s.snapshot.state, ref);
  const target = inlineField(resolveRef(s.snapshot.state, ref).node);
  if (!target) return false;
  if (computedAt(s.snapshot.state, ref, target.value)) return false;
  // A component's own text (editing it everywhere) is its design; a bound field is filled in per placement.
  if (ref.owner.kind === 'component') return !ref.instancePath.length && !isBinding(target.value);
  // In a collection's layout, what shows an entry's field shows each entry's own words, never words typed here.
  if (!ref.instancePath.length) return !isBinding(target.value);
  if (ref.instancePath.length !== 1 || !isBinding(target.value)) return false;
  // A card of a list showing a collection shows its entry's words, changed only in that entry (#3018).
  if ('$item' in target.value && entryAt(s.snapshot.state, ref, s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null))
    return false;
  const inst = resolveRef(s.snapshot.state, { owner: ref.owner, instancePath: [], nodeId: ref.instancePath[0] }).node;
  const placed = '$prop' in target.value && inst?.kind === 'instance' ? inst.props[target.value.$prop] : undefined;
  return !(placed && typeof placed === 'object' && '$entry' in placed);
}

/**
 * Edit a collection's layout on the canvas, shown on one of its entries (the one given while the collection has it,
 * else its first), with its layers in view. Every entry's page shows what is edited here.
 */
/**
 * Content mode (#2403) keeps the views that only change the design closed, however they are asked for (a command, a
 * link in Project health, a shortcut), and says why: true when it held one back.
 */
function designHeld(what: string): boolean {
  if (!contentMode(getState().snapshot)) return false;
  toast(`${what} ${CONTENT_MODE_UNLOCK}`, 'info');
  return true;
}

export function openLayout(collectionId: string, entryId?: string): boolean {
  if (designHeld('A collection’s layout is part of the site’s design.')) return false;
  const st = getState().snapshot?.state;
  if (!st || !Object.hasOwn(st.collections ?? {}, collectionId)) return false;
  const samples = sampleEntries(st, collectionId);
  const entry = entryId && samples.some((e) => e.id === entryId) ? entryId : (samples[0]?.id ?? null);
  setState({
    templateMode: { collectionId, entryId: entry },
    definitionMode: null,
    selection: null,
    mode: 'edit',
    previewReturn: null,
    leftTab: 'layers',
    // Opened again over Design Variations, it is brought forward all the same (#5404).
    designVariations: null
  });
  return true;
}

/**
 * Leave a collection's layout for the page that was open, from its Done or from Escape. What was selected in the
 * layout goes with it. The layout's band goes too, so focus that was in it moves to the canvas, where the page now is.
 */
export function leaveLayout() {
  if (!getState().templateMode) return;
  const inside = !!document.activeElement?.closest('[data-testid="template-strip"]');
  setState({ templateMode: null, selection: null });
  if (inside) requestAnimationFrame(() => document.querySelector<HTMLElement>('main.canvas')?.focus());
}

/** Creating a collection and changing its design are host actions, unavailable in Content mode and read-only projects. */
export const collectionDesignOffered = (s: State): boolean =>
  !!s.snapshot && !s.snapshot.readOnly && !guestEditorShown(s) && !contentMode(s.snapshot);

/**
 * A page choice, after the caller has saved its open fields. The index stays selected in Pages while the author
 * edits its settings or its own design. Leave the project untouched until they actually make a change.
 */
export function editIndexPage(collectionId: string): boolean {
  const s = getState();
  if (
    !collectionDesignOffered(s) ||
    !s.snapshot ||
    !Object.hasOwn(s.snapshot.state.collections, collectionId) ||
    !hasArchivePages(s.snapshot.state.collections[collectionId].settings)
  )
    return false;
  leaveStudio();
  setState({
    templateMode: { collectionId, entryId: null, archive: true, asPage: true },
    definitionMode: null,
    selection: null,
    previewReturn: null,
    sitePreviewAt: null,
    openingIndex: null,
    designVariations: null,
    mode: 'edit',
    leftTab: 'pages',
    ...inspectUnlessAi(getState())
  });
  return true;
}

/**
 * Edit a collection's index layout (its archive pages') on the canvas, shown on its index, starting one first when the
 * collection still shows the ready-made cards.
 */
export async function openArchiveLayout(collectionId: string) {
  if (designHeld('A collection’s layout is part of the site’s design.')) return;
  const st = getState().snapshot?.state;
  if (!st || !Object.hasOwn(st.collections ?? {}, collectionId)) return;
  if (
    !st.collections[collectionId].settings.archiveTemplate &&
    !(await applyOps(
      [{ type: 'collection.update', collectionId, archiveTemplate: 'start' }],
      `Design the ${st.collections[collectionId].settings.name} index`
    ))
  )
    return;
  enterArchiveLayout(collectionId);
}

/**
 * Edit a collection's index layout on the canvas, as openArchiveLayout does, only while it has one and its index is
 * shown: a destination (a form, a link to a draft) leads to what is there and never starts a layout. False otherwise.
 */
export function showArchiveLayout(collectionId: string): boolean {
  if (designHeld('A collection’s layout is part of the site’s design.')) return false;
  const st = getState().snapshot?.state;
  // Shown on the collection's index: one whose archive pages are turned off has nowhere to show it (template-view.ts).
  const settings = st && Object.hasOwn(st.collections ?? {}, collectionId) ? st.collections[collectionId].settings : undefined;
  if (!settings?.archiveTemplate || !hasArchivePages(settings)) return false;
  enterArchiveLayout(collectionId);
  return true;
}

function enterArchiveLayout(collectionId: string) {
  const current = getState().templateMode;
  setState({
    templateMode: current?.asPage && current.collectionId === collectionId ? current : { collectionId, entryId: null, archive: true },
    definitionMode: null,
    selection: null,
    mode: 'edit',
    previewReturn: null,
    leftTab: 'layers',
    designVariations: null
  });
}

/**
 * Whether showing `pageId` takes opening it: another page is open, a component is edited everywhere, or the Posts
 * workspace, the SEO view, a theme component or Assets widened is in front of the page (#578, #700, #5228). A jump to something on the
 * page (a match, a broken link) opens it first.
 */
export function pageOutOfSight(
  s: Pick<
    State,
    | 'pageId'
    | 'definitionMode'
    | 'templateMode'
    | 'workspace'
    | 'postView'
    | 'mode'
    | 'post'
    | 'assetsExpanded'
    | 'componentPreview'
    | 'leftTab'
    | 'snapshot'
    | 'sitePreviewAt'
    | 'openingIndex'
  >,
  pageId: string
): boolean {
  // A collection's layout (#679) or its listing in Preview covers the editing page too.
  return (
    s.pageId !== pageId ||
    !!s.definitionMode ||
    !!s.templateMode ||
    !!activeWorkspace(s) ||
    !!s.componentPreview ||
    assetsExpandedShown(s) ||
    previewAddress(s) !== null
  );
}

/**
 * Open a page. Another page opens at the element last selected there (lib/page-place), so the author resumes where
 * they were; `target` names what to select instead, and null opens the page itself and forgets its place. Choosing the
 * page already shown selects the page itself too (not the page under a component or layout being edited, which was not
 * shown). In Preview nothing is selected.
 */
/** Add page… from the command menu or the toolbar's Page menu: the Pages panel opens, and its form once it is there. */
export function openAddPage() {
  setState({ leftTab: 'pages' });
  setTimeout(() => window.dispatchEvent(new Event('builder-add-page')), 0);
}

/** How the canvas takes its frame back to the page the editor shows (Canvas showEditedPage), handed over from there. */
let shownPageReturn: (() => void) | null = null;
export function setShownPageReturn(back: () => void) {
  shownPageReturn = back;
}

export function selectPage(pageId: string, target?: ElementRef | null) {
  // Timed with the React render and commit it sets off (scripts/perf: pageSwitch).
  perfWork('page.select', () => choosePage(pageId, target));
}
function choosePage(pageId: string, target?: ElementRef | null) {
  // A page chosen while a post is previewed ends that preview: the canvas goes to the page (see Editor). One chosen
  // while the post writer or the SEO view covers the canvas puts it away, so the page shows and the editor names it
  // (#578, #700); the page was not on screen, so it opens at its place as another page does. Assets widened over the
  // canvas goes back to the sidebar the same way, even for the page under it (#5228). Design Variations over the
  // centre stays, and shows the page on its artboards (#5404): the canvas under it is out of sight as under Assets.
  const before = getState();
  const covered = canvasCovered(activeWorkspace(before));
  const assetsWide = assetsExpandedShown(before);
  const comparing = designVariationsShown(before);
  const away = before.workspace ? { leftTab: 'pages' as const } : {};
  if (before.postView === 'preview') setState({ postView: 'write', ...away });
  else if (covered) setState({ leftTab: 'pages' });
  const s = getState();
  const st = s.snapshot?.state;
  const itself =
    target === null ||
    (target === undefined &&
      !covered &&
      !assetsWide &&
      !s.componentPreview &&
      !comparing &&
      pageId === s.pageId &&
      !s.definitionMode &&
      !s.templateMode &&
      s.mode === 'edit');
  const selection = target !== undefined ? target : s.mode === 'edit' && !itself && st ? placeOn(st, s.pagePlaces, pageId) : null;
  // A page opened while previewing is where Edit opens: what was selected before Preview is not selected again.
  const pageReveal = s.snapshot ? { opening: s.snapshot.workspaceKey, pageId } : null;
  setState({
    pageId,
    pageReveal,
    // Comparing a version with the review it was opened from ends once another page is chosen (#5927).
    ...(s.translationCompare && s.translationCompare.source !== pageId ? { translationCompare: null } : {}),
    // A placement link keeps Components open. Its read-only preview must still give way to the chosen page.
    componentPreview: null,
    // Choosing the editing page again still takes the canvas back from a listing, even while its route is getting ready.
    openingIndex: null,
    sitePreviewAt: null,
    selection,
    definitionMode: null,
    templateMode: null,
    previewReturn: null,
    ...(assetsWide ? { assetsExpanded: null } : {}),
    ...(itself ? { pagePlaces: forgetPlace(s.pagePlaces, pageId) } : {})
  });
  saveLocal({ pageId });
  // The page shown, chosen again while previewing: the frame goes back to it from wherever it went or is on its way to
  // (a collection's index a visitor's link or View index opened, #3102), as choosing it names it. A page already there
  // stays as it is. Another page or a layout left is opened by the canvas itself.
  if (pageId === s.pageId && !s.templateMode && (s.mode === 'preview' || s.sitePreviewAt !== null)) shownPageReturn?.();
}
setPageOpener((pageId) => selectPage(pageId));

/** An index shows its own language's shared parts, independent of the last ordinary page that was open. */
export function editingIndexLanguage(s: State): string | undefined {
  const st = s.snapshot?.state;
  if (
    !st ||
    !s.templateMode?.archive ||
    s.mode !== 'edit' ||
    s.definitionMode ||
    s.componentPreview ||
    activeWorkspace(s) ||
    assetsExpandedShown(s)
  )
    return;
  const settings = st.collections[s.templateMode.collectionId]?.settings;
  return settings && collectionLanguage(st, settings);
}

/**
 * Open a page that shows the shared header or footer, when the page on screen does not: each page chooses them on its
 * own, so an element selected there would not be on the canvas. Editing a component everywhere ends, since the part
 * is then selected as itself. False when no page shows that part.
 */
export function goToShellPart(part: string, nodeId?: string): boolean {
  const s = getState();
  const st = s.snapshot?.state;
  // Reuse the visible index when it already shows this version of the shared part.
  const language = editingIndexLanguage(s);
  if (st && language && isShellPart(part)) {
    const tree = st.site.shell[part];
    if (nodeId === undefined || shellMarkOf(tree, nodeId) === shellMarkFor(shellLanguages(tree), language, siteLanguage(st.site)))
      return true;
  }
  // With `nodeId`, a page that shows that node: a language's own version shows on that language's pages alone.
  const pageId = st && pageShowing(st, part, s.definitionMode?.returnPageId ?? s.pageId, nodeId);
  if (!pageId) return false;
  if (pageOutOfSight(s, pageId)) selectPage(pageId);
  return true;
}

export function askAiAbout(ref: ElementRef | null, together = false) {
  // Edit with AI on a specific element is an edit scoped to it, whatever mode the chat was in; opening the chat
  // generically keeps the mode and scope the user chose.
  // Only a specific element is selected for it: the chat opened generically leaves the selection (and the layers
  // selected with it) as they are. Asked from what stands for the layers selected together (`together`: the shortcut,
  // the toolbar, the Inspector, the group's menu in Layers), it is about all of them, which stay selected (#2064); a
  // menu that names one element is about that element alone.
  const s = getState();
  // With AI features off (#3385) there is no AI column to bring forward.
  if (!aiChatOffered(s) && !aiChatUnavailable(s)) return;
  // A guest with no AI view (a viewer, a copy editor) is told why, never sent to a view it doesn't have (#2778).
  const unavailable = aiChatUnavailable(s);
  if (unavailable) {
    toast(unavailable, 'info');
    return;
  }
  const keep = together && !!ref && sameRef(s.selection, ref) && !!liveGroup(s);
  setState({
    aiOpen: true,
    ...(ref
      ? {
          selection: ref,
          ...(keep ? { layerSet: s.layerSet } : {}),
          chatMode: 'edit',
          chatContextEnabled: { page: true, scope: 'selection' },
          // An ordinary Edit with AI sends one request (Try variations… asks again for variations, #5176).
          chatVariations: null
        }
      : {})
  });
  if (ref) saveLocal({ chatMode: 'edit' });
  // Into the column, so the key pressed again hides it: its message box, or its heading where there is none yet (no
  // provider connected).
  setTimeout(
    () =>
      (
        document.querySelector<HTMLElement>('#editor-ai .composer textarea') ??
        document.querySelector<HTMLElement>('#editor-ai .ai-column-title')
      )?.focus(),
    50
  );
}

/**
 * Whether Try variations… (#5176) is offered on element `ref`: the author's own AI, in a project they can change, on
 * an element of a page or of the shared header or footer (never a component's design, which variations don't try).
 */
export const variationsOfferedOn = (s: State, ref: ElementRef): boolean =>
  editWithAiOffered(s) && !isRemoteShell(s) && !s.snapshot?.readOnly && (ref.owner.kind === 'page' || ref.owner.kind === 'shell');

/**
 * Try variations… on element `ref` (#5176): Edit with AI on it (askAiAbout), the message the author then writes tried
 * as variations, each in a conversation of its own.
 */
export function tryVariationsOn(ref: ElementRef, together = false) {
  askAiAbout(ref, together);
  const s = getState();
  if (s.aiOpen && variationsOfferedOn(s, ref)) setState({ chatVariations: variationsKey(s) });
}

/**
 * Inspect, from an element's menu: the right panel opens on the Inspector with that element alone selected, and focus
 * follows into it. An element that has gone since the menu opened is left alone.
 */
export function inspectElement(ref: ElementRef) {
  const st = getState().snapshot?.state;
  // The element is what has to be there, not the item it was picked in: a list that leaves out the entry a layout is
  // shown on holds items that can't be told from here.
  if (!st || !refExists(st, { ...ref, itemPath: undefined })) return;
  // A post's preview keeps the Inspector on the post: Edit comes back, as only then does it show an element.
  if (activeWorkspace(getState()) === 'preview') setMode('edit');
  // The menu names one element: layers selected with it are let go.
  setState({ selection: ref, rightTab: 'inspect', dockOpen: true });
  // An element with no sections (an empty slot) is waited on: focus is not taken once the author has moved on.
  focusInspector(undefined, () => {
    const s = getState();
    return s.dockOpen && s.rightTab === 'inspect' && sameRef(s.selection, ref);
  });
}

/**
 * Open the AI chat to write the page on screen: the request is about the whole page (nothing selected), an edit, and
 * the message box takes focus, ready for pasted copy or a description of the page (see Chat's `chatFocus`).
 */
export function writePageWithAi(pageId: string) {
  const s = getState();
  if (!s.snapshot || s.pageId !== pageId || !aiChatOffered(s)) return;
  setState({
    selection: null,
    aiOpen: true,
    chatMode: 'edit',
    chatContextEnabled: { page: true, scope: 'page' },
    chatFocus: { workspaceKey: s.snapshot.workspaceKey, pageId, at: Date.now() }
  });
  saveLocal({ chatMode: 'edit' });
}

/** The Command menu opens the chat first so its actions also work from a closed panel. */
export function aiConversationCommand(kind: NonNullable<State['chatCommand']>['kind']) {
  const s = getState();
  if (!s.snapshot || !aiChatOffered(s)) return;
  setState({ aiOpen: true, chatCommand: { kind, workspaceKey: s.snapshot.workspaceKey, at: Date.now() } });
}

/** Command Menu: open the AI chat with the next message a question (`ask`), or a change to the whole site. The box takes focus. */
export function aiChatMode(mode: 'ask' | 'site') {
  const s = getState();
  if (!aiChatOffered(s)) return;
  if (mode === 'ask') setState({ chatMode: 'ask' });
  else {
    // A component edited everywhere, a layout or a workspace would make the request about that, as in openSeoChat.
    if (s.snapshot && (s.definitionMode || s.templateMode || activeWorkspace(s)))
      selectPage(
        keepPagesValid(s.snapshot.state, s.definitionMode?.returnPageId ?? s.pageId, null).pageId ?? s.snapshot.state.site.homePageId,
        null
      );
    setState({ chatMode: 'edit', selection: null, chatContextEnabled: { page: true, scope: 'site' } });
  }
  saveLocal({ chatMode: mode === 'ask' ? 'ask' : 'edit' });
  setState({
    aiOpen: true,
    ...(s.snapshot && s.pageId ? { chatFocus: { workspaceKey: s.snapshot.workspaceKey, pageId: s.pageId, at: Date.now() } } : {})
  });
}

/** A Fix with AI already opening its conversation: a second click waits for it rather than opening another. */
let seoOpening = false;

/**
 * Open the AI chat with an SEO request in the message box (#599: Fix with AI in Project health and the export dialog,
 * Write or Improve with AI in Search & sharing; see lib/seoHandoff), closing the dialog it came from. An edit of one page opens
 * that page, as Write with AI does, and an edit of one element selects it there; an edit of an entry keeps it on screen,
 * or opens it in the writer; an edit of the whole site leaves the page on screen, out of a component edited everywhere
 * or a layout; a question leaves everything where it is. Nothing is sent: the author reads the request,
 * changes it if they like, and sends it. A message already being written is never replaced: the request goes to a new
 * conversation, and the message stays with its own (offered under Not sent yet). True once the chat shows the request.
 */
export async function openSeoChat(h: SeoHandoff, saved = false): Promise<boolean> {
  const s = getState();
  const snap = s.snapshot;
  // With AI features off (#3385) there is no chat to hand anything to.
  if (!snap || seoOpening || !aiFeaturesOn(s)) return false;
  // A guest's requests go to the host's AI, from its own AI view (#1854): this computer's conversations are never used.
  if (isRemoteShell(s)) return openRemoteSeoChat(h);
  // While the AI works (or waits on an answer) the chat is busy with that request; this one would sit unseen behind it.
  // The run's status says so: its ID stays on the last run once that has ended.
  if (s.runStatus) return (toast(aiRunning(s.runStatus, 'try again'), 'info'), false);
  if (!s.conversation) return (toast('The AI conversation is still loading. Try again in a moment.', 'info'), false);
  const pageGone = (st: ProjectState) =>
    h.mode === 'edit' && (h.scope === 'page' || h.scope === 'selection') && !Object.hasOwn(st.pages, h.pageId);
  if (pageGone(snap.state)) return (toast('That page is no longer on the site.', 'info'), false);
  if (h.mode === 'edit' && h.scope === 'entry') {
    if (!postAt(snap.state, h)) return (toast('That entry is no longer on the site.', 'info'), false);
    // The chat is about the entry on screen, and a window with room for one panel would put it away to show the chat.
    if (panelsCompact(getState()))
      return (
        toast('There isn’t room to show the entry beside the AI panel. Zoom out or widen the window, then try again.', 'info'),
        false
      );
  }
  const opening = snap.workspaceKey;
  // Another entry open in the writer saves what it holds first, as leaving it does. Nothing moves until it has, and
  // then everything is checked again: a dialog or project opened meanwhile is the author's latest choice.
  if (!saved && h.mode === 'edit' && h.scope === 'entry' && !showsEntry(s, h) && s.post && s.post.entryId !== h.entryId) {
    seoOpening = true;
    let flushed = false;
    try {
      flushed = await flushOpenPost();
    } finally {
      seoOpening = false;
    }
    const after = getState();
    if (after.snapshot?.workspaceKey !== opening || after.modal !== s.modal || after.post?.entryId !== s.post.entryId) return false;
    if (!flushed) return (toast('The post you are writing has text that is not saved yet. See the note above its text.', 'error'), false);
    return openSeoChat(h, true);
  }
  const conversation = s.conversation;
  // Files still being added to it make it the author's message too: the request never joins them.
  if (
    draftFor(s.chatDrafts, conversation.id).trim() ||
    imagesFor(s.chatImages, conversation.id).length ||
    textFilesFor(s.chatTextFiles, conversation.id).length ||
    screenshotsFor(s.chatScreenshots, conversation.id).length ||
    attachedCopyFor(s.chatCopiedComponent, conversation.id) ||
    draftPending(conversation.id)
  ) {
    seoOpening = true;
    let shown = false;
    try {
      // The AI writes to a new conversation, shown as any conversation moved to is (#5403): a move asked for before it
      // gives way, and one asked for after it, or another project opened meanwhile, goes instead. The message being
      // written stays with its own (under Not sent yet).
      shown = await openThread(api.ai.newConversation(), opening);
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast((e as Error)?.message || 'Could not start a new AI conversation.', 'error');
      return false;
    } finally {
      seoOpening = false;
    }
    if (!shown) return false;
    // A dialog opened meanwhile is the author's latest choice: the request doesn't close it to open the chat.
    if (getState().modal !== s.modal) return false;
    // Checked again from the start: what the writer holds may have changed meanwhile, and is saved before it is left.
    return openSeoChat(h);
  }
  const now = getState();
  const st = now.snapshot!.state;
  if (h.mode === 'edit' && h.scope === 'entry') {
    // Removed while the conversation opened.
    if (!postAt(st, h)) return (toast('That entry is no longer on the site.', 'info'), false);
    if (!showsEntry(now, h))
      setState({ leftTab: 'posts', postView: 'write', post: { collectionId: h.collectionId, entryId: h.entryId }, postReveal: null });
  } else if (h.mode === 'edit' && (h.scope === 'page' || h.scope === 'selection')) {
    // Removed while the conversation opened.
    if (pageGone(st)) return (toast('That page is no longer on the site.', 'info'), false);
    if (h.scope === 'selection' && !refExists(st, h.ref)) return (toast('That element is no longer on the page.', 'info'), false);
    if (now.mode !== 'edit') setMode('edit');
    // The page itself, so the request is about the whole page (or the one element); also out of a component edited
    // everywhere or a layout, and out of the SEO view that chose it (#701), so the request stays with that page whatever
    // the view shows next.
    selectPage(h.pageId, h.scope === 'selection' ? h.ref : null);
  } else if (h.mode === 'edit' && (now.definitionMode || now.templateMode || activeWorkspace(now))) {
    // A component edited everywhere or a layout would make the request about that design, and the Posts workspace or the
    // SEO view about the post or document it shows (#700): the page goes back on screen.
    selectPage(keepPagesValid(st, now.definitionMode?.returnPageId ?? now.pageId, null).pageId ?? st.site.homePageId, null);
  }
  const after = getState();
  // An entry is the one thing its request is about: no reach to choose.
  const scope = h.mode === 'edit' && h.scope !== 'entry' ? { chatContextEnabled: { page: true, scope: h.scope } } : {};
  setState({
    modal: null,
    aiOpen: true,
    chatMode: h.mode,
    ...scope,
    chatDrafts: withDraft(after.chatDrafts, conversation.id, h.text),
    ...(after.pageId ? { chatFocus: { workspaceKey: opening, pageId: after.pageId, at: Date.now() } } : {})
  });
  saveLocal({ chatMode: h.mode });
  return true;
}

/** Whether the editor shows this entry, as the chat's target reads it: chosen in the SEO view, or in the writer. */
function showsEntry(s: State, h: { collectionId: string; entryId: string }): boolean {
  const here = activeWorkspace(s);
  if (here === 'seo') return sameSubject(s.seoSubject, { kind: 'entry', collectionId: h.collectionId, entryId: h.entryId });
  return here === 'write' && s.post?.collectionId === h.collectionId && s.post.entryId === h.entryId;
}

/**
 * Write or Improve with AI on a post's search title or description (#599, #701, #3109): the request about that field of
 * the post (a question, from a live session's guest), from `from`, the
 * previews in the post writer or in the SEO view (on the post chosen there). The writer holding this post saves what it
 * holds first, so the question quotes it as typed, whether it is in front or out of sight under the SEO view; a writer
 * holding another post is never saved. `typed` is the text typed into the previews' own fields, laid over the project
 * as it is once that save lands. Null, so nothing opens, when the author moved on at any point while it saved (another
 * post or document, the previews put away, a dialog, another project) or the post has gone. `intent`: Write or Improve,
 * as the action said when pressed.
 */
export async function postPreviewHandoff(
  subject: Extract<SeoSubject, { kind: 'entry' }>,
  field: SeoTextField,
  typed: TypedSeo,
  from: 'writer' | 'view',
  intent?: 'write' | 'improve'
): Promise<SeoHandoff | null> {
  const post = { collectionId: subject.collectionId, entryId: subject.entryId };
  const here = (s: State) =>
    from === 'view'
      ? activeWorkspace(s) === 'seo' && sameSubject(s.seoSubject, subject)
      : postWorkspace(s) === 'write' && s.post?.collectionId === post.collectionId && s.post.entryId === post.entryId;
  const start = getState();
  if (!start.snapshot || !postAt(start.snapshot.state, post) || !here(start)) return null;
  const opening = start.snapshot.workspaceKey;
  // Leaving at any moment while it saves ends the request, even when the author comes back to the post before it lands:
  // another request may have been made meanwhile.
  let left = false;
  const stop = useStore.subscribe((s) => {
    if (!s.snapshot || s.snapshot.workspaceKey !== opening || s.modal || !here(s)) left = true;
  });
  try {
    // What could not be saved is said in the writer; the question still quotes what the project holds.
    await savePostIfOpen(post).catch(() => false);
  } finally {
    stop();
  }
  const now = getState();
  if (left || !now.snapshot || now.snapshot.workspaceKey !== opening || now.modal || !here(now)) return null;
  const st = now.snapshot.state;
  return previewHandoff(st, subject, field, withTypedSeo(st, subject, typed), isRemoteShell(now), intent);
}

/**
 * The placement Edit everywhere was entered from, while it is still on the page (or shell) that editing returns to;
 * else null. A collection layout's placement is not restored: it needs its layout open first.
 */
export function placementToReturnTo(dm: NonNullable<State['definitionMode']>): ElementRef | null {
  const ref = dm.returnSelection;
  const st = getState().snapshot?.state;
  if (!ref || !st) return null;
  if (!(ref.owner.kind === 'shell' || (ref.owner.kind === 'page' && ref.owner.id === dm.returnPageId))) return null;
  return resolveRef(st, ref).node?.kind === 'instance' ? { ...ref } : null;
}

/**
 * Close Component Studio, on the page it was entered from: what is asked for next is of the website, not the component.
 * `restore`: finishing (Done), so the placement it was entered from is selected again.
 */
export function leaveStudio(restore = false) {
  const dm = getState().definitionMode;
  if (dm?.studio)
    setState({ definitionMode: null, pageId: dm.returnPageId, selection: restore ? placementToReturnTo(dm) : null, previewReturn: null });
}

/** Done in Component Studio, from Edit or its Preview: the studio closes, and the page it returns to is edited. */
export function leaveStudioToEdit() {
  setMode('edit');
  leaveStudio(true);
}

/**
 * What a Yes set aside (#2787), once the editor has put back the selection it let go (`left`) as `restored`: no new
 * choice of the author's, so each stays set aside, `left` under the name it came back by (layers once selected together
 * come back as one). One set aside for anything else keeps its name: selecting what was put back anew still narrows it.
 */
const putBack = (setAside: Record<string, string>, left: string, restored: string) =>
  Object.fromEntries(Object.entries(setAside).map(([id, target]) => [id, target === left ? restored : target]));

/**
 * The one way to switch Edit and Preview, so every entry point leaves the same selection and inspector state. Preview
 * selects nothing; back in Edit, what was selected is selected again when the visitor stayed where they were (the
 * page and the place on it the author left; Canvas lets it go when the visitor moves on). It is not scrolled to: the
 * visitor may have scrolled the page, and the page stays as they left it.
 */
export function setMode(
  mode: 'edit' | 'preview',
  /**
   * Preview with the selection kept, and the Inspector beside the page rather than put away as Preview puts it
   * (#4051): the Inspector's jump through a rise (#5056) stays with what it is about, and its button keeps the focus.
   */
  opts?: { keepSelection?: boolean; indexRoute?: string }
) {
  // In Component Studio, Preview tries the component on its own (#2206). With the Posts workspace or the SEO view in
  // front, it is not what the canvas shows, so the studio ends first.
  if (mode === 'preview' && getState().workspace) leaveStudio();
  const s = getState();
  const editing = s.definitionMode?.definitionId ?? null;
  if (mode === 'preview') {
    // Component Studio's board is an editing view: Preview tries the one option the canvas shows.
    if (s.definitionMode?.studio?.board) setStudioView({ board: undefined });
    // What is selected is what Edit returns to: also one made while previewing (in Layers, a change shown from the
    // chat), which choosing Preview again lets go of on the page, as entering it does.
    const back =
      s.selection && s.pageId && s.snapshot
        ? {
            pageId: s.pageId,
            ref: s.selection,
            revision: s.snapshot.revision,
            definitionId: editing,
            ...(s.layerSet ? { layers: s.layerSet } : {})
          }
        : s.mode === 'preview'
          ? s.previewReturn
          : null;
    endArrival();
    setState({
      mode,
      previewReturn: back,
      ...(opts?.keepSelection ? { dockOpen: s.dockOpen } : { selection: null }),
      // Switching to a listing keeps Pages beside it. Where both sides fit, keep the open Inspector or Chat too.
      ...(opts?.indexRoute
        ? {
            leftTab: 'pages' as const,
            openingIndex: { route: opts.indexRoute },
            ...(!panelsCompact(getState()) ? { dockOpen: s.dockOpen, aiOpen: s.aiOpen } : {})
          }
        : { openingIndex: null })
    });
    return;
  }
  if (s.mode === 'edit') return;
  const back = s.previewReturn;
  const st = s.snapshot?.state;
  // A selection (or a slot picked for Insert) made while previewing is the author's latest choice and stays. Otherwise the one Preview was entered
  // with, on the same page and in the same component edited everywhere (or none), while it is still there.
  // A layout's element comes back while that layout is still open and has it.
  const layoutBack =
    !!back &&
    !!s.templateMode &&
    back.ref.owner.kind === templateOwner(s.templateMode).kind &&
    s.templateMode.collectionId === back.ref.owner.id;
  const ref =
    !s.selection && !s.slotTarget && back && st && back.pageId === s.pageId && back.definitionId === editing
      ? layoutBack
        ? resolveRef(st, back.ref).node && (back.ref.slot === undefined || refExists(st, back.ref))
          ? back.ref
          : null
        : selectionBack(st, back.pageId, back.ref, back.revision === s.snapshot?.revision)
      : null;
  unscrolled = ref;
  setState({
    mode,
    previewReturn: null,
    ...(ref && back
      ? { selection: ref, chatSetAside: putBack(s.chatSetAside, canvasTarget(back.ref, back.layers ?? null), canvasTarget(ref, null)) }
      : {})
  });
  // The page Edit returns on (one a visitor's link opened, say) is the page being worked on, and reopens.
  if (s.pageId) saveLocal({ pageId: s.pageId });
}

/**
 * Open one of the project's components in Component Studio (see lib/studio): edited everywhere, shown on its own
 * rather than through a placement, so one placed nowhere, or used only inside other designs, can be designed too.
 * Finishing goes back to the page open now (or the one Edit everywhere was entered from). The component as a whole
 * is selected; a node of its own already selected while editing it on a page stays selected, without the item of that
 * placement's list it was picked in. False when there is no such component of the project's own. `keepList`: opened
 * from a list that stays beside it (the Components tab, #3470), which a window too narrow for both keeps over the
 * Inspector, and which shows it on the site's own surface. `fromPage`: opened from the placement being edited
 * everywhere on the page the canvas shows (#4533), whose surroundings the canvas asks the page for before the studio's
 * first preview. Opened again while it is open (a link to it), the studio keeps what it shows.
 */
export function openComponentStudio(definitionId: string, opts: { keepList?: boolean; fromPage?: boolean } = {}): boolean {
  if (designHeld('A component’s design is part of the site’s design.')) return false;
  const s = getState();
  const st = s.snapshot?.state;
  const def = st && Object.hasOwn(st.components, definitionId) ? st.components[definitionId] : undefined;
  if (!st || !def || def.owner !== 'project') return false;
  if (s.mode !== 'edit') setMode('edit');
  const now = getState();
  const same = now.definitionMode?.definitionId === definitionId;
  const returnPageId = keepPagesValid(st, now.definitionMode?.returnPageId ?? now.pageId, null).pageId;
  const kept = same && now.selection && inDefinition(now.selection, definitionId) ? { ...now.selection } : null;
  if (kept) delete kept.itemPath;
  const root = def.kind === 'managed' ? def.tree?.rootIds[0] : undefined;
  const open = same ? now.definitionMode?.studio : undefined;
  let studio: StudioView = open || NEW_STUDIO;
  if (opts.fromPage && !open) studio = { ...NEW_STUDIO, surround: { capturing: true } };
  else if (opts.keepList && open && (open.surround || open.surface)) {
    studio = { ...open };
    delete studio.surround;
    delete studio.surface;
  }
  setState({
    modal: null,
    // A theme component shown from the Components tab would cover the studio (#3470), and the card a studio was
    // entered from is that studio's alone: the tab records it again when it is the way in.
    componentPreview: null,
    componentsStudio: null,
    // Design Variations over the studio, or the page, makes way for it, the same component's studio included (#5404).
    designVariations: null,
    pageId: returnPageId,
    definitionMode: {
      definitionId,
      returnPageId,
      ...(same && now.definitionMode?.returnSelection ? { returnSelection: now.definitionMode.returnSelection } : {}),
      studio
    },
    selection: kept ?? (root ? { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: root } : null),
    rightTab: 'inspect',
    ...(opts.keepList && panelsCompact(getState()) ? {} : { dockOpen: true }),
    // The post writer or the SEO view covers the canvas the studio shows on: the component's layers show instead.
    ...(now.workspace ? { leftTab: 'layers' as const } : {})
  });
  return true;
}

/** Change what Component Studio shows (a variant option, the sample content): the author's view only, never saved. */
export function setStudioView(patch: Partial<StudioView>) {
  const dm = getState().definitionMode;
  if (!dm?.studio) return;
  // The board closing, however it closes, remembers its axis: Compare opens on it again (#5924).
  const closing = 'board' in patch && patch.board === undefined && dm.studio.board && !('boardWas' in patch);
  setState({ definitionMode: { ...dm, studio: { ...dm.studio, ...patch, ...(closing ? { boardWas: dm.studio.board } : {}) } } });
}

/**
 * The page's answer to the studio that asked it for a placement's surroundings (#4533): kept while that studio is
 * still the one asking, and the first preview is prepared (in them, or with none on the site's own surface). An answer
 * for a studio closed or opened again since goes nowhere.
 */
export function settleStudioSurround(asked: StudioCapture, got: StudioSurround | null) {
  if (getState().definitionMode?.studio?.surround === asked) setStudioView({ surround: got ?? undefined });
}

/**
 * Show one option of a variant axis in Component Studio's preview, from its band or the Inspector's overview. Showing
 * another option of the axis whose look is being styled lets the Style section go back to the base design, so a style
 * is never set on a look that is not on screen.
 */
export function showStudioVariant(definitionId: string, axis: string, option: string) {
  const s = getState();
  const dm = s.definitionMode;
  if (!dm?.studio || dm.definitionId !== definitionId) return;
  const look = s.variantStyle;
  if (look?.definitionId === definitionId && look.axis === axis && look.variant !== option) leaveStyledLook();
  setStudioView({ variants: { ...dm.studio.variants, [axis]: option } });
}

/**
 * The preview leaves the option Style styles (#6873): Style goes back to the base design, and the Inspector says why,
 * offering that option again (variantStyleLeft).
 */
export function leaveStyledLook() {
  const look = getState().variantStyle;
  if (look) setState({ variantStyle: null, variantStyleLeft: look });
}

/**
 * Edit with AI for a component as a whole (#3471: its card in Components, the studio's band and its Overview): the
 * component opens in Component Studio unless it is already there, the chat opens in Edit with nothing inside the
 * component selected (so the request is about all of it, see chatTarget's composerScope) and never site-wide, and its
 * message box takes focus once it shows (Chat's `chatFocus`), keeping whatever is already written there. True once the
 * chat is asked for.
 */
export function askAiAboutComponent(definitionId: string): boolean {
  const s = getState();
  if (!aiChatOffered(s) && !aiChatUnavailable(s)) return false;
  const unavailable = aiChatUnavailable(s);
  if (unavailable) return (toast(unavailable, 'info'), false);
  // A read-only project takes no edit: the request would only be refused once written.
  if (s.snapshot?.readOnly) return (toast('This project is read-only, so the AI can’t change its components.', 'info'), false);
  // Already in the studio, unless the post writer covers it: the chat would then be about the post, not the component.
  const there = s.definitionMode?.definitionId === definitionId && !!s.definitionMode.studio && !activeWorkspace(s);
  // A card pressed in the sidebar may close with it as the studio's panels open in a compact window, which would hand
  // focus to the sidebar's rail button after the message box took it: focus is let go of there first, and given back
  // if the studio doesn't open. Anywhere else it stays, so closing the chat can return to it.
  const at = typeof document !== 'undefined' ? document.activeElement : null;
  const from = at instanceof HTMLElement && at.closest('.side-panel') ? at : null;
  from?.blur();
  if (!there && !openComponentStudio(definitionId)) return (from?.focus(), false);
  const now = getState();
  if (!now.snapshot || now.definitionMode?.definitionId !== definitionId) return false;
  // Asked from the studio's Preview, what Edit would select again is let go too: back in Edit, the request stays about
  // the whole component rather than the part selected before Preview. The focus request names the page the studio
  // returns to, which is the page the chat reads while the studio shows.
  setState({
    aiOpen: true,
    selection: null,
    layerSet: null,
    chatMode: 'edit',
    chatTargetSite: null,
    chatContextEnabled: { page: true, scope: 'selection' },
    ...(now.mode === 'preview' ? { previewReturn: null } : {}),
    ...(now.pageId ? { chatFocus: { workspaceKey: now.snapshot.workspaceKey, pageId: now.pageId, at: Date.now() } } : {})
  });
  saveLocal({ chatMode: 'edit' });
  return true;
}

/** A selection made without being scrolled to (see setMode and selectOnPage). */
let unscrolled: ElementRef | null = null;

/** Whether `ref` is a selection made unscrolled. Keep it through frame readiness and mode effects for that selection. */
export function takeUnscrolled(ref: ElementRef | null): boolean {
  const quiet = !!ref && !!unscrolled && refKey(ref) === refKey(unscrolled);
  if (ref && !quiet) unscrolled = null;
  return quiet;
}

/**
 * Select what the author picked on the page itself, which is not scrolled to (issue #1109): they are looking at it,
 * and a scroll would move it from under the pointer between the two clicks of a double-click, then leave a heading
 * under the site's sticky header.
 */
export function selectOnPage(ref: ElementRef | null, also: Parameters<typeof setState>[0] = {}) {
  const now = getState().selection;
  // Only a change of selection is asked about: the same one again scrolls nothing.
  if (ref && (!now || refKey(ref) !== refKey(now))) unscrolled = ref;
  setState({ ...also, selection: ref });
}

/** Show one library image in Assets, closing the dialog that asked for it (Project health, an export). */
export function openAsset(assetId: string) {
  setState({ modal: null });
  showAsset(getState().snapshot?.workspaceKey ?? '', assetId);
}

/**
 * Show a page's headings in the Layers panel, leaving component editing and closing the dialog that asked for them
 * (Project health), with focus on the outline. A collection's entry or index layout (`{ kind, id }`) is opened for its
 * own headings; with nothing named, a layout being edited shows its own. False when the layout could not be opened.
 */
export function openOutline(of?: string | { kind: 'template' | 'archive'; id: string } | null): boolean {
  const s = getState();
  if (of && typeof of === 'object') {
    const open = s.templateMode?.collectionId === of.id && !!s.templateMode.archive === (of.kind === 'archive');
    if (!open) {
      if (of.kind === 'archive') showArchiveLayout(of.id);
      else openLayout(of.id);
      const now = getState().templateMode;
      if (now?.collectionId !== of.id || !!now.archive !== (of.kind === 'archive')) return false;
    }
  } else if (of || !s.templateMode || s.mode !== 'edit') {
    const target = of ?? s.definitionMode?.returnPageId ?? s.pageId;
    if (!target) return false;
    if (pageOutOfSight(s, target)) selectPage(target);
  }
  setState({ modal: null, leftTab: 'layers', layersView: 'outline' });
  // The row that takes Tab (the selection's, else the first heading's), or the outline itself when the page has none.
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      (
        document.querySelector<HTMLElement>('.outline-view .outline-row[tabindex="0"]') ??
        document.querySelector<HTMLElement>('.outline-view')
      )?.focus()
    )
  );
  return true;
}

/** Open Site styles. Site styles are site-wide, so this leaves component editing first: the plum band
 *  must never sit over site-wide controls. A change to them is watched on the page, so a workspace over the canvas
 *  (the SEO view, the post writer) gives way too (#1108), and so does Assets widened over it (#5228). */
export function openSiteStyles() {
  if (designHeld('Site styles are the site’s design.')) return;
  // A Preview still waiting on the writer's save never began. It goes first, so the page is never seen as previewed.
  const asked = getState();
  if (activeWorkspace(asked) === 'write' && asked.mode === 'preview') setMode('edit');
  const s = getState();
  const dm = s.definitionMode;
  const uncover = canvasCovered(activeWorkspace(s)) ? { leftTab: panelShowingCanvas(s) } : {};
  setState({
    ...(dm ? { definitionMode: null, pageId: dm.returnPageId, selection: null } : {}),
    ...uncover,
    ...(assetsExpandedShown(s) ? { assetsExpanded: null } : {}),
    rightTab: 'styles',
    dockOpen: true
  });
}

/** The sidebar panel that leaves a covering workspace: the one the SEO view or Site settings replaced, else Pages. */
function panelShowingCanvas(s: State): State['leftTab'] {
  if (s.workspace !== 'seo' && s.workspace !== 'site') return 'pages';
  // Site settings opened from the SEO view goes back past it, to where the SEO view would have gone.
  const after = panelAfter(s.workspace);
  const back = (s.workspace === 'site' && after === 'seo' ? panelAfter('seo') : after) as State['leftTab'];
  return canvasCovered(activeWorkspace({ ...s, workspace: workspaceFor(back) })) ? 'pages' : back;
}

/**
 * What `/compare` says with nothing to compare (#5432): there are none yet, and, where the project can be changed, the
 * two ways to make some (Try variations beside Send is offered in Edit mode only).
 */
function noVariations(s: State): string {
  const none = 'This conversation has no variations to compare yet.';
  if (s.snapshot?.readOnly) return none;
  return `${none} To make some, ask the AI for design directions, or use Try variations beside Send${s.chatMode === 'ask' ? ' in Edit mode' : ''}.`;
}

/**
 * Open Design Variations (#5175) on the open conversation's family of branches, over the centre between the sidebars,
 * with the chat open beside it: from `/compare` and the chat's Design Variations button. A workspace over the canvas
 * (the SEO view, Site settings, the post writer) or Assets widened gives way to it. Says why when the family has no
 * branches to compare, and how to make some (#5432). `select`: the branches to show, Compare all directions' (#5179),
 * in place of the stage's own first choice; `asked`: the editor as it was when it was asked for, when that was before
 * now. Resolves with whether it opened.
 */
export async function openDesignVariations(opts: { select?: string[]; asked?: State; current?: () => boolean } = {}): Promise<boolean> {
  // Asked for as the editor was then (a click whose branches were made first): a view opened since is never covered.
  const asked = opts.asked ?? getState();
  const c = asked.conversation;
  const opening = asked.snapshot?.workspaceKey;
  if (!c || !opening) return false;
  const listed = await api.ai.conversations().catch(() => null);
  const s = getState();
  // The author moved on meanwhile: to another conversation or project, or to a view the stage would take away or
  // that would take the stage away (#5404). `current`, when given, says whether the move it was asked for is still the
  // latest (#5433): one asked for since, still on its way, takes the chat elsewhere.
  if (
    (opts.current && !opts.current()) ||
    s.snapshot?.workspaceKey !== opening ||
    s.conversation?.id !== c.id ||
    activeWorkspace(s) !== activeWorkspace(asked) ||
    !sameCanvasView(s, asked) ||
    s.viewAs !== asked.viewAs ||
    assetsExpandedShown(s) !== assetsExpandedShown(asked) ||
    s.componentPreview !== asked.componentPreview ||
    s.seoSubject !== asked.seoSubject
  )
    return false;
  if (!listed) {
    toast('Could not read this project’s conversations, so their branches can’t be compared.', 'error');
    return false;
  }
  if (!hasBranches(familyMembers(c, listed.list))) {
    toast(noVariations(s), 'info');
    return false;
  }
  const uncover = canvasCovered(activeWorkspace(s)) ? { leftTab: panelShowingCanvas(s) } : {};
  // A theme component shown over the canvas makes way for it, as it would for the canvas.
  setState({
    ...uncover,
    assetsExpanded: null,
    componentPreview: null,
    aiOpen: true,
    designVariations: { opening, family: familyOf(c), ...(opts.select?.length ? { select: [...opts.select] } : {}) }
  });
  return true;
}

/**
 * The chips just put in the open conversation's message box, shown (#5178): the box takes focus once the chat shows it,
 * also before an AI provider is connected (Write with AI's request), and a question waiting for an answer is told the
 * names wait in the message after it, never put in the answer.
 */
function chipsShown() {
  const s = getState();
  // The request of the conversation shown, not the one holding the app: a question waits in this thread's answer box.
  if (shownRun(s)?.status === 'awaiting-input')
    return toast('The names are in the message box for your next message, once the question here is answered.', 'info');
  const opening = s.snapshot?.workspaceKey;
  if (opening && s.pageId) setState({ chatFocus: { workspaceKey: opening, pageId: s.pageId, at: Date.now() } });
  else requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer-field textarea')?.focus());
}

/** A conversation that went before it could be opened: main says it is unknown or deleted, or its file is gone. */
const goneConversation = (e: unknown) => /Unknown conversation|deleted|ENOENT/i.test(errorText(e));

const TOO_MANY_MENTIONS = `A message names at most ${MAX_MENTIONS} items. Remove some from the message box first.`;

/**
 * Hand fork `child` off to the conversation it was forked from (#5178): that conversation opens in the chat with
 * `@Child` in its message box, after anything the author had written there. A parent deleted since (or while this
 * opens it) gives way to a new conversation. True once it shows; a move to another conversation meanwhile shows
 * nothing and writes nothing.
 */
export async function handOffToParent(
  child: { id: string; title: string; lineage?: (Pick<ConversationLineage, 'parentId'> & { parentDeleted?: true }) | null },
  opening: string,
  list: readonly { id: string }[] | null
): Promise<boolean> {
  const target = handoffTarget(child, list);
  if (!target) return false;
  const chip = conversationChip(child);
  // A new conversation is asked for only while this is still the latest move: one picked meanwhile stays open in main.
  const pick = (current: () => boolean) =>
    target.kind === 'parent'
      ? openConversationAfterEdits(target.id, current).catch((e: unknown) => {
          if (!(e instanceof EditsNotSaved) && goneConversation(e) && current()) return api.ai.newConversation();
          throw e;
        })
      : api.ai.newConversation();
  let refused = false;
  try {
    const shown = await openThread(pick, opening, (c) => {
      const drafts = getState().chatDrafts;
      const next = withChips(draftFor(drafts, c.id), [chip]);
      refused = next === null;
      return { aiOpen: true, ...(next !== null ? { chatDrafts: withDraft(drafts, c.id, next) } : {}) };
    });
    if (!shown) return false;
    if (refused) toast(TOO_MANY_MENTIONS, 'info');
    else {
      chipsShown();
      toast('Branch mentioned in the draft. Describe what you’d like to bring over.', 'info');
    }
    return true;
  } catch (e) {
    if (getState().snapshot?.workspaceKey === opening)
      toast(errorText(e) || 'Could not open the conversation to hand this off to.', 'error');
    return false;
  }
}

/**
 * Combine variations (#5178): the branches chosen on the Design Variations stage named in the open conversation's
 * message box, each once, after what the author had written, with the chat brought forward. The open conversation
 * itself is never named: it cannot reference itself (#5401). True once written.
 */
export function combineVariations(branches: readonly { id: string; title: string }[]): boolean {
  const s = getState();
  const open = s.conversation;
  const others = branches.filter((b) => b.id !== open?.id);
  if (!open || !others.length) return false;
  const next = withChips(draftFor(s.chatDrafts, open.id), others.map(conversationChip));
  if (next === null) return (toast(TOO_MANY_MENTIONS, 'info'), false);
  setState({ chatDrafts: withDraft(s.chatDrafts, open.id, next), aiOpen: true });
  chipsShown();
  return true;
}

/** The branches the stage shows, kept for its next opening in this project and family (#5434). */
export function keepDesignVariationsSelection(opening: string, family: string, ids: string[]) {
  const was = getState().designVariationsKept;
  const families = was && was.opening === opening ? was.families : {};
  const had = families[family];
  if (had && had.length === ids.length && had.every((id, i) => id === ids[i])) return;
  setState({ designVariationsKept: { opening, families: { ...families, [family]: [...ids] } } });
}

/** Leave Design Variations, back to the single canvas (#5175). */
export function closeDesignVariations() {
  if (getState().designVariations) setState({ designVariations: null });
}

/** The index itself opens in the editor. A particular term is managed in the collection. */
function seoIndexPage(s: State, subject: SeoViewSubject): boolean {
  if (subject.kind !== 'archive' || subject.term || !collectionDesignOffered(s)) return false;
  const st = s.snapshot?.state;
  return !!st && Object.hasOwn(st.collections, subject.collectionId) && hasArchivePages(st.collections[subject.collectionId].settings);
}

/**
 * What the SEO view's open button says for the document shown, or null where there is none: a project open read-only,
 * or a live session's guest. Pages, entries and editable indexes open in the editor. An index in Content mode
 * and a term's archive (whose layout is the index's, shown at another address), open their collection.
 */
export function seoOpenLabel(s: State, subject: SeoViewSubject): 'Open in editor' | 'Open collection' | null {
  if (!s.snapshot || s.snapshot.readOnly || isRemoteShell(s)) return null;
  return subject.kind !== 'archive' || seoIndexPage(s, subject) ? 'Open in editor' : 'Open collection';
}

/**
 * Open what the SEO view shows where it is edited, or (`from` 'overview') a row of its site-wide lists. What is being
 * typed in the view (`root`) is saved first: text that can't be saved keeps the view as it is, with the field saying
 * why, and anything the author goes to while the save runs takes its place. A collection's list or default index is
 * only opened, never given a layout.
 */
export async function openFromSeoView(
  subject: SeoViewSubject,
  root: HTMLElement | null,
  from: 'document' | 'overview' = 'document'
): Promise<void> {
  const start = getState();
  const workspaceKey = start.snapshot?.workspaceKey;
  // From the document shown, or from a row of the site-wide lists (the sitemap's, #4550) while no document is.
  const here = (s: State) =>
    s.snapshot?.workspaceKey === workspaceKey &&
    activeWorkspace(s) === 'seo' &&
    (from === 'document' ? sameSubject(s.seoSubject, subject) : s.seoSubject === null);
  if (!here(start)) return;
  // Away and back again is a change of mind too, and so is typing on in the view while the save runs.
  let moved = false;
  const off = useStore.subscribe((s) => {
    if (!here(s)) moved = true;
  });
  const typed = () => (moved = true);
  const still = () => !moved && here(getState()) && !getState().modal && !document.querySelector('[role="dialog"][aria-modal="true"]');
  const refused = () => {
    const kept = root && refusedWithin(root);
    // Text too long to save is held by its field alone, never sent.
    const long = kept ? null : root?.querySelector<HTMLElement>('[data-too-long]');
    if (!kept && !long) return false;
    toast(
      `${kept ? `${kept.message} Correct it` : 'Something you typed is too long to save. Shorten it'} or press Escape in it, then open this again.`,
      'error'
    );
    (kept ? kept.field : long!).focus();
    return true;
  };
  let cancelled = false;
  try {
    leaveField(root);
    root?.addEventListener('input', typed);
    const landed = (await appliesLanded()) as PromiseSettledResult<ApplyOutcome>[];
    // A field hears its refusal after the change does.
    await new Promise((r) => setTimeout(r));
    // A save the project refused has said why: the view stays on it.
    if (!still() || refused() || landed.some((r) => r.status === 'rejected' || !r.value.ok)) return;
    if (subject.kind === 'entry' && getState().post?.entryId !== subject.entryId) {
      // The post the writer holds is saved whole before another takes its place, as the command menu does.
      const saved = (await saveOpenPost()) && (await flushOpenPost());
      if (!still()) return;
      if (!saved)
        return toast('The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.', 'error');
    }
    const now = getState();
    if (!now.snapshot || !seoDocument(now.snapshot.state, subject)) return;
    if (subject.kind === 'page') {
      setMode('edit');
      selectPage(subject.pageId);
    } else if (subject.kind === 'entry') {
      setState({
        leftTab: 'posts',
        post: { collectionId: subject.collectionId, entryId: subject.entryId },
        postView: 'write',
        postReveal: null,
        mode: 'edit'
      });
    } else if (seoIndexPage(now, subject)) {
      editIndexPage(subject.collectionId);
    } else {
      // It may save the writer's entry first: asked to go elsewhere meanwhile, it doesn't.
      await openCollectionList(subject.collectionId, () => !(cancelled = !still()));
    }
  } finally {
    off();
    root?.removeEventListener('input', typed);
  }
  // The button went with the view: focus goes to the rail, on the panel now showing.
  if (cancelled) return;
  requestAnimationFrame(() => {
    const s = getState();
    const tab = s.leftTab;
    if (s.snapshot?.workspaceKey === workspaceKey && tab && s.workspace !== 'seo')
      document.querySelector<HTMLElement>(`.rail [data-rail="${CSS.escape(tab)}"]`)?.focus();
  });
}

/**
 * Close the SEO view or Site settings, by its Close button and by Escape alike: leave it for where it was opened from
 * (closeDestination), and leave focus where the author can carry on. A destination that puts focus somewhere itself
 * (the SEO overview's last row) keeps it; otherwise focus lands on the closed workspace's rail button, where it opens
 * from, never on nothing.
 */
export function closeWorkspace(w: 'seo' | 'site') {
  const from = typeof document === 'undefined' ? null : document.activeElement;
  if (w === 'seo') leaveSeoView();
  else leaveSiteSettings();
  if (typeof document === 'undefined') return;
  requestAnimationFrame(() => {
    const now = document.activeElement;
    if (now instanceof HTMLElement && now !== document.body && now !== from && now.isConnected && !now.closest('[hidden]')) return;
    document.querySelector<HTMLElement>(`.rail [data-rail="${w}"]`)?.focus();
  });
}

/**
 * Open the SEO view (#700), in the canvas's place with its list in the sidebar, on `subject` when one is given (another
 * panel's link straight to a document), else on the document it last chose. Closes the dialog that asked. False, with
 * the editor left as it is, while no project is open or when the project no longer has that page or post.
 */
export function openSeoView(subject?: SeoSubject | null): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  // A viewer's sidebar has no SEO view (remote-session's remoteLeftTabs); a collaborator's and a copy editor's has (#2187).
  if (!seoViewOffered(s)) return false;
  if (subject && !seoDocument(s.snapshot.state, subject)) return (toast('That page or post is no longer in the project.', 'info'), false);
  setState({ modal: null, leftTab: 'seo', ...(subject ? { seoSubject: subject } : {}) });
  return true;
}

/**
 * openSeoChat in the remote shell (#1854): the request goes into a collaborator's own request to the host's AI, in its
 * AI view, about the page an edit of one page names (opened first, as a local one is), or starting from the page shown.
 * Nothing is sent. Refused, saying why, for a guest with no AI view or none the host allows, while its own request runs
 * or none is left, and over a request already being written or on its way, which is never replaced.
 */
function openRemoteSeoChat(h: SeoHandoff): boolean {
  const s = getState();
  const remote = admittedRemote(s);
  if (!remote || !aiHandoffOffered(s)) return (toast('The host hasn’t allowed you to use AI in this session.', 'info'), false);
  const waits = guestAiWaits(s);
  if (waits) return (toast(waits, 'info'), false);
  const draft = s.remoteAiDraft?.joinId === remote.joinId ? s.remoteAiDraft : null;
  if (draft?.sending || draft?.text.trim())
    return (toast('Send or clear the request you are writing to the host’s AI first.', 'info'), false);
  if (!guestCanSend(h)) return (toast('Only the host can ask the AI for that change.', 'info'), false);
  const st = s.snapshot!.state;
  if (h.mode === 'edit' && h.scope === 'page') {
    if (!Object.hasOwn(st.pages, h.pageId)) return (toast('That page is no longer on the site.', 'info'), false);
    if (s.mode !== 'edit') setMode('edit');
    selectPage(h.pageId, null);
  }
  const now = getState();
  const pageId = now.pageId && Object.hasOwn(st.pages, now.pageId) ? now.pageId : null;
  // Pinned to the page it is about, as RemoteChat pins a request once written: never about an element selected later,
  // nor taken for another page the guest moves to. A question is never about the whole site.
  const scope = h.mode === 'edit' && h.scope === 'site' ? 'site' : 'page';
  const pinned: RemoteAiPin = {
    scope,
    pageId,
    selection: null,
    label: null,
    pageTitle: pageId ? st.pages[pageId].title : null,
    where: null,
    shell: false
  };
  setState({ modal: null, aiOpen: true, remoteAiDraft: { joinId: remote.joinId, text: h.text, mode: h.mode, pinned } });
  // An empty request is the author's to write: the message box takes focus, as it does for the host.
  if (!h.text) setTimeout(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus(), 50);
  return true;
}

/**
 * The Search & sharing settings beside a document (the Inspector's for a page, the post writer's for a post), as Open
 * in SEO view sees them: `leave` leaves the field being typed in, so its own control saves what it holds or keeps it as
 * refused; `refused` is a field still holding text it could not save, with its name.
 */
export type SeoSettingsPlace = { leave: () => void; refused: () => { name: string; focus: () => void } | null };

/**
 * Open in SEO view from a document's own Search & sharing settings (#708). What is being typed is saved first. Text a
 * page's field could not save (too long, an address that is not one) goes with the field, and the view's field shows it
 * again (#702). A post's stays in the control it was typed in, under the view (#703): the view does not open over it,
 * and the field says why, until it is corrected or Escape lets it go.
 */
export function openSeoViewFrom(subject: SeoSubject, place: SeoSettingsPlace): boolean {
  if (!seoViewOffered(getState())) return false;
  place.leave();
  const held = subject.kind === 'entry' ? place.refused() : null;
  if (held) {
    held.focus();
    toast(
      `What is typed in ${held.name} is not saved yet. Correct it, or press Escape to put the saved text back, then open the SEO view.`,
      'error'
    );
    return false;
  }
  return openSeoView(subject);
}

/**
 * Open a post in the writer: the Posts panel shows, with the post chosen. `picture` (counted from 1) asks the writer
 * to bring that picture of its text into view, as Show in Assets does, and `text` to select those words of it, as a
 * Find and Replace match does. False when the post open now has text that could not be saved, which keeps it open.
 */
export async function openPost(
  collectionId: string,
  entryId: string,
  picture?: number,
  text?: PostTextAt,
  /** Picture `picture` opens at its description. */
  alt?: boolean
): Promise<boolean> {
  const s = getState();
  // Never over text the open post could not save: it stays, with its note above the text.
  if (s.post?.entryId !== entryId && !(await flushOpenPost())) {
    toast('The post you are writing has text that is not saved yet. See the note above its text.', 'error');
    return false;
  }
  setState({
    modal: null,
    leftTab: 'posts',
    post: { collectionId, entryId },
    postView: 'write',
    postReveal:
      picture || text
        ? {
            entryId,
            ...(picture ? { picture, ...(alt ? { alt: true } : {}) } : {}),
            ...(text ? { text } : {}),
            seq: (getState().postReveal?.seq ?? 0) + 1
          }
        : null
  });
  return true;
}

/**
 * Bring a placed section into view on its page, selected, as the command menu's "On the site" results do: the page
 * opens first when it is out of sight, and the section is scrolled to even when it is selected already (#902).
 */
export function revealSection(pageId: string, ref: ElementRef) {
  if (pageOutOfSight(getState(), pageId)) selectPage(pageId);
  setState({ mode: 'edit', selection: ref, rightTab: 'inspect', dockOpen: true, showSelection: getState().showSelection + 1 });
}

/**
 * Open what the author asked Chat to open (#1406), as the editor's own control for it does. `still` says whether the
 * request is still the one to follow; an entry checks it again once the entry open now has saved what it holds. A
 * dialog the author has open (a draft in it, a choice half made) is never closed or replaced: Chat says what it could
 * not open instead.
 */
export function openFromChat(opening: EditorOpening, still: () => boolean) {
  // What this computer cannot open now is said before anything moves (#1937): the code workspace and a code component
  // need Developer mode, and the code workspace and Client review pages are the host's, never a guest's.
  const unavailable = chatUnavailable(opening);
  if (unavailable) return toast(unavailable, 'info');
  if (dialogInTheWay()) return toast(`Close the open dialog to see ${chatOpeningName(opening)}.`, 'info');
  // A dialog Chat opened that holds nothing typed gives way to what Chat opens next, which it would otherwise cover.
  if (getState().modal) setState({ modal: null });
  if (opening.kind === 'entry') return void openEntryFromChat(opening, still);
  if (opening.kind === 'section') return revealSection(opening.pageId, opening.ref);
  if (opening.kind === 'outline') return void openOutline(opening.pageId);
  if (opening.kind === 'find') return chatDialog({ kind: 'find', ...(opening.query ? { query: opening.query } : {}) });
  if (opening.kind === 'component')
    return void (openComponentStudio(opening.definitionId) || toast('That component can no longer be opened in Component Studio.', 'info'));
  if (opening.kind === 'layout') return void openLayoutFromChat(opening, still);
  if (opening.kind === 'pageSettings')
    return void opensLater(still, (m) =>
      m.openEditorDestination({ kind: 'pageSeo', pageId: opening.pageId, field: opening.section === 'seo' ? 'title' : 'pageTitle' })
    );
  if (opening.kind === 'sourceSettings') {
    const workspaceKey = getState().snapshot?.workspaceKey;
    if (!workspaceKey) return;
    // Chat's connection is a new one too: a service Import was waiting to connect is let go of (#6235).
    connectionOpened(opening.collectionId);
    return void chatDialog({
      kind: 'source-settings',
      collectionId: opening.collectionId,
      opening: workspaceKey,
      ...(opening.draft ? { draft: opening.draft } : {})
    });
  }
  if (opening.kind === 'import') return void importFromChat(opening, still);
  switch (opening.view) {
    case 'site_styles':
      return openSiteStyles();
    case 'site_settings':
      return void openSiteSettings();
    case 'seo':
      return void openSeoView();
    case 'content':
      return setState({ leftTab: 'posts' });
    case 'pages':
      return setState({ leftTab: 'pages' });
    case 'layers':
      return setState({ leftTab: 'layers' });
    case 'insert':
      return setState({ leftTab: 'insert' });
    case 'assets':
      return setState({ leftTab: 'assets' });
    case 'settings':
      return chatDialog({ kind: 'settings' });
    case 'project_health':
      return chatDialog({ kind: 'health' });
    case 'history':
      return chatDialog({ kind: 'history' });
    case 'versions':
      return chatDialog({ kind: 'history', tab: 'versions' });
    case 'project_brief':
      return void openProjectSettings('description');
    case 'export':
      return chatDialog({ kind: 'export' });
    case 'client_review': {
      const opening = getState().snapshot?.workspaceKey;
      return opening ? chatDialog({ kind: 'client-review', opening }) : undefined;
    }
    case 'share':
      return setState({ shareOpen: true });
    case 'redirects':
      // Site settings' Redirects section, opened through open-destination, which this module never loads up front.
      return void opensLater(still, (m) => m.openRedirects());
    case 'api_endpoints':
      // Site settings' API endpoints, at their environment variables (#3062), through open-destination as Redirects is.
      return void opensLater(still, (m) => m.openApiEndpoints());
    case 'code_workspace':
      return chatDialog({ kind: 'code-workspace' });
  }
}
setEditorOpener(openFromChat);

/**
 * What Chat opens through open-destination (Site settings' sections, a page's Inspector), loaded once asked for so this
 * module never loads the Inspector's components. The request, and the dialogs, are asked about again once it has.
 */
async function opensLater(still: () => boolean, open: (m: typeof import('./open-destination')) => void) {
  const m = await import('./open-destination');
  if (still() && !dialogInTheWay()) open(m);
}

/** Why what Chat asks to open cannot open on this computer now, or null when it can (see openFromChat). */
function chatUnavailable(o: EditorOpening): string | null {
  const s = getState();
  const guest = s.remote.phase !== 'idle';
  const developer = !!s.settings?.developerMode;
  if (o.kind === 'view' && (o.view === 'code_workspace' || o.view === 'client_review') && guest)
    return `${o.view === 'code_workspace' ? 'The code workspace' : 'Client review pages'} belong to the project's own computer, not a live session.`;
  if (o.kind === 'view' && o.view === 'code_workspace' && !developer)
    return 'The code workspace opens with Developer mode on, in App settings > General.';
  // The site's own server code and the values it reads are the host's, and show with Developer mode on (#3062).
  if (o.kind === 'view' && o.view === 'api_endpoints' && guest)
    return "API endpoints belong to the project's own computer, not a live session.";
  if (o.kind === 'view' && o.view === 'api_endpoints' && !developer)
    return 'API endpoints show with Developer mode on, in App settings > General.';
  if (o.kind === 'component' && s.snapshot?.state.components[o.definitionId]?.kind === 'code' && !developer)
    return 'A code component opens in Component Studio with Developer mode on, in App settings > General.';
  // The secrets a source signs in with, and the files posts are imported from, are the project's own computer's (#1964).
  if ((o.kind === 'sourceSettings' || o.kind === 'import') && guest)
    return `${o.kind === 'sourceSettings' ? 'External sources' : 'Imports'} belong to the project's own computer, not a live session.`;
  return null;
}

/**
 * What a dialog handing over to Import asks of it (Studio Help, #5812): Import takes `replacing`'s place in one update,
 * focus going back to `opener` once it closes, only while `still` holds after each wait. Nothing is said in a notice:
 * the dialog says what `importIntoSite` answers.
 */
export interface ImportHandoff {
  opener: HTMLElement | null;
  replacing: Modal;
  still: () => boolean;
}

/**
 * Why Import did not open for a hand-off: another import is starting or being read (`busy`), the project can't be
 * changed (`readOnly`), the entry being written could not be saved (`unsaved`), or what asked has gone or another
 * dialog came first (`gone`).
 */
export type ImportOpened = 'opened' | 'busy' | 'readOnly' | 'unsaved' | 'gone';

/**
 * Import into the open project from the File menu's Import…, the command menu, the app menu or Content's empty state
 * (#3776, #3697), which opens the one Import dialog (#3695) for the whole site (#5458): every format it reads and a
 * published page's address, a site's pages going into its pages and posts into the blog, with every platform's ways in
 * beside them, `platform`'s open (one searched for in the command menu). The entry open in the writer is saved first,
 * then the author drops or chooses the export or folder, which Import tells apart by what it holds, and reviews what it
 * would import before anything is. A project that can't be changed says so.
 */
let siteImporting = false;
/** Why Import can't open while an import's file is still being read for its review (#3691). */
export const IMPORT_READ_BUSY = 'Another import is still being read. Wait for it, or cancel it from the status bar.';
/** Whether an import's read is under way in the open project: one at a time. */
export const importReadBusy = (): boolean => {
  const s = getState();
  return !!s.postRead && s.postRead.opening === s.snapshot?.workspaceKey;
};
export async function importIntoSite(platform?: ImportPlatformId, handoff?: ImportHandoff): Promise<ImportOpened> {
  const snap = getState().snapshot;
  // One at a time, while the entry being written is saved.
  if (!snap) return 'gone';
  if (siteImporting) return 'busy';
  if (snap.readOnly) {
    if (!handoff) toast(snap.readOnly.reason, 'info');
    return 'readOnly';
  }
  if (importReadBusy()) {
    if (!handoff) toast(IMPORT_READ_BUSY, 'info');
    return 'busy';
  }
  const opening = snap.workspaceKey;
  // What focus goes back to, taken before the save can move it.
  const opener = handoff ? handoff.opener : ((document.activeElement as HTMLElement | null) ?? null);
  siteImporting = true;
  try {
    if (!(await saveOpenPost())) {
      if (!handoff) toast('The entry you are writing has a change that is not saved yet. See the note beside it.', 'error');
      return 'unsaved';
    }
    // Loaded once asked for, so this module never loads the dialog's components.
    const { openImport } = await import('../panels/ImportDialog');
    if (handoff) {
      // Asked again after both waits: the project, what asked and the dialogs over it may all have changed meanwhile.
      if (!handoff.still() || getState().snapshot?.workspaceKey !== opening) return 'gone';
      if (getState().snapshot?.readOnly) return 'readOnly';
      if (importReadBusy()) return 'busy';
    }
    return openImport({ collectionId: null, pages: true }, opening, opener, undefined, platform, handoff?.replacing) ? 'opened' : 'gone';
  } finally {
    siteImporting = false;
  }
}

/**
 * Open one of the narrower import tools where it lives (#5458), from Import's list of them or the command menu: Import
 * from Figma in Insert, Import from URL in Assets, Import tokens in Site styles. The panel is shown, and opens the tool
 * once it does (`toolRequest`). Whatever dialog asked goes first.
 */
let toolSeq = 0;
export function openImportTool(tool: ImportTool) {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  if (!opening) return;
  if (s.snapshot?.readOnly) return toast(s.snapshot.readOnly.reason, 'info');
  const toolRequest = { tool, opening, seq: ++toolSeq };
  if (tool === 'tokens') {
    setState({ modal: null, toolRequest });
    openSiteStyles();
    return;
  }
  setState({ modal: null, toolRequest, ...viewChoice(getState(), tool === 'figma' ? 'insert' : 'assets') });
}

/**
 * Import, opened by Chat (#1964, #3695) as Content's Import… opens it: the entry open in the writer is saved first, then
 * the author drops or chooses the file or folder, and reviews what it would import before anything is.
 */
async function importFromChat(o: Extract<EditorOpening, { kind: 'import' }>, still: () => boolean) {
  // What focus goes back to (the composer, as a rule), taken before the save and the wait can move it.
  const opener = (document.activeElement as HTMLElement | null) ?? null;
  const open = getState().post;
  const saved = !open || (await saveOpenPost());
  // Asked again only after the save, and a frame later, as a dialog Chat itself just closed may still be on its way out.
  // A frame, or a moment when the window draws none (hidden): either way the editor has let the dialog go by then.
  if (open)
    await new Promise((r) => {
      requestAnimationFrame(() => r(undefined));
      setTimeout(() => r(undefined), 50);
    });
  if (!still() || (open && dialogInTheWay())) return;
  if (!saved)
    return toast(
      'The entry you are writing has a change that is not saved yet, so Chat could not open Import. See the note beside it.',
      'error'
    );
  // Loaded once asked for, so this module never loads the dialog's components. A dialog opened meanwhile is the store's.
  const { openImport } = await import('../panels/ImportDialog');
  const opening = getState().snapshot?.workspaceKey;
  if (!still() || getState().modal || !opening) return;
  openImport({ collectionId: o.collectionId ?? null }, opening, opener);
}

/**
 * A collection's layout Chat opens on the canvas (#1937), as Content's Edit layout does: the entry open in the writer is
 * saved first, and stays when it could not be. Its index layout opens only while it has one: Chat never starts one.
 */
async function openLayoutFromChat(o: Extract<EditorOpening, { kind: 'layout' }>, still: () => boolean) {
  const open = getState().post;
  // Asked again only after the save: before it, a dialog Chat itself just closed may still be on its way out.
  const saved = !open || (await saveOpenPost());
  if (!still() || (open && dialogInTheWay())) return;
  if (!saved)
    return toast(
      'The entry you are writing has a change that is not saved yet, so Chat could not open the layout. See the note beside it.',
      'error'
    );
  if (!o.archive) return openLayout(o.collectionId, open?.collectionId === o.collectionId ? open.entryId : undefined);
  if (!showArchiveLayout(o.collectionId)) toast('That collection no longer has an index layout of its own.', 'info');
}

/**
 * The dialog Chat itself opened last, when it holds nothing the author could type (Project health, the History list):
 * what Chat is asked for after it ("open History, then Versions") may take its place. Settings, Export and Versions
 * take typing (a key, a folder, a version's name), so once open they stay until the author closes them.
 */
let chatModal: Modal = null;
function chatDialog(modal: Modal) {
  chatModal = modal?.kind === 'health' || (modal?.kind === 'history' && !modal.tab) ? modal : null;
  setState({ modal });
}

/**
 * Whether a dialog the author has open is in the way: the editor's own (`modal`), or one a panel keeps of its own (the
 * writer's picture dialog), which may hold a draft that closing it would lose. Only the dialog Chat opened is not.
 */
export function dialogInTheWay(): boolean {
  const modal = getState().modal;
  if (modal) return modal !== chatModal;
  return typeof document !== 'undefined' && !!document.querySelector('[role="dialog"][aria-modal="true"]');
}

/** What Chat was opening, for a notice that it could not. */
function chatOpeningName(o: EditorOpening): string {
  if (o.kind === 'entry') return 'the entry Chat opened';
  if (o.kind === 'section') return 'the section Chat found';
  if (o.kind === 'outline') return 'the page outline';
  if (o.kind === 'find') return 'Find and replace';
  if (o.kind === 'component') return 'the component in Component Studio';
  if (o.kind === 'layout') return o.archive ? 'the index layout' : 'the layout';
  if (o.kind === 'pageSettings') return o.section === 'seo' ? 'Search & sharing' : "the page's settings";
  if (o.kind === 'sourceSettings') return 'Connect external source';
  if (o.kind === 'import') return 'Import';
  const named: Partial<Record<typeof o.view, string>> = {
    export: 'Publish',
    share: 'Share',
    client_review: 'Client review pages',
    api_endpoints: 'API endpoints',
    code_workspace: 'the code workspace'
  };
  return named[o.view] ?? 'what Chat opened';
}

/** Choices made in Content (a collection, an entry, reselecting the one open): a change Chat is still opening gives way to one made since. */
let contentChoices = 0;
export const noteContentChoice = () => void ++contentChoices;
export const contentChoiceCount = () => contentChoices;

/** Content's Add collection openings, numbered: a collection made from one that has since closed changes nothing. */
let addOpenings = 0;
/**
 * What takes the writer's pane once the open entry is saved (the preview, from the toolbar or the writer, and Add a
 * collection), numbered as asked for: of two waiting on one save, the later click wins, whichever save lands first.
 */
let paneRequests = 0;
export const claimWriterPane = () => ++paneRequests;
export const ownsWriterPane = (claim: number) => claim === paneRequests;
/**
 * Open or close Add a collection from the Content level's head (#5231). It takes the writer's wide pane, so an entry
 * left open beside the level is saved and let go first, as choosing a collection there does; it stays open, and the
 * chooser closed, when it could not be saved.
 */
export async function toggleAddCollection(intent: 'toggle' | 'open' = 'toggle'): Promise<void> {
  const start = getState();
  if (start.contentAdding) {
    if (intent === 'toggle') setState({ contentAdding: 0 });
    return;
  }
  if (!collectionDesignOffered(start)) return;
  // An entry still opening (a new one, a copy) takes the writer when it lands: the chooser waits for it.
  if (start.postOpening) return void toast(OPENING_NOW, 'info');
  // The command goes straight to the same Content level as its Add button. The open writer stays until saved.
  if (intent === 'open') setState({ leftTab: 'posts', contentIndex: true });
  noteContentChoice();
  const choice = contentChoiceCount();
  const claim = claimWriterPane();
  const open = start.post;
  if (open) {
    const saved = (await saveOpenPost()) && (await flushOpenPost());
    // Something else chosen or shown meanwhile (another entry, the preview, another workspace or project, a dialog), or
    // the author back at the entry's text: that stands, and the entry stays open. So does the preview asked for since.
    const s = getState();
    const writing = document.activeElement?.closest?.('.post-writer');
    if (
      !ownsWriterPane(claim) ||
      !collectionDesignOffered(s) ||
      choice !== contentChoiceCount() ||
      s.snapshot?.workspaceKey !== start.snapshot?.workspaceKey ||
      s.post !== open ||
      s.leftTab !== 'posts' ||
      s.postView !== start.postView ||
      !s.contentIndex ||
      s.postOpening ||
      writing ||
      dialogInTheWay()
    )
      return;
    if (!saved)
      return toast('The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.', 'error');
  }
  setState({ contentAdding: ++addOpenings, post: null, postView: 'write', postReveal: null });
}

/**
 * A collection's entries, listed in Content, as an AI result card's change to the collection opens them (#1963). The
 * list shows the open entry's collection while one is open (lib/posts listedCollection), so that entry is saved and let
 * go first, as choosing another collection in Content does; it stays when it could not be saved. `still` says whether
 * the click is still the one to follow once that save is done.
 */
export async function openCollectionList(collectionId: string, still: () => boolean): Promise<boolean> {
  const saved = !getState().post || (await saveOpenPost());
  if (!still()) return false;
  if (!saved) {
    toast('The entry you are writing has a change that is not saved yet, so its collection stays open. See the note beside it.', 'error');
    return false;
  }
  if (!Object.hasOwn(getState().snapshot?.state.collections ?? {}, collectionId)) {
    toast('That collection is no longer in the site.', 'info');
    return false;
  }
  setState({ leftTab: 'posts', contentCollection: collectionId, contentIndex: false, post: null, postView: 'write', postReveal: null });
  return true;
}

/**
 * A collection's entries, listed in Content, from a dialog that names the collection (the Export dialog's failed
 * syncs, Project health's empty index, #4213), as the command menu goes there. Everything the entry open now holds is
 * saved first, with the dialog still open: when it can't be, the entry and the dialog stay as they are, as on the way to
 * an entry (openPost). Then the dialog closes (`beforeClose` runs just before, to claim focus for where the jump leads),
 * and whatever the author goes to meanwhile (another page, panel, entry or dialog, or another project) takes its place.
 * True when it opened.
 */
export async function openCollectionFromDialog(collectionId: string, beforeClose?: () => void): Promise<boolean> {
  // A new or duplicated entry on its way holds what is typed ahead for it, and would take the list's place once made.
  if (getState().postOpening) {
    toast('A new entry is still opening. Try again once it has.', 'info');
    return false;
  }
  const dialog = getState().modal;
  const asked = document.activeElement;
  if (getState().post && !(await saveOpenPost())) {
    toast(OPEN_ENTRY_NOT_SAVED, 'error');
    return false;
  }
  // The author has moved on while it saved: the dialog closed or another took its place, focus went on from the control
  // that asked (an export started in the dialog, say, which closing it would cut off), or an entry started opening.
  if (getState().modal !== dialog || document.activeElement !== asked || getState().postOpening) return false;
  beforeClose?.();
  setState({ modal: null });
  noteContentChoice();
  const choice = contentChoiceCount();
  const start = getState();
  // The held workspace, whether or not its list shows; outside one, the sidebar's list.
  const view = (s: typeof start) =>
    JSON.stringify([s.snapshot?.workspaceKey, s.workspace ?? s.leftTab, s.mode, s.post?.entryId, s.postView]);
  const from = view(start);
  // Another page chosen, not one that stands in for a page removed meanwhile.
  const moved = () => getState().pageId !== start.pageId && Object.hasOwn(getState().snapshot?.state.pages ?? {}, start.pageId ?? '');
  // A dialog opened since (the writer's own picture dialog, say) is in the way; this one, still closing, is not.
  const modals = () => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')];
  const closing = new Set(modals());
  return openCollectionList(
    collectionId,
    () =>
      view(getState()) === from && !moved() && contentChoiceCount() === choice && !getState().modal && modals().every((d) => closing.has(d))
  );
}

/** Focus a control of the Content sidebar once it has drawn, unless the author has put focus somewhere else meanwhile. */
function focusContent(selector: string, from: Element | null, fallbacks: string[] = []) {
  requestAnimationFrame(() => {
    // Put somewhere else meanwhile (the command menu, another panel): it stays there.
    const now = document.activeElement;
    if (now && now !== document.body && now !== from) return;
    for (const s of [selector, ...fallbacks]) {
      const el = document.querySelector<HTMLElement>(s);
      // One put away with the sidebar (the Table view takes its width: #5308) can't take focus: the next way is tried.
      if (el && el.getClientRects().length) return el.focus();
    }
  });
}

/**
 * Content's top level, the project's collections (the sidebar's ‹ Content, the writer's Content crumb). With `close`,
 * the open entry is saved and let go of first, and stays when it could not be saved; without, it stays open beside
 * the list. Focus goes to the collection it came from.
 */
export async function showContentIndex(close: boolean) {
  const from = document.activeElement;
  noteContentChoice();
  const choice = contentChoiceCount();
  const open = getState().post;
  if (close && open) {
    if (!(await saveOpenPost()))
      return toast('The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.', 'error');
    if (choice !== contentChoiceCount() || getState().post !== open) return;
  }
  const s = getState();
  const shown = s.snapshot ? listedCollection(s.snapshot.state, s.contentCollection, s.post)?.settings.id : undefined;
  setState({
    leftTab: 'posts',
    contentIndex: true,
    ...(shown ? { contentCollection: shown } : {}),
    ...(close ? { post: null, postView: 'write' as const, postReveal: null } : {})
  });
  focusContent(shown ? `.posts-panel [data-collection="${CSS.escape(shown)}"]` : '.posts-panel [data-collection]', from);
}

/**
 * Close the open entry and show its collection's list (the writer's crumb for the collection): what it holds is saved
 * first, and it stays open when something could not be. Focus goes to its row.
 */
export async function closeOpenEntry() {
  const open = getState().post;
  if (!open) return;
  const from = document.activeElement;
  noteContentChoice();
  const choice = contentChoiceCount();
  if (!(await saveOpenPost()))
    return toast('The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.', 'error');
  if (choice !== contentChoiceCount() || getState().post !== open) return;
  // Back to the list as it was left: with the sidebar hidden when it was opened from the list so (#5910).
  const hid = mainView.hidSidebar;
  mainView.hidSidebar = null;
  const hide = !!hid && hid.collectionId === open.collectionId && hid.opening === getState().snapshot?.workspaceKey;
  setState({
    leftTab: hide ? null : 'posts',
    post: null,
    postView: 'write',
    postReveal: null,
    contentCollection: open.collectionId,
    contentIndex: false
  });
  // Its row, or where the list is entered when a find or filter hides it; its row's tab stop in the Table view (its way
  // in, or the cell it was opened from: #5723); its row in the main list, where the sidebar shows the working set's
  // scopes beside it rather than the entries (#5910).
  focusContent(`.posts-panel [data-post="${CSS.escape(open.entryId)}"]`, from, [
    `.entry-table-row[data-entry="${CSS.escape(open.entryId)}"] [tabindex="0"]`,
    // A row that is not the table's tab stop (the table shown afresh): its way in.
    `.entry-table-row[data-entry="${CSS.escape(open.entryId)}"] .entry-table-open button`,
    `.entry-list [data-entry="${CSS.escape(open.entryId)}"]`,
    '.entry-list [role="option"][tabindex="0"]',
    '.posts-panel [role="option"][tabindex="0"]',
    '.posts-panel .posts-none .btn',
    '.posts-panel .posts-empty .btn',
    EMPTY_LIST_ACTIONS,
    '.posts-panel .posts-back',
    // The table in the sidebar's place, its row not drawn (a long table starts at its top): its way in.
    '.post-writer-holder:not([hidden]) .entry-table [tabindex="0"]'
  ]);
}

/**
 * A collection's list, or one of its entries in the writer, as the command menu goes to them (#2297): everything the
 * entry open now holds is saved first, and it stays when something could not be. Whatever the author goes to while
 * that save runs (another entry or page, a dialog, another project) takes its place.
 */
export async function openFromMenu(collectionId: string, entryId?: string) {
  await openInContent(collectionId, entryId);
}

/** What the command menu says when the entry open in the writer could not save everything it holds. */
export const OPEN_ENTRY_NOT_SAVED =
  'The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.';

/**
 * A collection's list or one of its entries, opened in Content as openFromMenu opens them, guarded the same way for
 * every way there (the command menu, a section's way to its collection, #3018). `then` is what goes with the change
 * that opens it, worked out once the save is done: where the jump began, what it asks of the list. True when it opened.
 */
export async function openInContent(collectionId: string, entryId?: string, then?: () => Partial<State>): Promise<boolean> {
  // A new or duplicated entry on its way holds what is typed ahead for it.
  if (getState().postOpening) {
    toast('A new entry is still opening. Try again once it has.', 'info');
    return false;
  }
  noteContentChoice();
  const choice = contentChoiceCount();
  const start = getState();
  // The held workspace, whether or not its list shows; outside one, the sidebar's list; a layout, and the entry it is shown on.
  const view = (s: typeof start) =>
    JSON.stringify([
      s.snapshot?.workspaceKey,
      s.workspace ?? s.leftTab,
      s.mode,
      s.postView,
      s.post?.entryId,
      s.definitionMode?.definitionId,
      s.templateMode?.collectionId,
      s.templateMode?.entryId,
      !!s.templateMode?.archive
    ]);
  const from = view(start);
  // Another page chosen, not one that stands in for a page removed meanwhile.
  const moved = () => getState().pageId !== start.pageId && Object.hasOwn(getState().snapshot?.state.pages ?? {}, start.pageId ?? '');
  // The menu itself may still be on screen, closing; any other dialog (the writer's own picture dialog) is in the way.
  const still = () =>
    view(getState()) === from &&
    !moved() &&
    contentChoiceCount() === choice &&
    !getState().modal &&
    !document.querySelector('[role="dialog"][aria-modal="true"]:not(.cmdk)');
  // Everything held, then the text once more: what was typed while a field saved is not covered by the first.
  const saved = (entryId !== undefined && start.post?.entryId === entryId) || ((await saveOpenPost()) && (await flushOpenPost()));
  if (!still()) return false;
  if (!saved) {
    toast(OPEN_ENTRY_NOT_SAVED, 'error');
    return false;
  }
  if (!entryId) {
    if (!(await openCollectionList(collectionId, still))) return false;
    if (then) setState(then());
    return true;
  }
  // One started while that save ran takes its place.
  if (getState().postOpening) return false;
  const ref = { collectionId, entryId };
  const state = getState().snapshot?.state;
  if (!state || !postAt(state, ref)) {
    toast('That entry is no longer in the site.', 'info');
    return false;
  }
  setState({ leftTab: 'posts', post: ref, postView: 'write', postReveal: null, ...then?.() });
  return true;
}

/**
 * An entry Chat opens in Content's writer: as the Content panel opens one, everything the entry open now holds is
 * saved first (its fields as well as its text, #675), and it stays when something could not be. Asked for again once
 * that save is done, the request may have moved on, or a dialog been opened meanwhile.
 */
async function openEntryFromChat(o: Extract<EditorOpening, { kind: 'entry' }>, still: () => boolean) {
  const saved = getState().post?.entryId === o.entryId || (await saveOpenPost());
  if (!still() || dialogInTheWay()) return;
  // Already the article being written in focus writing mode (#3028): it is open, and the panels stay out of sight.
  const shownNow = getState();
  if (focusWritingShown(shownNow) && shownNow.post?.collectionId === o.collectionId && shownNow.post.entryId === o.entryId) return;
  if (!saved)
    return toast(
      'The entry you are writing has a change that is not saved yet, so Chat could not open another. See the note beside it.',
      'error'
    );
  // Removed while the open one saved: nothing else is opened in its place.
  const now = getState().snapshot?.state;
  if (!now || !postAt(now, o)) return toast('That entry is no longer in the site.', 'info');
  setState({ leftTab: 'posts', post: { collectionId: o.collectionId, entryId: o.entryId }, postView: 'write', postReveal: null });
}
