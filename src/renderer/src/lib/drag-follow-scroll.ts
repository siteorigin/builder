/**
 * A native drag held still over a list the browser scrolls under it (#4167). The browser scrolls a list for a drag held
 * at its top or bottom edge, but not every system says anything more of a pointer that doesn't move (Linux doesn't): the
 * rows are never told of what is under it now, and a release goes to the element last told of, wherever that has gone.
 * So after a scroll, what is under the pointer is told here, and such a release is handed on to it.
 */

/** How deep the band is along the list's top and bottom edges in which the browser scrolls it. */
const SCROLL_BELT = 20;
/** How long after a scroll the list has drawn what it brought into view. */
const DRAWN_MS = 32;

/** Follow scrolls of `list` while `dragging`. Returns what stops it. */
export function followDragScroll(list: HTMLElement, dragging: () => boolean): () => void {
  // The events made here, told apart from the browser's.
  const made = new WeakSet<Event>();
  let at: { x: number; y: number } | null = null;
  let data: DataTransfer | null = null;
  // The element the browser last told of the drag, and the one that knows of it now.
  let told: EventTarget | null = null;
  let aimed: EventTarget | null = null;
  let timer = 0;

  const fire = (to: EventTarget, type: string, relatedTarget: EventTarget | null = null) => {
    const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at?.x, clientY: at?.y, relatedTarget });
    made.add(e);
    to.dispatchEvent(e);
  };
  // On the element itself, which hears its release even once the list has taken it out of the page.
  const pass = (e: Event) => {
    if (made.has(e) || !aimed || aimed === told) return;
    e.preventDefault();
    e.stopPropagation();
    const release = e as DragEvent;
    at = { x: release.clientX, y: release.clientY };
    data = release.dataTransfer;
    fire(aimed, 'drop');
  };
  const hear = (to: EventTarget | null) => {
    told?.removeEventListener('drop', pass);
    told = to;
    to?.addEventListener('drop', pass);
  };
  const forget = () => {
    window.clearTimeout(timer);
    timer = 0;
    if (aimed && aimed !== told) fire(aimed, 'dragleave');
    hear(null);
    aimed = at = data = null;
  };

  const update = (e: DragEvent) => {
    if (made.has(e)) return;
    const to = e.target;
    if (!dragging() || !(to instanceof Node) || !list.contains(to)) return forget();
    // The browser knows nothing of an element told here: it is let go of as the browser tells another.
    if (aimed && aimed !== told && aimed !== to) fire(aimed, 'dragleave', to);
    at = { x: e.clientX, y: e.clientY };
    data = e.dataTransfer;
    hear(to);
    aimed = to;
    // Held where the list scrolls, the release is wanted whatever is under the pointer just now.
    const box = list.getBoundingClientRect();
    if (e.clientY < box.top + SCROLL_BELT || e.clientY > box.bottom - SCROLL_BELT) e.preventDefault();
  };
  const scrolled = () => {
    if (timer || !at) return;
    timer = window.setTimeout(() => {
      timer = 0;
      if (!at || !dragging()) return;
      const hit = document.elementFromPoint(at.x, at.y);
      if (!hit || !list.contains(hit)) return;
      if (hit === aimed) return fire(hit, 'dragover');
      const was = aimed;
      aimed = hit;
      fire(hit, 'dragenter', was);
      if (was) fire(was, 'dragleave', hit);
    }, DRAWN_MS);
  };
  const left = (e: DragEvent) => {
    // Out of the window: nothing more is told until it comes back.
    if (!made.has(e) && !e.relatedTarget) forget();
  };

  document.addEventListener('dragenter', update, true);
  document.addEventListener('dragover', update, true);
  document.addEventListener('dragleave', left, true);
  document.addEventListener('dragend', forget, true);
  list.addEventListener('scroll', scrolled, true);
  return () => {
    forget();
    document.removeEventListener('dragenter', update, true);
    document.removeEventListener('dragover', update, true);
    document.removeEventListener('dragleave', left, true);
    document.removeEventListener('dragend', forget, true);
    list.removeEventListener('scroll', scrolled, true);
  };
}
