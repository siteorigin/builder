/**
 * Every way to a Site details field or one of the twelve sections lands on it in Site settings, focused (#2894, #2896):
 * Project health's and Publish's links (a `site` or `siteSection` destination), an AI result card (a `siteSettings`
 * view), the command menu (openSiteSettings), and the sharing previews. The workspace is built the first time one of
 * them asks for it, and each group is built the first time it shows.
 * So does every way to the Project group's fields (#2897): the command menu's Project brief, the AI's open_in_editor
 * project_brief, an AI result card for the brief or the handover note, and the AI column's Working notes.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { clearedDetailNotes } from '@engine/business-details';
// The panels reach the page through the bundle alone: imported here too, so a change to one runs this file.
import '../../src/renderer/src/panels/SiteSettings.tsx?raw';
import '../../src/renderer/src/panels/SiteDetails.tsx?raw';
import '../../src/renderer/src/panels/SiteSettingsSections.tsx?raw';
import '../../src/renderer/src/lib/site-settings.ts?raw';
import '../../src/renderer/src/lib/open-destination.ts?raw';
import '../../src/renderer/src/panels/ProjectSettings.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-settings.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteSettingsPanel, SiteSettingsView } from ${src('renderer/src/panels/SiteSettings')};`,
  `import { openSiteSharing } from ${src('renderer/src/panels/SharingPreview')};`,
  `import { openChangeView, openEditorDestination } from ${src('renderer/src/lib/open-destination')};`,
  `import { openProjectSettings, openSiteSettings } from ${src('renderer/src/lib/site-settings')};`,
  `import { openFromChat } from ${src('renderer/src/lib/actions')};`,
  `import { getState, setState, useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The centre as the editor holds it: Site settings built the first time it shows, kept from then on.
  "function Centre() { const on = useStore((s) => s.workspace === 'site'); const [built, setBuilt] = useState(false); if (on && !built) setBuilt(true); return h('div', null, h('nav', { id: 'sidebar' }, h(SiteSettingsPanel)), h('div', { className: 'site-settings-holder', hidden: !on, style: { position: 'relative', height: '700px', display: on ? 'flex' : 'none' } }, built ? h(SiteSettingsView, { shown: on }) : null)); }",
  "window.mount = (state) => { flushSync(() => useStore.setState({ screen: 'editor', leftTab: 'pages', workspace: null, modal: { kind: 'health' }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } })); flushSync(() => createRoot(document.getElementById('root')).render(h(Centre))); };",
  'window.go = (dest) => openEditorDestination(dest);',
  "window.view = (v) => openChangeView(v, 'w1');",
  'window.open = (field) => openSiteSettings(field);',
  'window.runToast = (label) => getState().toasts.find((t) => t.action?.label === label)?.action.run();',
  'window.mode = () => getState().mode;',
  'window.toasts = () => getState().toasts.map((t) => t.text);',
  'window.set = (patch) => setState(patch);',
  'window.dev = (on) => setState({ settings: { developerMode: on } });',
  'window.groups = () => [...document.querySelectorAll(".ssg-row .ssg-label")].map((e) => e.textContent);',
  'window.sharing = (field) => openSiteSharing(field);',
  'window.project = (field) => openProjectSettings(field);',
  'window.__store = useStore;',
  // The AI's open_in_editor, asked with no dialog up (Chat says to close one first).
  "window.chat = (view) => { useStore.setState({ modal: null }); openFromChat({ kind: 'view', view }, () => true); };",
  // The groups the list offers, by id.
  "window.offered = () => [...document.querySelectorAll('.ssg-row')].map((r) => r.dataset.group);",
  "window.content = (on) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: on ? 'content' : 'full' } } } }));",
  "window.guest = (role) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, workspaceKey: 'remote:j1' }, remote: { phase: 'admitted', joinId: 'j1', role } }));",
  "window.now = () => { const s = getState(); const a = document.activeElement; return { workspace: s.workspace, leftTab: s.leftTab, rightTab: s.rightTab, modal: s.modal, group: s.siteSettingsGroup, section: a?.closest('[data-section]')?.dataset.section ?? null, focused: a && a !== document.body ? (a.id || a.closest('[id]')?.id || a.tagName) : null, checked: a?.getAttribute('aria-checked') ?? null }; };"
].join('\n');

/** The preload bridge: edits are recorded and accepted, and every other call answers nothing. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path === 'project.apply') {
        window.calls.push(args[0]);
        // Held while a test asks, to answer a save when it chooses.
        if (window.hold) return new Promise((r) => (window.answer = () => r({ ok: true, results: [], revision: 2 })));
        return Promise.resolve({ ok: true, results: [] });
      }
      // Updating the live site when publishing posts (#3069): saved, and the project sent on with it.
      if (path === 'project.setPublishPostsLive') {
        window.calls.push({ setPublishPostsLive: args });
        const s = window.__store.getState().snapshot;
        const { publishPostsLive: _was, ...manifest } = s.state.manifest;
        window.__store.setState({ snapshot: { ...s, state: { ...s.state, manifest: args[1] ? { ...manifest, publishPostsLive: true } : manifest } } });
        return Promise.resolve({ ok: true });
      }
      // The project's own name (#4144): saved, and the project sent on with it.
      if (path === 'project.setProjectName') {
        window.calls.push({ setProjectName: args });
        const s = window.__store.getState().snapshot;
        const { workingCopyName: _was, ...manifest } = s.state.manifest;
        window.__store.setState({ snapshot: { ...s, state: { ...s.state, manifest: args[1] ? { ...manifest, workingCopyName: args[1] } : manifest } } });
        return Promise.resolve({ ok: true });
      }
      // The API endpoints section's lists, empty.
      if (path === 'project.listEndpoints') return Promise.resolve({ ok: true, endpoints: [] });
      if (path === 'project.endpointEnvironment') return Promise.resolve({ ok: true, environment: { variables: [] } });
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
        name: 'site-settings',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site settings did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const blank = (): ProjectState => createStarterState('blank', 'Test Studio', false);

interface Now {
  workspace: string | null;
  leftTab: string | null;
  rightTab: string;
  modal: unknown;
  group: string;
  section: string | null;
  focused: string | null;
  checked: string | null;
}

describe.skipIf(!browserInstalled)('Site settings’ destinations (#2894)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.evaluate(`window.mount(${JSON.stringify(blank())})`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const now = () => page.evaluate('window.now()') as Promise<Now>;
  const landed = (focused: string) => expect.poll(now).toMatchObject({ workspace: 'site', leftTab: 'site', modal: null, focused });

  // Each Site details field a destination names, and the element focus lands in (its own ID, or its card's).
  const FIELDS: Array<[string, string]> = [
    ['name', 'site-name'],
    ['description', 'site-description'],
    ['baseUrl', 'site-public-url'],
    ['favicon', 'site-favicon'],
    ['socialImage', 'site-social-image'],
    ['identity', 'site-identity-kind'],
    ['publisherUrl', 'site-identity-url'],
    ['logo', 'site-identity-logo'],
    ['sameAs', 'site-identity-profiles']
  ];

  for (const [field, focused] of FIELDS) {
    it(`takes Project health’s and Publish’s link for ${field} to its field, built on the way`, async () => {
      await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field })})`);
      await landed(focused);
    });
  }

  it('takes the Language link to the Language field', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'language' })})`);
    await landed('site-language');
  });

  const patchSite = (patch: Record<string, unknown>) =>
    page.evaluate(
      `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, ...${JSON.stringify(patch)} } } } }))`
    );
  const saved = () =>
    page.evaluate(
      "window.calls.flatMap((c) => c.operations ?? []).filter((o) => o.type === 'site.update').map((o) => o.language)"
    ) as Promise<string[]>;

  it('names the page that keeps the old opening hours as the last of them is cleared, and until it is put right (#6528)', async () => {
    const note = 'By appointment only. Email before coming to the studio.';
    const site = (identity: Record<string, unknown>) => ({ type: 'site.update', identity }) as EditOperation;
    let state = applyOperations(createStarterState('business', 'Fold & Field', false), [
      site({ kind: 'LocalBusiness', hoursNote: note })
    ]).state;
    let revision = 10;
    const show = () =>
      page.evaluate(
        `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, revision: ${++revision}, state: ${JSON.stringify(state)} } }))`
      );
    /** Saves what the panel sends, as the project would, once there is something new. */
    let done = 0;
    const sent = () => page.evaluate('window.calls.flatMap((c) => c.operations ?? [])') as Promise<EditOperation[]>;
    const land = async () => {
      await expect.poll(async () => (await sent()).length).toBeGreaterThan(done);
      const all = await sent();
      state = applyOperations(state, all.slice(done)).state;
      done = all.length;
      await show();
    };
    await show();
    await page.evaluate("window.open('identity')");
    await landed('site-identity-kind');
    const warning = page.locator('.ssv-card .field-warning');
    const noteField = page.locator('#site-identity-hours-note');
    expect(await warning.count()).toBe(0);

    // Said while the field is empty and nothing is saved; Escape puts the note back and takes it away.
    await noteField.fill('');
    await expect
      .poll(() => warning.allTextContents())
      .toEqual([expect.stringMatching(/^“Contact” will go on saying “By appointment only/)]);
    await noteField.press('Escape');
    await expect.poll(() => warning.count()).toBe(0);
    expect(await noteField.inputValue()).toBe(note);
    expect(await sent()).toEqual([]);

    await noteField.fill('');
    await noteField.press('Tab');
    await land();
    await expect.poll(() => warning.allTextContents()).toEqual([expect.stringMatching(/^“By appointment only.*is still in “Contact”\./)]);

    // Still said once the new hours are saved, which Contact doesn't show, with the way to have it show them.
    const hours = page.locator('#site-identity-hours');
    await hours.fill('Mon-Fri 9am-5pm');
    await hours.press('Tab');
    await land();
    await expect
      .poll(() => warning.allTextContents())
      .toEqual([expect.stringMatching(/is still in “Contact”\.Use the new opening hours there$/)]);
    await warning.getByRole('button', { name: 'Use the new opening hours there' }).click();
    await land();
    await expect.poll(() => warning.count()).toBe(0);

    // The periods cleared and then the note, emptied before the first save lands: warned of as it does, and after both.
    state = applyOperations(createStarterState('business', 'Fold & Field', false), [
      site({ kind: 'LocalBusiness', openingHours: ['Tu-Sa 10:00-16:00'], hoursNote: note })
    ]).state;
    await show();
    await expect.poll(() => warning.count()).toBe(0);
    await hours.fill('');
    await hours.press('Tab');
    await noteField.fill('');
    expect(await warning.count()).toBe(0);
    await land();
    await expect
      .poll(() => warning.allTextContents())
      .toEqual([expect.stringMatching(/^“Contact” will go on saying “By appointment only/)]);
    await noteField.press('Tab');
    await land();
    await expect.poll(() => warning.allTextContents()).toEqual([expect.stringMatching(/^“By appointment only.*is still in “Contact”\./)]);

    // Another kind of publisher has no hours fields: said beside Published by.
    await page.locator('#site-identity-kind').selectOption('Organization');
    await land();
    await expect.poll(() => hours.count()).toBe(0);
    await expect.poll(() => warning.allTextContents()).toEqual([expect.stringContaining('Edit the text there if it is out of date.')]);
  });

  it('names the places that keep a contact detail as it is cleared, opens each, and gives them the new one (#6841)', async () => {
    const OLD = { telephone: '+27 21 555 0148', email: 'me@home.test', address: '9 Home Road, Cape Town' };
    const NEW = { telephone: '+27 21 555 0166', email: 'shop@fold.test', address: '4 Bree Street, Cape Town' };
    const names = { telephone: 'telephone number', email: 'email address', address: 'address' };
    // This page stacks the list of groups above the fields: tall enough to show the last of them.
    await page.setViewportSize({ width: 1200, height: 1200 });
    let state = applyOperations(createStarterState('business', 'Fold & Field', false), [
      { type: 'site.update', identity: OLD } as EditOperation
    ]).state;
    const typedOver = applyOperations(state, [{ type: 'site.update', identity: NEW } as EditOperation]).state;
    let revision = 10;
    const show = () =>
      page.evaluate(
        `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, revision: ${++revision}, state: ${JSON.stringify(state)} } }))`
      );
    let done = 0;
    const sent = () => page.evaluate('window.calls.flatMap((c) => c.operations ?? [])') as Promise<EditOperation[]>;
    const land = async () => {
      await expect.poll(async () => (await sent()).length).toBeGreaterThan(done);
      const all = await sent();
      state = applyOperations(state, all.slice(done)).state;
      done = all.length;
      await show();
    };
    await show();
    await page.evaluate("window.open('identity')");
    await landed('site-identity-kind');
    const warning = page.locator('.ssv-card .field-warning');
    const said = page.locator('.ssv-card > [role="status"]');
    for (const key of ['telephone', 'email', 'address'] as const) {
      const field = page.locator(`#site-identity-${key}`);
      await field.fill('');
      // Before the field is left, described by the warning.
      await expect
        .poll(() => warning.allTextContents())
        .toEqual([expect.stringContaining(`The footer and “Contact” will go on using “${OLD[key]}”`)]);
      const ids = (await field.getAttribute('aria-describedby'))!.split(' ');
      const describes = await warning.evaluate((el, all) => all.some((id) => document.getElementById(id)?.contains(el)), ids);
      expect(describes).toBe(true);
      // Said from a region that is there before its words, and nothing is saved while the field is being typed in.
      await expect.poll(() => said.textContent()).toContain(`will go on using “${OLD[key]}”`);
      expect(await sent()).toHaveLength(done);
      await field.press('Escape');
      await expect.poll(() => warning.count()).toBe(0);
      expect(await field.inputValue()).toBe(OLD[key]);
      expect(await said.textContent()).toBe('');
      await field.fill('');
      await field.press('Tab');
      await land();
      await expect
        .poll(() => warning.allTextContents())
        .toEqual([expect.stringMatching(/^“.*” is still in the footer and “Contact”\. Remove it there, or enter the new/)]);
      expect(await warning.getByRole('button').allTextContents()).toEqual(['the footer', '“Contact”']);
      await expect.poll(() => said.textContent()).toContain(`“${OLD[key]}” is still in the footer`);
      if (key !== 'address') {
        // Text the field can't take says why beside what the pages still show, never in its place.
        await field.fill('not one');
        await field.press('Tab');
        await expect.poll(() => page.locator('.ssv-card .field-error').textContent()).toContain('Not saved.');
        expect(await warning.allTextContents()).toEqual([expect.stringContaining(`“${OLD[key]}” is still in`)]);
      }
      await field.fill(NEW[key]);
      await field.press('Tab');
      await land();
      await warning.getByRole('button', { name: `Use the new ${names[key]} there` }).press('Enter');
      await land();
      await expect.poll(() => warning.count()).toBe(0);
      // The button went with the note: its field has the focus.
      await expect.poll(async () => (await now()).focused).toBe(`site-identity-${key}`);
    }
    // As if each had been typed over the old one.
    expect(state).toEqual(typedOver);

    // Each place named opens at the field that shows it.
    state = applyOperations(state, [{ type: 'site.update', identity: { telephone: null } } as EditOperation]).state;
    await show();
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    for (const { words, place } of clearedDetailNotes(state).telephone!.places) {
      await page.evaluate("window.open('identity')");
      await warning.getByRole('button', { name: words }).click();
      await expect
        .poll(() =>
          page.evaluate('(({ inspectorFocus: f }) => [f?.owner.id, f?.nodeId, f?.prop, f?.itemId, f?.field])(window.__store.getState())')
        )
        .toEqual([place.owner.id, place.node.id, place.prop, place.itemId, place.field]);
    }
    expect(await page.evaluate('window.__store.getState().pageId')).toBe(contact.id);

    // Two pages of one title are two places, each opened by its own words. A guest is offered no change to the site's details.
    state = applyOperations(state, [
      { type: 'page.duplicate', pageId: contact.id, title: contact.title } as EditOperation,
      { type: 'site.update', identity: { telephone: OLD.telephone } } as EditOperation
    ]).state;
    await show();
    await page.evaluate("window.open('identity')");
    expect(await warning.getByRole('button').allTextContents()).toEqual([
      'the footer',
      '“Contact”',
      '“Contact”',
      'Use the new telephone number there'
    ]);
    await page.evaluate("window.guest('collaborator')");
    await expect.poll(() => warning.getByRole('button').allTextContents()).toEqual(['the footer', '“Contact”', '“Contact”']);
  });

  it('shows the site’s language by name in a searchable list, and takes a code that is not on it (#4943)', async () => {
    await page.evaluate("window.open('language')");
    await landed('site-language');
    const picker = page.locator('#site-language');
    expect((await picker.textContent())?.trim()).toBe('English');
    await picker.click();
    // Found by its own name, typed without its accent.
    await page.getByRole('combobox', { name: 'Search languages' }).fill('espanol');
    await page.keyboard.press('Enter');
    await expect.poll(saved).toEqual(['es']);
    await patchSite({ language: 'en-SG' });
    await expect.poll(async () => (await picker.textContent())?.trim()).toMatch(/Singapore/);
    await page.getByRole('button', { name: 'Enter a code' }).click();
    const field = page.locator('input#site-language');
    await expect.poll(() => page.evaluate('document.activeElement?.matches("input#site-language")')).toBe(true);
    // A code that is not on the list saves as typed.
    await field.fill('en-HK');
    await field.press('Tab');
    await expect.poll(saved).toEqual(['es', 'en-HK']);
    await field.fill('Englisch');
    await field.press('Tab');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/Type a language/);
    // Back to the list, what could not be saved is given up.
    await page.getByRole('button', { name: 'Choose from the list' }).click();
    await expect.poll(() => page.locator('button#site-language').count()).toBe(1);
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await saved()).toEqual(['es', 'en-HK']);
  });

  it('opens the searched list again at the saved language, and takes an exact code first (#4943)', async () => {
    await page.evaluate("window.open('language')");
    await landed('site-language');
    const picker = page.locator('#site-language');
    const search = page.getByRole('combobox', { name: 'Search languages' });
    await picker.click();
    // "fr" is also inside "South Africa", which is listed before French.
    await search.fill('fr');
    await page.keyboard.press('Enter');
    await expect.poll(saved).toEqual(['fr']);
    await patchSite({ language: 'fr' });
    // Open again with nothing typed: Enter keeps French.
    await picker.click();
    await page.keyboard.press('Enter');
    await expect.poll(() => search.isVisible()).toBe(false);
    expect(await saved()).toEqual(['fr']);
  });

  it('shows each saved code as itself, and one in other capitals as the listed language (#4943)', async () => {
    await page.evaluate("window.open('language')");
    await landed('site-language');
    const chosen = () => page.locator('.ss-language-list [role="option"][aria-selected="true"]').textContent();
    const open = async (language: string) => {
      await patchSite({ language });
      await page.locator('#site-language').click();
    };
    // Tagalog's old code and Filipino are listed apart.
    await open('fil');
    await expect.poll(chosen).toMatch(/fil$/);
    await page.keyboard.press('Escape');
    await open('EN');
    await expect.poll(chosen).toMatch(/^English.*en$/);
    expect(await page.locator('.ss-language-list [role="option"]', { hasText: /^English(en|EN)$/ }).count()).toBe(1);
  });

  it('says why a language a translation has can’t be the site’s, and saves nothing (#4943)', async () => {
    const state = blank();
    const home = state.pages[state.site.pageOrder[0]];
    await page.evaluate(
      `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${JSON.stringify(
        {
          [home.id]: { ...home, translationGroup: 'g1' },
          'page-fr': { ...home, id: 'page-fr', route: '/fr/', language: 'fr', translationGroup: 'g1' }
        }
      ).slice(1, -1)} }, site: { ...s.snapshot.state.site, pageOrder: ${JSON.stringify([home.id, 'page-fr'])} } } } }))`
    );
    await page.evaluate("window.open('language')");
    await landed('site-language');
    await page.locator('#site-language').click();
    await page.getByRole('combobox', { name: 'Search languages' }).fill('french');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/Pages without a language of their own/);
    expect(await saved()).toEqual([]);
    // The site now has two languages, so the fold stands open.
    await expect.poll(() => page.locator('#site-language-switcher').isVisible()).toBe(true);
  });

  it('offers the list again only once a typed code is saved, so a choice made there is never dropped (#4943)', async () => {
    await page.evaluate("window.open('language')");
    await landed('site-language');
    await page.getByRole('button', { name: 'Enter a code' }).click();
    const back = page.getByRole('button', { name: 'Choose from the list' });
    await expect.poll(() => back.count()).toBe(1);
    await page.evaluate('window.hold = true');
    await page.locator('input#site-language').fill('en-HK');
    // The list would still show English, where choosing English would send nothing and en-HK would stand.
    await expect.poll(() => back.count()).toBe(0);
    await page.locator('input#site-language').press('Tab');
    await expect.poll(saved).toEqual(['en-HK']);
    expect(await back.count()).toBe(0);
    // Answered, with the project not yet sent on (as an edit held for later is): still not offered.
    await page.evaluate('window.hold = false; window.answer()');
    await expect.poll(() => page.evaluate('window.__store.getState().pendingSave')).toBe(0);
    expect(await back.count()).toBe(0);
    // Held to be sent later, the field showing the saved language again: still not offered.
    const hold = (operations: unknown[]) =>
      page.evaluate(
        `window.__store.setState({ heldEdits: ${JSON.stringify(operations.length ? [{ id: 1, key: 'k', workspace: 'w1', operations, label: 'Update site settings', base: [], place: 'Site', text: null, phase: 'waiting', seq: 1 }] : [])} })`
      );
    await hold([{ type: 'site.update', language: 'en-HK' }]);
    await page.locator('input#site-language').fill('en');
    await page.waitForTimeout(100);
    expect(await back.count()).toBe(0);
    await hold([]);
    await patchSite({ language: 'en-HK' });
    await page.locator('input#site-language').press('Escape');
    // Pressed from the field holding the saved code with a space after it: one click, and nothing more is sent.
    await page.locator('input#site-language').fill('en-HK ');
    await back.click();
    const list = page.locator('button#site-language');
    await expect.poll(async () => (await list.textContent())?.trim()).toMatch(/Hong Kong/);
    await list.click();
    await page.getByRole('combobox', { name: 'Search languages' }).fill('en');
    await page.keyboard.press('Enter');
    await expect.poll(saved).toEqual(['en-HK', 'en']);
  });

  it('shows a saved value that is no language code in the field, with what is wrong and the list once it is corrected', async () => {
    await patchSite({ language: 'not a language' });
    await page.evaluate("window.open('language')");
    await landed('site-language');
    const field = page.locator('input#site-language');
    expect(await field.inputValue()).toBe('not a language');
    await expect.poll(() => page.locator('.site-settings-view .field-error').textContent()).toMatch(/built in English/);
    expect(await page.getByRole('button', { name: 'Choose from the list' }).count()).toBe(0);
    await patchSite({ language: 'fr' });
    await page.getByRole('button', { name: 'Choose from the list' }).click();
    await expect.poll(async () => (await page.locator('button#site-language').textContent())?.trim()).toMatch(/^French/);
  });

  it('folds the multi-language controls away on a one-language site, and opens the fold for a link to one (#4943)', async () => {
    await page.evaluate("window.open('name')");
    await landed('site-name');
    const fold = page.locator('details', { has: page.locator('summary', { hasText: 'Multiple languages' }) });
    expect(await fold.getAttribute('open')).toBeNull();
    expect(await page.locator('#site-language-switcher').isVisible()).toBe(false);
    expect(await page.locator('#site-language-selector').count()).toBe(1);
    expect(await page.locator('#site-language-selector').isVisible()).toBe(false);
    await page.evaluate("window.open('languageSwitcher')");
    await landed('site-language-switcher');
    expect(await fold.getAttribute('open')).not.toBeNull();
  });

  it('starts the fold open for a site with either control on', async () => {
    await patchSite({ languageSelector: true });
    await page.evaluate("window.open('name')");
    await landed('site-name');
    await expect.poll(() => page.locator('#site-language-selector').isVisible()).toBe(true);
  });

  it('opens an AI result card at the changed field, and a card naming no field at Site details’ heading', async () => {
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details', field: 'direction' })})`);
    await expect.poll(now).toMatchObject({ workspace: 'site', checked: 'true' });
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details', field: 'languageSelector' })})`);
    await landed('site-language-selector');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details' })})`);
    await landed('site-settings-details');
  });

  it('lands the command menu’s rows on their field', async () => {
    // The command menu's Site name row opens Site settings at the name.
    await page.evaluate("window.open('name')");
    await landed('site-name');
    await page.evaluate("window.open('baseUrl')");
    await landed('site-public-url');
  });

  it('opens the sharing previews’ links at the site’s sharing image and Public URL', async () => {
    await page.evaluate("window.sharing('socialImage')");
    await landed('site-social-image');
    await page.evaluate("window.sharing('baseUrl')");
    await landed('site-public-url');
  });

  it('says an empty Public URL can wait for the host’s address, with the way to Publish (#6835)', async () => {
    const url = (baseUrl: string) =>
      page.evaluate(
        `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, baseUrl: ${JSON.stringify(baseUrl)} } } } }))`
      );
    const note = () =>
      page.evaluate<string | null>(
        "document.getElementById('site-public-url-note')?.textContent ?? document.querySelector('.field:has(#site-public-url) .field-hint')?.textContent ?? null"
      );
    const go = page.locator('.field:has(#site-public-url)').getByRole('button', { name: 'Go to Publish' });
    await page.evaluate("window.open('baseUrl')");
    await landed('site-public-url');
    await expect
      .poll(note)
      .toBe(
        'No address yet? Leave this empty. When you publish with a supported host, such as Cloudflare, SiteOrigin Studio can use the address it gives you.'
      );
    // The field is described by its explanation too, which says what typing an address doesn't do.
    expect(
      await page.evaluate(
        "document.getElementById('site-public-url').getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id)?.textContent).join(' ')"
      )
    ).toContain('Typing an address here doesn’t register it or connect it to a host.');
    // Typed and left by pressing the button: the address is saved, and the press still goes to Publish.
    await page.keyboard.type('https://harbourlane.studio');
    await go.click();
    expect((await now()).modal).toEqual({ kind: 'export', tab: 'publish' });
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual([{ type: 'site.update', baseUrl: 'https://harbourlane.studio' }]);
    // A folder or an address of their own is nothing to leave empty.
    await url('/handbook');
    await expect.poll(note).toBe('Served from the /handbook folder');
    await url('https://harbourlane.studio');
    await expect.poll(note).toBeNull();
    expect(await go.count()).toBe(1);
    // A live session's guest publishes nothing.
    await url('');
    await page.evaluate("window.guest('collaborator')");
    await expect.poll(note).toContain('It can be filled in when the website is published');
    expect(await go.count()).toBe(0);
  });

  it('names the visitor-facing description Default search description, and saves what is typed there as the site’s', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'description' })})`);
    await landed('site-description');
    await expect.poll(() => page.locator('.site-settings-view').getByText('Default search description', { exact: true }).count()).toBe(1);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Plants for small spaces.');
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual([{ type: 'site.update', description: 'Plants for small spaces.' }]);
  });

  it('lists Organization once in Published by, and reads an unset kind as not chosen (#4066)', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'identity' })})`);
    await landed('site-identity-kind');
    const select = page.locator('#site-identity-kind');
    expect(await select.locator('option').allTextContents()).toEqual(['Not chosen', 'Organization', 'Local business', 'Person']);
    expect(await select.inputValue()).toBe('');
    await select.selectOption({ label: 'Organization' });
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual([{ type: 'site.update', identity: { kind: 'Organization' } }]);
  });

  it('says what Local business adds while it is not chosen, and asks for everyday profiles (#4052)', async () => {
    const identity = (value: Record<string, unknown>) =>
      page.evaluate(
        `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, identity: ${JSON.stringify(value)} } } } }))`
      );
    // What a control is described by, in order: its visible note, then its explanation.
    const described = (selector: string) =>
      page.evaluate(
        `(document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-describedby') ?? '').split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? '')`
      ) as Promise<string[]>;
    const ADDS = 'Local business adds opening hours, service area, map position and more';
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'identity' })})`);
    await landed('site-identity-kind');
    // A new site's kind is unset, as the business starter's is: the note under Published by says what choosing Local
    // business adds, seen without opening anything, and its explanation lists all of it.
    await expect.poll(() => page.getByText(ADDS, { exact: true }).isVisible()).toBe(true);
    const [note, info] = await described('#site-identity-kind');
    expect(note).toBe(ADDS);
    expect(info).toMatch(/Choose Local business .* opening hours, a service area, the business type, a price range, the map position/);
    // An organization still hears of it; a local business is shown the fields themselves, and a person isn't one.
    expect(await page.locator('#site-identity-kind').inputValue()).toBe('');
    await identity({ kind: 'Organization' });
    await expect.poll(() => page.locator('#site-identity-kind').inputValue()).toBe('Organization');
    expect((await described('#site-identity-kind'))[0]).toBe(ADDS);
    await identity({ kind: 'LocalBusiness' });
    await expect.poll(() => page.locator('#site-identity-hours').count()).toBe(1);
    expect(await page.locator('#site-identity-kind').inputValue()).toBe('LocalBusiness');
    expect(await page.getByText(ADDS, { exact: true }).count()).toBe(0);
    await identity({ kind: 'Person' });
    await expect.poll(() => page.locator('#site-identity-hours').count()).toBe(0);
    expect(await page.getByText(ADDS, { exact: true }).count()).toBe(0);
    // Profiles asks for the pages a business has elsewhere, by names its author knows.
    const profiles = page.locator('#site-identity-profiles');
    expect(await profiles.getAttribute('placeholder')).toBe('https://www.instagram.com/…');
    expect((await described('#site-identity-profiles')).join(' ')).toMatch(/Instagram, Facebook, LinkedIn/);
    expect((await described('#site-identity-profiles')).join(' ')).not.toMatch(/Wikidata/);
  });

  it('names the Publisher picture for search results, apart from the header’s logo (#3777)', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'logo' })})`);
    await landed('site-identity-logo');
    const field = page.locator('#site-identity-logo');
    await expect.poll(() => field.getByRole('group', { name: 'Publisher logo' }).count()).toBe(1);
    expect(await page.locator('#site-identity-logo-hint').textContent()).toMatch(
      /search engines who publishes the site, and shows on its holding pages\. Not the header’s logo\./
    );
    // A person's is a photo, as their publisher.
    await page.evaluate(
      "window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, identity: { kind: 'Person' } } } } }))"
    );
    await expect.poll(() => field.getByRole('group', { name: 'Publisher photo' }).count()).toBe(1);
  });

  it('takes a local business’s address in parts for search engines, each saved on its own beside the line the site shows (#4107)', async () => {
    const identity = (value: Record<string, unknown>) =>
      page.evaluate(
        `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, identity: ${JSON.stringify(value)} } } } }))`
      );
    const LINE = 'Unit 4, The Old Mill, 142 Oak St · Portland';
    await identity({ kind: 'Organization', address: LINE });
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'identity' })})`);
    await landed('site-identity-kind');
    const view = page.locator('.site-settings-view');
    const PARTS: Array<[string, string, string]> = [
      ['Street address', 'streetAddress', '142 Oak Street'],
      ['City or locality', 'addressLocality', 'Portland'],
      ['Region', 'addressRegion', 'OR'],
      ['Postal code', 'postalCode', '97204'],
      ['Country', 'addressCountry', 'US']
    ];
    // An organization gives none.
    for (const [label] of PARTS) expect(await view.getByRole('textbox', { name: label, exact: true }).count(), label).toBe(0);
    await identity({ kind: 'LocalBusiness', address: LINE });
    await expect.poll(() => view.getByRole('textbox', { name: 'Street address', exact: true }).count()).toBe(1);
    // Beside the address line, in order, before the telephone number.
    expect(
      await page.evaluate(
        "[...document.querySelectorAll('.site-settings-view input')].map((e) => e.id).filter((id) => /^site-identity-(address|street|locality|region|postal-code|country|telephone)$/.test(id))"
      )
    ).toEqual([
      'site-identity-address',
      'site-identity-street',
      'site-identity-locality',
      'site-identity-region',
      'site-identity-postal-code',
      'site-identity-country',
      'site-identity-telephone'
    ]);
    for (const [label, , value] of PARTS) {
      const field = view.getByRole('textbox', { name: label, exact: true });
      await field.fill(value);
      await field.press('Tab');
    }
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual(PARTS.map(([, part, value]) => ({ type: 'site.update', identity: { [part]: value } })));
    // The line the site shows stays as the author wrote it.
    expect(await page.locator('#site-identity-address').inputValue()).toBe(LINE);
  });

  it('links Site details to the header logo, on the canvas with its Logo field asked for (#3777)', async () => {
    await page.evaluate("window.open('favicon')");
    await landed('site-favicon');
    const header = (await page.evaluate(
      "(() => { const s = window.__store.getState().snapshot.state; const h = s.site.shell.header; return Object.values(h.nodes).find((n) => n.kind === 'instance' && s.components[n.definitionId]?.properties.logo?.type === 'image')?.id; })()"
    )) as string;
    expect(header).toBeTruthy();
    await page.locator('#site-edit-header-logo').click();
    await expect.poll(now).toMatchObject({ workspace: null, rightTab: 'inspect' });
    expect(
      await page.evaluate(
        '(() => { const s = window.__store.getState(); return { selection: s.selection, focus: s.inspectorFocus && { owner: s.inspectorFocus.owner, nodeId: s.inspectorFocus.nodeId, prop: s.inspectorFocus.prop }, dock: s.dockOpen, page: !!s.pageId }; })()'
      )
    ).toEqual({
      selection: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: header },
      focus: { owner: { kind: 'shell', id: 'header' }, nodeId: header, prop: 'logo' },
      dock: true,
      page: true
    });
  });

  it('links Site details to Site styles for the theme, colors and fonts, and leaves Site settings for them (#3777)', async () => {
    await page.evaluate("window.open('favicon')");
    await landed('site-favicon');
    await page.locator('#site-open-styles').click();
    await expect.poll(now).toMatchObject({ workspace: null, rightTab: 'styles' });
    expect(await page.evaluate('window.__store.getState().dockOpen')).toBe(true);
  });

  it('offers the header logo link only where the header can be edited, and Site styles only where it is offered (#3777)', async () => {
    await page.evaluate("window.open('favicon')");
    await landed('site-favicon');
    expect(await page.locator('#site-edit-header-logo, #site-open-styles').count()).toBe(2);
    // Open read-only: Site styles can still be looked at, the header can't be changed.
    await page.evaluate(
      "window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Another window has this project open.', canUnlock: false } } }))"
    );
    await expect.poll(() => page.locator('#site-edit-header-logo').count()).toBe(0);
    expect(await page.locator('#site-open-styles').count()).toBe(1);
    // A header with no Logo picture has nothing to link to.
    await page.evaluate(
      'window.__store.setState((s) => { const state = structuredClone(s.snapshot.state); for (const d of Object.values(state.components)) delete d.properties.logo; return { snapshot: { ...s.snapshot, readOnly: undefined, state } }; })'
    );
    await expect.poll(() => page.locator('#site-open-styles').count()).toBe(1);
    expect(await page.locator('#site-edit-header-logo').count()).toBe(0);
  });

  it('leaves the header logo link out where no page shows the header, and for a live session’s guest (#3777)', async () => {
    await page.evaluate("window.open('favicon')");
    await landed('site-favicon');
    await expect.poll(() => page.locator('#site-edit-header-logo').count()).toBe(1);
    await page.evaluate(
      'window.__store.setState((s) => { const state = structuredClone(s.snapshot.state); for (const p of Object.values(state.pages)) p.showHeader = false; return { snapshot: { ...s.snapshot, state } }; })'
    );
    await expect.poll(() => page.locator('#site-edit-header-logo').count()).toBe(0);
    await page.evaluate(
      'window.__store.setState((s) => { const state = structuredClone(s.snapshot.state); for (const p of Object.values(state.pages)) delete p.showHeader; return { snapshot: { ...s.snapshot, state } }; })'
    );
    await expect.poll(() => page.locator('#site-edit-header-logo').count()).toBe(1);
    await page.evaluate("window.guest('collaborator')");
    await expect.poll(() => page.locator('#site-edit-header-logo').count()).toBe(0);
    expect(await page.locator('#site-open-styles').count()).toBe(1);
  });

  // The Project group's fields (#2897), and the element each lands on.
  const PROJECT_FIELDS: Array<[string, string]> = [
    ['description', 'project-summary'],
    ['notes', 'project-notes'],
    ['handover', 'project-handover'],
    ['contentMode', 'project-content-mode'],
    ['publishPostsLive', 'project-publish-posts-live']
  ];

  for (const [field, focused] of PROJECT_FIELDS) {
    it(`takes the way to the Project group’s ${field} to its field, built on the way (#2897)`, async () => {
      await page.evaluate(`window.project(${JSON.stringify(field)})`);
      await landed(focused);
      expect(await now()).toMatchObject({ group: 'project' });
      expect(await page.evaluate('window.offered()')).toEqual([
        'details',
        'visibility',
        'search',
        'redirects',
        'text',
        'project',
        'code',
        'commerce'
      ]);
    });
  }

  it('lands the way to updating the live site on its row while the project can’t save it (#3069)', async () => {
    await page.evaluate(
      "window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Another window has this project open.', canUnlock: false } } }))"
    );
    await page.evaluate("window.project('publishPostsLive')");
    await landed('project-publish-posts-live-row');
    expect(await page.locator('#project-publish-posts-live').isDisabled()).toBe(true);
  });

  it('lands the way to the design lock on its row, which says why, while the project can’t save it (#2897)', async () => {
    await page.evaluate(
      "window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Another window has this project open.', canUnlock: false } } }))"
    );
    await page.evaluate("window.project('contentMode')");
    await landed('project-content-mode-row');
    expect(await page.locator('#project-content-mode').isDisabled()).toBe(true);
  });

  it('opens the AI’s open_in_editor project_brief, and its result cards for the brief and the handover note, at their field (#2897)', async () => {
    await page.evaluate("window.chat('project_brief')");
    await landed('project-summary');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief', field: 'notes' })})`);
    await landed('project-notes');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief', field: 'handover' })})`);
    await landed('project-handover');
    // A card naming no field opens at the summary.
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief' })})`);
    await landed('project-summary');
  });

  it('marks the Project group private, names the summary Project summary, and saves what is typed there as the brief’s (#2897)', async () => {
    await page.evaluate("window.project('description')");
    await landed('project-summary');
    const group = page.locator('.ssv-group[data-group="project"]');
    expect(await group.locator('.ssv-group-description').textContent()).toMatch(/Private to this project and never part of the website/);
    expect(await group.getByLabel('Project summary').count()).toBe(1);
    expect(await group.getByLabel('AI working notes').count()).toBe(1);
    expect(await group.getByRole('switch', { name: 'Lock design' }).count()).toBe(1);
    // Off by default, saying what it publishes (#3069).
    const live = group.getByRole('switch', { name: /Publish the site with each post/ });
    expect(await live.getAttribute('aria-checked')).toBe('false');
    expect(await group.getByText('Publishing the site sends every saved change, not just the post.', { exact: false }).count()).toBe(1);
    await page.keyboard.type('A pottery studio in Hobart.');
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual([{ type: 'brief.update', description: 'A pottery studio in Hobart.' }]);
  });

  it('keeps only the Project group in Content mode, open when the lock turns on, with Site details back once it is off (#2897)', async () => {
    await page.evaluate("window.open('name')");
    await landed('site-name');
    await page.evaluate('window.content(true)');
    await expect.poll(() => page.evaluate('window.offered()')).toEqual(['project']);
    expect(await now()).toMatchObject({ workspace: 'site' });
    // A Site details field is refused, and the Project group still opens.
    await page.evaluate("window.open('baseUrl')");
    await page.evaluate("window.project('notes')");
    await landed('project-notes');
    // Set up for a client before the handover, as the lock is (#3069).
    await page.evaluate("window.project('publishPostsLive')");
    await landed('project-publish-posts-live');
    // And turned on and off there, for this project's opening.
    const live = page.locator('#project-publish-posts-live');
    await live.click();
    await expect.poll(() => live.getAttribute('aria-checked')).toBe('true');
    await live.click();
    await expect.poll(() => live.getAttribute('aria-checked')).toBe('false');
    expect(await page.evaluate('window.calls.filter((c) => c.setPublishPostsLive).map((c) => c.setPublishPostsLive)')).toEqual([
      ['w1', true],
      ['w1', false]
    ]);
    await page.evaluate('window.content(false)');
    await expect
      .poll(() => page.evaluate('window.offered()'))
      .toEqual(['details', 'visibility', 'search', 'redirects', 'text', 'project', 'code', 'commerce']);
  });

  it('gives the project a name of its own, and clears it, without touching the site’s name (#4144)', async () => {
    await page.evaluate("window.project('projectName')");
    await landed('project-name');
    const field = page.locator('#project-name');
    // Empty while the project goes by its site's name, which it shows in its place.
    expect(await field.inputValue()).toBe('');
    expect(await field.getAttribute('placeholder')).toBe(await page.evaluate('window.__store.getState().snapshot.state.site.name'));
    await page.keyboard.type('Client draft');
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.evaluate('window.calls.filter((c) => c.setProjectName).map((c) => c.setProjectName)'))
      .toEqual([['w1', 'Client draft']]);
    await field.fill('');
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.evaluate('window.calls.filter((c) => c.setProjectName).map((c) => c.setProjectName)'))
      .toEqual([
        ['w1', 'Client draft'],
        ['w1', '']
      ]);
    expect(await page.evaluate('window.calls.flatMap((c) => c.operations ?? [])')).toEqual([]);
  });

  for (const role of ['viewer', 'collaborator']) {
    it(`never shows a ${role} the Project group or the lock (#2897)`, async () => {
      await page.evaluate(`window.guest(${JSON.stringify(role)})`);
      await page.evaluate("window.open('name')");
      await landed('site-name');
      expect(await page.evaluate('window.offered()')).toEqual(['details', 'visibility', 'search', 'redirects', 'text', 'code']);
      expect(
        await page
          .locator('#project-summary, #project-notes, #project-handover, #project-content-mode, #project-publish-posts-live')
          .count()
      ).toBe(0);
      expect(await page.evaluate("window.project('notes')")).toBe(false);
      expect(await page.evaluate("window.project('publishPostsLive')")).toBe(false);
    });
  }

  // The twelve sections (#2896): the destination, the group it shows, the section it opens and the control focus lands on.
  const SECTIONS: Array<[dest: Record<string, unknown>, group: string, section: string, focused: string]> = [
    [{ kind: 'site', field: 'noindex' }, 'visibility', 'site-visibility', 'site-noindex'],
    [{ kind: 'site', field: 'visibility' }, 'visibility', 'site-visibility', 'site-visibility-mode'],
    [{ kind: 'site', field: 'crawlerPolicy' }, 'visibility', 'site-crawlers', 'site-crawler-preset'],
    [{ kind: 'site', field: 'llmsTxt' }, 'visibility', 'site-agents', 'site-llms-txt'],
    [{ kind: 'site', field: 'webmcp' }, 'visibility', 'site-agents', 'site-webmcp'],
    [{ kind: 'site', field: 'verification' }, 'visibility', 'site-verification', 'site-verification-google'],
    // The address field shows with SearchSocket only (see below): Site search's own heading otherwise.
    [{ kind: 'site', field: 'search' }, 'search', 'site-search', 'site-search'],
    [{ kind: 'site', field: 'privacyConsent' }, 'code', 'site-integrations', 'site-privacy-consent'],
    [{ kind: 'site', field: 'headCode' }, 'code', 'site-code', 'site-head-code'],
    [{ kind: 'site', field: 'notFound' }, 'text', 'site-not-found', 'site-not-found-preview'],
    [{ kind: 'site', field: 'redirects', from: '/old/' }, 'redirects', 'site-redirects', 'site-redirects-add'],
    [{ kind: 'siteSection', section: 'site-deployment' }, 'deployment', 'site-deployment', 'site-deployment-type'],
    [{ kind: 'siteSection', section: 'site-endpoints' }, 'deployment', 'site-endpoints', 'site-endpoints']
  ];

  for (const [dest, group, section, focused] of SECTIONS) {
    it(`takes ${JSON.stringify(dest)} to ${section} in the ${group} group, built on the way`, async () => {
      await page.evaluate('window.dev(true)');
      await page.evaluate(`window.go(${JSON.stringify(dest)})`);
      await expect.poll(now).toMatchObject({ workspace: 'site', leftTab: 'site', modal: null, group, section });
      // Its control; API endpoints, which has none to name, lands on its own heading.
      await expect.poll(now).toMatchObject(section === 'site-endpoints' || section === 'site-search' ? { section } : { focused });
      // Its section open: Site search and Redirects show their one section whole, as a card with no fold.
      const whole = section === 'site-search' || section === 'site-redirects';
      expect(
        await page
          .locator(
            whole
              ? `.site-settings-view .ssv-card[data-section="${section}"]`
              : `.site-settings-view [data-section="${section}"] .section-head[aria-expanded="true"]`
          )
          .count()
      ).toBe(1);
      // Only the shown group is on screen.
      expect(await page.locator('.ssv-group:not([hidden])').count()).toBe(1);
    });
  }

  it('lands Visibility on the chosen mode’s option, Crawlers on the preset and an unfixed redirect on Add redirect, focused', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'visibility' })})`);
    await landed('site-visibility-mode');
    expect((await now()).checked).toBe('true');
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'crawlerPolicy' })})`);
    await landed('site-crawler-preset');
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'redirects', from: '/old/' })})`);
    await landed('site-redirects-add');
  });

  it('lands the Search address finding on the address field of a site that asks SearchSocket', async () => {
    const state = blank();
    state.site.search = { provider: 'searchsocket' };
    await page.evaluate(`window.mount(${JSON.stringify(state)})`);
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'search' })})`);
    await landed('site-search-endpoint');
  });

  it('shows the page for the not-found preview even when Site settings was opened from the SEO view', async () => {
    await page.evaluate("window.set({ leftTab: 'seo' })");
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'notFound' })})`);
    await landed('site-not-found-preview');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.now().workspace')).toBeNull();
    expect(await page.evaluate('window.mode()')).toBe('preview');
  });

  it('steps aside for the not-found page preview, and Back to Not-found page returns to its section', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'notFound' })})`);
    await landed('site-not-found-preview');
    await page.keyboard.press('Enter');
    // The canvas shows the page: Site settings has stepped aside, with its group and what was typed in it kept.
    await expect.poll(() => page.evaluate('window.now().workspace')).toBeNull();
    expect(await page.evaluate('window.mode()')).toBe('preview');
    await expect.poll(() => page.evaluate('window.toasts()')).toContain('Showing the not-found page. Its wording is in Site settings.');
    await page.evaluate("window.runToast('Back to Not-found page')");
    await expect
      .poll(now)
      .toMatchObject({ workspace: 'site', group: 'text', section: 'site-not-found', focused: 'site-not-found-preview' });
    expect(await page.evaluate('window.mode()')).toBe('edit');
  });

  it('opens an AI result card at its section, in its group', async () => {
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'visibility', section: 'site-crawlers' })})`);
    await expect.poll(now).toMatchObject({ workspace: 'site', group: 'visibility', section: 'site-crawlers' });
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'redirects', section: 'site-redirects' })})`);
    await expect.poll(now).toMatchObject({ workspace: 'site', group: 'redirects', section: 'site-redirects' });
    // A card naming the group alone lands on its heading.
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'text' })})`);
    await landed('site-settings-text');
  });

  it('lists only the groups with something to show: Deployment and API endpoints come with Developer mode', async () => {
    const listed = () => page.evaluate('window.groups()');
    expect(await listed()).toEqual([
      'Site details',
      'Visibility',
      'Site search',
      'Redirects',
      'Visitor text and not-found page',
      'Project',
      'Integrations and code',
      'Shopify store'
    ]);
    await page.evaluate('window.dev(true)');
    await expect
      .poll(listed)
      .toEqual([
        'Site details',
        'Visibility',
        'Site search',
        'Redirects',
        'Visitor text and not-found page',
        'Project',
        'Integrations and code',
        'Shopify store',
        'Deployment and API endpoints'
      ]);
    // A group chosen from the list shows at its heading; Developer mode turned off while it shows puts Site details back.
    await page.getByRole('button', { name: /^Deployment and API endpoints/ }).click();
    await landed('site-settings-deployment');
    await page.evaluate('window.dev(false)');
    await expect.poll(() => page.locator('.ssv-group:not([hidden])').getAttribute('data-ssv-group')).toBe('details');
  });

  it('lists Deployment alone for a site that runs on a server, without Developer mode', async () => {
    const state = blank();
    state.site.deployTarget = 'node';
    await page.evaluate(`window.mount(${JSON.stringify(state)})`);
    // Named for the one section it shows, so it never promises the API endpoints Developer mode adds.
    await expect.poll(() => page.evaluate('window.groups()')).toContain('Deployment');
    expect(await page.evaluate('window.groups()')).not.toContain('Deployment and API endpoints');
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'siteSection', section: 'site-deployment' })})`);
    await expect
      .poll(now)
      .toMatchObject({ workspace: 'site', group: 'deployment', section: 'site-deployment', focused: 'site-deployment-type' });
    expect(await page.locator('.site-settings-view [data-section="site-endpoints"]').count()).toBe(0);
  });

  it('says why a gated section is not opened, and moves nothing', async () => {
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'deployment', section: 'site-deployment' })})`);
    await expect
      .poll(() => page.evaluate('window.toasts()'))
      .toContain('Where the website is deployed is set in Site settings with Developer mode on, in App settings > General.');
    expect(await now()).toMatchObject({ workspace: null });
  });

  it('keeps a refused code typed in one group when another group shows, and gives it back', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'verification' })})`);
    await landed('site-verification-google');
    await page.keyboard.type('<not a code>');
    await page.keyboard.press('Tab');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'redirects', section: 'site-redirects' })})`);
    await expect.poll(now).toMatchObject({ group: 'redirects' });
    expect(await page.locator('.ssv-group[data-ssv-group="visibility"]').getAttribute('hidden')).not.toBeNull();
    await page.getByRole('button', { name: /^Visibility/ }).click();
    await expect.poll(now).toMatchObject({ group: 'visibility' });
    expect(await page.locator('#site-verification-google').inputValue()).toContain('<not a code>');
  });
});
