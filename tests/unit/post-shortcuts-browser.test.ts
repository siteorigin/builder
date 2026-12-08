/**
 * The Posts writer's Markdown shortcuts (#895), typed with a real keyboard in a real browser: `## `, `### `, `#### `,
 * `> `, `- `, `* `, `+ `, `1. ` and `[ ] ` at the start of a paragraph make it a heading, a quote or a list, as the
 * writer's own input listener (PostWriter) runs them; anywhere else the space is only a space. And Markdown within a
 * line (#4204): `**bold**`, `*italic*`, `_italic_` and `[text](address)`, formatted as their last character is typed.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RichSpan, RichText } from '../../src/shared/types';

const browserInstalled = existsSync(chromium.executablePath());

let browser: Browser;
let page: Page;
let script = '';

const state = {
  pages: { about: { id: 'about', route: '/about/' } },
  collections: {
    posts: {
      settings: { id: 'posts', name: 'Posts', route: '/posts/' },
      entries: { en_soil: { id: 'en_soil', slug: 'soil', title: 'Soil', status: 'published', values: {} } }
    }
  },
  assets: { assets: {} },
  site: { pageOrder: ['about'] }
};

/** The writer's text, shown fresh as `html`, with the caret at its end. */
async function writer(html = '<p><br></p>') {
  await page.setContent(`<!doctype html><style>h2, h3, h4, th, strong { font-weight: 700 } blockquote, em { font-style: italic }</style><div id="body" contenteditable="true">${html}</div><script>${script}</script>
<script>
{
  const el = document.getElementById('body');
  window.state = ${JSON.stringify(state)};
  document.execCommand('defaultParagraphSeparator', false, 'p');
  // As PostWriter's listeners: a space that ends a marker runs the shortcut in place of being typed, and so does a
  // closing backtick; words typed where a mark was left go after it; Markdown within a line is read once typed.
  el.addEventListener('beforeinput', (e) => {
    const typing = postDom.codeTyping(el, e);
    if (typing) return void (e.preventDefault(), typing(), postDom.inlineShortcut(el, e, window.state)?.());
    const shortcut = postDom.backtickShortcut(el, e) ?? postDom.spaceShortcut(el, e);
    if (shortcut) (e.preventDefault(), shortcut());
  });
  el.addEventListener('input', (e) => postDom.inlineShortcut(el, e, window.state)?.());
  el.focus();
  const r = document.createRange();
  r.selectNodeContents(el.lastElementChild);
  r.collapse(false);
  if (el.lastElementChild.lastChild?.nodeName === 'BR') r.setStartBefore(el.lastElementChild.lastChild);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
}
</script>`);
}
const html = () => page.evaluate<string>(`document.getElementById('body').innerHTML`);

const setUp = () => {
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
};

