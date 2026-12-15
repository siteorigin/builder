import { useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Crosshair, EyeOff, ImageOff, TriangleAlert } from 'lucide-react';
import type { filesWrong } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { useStore } from '../../store';
import { AssetImage } from '../../components/AssetImage';
import { fitFor } from '../../components/AssetPicture';
import { Tooltip } from '../../components/Tooltip';
import { missingKey } from '../ImagesPicker';
import type { ListItemHidden } from './shared';

/** One photograph in a gallery's sequence. */
export interface SequenceTile {
  id: string;
  /** Its picture; null for a row with none chosen yet. */
  asset: AssetRecord | null;
  /** What it is called: the tooltip and the start of its spoken name. */
  name: string;
  /** Joining the gallery: chosen in the picker and not added yet, or just added. */
  fresh?: boolean;
  /** Its picture's file is gone (an empty frame), damaged or changed, or some of its smaller copies are gone. */
  missing?: ReturnType<typeof filesWrong> | null;
  /** What is wrong with it, said in words in its description. */
  problem?: string;
  /**
   * A word on it that is no problem, as its row says under its name: that its picture has a focus point of its own
   * (#4094). Heard in its name, said in its tooltip, and marked on its picture's lower corner.
   */
  note?: string;
  /** Its parts the page hides, with the sizes (#6434): heard in its name, said in its tooltip, marked on its picture. */
  hidden?: readonly Pick<ListItemHidden, 'text' | 'tag' | 'here'>[];
  /** Shown in its place only: not a control (the gallery's photographs while more are being chosen). */
  inert?: boolean;
}

/** The drag data a tile carries: its ID, for a move within the same sequence. */
const SEQ_DRAG = 'application/x-siteorigin-sequence';

/**
 * A gallery's photographs in the order the page shows them, numbered by their places, as one sequence (#5935): the
 * photographs already in it and those joining it read as one row of pictures, and the one being worked on stays marked
 * among them. Each tile is a button (`onActivate`); the sequence is one Tab stop, arrow keys move between the tiles
 * (Up and Down by a row), and Alt with an arrow moves the focused tile one place earlier or later (`onMove`). A tile
 * can be dragged to a new place too; the buttons the caller puts beside the sequence (Move earlier, Move later) are the
 * way to do it without dragging. `onMove` gets the place the tile lands before (0 to the tile count), as Layers does.
 * `movable` says which tiles move at all, and between which places (`canLand`).
 */
