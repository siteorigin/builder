/** Finding a canvas outline's target on the page. Read the actual page, independently of the bridge and its reports. */
import type { Page } from 'playwright';

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type Target = { element: true } | { point: Point } | { heading: string } | { awayFrom: string };

/**
 * Run in the preview frame. Read the chain of addressable boxes at a point or around the heading. For a drag, measure the element itself. For the hover,
 * find an element of another section that is wholly in view, in the page content and clear of anything pinned.
 */
export function canvasTarget(element: unknown, at: Target): { boxes: Box[]; spot: Point | null; viewWidth: number } {
  type El = {
    parentElement: El | null;
    textContent: string | null;
    children: Iterable<El>;
    contains(other: El): boolean;
    closest(s: string): El | null;
    hasAttribute(n: string): boolean;
    getBoundingClientRect(): Box;
  };
  const g = globalThis as unknown as {
    innerWidth: number;
    innerHeight: number;
    document: { elementFromPoint(x: number, y: number): El | null; querySelectorAll(s: string): Iterable<El> };
    getComputedStyle(el: El): { position: string; display: string };
  };
  const doc = g.document;
  const heading = 'heading' in at ? at.heading : 'awayFrom' in at ? at.awayFrom : null;
  const h1 = heading === null ? null : [...doc.querySelectorAll('h1')].find((h) => h.textContent?.trim() === heading);
  const section = h1?.closest('section');
  const targets: El[] = [];
  const viewWidth = g.innerWidth;
  if ('element' in at) targets.push(element as El);
  else if ('awayFrom' in at) {
    if (section)
      for (const el of doc.querySelectorAll('main [data-so-node]')) if (!section.contains(el) && !el.contains(section)) targets.push(el);
  } else {
    const hit = 'point' in at ? doc.elementFromPoint(at.point.x, at.point.y) : h1;
    for (let el = hit; el; el = el.parentElement) if (el.hasAttribute('data-so-node')) targets.push(el);
  }
  const boxes: Box[] = [];
  for (const el of targets) {
    // A section's address can sit on a display: contents wrapper. Its children, possibly wrapped again,
    // give its painted bounds. Do not let any one child stand for the whole section.
    let x = Infinity,
      y = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const stack = [el]; stack.length;) {
      const node = stack.pop()!;
      if (g.getComputedStyle(node).display === 'contents') {
        stack.push(...node.children);
        continue;
      }
      const r = node.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      x = Math.min(x, r.x);
      y = Math.min(y, r.y);
      right = Math.max(right, r.x + r.width);
      bottom = Math.max(bottom, r.y + r.height);
    }
    if (!Number.isFinite(x)) continue;
    const width = right - x,
      height = bottom - y;
    if (!('awayFrom' in at)) {
      boxes.push({ x, y, width, height });
      continue;
    }
    if (width < 40 || height < 20 || y < 10 || bottom > g.innerHeight - 10 || x < 0 || right > g.innerWidth) continue;
    const spot = { x: x + width / 2, y: y + height / 2 };
    const hit = doc.elementFromPoint(spot.x, spot.y);
    if (!hit || !el.contains(hit)) continue;
    let pinned = false;
    for (let up: El | null = hit; up && !pinned; up = up.parentElement)
      pinned = ['fixed', 'sticky'].includes(g.getComputedStyle(up).position);
    if (!pinned) return { boxes, spot, viewWidth };
  }
  return { boxes, spot: null, viewWidth };
}

/** The grip on the selection toolbar, or on the outline while the toolbar is docked above the canvas. */
export async function selectionGrip(win: Page) {
  const grip = win.locator('.ov-chip .icon-btn.grip, [data-testid="canvas-move-grip"]').first();
  await grip.waitFor({ state: 'visible', timeout: 15000 });
  return grip.boundingBox();
}
