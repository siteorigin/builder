/**
 * Pasting formatted text into the Inspector's rich text field (#2158), in a real browser: what the field can hold
 * (paragraphs, subheadings, quotes, lists, bold, italic and links) comes in written in its text form, styles, classes
 * and fonts keep only their words, and the paste is one step of the field's own Undo, saved as typing is.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// Imported only so a change to the field reaches this test through the import graph; the field itself is bundled for
// the browser.
import '../../src/renderer/src/components/RichTextField.tsx?raw';
import '../../src/renderer/src/lib/post-dom.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://rich-text-paste.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const TEXT = 'Old words.';

// Three fields, as the Inspector shows them: a section's text, one whose code takes paragraphs only, and a live
// session copy editor's.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RichTextField } from ${renderer('components/RichTextField')};`,
  `import { useStore } from ${renderer('store')};`,
  // The site's preview is running here, so a link copied from it goes to its page.
  `useStore.setState({ runtime: { state: 'ready', url: ${JSON.stringify(`${SITE}/`)} } });`,
  'window.commits = [];',
  "const pages = { pg_about: { id: 'pg_about', route: '/about/' } };",
  'function Field(props) {',
  `  const [value, setValue] = useState(${JSON.stringify(TEXT)});`,
  '  return h(RichTextField, { ...props, pages, value, onCommit: (v) => { window.commits.push([props.ariaLabel, v]); setValue(v); } });',
  '}',
  'function App() {',
  "  return h('div', { style: { width: '320px', padding: '16px' } },",
  "    h(Field, { ariaLabel: 'Text' }),",
  "    h(Field, { ariaLabel: 'Paragraphs', paragraphs: true }),",
  "    h(Field, { ariaLabel: 'Copy', copyOnly: true }),",
  "    h('input', { 'aria-label': 'Heading' })",
  '  );',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = () => new Proxy(function () {}, { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  window.builder = any();
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'rich-text-paste',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The field did not bundle');
  return chunk.code;
}

// As Google Docs copies it: the whole copy in a <b> its style takes back, bold and italic as styles, fonts and colours
// on every run.
const DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr" style="line-height:1.38"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000">Read </span><span style="font-size:11pt;font-family:Arial;font-weight:700">this</span><span style="font-size:11pt"> and </span><span style="font-style:italic;font-family:Georgia">that</span><span> on </span><a href="https://example.com/x" style="text-decoration:none"><span style="color:#1155cc;text-decoration:underline">the site</span></a><span> or </span><a href="${SITE}/about/"><span>our story</span></a><span>.</span></p><h2 style="font-size:16pt"><span class="title">Classes</span></h2><ul style="margin:0"><li dir="ltr"><p><span style="color:#333">One</span></p></li><li><p><span>Two</span></p></li></ul><ol><li>First</li></ol><blockquote>Said well.</blockquote></b>`;
const DOCS_PLAIN = 'Read this and that on the site or our story.\nClasses\nOne\nTwo\nFirst\nSaid well.';

describe.skipIf(!browserInstalled)('pasting formatted text into the Inspector rich text field', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    // Tall enough for every field once pasted text has grown one: the page itself does not scroll.
    context = await browser.newContext({ viewport: { width: 600, height: 1400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const field = (name: string) => page.getByRole('textbox', { name, exact: true });
  const commits = () => page.evaluate<Array<[string, string]>>('window.commits');
  /**
   * Select `from` to `to` in the field named `name` (everything when left out) and paste a copy of `html` (and `plain`)
   * there; whether the field took it itself.
   */
  const paste = async (name: string, html: string, plain: string, from?: number, to = from) => {
    await field(name).click();
    await page.keyboard.press('ControlOrMeta+A');
    return page.evaluate<boolean>(`(() => {
      const { name, html, plain, from, to } = ${JSON.stringify({ name, html, plain, from, to })};
      const el = document.querySelector('textarea[aria-label="' + name + '"]');
      if (from !== undefined) el.setSelectionRange(from, to);
      const data = new DataTransfer();
      if (html) data.setData('text/html', html);
      data.setData('text/plain', plain);
      const e = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    })()`);
  };

  it('keeps paragraphs, subheadings, lists, quotes, bold, italic and links, and drops the copy’s styles', async () => {
    expect(await paste('Text', DOCS, DOCS_PLAIN)).toBe(true);
    const form =
      'Read **this** and *that* on [the site](https://example.com/x) or [our story](/about/).\n\n### Classes\n\n- One\n- Two\n\n1. First\n\n> Said well.';
    expect(await field('Text').inputValue()).toBe(form);
    // The caret after what was pasted.
    expect(await page.evaluate<number>("document.querySelector('textarea').selectionStart")).toBe(form.length);
    await page.getByRole('textbox', { name: 'Heading' }).click();
    await expect.poll(commits).toEqual([['Text', form]]);
  });

  it('splits the paragraph the caret is in around pasted blocks, the caret after them, and reads a table’s rows as lines', async () => {
    expect(
      await paste(
        'Text',
        '<ul><li>One</li></ul><table><tr><td>First</td><td>Last</td></tr><tr><td>Mia</td><td>Lee</td></tr></table>',
        'One',
        4
      )
    ).toBe(true);
    expect(await field('Text').inputValue()).toBe('Old\n\n- One\n\nFirst Last\n\nMia Lee\n\nwords.');
    expect(await page.evaluate<number>("document.querySelector('textarea').selectionStart")).toBe(
      'Old\n\n- One\n\nFirst Last\n\nMia Lee'.length
    );
  });

  it('is one step of the field’s own Undo', async () => {
    expect(await paste('Text', '<p>New <strong>bold</strong> words</p>', 'New bold words')).toBe(true);
    expect(await field('Text').inputValue()).toBe('New **bold** words');
    await page.keyboard.press('ControlOrMeta+Z');
    expect(await field('Text').inputValue()).toBe(TEXT);
  });

  it('pastes subheadings and quotes as paragraphs where the field shows none', async () => {
    expect(await paste('Paragraphs', '<h2>Classes</h2><blockquote>Said <em>well</em>.</blockquote><ul><li>One</li></ul>', 'Classes')).toBe(
      true
    );
    expect(await field('Paragraphs').inputValue()).toBe('Classes\n\nSaid *well*.\n\n- One');
  });

  it('leaves the plain words to the browser in a copy editor’s field, for Paste and Match Style, and for a copy with no words', async () => {
    expect(await paste('Copy', DOCS, DOCS_PLAIN)).toBe(false);
    expect(await paste('Text', '', DOCS_PLAIN)).toBe(false);
    expect(await paste('Text', '<p> </p><img src="x.png">', ' ')).toBe(false);
    expect(await field('Text').inputValue()).toBe(TEXT);
  });
});
