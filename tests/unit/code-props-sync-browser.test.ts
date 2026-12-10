/**
 * New code component with pasted code that takes other props than the starter's (#1527), in a real browser: the dialog
 * says the properties don't match the code, one action declares what the code takes (and drops the starter properties
 * it never reads), the result shows in the Properties tab, and creating the component saves those properties.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://code-props-sync.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { NewCodeComponentModal } from ${renderer('panels/SourceModal')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'newCode' }, settings: { ai: {}, developerMode: !!window.__dev }, providers: [] }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(NewCodeComponentModal)));",
  // Developer mode turned on or off while the dialog is open.
  'window.__setDev = (on) => flushSync(() => useStore.setState((s) => ({ settings: { ...s.settings, developerMode: on } })));'
].join('\n');

/**
 * The preload bridge: the code checks clean and takes the pricing component's props once it is the pricing code (the
 * starter's before), and each edit applied is recorded; every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applied = [];
  const answers = {
    validateSource: async (source) => ({ ok: true, errors: [], diagnostics: [], props: window.__takenFor ? window.__takenFor(source) : source.includes('monthly') ? window.__taken : window.__starter }),
    apply: async (batch) => (window.__applied.push(batch), { ok: true, revision: 2 })
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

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
        name: 'code-props-sync',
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
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the new component dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('declaring a new code component’s properties from its code (#1527)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const taken = {
    props: [
      { name: 'heading', default: { value: 'Simple pricing' } },
      { name: 'monthly', default: { value: 29 } },
      { name: 'discount', default: { value: 20 } }
    ],
    handed: false,
    axes: []
  };
  const starter = {
    props: [
      { name: 'heading', default: { value: 'Hello' } },
      { name: 'text', default: { value: 'A custom component.' } }
    ],
    handed: false,
    axes: []
  };
  const PRICING = `<script>\n\tlet { heading = 'Simple pricing', monthly = 29, discount = 20, class: className = '', so_o } = $props();\n</script>\n\n<section class={className}><h2 class={so_o?.heading} data-so-part="heading">{heading}</h2><p>{monthly} less {discount}%</p></section>\n`;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  it('declares the props the code takes, drops the unread starter property, and creates the component with them', async () => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__taken = ${JSON.stringify(taken)}; window.__starter = ${JSON.stringify(starter)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.cm-content').waitFor();
    // Without Developer mode there is no Reference tab (#4121).
    expect(await page.getByRole('tab', { name: 'Reference' }).count()).toBe(0);
    const note = page.locator('.code-props-sync');
    // The starter's code takes the starter's properties: nothing to say.
    await page.waitForFunction(`!document.querySelector('.cm-editor')?.textContent?.includes('Checking')`);
    await page.waitForTimeout(900);
    expect(await note.count()).toBe(0);
    // The pasted component's code replaces the starter's.
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(PRICING);
    await note.waitFor();
    expect(await note.textContent()).toContain('The code takes monthly and discount, which are not properties.');
    expect(await note.textContent()).toContain('It writes “Simple pricing” as the default for “Heading”, which has “Hello”.');
    expect(await note.textContent()).toContain('Declaring removes “Text”, which it never reads.');
    await note.getByRole('button', { name: 'Declare from code' }).click();
    // The result is shown to review, and once it matches the code the note goes.
    await page.getByRole('tab', { name: /Properties \(3\)/, selected: true }).waitFor();
    await note.waitFor({ state: 'detached' });
    await page.getByLabel('Name', { exact: true }).fill('Pricing');
    await page.locator('button.code-save').click();
    await page.waitForFunction('window.__applied.length > 0');
    const [batch] = (await page.evaluate('window.__applied')) as Array<{
      operations: Array<{ source: string; properties: Record<string, { type: string; default: unknown }> }>;
    }>;
    expect(batch.operations[0].source).toBe(PRICING);
    const properties = batch.operations[0].properties;
    expect(Object.keys(properties)).toEqual(['heading', 'monthly', 'discount']);
    expect(properties.heading.default).toBe('Simple pricing');
    expect(properties.monthly).toMatchObject({ type: 'number', label: 'Monthly', default: 29 });
  });
  it('writes a property the code never reads into its $props(), with its default, instead of removing it (#5239)', async () => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // The check's answer for a one-line destructuring of plain props: what it takes, and where more can be written.
    const takenFor = `(source) => {
      const open = source.indexOf('let {') + 4;
      const close = source.indexOf('} = $props()');
      if (open < 4 || close < 0) return { props: [], handed: false, axes: [] };
      const entries = source.slice(open + 1, close).split(',').map((e) => e.trim()).filter(Boolean);
      const props = entries
        .map((e) => e.split('=').map((x) => x.trim()))
        .filter(([key]) => !key.includes(':') && key !== 'so_o')
        .map(([name, value]) => (value === undefined ? { name } : { name, default: { value: JSON.parse(value.replace(/'/g, '"')) } }));
      return { props, handed: false, axes: [], pattern: { at: [open, close + 1], last: source.lastIndexOf(entries[entries.length - 1], close) + entries[entries.length - 1].length, names: [] } };
    }`;
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__takenFor = ${takenFor};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.cm-content').waitFor();
    // Code that never reads the starter's “Text” property, and takes a prop none declares: declaring would drop Text.
    const code = `<script>\n\tlet { heading = 'Hello', subtitle, class: className = '', so_o } = $props();\n</script>\n\n<h2 class={className}>{heading}{subtitle}</h2>\n`;
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(code);
    const note = page.locator('.code-props-sync');
    await note.waitFor();
    expect(await note.textContent()).toContain('Declaring removes “Text”, which it never reads.');
    // Pressed from the Properties tab, where properties are added first, it shows the code it wrote.
    await page.getByRole('tab', { name: /^Properties/ }).click();
    await page.getByRole('tab', { name: /^Properties/, selected: true }).waitFor();
    await note.getByRole('button', { name: 'Add “Text” to code' }).click();
    await page.getByRole('tab', { name: 'Source', selected: true }).waitFor();
    const written = code.replace('so_o }', "so_o, text = 'A custom component.' }");
    await page.waitForFunction(`document.querySelector('.cm-content')?.textContent?.includes("text = 'A custom component.'")`);
    // Text is now read, so declaring keeps it and only adds Subtitle.
    await page.waitForFunction(`!document.querySelector('.code-props-sync')?.textContent?.includes('Declaring removes')`);
    await note.getByRole('button', { name: 'Declare from code' }).click();
    await note.waitFor({ state: 'detached' });
    await page.getByLabel('Name', { exact: true }).fill('Card');
    await page.locator('button.code-save').click();
    await page.waitForFunction('window.__applied.length > 0');
    const [batch] = (await page.evaluate('window.__applied')) as Array<{
      operations: Array<{ source: string; properties: Record<string, { default: unknown }> }>;
    }>;
    expect(batch.operations[0].source).toBe(written);
    expect(Object.keys(batch.operations[0].properties)).toEqual(['heading', 'text', 'subtitle']);
  });

  it('explains the conventions in a Reference tab in Developer mode, and keeps the code as it was', async () => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__dev = true; window.__taken = ${JSON.stringify(taken)}; window.__starter = ${JSON.stringify(starter)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.cm-content').waitFor();
    const starterCode = await page.locator('.cm-content').textContent();
    // The starter shows a slot as well as a styleable part (#4121).
    expect(starterCode).toContain('{@render slot_content?.()}');
    expect(starterCode).toContain('data-so-part="heading"');
    // An edit not created yet survives a visit to the Reference.
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End');
    await page.keyboard.type('draft-4121');
    await page.getByRole('tab', { name: 'Reference' }).click();
    const ref = page.getByRole('tabpanel', { name: 'Reference' });
    for (const name of ['Properties and their defaults', 'Slots', 'Styleable parts', 'The root class', 'Site style variables'])
      await ref.getByRole('heading', { name }).waitFor();
    const examples = await ref.locator('.code-ref-example').allTextContents();
    expect(examples.join('\n')).toContain('{@render slot_content?.()}');
    expect(examples.join('\n')).toContain('class={so_o?.heading} data-so-part="heading"');
    expect(examples.join('\n')).toContain("class={['custom', className]}");
    // No project here, so no variables to list.
    await ref.getByText('Open a project to see its variables.').waitFor();
    // Developer mode turned off with the Reference open: the tab goes, and the code shows with the edit in it.
    await page.evaluate('window.__setDev(false)');
    await page.waitForFunction(`!document.getElementById('new-code-tab-reference')`);
    expect(await page.getByRole('tab', { name: /^Svelte source/ }).getAttribute('aria-selected')).toBe('true');
    await page.locator('.cm-content').waitFor();
    expect(await page.locator('.cm-content').textContent()).toContain('draft-4121');
  });
});
