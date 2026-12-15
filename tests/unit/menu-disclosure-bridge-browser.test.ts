/**
 * A header menu's arrow in Edit (#6457), in a real browser frame: the button beside a link with others under it shows
 * and hides them while editing, as a disclosure's summary does, so a nested link can be reached, selected and edited
 * on the canvas. The site's own click handler still never runs in Edit, the page stays where it is, and Preview leaves
 * the button to the site.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const at = (node: string) => `data-so-ctx="page:home" data-so-node="${node}"`;
// The header's markup as the themes render it once their script runs: the arrow names the list it shows, and the list
// is hidden and inert while it is closed. The site's own handler counts its runs and toggles the list as Svelte would.
const FRAME = `<!doctype html><html class="so-js"><head><style>
body{margin:0} nav a{display:block;height:24px} .so-header__sub{margin:0}
</style></head><body>
<header ${at('header')}><nav ${at('links')}><ul>
  <li class="so-header__group"><a href="/properties" ${at('parent')}>Properties</a>
    <button type="button" class="so-header__sub-toggle" aria-expanded="false" aria-controls="sub-1" ${at('arrow')}><span class="chevron" ${at('chevron')}>v</span></button>
    <ul id="sub-1" class="so-header__sub" hidden inert><li><a href="/rental-homes" ${at('child')}>Rental homes</a></li></ul>
  </li>
  <li class="so-header__group"><a href="/about" ${at('parent-2')}>About</a>
    <button type="button" class="so-header__sub-toggle" aria-expanded="false" aria-controls="sub-2" ${at('arrow-2')}>Show</button>
    <ul id="sub-2" class="so-header__sub" hidden inert><li><a href="/team" ${at('child-2')}>Team</a></li></ul>
  </li>
</ul></nav></header>
<button type="button" aria-expanded="false" aria-controls="gone" ${at('orphan')}>Nothing to show</button>
<button type="button" aria-expanded="false" aria-controls="by-class" ${at('class-arrow')}>Show more</button>
<div id="by-class" class="so-state-off" style="display:none"><p ${at('in-class')}>More</p></div>
<button type="button" role="tab" aria-selected="true" aria-expanded="true" aria-controls="specs" ${at('tab')}>Specs</button>
<section id="specs" role="tabpanel" ${at('specs')}>Dimensions</section>
<main><p ${at('body')}>Body</p></main>
<script>
window.siteRuns = 0;
document.addEventListener('click', (e) => {
  const button = e.target.closest('button[aria-controls]');
  if (!button) return;
  window.siteRuns++;
  const list = document.getElementById(button.getAttribute('aria-controls'));
  if (!list) return;
  const open = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(open));
  list.hidden = !open;
  list.inert = !open;
});
</script>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const q = (node: string) => `document.querySelector('[data-so-node="${node}"]')`;
const visible = (node: string) => frame.evaluate(`${q(node)}.checkVisibility()`) as Promise<boolean>;
/** Whether a press where the element is lands on it: shown, and not inert. */
const reachable = (node: string) =>
  frame.evaluate(
    `(() => { const el = ${q(node)}; const r = el.getBoundingClientRect(); if (!r.height) return false; const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!hit && el.contains(hit); })()`
  ) as Promise<boolean>;
const expanded = (node: string) => frame.evaluate(`${q(node)}.getAttribute('aria-expanded')`);
const list = (id: string) =>
  frame.evaluate(`(() => { const el = document.getElementById('${id}'); return { hidden: el.hidden, inert: el.inert }; })()`);
const siteRuns = () => frame.evaluate(`window.siteRuns`) as Promise<number>;
const press = (node: string) => frame.click(`[data-so-node="${node}"]`);
const lastSelected = () =>
  page.evaluate(`window.seen.filter((m) => m.type === 'select').at(-1)?.payload.chain?.[0]?.node`) as Promise<string | undefined>;
const selects = () => page.evaluate(`window.seen.filter((m) => m.type === 'select').length`) as Promise<number>;

