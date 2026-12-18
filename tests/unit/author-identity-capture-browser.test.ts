/**
 * Design captures of the site's authors as the editor shows them (#4331, #6847): the Authors directory, one author's
 * profile, and a post's byline in the Inspector with its co-author picker, so the three can be judged together.
 * Opt-in: it runs only with DESIGN_CAPTURE_DIR set, and writes one PNG per state and appearance there
 * (`<state>--<appearance>.png`). It never runs in CI.
 *
 *   DESIGN_CAPTURE_DIR=/abs/dir npx vitest run --project browser tests/unit/author-identity-capture-browser.test.ts
 *   DESIGN_CAPTURE_ONLY=directory,byline-picker narrows it to some states.
 *
 * Everything is the real editor with the app's styles: the dialog, the writer and the Inspector it draws its details
 * into, over a store holding the project as main would send it. Portraits are Foundation's own sample people, served
 * as the preview server would serve the library's files.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const OUT = process.env.DESIGN_CAPTURE_DIR ?? '';
const ONLY = (process.env.DESIGN_CAPTURE_ONLY ?? '').split(',').filter(Boolean);
const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://author-identity-capture.test';
const DEV = `${SITE}/dev`;
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const PEOPLE = resolve('resources/packs/foundation/media');

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  // Styles the editor always has: the Inspector's (its image card among them) and Content's, whose rows the directory's are.
  `import ${renderer('panels/Inspector.css')};`,
  `import ${renderer('panels/PostsPanel.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AuthorsManager } from ${renderer('panels/AuthorsManager')};`,
  `import { PostWriter } from ${renderer('panels/PostWriter')};`,
  `import { PostInspectorHost } from ${renderer('lib/post-inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'const scene = window.__scene;',
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', pageId: state.site.homePageId, selection: null,",
  `  runtime: { state: 'ready', url: ${JSON.stringify(DEV)} },`,
  "  snapshot: { workspaceKey: 'w1', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null },",
  "  leftTab: 'posts', post: { collectionId: 'journal', entryId: scene.entryId ?? 'en_kitchen' }, postView: 'write'",
  '}));',
  // The writer at the workspace's width, and the Inspector it draws the post's details into at the dock's.
  'const Writer = () => h("div", { className: "capture-shell" },',
  '  h("div", { id: "writer", className: "capture-writer" }, h(PostWriter, { hidden: false })),',
  '  h("aside", { id: "editor-dock", className: "dock capture-dock", "aria-label": "Right panel" },',
  '    h("div", { id: "dock-panel-inspect", className: "dock-panel", role: "region", "aria-label": "Inspector" },',
  '      h("div", { className: "col-head" }, h("h2", { className: "col-title" }, "Inspector")),',
  '      h(PostInspectorHost))));',
  "const root = createRoot(document.getElementById('root'));",
  "flushSync(() => root.render(scene.view === 'byline' ? h(Writer) : h(AuthorsManager, { start: scene.start ?? undefined, onClose: () => {} })));"
].join('\n');

/** The preload bridge: every call answers nothing, as a main process with nothing to say would. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

const SHELL_CSS = `
  .capture-shell { display: flex; height: 100vh; }
  .capture-writer { flex: 1; min-width: 0; overflow: auto; }
  .capture-dock { width: 332px; flex: none; display: flex; flex-direction: column; min-height: 0; background: var(--panel); border-inline-start: 1px solid var(--border); }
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
        name: 'author-identity-capture',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** A sample person from Foundation's media, as a library picture. */
const portrait = (id: string, person: number): AssetRecord =>
  ({
    id,
    name: `Portrait ${person}`,
    file: `static/assets/person-${person}.webp`,
    mime: 'image/webp',
    bytes: 90_000,
    width: 1024,
    height: 1280,
    hash: `hash-${id}`,
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  }) as AssetRecord;

const HANNAH = 'au_hannah1';
const FAYE = 'au_faye1';
const SAM = 'au_sam1';
const THEO = 'au_theo1';
const MARIA = 'au_maria1';
const JO = 'au_jo1';
const PRIYA = 'au_priya1';
const HANNAH2 = 'au_hannah2';

