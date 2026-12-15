import { useRef } from 'react';
import { findParent } from '@engine/tree';
import {
  refExists,
  treeFor,
  definitionPick,
  descOf,
  inDefinition,
  placementsOn,
  resolveRef,
  selectionFromChain,
  studioDescOf,
  studioPick,
  throughPlacement,
  type BridgeDesc
} from '@shared/model';
import type { ElementRef, OwnerRef } from '@shared/types';
import { getState } from '../../store';
import { measuredRects, spaceSizes, triedRects, type FrameRect } from '../../lib/payload';
import { slotOfKey, type Measured } from '../../lib/insert-drop';
import { earlyDesc } from '../../lib/stand-ins';
import { structuralTarget } from '../../lib/actions';
import { isShellPart, showsPart } from '@shared/page-shell';
import { moveAxis, type MoveAxis } from './move-direction';
import type { FrameSession } from './useFrameSession';

/**
 * Where things are on the page: the page's own name for an element, what a press on it picks, and how it measures
 * one.
 */
export function usePageMeasures(canvas: { frame: FrameSession }) {
  const { measureWaiters, post, shownRevision, wrapRef, scrollRef } = canvas.frame;

  /** While editing a component everywhere: the placement the last pick went through, and the one under the
   *  pointer. The component's own nodes are outlined through them. */
  const placementRef = useRef<ElementRef | null>(null);
  const hoverPlacement = useRef<ElementRef | null>(null);

  /**
   * What a pick in the page selects. Normally the selection steps in one level per click (see
   * selectionFromChain). While a component is edited everywhere it is the component's own node under the
   * pointer, any node of the design, and a pick outside the component selects nothing (the overview), so the
   * canvas, chip and inspector never describe a different section under the "everywhere" band.
   */
  function pick(chain: BridgeDesc[], deep: boolean, hovering = false): ElementRef | null {
    const s = getState();
    const st = s.snapshot?.state;
    if (!st || !chain.length) return null;
    const dm = s.definitionMode;
    if (!dm) return selectionFromChain(st, chain, s.selection, deep);
    // In Component Studio the component is not placed anywhere on screen: its own nodes are picked directly.
    if (dm.studio) return studioPick(st, dm.definitionId, chain);
    const hit = definitionPick(st, dm.definitionId, chain);
    if (hovering) hoverPlacement.current = hit?.placement ?? null;
    else if (hit) placementRef.current = hit.placement;
    return hit?.ref ?? null;
  }

  /** The element the page shows for a reference: a component's own node is shown through one of its
   *  placements (the one it was picked through, else the first on this page); null when there is none. */
  function descFor(ref: ElementRef | null, via: ElementRef | null = null): BridgeDesc | null {
    const dm = getState().definitionMode;
    const st = getState().snapshot?.state;
    if (dm?.studio) return st ? studioDescOf(st, dm.definitionId, ref) : null;
    // A new element selected as the page shows its stand-in, before the project has it: found as its stand-in is (a
    // placement's copy by its design's root), lib/stand-ins.
    const planned = earlyDesc(ref);
    if (planned && ref && st && !refExists(st, ref)) return planned;
    const at = pageRefFor(ref, via);
    return st && at ? descOf(st, at) : null;
  }

  /** In Component Studio, the element of a pick's chain that a reference of the design names, as the preview names it. */
  function studioClicked(chain: BridgeDesc[], ref: ElementRef): BridgeDesc | null {
    const want = descFor({ ...ref, itemPath: [] });
    return want ? (chain.find((d) => d.ctx === want.ctx && d.node === want.node) ?? null) : null;
  }

  /** Where a reference shows on the page: itself, or while editing everywhere, through a placement there. */
  function pageRefFor(ref: ElementRef | null, via: ElementRef | null = null): ElementRef | null {
    const s = getState();
    const st = s.snapshot?.state;
    if (!ref || !st) return null;
    const dm = s.definitionMode;
    if (!dm || !inDefinition(ref, dm.definitionId)) return ref;
    // A remembered placement counts only while it is on the page the canvas shows.
    const placement =
      [via, placementRef.current].find(shownPlacement) ?? (s.pageId ? placementsOn(st, dm.definitionId, s.pageId)[0] : undefined);
    return placement ? throughPlacement(ref, placement) : null;
  }

  /**
   * Whether `pl` is a placement of the component edited everywhere on the page the canvas shows: in the page's own
   * tree, or in the shared header or footer the page shows.
   */
  function shownPlacement(pl: ElementRef | null | undefined): pl is ElementRef {
    const s = getState();
    const st = s.snapshot?.state;
    const dm = s.definitionMode;
    const page = st && s.pageId ? st.pages[s.pageId] : undefined;
    if (
      !pl ||
      !st ||
      !dm ||
      !page ||
      (pl.owner.kind === 'page'
        ? pl.owner.id !== page.id
        : pl.owner.kind !== 'shell' || !isShellPart(pl.owner.id) || !showsPart(page, pl.owner.id))
    )
      return false;
    const n = resolveRef(st, pl).node;
    return n?.kind === 'instance' && n.definitionId === dm.definitionId;
  }

  /**
   * Measure what the page shows for `descs`, in batches it answers (it reads at most 200 at a time); one it can't show
   * measures as nothing. Each batch's request goes in `requests`, for a drag that ends meanwhile to drop: its answer
   * then never comes.
   */
  function measureDescs(descs: BridgeDesc[], requests: string[]): Promise<Array<Measured | null>> {
    const out: Array<Measured | null> = descs.map(() => null);
    const starts: number[] = [];
    for (let i = 0; i < descs.length; i += 200) starts.push(i);
    return Promise.all(
      starts.map(
        (from) =>
          new Promise<void>((resolve) => {
            const batch = descs.slice(from, from + 200);
            const requestId = Math.random().toString(36).slice(2);
            requests.push(requestId);
            measureWaiters.current.set(requestId, (raw) => {
              measureWaiters.current.delete(requestId);
              const rects = measuredRects(raw, batch.length);
              batch.forEach((_, i) => (out[from + i] = rects?.[i] ?? null));
              resolve();
            });
            post('measure', {
              requestId,
              descs: batch.map((d) => ({ ctx: d.ctx, node: d.node, items: d.items, ...(d.slot !== undefined ? { slot: d.slot } : {}) }))
            });
          })
      )
    ).then(() => out);
  }

  /** Which way the siblings of `ref` sit on the page at the size being previewed; null when it has none to move among. */
  async function measureAxisFor(ref: ElementRef, requests: string[]): Promise<MoveAxis | null> {
    const opening = getState().snapshot?.workspaceKey;
    if (!opening) return null;
    // Wait for the preview of this project, letting a close or a different opening end the measurement.
    for (let i = 0; i < 6; i++) {
      const snap = getState().snapshot;
      if (snap?.workspaceKey !== opening || shownRevision.current >= snap.revision) break;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const snap = getState().snapshot;
    if (snap?.workspaceKey !== opening) return null;
    const t = structuralTarget(ref, { state: snap.state });
    const tree = t ? treeFor(snap.state, t.owner) : null;
    const info = tree && t ? findParent(tree, t.nodeId) : null;
    if (!t || !info || info.list.length < 2) return null;
    const itemPath = ref.itemPath;
    const descs = info.list.map(
      (id) =>
        descFor({ owner: t.owner, instancePath: [], nodeId: id, ...(itemPath?.length ? { itemPath } : {}) }) ?? {
          ctx: '',
          node: '',
          items: ''
        }
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const measured = await Promise.race([
        measureDescs(descs, requests),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 1500)))
      ]);
      return measured ? moveAxis(measured, info.index) : 'vertical';
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The part of the page the canvas shows now, in screen pixels (`view`) and from the frame's top left corner (`clip`),
   * and the canvas's own scrolling area (`scroller`), less its scrollbars. Null without a frame.
   */
  const shownFrame = () => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    const el = scrollRef.current;
    if (!wrap || !el) return null;
    const r = el.getBoundingClientRect();
    const scroller = {
      left: r.left + el.clientLeft,
      top: r.top + el.clientTop,
      right: r.left + el.clientLeft + el.clientWidth,
      bottom: r.top + el.clientTop + el.clientHeight
    };
    const view = {
      left: Math.max(wrap.left, scroller.left),
      top: Math.max(wrap.top, scroller.top),
      right: Math.min(wrap.right, scroller.right),
      bottom: Math.min(wrap.bottom, scroller.bottom)
    };
    return {
      wrap,
      scroller,
      view,
      clip: { left: view.left - wrap.left, top: view.top - wrap.top, right: view.right - wrap.left, bottom: view.bottom - wrap.top }
    };
  };

  /** Each site style's size as padding on the box `desc` finds (null where it has none), a percentage taken of the
   *  page, the box's width or height, or its container (`basis`); null when the page doesn't answer. */
  const measureSpace = (vars: string[], desc: BridgeDesc, basis: 'page' | 'box' | 'boxHeight' | 'parent' = 'page') =>
    new Promise<Array<number | null> | null>((resolve) => {
      const requestId = Math.random().toString(36).slice(2);
      measureWaiters.current.set(requestId, (raw) => resolve(spaceSizes(raw, vars.length)));
      post('measureSpace', { requestId, vars, desc, basis });
      setTimeout(() => {
        measureWaiters.current.delete(requestId);
        resolve(null);
      }, 1500);
    });

  /** Where a side of part `edge` of the placement `desc` finds stands at each of `values` of the variable `css`, set on
   *  part `owner`: tried on the page without painting (an edge handle's, lib/variable-edge.ts), first where it stands
   *  now. Null when the page doesn't answer, or is not the one asked. `weight`: how strong the placement's saved rule
   *  for the part is, to try each value as strong (runtime/bridge/spacing.js tryHandleEdge). */
  const tryEdge = (
    desc: BridgeDesc,
    owner: string,
    edge: string,
    css: string,
    values: number[],
    weight: { times: number; important: boolean }
  ) =>
    new Promise<Array<FrameRect | null> | null>((resolve) => {
      const requestId = Math.random().toString(36).slice(2);
      // The side as the page shows it, then at each value.
      measureWaiters.current.set(requestId, (raw) => resolve(triedRects(raw, values.length + 1)));
      post('tryEdge', { requestId, desc, owner, edge, css, values, weight });
      setTimeout(() => {
        measureWaiters.current.delete(requestId);
        resolve(null);
      }, 1500);
    });
  /** The elements the page shows for nodes of `owner`'s own tree (a drop's lists), and for a placement's empty slot (a
   *  slot key, see insert-drop) its placeholder; one that shows none named so. */
  const listDescs = (owner: OwnerRef, ids: string[]): BridgeDesc[] =>
    ids.map((id) => {
      const slot = slotOfKey(id);
      return (
        descFor(slot ? { owner, instancePath: [], nodeId: slot.parentId, slot: slot.slot } : { owner, instancePath: [], nodeId: id }) ?? {
          ctx: '',
          node: '',
          items: ''
        }
      );
    });

  return {
    placementRef,
    hoverPlacement,
    pick,
    descFor,
    studioClicked,
    pageRefFor,
    shownPlacement,
    measureDescs,
    measureAxisFor,
    shownFrame,
    measureSpace,
    tryEdge,
    listDescs
  };
}

export type PageMeasures = ReturnType<typeof usePageMeasures>;
