/**
 * The page's side of a move dropped on the canvas (#4507), with the real preview bridge in a real browser frame: the
 * element shows in its new place at once, as a copy beside the page's own element hidden where it was, and the
 * selection's outline goes with it. Once the page renders the move itself, the copy gives way in the same task, so the
 * element never shows twice or back where it was; a refused save, a later revision, a page that never renders it,
 * Preview and another page put it back.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
body{margin:0;font:16px/20px sans-serif}
section{display:block;height:100px;margin:0}
li{height:30px}
#box{min-height:10px}
</style></head><body><div id="root"></div>
<script type="module" src="/bridge.js"></script></body></html>`;

/** The page as the site renders it: sections a, b and c (c inside a link, as an action wraps it), two rows of a list
 *  that repeats x and y, an empty container and a code placement with an empty slot. */
const sections = (order: string[]) =>
  order
    .map((n) =>
      n === 'c'
        ? `<a class="act" href="#"><section data-so-ctx="page:p" data-so-node="c">C<svg width="10" height="10"><defs><linearGradient id="g"></linearGradient></defs><rect width="10" height="10" fill="url(#g)"></rect></svg><iframe src="/embed" title="map"></iframe></section></a>`
        : `<section data-so-ctx="page:p" data-so-node="${n}">${n.toUpperCase()}</section>`
    )
    .join('');
const row = (items: string, order: string[]) =>
  `<ul>${order.map((n) => `<li data-so-ctx="page:p" data-so-node="${n}" data-so-items="${items}">${n}${items}</li>`).join('')}</ul>`;
const PAGE = `<main id="page">${sections(['a', 'b', 'c'])}</main>
<div id="rows">${row('r1', ['x', 'y'])}${row('r2', ['x', 'y'])}</div>
<div id="box" data-so-ctx="page:p" data-so-node="box" data-so-empty-layout="Stack"></div>
<div style="display: contents" data-so-ctx="page:p" data-so-node="card" data-so-code="true"><div class="inner"><span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty="body" data-so-slot-ctx="page:p" data-so-slot-node="card"><strong>Body</strong></span></div></div>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:800px;height:900px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload, navigationId) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', navigationId, type, payload }, '*');
</script>`;

const d = (node: string) => ({ ctx: 'page:p', node, items: '' });

