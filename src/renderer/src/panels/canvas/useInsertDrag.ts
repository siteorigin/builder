import { useEffect, useState } from 'react';
import { treeFor } from '@shared/model';
import { slotOverviews } from '../../lib/slot-overview';
import { type OwnerRef, refKey } from '@shared/types';
import { getState, toast, useOverlay } from '../../store';
import { insertOps, insertRole, whereText, type InsertAt } from '@shared/insert-at';
import {
  dropRefusal,
  incomingOrder,
  insertDestination,
  markFor,
  measuredLists,
  measureIds,
  movedOrder,
  savingProblems,
  treeListSpec
} from '../../lib/insert-drop';
import { setInsertDropTarget, type InsertDrag } from '../../lib/insert-drag';
import { onPageReport } from '../../lib/page-reports';
import { insertHere } from '../../lib/actions';
import { quietFocus } from '../../components/Tooltip';
import { offeredAt, resolvePoint, type AddPoint, type QuickItem } from '../../lib/inline-insert';
import type { AddBox } from '../../lib/add-place';
import { templateOwner } from '@shared/template-view';
import { addListHolds } from './SelectionChrome';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasDrop } from './canvasDrop';

/** Adds to the page: a tile dragged from Insert, and the list an Add button opens. */
export function useInsertDrag(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  drops: Drops;
  load: FrameLoading;
  dropping: CanvasDrop;
}) {
  const { view, mode, snapshot, definitionMode, selection, loadedPacks, frameReady, viewport } = canvas.site;
  const { session, canvasRef, applied, measureWaiters, scrollRef } = canvas.frame;
  const { measureDescs, listDescs, shownFrame } = canvas.measures;
  const { dragging, insertDrag, assetDrag, resizeDrag, setAdding, adding, choosing, treeDrop, setTreeMark } = canvas.drops;
  const { pageBehind } = canvas.load;
  const { startCanvasDrop } = canvas.dropping;

  /**
   * Drag a new section or element from Insert onto the page. The lists on the page that can take it are measured (and
   * measured again when the page shows a newer version or scrolls under the wheel); the pointer then picks a list and a
   * gap in it (lib/insert-drop), shown by a line and the outline of the container, and the release inserts it there as
   * one change, planned on the project as the drag found it. A place the project would refuse, or that no position
   * reaches, is shown as refused and says why on release. Escape, leaving the window, or releasing off the page
   * cancels. Only the pointer that started it moves or drops it. Returns false when the canvas can't take a drag now.
   */
  function startInsertDrag(drag: InsertDrag, start: { x: number; y: number; pointerId: number }): boolean {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      s.mode !== 'edit' ||
      s.definitionMode ||
      !s.pageId ||
      !getState().frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return false;
    const st = snap.state;
    const owner: OwnerRef = s.templateMode ? templateOwner(s.templateMode) : { kind: 'page', id: s.pageId };
    const saved = drag.saved;
    const role = saved ? saved.role : insertRole(st, drag.spec);
    // A saved component's root order is read only as it is imported: it is planned at the default, as most are.
    const own = saved ? 0 : incomingOrder(st, drag.spec);
    // A saved component's design is read as it is imported: the place is checked by its role, and the import itself.
    const dest = insertDestination(st, owner, role, own, (at) => (saved ? [] : insertOps(at, drag.spec, role)));
    if (!dest.specs.length) return false;
    startCanvasDrop<InsertAt>(
      {
        owner,
        name: drag.name,
        specs: dest.specs,
        lists: dest.lists,
        surfaces: dest.surfaces,
        // Over Layers' tree, the tree names the place, checked by the same rules (#4655).
        tree: { name: drag.name, role, place: dest.place, own },
        idle: (over) => (over ? `Placing ${drag.name}` : `Drag ${drag.name} onto the page or into Layers`),
        aim: (lists, x, y, z) => {
          const t = dest.aim(lists, x, y, z);
          return (
            t && {
              at: t.at,
              refused: t.refused,
              line: t.line,
              outline: t.outline,
              closed: t.closed,
              label: t.refused ? `Can’t place ${drag.name} here` : t.where ? `${drag.name} ${whereText(t.where)}` : null
            }
          );
        },
        // Planned on the project as the drag found it (see insertHere).
        drop: (at) => (saved ? saved.drop(at, snap) : void insertHere(drag.spec, drag.name, role, at, snap, drag.tile)),
        refuse: (why) => toast(`${drag.name} wasn’t added: ${why}`, 'info'),
        unanswered: () =>
          toast(
            `The page didn’t answer, so ${drag.name} can’t be dragged onto it now. Drop it in Layers, or click its tile to add it instead.`,
            'info'
          )
      },
      start
    );
    return true;
  }
  useEffect(() => {
    setInsertDropTarget(startInsertDrag);
    return () => setInsertDropTarget(null);
  });
  // A drag in progress ends with the canvas, and with the page, project or editing it was planned on.
  useEffect(() => () => insertDrag.current?.end(false), []);
  useEffect(() => insertDrag.current?.end(false), [view?.key, mode, snapshot?.workspaceKey, !!definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => insertDrag.current?.lost(), [session]);
  // A move ends with the selection it drags: another one meanwhile (in Layers, say) is not what it would move.
  const selectedKey = selection ? refKey(selection) : '';
  useEffect(() => {
    const d = insertDrag.current;
    if (d?.source !== undefined && d.source !== selectedKey) d.end(false);
  }, [selectedKey]);

  /**
   * Open an Add button's list (#387), for the place it stands for in the project as it is now: what fits there, as the
   * Insert panel would place each, less what the place would refuse (see offeredAt). `at`: where the button is drawn,
   * on `box`.
   */
  function openAdd(p: AddPoint, trigger: HTMLElement, at: { left: number; top: number }, box: AddBox) {
    const s = getState();
    const snap = s.snapshot;
    const to = snap && resolvePoint(snap.state, p);
    if (!snap || !view || !to || pageBehind()) return;
    const r = trigger.getBoundingClientRect();
    const items = offeredAt(snap.state, to, p.role, !!s.settings?.developerMode);
    // Nothing fits a placed component's slot that is full or takes nothing: the list says so, as the Inspector does.
    const parent = !items.length && to.parentId && to.slot !== undefined ? treeFor(snap.state, to.owner)?.nodes[to.parentId] : undefined;
    const empty =
      parent?.kind === 'instance' ? (slotOverviews(snap.state, to.owner, parent).find((o) => o.slot === to.slot)?.closed ?? null) : null;
    setAdding({
      point: p,
      trigger,
      at,
      box,
      anchor: { left: r.left, top: r.top, width: r.width, height: r.height },
      items,
      empty,
      opening: snap.workspaceKey,
      view: view.key,
      revision: snap.revision,
      packs: s.packs,
      refused: null
    });
  }
  /** Put the list away; `back` hands focus back to its button (or the canvas, once the button has gone). */
  function closeAdd(back: boolean) {
    const trigger = adding?.trigger;
    setAdding(null);
    if (!back) return;
    // Only focus the list left behind: anything that took focus meanwhile keeps it.
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body)
        trigger?.isConnected ? quietFocus(trigger, { preventScroll: true }) : canvasRef.current?.focus({ preventScroll: true });
    });
  }
  /**
   * Add what was chosen at the list's place, as one change (see insertHere), on the project the list was made for: a
   * list the project, page or editing has moved on from (its closing not yet drawn) adds nothing. A choice the place
   * refuses stays in the list, saying why; a place that has gone says so.
   */
  function chooseAdd(it: QuickItem) {
    const a = adding;
    const s = getState();
    const snap = s.snapshot;
    if (!a || !snap || choosing.current) return;
    if (!addListHolds(a, s)) return closeAdd(true);
    const at = resolvePoint(snap.state, a.point);
    if (!at) {
      closeAdd(true);
      toast(`That place has changed, so ${it.name} wasn’t added. Try again.`, 'info');
      return;
    }
    const refused = dropRefusal(snap.state, insertOps(at, it.spec, a.point.role), () => savingProblems(snap.state));
    if (refused) return setAdding({ ...a, refused: `${it.name} can’t go here. ${refused}` });
    choosing.current = true;
    setAdding(null);
    // Focus stays on the canvas, where the new element is selected.
    canvasRef.current?.focus({ preventScroll: true });
    void insertHere(it.spec, it.name, a.point.role, at, snap).finally(() => (choosing.current = false));
  }
  // An open list goes with the page, project, revision or editing it was opened on, and in Preview. Focus its search
  // had goes to the canvas.
  useEffect(() => {
    if (!adding || addListHolds(adding, getState())) return;
    setAdding(null);
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body) canvasRef.current?.focus({ preventScroll: true });
    });
  }, [
    adding,
    mode,
    snapshot?.workspaceKey,
    snapshot?.revision,
    snapshot?.aiBusy,
    snapshot?.readOnly,
    view?.key,
    definitionMode,
    loadedPacks
  ]);
  // The page now shows a newer version: what a drag measured on it is measured again.
  useEffect(() => insertDrag.current?.remeasure(), [applied]);
  // Insert's click destination stays with the page as it moves inside its frame (#6828): while it shows, each report
  // the page sends (as it scrolls, or a box in it moves) is heard, and it is measured again at most every 120ms while
  // they keep coming and once after they stop, so a page that never stops reporting (a carousel running) still has it
  // follow. Counted, so a page that comes back to where it was is measured again too; nothing is drawn again meanwhile.
  const lineOnly = !!treeDrop?.lineOnly;
  const [pageMoved, setPageMoved] = useState(0);
  useEffect(() => {
    if (!lineOnly) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const due = () => {
      if (t !== undefined) return;
      t = setTimeout(() => {
        t = undefined;
        setPageMoved((n) => n + 1);
      }, 120);
    };
    const stop = onPageReport(due);
    return () => {
      stop();
      clearTimeout(t);
    };
  }, [lineOnly]);
  const emptyTop = useOverlay((o) =>
    treeDrop?.lineOnly && treeDrop.parentId === null && o.empty ? Math.max(o.empty.top, o.empty.headerBottom) : null
  );
  // The place a drag over Layers points at, measured on the page where it shows (#4655), again when the page shows a
  // newer version or another width; an answer for a place it no longer points at draws nothing.
  useEffect(() => {
    const st = getState().snapshot?.state;
    const spec =
      treeDrop && st && mode === 'edit' && frameReady ? treeListSpec(st, treeDrop.owner, treeDrop.parentId, treeDrop.slot) : null;
    if (!treeDrop || !spec || !st) return setTreeMark(null);
    const requests: string[] = [];
    let live = true;
    // Layers being moved are measured with the list, for the Order each lands by (see movedOrder).
    const movers = treeDrop.skip ?? [];
    const ids = measureIds([spec]);
    for (const m of movers) if (!ids.includes(m)) ids.push(m);
    void measureDescs(listDescs(treeDrop.owner, ids), requests).then((rects) => {
      if (!live) return;
      const measured = new Map(ids.map((id, i) => [id, rects[i]]));
      const list = measuredLists([spec], measured)[0];
      // Layers being moved land by their own Order; several with different ones land apart, so no one line says where.
      const orders = new Set(movers.map((m) => movedOrder(st, treeDrop.owner, m, measured.get(m) ?? null)));
      const own = movers.length ? (orders.size === 1 ? [...orders][0] : null) : treeDrop.own === undefined ? 0 : treeDrop.own;
      const m = list ? markFor(list, treeDrop.before, treeDrop.skip, own) : null;
      let line = treeDrop.refused ? null : (m?.line ?? null);
      // Insert's click destination on a blank page (#6828): no section to measure a gap by, so the first one's place is
      // the top of the page.
      if (!line && treeDrop.lineOnly && !treeDrop.refused && treeDrop.parentId === null && !spec.childIds.length) {
        // Where the page's <main> starts, under a shared header that reaches over it.
        line = { x: 0, y: emptyTop ?? 0, width: viewport, height: 3 };
      }
      const outline = treeDrop.lineOnly && line ? null : (m?.outline ?? null);
      setTreeMark(m || line ? { for: treeDrop, outline, line, clip: shownFrame()?.clip ?? null } : null);
    });
    return () => {
      live = false;
      for (const id of requests) measureWaiters.current.delete(id);
    };
  }, [treeDrop, applied, viewport, mode, frameReady, pageMoved, emptyTop]); // eslint-disable-line react-hooks/exhaustive-deps
  // The marks sit on the page and scroll with it; the part of the page shown, which clips them, is taken again.
  useEffect(() => {
    const el = scrollRef.current;
    if (!treeDrop || !el) return;
    const shown = () => setTreeMark((t) => t && { ...t, clip: shownFrame()?.clip ?? null });
    el.addEventListener('scroll', shown, { passive: true });
    return () => el.removeEventListener('scroll', shown);
  }, [treeDrop]); // eslint-disable-line react-hooks/exhaustive-deps

  return { openAdd, closeAdd, chooseAdd };
}

export type InsertDrags = ReturnType<typeof useInsertDrag>;