export function GallerySequence({
  tiles,
  label,
  active,
  tileId,
  controls,
  expanded,
  describedBy,
  onActivate,
  onMove,
  movable,
  canLand,
  devUrl,
  className,
  after
}: {
  tiles: SequenceTile[];
  /** The list's accessible name. */
  label: string;
  /** The tile being worked on: drawn selected, and the sequence's Tab stop. */
  active: string | null;
  tileId?: (id: string) => string | undefined;
  /** Each tile shows and hides the settings it names (a disclosure), open where `expanded` says. */
  controls?: (id: string) => string | undefined;
  expanded?: (id: string) => boolean;
  describedBy?: (id: string) => string | undefined;
  onActivate: (id: string) => void;
  /** `pointer`: dropped where it was dragged, rather than moved from the keyboard. */
  onMove?: (id: string, at: number, pointer: boolean) => void;
  movable?: (id: string) => boolean;
  canLand?: (id: string, at: number) => boolean;
  devUrl: string | null;
  className?: string;
  /** After the last tile, inside the list: an empty place to add to, say. */
  after?: ReactNode;
}) {
  const snapshot = useStore((s) => s.snapshot);
  const uid = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const live = tiles.filter((t) => !t.inert);
  // The one Tab stop: the tile last focused while it is still shown, else the one being worked on, else the first.
  const [stop, setStop] = useState<string | null>(null);
  const tabStop = live.some((t) => t.id === stop) ? stop : live.some((t) => t.id === active) ? active : (live[0]?.id ?? null);
  // A tile held over the sequence: where it would land (`at`), and the tile the line is drawn beside.
  const [drag, setDrag] = useState<{ id: string; at: number | null; mark?: { i: number; side: 'before' | 'after' } } | null>(null);
  const count = tiles.length;
  const canMove = (id: string) => !!onMove && (movable ? movable(id) : true);
  const lands = (id: string, at: number) => {
    const from = tiles.findIndex((t) => t.id === id);
    // Where it already is, either side of itself, is no move.
    if (from < 0 || at === from || at === from + 1) return false;
    return canLand ? canLand(id, at) : true;
  };
  const buttons = () => [...(listRef.current?.querySelectorAll<HTMLElement>('button.seq-tile') ?? [])];
  const items = () => [...(listRef.current?.querySelectorAll<HTMLElement>(':scope > .seq-item') ?? [])];
  /** Tiles on the first row: how far Up and Down go. A single row (a strip) steps one at a time. */
  const perRow = () => {
    const all = items();
    const top = all[0]?.getBoundingClientRect().top ?? 0;
    const n = all.filter((el) => Math.abs(el.getBoundingClientRect().top - top) < 2).length;
    return n >= all.length ? 1 : Math.max(1, n);
  };
  const keys = (e: KeyboardEvent<HTMLOListElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('button.seq-tile');
    const id = el?.dataset.seq;
    if (!el || id === undefined) return;
    const rtl = getComputedStyle(el).direction === 'rtl';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    const on = rtl ? 'ArrowLeft' : 'ArrowRight';
    const i = tiles.findIndex((t) => t.id === id);
    if (e.altKey && !e.metaKey && !e.ctrlKey && [back, on, 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      if (!canMove(id)) return;
      e.preventDefault();
      const earlier = e.key === back || e.key === 'ArrowUp';
      const at = earlier ? i - 1 : i + 2;
      if (at >= 0 && at <= count && lands(id, at)) onMove!(id, at, false);
      return;
    }
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const all = buttons();
    const k = all.indexOf(el);
    const row = perRow();
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? all.length - 1
          : e.key === back
            ? k - 1
            : e.key === on
              ? k + 1
              : e.key === 'ArrowUp'
                ? k - row
                : e.key === 'ArrowDown'
                  ? k + row
                  : null;
    if (to === null) return;
    e.preventDefault();
    const next = all[Math.max(0, Math.min(all.length - 1, to))];
    if (!next) return;
    setStop(next.dataset.seq ?? null);
    next.focus();
  };
  // Where a held tile would land: on the row under the pointer (a gap between rows counts as half of each), then by
  // the tile on that row nearest it, before it or after it past its middle. A row's empty end is after its last tile.
  const slotAt = (e: DragEvent<HTMLElement>) => {
    const all = items();
    if (!all.length) return null;
    const rects = all.map((el) => el.getBoundingClientRect());
    const rows: number[][] = [];
    rects.forEach((r, i) => {
      const row = rows.find((x) => Math.abs(rects[x[0]].top - r.top) < 2);
      if (row) row.push(i);
      else rows.push([i]);
    });
    const row =
      rows.find((x, k) => {
        const next = rows[k + 1];
        return !next || e.clientY < (rects[x[0]].bottom + rects[next[0]].top) / 2;
      }) ?? rows[rows.length - 1];
    let best = row[0];
    let far = Infinity;
    for (const i of row) {
      const r = rects[i];
      const d = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
      if (d < far) {
        far = d;
        best = i;
      }
    }
    const r = rects[best];
    const rtl = getComputedStyle(all[best]).direction === 'rtl';
    const past = rtl ? e.clientX < r.left + r.width / 2 : e.clientX > r.left + r.width / 2;
    return { at: past ? best + 1 : best, mark: { i: best, side: past ? ('after' as const) : ('before' as const) } };
  };
  return (
    <ol
      ref={listRef}
      className={`seq${className ? ` ${className}` : ''}`}
      aria-label={label}
      data-drag={drag ? '' : undefined}
      onKeyDown={keys}
      onDragOver={
        drag
          ? (e) => {
              if (!e.dataTransfer.types.includes(SEQ_DRAG)) return;
              const slot = slotAt(e);
              const ok = !!slot && lands(drag.id, slot.at);
              if (ok) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
              }
              const want = ok ? slot.at : null;
              if (drag.at !== want || drag.mark?.i !== slot?.mark.i || drag.mark?.side !== slot?.mark.side)
                setDrag({ id: drag.id, at: want, mark: ok ? slot.mark : undefined });
            }
          : undefined
      }
      onDrop={
        drag
          ? (e) => {
              e.preventDefault();
              const slot = slotAt(e);
              if (slot && lands(drag.id, slot.at)) onMove?.(drag.id, slot.at, true);
              setDrag(null);
            }
          : undefined
      }
      onDragLeave={(e) => {
        if (drag && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag({ id: drag.id, at: null });
      }}
    >
      {tiles.map((t, i) => {
        const place = `${i + 1} of ${count}`;
        // What is wrong with it, in words: a field's problem, and a picture whose file is gone.
        const why = [
          t.problem,
          t.missing === 'original'
            ? 'Its image file is missing.'
            : t.missing === 'copies'
              ? 'Some copies of its image are missing.'
              : t.missing
                ? `Its original image file is ${t.missing}.`
                : ''
        ]
          .filter(Boolean)
          .join(' ');
        const whole = t.asset ? fitFor(t.asset).contain : false;
        const picture =
          !t.asset || t.missing === 'original' || !devUrl ? (
            <span className="seq-frame" aria-hidden="true">
              <ImageOff />
            </span>
          ) : (
            <AssetImage
              key={missingKey(snapshot, t.asset.id)}
              asset={t.asset}
              devUrl={devUrl}
              cover={!whole}
              className={whole ? 'contain' : undefined}
              alt=""
              loading="lazy"
            />
          );
        const hidden = t.hidden ?? [];
        // Parts hidden at different sizes are told apart in words, not on the picture.
        const tag = hidden.every((h) => h.tag === hidden[0].tag) ? hidden[0]?.tag : undefined;
        const marks = (
          <>
            <span className="seq-num" aria-hidden="true">
              {i + 1}
            </span>
            {t.fresh && (
              <span className="seq-new" aria-hidden="true">
                New
              </span>
            )}
            {why && (
              <span className="seq-flag" aria-hidden="true">
                <TriangleAlert />
              </span>
            )}
            {t.note && (
              <span className="seq-note" aria-hidden="true">
                <Crosshair />
              </span>
            )}
            {hidden.length > 0 && (
              <span className="seq-hidden" data-here={hidden.some((h) => h.here) || undefined} aria-hidden="true">
                <EyeOff />
                {tag && <span>{tag}</span>}
              </span>
            )}
          </>
        );
        const said = [t.note, ...hidden.map((h) => h.text)].filter(Boolean);
        const noted = said.map((x) => `, ${x}`).join('');
        const drop = drag?.at != null && drag.mark?.i === i ? drag.mark.side : undefined;
        const isActive = t.id === active;
        return (
          <li
            key={t.id}
            className="seq-item"
            data-fresh={t.fresh || undefined}
            data-active={isActive || undefined}
            data-dragging={drag?.id === t.id || undefined}
            data-drop={drop}
          >
            {t.inert ? (
              <span className="seq-tile" aria-label={`${t.name}, ${place}${noted}${why ? `. ${why}` : ''}`} role="img">
                {picture}
                {marks}
              </span>
            ) : (
              <Tooltip label={[t.name, ...said, why].filter(Boolean).join('. ')} side="top">
                <button
                  type="button"
                  className="seq-tile"
                  id={tileId?.(t.id)}
                  data-seq={t.id}
                  aria-label={`${t.name}, ${place}${t.fresh ? ', new' : ''}${noted}`}
                  aria-describedby={[describedBy?.(t.id), why ? `${uid}-why-${i}` : ''].filter(Boolean).join(' ') || undefined}
                  aria-expanded={expanded ? expanded(t.id) : undefined}
                  aria-controls={expanded ? controls?.(t.id) : undefined}
                  aria-current={isActive ? 'true' : undefined}
                  tabIndex={t.id === tabStop ? 0 : -1}
                  onFocus={() => setStop(t.id)}
                  onClick={() => onActivate(t.id)}
                  draggable={canMove(t.id)}
                  onDragStart={(e) => {
                    if (!canMove(t.id)) return;
                    e.dataTransfer.setData(SEQ_DRAG, t.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDrag({ id: t.id, at: null });
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  {picture}
                  {marks}
                </button>
              </Tooltip>
            )}
            {/* What is wrong with it, in words, as its description: the mark on its corner only shows that something is. */}
            {why && (
              <span className="sr-only" id={`${uid}-why-${i}`}>
                {why}
              </span>
            )}
          </li>
        );
      })}
      {after}
    </ol>
  );
}
