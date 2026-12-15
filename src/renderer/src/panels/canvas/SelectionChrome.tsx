/** The canvas's selection and drag chrome: the selection chip, what a drag carries, and the labels and glyphs they share. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Lock,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  LocateFixed,
  Component,
  Copy,
  Ellipsis,
  GripVertical,
  Image,
  Link2,
  PanelRight,
  Pencil,
  Rows3,
  Sparkles,
  Type,
  Users
} from 'lucide-react';
import { findParent } from '@engine/tree';
import { treeFor } from '@shared/model';
import type { ElementRef, ProjectState } from '@shared/types';
import { refKey } from '@shared/types';
import { moveWords, type MoveAxis } from './move-direction';
import { getState, setState, useStore } from '../../store';
import { boundaryOf, itemStep, refLabel, resolveRef, stepItem } from '@shared/model';
import { CHIP_H, chipLeast, chipLeft, chipRoom } from '../../lib/chip-place';
import { MOVE_GRIP, type MoveGripAt } from '../../lib/move-grip-place';
import type { AddBox } from '../../lib/add-place';
import { askAiAbout, duplicateLayers, heldByLock, liveGroup, structuralTarget } from '../../lib/actions';
import { lockCommand, selectionLock } from '../../lib/locks';
import type { MenuTriggerProps } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { focusInspector } from '../../lib/inspector-focus';
import { editWithAiOffered, structureOffered } from '../../lib/remote-session';
import { aiAimedAtSelection } from '../../lib/right-rail';
import { shownView } from '@shared/template-view';
import type { EditReach } from '../../lib/edit-reach';
import { ariaKeys, keys } from './shortcut-text';

/** The width of `text` in the type of the canvas's labels (12px semibold, the app's font), measured once per string. */
const labelWidths = new Map<string, number>();
let labelContext: CanvasRenderingContext2D | null | undefined;
function labelWidth(text: string): number {
  const known = labelWidths.get(text);
  if (known !== undefined) return known;
  if (labelContext === undefined) {
    labelContext = document.createElement('canvas').getContext('2d');
    if (labelContext) labelContext.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  }
  // Where nothing can measure it, about 6.6px a character.
  const width = labelContext ? labelContext.measureText(text).width : text.length * 6.6;
  if (labelWidths.size > 400) labelWidths.clear();
  labelWidths.set(text, width);
  return width;
}

let scopeContext: CanvasRenderingContext2D | null | undefined;
/** The width of `text` in the type of what the selection toolbar says beside its name (12px regular, Canvas.css
 *  `.ov-chip .name .of`), measured from the words rather than the drawn element, which shows a longer form when there
 *  is room for it. */
function scopeWidth(text: string): number {
  if (scopeContext === undefined) {
    scopeContext = document.createElement('canvas').getContext('2d');
    if (scopeContext) scopeContext.font = `400 12px ${getComputedStyle(document.body).fontFamily}`;
  }
  return scopeContext ? scopeContext.measureText(text).width : text.length * 6.2;
}

/** What an edit's scope takes beside its words: its icon, the gaps around it and the rule before "Esc to cancel". */
const SCOPE_EXTRA = 36;

/** The lines `text` breaks into between words at `width`, in the canvas's label type, and how wide the widest is. */
export function wrapLabel(text: string, width: number): { lines: number; widest: number } {
  let lines = 1;
  let widest = 0;
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && labelWidth(next) > width) {
      widest = Math.max(widest, labelWidth(line));
      lines++;
      line = word;
    } else line = next;
  }
  return { lines, widest: Math.min(width, Math.max(widest, labelWidth(line))) };
}

/** Where a drag's pointer is, and what moves with it (DragGhost's own placing, while it is shown). */
export interface DragPoint {
  x: number;
  y: number;
  moved: (() => void) | null;
}

/** What a drag carries, 14 px right of and 12 px below the pointer, placed on every move of it (`point.moved`) without
 *  a render: a pointer move that changes nothing else the drag shows renders nothing. */
export function DragGhost({
  point,
  className,
  children
}: {
  point: React.MutableRefObject<DragPoint>;
  className: string;
  children: React.ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const p = point.current;
    const place = () => {
      if (!el.current) return;
      el.current.style.left = `${p.x + 14}px`;
      el.current.style.top = `${p.y + 12}px`;
    };
    place();
    p.moved = place;
    return () => {
      if (p.moved === place) p.moved = null;
    };
  }, [point]);
  return (
    <div ref={el} className={className} aria-hidden="true">
      {children}
    </div>
  );
}

