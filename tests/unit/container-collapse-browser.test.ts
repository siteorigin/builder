/**
 * A query container its row, stack or grid squeezes to nothing (#6920), in a real browser: what Project health's Give it
 * room changes gives the box its width on the exported page, at a desktop and a phone width, and the button makes it as
 * one change its receipt takes back.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState, ResponsiveStyles } from '@shared/types';
import { pageNodeClass } from '@shared/component-names';
import { applyOperations } from '@pipeline/apply';
import { containerCollapseFix } from '@pipeline/container-collapse';
import { validateState } from '@pipeline/validate';
import { STYLES_DIR, generateProject } from '@generator/index';
import { removeRendered, serverHtml } from './generated-site';
import { containerSite } from './container-queries';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://container-collapse.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** Home's columns in a box laid out as given, with the wide column squeezed by it. */
function squeezed(around: ResponsiveStyles, beside = '100px'): ProjectState {
  const { s } = containerSite();
  const nodes = s.pages[s.site.homePageId].nodes;
  nodes.n_grid.styles = around;
  nodes.n_main.styles = { base: { layout: 'stack', containerType: 'inline-size' } };
  (nodes.n_side as ElementNode).styles = { base: { layout: 'stack', width: beside } };
  return s;
}
const warnings = (s: ProjectState) => validateState(s).filter((d) => d.code === 'CONTAINER_COLLAPSE');
const given = (s: ProjectState) => applyOperations(s, containerCollapseFix(s, warnings(s)[0])!).state;

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  "import { applyOperations } from '@pipeline/apply';",
  "import { validateState } from '@pipeline/validate';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'let revision = 1; let state = window.__project; const was = state;',
  "const snapshot = () => ({ state, revision, workspaceKey: 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: validateState(state).filter((d) => d.code === 'CONTAINER_COLLAPSE') });",
  'const send = () => flushSync(() => useStore.setState({ snapshot: snapshot() }));',
  'window.__applied = [];',
  "window.__apply = async (batch) => { window.__applied.push(batch); const r = applyOperations(state, batch.operations); state = r.state; revision++; setTimeout(send); return { ok: true, revision, entryId: 'e1', results: [] }; };",
  'window.__undo = async (id) => { window.__undone = id; state = was; revision++; setTimeout(send); return { ok: true, revision }; };',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], snapshot: snapshot() }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/** The preload bridge: an edit and its Undo are made in the page, and every other call answers nothing. */
