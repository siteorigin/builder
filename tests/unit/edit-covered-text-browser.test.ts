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
/** A code placement's wrapper, as the generator writes it: no box of its own. */
const code = (node: string, inner: string) =>
  `<div style="display: contents" data-so-ctx="page:p" data-so-node="${node}" data-so-code="true">${inner}</div>`;
/** One contact method, as Foundation's contact details render and style it, in a placement of its own. */
const method = (node: string, label: string, value: string, { kind = '', link = true } = {}) => {
  const tag = link ? 'a' : 'span';
  return code(
    node,
    `<div class="text ${kind}"><span class="label" data-so-part="label" data-so-text="items.label#a">${label}</span>` +
      `<${tag} class="value" data-so-part="value"${link ? ' href="https://a.test/"' : ''} data-so-text="items.value#a">${value}</${tag}></div>`
  );
};
const FRAME = `<!doctype html><html><head><style>
body{margin:0;padding:20px;font:16px/24px sans-serif}
.text{display:flex;flex-direction:column;gap:2px;width:300px;margin-bottom:20px}
.label{font-size:14px;line-height:20px}
.value{position:relative;display:inline-flex;width:100%;margin-block:-24px -4px;padding-block:24px 4px}
/* Over the lower part of its label only, as a link given 44px of height is. */
.partly .value{margin-block-start:-12px;padding-block-start:12px}
.filled .value{background:linear-gradient(#fff,#fff)}
.underlined .value{background:linear-gradient(#000,#000) 0 100% / 100% 1px no-repeat}
/* A stacking context around the label that its own z-index could not leave. */
.stacked .label{transform:translateX(0)}
.stacked .value{z-index:2}
.faint .label{opacity:0}
.inner{display:block;height:100%}
.cover{position:absolute;inset:0}
.over{position:relative;width:300px;margin-bottom:20px}
.over a{position:absolute;inset:0}
</style></head><body>
${method('phone', 'Phone number', '555 0100')}
${method('studio', 'Studio', '12 Harbor Lane, Millbrook', { kind: 'stacked', link: false })}
${method('partly', 'Email address', 'hello@a.test', { kind: 'partly' })}
${method('filled', 'Hidden label', '555 0199', { kind: 'filled' })}
${method('underlined', 'Fax', '555 0177', { kind: 'underlined' })}
<div class="over">${code('below', '<span class="label" data-so-text="title">Other component</span>')}${code('above', '<a class="cover" data-so-text="more"></a>')}</div>
<div class="over">${code('slotted', '<span class="label" data-so-text="title">Enclosing words</span><a data-so-ctx="page:p" data-so-node="button" class="button"></a>')}</div>
<div class="over">${code('nested', '<span class="label" data-so-text="title">Nested words</span><div class="cover" data-so-text="wrap"><a data-so-ctx="page:p" data-so-node="inner" class="inner"></a></div>')}</div>
${method('faint', 'Unseen label', '555 0155', { kind: 'faint' })}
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

/** The pointer off every text, where each link has its whole box back. */
const away = () => page.mouse.move(650, 780);
/** Everything the bridge has sent so far, once it has all arrived: messages from one frame arrive in order. */
async function flushed(): Promise<Message[]> {
  await page.evaluate(`window.seen = window.seen.filter((m) => m.type !== 'flushed')`);
  await frame.evaluate(`parent.postMessage({ sessionId: 'so-test', type: 'flushed' }, '*')`);
  await expect.poll(async () => (await messages()).some((m) => m.type === 'flushed')).toBe(true);
  return messages();
}
const setMode = async (mode: 'edit' | 'preview') => {
  await post('mode', { mode });
  await frame.waitForSelector(mode === 'edit' ? 'html[data-so-editing]' : 'html:not([data-so-editing])', { state: 'attached' });
};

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
    page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:800px"></iframe></body>`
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
    await away();
    await flushed();
    await page.evaluate(`window.seen = []`);
  });

  it.each([
    ['phone', 'number', 'Phone line'],
    ['studio', 'Studio', 'line'],
    ['partly', 'address', 'Email line'],
    ['underlined', 'Fax', 'line']
  ])('edits the label double-clicked under the value’s box, at the word clicked (%s)', async (node, word, typed) => {
    const label = at(node, 'label');
    const shown = await frame.evaluate<string>(`document.querySelector('${label}').textContent`);
    const p = await wordIn(label, word);
    // The lower part of the letters, which every one of these values is over, as the website has it.
    const low = { x: p.x, y: p.y + 5 };
    expect(await hitAt(low)).toBe('value');
    await page.mouse.dblclick(low.x, low.y);
    await expect.poll(async () => (await lastOf('dblclick'))?.bind).toEqual(desc(node, 'label'));
    await post('beginTextEdit', { desc: desc(node, 'label'), editId: 'e1', hit: (await lastOf('dblclick'))!.hit, rich: false });
    await expect.poll(editing).toBe('items.label#a');
    expect(await selected()).toBe(word);
    await page.keyboard.type('line');
    await page.keyboard.press('Enter');
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc(node, 'label'), editId: 'e1', text: typed });
    await frame.evaluate(`document.querySelector('${label}').firstChild.nodeValue = ${JSON.stringify(shown)}`);
    // The value has its whole box back, and its markup as the page wrote it.
    await away();
    await expect.poll(() => hitAt(low)).toBe('value');
    expect(await frame.evaluate(`document.querySelector('${at(node, 'value')}').hasAttribute('style')`)).toBe(false);
  });

  it('edits the value double-clicked on its own letters', async () => {
    await editWord('phone', 'value', '0100', 'e2');
    expect(await selected()).toBe('0100');
  });

  it('names the label for a hover, a click and a right-click', async () => {
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await page.mouse.move(p.x, p.y);
    const part = { node: 'phone', part: 'label' };
    await expect.poll(async () => ((await lastOf('hover'))?.chain as unknown[])?.[0]).toMatchObject(part);
    await page.mouse.click(p.x, p.y);
    await expect.poll(async () => (await lastOf('select'))?.bind).toEqual(desc('phone', 'label'));
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect.poll(async () => (await lastOf('contextmenu'))?.bind).toEqual(desc('phone', 'label'));
    // Down to the value's own letters: the value's again.
    const v = await wordIn(at('phone', 'value'), '555');
    await page.mouse.move(v.x, v.y);
    await expect.poll(async () => ((await lastOf('hover'))?.chain as unknown[])?.[0]).toMatchObject({ node: 'phone', part: 'value' });
  });

  it('names the label and its word for a pick from Compare sizes, whose frames show the page in Preview, and for a comment pin', async () => {
    const p = await wordIn(at('phone', 'label'), 'number');
    await setMode('preview');
    try {
      await post('pointAt', { requestId: 'r1', x: p.x, y: p.y, parts: true });
      await expect.poll(async () => (await lastOf('pointed'))?.requestId).toBe('r1');
      const pointed = (await lastOf('pointed'))!;
      expect(pointed.bind).toEqual(desc('phone', 'label'));
      const place = pointed.place as { text: string; char: number };
      expect(place.text).toBe('Phone number');
      expect(place.char).toBeGreaterThanOrEqual('Phone '.length);
      await post('pointAt', { requestId: 'r2', x: p.x, y: p.y, pin: true });
      await expect.poll(async () => (await lastOf('pointed'))?.requestId).toBe('r2');
      expect(await hitAt(p)).toBe('value');
    } finally {
      await setMode('edit');
    }
  });

  it('leaves the link its whole box in Preview, for a press on the label to follow it', async () => {
    const p = await wordIn(at('phone', 'label'), 'Phone');
    // On the label as Edit ends: the link takes the pointer back with it.
    await page.mouse.move(p.x, p.y);
    await expect.poll(() => hitAt(p)).toBe('label');
    await setMode('preview');
    try {
      expect(await hitAt(p)).toBe('value');
      await page.mouse.click(p.x, p.y);
      await expect.poll(async () => (await lastOf('externalLink'))?.href).toBe('https://a.test/');
    } finally {
      await setMode('edit');
    }
    // Back in Edit with the pointer where it was: the label's again before it moves.
    await expect.poll(() => hitAt(p)).toBe('label');
  });

  it.each([
    ['phone', 'number', 'Phone'],
    ['studio', 'Studio', 'Studio']
  ])('keeps presses on the label in the label while it is edited (%s)', async (node, word, pressed) => {
    await editWord(node, 'label', word, 'e3');
    const p = await wordIn(at(node, 'label'), pressed);
    // Off the label and back, so it is reached again while it is edited.
    await away();
    await expect.poll(() => hitAt(p)).toBe('value');
    await page.mouse.click(p.x, p.y);
    expect(await editing()).toBe('items.label#a');
    await page.mouse.dblclick(p.x, p.y);
    expect((await selected()).trim()).toBe(pressed);
    expect(await editing()).toBe('items.label#a');
    expect((await flushed()).some((m) => m.type === 'textCancel')).toBe(false);
  });

  it('goes from editing the value to the label its box is over, at a press on the label’s letters', async () => {
    await editWord('phone', 'value', '0100', 'e4');
    await page.keyboard.type('0111');
    const p = await wordIn(at('phone', 'label'), 'number');
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => lastOf('textCommit')).toEqual({ desc: desc('phone', 'value'), editId: 'e4', text: '555 0111' });
    await expect.poll(async () => (await lastOf('select'))?.fromEdit).toBe(true);
    const select = (await lastOf('select'))!;
    expect(select.bind).toEqual(desc('phone', 'label'));
    await post('beginTextEdit', { desc: desc('phone', 'label'), editId: 'e5', hit: select.hit, rich: false });
    await expect.poll(editing).toBe('items.label#a');
    // The caret is in the word pressed, not at the end of the text.
    const caret = await frame.evaluate<{ offset: number; x: number }>(
      `(() => { const r = getSelection().getRangeAt(0); return { offset: r.startOffset, x: r.getBoundingClientRect().x }; })()`
    );
    expect(caret.offset).toBeGreaterThan('Phone '.length);
    // Within a letter of where it was pressed.
    expect(Math.abs(caret.x - p.x)).toBeLessThan(10);
    await frame.evaluate(`document.querySelector('${at('phone', 'value')}').firstChild.nodeValue = '555 0100'`);
  });

  it('opens the label’s menu, not the writing menu of the value being edited, for a right-click on the label', async () => {
    await editWord('phone', 'value', '0100', 'e7');
    const own = await wordIn(at('phone', 'value'), '555');
    await page.mouse.click(own.x, own.y, { button: 'right' });
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const menus = (await flushed()).filter((m) => m.type === 'contextmenu').map((m) => m.payload.bind);
    expect(menus).toEqual([desc('phone', 'label')]);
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
    expect((await flushed()).some((m) => m.type === 'textCancel' || m.type === 'textCommit')).toBe(false);
  });

  it.each([
    ['filled', 'Hidden'],
    ['faint', 'Unseen']
  ])('leaves a press with the text on top where the text under it does not show (%s)', async (node, word) => {
    const p = await wordIn(at(node, 'label'), word);
    await page.mouse.dblclick(p.x, p.y);
    await expect.poll(async () => (await lastOf('dblclick'))?.bind).toEqual(desc(node, 'value'));
  });

  it('reaches the label again under a pointer that stayed put, over a value the page rendered again', async () => {
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await page.mouse.move(p.x, p.y);
    await expect.poll(() => hitAt(p)).toBe('label');
    await frame.evaluate(`(() => { const v = document.querySelector('${at('phone', 'value')}'); v.replaceWith(v.cloneNode(true)); })()`);
    await frame.evaluate(`document.querySelector('${at('phone', 'value')}').removeAttribute('style')`);
    await expect.poll(() => hitAt(p)).toBe('label');
  });

  it('reaches the label a scroll brings under the pointer, and not while a button is held', async () => {
    const scrollBy = (y: number) => frame.evaluate(`scrollBy(0, ${y})`);
    const settled = () => frame.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))`);
    await frame.evaluate(`document.body.style.paddingBottom = '2000px'`);
    const label = await wordIn(at('studio', 'label'), 'Studio');
    const value = await wordIn(at('studio', 'value'), '12');
    const by = value.y - label.y;
    try {
      // On the value's letters, and the page scrolls back to put the label's there.
      await scrollBy(by);
      await settled();
      await page.mouse.move(label.x, label.y);
      await expect.poll(() => hitAt(label)).toBe('value');
      await scrollBy(-by);
      await expect.poll(() => hitAt(label)).toBe('label');
      await scrollBy(by);
      await expect.poll(() => hitAt(label)).toBe('value');
      await page.mouse.down();
      await scrollBy(-by);
      await settled();
      expect(await hitAt(label)).toBe('value');
      await page.mouse.up();
      await expect.poll(() => hitAt(label)).toBe('label');
    } finally {
      await frame.evaluate(`document.body.style.paddingBottom = ''`);
    }
  });

  it('gives the value its pointer back where a drag from the label is let go, with no move after it', async () => {
    await editWord('studio', 'label', 'Studio', 'e8');
    await page.keyboard.press('End');
    const from = await wordIn(at('studio', 'label'), 'Studio');
    const to = await wordIn(at('studio', 'value'), 'Harbor');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    expect(await hitAt(to)).toBe('value');
  });

  it('keeps the label reached by the pointer through a question about another point of the page', async () => {
    const p = await wordIn(at('phone', 'label'), 'Phone');
    const other = await wordIn(at('studio', 'label'), 'Studio');
    await page.mouse.move(p.x, p.y);
    await post('pointAt', { requestId: 'q1', x: other.x, y: other.y, parts: true });
    await expect.poll(async () => (await lastOf('pointed'))?.requestId).toBe('q1');
    expect((await lastOf('pointed'))?.bind).toEqual(desc('studio', 'label'));
    expect(await hitAt(p)).toBe('label');
    expect(await hitAt(other)).toBe('value');
  });

  it('puts back a style of the page’s own on the value', async () => {
    const value = `document.querySelector('${at('phone', 'value')}')`;
    const p = await wordIn(at('phone', 'label'), 'Phone');
    await frame.evaluate(`${value}.setAttribute('style', 'pointer-events: auto')`);
    await page.mouse.move(p.x, p.y);
    await expect.poll(() => hitAt(p)).toBe('label');
    await away();
    await expect.poll(() => frame.evaluate(`${value}.style.cssText`)).toBe('pointer-events: auto;');
    await frame.evaluate(`${value}.removeAttribute('style')`);
  });

  it('leaves a press with another component, or content placed in a slot, laid over the text', async () => {
    const below = await wordIn('[data-so-node="below"] .label', 'Other');
    await page.mouse.click(below.x, below.y);
    await expect.poll(async () => (await lastOf('select'))?.bind).toMatchObject({ node: 'above', bind: 'more' });
    const enclosing = await wordIn('[data-so-node="slotted"] .label', 'Enclosing');
    await page.mouse.click(enclosing.x, enclosing.y);
    await expect.poll(async () => ((await lastOf('select'))?.chain as unknown[])?.[0]).toMatchObject({ node: 'button' });
    expect((await lastOf('select'))?.bind).toBeUndefined();
    // Placed inside marked text laid over another: still the placed element's, not the text under its wrapper.
    const nested = await wordIn('[data-so-node="nested"] .label', 'Nested');
    await page.mouse.click(nested.x, nested.y);
    await expect.poll(async () => ((await lastOf('select'))?.chain as unknown[])?.[0]).toMatchObject({ node: 'inner' });
  });
});
