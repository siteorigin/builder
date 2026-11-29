/**
 * The Posts writer's code, blocks of code, tables, horizontal rules and lists inside list items (#1880), in a real
 * browser: drawn as the site draws them and read back to the same stored text, and made and changed with the toolbar's
 * commands and the keys PostWriter gives them (Enter, Tab and Shift+Tab).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RichText } from '../../src/shared/types';

const browserInstalled = existsSync(chromium.executablePath());

let browser: Browser;
let page: Page;
let script = '';

const state = {
  pages: { about: { id: 'about', route: '/about/' } },
  collections: { posts: { settings: { id: 'posts', name: 'Posts', route: '/posts/' }, entries: {} } },
  assets: { assets: {} },
  site: { pageOrder: ['about'] }
};

/**
 * The writer showing `body` (drawn by renderArticle) or `html`, with the caret at the end of the text node holding
 * `at` (the last block when left out), and the keys PostWriter gives the writer's commands.
 */
async function writer(content: { body?: RichText; html?: string }, at?: string) {
  await page.setContent(`<!doctype html><div id="body" contenteditable="true">${content.html ?? ''}</div><script>${script}</script>
<script>
{
  const state = ${JSON.stringify(state)};
  window.state = state;
  const el = document.getElementById('body');
  document.execCommand('defaultParagraphSeparator', false, 'p');
  const body = ${JSON.stringify(content.body ?? null)};
  if (body) postDom.renderArticle(el, body, state, null);
  // As PostWriter's key handler.
  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      const run = postDom.codeEnter(el) ?? postDom.enterShortcut(el);
      if (run) return void (e.preventDefault(), run());
    }
    const where = postDom.blockAtCaret(el)?.tagName;
    if (e.key === 'Tab' && (where === 'TABLE' || where === 'UL' || where === 'OL')) {
      const done = e.shiftKey ? postDom.tableTab(el, true) || postDom.outdentItem(el) : postDom.tableTab(el, false) || postDom.indentItem(el);
      if (done) e.preventDefault();
    }
  });
  el.focus();
  const want = ${JSON.stringify(at ?? null)};
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = null;
  for (let t = w.nextNode(); t; t = w.nextNode()) if (want === null || t.data.includes(want)) node = t;
  const r = document.createRange();
  if (node && want !== null) r.setStart(node, node.data.length);
  else {
    r.selectNodeContents(el.lastElementChild);
    r.collapse(false);
    if (el.lastElementChild.lastChild?.nodeName === 'BR') r.setStartBefore(el.lastElementChild.lastChild);
  }
  r.collapse(true);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
}
</script>`);
}
const read = () => page.evaluate<RichText>(`postDom.readArticle(document.getElementById('body'), window.state)`);
const html = () => page.evaluate<string>(`document.getElementById('body').innerHTML`);
const run = (call: string) => page.evaluate<boolean>(`postDom.${call}`);

const p = (text: string) => ({ type: 'p' as const, spans: [{ text }] });

