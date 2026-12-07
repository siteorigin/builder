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
const PAGE = `<main id="page"><section data-so-ctx="page:p" data-so-node="a">A</section><section data-so-ctx="page:p" data-so-node="b">B</section><a class="so-card-link so-action" href="#"><section data-so-ctx="page:p" data-so-node="c">C<span data-so-ctx="page:p" data-so-node="c1">inner</span><svg width="10" height="10"><defs><linearGradient id="g"></linearGradient></defs><rect width="10" height="10" fill="url(#g)"></rect></svg><input type="radio" name="pick" checked><button type="button" aria-controls="dlg">Peek</button><dialog id="dlg"></dialog></section></a></main>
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

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    await send('standIn', { id: `s${n}`, clear: true });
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
    const copy = await inFrame(`
      const copy = doc.querySelector('[data-so-stand-in]');
      return {
        tag: copy.tagName,
        inner: copy.querySelector('section').dataset.soNode,
        // The original's own element inside it is no element of the page's any more: found once, on the page.
        c1: doc.querySelectorAll('[data-so-node="c1"]').length,
        addressed: copy.querySelectorAll('[data-so-node]').length,
        gradient: copy.querySelector('linearGradient').id,
        radio: !!copy.querySelector('input').form?.hidden,
        checked: doc.querySelector('#page > a:not([data-so-stand-in]) input').checked,
        controls: copy.querySelector('button').getAttribute('aria-controls')
      };
    `);
    expect(copy).toEqual({
      tag: 'A',
      inner: 'c2',
      c1: 1,
      addressed: 1,
      gradient: 'g--so-move',
      radio: true,
      checked: true,
      controls: 'dlg--so-move'
    });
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