describe.skipIf(!browserInstalled)('a header menu arrow in Edit (#6457)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    // Each test starts from the page as the site renders it, in Edit.
    await frame.evaluate(`(() => {
      for (const b of document.querySelectorAll('.so-header__sub-toggle')) b.setAttribute('aria-expanded', 'false');
      for (const l of document.querySelectorAll('.so-header__sub')) { l.hidden = true; l.inert = true; }
      window.siteRuns = 0;
    })()`);
    await post('mode', { mode: 'edit' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(true);
  });

  it('shows the links under the arrow, so one can be reached, and hides them again', async () => {
    expect(await visible('child')).toBe(false);
    const before = await selects();
    // On the arrow's icon, as a press on the theme's chevron lands.
    await press('chevron');
    await expect.poll(() => visible('child')).toBe(true);
    expect(await expanded('arrow')).toBe('true');
    expect(await list('sub-1')).toEqual({ hidden: false, inert: false });
    expect(await reachable('child')).toBe(true);
    // The press still selects what it landed on, and the site's own handler never heard it.
    await expect.poll(selects).toBe(before + 1);
    expect(await lastSelected()).toBe('chevron');
    expect(await siteRuns()).toBe(0);
    // The other group stays as it was.
    expect(await visible('child-2')).toBe(false);

    // A press on the nested link selects it, and goes nowhere.
    await press('child');
    await expect.poll(lastSelected).toBe('child');
    expect(new URL(frame.url()).pathname).toBe('/frame');

    await press('arrow');
    await expect.poll(() => visible('child')).toBe(false);
    expect(await expanded('arrow')).toBe('false');
    expect(await list('sub-1')).toEqual({ hidden: true, inert: true });
    expect(await siteRuns()).toBe(0);
  });

  it('closes a list the site opened itself (in Preview, before Edit)', async () => {
    await post('mode', { mode: 'preview' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
    await press('arrow-2');
    await expect.poll(() => visible('child-2')).toBe(true);
    expect(await siteRuns()).toBe(1);
    await post('mode', { mode: 'edit' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(true);
    await press('arrow-2');
    await expect.poll(() => visible('child-2')).toBe(false);
    expect(await expanded('arrow-2')).toBe('false');
    // Hidden, and not made inert: the site may open it again by its hidden attribute alone.
    expect(await list('sub-2')).toEqual({ hidden: true, inert: false });
    expect(await siteRuns()).toBe(1);
    // Back in Preview it stays closed, as the site may have closed it too meanwhile (a press elsewhere).
    await post('mode', { mode: 'preview' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
    expect(await visible('child-2')).toBe(false);
    expect(await expanded('arrow-2')).toBe('false');
  });

  it('leaves a list the site closed itself during Edit closed in Preview', async () => {
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(true);
    // The site's own code closes it (its handler for a press elsewhere).
    await frame.evaluate(
      `(() => { const b = ${q('arrow')}; b.setAttribute('aria-expanded', 'false'); const l = document.getElementById('sub-1'); l.hidden = true; l.inert = true; })()`
    );
    await post('mode', { mode: 'preview' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
    expect(await visible('child')).toBe(false);
    expect(await expanded('arrow')).toBe('false');
  });

  it('leaves a tab and its panel as they are', async () => {
    await press('tab');
    await expect.poll(lastSelected).toBe('tab');
    expect(await expanded('tab')).toBe('true');
    expect(await visible('specs')).toBe(true);
    expect(await siteRuns()).toBe(0);
  });

  it('puts the list back as the site had it in Preview, so the first press there opens it', async () => {
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(true);
    await post('mode', { mode: 'preview' });
    await expect.poll(() => visible('child')).toBe(false);
    expect(await expanded('arrow')).toBe('false');
    expect(await list('sub-1')).toEqual({ hidden: true, inert: true });
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(true);
    expect(await siteRuns()).toBe(1);
  });

  it('hides a list shown for a selection inside it (Layers), as the arrow says it is closed', async () => {
    const child = { ctx: 'page:home', node: 'child', items: '' };
    await post('track', { selected: child, hovered: null, slots: [] });
    await post('scrollTo', { desc: child, show: true });
    await expect.poll(() => visible('child')).toBe(true);
    expect(await expanded('arrow')).toBe('false');
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(false);
    expect(await list('sub-1')).toEqual({ hidden: true, inert: true });
    // Pressed again, it opens, and stays open while something outside it is selected.
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(true);
    await post('track', { selected: { ctx: 'page:home', node: 'body', items: '' }, hovered: null, slots: [] });
    await new Promise((r) => setTimeout(r, 200));
    expect(await visible('child')).toBe(true);
    expect(await siteRuns()).toBe(0);
  });

  it('leaves a panel the page hides some other way than the hidden attribute', async () => {
    await press('class-arrow');
    await expect.poll(lastSelected).toBe('class-arrow');
    expect(await expanded('class-arrow')).toBe('false');
    expect(await visible('in-class')).toBe(false);
    expect(await siteRuns()).toBe(0);
  });

  it('leaves a button whose list is not on the page as it is', async () => {
    await press('orphan');
    await expect.poll(lastSelected).toBe('orphan');
    expect(await expanded('orphan')).toBe('false');
    expect(await siteRuns()).toBe(0);
  });

  it('leaves the arrow to the site in Preview', async () => {
    await post('mode', { mode: 'preview' });
    await expect.poll(() => frame.evaluate(`document.documentElement.hasAttribute('data-so-editing')`)).toBe(false);
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(true);
    expect(await siteRuns()).toBe(1);
    await press('arrow');
    await expect.poll(() => visible('child')).toBe(false);
    expect(await siteRuns()).toBe(2);
  });
});
