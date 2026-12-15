import { useEffect, useRef, useState } from 'react';
import { getState, setState, useStore } from '../../store';
import { useTransitionAnnouncement } from '../../lib/announce';
import type { SiteGrid } from '../../lib/column-grid';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';

/** The column grid's settings, and the site's sizes it is laid out by. */
export function useColumnGrid(canvas: { site: CanvasSite; frame: FrameSession }) {
  const { mode, frameReady, url, studioView } = canvas.site;
  const { post, formsView, session } = canvas.frame;

  // The column grid (#4514): drawn over the page in Edit from the site's container sizes, as the page works them out at
  // its width. The page watches them while the grid is wanted and says them again whenever they change. Each watch is
  // numbered, the page answering with the number it was last given, so sizes from an earlier watch (a page since left,
  // a frame since restarted) are never drawn. A watch is started again for each page the frame loads or arrives at.
  const gridShown = useStore((s) => s.columnGridShown);
  const gridSettings = useStore((s) => s.columnGrid);
  const gridWanted = gridShown && mode === 'edit' && frameReady && !!url && !studioView;
  // The page measures the site's sizes while the grid is drawn, and while its settings are open, so the fields that follow
  // the site can show its values before the grid is shown.
  const gridOpen = useStore((s) => s.columnGridOpen);
  const gridMeasured = (gridShown || gridOpen) && mode === 'edit' && frameReady && !!url && !studioView;
  const gridWatch = useRef(0);
  const gridAsked = useRef(false);
  const [gridSizes, setGridSizes] = useState<(SiteGrid & { width: number }) | null>(null);
  useEffect(() => {
    setGridSizes(null);
    if (!gridMeasured) {
      if (gridAsked.current) post('columnGrid', { on: false });
      gridAsked.current = false;
      return;
    }
    gridAsked.current = true;
    post('columnGrid', { on: true, watch: ++gridWatch.current });
  }, [gridMeasured, formsView, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // The site's sizes the grid follows, for its settings popover to show in the fields that follow them.
  useEffect(() => {
    setState({ columnGridSite: gridSizes });
  }, [gridSizes]);
  // Said when it is turned on or off in Edit, where it shows (its key and Zoom's menu work there only).
  const gridSaid = useTransitionAnnouncement(gridShown, (_, now) =>
    getState().mode !== 'edit' ? null : now ? 'Column grid shown.' : 'Column grid hidden.'
  );

  /** The page's sizes for the column grid (#4514): kept only for the watch asked for last, and only as sizes. */
  function columnGridMeasured(p: Record<string, unknown>) {
    if (!gridAsked.current || p.watch !== gridWatch.current) return;
    const size = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000 ? v : null);
    const width = size(p.width);
    if (width === null || width === 0) return;
    setGridSizes({ width, content: size(p.content), margin: size(p.margin), columns: size(p.columns), gutter: size(p.gutter) });
  }

  return { gridSettings, gridWanted, gridSizes, gridSaid, columnGridMeasured };
}

export type ColumnGrid = ReturnType<typeof useColumnGrid>;
