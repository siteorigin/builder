import { refKey, sameRef } from '@shared/types';
import { stylePartKey, type Rect } from '../../store';
import { inDefinition, resolveRef } from '@shared/model';
import { pastPageSides, thinOutline } from '../../lib/thin-outline';
import type { AddBox } from '../../lib/add-place';
import { hairlineBox } from './hairline';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { OpenEdits } from './useOpenEdits';
import type { HoverMarks } from './useHoverMarks';
import type { Drops } from './useDrops';
import type { FrameLayout } from './useFrameLayout';
import type { OutlineGhost } from './useOutlineGhost';
import type { FrameResize } from './useFrameResize';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';

/** The outlines of the selection and the hover, from where the page last said they are. */
export function overlayOutlines(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  edits: OpenEdits;
  hovers: HoverMarks;
  drops: Drops;
  layout: FrameLayout;
  ghost: OutlineGhost;
  resize: FrameResize;
  issue: PageIssue;
  basis: ChromeBasis;
}) {
  const { spacing, empty: emptyArea, rects, hover, stylePart } = canvas.overlay;
  const { pageId, mode, stylesOpen, viewport, definitionMode, state, selection } = canvas.site;
  const { dpr } = canvas.frame;
  const { descFor } = canvas.measures;
  const { menu } = canvas.aids;
  const { editing } = canvas.edits;
  const { hoverChain, stylePartShown } = canvas.hovers;
  const { reorder, dragging, insertDrop, imageDrop, adding } = canvas.drops;
  const { emptyRoom, emptyCardH, frameH } = canvas.layout;
  const { ghostKey, paged } = canvas.ghost;
  const { resizing } = canvas.resize;
  const { staleFrame } = canvas.issue;
  const { spaceDesc, z, toBox, frameW, snap, defRoot, selPad, textKind, arriving, pad } = canvas.basis;

  // The page's report must be for this selection: one from before it changed measured something else. A code
  // component's marked part is measured only where it declares a size or spacing of its own (#4900), and a report for
  // its placement, another part or another item of it is never one for the part.
  const spaceFor =
    !!spacing &&
    !!spaceDesc &&
    spaceDesc.slot === undefined &&
    spacing.desc.ctx === spaceDesc.ctx &&
    spacing.desc.node === spaceDesc.node &&
    spacing.desc.items === spaceDesc.items &&
    (spacing.desc.part ?? '') === (spaceDesc.part ?? '') &&
    (spacing.desc.partItem ?? '') === (spaceDesc.partItem ?? '');
  // The selection's own writing direction, from the page's report for it: its inside + goes in the trailing corner.
  const selRtl = spaceFor && !!spacing?.rtl;
  // Where the card goes, in page pixels: at the top of the empty page's room, below a header that covers its start,
  // with 24px above and below it (EmptyPageCard). Where the room or the frame is too short for it (scrolled away, a
  // low window), the strip says it instead.
  const emptyAt = emptyArea && emptyArea.key === pageId ? Math.max(emptyArea.top, emptyArea.headerBottom) : null;
  // The room counts as the size asked for until the page reports it, so a change of zoom never swaps the card (and
  // the focus on its buttons) for the strip while the page catches up.
  const emptyEnd = emptyArea ? emptyArea.top + Math.max(emptyArea.height, emptyRoom) : 0;
  const emptyFits = emptyAt !== null && emptyAt * z + 48 + emptyCardH <= frameH * z && 48 + emptyCardH <= (emptyEnd - emptyAt) * z + 1;
  // While another page opens, what is outlined belongs to the page that is leaving: nothing is drawn on it.
  // A design's root no taller than a line or two of text (a note, a caption) is outlined a few pixels out, as its parts
  // are, so the ring drawn inside it never runs through its words: each edge on its own, between its words and those
  // of what is above and below it, and onto the pasteboard at the page's edge (lib/thin-outline). The page reports the
  // words of the first selected box, and of the hovered one; another copy keeps clear of its own box alone. A taller
  // root keeps its ring inside, as a placement does.
  const selWords = (rects.selWithin ?? []).map(toBox);
  const selNear = (rects.selNearby ?? []).map(toBox);
  // The text the selection's margin handles keep off (#6725), measured further out.
  const marginNear = (rects.marginNearby ?? []).map(toBox);
  const thinSel = (b: AddBox, i: number) => thinOutline(b, i ? [] : selWords, i ? [] : selNear, frameW, snap);
  const selBoxes =
    mode === 'edit' && !stylesOpen && !staleFrame
      ? rects.selected
          .map(toBox)
          .map((b, i) =>
            defRoot && !selPad
              ? thinSel(b, i).box
              : { left: b.left - selPad, top: b.top - selPad, width: b.width + selPad * 2, height: b.height + selPad * 2 }
          )
      : [];
  // A selected element with no height or no width (an empty container, a wrapper with nothing in it) is marked with a
  // hairline where it sits, in place of a ring it has no room for (#4515); the ring takes over once it has both. Told
  // apart by its size on the canvas before snapping, so a thin box never flips between the two as the page scrolls.
  // Text being typed in keeps the ring it is typed in.
  const selHair =
    selBoxes.length && !editing
      ? rects.selected.map((r) => hairlineBox(toBox(r), { width: r.width * z, height: r.height * z }, viewport * z))
      : [];
  // Where only some of the selection has a box of its own, the rest only marking where it sits.
  const selAnchored = selBoxes.length > 0 && rects.selected.some((r) => r.anchor);
  // A hovered part gets the same room as a selected one, so its outline does not jump when it is clicked.
  const hovDef = !!definitionMode && inDefinition(hover, definitionMode.definitionId);
  const hovRoot =
    hovDef && !hover!.instancePath.length && state?.components[definitionMode!.definitionId]?.tree?.rootIds[0] === hover!.nodeId;
  const hovPad = hover?.instancePath.length || textKind(hover) || (hovDef && !hovRoot) ? 6 : 0;
  // The hovered element's tag, as the page reports it: a code component's part has no node to tell its kind by.
  const hovTag = hover?.partId ? hoverChain.current?.find((d) => d.part === hover.partId)?.tag : undefined;
  // What the hover names is a leaf: text, a link, a picture, or a part of a component (whose own content is what it
  // shows). A leaf carries its name beside it, never over its words or its picture; a section or a group, inside.
  const hovLeaf =
    !!hover &&
    hover.slot === undefined &&
    (textKind(hover) || !!hover.instancePath.length || (!!state && resolveRef(state, hover).node?.kind === 'image'));
  const hovBoxes =
    mode === 'edit' && !staleFrame
      ? rects.hovered
          .map(toBox)
          .map((b) =>
            hovRoot && !hovPad
              ? thinOutline(b, (rects.within ?? []).map(toBox), (rects.nearby ?? []).map(toBox), frameW, snap).box
              : { left: b.left - hovPad, top: b.top - hovPad, width: b.width + hovPad * 2, height: b.height + hovPad * 2 }
          )
      : [];
  // A part of a repeated item selected on the page, and outlined there, already marks its item: the item stays
  // revealed, without a second outline.
  // One with no height shows where its line is in the frame, its top edge included.
  const selShown = rects.selected.some((r) => (r.height ? r.y + r.height > 0 && r.y < frameH : r.y >= 0 && r.y <= frameH));
  const revBoxes = mode === 'edit' && !staleFrame && !(selection?.itemPath?.length && selShown) ? rects.revealed.map(toBox) : [];
  // The part the Inspector's Style edits, each element of it: drawn only from a report measured for this selection
  // and this part, so a late one for the last never marks the wrong thing (#4179).
  const partBoxes =
    mode === 'edit' &&
    !stylesOpen &&
    !staleFrame &&
    stylePartShown &&
    stylePart &&
    stylePart.key === stylePartKey(descFor(selection), stylePartShown)
      ? stylePart.boxes.map(toBox)
      : [];
  const hovering = hover && !sameRef(hover, selection) && !reorder && !dragging && !menu.isOpen;
  const firstSel = selBoxes[0];
  // What the page draws of the selection's outline while it scrolls: the plain outline only, as OutlineMarks draws it (no
  // repeated items dimmed, nothing moved, placed, typed or arriving), and not while a control on it is in use.
  const plainInk =
    selBoxes.length > 0 &&
    !selHair.some(Boolean) &&
    !selAnchored &&
    !!selection &&
    !(selection.itemPath?.length && selBoxes.length > 1) &&
    !insertDrop &&
    !imageDrop &&
    !reorder &&
    !editing &&
    !arriving &&
    !adding &&
    !dragging &&
    !resizing;
  // A thin design root's outline goes out by as much as each of its edges is drawn here, measured unsnapped (and to the
  // half pixel) so the key stays the same while the page scrolls.
  const rawBox = (r: Rect): AddBox => ({ left: r.x * z, top: r.y * z, width: r.width * z, height: r.height * z });
  const thinEdges =
    plainInk && defRoot && !selPad && rects.selected[0]
      ? thinOutline(rawBox(rects.selected[0]), (rects.selWithin ?? []).map(rawBox), (rects.selNearby ?? []).map(rawBox), frameW).edges
      : null;
  const half = (v: number) => Math.round(v * 2) / 2;
  // A thin root's outline drawn out onto the pasteboard, past the page's side, would be cut where the page's document
  // ends if the page drew it: the editor keeps drawing that one itself while the page scrolls, gutter and all.
  const pastSides = !!thinEdges && pastPageSides(rawBox(rects.selected[0]), thinEdges, frameW);
  ghostKey.current =
    plainInk && !pastSides
      ? JSON.stringify({
          pad,
          z,
          dpr,
          shared: selection?.owner.kind === 'shell',
          defining: !!definitionMode,
          ...(thinEdges ? { edges: [thinEdges.top, thinEdges.right, thinEdges.bottom, thinEdges.left].map(half) } : {})
        })
      : null;
  // Only while the page's outline is drawn for what the editor would draw now: a change of zoom shows the editor's own
  // until the page has drawn the outline again for it.
  const inkPaged = plainInk && !!paged && paged === JSON.stringify([refKey(selection!), ghostKey.current]);

  return {
    spaceFor,
    selRtl,
    emptyAt,
    emptyEnd,
    emptyFits,
    selWords,
    selNear,
    marginNear,
    selBoxes,
    selHair,
    hovTag,
    hovLeaf,
    hovBoxes,
    selShown,
    revBoxes,
    partBoxes,
    hovering,
    firstSel,
    inkPaged
  };
}

export type OverlayOutlines = ReturnType<typeof overlayOutlines>;
