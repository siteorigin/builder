import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, ImageOff, Images, Plus, TriangleAlert, Upload, X } from 'lucide-react';
import type { ListItem, ListProp, ProjectState } from '@shared/types';
import { copiesWrong, filesKey, filesWrong, type MissingAssetFiles } from '@shared/api';
import { api, getState, setState, toast, useStore } from '../store';
import { SwitchRow, useLockedFields } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { AssetImage } from '../components/AssetImage';
import { WindowedGrid, type WindowedGridApi } from '../components/WindowedGrid';
import { fitFor } from '../components/AssetPicture';
import { AssetOrderControls, narrowedTo, shortName, useAssetGroup, useAssetSeries } from '../components/AssetOrder';
import { assetLabels, inSeries, sortAssets } from '@shared/asset-order';
import { matchesSearch, searchTerms } from '@shared/asset-search';
import { inGroup } from '@shared/asset-groups';
import { listItemImage, listRowTitle } from '@shared/fields';
import { isImeComposing } from '../lib/ime';
import {
  joinPicks,
  leftOutNote,
  mergeChoice,
  movePick,
  overNote,
  pickPosition,
  pickRoom,
  placePick,
  sampleRows,
  startingSamples,
  togglePick
} from '../lib/gallery-picks';
import { importImages } from '../lib/import-images';
import { isRemoteShell } from '../lib/remote-session';
import { StockPhotoDialog } from './StockPhotoDialog';
import { GallerySequence } from './prop-editors/gallery-sequence';
import type { ListItemNotes } from './prop-editors/shared';

/** The key a library picture's preview is drawn under (filesKey), from what the snapshot says of its files. */
export const missingKey = (snapshot: { missingAssets: MissingAssetFiles[] } | null | undefined, id: string) =>
  filesKey(snapshot?.missingAssets.find((m) => m.assetId === id));

/**
 * Arrow keys move between the thumbnails of a picker grid (three to a row); the grid is one tab stop. A grid that
 * keeps its tab stop in state gets the index of the tile moved to (the tiles are the images shown, in order);
 * otherwise the tiles' tab stops are moved here.
 */
export function pickGridKeys(e: ReactKeyboardEvent<HTMLDivElement>, onMove?: (to: number) => void) {
  const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>('.insp-pick-tile')];
  const i = tiles.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const across = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
  const step = { ArrowRight: across, ArrowLeft: -across, ArrowDown: 3, ArrowUp: -3 }[e.key];
  const to =
    e.key === 'Home' ? 0 : e.key === 'End' ? tiles.length - 1 : step !== undefined ? Math.max(0, Math.min(tiles.length - 1, i + step)) : -1;
  if (to < 0) return;
  e.preventDefault();
  if (onMove) onMove(to);
  else tiles.forEach((t, k) => (t.tabIndex = k === to ? 0 : -1));
  tiles[to].focus();
}

/**
 * As pickGridKeys, for a picker grid that draws only the rows near its view (WindowedGrid, #973): the option focused is
 * found by its place in the list (its aria-posinset), and the one moved to is put in the page first when it is out of
 * view. Up and Down move `down` options (a row; 1 where the options are read one at a time). `modifiers`: a key held
 * with Alt, Command or Control is left alone.
 */
export function windowedPickKeys(
  e: ReactKeyboardEvent<HTMLElement>,
  count: number,
  down: number,
  api: RefObject<WindowedGridApi | null>,
  onMove?: (to: number) => void,
  modifiers = false
) {
  const at = document.activeElement;
  const i =
    at instanceof HTMLElement && at.matches('[role="option"]') && e.currentTarget.contains(at)
      ? Number(at.getAttribute('aria-posinset')) - 1
      : -1;
  if (!(i >= 0) || (modifiers && (e.altKey || e.metaKey || e.ctrlKey))) return;
  // Across follows the writing direction: Left is forward in a right-to-left Inspector.
  const across = getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1;
  const step = { ArrowRight: across, ArrowLeft: -across, ArrowDown: down, ArrowUp: -down }[e.key];
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : step !== undefined ? Math.max(0, Math.min(count - 1, i + step)) : -1;
  if (to < 0) return;
  e.preventDefault();
  onMove?.(to);
  api.current?.reveal(to);
  e.currentTarget.querySelector<HTMLElement>(`[role="option"][aria-posinset="${to + 1}"]`)?.focus();
}

