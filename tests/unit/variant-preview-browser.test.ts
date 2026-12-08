/**
 * The page's side of a design's option shown before it is chosen or saved (lib/variant-preview, #4595), with the real
 * preview bridge in a real browser frame: the option's class takes the axis's place on the placement's own elements and
 * nowhere else, stays through the page writing or replacing them, comes off leaving exactly what the page gave them, and
 * a chosen one is kept until the page shows its save, however the page updates meanwhile.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const K = 'so-d-cards';
/** A placement of a design (its root and its grid carry the layout axis's class), and one of the same design in it. */
const PLACEMENT = (layout = 'default', extra = '') =>
  `<section id="root" class="so-n-root ${K}--tone-default ${K}--layout-${layout}${extra}" data-so-ctx="page:p|cards" data-so-node="root">` +
  `<ul id="grid" class="so-n-grid ${K}--layout-${layout}" data-so-ctx="page:p|cards" data-so-node="grid"><li>One</li></ul>` +
  `<section id="inner" class="so-n-root ${K}--tone-default ${K}--layout-default" data-so-ctx="page:p|cards|slot|inner" data-so-node="root"></section>` +
  // A node of the design that places code: found by its wrapper, the class on the code's root inside it.
  `<div style="display:contents" data-so-ctx="page:p|cards" data-so-node="media" data-so-code="true"><figure id="media" class="so-code-root media ${K}--layout-${layout}"></figure></div>` +
  `</section>`;

const FRAME = `<!doctype html><html><head><style>
.${K}--layout-default.so-n-grid{column-count:3}
.${K}--layout-two.so-n-grid{column-count:2}
.${K}--layout-four.so-n-grid{column-count:4}
</style></head><body><div id="host">${PLACEMENT()}</div>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.answers = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
  window.openPort = () => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => window.answers.push(e.data);
    frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'stylePort', payload: {} }, '*', [channel.port2]);
    window.port = channel.port1;
  };
</script>`;

const DESCS = [
  { ctx: 'page:p|cards', node: 'root', items: '' },
  { ctx: 'page:p|cards', node: 'grid', items: '' },
  { ctx: 'page:p|cards', node: 'media', items: '' }
];

