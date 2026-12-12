/**
 * Site settings' Integrations and Custom code sections in a real browser (#1485, #1946): what each action sends. A new
 * integration is added only by its Add button, never by leaving its field for Cancel or Escape; an added one's settings
 * save one at a time; a removal sends its null; the consent switch says what waits for it; code the check refuses stays
 * in its field unsent, and code it takes is sent as typed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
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
    apply: (_, __, args) => (path === 'on' ? () => {} : ((window.calls = window.calls || []).push([path, ...args]), Promise.resolve(undefined)))
  });
  window.builder = any('');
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
        name: 'site-code',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><button id="elsewhere">Elsewhere</button><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const site = (extra: Record<string, unknown> = {}) => ({ name: 'Riverside', language: 'en', pageOrder: [], ...extra });
  const mount = (which: 'integrations' | 'code', s: Record<string, unknown>, developer = true) =>
    page.evaluate(([w, x, d]) => (globalThis as unknown as { so: { mount(w: unknown, s: unknown, d: unknown): void } }).so.mount(w, x, d), [
      which,
      s,
      developer
    ] as unknown[]);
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
    expect(await page.locator('#integration-fathom-summary').textContent()).toBe(
      'Set up. Its code is on every page of the published website, never in the editor’s preview.'
    );
    const id = page.getByRole('textbox', { name: 'Site ID' });
    await id.fill('HGFEDCBA');
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([{ integrations: { fathom: { siteId: 'HGFEDCBA' } } }]);
    await page.getByRole('button', { name: 'Remove Fathom Analytics' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { fathom: null } });
  });

  it('says an added integration whose saved ID cannot be used counts nothing yet', async () => {
    await mount('integrations', site({ integrations: { fathom: { siteId: '???' } } }));
    expect(await page.getByText('Added, but left out of the website until its site ID is corrected.').count()).toBe(1);
    expect(await page.getByText('A Fathom site ID is a short code of letters and digits').count()).toBe(1);
    // The setting named is the one that cannot be used.
    await mount(
      'integrations',
      site({ integrations: { plausible: { site: 'riverside.example', host: 'http://stats.riverside.example' } } })
    );
    expect(await page.locator('#integration-plausible-summary').textContent()).toBe(
      'Added, but left out of the website until its custom domain is corrected.'
    );
  });

  it('says an added service is set up, not counting, links to the service, and says what it needs set there (#3616)', async () => {
    await mount('integrations', site({ privacyConsent: true, integrations: { googleAnalytics: { measurementId: 'G-ABC123' } } }));
    expect(await page.locator('#integration-googleAnalytics-summary').textContent()).toBe(
      'Set up. Its code is on every page of the published website, run once a visitor accepts, never in the editor’s preview.'
    );
    expect(await page.getByText(/counts? visits/i).count()).toBe(0);
    expect(await page.getByText(/Page changes based on browser history events/).count()).toBe(1);
    await page.getByRole('button', { name: 'Open Google Analytics' }).click();
    await page.getByRole('button', { name: 'Where to find the measurement ID for Google Analytics' }).click();
    expect(await page.evaluate('window.calls.filter((c) => c[0] === "app.openExternal")')).toEqual([
      ['app.openExternal', 'https://analytics.google.com/'],
      ['app.openExternal', 'https://support.google.com/analytics/answer/9539598']
    ]);
    // A service not added links to its own site too, for an author yet to sign up, by its name; where its setting is
    // found shows once it is being added, beside the setting.
    await page.getByRole('button', { name: 'Open Fathom Analytics' }).click();
    expect(await page.getByRole('button', { name: 'Where to find the site ID for Fathom Analytics' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Add Fathom Analytics' }).click();
    await page.getByRole('button', { name: 'Where to find the site ID for Fathom Analytics' }).click();
    expect(await page.evaluate('window.calls.filter((c) => c[0] === "app.openExternal").slice(-2)')).toEqual([
      ['app.openExternal', 'https://app.usefathom.com/'],
      ['app.openExternal', 'https://usefathom.com/docs/script/embed']
    ]);
    expect(await page.getByText('Add the site’s domain in Plausible too').count()).toBe(0);
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    expect(await page.getByText('Add the site’s domain in Plausible too').count()).toBe(1);
    // The field the form focuses is described by it, so a screen reader reaches it too.
    expect(await page.getByRole('textbox', { name: 'Domain or script ID' }).getAttribute('aria-describedby')).toMatch(
      /^integration-plausible-setup /
    );
  });

  it('adds Microsoft Clarity from an address pasted for its project, refuses a bad ID, changes it, and removes it (#3610)', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Microsoft Clarity' }).click();
    const id = page.getByRole('textbox', { name: 'Project ID' });
    await id.fill('abc-123');
    await page.keyboard.press('Enter');
    expect(await page.getByRole('alert').textContent()).toMatch(/^A Clarity project ID is a short code of letters and digits/);
    expect(await patches()).toEqual([]);
    await id.fill('https://clarity.microsoft.com/projects/view/abcde12345/dashboard');
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { clarity: { projectId: 'abcde12345' } } }]);
    await mount('integrations', site({ integrations: { clarity: { projectId: 'abcde12345' } } }));
    await page.getByRole('textbox', { name: 'Project ID' }).fill('not an id');
    await page.locator('#elsewhere').click();
    expect(await page.getByText('A Clarity project ID is a short code of letters and digits').count()).toBe(1);
    expect(await patches()).toHaveLength(1);
    await page.getByRole('textbox', { name: 'Project ID' }).fill('https://www.clarity.ms/tag/zyxwv98765');
    await page.locator('#elsewhere').click();
    expect(await patches()).toHaveLength(2);
    expect((await patches()).at(-1)).toEqual({ integrations: { clarity: { projectId: 'zyxwv98765' } } });
    await page.getByRole('button', { name: 'Remove Microsoft Clarity' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { clarity: null } });
    // It says it sets cookies until visitors are asked, and then that it waits for them.
    await mount('integrations', site({ integrations: { clarity: { projectId: 'abcde12345' } } }));
    expect(await page.getByText('It sets cookies: where visitors must agree first, turn on Ask visitors for consent.').count()).toBe(1);
    await mount('integrations', site({ privacyConsent: true, integrations: { clarity: { projectId: 'abcde12345' } } }));
    expect(await page.getByText('Waits until a visitor accepts: Microsoft Clarity.').count()).toBe(1);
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

  it('adds Matomo from its site ID, address and cookie choice, saves a later choice alone, and warns of its cookies only when it sets them (#3622)', async () => {
    const cookies = () => page.getByRole('radiogroup', { name: 'Cookie use' });
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Matomo' }).click();
    // Without cookies until the author chooses them.
    expect(await cookies().getByRole('radio', { checked: true }).textContent()).toBe('Without cookies');
    await page.getByRole('textbox', { name: 'Site ID' }).fill(' 7 ');
    await page.getByRole('textbox', { name: 'Matomo address' }).fill('http://stats.riverside.example/matomo/');
    await page.getByRole('button', { name: 'Add Matomo' }).click();
    expect(await page.getByRole('alert').textContent()).toMatch(/^Enter the https:\/\/ address of your Matomo/);
    expect(await patches()).toEqual([]);
    await page.getByRole('textbox', { name: 'Matomo address' }).fill('stats.riverside.example/matomo/');
    await page.getByRole('button', { name: 'Add Matomo' }).click();
    expect(await patches()).toEqual([
      { integrations: { matomo: { siteId: '7', host: 'https://stats.riverside.example/matomo', cookies: 'off' } } }
    ]);
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Matomo' }).click();
    await page.getByRole('textbox', { name: 'Site ID' }).fill('7');
    await page.getByRole('textbox', { name: 'Matomo address' }).fill('https://riverside.matomo.cloud');
    await cookies().getByRole('radio', { name: 'With cookies' }).click();
    await page.getByRole('button', { name: 'Add Matomo' }).click();
    expect((await patches()).at(-1)).toEqual({
      integrations: { matomo: { siteId: '7', host: 'https://riverside.matomo.cloud', cookies: 'on' } }
    });
    // Added: the choice saves alone as it is made, and the cookie warning follows it.
    await mount('integrations', site({ integrations: { matomo: { siteId: '7', host: 'https://riverside.matomo.cloud' } } }));
    expect(await page.getByText('It sets cookies').count()).toBe(0);
    await cookies().getByRole('radio', { name: 'With cookies' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { matomo: { cookies: 'on' } } });
    await mount('integrations', site({ integrations: { matomo: { siteId: '7', host: 'https://riverside.matomo.cloud', cookies: 'on' } } }));
    expect(await page.getByText('It sets cookies: where visitors must agree first, turn on Ask visitors for consent.').count()).toBe(1);
    await mount(
      'integrations',
      site({ privacyConsent: true, integrations: { matomo: { siteId: '7', host: 'https://riverside.matomo.cloud', cookies: 'on' } } })
    );
    expect(await page.getByText('It sets cookies').count()).toBe(0);
    // A hand edit's value is none of the choices: said, and replaced by choosing one.
    await mount(
      'integrations',
      site({ integrations: { matomo: { siteId: '7', host: 'https://riverside.matomo.cloud', cookies: 'yes' } } })
    );
    expect(await page.getByText('Added, but left out of the website until its cookie use is corrected.').count()).toBe(1);
    expect(await cookies().getByRole('radio', { checked: true }).count()).toBe(0);
    const described = await cookies().getAttribute('aria-describedby');
    expect(await page.locator(`[id="${described!.split(' ')[0]}"]`).textContent()).toBe('Choose Without cookies or With cookies.');
    await cookies().getByRole('radio', { name: 'Without cookies' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { matomo: { cookies: 'off' } } });
  });

  const SCRIPT_ID = 'pa-AbC123xyz';
  /** Pastes as an author does: through the clipboard, over whatever the field holds. */
  const paste = async (field: Locator, text: string) => {
    await page.evaluate(
      `{ const from = document.body.appendChild(document.createElement('textarea')); from.value = ${JSON.stringify(text)}; from.select(); }`
    );
    await page.keyboard.press('ControlOrMeta+c');
    await page.evaluate('document.querySelector("body > textarea").remove()');
    await field.focus();
    await field.selectText();
    await page.keyboard.press('ControlOrMeta+v');
  };
  const siteField = () => page.getByRole('textbox', { name: 'Domain or script ID' });
  const hostField = () => page.getByRole('textbox', { name: 'Custom domain (optional)' });
  // Longer than either setting keeps, with the script ID past both limits: cut anywhere, it would read wrong.
  const long = `https://stats.riverside.example/js/${SCRIPT_ID}.js?${'a'.repeat(300)}`;
  const longHost = `https://${`${'s'.repeat(60)}.`.repeat(3)}example`;

  it('fills the script ID and custom domain from a script address pasted into the Add form, however long', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    await paste(siteField(), `https://stats.riverside.example/js/${SCRIPT_ID}.js`);
    expect(await siteField().inputValue()).toBe(SCRIPT_ID);
    expect(await hostField().inputValue()).toBe('https://stats.riverside.example');
    // plausible.io's own script needs no custom domain.
    await paste(siteField(), `https://plausible.io/js/${SCRIPT_ID}.js`);
    expect(await siteField().inputValue()).toBe(SCRIPT_ID);
    expect(await hostField().inputValue()).toBe('');
    await paste(siteField(), long);
    expect(await siteField().inputValue()).toBe(SCRIPT_ID);
    expect(await hostField().inputValue()).toBe('https://stats.riverside.example');
    // So long a domain that the field's limit would fall inside the ID.
    await paste(siteField(), `${longHost}/js/${SCRIPT_ID}${'z'.repeat(40)}.js`);
    expect(await siteField().inputValue()).toBe(`${SCRIPT_ID}${'z'.repeat(40)}`);
    expect(await hostField().inputValue()).toBe(longHost);
    await paste(siteField(), long);
    expect(await patches()).toEqual([]);
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } }]);
  });

  it('shows the custom domain of a typed script address before saving it', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    await siteField().fill(long);
    await siteField().press('Enter');
    expect(await patches()).toEqual([]);
    expect(await siteField().inputValue()).toBe(SCRIPT_ID);
    expect(await hostField().inputValue()).toBe('https://stats.riverside.example');
    await siteField().press('Enter');
    expect(await patches()).toEqual([{ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } }]);
    // A typed plausible.io address clearing a custom domain is shown first too.
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Plausible Analytics' }).click();
    await hostField().fill('https://stats.riverside.example');
    await siteField().fill(`https://plausible.io/js/${SCRIPT_ID}.js`);
    await siteField().press('Enter');
    expect(await hostField().inputValue()).toBe('');
    expect(await patches()).toHaveLength(1);
  });

  it('saves both settings from a script address pasted into an added Plausible', async () => {
    await mount('integrations', site({ integrations: { plausible: { site: 'riverside.example' } } }));
    await paste(siteField(), long);
    expect(await siteField().inputValue()).toBe(long);
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([{ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } }]);
    // The same ID from plausible.io clears the custom domain alone.
    await mount('integrations', site({ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } }));
    await paste(siteField(), `https://plausible.io/js/${SCRIPT_ID}.js`);
    await page.locator('#elsewhere').click();
    expect((await patches()).at(-1)).toEqual({ integrations: { plausible: { site: SCRIPT_ID, host: '' } } });
    // A new ID from the same domain still sends both.
    await mount('integrations', site({ integrations: { plausible: { site: 'pa-OlD456abc', host: 'https://stats.riverside.example' } } }));
    await paste(siteField(), long);
    await page.locator('#elsewhere').click();
    expect((await patches()).at(-1)).toEqual({ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } });
    // The same ID on another domain of the author's own moves it.
    await mount('integrations', site({ integrations: { plausible: { site: SCRIPT_ID, host: 'https://old.riverside.example' } } }));
    await paste(siteField(), long);
    await page.locator('#elsewhere').click();
    expect(await patches()).toHaveLength(4);
    expect((await patches()).at(-1)).toEqual({ integrations: { plausible: { site: SCRIPT_ID, host: 'https://stats.riverside.example' } } });
    // A script served without https is refused whole, saying why.
    await mount('integrations', site({ integrations: { plausible: { site: 'riverside.example' } } }));
    await paste(siteField(), `http://stats.riverside.example/js/${SCRIPT_ID}.js`);
    await page.locator('#elsewhere').click();
    expect(await page.getByRole('alert').textContent()).toMatch(/^Enter the https:\/\/ address your own Plausible is served from/);
    expect(await patches()).toHaveLength(4);
  });

  it('splits a Google Ads send_to pasted or typed for the conversion ID into the ID and its label (#3623)', async () => {
    const SEND_TO = 'AW-123456789/AbC-D_efG123';
    const idField = () => page.getByRole('textbox', { name: 'Conversion ID' });
    const labelField = () => page.getByRole('textbox', { name: 'Conversion label (optional)' });
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Google Ads' }).click();
    await paste(idField(), `'${SEND_TO}'`);
    expect([await idField().inputValue(), await labelField().inputValue()]).toEqual(['AW-123456789', 'AbC-D_efG123']);
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } } }]);
    // Typed, it is shown split before anything is saved.
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Google Ads' }).click();
    await idField().fill(SEND_TO);
    await idField().press('Enter');
    expect(await patches()).toHaveLength(1);
    expect([await idField().inputValue(), await labelField().inputValue()]).toEqual(['AW-123456789', 'AbC-D_efG123']);
    await idField().press('Enter');
    expect(await patches()).toHaveLength(2);
    expect((await patches()).at(-1)).toEqual({ integrations: { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } } });
    // Pasted into an added one, both are saved together in one change, the old label replaced.
    await mount('integrations', site({ integrations: { googleAds: { conversionId: 'AW-987654321', label: 'Old_Label1' } } }));
    await paste(idField(), "'AW-555/Quote_Lead'");
    await page.locator('#elsewhere').click();
    expect(await patches()).toHaveLength(3);
    expect((await patches()).at(-1)).toEqual({ integrations: { googleAds: { conversionId: 'AW-555', label: 'Quote_Lead' } } });
    // A label in it that cannot be used is refused whole, saying why, and nothing is sent.
    await mount('integrations', site({ integrations: { googleAds: { conversionId: 'AW-987654321', label: 'Old_Label1' } } }));
    await paste(idField(), `AW-555/${'a'.repeat(65)}`);
    await page.locator('#elsewhere').click();
    expect(await page.getByText('Conversion label is at most 64 characters.').count()).toBe(1);
    expect(await patches()).toHaveLength(3);
    // Its status says it sets cookies for advertising, and whether forms are recorded.
    expect(await page.locator('#integration-googleAds-summary').textContent()).toContain(
      'Sets cookies for advertising, and records each form the website sends as the conversion.'
    );
    await mount('integrations', site({ integrations: { googleAds: { conversionId: 'AW-987654321' } } }));
    expect(await page.locator('#integration-googleAds-summary').textContent()).toContain(
      'Sets cookies for advertising. Records no conversion until it has a conversion label.'
    );
  });

  it('takes a proxied Plausible’s script and collector address, each saved alone, and says what a bad one needs (#3618)', async () => {
    await mount('integrations', site({ integrations: { plausible: { site: 'riverside.example' } } }));
    await page.getByRole('textbox', { name: 'Script address (optional)' }).fill(' /stats/js/script.js ');
    await page.locator('#elsewhere').click();
    expect((await patches()).at(-1)).toEqual({ integrations: { plausible: { script: '/stats/js/script.js' } } });
    await page.getByRole('textbox', { name: 'Collector address (optional)' }).fill('/stats/api/event?x=1');
    await page.locator('#elsewhere').click();
    expect(await page.getByRole('alert').textContent()).toMatch(
      /^Enter the collector’s https:\/\/ address, or its path on the site’s own domain/
    );
    await page.getByRole('textbox', { name: 'Collector address (optional)' }).fill('Stats.Riverside.example/p/api/event');
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([
      { integrations: { plausible: { script: '/stats/js/script.js' } } },
      { integrations: { plausible: { collector: 'https://stats.riverside.example/p/api/event' } } }
    ]);
  });

  it('adds Simple Analytics with nothing typed, and keeps it added when its hostname is cleared (#3609)', async () => {
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add Simple Analytics' }).click();
    await page.keyboard.press('Enter');
    expect(await patches()).toEqual([{ integrations: { simpleAnalytics: {} } }]);
    await mount('integrations', site({ integrations: { simpleAnalytics: { hostname: 'example.com' } } }));
    expect(await page.locator('#integration-simpleAnalytics-summary').textContent()).toBe(
      'Set up. Its code is on every page of the published website, never in the editor’s preview.'
    );
    await page.getByRole('textbox', { name: 'Hostname (optional)' }).fill('');
    await page.locator('#elsewhere').click();
    expect((await patches()).at(-1)).toEqual({ integrations: { simpleAnalytics: { hostname: '' } } });
  });

  it('adds PostHog with its choices made in the form, says what it stores and records, and sends each later choice alone (#3611)', async () => {
    const KEY = 'phc_AbCdEf0123456789xYz';
    await mount('integrations', site());
    await page.getByRole('button', { name: 'Add PostHog' }).click();
    // The choices start on their defaults: US, nothing kept in the browser, no recordings, no autocapture.
    for (const [group, chosen] of [
      ['Region', 'US'],
      ['Storage', 'Memory only'],
      ['Session recordings', 'Off'],
      ['Autocapture', 'Off']
    ])
      expect(await page.getByRole('radiogroup', { name: group }).getByRole('radio', { checked: true }).textContent(), group).toBe(chosen);
    await page.getByRole('textbox', { name: 'Project API key' }).fill('phx_personal0123456');
    await page.getByRole('button', { name: 'Add PostHog' }).click();
    expect(await page.getByRole('alert').textContent()).toMatch(/^That is a personal API key/);
    await page.getByRole('textbox', { name: 'Project API key' }).fill(` ${KEY} `);
    await page.getByRole('radiogroup', { name: 'Region' }).getByRole('radio', { name: 'EU' }).click();
    await page.getByRole('radiogroup', { name: 'Storage' }).getByRole('radio', { name: 'Cookies' }).click();
    expect(await patches()).toEqual([]);
    await page.getByRole('button', { name: 'Add PostHog' }).click();
    expect(await patches()).toEqual([
      { integrations: { posthog: { apiKey: KEY, region: 'eu', storage: 'cookies', recordings: 'off', autocapture: 'off' } } }
    ]);
    // Added: what it stores and records is said beside it, and with cookies and no consent, what that needs.
    await mount('integrations', site({ integrations: { posthog: { apiKey: KEY, storage: 'cookies' } } }));
    expect(await page.getByText('Sets cookies, and records no sessions.').count()).toBe(1);
    expect(await page.getByText('It sets cookies: where visitors must agree first, turn on Ask visitors for consent.').count()).toBe(1);
    await page.getByRole('radiogroup', { name: 'Session recordings' }).getByRole('radio', { name: 'On' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { posthog: { recordings: 'on' } } });
    await mount('integrations', site({ integrations: { posthog: { apiKey: KEY } } }));
    expect(await page.getByText('Sets no cookies, and records no sessions.').count()).toBe(1);
    expect(await page.getByText('It sets cookies').count()).toBe(0);
    // A choice a hand edit left that it does not have shows none chosen, with what to choose; choosing one saves it.
    await mount('integrations', site({ integrations: { posthog: { apiKey: KEY, storage: 'disk' } } }));
    expect(await page.getByText('Added, but left out of the website until its storage is corrected.').count()).toBe(1);
    expect(await page.getByRole('radiogroup', { name: 'Storage' }).getByRole('radio', { checked: true }).count()).toBe(0);
    // Why, said for the group as well as beside it.
    const described = await page.getByRole('radiogroup', { name: 'Storage' }).getAttribute('aria-describedby');
    expect(await page.locator(`[id="${described!.split(' ')[0]}"]`).textContent()).toBe('Choose Memory only or Cookies.');
    await page.getByRole('radiogroup', { name: 'Storage' }).getByRole('radio', { name: 'Memory only' }).click();
    expect((await patches()).at(-1)).toEqual({ integrations: { posthog: { storage: 'memory' } } });
    // Choosing what is already in effect, the default while none is saved, sends nothing.
    await mount('integrations', site({ integrations: { posthog: { apiKey: KEY } } }));
    const before = (await patches()).length;
    await page.getByRole('radiogroup', { name: 'Autocapture' }).getByRole('radio', { name: 'Off' }).focus();
    await page.keyboard.press('Home');
    expect(await patches()).toHaveLength(before);
  });

  it('turns the consent banner on and off, says what waits, and warns where an added service sets cookies without it', async () => {
    await mount('integrations', site({ integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }));
    expect(await page.getByText('It sets cookies: where visitors must agree first, turn on Ask visitors for consent.').count()).toBe(1);
    // Microsoft Clarity says what it records, before it is added and once it is (#3610).
    expect(await page.getByText('Heatmaps and recordings of visitors’ sessions. Sets cookies.').count()).toBe(1);
    await mount('integrations', site({ integrations: { clarity: { projectId: 'abcde12345' } } }));
    expect(await page.locator('#integration-clarity-summary').textContent()).toBe(
      'Set up. Its code is on every page of the published website, never in the editor’s preview. It sets cookies: where visitors must agree first, turn on Ask visitors for consent.'
    );
    expect(await page.getByRole('textbox', { name: 'Project ID' }).inputValue()).toBe('abcde12345');
    await mount('integrations', site({ integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } } }));
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).click();
    expect(await patches()).toEqual([{ privacyConsent: true }]);
    await mount(
      'integrations',
      site({ privacyConsent: true, headCode: '<script>1</script>', integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } } })
    );
    expect(
      await page.getByText('Waits until a visitor accepts: Google Analytics and your head code’s scripts and outside resources.').count()
    ).toBe(1);
    expect(await page.getByText('It sets cookies').count()).toBe(0);
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).click();
    expect((await patches()).at(-1)).toEqual({ privacyConsent: false });
    await mount(
      'integrations',
      site({ privacyConsent: true, headCode: '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">' })
    );
    expect(await page.getByText('Waits until a visitor accepts: your head code’s scripts and outside resources.').count()).toBe(1);
    await mount('integrations', site({ privacyConsent: true, headCode: '<link rel="stylesheet" href="/own.css">' }));
    expect(await page.getByText('Nothing here waits for consent yet, so visitors are not asked.').count()).toBe(1);
  });

  /** The services shown, by name, in the order they are listed: each name is its row's link to the service's site. */
  const listed = () =>
    page.locator('.site-integration:visible .site-integration-name > .site-integration-service > span[id]').allTextContents();
  const headings = () => page.locator('.site-integration-group:visible h4').allTextContents();
  const searchBox = () => page.getByRole('searchbox', { name: 'Search integrations' });
  const ALL = [
    'Cloudflare Web Analytics',
    'Plausible Analytics',
    'Fathom Analytics',
    'Umami',
    'Matomo',
    'Simple Analytics',
    'Pirsch',
    'Rybbit',
    'GoatCounter',
    'Microsoft Clarity',
    'PostHog',
    'Google Analytics',
    'Google Ads'
  ];
  const COOKIELESS = ALL.slice(0, 9);

  it('lists the added services first and groups the rest by what they are for, the most used first', async () => {
    await mount('integrations', site());
    expect(await listed()).toEqual(ALL);
    expect(await headings()).toEqual(['Visit counts without cookies', 'Heatmaps and recordings', 'Advertising and Google']);
    // Each group with a service is offered as a filter.
    expect(await page.getByRole('radio').allTextContents()).toEqual(['All', 'No cookies', 'Heatmaps and recordings', 'Advertising']);
    await mount(
      'integrations',
      site({
        integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' }, umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' } }
      })
    );
    expect(await listed()).toEqual([
      'Umami',
      'Google Analytics',
      ...COOKIELESS.filter((n) => n !== 'Umami'),
      'Microsoft Clarity',
      'PostHog',
      'Google Ads'
    ]);
    expect(await headings()).toEqual(['Added', 'Visit counts without cookies', 'Heatmaps and recordings', 'Advertising and Google']);
  });

  it('searches names and other terms, filters by category, combines the two and says when nothing matches', async () => {
    await mount('integrations', site());
    const finds = async (query: string, names: string[]) => {
      await searchBox().fill(query);
      expect(await listed(), query).toEqual(names);
    };
    await finds('GA', ['Google Analytics']);
    await finds('google', ['Google Analytics', 'Google Ads']);
    await finds('adwords', ['Google Ads']);
    await finds('self-hosted', ['Plausible Analytics', 'Umami', 'Matomo', 'Rybbit', 'GoatCounter']);
    await finds('open source', ['Plausible Analytics', 'Umami', 'Matomo', 'Rybbit', 'GoatCounter', 'PostHog']);
    await finds('EU', ['Plausible Analytics', 'Fathom Analytics', 'Simple Analytics', 'Pirsch', 'PostHog']);
    await finds('cookieless', COOKIELESS);
    await finds('piwik', ['Matomo']);
    await finds('', ALL);
    await page.getByRole('radio', { name: 'Advertising' }).click();
    expect(await listed()).toEqual(['Google Analytics', 'Google Ads']);
    expect(await headings()).toEqual(['Advertising and Google']);
    await finds('umami', []);
    expect(await page.getByText('No services match “umami” in this category.').count()).toBe(1);
    await page.getByRole('button', { name: 'Show all services' }).click();
    expect(await listed()).toEqual(ALL);
    expect(await searchBox().inputValue()).toBe('');
    expect(await page.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true');
    await finds('heatmap', ['Microsoft Clarity', 'PostHog']);
  });

  it('is reached by Tab, clears on Escape, and moves through the filters with the arrow keys', async () => {
    await mount('integrations', site());
    await page.getByRole('switch', { name: 'Ask visitors for consent' }).focus();
    // Past the switch's own info button to the search.
    for (let i = 0; i < 3 && (await page.evaluate('document.activeElement?.id')) !== 'site-integration-search'; i++)
      await page.keyboard.press('Tab');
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
    expect(await listed()).toEqual(COOKIELESS);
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
    await mount(
      'integrations',
      site({
        integrations: { umami: { websiteId: '94db1cb1-74f4-4a40-ad6c-962362670409' }, googleAnalytics: { measurementId: 'G-AB12CD34EF' } }
      })
    );
    await page.addStyleTag({ content: readFileSync(resolve('src/renderer/src/panels/SiteStyles.css'), 'utf8') });
    await page.getByRole('radio', { name: 'No cookies' }).click();
    expect(await listed()).toEqual(['Umami', ...COOKIELESS.filter((n) => n !== 'Umami')]);
    await searchBox().fill('cloud analytics');
    expect(await listed()).toEqual(['Cloudflare Web Analytics']);
    expect(await headings()).toEqual(['Visit counts without cookies']);
    await searchBox().press('Escape');
    expect(await page.getByRole('radio', { name: 'No cookies' }).getAttribute('aria-checked')).toBe('true');
    expect(await listed()).toHaveLength(COOKIELESS.length);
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
    await page.evaluate(
      (next) => (globalThis as unknown as { update(s: unknown): void }).update(next),
      site({ integrations: { fathom: { siteId: 'HGFEDCBA' } } })
    );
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
    expect(await listed()).toEqual(['Umami', 'Google Analytics', 'Google Ads']);
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Add Umami');
  });

  it('sends head code and CSS as typed once they pass their checks, and keeps refused code unsent in its field', async () => {
    await mount('code', site());
    const head = page.locator('#site-head-code');
    await head.fill('<div>');
    await page.locator('#elsewhere').click();
    // Each code field has its own alert; only the refused one says anything.
    const said = page.getByRole('alert').filter({ hasText: /\S/ });
    expect(await said.textContent()).toMatch(/^Line 1, column 1: <div> cannot go in the head/);
    expect(await said.count()).toBe(1);
    expect(await head.inputValue()).toBe('<div>');
    expect(await patches()).toEqual([]);
    await head.fill('<meta name="a" content="b">');
    await page.locator('#elsewhere').click();
    await page.locator('#site-global-css').fill('a { color: red }\n');
    await page.locator('#elsewhere').click();
    expect(await patches()).toEqual([{ headCode: '<meta name="a" content="b">' }, { globalCss: 'a { color: red }\n' }]);
  });

  /** The app's own styles, in its cascade order, for the fields' highlighting. */
  const styled = () =>
    page.addStyleTag({
      content: [
        '@layer tokens, reset, base, primitives, layout, components;',
        ...['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/SourceModal.css'].map((f) =>
          readFileSync(resolve('src/renderer/src', f), 'utf8')
        )
      ].join('\n')
    });
  const css = () => page.locator('#site-global-css');
  const paintOf = (id: string) => page.locator(`.code-body:has(#${id}) > .code-paint`);
  /** `body` run in the page, with `el` the CSS field. */
  const inCss = <T>(body: string) => page.evaluate<T>(`((el) => { ${body} })(document.getElementById('site-global-css'))`);
  const colourOf = (token: string) =>
    page.evaluate<string>(`getComputedStyle(document.querySelector('.code-body:has(#site-global-css) > .code-paint ${token}')).color`);
  const caretAt = (at: number) => inCss(`el.setSelectionRange(${at}, ${at});`);

  it('highlights HTML and CSS as typed, in the code editor’s colours, light and dark (#4122)', async () => {
    await mount('code', site({ headCode: '<link rel="preconnect" href="https://a.example">' }));
    await styled();
    expect(await paintOf('site-head-code').locator('.tok-tag').allTextContents()).toContain('link');
    expect(await paintOf('site-head-code').locator('.tok-str').allTextContents()).toContain('"preconnect"');
    await css().fill('a { margin: 2px }');
    expect(await paintOf('site-global-css').textContent()).toBe('a { margin: 2px }');
    expect(await colourOf('.tok-attr')).toBe('rgb(138, 90, 12)');
    // The textarea's own text gives way to the coloured copy; its caret stays.
    expect(await inCss('return getComputedStyle(el).color;')).toBe('rgba(0, 0, 0, 0)');
    await page.evaluate("document.documentElement.dataset.appearance = 'dark'");
    expect(await colourOf('.tok-attr')).toBe('rgb(240, 192, 104)');
  });

  it('keeps the coloured copy on the text it copies, however far it is scrolled (#4122)', async () => {
    await mount('code', site());
    await styled();
    const long = `${'/* note */ .a { color: red }\n'.repeat(200)}\t.last { content: "${'x'.repeat(300)}" }`;
    await css().fill(long);
    await inCss('el.scrollTop = el.scrollHeight; el.scrollLeft = el.scrollWidth;');
    const last = paintOf('site-global-css').locator('.code-paint-line').filter({ hasText: '.last' });
    await last.waitFor();
    const where = await inCss<{ top: number; left: number; width: number }>(`
      const box = el.getBoundingClientRect();
      return { top: box.top + 8 + 200 * 18 - el.scrollTop, left: box.left + 6 - el.scrollLeft, width: el.scrollWidth - 6 };
    `);
    const painted = (await last.boundingBox())!;
    expect(Math.abs(painted.y - where.top)).toBeLessThan(1);
    expect(Math.abs(painted.x - where.left)).toBeLessThan(1);
    // As wide as the textarea's own longest line: italics and colours change no character's width.
    expect(Math.abs(painted.width - where.width)).toBeLessThan(2);
    // Only the lines around what shows are drawn.
    expect(await paintOf('site-global-css').locator('.code-paint-line').count()).toBeLessThan(80);
  });

  it('leaves a very long minified line uncoloured, its text still on show (#4122)', async () => {
    await mount('code', site());
    await styled();
    await css().fill(`a { color: red }\n${'a{top:0}'.repeat(8000)}`);
    const lines = paintOf('site-global-css').locator('.code-paint-line');
    await expect.poll(() => lines.nth(1).locator('span').count()).toBe(0);
    expect(await lines.nth(1).textContent()).toHaveLength(64_000);
    expect(await lines.nth(0).locator('.tok-attr').allTextContents()).toEqual(['color']);
    // Several long lines share the one allowance, and the short line after them is still coloured.
    await css().fill(`${`${'a{top:0}'.repeat(1200)}\n`.repeat(6)}b { color: red }`);
    await expect.poll(() => lines.nth(6).locator('.tok-attr').allTextContents()).toEqual(['color']);
    expect(await lines.nth(0).locator('span').count()).toBeGreaterThan(1000);
    expect(await lines.nth(1).locator('span').count()).toBe(0);
  });

  it('stays quiet while its section is out of sight, and draws once it shows (#4122)', async () => {
    // Site settings keeps a closed section's fields mounted, with no size at all.
    await page.addStyleTag({ content: '#root { display: none }' });
    await mount('code', site({ globalCss: `a { color: red }\n${'b{}'.repeat(2000)}` }));
    await styled();
    await page.addStyleTag({ content: '#root { display: block }' });
    await expect.poll(() => paintOf('site-global-css').locator('.tok-attr').allTextContents()).toEqual(['color']);
  });

  it('marks the matching bracket at the caret, only while the field has it (#4122)', async () => {
    await mount('code', site({ globalCss: 'a { color: red }' }));
    const marks = paintOf('site-global-css').locator('.code-match');
    expect(await marks.count()).toBe(0);
    await css().focus();
    await caretAt(3);
    await expect.poll(() => marks.allTextContents()).toEqual(['{', '}']);
    await page.locator('#elsewhere').click();
    await expect.poll(() => marks.count()).toBe(0);
  });

  it('indents on Enter as typing the field can undo, and Tab still leaves it (#4122)', async () => {
    await mount('code', site());
    await css().focus();
    await page.keyboard.type('a {}');
    expect(await css().inputValue()).toBe('a {}');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await page.keyboard.type('color: red;');
    await page.keyboard.press('Enter');
    await page.keyboard.type('margin: 0');
    const written = 'a {\n  color: red;\n  margin: 0\n}';
    expect(await css().inputValue()).toBe(written);
    expect(await paintOf('site-global-css').textContent()).toBe(written.replaceAll('\n', ''));
    expect(await patches()).toEqual([]);
    await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement?.id')).not.toBe('site-global-css');
    await expect.poll(patches).toEqual([{ globalCss: written }]);
  });

  it('takes an Enter back with Undo (#4122)', async () => {
    await mount('code', site({ globalCss: 'a {}' }));
    await css().focus();
    await caretAt(3);
    await page.keyboard.press('Enter');
    expect(await css().inputValue()).toBe('a {\n  \n}');
    await page.evaluate("document.execCommand('undo')");
    expect(await css().inputValue()).toBe('a {}');
  });

  it('shows saved code to read without Developer mode, and changes nothing', async () => {
    await mount('code', site({ globalCss: 'a { color: red }' }), false);
    const css = page.locator('#site-global-css');
    // Read-only code is highlighted too, and Enter adds nothing to it.
    await css.press('Enter');
    expect(await paintOf('site-global-css').locator('.tok-attr').allTextContents()).toEqual(['color']);
    expect(await css.inputValue()).toBe('a { color: red }');
    expect(await css.getAttribute('readonly')).not.toBeNull();
    expect(await page.locator('#site-head-code').inputValue()).toBe('');
  });
});
