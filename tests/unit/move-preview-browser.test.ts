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

/** The page as the site renders it: sections a, b and c (c inside the link an action wraps it in, Action.svelte), two
 *  rows of a list that repeats x and y, an empty container, a code placement with an empty slot, one with two slots
 *  holding a linked card each (k1 and k2), one that shows its empty slot twice, the phone layout's hidden (beside k4),
 *  and k3, shown in a desktop and a hidden phone layout. */
const sections = (order: string[]) =>
  order
    .map((n) =>
      n === 'c'
        ? `<a class="so-card-link so-action" href="#"><section data-so-ctx="page:p" data-so-node="c">C<svg width="10" height="10"><defs><linearGradient id="g"></linearGradient></defs><rect width="10" height="10" fill="url(#g)"></rect></svg><iframe src="/embed" title="map"></iframe><input type="radio" id="pickc" name="pick" value="c" checked><label for="pickc">C</label><form><input type="radio" name="plan" checked></form><form><input type="radio" name="plan" checked></form><button type="button" aria-controls="dlg">Peek</button><dialog id="dlg"></dialog></section></a>`
        : `<section data-so-ctx="page:p" data-so-node="${n}">${n.toUpperCase()}</section>`
    )
    .join('');
const row = (items: string, order: string[]) =>
  `<ul>${order.map((n) => `<li data-so-ctx="page:p" data-so-node="${n}" data-so-items="${items}">${n}${items}</li>`).join('')}</ul>`;
const card = (n: string) => `<a class="so-card-link so-action" href="#"><div data-so-ctx="page:p" data-so-node="${n}">${n}</div></a>`;
const slotMark = (node: string, slot: string) =>
  `<span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty="${slot}" data-so-slot-ctx="page:p" data-so-slot-node="${node}">${slot}</span>`;
