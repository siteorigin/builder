import { commentModeOn, trackedPins } from '../../lib/comment-pins';
import { useRef } from 'react';
import { handlesTarget } from '../../lib/spacing-drag';
import { handleRowsMeasure, handlesMeasure, selectedHandles } from '../../lib/variable-split';
import { chosenReach } from '../../lib/item-reach';
import { currentScrollMotionJump, type ScrollMotionJump } from '../../lib/scroll-motion-preview';
import { MOTION_MARK_KEY } from './MotionMark';
import { levelScopeKey } from '../../lib/level-scope';
import { treeFor, designCtx, refFromDesc, studioDesignCtx, type BridgeDesc } from '@shared/model';
import { type ElementRef, type OwnerRef, refKey, sameRef } from '@shared/types';
import { framedKey, getOverlay, getState, setOverlay } from '../../store';
import { descOrNull } from '../../lib/payload';
import { samePath } from '../../lib/frame-nav';
import { revealTarget, sameTarget, typedTarget, type RevealTarget } from '../../lib/reveal';
import { cursorsNow, marksNow, trackedCursors, trackedOwnChat, trackedMarks } from '../CanvasMarks';
import { presenceOf } from '../../lib/live-host';
import { sharedSelection } from '../../lib/live-session';
import { cursorChat, cursorOffPage, cursorPlace, shareCursor, sharesCursor } from '../../lib/live-cursor';
import { openMenus } from '../../components/ui';
import { addPoints } from '../../lib/inline-insert';
import { templateOwner } from '@shared/template-view';
import { perfMark, perfOn } from '../../lib/perf';
import { inlineEdit } from './inline-edit-state';
import { shownStylePart } from './useHoverMarks';
import { shownSlotsOf, slotRegionKey, regionIndexes, shownEnd } from './slotRegion';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { HoverMarks } from './useHoverMarks';

/** A scroll motion jump the page answered with a place it scrolled to (#5936): its container is marked there. */
export const shownJump = (j: ScrollMotionJump | null): boolean =>
  !!j && (j.status === 'reached' || j.status === 'clamped' || j.status === 'moved') && typeof j.progress === 'number';

