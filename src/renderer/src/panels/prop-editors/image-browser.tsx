import { useRef, useState, useMemo, useEffect, useLayoutEffect, useContext } from 'react';
import { createPortal } from 'react-dom';
import { Plus, ImageOff, Images, Info, TriangleAlert, Upload } from 'lucide-react';
import type { ProjectState, AssetRecord } from '@shared/types';
import { copiesWrong, originalUnusable } from '@shared/api';
import { useStore, useOverlay, selectedRatio } from '../../store';
import { isImeComposing } from '../../lib/ime';
import { Tooltip } from '../../components/Tooltip';
import { openMenus } from '../../components/ui';
import { AssetImage } from '../../components/AssetImage';
import { PictureFit, FramedThumb, PictureFrameContext, fitNote } from '../../components/PictureFit';
import { fitFor } from '../../components/AssetPicture';
import { type WindowedGridApi, WindowedGrid } from '../../components/WindowedGrid';
import { useAssetSeries, useAssetGroup, AssetOrderControls, narrowedTo, shortName } from '../../components/AssetOrder';
import { sortAssets, inSeries } from '@shared/asset-order';
import { matchesSearch, searchTerms } from '@shared/asset-search';
import { inGroup } from '@shared/asset-groups';
import { windowedPickKeys, missingKey } from '../ImagesPicker';
import { libraryLabels } from './asset-labels';
import { useOpenAsset } from '../../lib/open-asset';

/**
 * The image library for one image field, in a popover under the card: search past six pictures, the order and series
 * shared with Assets, Import, and the pictures as one listbox (arrow keys move, Enter or a click chooses). It opens on
 * the search, else the chosen or first picture, else Import, with the chosen picture in view; Escape, a press
 * elsewhere, or tabbing past either end puts it away. A picture whose file is gone says so and can't be chosen.
 *
 * Beside it, where the window has room, the picture last pointed at or moved to is shown whole with what the frame
 * would cut off shaded, over the picture there now as the frame shows it (#6782): looking costs no click, and a click
 * still uses it at once.
 */
