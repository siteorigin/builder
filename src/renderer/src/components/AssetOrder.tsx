import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { ASSET_SORTS, isAssetSort, numberedSeries, type AssetSeries } from '@shared/asset-order';
import { assetGroups, type AssetGroup } from '@shared/asset-groups';
import { IMAGE_FORMATS, isImageFormat, type ImageFormat } from '@shared/asset-search';
import type { AssetRecord } from '@shared/types';
import { setAssetSort, useStore } from '../store';
import { Tooltip } from './Tooltip';
import { openMenus } from './ui';
import { usePanelAway } from '../lib/hideable';

/**
 * A name shortened to at most `room` characters for a thumbnail caption. Versions, sizes and numbers live at the end
 * ("team offsite … 1100", "brand … selects 03"), so the last word is kept whole first and the first word gets what is
 * left; then whole words are added to the ending, then to the start, while they fit. A word is cut only when it can't
 * fit whole: the first word to make room for the last, or a last word too long to keep beside anything.
 * Assets and the gallery picker caption their tiles the same way.
 */
export function shortName(name: string, room = 30): string {
  if (name.length <= room) return name;
  const fit = room - 3; // what the head and the tail share, around " … "
  const words = name.split(' ').filter(Boolean);
  if (words.length < 2) {
    const headRoom = Math.ceil(fit / 2);
    return `${name.slice(0, headRoom)} … ${name.slice(-(fit - headRoom))}`;
  }
  const lastWord = words[words.length - 1];
  if (lastWord.length > fit - 4) {
    // The last word alone nearly fills the room: a short start, then as much of its ending as fits.
    const head = words[0].slice(0, Math.min(words[0].length, Math.ceil(fit / 2)));
    return `${head} … ${lastWord.slice(-(fit - head.length))}`;
  }
  let tail = lastWord;
  let head = words[0].slice(0, fit - tail.length);
  const headWhole = head === words[0];
  let first = 1;
  let last = words.length - 1;
  // Whole words onto the ending, then onto the start (only after a whole first word).
  while (last > first && head.length + words[last - 1].length + 1 + tail.length <= fit) tail = `${words[--last]} ${tail}`;
  while (headWhole && first < last && head.length + 1 + words[first].length + tail.length <= fit) head += ` ${words[first++]}`;
  return `${head} … ${tail}`;
}

/**
 * One of `list` chosen to show, by key. A choice the list no longer has (renamed, removed, undone) is dropped rather
 * than left hiding everything; a new `opening` starts with none. `follow(to, from)` moves the choice to one the list is
 * about to have (a group being renamed, whose images reach the window after the change is answered): until it does,
 * `from` stays shown, and `unfollow` goes back to `from` when the change doesn't land, unless another was chosen since.
 */
function useChosen<T extends { key: string; label: string }>(list: T[], opening: unknown) {
  const [chosen, setChosen] = useState('');
  const [awaited, setAwaited] = useState<{ to: string; from: string } | null>(null);
  // As this draw has it, for a rename answered later: only the rename still awaited is taken back.
  const awaitedNow = useRef(awaited);
  awaitedNow.current = awaited;
  useEffect(() => {
    setChosen('');
    setAwaited(null);
  }, [opening]);
  const has = (k: string) => list.some((s) => s.key === k);
  const waiting = awaited && chosen === awaited.to ? awaited : null;
  const key = chosen && has(chosen) ? chosen : waiting && has(waiting.from) ? waiting.from : '';
  const arrived = !!waiting && has(waiting.to);
  useEffect(() => {
    if (awaited && (arrived || chosen !== awaited.to)) setAwaited(null);
    else if (chosen && !key && !waiting) setChosen('');
  }, [chosen, key, awaited, waiting, arrived]);
  const choose = useCallback((k: string) => {
    setAwaited(null);
    setChosen(k);
  }, []);
  const follow = useCallback((to: string, from: string) => {
    setAwaited({ to, from });
    setChosen(to);
  }, []);
  const unfollow = useCallback((to: string, from: string) => {
    const was = awaitedNow.current;
    if (!was || was.to !== to || was.from !== from) return;
    setChosen((c) => (c === to ? from : c));
    setAwaited(null);
  }, []);
  return { list, key, choose, follow, unfollow, label: list.find((s) => s.key === key)?.label ?? '' };
}