const KITCHEN = 'Three questions to ask before you plan a kitchen';

/**
 * The journal of a small interiors studio: three authors with portraits and a retired guest writer, and a post
 * crediting the photographer's profile and Hannah's name written out for that post alone, as the issue found it.
 * `stress` adds a long name with no portrait, an author with no role, a second retired author with a long name and role,
 * a second Hannah Wells (another person, the same name), and a post whose byline holds every kind of credit, a long one
 * and one whose author has left the directory among them.
 */
function site(stress = false): ProjectState {
  const ops = [
    { type: 'asset.add', asset: portrait('a_hannah', 1) },
    { type: 'asset.add', asset: portrait('a_sam', 2) },
    { type: 'asset.add', asset: portrait('a_faye', 3) },
    { type: 'collection.create', collectionId: 'journal', name: 'Journal' },
    {
      type: 'author.create',
      authorId: HANNAH,
      name: 'Hannah Wells',
      role: 'Editor',
      bio: 'Hannah covers home renovation and the stories behind the houses of Bristol.',
      avatar: 'a_hannah',
      url: 'https://hannahwells.studio',
      sameAs: ['https://www.instagram.com/hannahwells.studio', 'https://bsky.app/profile/hannahwells.studio']
    },
    { type: 'author.create', authorId: FAYE, name: 'Faye Arendse', role: 'Photographer', avatar: 'a_faye' },
    { type: 'author.create', authorId: SAM, name: 'Sam Okafor', role: 'Interiors editor', avatar: 'a_sam' },
    {
      type: 'author.create',
      authorId: THEO,
      name: 'Theo Jacobs',
      role: 'Guest writer',
      bio: 'Theo wrote our first series on salvaged materials.',
      retired: true
    },
    ...(stress
      ? [
          {
            type: 'author.create',
            authorId: MARIA,
            name: 'Maria-Christina Vandenberghe-Okonkwo',
            role: 'Contributing editor for architecture and interiors'
          },
          { type: 'author.create', authorId: JO, name: 'Jo' },
          {
            type: 'author.create',
            authorId: PRIYA,
            name: 'Priya Raman-Chandrasekhar Fitzgerald-Montgomery',
            role: 'Columnist and former editor of the weekend interiors and gardens supplement',
            retired: true
          },
          { type: 'author.create', authorId: HANNAH2, name: 'Hannah Wells', role: 'Garden writer' }
        ]
      : []),
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_kitchen',
      title: KITCHEN,
      authors: [{ authorId: FAYE }, { credit: 'Hannah Wells' }]
    },
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_porch',
      title: 'A porch for every season',
      authors: [{ authorId: FAYE }]
    },
    ...(stress
      ? [
          {
            type: 'entry.create',
            collectionId: 'journal',
            entryId: 'en_salvage',
            title: 'Salvage yards worth the drive',
            authors: [
              { authorId: MARIA },
              { authorId: HANNAH },
              { authorId: THEO },
              { credit: 'The Bristol Kitchen Collective and friends' }
            ]
          }
        ]
      : [])
  ] as EditOperation[];
  const state = applyOperations(createStarterState('blank', 'Hearth & Home', false), ops).state;
  if (stress) {
    // A byline naming an author since taken out of the directory by hand: kept, and marked.
    const salvage = state.collections.journal.entries.en_salvage;
    salvage.authors = [...(salvage.authors ?? []), { authorId: 'au_gone1' }];
  }
  return state;
}

interface Scene {
  name: string;
  view: 'authors' | 'byline';
  stress?: boolean;
  /** For the dialog: the author it opens at, rather than the directory. */
  start?: { authorId: string };
  /** For the byline: the post the writer shows. */
  entryId?: string;
  set?: (p: Page) => Promise<unknown>;
  /** What must be on screen before the scene is set up. */
  ready: string;
  /** What must be on screen as the capture is taken, once it is set up: `ready`, unless it says otherwise. */
  shows?: string;
}

const byline = (p: Page) => p.getByRole('combobox', { name: 'Byline' });

