/**
 * The Inspector's notes link where they send the author (#4052): "Site details" in a note about a business detail
 * opens Site details at that detail's field (plain words where Site details is closed to the author, as in Content
 * mode), and a contact form's setup words link each form service they name to its own site. The real Inspector and
 * store run in a real browser, over the business starter the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { FORM_SERVICES } from '@shared/form-contract';
import { listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { detailPlaces } from '@engine/business-details';
import { TAGLINE_PROP, taglinePlacements } from '@shared/site-name';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
// The Inspector reaches the page through the bundle alone: imported here too, so a change to one runs this file.
import '../../src/renderer/src/components/LinkedText.tsx?raw';
import '../../src/renderer/src/lib/site-settings.ts?raw';
import '../../src/renderer/src/panels/SiteDetails.tsx?raw';
import '../../src/renderer/src/panels/inspector/instance.tsx?raw';
import '../../src/renderer/src/panels/inspector/chrome.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-setup-links.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { SiteSettingsView } from ${renderer('panels/SiteSettings')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // Site settings as the editor holds it: built the first time it shows, kept from then on, so a link lands in it.
  "function Centre() { const on = useStore((s) => s.workspace === 'site'); const [built, setBuilt] = useState(false); if (on && !built) setBuilt(true); return h('div', { hidden: !on }, built ? h(SiteSettingsView, { shown: on }) : null); }",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: null, workspace: null, postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', null, h('div', { id: 'dock-panel-inspect' }, h(Inspector)), h(Centre))));",
  '};',
  'window.chosen = () => { const s = useStore.getState(); return { pageId: s.pageId, nodeId: s.selection?.nodeId }; };',
  "window.where = () => { const s = useStore.getState(); const a = document.activeElement; return { leftTab: s.leftTab, group: s.siteSettingsGroup, toasts: s.toasts.map((t) => t.text), focused: a && a !== document.body ? a.id || a.closest('[id]')?.id || a.tagName : null }; };"
].join('\n');

/** The preload bridge: every call is kept and answers nothing, so a page opened in the browser is seen. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push({ path, args });
      return any('');
    }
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
        name: 'inspector-setup-links',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/** The business starter, and its Contact details section: its action link shows the sample email address. */
function contactDetails() {
  registerPacks(listThemes());
  const s: ProjectState = createStarterState('business', 'Test Studio', false);
  const place = detailPlaces(s).find((p) => p.owner.kind === 'page' && p.prop === 'actionLink' && p.itemId === undefined);
  if (!place || place.owner.kind !== 'page') throw new Error('The business starter has no Contact details action link');
  return { s, pageId: place.owner.id, nodeId: place.node.id };
}

/** The business starter with a contact form sending through `provider`, on top of the home page. */
function contactForm(provider: string) {
  registerPacks(listThemes());
  const s: ProjectState = createStarterState('business', 'Test Studio', false);
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, { provider }) as InstanceNode;
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.unshift(node.id);
  return { s, pageId: home.id, nodeId: node.id };
}

