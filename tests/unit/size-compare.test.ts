/**
 * Compare sizes (#5380): which sizes the pane shows and how it lays them out, where the canvas is as its frame reports
 * it, the address the pane's frames follow, and when the pane can show at all.
 */
import { describe, expect, it } from 'vitest';
import {
  COMPARE_GAP,
  COMPARE_LABEL,
  COMPARE_MIN_PAGE,
  COMPARE_MIN_PANE,
  COMPARE_SIZES,
  canvasArrival,
  compareLayout,
  comparePaneRoom,
  comparePaneWidth,
  compareTarget,
  sizeCompareAllowed,
  sizeCompareShown
} from '../../src/renderer/src/lib/size-compare';
import { CANVAS_MIN } from '../../src/renderer/src/lib/layout';

describe('the pane’s sizes and layout', () => {
  it('shows Desktop, Tablet and Phone at their own widths, widest first', () => {
    const cards = compareLayout(COMPARE_SIZES, 360, 900);
    expect(cards.map((c) => [c.size, c.name, c.width])).toEqual([
      ['desktop', 'Desktop', 1280],
      ['tablet', 'Tablet', 834],
      ['phone', 'Phone', 390]
    ]);
  });

  it('fits each page to the pane’s width, never past actual size, sharing the height evenly', () => {
    const cards = compareLayout(COMPARE_SIZES, 400, 900);
    expect(cards.map((c) => c.scale)).toEqual([400 / 1280, 400 / 834, 1]);
    const each = Math.floor((900 - COMPARE_GAP * 2) / 3 - COMPARE_LABEL);
    for (const c of cards) {
      expect(c.shownHeight).toBe(each);
      // The frame is as tall, in the page's pixels, as the card draws at its scale.
      expect(c.pageHeight).toBe(Math.ceil(each / c.scale));
    }
  });

  it('keeps a page tall enough to read in a short pane, which then scrolls', () => {
    for (const c of compareLayout(COMPARE_SIZES, 300, 200)) expect(c.shownHeight).toBe(COMPARE_MIN_PAGE);
  });

  it('lays out nothing for no sizes, and draws at actual size before the pane is measured', () => {
    expect(compareLayout([], 300, 900)).toEqual([]);
    expect(compareLayout(['phone'], 0, 900)[0].scale).toBe(1);
  });

  it('wants about a fifth of the room between the rails, from 200 to 420px', () => {
    expect(comparePaneWidth(1500)).toBe(330);
    expect(comparePaneWidth(2400)).toBe(420);
    expect(comparePaneWidth(800)).toBe(200);
    expect(comparePaneWidth(-10)).toBe(200);
  });

  it('keeps the canvas its minimum beside it where it can, and only then takes its least width from the canvas', () => {
    // Room for both: the pane as wanted.
    expect(comparePaneRoom(300, 300 + CANVAS_MIN + 200)).toBe(300);
    expect(comparePaneRoom(300, 300 + CANVAS_MIN)).toBe(300);
    // Less: what the canvas leaves over its minimum.
    expect(comparePaneRoom(300, 250 + CANVAS_MIN)).toBe(250);
    // The side panels as narrow as they go: the pane's least, from the canvas.
    expect(comparePaneRoom(300, CANVAS_MIN + 20)).toBe(COMPARE_MIN_PANE);
    // Never more than half a centre that narrow.
    expect(comparePaneRoom(300, 200)).toBe(100);
  });
});

