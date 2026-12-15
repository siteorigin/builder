import { partSource } from '../../lib/layout-parts';
import { Sparkles } from 'lucide-react';
import { findParent } from '@engine/tree';
import { presetForWidth, scopeForWidth } from '@shared/styles';
import { firstWords } from './MotionMark';
import { isScrollMotion } from '@shared/scroll-motion';
import { treeFor, inDefinition, resolveRef, type BridgeDesc } from '@shared/model';
import { type ElementRef, type OwnerRef, isContainerScope, refKey } from '@shared/types';
import type { Rect } from '../../store';
import { dropLineBox, type EdgeView } from '../../lib/edge-scroll';
import { writePageWithAi, structuralTarget } from '../../lib/actions';
import { structuralLockWhy } from '../../lib/locks';
import { Tooltip } from '../../components/Tooltip';
import { templateOwner } from '@shared/template-view';
import { aiRunning } from '../../lib/blocked';
import { contentMode } from '../../lib/content-mode';
import { chromeLabel, wrapLabel } from './SelectionChrome';
import { columnGridLayout } from '../../lib/column-grid';
import type { CanvasSite } from './useCanvasSite';
import type { AiAtWork } from './useAiAtWork';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { OpenEdits } from './useOpenEdits';
import type { ArrivalCue } from './useArrivalCue';
import type { Drops } from './useDrops';
import type { CanvasPane } from './useCanvasSize';
import type { FrameLayout } from './useFrameLayout';
import type { ColumnGrid } from './useColumnGrid';
import type { TrackingUpdates } from './useTrackingUpdates';
import type { FrameResize } from './useFrameResize';
import type { FirstPage } from './useFirstPage';
import type { PageIssue } from './pageIssue';

/** What the chip and the hover label say of a part of a collection's layout that shows the entry: "from post". */
export function sourceWords(source: ReturnType<typeof partSource>): { short: string; full: string } | null {
  return source && source !== 'fixed' ? source : null;
}

/**
 * What the marks over the page are drawn by, from one render of the canvas: its scale, the selection's kind, what
 * a drag is showing.
 */