export function ImageBrowser({
  id,
  box,
  anchor,
  trigger,
  label,
  state,
  value,
  importing,
  onImport,
  onStock,
  onPick,
  onClose
}: {
  id: string;
  box: React.RefObject<HTMLDivElement | null>;
  anchor: React.RefObject<HTMLDivElement | null>;
  trigger: React.RefObject<HTMLButtonElement | null>;
  label: string;
  state: ProjectState;
  value: string | null;
  importing: boolean;
  /** Absent where nothing may be added to the library (a copy editor's field). */ onImport?: () => void;
  /** Search stock photos for one to use (#5205); absent where nothing may be added to the library. */ onStock?: () => void;
  onPick: (a: AssetRecord) => void;
  onClose: (focus?: boolean) => void;
}) {
  const runtime = useStore((s) => s.runtime);
  const snapshot = useStore((s) => s.snapshot);
  const devUrl = runtime.state === 'ready' ? runtime.url : null;
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  // In the order Assets lists them, and changing the order here changes it there.
  const assetSort = useStore((s) => s.assetSort);
  const library = libraryLabels(state.assets);
  const { names, twins } = library;
  const images = useMemo(() => sortAssets(library.images, assetSort), [library, assetSort]);
  const series = useAssetSeries(images, snapshot?.workspaceKey);
  // The author's group shown (#4223), beside the series.
  const group = useAssetGroup(images, snapshot?.workspaceKey);
  const within = narrowedTo(group, series);
  const terms = searchTerms(q);
  const needle = terms.join(' ');
  // What tells two same-named pictures apart is searched too, as it is shown.
  const shown = images.filter(
    (a) => (!group.key || inGroup(a, group.key)) && (!series.key || inSeries(a, series.key)) && matchesSearch(a, terms, twins.get(a.id))
  );
  const searchable = images.length > 6 || !!q;
  // The grid's one tab stop: the tile last moved to while it is still shown, else the image chosen, else the first.
  const [rover, setRover] = useState<string | null>(null);
  const tabStop = shown.some((a) => a.id === rover) ? rover : shown.some((a) => a.id === value) ? value : (shown[0]?.id ?? null);
  // The grid draws only the rows in and near its view (#973), and always the Tab stop's and the chosen image's.
  const gridApi = useRef<WindowedGridApi | null>(null);
  const chosenAt = shown.findIndex((a) => a.id === value);
  const damageOf = (assetId: string) => snapshot?.missingAssets.find((m) => m.assetId === assetId);
  // The picture open in Assets, offered first so it is used in one choice rather than found again below: one of the
  // library's images this field lists, whose file is there, and not already the one chosen.
  const openId = useOpenAsset();
  const inAssets = openId && openId !== value ? images.find((a) => a.id === openId) : undefined;
  const offered = inAssets && !originalUnusable(damageOf(inAssets.id)) ? inAssets : undefined;
  const offeredName = offered ? (names.get(offered.id)?.name ?? offered.name) : '';
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight?: number; minHeight?: number } | null>(null);
  const natural = useRef(0);
  // The side it opened on and its height then, kept while a search changes what it holds, so the search box never moves
  // under the typing (above the card it keeps its opening size, standing on the card); a resized window starts again.
  const side = useRef<'under' | 'over' | null>(null);
  const opened = useRef(0);
  // Pictures above the grid's top edge: the controls over it take a hairline and a soft lift (as the icon picker's do),
  // so a row cut there reads as more to scroll to, and no picture or focus ring is dimmed.
  const [cut, setCut] = useState(false);
  // The picture being tried: the tile last pointed at or moved to, kept while the pointer travels on, so the preview
  // beside the library is never hover content that vanishes on the way to it.
  const [tried, setTried] = useState<string | null>(null);
  // The tile that has keyboard focus, if any: Enter uses it, so the hint offers Enter only while it is the one tried.
  const [focused, setFocused] = useState<string | null>(null);
  // The frame the picture fills: the selection's box on the canvas, when the selection is the picture itself.
  const framed = useContext(PictureFrameContext);
  const frame = useOverlay((s) => (framed ? selectedRatio(s) : null));
  const focus = framed?.focus;
  const pane = useRef<HTMLDivElement>(null);
  const measure = () => setCut(!!grid.current && grid.current.scrollTop > 1);

  // The editor's own shortcuts stay out of the way while it is open, as for a menu.
  useEffect(() => {
    openMenus.count++;
    return () => void openMenus.count--;
  }, []);
  // A press anywhere else, or focus going into the preview frame, puts it away; the trigger toggles it itself.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (
        t &&
        !box.current?.contains(t) &&
        !pane.current?.contains(t) &&
        !trigger.current?.contains(t) &&
        !(t instanceof Element && t.closest('.insp-image-thumb') && anchor.current?.contains(t))
      )
        onClose(false);
    };
    const intoFrame = () => setTimeout(() => document.activeElement instanceof HTMLIFrameElement && onClose(false));
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', intoFrame);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('blur', intoFrame);
    };
  });
  // Under the card's picture row, as wide as the card (236 to 440px), or above it when it only fits there; in a window
  // too short for either it takes the roomier side and its grid shrinks. It follows the card as the Inspector scrolls,
  // and goes when Change scrolls out of view.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const c = anchor.current?.getBoundingClientRect();
      const row = anchor.current?.querySelector('.insp-image-top')?.getBoundingClientRect();
      if (!el || !c || !row) return;
      const width = Math.round(Math.min(Math.max(c.width, 236), 440, window.innerWidth - 16));
      if (!el.style.maxHeight && !el.style.minHeight) natural.current = el.offsetHeight;
      const h = natural.current;
      const below = window.innerHeight - row.bottom - 14;
      const above = row.top - 14;
      if (!side.current) {
        side.current = h <= below || (h > above && below >= above) ? 'under' : 'over';
        opened.current = h;
      }
      const under = side.current === 'under';
      const room = under ? below : above;
      const tall = under ? h : Math.max(h, opened.current);
      const maxHeight = tall > room ? Math.max(200, room) : undefined;
      const minHeight = under ? undefined : (maxHeight ?? tall);
      const top = under ? row.bottom + 6 : row.top - 6 - (maxHeight ?? tall);
      const left = Math.max(8, Math.min(c.left, window.innerWidth - width - 8));
      setPos((p) =>
        p && p.left === left && p.top === top && p.width === width && p.maxHeight === maxHeight && p.minHeight === minHeight
          ? p
          : { left, top, width, maxHeight, minHeight }
      );
    };
    const resized = () => {
      side.current = null;
      place();
    };
    const scrolled = (e: Event) => {
      if (e.target instanceof Node && (box.current?.contains(e.target) || pane.current?.contains(e.target))) return;
      const a = trigger.current?.getBoundingClientRect();
      const at = a && document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
      if (!at || !(trigger.current?.contains(at) || box.current?.contains(at) || pane.current?.contains(at))) onClose(false);
      else place();
    };
    place();
    window.addEventListener('resize', resized);
    document.addEventListener('scroll', scrolled, true);
    return () => {
      window.removeEventListener('resize', resized);
      document.removeEventListener('scroll', scrolled, true);
    };
  });
  // Opens on whole rows with the chosen picture in view (a cut row only at the bottom, where it reads as more), and
  // focus on the first useful thing: once it has its place and size, since a short window shrinks the grid.
  const revealed = useRef(false);
  // Until it has opened on the chosen image, the rows up to a full view above it are drawn too (the grid is never more
  // than 312px tall, a row at least 60px), so it can open on whole rows with that image on the last.
  const opening = revealed.current || chosenAt < 0 ? [] : Array.from({ length: 6 }, (_, k) => chosenAt - 3 * (k + 1));
  useLayoutEffect(() => {
    if (!pos || revealed.current) return;
    revealed.current = true;
    const g = grid.current;
    const tile = g?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (g && tile) {
      // The rows a view above the chosen image are drawn while it opens (see `opening`), so this finds its whole row.
      const rows = [...new Set([...g.querySelectorAll<HTMLElement>('[role="option"]')].map((t) => t.offsetTop))].sort((a, b) => a - b);
      const top = rows.find((r) => r + g.clientHeight >= tile.offsetTop + tile.offsetHeight + 2) ?? tile.offsetTop;
      g.scrollTop = Math.max(0, top - 2);
    }
    measure();
    (
      search.current ??
      g?.querySelector<HTMLElement>('[role="option"][tabindex="0"]') ??
      box.current?.querySelector<HTMLElement>('.insp-image-import')
    )?.focus({ preventScroll: true });
  }, [pos]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clears the words only: a series or group chosen stays chosen, and says so in the result line.
  const clear = () => {
    setQ('');
    search.current?.focus();
  };
  const noMatch = q.trim()
    ? `No images ${within.short ? `in ${within.short} ` : ''}match “${q.trim()}”.`
    : `No images are in both ${within.short}.`;
  // The picture tried (while the search or series still shows it), else the one there now; and where the preview goes:
  // left of the library, over the canvas, when the window has room for it there. It stands on the library's foot and
  // reaches up past its top when it needs the height, at one size whatever is tried, so nothing in it moves.
  const current = value ? images.find((a) => a.id === value) : undefined;
  const tryAsset = tried ? shown.find((a) => a.id === tried) : undefined;
  const shownTry = tryAsset ?? current;
  const trying = !!tryAsset && tryAsset.id !== value;
  const nameOf = (a: AssetRecord) => names.get(a.id)?.name ?? a.name;
  const libHeight = pos ? (pos.maxHeight ?? (pos.minHeight || natural.current)) : 0;
  // Where the window is too short above the library's foot, it reaches down past it instead.
  const paneHeight = Math.min(Math.max(libHeight, FIT_PANE_HEIGHT), window.innerHeight - 16);
  const paneTop = pos ? Math.max(8, Math.min(pos.top + libHeight - paneHeight, window.innerHeight - paneHeight - 8)) : 0;
  const paneAt =
    pos && devUrl && images.length && libHeight && pos.left - FIT_PANE_WIDTH - 10 >= 8
      ? { left: pos.left - FIT_PANE_WIDTH - 10, top: paneTop, height: paneHeight }
      : null;
  const keep = current ? nameOf(current) : '';
  // A long name is not repeated in the hint, which keeps its two lines whatever the name.
  const keepShort = keep.length <= 28 ? keep : 'the picture there now';
  return createPortal(
    <>
      {paneAt && (
        <div
          ref={pane}
          className="insp-fit-pane"
          style={{ ...paneAt, width: FIT_PANE_WIDTH }}
          // Only to look at: a press here leaves focus in the library, where Esc and the keys still work.
          onMouseDown={(e) => e.preventDefault()}
        >
          <p className="insp-fit-label">{trying ? 'Trying in this frame' : current ? 'Now in this frame' : 'In this frame'}</p>
          {shownTry ? (
            <PictureFit asset={shownTry} devUrl={devUrl} frame={frame} focus={focus} />
          ) : (
            <div className="insp-fit-empty">No picture here yet.</div>
          )}
          <p className="insp-fit-name" title={shownTry ? nameOf(shownTry) : undefined}>
            {shownTry ? nameOf(shownTry) : ''}
          </p>
          <p className="insp-fit-note">{shownTry ? fitNote(shownTry, frame, true, focus) : ''}</p>
          {/* Kept from opening, so trying a picture moves nothing: the one there now, as the frame shows it, to compare. */}
          <div className={`insp-fit-now${trying && current ? '' : ' idle'}`}>
            {trying && current && (
              <>
                <FramedThumb asset={current} devUrl={devUrl} frame={frame} focus={focus} />
                <span className="insp-fit-now-text">
                  <span className="insp-fit-now-label">Now</span>
                  <span className="insp-fit-now-name" title={keep}>
                    {keep}
                  </span>
                </span>
              </>
            )}
          </div>
          <p className="insp-fit-hint">
            {trying
              ? `${focused === tried ? 'Press Enter' : 'Click its thumbnail'} to use it. Esc ${current ? `keeps ${keepShort}` : 'leaves this empty'}.`
              : `Point at a picture, or move to one with the arrow keys, to try it here${current ? ' beside this one' : ''}.`}
          </p>
        </div>
      )}
      <div
        ref={box}
        id={id}
        className="insp-image-pop"
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        style={pos ?? { left: 0, top: 0, width: 300, opacity: 0 }}
        onBlur={(e) => {
          const to = e.relatedTarget as Node | null;
          // Tabbing or clicking away puts it away; the trigger is part of it.
          if (to && !e.currentTarget.contains(to) && !trigger.current?.contains(to)) onClose(false);
        }}
        onKeyDown={(e) => {
          // Tab past either end goes on from the trigger, so focus continues through the form rather than from the end
          // of the document, where the popover is drawn.
          if (e.key === 'Tab') {
            const stops = [
              ...e.currentTarget.querySelectorAll<HTMLElement>(
                'input, select, button:not([tabindex="-1"]):not(:disabled), [role="option"][tabindex="0"]'
              )
            ];
            const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
            if (document.activeElement !== edge && document.activeElement !== e.currentTarget) return;
            if (e.shiftKey) e.preventDefault();
            trigger.current?.focus();
            onClose(false);
            return;
          }
          if (e.key !== 'Escape' || e.defaultPrevented || isImeComposing(e)) return;
          e.preventDefault();
          e.stopPropagation();
          // One Escape closes from anywhere in it, as the icon picker's does; Clear search and the field's own × clear words.
          onClose(true);
        }}
      >
        <div className={`insp-image-pop-head${cut ? ' lifted' : ''}`}>
          <div className="insp-pick-tools">
            {/* Kept while a search is typed, so it can always be cleared. */}
            {searchable && (
              <input
                ref={search}
                type="search"
                className="input sm grow"
                placeholder="Search images"
                aria-label="Search images"
                value={q}
                onChange={(e) => (setQ(e.target.value), setRover(null))}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' || isImeComposing(e)) return;
                  e.preventDefault();
                  grid.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus();
                }}
              />
            )}
            {onImport && (
              <button
                type="button"
                className="btn btn-sm insp-image-import"
                onClick={() => !importing && onImport()}
                aria-disabled={importing || undefined}
              >
                <Plus /> {importing ? 'Adding…' : 'Import…'}
              </button>
            )}
            {onStock && (
              <Tooltip label="Stock photos" state="Search royalty-free photos to use here">
                <button
                  type="button"
                  className="icon-btn insp-image-stock"
                  aria-label="Stock photos"
                  onClick={() => !importing && onStock()}
                  aria-disabled={importing || undefined}
                >
                  <Images />
                </button>
              </Tooltip>
            )}
          </div>
          {offered && (
            // A long name ends in an ellipsis on its one line, and the tooltip says it whole.
            <Tooltip clipped=".insp-image-open-name">
              <button type="button" className="insp-image-open" onClick={() => onPick(offered)}>
                {devUrl ? (
                  <AssetImage
                    key={missingKey(snapshot, offered.id)}
                    asset={offered}
                    devUrl={devUrl}
                    cover={!fitFor(offered).contain}
                    className={fitFor(offered).contain ? 'contain' : undefined}
                    alt=""
                  />
                ) : (
                  <span className="insp-image-open-frame" aria-hidden="true">
                    <ImageOff />
                  </span>
                )}
                <span className="insp-image-open-text">
                  <span className="insp-image-open-name">Use {offeredName}</span>
                  <span className="insp-image-open-from">Selected in Assets</span>
                </span>
              </button>
            </Tooltip>
          )}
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
        </div>
        {shown.length > 0 ? (
          <WindowedGrid
            gridRef={grid}
            api={gridApi}
            className="insp-pick-grid"
            role="listbox"
            aria-label="Your images"
            onScroll={measure}
            onKeyDown={(e) => windowedPickKeys(e, shown.length, 3, gridApi, (to) => setRover(shown[to]?.id ?? null))}
            count={shown.length}
            keep={[shown.findIndex((a) => a.id === tabStop), chosenAt, ...opening]}
            // The rows measured hold while the same images are shown.
            layoutKey={JSON.stringify([needle, series.key, group.key, assetSort])}
            tile={(i) => {
              const a = shown[i];
              const hurt = damageOf(a.id);
              const current = a.id === value;
              // A picture whose file is gone, damaged or changed can't be chosen here; the one already chosen keeps its place
              // and says so.
              const blocked = originalUnusable(hurt) && !current;
              const twin = twins.get(a.id);
              const ownName = names.get(a.id)?.name ?? a.name;
              const shownName = twin ? `${ownName} (${twin})` : ownName;
              // The tile wraps a long name to two lines (the CSS clamps it) and shortens its twin's file: the tooltip has the whole of it.
              const nameCut = ownName.length > 22 || (!!twin && shortName(twin, 30) !== twin);
              const why = hurt
                ? hurt.original
                  ? 'its file is missing, so fix it in Assets first'
                  : hurt.originalProblem
                    ? `its original file is ${hurt.originalProblem}, so fix it in Assets first`
                    : `some of its smaller copies are ${copiesWrong(hurt)}`
                : '';
              return (
                <Tooltip key={a.id} label={nameCut ? shownName : undefined} state={why || undefined} silent={!why && !nameCut}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={current}
                    aria-disabled={blocked || undefined}
                    aria-label={shownName}
                    aria-posinset={i + 1}
                    aria-setsize={shown.length}
                    tabIndex={a.id === tabStop ? 0 : -1}
                    className={`insp-pick-tile${current ? ' current' : ''}${a.id === tried && paneAt ? ' tried' : ''}`}
                    // What the frame would keep of it, read as the tile is reached, since the preview beside says it only to the eye.
                    aria-description={paneAt && !blocked ? fitNote(a, frame, true, focus) : undefined}
                    onFocus={() => (setRover(a.id), setTried(blocked ? null : a.id), setFocused(a.id))}
                    onBlur={() => setFocused((f) => (f === a.id ? null : f))}
                    onPointerEnter={() => setTried(blocked ? null : a.id)}
                    onClick={() => !blocked && onPick(a)}
                  >
                    {hurt?.original || !devUrl ? (
                      <span className="insp-pick-frame" aria-hidden="true">
                        <ImageOff />
                      </span>
                    ) : (
                      <AssetImage
                        key={missingKey(snapshot, a.id)}
                        asset={a}
                        devUrl={devUrl}
                        cover={!fitFor(a).contain}
                        className={fitFor(a).contain ? 'contain' : undefined}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    <span className="insp-pick-name" aria-hidden="true">
                      {shortName(ownName, 44)}
                    </span>
                    {/* Another image has this name: the file it came from, or when it was added, on a line of its own. */}
                    {twin && (
                      // Shortened in the middle, so a file name keeps the ending that tells it from its twin.
                      <span className="insp-pick-id insp-image-twin" aria-hidden="true">
                        {shortName(twin, 30)}
                      </span>
                    )}
                    {hurt && (
                      <span className="insp-pick-gone" aria-hidden="true">
                        <TriangleAlert />{' '}
                        {hurt.original
                          ? 'Missing'
                          : hurt.originalProblem
                            ? `Original ${hurt.originalProblem}`
                            : `Copy ${copiesWrong(hurt)}`}
                      </span>
                    )}
                  </button>
                </Tooltip>
              );
            }}
          />
        ) : images.length ? (
          <div className="insp-pick-nomatch">
            <p className="faint insp-note insp-image-echo">{noMatch}</p>
            {needle && (
              <button type="button" className="btn btn-sm" onClick={clear}>
                Clear search
              </button>
            )}
          </div>
        ) : (
          <p className="insp-note insp-image-none">No images in Assets yet.</p>
        )}
        {/* Mounted with the browser, so each search's result is announced as it changes. */}
        <p className={(needle || within.short) && shown.length ? 'faint insp-note insp-pick-result' : 'sr-only'} role="status">
          {needle || within.short
            ? shown.length
              ? `${within.short ? `${shown.length}${needle ? ' match' : ''} in ${within.long}, out of` : `${shown.length} of`} ${images.length} ${images.length === 1 ? 'image' : 'images'}`
              : noMatch
            : ''}
        </p>
        {/* A field that adds nothing takes no drop either, so its picker says who can add a file instead (#6516). */}
        <p className="insp-image-pop-foot">
          {onImport ? (
            <>
              <Upload aria-hidden="true" /> Or drop an image file here to use it.
            </>
          ) : (
            <>
              <Info aria-hidden="true" /> Only the host can add a new image file.
            </>
          )}
        </p>
      </div>
    </>,
    document.body
  );
}

/** How wide the preview beside the library is, and the least height it takes. */
const FIT_PANE_WIDTH = 312;
const FIT_PANE_HEIGHT = 470;
