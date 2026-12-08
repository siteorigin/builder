/**
 * The page's side of an element deleted on the canvas (#4506), with the real preview bridge in a real browser frame:
 * the page's own elements for it are taken out at once, in every row, so the rules that read an element's place among
 * its siblings (the last item's trimmed spacing, a divider between two) show the page as it will be; a container left
 * empty is framed as the page frames one. Once the page renders the change itself nothing of the deletion is left; a
 * refused save, a save that never arrives, Preview and a build error put each element back, the very element, where it
 * was.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
body{margin:0;font:16px/20px sans-serif}
ul{margin:0;padding:0;list-style:none}
li{display:block;height:30px;margin-bottom:10px}
li:last-child{margin-bottom:0}
li + li{border-top:2px solid red}
.stack{display:flex;flex-direction:column}
[data-so-empty-layout]::before{content:attr(data-so-empty-layout);display:block;min-height:72px}
</style></head><body><div id="root"></div>
<script type="module" src="/bridge.js"></script></body></html>`;

/** An item; in a list's row, holding an element of the row's own inside it. */
const li = (n: string, items = '') =>
  items
    ? `<li data-so-ctx="page:p" data-so-node="${n}" data-so-items="${items}">${n}${items}<em data-so-ctx="page:p" data-so-node="${n}e" data-so-items="${items}">e</em></li>`
    : `<li data-so-ctx="page:p" data-so-node="${n}">${n}</li>`;
const list = (order: string[]) => `<ul id="list">${order.map((n) => li(n)).join('')}</ul>`;
const rows = (order: string[]) =>
  `<div id="rows">${['r1', 'r2'].map((r) => `<ul class="row">${order.map((n) => li(n, r)).join('')}</ul>`).join('')}</div>`;
const PAGE = `${list(['a', 'b', 'c'])}${rows(['x', 'y'])}
<div id="box" class="stack" data-so-ctx="page:p" data-so-node="box"><p data-so-ctx="page:p" data-so-node="only">only</p></div>
<div id="cards"><a class="so-card-link so-action" href="#"><div data-so-ctx="page:p" data-so-node="card">card</div></a><p data-so-ctx="page:p" data-so-node="after">after</p></div>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:800px;height:900px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload, navigationId) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', navigationId, type, payload }, '*');
</script>`;

const d = (node: string) => ({ ctx: 'page:p', node });