export function chromeBasis(canvas: {
  site: CanvasSite;
  ai: AiAtWork;
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  edits: OpenEdits;
  cues: ArrivalCue;
  drops: Drops;
  pane: CanvasPane;
  layout: FrameLayout;
  grid: ColumnGrid;
  updates: TrackingUpdates;
  resize: FrameResize;
  firstPage: FirstPage;
  issue: PageIssue;
}) {
  const { viewport, selection, snapshot, definitionMode, state, templateMode, pageId, mode, frameReady, stylesOpen, styleScope } =
    canvas.site;
  const { runStatus, turnOpen, writesWithAi } = canvas.ai;
  const { dpr } = canvas.frame;
  const { descFor } = canvas.measures;
  const { menu } = canvas.aids;
  const { editing } = canvas.edits;
  const { arrival } = canvas.cues;
  const { reorder, insertDrop, dragging, treeMark, treeDrop, imageDrop } = canvas.drops;
  const { zoom } = canvas.pane;
  const { frameH } = canvas.layout;
  const { gridWanted, gridSizes, gridSettings } = canvas.grid;
  const { jumpShown } = canvas.updates;
  const { resizing } = canvas.resize;
  const { keptShown, outlined } = canvas.firstPage;
  const { staleFrame } = canvas.issue;

  const z = zoom;
  const frameW = viewport * z;
  // Edges land on device pixels, so a 1px keyline at a fractional zoom is one crisp pixel, not two faint ones.
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  // The scroll motion of the container a jump was made to, read as the project has it now.
  const jumpMotion = (() => {
    if (!jumpShown || !selection || !snapshot?.state || selection.owner.kind !== 'page') return undefined;
    const page = snapshot.state.pages[selection.owner.id];
    const n = page && Object.hasOwn(page.nodes, selection.nodeId) ? page.nodes[selection.nodeId] : undefined;
    return n?.kind === 'element' && isScrollMotion(n.scrollMotion) ? n.scrollMotion : undefined;
  })();
  const jumpExcerpt =
    jumpMotion && selection && snapshot?.state.pages[selection.owner.id]
      ? firstWords(snapshot.state.pages[selection.owner.id].nodes, selection.nodeId)
      : undefined;
  const toBox = (r: Rect) => {
    const left = snap(r.x * z);
    const top = snap(r.y * z);
    return { left, top, width: snap((r.x + r.width) * z) - left, height: snap((r.y + r.height) * z) - top };
  };
  // The drop line keeps the same weight at any zoom (see dropLineBox), inside the part of the page the canvas shows
  // (`clip`, from the drag; the whole frame without one), so the place a drop takes is always seen (#904).
  const dropBox = (r: Rect, clip?: EdgeView | null) =>
    dropLineBox(toBox(r), clip ?? { left: 0, top: 0, right: frameW, bottom: frameH * z }, snap);
  // Text and other small parts get a few pixels of breathing room, so the outline (drawn inside its box) never
  // touches the glyphs. While editing everywhere, the component's own nodes are its parts; its root stands for
  // the whole design.
  const inDef = !!definitionMode && inDefinition(selection, definitionMode.definitionId);
  const defRoot =
    inDef && !selection!.instancePath.length && state?.components[definitionMode!.definitionId]?.tree?.rootIds[0] === selection!.nodeId;
  const isPart = !!selection?.instancePath.length || (inDef && !defRoot);
  // Text and links placed straight on the page get the same room as parts: the ring is drawn inside the box.
  const textKind = (ref: ElementRef | null) => !!ref && !!state && ['text', 'link'].includes(resolveRef(state, ref).node?.kind ?? '');
  const pad = isPart || textKind(selection) ? 6 : 0;
  // Text being typed in has its box only as wide as its ring (drawn inside, see Canvas.css): the ring keeps off the
  // words and the caret, and reaches no further onto the text beside it, such as an eyebrow set close above a heading
  // (#3768).
  const selPad = editing && pad ? 5 : pad;
  const selLabel = selection && state ? chromeLabel(state, selection) : '';
  // A part of a collection's layout that shows the entry says so on hover too, before it is selected (#5922).
  const hoverLabel = (st: Parameters<typeof chromeLabel>[0], h: ElementRef) => {
    const from = templateMode ? sourceWords(partSource(st, h)) : null;
    return from ? `${chromeLabel(st, h)} ${from.short}` : chromeLabel(st, h);
  };
  // Only on the inserted element's own outline, and not once it is being moved or its text typed.
  const arriving = !!arrival && !!selection && arrival.key === refKey(selection) && !reorder && !editing;
  // Spacing handles sit on the selected box itself (not its outline's breathing room), while editing and not while
  // text is being typed, a block moved, the page resized or a component's design edited everywhere.
  const spaceDesc = selection ? descFor(selection) : null;
  // The canvas's Add buttons (#387), on the box of the selection and of what is hovered, each only on a box the page
  // measured for it (one copy: a repeated item's place would be every item's). Below one section and above the next
  // are one place, drawn once, the selection's first. While a list is open, only its own button is drawn, where it was.
  const addOwner: OwnerRef | null = templateMode ? templateOwner(templateMode) : pageId ? { kind: 'page', id: pageId } : null;
  // Whether the grip can drag the selection to another place on the page (see startMoveDrag): an element of the page's
  // own tree, inside a section, as the page shows it once.
  const canMoveSelection = (() => {
    const t =
      state &&
      mode === 'edit' &&
      !definitionMode &&
      !snapshot?.readOnly &&
      !snapshot?.aiBusy &&
      addOwner &&
      selection &&
      !selection.itemPath?.length &&
      !selection.instancePath.length
        ? structuralTarget(selection, { state })
        : null;
    if (!t || t.owner.kind !== addOwner!.kind || t.owner.id !== addOwner!.id || structuralLockWhy(state!, t)) return false;
    const tree = treeFor(state!, t.owner);
    return !!tree && !!findParent(tree, t.nodeId)?.parentId;
  })();
  // Content mode (#2403) adds nothing to a page: how it is arranged is protected.
  const addReady =
    mode === 'edit' &&
    !!state &&
    !!addOwner &&
    frameReady &&
    !staleFrame &&
    !stylesOpen &&
    !definitionMode &&
    !editing &&
    !reorder &&
    !resizing &&
    !insertDrop &&
    !dragging &&
    !snapshot?.readOnly &&
    !snapshot?.aiBusy &&
    !menu.isOpen &&
    !contentMode(snapshot);
  const measuredFor = (a: BridgeDesc | null, b: BridgeDesc | null) =>
    !!a &&
    !!b &&
    a.ctx === b.ctx &&
    a.node === b.node &&
    (a.items || '') === (b.items || '') &&
    (a.part || '') === (b.part || '') &&
    a.slot === b.slot;
  const device = viewport < 768 ? 'Phone' : viewport < 1024 ? 'Tablet' : 'Desktop';
  const scalePct = Math.round(z * 100);
  const customWidth = presetForWidth(viewport) === null;
  const fullLabel = (
    <>
      <b>{viewport}</b>&nbsp;px, {device.toLowerCase()}
      {scalePct !== 100 && `, ${scalePct}% zoom`}
    </>
  );
  const noteLabel = <>{device}</>;
  // One screen size styled alone (the preview size chose it): changes made on the canvas reach that size only. The
  // Inspector's Style jump says so while it shows; with it hidden the strip does, where the width label stands. Site
  // styles never follow that size (#5909): while their panel shows over a preview of one size, the strip says they
  // change every size instead, in Preview too, where the panel still edits. The size itself is kept, for the Inspector
  // to go back to.
  const sizeStyled = mode === 'edit' && styleScope !== 'base' && !isContainerScope(styleScope);
  const siteStyled = stylesOpen && (sizeStyled || scopeForWidth(viewport) !== 'desktop');
  const styledWords = styleScope === 'wide' ? 'wide screens' : `${styleScope}s`;
  const scopeLabel = siteStyled ? 'Site styles change every size' : sizeStyled ? `Styling ${styledWords} only` : null;
  const scopeTip = siteStyled
    ? 'Changes in Site styles reach every screen size, not only the one previewed'
    : `Style changes go to ${styledWords} only, as the preview size chose`;
  // While the AI works, the page's copy waits: a question it asks would take over the message box, and the copy would
  // become the answer. A project open read-only takes no AI edits.
  const aiWorking = !!runStatus || turnOpen;
  const writeWithAi = (className: string) =>
    snapshot?.readOnly || !writesWithAi ? null : (
      <Tooltip
        state={
          aiWorking || runStatus === 'awaiting-input'
            ? aiRunning(runStatus, 'use this')
            : 'Opens the AI panel to paste copy for this page or describe what goes on it'
        }
      >
        <button className={className} disabled={aiWorking} onClick={() => pageId && writePageWithAi(pageId)}>
          <Sparkles /> <span>Write with AI</span>
        </button>
      </Tooltip>
    );
  // The strip offers the first steps when there is no room for the card, or on a page that has only its title.
  // What the page measured for the place a drag over Layers points at, while it still does (#4655).
  const treeShown = treeMark && treeDrop && treeMark.for === treeDrop ? treeMark : null;
  // Where a drag of something new would go between content, the same for a tile from Insert and an image from Assets.
  const between =
    insertDrop ??
    (imageDrop && {
      outline: imageDrop.list,
      line: imageDrop.line,
      refused: imageDrop.refused,
      closed: imageDrop.closed,
      surfaces: imageDrop.surfaces,
      clip: imageDrop.clip
    });
  /** Where a refusal's reason hangs (#652): from the top edge of the place it is about, outside it, so what the pointer
   *  carries (below and right of the pointer, inside the place) never covers it; below the place where the shown page
   *  has no room above it, and just inside the top of the part of the place that shows where it has room for neither.
   *  It starts at the place's start, or ends at its end where the shown page's edge is nearer, so it stays on screen
   *  however narrow the place; it is measured in its own type, and past about 400px, or the page's width, it wraps. */
  const reasonAt = (
    b: { left: number; top: number; width: number; height: number },
    text: string,
    clip?: EdgeView | null
  ): { style: React.CSSProperties; edge: 'above' | 'below' | 'inside' } => {
    const view = clip ?? { left: 0, top: 0, right: frameW, bottom: frameH * z };
    // The tag's glyph, gap and padding take 32px, each line 16px and its padding 6px; it stands 5px off the place.
    const most = Math.min(Math.max(b.width - 12, 400), view.right - view.left - 8);
    const wrapped = wrapLabel(text, most - 32);
    const width = Math.ceil(wrapped.widest) + 34;
    const need = wrapped.lines * 16 + 6 + 5 + 4;
    const edge = b.top - view.top >= need ? 'above' : view.bottom - (b.top + b.height) >= need ? 'below' : 'inside';
    const inset = edge === 'inside' ? 6 : 0;
    const top = edge === 'above' ? b.top : edge === 'below' ? b.top + b.height + 5 : Math.max(b.top, view.top) + inset;
    const left =
      b.left + inset + width <= view.right - 4
        ? Math.max(view.left + 4, b.left + inset)
        : Math.max(view.left + 4, Math.min(b.left + b.width - inset, view.right - 4) - width);
    return { edge, style: { top, left, width } };
  };
  // The empty slot under the pointer, among those lit, takes the place's filled name tag.
  const sameBox = (a: Rect | null | undefined, b: Rect) =>
    !!a && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
  // The shared header or footer selected turns the canvas's marks green; placing something new on the page, which the
  // selection steps aside for, keeps the page's blue.
  const selShared = selection?.owner.kind === 'shell' && !definitionMode && !(insertDrop && !insertDrop.moving) && !imageDrop;
  // The column grid as the page's sizes lay it out at the frame's width (#4514). Sizes the page measured at another width
  // (it has not caught up with a new preview width yet) are not drawn, except while the frame is being dragged wider or
  // narrower, when they are a frame behind at most. Never over a page that is opening or the picture standing in for one.
  const gridLayout =
    gridWanted && gridSizes && !staleFrame && !keptShown && !outlined && (!!resizing || Math.round(gridSizes.width) === viewport)
      ? columnGridLayout(viewport, gridSettings, gridSizes)
      : null;

  return {
    z,
    frameW,
    snap,
    jumpMotion,
    jumpExcerpt,
    toBox,
    dropBox,
    defRoot,
    isPart,
    textKind,
    pad,
    selPad,
    selLabel,
    hoverLabel,
    arriving,
    spaceDesc,
    addOwner,
    canMoveSelection,
    addReady,
    measuredFor,
    scalePct,
    customWidth,
    fullLabel,
    noteLabel,
    scopeLabel,
    scopeTip,
    writeWithAi,
    treeShown,
    between,
    reasonAt,
    sameBox,
    selShared,
    gridLayout
  };
}

export type ChromeBasis = ReturnType<typeof chromeBasis>;
