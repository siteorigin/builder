/**
 * Pasting formatted text into the Posts writer (#1116), in a real browser: what the text can hold (section headings,
 * bold, italic, lists, quotes and links) comes in as the writer's own blocks at the selection, the rest keeps only its
 * words, and the block the caret was in splits around the paste.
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
  site: {},
  pages: { about: { id: 'about', route: '/about/' } },
  collections: {
    posts: {
      settings: { id: 'posts', name: 'Posts', route: '/posts/' },
      entries: { e1: { id: 'e1', slug: 'spring', title: 'Spring', body: [] } }
    }
  },
  assets: { assets: {} }
};

/**
 * The writer showing `html`, with the selection from the `from` character of the text to the `to` (a caret when it is
 * left out; counted over the text nodes in order), and `clip` pasted there. Returns the text read back and its markup.
 */
async function paste(
  html: string,
  clip: string,
  from: number,
  to?: number,
  plain = ''
): Promise<{ body: RichText; html: string; ok: boolean; leftOut: { captions: number; nothingElse: boolean } }> {
  await page.setContent(`<!doctype html><div id="body" contenteditable="true">${html}</div><script>${script}</script>`);
  // In the page's own words (this file is typed without the DOM).
  return page.evaluate<{ body: RichText; html: string; ok: boolean; leftOut: { captions: number; nothingElse: boolean } }>(`(() => {
    const { clip, from, to, state, plain } = ${JSON.stringify({ clip, from, to: to ?? from, state, plain })};
    const el = document.getElementById('body');
    document.execCommand('defaultParagraphSeparator', false, 'p');
    el.focus();
    const point = (n) => {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let last = null;
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        if (n <= t.data.length) return [t, n];
        n -= t.data.length;
        last = t;
      }
      return last ? [last, last.data.length] : [el.firstElementChild, 0];
    };
    const [a, ao] = point(from);
    const [b, bo] = point(to);
    // A selection made backwards, from its end to its start, as dragging leftwards makes it.
    getSelection().setBaseAndExtent(b, bo, a, ao);
    const leftOut = { captions: 0, nothingElse: false };
    const ok = postDom.pasteArticle(el, postDom.pastedClipboard(clip, plain, state, 'http://127.0.0.1:5199/', leftOut), state, null, plain);
    return { ok, leftOut, body: postDom.readArticle(el, state), html: el.innerHTML };
  })()`);
}

const p = (text: string) => ({ type: 'p', spans: [{ text }] });

