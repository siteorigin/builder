/**
 * A toolbar button pressed right after typing works on the first press (#2170). Pressing it leaves the field, which saves
 * what was typed; the project keeps its own layout of that text (a blank line between paragraphs, no trailing spaces,
 * `-` list markers), and that layout coming back must not make the command refuse the words the author selected. The
 * real RichTextField and DraftInput run in a real browser, typed into with trusted keyboard input and pressed with the
 * mouse.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { linkableIndexes } from '@shared/archives';
import { applyOperations } from '@pipeline/apply';
// Imported only so a change to the field reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach); the field itself is bundled for the browser.
import richSource from '../../src/renderer/src/components/RichTextField.tsx?raw';
import fieldSource from '../../src/renderer/src/components/ui.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://rich-text-toolbar.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const TEXT = 'Book a stay';

// The field shows the saved value in the project's own layout, and saving it puts that back, as the Inspector does
// (richTextToMarkdown of the text it saved).
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RichTextField } from ${renderer('components/RichTextField')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { linkFromTarget, parseRichText, richTextToMarkdown } from '@shared/richtext';",
  'const saved = (v) => richTextToMarkdown(parseRichText(v, { markdown: true, link: (to, n, r) => linkFromTarget(to, {}, n, r) }), {});',
  'window.saved = saved;',
  'window.commits = [];',
  'function App() {',
  `  const [value, setValue] = useState(${JSON.stringify(TEXT)});`,
  "  return h('div', { style: { width: '320px', padding: '16px' } },",
  "    h(RichTextField, { ariaLabel: 'Text', pages: {}, value, onCommit: (v) => { window.commits.push(v); setValue(saved(v)); } }),",
  "    h('input', { 'aria-label': 'Heading' }),",
  "    h('button', { type: 'button', onClick: () => setValue('Something else.') }, 'Change elsewhere')",
  '  );',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));",
  // The open project, for the tests whose link field suggests from it.
  "window.load = (state) => flushSync(() => useStore.setState({ snapshot: { state, dir: '/project', revision: 1 } }));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = () => new Proxy(function () {}, { get: (_, key) => (key === 'platform' ? '${process.platform}' : key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  window.builder = any();
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');
if (!richSource.includes('DraftInput') || !fieldSource.includes('export function DraftInput'))
  throw new Error('RichTextField no longer types into a DraftInput');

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
        name: 'rich-text-toolbar',
        enforce: 'pre',
        // Stylesheets are left out (the page loads the shared ones); a module merely named *.css.ts is code.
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

describe.skipIf(!browserInstalled)('a rich text toolbar button pressed right after typing', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 600, height: 500 } });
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

  const field = () => page.getByRole('textbox', { name: 'Text' });
  const commits = () => page.evaluate<string[]>('window.commits');
  // The field's own note, not the link row's line about the destination above it.
  const note = () => page.locator('.rich-note').textContent();
  /** Select `words` in the Text field, as dragging over them would. */
  const select = async (words: string) => {
    const text = await field().inputValue();
    const at = text.lastIndexOf(words);
    expect(at).toBeGreaterThanOrEqual(0);
    await page.evaluate(`document.querySelector('textarea').setSelectionRange(${at}, ${at + words.length})`);
  };
  /** Type `lines` after the saved text, one line each, without leaving the field. */
  const typeLines = async (...lines: string[]) => {
    await field().click();
    await page.evaluate(`document.querySelector('textarea').setSelectionRange(${TEXT.length}, ${TEXT.length})`);
    for (const line of lines) {
      await page.keyboard.press('Enter');
      await page.keyboard.type(line);
    }
    expect(await commits()).toEqual([]);
  };
  /**
   * The command landed as its own save after the typing's, the project holds `text`, and the field shows what was
   * saved as the author laid it out, with no note.
   */
  const lands = async (text: string) => {
    await expect.poll(async () => (await commits()).length).toBe(2);
    expect(await page.evaluate<string>('window.saved(window.commits[1])')).toBe(text);
    expect(await field().inputValue()).toBe((await commits())[1]);
    expect(await note()).toBe('');
  };

  it('makes words typed on a new line bold', async () => {
    await typeLines('with us.');
    await select('with us.');
    await page.getByRole('button', { name: 'Bold' }).click();
    await lands(`${TEXT}\n\n**with us.**`);
    // Typing first was saved as its own step, before the command.
    expect((await commits())[0]).toBe(`${TEXT}\nwith us.`);
    // The field's own Undo takes the command back to what was typed, the words still selected.
    await page.keyboard.press('ControlOrMeta+Z');
    expect(await field().inputValue()).toBe(`${TEXT}\nwith us.`);
  });

  it('makes words typed on a new line bold from the shortcut', async () => {
    await typeLines('with us.');
    await select('with us.');
    await page.keyboard.press('ControlOrMeta+B');
    await lands(`${TEXT}\n\n**with us.**`);
  });

  it('shows the project’s layout again once the field is left for somewhere else', async () => {
    await typeLines('with us.');
    await page.getByRole('textbox', { name: 'Heading' }).click();
    await expect.poll(commits).toEqual([`${TEXT}\nwith us.`]);
    await expect.poll(() => field().inputValue()).toBe(`${TEXT}\n\nwith us.`);
  });

  it('still shows text changed somewhere else after a command', async () => {
    await typeLines('with us.');
    await select('with us.');
    await page.getByRole('button', { name: 'Bold' }).click();
    await lands(`${TEXT}\n\n**with us.**`);
    // Leaving the field shows its words as the page reads them, which moves what is below it: focus the button first
    // so the click lands where it settles, not where the button was when the mouse went down.
    const elsewhere = page.getByRole('button', { name: 'Change elsewhere' });
    await elsewhere.focus();
    await elsewhere.click();
    await expect.poll(() => field().inputValue()).toBe('Something else.');
  });

  it('runs a shortcut on saved text kept as typed without saving it again', async () => {
    await typeLines('with us.');
    await select('with us.');
    await page.getByRole('button', { name: 'Bold' }).click();
    await lands(`${TEXT}\n\n**with us.**`);
    await select('Book');
    await page.keyboard.press('ControlOrMeta+I');
    await expect.poll(commits).toEqual([`${TEXT}\nwith us.`, `${TEXT}\n**with us.**`, `*Book* a stay\n**with us.**`]);
    expect(await note()).toBe('');
  });

  it('makes a typed line a subheading, with trailing spaces typed after it', async () => {
    await typeLines('Rooms  ', 'Every room has a view.');
    await select('Rooms  ');
    await page.getByRole('button', { name: 'Heading 3' }).click();
    await lands(`${TEXT}\n\n### Rooms\n\nEvery room has a view.`);
  });

  it('makes typed lines a bulleted list', async () => {
    await typeLines('', '', 'One room', 'Two rooms');
    await select('One room\nTwo rooms');
    await page.getByRole('button', { name: 'Bulleted list' }).click();
    await lands(`${TEXT}\n\n- One room\n- Two rooms`);
  });

  it('suggests a collection’s index in the link field, and says that is what it is (#6930)', async () => {
    const state = applyOperations(createStarterState('business', 'Studio', false), [
      { type: 'collection.create', collectionId: 'posts' }
    ]).state;
    await page.evaluate((s) => (globalThis as unknown as { load(s: unknown): void }).load(s), state as unknown);
    await select('Book');
    await page.getByRole('button', { name: 'Link' }).click();
    const destination = page.getByRole('combobox', { name: /Link destination/ });
    const listId = await destination.getAttribute('list');
    const offered = await page.evaluate<string[]>(
      `[...document.getElementById(${JSON.stringify(listId)}).options].map((o) => o.value + ' ' + o.textContent)`
    );
    expect(offered).toContain(`${linkableIndexes(state)[0].route} ${state.collections.posts.settings.name} (collection index)`);
    // The address it offers, applied, is the index's link.
    await destination.fill(linkableIndexes(state)[0].route);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(commits).toEqual(['[Book](collection:posts) a stay']);
  });

  it('links words typed on a new line', async () => {
    await typeLines('Book now');
    await select('Book now');
    await page.getByRole('button', { name: 'Link' }).click();
    await expect.poll(() => page.getByRole('group', { name: 'Add link' }).textContent()).toContain('for “Book now”');
    expect(await note()).toBe('');
    expect(await commits()).toEqual([`${TEXT}\nBook now`]);
    await page.getByRole('textbox', { name: /Link destination/ }).fill('https://example.com');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(commits).toEqual([`${TEXT}\nBook now`, `${TEXT}\n[Book now](https://example.com)`]);
    await expect.poll(() => field().inputValue()).toBe(`${TEXT}\n[Book now](https://example.com)`);
    expect(await note()).toBe('');
  });

  it('opens a link in a new tab, and stops it, from the link field (#2326)', async () => {
    await typeLines('Book now');
    await select('Book now');
    await page.getByRole('button', { name: 'Link' }).click();
    const group = page.getByRole('group', { name: 'Add link' });
    const destination = page.getByRole('textbox', { name: /Link destination/ });
    // Offered once the destination is somewhere a visitor is taken, never for a mail or phone link.
    expect(await group.getByRole('switch', { name: 'Open in a new tab' }).count()).toBe(0);
    await destination.fill('hello@example.com');
    expect(await group.getByRole('switch', { name: 'Open in a new tab' }).count()).toBe(0);
    await destination.fill('https://example.com');
    await group.getByRole('switch', { name: 'Open in a new tab' }).click();
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(() => field().inputValue()).toBe(`${TEXT}\n[Book now](https://example.com "new tab")`);
    // Opened again, it says so, and turning it off saves the link without it.
    await select('Book now');
    await page.getByRole('button', { name: 'Edit link' }).click();
    const edit = page.getByRole('group', { name: 'Edit link' }).getByRole('switch', { name: 'Open in a new tab' });
    expect(await edit.getAttribute('aria-checked')).toBe('true');
    await edit.click();
    expect(await edit.getAttribute('aria-checked')).toBe('false');
    // Enter applies from the switch, as it does from the destination, rather than turning it back on.
    await edit.press('Enter');
    await expect.poll(() => field().inputValue()).toBe(`${TEXT}\n[Book now](https://example.com)`);
  });
});
