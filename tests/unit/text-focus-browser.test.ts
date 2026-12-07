/**
 * The preview bridge's report of text focus (runtime/bridge/text-focus.js), in a real browser frame: a field on the page
 * takes typing, and so does one inside a web component's open shadow root, where the document names only the component.
 * The editor's keys that never act from text being typed (Undo, Delete, paste, the canvas's zoom and Edit and Preview,
 * #4198) read it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><body>
<input id="plain" type="text"><button id="button">Go</button><search-box id="search" tabindex="0"></search-box>
<script>
customElements.define('search-box', class extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).innerHTML = '<input id="inner" type="search"><button id="inner-button">Find</button>';
  }
});
</script>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

/** What the bridge said last about text focus. */
const lastSaid = () =>
  page.evaluate<boolean | null>(
    `(() => { const m = window.seen.filter((m) => m.type === 'textFocus').pop(); return m ? m.payload.on : null; })()`
  );
const focus = (expr: string) => frame.evaluate(`${expr}.focus()`);

describe.skipIf(!browserInstalled)('text focus on the page, as the bridge reports it', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:400px"></iframe></body>`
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

  it('says a field on the page takes typing, and a button does not', async () => {
    await focus(`document.getElementById('plain')`);
    await expect.poll(lastSaid).toBe(true);
    await focus(`document.getElementById('button')`);
    await expect.poll(lastSaid).toBe(false);
  });

  it('says a field inside a web component takes typing, though the document names only the component', async () => {
    await focus(`document.getElementById('button')`);
    await expect.poll(lastSaid).toBe(false);
    await focus(`document.getElementById('search').shadowRoot.getElementById('inner')`);
    expect(await frame.evaluate(`document.activeElement.id`)).toBe('search');
    await expect.poll(lastSaid).toBe(true);
    // Moving on inside the component, to its button, is no longer typing.
    await focus(`document.getElementById('search').shadowRoot.getElementById('inner-button')`);
    await expect.poll(lastSaid).toBe(false);
  });

  it('says focus handed back from a field inside a web component to the component itself takes no typing', async () => {
    await focus(`document.getElementById('search').shadowRoot.getElementById('inner')`);
    await expect.poll(lastSaid).toBe(true);
    // Neither the field's focusout nor the component's focusin reaches the document: both name the component.
    await focus(`document.getElementById('search')`);
    expect(await frame.evaluate(`document.getElementById('search').shadowRoot.activeElement`)).toBeNull();
    await expect.poll(lastSaid).toBe(false);
  });
});
