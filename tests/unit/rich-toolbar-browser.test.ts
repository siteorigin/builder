/**
 * The formatting toolbar shown while rich text is edited on the canvas runs the real preview bridge in a real
 * browser frame on another origin, as the editor's preview is: links and lists are made with its buttons alone,
 * from the pointer or the keyboard, each command is one step of the text's own Undo, and what the edit leaves is
 * read back into blocks the way the editor reads it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blocksFromDom, richDom } from '../../src/renderer/src/lib/richtext';
import { inlineLinkProblem } from '../../src/renderer/src/lib/link-problems';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const RICH =
  '<p>Intro words here</p><ul class="so-rich--bullet"><li>Alpha</li><li><strong>Beta</strong> <a href="/about/">link</a></li><li>Gamma</li></ul><p>Outro</p>';
const FRAME = `<!doctype html><html><head><style>body{margin:0;padding-top:60px;font:18px/1.4 sans-serif}li{color:#333;font-weight:400}strong{font-weight:700}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <div class="so-rich" data-so-node="r" data-so-ctx="page:p">${RICH}</div>
  <h1 data-so-node="h" data-so-ctx="page:p">Plain heading</h1>
  <ul class="so-rich so-rich--bullet" data-so-node="l" data-so-ctx="page:p"><li>Only items</li></ul>
  <p class="so-rich" data-so-node="q" data-so-ctx="page:p">One <strong>paragraph</strong></p>
  <span class="so-rich" data-so-node="n" data-so-ctx="page:p">A line</span>
  <h2 class="so-rich" data-so-node="t" data-so-ctx="page:p">A title</h2>
  <section class="so-rich" data-so-node="c" data-so-ctx="page:p"><p>A section's words</p></section>
</main><script type="module" src="/bridge.js"></script></body></html>`;
const pages = { pg_about: { id: 'pg_about', route: '/about/' } };

let browser: Browser;
let page: Page;
let frame: Frame;

type Message = { type: string; payload: { rich?: unknown; editId?: string } };
const messages = () => page.evaluate<Message[]>(`window.seen`);
const post = (type: string, payload: unknown) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
async function beginEdit(node: string) {
  await page.evaluate(`window.seen = []`);
  await post('beginTextEdit', { desc: { ctx: 'page:p', node, items: '' }, editId: `e-${node}` });
  await expect.poll(async () => (await messages()).some((m) => m.type === 'textEditStarted')).toBe(true);
}
const rich = () => frame.innerHTML('[data-so-node="r"]');
const setRich = (html: string) => frame.evaluate(`document.querySelector('[data-so-node="r"]').innerHTML = ${JSON.stringify(html)}`);
/** The toolbar button with keyboard focus, by its name. */
const focusedButton = `(() => { const a = document.activeElement; const b = a && a.shadowRoot && a.shadowRoot.activeElement; return b ? b.getAttribute('aria-label') : null; })()`;
const toolbar = () => frame.getByRole('toolbar', { name: 'Text formatting' });
const button = (name: string) => toolbar().getByRole('button', { name, exact: true });
/** Select `word` in the edited text (or put the caret `at` characters into it). In-page code is a string: it runs
 *  in the frame, outside this file's (Node) type checking. */
const select = (word: string, at?: number) =>
  frame.evaluate(`(() => {
    const word = ${JSON.stringify(word)}, at = ${JSON.stringify(at ?? null)};
    const el = document.querySelector('[data-so-node="r"]');
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.nodeValue.indexOf(word);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i + (at === null ? 0 : at));
      r.setEnd(n, at === null ? i + word.length : i + at);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      return;
    }
    throw new Error(word + ' not found');
  })()`);
