/**
 * The page's side of an element inserted or duplicated (#4593), with the real preview bridge in a real browser frame:
 * the new element shows where it goes at once, as a stand-in built like it or copied from what the page shows, carrying
 * its own address so the selection's outline goes to it. A component with nothing to copy keeps its place quietly and
 * is marked by a bar only after 600 ms, moving nothing. Once the page renders the element itself, its stand-in goes in
 * the same task, so it never shows twice; a refused save, a revision that never shows it, Preview and another page take
 * stand-ins away.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
body{margin:0;font:16px/20px sans-serif}
section{display:block;height:100px;margin:0}
h2,p{display:block;height:40px;margin:0}
li{height:30px}
details{display:block;height:50px}
#box{min-height:10px}
</style></head><body><div id="root"></div>
<script type="module" src="/bridge.js"></script></body></html>`;

/** Sections a and b, and c inside the link an action wraps it in (Action.svelte), holding an element of its own (c1),
 *  a picture with a gradient, a radio button and a dialog's button; two rows of a list that repeats x and y; an empty
 *  container; a code placement with an empty slot; and an open disclosure. */
const PAGE = `<main id="page"><section data-so-ctx="page:p" data-so-node="a">A</section><section data-so-ctx="page:p" data-so-node="b">B</section><a class="so-card-link so-action" href="#"><section data-so-ctx="page:p" data-so-node="c" onmouseover="window.hovered = true">C<span data-so-ctx="page:p" data-so-node="c1">inner</span><svg width="10" height="10"><defs><linearGradient id="g"></linearGradient></defs><rect width="10" height="10" fill="url(#g)"></rect></svg><input type="radio" name="pick" checked><button type="button" aria-controls="dlg" onclick="window.clicked = true">Peek</button><dialog id="dlg"></dialog></section></a></main>
<div id="rows"><ul><li data-so-ctx="page:p" data-so-node="x" data-so-items="r1">x</li><li data-so-ctx="page:p" data-so-node="y" data-so-items="r1">y</li></ul><ul><li data-so-ctx="page:p" data-so-node="x" data-so-items="r2">x</li><li data-so-ctx="page:p" data-so-node="y" data-so-items="r2">y</li></ul></div>
<div id="box" data-so-ctx="page:p" data-so-node="box" data-so-empty-layout="Stack"></div>
<div style="display: contents" data-so-ctx="page:p" data-so-node="card" data-so-code="true"><div class="inner"><span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty="body" data-so-slot-ctx="page:p" data-so-slot-node="card"><strong>Body</strong></span></div></div>
<div id="faqs"><details open data-so-ctx="page:p" data-so-node="faq"><summary>Q</summary>A</details></div>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:800px;height:900px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload, navigationId) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', navigationId, type, payload }, '*');
</script>`;

const d = (node: string) => ({ ctx: 'page:p', node, items: '' });
const at = (node: string) => ({ ctx: 'page:p', node });
const heading = (node: string, text = 'New heading') => ({ tag: 'h2', desc: at(node), text });

