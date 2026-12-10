import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ASSET_SORTS, isAssetSort, numberedSeries, type AssetSeries } from '@shared/asset-order';
import { assetGroups, type AssetGroup } from '@shared/asset-groups';
import { IMAGE_FORMATS, isImageFormat, type ImageFormat } from '@shared/asset-search';
import type { AssetRecord } from '@shared/types';
import { setAssetSort, useStore } from '../store';
import { Tooltip } from './Tooltip';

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

/**
 * How images are ordered, and which numbered series to show when the library has any. Assets and the Inspector's
 * pickers show the same controls, and changing the order in one changes it in both.
 *
 * Each control is a labelled row on one grid (label, then a menu the whole width of the row), so choosing a series never
 * moves the menus or the grid under the pointer, and the closed menu has the row to show the series' name. A series in
 * force is drawn neutrally, never in the accent (blue stays keyboard focus): the menu's value in full ink and semibold
 * with the raised lift; with none chosen, "All images" reads quieter, like an unset field, and choosing it again is how
 * a series is cleared. Options carry each series' whole name and its count (in words in the closed menu's tooltip),
 * under a group heading that says what a series is, so the explanation is in the open menu where the choice is made.
 */
export function AssetOrderControls({
  series,
  value,
  onSeries,
  groups = [],
  group = '',
  onGroup,
  format = 'all',
  onFormat
}: {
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
}) {
  const sort = useStore((s) => s.assetSort);
  const chosen = series.find((s) => s.key === value);
  const inGroup = groups.find((g) => g.key === group);
  const id = useId();
  return (
    <div className="asset-order">
      {/* Each label with its menu: rows of one grid in the sidebar (the pair adds no box of its own there), and pairs
          side by side on one line where Assets is widened (#5229). */}
      <span className="asset-order-item">
        <label className="asset-order-label" htmlFor={`${id}-sort`}>
          Sort
        </label>
        <select
          id={`${id}-sort`}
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
      </span>
      {onFormat && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-format`}>
            Format
          </label>
          <select
            id={`${id}-format`}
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
        </span>
      )}
      {groups.length > 0 && onGroup && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-group`}>
            Group
          </label>
          <Tooltip side="right" label={inGroup ? `${inGroup.label} (${countWords(inGroup.count)})` : undefined} clipped>
            <select
              id={`${id}-group`}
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
        </span>
      )}
      {series.length > 0 && (
        <span className="asset-order-item">
          <label className="asset-order-label" htmlFor={`${id}-series`}>
            Series
          </label>
          {/* The whole name when the closed menu has to cut it. */}
          <Tooltip side="right" label={chosen ? `${chosen.label} (${countWords(chosen.count)})` : undefined} clipped>
            <select
              id={`${id}-series`}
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
        </span>
      )}
    </div>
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