describe.skipIf(!browserInstalled)('code, tables, rules and lists inside lists in the post writer', () => {
  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])) },
      build: { write: false, minify: false, lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' } }
    })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    script = (Array.isArray(out) ? out[0] : out).output[0].code;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('draws each as the site does and reads it back to the same text', async () => {
    const body: RichText = [
      { type: 'p', spans: [{ text: 'Use ' }, { text: 'npm ci', code: true }, { text: ' and ' }, { text: 'go', code: true, link: { type: 'page', target: 'about' } }] },
      { type: 'pre', spans: [{ text: 'if (a) {\n\treturn  b;\n}\n\n// done' }] },
      { type: 'hr' },
      { type: 'table', head: true, rows: [[[{ text: 'A' }], [{ text: 'B' }]], [[], [{ text: 'two\nlines' }]]] },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'Inner' }], []] },
      { type: 'check', depth: 2, items: [[{ text: 'Deep' }]] },
      { type: 'ul', items: [[{ text: 'Two' }]] },
      { type: 'pre', spans: [{ text: 'last' }] }
    ];
    await writer({ body });
    expect(await read()).toEqual(body);
    const drawn = await html();
    expect(drawn).toContain('<pre>if (a) {\n\treturn  b;\n}\n\n// done</pre><hr><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><br></td><td>two<br>lines</td></tr></tbody></table>');
    expect(drawn).toContain('<ul><li>One<ol><li>Inner</li><li><br><ul class="so-rich--check"><li>Deep</li></ul></li></ol></li><li>Two</li></ul>');
    // Room to type after a block of code that ends the text.
    expect(drawn.endsWith('<pre>last</pre><p><br></p>')).toBe(true);
  });

  it('makes a block of code from ``` and Enter, keeps every line typed in it, and leaves it on an empty last line', async () => {
    await writer({ html: '<p>Before</p><p><br></p>' });
    await page.keyboard.type('```js');
    await page.keyboard.press('Enter');
    await page.keyboard.type('a();');
    await page.keyboard.press('Enter');
    await page.keyboard.type('  b();');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('After');
    expect(await read()).toEqual([p('Before'), { type: 'pre', spans: [{ text: 'a();\n  b();' }] }, p('After')]);
  });

  it('makes a horizontal rule from --- and Enter, and from the toolbar', async () => {
    await writer({ html: '<p>Above</p><p><br></p>' });
    await page.keyboard.type('---');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Below');
    expect(await read()).toEqual([p('Above'), { type: 'hr' }, p('Below')]);
    await writer({ html: '<p>Only</p>' }, 'Only');
    expect(await run('insertRule(document.getElementById("body"))')).toBe(true);
    expect(await html()).toBe('<p>Only</p><hr><p><br></p>');
  });

  it('puts a list item inside the one before it with Tab, and takes it out again with Shift+Tab', async () => {
    await writer({ html: '<ol><li>One</li><li>Two</li><li>Three</li></ol>' }, 'Two');
    await page.keyboard.press('Tab');
    expect(await read()).toEqual([{ type: 'ol', items: [[{ text: 'One' }]] }, { type: 'ol', depth: 1, items: [[{ text: 'Two' }]] }, { type: 'ol', items: [[{ text: 'Three' }]] }]);
    // Typing goes on where the caret was.
    await page.keyboard.type('!');
    expect(await html()).toBe('<ol><li>One<ol><li>Two!</li></ol></li><li>Three</li></ol>');
    await page.keyboard.press('Shift+Tab');
    expect(await html()).toBe('<ol><li>One</li><li>Two!</li><li>Three</li></ol>');
    // The first item has nothing to go inside: Tab is left to move on.
    await writer({ html: '<ul><li>First</li></ul>' }, 'First');
    expect(await run('indentItem(document.getElementById("body"))')).toBe(false);
    // Shift+Tab takes the items after it along, inside it.
    await writer({ html: '<ul><li>A<ul><li>b</li><li>c</li></ul></li></ul>' }, 'b');
    await page.keyboard.press('Shift+Tab');
    expect(await html()).toBe('<ul><li>A</li><li>b<ul><li>c</li></ul></li></ul>');
    // A list item made a paragraph comes out of every list it was in, and the lists inside it stay, after it.
    await writer({ html: '<ul><li>A<ul><li>b<ol><li>c</li></ol></li></ul></li></ul>' }, 'b');
    expect(await run('setBlock(document.getElementById("body"), "p")')).toBe(true);
    expect(await read()).toEqual([{ type: 'ul', items: [[{ text: 'A' }]] }, p('b'), { type: 'ol', items: [[{ text: 'c' }]] }]);
  });

  it('inserts a table, moves through its cells with Tab, and adds a row from its last cell', async () => {
    await writer({ html: '<p><br></p>' });
    expect(await run('insertTable(document.getElementById("body"), 2, 2)')).toBe(true);
    await page.keyboard.type('Name');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Price');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Tea');
    await page.keyboard.press('Tab');
    await page.keyboard.type('$3');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Cake');
    expect(await read()).toEqual([{ type: 'table', head: true, rows: [[[{ text: 'Name' }], [{ text: 'Price' }]], [[{ text: 'Tea' }], [{ text: '$3' }]], [[{ text: 'Cake' }], []]] }]);
    // Shift+Tab goes back a cell, its words chosen, so typing replaces them.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.type('$4');
    expect(await read()).toEqual([{ type: 'table', head: true, rows: [[[{ text: 'Name' }], [{ text: 'Price' }]], [[{ text: 'Tea' }], [{ text: '$4' }]], [[{ text: 'Cake' }], []]] }]);
  });

  it('makes chosen words code, and the code the caret is in words again', async () => {
    await writer({ html: '<p>Run npm ci now</p>' });
    await page.evaluate(`(() => {
      const t = document.querySelector('#body p').firstChild;
      const r = document.createRange();
      r.setStart(t, 4);
      r.setEnd(t, 10);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'Run ' }, { text: 'npm ci', code: true }, { text: ' now' }] }]);
    expect(await run('codeAtCaret(document.getElementById("body"))')).toBe(true);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await read()).toEqual([p('Run npm ci now')]);
  });

  it('turns a paragraph into a block of code and back, its line breaks its lines', async () => {
    await writer({ html: '<p>a<br><b>b</b></p>' }, 'b');
    expect(await run('setBlock(document.getElementById("body"), "pre")')).toBe(true);
    expect(await read()).toEqual([{ type: 'pre', spans: [{ text: 'a\nb' }] }]);
    expect(await run('setBlock(document.getElementById("body"), "p")')).toBe(true);
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'a\nb' }] }]);
  });
});