/** An address too long for its slot with the middle taken out, keeping more of the end, which tells pages apart. */
export function elideAddress(address: string, fit: number): string | null {
  if (address.length <= fit) return null;
  const tail = Math.ceil((fit - 1) * 0.6);
  return `${address.slice(0, fit - 1 - tail)}…${address.slice(-tail)}`;
}

/** Where a structural target sits among its siblings, for the move controls and the drag handle. */
export function siblings(state: ProjectState, t: ElementRef | null): { index: number; count: number } | null {
  if (!t) return null;
  const tree = treeFor(state, t.owner);
  const info = tree && findParent(tree, t.nodeId);
  return info ? { index: info.index, count: info.list.length } : null;
}

/** Whether the selection can be picked up and dragged, by the toolbar's grip or the one on its outline (#4074): an
 *  element the author may arrange (`structure`, see structureOffered), not a part of a component, not locked or inside
 *  a locked layer, with siblings to go among or (`canMove`) another place on the page to go to. Never while layers are
 *  selected together (`group`): a drag moves one element, and the arrows move them all. */
export function gripOffered(
  structure: boolean,
  snapState: ProjectState | undefined,
  selection: ElementRef | null,
  sib: { index: number; count: number } | null,
  canMove: boolean,
  group: ReturnType<typeof liveGroup>
): boolean {
  const t = structuralTarget(selection);
  if (group || !structure || !t || selection?.instancePath.length) return false;
  if (snapState && heldByLock(snapState, t, null)) return false;
  return (!!sib && sib.count > 1) || canMove;
}

/**
 * The grip on the selection's outline (#4074): the selection picked up where it is, as by the toolbar's grip (`onGrip`),
 * where `place` puts it clear of the spacing handles as they are drawn now. It is drawn with the rest of the canvas's
 * chrome, which the page's reports draw again without the canvas (CanvasChrome), and reads the handles after each
 * drawing, so it never stays where one has since gone. Pointer-only, as the toolbar's grip is: Move up and Move down are
 * its equivalent.
 */