describe('where the canvas is, and what the pane shows', () => {
  const URL = 'http://127.0.0.1:5173';

  it('notes where the canvas’s frame arrived, once per page, opening and server', () => {
    const first = canvasArrival(null, 'w1', URL, '/about/');
    expect(first).toEqual({ opening: 'w1', url: URL, path: '/about/', error: false });
    // The same page reported again: the same object, so the store is not written.
    expect(canvasArrival(first, 'w1', URL, '/about/')).toBe(first);
    expect(canvasArrival(first, 'w1', URL, '/')).toEqual({ opening: 'w1', url: URL, path: '/', error: false });
    expect(canvasArrival(first, 'w2', URL, '/about/')).toEqual({ opening: 'w2', url: URL, path: '/about/', error: false });
    expect(canvasArrival(first, 'w1', 'http://127.0.0.1:5174', '/about/')?.url).toBe('http://127.0.0.1:5174');
  });

  it('keeps the address as the browser has it, with its query, which a loader can read', () => {
    const at = canvasArrival(null, 'w1', URL, '/search/', '/search/?q=chairs');
    expect(at?.path).toBe('/search/?q=chairs');
    expect(canvasArrival(at, 'w1', URL, '/search/', '/search/?q=chairs')).toBe(at);
    expect(canvasArrival(at, 'w1', URL, '/search/', '/search/?q=tables')?.path).toBe('/search/?q=tables');
    expect(compareTarget(at, 'w1', URL)?.src).toBe(`${URL}/search/?q=chairs`);
    // Encoded as it was, not as the readable path spells it: `%2F` in a segment is no slash.
    expect(canvasArrival(null, 'w1', URL, '/item/%2F/', '/item/%252F/')?.path).toBe('/item/%252F/');
    // No address, or none of the site: the path alone.
    for (const address of [undefined, '', '?q=x', 'search/', '//elsewhere.test/', 7])
      expect(canvasArrival(null, 'w1', URL, '/search/', address)?.path).toBe('/search/');
  });

  it('notes a page that answered an error, and the same page again once it works, to load it again', () => {
    const broken = canvasArrival(null, 'w1', URL, '/new/', undefined, true);
    expect(broken?.error).toBe(true);
    expect(canvasArrival(broken, 'w1', URL, '/new/', undefined, true)).toBe(broken);
    const working = canvasArrival(broken, 'w1', URL, '/new/');
    expect(working).toEqual({ opening: 'w1', url: URL, path: '/new/', error: false });
    expect(compareTarget(working, 'w1', URL)?.key).not.toBe(compareTarget(broken, 'w1', URL)?.key);
    expect(compareTarget(working, 'w1', URL)?.src).toBe(compareTarget(broken, 'w1', URL)?.src);
  });

  it('notes nothing without an opening, a server or an address of the site', () => {
    const was = canvasArrival(null, 'w1', URL, '/');
    expect(canvasArrival(was, null, URL, '/about/')).toBe(was);
    expect(canvasArrival(was, 'w1', null, '/about/')).toBe(was);
    expect(canvasArrival(was, 'w1', URL, 'about')).toBe(was);
    expect(canvasArrival(was, 'w1', URL, '//elsewhere.test/')).toBe(was);
    expect(canvasArrival(null, 'w1', URL, 'undefined')).toBeNull();
  });

  it('follows the canvas’s page only in this opening, on the server running now', () => {
    const at = { opening: 'w1', url: URL, path: '/about/', error: false };
    const target = compareTarget(at, 'w1', URL);
    expect(target).toMatchObject({ src: `${URL}/about/`, url: URL, opening: 'w1' });
    // Another project open, or the server restarted on another address: no page until the canvas arrives there.
    expect(compareTarget(at, 'w2', URL)).toBeNull();
    expect(compareTarget(at, 'w1', 'http://127.0.0.1:5174')).toBeNull();
    expect(compareTarget(at, 'w1', null)).toBeNull();
    expect(compareTarget(null, 'w1', URL)).toBeNull();
    // A new page, or a live session's host asking for a reload, is a new load; the same page again is not.
    expect(compareTarget({ ...at, path: '/' }, 'w1', URL)!.key).not.toBe(target!.key);
    expect(compareTarget(at, 'w1', URL, 1)!.key).not.toBe(target!.key);
    expect(compareTarget({ ...at }, 'w1', URL)!.key).toBe(target!.key);
  });
});

describe('when the pane shows', () => {
  const base = {
    screen: 'editor',
    leaving: false,
    snapshot: { workspaceKey: 'w1' },
    workspace: null,
    postView: 'write' as const,
    mode: 'edit' as const,
    post: null,
    assetsExpanded: null,
    leftTab: 'pages',
    designVariations: null,
    conversation: null,
    definitionMode: null,
    componentPreview: null,
    compareSizes: true
  };

  it('shows beside the site’s pages in Edit and Preview, once asked for', () => {
    expect(sizeCompareShown(base)).toBe(true);
    expect(sizeCompareShown({ ...base, mode: 'preview' })).toBe(true);
    expect(sizeCompareShown({ ...base, compareSizes: false })).toBe(false);
    // The pane can still be asked for while it is off.
    const off = { ...base, compareSizes: false };
    expect(sizeCompareAllowed(off)).toBe(true);
  });

  it('gives way to whatever covers the canvas or replaces its page, and to no project', () => {
    expect(sizeCompareShown({ ...base, screen: 'welcome' })).toBe(false);
    expect(sizeCompareShown({ ...base, leaving: true })).toBe(false);
    expect(sizeCompareShown({ ...base, snapshot: null })).toBe(false);
    expect(sizeCompareShown({ ...base, workspace: 'seo' })).toBe(false);
    expect(sizeCompareShown({ ...base, workspace: 'site' })).toBe(false);
    expect(sizeCompareShown({ ...base, definitionMode: { studio: { definitionId: 'c1' } } })).toBe(false);
    expect(sizeCompareShown({ ...base, leftTab: 'components', componentPreview: { opening: 'w1' } })).toBe(false);
    // A component opened in another opening, or with Components closed, is not over this canvas.
    expect(sizeCompareShown({ ...base, leftTab: 'pages', componentPreview: { opening: 'w1' } })).toBe(true);
    expect(sizeCompareShown({ ...base, leftTab: 'components', componentPreview: { opening: 'w0' } })).toBe(true);
    // A component's definition edited on the page (not in Component Studio) keeps the page on the canvas.
    expect(sizeCompareShown({ ...base, definitionMode: {} })).toBe(true);
  });
});
