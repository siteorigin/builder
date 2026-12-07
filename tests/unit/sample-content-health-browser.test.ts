/**
 * Sample content in Project health, in a real browser (#1640, #1782): listed apart from the warnings, by place, each
 * finding leads to its field and can be kept as it is, which this project's workspace state remembers for that finding
 * alone, with an Undo; a read-only project offers no keeping.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { uncheckedAltMessage, validateState } from '@pipeline/validate';
import { ASSET_ALT_UNCHECKED } from '@shared/asset-alt';
import { keptSampleKey } from '@pipeline/sample-content';
import { sampleDiagnostics, sampleGroups } from '../../src/renderer/src/lib/sample-review';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://sample-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'const snapshot = (diagnostics) => ({ state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics, ...(window.__readOnly ? { readOnly: { reason: "Another copy has it open." } } : {}) });',
  // Opened at a section when a test asks, as the Export dialog's line opens it at its warnings (#4050).
  "flushSync(() => useStore.setState({ screen: 'editor', modal: window.__section ? { kind: 'health', section: window.__section } : { kind: 'health' }, keptSampleContent: [], snapshot: snapshot(window.__diagnostics) }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));",
  // The project as main sends it again, without what was kept.
  'window.__send = (diagnostics) => flushSync(() => useStore.setState({ snapshot: snapshot(diagnostics) }));',
  'window.__kept = () => useStore.getState().keptSampleContent;',
  'window.__where = () => [useStore.getState().modal, useStore.getState().leftTab];'
].join('\n');

/** The preload bridge: every call answers nothing, and each workspace state saved is recorded on window.__saved. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__saved = [];
  const project = new Proxy({}, { get: (_, key) => (key === 'saveLocalState' ? async (state, key) => void window.__saved.push([state, key]) : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'sample-health',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('sample content in Project health (#1640)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const found = validateState(state).filter((d) => d.code.startsWith('SAMPLE_'));
  // The starter's sample contact details (#1633), which Project health lists beside them with their own choices.
  const contacts = sampleDiagnostics(sampleGroups(state), []);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (readOnly = false, { section, diagnostics = found }: { section?: string; diagnostics?: object[] } = {}) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__diagnostics = ${json(diagnostics)}; window.__readOnly = ${readOnly}; window.__section = ${json(section ?? null)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('[data-group="review"] .health-row').first().waitFor();
  };

  const warnings = () => page.locator('[data-group="warnings"] .health-row');
  // An unpublished starter's sample contact details are review before publishing, as the status bar counts them (#4080).
  const review = () => page.locator('[data-group="review"] .health-row');
  // Sample content is listed apart from the warnings, by place and section (#1782).
  const panel = () => page.locator('[data-group="samples"]');
  const items = () => panel().locator('.health-row');
  const row = (text: string) => items().filter({ hasText: text });
  const toggle = (place: string) => panel().locator('.sample-area-toggle', { hasText: place });

  it('lists each finding apart from the warnings, with the way to its field and a way to keep it, and remembers the one kept', async () => {
    await open();
    expect(contacts.map((d) => d.code)).toEqual(['SAMPLE_CONTACT', 'SAMPLE_CONTACT', 'SAMPLE_CONTACT']);
    // The starter's contact details are review before publishing, not warnings; its sample content is counted under its own heading.
    expect(await review().count()).toBe(contacts.length);
    expect(await items().count()).toBe(found.length);
    expect(await panel().locator('h3').textContent()).toBe(`Sample content ${found.length}`);
    // So many places are folded to their names and counts, each item still offering a way to keep it.
    expect(await panel().locator('.sample-keep').count()).toBe(found.length);
    expect(await page.getByRole('button', { name: 'Keep as is' }).count()).toBe(0);
    expect(await toggle('Home page').getAttribute('aria-expanded')).toBe('false');
    await toggle('Home page').click();
    await toggle('Site settings').click();
    expect(await toggle('Home page').getAttribute('aria-expanded')).toBe('true');
    const heading = 'Calm, considered spaces for everyday life';
    const kept = found.find((d) => d.message.includes(heading))!;
    await expect.poll(() => row(heading).getByRole('button').allTextContents()).toEqual(['Go to field', ' Fix with AI', 'Keep as is']);
    expect(await row(heading).locator('.sample-what').textContent()).toBe('Heading');
    expect(await row('Site description').getByRole('button').allTextContents()).toEqual([
      'Go to Default search description',
      ' Fix with AI',
      'Keep as is'
    ]);
    await row(heading).getByRole('button', { name: 'Keep as is' }).click();
    expect(await page.evaluate('window.__saved')).toEqual([[{ keptSampleContent: [keptSampleKey(kept)] }, 'w1']]);
    expect(await page.evaluate('window.__kept()')).toEqual([keptSampleKey(kept)]);
    // What was kept, and what is left, is said in the footer with a way to take it back (the receipt shown: each kind
    // keeps its own live region mounted, empty until it has something to say).
    await expect
      .poll(() => page.locator('.health-receipt-item:not(.empty) .health-receipt-text').textContent())
      .toBe(`Kept “Calm, considered spaces for everyday…” as it is. ${found.length - 1} sample items left.`);
    // Main sends the project again without it: its row goes, the others stay.
    await page.evaluate(`window.__send(${json(found.filter((d) => d !== kept))})`);
    await expect.poll(() => items().count()).toBe(found.length - 1);
    expect(await row(heading).count()).toBe(0);
    // Undo takes back exactly what that keep kept.
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    expect(await page.evaluate('window.__kept()')).toEqual([]);
    expect(await page.evaluate('window.__saved.at(-1)')).toEqual([{ keptSampleContent: [] }, 'w1']);
  });

  it('offers Site details for each contact detail the publisher has none of, and not once it has its own (#4114)', async () => {
    await open();
    const buttons = async () => Promise.all((await review().all()).map((r) => r.getByRole('button').allTextContents()));
    const choices = ['Go to Site details', 'Replace everywhere…', 'Keep it'];
    expect(await buttons()).toEqual([choices, choices, choices]);
    // The publisher gives an email of its own while the pages still show the sample: that row is as before.
    await page.evaluate(
      `window.__project = { ...window.__project, site: { ...window.__project.site, identity: { email: 'studio@example.org' } } }`
    );
    await page.evaluate(`window.__send(${json(found)})`);
    await expect.poll(buttons).toEqual([['Replace everywhere…', 'Keep it'], choices, choices]);
    await review().nth(1).getByRole('button', { name: 'Go to Site details' }).click();
    expect(await page.evaluate('window.__where()')).toEqual([null, 'site']);
  });

  it('opens a large file’s asset from its warning (#2173)', async () => {
    await open();
    await page.evaluate(
      `window.__project.assets.assets.a_tour = { id: 'a_tour', name: 'Tour', kind: 'video', mime: 'video/mp4', bytes: 11_200_000 }`
    );
    await page.evaluate(
      `window.__send(${json([{ severity: 'warning', code: 'ASSET_LARGE', message: 'Tour is 10.7 MB.', owner: { kind: 'asset', id: 'a_tour' } }])})`
    );
    const large = warnings().filter({ hasText: 'Tour is 10.7 MB.' });
    await expect.poll(() => large.getByRole('button').allTextContents()).toEqual(['Open in Assets']);
    await page.evaluate(`window.__shown = []; window.addEventListener('builder-show-asset', (e) => window.__shown.push(e.detail.assetId))`);
    await large.getByRole('button', { name: 'Open in Assets' }).click();
    expect(await page.evaluate('window.__shown')).toEqual(['a_tour']);
    expect(await page.evaluate('window.__where()')).toEqual([null, 'assets']);
  });

  it('notes an image whose AI-written alt text is unchecked, with its name first, and opens it in Assets (#4263)', async () => {
    await open();
    await page.evaluate(
      `window.__project.assets.assets.a_door = { id: 'a_door', name: 'Door', kind: 'image', mime: 'image/jpeg', bytes: 10, altSuggestion: 'A red door', altSuggestionUnchecked: true }`
    );
    const message = uncheckedAltMessage({ name: 'Door' });
    await page.evaluate(
      `window.__send(${json([{ severity: 'info', code: ASSET_ALT_UNCHECKED, message, owner: { kind: 'asset', id: 'a_door' } }])})`
    );
    const note = page.locator('[data-group="notes"] .health-row').filter({ hasText: message.slice('Door '.length) });
    await expect.poll(() => note.locator('strong').allTextContents()).toEqual(['Door']);
    expect(await note.getByRole('button').allTextContents()).toEqual(['Open in Assets']);
    await page.evaluate(`window.__shown = []; window.addEventListener('builder-show-asset', (e) => window.__shown.push(e.detail.assetId))`);
    await note.getByRole('button', { name: 'Open in Assets' }).click();
    expect(await page.evaluate('window.__shown')).toEqual(['a_door']);
    expect(await page.evaluate('window.__where()')).toEqual([null, 'assets']);
  });

  it('heads an entry’s findings with the entry, apart from the page above them, and sets a loose row apart from both (#2821)', async () => {
    await open();
    const withPosts = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_reading', title: 'Reading', route: '/reading/' },
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_digest',
        title: 'Monthly digest',
        publishedAt: '2026-11-02',
        draft: false
      },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_count', title: 'Workshop count', publishedAt: '2026-11-01', draft: true },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_digest', body: [`[Workshop count](/blog/workshop-count/)`] }
    ]).state;
    const posts = withPosts.collections.posts.settings.name;
    // The post's finding as validation words it, so a change to how it names the post is caught here.
    const entryLink = validateState(withPosts).filter((d) => d.code === 'LINK_TO_DRAFT');
    expect(entryLink.map((d) => d.owner)).toEqual([{ kind: 'entry', id: 'en_digest' }]);
    const draft = entryLink[0].message.slice(entryLink[0].message.indexOf(' goes to '));
    const diagnostics = [
      {
        severity: 'error',
        code: 'LINK_TO_DRAFT',
        message: `Reading: a link in the text${draft}`,
        owner: { kind: 'page', id: 'pg_reading' }
      },
      entryLink[0],
      // Collection checks name an entry the other way round; it is the same place.
      {
        severity: 'error',
        code: 'ROUTE_INVALID',
        message: `${posts}: “Monthly digest”: its slug is not one lowercase part of an address.`,
        owner: { kind: 'entry', id: 'en_digest' }
      },
      { severity: 'error', code: 'LINK_TO_DRAFT', message: `Header: a link${draft}`, owner: { kind: 'shell', id: 'header' } },
      { severity: 'error', code: 'LINK_TO_DRAFT', message: `Footer: a link${draft}`, owner: { kind: 'shell', id: 'footer' } }
    ];
    await page.evaluate(`window.__project = ${json(withPosts)}; window.__send(${json(diagnostics)})`);
    const problems = page.locator('[data-group="problems"] .health-list');
    const places = problems.locator(':scope > .health-place');
    await expect.poll(() => places.locator('h4').allTextContents()).toEqual(['Reading page', `Monthly digest (${posts})`]);
    // Each place holds only its own findings.
    expect(await places.nth(0).locator('.health-row .health-text').allTextContents()).toEqual([
      expect.stringMatching(/^A link in the text goes to Workshop count/)
    ]);
    expect(await places.nth(1).locator('.health-row .health-text').allTextContents()).toEqual([
      expect.stringMatching(/^“Workshop count” goes to Workshop count \(\/blog\/workshop-count\/\)/),
      expect.stringMatching(/^Its slug is not one lowercase part of an address\./)
    ]);
    // Findings about no one place stay in the list itself, the first below a heavier rule than the rows between them.
    const loose = problems.locator(':scope > .health-row');
    expect(await loose.locator('.health-text').allTextContents()).toEqual([
      expect.stringMatching(/^Header: /),
      expect.stringMatching(/^Footer: /)
    ]);
    expect(
      await page.evaluate(
        `[...document.querySelectorAll('[data-group="problems"] .health-list > .health-row')].map((r) => getComputedStyle(r).borderTopWidth)`
      )
    ).toEqual(['2px', '1px']);
  });

  it('opens at its warnings when the Export dialog asks, and at the summary while a problem is listed above them (#4050)', async () => {
    // Where focus is: the group whose heading has it, or the summary.
    const focused = () =>
      page.evaluate(
        `(() => { const el = document.activeElement; return el?.closest('[data-group]')?.getAttribute('data-group') ?? (el?.classList.contains('health-summary') ? 'summary' : (el?.tagName ?? null)); })()`
      );
    // A warning of the project's own: Home left blank beside the starter's other pages.
    const blank = {
      severity: 'warning',
      code: 'PAGE_EMPTY',
      message: 'Home: the page is blank.',
      owner: { kind: 'page', id: state.site.homePageId }
    };
    await open(false, { section: 'warnings', diagnostics: [...found, blank] });
    await expect.poll(focused).toBe('warnings');
    expect(await page.evaluate('document.activeElement?.tagName')).toBe('H3');
    // Each open starts its own list of page errors: this one's are read before it goes.
    expect(errors).toEqual([]);
    await page.context().close();
    // No warning left (the starter's contact details are review before publishing): the summary takes focus.
    await open(false, { section: 'warnings' });
    expect(await warnings().count()).toBe(0);
    await expect.poll(focused).toBe('summary');
    expect(errors).toEqual([]);
    await page.context().close();
    // A problem is listed above the warnings: the summary, which leads to both, takes focus instead.
    const problem = { severity: 'error', code: 'LINK_SECTION_MISSING', message: 'Home: a link goes to a section that was removed.' };
    await open(false, { section: 'warnings', diagnostics: [...found, blank, problem] });
    expect(await warnings().count()).toBe(1);
    await expect.poll(focused).toBe('summary');
  });

  it('offers no keeping in a project open read-only', async () => {
    await open(true);
    expect(await items().count()).toBe(found.length);
    expect(await panel().locator('.sample-keep').count()).toBe(0);
    expect(await panel().getByRole('button', { name: /^Keep/ }).count()).toBe(0);
    expect(await panel().locator('.health-note').textContent()).toContain('You can replace or keep them once the project is editable.');
  });
});
