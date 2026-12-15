import { useEffect } from 'react';
import { newId } from '@shared/ids';
import type { OwnerRef } from '@shared/types';
import { getState, toast } from '../../store';
import { pointedAt } from '../../lib/payload';
import { whereText } from '@shared/insert-at';
import { insertDestination, measureIds, type DropList, type Measured } from '../../lib/insert-drop';
import { setAssetDropTarget, type AssetDrag } from '../../lib/asset-drag';
import {
  aimKey,
  assetAim,
  blockedWhy,
  descKey,
  imageDropTargets,
  imageInsertOps,
  resolveImageDrop,
  type AssetAim,
  type ImageTarget
} from '../../lib/image-drop';
import { dropAsset, dropAssetAt } from '../../lib/actions';
import { takePageShield } from './reorder';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { Drops } from './useDrops';

/** An image dragged from Assets onto the page. */
export function useAssetDrag(canvas: { site: CanvasSite; frame: FrameSession; measures: PageMeasures; drops: Drops }) {
  const { view, mode, snapshot, definitionMode } = canvas.site;
  const { wrapRef, canvasRef, measureWaiters, shownRevision, post, session, applied } = canvas.frame;
  const { shownFrame, measureDescs, listDescs } = canvas.measures;
  const { dragging, insertDrag, assetDrag, resizeDrag, setImageDrop, setDragging } = canvas.drops;

  /**
   * Drag an image from Assets onto the page (#505, #506). As the pointer moves the page is asked what is under it. The
   * image a drop there changes (lib/image-drop) is outlined: the image itself, or off any image, the one empty image of
   * the component or list item the pointer is in. Where no image is targeted, the drop goes between content as a new
   * Image element, shown by the line and container outline an Insert tile shows there (the destination they share,
   * lib/insert-drop); a place that can't hold one shows no line. The release does what the page says is at the release
   * point, measured again there, as one change planned on the project as the drag found it; when that is not what the
   * drag showed as it was let go (the pointer outran the page's answers, or the page moved under it), nothing changes.
   * Escape, leaving the window, or releasing off the page cancels. Only the pointer that started it moves or drops it. Returns false when the canvas can't take a drag
   * now.
   */
  function startAssetDrag(drag: AssetDrag, start: { x: number; y: number; pointerId: number }): boolean {
    const s = getState();
    const snap = s.snapshot;
    if (
      !snap ||
      snap.readOnly ||
      s.mode !== 'edit' ||
      s.definitionMode ||
      s.templateMode ||
      !s.pageId ||
      !getState().frameReady ||
      dragging ||
      insertDrag.current ||
      assetDrag.current ||
      resizeDrag.current
    )
      return false;
    const st = snap.state;
    const opening = snap.workspaceKey;
    const revision = snap.revision;
    const owner: OwnerRef = { kind: 'page', id: s.pageId };
    const targets = imageDropTargets(st, s.pageId);
    // Between content, a new Image element holding the image, where an Insert tile's Image would go (it has no Order).
    const dest = insertDestination(st, owner, 'element', 0, (at) => imageInsertOps(at, drag.assetId, newId('n')), 'use Place on page');
    const listIds = measureIds(dest.specs);
    // What is outlined for an empty image the pointer is not on (its own box, or the card that will show it); an empty
    // image whose box the page does not show now (in a tab not chosen) is not counted.
    const boxes = [...new Map(targets.filter((t) => t.unfilled).map((t) => [descKey(t.box), t.box])).values()];
    const boxOf = (t: ImageTarget) => {
      const m = measured?.get(descKey(t.box));
      // An image shown more than once can't say which copy would be outlined.
      return m && !m.many ? { x: m.x, y: m.y, width: m.width, height: m.height } : null;
    };
    // Shown now, once or more: every such empty image counts, though only one shown once can be outlined.
    const showing = (t: ImageTarget) => !!measured?.get(descKey(t.box));
    // The empty images' boxes and the page's lists, measured together where the page is now scrolled to.
    let measured: Map<string, Measured | null> | null = null;
    let lists: DropList[] | null = null;
    let point = { x: start.x, y: start.y };
    let done = false;
    // The page's latest answer, and the point it was asked about.
    let pointed: (NonNullable<ReturnType<typeof pointedAt>> & { at: { x: number; y: number } }) | null = null;
    // Released on the page: the drop waits for the page's answer about the release point, asked after the release (the
    // page may have moved under a pointer that did not), and for the boxes and lists it needs.
    let released = false;
    let fresh = false;
    // What a release now does, and whether the pointer is on the page.
    let aim: AssetAim = { kind: 'none' };
    let over = false;
    // What the drag last showed a drop on the page would do, once known (an aim pending a moment, after a wheel step,
    // leaves it on screen until the next is drawn), and what it showed as it was let go.
    let seen: AssetAim = { kind: 'pending' };
    let shown: AssetAim = { kind: 'pending' };
    // Let go anywhere but on an image: the page is measured again once, after its answer about the release point.
    let remeasured = false;
    // Counts the wheel steps: the page's answer to a question asked before the latest one says what was there before it
    // scrolled.
    let scrolls = 0;
    const requests: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    let askAgain = false;
    let measuring = false;
    let measureAgain = false;
    // The page's scroll the boxes were measured at (as the latest answer had it): the page scrolled since, they are
    // measured again.
    let scrolled: string | null = null;
    let measuredAt: string | null = null;
    const word = drag.name;
    /** The window point in the page's own pixels, and the page's scale, when it is over the page on screen and nothing of
     *  the editor's (a menu, a note) covers it there. The page takes no pointer while the drag runs, so the window finds
     *  what is over it. */
    const onPage = (): { x: number; y: number; z: number } | null => {
      const wrap = wrapRef.current?.getBoundingClientRect();
      const view = canvasRef.current?.querySelector('.canvas-scroll')?.getBoundingClientRect();
      const inBox = (b: DOMRect | undefined) => !!b && point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom;
      if (!wrap || !inBox(wrap) || !inBox(view)) return null;
      const top = document.elementFromPoint(point.x, point.y);
      if (!top || !wrapRef.current?.contains(top)) return null;
      const z = wrap.width / getState().viewport;
      return { x: (point.x - wrap.left) / z, y: (point.y - wrap.top) / z, z };
    };
    const show = () => {
      // A drag that has ended (an answer it was waiting on found the pointer off the page) shows nothing again.
      if (done) return;
      const page = onPage();
      over = !!page;
      aim = { kind: 'pending' };
      if (page && pointed) {
        const picture = pointed.picture ? { src: pointed.picture.src, own: pointed.picture.own, inside: pointed.picture.inside } : null;
        const hit = resolveImageDrop(st, targets, { chain: pointed.chain, picture }, showing);
        // On the image, the element under the pointer; off it, the empty image's box.
        const outline =
          hit && 'target' in hit
            ? hit.direct
              ? hit.target.code
                ? (pointed.picture?.rect ?? null)
                : pointed.rect
              : boxOf(hit.target)
            : null;
        aim = assetAim(hit, outline, !!measured && !!lists, () => (lists ? dest.aim(lists, page.x, page.y, page.z) : null));
        // A project changed since the drag began may show a picture this drag knows nothing of: it says that instead.
        if (hit && 'blocked' in hit) {
          const stale = getState().snapshot?.revision !== revision;
          aim = {
            kind: 'none',
            why: stale ? 'The project changed while you were choosing' : blockedWhy(st, { chain: pointed.chain, picture })
          };
        }
      }
      // Off the page nothing is shown to go anywhere.
      if (!over) seen = { kind: 'pending' };
      else if (aim.kind !== 'pending') seen = aim;
      const ins = aim.kind === 'insert' ? aim.aim : null;
      // Why the picture under the pointer takes nothing.
      const why = over && aim.kind === 'none' ? aim.why : undefined;
      const refused = ins?.refused ?? why ?? null;
      const label = !over
        ? `Drag ${word} onto the page`
        : why
          ? why
          : aim.kind === 'image'
            ? aim.target.unfilled
              ? `Place ${word} as ${aim.target.label}`
              : `Replace ${aim.target.label} with ${word}`
            : ins?.refused
              ? `Can’t place ${word} here`
              : ins?.where
                ? `Place ${word} ${whereText(ins.where)}`
                : aim.kind === 'pending'
                  ? `Place ${word} on the page`
                  : `Point at an image or between content to put ${word} there`;
      const idle = over && aim.kind !== 'image' && !ins?.at && !ins?.refused;
      // Where it isn't filling an image, the empty slots a new Image could go into light up, as for an Insert tile.
      const surfaces = over && aim.kind !== 'image' && !why && lists ? dest.surfaces(lists) : [];
      document.documentElement.classList.toggle('drop-refused', !!refused);
      // The part of the page the canvas shows, so the line and the reason stay where they are seen (#904).
      const clip = shownFrame()?.clip ?? null;
      setImageDrop({
        name: word,
        x: point.x,
        y: point.y,
        over,
        idle,
        outline: aim.kind === 'image' ? aim.outline : null,
        line: ins?.line ?? null,
        list: ins?.outline ?? null,
        label,
        refused,
        closed: ins?.closed,
        surfaces,
        clip
      });
    };
    // An image the page says is at the release point needs nothing measured; anywhere else, what was measured after the
    // page's answer about it (see `ask`).
    const ready = () =>
      released &&
      fresh &&
      !!pointed &&
      pointed.at.x === point.x &&
      pointed.at.y === point.y &&
      !asking &&
      (aim.kind === 'image' || (!!measured && !!lists));
    /** Ask the page what is under the pointer; one question on its way at a time, the latest place asked after it. */
    const ask = () => {
      if (done) return;
      if (asking) {
        askAgain = true;
        return;
      }
      const at = onPage();
      if (!at) {
        pointed = null;
        show();
        if (released) end(false);
        return;
      }
      asking = true;
      askAgain = false;
      const asked = { ...point };
      const late = released;
      const step = scrolls;
      const requestId = Math.random().toString(36).slice(2);
      requests.push(requestId);
      measureWaiters.current.set(requestId, (raw) => {
        measureWaiters.current.delete(requestId);
        asking = false;
        if (done) return;
        // An answer from a page still showing an older version of the project than the drag found counts for nothing
        // (its elements may show other fields): the page is asked again once it shows that version (see `applied`). Nor
        // does one asked before the page last scrolled, which is asked again (see `wheel`).
        const p = shownRevision.current >= revision && step === scrolls ? pointedAt(raw) : null;
        pointed = p ? { ...p, at: asked } : null;
        if (late && p) fresh = true;
        if (p) scrolled = p.scroll;
        const moved = !!p && p.scroll !== measuredAt;
        if (moved) measure();
        if (askAgain) ask();
        if (done) return;
        // Covered since it was let go (a menu or note of the editor's over the release point): nothing changes.
        if (late && p && !onPage()) return end(false);
        show();
        // Let go anywhere but on an image: the place goes by the page as it lays out now (a picture or font that loaded
        // while the pointer was still can move it without a scroll), measured again after this answer, never ahead of it.
        if (late && p && !remeasured && aim.kind !== 'image') {
          remeasured = true;
          if (!moved) measure();
          return;
        }
        if (ready()) end(true);
      });
      post('pointAt', { requestId, x: at.x, y: at.y });
    };
    /** Measure the boxes outlined for empty images and the page's lists, together. */
    const measure = () => {
      if (done) return;
      measured = null;
      lists = null;
      if (measuring) {
        measureAgain = true;
        return;
      }
      measuring = true;
      measureAgain = false;
      measuredAt = scrolled;
      void measureDescs([...boxes, ...listDescs(owner, listIds)], requests).then((rects) => {
        measuring = false;
        if (done) return;
        if (measureAgain) return measure();
        measured = new Map(boxes.map((d, i) => [descKey(d), rects[i]]));
        lists = dest.lists(new Map(listIds.map((id, i) => [id, rects[boxes.length + i]])));
        show();
        if (ready()) end(true);
      });
    };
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
      document.documentElement.classList.remove('insert-dragging', 'drop-refused');
      assetDrag.current = null;
      setDragging(false);
      setImageDrop(null);
      if (!commit || !over || getState().snapshot?.workspaceKey !== opening) return;
      // A release on a picture that takes nothing says why, whatever the drag showed before it.
      if (aim.kind === 'none' && aim.why) return void toast(`${word} wasn’t placed. ${aim.why}.`, 'info');
      const at = aim.kind === 'insert' ? aim.aim.at : null;
      // What is at the release point is not what the drag showed there as it was let go (the pointer outran the page's
      // answers, or the page moved under it): neither is done. Nothing shown yet promised nothing, so it is done.
      const promised = aimKey(shown);
      if (promised !== null && promised !== aimKey(aim)) {
        const acts = (a: AssetAim) => a.kind === 'image' || (a.kind === 'insert' && !!a.aim.at);
        if (acts(shown) || acts(aim)) toast(`Where ${word} would go changed as it was let go, so it wasn’t placed. Drag it again.`, 'info');
        return;
      }
      if (aim.kind === 'image') void dropAsset(drag.assetId, aim.target, revision);
      else if (at) void dropAssetAt(drag.assetId, at, revision);
      else if (aim.kind === 'insert' && aim.aim.refused) toast(`${word} wasn’t placed: ${aim.aim.refused}`, 'info');
    };
    const mine = (ev: PointerEvent) => ev.pointerId === start.pointerId;
    const move = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      show();
      ask();
    };
    const up = (ev: PointerEvent) => {
      if (!mine(ev)) return;
      point = { x: ev.clientX, y: ev.clientY };
      released = true;
      listen(false);
      // Let go off the page (or over the editor's own menus and notes): nothing changes.
      if (!onPage()) return end(false);
      // What the drag last showed on the page as it is let go: a release does that, or nothing.
      shown = seen;
      // The drop goes where it was let go, once the page has said what is there now.
      timer = setTimeout(() => {
        if (done) return;
        end(false);
        toast(`The page didn’t answer, so ${word} wasn’t placed. Drag it again.`, 'info');
      }, 3000);
      ask();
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
    // there. What the page said and what was measured no longer hold until it is asked again where it now shows (its
    // answer then has the boxes and lists measured again).
    const wheel = (ev: WheelEvent) => {
      if (released || !onPage() || !ev.deltaY) return;
      ev.preventDefault();
      post('scrollBy', { y: ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY });
      scrolls++;
      pointed = null;
      measuredAt = null;
      show();
      ask();
    };
    listen(true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    // This drag holds the page's pointer now: a grip's press still being measured lets go of nothing of it.
    takePageShield();
    document.documentElement.classList.add('insert-dragging');
    assetDrag.current = {
      end,
      remeasure: () => {
        measure();
        ask();
      }
    };
    setDragging(true);
    show();
    // The boxes and lists are measured once the page has said where it is scrolled to.
    ask();
    return true;
  }
  useEffect(() => {
    setAssetDropTarget(startAssetDrag);
    return () => setAssetDropTarget(null);
  });
  // As for a drag from Insert: it ends with the canvas, and with the page, project or editing it was planned on.
  useEffect(() => () => assetDrag.current?.end(false), []);
  useEffect(() => assetDrag.current?.end(false), [view?.key, mode, session, snapshot?.workspaceKey, !!definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => assetDrag.current?.remeasure(), [applied]);
}
