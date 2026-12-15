import type { OwnerRef } from '@shared/types';
import { getState, type Rect } from '../../store';
import { edgeSpeed } from '../../lib/edge-scroll';
import type { InsertAt, InsertRole } from '@shared/insert-at';
import {
  measureIds,
  type Closed,
  type DropList,
  type ListSpec,
  type Measured,
  type PlaceCheck,
  type SlotSurface
} from '../../lib/insert-drop';
import { insertTreeTarget, setInsertDragging } from '../../lib/insert-drag';
import { perfCount, perfMark, perfOn } from '../../lib/perf';
import { takePageShield } from './reorder';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';

/** A drag over the page of something that lands between what is on it. */
export function canvasDrop(canvas: { frame: FrameSession; measures: PageMeasures; drops: Drops; load: FrameLoading }) {
  const { wrapRef, canvasRef, measureWaiters, scrollRef, post } = canvas.frame;
  const { shownFrame, measureDescs, listDescs } = canvas.measures;
  const { insertPoint, setInsertDrop, insertDrag, setDragging } = canvas.drops;
  const { pageBehind } = canvas.load;

  /**
   * A drag of something onto the page (see startInsertDrag, startMoveDrag). The lists on the page that can take it are
   * measured (and measured again when the page shows a newer version or scrolls under the wheel); the pointer then picks
   * a list and a gap in it, shown by a line and the outline of the container, and the release drops it there. A place
   * that is refused says why on release. Escape, leaving the window, or releasing off the page cancels. Only the pointer
   * that started it moves or drops it. `aim`'s label is null where the idle one says enough.
   */
  function startCanvasDrop<A>(
    d: {
      owner: OwnerRef;
      name: string;
      moving?: boolean;
      /** The selection it moves (see refKey): another selection meanwhile cancels it. */
      source?: string;
      /** Let go at this point, nothing is dropped, whether or not the page has been measured. */
      still?: (point: { x: number; y: number }) => boolean;
      specs: ListSpec[];
      lists: (measured: Map<string, Measured | null>) => DropList[];
      surfaces: (lists: DropList[]) => SlotSurface[];
      idle: (over: boolean) => string;
      aim: (
        lists: DropList[],
        x: number,
        y: number,
        scale: number,
        point: { x: number; y: number }
      ) => { at: A | null; refused: string | null; line: Rect | null; outline: Rect | null; closed?: Closed; label: string | null } | null;
      drop: (at: A) => void;
      refuse: (why: string) => void;
      unanswered: () => void;
      /** Off the page, Layers' tree can take it too (#4655): only a drag of something new, whose place is an InsertAt.
       *  `place` checks a place the tree names, as `aim` does one on the page. */
      tree?: { name: string; role: InsertRole; place: (at: InsertAt) => PlaceCheck; own: number | null };
    },
    start: { x: number; y: number; pointerId: number }
  ) {
    const { owner, specs } = d;
    let lists: DropList[] | null = null;
    // The empty slots it can go into, drawn while it runs at the size a drop finds them (#652).
    let surfaces: SlotSurface[] = [];
    let point = { x: start.x, y: start.y };
    let done = false;
    /** The page never answered its measure: only Layers' tree still takes the drag (#4655), the page no longer does. */
    let pageGone = false;
    // Released while the page was still being measured: the drop waits for the measure, at the release point.
    let released = false;
    // Where a release would put it now: the place, or why it can't go there, and whether the pointer is on the page, or
    // on a row of Layers' tree (`tree`), which then names the place.
    let aim: { at: A | null; refused: string | null; over: boolean; tree?: boolean } = { at: null, refused: null, over: false };
    const tree = d.tree && {
      name: d.tree.name,
      owner,
      role: d.tree.role,
      place: d.tree.place,
      own: d.tree.own,
      // A branch opened, or the tree scrolled, under a pointer held still: aimed again where it is.
      refresh: () => {
        if (!done && !released) show();
      }
    };
    /** What the canvas last drew for the drag: it renders again only when that changes, never for the pointer alone. */
    let drawn = '';
    const show = () => {
      perfCount('canvas.dropShows');
      const wrap = wrapRef.current?.getBoundingClientRect();
      const view = canvasRef.current?.querySelector('.canvas-scroll')?.getBoundingClientRect();
      const inBox = (b: DOMRect | undefined) => !!b && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom;
      const onPage = inBox(wrap) && inBox(view);
      const over = !pageGone && onPage;
      aim = { at: null, refused: null, over };
      let line: Rect | null = null;
      let outline: Rect | null = null;
      let closed: Closed | undefined;
      let label = d.idle(over);
      // Off the page, a row of Layers' tree under the pointer names the place; anywhere else, it lets go of its rows.
      const inTree = !over && tree ? (insertTreeTarget()?.aim(point, tree) ?? null) : null;
      if (tree && !inTree) insertTreeTarget()?.clear();
      if (inTree) {
        // Only an insert drag has a tree (see `tree` above), and its place is an InsertAt.
        aim = { at: inTree.at as A | null, refused: inTree.refused, over: false, tree: true };
        label = inTree.label;
      } else if (pageGone && onPage) {
        // The page no longer answers for this drag: refused there, and said where it can go instead.
        label = `The page isn’t answering, so ${d.name} can’t go there now. Drop it in Layers instead.`;
        aim = { at: null, refused: label, over: false };
      }
      if (over && lists && wrap) {
        // The page's scale as it is drawn now (the panels beside the canvas can change it mid-drag).
        const z = wrap.width / getState().viewport;
        const t = d.aim(lists, (point.x - wrap.left) / z, (point.y - wrap.top) / z, z, point);
        if (t) {
          aim = { at: t.at, refused: t.refused, over };
          outline = t.outline;
          line = t.line;
          closed = t.closed;
          label = t.label ?? label;
        }
      }
      // Over a place that refuses it, the pointer says so too (see html.drop-refused).
      document.documentElement.classList.toggle('drop-refused', !!aim.refused);
      const clip = shownFrame()?.clip ?? null;
      // What it carries moves only once the page's boxes have been read: moved first, it would make the reads lay the window out again.
      const p = insertPoint.current;
      p.x = point.x;
      p.y = point.y;
      p.moved?.();
      const shown = {
        name: d.name,
        ...(d.moving ? { moving: true } : {}),
        over,
        line,
        outline,
        label,
        refused: aim.refused,
        ...(closed ? { closed } : {}),
        surfaces: lists && !pageGone ? surfaces : [],
        clip
      };
      const key = JSON.stringify(shown);
      if (key === drawn) return;
      drawn = key;
      setInsertDrop(shown);
    };
    const requests: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One measure on its way at a time; asked for again meanwhile (a burst of wheel steps), one more follows it.
    let measuring = false;
    /** The lists were measured while the page still showed an older version of the project. */
    let listsBehind = false;
    let again = false;
    /** The lists were measured after the page's last scroll: only then does a release drop by them, at the place on the
     *  page now under the pointer. Until then the ones measured before it still show the line (a measure behind), so a
     *  scroll never takes it away. */
    let fresh = false;
    /** A measure asked for since the one on its way was asked for, of a page that has changed (not only scrolled): what
     *  that one finds is of the page before the change, and shows nothing. */
    let invalid = false;
    // Held near the canvas's top or bottom edge, the page scrolls (#904): one animation frame at a time while the pointer
    // stays in the band, by the distance its speed covers in the time since the last (`owed`, carried while a measure
    // is on its way, so the page scrolls only once what it shows has been measured).
    let scrollFrame = 0;
    let lastFrame = 0;
    let owed = 0;
    const listen = (on: boolean) => {
      if (on) {
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', cancel, true);
      } else {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
      }
    };
    const end = (commit: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const id of requests) measureWaiters.current.delete(id);
      listen(false);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('wheel', wheel, true);
      cancelAnimationFrame(scrollFrame);
      document.documentElement.classList.remove('insert-dragging', 'drop-refused');
      insertDrag.current = null;
      setDragging(false);
      setInsertDrop(null);
      if (tree) {
        setInsertDragging(false);
        insertTreeTarget()?.clear();
      }
      if (!commit) return;
      // Dropped on a row of Layers: at the place the tree names, planned on the project as the drag found it. The page's
      // measures play no part in it.
      if (aim.tree) {
        if (aim.refused) return void d.refuse(aim.refused);
        if (aim.at) d.drop(aim.at);
        return;
      }
      if (!aim.over) return;
      if (aim.refused) return void d.refuse(aim.refused);
      // Aimed on a page a save had not reached yet: where it would go was read from the page before the save.
      if (aim.at && (listsBehind || pageBehind())) return void d.refuse('the page was still updating. Drag it again.');
      if (aim.at) d.drop(aim.at);
    };
    /** Measure the page's lists, in batches the page answers (it reads at most 200 at a time); a node it can't show
     *  measures as nothing. A release drops by them only once they land. What was measured before no longer shows
     *  either, unless the page has only scrolled (`scrolled`): then it shows until the new measure replaces it. */
    const measure = (scrolled = false) => {
      if (pageGone) return;
      fresh = false;
      if (!scrolled) {
        lists = null;
        invalid = true;
      }
      if (measuring) {
        again = true;
        return;
      }
      measuring = true;
      again = false;
      invalid = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (fresh || done) return;
        // Held over Layers, or on its way there, a drag from Insert still drops into the tree; only one let go over the
        // page, waiting for the measure, ends.
        if (tree && !released) {
          pageGone = true;
          d.unanswered();
          return show();
        }
        end(false);
        d.unanswered();
      }, 3000);
      const ids = measureIds(specs);
      // Measured on a page a save has not reached yet: where a drop would go is read from the page before the save.
      const behind = pageBehind();
      const asked = perfOn ? performance.now() : 0;
      perfCount('canvas.dropMeasures');
      perfCount('canvas.dropMeasured', ids.length);
      void measureDescs(listDescs(owner, ids), requests).then((rects) => {
        measuring = false;
        if (perfOn) perfMark('canvas.dropMeasure', { ms: performance.now() - asked, lists: ids.length });
        if (done) return;
        const take = () => {
          listsBehind = behind;
          lists = d.lists(new Map(ids.map((id, i) => [id, rects[i]])));
          surfaces = d.surfaces(lists);
          show();
        };
        // Scrolled again meanwhile: what this found shows until the next one lands, but drops nothing.
        if (again) {
          if (!invalid) take();
          return measure(true);
        }
        clearTimeout(timer);
        fresh = true;
        take();
        if (released) end(true);
      });
    };
    /** Scroll by `px` screen pixels: the canvas first, where it cuts off the frame's edge that way, and the page in its
     *  frame by the rest, measured again where it then shows. */
    const scrollStep = (px: number) => {
      const shown = shownFrame();
      const el = scrollRef.current;
      if (!shown || !el) return;
      let rest = px;
      const cut = px > 0 ? shown.wrap.bottom - shown.scroller.bottom : shown.wrap.top - shown.scroller.top;
      if ((px > 0 && cut > 0) || (px < 0 && cut < 0)) {
        const before = el.scrollTop;
        el.scrollTop += px > 0 ? Math.min(px, cut) : Math.max(px, cut);
        rest -= el.scrollTop - before;
      }
      if (Math.abs(rest) >= 1) {
        post('scrollBy', { y: rest / (shown.wrap.width / getState().viewport) });
        measure(true);
      }
      perfCount('canvas.dropScrolls');
      show();
    };
    const tick = (now: number) => {
      scrollFrame = 0;
      if (done || released) return;
      const shown = shownFrame();
      // Only on the page: off it (the room above it, say) a release cancels, and nothing scrolls under the pointer.
      const speed = shown && !d.still?.(point) ? edgeSpeed(point.x, point.y, shown.view) : 0;
      if (!speed) {
        // Out of the band it stops, until the pointer comes back to it.
        lastFrame = 0;
        owed = 0;
        return;
      }
      // A frame that came late (a busy renderer) scrolls no further than a tenth of a second does.
      const dt = lastFrame ? Math.min(now - lastFrame, 100) : 16;
      lastFrame = now;
      // Gone over to the other edge while a measure was on its way: what was owed the old way is dropped.
      if (owed * speed < 0) owed = 0;
      owed = Math.max(-200, Math.min(200, owed + (speed * dt) / 1000));
      if (!measuring && Math.abs(owed) >= 1) {
        const px = owed;
        owed = 0;
        scrollStep(px);
      }
      scrollFrame = requestAnimationFrame(tick);
    };
    const edge = () => {
      if (!scrollFrame && !done && !released) scrollFrame = requestAnimationFrame(tick);
    };
    const mine = (ev: PointerEvent) => ev.pointerId === start.pointerId;
    const move = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      show();
      edge();
    };
    const up = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      if (d.still?.(point)) return end(false);
      show();
      if ((lists && fresh) || !aim.over) return end(true);
      // Released on the page before it was measured where it now shows (scrolled since, say): dropped where it was let
      // go, once it is.
      released = true;
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      listen(false);
    };
    const cancel = (ev?: Event) => {
      if (ev instanceof PointerEvent && !mine(ev)) return;
      end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    // The page scrolls inside its frame, which takes no pointer while a drag runs: the wheel over the canvas scrolls it
    // there, and what was measured is measured again where it now shows.
    const wheel = (ev: WheelEvent) => {
      if (released || !aim.over || !ev.deltaY) return;
      ev.preventDefault();
      post('scrollBy', { y: ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY });
      measure(true);
      show();
    };
    // Release and cancel are heard from the start, before the page is measured.
    listen(true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    // This drag holds the page's pointer now: a grip's press still being measured lets go of nothing of it.
    takePageShield();
    document.documentElement.classList.add('insert-dragging');
    // Held over the Layers rail button, it opens Layers to drop into (see Rail).
    if (tree) setInsertDragging(true);
    // Measured again, what was drawn from the old measures goes until the new ones land.
    insertDrag.current = {
      end,
      ...(d.source !== undefined ? { source: d.source } : {}),
      remeasure: () => {
        measure();
        show();
      },
      // The page loaded again in a frame of its own (it stopped answering, say): its boxes, and the measures asked of
      // it, went with the old frame. A drag from Insert aimed into Layers' tree goes on there, the page refusing it
      // (see `pageGone`); any other drag ends.
      lost: () => {
        if (!tree || released || !aim.tree) return end(false);
        pageGone = true;
        clearTimeout(timer);
        show();
      }
    };
    setDragging(true);
    show();
    measure();
    // Picked up already in the band along an edge (a tile dragged straight there): it scrolls without another move.
    edge();
  }

  return { startCanvasDrop };
}

export type CanvasDrop = ReturnType<typeof canvasDrop>;
