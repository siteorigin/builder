/**
 * The Posts writer's code, blocks of code, tables, horizontal rules and lists inside list items (#1880), in a real
 * browser: drawn as the site draws them and read back to the same stored text, and made and changed with the toolbar's
 * commands and the keys PostWriter gives them (Enter, Tab and Shift+Tab). Quotes too: Enter on an empty last line
 * leaves one, and the toolbar's Bold and Italic follow the marks a heading's or a quote's words carry (#4076).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RichSpan, RichText } from '../../src/shared/types';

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
  // As PostWriter's beforeinput handler.
  el.addEventListener('beforeinput', (e) => {
    const typing = postDom.codeTyping(el, e);
    if (typing) return void (e.preventDefault(), typing());
    const run = postDom.backtickShortcut(el, e) ?? postDom.spaceShortcut(el, e);
    if (run) return void (e.preventDefault(), run());
    const clear = postDom.replaceInput(el, e, () => {});
    if (clear) return void (e.preventDefault(), clear());
  });
  // As its input handler, and its commands once run.
  el.addEventListener('input', (e) => {
    postDom.settleListStarts(el);
    if (!e.isComposing) postDom.wrapLooseLines(el);
  });
  postDom.watchBlankArticle(el);
  const body = ${JSON.stringify(content.body ?? null)};
  if (body) postDom.renderArticle(el, body, state, null);
  // As PostWriter's key handler.
  el.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      const run = postDom.codeEnter(el) ?? postDom.enterShortcut(el) ?? postDom.headingEnter(el) ?? postDom.quoteEnter(el);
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
const quote = (text: string) => ({ type: 'blockquote' as const, spans: [{ text }] });

/** The writer's text drawn with the app's own styles (PostsPanel.css): quotes in italics, headings bold. */
const drawnAsTheWriter = async () => {
  await page.addStyleTag({ path: resolve('src/renderer/src/panels/PostsPanel.css') });
  await page.evaluate(`document.getElementById('body').classList.add('post-body')`);
};

/** Put the caret `offset` characters into the first text holding `words` (or, with `block`, into that block of the text). */
const caretAt = (words: string | null, offset = 0, block = -1) =>
  page.evaluate(`{
    const el = document.getElementById('body');
    const r = document.createRange();
    if (${block} >= 0) r.setStart(el.children[${block}], 0);
    else {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let t = w.nextNode();
      while (t && !t.data.includes(${JSON.stringify(words)})) t = w.nextNode();
      r.setStart(t, t.data.indexOf(${JSON.stringify(words)}) + ${offset});
    }
    r.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  }`);

