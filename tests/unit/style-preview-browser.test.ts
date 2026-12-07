/**
 * The page's side of a style shown before its save (lib/style-preview), with the real preview bridge in a real browser
 * frame: a pick shows on a code placement's part at once, stays until the page's own stylesheet shows the same, and
 * never outlives a refused save, a later revision, Preview, or a page that never catches up.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
:root{--so-color-accent:rgb(0, 0, 255);--so-text-h3-size:30px}
body{margin:0;font:16px/20px sans-serif;color:rgb(0, 0, 0)}
.slow{transition:color 2s linear}
.so-part--motion.so-part--motion.so-part--motion{transition-property:color !important;transition-duration:2s !important}
</style><style id="site"></style></head><body>
<div style="display:contents" data-so-ctx="page:p" data-so-node="hero" data-so-code="true">
  <section><h1 id="h" class="hero__heading so-part--heading">Hi</h1><h2 id="marked" data-so-part="heading">Marked</h2><p id="p" class="so-part--lede" style="color: rgb(9, 9, 9)">Lede</p><a id="two" class="so-part--link so-part--linkCurrent">Here</a><a id="one" class="so-part--link">There</a><span id="slow" class="slow so-part--slow">Slow</span><span id="motion" class="so-part--motion">Motion</span></section>
</div>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const WIDE = '(min-width: 1024px)';
const part = (p: string) => ({ ctx: 'page:p', node: 'hero', items: '', part: p });

describe.skipIf(!browserInstalled)('the page’s side of a style shown before its save', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://style.test';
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
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  const css = (id: string, prop: string) =>
    inFrame<string>(`return getComputedStyle(doc.getElementById(${JSON.stringify(id)})).getPropertyValue(${JSON.stringify(prop)});`);
  const inline = (id: string) => inFrame<string>(`return doc.getElementById(${JSON.stringify(id)}).getAttribute('style') ?? '';`);
  /** The picks on the page: their stylesheets, and the elements they mark. */
  const shown = () =>
    inFrame<number>(`return doc.querySelectorAll('style[data-so-style-preview]').length + doc.querySelectorAll('[data-so-sp]').length;`);
  const show = (id: string, seq: number, p: string, decls: Array<[string, string]>, media = WIDE) =>
    send('stylePreview', { id, seq, desc: part(p), decls, media });
  let revision = 0;

  beforeEach(async () => {
    await send('mode', { mode: 'edit' });
    for (const id of ['a', 'b'])
      for (let seq = 0; seq < 40; seq++) await page.evaluate(`window.post('stylePreview', { id: '${id}', seq: ${seq}, clear: true })`);
    await inFrame(`doc.getElementById('site').textContent = '';`);
    await settle();
    revision += 10;
    await send('revision', { revision });
  });

  it('shows a pick on the part at once, and steps aside once the page’s own stylesheet shows the same', async () => {
    await show('a', 1, 'heading', [['color', 'var(--so-color-accent)']]);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
    // Only the element the placement gave the part's class, never one the code marked itself; no inline style written.
    expect(await css('marked', 'color')).toBe('rgb(0, 0, 0)');
    expect(await inline('h')).toBe('');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    // The save is not on the page yet: the pick stays.
    expect(await shown()).toBe(2);
    await send('revision', { revision: revision + 1 });
    // The page has the revision but not yet its stylesheet: the pick stays rather than show the old colour.
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
    expect(await shown()).toBe(2);
    await inFrame(
      `doc.getElementById('site').textContent = '.so-part--heading.so-part--heading.so-part--heading{color:var(--so-color-accent) !important}';`
    );
    await settle();
    expect(await shown()).toBe(0);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 255)');
  });

  it('wins over the part’s saved value however the stylesheets are ordered, and loses to what beats the saved rule', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    // The part's old saved colour, its stylesheet put in after the pick's (a page's stylesheet replaced meanwhile).
    await inFrame(
      `const s = doc.createElement('style'); s.id = 'late'; s.textContent = '.so-part--heading.so-part--heading.so-part--heading{color:rgb(0, 128, 0) !important}'; doc.head.appendChild(s);`
    );
    await settle();
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    // A rule stronger than the saved one wins over both, as it will over the save.
    await inFrame(`doc.getElementById('late').textContent = '#h{color:rgb(1, 2, 3) !important}';`);
    await settle();
    expect(await css('h', 'color')).toBe('rgb(1, 2, 3)');
    await inFrame(`doc.getElementById('late').remove();`);
  });

  it('leaves the part’s own inline style alone, and shows every output of a text style', async () => {
    await show('a', 1, 'lede', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('p', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await inline('p')).toBe('color: rgb(9, 9, 9)');
    expect(await css('p', 'color')).toBe('rgb(9, 9, 9)');
    await show('b', 1, 'heading', [
      ['font-size', 'var(--so-text-h3-size)'],
      ['text-transform', 'var(--so-text-h3-transform, none)'],
      ['letter-spacing', '0.1em']
    ]);
    expect(await css('h', 'font-size')).toBe('30px');
    expect(await css('h', 'letter-spacing')).toBe('3px');
  });

  it('takes two picks of one part off in either order without either leaving anything behind', async () => {
    await show('a', 1, 'heading', [
      ['font-size', '30px'],
      ['line-height', '40px']
    ]);
    await show('b', 1, 'heading', [['font-size', '50px']]);
    expect(await css('h', 'font-size')).toBe('50px');
    await send('stylePreview', { id: 'b', seq: 1, clear: true });
    expect(await css('h', 'font-size')).toBe('30px');
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await css('h', 'font-size')).toBe('32px');
    expect(await shown()).toBe(0);
  });

  it('shows nothing on an element that is two parts, whichever of their saved rules wins there', async () => {
    await show('a', 1, 'link', [['color', 'rgb(255, 0, 0)']]);
    expect(await css('one', 'color')).toBe('rgb(255, 0, 0)');
    expect(await css('two', 'color')).toBe('rgb(0, 0, 0)');
  });

  it('ends a pick whose save was refused, and leaves a later pick to its own save', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await show('a', 2, 'heading', [['color', 'rgb(0, 128, 0)']]);
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    // The first pick's answers, late: they neither clear nor hand over the second, even past the first's revision.
    await send('stylePreview', { id: 'a', seq: 1, clear: true });
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 2 });
    expect(await css('h', 'color')).toBe('rgb(0, 128, 0)');
    await send('stylePreview', { id: 'a', seq: 2, clear: true });
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
    expect(await shown()).toBe(0);
  });

  it('never outlives a later revision, Preview, a width it was not judged at, or a page that never shows the save', async () => {
    await show('a', 1, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    // Another change reached the page past this one's.
    await send('revision', { revision: revision + 2 });
    expect(await shown()).toBe(0);
    await show('a', 2, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await send('mode', { mode: 'preview' });
    expect(await shown()).toBe(0);
    await send('mode', { mode: 'edit' });
    // The canvas narrowed to a phone's width: a pick judged at a desktop's does not show there.
    await show('a', 3, 'heading', [['color', 'rgb(255, 0, 0)']]);
    await page.evaluate(`document.querySelector('iframe').style.width = '600px'`);
    await settle();
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
    await page.evaluate(`document.querySelector('iframe').style.width = '1100px'`);
    await settle();
    await send('stylePreview', { id: 'a', seq: 3, handoff: revision + 2 });
    await send('revision', { revision: revision + 2 });
    // The page has the save, whose stylesheet says otherwise: within a second the page shows what was saved.
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    await page.waitForTimeout(1200);
    expect(await shown()).toBe(0);
    expect(await css('h', 'color')).toBe('rgb(0, 0, 0)');
  });

  it('does not take a transition’s first step for the saved value', async () => {
    await show('a', 1, 'slow', [['color', 'rgb(255, 0, 0)']]);
    await page.waitForTimeout(2100);
    expect(await css('slow', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    // The saved stylesheet is not there yet: the pick is kept, the colour not animating back.
    await page.waitForTimeout(300);
    expect(await shown()).toBe(2);
    expect(await css('slow', 'color')).toBe('rgb(255, 0, 0)');
  });

  it('holds even a part’s own important transition while it compares', async () => {
    await show('a', 1, 'motion', [['color', 'rgb(255, 0, 0)']]);
    await page.waitForTimeout(2100);
    expect(await css('motion', 'color')).toBe('rgb(255, 0, 0)');
    await send('stylePreview', { id: 'a', seq: 1, handoff: revision + 1 });
    await send('revision', { revision: revision + 1 });
    await page.waitForTimeout(300);
    expect(await shown()).toBe(2);
    expect(await css('motion', 'color')).toBe('rgb(255, 0, 0)');
  });

  it('shows nothing of a pick for a page the frame has since left', async () => {
    await send('stylePreview', {
      id: 'a',
      seq: 1,
      desc: part('heading'),
      decls: [['color', 'rgb(255, 0, 0)']],
      media: WIDE,
      navigationId: 'gone.1'
    });
    expect(await shown()).toBe(0);
  });

  it('takes picks on the port the editor gave the page, the last one given replacing any before it', async () => {
    await page.evaluate(`(() => {
      for (const n of [1, 2]) {
        const ch = new MessageChannel();
        frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'stylePort', payload: {} }, '*', [ch.port2]);
        window['port' + n] = ch.port1;
      }
    })()`);
    await settle();
    await page.evaluate(
      `window.port1.postMessage({ id: 'a', seq: 1, desc: ${JSON.stringify(part('heading'))}, decls: [['color', 'rgb(255, 0, 0)']], media: '${WIDE}' })`
    );
    await settle();
    expect(await shown()).toBe(0);
    await page.evaluate(
      `window.port2.postMessage({ id: 'a', seq: 2, desc: ${JSON.stringify(part('heading'))}, decls: [['color', 'rgb(255, 0, 0)']], media: '${WIDE}' })`
    );
    await settle();
    expect(await css('h', 'color')).toBe('rgb(255, 0, 0)');
    await page.evaluate(`window.port2.postMessage({ id: 'a', seq: 2, clear: true })`);
    await settle();
    expect(await shown()).toBe(0);
  });

  it('shows nothing it cannot be sure of: another width, a property or value outside colour and type, no part', async () => {
    const rejected: Array<[number, unknown]> = [
      [1, { desc: part('heading'), decls: [['color', 'rgb(255, 0, 0)']], media: '(max-width: 767.98px)' }],
      [2, { desc: part('heading'), decls: [['background-color', 'rgb(255, 0, 0)']], media: WIDE }],
      [3, { desc: part('heading'), decls: [['color', 'url(x)']], media: WIDE }],
      [4, { desc: part('heading'), decls: [['color', 'red; background: red']], media: WIDE }],
      [5, { desc: { ctx: 'page:p', node: 'hero', items: '' }, decls: [['color', 'red']], media: WIDE }]
    ];
    for (const [seq, p] of rejected) {
      await send('stylePreview', { id: `x${seq}`, seq, ...(p as object) });
      expect(await shown(), `pick ${seq}`).toBe(0);
    }
    // Nor in Preview.
    await send('mode', { mode: 'preview' });
    await show('a', 6, 'heading', [['color', 'rgb(255, 0, 0)']]);
    expect(await shown()).toBe(0);
  });
});
