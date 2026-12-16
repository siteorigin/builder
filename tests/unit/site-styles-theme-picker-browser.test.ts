/**
 * Site styles' Change theme in a real browser (#4992): one picker lists every theme installed and every one the theme
 * catalogue offers; a theme of the site's family is offered as Switch theme only once the project's session has checked
 * the switch, any other as a redesigned copy, and a catalogue theme is downloaded first, with its progress and Cancel.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueEntry, ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { getTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-theme-picker.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { listThemes, registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  "window.redesigns = []; window.addEventListener('siteorigin:redesign', (e) => window.redesigns.push(e.detail));",
  // A theme installed while the picker is open: loaded as the editor loads one, and the store told.
  'window.installTheme = (pack) => flushSync(() => { registerPacks([...listThemes(), pack]); useStore.setState((s) => ({ packs: { ...s.packs } })); });',
  'let revision = 0;',
  "window.show = (state, extra) => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: ++revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], ...extra } }));",
  // A guest in someone else's live session, as the main process says.
  "window.joinAsGuest = () => flushSync(() => useStore.setState({ remote: { phase: 'admitted', guestId: 'g1', role: 'collaborator' } }));",
  // Site styles open at Basics, the section these tests are about, as the panel remembers it (#6719).
  "window.mount = (state, extra) => { localStorage.setItem('site-styles:section', 'tok-basics'); window.show(state, extra); flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body', style: { height: '1400px', overflow: 'auto' } }, h(SiteStyles)))); };"
].join('\n');

/**
 * The preload bridge: the catalogue as `window.catalogue` says, each check of a switch answered as `window.verdicts`
 * says (ok by default), and each install held until the test answers it. Everything else answers nothing.
 */
