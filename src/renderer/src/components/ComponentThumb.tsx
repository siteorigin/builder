import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import type { ComponentThumb as Thumb } from '@shared/component-thumbs';
import { packsGeneration } from '@catalogue/index';
import { api, useStore } from '../store';

/**
 * Thumbnails of the project's own components in Insert, photographed by main from each one's isolated preview and
 * kept in the project's editor cache. Each is asked for while its tile is in view in the open panel, and again after
 * a change to the project (the component, what it places, the site's brand) once it is in view: main answers at once
 * when nothing that shows changed. A tile out of view asks for nothing. A tile keeps its last picture while a new one
 * is drawn, and shows a sketch until there is one, or when the component cannot be pictured (code that throws).
 */
const shown = new Map<string, { key: string; url: string }>();
const failed = new Set<string>();
/**
 * The revision each tile's picture was last given for, with the themes loaded then (#3781): main worked it out from
 * the project at that revision, so a tile shown again before the next change has nothing to ask. A failure is not kept here: main tries one that may not
 * have been the component's doing again on another preview server, so a tile that failed asks whenever it is shown.
 */
const checked = new Map<string, string>();
/** The opening the pictures above are of: another one starts afresh. */
let shownOpening: string | null = null;

/** How long a change rests before its thumbnails are asked for, so typing or dragging a colour asks once. */
const SETTLE_MS = 500;
/** When a thumbnail that could not be drawn just now is asked for again, while nothing changes. */
const RETRY_MS = [3000, 10000];

/** Forget the pictures of the project that closed: none is kept at Welcome. */
export function forgetComponentThumbs() {
  shownOpening = null;
  shown.clear();
  failed.clear();
  checked.clear();
}

/** The variant selection a tile shows, as one name: none (the default look) is the component's own. */
const selectionOf = (variants: Record<string, string> | undefined) => {
  const set = Object.entries(variants ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return set.length ? JSON.stringify(set) : '';
};

function thumbState(opening: string | undefined, definitionId: string, selection: string) {
  if (opening && opening !== shownOpening) {
    shownOpening = opening;
    shown.clear();
    failed.clear();
    checked.clear();
  }
  const id = `${opening ?? ''}\n${definitionId}\n${selection}`;
  return { id, picture: shown.get(id) ?? null, failed: failed.has(id) };
}

/** One observer for every tile: whether some of it is on screen (not scrolled away, not in a hidden panel). */
let observer: IntersectionObserver | null = null;
const watched = new Map<Element, (seen: boolean) => void>();

function watch(el: Element, seen: (on: boolean) => void): () => void {
  // Without an observer (an old engine), every tile counts as in view, as before there was one.
  if (typeof IntersectionObserver === 'undefined') {
    seen(true);
    return () => undefined;
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const e of entries) watched.get(e.target)?.(e.isIntersecting);
  });
  watched.set(el, seen);
  observer.observe(el);
  return () => {
    watched.delete(el);
    observer?.unobserve(el);
  };
}

/** Whether some of the element is in view: inside the scrolled part of its panel and the window, and not hidden. */
function useInView(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return watch(el, setSeen);
  }, [ref]);
  return seen;
}

/**
 * A project component's thumbnail (a data URL), showing `variants` (each look has its own), whether it cannot be
 * pictured, asked for while `active` (the panel is open and the tile in view) and not yet given for the project's
 * revision.
 */