const PAGE = `<main id="page">${sections(['a', 'b', 'c'])}</main>
<div id="rows">${row('r1', ['x', 'y'])}${row('r2', ['x', 'y'])}</div>
<div id="box" data-so-ctx="page:p" data-so-node="box" data-so-empty-layout="Stack"></div>
<div style="display: contents" data-so-ctx="page:p" data-so-node="card" data-so-code="true"><div class="inner"><span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty="body" data-so-slot-ctx="page:p" data-so-slot-node="card"><strong>Body</strong></span></div></div>
<div style="display: contents" data-so-ctx="page:p" data-so-node="split" data-so-code="true"><div class="cols"><div class="col left">${card('k1')}</div><div class="col right">${card('k2')}</div></div></div>
<div style="display: contents" data-so-ctx="page:p" data-so-node="dup" data-so-code="true"><div class="near"><section data-so-ctx="page:p" data-so-node="k4">k4</section><div class="phone" style="display: none">${slotMark('dup', 'body')}</div></div><div class="desk">${slotMark('dup', 'body')}</div></div>
<div class="resp"><div class="phone2" style="display: none"><p data-so-ctx="page:p" data-so-node="k3">k3 phone</p></div><div class="desk2"><p data-so-ctx="page:p" data-so-node="k3">k3 desk</p></div></div>`;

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
    page.evaluate<{ selected: Array<{ y: number }>; hovered: Array<{ y: number }>; spacing: { node: string; margin: object } | null }>(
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
    await send('track', { selected: null, hovered: null });
  });

  it('shows the element where it lands at once, and the selection’s outline and spacing go with it', async () => {
    // Selected on the page, and hovered in Layers (no pointer on the page): each outline is of the one copy shown.
    await send('track', { selected: d('a'), hovered: d('a') });
    expect((await lastRects()).selected[0].y).toBe(0);
    await moveA();
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    // The page's own element is hidden where it was, never taken out of the place its framework keeps it in.
    expect(await inFrame(`return doc.querySelector('#page > section[data-so-node="a"]').hasAttribute('data-so-move-hidden');`)).toBe(true);
    const rects = await lastRects();
    expect(rects.selected).toHaveLength(1);
    expect(rects.selected[0].y).toBe(100);
    expect(rects.hovered.map((r) => r.y)).toEqual([100]);
    // Measured on the copy: the hidden element has no spacing of its own to show.
    expect(rects.spacing).toMatchObject({ node: 'a', margin: { top: 0, bottom: 0 } });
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
    // Another move's word changes nothing about this one.
    await send('movePreview', { id: 'other', clear: true });
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    await send('movePreview', { id: `m${n}`, clear: true });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('keeps the move shown through a render of the old order, until the page has the save and still shows it there', async () => {
    await moveA();
    // Another change rendered the page before the move's: the move is shown again over it, before it is painted.
    expect(await render(['a', 'b', 'c'])).toEqual({ order: ['b', 'a*', 'c'], leftovers: 2 });
    await send('movePreview', { id: `m${n}`, handoff: revision + 1 });
    // Handed to a save the page has not got yet: no time runs out on it until the page has it.
    await page.waitForTimeout(1200);
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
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
    // The later revision there before the save's answer: the answer ends it.
    await moveA();
    await send('revision', { revision: revision + 5 });
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    await send('movePreview', { id: `m${n}`, handoff: revision + 3 });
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
    await send('track', { selected: null, hovered: d('c') });
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('c'), d('a'), d('b')] });
    expect(await shown('#page section')).toEqual(['c*', 'a', 'b']);
    // Hovered in Layers: the copy is outlined, never the element inside the hidden link.
    expect((await lastRects()).hovered.map((r) => r.y)).toEqual([0]);
    const copy = await inFrame(`
      const copy = doc.querySelector('[data-so-move-copy]');
      return {
        tag: copy.tagName,
        wrapper: doc.querySelector('#page > a.so-action:not([data-so-move-copy])').hasAttribute('data-so-move-hidden'),
        gradient: copy.querySelector('linearGradient').id,
        fill: copy.querySelector('rect').getAttribute('fill'),
        src: copy.querySelector('iframe').getAttribute('src'),
        // Its radio button keeps its name but is in the bridge's own form, so the page's own stays checked, and its button
        // and label are of its own dialog and control.
        radio: copy.querySelector('input').name + ' in ' + copy.querySelector('input').form.id.split('-').slice(0, 3).join('-'),
        // Radio buttons of two forms, each checked, stay two groups.
        groups: [...copy.querySelectorAll('input[name="plan"]')].map((r) => r.checked && !!r.form.hidden),
        checked: doc.querySelector('[data-so-move-hidden] input').checked,
        controls: copy.querySelector('button').getAttribute('aria-controls'),
        dialog: copy.querySelector('dialog').id,
        label: copy.querySelector('label').htmlFor
      };
    `);
    expect(copy).toEqual({
      tag: 'A',
      wrapper: true,
      gradient: 'g--so-move',
      fill: 'url(#g--so-move)',
      src: null,
      radio: 'pick in so-move-form',
      groups: [true, true],
      checked: true,
      controls: 'dlg--so-move',
      dialog: 'dlg--so-move',
      label: 'pickc--so-move'
    });
    await send('movePreview', { id: `m${n}`, clear: true });
    expect(await inFrame(`return doc.querySelectorAll('form[id^="so-move-form"]').length;`)).toBe(0);
  });

  it('lands beside the one card of another slot, outside that card’s link, and leaves with its own link', async () => {
    // k1 from the left slot to before k2 in the right: the two already follow each other on the page, but in other slots.
    const split = (slot: string) => ({ ctx: 'page:p', node: 'split', items: '', slot });
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('k1'), d('k2')], from: [], into: split('right'), out: split('left') });
    const cols = await inFrame(`
      const kids = (sel) => [...doc.querySelector(sel).children].map((el) =>
        el.tagName + (el.hasAttribute('data-so-move-copy') ? '*' : '') + (el.hasAttribute('data-so-move-hidden') ? '-' : '') + ':' + el.textContent);
      return { left: kids('.col.left'), right: kids('.col.right') };
    `);
    expect(cols).toEqual({ left: ['A-:k1'], right: ['A*:k1', 'A:k2'] });
  });

  it('lands in the slot the page shows when a component shows it in two layouts', async () => {
    await send('movePreview', {
      id: `m${++n}`,
      at: 0,
      to: [d('b')],
      from: [d('a'), d('c')],
      into: { ctx: 'page:p', node: 'dup', items: '', slot: 'body' },
      out: null
    });
    expect(await shown('.desk section')).toEqual(['b*']);
    expect(await inFrame(`return doc.querySelectorAll('.phone [data-so-move-copy]').length;`)).toBe(0);
    // Nearer the hidden one than the one shown, it still lands where it shows.
    await send('movePreview', {
      id: `m${++n}`,
      at: 0,
      to: [d('k4')],
      from: [],
      into: { ctx: 'page:p', node: 'dup', items: '', slot: 'body' },
      out: null
    });
    expect(await shown('.desk section')).toEqual(['k4*']);
    expect(await inFrame(`return doc.querySelectorAll('.phone [data-so-move-copy]').length;`)).toBe(0);
  });

  it('shows an element the page shows in two layouts once where it lands, both hidden where they were', async () => {
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('k3')], from: [], into: d('box'), out: null });
    expect(await shown('#box p')).toEqual(['k3*']);
    // Copied from the one the page shows, though the hidden one comes first.
    expect(await inFrame(`return doc.querySelector('#box [data-so-move-copy]').textContent;`)).toBe('k3 desk');
    expect(await shown('.resp p')).toEqual([]);
    // Placed once, not again on every pass over the page.
    await settle();
    expect(await inFrame(`return doc.querySelectorAll('[data-so-move-copy]').length;`)).toBe(1);
    expect(await leftovers()).toBe(4);
  });

  it('places the copy again when only where it lands is rendered again, and lets the page’s own order through', async () => {
    await send('movePreview', { id: `m${++n}`, at: 0, to: [d('b')], from: [d('a'), d('c')], into: d('box'), out: null });
    // The container it lands in rendered afresh, the copy with it; the hidden element is where it was.
    await inFrame(`doc.getElementById('box').replaceWith(doc.getElementById('box').cloneNode(false));`);
    await settle();
    expect(await shown('#box section')).toEqual(['b*']);
    await send('movePreview', { id: `m${n}`, clear: true });
    // A keyed list moving b ahead of the hidden a (past the anchor its framework keeps after it) shows the move itself:
    // the copy goes.
    await inFrame(`doc.querySelector('#page > section[data-so-node="a"]').after(doc.createComment('anchor'));`);
    await moveA();
    await inFrame(
      `const main = doc.getElementById('page'); main.insertBefore(main.querySelector('section[data-so-node="b"]'), main.firstChild);`
    );
    await settle();
    expect(await shown('#page section')).toEqual(['b', 'a', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('places the copy again when the page moves what is around it or shows the list in another row', async () => {
    await moveA();
    // A keyed list puts a new element between the copy and the one it stands before: the copy keeps to its place.
    await inFrame(
      `doc.querySelector('#page > a.so-action').insertAdjacentHTML('beforebegin', '<section data-so-ctx="page:p" data-so-node="d">D</section>');`
    );
    await settle();
    expect(await shown('#page section')).toEqual(['b', 'd', 'a*', 'c']);
    // A row added while the move shows gets its copy too.
    await send('movePreview', { id: `m${++n}`, at: 1, to: [d('y'), d('x')] });
    await inFrame(`doc.getElementById('rows').insertAdjacentHTML('beforeend', ${JSON.stringify(row('r3', ['x', 'y']))});`);
    await settle();
    expect(await shown('#rows li')).toEqual(['y', 'x*', 'y', 'x*', 'y', 'x*']);
  });

  it('keeps the copy through text rewritten beside it and a list rewritten around it', async () => {
    await moveA();
    // A clock beside the hidden element, its text replaced many times over: nothing the move placed has moved.
    await inFrame(`
      let t = doc.createTextNode('0');
      doc.querySelector('#page > section[data-so-node="a"]').after(t);
      for (let i = 1; i <= 30; i++) {
        const next = doc.createTextNode(String(i));
        t.replaceWith(next);
        t = next;
        await new Promise((r) => setTimeout(r));
      }
    `);
    expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    // Rendered twice where it lands, the list's own elements kept and the copy dropped: it is placed again each time.
    for (let i = 0; i < 2; i++) {
      await inFrame(
        `const main = doc.getElementById('page'); main.replaceChildren(...[...main.children].filter((el) => !el.hasAttribute('data-so-move-copy')));`
      );
      await settle();
      expect(await shown('#page section')).toEqual(['b', 'a*', 'c']);
    }
  });

  it('gives up on a page that takes the copy away, rather than put it back for ever', async () => {
    await inFrame(`
      window.taken = 0;
      window.keeper = new MutationObserver(() => {
        for (const el of doc.querySelectorAll('#page > [data-so-move-copy]')) (el.remove(), window.taken++);
      });
      window.keeper.observe(doc.getElementById('page'), { childList: true });
    `);
    await moveA();
    const taken = await inFrame<number>(`window.keeper.disconnect(); return window.taken;`);
    // Placed again twice, in case the page had rendered only where it lands, then left.
    expect(taken).toBe(3);
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('takes every copy and mark off the page, those its own script copied included, and ends on another page', async () => {
    await moveA();
    // A looping carousel copies what it shows, the bridge's copy and marks with it.
    await inFrame(`
      const box = doc.getElementById('box');
      box.append(doc.querySelector('[data-so-move-copy]').cloneNode(true), doc.querySelector('[data-so-move-hidden]').cloneNode(true));
    `);
    await settle();
    await send('movePreview', { id: `m${n}`, clear: true });
    expect(await leftovers()).toBe(0);

    // The carousel's copy of the page's own element stays its own: it goes before the next move.
    await inFrame(`doc.getElementById('box').replaceChildren();`);
    await moveA();
    expect(await leftovers()).toBe(2);
    // Another page arrives in place: the move shown on this one ends with it.
    await inFrame(`
      history.pushState({}, '', '/elsewhere');
      dispatchEvent(new Event('siteorigin:navigated'));
    `);
    await settle();
    expect(await leftovers()).toBe(0);
    await inFrame(`history.pushState({}, '', '/frame'); dispatchEvent(new Event('siteorigin:navigated'));`);

    // A carousel keeps the hidden element aside, out of the page, when the move ends: back in the page, it shows.
    await moveA();
    await inFrame(`window.aside = doc.createDocumentFragment(); window.aside.append(doc.querySelector('[data-so-move-hidden]'));`);
    await settle();
    await send('movePreview', { id: `m${n}`, clear: true });
    await inFrame(`doc.getElementById('page').prepend(window.aside);`);
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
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