/**
 * The numbered series among these images, and the one chosen to show. A choice the images no longer have (renamed,
 * removed, undone) is dropped rather than left hiding everything; a new `opening` starts with every series.
 */
export function useAssetSeries(images: readonly AssetRecord[], opening: unknown) {
  return useChosen(
    useMemo(() => numberedSeries(images), [images]),
    opening
  );
}

/**
 * The author's groups among these images (#4223), and the one chosen to show. A group renamed, emptied or undone away
 * stops hiding the rest; a new `opening` starts with every image.
 */
export function useAssetGroup(images: readonly AssetRecord[], opening: unknown) {
  return useChosen(
    useMemo(() => assetGroups(images), [images]),
    opening
  );
}

/** The order, in words: the closed menu says how the images are sorted. Changing it here changes it everywhere. */
function SortSelect({ id, label, ref }: { id?: string; label?: string; ref?: Ref<HTMLSelectElement> }) {
  const sort = useStore((s) => s.assetSort);
  return (
    <select
      ref={ref}
      id={id}
      aria-label={label}
      className="select sm asset-order-sort"
      value={sort}
      onChange={(e) => isAssetSort(e.target.value) && setAssetSort(e.target.value)}
    >
      {ASSET_SORTS.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function FormatSelect({ id, format, onFormat }: { id: string; format: ImageFormat; onFormat: (format: ImageFormat) => void }) {
  return (
    <select
      id={id}
      className={`select sm asset-format${format === 'all' ? '' : ' active'}`}
      value={format}
      onChange={(e) => isImageFormat(e.target.value) && onFormat(e.target.value)}
    >
      {IMAGE_FORMATS.map((f) => (
        <option key={f.value} value={f.value}>
          {f.label}
        </option>
      ))}
    </select>
  );
}

function GroupSelect({ id, groups, group, onGroup }: { id: string; groups: AssetGroup[]; group: string; onGroup: (key: string) => void }) {
  const inGroup = groups.find((g) => g.key === group);
  return (
    <Tooltip side="right" label={inGroup ? `${inGroup.label} (${countWords(inGroup.count)})` : undefined} clipped>
      <select
        id={id}
        className={`select sm asset-series asset-group-filter${inGroup ? ' active' : ''}`}
        value={inGroup ? group : ''}
        onChange={(e) => onGroup(e.target.value)}
      >
        {/* No group chosen shows every image, grouped or not; choosing it again clears a group. */}
        <option value="">All images</option>
        <optgroup label="Your groups">
          {groups.map((g) => (
            <option key={g.key} value={g.key}>
              {g.label} ({g.count})
            </option>
          ))}
        </optgroup>
      </select>
    </Tooltip>
  );
}

function SeriesSelect({
  id,
  series,
  value,
  onSeries
}: {
  id: string;
  series: AssetSeries[];
  value: string;
  onSeries: (key: string) => void;
}) {
  const chosen = series.find((s) => s.key === value);
  return (
    // The whole name when the closed menu has to cut it.
    <Tooltip side="right" label={chosen ? `${chosen.label} (${countWords(chosen.count)})` : undefined} clipped>
      <select
        id={id}
        className={`select sm asset-series${chosen ? ' active' : ''}`}
        value={value}
        onChange={(e) => onSeries(e.target.value)}
      >
        {/* No series chosen shows every image, series or not; choosing it again clears a series. */}
        <option value="">All images</option>
        <optgroup label="Named alike apart from a number">
          {series.map((s) => (
            // Whole names and a bare count, so the closed menu shows the name at the narrowest sidebar.
            <option key={s.key} value={s.key}>
              {s.label} ({s.count})
            </option>
          ))}
        </optgroup>
      </select>
    </Tooltip>
  );
}

type OrderProps = {
  series: AssetSeries[];
  value: string;
  onSeries: (key: string) => void;
  /** The author's groups (#4223), shown above the series: the one chosen shows only its images. */
  groups?: AssetGroup[];
  group?: string;
  onGroup?: (key: string) => void;
  /** The kind of picture shown, where it can be narrowed (browsing Assets). */
  format?: ImageFormat;
  onFormat?: (format: ImageFormat) => void;
};

/** The Format, Group and Series fields, each a labelled row on one grid, for whichever of them the library offers. */
function FilterFields({
  id,
  series,
  value,
  onSeries,
  groups = [],
  group = '',
  onGroup,
  format = 'all',
  onFormat
}: OrderProps & { id: string }) {
  return (
    <>
      {onFormat && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-format`}>
            Format
          </label>
          <FormatSelect id={`${id}-format`} format={format} onFormat={onFormat} />
        </span>
      )}
      {groups.length > 0 && onGroup && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-group`}>
            Group
          </label>
          <GroupSelect id={`${id}-group`} groups={groups} group={group} onGroup={onGroup} />
        </span>
      )}
      {series.length > 0 && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-series`}>
            Series
          </label>
          <SeriesSelect id={`${id}-series`} series={series} value={value} onSeries={onSeries} />
        </span>
      )}
    </>
  );
}

/**
 * How images are ordered, and which numbered series to show when the library has any, in the Inspector's pickers. The
 * order is shared: changing it in one place changes it in Assets too.
 *
 * Each control is a labelled row on one grid (label, then a menu the whole width of the row), so choosing a series never
 * moves the menus or the grid under the pointer, and the closed menu has the row to show the series' name. A series in
 * force is drawn neutrally, never in the accent (blue stays keyboard focus): the menu's value in full ink and semibold
 * with the raised lift; with none chosen, "All images" reads quieter, like an unset field, and choosing it again is how
 * a series is cleared. Options carry each series' whole name and its count (in words in the closed menu's tooltip),
 * under a group heading that says what a series is, so the explanation is in the open menu where the choice is made.
 */
export function AssetOrderControls(props: OrderProps) {
  const id = useId();
  return (
    <div className="asset-order">
      <span className="asset-order-item">
        <label className="asset-order-label" htmlFor={`${id}-sort`}>
          Sort
        </label>
        <SortSelect id={`${id}-sort`} />
      </span>
      <FilterFields id={id} {...props} />
    </div>
  );
}

/** How many of the Format, Group and Series filters are narrowing the images now, counting only those offered. */
export function filtersOn({ series, value, groups = [], group = '', onGroup, format = 'all', onFormat }: OrderProps): number {
  return (
    (onFormat && format !== 'all' ? 1 : 0) +
    (onGroup && groups.some((g) => g.key === group) ? 1 : 0) +
    (series.some((s) => s.key === value) ? 1 : 0)
  );
}

/**
 * Assets' order and filters on one line (#6805), so the images start near the top: the order in words in its own menu,
 * then Filter, which opens a small panel with Format, Group and Series (the ones the library has). Filter says how many
 * are on, and while any are, a button beside it clears them all in one press. With nothing to filter, Sort has the line.
 */
export function AssetSortFilter(props: OrderProps) {
  const { series, onSeries, groups = [], onGroup, onFormat } = props;
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const sortRef = useRef<HTMLSelectElement>(null);
  const offered = !!onFormat || (groups.length > 0 && !!onGroup) || series.length > 0;
  // The panel goes with Assets when another panel takes its place, and with the last field it had (a live update can
  // take every group and series away): it never opens again by itself when they come back.
  const away = usePanelAway();
  useEffect(() => {
    if (!open || (offered && !away)) return;
    const inside = document.activeElement === document.body || !document.activeElement;
    setOpen(false);
    if (inside && !away) sortRef.current?.focus({ preventScroll: true });
  }, [open, offered, away]);
  const on = filtersOn(props);
  const clear = () => {
    if (onFormat && props.format && props.format !== 'all') onFormat('all');
    if (onGroup && props.group) onGroup('');
    if (props.value) onSeries('');
  };
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="asset-sort-filter">
      <SortSelect label="Sort" ref={sortRef} />
      {offered && (
        <span className="asset-filter-pair">
          <button
            ref={trigger}
            type="button"
            className={`btn btn-sm asset-filter${on ? ' active' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? `${id}-filters` : undefined}
            // Said whole, with how many are on: "Filter, 2 on".
            aria-label={on ? `Filter, ${on} on` : 'Filter'}
            onClick={() => setOpen((o) => !o)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              // Open with focus back here (a press on Filter itself), Escape still closes the panel first. A held Escape
              // that closed the panel repeats here once focus is back: it stops here too, never also leaving a
              // replacement or the selection under it.
              if (!open && !e.repeat) return;
              e.preventDefault();
              e.stopPropagation();
              if (open) close(false);
            }}
          >
            Filter
            {on > 0 && (
              <span className="asset-filter-count" aria-hidden="true">
                {on}
              </span>
            )}
          </button>
          {on > 0 && (
            <Tooltip label="Clear filters">
              <button
                type="button"
                className="icon-btn sm asset-filter-clear"
                aria-label="Clear filters"
                onClick={() => {
                  clear();
                  trigger.current?.focus({ preventScroll: true });
                }}
              >
                <X />
              </button>
            </Tooltip>
          )}
        </span>
      )}
      {open && offered && !away && (
        <FilterPopover id={`${id}-filters`} anchor={trigger} onClose={close} on={on} onClear={clear}>
          <FilterFields id={id} {...props} />
        </FilterPopover>
      )}
    </div>
  );
}