function useComponentThumb(
  definitionId: string,
  active: boolean,
  variants?: Record<string, string>
): { url: string | null; failed: boolean } {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const revision = useStore((s) => s.snapshot?.revision);
  const ready = useStore((s) => s.runtime.state === 'ready');
  // The themes reloaded (#3781) can change how a component looks at the same revision: it is asked for again.
  const loadedPacks = useStore((s) => s.packs);
  const [, redraw] = useState(0);
  const selection = selectionOf(variants);
  const { id, picture, failed: broken } = thumbState(opening, definitionId, selection);
  useEffect(() => {
    if (!active || !ready || !opening || revision === undefined) return;
    const asOf = `${revision} ${packsGeneration()}`;
    // Given for the project as it is now already: scrolled back into view, or the panel shown again, it asks nothing.
    if (checked.get(id) === asOf && picture) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const ask = () => {
      const have = shown.get(id);
      api.project.componentThumb(definitionId, opening, have?.key, selection ? variants : undefined).then(
        (r: Thumb) => {
          if (!live || shownOpening !== opening) return;
          if (r.state === 'ready') {
            const url = r.url ?? (have?.key === r.key ? have.url : undefined);
            if (!url) return;
            shown.set(id, { key: r.key, url });
            failed.delete(id);
            checked.set(id, asOf);
          } else if (r.state === 'failed') {
            // The sketch, rather than a picture of an earlier version that no longer shows what it does.
            shown.delete(id);
            failed.add(id);
            checked.delete(id);
          } else {
            // Not now (the picture failed by chance, or the preview was busy): asked again a little later, a few times.
            if (retries < RETRY_MS.length) timer = setTimeout(ask, RETRY_MS[retries++]);
            return;
          }
          redraw((n) => n + 1);
        },
        () => undefined
      );
    };
    // A tile with no picture yet asks at once.
    timer = setTimeout(ask, picture ? SETTLE_MS : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `variants` is named by `selection`, which `id` carries.
  }, [active, ready, opening, revision, definitionId, id, loadedPacks]);
  return { url: picture?.url ?? null, failed: broken };
}

/** Where a picture has content, in pixels of the picture, by URL: a component is drawn on a page much larger than itself. */
type Box = { w: number; h: number; x0: number; y0: number; x1: number; y1: number };
const boxes = new Map<string, Box | null>();
/** The most measured pictures kept: far more than Insert shows at once. */
const BOXES_KEPT = 200;

/** The bounds of what differs clearly from the page behind it (the colour at the picture's bottom-left corner). */
function contentBox(img: HTMLImageElement): Box | null {
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g || !w || !h) return null;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, w, h).data;
    const b = (h - 1) * w * 4;
    let x0 = w,
      y0 = h,
      x1 = -1,
      y1 = -1;
    for (let y = 0; y < h; y += 2)
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4;
        // A clear difference from the background, not compression noise.
        if (Math.abs(px[i] - px[b]) + Math.abs(px[i + 1] - px[b + 1]) + Math.abs(px[i + 2] - px[b + 2]) <= 36) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    return x1 < 0 ? null : { w, h, x0, y0, x1: x1 + 2, y1: y1 + 2 };
  } catch {
    return null;
  }
}

/**
 * The part of a picture its tile shows: the component's content with a margin around it, widened or deepened to the
 * tile's shape (kept to the top when it is deepened), so a small component fills its tile instead of sitting as a
 * speck in the corner of a page. A picture whose content already fills it is shown whole.
 */
function frameOf(box: Box | null | undefined, aspect: number): CSSProperties | undefined {
  if (!box || !aspect) return undefined;
  const { w, h } = box;
  const pad = Math.max(12, Math.round((box.x1 - box.x0) * 0.06));
  let x0 = Math.max(0, box.x0 - pad),
    x1 = Math.min(w, box.x1 + pad),
    y0 = Math.max(0, box.y0 - pad),
    y1 = Math.min(h, box.y1 + pad);
  // Never closer than a quarter of the page's width: a tiny mark would otherwise fill the tile as a blur.
  if (x1 - x0 < w / 4) {
    const c = (x0 + x1) / 2;
    x0 = Math.max(0, Math.min(w - w / 4, c - w / 8));
    x1 = x0 + w / 4;
  }
  // A wide, short component (a strip of logos, a row of columns) shows its start, large enough to read, rather than
  // the whole strip as a line of marks across the top of its tile: its content fills at least two fifths of the height.
  const widest = (y1 - y0) * 2.5 * aspect;
  if (x1 - x0 > widest) x1 = x0 + Math.max(widest, w / 4);
  if ((x1 - x0) / (y1 - y0) < aspect) {
    const want = Math.min(w, (y1 - y0) * aspect);
    const c = (x0 + x1) / 2;
    x0 = Math.max(0, Math.min(w - want, c - want / 2));
    x1 = x0 + want;
  } else {
    y1 = Math.min(h, y0 + (x1 - x0) / aspect);
    if (y1 - y0 < (x1 - x0) / aspect) y0 = Math.max(0, y1 - (x1 - x0) / aspect);
  }
  if (x1 - x0 > w * 0.9 && y1 - y0 > h * 0.9) return undefined;
  const pc = (n: number, of: number) => `${((n / of) * 100).toFixed(2)}%`;
  return { objectViewBox: `inset(${pc(y0, h)} ${pc(w - x1, w)} ${pc(h - y1, h)} ${pc(x0, w)})` } as CSSProperties;
}