describe.skipIf(!browserInstalled)('Inspector notes that link where they send the author (#4052)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 800, height: 1400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = async ({ s, pageId, nodeId }: { s: ProjectState; pageId: string; nodeId: string }) => {
    const selection = { owner: { kind: 'page', id: pageId }, instancePath: [], nodeId };
    await page.evaluate(
      ([st, sel, pg]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel, pageId: pg }),
      [s, selection, pageId] as const
    );
  };
  const where = () =>
    page.evaluate(() =>
      (
        globalThis as unknown as { where: () => { leftTab: string | null; group: string; toasts: string[]; focused: string | null } }
      ).where()
    );
  const opened = () =>
    page.evaluate(() =>
      (globalThis as unknown as { calls: Array<{ path: string; args: unknown[] }> }).calls
        .filter((c) => c.path === 'app.openExternal')
        .map((c) => c.args[0])
    );
  const note = () => page.getByText('Opens a sample email address.', { exact: false }).first();

  it('opens Site details from a business detail’s note, at the field it names', async () => {
    await show(contactDetails());
    await note().waitFor();
    expect(await note().textContent()).toBe("Opens a sample email address. The site's email address in Site details replaces it.");
    const link = note().getByRole('button', { name: 'Site details' });
    await link.click();
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-identity-email' });
  });

  /** Contact details with two link-less rows, one saying the site's email address, under a button that says `action`. */
  const linkless = (action: string) => {
    const shown = contactDetails();
    shown.s.site.identity = { ...shown.s.site.identity, email: 'ann@shop.test' };
    const node = shown.s.pages[shown.pageId].nodes[shown.nodeId] as InstanceNode;
    const none = { type: 'none' as const, target: '' };
    const rows: ListItem[] = [
      { id: 'press', label: 'Press', value: 'Press office', link: none },
      { id: 'mail', label: 'Email', value: 'ann@shop.test', link: none }
    ];
    node.props = { ...node.props, items: rows, actionLabel: action, actionLink: none };
    return shown;
  };
  const offer = (within: string) => page.locator(within).getByRole('button', { name: 'Use email from Site details' });
  const emailKind = (within: string) => page.locator(`${within} select`).filter({ has: page.locator('option[value="email"]') });
  const action = '[data-field="actionLink"]';

  it('offers the site’s email for a button and a row whose own words are that address, and no other (#6868)', async () => {
    await show(linkless('ann@shop.test'));
    await emailKind(action).selectOption('email');
    await offer(action).waitFor();
    for (const id of ['press', 'mail']) {
      await page.locator(`#list-head-${id}`).click();
      await emailKind(`#list-item-${id}`).selectOption('email');
      await page
        .locator(`#list-item-${id}`)
        .getByRole('textbox', { name: /Email address/i })
        .waitFor();
      expect(await offer(`#list-item-${id}`).count()).toBe(id === 'mail' ? 1 : 0);
    }
  });

  it('offers it on the one row selected on the page, and not for a button that says something else (#6868)', async () => {
    const shown = linkless('Email us');
    await show(shown);
    await emailKind(action).selectOption('email');
    await page
      .locator(action)
      .getByRole('textbox', { name: /Email address/i })
      .waitFor();
    expect(await offer(action).count()).toBe(0);
    const owner = { kind: 'page', id: shown.pageId };
    const selection = { owner, instancePath: [shown.nodeId], nodeId: 'method', partId: 'method', itemPath: ['mail'] };
    await page.evaluate(
      ([st, sel, pg]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel, pageId: pg }),
      [shown.s, selection, shown.pageId] as const
    );
    await emailKind('[data-field="link"]').selectOption('email');
    await offer('[data-field="link"]').waitFor();
  });

  it('opens Site details from a list row’s note, as for sample opening hours before a local business is chosen', async () => {
    const shown = contactDetails();
    const hours = detailPlaces(shown.s).find((p) => p.node.id === shown.nodeId && p.detail === 'openingHours' && p.itemId);
    if (!hours?.itemId) throw new Error('Contact details shows no sample opening hours');
    await show(shown);
    await page.locator(`#list-head-${hours.itemId}`).click();
    const row = page.getByText('Shows sample opening hours.', { exact: false }).first();
    await row.waitFor();
    expect(await row.textContent()).toBe(
      "Shows sample opening hours. Set Published by to Local business in Site details to add the site's opening hours."
    );
    await row.getByRole('button', { name: 'Site details' }).click();
    // No local business yet, so no Opening hours field: Published by, which the note says to set.
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-identity-kind' });
  });

  it('opens Site details at Opening hours from a row’s note once the publisher is a local business', async () => {
    const shown = contactDetails();
    shown.s.site.identity = { ...shown.s.site.identity, kind: 'LocalBusiness' };
    const hours = detailPlaces(shown.s).find((p) => p.node.id === shown.nodeId && p.detail === 'openingHours' && p.itemId);
    if (!hours?.itemId) throw new Error('Contact details shows no sample opening hours');
    await show(shown);
    await page.locator(`#list-head-${hours.itemId}`).click();
    const row = page.getByText('Shows sample opening hours.', { exact: false }).first();
    await row.waitFor();
    expect(await row.textContent()).toBe("Shows sample opening hours. The site's opening hours in Site details replace them.");
    await row.getByRole('button', { name: 'Site details' }).click();
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-identity-hours' });
  });

  /** The business starter's Contact details, with the contact method showing the sample email selected on its own. */
  const emailMethod = (detail: 'email' | 'telephone' = 'email') => {
    const shown = contactDetails();
    const place = detailPlaces(shown.s).find((p) => p.node.id === shown.nodeId && p.detail === detail && p.itemId && p.field === 'value');
    if (!place?.itemId) throw new Error(`Contact details shows no sample ${detail} method`);
    const node = shown.s.pages[shown.pageId].nodes[shown.nodeId] as InstanceNode;
    const def = shown.s.components[node.definitionId];
    const selection = {
      owner: { kind: 'page', id: shown.pageId },
      instancePath: [shown.nodeId],
      nodeId: def.parts.method.nodeId,
      partId: 'method',
      itemPath: [place.itemId]
    };
    const select = () =>
      page.evaluate(
        ([st, sel, pg]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel, pageId: pg }),
        [shown.s, selection, shown.pageId] as const
      );
    // The method as the placement comes to keep it, to give it content of its own.
    const item = () => {
      const items = structuredClone((node.props.items ?? def.properties.items.default) as ListItem[]);
      node.props.items = items as never;
      return items.find((x) => x.id === place.itemId)!;
    };
    return { item, select };
  };

  it('offers Site details under a selected contact method’s Value while it shows the sample (#6362)', async () => {
    const method = emailMethod();
    await method.select();
    const value = page.locator('[data-field="value"]');
    const offer = value.getByText('Shows a sample email address.', { exact: false });
    await offer.waitFor();
    expect(await offer.textContent()).toBe("Shows a sample email address. The site's email address in Site details replaces it.");
    // One note for the contact method, as its row in the section's list has.
    expect(await page.getByText('sample email address.', { exact: false }).count()).toBe(1);
    expect(await page.getByText('This contact method only').count()).toBe(1);
    await offer.getByRole('button', { name: 'Site details' }).click();
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-identity-email' });
  });

  it('says nothing of Site details under a contact method with an address of its own (#6362)', async () => {
    const method = emailMethod();
    Object.assign(method.item(), { value: 'visits@kloof.test', link: { type: 'email', target: 'visits@kloof.test' } });
    await method.select();
    await page.locator('[data-field="value"]').waitFor();
    expect(await page.getByText('sample email address.', { exact: false }).count()).toBe(0);
  });

  it('says it under Address for a contact method whose words are its own, over the sample link (#6362)', async () => {
    const method = emailMethod();
    method.item().value = 'Write to us';
    await method.select();
    const offer = page.locator('[data-field="link"]').getByText('Opens a sample email address.', { exact: false });
    await offer.waitFor();
    expect(await page.getByText('sample email address.', { exact: false }).count()).toBe(1);
  });

  it('offers Site details under a selected phone method, at the phone number’s field (#6362)', async () => {
    await emailMethod('telephone').select();
    const offer = page.locator('[data-field="value"]').getByText('Shows a sample telephone number.', { exact: false });
    await offer.getByRole('button', { name: 'Site details' }).click();
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-identity-telephone' });
  });

  it('says both under a page card’s link to the sample email address (#6362)', async () => {
    registerPacks(listThemes());
    const s: ProjectState = createStarterState('business', 'Test Studio', false);
    const def = s.components[installComponent(s, 'content.pages')];
    // A design whose whole card repeats, so one card's link and words are set from the card.
    def.parts.card = { ...def.parts.card, list: 'items' };
    const node = makeInstance(def) as InstanceNode;
    node.props.items = [{ id: 'i_write', pageLink: { type: 'email', target: SAMPLE_CONTACT.email }, title: 'Write to us' }] as never;
    const home = s.pages[s.site.homePageId];
    home.nodes[node.id] = node;
    home.rootIds.unshift(node.id);
    await page.evaluate(
      ([st, sel, pg]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel, pageId: pg }),
      [
        s,
        {
          owner: { kind: 'page', id: home.id },
          instancePath: [node.id],
          nodeId: def.parts.card.nodeId,
          partId: 'card',
          itemPath: ['i_write']
        },
        home.id
      ] as const
    );
    const link = page.locator('[data-field="pageLink"]');
    await link.getByText('This card links outside the site’s pages', { exact: false }).waitFor();
    await link.getByRole('button', { name: 'Site details' }).waitFor();
  });

  it('opens Site details from the footer’s tagline while it shows the site’s description', async () => {
    registerPacks(listThemes());
    const s: ProjectState = createStarterState('business', 'Test Studio', false);
    const [footer] = taglinePlacements(s);
    if (!footer) throw new Error('The business starter’s footer has no tagline');
    s.site.description = 'Fresh bread every morning.';
    footer.node.props[TAGLINE_PROP] = s.site.description;
    await page.evaluate(([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel }), [
      s,
      { owner: { kind: 'shell', id: 'footer' }, instancePath: [], nodeId: footer.node.id }
    ] as const);
    const tagline = page.getByText('Shows the site’s description, so changing it in', { exact: false }).first();
    await tagline.waitFor();
    expect(await tagline.textContent()).toBe('Shows the site’s description, so changing it in Site details changes this too.');
    await tagline.getByRole('button', { name: 'Site details' }).click();
    await expect.poll(where).toMatchObject({ leftTab: 'site', group: 'details', toasts: [], focused: 'site-description' });
  });

  it('goes from Telephone to the call button with its own number, and says so beside the field (#6856)', async () => {
    const { s, pageId, nodeId } = contactDetails();
    const node = s.pages[pageId].nodes[nodeId] as InstanceNode;
    node.props.actionLabel = 'Call to book';
    node.props.actionLink = { type: 'tel', target: '+27215550146' };
    s.site.identity = { ...s.site.identity, telephone: '+27 21 555 0157' };
    await page.evaluate(
      ([st, pg]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, {
          pageId: pg,
          leftTab: 'site',
          workspace: 'site',
          siteSettingsGroup: 'details'
        }),
      [s, s.site.homePageId] as const
    );
    const telephone = page.locator('#site-identity-telephone');
    await telephone.waitFor();
    const hint = page.locator('.own-links');
    const title = s.pages[pageId].title;
    const says = `“Call to book” on “${title}” dials +27215550146. Changing Telephone here won’t change that link.`;
    expect(await hint.textContent()).toBe(says);
    const foot = page.locator('.field-hint', { has: hint });
    const described = async () => (await telephone.getAttribute('aria-describedby'))!.split(' ');
    expect(await described()).toContain(await foot.getAttribute('id'));
    // A number the field can't take leaves the note and its shortcut where they are.
    await telephone.fill('call us');
    await telephone.blur();
    await page.getByText('is not a telephone number', { exact: false }).first().waitFor();
    expect(await hint.textContent()).toBe(says);
    expect(await described()).toContain(await foot.getAttribute('id'));
    await hint.getByRole('button', { name: `“Call to book” on “${title}”` }).click();
    const selected = () => page.evaluate(() => (globalThis as unknown as { chosen: () => { pageId: string; nodeId?: string } }).chosen());
    await expect.poll(selected).toEqual({ pageId, nodeId });
    // It lands in the link's own field.
    await expect.poll(() => page.locator('[data-field="actionLink"]:focus-within').count()).toBe(1);
  });

  it('leaves the words plain where Site details is closed to the author, in Content mode', async () => {
    const shown = contactDetails();
    shown.s.manifest = { ...shown.s.manifest, editingMode: 'content' };
    await show(shown);
    await note().waitFor();
    expect(await note().textContent()).toContain('in Site details replaces it.');
    expect(await note().getByRole('button').count()).toBe(0);
  });

  it('links each form service the setup names to its own site, opened in the browser', async () => {
    await show(contactForm('endpoint'));
    const setup = page.getByText('A website can’t send email by itself', { exact: false }).first();
    await setup.waitFor();
    expect(await setup.getByRole('button').allInnerTexts()).toEqual(['Formspree', 'Basin']);
    await setup.getByRole('button', { name: 'Formspree' }).click();
    await setup.getByRole('button', { name: 'Basin' }).click();
    await expect.poll(opened).toEqual(['https://formspree.io', 'https://usebasin.com']);
    expect(await setup.textContent()).toBe(FORM_SERVICES.endpoint.setup);
  });

  it('links Web3Forms from its access key’s setup', async () => {
    await show(contactForm('web3forms'));
    const setup = page.getByText('Enter the email address messages should go to at', { exact: false }).first();
    await setup.waitFor();
    expect(await setup.getByRole('button').allInnerTexts()).toEqual(['Web3Forms']);
    await setup.getByRole('button', { name: 'Web3Forms' }).click();
    await expect.poll(opened).toEqual(['https://web3forms.com']);
    expect(await setup.textContent()).toBe(FORM_SERVICES.web3forms.setup);
  });
});