const BRIDGE = `
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => any()
  });
  const project = new Proxy({}, {
    get: (_, key) => key === 'apply' ? (batch) => window.__apply(batch) : key === 'undoEntry' ? (id) => window.__undo(id) : key === 'snapshot' ? async () => null : any()
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any()) });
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
        name: 'container-collapse',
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

describe.skipIf(!browserInstalled)('a squeezed query container in a browser (#6920)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: Awaited<ReturnType<typeof bundle>> | undefined;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    removeRendered();
  });

  /** The box's width on the exported Home at one screen width, and how far its columns reach past the screen. */
  const measured = async (s: ProjectState, width: number) => {
    const files = generateProject(s);
    const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)];
    const html = await serverHtml(files, 'container-collapse-');
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${css.join('\n')}</style><body>${html}</body>`);
    const box = (await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(`.${pageNodeClass('n_main')}`)});
      const right = Math.max(...[...el.parentElement.children].map((c) => c.getBoundingClientRect().right));
      return { width: el.getBoundingClientRect().width, past: right - innerWidth, type: getComputedStyle(el).containerType };
    })()`)) as { width: number; past: number; type: string };
    await page.close();
    return box;
  };

  it.each<[string, ResponsiveStyles, string?]>([
    ['a row', { base: { layout: 'row' } }],
    ['a row beside a box that fills it', { base: { layout: 'row' } }, 'fill'],
    ['a row that fits its content', { base: { layout: 'row', width: 'fit' } }],
    ['a stack', { base: { layout: 'stack', align: 'center' } }],
    [
      'a grid',
      {
        base: { layout: 'grid' },
        phone: { gridTemplate: 'auto 1fr' },
        tablet: { gridTemplate: 'auto 1fr' },
        desktop: { gridTemplate: 'auto 1fr' }
      }
    ]
  ])('has room in %s once it is given', async (_name, around, beside) => {
    const s = squeezed(around, beside);
    const fixed = given(s);
    expect(warnings(fixed)).toEqual([]);
    for (const [width, least] of [
      [1280, 150],
      [360, 85]
    ]) {
      expect((await measured(s, width)).width).toBeLessThan(1);
      const box = await measured(fixed, width);
      expect(box.width).toBeGreaterThan(least);
      expect(box.past).toBeLessThanOrEqual(0);
      expect(box.type).toBe('inline-size');
    }
  });

  it('needs none in an auto column no share takes the room from', async () => {
    const s = squeezed({ base: { layout: 'grid' }, phone: { gridTemplate: 'auto 160px' }, desktop: { gridTemplate: 'auto 160px' } });
    expect(containerCollapseFix(s, warnings(s)[0])).toBeNull();
    expect((await measured(s, 360)).width).toBeGreaterThan(100);
  });

  const errors: string[] = [];
  /** Project health open on a project whose edits and Undo are made in the page. */
  const health = async (state: ProjectState) => {
    built ??= await bundle();
    const { script, styles } = built;
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    errors.length = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    return page;
  };
  type Batch = { operations: { nodeId: string; scope: string; property: string; value: unknown }[]; expectedRevision?: number };
  const applied = (page: Page) => page.evaluate('window.__applied') as Promise<Batch[]>;

  it('is given it from its row in Project health, as one change Undo takes back', async () => {
    const page = await health(squeezed({ base: { layout: 'stack' }, tablet: { layout: 'row' }, desktop: { layout: 'row' } }));
    const row = page.locator('.health-row', { hasText: 'can squeeze down until its text has no room' });
    const give = row.getByRole('button', { name: 'Give it room' });
    await give.waitFor();
    await expect.poll(() => row.getByRole('button', { name: 'Show on page' }).count()).toBe(1);
    await give.click();
    await expect.poll(() => row.count()).toBe(0);
    const [batch, ...more] = await applied(page);
    expect(more).toEqual([]);
    expect(batch.expectedRevision).toBe(1);
    expect(batch.operations.map((o) => [o.nodeId, o.scope, o.property, o.value])).toEqual([
      ['n_main', 'tablet', 'flexGrow', 1],
      ['n_main', 'desktop', 'flexGrow', 1],
      ['n_main', 'tablet', 'width', 'min(12rem, 40cqi)'],
      ['n_main', 'desktop', 'width', 'min(12rem, 40cqi)']
    ]);
    const receipt = page.locator('.health-receipt-text', { hasText: 'The box now takes the room around it.' });
    await receipt.waitFor();
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    await give.waitFor();
    expect(await page.evaluate('window.__undone')).toBe('e1');
    await expect.poll(() => row.locator('button:focus').count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  it('is given it with the others its row lists, leaving a locked one', async () => {
    const boxes = (locked: boolean) => {
      const s = squeezed({ base: { layout: 'row' } });
      const { nodes } = s.pages[s.site.homePageId];
      nodes.n_side.styles = { base: { layout: 'stack', containerType: 'inline-size' } };
      if (locked) nodes.n_side.locked = true;
      return s;
    };
    for (const [locked, ids, left, said] of [
      [false, ['n_main', 'n_side'], 0, '2 boxes now take the room around them.'],
      [true, ['n_main'], 1, 'The box now takes the room around it.']
    ] as const) {
      const page = await health(boxes(locked));
      const row = page.locator('.health-row', { hasText: 'can squeeze down until its text has no room' });
      await row.getByRole('button', { name: 'Give them room' }).click();
      await page.locator('.health-receipt-text', { hasText: said }).waitFor();
      await expect.poll(() => row.count()).toBe(left);
      expect((await applied(page)).map((b) => b.operations.map((o) => o.nodeId))).toEqual([ids.flatMap((id) => [id, id])]);
      expect(await row.getByRole('button', { name: /^Give/ }).count()).toBe(0);
      expect(errors).toEqual([]);
      await page.close();
    }
  });
});
