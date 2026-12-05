/**
 * Site settings' Integrations and Custom code sections in a real browser (#1485, #1946): what each action sends. A new
 * integration is added only by its Add button, never by leaving its field for Cancel or Escape; an added one's settings
 * save one at a time; a removal sends its null; the consent switch says what waits for it; code the check refuses stays
 * in its field unsent, and code it takes is sent as typed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-code.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { IntegrationFields, SiteCodeFields } from ${src('renderer/src/panels/SiteCode')};`,
  'window.patches = [];',
  'let root = null;',
  'window.so = {',
  '  mount: (which, site, developer) => {',
  '    root?.unmount();',
  "    root = createRoot(document.getElementById('root'));",
  // A refused change (the AI is changing the site) answers null, as the store's applyOps does.
  '    const onChange = (patch) => (window.patches.push(patch), window.refuse ? null : undefined);',
  "    window.update = (next) => flushSync(() => root.render(h(which === 'code' ? SiteCodeFields : IntegrationFields, { site: next, developer, onChange })));",
  '    window.update(site);',
  '  },',
  '};'
].join('\n');

/** Every call to main answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'site-code',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Site settings sections did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Integrations and Custom code in Site settings (#1485)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 400, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><button id="elsewhere">Elsewhere</button><script>${BRIDGE}</script><script src="/app.js"></script></body>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const site = (extra: Record<string, unknown> = {}) => ({ name: 'Riverside', language: 'en', pageOrder: [], ...extra });
  const mount = (which: 'integrations' | 'code', s: Record<string, unknown>, developer = true) => page.evaluate(([w, x, d]) => (globalThis as unknown as { so: { mount(w: unknown, s: unknown, d: unknown): void } }).so.mount(w, x, d), [which, s, developer] as unknown[]);
  const patches = () => page.evaluate<unknown[]>('window.patches');

  it('adds Fathom only from its Add button, and Cancel or Escape adds nothing', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Fathom Analytics' }).click();
    const id = page.getByRole('textbox', { name: 'Site ID' });
    await expect.poll(() => page.evaluate<string | undefined>('document.activeElement?.id')).toBe('integration-fathom-new-siteId');
    await id.fill('ABCDEFGH');
    // Leaving the field for Cancel saves nothing: the ID is only ever the form's until Add.
    await page.getByRole('button', { name: 'Cancel adding Fathom Analytics' }).click();
    expect(await patches()).toEqual([]);
    expect(await page.getByRole('textbox', { name: 'Site ID' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Add Fathom Analytics' }).click();
    await page.getByRole('textbox', { name: 'Site ID' }).fill('ABCDEFGH');
    await page.keyboard.press('Escape');
    expect(await page.getByRole('textbox', { name: 'Site ID' }).count()).toBe(0);
    expect(await patches()).toEqual([]);
    // An ID it cannot use is said beside the field and sent nowhere; one it can is sent trimmed, by Add or Enter.
    await page.getByRole('button', { name: 'Add Fathom Analytics' }).click();
    await page.getByRole('textbox', { name: 'Site ID' }).fill('not an id!');
    await page.getByRole('button', { name: 'Add Fathom Analytics' }).click();
    expect(await page.getByRole('alert').textContent()).toMatch(/short code of letters and digits/);
    expect(await patches()).toEqual([]);
    // Refused while the AI changes the site, the form keeps what was typed, to add once it is done.
    await page.evaluate('window.refuse = true');
    await page.getByRole('textbox', { name: 'Site ID' }).fill('  ABCDEFGH ');
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { fathom: { siteId: 'ABCDEFGH' } } }]);
    expect(await page.getByRole('textbox', { name: 'Site ID' }).inputValue()).toBe('  ABCDEFGH ');
    await page.evaluate('window.refuse = false');
    await page.keyboard.press('Enter');
    expect(await patches()).toHaveLength(2);
    expect(await page.getByRole('textbox', { name: 'Site ID' }).count()).toBe(0);
  });

  it('changes an added integration’s ID as it is left, and removes it with Remove', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }));
    expect(await page.getByText('Added. Counts visits to the published website').count()).toBe(1);
    const id = page.getByRole('textbox', { name: 'Site ID' });
    await id.fill('HGFEDCBA');
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([{ integrations: { fathom: { siteId: 'HGFEDCBA' } } }]);
    await page.getByRole('button', { name: 'Remove Fathom Analytics' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { fathom: null } });
  });

  it('says an added integration whose saved ID cannot be used counts nothing yet', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: '???' } } }));
    expect(await page.getByText('Added, but not counting visits until its site ID is corrected.').count()).toBe(1);
    expect(await page.getByText('A Fathom site ID is a short code of letters and digits').count()).toBe(1);
  });

  it('adds Plausible from its two settings, sends each later change alone, and says what a bad address needs', async () => {
    await mount('integrations', site({ baseUrl: 'https://riverside.example/' }));
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    const domain = page.getByRole('textbox', { name: 'Domain or script ID' });
    // The site's own domain is what it suggests.
    expect(await domain.getAttribute('placeholder')).toBe('riverside.example');
    await domain.fill('riverside.example');
    await page.getByRole('textbox', { name: 'Custom domain (optional)' }).fill('http://stats.riverside.example');
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    expect(await page.getByRole('alert').textContent()).toMatch(/^Enter the https:\/\/ address your own Plausible is served from/);
    expect(await patches()).toEqual([]);
    await page.getByRole('textbox', { name: 'Custom domain (optional)' }).fill('');
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { plausible: { site: 'riverside.example' } } }]);
    // Added, each setting saves on its own as it is left.
    await mount('integrations', site({ integrations: { plausible: { site: 'riverside.example' } } }));
    await page.getByRole('textbox', { name: 'Custom domain (optional)' }).fill('stats.riverside.example');
    await page.locator('#elsewhere').click();
    expect((await patches()).at(-1)).toEqual({ integrations: { plausible: { host: 'https://stats.riverside.example' } } });
  });

  it('turns the consent banner on and off, says what waits, and warns where an added service sets cookies without it', async () => {
    await mount('integrations', site({ integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }));
    expect(await page.getByText('It sets cookies: where visitors must agree first, turn on Ask visitors for consent.').count()).toBe(1);
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).click();
    expect(await patches()).toEqual([{ privacyConsent: true }]);
    await mount('integrations', site({ privacyConsent: true, headCode: '<script>1</script>', integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }));
    expect(await page.getByText('Waits until a visitor accepts: Google Analytics and your head code’s scripts and outside resources.').count()).toBe(1);
    expect(await page.getByText('It sets cookies').count()).toBe(0);
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).click();
    expect((await patches()).at(-1)).toEqual({ privacyConsent: false });
    await mount('integrations', site({ privacyConsent: true, headCode: '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">' }));
    expect(await page.getByText('Waits until a visitor accepts: your head code’s scripts and outside resources.').count()).toBe(1);
    await mount('integrations', site({ privacyConsent: true, headCode: '<link rel="stylesheet" href="/own.css">' }));
    expect(await page.getByText('Nothing here waits for consent yet, so visitors are not asked.').count()).toBe(1);
  });

  /** The services shown, by name, in the order they are listed. */
  const listed = () => page.locator('.site-integration:visible .site-integration-name > span:first-child').allTextContents();
  const headings = () => page.locator('.site-integration-group:visible h4').allTextContents();
  const searchBox = () => page.getByRole('searchbox', { name: 'Search integrations' });
  const ALL = ['Cloudflare Web Analytics', 'Plausible Analytics', 'Fathom Analytics', 'Umami', 'Google Analytics'];

  it('lists the added services first and groups the rest by what they are for, the most used first', async () => {
    await mount('integrations', site());
    expect(await listed()).toEqual(ALL);
    expect(await headings()).toEqual(['Visit counts without cookies', 'Advertising and Google']);
    // A group with no service yet is not offered as a filter.
    expect(await page.getByRole('radio').allTextContents()).toEqual(['All', 'No cookies', 'Advertising']);
    await mount('integrations', site({ integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' }, umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' } } }));
    expect(await listed()).toEqual(['Umami', 'Google Analytics', 'Cloudflare Web Analytics', 'Plausible Analytics', 'Fathom Analytics']);
    expect(await headings()).toEqual(['Added', 'Visit counts without cookies']);
  });

  it('searches names and other terms, filters by category, combines the two and says when nothing matches', async () => {
    await mount('integrations', site());
    const finds = async (query: string, names: string[]) => {
      await searchBox().fill(query);
      expect(await listed(), query).toEqual(names);
    };
    await finds('GA', ['Google Analytics']);
    await finds('google', ['Google Analytics']);
    await finds('self-hosted', ['Plausible Analytics', 'Umami']);
    await finds('open source', ['Plausible Analytics', 'Umami']);
    await finds('EU', ['Plausible Analytics', 'Fathom Analytics']);
    await finds('cookieless', ALL.slice(0, 4));
    await finds('', ALL);
    await page.getByRole('radio', { name: 'Advertising' }).click();
    expect(await listed()).toEqual(['Google Analytics']);
    expect(await headings()).toEqual(['Advertising and Google']);
    await finds('umami', []);
    expect(await page.getByText('No services match “umami” in this category.').count()).toBe(1);
    await page.getByRole('button', { name: 'Show all services' }).click();
    expect(await listed()).toEqual(ALL);
    expect(await searchBox().inputValue()).toBe('');
    expect(await page.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true');
    await finds('heatmap', []);
  });

  it('is reached by Tab, clears on Escape, and moves through the filters with the arrow keys', async () => {
    await mount('integrations', site());
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).focus();
    // Past the switch's own info button to the search.
    for (let i = 0; i < 3 && (await page.evaluate('document.activeElement?.id')) !== 'site-integration-search'; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement?.id')).toBe('site-integration-search');
    await page.evaluate("window.escapes = 0; addEventListener('keydown', (e) => e.key === 'Escape' && window.escapes++)");
    await page.keyboard.type('umami');
    await page.keyboard.press('Escape');
    expect(await searchBox().inputValue()).toBe('');
    expect(await listed()).toEqual(ALL);
    expect(await page.evaluate('window.escapes')).toBe(0);
    // With nothing typed, Escape goes on, as from any other field.
    await page.keyboard.press('Escape');
    expect(await page.evaluate('window.escapes')).toBe(1);
    await page.keyboard.press('Tab');
    expect(await page.getByRole('radiogroup', { name: 'Filter integrations by category' }).count()).toBe(1);
    await page.keyboard.press('ArrowRight');
    expect(await page.getByRole('radio', { name: 'No cookies' }).getAttribute('aria-checked')).toBe('true');
    expect(await listed()).toEqual(ALL.slice(0, 4));
  });

  it('keeps a service being added, and one with refused text, in view with what was typed', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }));
    await page.getByRole('textbox', { name: 'Site ID' }).fill('no!');
    // Left first: its reason appearing moves the rows under it.
    await page.locator('#elsewhere').click();
    await page.getByRole('button', { name: 'Add Google Analytics' }).click();
    await page.getByRole('textbox', { name: 'Measurement ID' }).fill('G-HALF');
    await searchBox().fill('umami');
    expect(await listed()).toEqual(['Fathom Analytics', 'Umami', 'Google Analytics']);
    expect(await page.getByRole('textbox', { name: 'Measurement ID' }).inputValue()).toBe('G-HALF');
    expect(await page.getByRole('textbox', { name: 'Site ID' }).inputValue()).toBe('no!');
    await page.getByRole('button', { name: 'Cancel adding Google Analytics' }).click();
    // Fathom's refused text still holds its row once the search changes; the cancelled service goes.
    await searchBox().fill('umam');
    expect(await listed()).toEqual(['Fathom Analytics', 'Umami']);
  });

  it('keeps hidden rows out of sight under the app’s styles, filters added services too, and narrows by both at once', async () => {
    await mount('integrations', site({ integrations: { umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }));
    await page.addStyleTag({ content: readFileSync(resolve('src/renderer/src/panels/SiteStyles.css'), 'utf8') });
    await page.getByRole('radio', { name: 'No cookies' }).click();
    expect(await listed()).toEqual(['Umami', 'Cloudflare Web Analytics', 'Plausible Analytics', 'Fathom Analytics']);
    await searchBox().fill('cloud analytics');
    expect(await listed()).toEqual(['Cloudflare Web Analytics']);
    expect(await headings()).toEqual(['Visit counts without cookies']);
    await searchBox().press('Escape');
    expect(await page.getByRole('radio', { name: 'No cookies' }).getAttribute('aria-checked')).toBe('true');
    expect(await listed()).toHaveLength(4);
    await searchBox().fill('analytics');
    await page.getByRole('radio', { name: 'Advertising' }).click();
    expect(await listed()).toEqual(['Google Analytics']);
  });

  it('never hides a row as focus leaves it, until the search or filter changes, and keeps focus on Cancel', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }));
    const id = page.getByRole('textbox', { name: 'Site ID' });
    await id.fill('no!');
    await page.locator('#elsewhere').click();
    await searchBox().fill('umami');
    await id.fill('ABCDEFGH');
    // One click: the row above does not go as the press leaves its field.
    await page.getByRole('button', { name: 'Add Umami' }).click();
    expect(await listed()).toEqual(['Fathom Analytics', 'Umami']);
    await page.getByRole('button', { name: 'Cancel adding Umami' }).click();
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Add Umami');
    await page.getByRole('button', { name: 'Add Umami' }).click();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Add Umami');
    await searchBox().fill('umam');
    expect(await listed()).toEqual(['Umami']);
  });

  it('keeps a row held by unsaved text in view when its save lands', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: 'ABCDEFGH' } } }));
    await page.getByRole('textbox', { name: 'Site ID' }).fill('HGFEDCBA');
    await page.locator('#elsewhere').click();
    await searchBox().fill('umami');
    expect(await listed()).toEqual(['Fathom Analytics', 'Umami']);
    await page.evaluate((next) => (globalThis as unknown as { update(s: unknown): void }).update(next), site({ integrations: { fathom: { siteId: 'HGFEDCBA' } } }));
    // Gone now, it would move the rows under a click already on its way.
    await page.waitForTimeout(100);
    expect(await listed()).toEqual(['Fathom Analytics', 'Umami']);
  });

  it('takes focus with a service as adding or removing it moves its row', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Umami' }).click();
    await page.getByRole('textbox', { name: 'Website ID' }).fill('94db1cb1-74f4-4a40-ad6c-962362670409');
    // A filter that leaves Umami out, chosen with its form open: added, it stays in view.
    await page.getByRole('radio', { name: 'Advertising' }).click();
    await page.getByRole('textbox', { name: 'Website ID' }).press('Enter');
    const update = (s: unknown) => page.evaluate((next) => (globalThis as unknown as { update(s: unknown): void }).update(next), s);
    await update(site({ integrations: { umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' } } }));
    expect((await listed())[0]).toBe('Umami');
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('integration-umami-websiteId');
    await page.getByRole('button', { name: 'Remove Umami' }).focus();
    await page.keyboard.press('Enter');
    await update(site());
    expect(await listed()).toEqual(['Umami', 'Google Analytics']);
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Add Umami');
  });

  it('sends head code and CSS as typed once they pass their checks, and keeps refused code unsent in its field', async () => {
    await mount('code', site());
    const head = page.locator('#site-head-code');
    await head.fill('<div>');
    await page.locator('#elsewhere').click();
    expect(await page.getByRole('alert').textContent()).toMatch(/^Line 1, column 1: <div> cannot go in the head/);
    expect(await head.inputValue()).toBe('<div>');
    expect(await patches()).toEqual([]);
    await head.fill('<meta name="a" content="b">');
    await page.locator('#elsewhere').click();
    await page.locator('#site-global-css').fill('a { color: red }\n');
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([{ headCode: '<meta name="a" content="b">' }, { globalCss: 'a { color: red }\n' }]);
  });

  it('shows saved code to read without Developer mode, and changes nothing', async () => {
    await mount('code', site({ globalCss: 'a { color: red }' }), false);
    const css = page.locator('#site-global-css');
    expect(await css.inputValue()).toBe('a { color: red }');
    expect(await css.getAttribute('readonly')).not.toBeNull();
    expect(await page.locator('#site-head-code').inputValue()).toBe('');
  });
});
