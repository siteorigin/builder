import { createRef, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { Design } from '../lib/design-gallery';
import { gridMeasures, WindowedGrid, type WindowedGridApi } from './WindowedGrid';

/** The view keeps the measured row heights while a preview replaces the grid. */
export function useDesignGrid() {
  return useState(() => ({
    reveal: createRef<(key: string, scroll: number | null) => void>(),
    afterSearch: createRef<() => void>(),
    measures: gridMeasures()
  }))[0];
}

type Grid = ReturnType<typeof useDesignGrid>;

/** A gallery's first frame already draws a couple of dozen cards. Small catalogues and short results can stay whole. */
const WHOLE_LIST = 48;

export function DesignGrid({
  grid,
  searching,
  designs,
  scroller,
  layoutKey,
  layout,
  id,
  children
}: {
  grid: Grid;
  searching: boolean;
  designs: readonly Design[];
  scroller: RefObject<HTMLElement | null>;
  layoutKey: string;
  layout: string;
  id: string;
  children: (design: Design, index: number) => ReactNode;
}) {
  const [focus, setFocus] = useState<string | null>(null);
  const list = { className: 'design-grid', inert: searching, id, 'aria-label': 'Designs', 'data-layout': layout };
  const count = designs.length;
  const api = useRef<WindowedGridApi>(null);
  // A check can reorder the gallery between Back and the next frame. Resolve the key against the rows on screen now.
  useLayoutEffect(() => {
    if (!api.current) return;
    grid.reveal.current = (key, scroll) => {
      const i = designs.findIndex((d) => d.key === key);
      api.current?.reveal(i, { scrollTop: scroll ?? undefined });
    };
    return () => {
      grid.reveal.current = null;
    };
  }, [grid, designs]);
  const tile = (i: number) => (
    <li key={designs[i].key} aria-posinset={i + 1} aria-setsize={count}>
      {children(designs[i], i)}
    </li>
  );
  if (count <= WHOLE_LIST) return <ul {...list}>{designs.map((_, i) => tile(i))}</ul>;

  // Keep the destination in the page before focus leaves the current card. A pending scroll can otherwise
  // remove even a neighbour that's still mounted on keydown. At either end Tab leaves the list as usual.
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const item = (e.target as HTMLElement).closest('li');
    if (!item) return;
    const at = Number(item.getAttribute('aria-posinset')) - 1;
    let to: number;
    if (e.key === 'Tab') {
      // Between a card and the button beside it (Save design) the browser moves on its own: both are in the page.
      const stops = [...item.querySelectorAll('button')];
      if (stops[stops.indexOf(e.target as HTMLButtonElement) + (e.shiftKey ? -1 : 1)]) return;
      to = at + (e.shiftKey ? -1 : 1);
      if (to < 0 || to >= count) return;
    } else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = count - 1;
    else return;
    e.preventDefault();
    api.current?.reveal(to);
    const stops = e.currentTarget.querySelectorAll<HTMLElement>(`[aria-posinset="${to + 1}"] button`);
    // Back with Shift+Tab, the tile before is entered at its last button; any other way, at its card.
    stops[e.key === 'Tab' && e.shiftKey ? stops.length - 1 : 0]?.focus();
  };
  return (
    <WindowedGrid
      as="ul"
      {...list}
      api={api}
      measures={grid.measures}
      count={count}
      tile={tile}
      scroller={scroller}
      layoutKey={layoutKey}
      // Preserve both entry points from outside the list, as well as a card scrolled away under keyboard focus.
      keep={[0, count - 1, focus ? designs.findIndex((d) => d.key === focus) : null]}
      onFocus={(e) => setFocus(e.target.closest('li')?.querySelector<HTMLElement>('.design-card')?.dataset.design ?? null)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(null);
      }}
      onKeyDown={keys}
    />
  );
}
