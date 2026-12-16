import {
  Fragment,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject
} from 'react';
import { flushSync } from 'react-dom';

/*
 * A long list of rows, in one or more groups, that puts in the page only the rows in or near its scroller's view (and
 * the rows it is told to keep): a tree of 1,000 open layers is a few dozen rows in the page (#3889). The rows left out
 * are spacers of the height they had when last drawn (each kind of row's first measured height before then), so the
 * scroller's height and scroll position are the whole list's, and the browser's focus, scrollIntoView and scroll
 * anchoring work on it as on the whole list. Its scroller is the element it is put in, or the one it is given. Groups are flex columns whose
 * CSS (padding, gap) is the caller's; their children are the rows and the spacers alone.
 *
 * As a `table`, the list is the table itself, each group a `tbody` of the caller's `tr`s, and a spacer a row of its own
 * (#4304). Its columns are the header's to size, so the table is given a fixed layout and its header as a block.
 */

/** What the list needs to know of a row: who it is, and what kind (rows of one kind are about one height). */
export interface RowShape {
  key: string;
  kind: string;
  /** Rows of one size share a height until drawn, and a row's measured height holds only while its size is the same
   *  (default: its kind). */
  size?: string;
  /** The keys of the rows it sits inside, outermost first: drawn whenever it is, so a row is never in the page without
   *  the rows it belongs to (assistive tech reads a row's parent from the rows before it). */
  anc?: readonly string[];
}

/** A group of rows (`props` for its element: its role, label, class), or anything else drawn between groups. */
export type RowBlock<T extends RowShape> =
  { key: string; node: ReactNode } | { key: string; rows: readonly T[]; props: HTMLAttributes<HTMLDivElement> };

export interface WindowedRowsApi {
  /**
   * Put the row with `key` in the page now, at its place in the list, and return its element (null when there is no
   * such row), so it can be focused or scrolled to. Not for use while React renders or runs effects: it commits
   * synchronously.
   */
  reveal(key: string): HTMLElement | null;
}

type Props<T extends RowShape> = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  blocks: ReadonlyArray<RowBlock<T>>;
  /** A row's element, with `data-row` set to its key. */
  row: (row: T) => ReactNode;
  /** Rows that stay in the page wherever the view is: the one with the focus, the selection's, the one dragged. */
  keep?: ReadonlyArray<string | null | undefined>;
  api?: Ref<WindowedRowsApi | null>;
  /** The element that scrolls the list, when it is not the one the list is put in (other content scrolls with it). */
  scroller?: RefObject<HTMLElement | null>;
  /** The list is a table: its groups are `tbody`s and its rows `tr`s. */
  table?: boolean;
};

/** Rows drawn per group before the list has been laid out once, so its first frame is never empty. */
const FIRST_ROWS = 40;
/** A row's height before any of its kind has been measured. */
const ROW_GUESS = 30;
/** How far past each edge of the view rows are still drawn, so a step of the arrow keys lands on one already there. */
const OVERSCAN = 240;
/** Marks the spacers standing in for rows not drawn. */
const GAP_ATTR = 'data-rows-gap';
/** Layout passes in one frame before the list stops chasing its rows' heights (rows whose height depends on which
 *  others are drawn would otherwise never settle). */
const MAX_PASSES = 12;

type Ranges = Array<[number, number]>;
const isGroup = <T extends RowShape>(b: RowBlock<T>): b is Extract<RowBlock<T>, { rows: readonly T[] }> => 'rows' in b;
const sameRanges = (a: Ranges, b: Ranges | undefined) =>
  !!b && a.length === b.length && a.every((r, i) => r[0] === b[i][0] && r[1] === b[i][1]);

/** `ranges` with the rows at `kept` added, sorted and merged. */
function withKept(ranges: ReadonlyArray<[number, number]>, kept: readonly number[]): Ranges {
  const all = ranges.map((r): [number, number] => [r[0], r[1]]);
  for (const i of kept) all.push([i, i + 1]);
  all.sort((x, y) => x[0] - y[0]);
  const merged: Ranges = [];
  for (const r of all) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push(r);
  }
  return merged;
}

