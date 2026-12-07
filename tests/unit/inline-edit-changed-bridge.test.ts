/**
 * An inline text edit on the canvas tells the editor whether its text differs from what it began as (#3768), so the
 * toolbar says "Unsaved change" only once something is typed, and "Saved" again once the typing is taken back. The
 * real preview bridge runs in a real browser frame on another origin, as the editor's preview is.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>body{margin:0;padding-top:60px;font:18px/1.4 sans-serif}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <h1 data-so-node="h" data-so-ctx="page:p">Plain heading</h1>
  <div class="so-rich" data-so-node="r" data-so-ctx="page:p"><p>Rich words here</p></div>
  <p data-so-node="e" data-so-ctx="page:p" style="text-transform: uppercase">Studio</p>
</main><script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

type Message = { type: string; payload: { editId?: string; changed?: unknown; desc?: { node?: string } } };
const messages = () => page.evaluate<Message[]>(`window.seen`);
const changes = async () =>
  (await messages()).filter((m) => m.type === 'textEditChanged').map((m) => [m.payload.editId, m.payload.desc?.node, m.payload.changed]);
const post = (type: string, payload: unknown) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
async function beginEdit(node: string) {
  await page.evaluate(`window.seen = []`);
  await post('beginTextEdit', { desc: { ctx: 'page:p', node, items: '' }, editId: `e-${node}` });
  await expect.poll(async () => (await messages()).some((m) => m.type === 'textEditStarted')).toBe(true);
}
const ended = async () => (await messages()).filter((m) => m.type === 'textCommit' || m.type === 'textCancel').map((m) => m.type);

describe.skipIf(!browserInstalled)('an inline edit says when its text has changed', () => {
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
    await page.evaluate(`document.querySelector('iframe').focus()`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('says nothing as the edit opens, then changed once typed and unchanged once the typing is taken back', async () => {
    await beginEdit('h');
    // Opening the edit is not a change: the editor keeps saying Saved.
    await page.waitForTimeout(100);
    expect(await changes()).toEqual([]);
    await page.keyboard.type('!');
    await expect.poll(changes).toEqual([['e-h', 'h', true]]);
    // More typing is the same change: nothing more is said.
    await page.keyboard.type('?');
    await page.waitForTimeout(50);
    expect(await changes()).toHaveLength(1);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await expect.poll(changes).toEqual([
      ['e-h', 'h', true],
      ['e-h', 'h', false]
    ]);
    // Handed back unchanged: nothing to commit.
    await post('commitTextEdit', {});
    await expect.poll(ended).toEqual(['textCancel']);
  });

  it('counts no stray space as a change to plain text, since its words are saved with the spacing evened out', async () => {
    await beginEdit('h');
    await page.keyboard.type(' ');
    await page.waitForTimeout(100);
    expect(await changes()).toEqual([]);
    await page.keyboard.type('x');
    await expect.poll(changes).toEqual([['e-h', 'h', true]]);
    await page.keyboard.press('Backspace');
    await expect.poll(changes).toEqual([
      ['e-h', 'h', true],
      ['e-h', 'h', false]
    ]);
    await page.keyboard.press('Backspace');
    await post('commitTextEdit', {});
    await expect.poll(ended).toEqual(['textCancel']);
  });

  it('counts a change of case as a change, though the site shows the text in capitals either way', async () => {
    await beginEdit('e');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('studio');
    await expect.poll(changes).toEqual([['e-e', 'e', true]]);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Studio');
    await expect.poll(changes).toEqual([
      ['e-e', 'e', true],
      ['e-e', 'e', false]
    ]);
    await post('commitTextEdit', {});
    await expect.poll(ended).toEqual(['textCancel']);
  });

  it('counts formatting in rich text as a change', async () => {
    await beginEdit('r');
    await frame.evaluate(`(() => {
      const t = document.querySelector('[data-so-node="r"] p').firstChild;
      const r = document.createRange();
      r.setStart(t, 0);
      r.setEnd(t, 4);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(changes).toEqual([['e-r', 'r', true]]);
    await post('commitTextEdit', {});
    await expect.poll(ended).toEqual(['textCommit']);
    // What it hands over is the bold the change was.
    const commit = (await messages()).find((m) => m.type === 'textCommit') as unknown as { payload: { rich: unknown } };
    expect(JSON.stringify(commit.payload.rich)).toMatch(/"tag":"(b|strong)"|"b":true/);
  });

  it('commits the casing typed under an uppercase, lowercase or capitalize style (#4057)', async () => {
    await beginEdit('e');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Bespoke interior architecture');
    await post('commitTextEdit', {});
    await expect.poll(ended).toEqual(['textCommit']);
    const commit = (await messages()).find((m) => m.type === 'textCommit') as unknown as { payload: { text: string } };
    expect(commit.payload.text).toBe('Bespoke interior architecture');
    // The style is put back as the page had it.
    expect(await frame.evaluate(`document.querySelector('[data-so-node="e"]').getAttribute('style')`)).toBe('text-transform: uppercase');
    for (const style of ['lowercase', 'capitalize']) {
      await frame.evaluate(`document.querySelector('[data-so-node="e"]').style.textTransform = '${style}'`);
      await beginEdit('e');
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Mixed CASE words');
      await post('commitTextEdit', {});
      await expect.poll(ended).toEqual(['textCommit']);
      const c = (await messages()).find((m) => m.type === 'textCommit') as unknown as { payload: { text: string } };
      expect(c.payload.text).toBe('Mixed CASE words');
    }
  });
});