const undo = () => frame.evaluate(`document.execCommand('undo')`);
const redo = () => frame.evaluate(`document.execCommand('redo')`);
/** Hand the edit back as the editor does on save, and read what it left the way the editor reads it. */
async function committed() {
  await post('commitTextEdit', {});
  await expect.poll(async () => (await messages()).some((m) => m.type === 'textCommit' || m.type === 'textCancel')).toBe(true);
  const ends = (await messages()).filter((m) => m.type === 'textCommit' || m.type === 'textCancel');
  expect(ends).toHaveLength(1);
  const dom = richDom(ends[0].payload.rich);
  expect(dom).not.toBeNull();
  return blocksFromDom(dom!, pages).blocks;
}
describe.skipIf(!browserInstalled)('the formatting toolbar while rich text is edited', () => {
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
    // The host stands in for the editor: it answers the link field's check of each destination, as Canvas does.
    await page.exposeFunction('soLinkProblem', (href: string) => inlineLinkProblem(href, pages, { services: '/services/' }));
    await page.addInitScript(`if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', async (e) => {
      if (!e.data || e.data.sessionId !== 'so-test') return;
      window.seen.push({ type: e.data.type, payload: e.data.payload });
      if (e.data.type !== 'checkLink') return;
      const problem = await window.soLinkProblem(e.data.payload.href);
      e.source.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'linkChecked', payload: { check: e.data.payload.check, ...(problem ? { problem } : {}) } }, '*');
    }); }`);
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  beforeEach(async () => {
    // Every test starts from the same text, with nothing being edited.
    await post('commitTextEdit', {});
    await setRich(RICH);
    await page.evaluate(`document.querySelector('iframe').focus()`);
  });
  afterAll(async () => {
    await browser?.close();
  });

  it('shows only while rich text is edited, outside the text itself', async () => {
    await expect.poll(() => toolbar().count()).toBe(0);
    await beginEdit('h');
    expect(await toolbar().count()).toBe(0);
    await post('commitTextEdit', {});
    await beginEdit('r');
    await expect.poll(() => toolbar().count()).toBe(1);
    expect(await rich()).toBe(RICH);
    await post('commitTextEdit', {});
    await expect.poll(() => toolbar().count()).toBe(0);
  });

  it('suggests collection indexes after the pages, marked, and keeps them room among many matches (#6930)', async () => {
    await page.evaluate(`window.seen = []`);
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `Services ${i}`, route: `/services-${i}/` }));
    await post('beginTextEdit', {
      desc: { ctx: 'page:p', node: 'r', items: '' },
      editId: 'e-index',
      pages: [
        ...many,
        ...['a', 'b', 'c'].map((n) => ({ title: `Services ${n}`, route: `/services-${n}/`, index: true })),
        { title: 'Services', route: '/services/', index: true }
      ]
    });
    await expect.poll(async () => (await messages()).some((m) => m.type === 'textEditStarted')).toBe(true);
    await select('words');
    await button('Link').click();
    const field = frame.getByRole('combobox', { name: 'Link destination' });
    await field.fill('services');
    const options = frame.getByRole('option');
    await expect.poll(() => options.count()).toBe(6);
    // Three places each, the index named exactly first among its kind.
    const exact = options.nth(3);
    expect((await exact.innerText()).replace(/\s+/g, ' ')).toBe('Services Collection index /services/');
    await exact.click();
    await expect.poll(rich).toContain('<a href="/services/">words</a>');
    await post('commitTextEdit', {});
    // The frame is the other tests' too: it takes its suggestions away again.
    await post('beginTextEdit', { desc: { ctx: 'page:p', node: 'r', items: '' }, editId: 'e-index-done', pages: [] });
  });

  it('adds, changes and removes a link on selected words with the pointer alone', async () => {
    await beginEdit('r');
    await select('words');
    await button('Link').click();
    const field = frame.getByRole('combobox', { name: 'Link destination' });
    await field.fill('/about/');
    await field.press('Enter');
    await expect.poll(rich).toContain('Intro <a href="/about/">words</a> here');
    // The caret in a link: the button edits it.
    await select('words', 2);
    await button('Edit link').click();
    expect(await field.inputValue()).toBe('/about/');
    await field.fill('example.com');
    await frame.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(rich).toContain('<a href="https://example.com">words</a>');
    await select('words', 2);
    await button('Edit link').click();
    await frame.getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect.poll(rich).toContain('<p>Intro words here</p>');
    expect(await frame.getAttribute('[data-so-node="r"]', 'contenteditable')).toBe('true');
    expect((await messages()).map((m) => m.type)).not.toContain('textCommit');
  });

  it('makes a paragraph a list item, numbers the list, and takes the item out again, each one Undo step', async () => {
    await beginEdit('r');
    await select('Outro', 1);
    await button('Bulleted list').click();
    // A paragraph next to a list of its kind joins it, as it would once saved.
    await expect.poll(rich).toMatch(/<li>Gamma<\/li><li>Outro<\/li><\/ul>$/);
    expect(await button('Bulleted list').getAttribute('aria-pressed')).toBe('true');
    await button('Numbered list').click();
    await expect.poll(rich).toMatch(/^<p>Intro words here<\/p><ol class="so-rich--number"><li>Alpha<\/li>.*<li>Outro<\/li><\/ol>$/);
    expect(await button('Numbered list').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toMatch(/<li>Gamma<\/li><li>Outro<\/li><\/ul>$/);
    await redo();
    await expect.poll(rich).toMatch(/<li>Outro<\/li><\/ol>$/);
    // Redo leaves the whole list selected: with the caret in one item, only that item leaves the list.
    await select('Outro', 1);
    await button('Numbered list').click();
    await expect.poll(rich).not.toContain('<li>Outro');
    expect(await committed()).toEqual([
      { type: 'p', spans: [{ text: 'Intro words here' }] },
      {
        type: 'ol',
        items: [
          [{ text: 'Alpha' }],
          [{ text: 'Beta', strong: true }, { text: ' ' }, { text: 'link', link: { type: 'page', target: 'pg_about' } }],
          [{ text: 'Gamma' }]
        ]
      },
      { type: 'p', spans: [{ text: 'Outro' }] }
    ]);
  });

  it('switches a whole list to the other kind with the caret in one item, and back, each one Undo step', async () => {
    await beginEdit('r');
    await select('Beta', 2);
    await button('Numbered list').click();
    await expect
      .poll(rich)
      .toBe(
        '<p>Intro words here</p><ol class="so-rich--number"><li>Alpha</li><li><strong>Beta</strong> <a href="/about/">link</a></li><li>Gamma</li></ol><p>Outro</p>'
      );
    // The caret stays where it was, so the next command acts on the same item.
    expect(
      await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset, getSelection().isCollapsed]`)
    ).toEqual(['Beta', 2, true]);
    expect(await button('Numbered list').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toBe(RICH);
    await redo();
    await button('Bulleted list').click();
    await expect
      .poll(rich)
      .toBe(
        '<p>Intro words here</p><ul class="so-rich--bullet"><li>Alpha</li><li><strong>Beta</strong> <a href="/about/">link</a></li><li>Gamma</li></ul><p>Outro</p>'
      );
  });

  it('adds, moves and removes list items, keeping their marks and links, each one Undo step', async () => {
    await beginEdit('r');
    await select('Beta', 2);
    expect(await button('Move item up').getAttribute('aria-disabled')).toBeNull();
    await button('Move item up').click();
    await expect
      .poll(rich)
      .toContain('<ul class="so-rich--bullet"><li><strong>Beta</strong> <a href="/about/">link</a></li><li>Alpha</li><li>Gamma</li></ul>');
    expect(await button('Move item up').getAttribute('aria-disabled')).toBe('true');
    // The caret stays in the moved item's words, where it was in them.
    expect(await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset]`)).toEqual(['Beta', 2]);
    await button('Move item down').click();
    await button('Move item down').click();
    await expect
      .poll(rich)
      .toContain('<ul class="so-rich--bullet"><li>Alpha</li><li>Gamma</li><li><strong>Beta</strong> <a href="/about/">link</a></li></ul>');
    expect(await button('Move item down').getAttribute('aria-disabled')).toBe('true');
    await undo();
    await expect
      .poll(rich)
      .toContain('<ul class="so-rich--bullet"><li>Alpha</li><li><strong>Beta</strong> <a href="/about/">link</a></li><li>Gamma</li></ul>');
    await button('Add item').click();
    // The new item's words are selected, so typing replaces them.
    expect(await frame.evaluate(`getSelection().toString()`)).toBe('New item');
    await page.keyboard.type('Delta');
    await expect.poll(rich).toContain('<li>Delta</li><li>Gamma</li>');
    await select('Alpha', 1);
    await button('Remove item').click();
    await expect.poll(rich).toContain('<ul class="so-rich--bullet"><li><strong>Beta</strong>');
    await undo();
    await expect.poll(rich).toContain('<ul class="so-rich--bullet"><li>Alpha</li>');
    expect(await committed()).toEqual([
      { type: 'p', spans: [{ text: 'Intro words here' }] },
      {
        type: 'ul',
        items: [
          [{ text: 'Alpha' }],
          [{ text: 'Beta', strong: true }, { text: ' ' }, { text: 'link', link: { type: 'page', target: 'pg_about' } }],
          [{ text: 'Delta' }],
          [{ text: 'Gamma' }]
        ]
      },
      { type: 'p', spans: [{ text: 'Outro' }] }
    ]);
  });

  it('leaves an empty item to type in when the only item is removed', async () => {
    await setRich('<p>Intro</p><ol class="so-rich--number"><li>Only</li></ol><p>Outro</p>');
    await beginEdit('r');
    await frame.evaluate(`getSelection().collapse(document.querySelector('[data-so-node="r"] li').firstChild, 2)`);
    await button('Remove item').click();
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li><br></li></ol><p>Outro</p>');
    await page.keyboard.type('Again');
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li>Again</li></ol><p>Outro</p>');
  });

  it('sits below the text, clear of the editor’s selection chip above it', async () => {
    await beginEdit('r');
    await expect.poll(() => toolbar().count()).toBe(1);
    const text = await frame.locator('[data-so-node="r"]').boundingBox();
    const bar = await toolbar().boundingBox();
    expect(bar!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
  });

  it('shows the markers of a list it makes at once, as the site draws them from the list’s class', async () => {
    await setRich('<p>One</p><h3>Heading</h3><p>Two</p>');
    await beginEdit('r');
    await select('One', 1);
    await button('Bulleted list').click();
    // The browser puts a list made from a lone paragraph inside it; the editor reads that as the list alone.
    await expect.poll(rich).toBe('<p><ul class="so-rich--bullet"><li>One</li></ul></p><h3>Heading</h3><p>Two</p>');
    await select('Two', 1);
    await button('Numbered list').click();
    await expect
      .poll(rich)
      .toBe('<p><ul class="so-rich--bullet"><li>One</li></ul></p><h3>Heading</h3><p><ol class="so-rich--number"><li>Two</li></ol></p>');
    expect(await committed()).toEqual([
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'h3', spans: [{ text: 'Heading' }] },
      { type: 'ol', items: [[{ text: 'Two' }]] }
    ]);
  });

  it('turns a whole check list into a bulleted one, keeping the paragraph after it, in one Undo step', async () => {
    const CHECK = '<p>Intro</p><ul class="so-rich--check"><li>A <a href="/about/">link</a></li><li>B</li></ul><p>Outro</p>';
    await setRich(CHECK);
    await beginEdit('r');
    await select('B', 1);
    expect(await button('Bulleted list').getAttribute('aria-pressed')).toBe('false');
    await button('Bulleted list').click();
    await expect
      .poll(rich)
      .toBe('<p>Intro</p><ul class="so-rich--bullet"><li>A <a href="/about/">link</a></li><li>B</li></ul><p>Outro</p>');
    expect(await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset]`)).toEqual(['B', 1]);
    expect(await button('Bulleted list').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toBe(CHECK);
  });

  it('makes a check list a numbered one with Numbered list', async () => {
    await setRich('<p>Intro</p><ul class="so-rich--check"><li>A</li><li>B</li></ul><p>Outro</p>');
    await beginEdit('r');
    await select('B', 1);
    await button('Numbered list').click();
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li>A</li><li>B</li></ol><p>Outro</p>');
  });

  it('moves to the top of the window when the toolbar would cover the caret', async () => {
    await frame.evaluate(`document.body.style.paddingTop = '430px'`);
    try {
      await beginEdit('r');
      await select('Outro', 2);
      const text = await frame.locator('[data-so-node="r"]').boundingBox();
      await expect
        .poll(async () => {
          const bar = await toolbar().boundingBox();
          return bar ? bar.y + bar.height : Infinity;
        })
        .toBeLessThan(text!.y);
      expect((await toolbar().boundingBox())!.y).toBeLessThan(20);
    } finally {
      await post('commitTextEdit', {});
      await frame.evaluate(`document.body.style.paddingTop = ''`);
    }
  });

  it('keeps the caret on its item when the list it switches to joins a list beside it, and keeps a selection’s direction', async () => {
    await setRich('<ol class="so-rich--number"><li>First</li></ol><ul class="so-rich--bullet"><li>Target</li><li>Last</li></ul>');
    await beginEdit('r');
    await select('Target', 2);
    await button('Numbered list').click();
    await expect.poll(rich).toBe('<ol class="so-rich--number"><li>First</li><li>Target</li><li>Last</li></ol>');
    expect(await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset]`)).toEqual(['Target', 2]);
    await button('Remove item').click();
    await expect.poll(rich).toBe('<ol class="so-rich--number"><li>First</li><li>Last</li></ol>');
    // A selection made backwards (Shift+Left) still runs backwards after the switch.
    await frame.evaluate(
      `(() => { const t = [...document.querySelectorAll('[data-so-node="r"] li')].find((li) => li.textContent === 'Last').firstChild; getSelection().setBaseAndExtent(t, 3, t, 1); })()`
    );
    await button('Bulleted list').click();
    await expect.poll(rich).toContain('<ul');
    expect(
      await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset, getSelection().focusOffset]`)
    ).toEqual(['Last', 3, 1]);
  });

  it('keeps two links to the same place apart when their words have the same marks', async () => {
    await setRich('<p><a href="/about/">First</a> <a href="/about/">second</a></p>');
    await beginEdit('r');
    await select('second', 2);
    await button('Edit link').click();
    await frame.getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect.poll(rich).toBe('<p><a href="/about/">First</a> second</p>');
  });

  it('keeps two plain links apart even when one holds a line break', async () => {
    await setRich('<p><a href="/about/">First<br>line</a> <a href="/about/">second</a></p>');
    await beginEdit('r');
    await select('second', 2);
    await button('Edit link').click();
    await frame.getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect.poll(rich).toBe('<p><a href="/about/">First<br>line</a> second</p>');
  });

  it('takes every part of a link whose first part mixes bold and plain words', async () => {
    await setRich('<p><a href="/about/"><b>First</b><br>line</a><a href="/about/"><strong> second</strong></a> end</p>');
    await beginEdit('r');
    await select('second', 2);
    await button('Edit link').click();
    await frame.getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect.poll(rich).not.toContain('<a');
  });

  it('keeps the caret on its side of a line break when the list changes kind', async () => {
    await setRich('<ul class="so-rich--bullet"><li>First<br>Second</li><li>Other</li></ul>');
    await beginEdit('r');
    await frame.evaluate(`getSelection().collapse(document.querySelector('[data-so-node="r"] li').lastChild, 0)`);
    await button('Numbered list').click();
    await expect.poll(rich).toContain('<ol');
    expect(await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset]`)).toEqual(['Second', 0]);
  });

  it('changes and removes a link over words with different marks as one link', async () => {
    // As the page shows it: the parts of one link, with the page's own markers between them.
    await setRich('<p>Meet <a href="/about/"><strong>local</strong></a><!----><a href="/about/"> makers</a> today</p>');
    await beginEdit('r');
    await select('makers', 2);
    await button('Edit link').click();
    const field = frame.getByRole('combobox', { name: 'Link destination' });
    await field.fill('example.com');
    await field.press('Enter');
    await expect.poll(async () => (await rich()).match(/href="https:\/\/example\.com"/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(await rich()).not.toContain('/about/');
    await select('makers', 2);
    await button('Edit link').click();
    await frame.getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect.poll(rich).not.toContain('<a');
    expect(await rich()).toContain('<strong>local</strong>');
  });

  it('keeps typing after removing the only item its own Undo step', async () => {
    await setRich('<p>Intro</p><ol class="so-rich--number"><li>Only</li></ol><p>Outro</p>');
    await beginEdit('r');
    await frame.evaluate(`getSelection().collapse(document.querySelector('[data-so-node="r"] li').firstChild, 2)`);
    await button('Remove item').click();
    await page.keyboard.type('Again');
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li>Again</li></ol><p>Outro</p>');
    await undo();
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li><br></li></ol><p>Outro</p>');
    await undo();
    await expect.poll(rich).toBe('<p>Intro</p><ol class="so-rich--number"><li>Only</li></ol><p>Outro</p>');
  });

  it('starts no edit asked for after the page went to Preview, and tells the editor so', async () => {
    await page.evaluate(`window.seen = []`);
    await post('mode', { mode: 'preview' });
    await post('beginTextEdit', { desc: { ctx: 'page:p', node: 'r', items: '' }, editId: 'late' });
    await expect.poll(async () => (await messages()).find((m) => m.type === 'textCancel')?.payload.editId).toBe('late');
    expect(await toolbar().count()).toBe(0);
    expect(await frame.getAttribute('[data-so-node="r"]', 'contenteditable')).toBeNull();
    await post('mode', { mode: 'edit' });
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  });

  it('works from the keyboard: Tab reaches the toolbar, its commands keep the edit, and Tab onward ends it', async () => {
    await beginEdit('r');
    await select('Gamma', 2);
    await page.keyboard.press('Tab');
    await expect.poll(() => frame.evaluate(focusedButton)).toBe('Bold');
    // Arrow keys move along it; Enter runs the focused command on the text's selection and goes back to the text.
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => frame.evaluate(focusedButton)).toBe('Move item up');
    await page.keyboard.press('Enter');
    await expect
      .poll(rich)
      .toContain('<ul class="so-rich--bullet"><li>Alpha</li><li>Gamma</li><li><strong>Beta</strong> <a href="/about/">link</a></li></ul>');
    expect(await frame.evaluate(`document.activeElement && document.activeElement.getAttribute('data-so-node')`)).toBe('r');
    // Shift+Tab and Escape in the toolbar go back to the text too, with the selection it had.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await frame.evaluate(`document.activeElement && document.activeElement.getAttribute('data-so-node')`)).toBe('r');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    expect(await frame.evaluate(`document.activeElement && document.activeElement.getAttribute('data-so-node')`)).toBe('r');
    expect(await frame.evaluate(`getSelection().anchorNode.textContent`)).toBe('Gamma');
    expect((await messages()).map((m) => m.type)).not.toContain('textCommit');
    // The link field from the keyboard: Enter applies it and goes back to the text.
    await select('Intro');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Home');
    await expect.poll(() => frame.evaluate(focusedButton)).toBe('Bold');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => frame.evaluate(focusedButton)).toBe('Italic');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => frame.evaluate(focusedButton)).toBe('Link');
    await page.keyboard.press('Enter');
    await expect.poll(() => frame.getByRole('combobox', { name: 'Link destination' }).count()).toBe(1);
    await page.keyboard.type('/about/');
    await page.keyboard.press('Enter');
    await expect.poll(rich).toContain('<p><a href="/about/">Intro</a> words here</p>');
    // Tab past the toolbar ends the edit, once.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await messages()).filter((m) => m.type === 'textCommit').length).toBe(1);
    await expect.poll(() => toolbar().count()).toBe(0);
  });

  it('makes a paragraph a subheading or a quote and back, pressed as the caret moves, each one Undo step', async () => {
    await beginEdit('r');
    for (const name of ['Heading 3', 'Heading 4', 'Quote']) expect(await button(name).getAttribute('aria-pressed')).toBe('false');
    await select('words', 2);
    await button('Heading 3').click();
    await expect.poll(rich).toMatch(/^<h3>Intro words here<\/h3><ul /);
    expect(await button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    // The caret stays in the words, so the next command acts on the same block.
    expect(
      await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset, getSelection().isCollapsed]`)
    ).toEqual(['Intro words here', 8, true]);
    // The pressed state follows the caret.
    await select('Outro', 1);
    await expect.poll(() => button('Heading 3').getAttribute('aria-pressed')).toBe('false');
    await select('Intro', 1);
    await expect.poll(() => button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    // Heading 4 changes the subheading's level; Undo puts the level back in one step, Redo takes it again.
    await button('Heading 4').click();
    await expect.poll(rich).toMatch(/^<h4>Intro words here<\/h4><ul /);
    expect(await button('Heading 3').getAttribute('aria-pressed')).toBe('false');
    expect(await button('Heading 4').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toMatch(/^<h3>Intro words here<\/h3><ul /);
    await redo();
    await expect.poll(rich).toMatch(/^<h4>Intro words here<\/h4><ul /);
    // Pressed again, it is a paragraph again.
    await select('Intro', 1);
    await button('Heading 4').click();
    await expect.poll(rich).toBe(RICH);
    await select('Outro', 1);
    await button('Quote').click();
    await expect.poll(rich).toMatch(/<\/ul><blockquote>Outro<\/blockquote>$/);
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toBe(RICH);
    await redo();
    await expect.poll(rich).toMatch(/<\/ul><blockquote>Outro<\/blockquote>$/);
    // Pressed again, the quote is a paragraph again; Quote once more puts it back.
    await select('Outro', 1);
    await button('Quote').click();
    await expect.poll(rich).toBe(RICH);
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('false');
    await button('Quote').click();
    await expect.poll(rich).toMatch(/<\/ul><blockquote>Outro<\/blockquote>$/);
    await select('Intro', 1);
    await button('Heading 3').click();
    const blocks = await committed();
    expect(blocks[0]).toEqual({ type: 'h3', spans: [{ text: 'Intro words here' }] });
    expect(blocks.at(-1)).toEqual({ type: 'blockquote', spans: [{ text: 'Outro' }] });
  });

  it('keeps marks and links in a block it changes, and takes a quote around a paragraph off whole', async () => {
    await setRich('<blockquote><p><strong>Said</strong> <a href="/about/">here</a></p></blockquote><p>After</p>');
    await beginEdit('r');
    await select('here', 1);
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('true');
    await button('Quote').click();
    await expect.poll(rich).toBe('<p><strong>Said</strong> <a href="/about/">here</a></p><p>After</p>');
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('false');
    await undo();
    await expect.poll(rich).toBe('<blockquote><p><strong>Said</strong> <a href="/about/">here</a></p></blockquote><p>After</p>');
    await redo();
    await expect.poll(rich).toBe('<p><strong>Said</strong> <a href="/about/">here</a></p><p>After</p>');
    await select('here', 1);
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<h3><strong>Said</strong> <a href="/about/">here</a></h3><p>After</p>');
    expect(await committed()).toEqual([
      { type: 'h3', spans: [{ text: 'Said', strong: true }, { text: ' ' }, { text: 'here', link: { type: 'page', target: 'pg_about' } }] },
      { type: 'p', spans: [{ text: 'After' }] }
    ]);
  });

  it('changes every block a selection covers, and shows a kind pressed only when every one is it', async () => {
    await setRich('<h3>One</h3><p>Two</p><h3>Three</h3>');
    await beginEdit('r');
    await select('One', 1);
    expect(await button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const r = document.createRange();
      r.setStart(el.querySelector('h3').firstChild, 1);
      r.setEnd(el.querySelectorAll('h3')[1].firstChild, 2);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await expect.poll(() => button('Heading 3').getAttribute('aria-pressed')).toBe('false');
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<h3>One</h3><h3>Two</h3><h3>Three</h3>');
    expect(await button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    await undo();
    await expect.poll(rich).toBe('<h3>One</h3><p>Two</p><h3>Three</h3>');
    await redo();
    await expect.poll(rich).toBe('<h3>One</h3><h3>Two</h3><h3>Three</h3>');
    // Every block a subheading: pressed, and pressed again they are all paragraphs, the same words still selected.
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const r = document.createRange();
      r.setStart(el.querySelector('h3').firstChild, 1);
      r.setEnd(el.querySelectorAll('h3')[2].firstChild, 2);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await expect.poll(() => button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<p>One</p><p>Two</p><p>Three</p>');
    expect(await frame.evaluate(`getSelection().toString().replace(/\\s+/g, ' ')`)).toBe('ne Two Th');
    // Paragraphs made quotes stay a quote each, never one quote of lines.
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const r = document.createRange();
      r.setStart(el.querySelector('p').firstChild, 1);
      r.setEnd(el.querySelectorAll('p')[1].firstChild, 1);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await expect.poll(() => button('Quote').getAttribute('aria-pressed')).toBe('false');
    await button('Quote').click();
    await expect.poll(rich).toBe('<blockquote>One</blockquote><blockquote>Two</blockquote><p>Three</p>');
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('true');
    expect(await committed()).toEqual([
      { type: 'blockquote', spans: [{ text: 'One' }] },
      { type: 'blockquote', spans: [{ text: 'Two' }] },
      { type: 'p', spans: [{ text: 'Three' }] }
    ]);
  });

  it('changes a block with line breaks whole, and puts a selection back on the same words, either way round', async () => {
    await setRich('<ul class="so-rich--bullet"><li>Keep</li></ul><p>One<br>Two</p><p>Three</p>');
    await beginEdit('r');
    await select('One', 1);
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<ul class="so-rich--bullet"><li>Keep</li></ul><h3>One<br>Two</h3><p>Three</p>');
    expect(
      await frame.evaluate(`[getSelection().anchorNode.textContent, getSelection().anchorOffset, getSelection().isCollapsed]`)
    ).toEqual(['One', 1, true]);
    // From the start of a block after a list, backwards: the selection stays out of the list, and keeps its direction.
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const ps = el.querySelectorAll('h3, p');
      getSelection().setBaseAndExtent(ps[1].firstChild, 2, ps[0].firstChild, 0);
    })()`);
    await button('Quote').click();
    await expect
      .poll(rich)
      .toBe('<ul class="so-rich--bullet"><li>Keep</li></ul><blockquote>One<br>Two</blockquote><blockquote>Three</blockquote>');
    expect(
      await frame.evaluate(
        `[getSelection().anchorNode.textContent, getSelection().anchorOffset, getSelection().focusNode.textContent, getSelection().focusOffset]`
      )
    ).toEqual(['Three', 2, 'One', 0]);
    expect(await button('Remove item').isHidden()).toBe(true);
  });

  it('keeps a caret at the end of a block before a list there, and leaves a list inside a quote alone', async () => {
    await setRich('<p>One</p><ul class="so-rich--bullet"><li>Keep</li></ul>');
    await beginEdit('r');
    await frame.evaluate(`getSelection().collapse(document.querySelector('[data-so-node="r"] p'), 1)`);
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<h3>One</h3><ul class="so-rich--bullet"><li>Keep</li></ul>');
    expect(await frame.evaluate(`getSelection().anchorNode.textContent`)).toBe('One');
    expect(await button('Remove item').isHidden()).toBe(true);
    await post('commitTextEdit', {});
    await setRich('<blockquote><ul class="so-rich--bullet"><li>Keep</li></ul>Tail</blockquote>');
    await beginEdit('r');
    await select('Tail', 2);
    await button('Heading 3').click();
    await expect.poll(rich).toContain('<li>Keep</li>');
    expect(await rich()).toMatch(/<ul class="so-rich--bullet"><li>Keep<\/li><\/ul>/);
    expect(await rich()).toMatch(/<h3>Tail<\/h3>/);
  });

  it('shows the block the caret is in as Edit text leaves it, at the end of the text', async () => {
    // The page's own markup ends with a comment where Svelte renders a list of blocks.
    await setRich('<p>First</p><h3>Last heading</h3><!---->');
    await beginEdit('r');
    await expect.poll(() => button('Heading 3').getAttribute('aria-pressed')).toBe('true');
    await button('Heading 3').click();
    await expect.poll(rich).toBe('<p>First</p><p>Last heading</p><!---->');
  });

  it('takes a quote inside a quote off until the words are no longer quoted', async () => {
    await setRich('<blockquote><blockquote>Deep words</blockquote></blockquote>');
    await beginEdit('r');
    await select('Deep', 1);
    expect(await button('Quote').getAttribute('aria-pressed')).toBe('true');
    await button('Quote').click();
    await expect.poll(() => button('Quote').getAttribute('aria-pressed')).toBe('false');
    expect(await committed()).toEqual([{ type: 'p', spans: [{ text: 'Deep words' }] }]);
  });

  it('offers no subheading or quote for words in a list', async () => {
    await beginEdit('r');
    await select('Alpha', 1);
    for (const name of ['Heading 3', 'Heading 4', 'Quote']) {
      await expect.poll(() => button(name).getAttribute('aria-disabled')).toBe('true');
      expect(await button(name).getAttribute('aria-pressed')).toBe('false');
    }
    await button('Heading 3').click({ force: true });
    await button('Heading 4').click({ force: true });
    await button('Quote').click({ force: true });
    expect(await rich()).toBe(RICH);
    // A selection from a paragraph into the list is in the list too.
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const r = document.createRange();
      r.setStart(el.querySelector('p').firstChild, 2);
      r.setEnd(el.querySelector('li').firstChild, 2);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await expect.poll(() => button('Quote').getAttribute('aria-disabled')).toBe('true');
    await button('Quote').click({ force: true });
    expect(await rich()).toBe(RICH);
    await select('Outro', 1);
    await expect.poll(() => button('Quote').getAttribute('aria-disabled')).toBeNull();
    // An empty item between selected words is in the list too.
    await post('commitTextEdit', {});
    await setRich('<p>Before</p><ul class="so-rich--bullet"><li><br></li></ul><p>After</p>');
    await beginEdit('r');
    await frame.evaluate(`(() => {
      const el = document.querySelector('[data-so-node="r"]');
      const r = document.createRange();
      r.setStart(el.querySelector('p').firstChild, 2);
      r.setEnd(el.querySelectorAll('p')[1].firstChild, 2);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await expect.poll(() => button('Heading 3').getAttribute('aria-disabled')).toBe('true');
  });

  it('shows no subheading or quote where the text is a list, a paragraph, a heading or a line of its own', async () => {
    await beginEdit('c');
    await expect.poll(() => button('Heading 3').count()).toBe(1);
    await post('commitTextEdit', {});
    for (const node of ['l', 'q', 'n', 't']) {
      await beginEdit(node);
      await expect.poll(() => toolbar().count()).toBe(1);
      expect(await button('Bold').count()).toBe(1);
      for (const name of ['Heading 3', 'Heading 4', 'Quote']) expect(await button(name).count()).toBe(0);
      await post('commitTextEdit', {});
      await expect.poll(() => toolbar().count()).toBe(0);
    }
  });

  it('is gone, with the text as it was, when the edit is cancelled', async () => {
    await beginEdit('r');
    await select('Outro', 1);
    await button('Bulleted list').click();
    await expect.poll(rich).not.toBe(RICH);
    await frame.focus('[data-so-node="r"]');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await messages()).find((m) => m.type === 'textCancel')?.payload.editId).toBe('e-r');
    expect(await rich()).toBe(RICH);
    expect(await toolbar().count()).toBe(0);
  });
});
