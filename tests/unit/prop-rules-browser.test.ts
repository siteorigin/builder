/**
 * The condition builder in a code component's Properties tab (#4531), in a real browser: a property's rules show, hide
 * or require it by a variant axis or another property, a setting's conditional defaults give it a value per choice,
 * and a rule naming what the component lacks says so under it.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://prop-rules.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const AXES = {
  layout: { label: 'Layout', default: 'centered', options: { centered: { label: 'Centered' }, split: { label: 'Split' } } }
};
const PROPERTIES = {
  heading: { type: 'string', label: 'Heading', default: '' },
  side: {
    type: 'enum',
    label: 'Image side',
    options: [
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' }
    ],
    default: 'left'
  },
  caption: { type: 'string', label: 'Caption', default: '', rules: [{ effect: 'show', when: { prop: 'gone', equals: true } }] },
  count: { type: 'number', label: 'Count', default: 2, min: 1, max: 6 }
};

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import ${renderer('styles/tokens.css')};`,
  `import ${renderer('styles/primitives.css')};`,
  `import { PropSchemaEditor, propertiesFromRows, rowsFromProperties } from ${renderer('panels/PropSchemaEditor')};`,
  `import { schemaProblems } from ${renderer('lib/prop-schema')};`,
  'const Host = () => {',
  `  const [rows, setRows] = useState(() => rowsFromProperties(${JSON.stringify(PROPERTIES)}));`,
  '  window.__properties = propertiesFromRows(rows);',
  '  window.__problems = schemaProblems(rows);',
  `  return h(PropSchemaEditor, { rows, onChange: setRows, variantAxes: ${JSON.stringify(AXES)}, onTyping: (t) => { window.__typing = t; } });`,
  '};',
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
        name: 'prop-rules',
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

describe.skipIf(!browserInstalled)('the condition builder in the Properties tab (#4531)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    browser = launched;
    page = await browser.newPage({ viewport: { width: 700, height: 1100 } });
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
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  type Saved = Record<string, { rules?: unknown[]; conditionalDefaults?: unknown[] }>;
  const properties = () => page.evaluate('window.__properties') as Promise<Saved>;
  const typing = () => page.evaluate('window.__typing ?? false') as Promise<boolean>;
  /** What saving the schema waits on, as a host's Save reads it. */
  const problems = () => page.evaluate('window.__problems') as Promise<string[]>;
  const open = (title: string) => page.getByRole('button', { name: new RegExp(`^${title}, `) }).click();

  it('adds a rule that shows a field only for one variant option, and removes it', async () => {
    await open('Heading');
    const row = page.locator('.schema-row.open');
    await row.getByRole('button', { name: 'Add rule' }).click();
    await expect
      .poll(async () => (await properties()).heading.rules)
      .toEqual([{ effect: 'show', when: { axis: 'layout', equals: 'centered' } }]);
    await row.getByRole('combobox', { name: 'Value rule 1 of Heading tests for' }).selectOption({ label: 'Split' });
    await row.getByRole('combobox', { name: 'What rule 1 of Heading does' }).selectOption({ label: 'Hide when' });
    await expect
      .poll(async () => (await properties()).heading.rules)
      .toEqual([{ effect: 'hide', when: { axis: 'layout', equals: 'split' } }]);
    await row.getByRole('combobox', { name: 'What rule 1 of Heading does' }).selectOption({ label: 'Require when' });
    await expect
      .poll(async () => (await properties()).heading.rules)
      .toEqual([{ effect: 'required', when: { axis: 'layout', equals: 'split' } }]);
    // Another property can be tested instead: its options are offered.
    await row.getByRole('combobox', { name: 'What rule 1 of Heading tests' }).selectOption({ label: 'Image side' });
    await expect
      .poll(async () => (await properties()).heading.rules)
      .toEqual([{ effect: 'required', when: { prop: 'side', equals: 'left' } }]);
    await row.getByRole('button', { name: 'Remove rule 1 of Heading' }).click();
    await expect.poll(async () => (await properties()).heading).not.toHaveProperty('rules');
    expect(errors).toEqual([]);
  });

  it('gives a choice a default per variant option, never itself as a condition', async () => {
    await open('Image side');
    const row = page.locator('.schema-row.open');
    const source = row.getByRole('combobox', { name: 'What default 1 of Image side tests' });
    await row.getByRole('button', { name: 'Add default' }).click();
    // It starts on the property's own default, for the first option of the first thing it can test.
    await expect
      .poll(async () => (await properties()).side.conditionalDefaults)
      .toEqual([{ when: { axis: 'layout', equals: 'centered' }, value: 'left' }]);
    await row.getByRole('combobox', { name: 'Value default 1 of Image side tests for' }).selectOption({ label: 'Split' });
    await row.getByRole('combobox', { name: 'Value of default 1 of Image side' }).selectOption({ label: 'Right' });
    await expect
      .poll(async () => (await properties()).side.conditionalDefaults)
      .toEqual([{ when: { axis: 'layout', equals: 'split' }, value: 'right' }]);
    expect(await source.locator('option').allTextContents()).toEqual(['Layout (variant)']);
    expect(errors).toEqual([]);
  });

  it('says under a rule that it tests a property the component lacks', async () => {
    await open('Caption');
    const row = page.locator('.schema-row.open');
    await expect
      .poll(() => row.locator('.prop-rule-problems').textContent())
      .toContain('"gone", which is not one of the component’s properties');
    const source = row.getByRole('combobox', { name: 'What rule 1 of Caption tests' });
    expect(await source.inputValue()).toBe('prop:gone');
    expect(await source.locator('option:checked').textContent()).toBe('gone (missing)');
    // Saving waits on it, and the Problems list says where.
    await expect.poll(() => page.locator('.schema-problems').textContent()).toContain('1 problem to fix');
    await source.selectOption({ label: 'Image side' });
    await expect.poll(async () => (await properties()).caption.rules).toEqual([{ effect: 'show', when: { prop: 'side', equals: 'left' } }]);
    expect(await row.locator('.prop-rule-problems').count()).toBe(0);
    expect(await page.locator('.schema-problems').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('keeps a number default the property can’t take as typed, saying why, and takes one it can', async () => {
    await open('Count');
    const row = page.locator('.schema-row.open');
    const saved = async () => (await properties()).count.conditionalDefaults;
    await row.getByRole('button', { name: 'Add default' }).click();
    await expect.poll(saved).toEqual([{ when: { axis: 'layout', equals: 'centered' }, value: 2 }]);
    const value = row.getByRole('textbox', { name: 'Value of default 1 of Count' });
    await value.fill('9');
    expect(await typing()).toBe(true);
    await value.press('Tab');
    await expect.poll(() => row.locator('.prop-rule-number-error').textContent()).toBe('Its value is above the maximum, 6.');
    expect(await saved()).toEqual([{ when: { axis: 'layout', equals: 'centered' }, value: 2 }]);
    // Left in the field, it holds saving, as any setting's refused text does.
    await expect.poll(problems).toEqual(['count: Its value is above the maximum, 6.']);
    await value.fill('4');
    await value.press('Tab');
    await expect.poll(saved).toEqual([{ when: { axis: 'layout', equals: 'centered' }, value: 4 }]);
    expect(await row.locator('.prop-rule-number-error').count()).toBe(0);
    expect((await problems()).filter((p) => p.startsWith('count:'))).toEqual([]);
    expect(await typing()).toBe(false);
    // Refused text stays with its own default when one above it is removed.
    await row.getByRole('button', { name: 'Add default' }).click();
    await expect.poll(async () => (await saved())?.length).toBe(2);
    const second = row.getByRole('textbox', { name: 'Value of default 2 of Count' });
    await second.fill('0');
    await second.press('Tab');
    await expect.poll(() => row.locator('.prop-rule-number-error').textContent()).toBe('Its value is below the minimum, 1.');
    await row.getByRole('button', { name: 'Remove default 1 of Count' }).click();
    await expect.poll(async () => (await saved())?.length).toBe(1);
    expect(await row.getByRole('textbox', { name: 'Value of default 1 of Count' }).inputValue()).toBe('0');
    expect(await row.locator('.prop-rule-number-error').textContent()).toBe('Its value is below the minimum, 1.');
    expect(await problems()).toEqual(['count: Its value is below the minimum, 1.']);
    expect(errors).toEqual([]);
  });
});
