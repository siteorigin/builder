/**
 * Select All in the words of a button with a payment link's price (#6481): the price is shown beside the words, marked
 * `data-so-aside` and not editable, and Select All takes the words alone, so typing replaces them once and the price
 * stays as it is. The real preview bridge runs in a real browser frame on another origin, as the editor's preview is.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
// The Link helper's markup in the editor's preview: the words, a space, then the price as an aside.
const PRICED = `<!---->Give today<!----> <span class="so-link-price" data-so-aside="" contenteditable="false">(£20)</span>`;
const FRAME = `<!doctype html><html><head><style>body{margin:0;padding-top:60px;font:18px/1.4 sans-serif}
.so-btn{display:inline-flex;align-items:center;gap:8px}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <a class="so-btn so-btn--primary" href="https://beach.example.test/give" data-so-node="b" data-so-ctx="page:p"></a>
</main><script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

type Message = { type: string; payload: { editId?: string; text?: string } };
const messages = () => page.evaluate<Message[]>(`window.seen`);
const post = (type: string, payload: unknown) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
async function beginEdit(extra: Record<string, unknown> = {}) {
  await page.evaluate(`window.seen = []`);
  await post('beginTextEdit', { desc: { ctx: 'page:p', node: 'b', items: '' }, editId: 'e-b', ...extra });
  await expect.poll(async () => (await messages()).some((m) => m.type === 'textEditStarted')).toBe(true);
}
const ended = async () => (await messages()).filter((m) => m.type === 'textCommit' || m.type === 'textCancel');
async function committed(): Promise<string | undefined> {
  await post('commitTextEdit', {});
  await expect.poll(async () => (await ended()).length).toBe(1);
  const [end] = await ended();
  return end.type === 'textCommit' ? end.payload.text : undefined;
}
const price = () => frame.evaluate(`document.querySelector('[data-so-aside]')?.textContent ?? null`);

describe.skipIf(!browserInstalled)('Select All in a priced button’s words (#6481)', () => {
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
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(`if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => {
      if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload });
    }); }`);
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  beforeEach(async () => {
    await post('commitTextEdit', {});
    await frame.evaluate(`document.querySelector('[data-so-node="b"]').innerHTML = ${JSON.stringify(PRICED)}`);
    await page.evaluate(`document.querySelector('iframe').focus()`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('replaces the words once with what is typed after Select All, and leaves the price alone', async () => {
    await beginEdit();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Help out');
    expect(await price()).toBe('(£20)');
    // Typed where the old words were, not beside them.
    expect(await frame.evaluate(`document.querySelector('[data-so-node="b"]').textContent`)).toBe('Help out (£20)');
    expect(await committed()).toBe('Help out');
  });

  it('takes the shortcut on a keyboard layout whose A key types another letter', async () => {
    await beginEdit();
    const handled = await frame.evaluate(`{
      const mac = /Mac/.test(navigator.platform);
      const e = new KeyboardEvent('keydown', { key: 'ф', code: 'KeyA', keyCode: 65, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
      document.querySelector('[data-so-node="b"]').dispatchEvent(e);
      e.defaultPrevented;
    }`);
    expect(handled).toBe(true);
    expect(await frame.evaluate(`getSelection().toString()`)).toBe('Give today');
  });

  it('never selects the price of a button with no words', async () => {
    await frame.evaluate(`document.querySelector('[data-so-node="b"]').innerHTML = ${JSON.stringify(PRICED.replace('Give today', ''))}`);
    await beginEdit({ all: true });
    expect(await frame.evaluate(`getSelection().isCollapsed`)).toBe(true);
    await page.keyboard.press('ControlOrMeta+A');
    expect(await frame.evaluate(`getSelection().isCollapsed`)).toBe(true);
    await page.keyboard.type('Help out');
    expect(await price()).toBe('(£20)');
  });

  it('selects the words alone, without the price, when the edit begins selecting all of them', async () => {
    await beginEdit({ all: true });
    expect(await frame.evaluate(`getSelection().toString()`)).toBe('Give today');
    await page.keyboard.type('Help out');
    expect(await price()).toBe('(£20)');
    expect(await committed()).toBe('Help out');
  });

  it('still selects all of a button’s words when it shows no price', async () => {
    await frame.evaluate(`document.querySelector('[data-so-node="b"]').innerHTML = '<!---->Give today<!---->'`);
    await beginEdit();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Help out');
    expect(await committed()).toBe('Help out');
  });
});
