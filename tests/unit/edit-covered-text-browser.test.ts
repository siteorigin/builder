/**
 * Marked text that another marked text's link is laid over (#6849), in the real preview bridge and a real browser
 * frame: Foundation's contact card pulls its value's link up over the label, so a tap anywhere on the two calls or
 * emails, and the browser reports the link wherever the label is pressed. In Edit, a press on the label's own letters
 * is the label's, and the edit begun for it takes the presses that follow; the value's letters stay the value's, and
 * Preview keeps the link over both.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';
import { inputReachesFrame } from './frame-input';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
/** One contact method, as Foundation's contact details render and style it, in a placement of its own. */
const method = (node: string, label: string, value: string, { filled = false, link = true } = {}) =>
  `<div style="display: contents" data-so-ctx="page:p" data-so-node="${node}" data-so-code="true"><div class="text${filled ? ' filled' : ''}">` +
  `<span class="label" data-so-text="items.label#a">${label}</span>` +
  `<${link ? 'a href="tel:1"' : 'span'} class="value" data-so-text="items.value#a">${value}</${link ? 'a' : 'span'}></div></div>`;
const FRAME = `<!doctype html><html><head><style>
body{margin:0;padding:40px;font:16px/24px sans-serif}
.text{display:flex;flex-direction:column;gap:2px;width:300px;margin-bottom:40px}
.label{font-size:14px;line-height:20px}
.value{position:relative;display:inline-flex;width:100%;margin-block:-24px -4px;padding-block:24px 4px}
.filled .value{background:linear-gradient(#fff,#fff)}
[data-so-node="studio"] .value{z-index:2}
</style></head><body>
${method('phone', 'Phone number', '555 0100')}
${method('filled', 'Hidden label', '555 0199', { filled: true })}
${method('studio', 'Studio', '12 Harbor Lane, Millbrook', { link: false })}
<script type="module" src="/bridge.js"></script></body></html>`;

type Message = { type: string; payload: Record<string, unknown> };
let browser: Browser;
let page: Page;
let frame: Frame;

const messages = () => page.evaluate<Message[]>(`window.seen`);
const lastOf = async (type: string) => (await messages()).filter((m) => m.type === type).at(-1)?.payload;
const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const desc = (node: string, field: 'label' | 'value') => ({ ctx: 'page:p', node, items: '', bind: `items.${field}#a` });
const at = (node: string, field: 'label' | 'value') => `[data-so-node="${node}"] .${field}`;
/** The middle of a word, where the page shows it. */
const wordIn = (selector: string, word: string) =>
  frame.evaluate<{ x: number; y: number }>(`(() => {
    const n = document.querySelector(${JSON.stringify(selector)}).firstChild;
    const r = document.createRange();
    r.setStart(n, n.nodeValue.indexOf(${JSON.stringify(word)}));
    r.setEnd(n, n.nodeValue.indexOf(${JSON.stringify(word)}) + ${word.length});
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  })()`);
const hitAt = ({ x, y }: { x: number; y: number }) => frame.evaluate<string>(`document.elementFromPoint(${x}, ${y}).className`);
const editing = () => frame.evaluate<string | null>(`document.querySelector('[contenteditable]')?.getAttribute('data-so-text') ?? null`);
const selected = () => frame.evaluate<string>(`getSelection().toString()`);
const styleOf = (selector: string) =>
  frame.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).getAttribute('style') || ''`);

/** Double-click `word`, and begin the edit it asks for as the editor does. */
async function editWord(node: string, field: 'label' | 'value', word: string, editId: string) {
  const p = await wordIn(at(node, field), word);
  await page.mouse.dblclick(p.x, p.y);
  await expect.poll(async () => (await lastOf('dblclick'))?.bind).toEqual(desc(node, field));
  await post('beginTextEdit', { desc: desc(node, field), editId, hit: (await lastOf('dblclick'))!.hit, rich: false });
  await expect.poll(editing).toBe(`items.${field}#a`);
}