const SCENES: Scene[] = [
  { name: 'directory', view: 'authors', ready: '.author-row >> nth=3' },
  { name: 'directory-stress', view: 'authors', stress: true, ready: '.author-row >> nth=6' },
  { name: 'directory-empty', view: 'authors', ready: '.authors-empty' },
  { name: 'profile', view: 'authors', start: { authorId: HANNAH }, ready: 'text=Profiles elsewhere' },
  { name: 'profile-retired', view: 'authors', start: { authorId: THEO }, ready: 'text=Profiles elsewhere' },
  {
    name: 'profile-long',
    view: 'authors',
    stress: true,
    start: { authorId: MARIA },
    ready: 'text=Profiles elsewhere'
  },
  {
    name: 'profile-new',
    view: 'authors',
    ready: '.author-row >> nth=3',
    shows: 'role=button[name="Add author"]',
    set: async (p) => {
      await p.getByRole('button', { name: 'New author' }).click();
      await p.getByLabel('Name', { exact: true }).fill('Priya Raman');
      await p.getByLabel('Role').fill('Columnist');
    }
  },
  { name: 'byline', view: 'byline', ready: '.byline-credit >> nth=1' },
  {
    name: 'byline-picker',
    view: 'byline',
    ready: '.byline-credit >> nth=1',
    shows: '.byline-options:not([hidden])',
    set: async (p) => {
      await byline(p).focus();
      await p.locator('.byline-options:not([hidden])').waitFor();
    }
  },
  {
    name: 'byline-typing',
    view: 'byline',
    ready: '.byline-credit >> nth=1',
    shows: '.byline-options:not([hidden])',
    set: async (p) => {
      await byline(p).fill('Hann');
      await p.locator('.byline-options:not([hidden])').waitFor();
    }
  },
  {
    // The name of an author the byline credits already, typed again: writing it out or adding an author by it each says
    // what it would do.
    name: 'byline-typing-linked',
    view: 'byline',
    ready: '.byline-credit >> nth=1',
    shows: '.byline-options:not([hidden])',
    set: async (p) => {
      await byline(p).fill('Faye Arendse');
      await p.locator('.byline-options:not([hidden])').waitFor();
    }
  },
  {
    // Everyone offered at once: two people named Hannah Wells, the longest role, and the second Hannah (initials, no
    // portrait) the selected choice.
    name: 'byline-picker-stress',
    view: 'byline',
    stress: true,
    ready: '.byline-credit >> nth=1',
    shows: '.byline-option.active >> nth=0',
    set: async (p) => {
      await byline(p).focus();
      await p.locator('.byline-options:not([hidden])').waitFor();
      await byline(p).press('ArrowDown');
    }
  },
  { name: 'byline-stress', view: 'byline', stress: true, entryId: 'en_salvage', ready: '.byline-credit >> nth=4' },
  {
    // A name written out in the byline typed again: no second written credit is offered, and a new author by it says it
    // is a separate credit.
    name: 'byline-typing-written',
    view: 'byline',
    stress: true,
    entryId: 'en_salvage',
    ready: '.byline-credit >> nth=4',
    shows: '.byline-options:not([hidden])',
    set: async (p) => {
      await byline(p).fill('The Bristol Kitchen Collective and friends');
      await p.locator('.byline-options:not([hidden])').waitFor();
    }
  }
];
const APPEARANCES = ['light', 'dark'] as const;

/** Pictures still on their way, or that failed to draw: no capture is taken of a portrait that has not arrived. */
const undrawnPictures = (p: Page) =>
  p.evaluate<number>("[...document.querySelectorAll('img[src]')].filter((i) => !i.complete || !i.naturalWidth).length");