/**
 * A project component's thumbnail in Insert, showing the variant options `variants` chooses (by axis ID; none: its
 * default look). Its design sketch stands in while it draws.
 */
export function ComponentThumb({
  definitionId,
  variants,
  active,
  fallback,
  className
}: {
  definitionId: string;
  variants?: Record<string, string>;
  active: boolean;
  fallback: ReactNode;
  className?: string;
}) {
  const tile = useRef<HTMLSpanElement>(null);
  const seen = useInView(tile);
  const { url, failed } = useComponentThumb(definitionId, active && seen, variants);
  const [broken, setBroken] = useState<string | null>(null);
  const [aspect, setAspect] = useState(0);
  const [, redraw] = useState(0);
  const shot = url && url !== broken ? url : null;
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.clientWidth && img.clientHeight) setAspect(img.clientWidth / img.clientHeight);
    if (!shot || boxes.has(shot)) return;
    if (boxes.size >= BOXES_KEPT) boxes.delete(boxes.keys().next().value!);
    boxes.set(shot, contentBox(img));
    redraw((n) => n + 1);
  };
  return (
    <span
      ref={tile}
      className={`insert-lib-thumb component-thumb${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      data-definition-id={definitionId}
      data-variants={selectionOf(variants) || undefined}
      data-thumb={shot ? 'ready' : failed ? 'failed' : 'pending'}
    >
      {shot ? (
        <img
          className="insert-shot"
          src={shot}
          alt=""
          draggable={false}
          style={frameOf(boxes.get(shot), aspect)}
          onLoad={onLoad}
          onError={() => setBroken(shot)}
        />
      ) : (
        fallback
      )}
    </span>
  );
}

/**
 * Pictures of the personal library's components (#2205), each kept beside its card by main when it was saved, by
 * `id.thumb`: a new save has a new token, so a picture is never asked for twice and never shown for another copy.
 */
const savedShown = new Map<string, string>();
/** The most saved pictures kept here: far more than a library lists. */
const SAVED_KEPT = 200;

/** A saved component's picture in Insert, asked for once its tile is in view. The library's mark stands in until then, or without one. */
export function SavedComponentThumb({
  id,
  thumb,
  active,
  fallback
}: {
  id: string;
  thumb: string | undefined;
  active: boolean;
  fallback: ReactNode;
}) {
  const tile = useRef<HTMLSpanElement>(null);
  const seen = useInView(tile);
  const key = thumb ? `${id}.${thumb}` : null;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!active || !seen || !key || !thumb || savedShown.has(key)) return;
    let live = true;
    api.project.savedComponentThumb(id, thumb).then(
      (url) => {
        // Only a picture is remembered: a miss (a read that failed by chance) is asked again when the tile next shows.
        if (!url) return;
        if (savedShown.size >= SAVED_KEPT) savedShown.delete(savedShown.keys().next().value!);
        savedShown.set(key, url);
        if (live) redraw((n) => n + 1);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [active, seen, key, id, thumb]);
  const [broken, setBroken] = useState<string | null>(null);
  const url = key ? (savedShown.get(key) ?? null) : null;
  const shot = url && url !== broken ? url : null;
  return (
    <span
      ref={tile}
      className="insert-lib-thumb component-thumb saved-thumb"
      aria-hidden="true"
      data-saved-id={id}
      data-thumb={shot ? 'ready' : thumb ? 'pending' : 'none'}
    >
      {shot ? <img className="insert-shot" src={shot} alt="" draggable={false} onError={() => setBroken(shot)} /> : fallback}
    </span>
  );
}