describe.skipIf(!browserInstalled)('the page’s side of a design’s option shown before it is saved', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://variant.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
    await page.evaluate(`window.openPort()`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const viaPort = async (payload: unknown) => {
    await page.evaluate(`window.port.postMessage(${JSON.stringify(payload)})`);
    await settle();
  };
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  /** An element's classes, without the mark the bridge gives one while an option shows on it. */
  const cls = (id: string) =>
    inFrame<string>(`return doc.getElementById(${JSON.stringify(id)})?.className.replace(/ ?so-variant-shown/, '') ?? '';`);
  const marked = (id: string) =>
    inFrame<boolean>(`return doc.getElementById(${JSON.stringify(id)}).classList.contains('so-variant-shown');`);
  const columns = () => inFrame<string>(`return getComputedStyle(doc.getElementById('grid')).columnCount;`);
  const show = (id: string, seq: number, option: string, hold = false) =>
    viaPort({ variant: true, id, seq, prefix: `${K}--layout-`, cls: `${K}--layout-${option}`, descs: DESCS, hold, navigationId: '' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const answers = () => page.evaluate<any[]>(`window.answers`);
  let revision = 0;
  let seq = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    for (const id of ['hover', 'hold'])
      for (let s = 0; s <= seq; s++) await page.evaluate(`window.port.postMessage({ variant: true, id: '${id}', seq: ${s}, clear: true })`);
    await inFrame(`doc.getElementById('host').innerHTML = ${JSON.stringify(PLACEMENT())};`);
    revision += 10;
    await send('revision', { revision });
    await page.evaluate(`window.answers.length = 0`);
  });

  it('gives the placement’s own elements the option’s class in the axis’s place, answers, and puts the page’s back', async () => {
    await show('hover', ++seq, 'two');
    expect(await cls('root')).toBe(`so-n-root ${K}--tone-default ${K}--layout-two`);
    expect(await cls('grid')).toBe(`so-n-grid ${K}--layout-two`);
    expect(await columns()).toBe('2');
    expect(await cls('media')).toBe(`so-code-root media ${K}--layout-two`);
    expect(await marked('grid')).toBe(true);
    // Never a placement of the same design inside it, which chooses for itself.
    expect(await cls('inner')).toContain(`${K}--layout-default`);
    expect(await answers()).toEqual([{ variant: true, id: 'hover', answer: seq, shown: true }]);
    // Another option in its place, then off: what the page gave them, exactly.
    await show('hover', ++seq, 'four');
    expect(await columns()).toBe('4');
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await cls('root')).toBe(`so-n-root ${K}--tone-default ${K}--layout-default`);
    expect(await cls('grid')).toBe(`so-n-grid ${K}--layout-default`);
    expect(await cls('media')).toBe(`so-code-root media ${K}--layout-default`);
    expect(await marked('grid')).toBe(false);
    expect(await columns()).toBe('3');
  });

  it('answers an option it cannot show, and shows nothing for a page it has left', async () => {
    await viaPort({ variant: true, id: 'hover', seq: ++seq, prefix: 'not a class', cls: 'x', descs: DESCS, navigationId: '' });
    expect((await answers()).at(-1)).toEqual({ variant: true, id: 'hover', answer: seq, shown: false });
    // A good option, for a page the frame has since left.
    await viaPort({
      variant: true,
      id: 'hover',
      seq: ++seq,
      prefix: `${K}--layout-`,
      cls: `${K}--layout-two`,
      descs: DESCS,
      navigationId: 'a-page-left-behind'
    });
    expect((await answers()).at(-1)).toEqual({ variant: true, id: 'hover', answer: seq, shown: false });
    expect(await cls('grid')).toBe(`so-n-grid ${K}--layout-default`);
  });

  it('keeps the option as the page writes the element’s classes or replaces it, before either paints', async () => {
    await show('hover', ++seq, 'two');
    // The page writes the whole class list (as Svelte does), then puts a new element in the grid's place: each is given
    // the option again in the same task's microtasks, before anything paints.
    const seen = await inFrame<string[]>(`
      const grid = doc.getElementById('grid');
      grid.className = 'so-n-grid ${K}--layout-default extra';
      return new Promise((resolve) => queueMicrotask(() => {
        const first = doc.getElementById('grid').className.replace(/ ?so-variant-shown/, '');
        grid.outerHTML = '<ul id="grid" class="so-n-grid ${K}--layout-default" data-so-ctx="page:p|cards" data-so-node="grid"></ul>';
        queueMicrotask(() => resolve([first, doc.getElementById('grid').className.replace(/ ?so-variant-shown/, '')]));
      }));`);
    expect(seen).toEqual([`so-n-grid extra ${K}--layout-two`, `so-n-grid ${K}--layout-two`]);
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await cls('grid')).toBe(`so-n-grid ${K}--layout-default`);
  });

  it('leaves a class the site’s own script adds while an option shows, and still puts the axis back', async () => {
    await show('hover', ++seq, 'two');
    await inFrame(`doc.getElementById('root').classList.add('is-in');`);
    await settle();
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await cls('root')).toBe(`so-n-root ${K}--tone-default is-in ${K}--layout-default`);
  });

  it('keeps a chosen option through an older update until the page shows its save, then leaves the page’s own', async () => {
    await show('hold', ++seq, 'two', true);
    const hold = seq;
    await viaPort({ variant: true, id: 'hold', seq: hold, handoff: revision + 1 });
    // An update from before the save re-renders the placement with the option it had: kept as chosen.
    await inFrame(`doc.getElementById('host').innerHTML = ${JSON.stringify(PLACEMENT('default'))};`);
    await settle();
    expect(await columns()).toBe('2');
    // The save's own update: the page gives it the option itself, and the hold lets go, saying so.
    await inFrame(`doc.getElementById('host').innerHTML = ${JSON.stringify(PLACEMENT('two'))};`);
    await send('revision', { revision: revision + 1 });
    expect(await cls('grid')).toBe(`so-n-grid ${K}--layout-two`);
    expect((await answers()).some((a) => a.id === 'hold' && a.done === hold)).toBe(true);
    // Nothing of the editor's is left to put back: the page's next change shows as the page renders it.
    await inFrame(`doc.getElementById('host').innerHTML = ${JSON.stringify(PLACEMENT('four'))};`);
    await settle();
    expect(await columns()).toBe('4');
  });

  it('lets a chosen option go at a later revision (an Undo), showing what the page renders', async () => {
    await show('hold', ++seq, 'two', true);
    await viaPort({ variant: true, id: 'hold', seq, handoff: revision + 1 });
    await send('revision', { revision: revision + 2 });
    expect(await columns()).toBe('3');
    expect(await cls('root')).toBe(`so-n-root ${K}--tone-default ${K}--layout-default`);
  });

  it('keeps a chosen option as the page’s own at its revision, whether the page replaces the elements or writes them', async () => {
    await show('hold', ++seq, 'two', true);
    const hold = seq;
    await viaPort({ variant: true, id: 'hold', seq: hold, handoff: revision + 1 });
    // The save's update writes the option into the same element (as Svelte does when only a class changes), and leaves
    // the root as it was.
    await inFrame(`doc.getElementById('grid').className = 'so-n-grid ${K}--layout-two';`);
    await send('revision', { revision: revision + 1 });
    expect((await answers()).some((a) => a.id === 'hold' && a.done === hold)).toBe(true);
    await page.waitForTimeout(1100);
    await settle();
    // Nothing goes back to the option it had: the save chose this one.
    expect(await columns()).toBe('2');
    expect(await cls('root')).toContain(`${K}--layout-two`);
    // And a later option pointed at and taken off comes back to it, not to the one before the save.
    await show('hover', ++seq, 'four');
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await columns()).toBe('2');
    expect(await cls('root')).toContain(`${K}--layout-two`);
  });

  it('keeps the page’s own option when the page writes the option shown into the element, a handoff coming late', async () => {
    await show('hold', ++seq, 'two', true);
    // The save's update writes the option into the grid in place, and a later change arrives before the save's answer
    // hands the option over: it goes as the page renders it, which is the option chosen.
    await inFrame(`doc.getElementById('grid').className = 'so-n-grid ${K}--layout-two';`);
    await send('revision', { revision: revision + 1 });
    await send('revision', { revision: revision + 2 });
    await viaPort({ variant: true, id: 'hold', seq, handoff: revision + 1 });
    expect(await columns()).toBe('2');
    expect(await marked('grid')).toBe(false);
  });

  it('keeps the option an Undo writes into the element under the option pointed at, once the list closes', async () => {
    await inFrame(`doc.getElementById('host').innerHTML = ${JSON.stringify(PLACEMENT('four'))};`);
    await settle();
    await show('hover', ++seq, 'two');
    // An Undo renders the grid at two columns in place while two is pointed at.
    await inFrame(`doc.getElementById('grid').className = 'so-n-grid ${K}--layout-two';`);
    await settle();
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await columns()).toBe('2');
    // A class a script of the site adds keeps the editor's option the editor's: it still goes back.
    await show('hover', ++seq, 'four');
    await inFrame(`doc.getElementById('grid').classList.add('is-in');`);
    await settle();
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await columns()).toBe('2');
    expect(await cls('grid')).toBe(`so-n-grid is-in ${K}--layout-two`);
  });

  it('takes a chosen option off when its save is refused', async () => {
    await show('hold', ++seq, 'four', true);
    expect(await columns()).toBe('4');
    await viaPort({ variant: true, id: 'hold', seq, clear: true });
    expect(await columns()).toBe('3');
    expect(await cls('root')).toBe(`so-n-root ${K}--tone-default ${K}--layout-default`);
  });

  it('shows an option pointed at over one chosen, and the chosen one again as it comes off', async () => {
    await show('hold', ++seq, 'two', true);
    await show('hover', ++seq, 'four');
    expect(await columns()).toBe('4');
    await viaPort({ variant: true, id: 'hover', seq, clear: true });
    expect(await columns()).toBe('2');
  });

  it('takes every option off in Preview', async () => {
    await show('hold', ++seq, 'two', true);
    await show('hover', ++seq, 'four');
    await send('mode', { mode: 'preview' });
    expect(await columns()).toBe('3');
    await show('hover', ++seq, 'four');
    expect(await columns()).toBe('3');
  });
});