export function WindowedRows<T extends RowShape>({ blocks, row, keep = [], api, scroller, table = false, ...rest }: Props<T>) {
  const own = useRef<HTMLDivElement>(null);
  /** The scroller, laid out or not. */
  const boxOf = () => (scroller ? scroller.current : own.current?.parentElement) ?? null;
  const groups = useRef(new Map<string, HTMLDivElement>());
  const setGroup = useRef(new Map<string, (el: HTMLDivElement | null) => void>());
  // Heights (each with the row's margins) by row, with the size they were measured at, and the first measured of each
  // size for the rows not yet drawn.
  const heights = useRef(new Map<string, { h: number; size: string }>());
  const guesses = useRef(new Map<string, number>());
  // Each group's gap between rows, as last laid out, and whether one has changed since the spacers were drawn.
  const gaps = useRef(new Map<string, number>());
  const gapMoved = useRef(false);
  // The first row in the view, its distance from the view's top and the scroll offset, as last seen: kept there when
  // rows above it are added, removed or measured, as the browser's own scroll anchoring would were every row in the page.
  // With it, the rows the view showed then.
  const anchor = useRef<{ key: string; top: number; scroll: number; shown: string[] } | null>(null);
  // Layout passes this frame, and whether one was cut short with work left for the next frame.
  const passes = useRef(0);
  const pending = useRef(false);
  // The rows drawn per group (null before the first layout), and a count that moves on when a height changes.
  const [win, setWin] = useState<{ ranges: Map<string, Ranges> | null; v: number }>({ ranges: null, v: 0 });
  // The row last revealed, kept in the page until the caller keeps it (focused, selected) or another is revealed.
  const revealed = useRef<string | null>(null);
  const frame = useRef(0);
  // Scroll and resize move the window over the same rows. Only a new list changes the
  // position of a key in it or the row a key names.
  const { at, byKey } = useMemo(() => {
    const at = new Map<string, { group: string; index: number }>();
    const byKey = new Map<string, T>();
    for (const b of blocks)
      if (isGroup(b))
        b.rows.forEach((r, i) => {
          at.set(r.key, { group: b.key, index: i });
          byKey.set(r.key, r);
        });
    return { at, byKey };
  }, [blocks]);
  const now = useRef({ blocks, keep, win, at, byKey });

  const sizeOf = (r: T) => r.size ?? r.kind;
  const heightOf = (r: T) => {
    const m = heights.current.get(r.key);
    return m && m.size === sizeOf(r) ? m.h : (guesses.current.get(sizeOf(r)) ?? ROW_GUESS);
  };
  // Looking up the visible range and drawing its spacers both need the whole group's offsets.
  // Keep them for scrolls over the same rows while the gap and measured sizes hold.
  const offsets = useRef(new WeakMap<readonly T[], { gap: number; tops: Float64Array }>());
  /** Each row's top from the group's first, with the gap after it: `tops[i]`, and `tops[rows]` past the last row's gap. */
  const topsOf = (rows: readonly T[], gap: number) => {
    const cached = offsets.current.get(rows);
    if (cached?.gap === gap) return cached.tops;
    const tops = new Float64Array(rows.length + 1);
    for (let i = 0; i < rows.length; i++) tops[i + 1] = tops[i] + heightOf(rows[i]) + gap;
    offsets.current.set(rows, { gap, tops });
    return tops;
  };
  const keptIn = (group: string, keys: ReadonlyArray<string | null | undefined>, where: Map<string, { group: string; index: number }>) => {
    const out: number[] = [];
    for (const k of [...keys, revealed.current, anchor.current?.key]) {
      const p = k ? where.get(k) : undefined;
      if (p && p.group === group) out.push(p.index);
    }
    return out;
  };

  /** The rows in and around the view, per group; null while there is no view (the list hidden, not laid out). */
  const windowNow = (): Map<string, Ranges> | null => {
    const box = boxOf();
    if (!box || !box.isConnected || !box.clientHeight) return null;
    const { blocks, keep, at } = now.current;
    // Where the scroller's content starts, on screen: a group's top in that content is its distance from there.
    const boxTop = box.getBoundingClientRect().top + box.clientTop - box.scrollTop;
    const from = box.scrollTop - OVERSCAN;
    const to = box.scrollTop + box.clientHeight + OVERSCAN;
    const out = new Map<string, Ranges>();
    for (const b of blocks) {
      if (!isGroup(b)) continue;
      const el = groups.current.get(b.key);
      if (!el) continue;
      const cs = getComputedStyle(el);
      const gap = parseFloat(cs.rowGap) || 0;
      const was = gaps.current.get(b.key);
      if (was !== undefined && Math.abs(was - gap) > 0.01) gapMoved.current = true;
      gaps.current.set(b.key, gap);
      const top = el.getBoundingClientRect().top - boxTop + el.clientTop + (parseFloat(cs.paddingTop) || 0);
      const tops = topsOf(b.rows, gap);
      let a = 0;
      while (a < b.rows.length && top + tops[a + 1] - gap < from) a++;
      let z = a;
      while (z < b.rows.length && top + tops[z] < to) z++;
      out.set(b.key, withKept(z > a ? [[a, z]] : [], keptIn(b.key, keep, at)));
    }
    return out;
  };
  const differs = (next: Map<string, Ranges>, ranges: Map<string, Ranges> | null) =>
    !ranges || next.size !== ranges.size || [...next].some(([k, r]) => !sameRanges(r, ranges.get(k)));
  /** The scroller, while it is laid out (not while the list is hidden). */
  const shownBox = () => {
    const box = boxOf();
    return box && box.isConnected && box.clientHeight ? box : null;
  };

  /** Measure the rows drawn; whether a height the spacers were drawn with has changed. */
  const measure = () => {
    if (!shownBox()) return false;
    let changed = false;
    let resized = false;
    const { byKey } = now.current;
    for (const el of groups.current.values()) {
      for (const child of el.children) {
        const key = (child as HTMLElement).dataset.row;
        const r = key ? byKey.get(key) : undefined;
        if (!key || !r) continue;
        const rect = child.getBoundingClientRect();
        // A row with no box is not laid out (hidden): its margins alone are not its height.
        if (!rect.height) continue;
        const cs = getComputedStyle(child);
        // Its layout height and margins, to the fraction of a pixel.
        const h = rect.height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
        const size = sizeOf(r);
        const used = heightOf(r);
        // Even a subpixel resize below the threshold for another layout invalidates the exact
        // offsets. Measuring a row at its guessed height for the first time does not.
        const last = heights.current.get(key);
        if (last?.h !== h || last.size !== size) {
          if (last || used !== h) resized = true;
          heights.current.set(key, { h, size });
        }
        if (!guesses.current.has(size)) {
          guesses.current.set(size, h);
          // Every row of its size not yet drawn moves with it, however slightly.
          if (h !== ROW_GUESS) resized = changed = true;
        }
        if (Math.abs(used - h) >= 0.5) changed = true;
      }
    }
    // Rows long gone are forgotten.
    if (heights.current.size > 2 * byKey.size + 200)
      for (const k of [...heights.current.keys()])
        if (!byKey.has(k)) {
          heights.current.delete(k);
          resized = true;
        }
    if (resized) offsets.current = new WeakMap();
    return changed;
  };

  /** The rows in the view, in the page's order (a group added above another comes first there): a row past a spacer the
   *  view is wholly inside is not what the view shows. */
  const rowsInView = (box: HTMLElement) => {
    const top = box.getBoundingClientRect().top + box.clientTop;
    const bottom = top + box.clientHeight;
    // A table's head stays at the view's top over the rows scrolled under it: those are not in view.
    const covered = table ? ((own.current as HTMLElement | null)?.querySelector('thead')?.offsetHeight ?? 0) : 0;
    const out: Array<{ key: string; top: number }> = [];
    for (const child of own.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []) {
      const r = child.getBoundingClientRect();
      if (r.top >= bottom) break;
      if (r.bottom > top + covered && r.height) out.push({ key: child.dataset.row!, top: r.top - top });
    }
    return out;
  };
  /** Note the first row in the view, how far below the view's top it starts, and the rows in the view. */
  const noteAnchor = () => {
    const box = shownBox();
    if (!box) return;
    // At the very top the list stays at the top, whatever is added above the first row.
    if (box.scrollTop <= 0) return void (anchor.current = null);
    // So does a table whose head is still in the view: what is above it (its search, its filters) stays where it is.
    if (table && own.current && own.current.getBoundingClientRect().top >= box.getBoundingClientRect().top + box.clientTop)
      return void (anchor.current = null);
    const rows = rowsInView(box);
    anchor.current = rows.length ? { ...rows[0], scroll: box.scrollTop, shown: rows.map((r) => r.key) } : null;
  };
  /** Scroll so the noted row is where it was, when rows above it have changed. A scroll since it was noted (focus, a
   *  row scrolled into view) is where the view was meant to go: left as it is. */
  const holdAnchor = () => {
    const box = shownBox();
    const a = anchor.current;
    if (!box || !a) return;
    // Rows taken away above it can leave the view past the list's new end, where the browser pulls it back: that is
    // not a scroll, and the row is still held.
    const clamped = box.scrollTop < a.scroll && box.scrollTop >= box.scrollHeight - box.clientHeight - 1;
    if (Math.abs(box.scrollTop - a.scroll) >= 1 && !clamped) return;
    const el = own.current?.querySelector(`[data-row="${CSS.escape(a.key)}"]`);
    if (!el) return;
    const delta = el.getBoundingClientRect().top - (box.getBoundingClientRect().top + box.clientTop) - a.top;
    if (Math.abs(delta) >= 1) box.scrollTop += delta;
  };

  /** Whether a row the view shows, before this render or now, went past the noted row: from one side of it in `was`
   *  (the rows' places before this render) to the other. That is a move made where it shows (Move up or down, a drop),
   *  shown as it is: holding the noted row would scroll the moved row, or the rows it passed, out of the view instead. A
   *  row moved from out of sight to out of sight (a live edit far away) is not, and the view is held. */
  const movedPast = (was: Map<string, { group: string; index: number }>) => {
    const a = anchor.current;
    const box = shownBox();
    const { at } = now.current;
    const from = a ? was.get(a.key) : undefined;
    const to = a ? at.get(a.key) : undefined;
    const el = to ? groups.current.get(to.group) : undefined;
    if (!a || !box || !from || !to || !el || from.group !== to.group) return false;
    const crossed = (key: string) => {
      const p = was.get(key);
      const q = at.get(key);
      return key !== a.key && !!p && !!q && p.group === from.group && q.group === to.group && p.index < from.index !== q.index < to.index;
    };
    if (a.shown.some(crossed)) return true;
    const top = box.getBoundingClientRect().top + box.clientTop;
    const bottom = top + box.clientHeight;
    for (const child of el.children) {
      const key = (child as HTMLElement).dataset.row;
      if (!key || !crossed(key)) continue;
      const r = child.getBoundingClientRect();
      if (r.height && r.bottom > top && r.top < bottom) return true;
    }
    return false;
  };

  /** Move the window to the view; `remeasure` when the rows drawn may have changed size (a resize). */
  const move = (remeasure: boolean) => {
    const changed = remeasure && measure();
    const next = windowNow();
    const moved = changed || gapMoved.current;
    gapMoved.current = false;
    if (next && (moved || differs(next, now.current.win.ranges))) setWin((w) => ({ ranges: next, v: w.v + (moved ? 1 : 0) }));
  };

  // After every render: what was drawn is what the handlers read, its rows are measured, the first row in view is held
  // where it was (unless rows moved past it in the view), and the window moves to the view, before the frame is painted.
  useLayoutEffect(() => {
    const was = now.current;
    now.current = { blocks, keep, win, at, byKey };
    if (revealed.current && keep.includes(revealed.current)) revealed.current = null;
    const changed = measure();
    if (was.blocks === blocks || !movedPast(was.at)) holdAnchor();
    const next = windowNow();
    const moved = changed || gapMoved.current;
    gapMoved.current = false;
    noteAnchor();
    if (!moved && !(next && differs(next, win.ranges))) return;
    // Rows whose height depends on which others are drawn never settle: stop chasing them for the rest of the frame,
    // and take up what is left in the next.
    if (passes.current++ === 0)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        passes.current = 0;
        if (!pending.current) return;
        pending.current = false;
        const ranges = windowNow();
        setWin((w) => ({ ranges: ranges ?? w.ranges, v: w.v + 1 }));
      });
    if (passes.current > MAX_PASSES) return void (pending.current = true);
    setWin((w) => ({ ranges: next ?? w.ranges, v: w.v + (moved ? 1 : 0) }));
  });

  // Scrolling and resizing (the view, or what the list holds) move the window: again for a scroller given once it is
  // in the page (it is not yet in the list's first render).
  const given = scroller ? scroller.current : null;
  useEffect(() => {
    const box = boxOf();
    const list = own.current;
    if (!box || !list) return;
    // The list holds its first row in view itself (above): the browser's anchoring would move it twice.
    const anchoring = box.style.overflowAnchor;
    box.style.overflowAnchor = 'none';
    // A scroll draws other rows (measured as they are drawn); a resize may change the size of the rows drawn.
    const onScroll = () => {
      noteAnchor();
      move(false);
    };
    // A resize can take rows out of the view, or bring others in, with no scroll: the rows noted as shown follow it.
    const onResize = () => {
      const box = shownBox();
      if (box && anchor.current) anchor.current.shown = rowsInView(box).map((r) => r.key);
      move(true);
    };
    onResize();
    box.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    ro?.observe(box);
    ro?.observe(list);
    return () => {
      box.removeEventListener('scroll', onScroll);
      box.style.overflowAnchor = anchoring;
      ro?.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      passes.current = 0;
      pending.current = false;
    };
  }, [given]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(api, () => ({
    reveal(key) {
      if (!now.current.at.has(key)) return null;
      revealed.current = key;
      // Already drawn: kept from now on, with no render now.
      const drawn = own.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
      if (drawn) return drawn;
      const next = windowNow();
      flushSync(() => setWin((w) => ({ ranges: next ?? w.ranges, v: w.v + 1 })));
      return own.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`) ?? null;
    }
  }));

  const drawGroup = (b: Extract<RowBlock<T>, { rows: readonly T[] }>) => {
    const out: ReactNode[] = [];
    const n = b.rows.length;
    const gap = gaps.current.get(b.key) ?? 0;
    const base = withKept(
      win.ranges ? (win.ranges.get(b.key) ?? []) : n ? [[0, Math.min(n, FIRST_ROWS)]] : [],
      keptIn(b.key, keep, at)
    ).filter((r) => r[0] < n);
    // Each run's first row brings the rows it sits inside (every other row of the run sits inside those or the run's).
    const above: number[] = [];
    for (const [a] of base)
      for (const k of b.rows[a].anc ?? []) {
        const p = at.get(k);
        if (p && p.group === b.key && p.index < a) above.push(p.index);
      }
    const ranges = above.length ? withKept(base, above) : base;
    const tops = topsOf(b.rows, gap);
    let end = 0;
    const spacer = (to: number) => {
      const h = tops[to] - tops[end] - gap;
      if (h <= 0) return;
      const gapProps = { [GAP_ATTR]: '', 'aria-hidden': true };
      out.push(
        table ? (
          // One cell, never a span over the columns: one the stylesheet hides would be made again for the spacer.
          <tr key={`gap-${end}-${to}`} {...gapProps}>
            <td style={{ height: h, padding: 0, border: 0 }} />
          </tr>
        ) : (
          <div key={`gap-${end}-${to}`} {...gapProps} style={{ height: h, flex: 'none' }} />
        )
      );
    };
    for (const [a, z] of ranges) {
      if (a > end) spacer(a);
      const to = Math.min(z, n);
      for (let i = a; i < to; i++) out.push(<Fragment key={b.rows[i].key}>{row(b.rows[i])}</Fragment>);
      end = to;
    }
    if (end < n) spacer(n);
    return out;
  };
  const groupRef = (key: string) => {
    let set = setGroup.current.get(key);
    if (!set) {
      set = (el) => (el ? groups.current.set(key, el) : groups.current.delete(key));
      setGroup.current.set(key, set);
    }
    return set;
  };
  const Root = (table ? 'table' : 'div') as 'div';
  const Group = (table ? 'tbody' : 'div') as 'div';
  return (
    <Root ref={own} {...rest}>
      {blocks.map((b) =>
        isGroup(b) ? (
          <Group key={b.key} ref={groupRef(b.key)} {...b.props}>
            {drawGroup(b)}
          </Group>
        ) : (
          <Fragment key={b.key}>{b.node}</Fragment>
        )
      )}
    </Root>
  );
}