async function open(browser: Browser, clock = false): Promise<Page> {
  const page = await browser.newPage();
  const origin = 'http://delete.test';
  await page.route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
    if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
    return route.fulfill({ contentType: 'text/html', body: HOST });
  });
  if (clock) await page.clock.install();
  await page.goto(`${origin}/`);
  await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`, undefined, { polling: 50 });
  return page;
}

describe.skipIf(!browserInstalled)('the page’s side of an element deleted on the canvas', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await open(browser);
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
  /** What the page has of a list, in order: each element's node and row. */
  const nodes = (sel: string) =>
    inFrame<string[]>(
      `return [...doc.querySelectorAll(${JSON.stringify(sel)})].map((el) => el.dataset.soNode + (el.dataset.soItems || ''));`
    );
  /** Each item's bottom margin and top border, as the page's rules give them. */
  const spacing = (sel: string) =>
    inFrame<string[]>(
      `return [...doc.querySelectorAll(${JSON.stringify(sel)})].map((el) => getComputedStyle(el).marginBottom + ' ' + getComputedStyle(el).borderTopWidth);`
    );
  const marks = () =>
    inFrame<number>(`
      const it = doc.createNodeIterator(doc.body, NodeFilter.SHOW_COMMENT);
      let n = 0;
      while (it.nextNode()) if (it.referenceNode.data === 'so-deleted') n++;
      return n;
    `);
  const lastRects = () =>
    page.evaluate<{ selected: Array<{ y: number }> }>(`window.replies.filter((m) => m.type === 'rects').at(-1).payload`);
  let n = 0;
  const del = (descs: Array<{ ctx: string; node: string; edge?: true }>, empty: unknown[] = []) =>
    send('deletePreview', { id: `d${++n}`, descs, empty });
  let revision = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    await send('deletePreview', { id: `d${n}`, clear: true });
    await inFrame(`doc.getElementById('root').innerHTML = ${JSON.stringify(PAGE)};`);
    revision += 10;
    await send('revision', { revision });
    await send('track', { selected: null, hovered: null });
  });

  it('takes the element out in the task its word arrives, so the rules about its siblings change at once', async () => {
    expect(await spacing('#list li')).toEqual(['10px 0px', '10px 2px', '0px 2px']);
    // Read in the very task the message is handled, before any frame is drawn.
    const now = await inFrame<{ order: string[]; spacing: string[] }>(`
      const done = new Promise((r) => addEventListener('message', () => queueMicrotask(r), { once: true }));
      parent.post('deletePreview', { id: 'now', descs: [{ ctx: 'page:p', node: 'c' }], empty: [] });
      await done;
      const out = { order: [...doc.querySelectorAll('#list li')].map((el) => el.dataset.soNode), spacing: [...doc.querySelectorAll('#list li')].map((el) => getComputedStyle(el).marginBottom) };
      parent.post('deletePreview', { id: 'now', clear: true });
      return out;
    `);
    expect(now).toEqual({ order: ['a', 'b'], spacing: ['10px', '0px'] });
    await settle();
    // Taken out, never hidden: b is the last item now, its spacing trimmed; and a comment keeps c's place.
    await del([d('c')]);
    expect(await nodes('#list li')).toEqual(['a', 'b']);
    expect(await spacing('#list li')).toEqual(['10px 0px', '0px 2px']);
    expect(await marks()).toBe(1);
  });

  it('takes an element in a list’s row out of every row, and hides one at a row’s top level in its place', async () => {
    // Inside a row's own element: taken out of each row.
    await del([d('xe')]);
    expect(await nodes('#rows em')).toEqual(['yer1', 'yer2']);
    expect(await marks()).toBe(2);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#rows em')).toEqual(['xer1', 'yer1', 'xer2', 'yer2']);
    // At a row's top level, where Svelte keeps each row's ends: hidden in place in every row, and its outline goes.
    await send('track', { selected: { ...d('x'), items: 'r1' }, hovered: null });
    expect((await lastRects()).selected).toHaveLength(1);
    await del([{ ...d('x'), edge: true }]);
    const shownRows = () =>
      inFrame<string[]>(
        `return [...doc.querySelectorAll('#rows li')].filter((el) => el.getClientRects().length).map((el) => el.dataset.soNode + el.dataset.soItems);`
      );
    expect(await shownRows()).toEqual(['yr1', 'yr2']);
    expect(await nodes('#rows li')).toEqual(['xr1', 'yr1', 'xr2', 'yr2']);
    expect(await marks()).toBe(0);
    expect((await lastRects()).selected).toHaveLength(0);
    // Taken out again by nothing: the hidden element is the deletion's already.
    await inFrame(`doc.getElementById('rows').append(doc.createElement('span'));`);
    await settle();
    expect(await shownRows()).toEqual(['yr1', 'yr2']);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await shownRows()).toEqual(['xr1', 'yr1', 'xr2', 'yr2']);
    expect(await inFrame(`return doc.querySelectorAll('[data-so-delete-hidden]').length;`)).toBe(0);
  });

  it('takes a wrapped element out with its link, and one inside another goes with it', async () => {
    await del([d('card'), d('box'), d('only')]);
    expect(await inFrame(`return doc.getElementById('cards').innerHTML;`)).toBe(
      '<!--so-deleted--><p data-so-ctx="page:p" data-so-node="after">after</p>'
    );
    expect(await inFrame(`return !!doc.getElementById('box');`)).toBe(false);
    // Two outermost elements, two comments.
    expect(await marks()).toBe(2);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await inFrame(`return doc.getElementById('cards').firstElementChild.className;`)).toBe('so-card-link so-action');
    expect(await nodes('#box p')).toEqual(['only']);
    expect(await marks()).toBe(0);
  });

  it('frames a container it leaves empty as the page will, and takes the frame off when it puts the element back', async () => {
    const height = () => inFrame<number>(`return doc.getElementById('box').getBoundingClientRect().height;`);
    const before = await height();
    await del([d('only')], [{ ...d('box'), label: 'Stack' }]);
    expect(await inFrame(`return doc.getElementById('box').getAttribute('data-so-empty-layout');`)).toBe('Stack');
    expect(await height()).toBe(72);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await inFrame(`return doc.getElementById('box').hasAttribute('data-so-empty-layout');`)).toBe(false);
    expect(await height()).toBe(before);
  });

  it('leaves nothing once the page renders the change, whichever of the save’s answer and the render comes first', async () => {
    await del([d('b')]);
    // The page renders the change, as Svelte replaces its route: the comment goes with what it replaces.
    await inFrame(
      `doc.getElementById('list').replaceWith(Object.assign(doc.createElement('div'), { innerHTML: ${JSON.stringify(list(['a', 'c']))} }).firstChild);`
    );
    await send('deletePreview', { id: `d${n}`, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    expect(await nodes('#list li')).toEqual(['a', 'c']);
    expect(await marks()).toBe(0);

    // The answer first, then the render, which leaves the comment where it was (one element alone is all Svelte walks).
    revision += 1;
    await del([d('a')]);
    await send('deletePreview', { id: `d${n}`, handoff: revision + 1 });
    expect(await nodes('#list li')).toEqual(['c']);
    await send('revision', { revision: revision + 1 });
    expect(await nodes('#list li')).toEqual(['c']);
    expect(await marks()).toBe(0);
    // Nothing comes back later.
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#list li')).toEqual(['c']);
  });

  it('puts the very element back where it was when the save is refused, though the page changed around it', async () => {
    await inFrame(`doc.querySelector('#list [data-so-node="b"]').__kept = 'b';`);
    await del([d('b')]);
    // Another word changes nothing about this deletion.
    await send('deletePreview', { id: 'other', clear: true });
    expect(await nodes('#list li')).toEqual(['a', 'c']);
    // The page's own script adds an item at the end meanwhile.
    await inFrame(`doc.getElementById('list').insertAdjacentHTML('beforeend', ${JSON.stringify(li('z'))});`);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c', 'z']);
    expect(await inFrame(`return doc.querySelector('#list [data-so-node="b"]').__kept;`)).toBe('b');
    expect(await spacing('#list li')).toEqual(['10px 0px', '10px 2px', '10px 2px', '0px 2px']);
    expect(await marks()).toBe(0);
  });

  it('takes the element out again when an earlier change renders it before the save arrives, and puts back only that', async () => {
    await del([d('b')]);
    // An earlier change re-renders the list, b still in it: taken out again before it is painted.
    const after = await inFrame<string[]>(`
      doc.getElementById('list').replaceWith(Object.assign(doc.createElement('div'), { innerHTML: ${JSON.stringify(list(['a', 'b', 'c']))} }).firstChild);
      await new Promise((r) => queueMicrotask(r));
      return [...doc.querySelectorAll('#list li')].map((el) => el.dataset.soNode);
    `);
    expect(after).toEqual(['a', 'c']);
    expect(await marks()).toBe(1);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
  });

  it('gives the page an Undo rendered in the same update as the save: the element back, and no empty frame', async () => {
    await del([d('only')], [{ ...d('box'), label: 'Stack' }]);
    await send('deletePreview', { id: `d${n}`, handoff: revision + 1 });
    // The save and its Undo reach the page in one update: the Stack is rendered afresh, holding the element again.
    await inFrame(`
      const box = doc.createElement('div');
      box.innerHTML = ${JSON.stringify('<div id="box" class="stack" data-so-ctx="page:p" data-so-node="box"><p data-so-ctx="page:p" data-so-node="only">only</p></div>')};
      doc.getElementById('box').replaceWith(box.firstChild);
    `);
    await send('revision', { revision: revision + 2 });
    expect(await nodes('#box p')).toEqual(['only']);
    expect(await inFrame(`return doc.getElementById('box').hasAttribute('data-so-empty-layout');`)).toBe(false);
    expect(await marks()).toBe(0);
  });

  it('keeps each place an element shows in when another layout of it mounts meanwhile, and puts both back', async () => {
    await del([d('b')]);
    // A second layout of the same element mounts while the save is on its way: taken out too, beside its own place.
    await inFrame(`doc.getElementById('root').insertAdjacentHTML('beforeend', '<ul id="phone">' + ${JSON.stringify(li('b'))} + '</ul>');`);
    expect(await nodes('#phone li')).toEqual([]);
    expect(await marks()).toBe(2);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    expect(await nodes('#phone li')).toEqual(['b']);
    expect(await marks()).toBe(0);
  });

  it('goes on through a navigation, keeping what the page still has and dropping what it took down', async () => {
    const go = (to: string) => inFrame(`history.pushState(null, '', ${JSON.stringify(to)}); dispatchEvent(new PopStateEvent('popstate'));`);
    const hidden = () => inFrame<number>(`return doc.querySelectorAll('[data-so-delete-hidden]').length;`);
    await del([d('b'), { ...d('x'), edge: true }]);
    expect(await hidden()).toBe(2);
    // Another query, the list still mounted: both places kept.
    await go('/frame?tab=2');
    await settle();
    expect(await marks()).toBe(1);
    expect(await hidden()).toBe(2);
    // The page rendering the element again in its place after the navigation: taken off again, the earlier dropped.
    await inFrame(
      `doc.querySelector('#list li:last-child').insertAdjacentHTML('afterend', '<li data-so-ctx="page:p" data-so-node="b">b</li>');`
    );
    await settle();
    expect(await nodes('#list li')).toEqual(['a', 'c']);
    expect(await marks()).toBe(1);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await hidden()).toBe(0);
    expect(await nodes('#list li')).toEqual(['a', 'c', 'b']);
    await inFrame(
      `doc.querySelector('#list li:last-child').remove(); doc.querySelector('#list li:last-child').before(doc.querySelector('#list li:last-child').cloneNode(true)); doc.querySelector('#list li:nth-child(2)').outerHTML = '<li data-so-ctx="page:p" data-so-node="b">b</li>';`
    );
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    // A navigation that takes the list down: nothing of it is put back, the list mounting again as the page renders it.
    await del([d('b')]);
    await inFrame(`window.soList = doc.getElementById('list'); window.soAt = soList.nextSibling; soList.remove();`);
    await go('/other');
    await settle();
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await inFrame<string[]>(`return [...soList.children].map((el) => el.dataset.soNode);`)).toEqual(['a', 'c']);
    await inFrame(
      `soList.querySelector('li:last-child').before(Object.assign(doc.createElement('li'), { innerHTML: 'b' })); soList.children[1].dataset.soCtx = 'page:p'; soList.children[1].dataset.soNode = 'b'; soAt.before(soList);`
    );
    await go('/frame');
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
  });

  it('hides in place an element beside a comment of the page’s own, and keeps it hidden as another copy mounts beside it', async () => {
    const hidden = () => inFrame<string[]>(`return [...doc.querySelectorAll('[data-so-delete-hidden]')].map((el) => el.dataset.soNode);`);
    // A block's anchor after c: c may end that block, so it stays where Svelte has it.
    await inFrame(`doc.querySelector('#list li:last-child').after(doc.createComment(''));`);
    await del([d('c')]);
    expect(await marks()).toBe(0);
    expect(await hidden()).toEqual(['c']);
    // A second copy beside it (another outlet of the same content): hidden too, the first still hidden.
    await inFrame(
      `doc.querySelector('#list li:last-child').before(Object.assign(doc.createElement('li'), { textContent: 'c' })); const c2 = doc.querySelectorAll('#list li')[2]; c2.dataset.soCtx = 'page:p'; c2.dataset.soNode = 'c';`
    );
    await settle();
    // The first copy is still the page's, hidden in its place; the second, between two elements, is taken out.
    expect(await hidden()).toEqual(['c']);
    expect(await marks()).toBe(1);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await hidden()).toEqual([]);
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c', 'c']);
    await inFrame(
      `doc.querySelectorAll('#list li')[2].remove(); [...doc.getElementById('list').childNodes].filter((x) => x.nodeType === 8).forEach((x) => x.remove());`
    );
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
  });

  it('puts back an element taken out with the one holding it, whichever is refused first', async () => {
    await del([d('only')]);
    const inner = `d${n}`;
    await del([d('box')]);
    expect(await inFrame(`return !!doc.getElementById('box');`)).toBe(false);
    await send('deletePreview', { id: inner, clear: true });
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await nodes('#box p')).toEqual(['only']);
  });

  it('puts back an element taken out with the one holding it when the holder is refused first, across a navigation too', async () => {
    const go = (to: string) => inFrame(`history.pushState(null, '', ${JSON.stringify(to)}); dispatchEvent(new PopStateEvent('popstate'));`);
    await del([d('only')]);
    const inner = `d${n}`;
    await del([d('box')]);
    // Another query, the page still holding the box's place: the child's place inside the box is kept with it.
    await go('/frame?tab=3');
    await settle();
    await send('deletePreview', { id: `d${n}`, clear: true });
    // The box back, the child still off it while its own save is pending.
    expect(await inFrame(`return !!doc.getElementById('box');`)).toBe(true);
    expect(await nodes('#box p')).toEqual([]);
    await send('deletePreview', { id: inner, clear: true });
    expect(await nodes('#box p')).toEqual(['only']);
    await go('/frame');
  });

  it('takes off again an element a refused deletion shows, which another deletion still takes off', async () => {
    const hidden = () => inFrame<string[]>(`return [...doc.querySelectorAll('[data-so-delete-hidden]')].map((el) => el.dataset.soNode);`);
    // The box hidden in place (beside a comment), and its child deleted on its own while it is.
    await inFrame(`doc.getElementById('box').after(doc.createComment(''));`);
    await del([d('box')]);
    const outer = `d${n}`;
    expect(await hidden()).toEqual(['box']);
    // Every copy of it inside the hidden box: kept, to be taken off once the box shows again.
    await del([{ ...d('only'), edge: true }]);
    await send('deletePreview', { id: outer, clear: true });
    await inFrame(`await new Promise((r) => requestAnimationFrame(r));`);
    expect(await hidden()).toEqual(['only']);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await hidden()).toEqual([]);
    await inFrame(`[...doc.getElementById('root').childNodes].filter((x) => x.nodeType === 8).forEach((x) => x.remove());`);
  });

  it('hides an element in place over the page’s own important rules, and gives it back its own style', async () => {
    await inFrame(
      `const s = doc.createElement('style'); s.id = 'loud'; s.textContent = '#root #list li { display: list-item !important; }'; doc.head.append(s); doc.querySelector('#list li').style.color = 'red';`
    );
    await del([{ ...d('a'), edge: true }]);
    expect(await inFrame(`return getComputedStyle(doc.querySelector('#list li')).display;`)).toBe('none');
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(
      await inFrame(
        `return [getComputedStyle(doc.querySelector('#list li')).display, doc.querySelector('#list li').getAttribute('style')];`
      )
    ).toEqual(['list-item', 'color: red;']);
    // One the page gives its own display meanwhile keeps it; an empty style of the page's own stays.
    await inFrame(`doc.querySelector('#list li').setAttribute('style', '');`);
    await del([{ ...d('a'), edge: true }]);
    await inFrame(`doc.querySelector('#list li').style.setProperty('display', 'flex');`);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await inFrame(`return doc.querySelector('#list li').getAttribute('style');`)).toBe('display: flex;');
    await inFrame(`doc.querySelector('#list li').setAttribute('style', '');`);
    await del([{ ...d('a'), edge: true }]);
    await send('deletePreview', { id: `d${n}`, clear: true });
    expect(await inFrame(`return doc.querySelector('#list li').getAttribute('style');`)).toBe('');
    await inFrame(`doc.getElementById('loud').remove();`);
  });

  it('puts the element back in Preview and on a build error, and takes nothing out in Preview or for another page', async () => {
    await del([d('b')]);
    await send('mode', { mode: 'preview' });
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    await del([d('b')]);
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    await send('mode', { mode: 'edit' });
    await send('deletePreview', { id: `d${++n}`, descs: [d('b')], empty: [] }, 'another-page');
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    // A later revision than the save's (an Undo the page rendered) ends it without putting anything back twice.
    await del([d('a')]);
    await send('deletePreview', { id: `d${n}`, handoff: revision + 1 });
    await inFrame(
      `doc.getElementById('list').replaceWith(Object.assign(doc.createElement('div'), { innerHTML: ${JSON.stringify(list(['a', 'b', 'c']))} }).firstChild);`
    );
    await send('revision', { revision: revision + 2 });
    expect(await nodes('#list li')).toEqual(['a', 'b', 'c']);
    expect(await marks()).toBe(0);
  });

  it('puts the element back when its save never arrives', async () => {
    const timed = await open(browser, true);
    try {
      const frame = timed.frames()[1];
      await frame.evaluate(`document.getElementById('root').innerHTML = ${JSON.stringify(PAGE)};`);
      await timed.evaluate(`window.post('mode', { mode: 'edit' })`);
      await timed.clock.runFor(100);
      await timed.evaluate(`window.post('deletePreview', { id: 'late', descs: [{ ctx: 'page:p', node: 'b' }], empty: [] })`);
      await timed.clock.runFor(100);
      const order = () => frame.evaluate(`[...document.querySelectorAll('#list li')].map((el) => el.dataset.soNode)`);
      expect(await order()).toEqual(['a', 'c']);
      await timed.clock.runFor(14000);
      expect(await order()).toEqual(['a', 'c']);
      await timed.clock.runFor(1500);
      expect(await order()).toEqual(['a', 'b', 'c']);
    } finally {
      await timed.close();
    }
  });
});
