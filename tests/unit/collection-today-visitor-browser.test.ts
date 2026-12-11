/**
 * Lists that compare a date with today (#2266), in a real headless browser, as the static site ships them: generated
 * and rendered on the server on one day, then hydrated on a visitor's later day without a mismatch, where they list
 * what that day lists, follow the date past midnight, and let visitors browse only the entries listed that day. Home
 * holds the next event but one (a loop over a query with an offset and a limit) and the past events, latest first (a
 * Team grid connected to the collection, which visitors browse).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, pageFile } from '@generator/index';
import { publishedState } from '@engine/published-state';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://events.test';
const GEN = '\0gen:';

/** Four events on the first four days of May 2026, and one not yet dated. */
function site(): ProjectState {
  let s = createStarterState('business', 'Riverside Club', false);
  const apply = (...ops: EditOperation[]) => {
    const r = applyOperations(s, ops);
    s = r.state;
    return r.results[0]?.nodeId as string;
  };
  apply({
    type: 'collection.create',
    collectionId: 'events',
    name: 'Events',
    kind: 'structured',
    hasBody: false,
    pages: { detail: false, archive: false },
    fields: { when: { type: 'date', label: 'Date' }, place: { type: 'string', label: 'Place' } },
    browse: { search: true }
  } as EditOperation);
  const events: Array<[string, string, string]> = [
    ['en_a', 'Alpha Fair', '2026-05-01'],
    ['en_b', 'Bravo Night', '2026-05-02'],
    ['en_c', 'Charlie Run', '2026-05-03'],
    ['en_d', 'Delta Show', '2026-05-04'],
    ['en_e', 'Echo Talk', '']
  ];
  for (const [entryId, title, when] of events)
    apply({
      type: 'entry.create',
      collectionId: 'events',
      entryId,
      title,
      draft: false,
      values: { when, place: `${title} hall` }
    } as EditOperation);
  const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const box = apply({ type: 'node.insert', owner: home, parentId: null, primitive: 'container' });
  const next = {
    collectionId: 'events',
    where: [{ field: 'field.when', op: 'gte', value: 'today' }],
    sort: [{ field: 'field.when' }],
    offset: 1,
    limit: 1
  };
  const loop = apply({ type: 'node.insert', owner: home, parentId: box, primitive: 'repeat', query: next });
  const heading = apply({ type: 'node.insert', owner: home, parentId: loop, primitive: 'heading', text: 'Title' });
  apply({ type: 'node.setBinding', owner: home, nodeId: heading, field: 'text', binding: { $item: 'title' } });
  const grid = apply({ type: 'node.insert', owner: home, parentId: null, componentId: 'team.grid' });
  apply({
    type: 'instance.setListSource',
    owner: home,
    nodeId: grid,
    prop: 'people',
    source: {
      query: {
        collectionId: 'events',
        where: [{ field: 'field.when', op: 'lt', value: 'today' }],
        sort: [{ field: 'field.when', direction: 'desc' }]
      },
      fields: { name: 'title', role: 'field.place' },
      browse: true
    }
  });
  return s;
}

const APP_STATE = 'export const page = { state: {} }; export const navigating = { type: null };\n';
const NAVIGATION =
  'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {}; export const replaceState = async () => {};';
