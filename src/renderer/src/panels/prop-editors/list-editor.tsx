import { type ReactNode, useState, useEffect, useId, useRef, Fragment } from 'react';
import { Images, CornerDownRight, TriangleAlert, ArrowUp, ArrowDown, Plus, Trash2, Copy } from 'lucide-react';
import type { ListItem, ListProp, ProjectState, ScalarPropSchema } from '@shared/types';
import { refKey } from '@shared/types';
import { isShopifyConnection } from '@shared/shopify/connection';
import { getState, useStore, toast } from '../../store';
import type { ListPlace } from '../../lib/reveal';
import { Tooltip } from '../../components/Tooltip';
import { RequiredMark, missingNote, DisclosureMark, FieldHome } from '../../components/ui';
import { ImagePlaceItem } from '../../components/AltWriter';
import { refusedWithin } from '../../lib/pending';
import { announcementText } from '../../lib/announce';
import {
  type MoveDirection,
  moveFocusTarget,
  moveAnnouncement,
  moveStep,
  moveSteps,
  dropSlot,
  planRowMove,
  addLimitNote,
  topLevelFullNote,
  removeLimitNote,
  topLevelCountText,
  countText,
  topLevelCountLabel,
  countLabel
} from '../../lib/list-editor';
import { pickAnnouncement, sampleRows, startingSamples, pickRoom, emptyPickNote } from '../../lib/gallery-picks';
import { AssetImage } from '../../components/AssetImage';
import { contactMismatch } from '@shared/contact-links';
import { pagesToAdd, teaserFieldNote } from '../../lib/page-teasers';
import { effectiveItem, teaserPage } from '@shared/page-teasers';
import { listItemImage, listRowTitle, groupFields } from '@shared/fields';
import { menuGroups, shownUnder, menuRoom } from '@engine/tree';
import { ImagesPicker, missingKey } from '../ImagesPicker';
import { ConnectStoreNote } from '../ShopifyBindingField';
import {
  MOVE_PENDING_MS,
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
import { PagePicker } from './link-editor';

/** The words a list row shows beside the field `key` (a Gallery photo's caption), for a description of its picture. */
const rowWords = (it: Record<string, unknown>, key: string) =>
  Object.entries(it)
    .filter(
      ([k, v]) =>
        k !== 'id' && k !== key && typeof v === 'string' && v.trim() && !/^(https?:|mailto:|tel:|\/\S*$|#[a-z][\w-]*$)/i.test(v.trim())
    )
    .map(([, v]) => (v as string).replace(/\s+/g, ' ').trim())
    .join('\n');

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

/** The first words of a text, up to about 60 characters and ending on a whole word, for a row with no title. */
const openingWords = (text: string | undefined): string | undefined => {
  const t = text?.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  if (t.length <= 60) return t;
  const cut = t.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60).replace(/[,;:.]$/, '')}…`;
};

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
 * A repeatable list. Each row is a disclosure named by its item, with what is wrong with the item said under its name
 * in words while it is closed, and a submenu link says which link it shows under. Focus follows the edit: a new item
 * opens with its row focused and is announced, and removing an item moves focus to the row that takes its place (or
 * to Add when the list is empty) while a notice offers Undo. A row moves one place with its buttons, or anywhere by
 * dragging it; a moved item keeps focus on the button that moved it, and on its own disclosure once that button is
 * disabled at the end of the list, and the new position (and any link that changed submenu with it) is announced. In a
 * menu with submenus whose host makes such edits (`submenus`), a top-level link moves with the links under it and
 * passes each top-level link with its submenu, and each top-level link can take a new link at the end of its submenu.
 * The limits are stated where they bite: the count shows the maximum, and Add and Remove stay focusable with the
 * reason once the list is full or at its minimum. While the order is set elsewhere the rows have no moves at all,
 * and the note above them says why.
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
  const labelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  // The row opened on is brought into view (#4045): the author clicked that item on the page, or one of its parts,
  // and it may sit far below the section's own fields.
  const openedOn = useRef(open);
  useEffect(() => {
    const id = openedOn.current;
    if (!id) return;
    let frame = requestAnimationFrame(
      () =>
        (frame = requestAnimationFrame(() => {
          const root = rootRef.current;
          const head = root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(id)}`);
          const body = root?.querySelector<HTMLElement>(`#list-item-${CSS.escape(id)}`);
          if (head && body && !body.hidden) scrollRowIntoView(head, body);
        }))
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  const after = useRef<
    | { kind: 'added'; before: string[] }
    | { kind: 'removed'; focus: string | null }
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
      }
    | null
  >(null);
  // Each row's submenu parent as last shown (a menu with submenus), so a move can say which links it regrouped.
  const parents = useRef(new Map<string, string | null>());
  // A row being dragged within this list, and where it would land: before the row at `at` (items.length: at the end).
  const [drag, setDrag] = useState<{ id: string; at: number | null } | null>(null);
  const [dropTop, setDropTop] = useState<number | null>(null);
  // Images added in one pass, named by the rows the change made: focus goes to the first once this list shows it.
  const [landed, setLanded] = useState<{ ids: string[]; said: string; at: number } | null>(null);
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
  useEffect(() => {
    const a = after.current;
    if (!a) return;
    const root = rootRef.current;
    const focusRow = (id: string | null) =>
      (
        (id && root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(id)}`)) ||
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
          const head = root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(added.id)}`);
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
      const target = moveFocusTarget(a.direction, moveStep(items, grouped, at, a.direction));
      requestAnimationFrame(() => {
        // Only put focus back where it was taken from: still on the button that moved the item, or on the page body
        // (that button was moved in the DOM or went disabled). Someone who has tabbed elsewhere keeps their place.
        const active = document.activeElement;
        if (active && active !== document.body && active.id !== `list-${a.direction}-${a.id}`) return;
        const el =
          root?.querySelector<HTMLElement>(`#list-${target}-${CSS.escape(a.id)}`) ??
          root?.querySelector<HTMLElement>(`#list-head-${CSS.escape(a.id)}`);
        el?.focus();
      });
      // Links whose submenu changed with the move: the one moved, or the ones after it it took into or out of a submenu.
      const regrouped = [...parents.current].filter(([id, under]) => a.parents.has(id) && a.parents.get(id) !== under);
      const moved = [
        moveAnnouncement(nameOf(items[at], at), a.index, items.length, a.with.length, schema.itemLabel),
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
    setSaid((p) => announcementText(landed.said, p.count) ?? p);
    // Each new row stays closed under its name. Focus moves only from where Add left it: the picker's Add button, or
    // the page once the picker has closed. An author who has moved on, even within this list, keeps their place.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest('.insp-pick-many')) return;
      rootRef.current?.querySelector<HTMLElement>(`#list-head-${CSS.escape(first)}`)?.focus();
    });
  }, [ids, landed]); // eslint-disable-line react-hooks/exhaustive-deps
  const openId = open;
  const reveal = useRevealedItem(place, openId ? items.find((x) => x.id === openId) : undefined);
  // A page list names each card by the title it shows: the page's own while the card has none. A row without a
  // title is named by the image it shows.
  const imageOf = (raw: ListItem) => listItemImage(schema, effectiveItem(state, schema, raw), state.assets.assets);
  const titleOf = (raw: ListItem, i: number) => listRowTitle(schema, effectiveItem(state, schema, raw), i, imageOf(raw)?.name);
  // A page list's cards that share a title are told apart by their page's address, seen and in their buttons' names.
  const routeOf = (raw: ListItem) => (schema.pageTeaser ? teaserPage(state, schema.pageTeaser, raw)?.route : undefined);
  const titleCount = new Map<string, number>();
  if (schema.pageTeaser) items.forEach((x, i) => titleCount.set(titleOf(x, i), (titleCount.get(titleOf(x, i)) ?? 0) + 1));
  const twinRoute = (raw: ListItem, i: number) => ((titleCount.get(titleOf(raw, i)) ?? 0) > 1 ? routeOf(raw) : undefined);
  const nameOf = (raw: ListItem, i: number) => (twinRoute(raw, i) ? `${titleOf(raw, i)} (${twinRoute(raw, i)})` : titleOf(raw, i));
  // The text a row is named by when it has some (see listRowTitle), so a blank row is told from one titled "Card 4".
  const ownTitle = (x: ListItem) => {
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
  const runtime = useStore((st) => st.runtime);
  const snapshot = useStore((st) => st.snapshot);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const [picking, setPicking] = useState(false);
  const pickBtn = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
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
    setLanded({ ids: r.added, said: pickAnnouncement(r.added.length, r.replaced), at: Date.now() });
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
  const moveTo = (it: ListItem, i: number, index: number) => {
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
      with: plan.with
    };
    after.current = moved;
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
  const move = (it: ListItem, i: number, direction: MoveDirection) => {
    const to = steps[i]?.[direction] ?? null;
    if (to !== null) moveTo(it, i, to);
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
    return { ...slot, top: slot.at < rows.length ? near.offsetTop - 3 : near.offsetTop + near.offsetHeight + 1 };
  };
  const dragOver = (e: React.DragEvent) => {
    const slot = slotAt(e);
    if (slot === 'off') return dragAway();
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (drag && drag.at !== (slot?.at ?? null)) setDrag({ id: drag.id, at: slot?.at ?? null });
    setDropTop(slot?.top ?? null);
  };
  // Read from the drop itself, so the last place shown is the one taken even before the list has drawn it.
  const drop = (e: React.DragEvent) => {
    if (!drag) return;
    const slot = slotAt(e);
    if (slot !== 'off') e.preventDefault();
    const from = items.findIndex((x) => x.id === drag.id);
    if (from >= 0 && slot && slot !== 'off') moveTo(items[from], from, slot.index);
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
  const fields = groupFields(Object.entries(schema.fields).map(([key, s]) => ({ key, schema: s, data: null })));
  // Settings that do nothing for an item are left out of its editor; what they hold stays for a switch back.
  const fieldsOf = (it: ListItem) => {
    const hidden = hiddenFields?.(it);
    return hidden?.length
      ? groupFields(
          Object.entries(schema.fields)
            .filter(([key]) => !hidden.includes(key))
            .map(([key, s]) => ({ key, schema: s, data: null }))
        )
      : fields;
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
            {room?.maxTopLevel !== undefined ? `${topLevelCountText(room.topLevel, room.maxTopLevel)}, ` : ''}
            {countText(items.length, schema.max)}
          </span>
          <span className="sr-only">
            {room?.maxTopLevel !== undefined ? `${topLevelCountLabel(room.topLevel, room.maxTopLevel)}, ` : ''}
            {countLabel(items.length, schema.itemLabel, schema.max)}
          </span>
        </span>
      </div>
      {error && (
        <div className="field-error" id={`${labelId}-error`}>
          {error}
        </div>
      )}
      <div className="list-editor" data-drag={drag ? '' : undefined}>
        {order && (
          <div className="list-editor-order">
            {order.control}
            {locked && (
              <p className="insp-note muted" id={lockedNoteId}>
                {locked}
              </p>
            )}
          </div>
        )}
        {pickImages && (
          <>
            {!picking && (items.length === 0 || samplesOnly) && (
              <p className="insp-note muted">
                {items.length
                  ? `These are sample ${schema.itemLabel.toLowerCase()}s. Choose images from Assets to replace them.`
                  : emptyPickNote(schema)}
              </p>
            )}
            {/* Stays while the picker is open, as the disclosure that shows and hides it. */}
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
                setPicking(true);
              }}
            >
              <Images /> Choose images…
            </button>
            {picking && (
              <div id={pickerId}>
                <ImagesPicker schema={schema} items={items} state={state} onAdd={addPicks} onClose={closePicker} />
              </div>
            )}
          </>
        )}
        {items.map((it, i) => {
          const notes = annotate?.(it, i);
          const noteOf = (field: string) => notes?.fields.find((n) => n.field === field);
          const thumb = imageOf(it);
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
          const caution = mismatch
            ? `${/^mailto:/i.test(mismatch.opens) ? 'Link emails' : /^tel:/i.test(mismatch.opens) ? 'Link calls' : 'Link opens'} ${mismatch.opens.replace(/^(mailto|tel):/i, '')}.`
            : undefined;
          const problem = refusedHere ?? notes?.fields.find((n) => n.error)?.error;
          const flag = problem ?? caution ?? incomplete;
          // What the closed row says under its name, in words: red as its field says it once open, amber for a caution.
          const says = [
            problem ? { text: problem, tone: 'error' } : caution ? { text: caution, tone: 'caution' } : null,
            required && required !== problem ? { text: required, tone: 'error' } : null
          ].filter((x): x is { text: string; tone: string } => !!x);
          // An item with nothing to name it by is told from others like it by the opening words of what it does have.
          const excerpt = untitled
            ? openingWords(
                Object.entries(it).find(
                  ([k, v]) => k !== 'id' && k !== schema.titleField && schema.fields[k] && typeof v === 'string' && v.trim()
                )?.[1] as string | undefined
              )
            : undefined;
          const isOpen = openId === it.id;
          return (
            <div key={it.id} className={`list-editor-item${underOf[i] ? ' nested' : ''}`} data-dragging={drag?.id === it.id || undefined}>
              <div
                className="list-editor-head"
                draggable={canDrag}
                onDragStart={(e) => {
                  if (!canDrag) return;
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
                  id={`list-head-${it.id}`}
                  aria-expanded={openId === it.id}
                  aria-controls={`list-item-${it.id}`}
                  aria-describedby={flag ? `list-flag-${it.id}` : undefined}
                  onClick={() => setOpen(openId === it.id ? null : it.id)}
                >
                  <DisclosureMark />
                  {thumb && devUrl && (
                    <span className="list-editor-thumb" aria-hidden="true">
                      <AssetImage key={missingKey(snapshot, thumb.id)} asset={thumb} devUrl={devUrl} cover alt="" loading="lazy" />
                    </span>
                  )}
                  {underOf[i] && <CornerDownRight size={12} className="list-editor-under" aria-hidden="true" />}
                  <span className="list-editor-text">
                    <span className={`list-editor-name${untitled ? ' untitled' : ''}`} dir="auto">
                      {untitled ? `Untitled ${schema.itemLabel.toLowerCase()}` : title}
                      {/* Its place in the list, which its move and remove buttons are named by. */}
                      {untitled && <span className="sr-only">, {title}</span>}
                    </span>
                    {underOf[i] && (
                      <span className="list-editor-meta">
                        <span className="sr-only">, </span>Under {underOf[i]}
                      </span>
                    )}
                    {twinRoute(it, i) && (
                      <span className="list-editor-meta">
                        <span className="sr-only">, </span>
                        {twinRoute(it, i)}
                      </span>
                    )}
                    {excerpt && (
                      <span className="list-editor-meta list-editor-excerpt">
                        <span className="sr-only">, </span>
                        {excerpt}
                      </span>
                    )}
                    {notes?.meta && (
                      <span className="list-editor-meta">
                        <span className="sr-only">, </span>
                        {notes.meta}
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
                {canDrag && (
                  <>
                    {/* A top-level link that takes a submenu along is last once its submenu ends the list. */}
                    <Tooltip label={steps[i].up === null ? 'Already first' : 'Move up'}>
                      <button
                        className="icon-btn sm"
                        aria-label={`Move ${nameOf(it, i)} up`}
                        id={`list-up-${it.id}`}
                        aria-disabled={steps[i].up === null || undefined}
                        onClick={() => move(it, i, 'up')}
                      >
                        <ArrowUp />
                      </button>
                    </Tooltip>
                    <Tooltip label={steps[i].down === null ? 'Already last' : 'Move down'}>
                      <button
                        className="icon-btn sm"
                        aria-label={`Move ${nameOf(it, i)} down`}
                        id={`list-down-${it.id}`}
                        aria-disabled={steps[i].down === null || undefined}
                        onClick={() => move(it, i, 'down')}
                      >
                        <ArrowDown />
                      </button>
                    </Tooltip>
                  </>
                )}
                {/* Each link at the top level takes a link under it, at the end of its submenu, full top level or not. */}
                {addUnder && underId[i] === null && (
                  <Tooltip label={`Add a ${schema.itemLabel.toLowerCase()} under this one`}>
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
                <Tooltip label="Remove">
                  <button
                    className="icon-btn sm list-editor-remove"
                    aria-label={`Remove ${nameOf(it, i)}`}
                    aria-disabled={removeNote ? true : undefined}
                    aria-describedby={removeNote ? (removeNoteShared ? addNoteId : removeNoteId) : undefined}
                    onClick={() => {
                      if (removeNote) return;
                      after.current = { kind: 'removed', focus: (items[i + 1] ?? items[i - 1])?.id ?? null };
                      L({ kind: 'remove', itemId: it.id, title: nameOf(it, i) });
                    }}
                  >
                    <Trash2 />
                  </button>
                </Tooltip>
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
                    <FieldGroups
                      groups={fieldsOf(it)}
                      render={({ key, schema: fs, label }) => {
                        const teaser = teaserFieldNote(state, schema, it, key);
                        const note = noteOf(key);
                        const editor = (
                          <FieldHome key={key} part={`item:${it.id}:${key}`} alive={itemAlive?.(it.id, key)}>
                            <ImagePlaceItem.Provider value={{ id: it.id, text: rowWords(it, key) }}>
                              <ScalarField
                                schema={fs as ScalarPropSchema}
                                label={label}
                                value={Object.hasOwn(it, key) ? it[key] : (fs as { default?: unknown }).default}
                                onChange={(v, edit) => L({ kind: 'field', itemId: it.id, field: key, value: v, edit })}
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
                                  linkPairs?.some((p) => p.link === key && contactMismatch(it[p.text], it[p.link]))
                                    ? `contact-${it.id}-${key}`
                                    : undefined
                                }
                                everywhere={everywhere}
                                linkStart={linkStarts?.[key]}
                              />
                            </ImagePlaceItem.Provider>
                          </FieldHome>
                        );
                        return itemField ? <Fragment key={key}>{itemField(it, key, editor)}</Fragment> : editor;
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
        {dropTop !== null && <div className="list-editor-drop" style={{ top: dropTop }} aria-hidden="true" />}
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
                aria-label={addable.length === 1 ? `Add ${state.pages[addable[0]].title}, ${state.pages[addable[0]].route}` : undefined}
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
              </button>
            </div>
          ) : (
            <p className="insp-note muted">
              {items.length ? 'Every other page of the site is in this list.' : 'Add another page to the site to list it here.'}
            </p>
          )
        ) : pickOnly ? null : needsStore ? (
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
