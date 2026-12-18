import { type CSSProperties, type ReactNode, useState, useEffect, useId, useLayoutEffect, useRef, Fragment } from 'react';
import { EyeOff, Images, TriangleAlert, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Plus, Trash2, Copy } from 'lucide-react';
import { filesWrong } from '@shared/api';
import type { ListItem, ListProp, ProjectState, ScalarPropSchema } from '@shared/types';
import { refKey } from '@shared/types';
import { isShopifyConnection } from '@shared/shopify/connection';
import { getState, useStore, toast } from '../../store';
import type { ListPlace } from '../../lib/reveal';
import { holdTooltipsForPointer, quietFocus, Tooltip } from '../../components/Tooltip';
import { RequiredMark, missingNote, DisclosureMark, FieldHome, Facts, Spinner } from '../../components/ui';
import { ImagePlaceItem } from '../../components/AltWriter';
import { refusedWithin } from '../../lib/pending';
import { announcementText } from '../../lib/announce';
import {
  type MoveDirection,
  moveFocusTarget,
  moveAnnouncement,
  menuMoveAnnouncement,
  menuPlaces,
  moveLandsUnder,
  moveStep,
  moveSteps,
  dropSlot,
  planRowMove,
  addLimitNote,
  topLevelFullNote,
  removeLimitNote,
  menuCountText,
  countText,
  topLevelCountLabel,
  topLevelCountText,
  countLabel
} from '../../lib/list-editor';
import { pickAnnouncement, sampleRows, startingSamples, pickRoom, emptyPickNote } from '../../lib/gallery-picks';
import { AssetImage } from '../../components/AssetImage';
import { contactMismatch } from '@shared/contact-links';
import { pagesToAdd, teaserFieldNote } from '../../lib/page-teasers';
import { effectiveItem, teaserPage } from '@shared/page-teasers';
import { listItemImage, listRowTitle, groupFields, listPreviewField, listFieldText, listItemEmphasis } from '@shared/fields';
import { menuGroups, shownUnder, menuRoom } from '@engine/tree';
import { ImagesPicker, missingKey } from '../ImagesPicker';
import { ConnectStoreNote, ShopifyPlacesContext } from '../ShopifyBindingField';
import { StoreThumb } from '../../components/StoreThumb';
import { useShopifyRows } from './shopify-rows';
import {
  MOVE_PENDING_MS,
  pairedWords,
  type LinkPairs,
  type ListFill,
  type ListItemNotes,
  type ListOp,
  type ListOrder,
  type ListReveal,
  type ReadValue
} from './shared';
import { useRevealedItem } from './use-revealed-item';
import { FieldGroups } from './field-groups';
import { ScalarField } from './scalar-field';
import { ContactMismatch } from './contact-mismatch';
import { IconGlyph } from './icon-picker';
import { PagePicker } from './link-editor';
import { isDraftPage } from '@engine/published-state';
import { rowWords } from '../../lib/image-placement';
import { GallerySequence } from './gallery-sequence';

/** One field of one list item, from a list read as the project holds it now. */
function readItemField(list: ReadValue | undefined, itemId: string, field: string): ReadValue | undefined {
  const item = list && Array.isArray(list.value) ? (list.value as ListItem[]).find((x) => x?.id === itemId) : undefined;
  return item && list ? { value: item[field], revision: list.revision } : undefined;
}

/**
 * The list editor showing each fill's list now, by fill: a fill that waits for saves before it is made checks the
 * rows shown when it is made, in whichever editor shows them by then (the author may have moved away and back).
 */
const fillRoots = new Map<string, HTMLElement>();

/** The drag data a list row carries: its item ID, for a move within the same list. */
const LIST_DRAG = 'application/x-siteorigin-list-item';

/**
 * A preview's text, bounded well past anything two lines of the row could show so fitExcerpt's work stays small: cut on a
 * whole word near the bound, or at the bound itself (by character, not code unit) where no word ends near it.
 */
function clip(text: string) {
  const chars = Array.from(text);
  if (chars.length <= 240) return text;
  const head = chars.slice(0, 240).join('');
  const at = head.lastIndexOf(' ');
  return `${at > 120 ? head.slice(0, at) : head}…`;
}

/** Words ending in an ellipsis, without a stop or comma before it. */
const cutAt = (words: string[], n: number) =>
  `${words
    .slice(0, n)
    .join(' ')
    .replace(/[\s,;:.!?\u2026-]+$/, '')}…`;

/**
 * Fits a row's preview to the lines its style allows (#6756): the whole text when it fits, else as many whole words as
 * fit, then an ellipsis, rather than the clamp's cut through a word. Measured only when the text or the row's width
 * changed since it was last fitted. A single word too long for the lines is left to the clamp.
 */
function fitExcerpt(el: HTMLElement) {
  const full = el.dataset.full ?? '';
  const key = `${el.clientWidth}|${full}`;
  if (el.dataset.fitted === key) return;
  el.dataset.fitted = key;
  el.textContent = full;
  const fits = () => el.scrollHeight <= el.clientHeight + 1;
  if (fits()) return;
  const words = full.split(' ');
  let lo = 1;
  let hi = words.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    el.textContent = cutAt(words, mid);
    if (fits()) lo = mid;
    else hi = mid - 1;
  }
  el.textContent = cutAt(words, lo);
}

/** "A", "A and B", "A, B and C". */
const listWords = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');

/** The first control a row's open form offers to the keyboard. */
const FIRST_CONTROL =
  'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** The first control of an open form that a keyboard user fills in: not a field's help or action button, nor a toolbar's. */
function firstControl(body: HTMLElement): HTMLElement | null {
  return (
    [...body.querySelectorAll<HTMLElement>(FIRST_CONTROL)].find(
      (el) => el.getAttribute('aria-disabled') !== 'true' && !el.closest('.field-head, .switch-row-head, [role="toolbar"]')
    ) ?? null
  );
}

/** Scrolls an open row (its heading down through its form) into view in its scrolling ancestor: all of it when it fits, else from the heading. */
function scrollRowIntoView(head: HTMLElement, body: HTMLElement) {
  let scroller: HTMLElement | null = head.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const top = head.getBoundingClientRect().top;
  const height = body.getBoundingClientRect().bottom - top;
  const view = scroller ? scroller.clientHeight : window.innerHeight;
  if (height > view) head.scrollIntoView({ block: 'start' });
  else {
    // The heading too, so the Inspector's scroll margin (its sticky header) is kept clear of it.
    head.scrollIntoView({ block: 'nearest' });
    body.scrollIntoView({ block: 'nearest' });
  }
}

/**
 * A repeatable list. Each row is a disclosure named by its item and recognisable by what the page shows of it (#6756):
 * its picture or icon in a column every row keeps, a badge for how the page sets it apart (a quote set large), and under
 * its name the copy it shows (listPreviewField: a quote, a description), fitted to two lines on whole words, then what
 * is wrong with the item in words while it is closed; open, its held head says its place in the list. All of that
 * describes the disclosure rather than naming it. A submenu link says which link it shows under. Focus follows the edit:
 * a new item opens with its row focused and is announced, and removing an item moves focus to the row that takes its place (or
 * to Add when the list is empty) while a notice offers Undo. A row moves one place with its buttons, or anywhere by
 * dragging it; a moved item keeps focus on the button that moved it, and on its own disclosure once that button is
 * disabled at the end of the list, and the new position (and any link that changed submenu with it) is announced. In a
 * menu with submenus whose host makes such edits (`submenus`), a top-level link moves with the links under it and
 * passes each top-level link with its submenu, and each top-level link can take a new link at the end of its submenu.
 * The limits are stated where they bite: the count shows the maximum, and Add and Remove stay focusable with the
 * reason once the list is full or at its minimum. While the order is set elsewhere the rows have no moves at all,
 * and the note above them says why.
 *
 * A list that takes several images at once (`pickImages`: a Gallery's, a Carousel's) is shown as its photographs
 * instead (#5935): one numbered sequence of pictures (GallerySequence), the one chosen in it marked there, with its
 * moves and its settings under the sequence, so the whole gallery stays in view while one photograph is worked on.
 * Choosing more draws the chosen ones into the same sequence, after the others, and once they are added they say New
 * until the gallery is next changed. Closing a photograph's settings leaves it chosen.
 */
