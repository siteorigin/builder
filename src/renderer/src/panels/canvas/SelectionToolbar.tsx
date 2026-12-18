import { partSource } from '../../lib/layout-parts';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { getState, useStore } from '../../store';
import { pageRoomShown } from '../../lib/page-room';
import { refKey } from '@shared/types';
import { itemStep } from '@shared/model';
import { downReveal, sidewaysReveal } from '../../lib/selection-view';
import { shownTop } from '../../lib/header-clip';
import { moveLayers, structuralTarget } from '../../lib/actions';
import { chromeLabel, kindIcon, siblings, stepKey, SelectionChip } from './SelectionChrome';
import { sourceWords } from './chromeBasis';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { OpenEdits } from './useOpenEdits';
import type { Drops } from './useDrops';
import type { FrameLayout } from './useFrameLayout';
import type { TextEditing } from './useTextEditing';
import type { SelectionMenu } from './selectionMenu';
import type { SelectionMoves } from './useSelectionMoves';
import type { FrameResize } from './useFrameResize';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { OverlayControls } from './overlayControls';
import type { StripLayout } from './stripLayout';
import type { HoverMarks } from './useHoverMarks';

/** The selection's toolbar, in the strip above the page. */
export function SelectionToolbar(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  edits: OpenEdits;
  drops: Drops;
  layout: FrameLayout;
  typing: TextEditing;
  menus: SelectionMenu;
  moves: SelectionMoves;
  resize: FrameResize;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  controls: OverlayControls;
  strip: StripLayout;
  hovers: HoverMarks;
}) {
  const { rects, pageHeight } = canvas.overlay;
  const { selection, state, definitionMode, templateMode } = canvas.site;
  const { canvasRef, post, scrollRef, wrapRef } = canvas.frame;
  const { descFor } = canvas.measures;
  const { moveAxisNow, menu, stepBlocked } = canvas.aids;
  const { editing } = canvas.edits;
  const { reorder, insertDrop, imageDrop } = canvas.drops;
  const { setChipW, setChipLeastW, editScope, frameH } = canvas.layout;
  const { announcedMove, typeHintShown, canEditTextFromChrome, startTextEditFromChrome } = canvas.typing;
  const { openContextMenu } = canvas.menus;
  const { onGrip, onStep } = canvas.moves;
  const { resizing } = canvas.resize;
  const { defRoot, selLabel, isPart, canMoveSelection, toBox, z, frameW } = canvas.basis;
  const { rectsFor } = canvas.hovers;
  const { firstSel, selBoxes, selRtl } = canvas.outlines;
  const { chipShown, boxSmall, selUseful, sideView, selHeaders } = canvas.controls;
  const { toolbarWidth, toolbarView, toolbarFrom } = canvas.strip;

  // Hide sidebar and fit page shown or ended (#6781) gives the canvas a new width, and often the page a new scale: once the
  // canvas's view has been measured at its new width, the selection it began with is scrolled to sideways the least that
  // shows it whole, as Show does (the page brings it into view down the page). Used once, moving or not, and dropped as
  // another is selected, as the author scrolls the canvas, or after a moment, so no later scroll of theirs is undone.
  // A zoom the author chooses in Edit (the Zoom menu, its keys, #6978) draws the page at another scale in the same
  // canvas: a selection that showed before it is kept in sight the same way, once the page has measured it in its frame
  // at the new height, sideways the least that shows it whole, and down the page the least that shows it again where the
  // frame, shorter in the page's pixels, cut it off at its foot. One that still shows leaves the view alone, one already
  // out of sight stays where the author left it, and the author's own scrolling of the page meanwhile ends it there.
  const roomOn = useStore(pageRoomShown);
  const zoomSetting = useStore((s) => s.zoom);
  const roomWas = useRef(roomOn);
  const zoomWas = useRef({ setting: zoomSetting, z });
  const usefulWas = useRef<string | null>(null);
  const sidewaysOwed = useRef<{
    until: number;
    viewWidth: number | null;
    key: string | null;
    asked: number;
    left?: number;
  } | null>(null);
  const selKey = selection ? refKey(selection) : null;
  const zoomed = zoomWas.current.setting !== zoomSetting && Math.abs(zoomWas.current.z - z) > 1e-6;
  if (zoomWas.current.setting !== zoomSetting || zoomWas.current.z !== z) zoomWas.current = { setting: zoomSetting, z };
  if (roomWas.current !== roomOn) {
    roomWas.current = roomOn;
    sidewaysOwed.current = { until: Date.now() + 1500, viewWidth: sideView.right - sideView.left, key: selKey, asked: Date.now() };
  } else if (zoomed && selKey && getState().mode === 'edit') {
    // Zoom stepped again before the last step's was used (a key held down): kept for the selection it was owed to,
    // which the step between may have drawn partly out of sight.
    const owed = sidewaysOwed.current;
    const stillOwed = !!owed && owed.viewWidth === null && owed.key === selKey && Date.now() <= owed.until;
    if (usefulWas.current === selKey || stillOwed)
      sidewaysOwed.current = { until: Date.now() + 1500, viewWidth: null, key: selKey, asked: stillOwed ? owed.asked : Date.now() };
  }
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const drop = () => {
      sidewaysOwed.current = null;
    };
    el.addEventListener('wheel', drop, { passive: true });
    el.addEventListener('pointerdown', drop, { passive: true });
    return () => {
      el.removeEventListener('wheel', drop);
      el.removeEventListener('pointerdown', drop);
    };
  }, [scrollRef]);
  useLayoutEffect(() => {
    // The selection, when it shows as this commit draws it: what a zoom after it keeps in sight.
    usefulWas.current = selKey && selUseful && getState().mode === 'edit' ? selKey : null;
    const owed = sidewaysOwed.current;
    if (!owed) return;
    const r = rects.selected[0];
    if (Date.now() > owed.until || owed.key !== selKey || (owed.viewWidth === null && getState().mode !== 'edit')) {
      sidewaysOwed.current = null;
      return;
    }
    if (owed.viewWidth !== null) {
      // The canvas not yet measured at its new width: the view is the one it had.
      if (!r || Math.abs(sideView.right - sideView.left - owed.viewWidth) < 1) return;
      sidewaysOwed.current = null;
      const el = scrollRef.current;
      const dx = el ? sidewaysReveal(toBox(r), sideView, selRtl) : 0;
      if (el && dx) el.scrollLeft += dx;
      return;
    }
    // The page laid out at the new height (a rule for a short window can move things across it too) and measured for
    // this selection: a report from before, or for the last one picked while a zoom key is held, is not where it is.
    const el = scrollRef.current;
    const wrap = wrapRef.current;
    if (!el || !wrap) return;
    // Where the zoom left the canvas across: scrolled since (a sideways gesture over the page, which the canvas never
    // hears), it stays where the author took it.
    owed.left ??= el.scrollLeft;
    if (!r || pageHeight === null || Math.abs(pageHeight - frameH) > 1) return;
    // The item of a repeated part included: the page names exactly what it measured.
    if (JSON.stringify(rectsFor.current.selected) !== JSON.stringify(descFor(selection))) return;
    sidewaysOwed.current = null;
    const b = toBox(r);
    // The canvas is laid out at the new scale, but its view may not be measured since: read as it is now.
    const left = el.scrollLeft - wrap.offsetLeft;
    const view = { left: Math.max(0, left), right: Math.min(frameW, left + el.clientWidth) };
    const dx = view.right > view.left && Math.abs(el.scrollLeft - owed.left) <= 1 ? sidewaysReveal(b, view, selRtl) : 0;
    if (dx) el.scrollLeft += dx;
    const roomTop = shownTop({ left: b.left, top: 0, width: b.width, height: 0 }, selHeaders);
    const dy = b.height ? downReveal(b, { top: roomTop, bottom: frameH * z }) : 0;
    // Not where the author has scrolled or clicked in the page since the zoom: the page stays where they have it.
    if (dy > 0) post('scrollBy', { y: dy / z, after: owed.asked });
  });

  return (
    <>
      {firstSel && selection && state && chipShown && !reorder && !insertDrop && !resizing && !imageDrop && (
        <SelectionChip
          box={firstSel}
          // Its stretch of the strip (toolbarWidth): short of the end the size styled alone keeps (scopeReserve),
          // which the toolbar stays clear of, stepping down to its compact forms where that leaves it too little.
          frameWidth={toolbarWidth}
          view={toolbarView}
          from={toolbarFrom}
          name={defRoot ? state.components[definitionMode!.definitionId].name : selLabel}
          icon={kindIcon(state, selection)}
          source={templateMode && !defRoot ? sourceWords(partSource(state, selection)) : null}
          quiet={boxSmall}
          parent={
            isPart && !definitionMode
              ? chromeLabel(state, {
                  owner: selection.owner,
                  instancePath: selection.instancePath.slice(0, -1),
                  nodeId: selection.instancePath[selection.instancePath.length - 1]
                })
              : null
          }
          repeats={selBoxes.length}
          item={itemStep(state, selection, templateMode ?? undefined)}
          repeatsLabel={selLabel ? `${selLabel.toLowerCase()}${/s$/.test(selLabel) ? '' : 's'}` : 'items'}
          sib={siblings(state, structuralTarget(selection))}
          axis={moveAxisNow}
          onWidth={setChipW}
          onLeast={setChipLeastW}
          onLostFocus={() => canvasRef.current?.focus({ preventScroll: true })}
          onMore={(el, focusLast) => openContextMenu(0, 0, selection, el, focusLast)}
          more={menu.triggerProps('chip')}
          onGrip={onGrip}
          canMove={canMoveSelection}
          // Dragged from where it shows: one with no box of its own on the page has nowhere to drag from (#4515).
          gripless={!!rects.selected[0]?.anchor}
          editing={editing}
          editScope={editScope}
          onDone={() => post('commitTextEdit')}
          onMove={(dir) => void announcedMove(() => moveLayers(dir))}
          onStep={onStep}
          stepBlocked={stepBlocked && stepBlocked.key === stepKey(getState()) ? stepBlocked : null}
          typeHint={typeHintShown}
          onEditText={canEditTextFromChrome(selection) ? () => startTextEditFromChrome(selection) : null}
          onReveal={
            selUseful
              ? null
              : () => {
                  // Panned out of sight sideways, the canvas scrolls back the least that shows it whole; the page
                  // then brings it into view down the page, where it was not already.
                  const r = rects.selected[0];
                  const el = scrollRef.current;
                  const dx = r && el ? sidewaysReveal(toBox(r), sideView, selRtl) : 0;
                  if (el && dx) el.scrollLeft += dx;
                  // Asked for in so many words: one too tall to show whole shows from its top, under the header.
                  const desc = descFor(selection);
                  if (desc) post('scrollTo', { desc, show: true });
                }
          }
        />
      )}
    </>
  );
}