/**
 * Choose several images from Assets for a gallery, put them in order, then add them all as one change. Nothing is
 * written until Add: closing the picker drops the choice. While the list is still exactly its component's sample rows,
 * the images replace them (the author can keep them instead); `onAdd` gets the sample rows shown as replaced. It
 * resolves to whether the change was made; the picker stays open with the choice when it was not. While it is being
 * made, the choice can't be changed or dismissed, so what lands is what the picker shows.
 *
 * The gallery is shown as it will be once they are added (#5935): its photographs, then the chosen ones after them,
 * as one numbered sequence of pictures, drawn in `seqSlot` (where the list shows its photographs) when the list gives
 * one. Each chosen picture in the library carries the number it will have in the gallery. The chosen one last picked
 * (or picked in the sequence) has its moves and Leave out beside the sequence.
 *
 * Pictures can be imported from disk here too (Import…, or files dropped on the picker, #4090). They join Assets as any
 * import does and come in chosen, after what was chosen before, while the list has room; Add waits for them. Cancel
 * doesn't: the files are kept in Assets either way.
 */
export function ImagesPicker({
  schema,
  items,
  state,
  onAdd,
  onClose,
  seqSlot,
  onTotal,
  noteOf
}: {
  schema: ListProp;
  items: ListItem[];
  state: ProjectState;
  onAdd: (assetIds: string[], replace: string[]) => Promise<boolean>;
  onClose: (refocus: boolean) => void;
  /** Where the gallery's sequence is drawn: the list's own place for its photographs. Without one, in the picker. */
  seqSlot?: HTMLElement | null;
  /** How many images the gallery will have once the choice is added; null while nothing is chosen, and on close. */
  onTotal?: (total: number | null) => void;
  /** What the list says of one of its rows under its name (its picture's own focus point, where it is hidden), said on its tile too. */
  noteOf?: (itemId: string) => ListItemNotes | undefined;
}) {
  const runtime = useStore((s) => s.runtime);
  const snapshot = useStore((s) => s.snapshot);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const assets = state.assets.assets;
  // In the order Assets lists them, and changing the order here changes it there.
  const assetSort = useStore((s) => s.assetSort);
  const images = useMemo(
    () =>
      sortAssets(
        Object.values(assets).filter((a) => a.kind === 'image'),
        assetSort
      ),
    [assets, assetSort]
  );
  const labels = useMemo(() => assetLabels(images), [images]);
  const series = useAssetSeries(images, snapshot?.workspaceKey);
  // The author's group shown (#4223), beside the series.
  const group = useAssetGroup(images, snapshot?.workspaceKey);
  const within = narrowedTo(group, series);
  const samples = sampleRows(schema, items);
  const [chosenRaw, setChosen] = useState<string[]>([]);
  // An image removed from Assets meanwhile drops out of the choice, and Add asks for the smaller choice to be confirmed.
  const chosen = chosenRaw.filter((id) => Object.hasOwn(assets, id) && assets[id].kind === 'image');
  // The chosen image whose moves show beside the sequence: the one picked last, or picked in the sequence.
  const [actingRaw, setActing] = useState<string | null>(null);
  const acting = actingRaw && chosen.includes(actingRaw) ? actingRaw : (chosen[chosen.length - 1] ?? null);
  const [notice, setNotice] = useState('');
  const gone = chosenRaw.length - chosen.length;
  // Samples are replaced by default only while the list is exactly the rows its component started with.
  const [replace, setReplace] = useState(() => startingSamples(schema, items));
  const replacing = replace ? samples.length : 0;
  const room = pickRoom(schema, items.length, replacing);
  // The rows staying in the gallery, in its order: the new images go after them.
  const kept = items.filter((it) => !(replace && samples.includes(it.id)));
  const keptTiles = kept.map((it, i) => {
    const image = listItemImage(schema, it, assets);
    const notes = noteOf?.(it.id);
    return {
      id: `kept-${it.id}`,
      asset: image?.kind === 'image' ? image : null,
      name: listRowTitle(schema, it, i, image?.name),
      note: notes?.meta,
      hidden: notes?.hidden,
      // Its file gone, or some of its copies, as Assets says (damageOf, below, for the chosen ones).
      missing: (() => {
        const m = image && snapshot?.missingAssets.find((x) => x.assetId === image.id);
        return m ? filesWrong(m) : null;
      })(),
      inert: true
    };
  });
  // Where each picture the gallery already shows is in it, from 1, so its library tile can say so.
  const keptAt = new Map<string, number>();
  keptTiles.forEach((t, i) => t.asset && !keptAt.has(t.asset.id) && keptAt.set(t.asset.id, i + 1));
  const tooMany = overNote(chosen.length, room);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  // Held at once, so a second drop or click before the next draw starts nothing.
  const importRun = useRef(false);
  // What an import left unchosen, and why, until the choice is next changed.
  const [unchosen, setUnchosen] = useState('');
  const [over, setOver] = useState(false);
  // Stock photos (#5205), open for the project opening it was opened in.
  const [stock, setStock] = useState<string | null>(null);
  const locked = useLockedFields();
  // A live session's guest has no files of the project's computer to add, and a read-only project takes none.
  const guest = useStore(isRemoteShell);
  const canImport = !guest && !locked && !snapshot?.readOnly;
  // What the last change to the order did, said to screen readers.
  const [said, setSaid] = useState('');
  // Where focus goes once the order is drawn again: the same control on the row moved, or the next row's.
  const refocus = useRef<{ id: string; control: 'up' | 'down' | 'out' | 'tile' } | null>(null);
  const seqRef = useRef<HTMLDivElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const fixBtn = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const orderId = useId();
  const overId = useId();
  const brokenId = useId();
  const seqNoteId = useId();
  const alive = useRef(true);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alive.current = true;
    // The picker comes into view from the gallery's sequence above it, when it has one, else from its heading, so the
    // images show and not only the fields above it.
    (seqSlot ?? root.current)?.scrollIntoView({ block: 'start' });
    // Focus starts on the search, else the first image, else the way to Assets: once, when the picker opens, so a
    // grid drawn again later never takes focus from what the author is typing in.
    (
      root.current?.querySelector<HTMLElement>('input[type="search"], .insp-pick-tile') ?? root.current?.querySelector<HTMLElement>('.btn')
    )?.focus({ preventScroll: true });
    return () => {
      alive.current = false;
    };
  }, []);
  const terms = searchTerms(q);
  const needle = terms.join(' ');
  // The ID a same-named image shows is searchable too.
  const shown = images.filter(
    (a) => (!group.key || inGroup(a, group.key)) && (!series.key || inSeries(a, series.key)) && matchesSearch(a, terms, a.id)
  );
  // As this draw has them, for an import that finishes later: the author may have changed any of them meanwhile.
  const filtered = !!(q || series.key || group.key);
  const latest = useRef({ raw: chosenRaw, room, filtered });
  latest.current = { raw: chosenRaw, room, filtered };
  const full = chosen.length >= room;
  // As Replace everywhere: a picture with any of its files gone can't go into a gallery until it is repaired in Assets.
  const damageOf = (id: string): ReturnType<typeof filesWrong> | null => {
    const m = snapshot?.missingAssets.find((x) => x.assetId === id);
    return m ? filesWrong(m) : null;
  };
  // What is wrong with a picture, under its name: "Missing", "Original damaged", "Copy missing".
  const wrongOf = (id: string) => {
    const hurt = damageOf(id);
    return hurt === 'copies' ? `Copy ${copiesOf(id)}` : hurt === 'damaged' || hurt === 'changed' ? `Original ${hurt}` : 'Missing';
  };
  // Whether the copies at fault are missing or there but damaged.
  const copiesOf = (id: string) => {
    const m = snapshot?.missingAssets.find((x) => x.assetId === id);
    return m ? copiesWrong(m) : 'missing';
  };
  const lost = (id: string) => !!damageOf(id);
  // A chosen image with missing files stops Add: said beside Add as soon as it is known, not only when Add is pressed.
  const broken = chosen.filter(lost);
  // The grid's one Tab stop: the tile used last, while it is still shown.
  const [activeTile, setActiveTile] = useState<string | null>(null);
  const roving = shown.some((a) => a.id === activeTile) ? activeTile : (shown[0]?.id ?? null);
  // The grid draws only the rows in and near its view (#973), and always the Tab stop's.
  const gridApi = useRef<WindowedGridApi | null>(null);
  // Images that left Assets stay in the raw choice, in their places, until Add has said so.
  const choose = (next: string[]) => {
    if (busy) return;
    setNotice('');
    setUnchosen('');
    setChosen(mergeChoice(chosenRaw, chosen, next));
  };
  const close = () => {
    if (!busy) onClose(true);
  };
  const add = async () => {
    if (busy || importRun.current || !chosen.length || tooMany || broken.length) return;
    if (gone) {
      setChosen(chosen);
      setNotice(
        `${gone === 1 ? 'An image you chose was' : `${gone} images you chose were`} removed from Assets. Check your choice, then add again.`
      );
      return;
    }
    setBusy(true);
    try {
      const ok = await onAdd(chosen, replacing ? samples : []);
      if (ok && alive.current) onClose(false);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const importFiles = async (paths?: string[]) => {
    if (!canImport || busy || importRun.current) return;
    importRun.current = true;
    setImporting(true);
    setNotice('');
    setUnchosen('');
    try {
      const added = await importImages(paths, () => alive.current);
      if (!added) return;
      // Closed or moved on from meanwhile: the pictures stay in Assets.
      if (!alive.current) {
        // "Are in", not "were added": a file matching one already there adds nothing.
        toast(added.length === 1 ? '1 image is in Assets.' : `${added.length} images are in Assets.`, 'info');
        return;
      }
      const snap = getState().snapshot;
      const library = snap?.state.assets.assets ?? {};
      // A file matching one already in Assets whose own files are gone can't go into a gallery until it is repaired.
      const usable = added.filter((id) => !snap?.missingAssets.some((m) => m.assetId === id));
      const { raw, room: space } = latest.current;
      const live = raw.filter((id) => Object.hasOwn(library, id) && library[id].kind === 'image');
      const { next, left } = joinPicks(live, usable, space);
      setChosen(mergeChoice(raw, live, next));
      const hurt = added.length - usable.length;
      setUnchosen(
        [
          left ? leftOutNote(left) : '',
          hurt
            ? hurt === 1
              ? 'One imported image has missing files, so it wasn’t chosen. Repair it in Assets.'
              : `${hurt} imported images have missing files, so they weren’t chosen. Repair them in Assets.`
            : ''
        ]
          .filter(Boolean)
          .join(' ')
      );
      const joined = next.length - live.length;
      if (joined) setSaid(`${joined} ${joined === 1 ? 'image' : 'images'} imported and chosen.`);
      // A search, series or group chosen before would hide what just arrived. Clearing it draws the grid again, so focus on
      // one of its images goes to Import… first: it stays, and a key pressed there adds nothing to the gallery.
      if (latest.current.filtered && root.current?.querySelector('.insp-pick-grid')?.contains(document.activeElement))
        root.current.querySelector<HTMLElement>('.insp-pick-import')?.focus({ preventScroll: true });
      setQ('');
      series.choose('');
      group.choose('');
    } finally {
      importRun.current = false;
      if (alive.current) setImporting(false);
    }
  };
  const isFileDrag = (e: React.DragEvent) => canImport && [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = busy || importing ? 'none' : 'copy';
      setOver(!busy && !importing);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
      if (paths.length) void importFiles(paths);
    }
  };
  // Another image with the same name is told apart by its ID.
  const nameOf = (id: string) => labels.get(id)?.label ?? assets[id]?.name ?? 'Image';
  // Where a chosen image will be in the gallery, from 1, and how many the gallery will have.
  const placeOf = (id: string) => pickPosition(kept.length, chosen.indexOf(id));
  const total = kept.length + chosen.length;
  useEffect(() => {
    onTotal?.(chosen.length ? total : null);
  }, [total, chosen.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onTotal?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (id: string, direction: 'up' | 'down') => {
    const i = chosen.indexOf(id);
    const to = direction === 'up' ? i - 1 : i + 1;
    if (busy || i < 0 || to < 0 || to >= chosen.length) return;
    refocus.current = { id, control: direction };
    setActing(id);
    choose(movePick(chosen, id, direction));
    setSaid(`${nameOf(id)} is now ${pickPosition(kept.length, to)} of ${total}.`);
  };
  // To a place in the choice from the sequence itself: dragged there, or moved with Alt and an arrow key on its picture.
  const moveTo = (id: string, index: number) => {
    const i = chosen.indexOf(id);
    const to = Math.max(0, Math.min(chosen.length - 1, index));
    if (busy || i < 0 || to === i) return;
    refocus.current = { id, control: 'tile' };
    setActing(id);
    choose(placePick(chosen, id, to));
    setSaid(`${nameOf(id)} is now ${pickPosition(kept.length, to)} of ${total}.`);
  };
  const leaveOut = (id: string) => {
    if (busy) return;
    const i = chosen.indexOf(id);
    const next = chosen[i + 1] ?? chosen[i - 1] ?? '';
    refocus.current = { id: next, control: 'out' };
    if (next) setActing(next);
    choose(chosen.filter((x) => x !== id));
    setSaid(`${nameOf(id)} left out.`);
  };
  // Every chosen image with missing files left out at once, from the foot; focus goes to Add, which now works.
  const leaveBroken = () => {
    if (busy || !broken.length) return;
    const kept = chosen.filter((x) => !lost(x));
    choose(kept);
    setSaid(broken.length === 1 ? `${nameOf(broken[0])} left out.` : `${broken.length} images left out.`);
    // To Add when something is left to add; otherwise back to choosing.
    requestAnimationFrame(() =>
      (kept.length
        ? addBtn.current
        : root.current?.querySelector<HTMLElement>('input[type="search"], .insp-pick-tile[tabindex="0"]')
      )?.focus()
    );
  };
  useEffect(() => {
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    // Moved with Alt and an arrow key on its picture, or dragged: its picture keeps the focus.
    if (want.control === 'tile') {
      seqRef.current?.querySelector<HTMLElement>(`#pick-seq-${CSS.escape(want.id)}`)?.focus();
      return;
    }
    // The moves beside the sequence are the image's own, and keep the focus: a move that can go no further stays
    // focused, said to be unavailable, so a second press never undoes the first; once an image is left out, the next
    // one's Leave out has it.
    const bar = want.id ? seqRef.current?.querySelector<HTMLElement>('.insp-pick-act') : null;
    const b = bar?.querySelector<HTMLButtonElement>(`[data-control="${want.control}"]`);
    if (b) return b.focus();
    root.current?.querySelector<HTMLElement>('.insp-pick-tile[tabindex="0"], input[type="search"]')?.focus();
  }, [chosenRaw]);
  // The grid gives up some height once there is a choice, so the order shows: the tile in use stays in view.
  const hasChoice = chosen.length > 0;
  useEffect(() => {
    const at = document.activeElement;
    if (hasChoice && at instanceof HTMLElement && at.closest('.insp-pick-grid')) at.scrollIntoView({ block: 'nearest' });
  }, [hasChoice]);
  const left = Number.isFinite(room) ? room - chosen.length : Infinity;
  // The held foot's height, however its notes wrap, so whatever the picker scrolls into view clears it (Inspector.css):
  // watched from whenever the foot is there (an empty library has none until its first picture arrives).
  const [foot, setFoot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !foot || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => el.style.setProperty('--pick-foot-h', `${Math.ceil(foot.offsetHeight)}px`));
    ro.observe(foot);
    return () => ro.disconnect();
  }, [foot]);
  // Escape while a search has words in it clears the search, wherever focus is in the picker or its sequence, and
  // keeps the choice; the next Escape closes.
  const escape = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || isImeComposing(e)) return;
    e.stopPropagation();
    if (q) {
      e.preventDefault();
      setQ('');
      root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
      return;
    }
    close();
  };
  const actName = acting ? nameOf(acting) : '';
  const actAt = acting ? chosen.indexOf(acting) : -1;
  // The gallery as it will be: its photographs, then the chosen ones, numbered by their places in it.
  const sequence =
    images.length > 0 && (kept.length > 0 || chosen.length > 0) ? (
      // Part of the picker wherever it is drawn: Escape there is the picker's.
      <div ref={seqRef} className={`field insp-pick-seq${seqSlot ? ' in-list' : ''}`} onKeyDown={escape}>
        {/* Drawn in the list, the list's own label and count head it; the note under it says how many it will have. */}
        {!seqSlot && (
          <div className="field-label" id={orderId}>
            <span className="grow">{chosen.length ? 'With the new images' : 'In the gallery now'}</span>
            <span className="insp-count">
              {total} {total === 1 ? 'image' : 'images'}
            </span>
          </div>
        )}
        <GallerySequence
          label={chosen.length ? 'The gallery with the new images' : 'The gallery now'}
          tiles={[...keptTiles, ...chosen.map((id) => ({ id, asset: assets[id], name: nameOf(id), fresh: true, missing: damageOf(id) }))]}
          active={acting}
          tileId={(id) => `pick-seq-${id}`}
          describedBy={() => seqNoteId}
          onActivate={(id) => !busy && setActing(id)}
          onMove={(id, at) => moveTo(id, (at > kept.length + chosen.indexOf(id) ? at - 1 : at) - kept.length)}
          movable={(id) => !busy && chosen.includes(id)}
          canLand={(_, at) => at >= kept.length}
          devUrl={devUrl}
        />
        <p className="faint insp-note" id={seqNoteId}>
          {!chosen.length
            ? 'The images you choose go after these, in the order you choose them.'
            : chosen.length > 1
              ? 'Drag the new ones to reorder.'
              : 'The new image goes at the end.'}
        </p>
        {acting && (
          <div
            className="insp-pick-act"
            role="group"
            aria-label={`${actName}, number ${placeOf(acting)} of ${total}`}
            // Alt with an arrow key moves it from its moves as from its picture (the shortcut their tooltips show).
            onKeyDown={(e) => {
              if (!e.altKey || e.metaKey || e.ctrlKey) return;
              const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
              const earlier = e.key === 'ArrowUp' || e.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
              const later = e.key === 'ArrowDown' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
              if (!earlier && !later) return;
              e.preventDefault();
              move(acting, earlier ? 'up' : 'down');
            }}
          >
            <span className="insp-pick-order-thumb" aria-hidden="true">
              {damageOf(acting) === 'original' || !devUrl ? (
                <ImageOff />
              ) : (
                <AssetImage
                  key={missingKey(snapshot, acting)}
                  asset={assets[acting]}
                  devUrl={devUrl}
                  cover={!fitFor(assets[acting]).contain}
                  className={fitFor(assets[acting]).contain ? 'contain' : undefined}
                  alt=""
                  loading="lazy"
                />
              )}
            </span>
            {/* The whole name, wrapped, since the author checks the order by it; what is wrong goes under it in words. */}
            <span className="insp-pick-order-name grow">
              <span>{actName}</span>
              {lost(acting) && (
                <span className="insp-pick-order-miss">
                  <TriangleAlert aria-hidden="true" /> {wrongOf(acting)}
                </span>
              )}
            </span>
            <span className="insp-count insp-pick-act-at">
              {placeOf(acting)} of {total}
            </span>
            <span className="insp-pick-order-acts">
              <Tooltip label="Move earlier" shortcut="pickUp" state={actAt === 0 ? 'Already first of the new images' : undefined}>
                <button
                  type="button"
                  className="icon-btn sm"
                  data-control="up"
                  aria-label={`Move ${actName} earlier`}
                  aria-disabled={actAt === 0 || busy ? true : undefined}
                  onClick={() => move(acting, 'up')}
                >
                  <ArrowLeft className="seq-arrow" />
                </button>
              </Tooltip>
              <Tooltip label="Move later" shortcut="pickDown" state={actAt === chosen.length - 1 ? 'Already last' : undefined}>
                <button
                  type="button"
                  className="icon-btn sm"
                  data-control="down"
                  aria-label={`Move ${actName} later`}
                  aria-disabled={actAt === chosen.length - 1 || busy ? true : undefined}
                  onClick={() => move(acting, 'down')}
                >
                  <ArrowRight className="seq-arrow" />
                </button>
              </Tooltip>
              <Tooltip label="Leave out">
                <button
                  type="button"
                  className="icon-btn sm"
                  data-control="out"
                  aria-label={`Leave out ${actName}`}
                  aria-disabled={busy ? true : undefined}
                  onClick={() => leaveOut(acting)}
                >
                  <X />
                </button>
              </Tooltip>
            </span>
          </div>
        )}
      </div>
    ) : null;
  return (
    <>
      <div
        ref={root}
        className={`insp-pick insp-pick-many${chosen.length ? ' has-choice' : ''}${broken.length ? ' has-broken' : ''}${over ? ' drop-over' : ''}`}
        {...dropProps}
        role="group"
        aria-labelledby={titleId}
        onKeyDown={escape}
      >
        {/* Under the list's own Choose images… (which shows and hides it), the title only names the group. */}
        <div className={seqSlot ? 'sr-only' : 'insp-group-title'} id={titleId}>
          Choose images
        </div>
        {/* How many it takes is said by the foot (Room for …); where they go, by the sequence. */}
        {images.length === 0 ? (
          <p className="faint insp-note">
            {canImport
              ? 'No images in Assets yet. Import some to choose them here.'
              : 'No images in Assets yet. Import them there, then choose them here.'}
          </p>
        ) : (
          !seqSlot && <p className="faint insp-note">Choose them in the order you want.</p>
        )}
        {/* One row whether the library is empty or not, so Import… keeps focus as the first pictures arrive. */}
        <div className="insp-pick-tools">
          {(images.length > 6 || !!q) && (
            <input
              type="search"
              className="input sm grow"
              placeholder="Search images"
              aria-label="Search images"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          )}
          {canImport && (
            <button
              type="button"
              className="btn btn-sm insp-pick-import"
              aria-disabled={busy || importing ? true : undefined}
              onClick={() => void importFiles()}
            >
              <Plus /> {importing ? 'Adding…' : 'Import…'}
            </button>
          )}
          {canImport && (
            <Tooltip label="Stock photos" state="Search royalty-free photos to add here">
              <button
                type="button"
                className="icon-btn insp-pick-stock"
                aria-label="Stock photos"
                aria-disabled={busy || importing ? true : undefined}
                onClick={() => {
                  const opening = snapshot?.workspaceKey;
                  if (!busy && !importing && opening) setStock(opening);
                }}
              >
                <Images />
              </button>
            </Tooltip>
          )}
          {images.length === 0 && (
            <>
              {!canImport && (
                <button className="btn btn-sm" onClick={() => setState({ leftTab: 'assets' })}>
                  Open Assets
                </button>
              )}
              <button className="btn btn-sm" onClick={close}>
                Close
              </button>
            </>
          )}
        </div>
        {canImport && (
          <p className="insp-pick-drop-hint">
            <Upload aria-hidden="true" /> Or drop image files here to choose them.
          </p>
        )}
        {images.length > 0 && (
          <>
            {/* Kept while a series or group is chosen, so it can always be cleared; the author's groups show however few images there are. */}
            {(images.length > 6 || !!series.key || group.list.length > 0) && (
              <AssetOrderControls
                series={series.list}
                value={series.key}
                onSeries={series.choose}
                groups={group.list}
                group={group.key}
                onGroup={group.choose}
              />
            )}
            {shown.length > 0 ? (
              // Drawn afresh for each search, series and order, so the first image shown is the grid's tab stop again.
              <WindowedGrid
                key={JSON.stringify([needle, series.key, group.key, assetSort])}
                api={gridApi}
                className="insp-pick-grid"
                role="listbox"
                aria-multiselectable="true"
                aria-label="Your images"
                aria-describedby={tooMany ? overId : undefined}
                // A listbox moves one option at a time, Up and Left back, Down and Right on, in the order the names are read.
                onKeyDown={(e) => windowedPickKeys(e, shown.length, 1, gridApi, (to) => setActiveTile(shown[to]?.id ?? null), true)}
                count={shown.length}
                keep={[shown.findIndex((a) => a.id === roving)]}
                tile={(i) => {
                  const a = shown[i];
                  const at = chosen.indexOf(a.id);
                  // A file can go missing after it was chosen: the tile keeps saying so, and Add stops for it.
                  const missing = lost(a.id);
                  const blocked = (at < 0 && full) || (at < 0 && missing);
                  const label = labels.get(a.id)?.label ?? a.name;
                  const hurt = damageOf(a.id);
                  const what =
                    hurt === 'copies'
                      ? `some of its smaller copies are ${copiesOf(a.id)}`
                      : hurt === 'damaged' || hurt === 'changed'
                        ? `its original file is ${hurt}`
                        : 'its file is missing';
                  const why = missing
                    ? at >= 0
                      ? `${what}, so leave it out or repair it in Assets`
                      : `${what}, so repair it in Assets first`
                    : blocked
                      ? 'the gallery has no room for more images'
                      : '';
                  // Logos and extreme shapes are shown whole, as Assets shows them.
                  const whole = fitFor(a).contain;
                  return (
                    <Tooltip
                      key={a.id}
                      label={label}
                      clipped={(labels.get(a.id)?.name ?? '').length <= 22}
                      state={why ? `${why[0].toUpperCase()}${why.slice(1)}` : undefined}
                      side="top"
                    >
                      <button
                        role="option"
                        aria-selected={at >= 0}
                        aria-disabled={blocked || busy ? true : undefined}
                        // The number it will have in the gallery, after the images already there.
                        aria-label={`${label}${
                          at >= 0
                            ? `, number ${pickPosition(kept.length, at)} in the gallery`
                            : keptAt.has(a.id)
                              ? `, already number ${keptAt.get(a.id)} in the gallery`
                              : ''
                        }`}
                        aria-posinset={i + 1}
                        aria-setsize={shown.length}
                        tabIndex={a.id === roving ? 0 : -1}
                        onFocus={() => setActiveTile(a.id)}
                        className={`insp-pick-tile${at >= 0 ? ' current' : ''}${missing ? ' missing' : ''}`}
                        onClick={() => {
                          if (at < 0 && missing) return;
                          if (at < 0 && !full) setActing(a.id);
                          choose(togglePick(chosen, a.id, room));
                        }}
                      >
                        {/* A picture whose file is gone is an empty frame, as in Assets and the order, never a faded memory of it. */}
                        {hurt === 'original' || !devUrl ? (
                          <span className="insp-pick-frame" aria-hidden="true">
                            <ImageOff />
                          </span>
                        ) : (
                          <AssetImage
                            key={missingKey(snapshot, a.id)}
                            asset={a}
                            devUrl={devUrl}
                            cover={!whole}
                            className={whole ? 'contain' : undefined}
                            alt=""
                            loading="lazy"
                          />
                        )}
                        {at >= 0 && (
                          <span className="insp-pick-num" aria-hidden="true">
                            {pickPosition(kept.length, at)}
                          </span>
                        )}
                        <span className="insp-pick-name" aria-hidden="true">
                          {shortName(labels.get(a.id)?.name ?? '', 44)}
                        </span>
                        {/* Another image has this name: its ID, on a line of its own, tells them apart. */}
                        {labels.get(a.id)?.label !== labels.get(a.id)?.name && <span className="ellipsis insp-pick-id">{a.id}</span>}
                        {/* A picture the gallery already shows says so, so a second copy is never chosen by mistake. */}
                        {at < 0 && keptAt.has(a.id) && (
                          <span className="ellipsis insp-pick-id" aria-hidden="true">
                            In gallery
                          </span>
                        )}
                        {/* What is wrong, in words under the name, the same chip as in the order: never over the picture. */}
                        {missing && (
                          <span className="insp-pick-gone" aria-hidden="true">
                            {/* One word on a tile; the picture or the empty frame says which, and the order row says it in full. */}
                            <TriangleAlert /> Missing
                          </span>
                        )}
                      </button>
                    </Tooltip>
                  );
                }}
              />
            ) : (
              <div className="insp-pick-nomatch">
                <p className="faint insp-note">
                  {q.trim()
                    ? `No images ${within.short ? `in ${within.short} ` : ''}match “${q.trim()}”.`
                    : `No images are in both ${within.short}.`}
                </p>
                {needle && (
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setQ('');
                      root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus();
                    }}
                  >
                    Clear search
                  </button>
                )}
              </div>
            )}
            <p className={(needle || within.short) && shown.length ? 'faint insp-note insp-pick-result' : 'sr-only'} role="status">
              {needle || within.short
                ? `${within.short ? `${shown.length}${needle ? ' match' : ''} in ${within.long}, out of` : `${shown.length} of`} ${images.length} ${images.length === 1 ? 'image' : 'images'}`
                : ''}
            </p>
            {samples.length > 0 && (
              <SwitchRow
                checked={replace}
                onChange={(v) => {
                  if (busy) return;
                  setUnchosen('');
                  setReplace(v);
                }}
                label={samples.length === 1 ? 'Replace the sample image' : `Replace the ${samples.length} sample images`}
                hint={replace ? 'Rows you have changed are kept.' : 'The samples stay, and your images go after them.'}
              />
            )}
            {!seqSlot && sequence}
            <p className="sr-only" role="status">
              {said}
            </p>
            {/* The foot stays in view however long the choice gets: what stops Add, then Add, Cancel and the room left. */}
            <div className="insp-pick-foot" ref={setFoot}>
              {tooMany && (
                <p className="field-error" id={overId}>
                  {tooMany}
                </p>
              )}
              {/* What stops Add, with the way past it right there: the rows it names may be scrolled under this foot. */}
              {broken.length > 0 && (
                <div className="insp-pick-fix">
                  <p className="field-error" id={brokenId}>
                    {broken.length === 1
                      ? `${nameOf(broken[0])} has missing files.`
                      : `${broken.length} images you chose have missing files.`}{' '}
                    Repair {broken.length === 1 ? 'it' : 'them'} in Assets, or leave {broken.length === 1 ? 'it' : 'them'} out.
                  </p>
                  <button ref={fixBtn} type="button" className="btn btn-sm" aria-disabled={busy ? true : undefined} onClick={leaveBroken}>
                    {broken.length === 1 ? 'Leave it out' : `Leave ${broken.length} out`}
                  </button>
                </div>
              )}
              <p className={gone || notice ? 'field-error' : 'sr-only'} role="status">
                {gone ? `${gone === 1 ? 'An image you chose was' : `${gone} images you chose were`} removed from Assets.` : notice}
              </p>
              <p className={unchosen ? 'faint insp-note insp-pick-unchosen' : 'sr-only'} role="status">
                {unchosen}
              </p>
              <div className="insp-pick-tools">
                <button
                  ref={addBtn}
                  className="btn btn-sm btn-primary"
                  aria-disabled={!chosen.length || !!tooMany || broken.length > 0 || busy || importing ? true : undefined}
                  aria-describedby={[tooMany ? overId : '', broken.length ? brokenId : ''].filter(Boolean).join(' ') || undefined}
                  onClick={() => void add()}
                >
                  {busy ? 'Adding…' : chosen.length ? `Add ${chosen.length} ${chosen.length === 1 ? 'image' : 'images'}` : 'Add images'}
                </button>
                <button className="btn btn-sm" aria-disabled={busy ? true : undefined} onClick={close}>
                  Cancel
                </button>
                {Number.isFinite(left) && (
                  <span className="insp-count insp-pick-room">{left > 0 ? `Room for ${left}` : 'Gallery full'}</span>
                )}
              </div>
            </div>
          </>
        )}
      </div>
      {/* In the list's own place for its photographs, where they stay while more are chosen. */}
      {seqSlot && sequence && createPortal(sequence, seqSlot)}
      {/* Outside the picker: a key pressed or a file dropped in the dialog is not the picker's. */}
      {stock && stock === snapshot?.workspaceKey && (
        <StockPhotoDialog
          addLabel="Add photo"
          onClose={() => setStock(null)}
          onDownloaded={(path, release) => {
            const opening = stock;
            setStock(null);
            // Only into the project it was searched for: another opened meanwhile has nothing of it.
            if (getState().snapshot?.workspaceKey !== opening) return release();
            // Joins the choice as an image imported here does.
            void importFiles([path]).finally(release);
          }}
        />
      )}
    </>
  );
}