describe.skipIf(!browserInstalled)('code, tables, rules and lists inside lists in the post writer', () => {
  describe('the number a numbered list begins at (#5978)', () => {
    const li = (...words: string[]) => words.map((text) => [{ text }]);
    const from3: RichText = [{ type: 'ol', items: li('Build', 'Fire', 'Paint'), start: 3 }];
    const starts = () =>
      page.evaluate<Array<string | null>>(`[...document.querySelectorAll('#body ol')].map((l) => l.getAttribute('start'))`);

    it('is drawn and read back, for a list inside an item and one right after another too', async () => {
      const body: RichText = [
        { type: 'ol', items: li('a'), start: 3 },
        { type: 'ol', depth: 1, items: li('x'), start: 8 },
        { type: 'ol', items: li('b') },
        { type: 'ol', items: li('c'), start: 1 },
        p('x'),
        { type: 'ol', items: li('d') }
      ];
      await writer({ body });
      expect(await starts()).toEqual(['3', '8', '1', null]);
      expect(await read()).toEqual(body);
    });

    it('stays with the first half of a list split by Enter on an empty item, and comes back with undo', async () => {
      await writer({ body: from3 }, 'Build');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      expect(await starts()).toEqual(['3', null]);
      await page.keyboard.type('Wait');
      expect(await read()).toEqual([{ type: 'ol', items: li('Build'), start: 3 }, p('Wait'), { type: 'ol', items: li('Fire', 'Paint') }]);
      for (let i = 0; i < 4; i++) await page.evaluate(`document.execCommand('undo')`);
      expect(await read()).toEqual(from3);
    });

    it('stays with the first half when an item leaves the list, or goes in and out of the one before it', async () => {
      await writer({ body: from3 }, 'Fire');
      await run(`setBlock(document.getElementById('body'), 'p')`);
      expect(await read()).toEqual([{ type: 'ol', items: li('Build'), start: 3 }, p('Fire'), { type: 'ol', items: li('Paint') }]);
      await writer({ body: from3 }, 'Fire');
      await page.keyboard.press('Tab');
      expect(await read()).toEqual([
        { type: 'ol', items: li('Build'), start: 3 },
        { type: 'ol', depth: 1, items: li('Fire') },
        { type: 'ol', items: li('Paint') }
      ]);
      await page.keyboard.press('Shift+Tab');
      expect(await read()).toEqual(from3);
      // Items left in the list inside count from 1 there, whatever that list began at.
      await writer(
        {
          body: [
            { type: 'ol', items: li('A') },
            { type: 'ol', depth: 1, items: li('x', 'y'), start: 8 }
          ]
        },
        'x'
      );
      await page.keyboard.press('Shift+Tab');
      expect(await read()).toEqual([
        { type: 'ol', items: li('A', 'x') },
        { type: 'ol', depth: 1, items: li('y') }
      ]);
    });

    it('does not pass to what was split off a list once that list is something else', async () => {
      await writer({ body: from3 }, 'Build');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Wait');
      await caretAt('Build', 5);
      await run(`setBlock(document.getElementById('body'), 'h2')`);
      await page.evaluate(`postDom.settleListStarts(document.getElementById('body'))`);
      await caretAt('Paint', 5);
      await page.keyboard.press('Enter');
      await page.keyboard.type('Dry');
      expect(await read()).toEqual([
        { type: 'h2', spans: [{ text: 'Build' }] },
        p('Wait'),
        { type: 'ol', items: li('Fire', 'Paint', 'Dry') }
      ]);
    });

    it('comes with a pasted list, and stays the list’s a list is pasted into', async () => {
      const paste = (body: RichText) => run(`pasteArticle(document.getElementById('body'), ${JSON.stringify(body)}, window.state, null)`);
      await writer({ html: '<p>Then</p>' }, 'Then');
      await paste(from3);
      expect(await read()).toEqual([p('Then'), ...from3]);
      await writer({ body: from3 }, 'Build');
      await paste([{ type: 'ol', items: li('X'), start: 7 }]);
      expect(await read()).toEqual([{ type: 'ol', items: li('Build', 'X', 'Fire', 'Paint'), start: 3 }]);
      // A list right after another keeps its own numbers.
      await writer(
        {
          body: [
            { type: 'ol', items: li('A'), start: 3 },
            { type: 'ol', items: li('B'), start: 1 }
          ]
        },
        'B'
      );
      await paste([{ type: 'ol', items: li('X') }]);
      expect(await read()).toEqual([
        { type: 'ol', items: li('A'), start: 3 },
        { type: 'ol', items: li('B', 'X'), start: 1 }
      ]);
      await writer({ body: from3 }, 'Build');
      await paste([{ type: 'h2', spans: [{ text: 'H' }] }]);
      expect(await read()).toEqual([
        { type: 'ol', items: li('Build'), start: 3 },
        { type: 'h2', spans: [{ text: 'H' }] },
        { type: 'ol', items: li('Fire', 'Paint') }
      ]);
      const copied = await page.evaluate<RichText>(
        `postDom.pastedArticle('<ol start="4"><li>a</li></ol><ol><li>b</li></ol>', window.state)`
      );
      expect(copied).toEqual([{ type: 'ol', items: li('a', 'b'), start: 4 }]);
    });
  });

  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: {
        alias: Object.fromEntries(
          ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])
        )
      },
      build: {
        write: false,
        minify: false,
        lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' }
      }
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
      {
        type: 'p',
        spans: [
          { text: 'Use ' },
          { text: 'npm ci', code: true },
          { text: ' and ' },
          { text: 'go', code: true, link: { type: 'page', target: 'about' } }
        ]
      },
      { type: 'pre', spans: [{ text: 'if (a) {\n\treturn  b;\n}\n\n// done' }] },
      { type: 'hr' },
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'A' }], [{ text: 'B' }]],
          [[], [{ text: 'two\nlines' }]]
        ]
      },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'Inner' }], []] },
      { type: 'check', depth: 2, items: [[{ text: 'Deep' }]] },
      { type: 'ul', items: [[{ text: 'Two' }]] },
      { type: 'pre', spans: [{ text: 'last' }], lang: 'bash' }
    ];
    await writer({ body });
    expect(await read()).toEqual(body);
    const drawn = await html();
    expect(drawn).toContain(
      '<pre>if (a) {\n\treturn  b;\n}\n\n// done</pre><hr><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><br></td><td>two<br>lines</td></tr></tbody></table>'
    );
    expect(drawn).toContain(
      '<ul><li>One<ol><li>Inner</li><li><br><ul class="so-rich--check"><li>Deep</li></ul></li></ol></li><li>Two</li></ul>'
    );
    // Room to type after a block of code that ends the text.
    expect(drawn.endsWith('<pre data-lang="bash">last</pre><p><br></p>')).toBe(true);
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
    // The fence's language stays with the block.
    expect(await read()).toEqual([p('Before'), { type: 'pre', spans: [{ text: 'a();\n  b();' }], lang: 'js' }, p('After')]);
  });

  it.each([
    ['h2', '<h2>Title</h2>', 'Title'],
    ['h3', '<h3>Title</h3>', 'Title'],
    ['h2 ending in bold', '<h2>A <b>bold</b></h2>', 'bold'],
    ['h2 ending in a link', '<h2>A <a href="/x">link</a></h2>', 'link'],
    ['h2 with a trailing line break', '<h2>Title<br></h2>', 'Title']
  ])('starts a plain paragraph on Enter at the end of a heading (%s)', async (_name, markup, at) => {
    await writer({ html: markup }, at);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Body');
    await page.keyboard.press('Enter');
    await page.keyboard.type('More');
    expect(await html()).toMatch(/^<h[23]>.*<\/h[23]><p>Body<\/p><p>More<\/p>$/);
  });

  it('splits a heading on Enter inside its words and before a line break of its own', async () => {
    await writer({ html: '<h2>Title</h2>' }, 'Title');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    expect(await html()).not.toContain('<p>');
    await writer({ html: '<h2>Title<br><br></h2>' }, 'Title');
    await page.keyboard.press('Enter');
    expect(await html()).not.toMatch(/<\/h2><p>/);
  });

  it('leaves a quote on Enter on its empty last line, for a plain paragraph after it', async () => {
    // As typed in #4076: a quote from "> ", then Enter, Enter and the words that follow it.
    await writer({ html: '<p>Before</p><p><br></p>' });
    await page.keyboard.type('> A five-gallon fabric pot');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Read our soil guide for more tips.');
    expect(await read()).toEqual([p('Before'), quote('A five-gallon fabric pot'), p('Read our soil guide for more tips.')]);
    expect(await html()).toBe('<p>Before</p><blockquote>A five-gallon fabric pot</blockquote><p>Read our soil guide for more tips.</p>');
    // An empty quote line between two quotes becomes the paragraph between them.
    await writer({ html: '<blockquote>A</blockquote><blockquote><br></blockquote><blockquote>B</blockquote>' });
    await caretAt(null, 0, 1);
    await page.keyboard.press('Enter');
    await page.keyboard.type('Between');
    expect(await read()).toEqual([quote('A'), p('Between'), quote('B')]);
    expect(await html()).toBe('<blockquote>A</blockquote><p>Between</p><blockquote>B</blockquote>');
  });

  it.each<[string, RichSpan[]]>([
    ['plain words', [{ text: 'Read more' }]],
    ['italic words', [{ text: 'Read ' }, { text: 'more', em: true }]],
    ['a link', [{ text: 'Read ' }, { text: 'more', link: { type: 'page', target: 'about' } }]]
  ])('takes a line Shift+Enter opened at the end of a quote off it on Enter (%s)', async (_name, spans) => {
    await writer({ body: [{ type: 'blockquote', spans }] }, 'more');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('After');
    expect(await read()).toEqual([{ type: 'blockquote', spans }, p('After')]);
    expect(await html()).toMatch(/^<blockquote>(?:(?!<br>).)*<\/blockquote><p>After<\/p>$/);
  });

  it('takes only the empty last line off a quote that has an empty line before it, and drops a quote left with no words', async () => {
    await writer({ html: '<blockquote><em>Read more<br></em><br><br></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 2)`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('After');
    // The empty line before the caret's stays in the quote.
    expect(await html()).toBe('<blockquote><em>Read more<br></em><br></blockquote><p>After</p>');
    // A quote of only spaces and an empty line: nothing of it is stored, and the paragraph takes its place.
    await writer({ html: '<p>Before</p><blockquote>&nbsp;<br><br></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 2)`);
    await page.keyboard.press('Enter');
    await page.keyboard.type('After');
    expect(await html()).toBe('<p>Before</p><p>After</p>');
    // A last line of only a space is empty too, and a mark the line's breaks were in goes when it is left empty.
    for (const [markup, at] of [
      ['<blockquote>A<br>&nbsp;<br></blockquote>', "document.querySelector('blockquote'), 3"],
      ['<blockquote>A<br>&nbsp;<br></blockquote>', "document.querySelector('blockquote'), 2"],
      ['<blockquote>A<em><br><br></em></blockquote>', "document.querySelector('em'), 1"],
      ['<blockquote><strong>A<em><br><br></em></strong></blockquote>', "document.querySelector('em'), 1"]
    ]) {
      await writer({ html: markup });
      await page.evaluate(`getSelection().collapse(${at})`);
      await page.keyboard.press('Enter');
      await page.keyboard.type('After');
      expect(await html()).toMatch(/^<blockquote>(?:A|<strong>A<\/strong>)<\/blockquote><p>After<\/p>$/);
    }
    // A line of only a space before the empty one stays a line of the quote.
    await writer({ html: '<blockquote>A<br> <br>&nbsp;<br></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 4)`);
    await page.keyboard.press('Enter');
    expect(await html()).toBe('<blockquote>A<br> <br></blockquote><p><br></p>');
  });

  it("adds a quote line on Enter in a quote's words, and keeps an empty line with words after it", async () => {
    await writer({ html: '<blockquote>One</blockquote>' }, 'One');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Two');
    expect(await read()).toEqual([quote('One'), quote('Two')]);
    // Inside the words, the quote splits as it always has.
    await writer({ html: '<blockquote>One two</blockquote>' });
    await caretAt('two');
    await page.keyboard.press('Enter');
    expect(await read()).toEqual([quote('One'), quote('two')]);
    // An empty line with more of the quote after it is not the quote's last.
    await writer({ html: '<blockquote>One<br><br>Two</blockquote>' });
    await caretAt(null, 0, 0);
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 2)`);
    await page.keyboard.press('Enter');
    expect(await html()).not.toContain('<p>');
    // Nor is an empty line with another empty line after it.
    await writer({ html: '<blockquote>One<br><br><br></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 2)`);
    await page.keyboard.press('Enter');
    expect(await html()).not.toContain('<p>');
    // Nor does it take anything with the line but breaks and the marks of words.
    await writer({ html: '<blockquote>One<br><br><hr></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 2)`);
    await page.keyboard.press('Enter');
    expect(await html()).toContain('<hr>');
    expect(await html()).not.toContain('<p>');
    // A line break written into the words is not a line of the quote: the words before it stay.
    await writer({ html: '<blockquote>A<br>B\n&nbsp;<br></blockquote>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('blockquote'), 3)`);
    await page.keyboard.press('Enter');
    expect(await html()).toContain('B');
    expect(await html()).not.toContain('<p>');
    // Words or a break chosen in a quote are replaced as Enter always does.
    await writer({ html: '<blockquote>One</blockquote>' });
    await page.evaluate(`getSelection().selectAllChildren(document.querySelector('blockquote'))`);
    await page.keyboard.press('Enter');
    expect(await html()).not.toContain('<p>');
    await writer({ html: '<blockquote>One<br><br></blockquote>' });
    await page.evaluate(`{ const q = document.querySelector('blockquote'); getSelection().setBaseAndExtent(q, 1, q, 2); }`);
    await page.keyboard.press('Enter');
    expect(await html()).not.toContain('<p>');
  });

  it('presses Italic in a quote and Bold in a heading only on words marked so, not on how they are drawn', async () => {
    await writer({
      html: '<blockquote>Plain <em>slanted</em> words</blockquote><h2>Head <b>bold</b></h2><p>Body <i>it</i> and <strong>strong</strong></p>'
    });
    await drawnAsTheWriter();
    const marks = (words: string) => caretAt(words, 1).then(() => page.evaluate(`postDom.marksAtCaret(document.getElementById('body'))`));
    // The browser reads the quote's plain words as italic, and the heading's as bold.
    await caretAt('Plain', 1);
    expect(await page.evaluate(`[document.queryCommandState('italic'), document.queryCommandState('bold')]`)).toEqual([true, false]);
    await caretAt('Head', 1);
    expect(await page.evaluate(`document.queryCommandState('bold')`)).toBe(true);
    expect(await marks('Plain')).toEqual({ bold: false, italic: false });
    expect(await marks('slanted')).toEqual({ bold: false, italic: true });
    expect(await marks('Head')).toEqual({ bold: false, italic: false });
    expect(await marks('bold')).toEqual({ bold: true, italic: false });
    expect(await marks('Body')).toEqual({ bold: false, italic: false });
    expect(await marks('it')).toEqual({ bold: false, italic: true });
    expect(await marks('strong')).toEqual({ bold: true, italic: false });
    // Words chosen from plain ones into italic ones in a quote are not italic, whichever end the choice was started at
    // (macOS reads chosen words from their first, elsewhere from all of them: both agree here).
    const choose = (from: string, to: string) =>
      page.evaluate(`{
        const text = (w) => [...document.querySelectorAll('blockquote, blockquote *')].flatMap((e) => [...e.childNodes]).find((n) => n.nodeType === 3 && n.data.includes(w));
        const a = text(${JSON.stringify(from)}), b = text(${JSON.stringify(to)});
        getSelection().setBaseAndExtent(a, a.data.indexOf(${JSON.stringify(from)}), b, b.data.indexOf(${JSON.stringify(to)}) + ${to.length});
        postDom.marksAtCaret(document.getElementById('body')).italic;
      }`);
    expect(await choose('Plain', 'slanted')).toBe(false);
    expect(await page.evaluate(`getSelection().toString()`)).toBe('Plain slanted');
    expect(await page.evaluate(`document.getElementById('body').className`)).toBe('post-body');
    // Started at its end, in the italic words.
    await page.evaluate(`{ const s = getSelection(); s.setBaseAndExtent(s.focusNode, s.focusOffset, s.anchorNode, s.anchorOffset); }`);
    expect(await page.evaluate(`getSelection().anchorNode.parentElement.tagName`)).toBe('EM');
    expect(await page.evaluate(`postDom.marksAtCaret(document.getElementById('body')).italic`)).toBe(false);
    expect(await choose('slanted', 'slanted')).toBe(true);
    // Italic words chosen across marks of their own are italic.
    await writer({ html: '<blockquote><em>all <b>marked</b></em></blockquote>' });
    await drawnAsTheWriter();
    expect(await choose('all', 'marked')).toBe(true);
  });

  it("makes a quote's plain words italic with Italic, and takes italic off the words that carry it", async () => {
    await writer({ html: '<blockquote>A five gallon pot</blockquote><blockquote>Read <em>more</em> tips</blockquote>' });
    await drawnAsTheWriter();
    const italic = () => run(`toggleItalic(document.getElementById('body'))`);
    await page.evaluate(`{
      const t = document.querySelector('blockquote').firstChild;
      const r = document.createRange();
      r.setStart(t, 2);
      r.setEnd(t, 6);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    }`);
    await italic();
    expect(await read()).toEqual([
      { type: 'blockquote', spans: [{ text: 'A ' }, { text: 'five', em: true }, { text: ' gallon pot' }] },
      { type: 'blockquote', spans: [{ text: 'Read ' }, { text: 'more', em: true }, { text: ' tips' }] }
    ]);
    expect(await page.evaluate(`postDom.marksAtCaret(document.getElementById('body')).italic`)).toBe(true);
    // And off again, leaving the quote drawn as it was.
    await italic();
    expect((await read())[0]).toEqual(quote('A five gallon pot'));
    expect(await html()).not.toContain('style=');
    await page.evaluate(`getSelection().selectAllChildren(document.querySelector('blockquote:nth-child(2) em'))`);
    await italic();
    expect((await read())[1]).toEqual(quote('Read more tips'));
    expect(await page.evaluate(`document.getElementById('body').className`)).toBe('post-body');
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
    expect(await read()).toEqual([
      { type: 'ol', items: [[{ text: 'One' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'Two' }]] },
      { type: 'ol', items: [[{ text: 'Three' }]] }
    ]);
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
    expect(await read()).toEqual([
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Name' }], [{ text: 'Price' }]],
          [[{ text: 'Tea' }], [{ text: '$3' }]],
          [[{ text: 'Cake' }], []]
        ]
      }
    ]);
    // Shift+Tab goes back a cell, its words chosen, so typing replaces them.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.type('$4');
    expect(await read()).toEqual([
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Name' }], [{ text: 'Price' }]],
          [[{ text: 'Tea' }], [{ text: '$4' }]],
          [[{ text: 'Cake' }], []]
        ]
      }
    ]);
  });

  it('scrolls the cell Tab chooses into view, a new row included', async () => {
    const cells = (tag: string, words: string[]) => words.map((w) => `<${tag}>${w}</${tag}>`).join('');
    await writer(
      {
        html: `<div style="height:2000px"></div><table><thead><tr>${cells('th', ['Name', 'Stop', 'Last ferry'])}</tr></thead><tbody><tr>${cells('td', ['Pier 7', 'West Quay', '19:00'])}</tr></tbody></table><div style="height:2000px"></div>`
      },
      'Last ferry'
    );
    const visible = `(() => {
      const r = getSelection().getRangeAt(0);
      const cell = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('td, th');
      const b = cell.getBoundingClientRect();
      return b.top >= 0 && b.bottom <= innerHeight;
    })()`;
    // The heading row at the bottom of the window, the first data row just below it.
    await page.evaluate(`(() => {
      const th = document.querySelector('th:last-child');
      scrollBy(0, th.getBoundingClientRect().bottom - innerHeight + 2);
    })()`);
    await page.keyboard.press('Tab');
    expect(await page.evaluate('getSelection().toString()')).toBe('Pier 7');
    expect(await page.evaluate(visible)).toBe(true);
    // Tab from the last cell adds a row, which is revealed too.
    await page.evaluate(`(() => {
      const last = document.querySelector('tbody tr td:last-child');
      scrollBy(0, last.getBoundingClientRect().bottom - innerHeight + 2);
      const r = document.createRange();
      r.selectNodeContents(last);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
    await page.keyboard.press('Tab');
    expect(await page.evaluate(`document.querySelectorAll('tbody tr').length`)).toBe(2);
    expect(
      await page.evaluate(
        `getSelection().anchorNode.closest?.('tr') === document.querySelectorAll('tbody tr')[1] || getSelection().anchorNode.parentElement.closest('tr') === document.querySelectorAll('tbody tr')[1]`
      )
    ).toBe(true);
    expect(await page.evaluate(visible)).toBe(true);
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

  it('starts code at a collapsed caret, and leaves it again at its end without unwrapping its words', async () => {
    await writer({ html: '<p>Run </p>' }, 'Run');
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await run('codeAtCaret(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type('veld snapshot create');
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await run('codeAtCaret(document.getElementById("body"))')).toBe(false);
    await page.keyboard.type(' now');
    expect(await read()).toEqual([
      { type: 'p', spans: [{ text: 'Run ' }, { text: 'veld snapshot create', code: true }, { text: ' now' }] }
    ]);
    // Code already there: the caret at its end leaves it, the code stays whole.
    await writer({ html: '<p>Use <code>veld snapshot create</code></p>' }, 'create');
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type('!');
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'Use ' }, { text: 'veld snapshot create', code: true }, { text: '!' }] }]);
  });

  it('starts code at a collapsed caret that leaves nothing behind when no words are typed in it', async () => {
    await writer({ html: '<p>Run</p>' }, 'Run');
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type(' it');
    expect(await read()).toEqual([p('Run it')]);
  });

  it('makes words typed between backticks code', async () => {
    await writer({ html: '<p><br></p>' });
    await page.keyboard.type('Run `npm ci` now');
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'Run ' }, { text: 'npm ci', code: true }, { text: ' now' }] }]);
    // A fence being typed, an escaped backtick and backticks with nothing between stay as typed.
    await writer({ html: '<p><br></p>' });
    await page.keyboard.type('```js');
    expect(await read()).toEqual([p('```js')]);
    await writer({ html: '<p><br></p>' });
    await page.keyboard.type('a \\`b` c');
    expect(await read()).toEqual([p('a \\`b` c')]);
    await writer({ html: '<p><br></p>' });
    await page.keyboard.type('x `` y');
    expect(await read()).toEqual([p('x `` y')]);
  });

  it('leaves code in its middle by splitting it, and makes chosen words in code words again, keeping the rest code', async () => {
    await writer({ html: '<p><code>abcd</code></p>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('#body code').firstChild, 2)`);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type('+-');
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'ab', code: true }, { text: '+-' }, { text: 'cd', code: true }] }]);
    // At its start, the words go before it.
    await writer({ html: '<p>x <code>cmd</code></p>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('#body code').firstChild, 0)`);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type('run');
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'x run' }, { text: 'cmd', code: true }] }]);
    // Words chosen inside code.
    await writer({ html: '<p><code>npm run build</code></p>' });
    await page.evaluate(
      `(() => { const t = document.querySelector('#body code').firstChild; const r = document.createRange(); r.setStart(t, 4); r.setEnd(t, 7); getSelection().removeAllRanges(); getSelection().addRange(r); })()`
    );
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    // The spaces at code's edges are read as the words' own, as ever.
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'npm', code: true }, { text: ' run ' }, { text: 'build', code: true }] }]);
    expect(await page.evaluate('getSelection().toString()')).toBe('run');
  });

  it('keeps code started at the caret when the block becomes a heading, and reads a fence with a space before its language', async () => {
    await writer({ html: '<p>Intro</p><p><br></p>' });
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await run('setBlock(document.getElementById("body"), "h2")')).toBe(true);
    expect(await run('codeAtCaret(document.getElementById("body"))')).toBe(true);
    await page.keyboard.type('xy');
    expect(await read()).toEqual([p('Intro'), { type: 'h2', spans: [{ text: 'xy', code: true }] }]);
    // A block of code takes its text as typed: code started before it became one is forgotten.
    await writer({ html: '<p>x=1</p>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('#body p').firstChild, 1)`);
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    expect(await run('setBlock(document.getElementById("body"), "pre")')).toBe(true);
    await page.keyboard.type(' ');
    expect(await html()).toBe('<pre>x =1</pre>');
    await writer({ html: '<p><br></p>' });
    await page.keyboard.type('``` c++');
    await page.keyboard.press('Enter');
    await page.keyboard.type('int a;');
    expect(await read()).toEqual([{ type: 'pre', spans: [{ text: 'int a;' }], lang: 'c++' }]);
  });

  it('forgets code started at the caret once the caret moves', async () => {
    await writer({ html: '<p>ab</p>' }, 'ab');
    expect(await run('toggleCode(document.getElementById("body"))')).toBe(true);
    await page.keyboard.press('ArrowLeft');
    expect(await run('codeAtCaret(document.getElementById("body"))')).toBe(false);
    await page.keyboard.type('x');
    expect(await read()).toEqual([p('axb')]);
  });

  it('turns a paragraph into a block of code and back, its line breaks its lines', async () => {
    await writer({ html: '<p>a<br><b>b</b></p>' }, 'b');
    expect(await run('setBlock(document.getElementById("body"), "pre")')).toBe(true);
    expect(await read()).toEqual([{ type: 'pre', spans: [{ text: 'a\nb' }] }]);
    expect(await run('setBlock(document.getElementById("body"), "p")')).toBe(true);
    expect(await read()).toEqual([{ type: 'p', spans: [{ text: 'a\nb' }] }]);
  });

  it('leaves a paragraph that only starts with ``` as it is, and makes a block only at the end of the marker', async () => {
    await writer({ html: '<p>```js and more words</p>' });
    await page.keyboard.press('Enter');
    expect(await read()).toEqual([p('```js and more words')]);
    // Inside the marker, not at its end.
    await writer({ html: '<p>```js</p>' });
    await page.evaluate(`getSelection().collapse(document.querySelector('#body p').firstChild, 2)`);
    expect(await run('enterShortcut(document.getElementById("body")) === null')).toBe(true);
  });

  it('takes the later lists of the item along when Shift+Tab takes an item out, keeping the reading order', async () => {
    await writer({ html: '<ul><li>A<ul><li>B</li></ul><ol><li>C</li></ol></li></ul>' }, 'B');
    await page.keyboard.press('Shift+Tab');
    expect(await html()).toBe('<ul><li>A</li><li>B<ol><li>C</li></ol></li></ul>');
    // Words of the item after its list stay its own.
    await writer({ html: '<ul><li>A<ul><li>B</li></ul><strong>tail</strong></li></ul>' }, 'B');
    await page.keyboard.press('Shift+Tab');
    expect(await html()).toBe('<ul><li>A<strong>tail</strong></li><li>B</li></ul>');
  });

  it('keeps the caret in place when a paragraph with a line break becomes a block of code', async () => {
    await writer({ html: '<p>ab<br>cd</p>' }, 'c');
    await page.evaluate(`(() => { const t = document.querySelector('#body p').lastChild; getSelection().collapse(t, 1); })()`);
    expect(await run('setBlock(document.getElementById("body"), "pre")')).toBe(true);
    await page.keyboard.type('!');
    expect(await read()).toEqual([{ type: 'pre', spans: [{ text: 'ab\nc!d' }] }]);
  });

  it('pastes into a block of code as plain text, and a list into a list inside an item at its depth', async () => {
    const paste = (html: string, at: string, clip: string) =>
      page.evaluate<boolean>(`(() => {
        const el = document.getElementById('body');
        return postDom.pasteArticle(el, postDom.pastedArticle(${JSON.stringify(clip)}, window.state, null), window.state, null, 'x');
      })()`);
    await writer({ html: '<pre>let a;</pre>' }, 'let');
    expect(await paste('', '', '<p><b>bold</b></p>')).toBe(false);
    await writer({ html: '<ul><li>A<ul><li>B</li></ul></li></ul>' }, 'B');
    expect(await paste('', '', '<ul><li>X</li></ul><p>after</p>')).toBe(true);
    expect(await read()).toEqual([
      { type: 'ul', items: [[{ text: 'A' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'B' }], [{ text: 'X' }]] },
      p('after')
    ]);
    // Items pasted after another block start at the top, side by side.
    await writer({ html: '<ul><li>A<ul><li>B</li></ul></li></ul>' }, 'B');
    expect(await paste('', '', '<h2>Title</h2><ul><li>X</li><li>Y</li></ul>')).toBe(true);
    expect(await read()).toEqual([
      { type: 'ul', items: [[{ text: 'A' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'B' }]] },
      { type: 'h2', spans: [{ text: 'Title' }] },
      { type: 'ul', items: [[{ text: 'X' }], [{ text: 'Y' }]] }
    ]);
    // After a pasted block of code, typing goes on below it.
    await writer({ html: '<p><br></p>' });
    expect(await paste('', '', '<pre>abc</pre>')).toBe(true);
    await page.keyboard.type('!');
    expect(await read()).toEqual([{ type: 'pre', spans: [{ text: 'abc' }] }, p('!')]);
  });

  it('finds words in a table cell and a list inside an item where Find counts them', async () => {
    await writer({
      body: [
        { type: 'ul', items: [[{ text: 'Same' }]] },
        { type: 'ul', depth: 1, items: [[{ text: 'Same' }]] },
        { type: 'table', rows: [[[{ text: 'Same' }], [{ text: 'Same' }]]] }
      ]
    });
    const at = (block: number, item: number) =>
      page.evaluate<string>(`(() => {
        const el = postDom.revealWords(document.getElementById('body'), { block: ${block}, item: ${item}, start: 0, end: 4, words: 'Same' });
        return el ? el.tagName + ':' + [...el.parentElement.children].indexOf(el) + ':' + (el.closest('ul ul') ? 'inner' : 'outer') : 'none';
      })()`);
    expect(await at(1, 0)).toBe('LI:0:inner');
    expect(await at(2, 1)).toBe('TD:1:outer');
    // Nor is an empty item that holds only a list of empty items.
    await writer({ html: '<ul><li><br><ul><li><br></li></ul></li><li>B</li></ul><p>Same</p><p>Same</p>' });
    expect(
      await page.evaluate<number>(
        `(() => { const el = postDom.revealWords(document.getElementById('body'), { block: 2, start: 0, end: 4, words: 'Same' }); return [...el.parentElement.children].indexOf(el); })()`
      )
    ).toBe(2);
    // A list of empty items is no block of the stored text.
    await writer({ html: '<ul><li>A<ul><li><br></li></ul></li></ul><h2>Same</h2><blockquote>Same</blockquote>' });
    expect(
      await page.evaluate<string>(
        `postDom.revealWords(document.getElementById('body'), { block: 2, start: 0, end: 4, words: 'Same' })?.tagName`
      )
    ).toBe('BLOCKQUOTE');
  });

  describe('the line typed over everything, a table or a rule among it (#6519)', () => {
    const table: RichText = [{ type: 'table', rows: [[[{ text: 'Tide' }]], [[{ text: 'High' }]]] }, p('words')];
    const rule: RichText = [{ type: 'hr' }, p('words')];
    const selectAll = () => page.evaluate(`getSelection().selectAllChildren(document.getElementById('body'))`);
    const replace = async (body: RichText) => {
      await writer({ body });
      await selectAll();
      await page.keyboard.type('On the mudflats');
    };
    const words = [{ text: 'On the mudflats' }];

    it('is a paragraph at once, with the caret where it was', async () => {
      for (const body of [table, rule]) {
        await replace(body);
        expect(await html()).toBe('<p>On the mudflats</p>');
        await page.keyboard.type('!');
        expect(await read()).toEqual([p('On the mudflats!')]);
      }
    });

    it('takes a heading, a quote or a list', async () => {
      for (const tag of ['h2', 'blockquote']) {
        await replace(table);
        expect(await run(`setBlock(document.getElementById('body'), '${tag}')`)).toBe(true);
        expect(await read()).toEqual([{ type: tag, spans: words }]);
      }
      await replace(table);
      expect(await run(`toggleList(document.getElementById('body'), 'ul')`)).toBe(true);
      expect(await read()).toEqual([{ type: 'ul', items: [words] }]);
    });

    it('takes a Markdown marker typed at its start', async () => {
      await writer({ body: table });
      await selectAll();
      await page.keyboard.type('## Tides');
      expect(await read()).toEqual([{ type: 'h2', spans: [{ text: 'Tides' }] }]);
    });

    it('keeps a caret at the end of a loose line in it, a block following', async () => {
      await writer({ html: 'Words<hr><p>More</p>' }, 'More');
      await page.evaluate(`getSelection().collapse(document.getElementById('body'), 1)`);
      await page.evaluate(`postDom.wrapLooseLines(document.getElementById('body'))`);
      expect(await run(`setBlock(document.getElementById('body'), 'h2')`)).toBe(true);
      expect(await html()).toBe('<h2>Words</h2><hr><p>More</p>');
    });

    it('takes a rich paste over everything with its formatting', async () => {
      const pasted: RichText = [{ type: 'h2', spans: [{ text: 'Tides' }] }, p('High water')];
      for (const body of [table, rule]) {
        await writer({ body });
        await selectAll();
        expect(await run(`pasteArticle(document.getElementById('body'), ${JSON.stringify(pasted)}, window.state, null)`)).toBe(true);
        expect(await read()).toEqual(pasted);
      }
    });

    it('is a paragraph while still empty, so a style chosen before typing holds', async () => {
      await writer({ body: table });
      await selectAll();
      await page.keyboard.press('Backspace');
      expect(await html()).toBe('<p><br></p>');
      expect(await run(`setBlock(document.getElementById('body'), 'h2')`)).toBe(true);
      await page.keyboard.type('Tides');
      expect(await read()).toEqual([{ type: 'h2', spans: [{ text: 'Tides' }] }]);
    });
  });

  describe('words typed over a whole heading and on into the text after it (#6921)', () => {
    const h2 = (text: string) => ({ type: 'h2' as const, spans: [{ text }] });
    const body: RichText = [h2('Listening first'), p('We start by listening.'), p('Then we draw.')];
    /**
     * Select from `from` characters into the text to `to` (counted over its text nodes in order): a start between two
     * blocks is at the start of the second, an end at the end of the first.
     */
    const select = (from: number, to: number, backwards = false) =>
      page.evaluate(`{
        const el = document.getElementById('body');
        const point = (n, start) => {
          const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let t = w.nextNode(); t; t = w.nextNode()) {
            if (start ? n < t.data.length : n <= t.data.length) return [t, n];
            n -= t.data.length;
          }
        };
        const [a, b] = [point(${from}, true), point(${to}, false)];
        getSelection().setBaseAndExtent(...(${backwards} ? [...b, ...a] : [...a, ...b]));
      }`);
    const selectAll = () => page.evaluate(`getSelection().selectAllChildren(document.getElementById('body'))`);
    const blank = () => page.evaluate<boolean>(`document.getElementById('body').hasAttribute('data-empty')`);
    const paste = (pasted: RichText) => run(`pasteArticle(document.getElementById('body'), ${JSON.stringify(pasted)}, window.state, null)`);
    // "Listening first" is 15 characters, "We start by listening." 22.

    it('are a paragraph, typed over everything or from the heading into the words below it', async () => {
      await writer({ body });
      await selectAll();
      await page.keyboard.type('Fresh words');
      expect(await html()).toBe('<p>Fresh words</p>');
      expect(await read()).toEqual([p('Fresh words')]);
      // Selected backwards too, as dragging up from the paragraph selects it. The words keep none of the heading's look.
      for (const backwards of [false, true]) {
        await writer({ body });
        await select(0, 17, backwards);
        await page.keyboard.type('Now we');
        expect(await html()).toBe('<p>Now we start by listening.</p><p>Then we draw.</p>');
        expect(await read()).toEqual([p('Now we start by listening.'), p('Then we draw.')]);
      }
    });

    it('are a paragraph wherever the heading is, and a later heading taken in counts as words', async () => {
      await writer({ body: [p('Intro'), h2('Listening first'), h2('Second'), p('Rest')] });
      await select(5, 26);
      await page.keyboard.type('New');
      expect(await read()).toEqual([p('Intro'), p('New'), p('Rest')]);
    });

    it('stay in the heading when the selection starts partway into it or stays inside it', async () => {
      await writer({ body });
      await select(3, 18);
      await page.keyboard.type('X');
      expect(await read()).toEqual([h2('LisXstart by listening.'), p('Then we draw.')]);
      await writer({ body });
      await select(0, 15);
      await page.keyboard.type('Hearing first');
      expect(await read()).toEqual([h2('Hearing first'), ...body.slice(1)]);
    });

    it('stay in the heading when the selection starts on a later line of it, or takes only its words', async () => {
      await writer({ html: '<h2><br>first</h2><p>We start by listening.</p>' });
      // From the start of "first", after the heading's empty first line, to after "We".
      await select(0, 7);
      await page.keyboard.type('X');
      expect((await read())[0].type).toBe('h2');
      // Its words deleted, an empty line after it: the heading is left to type a new one in.
      await writer({ html: '<h2>Listening first</h2><p><br></p>' });
      await select(0, 15);
      await page.keyboard.press('Backspace');
      expect(await html()).toMatch(/^<h2>/);
    });

    it('leave an empty paragraph, the blank prompt showing, when everything is deleted', async () => {
      for (const key of ['Backspace', 'Delete']) {
        await writer({ body });
        expect(await blank()).toBe(false);
        await selectAll();
        await page.keyboard.press(key);
        expect(await html()).toBe('<p><br></p>');
        expect(await blank()).toBe(true);
      }
      // A lone heading too.
      for (const key of ['Backspace', 'Delete']) {
        await writer({ body: [h2('Listening first')] });
        await selectAll();
        await page.keyboard.press(key);
        expect(await html()).toBe('<p><br></p>');
      }
      // A heading chosen for the empty line holds for what is typed next.
      expect(await run(`setBlock(document.getElementById('body'), 'h2')`)).toBe(true);
      await page.keyboard.type('Tides');
      expect(await read()).toEqual([h2('Tides')]);
    });

    it('take a Markdown marker typed at their start', async () => {
      await writer({ body });
      await selectAll();
      await page.keyboard.type('### Tides');
      expect(await read()).toEqual([{ type: 'h3', spans: [{ text: 'Tides' }] }]);
    });

    it('pasted as one paragraph are a paragraph, as several are', async () => {
      await writer({ body });
      await selectAll();
      expect(await paste([p('Fresh words')])).toBe(true);
      expect(await read()).toEqual([p('Fresh words')]);
      await writer({ body });
      await select(0, 17);
      expect(await paste([p('Now we')])).toBe(true);
      expect(await read()).toEqual([p('Now we start by listening.'), p('Then we draw.')]);
      await writer({ body });
      await select(0, 17);
      expect(await paste([p('One'), p('Two, we')])).toBe(true);
      expect(await read()).toEqual([p('One'), p('Two, we start by listening.'), p('Then we draw.')]);
      // Pasted as plain words (Paste and Match Style), the selection goes first.
      await writer({ body });
      await select(0, 17);
      await page.evaluate(`{
        postDom.readyHeading(document.getElementById('body'));
        document.execCommand('insertText', false, 'Now we');
      }`);
      expect(await read()).toEqual([p('Now we start by listening.'), p('Then we draw.')]);
      // Pasted inside the heading, they stay in it.
      await writer({ body });
      await select(0, 15);
      expect(await paste([p('Hearing first')])).toBe(true);
      expect(await read()).toEqual([h2('Hearing first'), ...body.slice(1)]);
    });
  });
});