/**
 * The small panel Filter opens, under it and kept 8px inside the window (portalled, since the bar it opens from scrolls
 * and clips). The first field takes focus. Escape, or Tab past either end, closes it and goes back to Filter; a press
 * outside closes it and leaves focus where the press put it. Global shortcuts stand aside while it is open.
 */
function FilterPopover({
  id,
  anchor,
  onClose,
  on,
  onClear,
  children
}: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  onClose: (refocus: boolean) => void;
  on: number;
  onClear: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const firstField = () => box.current?.querySelector<HTMLElement>('select:not(:disabled)');

  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
    };
  }, []);
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const from = anchor.current;
      if (!el) return;
      if (!from?.isConnected || from.closest('[inert]')) return close.current(false);
      const a = from.getBoundingClientRect();
      const h = el.offsetHeight;
      const w = el.offsetWidth;
      const below = a.bottom + 4;
      const top = below + h <= innerHeight - 8 ? below : Math.max(8, a.top - 4 - h);
      // Its end lines up with Filter's, so it opens over the panel rather than past its edge.
      const left = Math.max(8, Math.min(a.right - w, innerWidth - 8 - w));
      setAt((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });
  // The first field takes focus once the panel is placed: it is hidden until then, and a hidden field can't take it.
  const placed = !!at;
  useEffect(() => {
    if (placed) firstField()?.focus({ preventScroll: true });
  }, [placed]);
  // A field taken away while it had focus (a live update removed the last group) hands it to the first one left.
  useEffect(() => {
    if (placed && (document.activeElement === document.body || !document.activeElement)) firstField()?.focus({ preventScroll: true });
  });
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.current?.contains(t)) return;
      close.current(false);
    };
    // A press in the page preview moves focus into its frame without a pointer event here.
    const frame = () =>
      setTimeout(() => {
        if (document.activeElement instanceof HTMLIFrameElement) close.current(false);
      }, 0);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('blur', frame);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('blur', frame);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={box}
      id={id}
      className="asset-filter-pop"
      role="dialog"
      aria-labelledby={`${id}-title`}
      // A press on its heading or padding keeps focus in the panel, rather than on the page behind it.
      tabIndex={-1}
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          // Its own, before Assets reads it as leaving the details, the selection or a replacement.
          e.preventDefault();
          e.stopPropagation();
          return close.current(true);
        }
        if (e.key !== 'Tab') return;
        const stops = [...(box.current?.querySelectorAll<HTMLElement>('select, button') ?? [])].filter(
          (n) => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled
        );
        const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
        if (edge && document.activeElement !== edge) return;
        e.preventDefault();
        close.current(true);
      }}
    >
      <h5 className="asset-filter-title" id={`${id}-title`}>
        Filter images
      </h5>
      <div className="asset-order">{children}</div>
      {on > 0 && (
        <button
          type="button"
          className="btn btn-sm asset-filter-reset"
          onClick={() => {
            onClear();
            // The button goes with the filters: the first field keeps the panel's focus.
            requestAnimationFrame(() => firstField()?.focus({ preventScroll: true }));
          }}
        >
          Clear filters
        </button>
      )}
    </div>,
    document.body
  );
}

const countWords = (n: number) => `${n} ${n === 1 ? 'image' : 'images'}`;

/**
 * The group and series shown, as sentences name them: `short` for "No images in Kitchen and Swatch match", `long` for
 * "3 in the Kitchen group and the Swatch series". Both empty when neither is chosen.
 */
export function narrowedTo(group: { key: string; label: string }, series: { key: string; label: string }): { short: string; long: string } {
  return {
    short: [group.key ? group.label : '', series.key ? series.label : ''].filter(Boolean).join(' and '),
    long: [group.key ? `the ${group.label} group` : '', series.key ? `the ${series.label} series` : ''].filter(Boolean).join(' and ')
  };
}
