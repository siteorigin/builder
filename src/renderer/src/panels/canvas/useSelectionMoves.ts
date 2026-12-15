import { useRef } from 'react';
import { commitOps, getState, setState, toast } from '../../store';
import { MOVE_SHOW_MS, moveLists, moveShow, saveShown, type NodeMove } from '../../lib/move-preview';
import { treeFor, itemStep, refLabel, stepItem } from '@shared/model';
import { editLabel } from '../../lib/edit-label';
import { type OwnerRef, refKey } from '@shared/types';
import { whereText, type Where } from '@shared/insert-at';
import { moveDestination, type Measured, type MoveAim } from '../../lib/insert-drop';
import { structuralTarget } from '../../lib/actions';
import { structuralLockWhy } from '../../lib/locks';
import { templateOwner } from '@shared/template-view';
import { chromeLabel, stepKey } from './SelectionChrome';
import { startSiblingReorder } from './reorder';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { TextEditing } from './useTextEditing';
import type { CanvasDrop } from './canvasDrop';

/** Moves the selection on the page: among its siblings, to another place, and from one item to the next. */
export function useSelectionMoves(canvas: {
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  drops: Drops;
  load: FrameLoading;
  pane: CanvasPane;
  typing: TextEditing;
  dropping: CanvasDrop;
}) {
  const { shownRevision, post, canvasRef, measureWaiters } = canvas.frame;
  const { descFor, shownFrame, measureDescs } = canvas.measures;
  const { setAnnouncement, setStepBlocked } = canvas.aids;
  const { insertPoint, setDragging, setReorder, dragging, insertDrag, assetDrag, resizeDrag } = canvas.drops;
  const { pageBehind } = canvas.load;
  const { currentZoom } = canvas.pane;
  const { announcedMove } = canvas.typing;
  const { startCanvasDrop } = canvas.dropping;

  /**
   * A move dropped on the canvas the page may still show as the bridge's copy (commitCanvasMove): `until` is the
   * revision its save made (Infinity until the save answers), `at` when it was dropped. The grip starts no other drag
   * until the page shows that revision, or MOVE_SHOW_MS has passed: a second move shown meanwhile takes the first
   * one's copy off the page and would be placed among the elements where the page still has them.
   */
  const movePending = useRef<{ until: number; at: number } | null>(null);
  const moveShowing = () => {
    const p = movePending.current;
    return !!p && shownRevision.current < p.until && Date.now() - p.at < MOVE_SHOW_MS;
  };
  /**
   * Save a move dropped on the canvas (#4507), shown on the page in its new place at once: the page shows a copy of the
   * element where it lands (src/runtime/bridge/move-preview.js) until it renders the saved change itself, and puts the
   * element back where it was if the save is refused. `itemPath` is the copy of a repeated list the drag was in.
   * Answers as commitOps does.
   */
  async function commitCanvasMove(op: NodeMove, label: string, revision: number, itemPath?: string[]) {
    const st = getState().snapshot?.state;
    const tree = st && treeFor(st, op.owner);
    const lists = st && tree ? moveLists(st, tree, op) : null;
    const desc = (nodeId: string, slot?: string) =>
      descFor({
        owner: op.owner,
        instancePath: [],
        nodeId,
        ...(slot !== undefined ? { slot } : {}),
        ...(itemPath?.length ? { itemPath } : {})
      });
    // Never shown when the save is refused before it is sent (the AI is working on the project).
    const show = lists && !getState().snapshot?.aiBusy ? moveShow(lists, op.nodeId, desc) : null;
    const pending = { until: Infinity, at: Date.now() };
    movePending.current = pending;
    let r: Awaited<ReturnType<typeof commitOps>> = null;
    try {
      r = await saveShown(post, show, () => commitOps([op], label, undefined, revision));
      return r;
    } finally {
      if (movePending.current === pending) movePending.current = show && r?.ok ? { ...pending, until: r.revision } : null;
    }
  }

  /** See startSiblingReorder. */
  function startReorder(e: React.PointerEvent): Promise<void> {
    return startSiblingReorder(
      {
        canvasRef,
        insertPoint,
        measureWaiters,
        setDragging,
        setReorder,
        pageBehind,
        post,
        descFor,
        shownFrame,
        currentZoom,
        announcedMove,
        commitMove: commitCanvasMove
      },
      e
    );
  }

  /** The chip's grip: the selection moves anywhere on the page a drop can take it, or else among its siblings. */
  const onGrip = (e: React.PointerEvent) => {
    if (moveShowing()) return;
    const started = startMoveDrag(e);
    if (started === 'unsupported') void startReorder(e);
  };

  /**
   * Drag the selected element by its chip's grip to another place on the page (#658): among its siblings, or into any
   * container, grid column or component slot on the page that takes it (see moveDestination), measured and shown as a
   * drag from Insert is (see startCanvasDrop). A place the project would refuse (a slot's contract, a place inside
   * itself, a link inside a card that is a link) says why while the pointer is on it, and on release. The release
   * moves it there as one node.move, planned on the project as the drag found it; let go where it was picked up, on its
   * own place, or off the page, nothing changes, and Escape (or another selection) cancels. 'unsupported' when the
   * selection is not one this drag moves (a component's own design, one of a repeated list's items, content the page's
   * lists don't hold), for the grip to keep it among its siblings; 'blocked' when nothing can move now.
   */
  function startMoveDrag(e: React.PointerEvent): 'started' | 'blocked' | 'unsupported' {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      snap.aiBusy ||
      s.mode !== 'edit' ||
      !s.frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return 'blocked';
    const t = structuralTarget(s.selection);
    if (!t || !s.selection || s.definitionMode || !s.pageId || s.selection.itemPath?.length || s.selection.instancePath.length)
      return 'unsupported';
    // Locked (#2404), inside a locked layer or holding one: it stays where it is.
    if (structuralLockWhy(snap.state, t)) return 'blocked';
    const owner: OwnerRef = s.templateMode ? templateOwner(s.templateMode) : { kind: 'page', id: s.pageId };
    if (t.owner.kind !== owner.kind || t.owner.id !== owner.id) return 'unsupported';
    const st = snap.state;
    const dest = moveDestination(st, owner, t.nodeId);
    if (!dest) return 'unsupported';
    const source = refKey(s.selection);
    e.preventDefault();
    // Keys reach this window, not the page, while dragging: Escape cancels.
    canvasRef.current?.focus({ preventScroll: true });
    const name = chromeLabel(st, t);
    const label = editLabel(st, 'Move', t);
    const from = { x: e.clientX, y: e.clientY };
    // Let go where it was picked up (the grip can sit over another place on the page): nothing moves.
    const still = (point: { x: number; y: number }) => Math.hypot(point.x - from.x, point.y - from.y) < 4;
    startCanvasDrop<{ op: NonNullable<MoveAim['op']>; where: Where }>(
      {
        owner,
        name,
        moving: true,
        source,
        still,
        specs: dest.specs,
        lists: dest.lists,
        surfaces: dest.surfaces,
        idle: () => `Moving ${name}`,
        aim: (lists, x, y, z, point) => {
          if (still(point)) return null;
          const a = dest.aim(lists, x, y, z);
          return (
            a && {
              at: a.op && { op: a.op, where: a.where },
              refused: a.refused,
              line: a.line,
              outline: a.outline,
              label: a.refused ? `Can’t move ${name} here` : a.where ? `${name} ${whereText(a.where)}` : null
            }
          );
        },
        drop: ({ op, where }) =>
          void (async () => {
            // Planned on the project as the drag found it, for what was selected then: a project that has moved on since,
            // or another selection, takes none of it.
            const now = getState();
            if (now.snapshot?.workspaceKey !== snap.workspaceKey || !now.selection || refKey(now.selection) !== source) return;
            const r = await commitCanvasMove(op, label, snap.revision);
            if (r && where) setAnnouncement(`${name} moved ${whereText(where)}.`);
          })(),
        refuse: (why) => toast(`${name} wasn’t moved: ${why}`, 'info'),
        unanswered: () => toast(`The page didn’t answer, so ${name} can’t be dragged now. Move it in Layers instead.`, 'info')
      },
      { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
    );
    return 'started';
  }
  /**
   * Previous (-1) or Next (1) item from the selection chip: the same part in the nearest item that way the page shows
   * it in, measured when asked, so a part a rule hides in some items (a button whose link is left empty) is never
   * selected where it has no outline. A way with no item showing it is then marked as one there is nothing to step
   * to. A page that doesn't answer leaves the plain neighbour. Presses take turns, each from where the last one went,
   * so a held key steps once per press. Only the selection changes; the new position is announced.
   */
  /** Presses waiting their turn, and what the next one steps from: where the press that started them was, then where
   *  each step went. Another selection meanwhile (a click, an Undo) drops the rest. */
  const stepping = useRef({ chain: Promise.resolve(), waiting: 0, from: '' });
  const onStep = (dir: -1 | 1) => {
    const q = stepping.current;
    if (!q.waiting) q.from = stepKey(getState());
    q.waiting++;
    q.chain = q.chain
      .then(() => stepItemSelection(dir))
      .catch(() => {})
      .finally(() => q.waiting--);
  };
  async function stepItemSelection(dir: -1 | 1) {
    const q = stepping.current;
    const s = getState();
    const st = s.snapshot?.state;
    const from = s.selection;
    const asked = stepKey(s);
    if (asked !== q.from) return;
    const info = st && from ? itemStep(st, from, s.templateMode ?? undefined) : null;
    if (!st || !from || !info || !stepItem(info.parts, info.n, dir)) return;
    // A page still showing an older version of the project tells nothing, and one that catches up while it answers may
    // have answered part of it from the older one.
    const current = shownRevision.current >= (s.snapshot?.revision ?? 0);
    const requests: string[] = [];
    const descs = info.parts.map((p) => (p && descFor(p)) ?? { ctx: '', node: '', items: '' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let measured: Array<Measured | null> | null;
    try {
      measured = await Promise.race([
        measureDescs(descs, requests),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 1500)))
      ]);
    } finally {
      clearTimeout(timer);
      for (const id of requests) measureWaiters.current.delete(id);
    }
    // A step answered after the selection, the project or what the page shows moved on (another click, an Undo, another
    // entry for a layout) is dropped.
    const now = getState();
    if (stepKey(now) !== asked) return;
    if (!current) measured = null;
    const to = stepItem(
      info.parts,
      info.n,
      dir,
      measured?.map((m) => !!m)
    );
    if (!to) {
      if (measured)
        setStepBlocked((b) => ({
          key: asked,
          prev: dir === -1 || (b?.key === asked && b.prev),
          next: dir === 1 || (b?.key === asked && b.next)
        }));
      return;
    }
    setState({ selection: to });
    q.from = stepKey(getState());
    const at = itemStep(st, to, s.templateMode ?? undefined);
    if (at) setAnnouncement(`${refLabel(st, to)}, ${at.n} of ${at.count}.`);
  }

  return { onGrip, onStep };
}

export type SelectionMoves = ReturnType<typeof useSelectionMoves>;