describe.skipIf(!browserInstalled)('Markdown shortcuts in the post writer', () => {
  setUp();
  beforeEach(async () => {
    await writer();
  });

  it('starts a heading, a quote or a list from the marker typed at the start of a paragraph', async () => {
    const made: Record<string, string> = {
      '## ': '<h2>Opening hours</h2>',
      '### ': '<h3>Opening hours</h3>',
      '#### ': '<h4>Opening hours</h4>',
      '> ': '<blockquote>Opening hours</blockquote>',
      '- ': '<ul><li>Opening hours</li></ul>',
      '* ': '<ul><li>Opening hours</li></ul>',
      '+ ': '<ul><li>Opening hours</li></ul>',
      '1. ': '<ol><li>Opening hours</li></ol>',
      '[ ] ': '<ul class="so-rich--check"><li>Opening hours</li></ul>'
    };
    for (const [marker, want] of Object.entries(made)) {
      await writer();
      await page.keyboard.type(`${marker}Opening hours`);
      expect(await html(), marker).toBe(want);
    }
  });

  it('goes on with the list on the next line, and joins a list of the same kind just above', async () => {
    await page.keyboard.type('- Bread');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Cake');
    expect(await html()).toBe('<ul><li>Bread</li><li>Cake</li></ul>');
    await writer('<ul><li>Bread</li></ul><p><br></p>');
    await page.keyboard.type('- Cake');
    expect(await html()).toBe('<ul><li>Bread</li><li>Cake</li></ul>');
    // A list of another kind above is not joined.
    await writer('<ol><li>Bread</li></ol><p><br></p>');
    await page.keyboard.type('- Cake');
    expect(await html()).toBe('<ol><li>Bread</li></ol><ul><li>Cake</li></ul>');
  });

  it('keeps the words after the caret when the marker is typed in front of them', async () => {
    await writer('<p>Opening hours</p>');
    await page.evaluate(`getSelection().collapse(document.querySelector('#body p').firstChild, 0)`);
    await page.keyboard.type('## ');
    expect(await html()).toBe('<h2>Opening hours</h2>');
    // The caret stays in front of the words.
    await page.keyboard.type('Our ');
    expect((await html()).replace(/&nbsp;/g, ' ')).toBe('<h2>Our Opening hours</h2>');
  });

  it('leaves the space a space anywhere else', async () => {
    const kept: Array<[string, string, string]> = [
      // After other words, a first-level heading's marker (the title is the post's), and a marker with no space.
      ['<p><br></p>', 'See ## below', '<p>See ## below</p>'],
      ['<p><br></p>', '# Title', '<p># Title</p>'],
      ['<p><br></p>', '-1 degrees', '<p>-1 degrees</p>'],
      // In a heading, a list item or a quote.
      ['<h2><br></h2>', '- Not a list', '<h2>- Not a list</h2>'],
      ['<ul><li><br></li></ul>', '## Not a heading', '<ul><li>## Not a heading</li></ul>'],
      ['<blockquote><br></blockquote>', '- Said', '<blockquote>- Said</blockquote>']
    ];
    for (const [start, typed, want] of kept) {
      await writer(start);
      await page.keyboard.type(typed);
      expect((await html()).replace(/&nbsp;/g, ' '), typed).toBe(want);
    }
    // A word an object has of its own (Object.prototype's), never a marker.
    for (const word of ['constructor', 'toString', '__proto__']) {
      await writer();
      await page.keyboard.type(`${word} x`);
      expect((await html()).replace(/&nbsp;/g, ' '), word).toBe(`<p>${word} x</p>`);
    }
    // On a paragraph's second line, after a line break.
    await writer('<p>First line<br><br></p>');
    await page.keyboard.type('- Second');
    expect((await html()).replace(/&nbsp;/g, ' ')).toBe('<p>First line<br>- Second</p>');
  });

  it('types the space when words are selected', async () => {
    await writer('<p>##Words</p>');
    // Backwards as well as forwards.
    await page.evaluate(
      `(() => { const t = document.querySelector('#body p').firstChild; getSelection().setBaseAndExtent(t, 7, t, 2); })()`
    );
    await page.keyboard.type(' ');
    expect((await html()).replace(/&nbsp;/g, ' ')).toBe('<p>## </p>');
  });
});