describe.skipIf(!browserInstalled)('pasting formatted text into the post writer', () => {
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

  it('keeps headings, emphasis, lists, quotes and links from a formatted draft', async () => {
    const clip = `<meta charset="utf-8"><h1>Spring</h1><h2>Classes</h2><h3>Mornings</h3><h5>Small print</h5>
      <p>Some <b>bold</b>, <em>italic</em> and <a href="/about">our story</a>, <a href="http://127.0.0.1:5199/about/#team">the team</a> or <a href="https://example.com/x" target="_blank" rel="nofollow noopener">elsewhere</a>.</p>
      <ul><li>One</li><li>Two</li></ul><ol><li>First</li></ol><blockquote>Said well.</blockquote>`;
    const { ok, body, html } = await paste('<p><br></p>', clip, 0);
    expect(ok).toBe(true);
    expect(body).toEqual([
      { type: 'h2', spans: [{ text: 'Spring' }] },
      { type: 'h2', spans: [{ text: 'Classes' }] },
      { type: 'h3', spans: [{ text: 'Mornings' }] },
      { type: 'h4', spans: [{ text: 'Small print' }] },
      {
        type: 'p',
        spans: [
          { text: 'Some ' },
          { text: 'bold', strong: true },
          { text: ', ' },
          { text: 'italic', em: true },
          { text: ' and ' },
          { text: 'our story', link: { type: 'page', target: 'about' } },
          { text: ', ' },
          { text: 'the team', link: { type: 'page', target: 'about', anchor: 'team' } },
          { text: ' or ' },
          { text: 'elsewhere', link: { type: 'url', target: 'https://example.com/x', newTab: true, rel: ['nofollow'] } },
          { text: '.' }
        ]
      },
      { type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      { type: 'ol', items: [[{ text: 'First' }]] },
      { type: 'blockquote', spans: [{ text: 'Said well.' }] }
    ]);
    // Drawn as the writer draws its text: every element a new one, the empty line it was pasted into gone.
    expect(html).toMatch(/^<h2>Spring<\/h2><h2>Classes<\/h2><h3>Mornings<\/h3><h4>Small print<\/h4><p>Some <strong>bold<\/strong>/);
    expect(html).not.toMatch(/style=|class=|<br>/);
  });

  it('splits the paragraph the caret is in, its words before and after joining the pasted paragraphs', async () => {
    const { body } = await paste('<p>Hello <strong>bright</strong> world</p>', '<p>A</p><h2>Head</h2><p>B</p>', 9);
    expect(body).toEqual([
      { type: 'p', spans: [{ text: 'Hello ' }, { text: 'bri', strong: true }, { text: 'A' }] },
      { type: 'h2', spans: [{ text: 'Head' }] },
      { type: 'p', spans: [{ text: 'B' }, { text: 'ght', strong: true }, { text: ' world' }] }
    ]);
  });

  it('puts one pasted paragraph among the words of the block the caret is in, a heading or a list item included', async () => {
    expect((await paste('<h3>Opening hours</h3>', '<p>new <i>late</i> </p>', 8, undefined, 'new late ')).body).toEqual([
      { type: 'h3', spans: [{ text: 'Opening new ' }, { text: 'late', em: true }, { text: ' hours' }] }
    ]);
    expect((await paste('<ul><li>One</li><li>Two</li></ul>', '<p>and a half</p>', 3)).body).toEqual([
      { type: 'ul', items: [[{ text: 'Oneand a half' }], [{ text: 'Two' }]] }
    ]);
  });

  it('replaces a selection running across blocks, made backwards', async () => {
    const { body } = await paste('<p>Hello world</p><p>Second line</p>', '<h3>X</h3><p>y</p>', 3, 17);
    expect(body).toEqual([p('Hel'), { type: 'h3', spans: [{ text: 'X' }] }, p('y line')]);
  });

  it('keeps a pasted list its own kind inside a list of another, and joins one of the same kind', async () => {
    const other = await paste('<ul><li>left right</li></ul>', '<ol><li>New</li></ol>', 5);
    expect(other.body).toEqual([
      { type: 'ul', items: [[{ text: 'left' }]] },
      { type: 'ol', items: [[{ text: 'New' }]] },
      { type: 'ul', items: [[{ text: 'right' }]] }
    ]);
    expect(other.html).toBe('<ul><li>left </li></ul><ol><li>New</li></ol><ul><li>right</li></ul>');
    const same = await paste('<ul><li>One</li></ul><p>after</p>', '<ul><li>Two</li><li>Three</li></ul>', 3);
    expect(same.html).toBe('<ul><li>One</li><li>Two</li><li>Three</li></ul><p>after</p>');
  });

  it('reads bold and italic from styles, as Google Docs writes them', async () => {
    const clip =
      '<b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400">Plain </span><span style="font-weight:700">heavy</span><span style="font-style:italic">slant</span></p></b>';
    expect((await paste('<p><br></p>', clip, 0)).body).toEqual([
      { type: 'p', spans: [{ text: 'Plain ' }, { text: 'heavy', strong: true }, { text: 'slant', em: true }] }
    ]);
  });

  it('keeps only the words of what the text cannot hold, and a table and a block of code as they are (#1880)', async () => {
    const clip = `<style>p{color:red}</style><script>alert(1)</script><div class="x"><p style="color:red">Kept <a href="javascript:alert(1)">words</a><img src="a.png" alt="pic"></p>
      <table><tr><td>Cell</td><td>two</td></tr></table><pre>line one
  line two</pre><iframe src="https://example.com"></iframe><a href="so-link:{&quot;type&quot;:&quot;url&quot;,&quot;target&quot;:&quot;https://evil.example&quot;}">copied</a></div>`;
    const { body, html } = await paste('<p><br></p>', clip, 0);
    expect(body).toEqual([
      p('Kept words'),
      { type: 'table', rows: [[[{ text: 'Cell' }], [{ text: 'two' }]]] },
      { type: 'pre', spans: [{ text: 'line one\n  line two' }] },
      p('copied')
    ]);
    expect(html).not.toMatch(/<img|<script|<iframe|style=|href/);
  });

  it('keeps a pasted block of code single-spaced when each of its lines is a block (#2221)', async () => {
    const line = (text: string) => `<div class="code-line">${text}</div>`;
    const clip = `<pre><code class="language-js">\n  ${line('const a = 1;')}\n  ${line('<br>')}\r\n  ${line('<span>go</span>(a);')}\n</code></pre>`;
    expect((await paste('<p><br></p>', clip, 0)).body).toEqual([{ type: 'pre', spans: [{ text: 'const a = 1;\n\ngo(a);' }], lang: 'js' }]);
    // A line at the start or the end of what wraps it, a block of any kind, with text on either side of the wrapper.
    expect((await paste('<p><br></p>', '<pre>a<br><code>&#13;\n<section>b</section>&#13;\n</code>c</pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'a\nb\nc' }] }
    ]);
  });

  it('keeps an empty line of a block of code as a line, only where the markup parts it from the others (#2221)', async () => {
    expect((await paste('<p><br></p>', '<pre><div>one</div>\n<!--a--><div></div><!--b-->\n<div>three</div></pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'one\n\nthree' }] }
    ]);
    for (const empty of ['<div><span class="token"></span></div>\n', '<div><!--blank--></div>\n', '\n<div></div>']) {
      expect((await paste('<p><br></p>', `<pre><div>one</div>${empty}<div>three</div></pre>`, 0)).body, empty).toEqual([
        { type: 'pre', spans: [{ text: 'one\n\nthree' }] }
      ]);
    }
    // A wrapper of something dropped (a copy button) is no line, and neither is an empty block after words.
    expect((await paste('<p><br></p>', '<pre><div>one</div>\n<div><button>Copy</button></div></pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'one' }] }
    ]);
    expect((await paste('<p><br></p>', '<pre>tail\n<div></div>three</pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'tail\nthree' }] }
    ]);
    expect((await paste('<p><br></p>', '<pre><div>one</div>\n\n<div>two</div></pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'one\n\n\ntwo' }] }
    ]);
    expect((await paste('<p><br></p>', '<pre><div>one</div><div></div><div>three</div></pre>', 0)).body).toEqual([
      { type: 'pre', spans: [{ text: 'one\nthree' }] }
    ]);
  });

  it('keeps the lines of a block of code that its text and its breaks make (#2221)', async () => {
    const clip =
      '<pre><span class="line">one</span>\n<span class="line">two</span>\n\n<div>three</div><br><div>four</div>\n<span>five</span></pre>';
    expect((await paste('<p><br></p>', clip, 0)).body).toEqual([{ type: 'pre', spans: [{ text: 'one\ntwo\n\nthree\n\nfour\n\nfive' }] }]);
  });

  it('leaves out the caption of a picture or embed it leaves out, and keeps the caption of what comes in (#2221)', async () => {
    const substack =
      '<figure><a class="image-link" href="https://example.com/a.png"><div><picture><source srcset="a.webp"><img src="a.png"></picture><div><button><svg><title>Expand</title></svg></button></div></div></a><figcaption>Figure 4</figcaption></figure>';
    const enlarge = '<div><figure><button>Enlarge<img src="d.png"></button><figcaption>Figure 5</figcaption></figure></div>';
    const embed = '<figure>\n  <iframe src="https://example.com"></iframe>\n  <figcaption><p>The talk</p></figcaption>\n</figure>';
    const gallery = `<figure><figure><img src="b.png"><figcaption>Left</figcaption></figure><figure><img src="c.png"></figure><figcaption>Both</figcaption></figure>`;
    const kept =
      '<figure><blockquote>Said.</blockquote><img src="face.png"><figcaption>Ada</figcaption></figure><figure><pre>x</pre><figcaption>Listing 1</figcaption></figure><figure><figcaption>Alone <img src="icon.png"></figcaption></figure>';
    const { body, leftOut } = await paste('<p><br></p>', `<p>Before</p>${substack}${enlarge}${embed}${gallery}${kept}<p>After</p>`, 0);
    expect(body).toEqual([
      p('Before'),
      { type: 'blockquote', spans: [{ text: 'Said.' }] },
      p('Ada'),
      { type: 'pre', spans: [{ text: 'x' }] },
      p('Listing 1'),
      p('Alone'),
      p('After')
    ]);
    expect(leftOut).toEqual({ captions: 4, nothingElse: false });
  });

  it('says when a copy held only captioned pictures, so their captions are not pasted as plain text (#2221)', async () => {
    const only = await paste(
      '<p>keep</p>',
      '<meta charset="utf-8"><figure><img src="a.png"><figcaption>Figure 4</figcaption></figure>',
      4,
      undefined,
      'Figure 4'
    );
    expect(only.leftOut).toEqual({ captions: 1, nothingElse: true });
    expect(only.html).toBe('<p>keep</p>');
    // A picture with no caption has no words to leave out, and a copy too large for blocks is still pasted as its text.
    expect((await paste('<p>keep</p>', '<figure><img src="a.png"><figcaption> </figcaption></figure>', 4)).leftOut).toEqual({
      captions: 0,
      nothingElse: false
    });
    const large = await paste('<p>keep</p>', `<figure><img src="a.png"><figcaption>c</figcaption></figure>${'<p>x</p>'.repeat(2001)}`, 4);
    expect(large).toMatchObject({ ok: false, html: '<p>keep</p>', leftOut: { captions: 1, nothingElse: false } });
  });

  it('says what a paste left out, and brings captions back as plain text only into a block of code (#2221)', async () => {
    const only = '<figure><img src="a.png"><figcaption>Figure 4</figcaption></figure>';
    // The writer's paste, with the selection from one text offset to another of the elements `a` and `b` of `html`.
    const run = async (html: string, clip: string, a: [string, number], b: [string, number] = a, editable = true) => {
      await page.setContent(`<!doctype html><div id="body" contenteditable="${editable}">${html}</div><script>${script}</script>`);
      return page.evaluate<{ html: string; said: string[]; commands: number }>(`(() => {
        const { clip, a, b, state } = ${JSON.stringify({ clip, a, b, state })};
        const el = document.getElementById('body');
        el.focus();
        const at = ([selector, n]) => [el.querySelector(selector).firstChild, n];
        getSelection().setBaseAndExtent(...at(a), ...at(b));
        const said = [];
        let commands = 0;
        postDom.pasteClipboard(el, clip, 'Figure 4', state, null, (edit) => { commands++; if (el.isContentEditable) edit(); }, (m) => said.push(m));
        return { html: el.innerHTML, said, commands };
      })()`);
    };
    const note = [expect.stringContaining('captions were left out')];
    // Captioned pictures alone change nothing, a selection included.
    expect(await run('<p>keep</p>', only, ['p', 0], ['p', 4])).toEqual({ html: '<p>keep</p>', said: note, commands: 0 });
    const mixed = await run('<p>keep</p>', `${only}<p> more</p>`, ['p', 4]);
    expect(mixed.said).toEqual(note);
    expect(mixed.html).not.toContain('Figure 4');
    expect(mixed.html).toContain('more');
    expect(await run('<pre>ab</pre>', only, ['pre', 1])).toEqual({ html: '<pre>aFigure 4b</pre>', said: [], commands: 1 });
    // A selection that runs out of the block of code, from either end, is not inside it.
    const across = '<p>text</p><pre>code</pre>';
    for (const [from, to] of [
      ['p', 'pre'],
      ['pre', 'p']
    ])
      expect(await run(across, only, [from, 2], [to, 2])).toEqual({ html: across, said: note, commands: 0 });
    expect((await run('<p>keep</p>', only, ['p', 4], ['p', 4], false)).said).toEqual([]);
    expect(await run('<p>keep</p>', '<p>x</p>', ['p', 4])).toMatchObject({ said: [], commands: 1 });
  });

  it('keeps code, blocks of code, tables, rules and lists inside lists as Notion and Google Docs copy them (#1880)', async () => {
    const clip = `<p>Run <code>npm ci</code> first.</p><pre><code class="language-js">const a = 1;
if (a) {
  go();
}</code></pre><hr><table><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td><b>Basic</b></td><td><a href="/about">$5</a></td></tr></tbody></table>
      <ul><li>One<ul><li>Inner</li></ul></li><li>Two</li></ul>`;
    const { ok, body } = await paste('<p><br></p>', clip, 0);
    expect(ok).toBe(true);
    expect(body).toEqual([
      { type: 'p', spans: [{ text: 'Run ' }, { text: 'npm ci', code: true }, { text: ' first.' }] },
      { type: 'pre', spans: [{ text: 'const a = 1;\nif (a) {\n  go();\n}' }], lang: 'js' },
      { type: 'hr' },
      {
        type: 'table',
        head: true,
        rows: [
          [[{ text: 'Plan' }], [{ text: 'Price' }]],
          [[{ text: 'Basic', strong: true }], [{ text: '$5', link: { type: 'page', target: 'about' } }]]
        ]
      },
      { type: 'ul', items: [[{ text: 'One' }]] },
      { type: 'ul', depth: 1, items: [[{ text: 'Inner' }]] },
      { type: 'ul', items: [[{ text: 'Two' }]] }
    ]);
    // Pasted into a list item, a list inside a list goes in as its own list, inside the item it was pasted after.
    const nested = await paste('<ul><li>Top</li></ul>', '<ul><li>a<ol><li>b</li></ol></li></ul><p>x</p>', 3);
    expect(nested.body).toEqual([
      { type: 'ul', items: [[{ text: 'Top' }], [{ text: 'a' }]] },
      { type: 'ol', depth: 1, items: [[{ text: 'b' }]] },
      p('x')
    ]);
  });

  it('leaves the rest of a list as it is when words are pasted into one item', async () => {
    const { ok, html } = await paste('<ol><li>One</li><li><br></li><li>Three</li></ol>', '<p><b>more</b></p>', 3);
    expect(ok).toBe(true);
    expect(html).toBe('<ol><li>One<strong>more</strong></li><li><br></li><li>Three</li></ol>');
  });

  it('finds where the paste goes when the text already holds the character it marks that with', async () => {
    const { body } = await paste('<p><strong>A\uE000</strong>BC</p>', '<h2>X</h2><p>y</p>', 3);
    expect(body).toEqual([
      { type: 'p', spans: [{ text: 'A\uE000', strong: true }, { text: 'B' }] },
      { type: 'h2', spans: [{ text: 'X' }] },
      p('yC')
    ]);
  });

  it('links to a post or a page copied from the preview, keeping its words when the address is no longer there', async () => {
    const clip =
      '<p><a href="http://127.0.0.1:5199/posts/spring/">post</a> <a href="/posts/gone/">gone</a> <a href="http://127.0.0.1:8080/about/">other port</a></p><p>x</p>';
    const { body } = await paste('<p><br></p>', clip, 0);
    expect(body[0]).toEqual({
      type: 'p',
      spans: [
        { text: 'post', link: { type: 'entry', target: 'e1' } },
        { text: ' gone ' },
        { text: 'other port', link: { type: 'url', target: 'http://127.0.0.1:8080/about/' } }
      ]
    });
  });

  it('keeps the query of a post’s link copied from the preview', async () => {
    const clip =
      '<p><a href="http://127.0.0.1:5199/posts/spring/?mode=briefing">post</a> <a href="/about/?x=1">page</a> <a href="/posts/spring/?x=' +
      'y'.repeat(2000) +
      '">long</a></p><p>x</p>';
    const { body } = await paste('<p><br></p>', clip, 0);
    expect(body[0]).toEqual({
      type: 'p',
      spans: [{ text: 'post', link: { type: 'entry', target: 'e1', query: '?mode=briefing' } }, { text: ' page long' }]
    });
  });

  it('pastes nothing as blocks when the copy is more than a post can hold', async () => {
    const page = await paste('<p>keep</p>', '<p>x</p>'.repeat(2001), 4);
    expect(page.ok).toBe(false);
    expect(page.html).toBe('<p>keep</p>');
  });

  it('joins the list items a selection ran across when words are pasted over it', async () => {
    const { html } = await paste('<ul><li>Alpha</li><li>Bravo</li></ul>', '<p><em>X</em></p>', 2, 7);
    expect(html).toBe('<ul><li>Al<em>X</em>avo</li></ul>');
  });

  it('keeps a space the copy ends with at the end of a block', async () => {
    await paste('<p>Very</p>', '<p><em>late</em> </p>', 4, undefined, 'late ');
    await page.keyboard.type('x');
    expect((await page.evaluate<string>(`document.getElementById('body').textContent`)).replace(/\u00a0/g, ' ')).toBe('Verylate x');
  });

  it('pastes nothing as blocks from a copy with far more elements than a post holds', async () => {
    expect((await paste('<p>keep</p>', `<ul><li>a</li></ul><ul>${'<li>b</li>'.repeat(70_000)}</ul>`, 4)).ok).toBe(false);
  });

  it('deletes nothing when the paste cannot go where the selection is', async () => {
    const { ok, html } = await paste('abCD', '<h2>X</h2><p>y</p>', 1, 3);
    expect(ok).toBe(false);
    expect(html).toBe('abCD');
  });

  it('leaves words outside any block to the browser', async () => {
    const { ok, html } = await paste('abCD', '<h2>X</h2><p>y</p>', 2);
    expect(ok).toBe(false);
    expect(html).toBe('abCD');
  });

  it('carries on typing on the line after a pasted break', async () => {
    await paste('<p>abcd</p>', '<h2>X</h2><p>y<br><br></p>', 4);
    await page.keyboard.type('!');
    expect(await page.evaluate<string>(`document.getElementById('body').innerHTML`)).toBe('<p>abcd</p><h2>X</h2><p>y<br>!</p>');
  });

  it('reads a Markdown draft copied as plain text into blocks (#2220)', async () => {
    const md = [
      '## Spring classes',
      '',
      'Some **bold**, *italic*, `code` and [our story](/about).',
      '',
      '```',
      'npm run dev',
      '  --open',
      '```',
      '',
      '- One',
      '  - Inside',
      '- Two',
      '',
      '| Day | Time |',
      '| --- | ---- |',
      '| Mon | 9am |'
    ].join('\n');
    const { ok, body } = await paste('<p><br></p>', '', 0, undefined, md);
    expect(ok).toBe(true);
    expect(body).toEqual(MARKDOWN_BLOCKS);
  });

  it('puts Markdown marked words pasted as plain text among the words at the caret (#2220)', async () => {
    const { ok, body } = await paste('<p>Hello world</p>', '', 6, undefined, 'a **bold** step ');
    expect(ok).toBe(true);
    expect(body).toEqual([{ type: 'p', spans: [{ text: 'Hello a ' }, { text: 'bold', strong: true }, { text: ' step world' }] }]);
  });

  it('reads a list of tasks pasted as Markdown as a check list, and keeps the spaces either side of marked words (#2220)', async () => {
    const tasks = await paste('<p><br></p>', '', 0, undefined, '- [x] Shipped\n- [ ] Publish');
    expect(tasks.body).toEqual([{ type: 'check', items: [[{ text: 'Shipped' }], [{ text: 'Publish' }]] }]);
    const spaced = await paste('<p>Helloworld</p>', '', 5, undefined, ' a **bold** step ');
    expect(spaced.body).toEqual([{ type: 'p', spans: [{ text: 'Hello a ' }, { text: 'bold', strong: true }, { text: ' step world' }] }]);
  });

  it('leaves plain text that is not Markdown, and HTML written in Markdown, as the words they are (#2220)', async () => {
    for (const plain of [
      'snake_case_name and 5 * 3 * 2',
      'Visit https://example.com/a_b or mail me@example.com',
      '- just one dash',
      'line one\nline two',
      '<p>Some <b>HTML</b></p>',
      '\\*\\*not bold\\*\\*'
    ]) {
      const { ok, html } = await paste('<p>ab</p>', '', 1, undefined, plain);
      expect(ok, plain).toBe(false);
      expect(html, plain).toBe('<p>ab</p>');
    }
    const { body } = await paste('<p><br></p>', '', 0, undefined, '**Kept** <b>raw</b> <script>alert(1)</script>\n\n<div>block</div>');
    expect(body).toEqual([
      { type: 'p', spans: [{ text: 'Kept', strong: true }, { text: ' <b>raw</b> <script>alert(1)</script>' }] },
      p('<div>block</div>')
    ]);
  });

  it('takes the copy’s HTML before its plain text, and keeps a block of code’s plain text as written (#2220)', async () => {
    const fromHtml = await paste('<p><br></p>', '<p>From <b>HTML</b></p>', 0, undefined, '## From Markdown');
    expect(fromHtml.body).toEqual([{ type: 'p', spans: [{ text: 'From ' }, { text: 'HTML', strong: true }] }]);
    const inCode = await paste('<pre>ab</pre>', '', 1, undefined, '## Heading\n\n**bold**');
    expect(inCode.ok).toBe(false);
  });

  it('carries on typing where the paste ended', async () => {
    await paste('<p>Hello world</p>', '<h2>Head</h2><p>tail</p>', 6);
    await page.keyboard.type('!');
    expect(await page.evaluate<string>(`document.getElementById('body').innerHTML`)).toBe('<p>Hello </p><h2>Head</h2><p>tail!world</p>');
  });
});

/** The blocks the Markdown draft above is read into: as the same draft copied as HTML would be. */
const MARKDOWN_BLOCKS: RichText = [
  { type: 'h2', spans: [{ text: 'Spring classes' }] },
  {
    type: 'p',
    spans: [
      { text: 'Some ' },
      { text: 'bold', strong: true },
      { text: ', ' },
      { text: 'italic', em: true },
      { text: ', ' },
      { text: 'code', code: true },
      { text: ' and ' },
      { text: 'our story', link: { type: 'page', target: 'about' } },
      { text: '.' }
    ]
  },
  { type: 'pre', spans: [{ text: 'npm run dev\n  --open' }] },
  { type: 'ul', items: [[{ text: 'One' }]] },
  { type: 'ul', items: [[{ text: 'Inside' }]], depth: 1 },
  { type: 'ul', items: [[{ text: 'Two' }]] },
  {
    type: 'table',
    rows: [
      [[{ text: 'Day' }], [{ text: 'Time' }]],
      [[{ text: 'Mon' }], [{ text: '9am' }]]
    ],
    head: true
  }
];