describe.skipIf(!browserInstalled)('editing marked text under another text’s link', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 800, height: 600 } });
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
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.keyboard.press('Escape');
    await expect.poll(editing).toBeNull();
    await page.evaluate(`window.seen = []`);
  });

  it('edits the label double-clicked under the value’s link, at the word clicked', async () => {
    // The link is over the label, as the website has it.
    expect(await hitAt(await wordIn(at('phone', 'label'), 'Phone'))).toBe('value');
    await editWord('phone', 'label', 'number', 'e1');
    expect(await selected()).toBe('number');
    await page.keyboard.type('line');
    await page.keyboard.press('Enter');
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc('phone', 'label'), editId: 'e1', text: 'Phone line' });
    await frame.evaluate(`document.querySelector('${at('phone', 'label')}').firstChild.nodeValue = 'Phone number'`);
  });

  it('edits the value double-clicked on its own letters', async () => {
    await editWord('phone', 'value', '0100', 'e2');
    expect(await selected()).toBe('0100');
  });

  it('names the label for a click, a right-click and a pick from Compare sizes too', async () => {
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await page.mouse.click(p.x, p.y);
    await expect.poll(async () => (await lastOf('select'))?.bind).toEqual(desc('phone', 'label'));
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect.poll(async () => (await lastOf('contextmenu'))?.bind).toEqual(desc('phone', 'label'));
    await post('pointAt', { requestId: 'r1', x: p.x, y: p.y, parts: true });
    await expect.poll(async () => (await lastOf('pointed'))?.bind).toEqual(desc('phone', 'label'));
    expect((await lastOf('pointed'))?.place).toMatchObject({ text: 'Phone number' });
  });

  it.each([
    ['phone', 'number', 'Phone'],
    // Its value is laid over it with a z-index of its own.
    ['studio', 'Studio', 'Studio']
  ])('keeps presses on the label in the label while it is edited, and puts the page back after (%s)', async (node, word, pressed) => {
    const before = await styleOf(at(node, 'label'));
    await editWord(node, 'label', word, 'e3');
    const p = await wordIn(at(node, 'label'), pressed);
    await page.mouse.click(p.x, p.y);
    expect(await editing()).toBe('items.label#a');
    await page.mouse.dblclick(p.x, p.y);
    expect((await selected()).trim()).toBe(pressed);
    expect(await editing()).toBe('items.label#a');
    await page.keyboard.press('Escape');
    await expect.poll(editing).toBeNull();
    expect((await styleOf(at(node, 'label'))).trim()).toBe(before.trim());
    expect(await hitAt(p)).toBe('value');
  });

  it('goes from editing the value to the label its box is over, at a press on the label’s letters', async () => {
    await editWord('phone', 'value', '0100', 'e4');
    const p = await wordIn(at('phone', 'label'), 'number');
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => lastOf('textCancel')).toEqual({ desc: desc('phone', 'value'), editId: 'e4' });
    await expect.poll(async () => (await lastOf('select'))?.fromEdit).toBe(true);
    const select = (await lastOf('select'))!;
    expect(select.bind).toEqual(desc('phone', 'label'));
    await post('beginTextEdit', { desc: desc('phone', 'label'), editId: 'e5', hit: select.hit, rich: false });
    await expect.poll(editing).toBe('items.label#a');
    // The caret is in the word pressed, not at the end of the text.
    const offset = await frame.evaluate<number>(`getSelection().anchorOffset`);
    expect(offset).toBeGreaterThan('Phone '.length);
    expect(offset).toBeLessThan('Phone number'.length);
  });

  it('opens the label’s menu, not the writing menu of the value being edited, for a right-click on the label', async () => {
    await editWord('phone', 'value', '0100', 'e7');
    const own = await wordIn(at('phone', 'value'), '555');
    await page.mouse.click(own.x, own.y, { button: 'right' });
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect
      .poll(async () => (await messages()).filter((m) => m.type === 'contextmenu').map((m) => m.payload.bind))
      .toEqual([desc('phone', 'label')]);
  });

  it('keeps a selection dragged from the value’s words up over the label in the value', async () => {
    // A value with no link: Chromium drags a link itself. From a word the double-click left unselected, for the same reason.
    await editWord('studio', 'value', 'Millbrook', 'e6');
    const from = await wordIn(at('studio', 'value'), 'Harbor');
    const to = await wordIn(at('studio', 'label'), 'Studio');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    expect(await editing()).toBe('items.value#a');
    expect(await selected()).toMatch(/^12 Har/);
    expect((await messages()).some((m) => m.type === 'textCancel' || m.type === 'textCommit')).toBe(false);
  });

  it('leaves a press with text that hides what is under it', async () => {
    const p = await wordIn(at('filled', 'label'), 'Hidden');
    await page.mouse.dblclick(p.x, p.y);
    await expect.poll(async () => (await lastOf('dblclick'))?.bind).toEqual(desc('filled', 'value'));
  });
});