describe.skipIf(!browserInstalled)('Markdown within a line in the post writer', () => {
  setUp();
  beforeEach(async () => {
    await writer();
  });

  const read = () => page.evaluate<RichText>(`postDom.readArticle(document.getElementById('body'), window.state)`);
  const type = (words: string) => page.keyboard.type(words);
  const call = <T>(code: string) => page.evaluate<T>(`postDom.${code}(document.getElementById('body'))`);
  const p = (...spans: RichSpan[]) => ({ type: 'p' as const, spans });

  it.each([
    ['**two words**', { strong: true }],
    ['*two words*', { em: true }],
    ['_two words_', { em: true }]
  ])('formats %s and goes on after it', async (typed, mark) => {
    await type(`Say ${typed} now`);
    expect(await read()).toEqual([p({ text: 'Say ' }, { text: 'two words', ...mark }, { text: ' now' })]);
  });

  it('makes a link of [text](address), and goes on outside it', async () => {
    await type('Read [our guide](https://example.com/a_(b)) first');
    expect(await read()).toEqual([
      p({ text: 'Read ' }, { text: 'our guide', link: { type: 'url', target: 'https://example.com/a_(b)' } }, { text: ' first' })
    ]);
  });

  it('reads a typed address as a pasted one: a domain, a page, a post and a section', async () => {
    await type('[a](example.com) [b](/about/) [c](/posts/soil/) [d](#prices) end');
    const [block] = (await read()) as Array<{ spans: RichSpan[] }>;
    expect(block.spans.filter((s) => s.link).map((s) => [s.text, s.link])).toEqual([
      ['a', { type: 'url', target: 'https://example.com' }],
      ['b', { type: 'page', target: 'about' }],
      ['c', { type: 'entry', target: 'en_soil' }],
      ['d', { type: 'anchor', target: 'prices' }]
    ]);
  });

  it('formats in front of words already there, keeping them plain', async () => {
    await writer('<p>&nbsp;tail</p>');
    await page.evaluate(`getSelection().collapse(document.querySelector('#body p').firstChild, 0)`);
    await type('**new** and');
    expect(await read()).toEqual([p({ text: 'new', strong: true }, { text: ' and tail' })]);
  });

  it('takes code and italic between the markers with the words', async () => {
    await type('**run `npm ci` now** then **_both_** end');
    expect(await read()).toEqual([
      p(
        // The spaces at code's edges are read as plain, as ever.
        { text: 'run', strong: true },
        { text: ' ' },
        { text: 'npm ci', strong: true, code: true },
        { text: ' ' },
        { text: 'now', strong: true },
        { text: ' then ' },
        { text: 'both', strong: true, em: true },
        { text: ' end' }
      )
    ]);
  });

  it.each([
    // Formatting at either edge of the words goes in whole, and the words typed next take none of it.
    ['**_both_** x', [{ text: 'both', strong: true, em: true }, { text: ' x' }]],
    ['*`code`* x', [{ text: 'code', em: true, code: true }, { text: ' x' }]],
    ['[`a`](example.com) x', [{ text: 'a', code: true, link: { type: 'url', target: 'https://example.com' } }, { text: ' x' }]],
    ['[**a**](example.com) x', [{ text: 'a', strong: true, link: { type: 'url', target: 'https://example.com' } }, { text: ' x' }]]
  ])('wraps formatting already there (%s)', async (typed, spans) => {
    await type(typed);
    expect(await read()).toEqual([p(...(spans as RichSpan[]))]);
  });

  it('formats in a list item and a table cell', async () => {
    await type('- **one** two');
    expect(await read()).toEqual([{ type: 'ul', items: [[{ text: 'one', strong: true }, { text: ' two' }]] }]);
    await writer('<table><tbody><tr><td><br></td></tr></tbody></table><p><br></p>');
    await page.evaluate(`getSelection().collapse(document.querySelector('#body td'), 0)`);
    await type('*one* two');
    expect(await page.evaluate(`document.querySelector('#body td').innerHTML`)).toMatch(/^<em>one<\/em>(&nbsp;| )two(<br>)?$/);
  });

  it.each([
    ['## **Big** news', 'h2', [{ text: 'Big', strong: true }, { text: ' news' }]],
    ['> *So* it goes', 'blockquote', [{ text: 'So', em: true }, { text: ' it goes' }]]
  ])('goes on plain after a mark its block draws anyway (%s)', async (typed, tag, spans) => {
    await type(typed);
    expect(await read()).toEqual([{ type: tag, spans }]);
    // No style of its own is left on the words typed after it.
    expect(await page.evaluate(`document.querySelector('#body [style]')`)).toBeNull();
  });

  it('turns the mark back on, or the other one, with Bold and Italic just after it in a heading', async () => {
    await type('## **Big**');
    expect(await call('marksAtCaret')).toEqual({ bold: false, italic: false });
    expect(await call('toggleItalic')).toBe(true);
    expect(await call('marksAtCaret')).toEqual({ bold: false, italic: true });
    await type('x');
    expect(await read()).toEqual([
      {
        type: 'h2',
        spans: [
          { text: 'Big', strong: true },
          { text: 'x', em: true }
        ]
      }
    ]);
    await writer();
    await type('## **Big**');
    expect(await call('toggleBold')).toBe(true);
    await type('ger');
    expect(await read()).toEqual([{ type: 'h2', spans: [{ text: 'Bigger', strong: true }] }]);
  });

  it('starts code outside the mark just left', async () => {
    await type('## **Big**');
    expect(await call('toggleCode')).toBe(true);
    await type('x');
    expect(await read()).toEqual([
      {
        type: 'h2',
        spans: [
          { text: 'Big', strong: true },
          { text: 'x', code: true }
        ]
      }
    ]);
  });

  it('lets an IME composition after it stay outside, and never reads one being composed', async () => {
    const cdp = await page.context().newCDPSession(page);
    await type('**words**');
    await cdp.send('Input.imeSetComposition', { text: '*a*', selectionStart: 3, selectionEnd: 3 });
    expect(await page.evaluate(`document.getElementById('body').textContent`)).toBe('words*a*');
    await cdp.send('Input.insertText', { text: '*a*' });
    expect(await read()).toEqual([p({ text: 'words', strong: true }, { text: '*a*' })]);
    await cdp.detach();
  });

  it.each([
    ['*`code`*', [{ text: 'code', em: true, code: true }, { text: '日本' }]],
    ['## **Big**', [{ text: 'Big', strong: true }, { text: '日本' }]]
  ])('keeps words composed after %s out of it', async (typed, spans) => {
    const cdp = await page.context().newCDPSession(page);
    await type(typed);
    await page.evaluate(`{
      const el = document.getElementById('body');
      let done = null;
      el.addEventListener('compositionstart', () => (done = postDom.composingAfter(el)));
      el.addEventListener('compositionend', (e) => done?.(e.data));
    }`);
    await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '日本' });
    expect(((await read()) as Array<{ spans: RichSpan[] }>)[0].spans).toEqual(spans);
    await cdp.detach();
  });

  it('keeps Italic pressed after italic code out of the code', async () => {
    await type('*`code`*');
    expect(await call('toggleItalic')).toBe(true);
    await type('x');
    expect(await read()).toEqual([p({ text: 'code', em: true, code: true }, { text: 'x', em: true })]);
  });

  it('starts the words afresh after a line break, and never wraps a link in a link', async () => {
    await writer('<p>**one<br>two</p>');
    await type('**');
    expect(await page.evaluate(`document.querySelector('#body strong')`)).toBeNull();
    await writer('<p>[see <a href="https://example.com">here</a>&nbsp;</p>');
    await type('](example.org)');
    expect(await page.evaluate(`document.querySelectorAll('#body a').length`)).toBe(1);
  });

  it.each([
    '[a](storefront:cart)',
    '[a](3 4)',
    '2 * 3 * 4',
    'a \\*b* c',
    'x ** ** y',
    '__ and **** stay',
    '[a](javascript:alert(1))',
    '[a](nowhere)',
    '[a](https://?)',
    '![a](https://example.com)'
  ])('leaves %s as typed', async (typed) => {
    await type(typed);
    expect(await read()).toEqual([p({ text: typed })]);
  });

  it('changes nothing in code or in a block of code', async () => {
    await writer('<p><code>x</code></p>');
    await page.evaluate(`getSelection().collapse(document.querySelector('#body code').firstChild, 1)`);
    await type(' **a** [b](example.com)');
    expect(await read()).toEqual([p({ text: 'x **a** [b](example.com)', code: true })]);
    await writer('<pre>x</pre>');
    await type(' **a**');
    expect(await html()).toBe('<pre>x **a**</pre>');
  });

  it('never makes a link inside a link', async () => {
    await writer('<p><a href="https://example.com">here</a> now</p>');
    await page.evaluate(`getSelection().collapse(document.querySelector('#body a').firstChild, 2)`);
    await type('[a](example.org)');
    expect(await page.evaluate(`document.querySelectorAll('#body a').length`)).toBe(1);
  });
});