/** What the page is told to keep measured and marked, as the editor has it now. */
export function usePageTracking(canvas: { frame: FrameSession; measures: PageMeasures; hovers: HoverMarks }) {
  const { frameAt, nav, post, wrapRef } = canvas.frame;
  const { pick, hoverPlacement, descFor, pageRefFor } = canvas.measures;
  const { hoverChain, shownHover, canvasHover, overTag, heldHover, hoverTimed, rectsFor } = canvas.hovers;

  /** The list item the page was last asked to reveal (see syncReveal). */
  const sentReveal = useRef<RevealTarget | null>(null);
  /** The typed text the page was last asked to show (see syncTypedText). */
  const sentTyped = useRef('null');
  /** The selected element's padding, border and margin as the page last reported them (the overlay's `spacing`, for its
   *  spacing handles), as JSON: a report that says the same again changes nothing. */
  const spacingSeen = useRef('null');

  /**
   * The page reported where the pointer is (#4645): told to the others in the live session as a place on the page the
   * canvas shows, and on the element there the editor names under it, when the others can be shown it; or, when the
   * pointer left the page, or the frame shows another place than the editor's, taken off their canvases.
   */
  function shareCursorAt(p: Record<string, unknown>) {
    const s = getState();
    const st = s.snapshot?.state;
    const place = cursorPlace(s);
    // Only from a page the editor knows the frame is on, with no other on its way: a move still reported from the page
    // being left is never shown on the next.
    const onPlace = frameAt.current !== null && !nav.current.request && marksOnFrame();
    if (p.gone === true && st && place !== null && onPlace) return cursorOffPage();
    if (!st || p.gone === true || place === null || !onPlace) return shareCursor(null);
    const share = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);
    const page = p.page as { x?: unknown; y?: unknown } | null;
    const px = share(page?.x);
    const py = share(page?.y);
    // A report the page could not have made (no point on it, or no time it was made) is not passed on.
    if (px === null || py === null || typeof p.at !== 'number' || !Number.isFinite(p.at)) return;
    const t = p.target as { desc?: unknown; x?: unknown; y?: unknown } | null;
    const desc = t ? descOrNull(t.desc) : null;
    let ref: ElementRef | null = null;
    try {
      ref = desc ? sharedSelection(refFromDesc(st, desc), presenceOf(s).pageId) : null;
    } catch {
      ref = null;
    }
    const tx = share(t?.x);
    const ty = share(t?.y);
    // Where it is in the frame's window, for a remark opened beside it (#4646).
    const c = p.client as { x?: unknown; y?: unknown } | null;
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    shareCursor(
      { previewPath: place, page: { x: px, y: py }, target: ref && tx !== null && ty !== null ? { ref, x: tx, y: ty } : null },
      p.at,
      c && finite(c.x) && finite(c.y) ? { x: c.x, y: c.y } : null
    );
  }

  /** Hover previews what a click would select: the same resolution as a click, against the current
   *  selection. Nothing while previewing, editing text, reordering or with a menu open. */
  function resolveHover() {
    const s = getState();
    const st = s.snapshot?.state;
    const chain = hoverChain.current;
    const next = st && chain?.length && s.mode === 'edit' && !inlineEdit.active && !openMenus.count ? pick(chain, false, true) : null;
    if (!sameRef(next, getOverlay().hover)) setOverlay({ hover: next });
    // The same node of a component, now under the pointer in another of its placements.
    else if (next && hoverPlacement.current !== shownHover.current) syncTrack();
    shownHover.current = hoverPlacement.current;
    canvasHover.current = next;
  }

  /**
   * The pointer has left the hover's name or Add button. A hover kept while it rested there ends now: the page has
   * already said the pointer left it, and says nothing more if it comes back to the same element or to none, so the
   * hover would otherwise outlive the pointer, or lose its outline while the pointer is back on it. Back on the page, the
   * page reports what it is over again.
   */
  function leaveHoverChrome(e: React.PointerEvent) {
    // Straight onto another of them (two Add buttons of a short section): the hover is still being rested on.
    if (e.relatedTarget instanceof Element && e.relatedTarget.closest('.ov-label.outside, .ov-add')) return;
    overTag.current = false;
    if (!heldHover.current) return;
    heldHover.current = false;
    hoverChain.current = null;
    const was = getOverlay().hover;
    if (was && sameRef(was, canvasHover.current)) setOverlay({ hover: null });
    canvasHover.current = null;
  }

  /**
   * Whether the frame shows the place the others' marks are for (#768): the editor's page, not another the frame has
   * gone on to (a link followed in Preview, a page not found), whose boxes would put them on something else.
   */
  function marksOnFrame(): boolean {
    const at = presenceOf(getState()).previewPath;
    const shown = frameAt.current;
    // The page reports its path decoded (readablePath in the bridge), the editor's place is URL-encoded: both are read decoded.
    const plain = (path: string) => {
      const bare = path.split('?', 1)[0];
      try {
        return decodeURI(bare);
      } catch {
        return bare;
      }
    };
    return !at || !shown || samePath(plain(at), plain(shown));
  }

  function syncTrack() {
    const s = getState();
    const st = s.snapshot?.state;
    if (!st) return;
    // With timing marks on, the page times its measuring too (the `canvas` scenario).
    const part = shownStylePart(s);
    const sizing = s.selection ? handlesTarget(st, s.selection, chosenReach) : null;
    // The handles its code component declares on its parts (shared/part-variables.ts), whose parts are measured.
    const splits = s.selection && s.mode === 'edit' ? selectedHandles(st, s.selection) : null;
    const selected = descFor(s.selection);
    post('track', {
      selected,
      ...(part ? { part } : {}),
      // A size handle's drag on a list's item changes every item, unless that item alone is chosen: the page tries it so.
      ...(sizing?.everyItem ? { sizeEvery: true } : {}),
      // A code placement's part is measured for its handles only where it declares a size or spacing of its own (#4900).
      ...((sizing || splits) && selected?.part ? { handlesPart: true } : {}),
      ...(splits ? { handleParts: handlesMeasure(splits.def, splits.handles) } : {}),
      // Its splits between two parts repeated for each item of a list (#5623), each measured in one row: the item selected,
      // where a part of the same list is, else the first row showing both.
      ...(splits
        ? {
            handleRows: handleRowsMeasure(
              splits.def,
              splits.handles,
              s.selection?.instancePath.length ? s.selection.partId : undefined,
              selected?.partItem
            )
          }
        : {}),
      hovered: descFor(getOverlay().hover, hoverPlacement.current),
      slots: trackedSlots(),
      // The part whose picture is framed first, so the page's limit on marks only ever leaves out a live one.
      marks: [
        ...(s.framedPart ? [{ key: framedKey(s.framedPart), desc: descFor(s.framedPart), point: null }] : []),
        ...trackedMarks(st, marksNow(s).marks),
        ...trackedCursors(st, cursorsNow(s)),
        // This app's own cursor chat (#4646), where `/` was pressed: placed as the others are shown it.
        ...trackedOwnChat(st, cursorChat()),
        // The comment pins shown (#4547), each on its element: after the others', whose room on the page they never take.
        ...trackedPins(s),
        // The container a scroll motion jump left the page at (#5936), measured where it rests as well.
        ...(shownJump(currentScrollMotionJump()) && s.selection
          ? [{ key: MOTION_MARK_KEY, desc: descFor(s.selection), point: null, motion: true }]
          : []),
        // The headings a section's Heading level sets (#6256), while it is in view in Headings or the Inspector.
        ...(s.mode === 'edit' ? getOverlay().levelScope.map((ref, i) => ({ key: levelScopeKey(i), desc: descFor(ref), point: null })) : []),
        // The slot a Layers row points at (#6066), by what it holds: last, as it is the editor's own and always shown.
        ...trackedSlotRegion()
      ],
      // Whether the page reports the pointer, for the others in a live session to see (#4645).
      cursor: sharesCursor(s),
      // Comment pin mode (#4547): a click drops a pin instead of selecting.
      comment: commentModeOn(s),
      ...(perfOn ? { timed: true } : {})
    });
  }

  /**
   * The slot whose region the page shows (#6066): the one whose row in Layers the pointer is over, else the one picked
   * there for Insert. Each layer it holds is measured with the marks, so the region follows the page as it scrolls, or
   * while it is empty its placeholder. Only while editing the page or layout itself.
   */
  function trackedSlotRegion(): Array<{ key: string; desc: BridgeDesc; point: null }> {
    const s = getState();
    const st = s.snapshot?.state;
    const shown = shownSlotsOf(getOverlay().slotHover, s.slotTarget, s.selection, s.mode, !!s.definitionMode);
    return [shown.picked, shown.hover].flatMap((t) => {
      const n = st && t ? treeFor(st, t.owner)?.nodes[t.parentId] : undefined;
      if (!t || n?.kind !== 'instance') return [];
      const key = slotRegionKey(t);
      const ids = n.slots?.[t.slot] ?? [];
      if (!ids.length) {
        const desc = descFor({ owner: t.owner, instancePath: [], nodeId: t.parentId, slot: t.slot });
        return desc ? [{ key: `${key}empty`, desc, point: null }] : [];
      }
      return regionIndexes(ids.length, st ? shownEnd(st, t.owner, ids, s.viewport) : ids.length - 1).flatMap((i) => {
        const desc = descFor({ owner: t.owner, instancePath: [], nodeId: ids[i] });
        return desc ? [{ key: `${key}${i}`, desc, point: null }] : [];
      });
    });
  }

  /** The empty slots of the selected placement whose Add buttons are drawn on their own boxes (#657), for the page to
   *  measure with the selection's outline. */
  function trackedSlots(): BridgeDesc[] {
    const s = getState();
    const st = s.snapshot?.state;
    const owner: OwnerRef | null = s.templateMode ? templateOwner(s.templateMode) : s.pageId ? { kind: 'page', id: s.pageId } : null;
    if (!st || !owner || !s.selection || s.definitionMode) return [];
    const sel = s.selection;
    return addPoints(st, owner, sel)
      .filter((p) => p.onSlot)
      .flatMap((p) => descFor({ ...sel, slot: p.slot }) ?? []);
  }

  // With timing marks on: the first commit that draws the hovered element's outline where the page measured it for that
  // element, marked once the frame it is in is painted (the `canvas` scenario).
  function markHoverOutlined() {
    const timed = hoverTimed.current;
    if (!perfOn || !timed) return;
    const now = getOverlay().hover;
    if (!now || refKey(now) !== timed.key) return void (hoverTimed.current = null);
    const want = descFor(now, hoverPlacement.current);
    const got = rectsFor.current.hovered;
    if (
      !want ||
      !got ||
      got.ctx !== want.ctx ||
      got.node !== want.node ||
      (got.items || '') !== (want.items || '') ||
      (got.part || '') !== (want.part || '') ||
      got.slot !== want.slot
    )
      return;
    if (!wrapRef.current?.querySelector('.ov-hover')) return;
    hoverTimed.current = null;
    requestAnimationFrame(() => perfMark('canvas.hoverOutlined', { movedAt: timed.at }));
  }

  /**
   * The list item open in the inspector, revealed on the page while it is edited (see lib/reveal): only while
   * editing, with the inspector in view. The page is told only when that changes.
   */
  function syncReveal() {
    const s = getState();
    const st = s.snapshot?.state;
    const r = s.revealedItem;
    const dm = s.definitionMode;
    const shown = !!st && !!r && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const at = shown && !dm?.studio ? pageRefFor(r.ref) : null;
    const ctx = !shown
      ? undefined
      : dm?.studio
        ? (studioDesignCtx(st, dm.definitionId, r.ref) ?? undefined)
        : at
          ? designCtx(st, at)
          : undefined;
    const target = st && r && ctx ? revealTarget(st, r, ctx) : null;
    if (sameTarget(target, sentReveal.current)) return;
    sentReveal.current = target;
    post('reveal', { target });
  }

  /** Text being typed in the Inspector for a code placement, shown on the page under the same terms as a list item. */
  function syncTypedText() {
    const s = getState();
    const typed = s.typedText;
    const shown = !!typed && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const desc = shown ? descFor(typed.ref) : null;
    const target = typed && desc ? typedTarget(typed, desc) : null;
    const key = JSON.stringify(target);
    if (key === sentTyped.current) return;
    sentTyped.current = key;
    post('typedText', { target });
  }

  /**
   * The hover, focus or pressed state the Inspector edits, shown on the selected element (or the part of it being
   * styled) so its changes can be seen without the pointer on the page: only while editing, with the inspector in
   * view. Anything else (Default, Preview, another selection, the inspector closed) clears it.
   */
  function syncForcedState() {
    const s = getState();
    const shown = !!s.styleState && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect';
    const desc = shown ? descFor(s.selection) : null;
    post('forceState', desc ? { state: s.styleState, desc, part: s.styleStatePart } : { state: null });
  }

  return {
    sentReveal,
    sentTyped,
    spacingSeen,
    shareCursorAt,
    resolveHover,
    leaveHoverChrome,
    marksOnFrame,
    syncTrack,
    markHoverOutlined,
    syncReveal,
    syncTypedText,
    syncForcedState
  };
}

export type PageTracking = ReturnType<typeof usePageTracking>;