export function OutlineGrip({
  place,
  onGrip
}: {
  place: (handles: AddBox[]) => MoveGripAt | null;
  onGrip: (e: React.PointerEvent) => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [handles, setHandles] = useState<AddBox[]>([]);
  useLayoutEffect(() => {
    const clip = anchor.current?.closest('.overlay-clip');
    if (!clip) return;
    const o = clip.getBoundingClientRect();
    // A few pixels' room round each, for a target larger than its box.
    const next = [...clip.querySelectorAll<HTMLElement>('.ov-space-handle')].map((h) => {
      const r = h.getBoundingClientRect();
      return { left: r.left - o.left - 4, top: r.top - o.top - 4, width: r.width + 8, height: r.height + 8 };
    });
    setHandles((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  });
  const at = place(handles);
  return (
    <span ref={anchor} className="ov-move-grip-at">
      {at && (
        <Tooltip label="Drag to move" side={at.side === 'below' ? 'bottom' : 'top'}>
          <span
            className={`ov-move-grip ${at.side}`}
            style={{ left: at.left, top: at.top, width: MOVE_GRIP, height: MOVE_GRIP }}
            aria-hidden="true"
            data-testid="canvas-move-grip"
            onPointerDown={(e) => e.button === 0 && onGrip(e)}
          >
            <GripVertical />
          </span>
        </Tooltip>
      )}
    </span>
  );
}

/** Whether an Add list opened on `list` (its project, revision and page) still stands for the editor as `s` has it:
 *  editing that page, outside Component Studio, with the project writable and the AI not working. */
export function addListHolds(
  list: { opening: string; revision: number; view: string; packs: object },
  s: ReturnType<typeof getState>
): boolean {
  const snap = s.snapshot;
  const shown = snap ? shownView(snap.state, s.pageId, s.templateMode) : null;
  // The themes reloaded (#3781) change what the list offers at the same revision.
  return (
    !!snap &&
    s.mode === 'edit' &&
    !s.definitionMode &&
    !snap.aiBusy &&
    !snap.readOnly &&
    snap.workspaceKey === list.opening &&
    snap.revision === list.revision &&
    shown?.key === list.view &&
    s.packs === list.packs
  );
}

/** The name the canvas chrome uses: the shared header and footer say so, since the green alone cannot. */
export function chromeLabel(state: ProjectState, ref: ElementRef): string {
  if (ref.owner.kind === 'shell' && !ref.instancePath.length && ref.slot === undefined && boundaryOf(state, ref).nodeId === ref.nodeId)
    return ref.owner.id === 'header' ? 'Shared header' : 'Shared footer';
  return refLabel(state, ref);
}

/** Tags whose element is a run of text, a link or a button, for a code component's part's glyph. */
const TEXT_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'a',
  'button',
  'li',
  'blockquote',
  'figcaption',
  'label',
  'span',
  'small',
  'strong',
  'em',
  'cite',
  'q',
  'time',
  'dt',
  'dd',
  'address'
]);
/** Tags whose element is a picture. */
const IMAGE_TAGS = new Set(['img', 'picture', 'svg', 'video']);
/** The longest the hover label grows before its name is cut with an ellipsis, and the height below which a container
 *  is too short to carry its name inside without covering what it holds (the label's own height is header-clip's). */
export const TAG_MAX_W = 220;
export const TAG_TALL = 80;

let measure: CanvasRenderingContext2D | null = null;
/** How wide the hover label draws for a name: its text as the editor's font sets it, with the glyph, gap, padding and
 *  border round it (Canvas.css), up to the longest it grows. */
export function tagWidth(name: string): number {
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return TAG_MAX_W;
  measure.font = `600 12px ${getComputedStyle(document.body).fontFamily}`;
  return Math.min(TAG_MAX_W, Math.ceil(measure.measureText(name).width) + 29);
}

/** The same glyphs Layers uses for each kind of part. `tag`: the element's tag as the page reports it, which tells a
 *  code component's part (that has no node of its own) by its kind. */
export function kindIcon(state: ProjectState, ref: ElementRef, tag?: string) {
  if (ref.slot !== undefined) return <Box />;
  if (ref.owner.kind === 'shell' && !ref.instancePath.length) return <Users />;
  const node = resolveRef(state, ref).node;
  if (!node && tag) {
    if (IMAGE_TAGS.has(tag)) return <Image />;
    if (tag === 'a' || tag === 'button') return <Link2 />;
    if (TEXT_TAGS.has(tag)) return <Type />;
  }
  switch (node?.kind) {
    case 'instance':
      return <Component />;
    case 'text':
      return <Type />;
    case 'image':
      return <Image />;
    case 'link':
      return <Link2 />;
    case 'element':
      return <Rows3 />;
    default:
      return <Box />;
  }
}

/** What a step of the selection chip is taken from: the selection, the project, and what the page shows. */

export function stepKey(s: ReturnType<typeof getState>): string {
  return JSON.stringify([
    s.selection ? refKey(s.selection) : null,
    s.snapshot?.revision ?? null,
    s.pageId,
    s.templateMode ?? null,
    s.definitionMode?.definitionId ?? null,
    s.viewport
  ]);
}

/** What the selection chip says of text a press has just selected, until the author has typed into one (#6366). */
export const TYPE_HINT = 'Double-click text to type';

/**
 * The selection chip: a toolbar of the selection's name and actions. It is parked in the strip above the page frame,
 * lined up with the selection (see chipLeft), so it never covers the page. One Tab stop: Left/Right/Home/End move between its buttons
 * (WAI-ARIA APG toolbar); the drag handle is pointer-only, with Move up and Move down as its keyboard
 * equivalent. Delete is not here: it lives at the end of More actions, in red, and on the Delete key.
 */
export function SelectionChip({
  box,
  frameWidth,
  view,
  from = 0,
  name,
  icon,
  source = null,
  quiet = false,
  parent,
  repeats,
  repeatsLabel,
  item,
  sib,
  axis,
  canMove,
  gripless = false,
  editing,
  editScope = null,
  onMore,
  more,
  onGrip,
  onWidth,
  onLeast,
  onLostFocus,
  onDone,
  onMove,
  onStep,
  stepBlocked,
  typeHint = false,
  onEditText,
  onReveal
}: {
  box: { left: number; top: number; width: number; height: number };
  frameWidth: number;
  view: { left: number; right: number } | null;
  /** Where its stretch of the strip starts, from the frame's left: before it where the canvas lends it the pasteboard. */
  from?: number;
  name: string;
  icon: React.ReactNode;
  /** What it shows of each entry, in a collection's layout: said in short beside its name ("from post"), and in full
   *  in the toolbar's name ("each post’s title") (#5922). */
  source?: { short: string; full: string } | null;
  /** Its quietest form whatever room it has, for a selection small on screen (zoomed well out). */
  quiet?: boolean;
  parent: string | null;
  repeats: number;
  repeatsLabel: string;
  item: ReturnType<typeof itemStep>;
  sib: { index: number; count: number } | null;
  /** Which way the siblings sit on the page being previewed: what Move up and Move down are called. */
  axis: MoveAxis;
  canMove: boolean;
  /** The selection shows nowhere on the page with a box of its own to drag from (#4515): it is moved with the arrows. */
  gripless?: boolean;
  editing: boolean;
  /** Where the text being edited shows, when that is more than the page on screen (lib/edit-reach). */
  editScope?: EditReach | null;
  onMore: (el: HTMLElement, focusLast?: boolean) => void;
  more: MenuTriggerProps;
  onGrip: (e: React.PointerEvent) => void;
  onWidth: (w: number) => void;
  /** The least it takes in its most compact form (chipLeast), for the canvas to keep it that much of the strip. */
  onLeast?: (w: number) => void;
  onLostFocus: () => void;
  onDone: () => void;
  onMove: (dir: -1 | 1) => void;
  onStep: (dir: -1 | 1) => void;
  stepBlocked: { prev: boolean; next: boolean } | null;
  /** Says how to type in the text just pressed (#6366), whatever room the chip has. */
  typeHint?: boolean;
  onEditText: (() => void) | null;
  onReveal: (() => void) | null;
}) {
  const selection = useStore((s) => s.selection);
  const layerSet = useStore((s) => s.layerSet);
  // With the inspector out of sight (dock closed, or AI / Site styles showing), the chip offers the way back.
  const inspectorHidden = useStore((s) => !s.dockOpen || s.rightTab !== 'inspect');
  // A live session's viewer or copy editor moves, drags and duplicates nothing, and has no Edit with AI (#2778).
  const structure = useStore(structureOffered);
  // Edit with AI aims the AI at the selection: with the AI column showing aimed at it already, it has nothing to add (#3357).
  const askOffered = useStore((s) => editWithAiOffered(s) && !aiAimedAtSelection(s));
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef(0);
  /** Whether focus is in the chip, so a control that disappears under it (the parent link, after its
   *  click) hands focus to a neighbour rather than dropping it on the page body. */
  const focusIn = useRef(false);
  const lastFocused = useRef<HTMLElement | null>(null);
  /** Focus fell to the page body because the chip control holding it was removed (not because it was blurred). */
  const orphaned = () =>
    focusIn.current &&
    !!lastFocused.current &&
    !lastFocused.current.isConnected &&
    (!document.activeElement || document.activeElement === document.body);
  const [w, setW] = useState(200);
  const buttons = () => [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
  // A new selection starts the toolbar's Tab stop at its first control.
  const key = selection ? refKey(selection) : '';
  useLayoutEffect(() => {
    current.current = 0;
  }, [key]);
  /** Too narrow for everything (a phone frame, many actions), the selection's name is the last thing to give way.
   *  First Edit with AI and Edit text, which More actions also offers, step out and the labelled buttons keep only their
   *  icon; if the name is still cut, the parent link goes too (Escape still selects the parent); and if it is cut even
   *  then, Move and Duplicate step out into More actions, which offers them too, so the name and the ways back to the
   *  selection (Show, Inspect) keep the room. */
  const [stepped, setCompact] = useState(0);
  // A box small on screen (zoomed well out) takes the chip at its quietest from the start, whatever room it has: the
  // toolbar must not outweigh the few words it acts on (#5922). Its name, where it comes from and More stay.
  // Layers selected together keep Edit with AI, which More actions offers for the named layer alone.
  const compact = quiet ? Math.max(stepped, 3) : stepped;
  const askHere = askOffered && (!compact || (quiet && !!layerSet));
  useLayoutEffect(
    () => setCompact(0),
    [key, frameWidth, editing, !!onReveal, inspectorHidden, !!onEditText, name, parent, layerSet, structure, askOffered, typeHint]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const width = ref.current?.offsetWidth ?? 0;
    if (width && width !== w) (setW(width), onWidth(width));
    // Pressure is the name, or its parent, cut short of its own cap (a long name at its cap is not short of room). The
    // parent link counts only at the first step: the second takes it away.
    const cut = (text: HTMLElement | null | undefined, box = text) =>
      !!text && !!box && text.scrollWidth > text.clientWidth + 1 && box.clientWidth < parseFloat(getComputedStyle(box).maxWidth) - 1;
    const label = ref.current?.querySelector<HTMLElement>('.name .label');
    const link = ref.current?.querySelector<HTMLElement>('.name .of.link');
    if (compact < 2 && (cut(label) || (compact < 1 && cut(link?.querySelector<HTMLElement>('.ellipsis'), link)))) setCompact(compact + 1);
    else if (compact === 2 && cut(label) && ref.current?.querySelector('[data-folds]')) setCompact(3);
    // Roving tab stop: exactly one button is in the Tab order, the last one used. A control that keeps focus while
    // the selection changes under it (Previous or Next item) keeps the Tab stop, wherever the chip's controls now are.
    const list = buttons();
    const focused = list.indexOf(document.activeElement as HTMLElement);
    if (focused >= 0) current.current = focused;
    const keep = Math.min(current.current, list.length - 1);
    list.forEach((b, i) => (b.tabIndex = i === keep ? 0 : -1));
    if (orphaned()) list[keep]?.focus();
  });
  // When the chip itself goes (the selection was deleted or cleared) while it had focus, the canvas keeps it.
  useEffect(
    () => () => {
      if (focusIn.current) requestAnimationFrame(() => orphaned() && onLostFocus());
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const t = structuralTarget(selection);
  const snapState = useStore((s) => s.snapshot?.state);
  // Locked, or inside a locked section (#2404): the chip says so, and offers its Unlock.
  const lockCmd = snapState && selection ? lockCommand(snapState, selection) : null;
  const lock = lockCmd?.locked ? lockCmd : null;
  // Locked where it can't be unlocked from here (read-only, Content mode, a guest): said all the same.
  const lockedOnly = !lock && !!snapState && !!selectionLock(snapState, selection);
  const top = -CHIP_H - 6;
  const left = chipLeft(box.left, w, frameWidth, view, from);
  const room = chipRoom(frameWidth, view, from);
  const parentRef = selection?.instancePath.length
    ? {
        owner: selection.owner,
        instancePath: selection.instancePath.slice(0, -1),
        nodeId: selection.instancePath[selection.instancePath.length - 1]
      }
    : null;
  const structural = structure && !!t && !selection?.instancePath.length;
  // Not inside a locked layer (#2404), which takes no copy.
  const canEdit = structural && t!.owner.kind !== 'shell' && !(snapState && selectionLock(snapState, t)?.own === false);
  // With layers selected together in Layers, the chip's commands (like their shortcuts) move and duplicate them all.
  const group = layerSet ? liveGroup() : null;
  // Locked (#2404), inside a locked layer or holding one: not moved (a Duplicate is the author's own copy).
  // With layers selected together, one such layer among them holds them all where they are.
  const fixed = !!snapState && heldByLock(snapState, t, group);
  const canReorder = structural && !fixed && !!sib && sib.count > 1;
  const canUp = group ? group.indexes[0] > 0 : !!sib && sib.index > 0;
  const canDown = group ? group.indexes[group.indexes.length - 1] < group.list.length - 1 : !!sib && sib.index < sib.count - 1;
  const canPrev = !!item && !stepBlocked?.prev && !!stepItem(item.parts, item.n, -1);
  const canNext = !!item && !stepBlocked?.next && !!stepItem(item.parts, item.n, 1);
  // An unavailable control says why, in its tooltip (its state line, which is also its description).
  const prevWhy = item?.n === 1 ? 'This is the first item' : 'No earlier item shows this part';
  const nextWhy = item && item.n === item.count ? 'This is the last item' : 'No later item shows this part';
  // Layers selected together are held back by whichever of them is at the end, not always the one named.
  const upWhy = group ? 'One of these is already first' : 'Already first';
  const downWhy = group ? 'One of these is already last' : 'Already last';
  // Layers selected together: the chip names the one picked and counts the rest, which its moves and Duplicate act on too.
  const others = group ? group.indexes.length - 1 : 0;
  // At the last compact step, the structural actions More actions also offers go there. Not for layers selected
  // together, whose moves and Duplicate take the whole group, where More acts on the one named.
  const folds = others === 0;
  const folded = compact >= 3 && folds;
  // How much of the page the selection takes, said beside its name: the layers selected with it, or every card's copy
  // of the part. Neither gives way under pressure, since Move and Duplicate act on all of them; a part in every card
  // says it in short ("all 3") once the chip steps down, the toolbar's label keeping the whole of it.
  const repeatsShort = !item && repeats > 1 ? `all ${repeats}` : '';
  const repeatsText = repeatsShort && (compact ? repeatsShort : `in all ${repeats} ${repeatsLabel}`);
  const othersText = others > 0 ? `and ${others} more` : '';
  // The room both keep in the chip's most compact form, with the name's gap between them.
  // The typing hint is in the name's own weight, on a tag with padding round it (Canvas.css, .type-hint).
  const said = [repeatsShort, othersText].filter(Boolean).map(scopeWidth);
  if (typeHint) said.push(labelWidth(TYPE_HINT) + 12);
  const scopeLeast = said.reduce((sum, width, i) => sum + (i ? 6 : 0) + width, 0);
  const gripShown = !gripless && gripOffered(structure, snapState, selection, sib, canMove, group);
  // What its most compact form keeps, said from what the chip offers and never from the room it has, so the room the
  // canvas leaves it for that never changes it. The item's steps never shrink, so they are measured as drawn.
  const reported = useRef(0);
  useLayoutEffect(() => {
    if (!onLeast) return;
    const least = chipLeast({
      grip: gripShown,
      step: ref.current?.querySelector<HTMLElement>('.chip-step')?.offsetWidth ?? 0,
      lock: !!lock || lockedOnly,
      reveal: !!onReveal,
      inspect: inspectorHidden,
      moves: folds ? 0 : (canReorder ? 2 : 0) + (canEdit ? 1 : 0),
      scope: scopeLeast
    });
    if (least === reported.current) return;
    reported.current = least;
    onLeast(least);
  });
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const n =
      e.key === 'ArrowRight'
        ? (i + 1) % list.length
        : e.key === 'ArrowLeft'
          ? (i - 1 + list.length) % list.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? list.length - 1
              : null;
    if (n === null) return;
    e.preventDefault();
    e.stopPropagation();
    current.current = n;
    list.forEach((b, j) => (b.tabIndex = j === n ? 0 : -1));
    list[n].focus();
  };
  // A disabled move stays focusable (APG toolbar), so it is marked aria-disabled and ignores the press.
  const guard = (ok: boolean, fn: () => void) => () => ok && fn();
  const trackFocus = (e: React.FocusEvent) => {
    focusIn.current = true;
    lastFocused.current = e.target as HTMLElement;
    const list = buttons();
    const i = list.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    // A press or a programmatic focus moves the toolbar's one Tab stop too, as the arrow keys do.
    current.current = i;
    list.forEach((b, j) => (b.tabIndex = j === i ? 0 : -1));
  };
  // Focus moving to nothing may mean its control was removed; orphaned() tells that from a plain blur.
  const trackBlur = (e: React.FocusEvent) => {
    if (e.relatedTarget && !ref.current?.contains(e.relatedTarget as Node)) focusIn.current = false;
  };
  // While its text is being edited on the page, the chip says so and offers the way out: Done keeps the change
  // (as a click anywhere else does), Escape on the page puts the text back.
  if (editing) {
    const what = /^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name;
    // Over a narrow frame (Phone at a small zoom) the hints give their room to what the edit is and to Done: Esc to
    // cancel is left to the chip's description and Done's ⌘↩ to its key shortcut, rather than squeezing "Editing
    // text" to a letter.
    // Where the change shows takes its room first.
    // The long form while it fits beside the element's name and Done (their icons, gaps and padding take about 140).
    const scope =
      editScope && (room >= scopeWidth(editScope.short) + labelWidth(`Editing ${what}`) + 140 ? editScope.short : editScope.compact);
    const hint = room >= 300 + (scope ? Math.ceil(scopeWidth(scope)) + SCOPE_EXTRA : 0);
    const description = [editScope?.full, hint ? '' : 'Esc to cancel'].filter(Boolean).join(' ');
    return (
      <div
        ref={ref}
        className="ov-chip strip editing"
        style={{ left, top, maxWidth: room }}
        // Whose toolbar it is, for focus handed to the selection's (lib/selection-focus).
        data-selection={key || undefined}
        role="toolbar"
        aria-label={`Editing ${what}`}
        aria-description={description || undefined}
        onKeyDown={onKeyDown}
        onFocus={trackFocus}
        onBlur={trackBlur}
      >
        <span className="name">
          <Pencil />
          <span className="label">Editing {what}</span>
          {editScope && (
            <Tooltip label={editScope.full}>
              <span className="of scope">
                <Users />
                {scope}
              </span>
            </Tooltip>
          )}
          {hint && editScope && <span className="chip-sep" aria-hidden="true" />}
          {hint && <span className="of">Esc to cancel</span>}
        </span>
        <button className="chip-text raised" aria-keyshortcuts={ariaKeys('Meta+Enter')} onClick={onDone}>
          <Check /> Done {hint && <kbd>{keys('⌘↩')}</kbd>}
        </button>
      </div>
    );
  }
  return (
    <div
      ref={ref}
      className="ov-chip strip"
      style={{ left, top, maxWidth: room }}
      data-selection={key || undefined}
      role="toolbar"
      // Which of a repeated part it acts on (one card, or every card) is part of what the toolbar is for.
      aria-label={`${name}${source ? `, from ${source.full}` : ''}${others > 0 ? ` and ${others} more` : item ? `, ${item.n} of ${item.count}` : repeats > 1 ? `, all ${repeats} ${repeatsLabel}` : ''} actions`}
      onKeyDown={onKeyDown}
      onFocus={trackFocus}
      onBlur={trackBlur}
    >
      {gripShown && (
        // Pointer-only, so it is hidden from assistive tech: Move up and Move down are its equivalent. A drag moves one
        // element, so it is not offered while layers are selected together (the arrows move them all).
        <Tooltip label="Drag to move">
          <span className="icon-btn grip" aria-hidden="true" onPointerDown={onGrip}>
            <GripVertical />
          </span>
        </Tooltip>
      )}
      <span className="name">
        {icon}
        <span className="label">{name}</span>
        {source && (compact < 2 || quiet) && <span className="of source">{source.short}</span>}
        {parent && parentRef && compact < 2 && (
          <Tooltip label={`Select ${parent}`} shortcut="stepOut">
            <button className="of link" aria-label={`in ${parent}: select it`} onClick={() => setState({ selection: parentRef })}>
              <span className="ellipsis">in {parent}</span>
            </button>
          </Tooltip>
        )}
        {/* The part in every card (picked in Layers), or the layers selected with it: say so. One card picked on the
            page says which, beside it. */}
        {repeatsText && <span className="of">{repeatsText}</span>}
        {othersText && <span className="of">{othersText}</span>}
        {typeHint && (
          <span className="of type-hint" data-testid="chip-type-hint">
            {TYPE_HINT}
          </span>
        )}
      </span>
      {item && (
        // The same part in the card before or after: the selection moves, the list never changes. Outside the name,
        // which gives way first, so the steps are never clipped while they can be focused.
        <>
          <span className="chip-sep" aria-hidden="true" />
          <span className="chip-step">
            <Tooltip label="Previous item" state={canPrev ? undefined : prevWhy}>
              <button
                className="icon-btn step"
                aria-label="Previous item"
                aria-disabled={!canPrev || undefined}
                onClick={guard(canPrev, () => onStep(-1))}
              >
                <ChevronLeft />
              </button>
            </Tooltip>
            <span className="of" data-testid="chip-item-pos">
              {item.n} of {item.count}
            </span>
            <Tooltip label="Next item" state={canNext ? undefined : nextWhy}>
              <button
                className="icon-btn step"
                aria-label="Next item"
                aria-disabled={!canNext || undefined}
                onClick={guard(canNext, () => onStep(1))}
              >
                <ChevronRight />
              </button>
            </Tooltip>
          </span>
        </>
      )}
      {lock && (
        // Locked (#2404): said beside its name, with the one change it takes a click away.
        <>
          <span className="chip-sep" aria-hidden="true" />
          <Tooltip label={lock.label} state="Locked against changes">
            <button
              className={`chip-text locked${compact ? ' icon-only' : ''}`}
              aria-label={`Locked. ${lock.label}`}
              data-testid="chip-unlock"
              onClick={() => void lock.run()}
            >
              <Lock />
              {!compact && 'Unlock'}
            </button>
          </Tooltip>
        </>
      )}
      {lockedOnly && (
        <Tooltip label="Locked against changes">
          <span className="chip-text locked" role="img" aria-label="Locked">
            <Lock />
          </span>
        </Tooltip>
      )}
      {(askHere || (!compact && onEditText) || onReveal || inspectorHidden) && <span className="chip-sep" aria-hidden="true" />}
      {askHere && (
        <Tooltip label="Edit with AI…" shortcut="askAi">
          <button className="icon-btn" aria-label="Edit with AI…" onClick={() => askAiAbout(selection, true)}>
            <Sparkles />
          </button>
        </Tooltip>
      )}
      {onEditText && !compact && (
        <Tooltip label="Edit text" state="Double-clicking it works too">
          <button className="icon-btn" aria-label="Edit text" onClick={onEditText}>
            <Pencil />
          </button>
        </Tooltip>
      )}
      {/* Scrolled out of view, cut short by the canvas's edge or hidden under the site's header, the selection shows too
          little of itself to work on: this brings it back. */}
      {onReveal && (
        <Tooltip label={compact ? 'Show on the page' : undefined} state="Scrolls the page back to it">
          <button className={`chip-text${compact ? ' icon-only' : ''}`} aria-label="Show on the page" onClick={onReveal}>
            <LocateFixed />
            {!compact && 'Show'}
          </button>
        </Tooltip>
      )}
      {inspectorHidden && (
        <Tooltip label={compact ? 'Inspect' : undefined} state="Shows this in the inspector">
          <button
            className={`chip-text${compact ? ' icon-only' : ''}`}
            aria-label="Inspect"
            onClick={() => {
              setState({ dockOpen: true, rightTab: 'inspect' });
              // Focus follows into the inspector, landing on the selection's first control.
              focusInspector();
            }}
          >
            <PanelRight />
            {!compact && 'Inspect'}
          </button>
        </Tooltip>
      )}
      {(canReorder || canEdit) && !folded && <span className="chip-sep" aria-hidden="true" />}
      {canReorder && !folded && (
        <>
          {([-1, 1] as const).map((dir) => {
            // Layers moved together shift as one block, which no single sibling's side says: they keep the list's words.
            const { label, arrow } = moveWords(others > 0 ? 'vertical' : axis, dir);
            const ok = dir < 0 ? canUp : canDown;
            const Arrow = { up: ArrowUp, down: ArrowDown, left: ArrowLeft, right: ArrowRight }[arrow];
            return (
              <Tooltip
                key={dir}
                label={label}
                shortcut={dir < 0 ? 'moveUp' : 'moveDown'}
                state={ok ? undefined : dir < 0 ? upWhy : downWhy}
              >
                <button
                  className="icon-btn"
                  aria-label={label}
                  aria-disabled={!ok || undefined}
                  data-folds={folds || undefined}
                  onClick={guard(ok, () => onMove(dir))}
                >
                  <Arrow />
                </button>
              </Tooltip>
            );
          })}
        </>
      )}
      {canEdit && !folded && (
        <Tooltip label={others > 0 ? `Duplicate all ${others + 1}` : 'Duplicate'} shortcut="duplicate">
          <button
            className="icon-btn"
            aria-label={others > 0 ? `Duplicate all ${others + 1}` : 'Duplicate'}
            data-folds={folds || undefined}
            onClick={() => void duplicateLayers()}
          >
            <Copy />
          </button>
        </Tooltip>
      )}
      <span className="chip-sep" aria-hidden="true" />
      <Tooltip label={others > 0 ? `More actions for ${name}` : 'More actions'}>
        <button
          className="icon-btn more"
          // With layers selected together, its menu acts on the one named, not on the group the moves and Duplicate take.
          aria-label={others > 0 ? `More actions for ${name}` : 'More actions'}
          {...more}
          onClick={(e) => onMore(e.currentTarget)}
          onKeyDown={(e) => {
            // APG menu button: Down opens on the first item, Up on the last. Modified arrows stay shortcuts
            // (⇧⌘↑/↓ moves the section).
            if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            onMore(e.currentTarget, e.key === 'ArrowUp');
          }}
        >
          <Ellipsis />
        </button>
      </Tooltip>
    </div>
  );
}