describe.skipIf(!browserInstalled)('the page’s side of an element inserted or duplicated', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://stand-in.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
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
  /** What the page shows in `sel`, in order: each element's node, starred where it is a stand-in. */
  const SHOWN = `(sel) => [...doc.querySelectorAll(sel)].filter((el) => el.getClientRects().length).map((el) => el.dataset.soNode + (el.closest('[data-so-stand-in]') ? '*' : ''))`;
  const shown = (sel: string) => inFrame<string[]>(`return (${SHOWN})(${JSON.stringify(sel)});`);
  const leftovers = () =>
    inFrame<number>(
      `return doc.querySelectorAll('[data-so-stand-in], [data-so-stand-in-hidden], [data-so-stand-in-into], [data-so-stand-in-bar]').length;`
    );
  /** The page renders `html` itself after `afterSel` (as Svelte mounts it), and is read in the same task, after the
   *  page's observers have run and before anything is painted. */
  const render = (afterSel: string, html: string, read: string) =>
    inFrame<{ shown: string[]; standIns: number }>(`
      doc.querySelector(${JSON.stringify(afterSel)}).insertAdjacentHTML('afterend', ${JSON.stringify(html)});
      await new Promise((r) => queueMicrotask(r));
      return { shown: (${SHOWN})(${JSON.stringify(read)}), standIns: doc.querySelectorAll('[data-so-stand-in]').length };
    `);
  const lastRects = () =>
    page.evaluate<{ selected: Array<{ y: number; height: number }> }>(`window.replies.filter((m) => m.type === 'rects').at(-1).payload`);
  const height = () => inFrame<number>(`return doc.documentElement.scrollHeight;`);
  let n = 0;
  let revision = 0;
  /** A heading inserted between a and b. */
  const insertN = () =>
    send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('n'), to: [d('a'), d('n'), d('b'), d('c')], at: 1, into: null, el: heading('n') }]
    });

  /** The last batch the frame was told to take away: every batch of a test goes before the next, or one it left would
   *  stand in again on the page the next one renders. */
  let cleared = 0;
  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    for (; cleared < n;) await page.evaluate(`window.post('standIn', { id: 's${++cleared}', clear: true })`);
    await settle();
    await inFrame(`doc.getElementById('root').innerHTML = ${JSON.stringify(PAGE)};`);
    revision += 10;
    await send('revision', { revision });
    await send('track', { selected: null, hovered: null });
  });

  it('builds an inserted element where it goes at once, and the selection’s outline goes to it', async () => {
    // Selected as it is shown, before the page has a stand-in for it: the outline finds it once it is there.
    await send('track', { selected: d('n'), hovered: null });
    await insertN();
    expect(await shown('#page section, #page h2')).toEqual(['a', 'n*', 'b', 'c']);
    expect(await inFrame(`return doc.querySelector('h2[data-so-stand-in]').textContent;`)).toBe('New heading');
    const rects = await lastRects();
    expect(rects.selected).toHaveLength(1);
    expect(rects.selected[0]).toMatchObject({ y: 100, height: 40 });
  });

  it('gives way to the page’s own render of the element in the same task, so it never shows twice', async () => {
    await insertN();
    await send('standIn', { id: `s${n}`, handoff: revision + 1 });
    const made = await render('#page > section[data-so-node="a"]', '<h2 data-so-ctx="page:p" data-so-node="n">Heading</h2>', '#page h2');
    expect(made).toEqual({ shown: ['n'], standIns: 0 });
    // The revision that brought it, arriving after, finds nothing left to do.
    await send('revision', { revision: revision + 1 });
    expect(await leftovers()).toBe(0);
  });

  it('gives way to the render even when the save’s answer comes after it', async () => {
    await insertN();
    expect(await render('#page > section[data-so-node="a"]', '<h2 data-so-ctx="page:p" data-so-node="n">Heading</h2>', '#page h2')).toEqual(
      {
        shown: ['n'],
        standIns: 0
      }
    );
    await send('standIn', { id: `s${n}`, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await shown('#page h2')).toEqual(['n']);
    expect(await leftovers()).toBe(0);
  });

  it('takes the stand-in away when the save is refused, and only for its own change', async () => {
    await insertN();
    await send('standIn', { id: 'other', clear: true });
    expect(await shown('#page h2')).toEqual(['n*']);
    await send('standIn', { id: `s${n}`, clear: true });
    expect(await shown('#page section, #page h2')).toEqual(['a', 'b', 'c']);
    expect(await leftovers()).toBe(0);
  });

  it('takes it away when the page has the save and does not show the element within a moment, or a later revision arrives', async () => {
    await insertN();
    await send('standIn', { id: `s${n}`, handoff: revision + 1 });
    // Handed to a save the page has not got yet: no time runs out on it until the page has it.
    await page.waitForTimeout(1200);
    expect(await shown('#page h2')).toEqual(['n*']);
    await send('revision', { revision: revision + 1 });
    expect(await shown('#page h2')).toEqual(['n*']);
    await page.waitForTimeout(1200);
    expect(await leftovers()).toBe(0);
    // A later revision than the save's (an Undo) has the last word.
    await insertN();
    await send('standIn', { id: `s${n}`, handoff: revision + 2 });
    await send('revision', { revision: revision + 3 });
    expect(await leftovers()).toBe(0);
  });

  it('shows a second insert beside the first while both wait, each going as the page renders it', async () => {
    await insertN();
    const first = n;
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('m'), to: [d('b'), d('m'), d('c')], at: 1, into: null, el: heading('m', 'Second') }]
    });
    expect(await shown('#page section, #page h2')).toEqual(['a', 'n*', 'b', 'm*', 'c']);
    const made = await render(
      '#page > section[data-so-node="a"]',
      '<h2 data-so-ctx="page:p" data-so-node="n">Heading</h2>',
      '#page section, #page h2'
    );
    expect(made).toEqual({ shown: ['a', 'n', 'b', 'm*', 'c'], standIns: 1 });
    // The first change's word is about its own stand-in only.
    await send('standIn', { id: `s${first}`, clear: true });
    expect(await shown('#page h2')).toEqual(['n', 'm*']);
  });

  it('puts a stand-in back when the page renders its list again before the element (an earlier save arriving)', async () => {
    await insertN();
    // The page renders its sections afresh, without the new one yet: the stand-in is placed again before it is painted.
    const again = await inFrame<string[]>(`
      const main = doc.getElementById('page');
      const fresh = main.cloneNode(true);
      for (const el of fresh.querySelectorAll('[data-so-stand-in]')) el.remove();
      main.replaceWith(fresh);
      await new Promise((r) => queueMicrotask(r));
      return (${SHOWN})('#page section, #page h2');
    `);
    expect(again).toEqual(['a', 'n*', 'b', 'c']);
  });

  it('copies what the page shows of an element duplicated, its wrapper with it, and nothing in the copy keeps the original’s address', async () => {
    await send('track', { selected: d('c2'), hovered: null });
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('c2'), to: [d('a'), d('b'), d('c'), d('c2')], at: 3, into: null, clone: [d('c')] }]
    });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c', 'c2*']);
    const copy = await inFrame<Record<string, unknown>>(`
      const copy = doc.querySelector('[data-so-stand-in]');
      return {
        tag: copy.tagName,
        inner: copy.querySelector('section').dataset.soNode,
        // The original's own element inside it is no element of the page's any more: found once, on the page.
        c1: doc.querySelectorAll('[data-so-node="c1"]').length,
        addressed: copy.querySelectorAll('[data-so-node]').length,
        gradient: copy.querySelector('linearGradient').id,
        fill: copy.querySelector('rect').getAttribute('fill'),
        radio: !!copy.querySelector('input').form?.hidden,
        checked: doc.querySelector('#page > a:not([data-so-stand-in]) input').checked,
        controls: copy.querySelector('button').getAttribute('aria-controls'),
        handler: copy.querySelector('button').hasAttribute('onclick') || copy.querySelector('section').hasAttribute('onmouseover')
      };
    `);
    expect(copy).toMatchObject({ tag: 'A', inner: 'c2', c1: 1, addressed: 1, radio: true, checked: true, handler: false });
    // The copy's ids are its own, and what in it names them names its own.
    const own = String(copy.gradient).match(/^g(--so-stand-in-\d+)$/)?.[1];
    expect(own).toBeTruthy();
    expect(copy).toMatchObject({ fill: `url(#g${own})`, controls: `dlg${own}` });
    expect((await lastRects()).selected[0].y).toBe(300);
    await send('standIn', { id: `s${n}`, clear: true });
    expect(await leftovers()).toBe(0);
    // The hidden form the copy's radio button was in goes with it.
    expect(await inFrame(`return doc.querySelectorAll('form[hidden]').length;`)).toBe(0);
  });

  it('keeps copies made together in their order, each beside the one before it', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('b2'), to: [d('a'), d('b'), d('c'), d('a2'), d('b2')], at: 4, into: null, clone: [d('b')] },
        { desc: d('a2'), to: [d('a'), d('b'), d('c'), d('a2'), d('b2')], at: 3, into: null, clone: [d('a')] }
      ]
    });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c', 'a2*', 'b2*']);
  });

  it('copies nothing open: its place is kept quietly, moving nothing, and marked by a bar only after 600 ms', async () => {
    const before = await height();
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('faq2'), to: [d('faq'), d('faq2')], at: 1, into: null, clone: [d('faq')] }]
    });
    expect(await shown('#faqs details')).toEqual(['faq']);
    expect(await inFrame(`return doc.querySelectorAll('[data-so-stand-in], [data-so-stand-in-bar]').length;`)).toBe(0);
    expect(await height()).toBe(before);
    await page.waitForTimeout(700);
    const bar = await inFrame<{ top: number; height: number; label: string } | null>(`
      const bar = doc.querySelector('[data-so-stand-in-bar]');
      const faq = doc.querySelector('[data-so-node="faq"]').getBoundingClientRect();
      return bar ? { top: Math.round(bar.getBoundingClientRect().top - faq.bottom), height: bar.getBoundingClientRect().height, label: bar.textContent } : null;
    `);
    // Where the component goes, below the one before it: unlabelled, and over the page rather than in it.
    expect(bar).toEqual({ top: -2, height: 4, label: '' });
    expect(await height()).toBe(before);
    // The page renders the component: the bar goes in the same task.
    const made = await render(
      '[data-so-node="faq"]',
      '<details data-so-ctx="page:p" data-so-node="faq2"><summary>Q2</summary></details>',
      '#faqs details'
    );
    expect(made.shown).toEqual(['faq', 'faq2']);
    expect(await leftovers()).toBe(0);
  });

  it('keeps the place of a component with nothing to copy, and a stand-in it cannot build, without a stand-in', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('k'), to: [d('a'), d('k'), d('b')], at: 1, into: null },
        { desc: d('m'), to: [d('b'), d('m'), d('c')], at: 1, into: null, el: { tag: 'script', desc: at('m'), text: 'alert(1)' } }
      ]
    });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c']);
    expect(await inFrame(`return doc.querySelectorAll('script[data-so-ctx], [data-so-stand-in]').length;`)).toBe(0);
    await page.waitForTimeout(700);
    expect(await inFrame(`return doc.querySelectorAll('[data-so-stand-in-bar]').length;`)).toBe(2);
    await send('standIn', { id: `s${n}`, clear: true });
    expect(await leftovers()).toBe(0);
  });

  it('shows an element inserted in a repeated list in every row, each going as its own row renders it', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('z'), to: [d('x'), d('z'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z'), text: 'z' } }]
    });
    expect(await shown('#rows li')).toEqual(['x', 'z*', 'y', 'x', 'z*', 'y']);
    expect(await inFrame(`return [...doc.querySelectorAll('[data-so-stand-in]')].map((s) => s.dataset.soItems);`)).toEqual(['r1', 'r2']);
    // The first row renders it before the second: the second keeps its stand-in.
    const first = await render(
      '#rows li[data-so-node="x"][data-so-items="r1"]',
      '<li data-so-ctx="page:p" data-so-node="z" data-so-items="r1">z</li>',
      '#rows li'
    );
    expect(first).toEqual({ shown: ['x', 'z', 'y', 'x', 'z*', 'y'], standIns: 1 });
    const second = await render(
      '#rows li[data-so-node="x"][data-so-items="r2"]',
      '<li data-so-ctx="page:p" data-so-node="z" data-so-items="r2">z</li>',
      '#rows li'
    );
    expect(second).toEqual({ shown: ['x', 'z', 'y', 'x', 'z', 'y'], standIns: 0 });
    expect(await leftovers()).toBe(0);
  });

  it('stands in for an empty slot’s placeholder and an empty container’s frame, which come back when the save is refused', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('t'), to: [d('t')], at: 0, into: { ...d('card'), slot: 'body' }, el: { tag: 'p', desc: at('t'), text: 'Text' } },
        { desc: d('u'), to: [d('u')], at: 0, into: d('box'), el: { tag: 'div', desc: at('u'), attrs: { 'data-so-empty-layout': 'Stack' } } }
      ]
    });
    const state = () =>
      inFrame(`return {
        mark: doc.querySelector('[data-so-slot-empty]').getClientRects().length,
        text: doc.querySelector('.inner > p[data-so-stand-in]')?.dataset.soNode ?? null,
        framed: getComputedStyle(doc.getElementById('box'), '::before').content !== 'none',
        inBox: doc.querySelector('#box > [data-so-stand-in]')?.dataset.soNode ?? null
      };`);
    expect(await state()).toEqual({ mark: 0, text: 't', framed: false, inBox: 'u' });
    await send('standIn', { id: `s${n}`, clear: true });
    expect(await state()).toEqual({ mark: 1, text: null, framed: true, inBox: null });
    expect(await leftovers()).toBe(0);
  });

  it('tells the editor which of a change’s elements it shows at once', async () => {
    const before = await page.evaluate<number>(`window.replies.length`);
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('k'), to: [d('a'), d('k'), d('b')], at: 1, into: null },
        { desc: d('n'), to: [d('b'), d('n'), d('c')], at: 1, into: null, el: heading('n') }
      ]
    });
    const said = await page.evaluate<Array<{ id: string; shown: number[] }>>(
      `window.replies.slice(${before}).filter((m) => m.type === 'standInShown').map((m) => m.payload)`
    );
    // The heading shows; the component with nothing to copy only has its place kept.
    expect(said).toEqual([{ id: `s${n}`, shown: [1] }]);
  });

  it('tells the editor a change is gone when the page takes it away itself, never when the page shows its element', async () => {
    const from = await page.evaluate<number>(`window.replies.length`);
    const ended = () =>
      page.evaluate<string[]>(
        `window.replies.slice(${from}).filter((m) => m.type === 'standInShown' && m.payload.ended).map((m) => m.payload.id)`
      );
    await insertN();
    await render('#page > section[data-so-node="a"]', '<h2 data-so-ctx="page:p" data-so-node="n">Heading</h2>', '#page h2');
    expect(await ended()).toEqual([]);
    // The page renders again with nowhere for it, and the element nowhere: it is gone for good.
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('q'), to: [d('a'), d('q'), d('b')], at: 1, into: null, el: heading('q') },
        // Another of the same change, still shown in a list the page does not render again: said at once all the same.
        { desc: d('z2'), to: [d('x'), d('z2'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z2'), text: 'z2' } }
      ]
    });
    const lost = `s${n}`;
    await inFrame(`doc.getElementById('page').innerHTML = ''; await new Promise((r) => queueMicrotask(r));`);
    await settle();
    expect(await ended()).toEqual([lost]);
    expect(await shown('#rows li')).toContain('z2*');
    await send('standIn', { id: lost, clear: true });
    // The page renders the element itself somewhere else, and nothing where its stand-in was: not gone.
    await inFrame(
      `doc.getElementById('page').innerHTML = '<section data-so-ctx="page:p" data-so-node="a">A</section><section data-so-ctx="page:p" data-so-node="b">B</section>';`
    );
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('e'), to: [d('a'), d('e'), d('b')], at: 1, into: null, el: heading('e') }]
    });
    await inFrame(`
      doc.getElementById('faqs').insertAdjacentHTML('beforeend', '<h2 data-so-ctx="page:p" data-so-node="e">E</h2>');
      doc.getElementById('page').innerHTML = '';
      await new Promise((r) => queueMicrotask(r));
    `);
    await settle();
    expect(await ended()).toEqual([lost]);
    // Preview takes the rest away, and says so.
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('z'), to: [d('x'), d('z'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z'), text: 'z' } }]
    });
    await send('mode', { mode: 'preview' });
    expect(await ended()).toEqual([lost, `s${n}`]);
  });

  it('gives two copies of one element shown at once ids of their own', async () => {
    const copyOfC = (node: string) => ({ desc: d(node), to: [d('a'), d('b'), d('c'), d(node)], at: 3, into: null, clone: [d('c')] });
    await send('standIn', { id: `s${++n}`, entries: [copyOfC('c2')] });
    await send('standIn', { id: `s${++n}`, entries: [copyOfC('c3')] });
    // Two in one change, as a group duplicated together.
    const list = [d('a'), d('b'), d('c'), d('c4'), d('c5')];
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('c4'), to: list, at: 3, into: null, clone: [d('c')] },
        { desc: d('c5'), to: list, at: 4, into: null, clone: [d('c')] }
      ]
    });
    const ids = await inFrame<string[]>(`return [...doc.querySelectorAll('[data-so-stand-in] linearGradient')].map((g) => g.id);`);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  it('puts the first section of a page with nothing on it in the page’s <main>', async () => {
    await inFrame(`doc.getElementById('root').innerHTML = '<main id="main"></main>';`);
    const sec = { ctx: 'page:p|s1', node: 'root', items: '' };
    await send('track', { selected: d('h1'), hovered: null });
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        {
          desc: sec,
          to: [sec],
          at: 0,
          into: null,
          el: { tag: 'section', desc: { ctx: sec.ctx, node: sec.node }, children: [heading('h1')] }
        }
      ]
    });
    expect(await inFrame(`return doc.querySelector('main > section[data-so-stand-in] > h2')?.dataset.soNode ?? null;`)).toBe('h1');
    expect((await lastRects()).selected).toHaveLength(1);
    const made = await inFrame<number>(`
      doc.getElementById('main').insertAdjacentHTML('beforeend', '<section data-so-ctx="page:p|s1" data-so-node="root"><h2 data-so-ctx="page:p" data-so-node="h1">New heading</h2></section>');
      await new Promise((r) => queueMicrotask(r));
      return doc.querySelectorAll('[data-so-stand-in]').length;
    `);
    expect(made).toBe(0);
  });

  it('shows an element in each row by what that row shows beside it, a row without the element after it by the one before', async () => {
    await inFrame(
      `doc.getElementById('rows').innerHTML = '<ul><li data-so-ctx="page:p" data-so-node="x" data-so-items="r1">x</li><li data-so-ctx="page:p" data-so-node="y" data-so-items="r1">y</li></ul><ul><li data-so-ctx="page:p" data-so-node="x" data-so-items="r2">x</li></ul>';`
    );
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('z'), to: [d('x'), d('z'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z'), text: 'z' } }]
    });
    expect(await shown('#rows li')).toEqual(['x', 'z*', 'y', 'x', 'z*']);
  });

  it('keeps the stand-in of a layout the page has not rendered the element in yet when another layout of the same list has', async () => {
    // A phone and a desktop layout of one list: the same rows, in places of their own.
    await inFrame(
      `doc.getElementById('rows').innerHTML = '<ul id="desk"><li data-so-ctx="page:p" data-so-node="x">x</li><li data-so-ctx="page:p" data-so-node="y">y</li></ul><ul id="phone"><li data-so-ctx="page:p" data-so-node="x">x</li><li data-so-ctx="page:p" data-so-node="y">y</li></ul>';`
    );
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('z'), to: [d('x'), d('z'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z'), text: 'z' } }]
    });
    const made = await render('#phone > li[data-so-node="x"]', '<li data-so-ctx="page:p" data-so-node="z">z</li>', '#rows li');
    expect(made).toEqual({ shown: ['x', 'z*', 'y', 'x', 'z', 'y'], standIns: 1 });
  });

  it('shows a row the page renders again without the element yet, after another row has it', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('z'), to: [d('x'), d('z'), d('y')], at: 1, into: null, el: { tag: 'li', desc: at('z'), text: 'z' } }]
    });
    await render(
      '#rows li[data-so-node="x"][data-so-items="r1"]',
      '<li data-so-ctx="page:p" data-so-node="z" data-so-items="r1">z</li>',
      '#rows li'
    );
    const again = await inFrame<string[]>(`
      const second = doc.querySelectorAll('#rows ul')[1];
      const fresh = second.cloneNode(true);
      for (const el of fresh.querySelectorAll('[data-so-stand-in]')) el.remove();
      second.replaceWith(fresh);
      await new Promise((r) => queueMicrotask(r));
      return (${SHOWN})('#rows li');
    `);
    expect(again).toEqual(['x', 'z', 'y', 'x', 'z*', 'y']);
  });

  it('keeps an empty slot’s placeholder hidden while a stand-in of another change still shows there', async () => {
    const into = { ...d('card'), slot: 'body' };
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('t'), to: [d('t')], at: 0, into, el: { tag: 'p', desc: at('t'), text: 'One' } }]
    });
    const first = n;
    await send('standIn', {
      id: `s${++n}`,
      entries: [{ desc: d('v'), to: [d('v')], at: 0, into, el: { tag: 'p', desc: at('v'), text: 'Two' } }]
    });
    const mark = () => inFrame<number>(`return doc.querySelector('[data-so-slot-empty]').getClientRects().length;`);
    expect(await mark()).toBe(0);
    const second = n;
    // A third change, elsewhere, still shown when both are taken away.
    await insertN();
    await send('standIn', { id: `s${first}`, clear: true });
    expect(await mark()).toBe(0);
    await send('standIn', { id: `s${second}`, clear: true });
    expect(await mark()).toBe(1);
  });

  it('never copies an element of the page’s own script, defined yet or not: its place is kept, and the script is not started again', async () => {
    const started = await inFrame<number>(`
      if (!customElements.get('so-widget'))
        customElements.define('so-widget', class extends HTMLElement { connectedCallback() { window.widgets = (window.widgets || 0) + 1; } });
      window.widgets = 0;
      doc.getElementById('page').insertAdjacentHTML('beforeend',
        '<section data-so-ctx="page:p" data-so-node="w"><div><p><so-widget>W</so-widget></p></div></section>' +
        '<section data-so-ctx="page:p" data-so-node="u"><so-later>L</so-later></section>' +
        '<section data-so-ctx="page:p" data-so-node="v"><button is="so-fancy">B</button></section>' +
        '<so-card data-so-ctx="page:p" data-so-node="t">T</so-card>');
      return window.widgets;
    `);
    expect(started).toBe(1);
    const list = [d('w'), d('w2'), d('u'), d('u2'), d('v'), d('v2'), d('t'), d('t2')];
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        { desc: d('w2'), to: list, at: 1, into: null, clone: [d('w')] },
        { desc: d('u2'), to: list, at: 3, into: null, clone: [d('u')] },
        { desc: d('v2'), to: list, at: 5, into: null, clone: [d('v')] },
        { desc: d('t2'), to: list, at: 7, into: null, clone: [d('t')] }
      ]
    });
    expect(await inFrame(`return { standIns: doc.querySelectorAll('[data-so-stand-in]').length, widgets: window.widgets };`)).toEqual({
      standIns: 0,
      widgets: 1
    });
  });

  it('copies a form whose controls are named as the form’s own properties', async () => {
    await inFrame(`doc.getElementById('page').insertAdjacentHTML('beforeend',
      '<section data-so-ctx="page:p" data-so-node="f"><form id="sign" onsubmit="window.sent = true"><input name="attributes"><input name="id"><input name="removeAttribute"></form></section>' +
      '<form data-so-ctx="page:p" data-so-node="g"><input name="setAttribute"><input name="removeAttribute"><input name="getAttribute"><input name="hasAttribute"><input name="attributes"></form>' +
      '<form id="holds"><input name="insertBefore"><p data-so-ctx="page:p" data-so-node="h">H</p></form>');`);
    await send('standIn', { id: `s${++n}`, entries: [{ desc: d('f2'), to: [d('f'), d('f2')], at: 1, into: null, clone: [d('f')] }] });
    expect(await shown('#page section')).toEqual(['a', 'b', 'c', 'f', 'f2*']);
    expect(await inFrame(`return doc.querySelector('[data-so-stand-in] form').getAttribute('id');`)).toMatch(/^sign--so-stand-in-\d+$/);
    expect(await inFrame(`return doc.querySelector('[data-so-stand-in] form').hasAttribute('onsubmit');`)).toBe(false);
    // The addressed element itself a form: the copy takes the new one's address all the same.
    await send('standIn', { id: `s${++n}`, entries: [{ desc: d('g2'), to: [d('g'), d('g2')], at: 1, into: null, clone: [d('g')] }] });
    expect(await inFrame(`return [...doc.querySelectorAll('form[data-so-stand-in]')].map((f) => f.dataset.soNode);`)).toEqual(['g2']);
    // One put in a form that hides how elements go into it.
    await send('standIn', { id: `s${++n}`, entries: [{ desc: d('h2'), to: [d('h'), d('h2')], at: 1, into: null, clone: [d('h')] }] });
    expect(
      await inFrame(
        `return [...doc.querySelectorAll('#holds > p')].map((p) => p.dataset.soNode + (p.hasAttribute('data-so-stand-in') ? '*' : ''));`
      )
    ).toEqual(['h', 'h2*']);
  });

  it('gives a built stand-in the styles the page will have for it, which go with it, and draws an icon as the page does', async () => {
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        {
          desc: d('n'),
          to: [d('a'), d('n'), d('b')],
          at: 1,
          into: null,
          el: { tag: 'h2', desc: at('n'), cls: ['so-n-n'], text: 'Styled' },
          css: '.so-n-n { color: rgb(1, 2, 3); letter-spacing: 3px; }'
        },
        {
          desc: d('i'),
          to: [d('b'), d('i'), d('c')],
          at: 1,
          into: null,
          el: {
            tag: 'svg',
            desc: at('i'),
            cls: ['so-icon'],
            glyph: 'icon',
            icon: [
              ['path', { d: 'M5 12h14', onload: 'x()' }],
              ['script', {}]
            ]
          }
        }
      ]
    });
    const look = () =>
      inFrame(`
        const h = doc.querySelector('h2[data-so-stand-in]');
        const icon = doc.querySelector('svg[data-so-stand-in]');
        return {
          color: h ? getComputedStyle(h).color : null,
          drawn: icon ? [...icon.children].map((c) => c.localName + ':' + [...c.attributes].map((a) => a.name).join(',')) : null,
          sheets: doc.querySelectorAll('style[data-so-stand-in-css]').length
        };
      `);
    expect(await look()).toEqual({ color: 'rgb(1, 2, 3)', drawn: ['path:d'], sheets: 1 });
    const first = n;
    await send('standIn', {
      id: `s${++n}`,
      entries: [
        {
          desc: d('m'),
          to: [d('a'), d('m')],
          at: 1,
          into: null,
          el: { tag: 'p', desc: at('m'), cls: ['so-n-m'], text: 'Other' },
          css: '.so-n-m { color: rgb(4, 5, 6); }'
        }
      ]
    });
    const other = () => inFrame(`return getComputedStyle(doc.querySelector('p[data-so-stand-in]')).color;`);
    expect(await other()).toBe('rgb(4, 5, 6)');
    // The first change taken away: its styles go, the other's stay.
    await send('standIn', { id: `s${first}`, clear: true });
    expect(await look()).toEqual({ color: null, drawn: null, sheets: 1 });
    expect(await other()).toBe('rgb(4, 5, 6)');
    await send('standIn', { id: `s${n}`, clear: true });
    expect(await inFrame(`return doc.querySelectorAll('style[data-so-stand-in-css]').length;`)).toBe(0);
  });

  it('puts the element built in a copy of a Section the page shows, in place of what that one holds', async () => {
    await inFrame(`doc.getElementById('page').insertAdjacentHTML('beforeend',
      '<section class="sec" data-so-ctx="page:p|s1" data-so-node="root"><div class="inner"><p data-so-ctx="page:p" data-so-node="k1">one</p><a class="so-action" href="#"><p data-so-ctx="page:p" data-so-node="k2">two</p></a></div></section>' +
      '<section class="sec" data-so-ctx="page:p|s2" data-so-node="root"><div class="inner"><span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty="content" data-so-slot-ctx="page:p" data-so-slot-node="s2">Content</span></div></section>');`);
    const s1 = { ctx: 'page:p|s1', node: 'root', items: '' };
    const s2 = { ctx: 'page:p|s2', node: 'root', items: '' };
    const s9 = { ctx: 'page:p|s9', node: 'root', items: '' };
    const show = (shell: unknown[]) =>
      send('standIn', {
        id: `s${++n}`,
        entries: [
          {
            desc: s9,
            to: [s1, s2, s9],
            at: 2,
            into: null,
            el: { tag: 'section', desc: { ctx: s9.ctx, node: s9.node }, children: [heading('h9')] },
            shell
          }
        ]
      });
    const copy = () =>
      inFrame(`
        const c = doc.querySelector('[data-so-stand-in]');
        return c && { cls: c.className, ctx: c.dataset.soCtx, inner: [...(c.querySelector('.inner') ?? c).children].map((k) => k.localName + ':' + (k.dataset.soNode ?? '')) };
      `);
    await show([{ desc: s1, kids: [d('k1'), d('k2')], slot: { ctx: 'page:p', node: 's1', slot: 'content' } }]);
    expect(await copy()).toEqual({ cls: 'sec', ctx: 'page:p|s9', inner: ['h2:h9'] });
    await send('standIn', { id: `s${n}`, clear: true });
    // One that holds nothing: its slot's placeholder goes from the copy.
    await show([{ desc: s2, kids: [], slot: { ctx: 'page:p', node: 's2', slot: 'content' } }]);
    expect(await copy()).toEqual({ cls: 'sec', ctx: 'page:p|s9', inner: ['h2:h9'] });
    await send('standIn', { id: `s${n}`, clear: true });
    // One holding a list, whose rows are no element of its own to take out: not copied, the Section built plain.
    await inFrame(`doc.getElementById('page').insertAdjacentHTML('beforeend',
      '<section class="sec" data-so-ctx="page:p|s3" data-so-node="root"><div class="inner"><p data-so-ctx="page:p" data-so-node="k3">three</p><p data-so-ctx="page:p" data-so-node="row" data-so-items="r1">row</p></div></section>');`);
    const s3 = { ctx: 'page:p|s3', node: 'root', items: '' };
    await show([{ desc: s3, kids: [d('k3'), d('list')], slot: { ctx: 'page:p', node: 's3', slot: 'content' } }]);
    expect(await copy()).toEqual({ cls: '', ctx: 'page:p|s9', inner: ['h2:h9'] });
  });

  it('shows nothing in Preview or on a page the frame has left, and Preview takes stand-ins away', async () => {
    await insertN();
    await send('mode', { mode: 'preview' });
    expect(await leftovers()).toBe(0);
    await send('standIn', { id: `s${++n}`, entries: [{ desc: d('n'), to: [d('a'), d('n')], at: 1, into: null, el: heading('n') }] });
    expect(await leftovers()).toBe(0);
    await send('mode', { mode: 'edit' });
    await send(
      'standIn',
      { id: `s${++n}`, entries: [{ desc: d('n'), to: [d('a'), d('n')], at: 1, into: null, el: heading('n') }] },
      'gone.1'
    );
    expect(await leftovers()).toBe(0);
  });
});