const PATHS = 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";';

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A page rendered on the server, head and body, as the static site ships it. */
async function serverRender(files: Map<string, string>, route: string): Promise<{ head: string; body: string }> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'collection-today-'));
  roots.push(dir);
  const stand = (name: string, code: string) => {
    const path = join(dir, name);
    writeFileSync(path, `${code}\n`);
    return JSON.stringify(path);
  };
  const [paths, navigation, appState] = [
    stand('app-paths.js', PATHS),
    stand('app-navigation.js', NAVIGATION),
    stand('app-state.js', APP_STATE)
  ];
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, paths)
        .replace(/(["'])\$app\/navigation\1/g, navigation)
        .replace(/(["'])\$app\/state\1/g, appState)
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, `${route}.js`))).default as Component<Record<string, unknown>>;
  return render(Page, { props: {} });
}

/** A page compiled for the browser, hydrating the server's markup. */
async function bundle(files: Map<string, string>, route: string): Promise<Map<string, string>> {
  const all = new Map([...files, ['app/paths.js', PATHS], ['app/navigation.js', NAVIGATION], ['app/state.js', APP_STATE]]);
  const entry = `import { hydrate } from 'svelte';\nimport Page from ${JSON.stringify(GEN + route)};\nwindow.site = hydrate(Page, { target: document.getElementById('app'), props: {} });\nwindow.hydrated = true;`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/navigation' || id === '$app/state') return GEN + id.slice(1) + '.js';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (all.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = all.get(path);
          if (source === undefined) throw new Error(`Not generated: ${path}`);
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'client', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: { app: '\0entry' }, output: { format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js' } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunks = new Map<string, string>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) if (o.type === 'chunk') chunks.set(o.fileName, o.code);
  return chunks;
}

/** What Home lists: the loop's event, and the past events' names. */
const NEXT = `[...document.querySelectorAll('h2')].map((e) => e.textContent.trim()).filter((t) => / (Fair|Night|Run|Show|Talk)$/.test(t))`;
const PAST = `[...document.querySelectorAll('.team__name')].map((e) => e.textContent.trim())`;

describe.skipIf(!browserInstalled)('a list comparing a date with today, for a visitor', () => {
  let browser: Browser;
  let ssr: { head: string; body: string };
  let chunks: Map<string, string>;
  let files: Map<string, string>;
  let route: string;

  beforeAll(async () => {
    const s = site();
    // Generated, and rendered, on the first of May.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 4, 1, 12));
    try {
      files = generateProject(publishedState(s));
    } finally {
      vi.useRealTimers();
    }
    route = pageFile(s.pages[s.site.homePageId]);
    ssr = await serverRender(files, route);
    chunks = await bundle(files, route);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Home as built, hydrated with the visitor's clock at `now`. */
  async function open(now: Date): Promise<{ page: Page; problems: string[]; html: string }> {
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.clock.install({ time: now });
    const html = `<!doctype html><html lang="en" class="so-js"><head><meta charset="utf-8">${ssr.head}</head><body><div id="app">${ssr.body}</div><script type="module" src="/app.js"></script></body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      const name = url.pathname.slice(1);
      if (chunks.has(name)) return route.fulfill({ contentType: 'text/javascript', body: chunks.get(name)! });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await expect.poll(() => page.evaluate('window.hydrated === true')).toBe(true);
    return { page, problems, html };
  }

  it('is built with the lists of the day it was generated on', () => {
    // On the first: the next event but one is Bravo Night (the fair is that day), and none is past yet.
    expect(ssr.body).toContain('Bravo Night');
    expect(ssr.body).not.toContain('Charlie Run');
    expect(ssr.body).not.toContain('team__name');
  });

  it('lists what the visitor’s own date lists once its scripts start, and follows it past midnight', async () => {
    const { page, problems } = await open(new Date(2026, 4, 2, 23, 59, 0));
    try {
      await page.clock.runFor(50);
      // On the second: Charlie Run follows Bravo Night, and Alpha Fair is past.
      await expect.poll(() => page.evaluate(NEXT)).toEqual(['Charlie Run']);
      await expect.poll(() => page.evaluate(PAST)).toEqual(['Alpha Fair']);
      // Two minutes on, it is the third.
      await page.clock.runFor(120_000);
      await expect.poll(() => page.evaluate(NEXT)).toEqual(['Delta Show']);
      await expect.poll(() => page.evaluate(PAST)).toEqual(['Bravo Night', 'Alpha Fair']);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('is built with the lists of the day the site is built on, where its build gives it', async () => {
    (globalThis as { __SO_BUILD_DAY__?: string }).__SO_BUILD_DAY__ = '2026-05-03';
    try {
      const built = await serverRender(files, route);
      // On the third: Delta Show follows Charlie Run, and the fair and the night are past.
      expect(built.body).toContain('Delta Show');
      expect(built.body).not.toContain('Charlie Run');
      expect(built.body).toContain('Bravo Night');
      expect(built.body).toContain('Alpha Fair');
    } finally {
      delete (globalThis as { __SO_BUILD_DAY__?: string }).__SO_BUILD_DAY__;
    }
  });

  it('keeps a search to the day it is, as midnight passes', async () => {
    const { page, problems } = await open(new Date(2026, 4, 2, 23, 59, 0));
    try {
      await page.clock.runFor(50);
      const search = page.getByRole('search', { name: 'Browse Events' }).getByRole('searchbox', { name: 'Search' });
      await search.fill('bravo');
      await page.clock.runFor(1000);
      // Bravo Night is the second's own: not past yet.
      await expect.poll(() => page.evaluate(PAST)).toEqual([]);
      await page.clock.runFor(120_000);
      await expect.poll(() => page.evaluate(PAST)).toEqual(['Bravo Night']);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('lets visitors browse only the entries listed that day', async () => {
    const { page, problems } = await open(new Date(2026, 4, 4, 9));
    try {
      await page.clock.runFor(50);
      await expect.poll(() => page.evaluate(PAST)).toEqual(['Charlie Run', 'Bravo Night', 'Alpha Fair']);
      const search = page.getByRole('search', { name: 'Browse Events' }).getByRole('searchbox', { name: 'Search' });
      // Delta Show is today's, not past: it is never found among the past events.
      await search.fill('delta');
      await page.clock.runFor(1000);
      await expect.poll(() => page.evaluate(PAST)).toEqual([]);
      await search.fill('bravo');
      await page.clock.runFor(1000);
      await expect.poll(() => page.evaluate(PAST)).toEqual(['Bravo Night']);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