export function ListEditor({
  name,
  schema,
  items,
  onList,
  read,
  itemAlive,
  state,
  openItem,
  annotate,
  hiddenFields,
  lastFields,
  itemField,
  linkPairs,
  place,
  everywhere,
  pickImages,
  pickOnly,
  fill,
  order,
  submenus,
  refused,
  linkStarts,
  error
}: {
  name: string;
  schema: ListProp;
  items: ListItem[];
  onList: (op: ListOp) => unknown;
  read?: () => ReadValue | undefined;
  itemAlive?: (itemId: string, field: string) => () => boolean;
  state: ProjectState;
  openItem?: ListReveal;
  annotate?: (item: ListItem, index: number) => ListItemNotes | undefined;
  hiddenFields?: (item: ListItem) => readonly string[];
  /**
   * Fields of an item shown after its others, under a rule: details the item is delivered with rather than what a
   * reader sees, such as the name a form question's answer is sent under (#5851).
   */
  lastFields?: readonly string[];
  itemField?: (item: ListItem, field: string, editor: ReactNode) => ReactNode;
  linkPairs?: LinkPairs;
  place?: ListPlace;
  everywhere?: boolean;
  pickImages?: string;
  /** Rows come only from Choose images… (an entry's gallery, whose every photo has its picture): no row to fill in by hand. */ pickOnly?: boolean;
  fill?: ListFill;
  order?: ListOrder;
  /**
   * The host moves a menu link with the links under it and adds a link into a submenu (ListOp move's `with` and `top`,
   * and an insert's `index`, each held to its `revision`): the Inspector does, for a header menu's links.
   */
  submenus?: boolean;
  refused?: (at: { field?: string; itemId?: string }) => string | undefined;
  /** The kind each named link field opens as while it goes nowhere, by field (a footer's social profiles: a web address). */
  linkStarts?: Readonly<Record<string, 'url'>>;
  /** A problem with the list as a whole (a required list with no items, or a refused removal of its last). */ error?: string;
}) {
  // Opens on the item of this list already revealed on the page (a part of it was selected, and the list is shown
  // now), so the page keeps that item open while the list takes it over.
  const [open, setOpen] = useState<string | null>(() => {
    const r = getState().revealedItem;
    return place && r && r.list === place.list && refKey(r.ref) === refKey(place.ref) && items.some((x) => x.id === r.itemId)
      ? r.itemId
      : null;
  });
  // "Open in inspector" opens an item as local state, so it then opens and closes as if the author had opened it.
  useEffect(() => {
    if (openItem) setOpen(openItem.itemId);
  }, [openItem?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  // A list shown as its photographs (pickImages): the one chosen in the sequence stays chosen when its settings close.
  const board = !!pickImages;
  const [chosenRaw, setChosen] = useState<string | null>(open);
  useEffect(() => {
    if (open !== null) setChosen(open);
  }, [open]);
  // An item's ID may be empty (a row with none of its own to style it by): it is chosen and opened all the same.
  const inList = (id: string | null) => id !== null && items.some((x) => x.id === id);
  const chosenId = inList(open) ? open : inList(chosenRaw) ? chosenRaw : null;
  // Photographs just added from Choose images…, marked New until the gallery is next changed.
  const [fresh, setFresh] = useState<string[]>([]);
  // Where the sequence is drawn: Choose images… draws its own there while it is open, with the chosen ones in it.
  const [seqSlot, setSeqSlot] = useState<HTMLDivElement | null>(null);
  // Choose images… is open, and how many images the gallery will have once its choice is added (null with none chosen).
  const [picking, setPicking] = useState(false);
  const [projected, setProjected] = useState<number | null>(null);
  const shownCount = picking && projected !== null ? projected : items.length;
  const labelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  // The row opened on is brought into view (#4045): the author clicked that item on the page, or one of its parts,
  // and it may sit far below the section's own fields. Not when shown for a jump to a field of it ("Go to field"): that
  // brings the field itself into view, which the row's own scroll would move again after it.
  const openedOn = useRef(openItem ? null : open);
  useEffect(() => {
    const id = openedOn.current;
    if (!id) return;
    let frame = requestAnimationFrame(
      () =>
        (frame = requestAnimationFrame(() => {
          const root = rootRef.current;
          // Shown as its photographs, the row's own head is its title button (its picture heads it in the sequence).
          const head = root?.querySelector<HTMLElement>(`#${board ? 'list-open' : 'list-head'}-${CSS.escape(id)}`);
          const body = root?.querySelector<HTMLElement>(`#list-item-${CSS.escape(id)}`);
          if (head && body && !body.hidden) scrollRowIntoView(head, body);
        }))
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  const after = useRef<
    | { kind: 'added'; before: string[] }
    | { kind: 'removed'; focus: string | null; /** What the removal did to other rows, said once it lands. */ said?: string }
    | {
        kind: 'moved';
        id: string;
        direction: MoveDirection;
        index: number;
        from: number;
        title: string;
        at: number;
        parents: Map<string, string | null>;
        /** The rows that went with it, in order. */
        with: string[];
        /** Moved with the pointer (a click or a drag) rather than the keyboard. */
        pointer: boolean;
        /** Dropped where it was dragged to, from its head, rather than moved with its buttons. */
        dragged: boolean;
        /** Moved from its picture in the sequence (a drag, or Alt and an arrow key): focus stays on the picture. */
        tile?: boolean;
        /** Moved from the chosen photograph's title with Alt and an arrow key: focus stays on the title. */
        fromTitle?: boolean;
      }
    | null
  >(null);
  // Each row's submenu parent as last shown (a menu with submenus), so a move can say which links it regrouped.
  const parents = useRef(new Map<string, string | null>());
  // A row being dragged within this list, and where it would land: before the row at `at` (items.length: at the end).
  const [drag, setDrag] = useState<{ id: string; at: number | null } | null>(null);
  // The link a move just put in its new place, marked while focus stays on it, so it is found again among the rest.
  // Held with the rows as they were then, so any later change to their order (another move, an Undo, following
  // Pages) takes the mark away.
  const [moved, setMoved] = useState<{ id: string; ids: string } | null>(null);
  const [dropTop, setDropTop] = useState<number | null>(null);
  // In a menu that groups links: whether the held link would land in a submenu, so the line shows at that level.
  const [dropNested, setDropNested] = useState(false);
  // Images added in one pass, named by the rows the change made: focus goes to the first once this list shows it.
  const [landed, setLanded] = useState<{ ids: string[]; replaced: number; at: number } | null>(null);
  const [said, setSaid] = useState({ text: '', count: 0 });
  const addNoteId = useId();
  const removeNoteId = useId();
  const fillNoteId = useId();
  const lockedNoteId = useId();
  // Rows whose order is set elsewhere stay where they are, and their move buttons say why.
  const locked = order?.locked ?? null;
  // A menu with submenus, in a host that moves a link with its submenu: a top-level link moves as a whole (#4084).
  const grouped = !!submenus && menuGroups(schema);
  // While a fill is being applied it can't be asked for again.
  const [filling, setFilling] = useState(false);
  const fillId = fill?.id;
  useEffect(() => {
    const root = rootRef.current;
    if (!fillId || !root) return;
    fillRoots.set(fillId, root);
    return () => void (fillRoots.get(fillId) === root && fillRoots.delete(fillId));
  }, [fillId]);
  const ids = items.map((i) => i.id).join(',');
  const movedId = moved && moved.ids === ids && !order?.locked ? moved.id : null;
  useEffect(() => {
    const a = after.current;
    if (!a) return;
    const root = rootRef.current;
    const focusRow = (id: string | null) =>
      (
        (id !== null && root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(id)}`)) ||
        root?.querySelector<HTMLElement>('.insp-add, .insp-pick-open, .shopify-connect-open')
      )?.focus();
    if (a.kind === 'added') {
      const added = items.find((i) => !a.before.includes(i.id));
      if (!added) return;
      after.current = null;
      setSaid((p) => announcementText(`Added ${nameOf(added, items.indexOf(added))}.`, p.count) ?? p);
      // Opened and focused only from where Add left it: Add (or the page picker beside it), or nowhere (the page). An
      // author who has gone on to a field meanwhile, even in another row of this list, keeps it open and keeps their place.
      const active = document.activeElement;
      const fromAdd = (el: Element | null) =>
        !el || el === document.body || (!!root?.contains(el) && !!el.closest('.insp-add, .list-editor-add-page, .list-editor-add-under'));
      if (!fromAdd(active)) return;
      setOpen(added.id);
      // The row opens on the next commit: look again a frame later if its form isn't there yet.
      const land = (tries: number) =>
        requestAnimationFrame(() => {
          if (!fromAdd(document.activeElement)) return;
          const head = root?.querySelector<HTMLElement>(`#${board ? 'list-open' : 'list-head'}-${CSS.escape(added.id)}`);
          const body = root?.querySelector<HTMLElement>(`#list-item-${CSS.escape(added.id)}`);
          if (body?.hidden && tries > 0) return void land(tries - 1);
          // Typing follows an Add, so focus goes to the new row's first control (its heading when it has none) and the
          // row is scrolled into view: all of it when it fits, otherwise from its heading down.
          const target = (body && !body.hidden ? firstControl(body) : null) ?? head ?? null;
          if (!target) return focusRow(added.id);
          target.focus({ preventScroll: true });
          if (head && body && !body.hidden) scrollRowIntoView(head, body);
        });
      land(2);
    } else if (a.kind === 'moved') {
      // The move lands with a later saved revision. Until then the item is still where it was (another item's move
      // may land first) and the request stays pending. Once the item is anywhere but where the move put it, or the
      // request is old, it was rejected or overtaken: it is dropped, so it can't claim a later change such as Undo.
      const at = items.findIndex((x) => x.id === a.id);
      if (Date.now() - a.at > MOVE_PENDING_MS || (at !== a.index && at !== a.from)) after.current = null;
      // Landed with the rows that went with it, as the move put them.
      if (at !== a.index || a.with.some((id, k) => items[at + 1 + k]?.id !== id)) return;
      after.current = null;
      const target = a.tile ? 'head' : a.fromTitle ? 'open' : moveFocusTarget(a.direction, moveStep(items, grouped, at, a.direction));
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const head = root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(a.id)}`);
        const row = head?.closest<HTMLElement>('.list-editor-item');
        // A row dropped where it was dragged keeps (or gets back) focus on its own disclosure, the head it was held by:
        // a move button there would move it again on Enter. Focus the author took elsewhere stays there.
        if (a.dragged) {
          if (active && active !== document.body && !row?.contains(active)) return;
          if (head && !row?.contains(document.activeElement)) quietFocus(head);
          if (row?.contains(document.activeElement)) setMoved({ id: a.id, ids: movedIds });
          return;
        }
        // Only put focus back where it was taken from: still on the button that moved the item, or on the page body
        // (that button was moved in the DOM or went disabled). Someone who has tabbed elsewhere keeps their place.
        const from = a.tile ? `list-head-${a.id}` : a.fromTitle ? `list-open-${a.id}` : `list-${a.direction}-${a.id}`;
        if (active && active !== document.body && active.id !== from) return;
        const el =
          root?.querySelector<HTMLElement>(`#list-${target}-${CSS.escape(a.id)}`) ??
          root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(a.id)}`);
        // Moved with the pointer, focus goes back without naming its button again (the tooltips wait for the pointer,
        // see moveTo). From the keyboard, the button the focus is back on says where the next press goes.
        if (a.pointer && el) quietFocus(el);
        else el?.focus();
        // The moved row is marked while it holds focus, so leaving it is what clears the mark (onBlur below). A photograph
        // moved from its picture is marked by the sequence's own ring instead: focus stays there, never in the row.
        if (el && document.activeElement === el && !a.tile) setMoved({ id: a.id, ids: movedIds });
      });
      // Links whose submenu changed with the move: the one moved, or the ones after it it took into or out of a submenu.
      // In a menu that groups links, the moved link is said where it now is among its submenu or the top level (#5926).
      const place = places?.[at];
      const regrouped = [...parents.current].filter(
        ([id, under]) => a.parents.has(id) && a.parents.get(id) !== under && !(place && id === a.id)
      );
      const movedIds = ids;
      const moved = [
        place
          ? menuMoveAnnouncement(
              nameOf(items[at], at),
              place,
              place.parent === null ? null : titleOf(items[place.parent], place.parent),
              a.with.length,
              schema.itemLabel
            )
          : moveAnnouncement(nameOf(items[at], at), a.index, items.length, a.with.length, schema.itemLabel),
        ...regrouped.map(([id, under]) => {
          const t = titleOf(
            items.find((x) => x.id === id)!,
            items.findIndex((x) => x.id === id)
          );
          const parent = under ? items.find((x) => x.id === under) : undefined;
          return parent ? `${t} now shows under ${titleOf(parent, items.indexOf(parent))}.` : `${t} now shows in the menu itself.`;
        })
      ].join(' ');
      setSaid((p) => announcementText(moved, p.count) ?? p);
    } else {
      after.current = null;
      const said = a.said;
      if (said) setSaid((p) => announcementText(said, p.count) ?? p);
      requestAnimationFrame(() => {
        // The Remove button went with its row, leaving focus on the page: anywhere else, the author has moved on.
        const active = document.activeElement;
        if (active && active !== document.body) return;
        focusRow(a.focus);
      });
    }
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!landed) return;
    // Rows that don't show here soon (undone before this list heard of them) claim nothing later, such as a Redo.
    if (Date.now() - landed.at > MOVE_PENDING_MS) return setLanded(null);
    const first = landed.ids.find((id) => items.some((x) => x.id === id));
    if (!first) return;
    setLanded(null);
    // Where they went, by the first one's place: the sequence shows them there, marked New.
    const place = items.findIndex((x) => x.id === first) + 1;
    setSaid((p) => announcementText(pickAnnouncement(landed.ids.length, landed.replaced, place), p.count) ?? p);
    if (board) {
      // The first one added is the one worked on next, its settings closed so the sequence shows where they all went;
      // whatever was open before Choose images… closes.
      setOpen(null);
      setChosen(first);
      requestAnimationFrame(() => seqSlot?.scrollIntoView?.({ block: 'nearest' }));
    }
    // Each new row stays closed under its name. Focus moves only from where Add left it: the picker's Add button, or
    // the page once the picker has closed. An author who has moved on, even within this list, keeps their place.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest('.insp-pick-many')) return;
      rootRef.current?.querySelector<HTMLElement>(`#list-head-${CSS.escape(first)}`)?.focus();
    });
  }, [ids, landed]); // eslint-disable-line react-hooks/exhaustive-deps
  const openId = open;
  // The open row's head is held at the top of the Inspector over its own settings, so keyboard focus in them scrolls
  // clear of it as well (PropEditors.css): its height, however its title and notes wrap, is kept on the row (#5851).
  useEffect(() => {
    // Shown as its photographs, the list's open row is headed by its own title button (its picture heads it in the sequence).
    const head = openId !== null ? document.getElementById(`${board ? 'list-open' : 'list-head'}-${openId}`)?.parentElement : null;
    const row = head?.parentElement;
    if (!head || !row || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => row.style.setProperty('--list-head-h', `${Math.ceil(head.offsetHeight)}px`));
    ro.observe(head);
    return () => {
      ro.disconnect();
      row.style.removeProperty('--list-head-h');
    };
  }, [openId, picking]);
  const reveal = useRevealedItem(place, openId ? items.find((x) => x.id === openId) : undefined);
  // Each row's preview is fitted to its two lines once it is drawn, and again when the Inspector's width changes.
  useLayoutEffect(() => {
    rootRef.current?.querySelectorAll<HTMLElement>('.list-editor-excerpt[data-full]').forEach(fitExcerpt);
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => root.querySelectorAll<HTMLElement>('.list-editor-excerpt[data-full]').forEach(fitExcerpt));
    ro.observe(root);
    return () => ro.disconnect();
  }, []);
  // While a photograph's settings are open, the sequence is a strip of small pictures held at the top of the Inspector,
  // so the whole gallery and this photograph's place in it stay in view as its settings scroll under it. Its height is
  // kept on the list, so the photograph's own held heading sits under it, and a focused field clears both.
  const compact = board && !picking && inList(openId);
  useEffect(() => {
    const root = rootRef.current;
    if (!compact || !seqSlot || !root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => root.style.setProperty('--seq-h', `${Math.ceil(seqSlot.offsetHeight)}px`));
    ro.observe(seqSlot);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--seq-h');
    };
  }, [compact, seqSlot]);
  // The photograph worked on stays in the held sequence's view as it opens and as it moves, a row of its neighbours
  // around it where the sequence scrolls: within the sequence only, so the Inspector stays where the author is.
  useEffect(() => {
    if (!compact || !seqSlot || openId === null) return;
    const list = seqSlot.querySelector<HTMLElement>('.seq');
    const tile = list?.querySelector<HTMLElement>(`#list-head-${CSS.escape(openId)}`)?.parentElement;
    if (!list || !tile) return;
    const top = tile.offsetTop - list.offsetTop;
    const want = Math.max(0, top - (list.clientHeight - tile.offsetHeight) / 2);
    if (top < list.scrollTop || top + tile.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = want;
  }, [compact, seqSlot, openId, ids]);
  // A page list names each card by the title it shows: the page's own while the card has none. A row without a
  // title is named by the image it shows.
  // A list of a Shopify store's products (a Product grid's chosen ones) shows each by what the store says of it (#6870).
  const shop = useShopifyRows(schema, items, state, everywhere);
  const lookOf = (raw: ListItem) => shop?.look(raw);
  const imageOf = (raw: ListItem) => listItemImage(schema, effectiveItem(state, schema, raw), state.assets.assets);
  const titleOf = (raw: ListItem, i: number) =>
    lookOf(raw)?.title ?? listRowTitle(schema, effectiveItem(state, schema, raw), i, imageOf(raw)?.name);
  // A page list's cards that share a title are told apart by their page's address, seen and in their buttons' names.
  // A page card's page, or a menu link's (#5926): two rows of the same name are told apart by its address; two products
  // of the same name by their handles.
  const routeOf = (raw: ListItem) => {
    if (schema.pageTeaser) return teaserPage(state, schema.pageTeaser, raw)?.route;
    const link = menuGroups(schema) ? (raw.link as { type?: unknown; target?: unknown } | undefined) : undefined;
    return link?.type === 'page' && typeof link.target === 'string' && Object.hasOwn(state.pages, link.target)
      ? state.pages[link.target].route
      : undefined;
  };
  const titleCount = new Map<string, number>();
  if (schema.pageTeaser || menuGroups(schema))
    items.forEach((x, i) => titleCount.set(titleOf(x, i), (titleCount.get(titleOf(x, i)) ?? 0) + 1));
  // A store's products say for themselves which need their handles (shopify-rows.tsx: names alike, case aside).
  const twinRoute = (raw: ListItem, i: number) =>
    shop ? lookOf(raw)?.tellApart : (titleCount.get(titleOf(raw, i)) ?? 0) > 1 ? routeOf(raw) : undefined;
  const twinName = (raw: ListItem, i: number) => (twinRoute(raw, i) ? `${titleOf(raw, i)} (${twinRoute(raw, i)})` : titleOf(raw, i));
  // The same product chosen twice is still one name: its buttons say its place too, so each is told from the other.
  const nameCount = new Map<string, number>();
  if (shop) items.forEach((x, i) => nameCount.set(twinName(x, i), (nameCount.get(twinName(x, i)) ?? 0) + 1));
  const nameOf = (raw: ListItem, i: number) =>
    (nameCount.get(twinName(raw, i)) ?? 0) > 1 ? `${twinName(raw, i)} (${schema.itemLabel.toLowerCase()} ${i + 1})` : twinName(raw, i);
  // The text a row is named by when it has some (see listRowTitle), so a blank row is told from one titled "Card 4".
  const ownTitle = (x: ListItem) => {
    if (shop) return lookOf(x)?.title ?? '';
    const t = schema.titleField ? x[schema.titleField] : Object.values(x).find((v) => typeof v === 'string' && v && v !== x.id);
    return typeof t === 'string' ? t.trim() : '';
  };
  // In a menu with submenus, the link each item shows under (null for a top-level one), so the rows show the
  // grouping the website will: removing a link can regroup the ones after it, and so can moving one where the host
  // moves single rows only (without `submenus`).
  const underOf: Array<string | null> = [];
  const underId: Array<string | null> = [];
  if (menuGroups(schema)) {
    const under = shownUnder(items);
    let top: { id: string; title: string } | null = null;
    items.forEach((it, i) => {
      if (!under[i]) top = { id: it.id, title: titleOf(it, i) };
      underOf[i] = under[i] && top ? top.title : null;
      underId[i] = under[i] && top ? top.id : null;
    });
  }
  // By ID, so a move between two links of the same name is still a regroup.
  parents.current = new Map(underId.length ? items.map((it, i) => [it.id, underId[i]]) : []);
  // Where each link stands in the menu visitors see: its submenu, its place there, and the top-level link above it.
  const places = menuGroups(schema) ? menuPlaces(items) : null;
  /** A menu row's place in its menu, for its look: a top-level link, or a submenu link and where its run starts and ends. */
  const menuClass = (i: number) => {
    const p = places?.[i];
    if (!p) return '';
    if (p.parent === null) return ' menu-top';
    return ` nested${p.position === 0 ? ' sub-first' : ''}${p.position === p.count - 1 ? ' sub-last' : ''}`;
  };
  /** Each top-level link's submenu: the titles of the links under it, empty for one with none. */
  const heads = places?.map((p, i) => (p.parent === null ? items.flatMap((x, k) => (places[k].parent === i ? [titleOf(x, k)] : [])) : []));
  /** What removing a link that heads a submenu does to its links: they show under the top-level link above instead. */
  const removeWords = (i: number) => {
    const under = heads?.[i];
    if (!under?.length) return '';
    const above = places![i].above;
    return above === null
      ? `${under[0]} then shows in the menu itself${under.length > 1 ? `, with ${listWords(under.slice(1))} under it` : ''}`
      : `${listWords(under)} then ${under.length === 1 ? 'shows' : 'show'} under ${titleOf(items[above], above)}`;
  };
  /** A move's tooltip and name, saying so when the move takes the link into or out of a submenu (#5926). */
  const moveWords = (i: number, direction: MoveDirection, to: number | null) => {
    const base = `Move ${schema.itemLabel.toLowerCase()} ${direction}`;
    if (!places || to === null) return { tip: base, also: '' };
    const lands = moveLandsUnder(items, i, to);
    if (lands === undefined || lands === underId[i]) return { tip: base, also: '' };
    const parent = lands === null ? null : items.find((x) => x.id === lands);
    const also = parent ? `, under ${titleOf(parent, items.indexOf(parent))}` : `, out of the ${underOf[i]} submenu`;
    return { tip: `${base}${also}`, also };
  };
  /** The "show under" switch of a menu link, named by the link it would show under, and what turning it changes. */
  const subWords = (i: number): { label?: string; hint?: string } => {
    const p = places?.[i];
    if (!p || p.above === null) return {};
    const label = `Show under ${titleOf(items[p.above], p.above)}`;
    if (p.parent !== null) {
      const after = items.flatMap((x, k) => (k > i && places![k].parent === p.parent ? [titleOf(x, k)] : []));
      return after.length ? { label, hint: `Turning this off also puts ${listWords(after)} under ${titleOf(items[i], i)}.` } : { label };
    }
    const under = items.flatMap((x, k) => (places![k].parent === i ? [titleOf(x, k)] : []));
    return under.length
      ? { label, hint: `Turning this on also puts ${listWords(under)} under ${titleOf(items[p.above], p.above)}.` }
      : { label };
  };
  const runtime = useStore((st) => st.runtime);
  const snapshot = useStore((st) => st.snapshot);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const pickBtn = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  /** Brings a photograph's picture in the sequence into view, clear of the Inspector's held header. */
  const revealTile = (id: string) =>
    requestAnimationFrame(() => document.getElementById(`list-head-${id}`)?.scrollIntoView?.({ block: 'nearest' }));
  const closePicker = (refocus: boolean) => {
    setPicking(false);
    if (refocus) requestAnimationFrame(() => pickBtn.current?.focus());
  };
  // While picked images are being added, the picker stays open: its own Cancel waits too (see ImagesPicker).
  const addingPicks = useRef(false);
  const [savingPicks, setSavingPicks] = useState(false);
  const addPicks = async (assetIds: string[], replace: string[]) => {
    addingPicks.current = true;
    setSavingPicks(true);
    const r = (await Promise.resolve(L({ kind: 'pick', assetIds, replace })).finally(() => {
      addingPicks.current = false;
      setSavingPicks(false);
    })) as { added: string[]; replaced: number } | null | undefined;
    if (!r) return false;
    setLanded({ ids: r.added, replaced: r.replaced, at: Date.now() });
    setFresh(r.added);
    return true;
  };
  // A gallery with nothing of its own yet says how to fill it. Its samples make room for the images that replace them.
  const samples = pickImages ? sampleRows(schema, items) : [];
  const samplesOnly = !!pickImages && startingSamples(schema, items);
  const pickFull = pickRoom(schema, items.length, samples.length) <= 0;
  const currentPageId = useStore((st) => st.pageId);
  // While a page is being added, Add waits until the list changes (or a moment passes, so a request that failed does not
  // block it for good): a second press adds neither a duplicate nor whichever page the picker moves on to.
  const [asked, setAsked] = useState<string | null>(null);
  const addPending = asked !== null && asked === ids;
  useEffect(() => {
    if (asked === null) return;
    const t = setTimeout(() => setAsked(null), MOVE_PENDING_MS);
    return () => clearTimeout(t);
  }, [asked]);
  const addable = schema.pageTeaser ? pagesToAdd(state, schema, items, currentPageId) : [];
  const [toAdd, setToAdd] = useState('');
  // While the page chooser is open: the page it highlights, or null when its search matches none.
  const [searching, setSearching] = useState<string | null | undefined>(undefined);
  const adding = addable.includes(toAdd) ? toAdd : (addable[0] ?? '');
  const L = onList;
  // Where each row's Move up and Move down take it (null: already first or last).
  const steps = moveSteps(items, grouped);
  // Moved as planned on the rows shown now, of the project's revision now (one that groups links): a change that
  // lands first refuses it, rather than leaving a link behind in another submenu.
  const moveTo = (
    it: ListItem,
    i: number,
    index: number,
    how: { pointer?: boolean; dragged?: boolean; tile?: boolean; fromTitle?: boolean } = {}
  ) => {
    const { pointer = false, dragged = false, tile = false, fromTitle = false } = how;
    // A second move planned on the same rows would be refused once the first lands: it waits for the first to show.
    const pending = after.current;
    if (grouped && pending?.kind === 'moved' && Date.now() - pending.at <= MOVE_PENDING_MS) return;
    const plan = locked ? null : planRowMove(items, grouped, i, index);
    if (!plan) return;
    const moved = {
      kind: 'moved' as const,
      id: it.id,
      direction: (index < i ? 'up' : 'down') as MoveDirection,
      index,
      from: i,
      title: titleOf(it, i),
      at: Date.now(),
      parents: new Map(parents.current),
      with: plan.with,
      pointer,
      dragged,
      tile,
      fromTitle
    };
    after.current = moved;
    // The rows are about to slide under a pointer that stays put: the result is shown, not a tooltip for whichever
    // button lands under it, until the pointer moves (#5926).
    if (pointer) holdTooltipsForPointer();
    setFresh([]);
    // A photograph moved from its picture is the one being worked on, its settings shown if another's were.
    if (tile && board) {
      setChosen(it.id);
      if (open && open !== it.id) setOpen(it.id);
    }
    const sent = L(
      grouped
        ? { kind: 'move', itemId: it.id, index, with: plan.with, top: plan.top, revision: snapshot?.revision }
        : { kind: 'move', itemId: it.id, index }
    );
    // A move refused claims nothing later, such as an Undo that happens to put the row there.
    void Promise.resolve(sent).then(
      (r) => r === null && after.current === moved && (after.current = null),
      () => undefined
    );
  };
  const move = (it: ListItem, i: number, direction: MoveDirection, how: { pointer?: boolean; fromTitle?: boolean } = {}) => {
    const to = steps[i]?.[direction] ?? null;
    if (to !== null) moveTo(it, i, to, how);
  };
  // Dragging a row: rows drag by their head, as layers do, and only within their own list. The line shows between
  // rows where it will land; the move buttons stay the way to do it without dragging.
  const canDrag = !locked && items.length > 1;
  // Off the rows (Add, the notes, outside the list) nothing would land: the line goes, and a drop there does nothing.
  const dragAway = () => {
    if (drag?.at !== null && drag) setDrag({ id: drag.id, at: null });
    setDropTop(null);
  };
  // Where a held row would land, from the pointer's height over the rows: before the first row whose middle is below
  // it. Over the rows, the 4px between them and a nested row's indent alike; off them (the order control, Add, the
  // notes, or past either end) nothing would land. `null` is no move: off the rows, or where the row already is.
  const slotAt = (e: React.DragEvent): { at: number; index: number; top: number } | 'off' | null => {
    if (!drag || !e.dataTransfer.types.includes(LIST_DRAG)) return 'off';
    const rows = [...(rootRef.current?.querySelectorAll<HTMLElement>(':scope .list-editor > .list-editor-item') ?? [])];
    const first = rows[0]?.getBoundingClientRect();
    const last = rows[rows.length - 1]?.getBoundingClientRect();
    const target = e.target as Element;
    const off =
      !target.closest?.('.list-editor-item') &&
      target.closest?.('.list-editor-order, .insp-add, .insp-link-row, .insp-note, .insp-pick-open, .insp-fill');
    if (off || !first || !last || e.clientY < first.top - 8 || e.clientY >= last.bottom + 4) return 'off';
    const at = rows.filter((r) => {
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2 < e.clientY;
    }).length;
    const from = items.findIndex((x) => x.id === drag.id);
    // A top-level link with its submenu lands only between top-level links' groups (dropSlot): the line shows there.
    const slot = from < 0 ? null : dropSlot(items, grouped, from, at);
    if (!slot) return null;
    const near = rows[Math.min(slot.at, rows.length - 1)];
    // Inside a submenu's run the rows meet with no gap: the line sits on the seam rather than over the row above.
    const seam =
      slot.at < rows.length &&
      slot.at > 0 &&
      near.classList.contains('nested') &&
      !near.classList.contains('sub-first') &&
      !near.hasAttribute('data-open') &&
      !rows[slot.at - 1].hasAttribute('data-open');
    return { ...slot, top: slot.at < rows.length ? near.offsetTop - (seam ? 1 : 3) : near.offsetTop + near.offsetHeight + 1 };
  };
  const dragOver = (e: React.DragEvent) => {
    const slot = slotAt(e);
    if (slot === 'off') return dragAway();
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (drag && drag.at !== (slot?.at ?? null)) setDrag({ id: drag.id, at: slot?.at ?? null });
    setDropTop(slot?.top ?? null);
    const from = drag ? items.findIndex((x) => x.id === drag.id) : -1;
    setDropNested(!!places && !!slot && from >= 0 && !!moveLandsUnder(items, from, slot.index));
  };
  // Read from the drop itself, so the last place shown is the one taken even before the list has drawn it.
  const drop = (e: React.DragEvent) => {
    if (!drag) return;
    const slot = slotAt(e);
    if (slot !== 'off') e.preventDefault();
    const from = items.findIndex((x) => x.id === drag.id);
    if (from >= 0 && slot && slot !== 'off') moveTo(items[from], from, slot.index, { pointer: true, dragged: true });
    setDrag(null);
    setDropTop(null);
  };
  // A menu that limits its top level apart from its submenus (#1931): its count, and once the top level is full, Add
  // has no room there, while each link at the top level can still take one under it (addUnder).
  const room = schema.maxTopLevel !== undefined ? menuRoom(schema, items) : null;
  const addNote =
    addLimitNote(items.length, schema.itemLabel, schema.max, schema.min) ??
    (room ? topLevelFullNote(room.topLevel, room.maxTopLevel, schema.itemLabel, room.sub) : null);
  // In a header menu each link at the top level takes a new one at the end of its submenu while the menu has room for
  // another link, whether or not its top level is full (#4084); in another menu, once its top level is full.
  const addUnder = grouped ? menuRoom(schema, items).sub : !!room && !room.top && room.sub;
  const removeNote = removeLimitNote(items.length, schema.itemLabel, schema.min, schema.max);
  // A fixed-size list gives one reason for both actions.
  const removeNoteShared = removeNote !== null && removeNote === addNote;
  // Rows that are only a Shopify store's products or collections can't be filled while the site has none (#4225): in
  // place of Add, where to connect one. Rows already there stay, to clear or remove. In a component's design no row is
  // ever filled from a store, connected or not, so it is left as it is there.
  const rowFields = Object.values(schema.fields);
  const needsStore =
    !everywhere && rowFields.length > 0 && rowFields.every((f) => f.type === 'shopify') && !isShopifyConnection(state.site.shopify);
  const last = lastFields ?? [];
  const ordered = [
    ...Object.entries(schema.fields).filter(([key]) => !last.includes(key)),
    ...Object.entries(schema.fields).filter(([key]) => last.includes(key))
  ];
  const fields = groupFields(ordered.map(([key, s]) => ({ key, schema: s, data: null })));
  // Settings that do nothing for an item are left out of its editor; what they hold stays for a switch back.
  const fieldsOf = (it: ListItem, i: number) => {
    // A menu's first link has no link above it to show under: its switch would do nothing.
    const hidden = [...(hiddenFields?.(it) ?? []), ...(places && i === 0 ? ['sub'] : [])];
    return hidden?.length
      ? groupFields(ordered.filter(([key]) => !hidden.includes(key)).map(([key, s]) => ({ key, schema: s, data: null })))
      : fields;
  };
  // What each row previews under its name (#6756): the copy the page shows of the item, the same field on every row, so
  // a row is found by what the page says. Not a menu's links, whose destination says where each goes, nor a gallery's
  // photographs, which are their pictures.
  const effective = items.map((x) => effectiveItem(state, schema, x));
  const hiddenEverywhere = hiddenFields
    ? Object.keys(schema.fields).filter((k) => items.length > 0 && items.every((x) => hiddenFields(x).includes(k)))
    : [];
  const previewKey = places || board ? undefined : listPreviewField(schema, effective, hiddenEverywhere);
  // The picture or icon each row leads with, in one column: a list whose items show either keeps the column on every
  // row, empty where an item has none, so the names line up and a missing picture is seen.
  const mediaFields = Object.entries(schema.fields).filter(([, f]) => f.type === 'image' || f.type === 'icon');
  const iconOf = (raw: ListItem) => {
    const key = mediaFields.find(([k, f]) => f.type === 'icon' && typeof raw[k] === 'string' && raw[k])?.[0];
    return key ? (raw[key] as string) : undefined;
  };
  const mediaColumn = !!shop || (!board && !places && mediaFields.length > 0 && items.some((x) => imageOf(x) || iconOf(x)));
  /** What a row says about its item: its name and picture, and what is wrong with it, in words. */
  const rowState = (it: ListItem, i: number) => {
    const notes = annotate?.(it, i);
    const noteOf = (field: string) => notes?.fields.find((n) => n.field === field);
    const thumb = imageOf(it);
    const icon = thumb ? undefined : iconOf(it);
    const title = titleOf(it, i);
    // A row with nothing to name it by says so, rather than passing its place in the list off as a title.
    const untitled = !thumb && !ownTitle(effectiveItem(state, schema, it));
    // Fields the component requires that this item leaves empty: the closed row says it is incomplete.
    const empty = Object.entries(schema.fields).filter(
      ([k, f]) => !hiddenFields?.(it).includes(k) && missingNote(f, Object.hasOwn(it, k) ? it[k] : f.default)
    );
    const required = empty.length
      ? `${listWords(empty.map(([, f]) => f.label))} ${empty.length === 1 ? 'is' : 'are'} required.`
      : undefined;
    const incomplete = required && `Incomplete: ${required}`;
    // An edit of one of its fields that was refused is said on the closed row too, until the row is opened.
    const refusedHere = refused
      ? Object.keys(schema.fields)
          .map((k) => refused({ itemId: it.id, field: k }))
          .find(Boolean)
      : undefined;
    // A contact link that opens something other than its text is a caution; the rest are problems to fix.
    const mismatch = linkPairs?.map((p) => contactMismatch(it[p.text], it[p.link])).find(Boolean);
    // Where the link goes, as the open row's note words it (ContactMismatch): the visible text is already the name.
    const look = lookOf(it);
    const caution = mismatch
      ? `${/^mailto:/i.test(mismatch.opens) ? 'Link emails' : /^tel:/i.test(mismatch.opens) ? 'Link calls' : 'Link opens'} ${mismatch.opens.replace(/^(mailto|tel):/i, '')}.`
      : look?.caution;
    const problem = refusedHere ?? notes?.fields.find((n) => n.error)?.error;
    const flag = problem ?? caution ?? incomplete;
    // What the closed row says under its name, in words: red as its field says it once open, amber for a caution.
    const says = [
      problem ? { text: problem, tone: 'error' } : caution ? { text: caution, tone: 'caution' } : null,
      required && required !== problem ? { text: required, tone: 'error' } : null
    ].filter((x): x is { text: string; tone: string } => !!x);
    // The copy the page shows of it, under its name; an item with nothing to name it by is told from others like it by
    // the opening words of what it does have. Not when its row already says what it is (a form question's kind).
    const own = effectiveItem(state, schema, it);
    const shown = previewKey && !hiddenFields?.(it).includes(previewKey) ? listFieldText(schema.fields[previewKey], own[previewKey]) : '';
    // An untitled row whose list previews nothing, or whose preview is empty, shows the copy it does have, by the same
    // rules (listPreviewField): never a hidden field, a badge or an icon's name.
    const fallbackKey =
      untitled && !(shown && shown !== title)
        ? listPreviewField(schema, [own], [...(previewKey ? [previewKey] : []), ...(hiddenFields?.(it) ?? [])])
        : undefined;
    const fallback = fallbackKey ? listFieldText(schema.fields[fallbackKey], own[fallbackKey]) : '';
    // Heard whole; seen bounded, then fitted to its lines.
    const spoken = notes?.summary ? undefined : shown && shown !== title ? shown : fallback || undefined;
    const excerpt = spoken && clip(spoken);
    const emphasis = listItemEmphasis(schema, it) ?? look?.badge;
    // What a row with nothing to name it by says in its place.
    const blank = look?.placeholder ?? `Untitled ${schema.itemLabel.toLowerCase()}`;
    return { notes, noteOf, thumb, icon, title, untitled, flag, says, excerpt, spoken, emphasis, look, blank };
  };
  return (
    <div
      className="field"
      role="group"
      aria-labelledby={labelId}
      aria-describedby={[error && `${labelId}-error`, locked && lockedNoteId].filter(Boolean).join(' ') || undefined}
      data-list={name}
      ref={rootRef}
      // The whole field takes a held row (dragOver), so the line above the first row, over the gap under the label,
      // takes a drop as surely as the rows do.
      onDragOver={drag ? dragOver : undefined}
      onDragLeave={drag ? (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && dragAway() : undefined}
      onDrop={drop}
    >
      <div className="field-label" id={labelId}>
        <span className="grow">
          {schema.label}
          {schema.required && <RequiredMark />}
        </span>
        <span className="insp-count">
          <span aria-hidden="true">
            {/* A menu's top level fills first; its total joins once it is near its own limit (heard in full below). */}
            {room?.maxTopLevel !== undefined
              ? schema.max !== undefined && items.length >= schema.max - 5
                ? menuCountText(room.topLevel, room.maxTopLevel, items.length, schema.max)
                : topLevelCountText(room.topLevel, room.maxTopLevel)
              : countText(shownCount, schema.max)}
          </span>
          <span className="sr-only">
            {room?.maxTopLevel !== undefined ? `${topLevelCountLabel(room.topLevel, room.maxTopLevel)}, ` : ''}
            {countLabel(shownCount, schema.itemLabel, schema.max)}
            {shownCount !== items.length ? ' once the chosen ones are added' : ''}
          </span>
        </span>
      </div>
      {error && (
        <div className="field-error" id={`${labelId}-error`}>
          {error}
        </div>
      )}
      <div className="list-editor" data-drag={drag ? '' : undefined} data-previews={previewKey || shop ? '' : undefined}>
        {shop?.note}
        {order && (
          <div className="list-editor-order">
            {typeof order.control === 'function' ? order.control(locked ? lockedNoteId : undefined) : order.control}
            {locked && (
              <p className="insp-note muted" id={lockedNoteId}>
                {locked}
              </p>
            )}
          </div>
        )}
        {/* The photographs, as one numbered sequence: Choose images… draws its own here while it is open. */}
        {board && (
          <div
            ref={setSeqSlot}
            className="list-editor-seq"
            data-compact={compact || undefined}
            // Held, the sequence keeps balanced rows: three to a row up to six (as the page's own grid), then wider.
            style={
              compact
                ? ({ '--seq-cols': items.length <= 6 ? 3 : items.length <= 12 ? 4 : items.length <= 20 ? 5 : 6 } as CSSProperties)
                : undefined
            }
          >
            {!picking && items.length > 0 && (
              <GallerySequence
                label={`${typeof schema.label === 'string' ? schema.label : 'Images'}, in order`}
                tiles={items.map((it, i) => {
                  const st = rowState(it, i);
                  const gone = st.thumb && snapshot?.missingAssets.find((m) => m.assetId === st.thumb!.id);
                  return {
                    id: it.id,
                    asset: st.thumb ?? null,
                    name: st.untitled ? st.blank : nameOf(it, i),
                    fresh: fresh.includes(it.id),
                    missing: gone ? filesWrong(gone) : null,
                    problem: st.says.map((x) => x.text).join(' ') || undefined,
                    // What its row says under its name (its own focus point), said on its picture as well.
                    note: st.notes?.meta,
                    hidden: st.notes?.hidden
                  };
                })}
                active={chosenId}
                tileId={(id) => `list-head-${id}`}
                controls={(id) => `list-item-${id}`}
                expanded={(id) => openId === id}
                onActivate={(id) => {
                  // A second press on the open photograph closes its settings; it stays chosen.
                  if (openId === id) {
                    setOpen(null);
                    return revealTile(id);
                  }
                  setChosen(id);
                  setOpen(id);
                  requestAnimationFrame(() => document.getElementById(`list-open-${id}`)?.scrollIntoView?.({ block: 'nearest' }));
                }}
                onMove={(id, at, pointer) => {
                  const from = items.findIndex((x) => x.id === id);
                  const slot = from < 0 ? null : dropSlot(items, grouped, from, at);
                  if (slot) moveTo(items[from], from, slot.index, { tile: true, pointer });
                }}
                movable={() => !locked && items.length > 1}
                devUrl={devUrl}
              />
            )}
          </div>
        )}
        {items.map((it, i) => {
          // Shown as its photographs, the list draws one item's row: the photograph chosen in the sequence, with its moves
          // and its settings. The others keep the region their picture controls, empty and hidden.
          if (board && (it.id !== chosenId || picking))
            return (
              <div
                key={it.id}
                className="list-editor-body"
                id={`list-item-${it.id}`}
                role="group"
                aria-labelledby={`list-head-${it.id}`}
                hidden
              />
            );
          const { notes, noteOf, thumb, icon, title, untitled, flag, says, excerpt, spoken, emphasis, look, blank } = rowState(it, i);
          const isOpen = openId === it.id;
          // A closed row's lines under its name (what it is, the copy it shows, what is wrong) run across the whole row,
          // under its actions too (#5851, #6756): how many there are sets the room its name leaves them.
          const actions = (canDrag ? 2 : 0) + (addUnder && underId[i] === null ? 1 : 0) + 1;
          // A store's product runs its price, handle and where else it is under the buttons too (#6870), as every row of the
          // list does, so rows of one list keep one layout.
          const wide = !isOpen && (!!notes?.summary || !!excerpt || says.length > 0 || !!look);
          // The open item's place in the list, said in its held head: a menu link says its place in its submenu instead,
          // and a gallery's photograph its place in the sequence.
          const position = isOpen && !places && !board && items.length > 1 ? `${schema.itemLabel} ${i + 1} of ${items.length}` : null;
          return (
            <div
              key={it.id}
              className={`list-editor-item${menuClass(i)}${board ? ' list-editor-chosen' : ''}`}
              data-open={isOpen || undefined}
              data-dragging={drag?.id === it.id || undefined}
              data-moved={movedId === it.id || undefined}
              onBlur={movedId === it.id ? (e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setMoved(null) : undefined}
            >
              <div
                className="list-editor-head"
                data-wide={wide || undefined}
                style={wide ? ({ '--list-acts': actions } as CSSProperties) : undefined}
                // Shown as its photographs, Alt with an arrow key moves the chosen one from its row as from its picture.
                onKeyDown={
                  board && canDrag
                    ? (e) => {
                        if (!e.altKey || e.metaKey || e.ctrlKey) return;
                        const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
                        const earlier = e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
                        const later = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
                        if (!earlier && !later) return;
                        e.preventDefault();
                        // From its title, focus stays there; from a move button, as that button's own press.
                        move(it, i, earlier ? 'up' : 'down', {
                          fromTitle: e.target === e.currentTarget.querySelector('.title')
                        });
                      }
                    : undefined
                }
                draggable={canDrag && !board}
                onDragStart={(e) => {
                  if (!canDrag || board) return;
                  e.dataTransfer.setData(LIST_DRAG, it.id);
                  e.dataTransfer.effectAllowed = 'move';
                  // The head alone, so an open row's form doesn't cover the places it could go.
                  e.dataTransfer.setDragImage(e.currentTarget, 16, 16);
                  setDrag({ id: it.id, at: null });
                }}
                onDragEnd={() => {
                  setDrag(null);
                  setDropTop(null);
                }}
              >
                {/* The chevron and title are one disclosure button, so the whole leading area opens the item. */}
                <button
                  className="title"
                  // Its picture in the sequence is its heading there; this shows and hides its settings too.
                  id={board ? `list-open-${it.id}` : `list-head-${it.id}`}
                  aria-expanded={openId === it.id}
                  aria-controls={`list-item-${it.id}`}
                  // Named by the item alone; what the row says under the name describes it, so a preview of its copy is
                  // heard after the name rather than as part of it.
                  aria-labelledby={`list-name-${it.id}`}
                  aria-describedby={[
                    // Open, its place is said in its head instead.
                    untitled && !position && `list-ord-${it.id}`,
                    heads?.[i]?.length && `list-sub-mark-${it.id}`,
                    emphasis && `list-badge-${it.id}`,
                    `list-says-${it.id}`,
                    flag && `list-flag-${it.id}`
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={(e) => {
                    const head = e.currentTarget;
                    const opening = openId !== it.id;
                    setOpen(opening ? it.id : null);
                    // The row stays where the author can see it (#5851). Closed, a head that was held at the top over
                    // its own settings goes back to its place in the list, which may be above the view; opened low in
                    // the view, it brings its first setting into sight with it.
                    requestAnimationFrame(() => {
                      if (!head.isConnected) return;
                      // Shown as its photographs, closing goes back to the whole sequence with this one marked in it.
                      if (board && !opening) return revealTile(it.id);
                      const body = opening ? document.getElementById(`list-item-${it.id}`) : null;
                      const first = body && !body.hidden ? firstControl(body) : null;
                      (first ?? head).scrollIntoView?.({ block: 'nearest' });
                    });
                  }}
                >
                  <DisclosureMark />
                  {look?.pending ? (
                    // Waiting for the store: its picture's place says so.
                    <span className="list-editor-thumb list-editor-store-thumb is-blank is-pending">
                      <Spinner decorative />
                    </span>
                  ) : look ? (
                    <StoreThumb url={look.image} className="list-editor-thumb list-editor-store-thumb" />
                  ) : thumb && devUrl ? (
                    <span className="list-editor-thumb" aria-hidden="true">
                      <AssetImage key={missingKey(snapshot, thumb.id)} asset={thumb} devUrl={devUrl} cover alt="" loading="lazy" />
                    </span>
                  ) : icon && mediaColumn ? (
                    <span className="list-editor-thumb list-editor-icon" aria-hidden="true">
                      <IconGlyph name={icon} size={16} />
                    </span>
                  ) : mediaColumn ? (
                    <span className="list-editor-thumb list-editor-no-media" aria-hidden="true" />
                  ) : null}
                  <span className="list-editor-text">
                    <span className="list-editor-line">
                      <span
                        className={`list-editor-name${untitled ? ' untitled' : ''}${look?.code ? ' code' : ''}${look?.pending ? ' pending' : ''}`}
                        dir="auto"
                      >
                        <span id={`list-name-${it.id}`}>{untitled ? blank : title}</span>
                        {/* Its place in the list, which its move and remove buttons are named by: heard after its name. */}
                        {untitled && (
                          <span className="sr-only" id={`list-ord-${it.id}`}>
                            , {title}
                          </span>
                        )}
                        {/* A link that opens a submenu for visitors says so, beside its name, as the visitor's menu marks it. */}
                        {heads?.[i]?.length ? (
                          <span className="list-editor-sub-mark" id={`list-sub-mark-${it.id}`}>
                            <span className="sr-only">, </span>Submenu
                          </span>
                        ) : null}
                      </span>
                      {/* How the page sets it apart (a quote set large), beside its name and heard after it. */}
                      {emphasis && (
                        <span className="badge list-editor-badge" id={`list-badge-${it.id}`}>
                          {emphasis}
                        </span>
                      )}
                    </span>
                    {/* Everything under the name describes the row (aria-describedby), apart from what is wrong, which its
                      own description says once. */}
                    <span className="list-editor-says" id={`list-says-${it.id}`}>
                      {position && (
                        <span className="list-editor-meta list-editor-place">
                          <span className="sr-only">, </span>
                          {position}
                        </span>
                      )}
                      {/* The submenu shows which link a closed row is under; open, its held head says so in words. */}
                      {underOf[i] &&
                        (isOpen ? (
                          <span className="list-editor-meta">
                            <span className="sr-only">, </span>Under {underOf[i]}
                            {places && `, ${places[i].position + 1} of ${places[i].count}`}
                          </span>
                        ) : (
                          <span className="sr-only">
                            , Under {underOf[i]}
                            {places && `, ${places[i].position + 1} of ${places[i].count}`}
                          </span>
                        ))}
                      {/* A product says what the page shows of it under its name (its price), and its handle when another row
                        has its name. */}
                      {look && (look.preview || look.also || (twinRoute(it, i) && !look.code && !isOpen)) && (
                        <span className="list-editor-meta">
                          <span className="sr-only">, </span>
                          <Facts>
                            {look.preview ?? ''}
                            {/* Open, the Product button just under the head says it, at full width. */}
                            {twinRoute(it, i) && !look.code && !isOpen ? (
                              <span className="list-editor-handle">{twinRoute(it, i)}</span>
                            ) : (
                              ''
                            )}
                            {look.also ?? ''}
                          </Facts>
                        </span>
                      )}
                      {/* A menu link says its page's address in its destination line instead (menu-links.ts). */}
                      {!look && !places && twinRoute(it, i) && (
                        <span className="list-editor-meta">
                          <span className="sr-only">, </span>
                          {twinRoute(it, i)}
                        </span>
                      )}
                      {/* Open, its own field shows the copy just under it. */}
                      {excerpt && !isOpen && (
                        <>
                          {/* Heard whole; seen fitted to two lines on whole words (fitExcerpt). */}
                          <span className="sr-only" dir="auto">
                            , {spoken}
                          </span>
                          {/* Its own direction, so a quote in another script ends where it ends. */}
                          <span className="list-editor-meta list-editor-excerpt" dir="auto" data-full={excerpt} aria-hidden="true" />
                        </>
                      )}
                      {/* Its place in the gallery, as its picture's number in the sequence above says it. */}
                      {board && (
                        <span className="list-editor-meta">
                          <span className="sr-only">, </span>
                          {schema.itemLabel} {i + 1} of {items.length}
                        </span>
                      )}
                      {notes?.meta && (
                        <span className="list-editor-meta">
                          <span className="sr-only">, </span>
                          {notes.meta}
                        </span>
                      )}
                      {/* What of it the page hides, and where: plainer at the size the preview shows (#6434). */}
                      {notes?.hidden?.map((h) => (
                        <span key={h.partId} className="list-editor-meta list-editor-hidden" data-here={h.here || undefined}>
                          <span className="sr-only">, </span>
                          <EyeOff aria-hidden="true" />
                          {h.text}
                        </span>
                      ))}
                      {/* What the item is, while its own settings are out of sight; open, they say it. */}
                      {!isOpen && notes?.summary && (
                        <span className="list-editor-meta">
                          <span className="sr-only">, </span>
                          {notes.summary}
                        </span>
                      )}
                      {/* Read once, as the row's description (below); seen here while the row is closed. */}
                      {!isOpen &&
                        says.map((x) =>
                          x.tone === 'error' ? (
                            <span key={x.text} className="field-error list-editor-status" aria-hidden="true">
                              {x.text}
                            </span>
                          ) : (
                            <span key={x.text} className="insp-check list-editor-status" aria-hidden="true">
                              <TriangleAlert />
                              {x.text}
                            </span>
                          )
                        )}
                    </span>
                  </span>
                </button>
                {/* Outside the button, so the problem describes the row without becoming part of its name. */}
                {flag && (
                  <span className="sr-only" id={`list-flag-${it.id}`}>
                    {says.map((x) => x.text).join(' ')}
                  </span>
                )}
                {/* While the order is set elsewhere, or the list has one item, there is no move to offer; a locked list's
                  note above the rows says why. */}
                {/* At either end the move there is unavailable but stays in the Tab order (aria-disabled), so a row that
                  reaches an end keeps the focus and says why the move is off. */}
                {/* Each link at the top level takes a link under it, at the end of its submenu, full top level or not. It comes
                  before the moves, so a submenu link's moves and Remove stand in the same columns as its top-level link's. */}
                {addUnder && underId[i] === null && (
                  <Tooltip label={`Add a ${schema.itemLabel.toLowerCase()} under ${titleOf(it, i)}`}>
                    <button
                      className="icon-btn sm list-editor-add-under"
                      aria-label={`Add a ${schema.itemLabel.toLowerCase()} under ${nameOf(it, i)}`}
                      aria-disabled={addPending || undefined}
                      onClick={() => {
                        // Its place is counted on the rows shown now: a second press waits until the first one's row shows.
                        if (addPending) return;
                        setAsked(ids);
                        let end = i + 1;
                        while (end < items.length && underId[end] !== null) end++;
                        const added = { kind: 'added' as const, before: items.map((x) => x.id) };
                        after.current = added;
                        const sent = L({ kind: 'insert', item: { sub: true }, index: end, revision: snapshot?.revision });
                        // Refused (the project moved on), it claims no link added later, by anyone.
                        void Promise.resolve(sent).then(
                          (r) => r === null && after.current === added && (after.current = null),
                          () => undefined
                        );
                      }}
                    >
                      <Plus />
                    </button>
                  </Tooltip>
                )}
                {canDrag && (
                  <>
                    {/* A top-level link that takes a submenu along is last once its submenu ends the list. A move's tooltip
                      opens away from where it goes, so the row it passes stays in sight. */}
                    <Tooltip
                      label={steps[i].up === null ? 'Already first' : board ? 'Move earlier' : moveWords(i, 'up', steps[i].up).tip}
                      side="bottom"
                      align="end"
                    >
                      <button
                        className="icon-btn sm"
                        aria-label={`Move ${nameOf(it, i)} ${board ? 'earlier' : 'up'}${moveWords(i, 'up', steps[i].up).also}`}
                        id={`list-up-${it.id}`}
                        aria-disabled={steps[i].up === null || undefined}
                        onClick={(e) => move(it, i, 'up', { pointer: e.detail > 0 })}
                      >
                        {/* In the sequence, earlier is the picture before it on the row. */}
                        {board ? <ArrowLeft className="seq-arrow" /> : <ArrowUp />}
                      </button>
                    </Tooltip>
                    <Tooltip
                      label={steps[i].down === null ? 'Already last' : board ? 'Move later' : moveWords(i, 'down', steps[i].down).tip}
                      side="top"
                      align="end"
                    >
                      <button
                        className="icon-btn sm"
                        aria-label={`Move ${nameOf(it, i)} ${board ? 'later' : 'down'}${moveWords(i, 'down', steps[i].down).also}`}
                        id={`list-down-${it.id}`}
                        aria-disabled={steps[i].down === null || undefined}
                        onClick={(e) => move(it, i, 'down', { pointer: e.detail > 0 })}
                      >
                        {board ? <ArrowRight className="seq-arrow" /> : <ArrowDown />}
                      </button>
                    </Tooltip>
                  </>
                )}
                <Tooltip
                  label={
                    removeNote ??
                    (removeWords(i)
                      ? `Remove ${schema.itemLabel.toLowerCase()}, and ${removeWords(i)}`
                      : `Remove ${schema.itemLabel.toLowerCase()}`)
                  }
                  side="top"
                  align="end"
                >
                  <button
                    className="icon-btn sm list-editor-remove"
                    aria-label={`Remove ${nameOf(it, i)}${removeWords(i) ? `, and ${removeWords(i)}` : ''}`}
                    aria-disabled={removeNote ? true : undefined}
                    aria-describedby={removeNote ? (removeNoteShared ? addNoteId : removeNoteId) : undefined}
                    onClick={() => {
                      if (removeNote) return;
                      const regroup = removeWords(i);
                      const next = (items[i + 1] ?? items[i - 1])?.id ?? null;
                      after.current = {
                        kind: 'removed',
                        focus: next,
                        said: regroup ? `${regroup[0].toUpperCase()}${regroup.slice(1)}.` : undefined
                      };
                      setFresh([]);
                      // Shown as its photographs, the next one along is the one worked on, open if this one was.
                      if (board) {
                        setChosen(next);
                        if (openId === it.id) setOpen(next);
                      }
                      L({ kind: 'remove', itemId: it.id, title: nameOf(it, i) });
                    }}
                  >
                    <Trash2 />
                  </button>
                </Tooltip>
                {/* The hairline an open row's head draws while it is held at the top of the Inspector over its own settings. */}
                {isOpen && <span className="list-editor-stuck" aria-hidden="true" />}
              </div>
              {/* The controlled region always exists, so aria-controls resolves while the item is closed. */}
              {/* Named by its row, so a field inside is heard as this item's. */}
              <div
                className="list-editor-body"
                id={`list-item-${it.id}`}
                role="group"
                aria-labelledby={`list-head-${it.id}`}
                hidden={openId !== it.id}
                {...(openId === it.id ? reveal.handlers : {})}
              >
                {openId === it.id && (
                  <>
                    {notes?.hidden?.map(
                      (h) =>
                        h.action && (
                          <button key={h.partId} type="button" className="btn btn-sm insp-inline-btn" onClick={h.action.run}>
                            <EyeOff /> {h.action.label}
                          </button>
                        )
                    )}
                    <FieldGroups
                      groups={fieldsOf(it, i)}
                      render={({ key, schema: fs, label }) => {
                        const teaser = teaserFieldNote(state, schema, it, key);
                        const note = noteOf(key);
                        // What else the submenu switch moves, said under it before it is turned (#5926).
                        const subNote = key === 'sub' ? subWords(i).hint : undefined;
                        const editor = (
                          <FieldHome key={key} part={`item:${it.id}:${key}`} alive={itemAlive?.(it.id, key)}>
                            <ImagePlaceItem.Provider value={{ id: it.id, text: rowWords(it, key) }}>
                              <ShopifyPlacesContext.Provider value={shop ? shop.places(i) : null}>
                                <ScalarField
                                  schema={fs as ScalarPropSchema}
                                  label={(key === 'sub' && subWords(i).label) || label}
                                  value={Object.hasOwn(it, key) ? it[key] : (fs as { default?: unknown }).default}
                                  onChange={(v, edit) => {
                                    // Once the gallery is worked on, the photographs just added stop saying New.
                                    if (fresh.length) setFresh([]);
                                    L({ kind: 'field', itemId: it.id, field: key, value: v, edit });
                                  }}
                                  read={read && (() => readItemField(read(), it.id, key))}
                                  state={state}
                                  hint={
                                    // A page card's picture says where it comes from, and then that it has a focus point of its own.
                                    note?.hint && teaser?.hint ? (
                                      <>
                                        {teaser.hint} {note.hint}
                                      </>
                                    ) : (
                                      (note?.hint ?? teaser?.hint)
                                    )
                                  }
                                  placeholder={teaser?.placeholder}
                                  error={refused?.({ itemId: it.id, field: key }) ?? note?.error}
                                  action={note?.action}
                                  onLive={fs.type === 'string' ? reveal.typed(key) : undefined}
                                  onRevert={fs.type === 'string' ? reveal.reverted(key) : undefined}
                                  notedBy={
                                    subNote
                                      ? `list-sub-${it.id}`
                                      : linkPairs?.some((p) => p.link === key && contactMismatch(it[p.text], it[p.link]))
                                        ? `contact-${it.id}-${key}`
                                        : undefined
                                  }
                                  everywhere={everywhere}
                                  linkStart={linkStarts?.[key]}
                                  linkWords={pairedWords(linkPairs, schema.fields, it, key)}
                                />
                              </ShopifyPlacesContext.Provider>
                            </ImagePlaceItem.Provider>
                          </FieldHome>
                        );
                        const noted = subNote ? (
                          <Fragment key={key}>
                            {editor}
                            <p className="insp-note muted list-editor-sub-note" id={`list-sub-${it.id}`}>
                              {subNote}
                            </p>
                          </Fragment>
                        ) : (
                          editor
                        );
                        const shown = itemField ? <Fragment key={key}>{itemField(it, key, noted)}</Fragment> : noted;
                        return last.includes(key) ? (
                          <div key={key} className="list-editor-last">
                            {shown}
                          </div>
                        ) : (
                          shown
                        );
                      }}
                    />
                    {linkPairs?.map((p) => (
                      <ContactMismatch
                        key={p.link}
                        id={`contact-${it.id}-${p.link}`}
                        field={p.link}
                        text={it[p.text]}
                        link={it[p.link]}
                        onRepair={(link, label, revision) =>
                          L({ kind: 'repair', itemId: it.id, field: p.link, value: link, label, revision })
                        }
                      />
                    ))}
                  </>
                )}
              </div>
            </div>
          );
        })}
        {pickImages && (
          <>
            {!picking && (items.length === 0 || samplesOnly) && (
              <p className="insp-note muted">
                {items.length
                  ? `These are sample ${schema.itemLabel.toLowerCase()}s. Choose images from Assets to replace them.`
                  : emptyPickNote(schema)}
              </p>
            )}
            {/* Gives way to the picker it opens, whose own Add and Cancel close it: nothing sits between the gallery's
                sequence above and the pictures to choose from, and one way of adding is open at a time. */}
            {!picking && (
              <button
                ref={pickBtn}
                className={`btn btn-sm insp-pick-open${!picking && (items.length === 0 || samplesOnly) ? ' btn-primary' : ''}`}
                aria-expanded={picking}
                aria-controls={picking ? pickerId : undefined}
                aria-disabled={(pickFull && !picking) || savingPicks ? true : undefined}
                aria-busy={savingPicks || undefined}
                aria-describedby={pickFull && !picking && addNote ? addNoteId : undefined}
                onClick={() => {
                  if (picking) return addingPicks.current ? undefined : closePicker(true);
                  if (pickFull) return;
                  setFresh([]);
                  setPicking(true);
                }}
              >
                <Images /> Choose images…
              </button>
            )}
            {picking && (
              <div id={pickerId}>
                <ImagesPicker
                  schema={schema}
                  items={items}
                  state={state}
                  onAdd={addPicks}
                  onClose={closePicker}
                  seqSlot={seqSlot}
                  onTotal={setProjected}
                  noteOf={(id) => {
                    const i = items.findIndex((x) => x.id === id);
                    return i < 0 ? undefined : annotate?.(items[i], i);
                  }}
                />
              </div>
            )}
          </>
        )}
        {dropTop !== null && (
          <div className="list-editor-drop" style={{ top: dropTop }} data-nested={dropNested || undefined} aria-hidden="true" />
        )}
        {schema.pageTeaser ? (
          // A page list adds a card for a page chosen here; each page appears once.
          addable.length > 0 ? (
            <div className="insp-link-row list-editor-add-page">
              {/* One page left: the button names it. Otherwise the page chooser the link editor uses, offering the pages
                  this list doesn't have yet. */}
              {addable.length > 1 && (
                <PagePicker
                  key={ids}
                  state={state}
                  pages={addable}
                  value={adding}
                  label={`${schema.itemLabel} to add`}
                  currentNote="chosen"
                  describedBy={addNote ? addNoteId : undefined}
                  onPick={setToAdd}
                  onActive={setSearching}
                />
              )}
              {/* While the chooser is open, Add takes the page it highlights (Enter's choice), and a press keeps focus in
                  it so the list doesn't close and move Add out from under the pointer. */}
              <button
                className="btn btn-sm insp-add"
                aria-label={
                  addable.length === 1
                    ? `Add ${state.pages[addable[0]].title}, ${isDraftPage(state, state.pages[addable[0]]) ? 'Draft, ' : ''}${state.pages[addable[0]].route}`
                    : undefined
                }
                aria-disabled={addNote || addPending || searching === null ? true : undefined}
                aria-describedby={addNote ? addNoteId : undefined}
                onMouseDown={searching !== undefined ? (e) => e.preventDefault() : undefined}
                onClick={() => {
                  const page = searching === undefined ? adding : searching;
                  if (addNote || addPending || !page) return;
                  after.current = { kind: 'added', before: items.map((x) => x.id) };
                  setAsked(ids);
                  L({ kind: 'insert', item: { [schema.pageTeaser!.link]: { type: 'page', target: page } } });
                }}
              >
                <Plus /> Add {addable.length === 1 ? state.pages[addable[0]].title : schema.itemLabel.toLowerCase()}
                {addable.length === 1 && isDraftPage(state, state.pages[addable[0]]) && <span className="badge">Draft</span>}
              </button>
            </div>
          ) : (
            <p className="insp-note muted">
              {items.length ? 'Every other page of the site is in this list.' : 'Add another page to the site to list it here.'}
            </p>
          )
        ) : pickOnly || picking ? null : needsStore ? (
          // A full list says, beside it, to remove one first: it is the rows it has that are waiting for products.
          <ConnectStoreNote then={`${addNote ? 'choose each' : 'add a'} ${schema.itemLabel.toLowerCase()}`} />
        ) : (
          <button
            className="btn btn-sm insp-add"
            aria-disabled={addNote ? true : undefined}
            aria-describedby={addNote ? addNoteId : undefined}
            onClick={() => {
              if (addNote) return;
              after.current = { kind: 'added', before: items.map((x) => x.id) };
              setFresh([]);
              L({ kind: 'insert' });
            }}
          >
            {/* Beside Choose images…, this one adds a row to fill in by hand. */}
            <Plus /> Add {schema.itemLabel.toLowerCase()}
            {pickImages ? ' manually' : ''}
          </button>
        )}
        {addNote && (
          <p className="insp-note muted" id={addNoteId}>
            {addNote}
          </p>
        )}
        {removeNote && !removeNoteShared && (
          <p className="insp-note muted" id={removeNoteId}>
            {removeNote}
          </p>
        )}
        {fill && (
          <>
            {/* Stays focusable while there is nothing to do, saying why. */}
            <button
              className="btn btn-sm insp-fill"
              aria-disabled={fill.blocked || filling ? true : undefined}
              aria-busy={filling || undefined}
              aria-describedby={(fill.blocked ?? fill.note) ? fillNoteId : undefined}
              onClick={() => {
                if (fill.blocked || filling) return;
                // Text a row's field refused would go with the rows it replaces: it is corrected or discarded first.
                const id = fill.id;
                const refused = () => {
                  const root = fillRoots.get(id) ?? rootRef.current;
                  const kept = root && refusedWithin(root);
                  if (!kept) return false;
                  toast(`${kept.message} Correct it or press Escape in it, then ${fill.label.toLowerCase()} again.`, 'error');
                  kept.field.focus();
                  return true;
                };
                if (refused()) return;
                setFilling(true);
                void fill.run(refused).finally(() => setFilling(false));
              }}
            >
              <Copy /> {fill.label}
            </button>
            {(fill.blocked ?? fill.note) && (
              <p className="insp-note muted" id={fillNoteId}>
                {fill.blocked ?? fill.note}
              </p>
            )}
          </>
        )}
        <span className="sr-only" role="status">
          {said.text}
        </span>
      </div>
    </div>
  );
}
