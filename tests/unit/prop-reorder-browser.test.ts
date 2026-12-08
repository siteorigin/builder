/**
 * Reordering in a code component's Properties tab (#4532), in a real browser: properties, a list's item fields and a
 * choice's options move by dragging their grips (with a line where they would land) and with Up and Down on them, and
 * a choice's options are edited as rows of a label and a value.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://prop-reorder.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const PROPERTIES = {
  heading: { type: 'string', label: 'Heading', default: '' },
  size: {
    type: 'enum',
    label: 'Size',
    options: [
      { value: 's', label: 'Small' },
      { value: 'm', label: 'Medium' },
      { value: 'l', label: 'Large' }
    ],
    default: 'm'
  },
  cards: {
    type: 'list',
    label: 'Cards',
    fields: {
      title: { type: 'string', label: 'Title', default: '' },
      body: { type: 'string', label: 'Body', default: '' }
    }
  }
};

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import ${renderer('styles/tokens.css')};`,
  `import ${renderer('styles/primitives.css')};`,
  `import { PropSchemaEditor, propertiesFromRows, rowsFromProperties } from ${renderer('panels/PropSchemaEditor')};`,
  'const Host = () => {',
  `  const [rows, setRows] = useState(() => rowsFromProperties(${JSON.stringify(PROPERTIES)}));`,
  '  window.__properties = propertiesFromRows(rows);',
  '  return h(PropSchemaEditor, { rows, onChange: (next) => { window.__changes += 1; setRows(next); } });',
  '};',
  'window.__changes = 0;',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

async function bundle(): Promise<{ script: string; style: string }> {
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
        name: 'prop-reorder',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Properties tab did not bundle');
  const css = files.find((o) => o.type === 'asset' && o.fileName.endsWith('.css'));
  return { script: chunk.code, style: css && css.type === 'asset' ? String(css.source) : '' };
}

describe.skipIf(!browserInstalled)('reordering in the Properties tab (#4532)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    browser = launched;
    page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.style });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script src="/app.js"></script>'
      });
    });
  }, 180_000);
  beforeEach(async () => {
    await page.goto(`${SITE}/`);
    await page.locator('.schema-editor').waitFor();
  });
  // A test that fails mid-drag must not leave the button down for the next.
  afterEach(() => page.mouse.up());
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  type Properties = {
    size: { options: Array<{ value: string; label: string }>; default: string };
    cards: { fields: Record<string, unknown> };
  };
  const properties = () => page.evaluate('window.__properties') as Promise<Properties>;
  const names = async () => Object.keys(await properties());
  const changes = () => page.evaluate('window.__changes') as Promise<number>;
  const grip = (name: string) => page.getByRole('button', { name: new RegExp(`^Reorder ${name}, `) });
  const focused = () => page.evaluate<string>(`document.activeElement?.getAttribute('aria-label') ?? ''`);
  const open = (title: string) => page.getByRole('button', { name: new RegExp(`^${title}, `) }).click();

  /** Carry a grip over `target`, near its top or bottom edge, and hold there. */
  async function carry(name: string, target: string, edge: 'top' | 'bottom') {
    const from = (await grip(name).boundingBox())!;
    const to = (await page.locator(target).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    const y = edge === 'top' ? to.y + 4 : to.y + to.height - 4;
    await page.mouse.move(to.x + 60, y, { steps: 6 });
    await page.mouse.move(to.x + 62, y);
  }

  it('moves a property by its grip, showing where it lands, as one change', async () => {
    await carry('Cards', '.schema-rows > .schema-row:first-child', 'top');
    await expect
      .poll(() => page.locator('.schema-rows > .schema-row.drop-before > .schema-row-head .schema-row-title').allTextContents())
      .toEqual(['Heading']);
    expect(await changes()).toBe(0);
    await page.mouse.up();
    await expect.poll(names).toEqual(['cards', 'heading', 'size']);
    expect(await changes()).toBe(1);
    expect(await page.locator('.drop-before, .drop-after, .is-dragging').count()).toBe(0);
    expect(await focused()).toBe('Reorder Cards, 1 of 3');
    expect(errors).toEqual([]);
  });

  it('moves a property down to the end, with the line under the last row', async () => {
    await carry('Heading', '.schema-rows > .schema-row:last-child', 'bottom');
    await expect
      .poll(() => page.locator('.schema-rows > .schema-row.drop-after > .schema-row-head .schema-row-title').allTextContents())
      .toEqual(['Cards']);
    await page.mouse.up();
    await expect.poll(names).toEqual(['size', 'cards', 'heading']);
    expect(await changes()).toBe(1);
  });

  it('shows no line and changes nothing where a drop would leave the row where it is', async () => {
    await carry('Heading', '.schema-rows > .schema-row:nth-child(2)', 'top');
    await expect.poll(() => page.locator('.is-dragging').count()).toBe(1);
    expect(await page.locator('.drop-before, .drop-after').count()).toBe(0);
    await page.mouse.up();
    expect(await changes()).toBe(0);
  });

  it('moves a property with Up and Down on its grip, which keeps focus', async () => {
    await grip('Heading').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('Reorder Heading, 2 of 3');
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('Reorder Heading, 3 of 3');
    await page.keyboard.press('ArrowDown');
    expect(await names()).toEqual(['size', 'cards', 'heading']);
    expect(await changes()).toBe(2);
    await page.keyboard.press('ArrowUp');
    await expect.poll(names).toEqual(['size', 'heading', 'cards']);
    expect(await page.getByRole('status').filter({ hasText: 'moved to' }).textContent()).toBe('Heading moved to 2 of 3.');
  });

  it('moves a list’s item fields among themselves only', async () => {
    await open('Cards');
    await carry('Body', '.schema-field:nth-of-type(1)', 'top');
    await expect.poll(() => page.locator('.schema-field.drop-before').count()).toBe(1);
    await page.mouse.up();
    await expect.poll(async () => Object.keys((await properties()).cards.fields)).toEqual(['body', 'title']);
    expect(await names()).toEqual(['heading', 'size', 'cards']);
    // Dropped on another property, an item field goes nowhere.
    await carry('Body', '.schema-rows > .schema-row:first-child', 'top');
    await expect.poll(() => page.locator('.is-dragging').count()).toBe(1);
    expect(await page.locator('.drop-before, .drop-after').count()).toBe(0);
    await page.mouse.up();
    expect(await changes()).toBe(1);
    await grip('Body').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => Object.keys((await properties()).cards.fields)).toEqual(['title', 'body']);
  });

  it('edits options as rows: a label keeps its value, and rows move, are added, removed and undone', async () => {
    await open('Size');
    const label = (n: number) => page.getByRole('textbox', { name: `size option ${n} label` });
    const value = (n: number) => page.getByRole('textbox', { name: `size option ${n} value` });
    await label(1).fill('Tiny');
    await label(1).press('Enter');
    await expect.poll(async () => (await properties()).size.options[0]).toEqual({ value: 's', label: 'Tiny' });

    await carry('Large', '.schema-option:first-child', 'top');
    await expect.poll(() => page.locator('.schema-option.drop-before').count()).toBe(1);
    await page.mouse.up();
    await expect.poll(async () => (await properties()).size.options.map((o) => o.value)).toEqual(['l', 's', 'm']);
    await grip('Large').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await properties()).size.options.map((o) => o.value)).toEqual(['s', 'l', 'm']);
    expect((await properties()).size.default).toBe('m');

    await page.getByRole('button', { name: 'Add option' }).click();
    await expect.poll(focused).toBe('size option 4 label');
    await label(4).fill('Extra large');
    await label(4).press('Enter');
    await expect.poll(async () => (await properties()).size.options[3]).toEqual({ value: 'extra-large', label: 'Extra large' });

    await page.getByRole('button', { name: 'Remove option Medium' }).click();
    await expect.poll(async () => (await properties()).size.default).toBe('s');
    await page.getByRole('button', { name: /^Undo: Removed the option “Medium”/ }).click();
    await expect.poll(async () => (await properties()).size.default).toBe('m');

    // A value used twice is held, said on the field, and the problems list goes there.
    await value(2).fill('s');
    await value(2).press('Enter');
    await page.getByText('“s” is used twice. Each option needs its own value.').waitFor();
    expect(await value(2).getAttribute('aria-invalid')).toBe('true');
    expect((await properties()).size.options.map((o) => o.value)).toEqual(['s', 'l', 'm', 'extra-large']);
    // The problems list names it, and where it goes is that field.
    await page.getByRole('button', { name: '1 problem to fix' }).click();
    await page.getByRole('menuitem', { name: /Size › Options/ }).waitFor();
    expect(await page.locator('[id$="-options"]').getAttribute('aria-label')).toBe('size option 2 value');
    expect(errors).toEqual([]);
  });
});