const BRIDGE = `
  window.applied = [];
  window.checks = [];
  window.installs = [];
  window.canceled = [];
  window.listeners = {};
  window.verdicts = {};
  // A switch is saved as the session answers it.
  window.answer = { ok: true, revision: 2, results: [{}] };
  window.emit = (channel, payload) => (window.listeners[channel] || []).forEach((cb) => cb(payload));
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        const [channel, cb] = args;
        (window.listeners[channel] = window.listeners[channel] || []).push(cb);
        return () => (window.listeners[channel] = window.listeners[channel].filter((x) => x !== cb));
      }
      if (path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path === 'app.checkThemeCatalogue') {
        window.catalogueChecks = (window.catalogueChecks || 0) + 1;
        // Held until the test answers it, as a check that is still reaching the network.
        if (window.holdCheck) return new Promise((resolve) => (window.answerCheck = resolve));
      }
      if (path === 'app.themeCatalogue' || path === 'app.checkThemeCatalogue') return Promise.resolve(window.catalogue);
      if (path === 'project.checkThemeSwitch') {
        window.checks.push(args);
        return window.verdicts[args[0]] === 'throw' ? Promise.reject(new Error('The check failed.')) : Promise.resolve(window.verdicts[args[0]] || { ok: true, revision: args[2] });
      }
      if (path === 'app.installCatalogueTheme')
        return new Promise((resolve) => window.installs.push({ request: args[0], resolve }));
      if (path === 'app.cancelCatalogueThemeInstall') {
        window.canceled.push(args[0]);
        const held = window.installs.find((i) => i.request.requestId === args[0]);
        held?.resolve({ ok: false, canceled: true, message: 'The download was canceled.' });
        return Promise.resolve();
      }
      if (path === 'project.apply') return (window.applied.push(args[0]), Promise.resolve(window.answer));
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'site-theme-picker',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const foundation = getTheme('foundation');
/** An installed theme: Foundation's components under another name and family. */
const theme = (id: string, switchFamily: string | undefined, name: string): ThemePack => ({
  ...foundation,
  id,
  name,
  description: `The ${name} theme.`,
  switchFamily,
  devOnly: false,
  source: 'user'
});
const SISTER = theme('sister', 'foundation', 'Sister');
const STUDIO = theme('studio', 'studio', 'Studio');
const HARBOR = theme('harbor', 'foundation', 'Harbor');
const entry = (id: string, name: string): ThemeCatalogueEntry => ({
  id,
  name,
  description: `The ${name} theme, online.`,
  author: 'SiteOrigin',
  license: 'GPL-3.0-or-later',
  tags: [],
  releases: [
    {
      version: '1.2.0',
      digest: 'd'.repeat(64),
      size: 1,
      publishedAt: '2026-12-01T00:00:00.000Z',
      offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
    }
  ],
  installed: { state: 'not-installed' }
});
const fresh = (themes: ThemeCatalogueEntry[]): ThemeCatalogueView => ({
  state: 'fresh',
  checkedAt: '2026-12-09T00:00:00.000Z',
  index: { sequence: 1, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' },
  themes,
  revoked: [],
  featured: [],
  canCheck: true
});
const offline: ThemeCatalogueView = {
  state: 'unavailable',
  reason: 'The theme catalog could not be checked.',
  index: null,
  themes: [],
  revoked: [],
  featured: [],
  canCheck: true
};
const site = (): ProjectState => createStarterState('blank', 'Test Studio', false, 'foundation');
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

describe.skipIf(!browserInstalled)('Site styles’ Change theme (#4992)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The panel over `packs`, with the catalogue `view`, opened on Change theme. */
  const load = async (packs: ThemePack[], view: ThemeCatalogueView, extra: Record<string, unknown> = {}) => {
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${json(packs)}; window.catalogue = ${json(view)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.evaluate(`window.mount(${JSON.stringify(site())}, ${JSON.stringify(extra)})`);
  };
  const open = async (packs: ThemePack[], view: ThemeCatalogueView, extra: Record<string, unknown> = {}) => {
    await load(packs, view, extra);
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page.locator('.ss-theme-option').first().waitFor();
  };

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 400, height: 1400 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Each theme listed, with its chip. */
  const listed = () =>
    page.evaluate<string[]>(
      `[...document.querySelectorAll('.ss-theme-option')].map((r) => { const chip = r.querySelector('.ss-theme-chip')?.textContent; return r.querySelector('strong')?.textContent + (chip ? ': ' + chip : ''); })`
    );
  const choose = (name: string) => page.locator('.ss-theme-option', { has: page.locator('strong', { hasText: name }) }).click();
  const evaluate = <T>(js: string) => page.evaluate<T>(js);

  it('Change theme carries its label alone, and still says whether the chooser is open (#6721)', async () => {
    await load([foundation], fresh([]));
    const change = page.getByRole('button', { name: 'Change theme' });
    const state = () =>
      evaluate<{ id: string; expanded: string | null; controls: string | null; marks: number; text: string | null }>(
        `(() => { const b = document.querySelector('.ss-theme-change'); return { id: b.id, expanded: b.getAttribute('aria-expanded'), controls: b.getAttribute('aria-controls'), marks: b.querySelectorAll('.disclosure-mark, svg').length, text: b.textContent }; })()`
      );
    /** The chooser the button names, read from the button as it stands now. */
    const chooser = async () => {
      const { id, controls } = await state();
      expect(controls).toBeTruthy();
      expect(controls).not.toBe(id);
      return page.locator(`[id="${controls}"]`);
    };
    const shut = async () => {
      await expect.poll(async () => (await chooser()).isHidden()).toBe(true);
      expect(await page.locator('.ss-theme-option').count()).toBe(0);
      expect(await state()).toMatchObject({ expanded: 'false', marks: 0, text: 'Change theme' });
    };
    /** Open, it names the chooser that lists the themes, and moves focus into it, onto the theme in use. */
    const shown = async () => {
      await (await chooser()).locator('.ss-theme-option').first().waitFor();
      expect(await state()).toMatchObject({ expanded: 'true', marks: 0, text: 'Change theme' });
      await expect.poll(() => page.evaluate('document.activeElement?.matches(".ss-theme-option input:checked")')).toBe(true);
    };
    await shut();
    // By mouse.
    await change.click();
    await shown();
    await change.click();
    await shut();
    // By keyboard, the same.
    await change.focus();
    await page.keyboard.press('Enter');
    await shown();
    await change.focus();
    await page.keyboard.press('Space');
    await shut();
  });

  it('opens with the site’s theme the only one installed, offering the catalogue’s themes to download', async () => {
    await open([foundation], fresh([entry('harbor', 'Harbor')]));
    await expect.poll(listed).toEqual(['Foundation: Current', 'Harbor: Download']);
  });

  it('lists every installed theme: one of another design as a redesigned copy, carried to New project on that theme', async () => {
    await open([foundation, SISTER, STUDIO], fresh([]));
    await expect.poll(listed).toEqual(['Foundation: Current', 'Sister', 'Studio: New copy']);
    // Nothing is checked before it is picked.
    expect(await evaluate('window.checks.length')).toBe(0);
    await choose('Studio');
    expect(await page.locator('.ss-theme-chooser .ss-theme-what').textContent()).toMatch(
      /Studio is a different design.*This project and its pages stay as they are\./
    );
    await page.getByRole('button', { name: 'Create a redesigned copy…' }).click();
    expect(await evaluate('window.redesigns')).toEqual([{ themeId: 'studio', opening: 'w1' }]);
    // The picker makes way for New project.
    expect(await page.locator('.ss-theme-option').count()).toBe(0);
  });

  it('offers Switch theme for a theme of the site’s family only once the session has checked the switch', async () => {
    await open([foundation, SISTER], fresh([]));
    await choose('Sister');
    await expect.poll(() => evaluate('window.checks')).toEqual([['sister', 'w1', 1]]);
    const switchButton = page.locator('[data-theme-switch-to="sister"]');
    await expect.poll(() => switchButton.isEnabled()).toBe(true);
    expect(await switchButton.textContent()).toBe('Switch theme');
    await expect.poll(listed).toEqual(['Foundation: Current', 'Sister: Switch']);
    await switchButton.click();
    await expect
      .poll(() => evaluate<Array<{ operations: unknown[] }>>('window.applied'))
      .toEqual([expect.objectContaining({ operations: [{ type: 'theme.apply', themeId: 'sister' }] })]);
  });

  it('offers the switch on the site’s own pages first, and leaves the site as it is when it is kept (#6763)', async () => {
    await open([foundation, SISTER], fresh([]));
    await choose('Sister');
    const preview = page.locator('[data-theme-compare="sister"]');
    // Offered as soon as Sister is picked, and usable once the session has checked the switch.
    await expect.poll(() => preview.getAttribute('aria-disabled')).toBeNull();
    // Looking is the primary action; the switch itself stays beside it, for when the pages can't be shown.
    expect(await preview.getAttribute('class')).toContain('btn-primary');
    expect(await page.locator('[data-theme-switch-to="sister"]').getAttribute('class')).not.toContain('btn-primary');
    await preview.click();
    const dialog = page.getByRole('dialog', { name: 'Preview Sister on your site' });
    await dialog.waitFor();
    expect(await dialog.locator('.release-compare-side h3').allTextContents()).toEqual(['Now, Foundation', 'If you switch, Sister']);
    // Nothing is shown yet, so nothing can be switched to from here.
    expect(await dialog.locator('[data-theme-compare-take]').getAttribute('aria-disabled')).toBe('true');
    expect(await dialog.locator('[data-theme-compare-take]').textContent()).toBe('Switch to Sister');
    await dialog.getByRole('button', { name: 'Keep Foundation' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
    // Back where it was: the picker open on Sister, focus on the button that opened the comparison, nothing applied.
    expect(await page.locator('.ss-theme-option input:checked').getAttribute('value')).toBe('sister');
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('data-theme-compare')")).toBe('sister');
    expect(await evaluate('window.applied')).toEqual([]);
  });

  it('closes only the comparison on Escape, leaving the picker open (#6763)', async () => {
    await open([foundation, SISTER], fresh([]));
    await choose('Sister');
    const preview = page.locator('[data-theme-compare="sister"]');
    // Offered as soon as Sister is picked, and usable once the session has checked the switch.
    await expect.poll(() => preview.getAttribute('aria-disabled')).toBeNull();
    await preview.click();
    const dialog = page.getByRole('dialog', { name: 'Preview Sister on your site' });
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await page.locator('.ss-theme-option').count()).toBeGreaterThan(0);
  });

  it('offers a redesigned copy, with the reason, for a theme of the family the session would not switch to', async () => {
    await open([foundation, SISTER], fresh([]));
    await page.evaluate(
      `window.verdicts.sister = { ok: false, revision: 1, error: { code: 'CONFLICT', message: 'Sister is not compatible with this project: Hero: would no longer show the content in its "aside" slot.', recoverable: true } }`
    );
    await choose('Sister');
    await expect.poll(listed).toEqual(['Foundation: Current', 'Sister: New copy']);
    expect(await page.locator('[data-theme-switch-to]').count()).toBe(0);
    expect(await page.locator('.ss-theme-chooser .ss-theme-what').textContent()).toMatch(
      /^Sister can’t take Foundation’s place on this site/
    );
    await page.getByText('Why it can’t switch in place').click();
    expect(await page.locator('.ss-theme-reason').textContent()).toContain('"aside" slot');
    await page.getByRole('button', { name: 'Create a redesigned copy…' }).click();
    expect(await evaluate('window.redesigns')).toEqual([{ themeId: 'sister', opening: 'w1' }]);
  });

  it('downloads a catalogue theme with its progress, and offers what it can do once it is installed', async () => {
    await open([foundation], fresh([entry('harbor', 'Harbor')]));
    await choose('Harbor');
    expect(await page.locator('[data-theme-switch-to]').count()).toBe(0);
    await page.getByRole('button', { name: 'Download Harbor' }).click();
    const request = await evaluate<{ requestId: string; theme: string; version: string }>('window.installs[0].request');
    expect(request).toMatchObject({ theme: 'harbor', version: '1.2.0' });
    await page.evaluate(
      `window.emit('packs:installProgress', { requestId: ${JSON.stringify(request.requestId)}, theme: 'harbor', version: '1.2.0', phase: 'downloading', received: 40, total: 100 })`
    );
    await expect.poll(() => page.locator('.ss-theme-download').textContent()).toContain('Downloading Harbor, 40%');
    // Installed and loaded: it is a theme of the site's family, so the switch is checked, then offered.
    await page.evaluate(`window.installs[0].resolve({ ok: true, id: 'harbor', name: 'Harbor', version: '1.2.0', replaced: null })`);
    await page.evaluate(`window.installTheme(${json(HARBOR)})`);
    await expect.poll(() => evaluate('window.checks')).toEqual([['harbor', 'w1', 1]]);
    await expect.poll(() => page.locator('[data-theme-switch-to="harbor"]').isEnabled()).toBe(true);
    await expect.poll(listed).toEqual(['Foundation: Current', 'Harbor: Switch']);
  });

  it('cancels a download still running when the picker closes', async () => {
    await open([foundation], fresh([entry('harbor', 'Harbor')]));
    await choose('Harbor');
    await page.getByRole('button', { name: 'Download Harbor' }).click();
    const id = await evaluate<string>('window.installs[0].request.requestId');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => evaluate('window.canceled')).toEqual([id]);
    // Nothing is left listening for its progress.
    expect(await evaluate('(window.listeners["packs:installProgress"] || []).length')).toBe(0);
  });

  it('says more themes are online while the catalogue can’t be reached', async () => {
    await open([foundation], offline);
    await expect.poll(listed).toEqual(['Foundation: Current']);
    await expect
      .poll(() => page.locator('.ss-theme-more').textContent())
      .toContain('Your installed themes are ready to use. Connect to the internet, then try again to see more from the theme catalog.');
    expect(await page.getByRole('button', { name: 'Try again' }).isVisible()).toBe(true);
  });
  // The catalogue's themes stay listed while it is checked or out of reach (#5137).
  const harborRow = () => page.locator('.ss-theme-option', { has: page.locator('strong', { hasText: 'Harbor' }) }).locator('input');

  it('lists the catalogue’s themes at once while it is checked, to download, and a check that finds more lists them in place (#5137)', async () => {
    await load([foundation], fresh([entry('harbor', 'Harbor')]));
    await page.evaluate('window.holdCheck = true');
    await page.getByRole('button', { name: 'Change theme' }).click();
    await expect.poll(listed).toEqual(['Foundation: Current', 'Harbor: Download']);
    await expect.poll(() => evaluate('window.catalogueChecks')).toBe(1);
    // The check under way says nothing.
    expect(await page.locator('.ss-theme-more').count()).toBe(0);
    await choose('Harbor');
    expect(await page.getByRole('button', { name: 'Download Harbor' }).isEnabled()).toBe(true);
    await page.evaluate(`window.answerCheck(${json(fresh([entry('harbor', 'Harbor'), entry('lighthouse', 'Lighthouse')]))})`);
    await expect.poll(listed).toEqual(['Foundation: Current', 'Harbor: Download', 'Lighthouse: Download']);
    expect(await harborRow().isChecked()).toBe(true);
  });

  it('lists a saved copy’s themes, and says downloading one needs a connection, with Try again (#5137)', async () => {
    const reason = 'The theme catalog could not be checked. The server could not be reached.';
    const saved = { ...fresh([entry('harbor', 'Harbor')]), state: 'stale', reason } as ThemeCatalogueView;
    await open([foundation], saved);
    await expect.poll(listed).toEqual(['Foundation: Current', 'Harbor: Download']);
    await expect
      .poll(() => page.locator('.ss-theme-more[data-notice="saved"]').textContent())
      .toContain('Showing the themes the theme catalog listed when it was last checked.');
    await choose('Harbor');
    const what = page.locator('.ss-theme-what');
    expect(await what.textContent()).toContain('Downloading the Harbor theme needs a connection. Connect to the internet, then try again.');
    expect(await page.getByRole('button', { name: 'Download Harbor' }).isDisabled()).toBe(true);
    // The list's notice gives way to the picked theme's: one Try again.
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(1);
    // Online again: Try again finds the catalogue, and Harbor can be downloaded. While it checks, it says so and keeps
    // its place, asking nothing more.
    await page.evaluate(`window.holdCheck = true`);
    const asked = await evaluate<number>('window.catalogueChecks');
    await what.getByRole('button', { name: 'Try again' }).click();
    const checking = what.getByRole('button', { name: 'Checking…' });
    await expect.poll(() => checking.getAttribute('aria-disabled')).toBe('true');
    await checking.dispatchEvent('click');
    expect(await evaluate('window.catalogueChecks')).toBe(asked + 1);
    expect(await page.getByRole('button', { name: 'Download Harbor' }).isDisabled()).toBe(true);
    await page.evaluate(`window.answerCheck(${json(fresh([entry('harbor', 'Harbor')]))})`);
    await expect.poll(() => page.getByRole('button', { name: 'Download Harbor' }).isEnabled()).toBe(true);
    expect(await what.textContent()).toContain('Download it, then switch to it if this site can');
    // Its button gone, focus is on the theme picked, not on Download, which a held key would press.
    await expect.poll(() => evaluate('document.activeElement && document.activeElement.value')).toBe('harbor');
    expect(await evaluate('window.installs.length')).toBe(0);
  });

  it('offers nothing from an index that expires while one of its themes is picked, and a late check changes nothing (#5137)', async () => {
    await load([foundation], fresh([entry('harbor', 'Harbor')]));
    await page.evaluate('window.holdCheck = true');
    await page.getByRole('button', { name: 'Change theme' }).click();
    await choose('Harbor');
    const expired = {
      ...fresh([entry('harbor', 'Harbor')]),
      state: 'expired',
      reason: 'The theme catalog is out of date.'
    } as ThemeCatalogueView;
    await page.evaluate(`window.emit('theme-catalog:changed', ${json(expired)})`);
    await expect.poll(listed).toEqual(['Foundation: Current']);
    // The check asked before it expired, answered after, is older than what was heard since: once it has ended (Try
    // again is offered again), the list is as the expiry left it.
    const more = page.locator('.ss-theme-more');
    await more.getByRole('button', { name: 'Checking…' }).waitFor();
    await page.evaluate(`window.answerCheck(${json(fresh([entry('harbor', 'Harbor')]))})`);
    await more.getByRole('button', { name: 'Try again' }).waitFor();
    expect(await listed()).toEqual(['Foundation: Current']);
    expect(await page.locator('.ss-theme-more').textContent()).toContain(
      'The saved theme catalog has expired, so only your installed themes are shown.'
    );
    expect(await page.locator('[data-theme-download]').count()).toBe(0);
  });

  it('keeps Switch theme closed when the check can’t be answered now, and asks again on Check again', async () => {
    await open([foundation, SISTER], fresh([]));
    await page.evaluate(
      `window.verdicts.sister = { ok: false, revision: 1, error: { code: 'BUSY', message: 'The AI is making changes.', recoverable: true } }`
    );
    await choose('Sister');
    await expect
      .poll(() => page.locator('.ss-theme-chooser .ss-theme-what').textContent())
      .toContain('couldn’t be checked. The AI is making changes.');
    expect(await page.locator('[data-theme-switch-to="sister"]').isDisabled()).toBe(true);
    await page.evaluate('delete window.verdicts.sister');
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => page.locator('[data-theme-switch-to="sister"]').isEnabled()).toBe(true);
    expect(await evaluate<unknown[]>('window.checks')).toHaveLength(2);
  });

  it('keeps Switch theme closed when the check itself fails', async () => {
    await open([foundation, SISTER], fresh([]));
    await page.evaluate(`window.verdicts.sister = 'throw'`);
    await choose('Sister');
    await expect.poll(() => page.locator('.ss-theme-chooser .ss-theme-what').textContent()).toContain('couldn’t be checked.');
    expect(await page.locator('[data-theme-switch-to="sister"]').isDisabled()).toBe(true);
  });

  it('never takes a project held back from saving for a theme it can’t switch to', async () => {
    await open([foundation, SISTER], fresh([]));
    await page.evaluate(
      `window.verdicts.sister = { ok: false, revision: 1, error: { code: 'CONFLICT', message: 'Resolve the file conflicts in Project health before making more changes.', recoverable: false } }`
    );
    await choose('Sister');
    await expect.poll(() => page.locator('.ss-theme-chooser .ss-theme-what').textContent()).toContain('Resolve the file conflicts');
    expect(await listed()).toEqual(['Foundation: Current', 'Sister']);
    expect(await page.getByRole('button', { name: 'Create a redesigned copy…' }).count()).toBe(0);
  });

  it('keeps a download, its progress and its Cancel in reach while another theme is picked', async () => {
    await open([foundation, STUDIO], fresh([entry('harbor', 'Harbor')]));
    await choose('Harbor');
    await page.getByRole('button', { name: 'Download Harbor' }).click();
    const id = await evaluate<string>('window.installs[0].request.requestId');
    await page.evaluate(
      `window.emit('packs:installProgress', { requestId: ${JSON.stringify(id)}, theme: 'harbor', version: '1.2.0', phase: 'downloading', received: 25, total: 100 })`
    );
    await choose('Studio');
    await expect.poll(() => page.locator('.ss-theme-download').textContent()).toContain('Downloading Harbor, 25%');
    await page.getByRole('button', { name: 'Cancel download' }).click();
    await expect.poll(() => evaluate('window.canceled')).toEqual([id]);
    await expect.poll(() => page.locator('.ss-theme-download').count()).toBe(0);
  });

  it('says why a download failed, whichever theme is picked', async () => {
    await open([foundation, STUDIO], fresh([entry('harbor', 'Harbor')]));
    await choose('Harbor');
    await page.getByRole('button', { name: 'Download Harbor' }).click();
    await choose('Studio');
    await page.evaluate(`window.installs[0].resolve({ ok: false, reason: 'download', message: 'The server could not be reached.' })`);
    await expect.poll(() => page.locator('.field-error').textContent()).toBe('Harbor wasn’t downloaded. The server could not be reached.');
  });

  it('offers only redesigned copies on a site open read-only, checking nothing', async () => {
    await open([foundation, SISTER, STUDIO], fresh([]), {
      readOnly: { reason: 'Another copy of SiteOrigin Studio has this project open.' }
    });
    await expect.poll(listed).toEqual(['Foundation: Current', 'Sister: New copy', 'Studio: New copy']);
    await choose('Sister');
    expect(await page.locator('.ss-theme-chooser .ss-theme-what').textContent()).toMatch(
      /^This site is open read-only, so Sister starts a new project/
    );
    await page.getByRole('button', { name: 'Create a redesigned copy…' }).click();
    expect(await evaluate('window.redesigns')).toEqual([{ themeId: 'sister', opening: 'w1' }]);
    expect(await evaluate('window.checks.length')).toBe(0);
  });

  it('leaves the theme to the host for a guest in a live session', async () => {
    await load([foundation, SISTER], fresh([]));
    await page.evaluate('window.joinAsGuest()');
    expect(await page.getByRole('button', { name: 'Change theme' }).count()).toBe(0);
  });
});
