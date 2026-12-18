/**
 * The mark on a button with no link, in a real browser frame (#7018): dashed on the canvas, in its own colours and
 * shadow, until it is selected itself, when only the editor's rings are around it. One inside a larger selection stays
 * dashed, and Preview leaves every one out, as the website does.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const button = (id: string, attrs = '') => `<span id="${id}" class="so-btn" data-so-unlinked="" ${attrs}>Book a table</span>`;
const at = (node: string, items = '') => `data-so-ctx="page:home" data-so-node="${node}"${items ? ` data-so-items="${items}"` : ''}`;
const FRAME = `<!doctype html><html><head><style>body{margin:0}.so-btn{display:inline-block;padding:12px;box-shadow:rgb(1, 2, 3) 0px 2px 4px 0px}</style></head><body><main id="main">
<section id="section" ${at('section')}>${button('one', at('one'))} ${button('two', at('two'))}</section>
<div id="list">${button('rowA', at('row', 'a'))} ${button('rowB', at('row', 'b'))}</div>
<div style="display:contents" data-so-code="true" ${at('sole')}>${button('sole')}</div>
<div style="display:contents" data-so-code="true" ${at('several')}>${button('several', 'style="display:block"')}<p>Open every day</p></div>
<div style="display:contents" data-so-code="true" ${at('form')}><form>${button('inForm')}<input name="hasAttribute"></form></div>
</main><script type="module" src="/bridge.js"></script></body></html>`;
const ALL = ['one', 'two', 'rowA', 'rowB', 'sole', 'several', 'inForm'];
const desc = (node: string, items = '') => ({ ctx: 'page:home', node, items });

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const select = (selected: object | null) => post('track', { selected, hovered: null, slots: [] });
/** The IDs of the buttons drawn with dashes. */
const dashed = () =>
  frame.evaluate(
    `[...document.querySelectorAll('[data-so-unlinked]')].filter((el) => getComputedStyle(el).outlineStyle === 'dashed').map((el) => el.id)`
  ) as Promise<string[]>;
const without = (...ids: string[]) => ALL.filter((id) => !ids.includes(id));

describe.skipIf(!browserInstalled)('a button with no link on the canvas (#7018)', () => {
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
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await post('mode', { mode: 'edit' });
  });

  it('is dashed until it is selected itself, and in its own colours and shadow either way', async () => {
    const look = () =>
      frame.evaluate(`(() => { const s = getComputedStyle(document.getElementById('one')); return [s.opacity, s.boxShadow]; })()`);
    const own = ['1', 'rgb(1, 2, 3) 0px 2px 4px 0px'];
    expect(await frame.evaluate(`getComputedStyle(document.getElementById('one')).outlineColor`)).toBe('rgb(217, 119, 6)');
    expect(await dashed()).toEqual(ALL);
    expect(await look()).toEqual(own);
    await select(desc('one'));
    await expect.poll(dashed).toEqual(without('one'));
    expect(await look()).toEqual(own);
    await select(desc('two'));
    await expect.poll(dashed).toEqual(without('two'));
    await select(null);
    await expect.poll(dashed).toEqual(ALL);
  });

  it('stays dashed inside a larger selection', async () => {
    await select(desc('one'));
    await expect.poll(dashed).toEqual(without('one'));
    await select(desc('section'));
    await expect.poll(dashed).toEqual(ALL);
  });

  it('loses its dashes in the list item selected, and in every item when the selection names none', async () => {
    await select(desc('row', 'b'));
    await expect.poll(dashed).toEqual(without('rowB'));
    await select(desc('row'));
    await expect.poll(dashed).toEqual(without('rowA', 'rowB'));
  });

  it('loses its dashes when it is all the selected code component shows, not beside anything else', async () => {
    await select(desc('sole'));
    await expect.poll(dashed).toEqual(without('sole'));
    await select(desc('several'));
    await expect.poll(dashed).toEqual(ALL);
  });

  it('follows the selection to a code component whose form has a control named as a method of the form', async () => {
    await select(desc('one'));
    await expect.poll(dashed).toEqual(without('one'));
    await select(desc('form'));
    await expect.poll(dashed).toEqual(ALL);
  });

  it('keeps to the selected button through an update that renders it again, and never to a copy of it', async () => {
    await select(desc('one'));
    await expect.poll(dashed).toEqual(without('one'));
    // Rendered afresh with nothing on it, and the marked one copied under another address, before the next frame.
    await frame.evaluate(`(() => {
      const one = document.getElementById('one');
      const copy = one.cloneNode(true);
      copy.id = 'copy';
      copy.setAttribute('data-so-node', 'copy');
      const fresh = document.createElement('span');
      for (const name of ['id', 'class', 'data-so-unlinked', 'data-so-ctx', 'data-so-node']) fresh.setAttribute(name, one.getAttribute(name));
      fresh.textContent = one.textContent;
      one.replaceWith(fresh, copy);
    })()`);
    await expect.poll(dashed).toEqual(['copy', ...without('one')]);
  });

  it('is left out of Preview, selected or not', async () => {
    await select(desc('one'));
    await post('mode', { mode: 'preview' });
    const shown = () =>
      frame.evaluate(`[...document.querySelectorAll('[data-so-unlinked]')].filter((el) => getComputedStyle(el).display !== 'none').length`);
    await expect.poll(shown).toBe(0);
    await post('mode', { mode: 'edit' });
    await expect.poll(shown).toBe(ALL.length);
    await expect.poll(dashed).toEqual(without('one'));
  });
});