describe.skipIf(!browserInstalled)('the page’s side of a move dropped on the canvas', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://move.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (path === '/embed') return route.fulfill({ contentType: 'text/html', body: '<p>map</p>' });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown, navigationId?: string) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)}, ${JSON.stringify(navigationId)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.frames()[1].evaluate<T>(`(async () => { const doc = document; ${code} })()`);
  /** What the page shows of a list, in order: each element's node (and row), starred where it is the bridge's copy. */
  const SHOWN = `(sel) => [...doc.querySelectorAll(sel)].filter((el) => el.getClientRects().length).map((el) => el.dataset.soNode + (el.closest('[data-so-move-copy]') ? '*' : ''))`;
  const shown = (sel: string) => inFrame<string[]>(`return (${SHOWN})(${JSON.stringify(sel)});`);
  const leftovers = () =>
    inFrame<number>(`return doc.querySelectorAll('[data-so-move-copy], [data-so-move-hidden], [data-so-move-into]').length;`);
  /** The page renders `order` itself, as Svelte remounts the route: its own elements replaced, the copy left alone. Read
   *  in the same task, after the page's observers have run and before anything is painted. */
  const render = (order: string[]) =>
    inFrame<{ order: string[]; leftovers: number }>(`
      const main = doc.getElementById('page');
      for (const el of [...main.children]) if (!el.hasAttribute('data-so-move-copy')) el.remove();
      main.insertAdjacentHTML('afterbegin', ${JSON.stringify(sections(order))});
      await new Promise((r) => queueMicrotask(r));
      return { order: (${SHOWN})('#page section'), leftovers: doc.querySelectorAll('[data-so-move-copy], [data-so-move-hidden]').length };
    `);
  const lastRects = () =>
    page.evaluate<{ selected: Array<{ y: number }>; spacing: { node: string } | null }>(
      `window.replies.filter((m) => m.type === 'rects').at(-1).payload`
    );
  let n = 0;
  /** Move a among the sections to between b and c. */
  const moveA = () => send('movePreview', { id: `m${++n}`, at: 1, to: [d('b'), d('a'), d('c')] });
  let revision = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    await send('movePreview', { id: `m${n}`, clear: true });
    await inFrame(`doc.getElementById('root').innerHTML = ${JSON.stringify(PAGE)};`);
    revision += 10;
    await send('revision', { revision });
    await send('track', { selected: null });
  });

  it('shows the element where it lands at once, and the selection’s outline and spacing go with it', async () => {
    await send('track', { selected: d('a') });
    expect((await lastRects()).selected[0].y).toBe(0);
    await moveA();
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    // The page's own element is hidden where it was, never taken out of the place its framework keeps it in.
    expect(await inFrame(`return doc.querySelector('#page > section[data-so-node="a"]').hasAttribute('data-so-move-hidden');`)).toBe(true);
    const rects = await lastRects();
    expect(rects.selected).toHaveLength(1);
    expect(rects.selected[0].y).toBe(100);
    expect(rects.spacing?.node).toBe('a');
  });

  it('gives way to the page’s own render of the move in the same task, so it never shows twice or back where it was', async () => {
    await moveA();
    await send('movePreview', { id: `m${n}`, handoff: revision + 1 });
    expect(await render(['b', 'a', 'c'])).toEqual({ order: ['b', 'a', 'c'], leftovers: 0 });
    // The revision that brought it, arriving after, finds nothing left to do.
    await send('revision', { revision: revision + 1 });
    expect(await shown('#page section')).toEqual(['b', 'a', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('gives way to the render even when the save’s answer comes after it', async () => {
    await moveA();
    expect(await render(['b', 'a', 'c'])).toEqual({ order: ['b', 'a', 'c'], leftovers: 0 });
    // A late answer hands nothing over and shows nothing again.
    await send('movePreview', { id: `m${n}`, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown('#page section')).toEqual(['b', 'a', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('puts the element back where it was when the save is refused', async () => {
    await moveA();
    await send('movePreview', { id: `m${n}`, clear: true });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('keeps the move shown through a render of the old order, until the page has the save and still shows it there', async () => {
    await moveA();
    // Another change rendered the page before the move's: the move is shown again over it, before it is painted.
    expect(await render(['a', 'b', 'c'])).toEqual({ order: ['b', 'a*', 'c'], leftovers: 2 });
    await send('movePreview', { id: `m${n}`, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    // The page has the save but shows the old order: it is given a moment, then the page is shown as it is.
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    await page.waitForTimeout(1200);
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('ends when a later revision than the save’s reaches the page (an Undo)', async () => {
    await moveA();
    await send('movePreview', { id: `m${n}`, handoff: revision + 1 });
    await send('revision', { revision: revision + 2 });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('moves the element in every row of a list that repeats it', async () => {
    await send('movePreview', { id: `m${++n}`, at: 1, to: [d('y'), d('x')] });
    expect(await shown('#rows li')).toEqual(['y', 'x*', 'y', 'x*']);
    // Each row's copy beside that row's own y, never another row's.
    expect(
      await inFrame(
        `return [...doc.querySelectorAll('[data-so-move-copy]')].map((c) => c.previousElementSibling.dataset.soItems + '>' + c.dataset.soItems);`
      )
    ).toEqual(['r1>r1', 'r2>r2']);
  });

  it('moves a wrapped element with its wrapper, and a copy plays nothing and keeps its pictures’ references its own', async () => {
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('c'), d('a'), d('b')] });
    expect(await shown('#page section')).toEqual(['c*', 'a', 'b']);
    const copy = await inFrame<{ tag: string; wrapper: boolean; gradient: string; fill: string; src: string | null }>(`
      const copy = doc.querySelector('[data-so-move-copy]');
      return {
        tag: copy.tagName,
        wrapper: doc.querySelector('#page > a.act:not([data-so-move-copy])').hasAttribute('data-so-move-hidden'),
        gradient: copy.querySelector('linearGradient').id,
        fill: copy.querySelector('rect').getAttribute('fill'),
        src: copy.querySelector('iframe').getAttribute('src')
      };
    `);
    expect(copy).toEqual({ tag: 'A', wrapper: true, gradient: 'g--so-move', fill: 'url(#g--so-move)', src: null });
  });

  it('lands in an empty slot in place of its placeholder, and in an empty container without its empty frame', async () => {
    const card = { ctx: 'page:p', node: 'card', items: '', slot: 'body' };
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('b')], from: [d('a'), d('c')], into: card, out: null });
    expect(await shown('#page section, .inner section')).toEqual(['a', 'c', 'b*']);
    expect(await inFrame(`return doc.querySelector('.so-slot-empty').getClientRects().length;`)).toBe(0);
    await send('movePreview', { id: `m${n}`, clear: true });
    expect(await inFrame(`return doc.querySelector('.so-slot-empty').getClientRects().length;`)).toBe(1);

    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('a')], from: [d('b'), d('c')], into: d('box'), out: null });
    expect(await shown('#box section')).toEqual(['a*']);
    expect(await inFrame(`return getComputedStyle(doc.getElementById('box'), '::before').content;`)).toBe('none');
    expect(await shown('#page section')).toEqual(['b', 'c']);
  });

  it('shows nothing in Preview, for a page since left, or where the page shows nothing to place it by', async () => {
    await moveA();
    await send('mode', { mode: 'preview' });
    expect(await leftovers()).toBe(0);
    await moveA();
    expect(await leftovers()).toBe(0);
    await send('mode', { mode: 'edit' });
    await send('movePreview', { id: `m${++n}`, at: 1, to: [d('b'), d('a'), d('c')] }, 'another-page');
    expect(await leftovers()).toBe(0);
    await send('movePreview', { id: `m${++n}`, at: 1, to: [d('gone'), d('a')] });
    expect(await leftovers()).toBe(0);
  });
});