describe.skipIf(!OUT || !browserInstalled)('design captures of the site’s authors', { timeout: 900_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const json = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c');
  const people = Object.fromEntries([1, 2, 3].map((n) => [`person-${n}.webp`, readFileSync(resolve(PEOPLE, `person-${n}.webp`))]));

  beforeAll(async () => {
    mkdirSync(OUT, { recursive: true });
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it('captures every state in both appearances', async () => {
    const scenes = SCENES.filter((s) => !ONLY.length || ONLY.includes(s.name));
    const written: string[] = [];
    for (const appearance of APPEARANCES) {
      for (const scene of scenes) {
        const project = scene.name === 'directory-empty' ? createStarterState('blank', 'Hearth & Home', false) : site(scene.stress);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 900 },
          deviceScaleFactor: 2,
          reducedMotion: 'reduce'
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.route(`${SITE}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
          if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
          if (path.startsWith('/dev/')) {
            const file = path.split('/').at(-1)!;
            return Object.hasOwn(people, file)
              ? route.fulfill({ contentType: 'image/webp', body: people[file] })
              : route.fulfill({ status: 404, body: '' });
          }
          const given = [`window.__project = ${json(project)};`, `window.__scene = ${json(scene)};`].join('');
          return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>${SHELL_CSS}</style><body style="margin:0;background:var(--bg)"><div id="root"></div><script>${BRIDGE}${given}</script><script src="/app.js"></script></body></html>`
          });
        });
        await page.goto(`${SITE}/`);
        if (scene.view === 'byline') {
          // The post's details, closed for each post it opens on, opened as an author opens them.
          await page.locator('#dock-panel-inspect .post-details:not(.post-seo, .post-translations) .section-head').first().click();
          await byline(page).waitFor({ state: 'visible' });
        } else await page.getByRole('dialog').waitFor();
        await page.locator(scene.ready).first().waitFor();
        await page.evaluate('document.fonts.ready.then(() => true)');
        await scene.set?.(page);
        // The pointer leaves the surface, so no control shows a hover it was left on by the last click.
        await page.mouse.move(2, 2);
        await expect.poll(() => undrawnPictures(page), { timeout: 10_000 }).toBe(0);
        await page.waitForTimeout(250);
        // Checked again after the settle: what was seeded is what is on screen as it is captured.
        await page
          .locator(scene.shows ?? scene.ready)
          .first()
          .waitFor({ timeout: 2_000 });
        const file = resolve(OUT, `${scene.name}--${appearance}.png`);
        const viewport = page.viewportSize()!;
        if (scene.view === 'byline') {
          const field = page.locator('.post-byline');
          await field.scrollIntoViewIfNeeded();
          await page.evaluate(
            "(() => { const f = document.querySelector('.post-byline'); const body = f.closest('.panel-body'); if (body) body.scrollTop += f.getBoundingClientRect().top - 200; })()"
          );
          await page.waitForTimeout(150);
          const dock = await page.locator('#editor-dock').boundingBox();
          const box = await field.boundingBox();
          const options = page.locator('.byline-options:not([hidden])');
          const list = (await options.count()) ? await options.boundingBox() : null;
          if (!dock || !box) throw new Error(`${scene.name}: the byline did not draw`);
          // From the field's own label: nothing of the fields above it, cut through, at the edge.
          const top = Math.max(0, box.y - 12);
          const bottom = Math.min(viewport.height, Math.max(box.y + box.height, list ? list.y + list.height : 0) + 24);
          await page.screenshot({ path: file, clip: { x: dock.x, y: top, width: dock.width, height: bottom - top } });
        } else {
          const box = await page.getByRole('dialog').boundingBox();
          if (!box) throw new Error(`${scene.name}: the dialog did not draw`);
          const x = Math.max(0, box.x - 12);
          const y = Math.max(0, box.y - 12);
          await page.screenshot({
            path: file,
            clip: { x, y, width: Math.min(viewport.width - x, box.width + 24), height: Math.min(viewport.height - y, box.height + 24) }
          });
        }
        expect(errors, `${scene.name} ${appearance}`).toEqual([]);
        await context.close();
        written.push(file);
      }
    }
    // Counted, never trusted: every capture is on disk and has something in it.
    for (const f of written) expect(statSync(f).size, f).toBeGreaterThan(10_000);
    expect(readdirSync(OUT).filter((f) => f.endsWith('.png')).length).toBeGreaterThanOrEqual(written.length);
  });
});
