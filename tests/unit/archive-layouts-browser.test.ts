/**
 * The ready-made index layouts (#2621) as a real browser lays them out: side by side from tablets with the picture on
 * the side named, stacked picture first on a phone, columns for Grid and Masonry, and Masonry's uncropped pictures.
 * Each page is the generated Svelte, rendered on the server.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { ArchivePreset } from '@shared/archive-presets';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const ORIGIN = 'https://studio.test';

/** Two pictures of different shapes: a wide one and a tall one. */
const asset = (id: string, width: number, height: number): AssetRecord =>
  ({
    id,
    name: id,
    file: `static/assets/${id}.svg`,
    mime: 'image/svg+xml',
    bytes: 10,
    width,
    height,
    hash: id,
    kind: 'image',
    createdAt: '2026-01-01'
  }) as AssetRecord;

function blog(preset: ArchivePreset, language = 'en-GB'): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = language;
  for (const a of [asset('a_wide', 1200, 600), asset('a_tall', 600, 900)]) start.assets.assets[a.id] = a;
  const posts = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(
    (title, i) =>
      ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId: `en_${title.toLowerCase()}`,
        title,
        publishedAt: `2026-0${i + 1}-01`,
        draft: false,
        body: [`${title}.`],
        excerpt: `${title} in short.`,
        featuredImage: i % 2 ? 'a_tall' : 'a_wide'
      }) as EditOperation
  );
  return run(start, { type: 'collection.create', collectionId: 'posts', archivePreset: preset } as EditOperation, ...posts);
}

/** The index of `state` as the server renders it, its styles in the head. */
async function render(state: ProjectState): Promise<string> {
  const files = generateProject(publishedState(state));
  const src = new Map<string, string>([...files].map(([p, text]) => [`\0site/${p}`, text]));
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'exported-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id === '$app/paths') return id.startsWith('\0') ? id : `\0${id}`;
          if (importer?.startsWith('\0site/') && id.startsWith('.')) {
            const path = `\0${posix.join(posix.dirname(importer.slice(1)), id)}`;
            if (src.has(path)) return path;
          }
          return src.has(id) ? id : null;
        },
        load(id) {
          if (id === '\0entry')
            return "import { render } from 'svelte/server'; import Page from '\0site/src/routes/blog/+page.svelte'; export const page = () => render(Page);";
          if (id === '\0$app/paths') return 'export const base = ""; export const resolve = (p) => p; export const asset = (p) => "/" + p;';
          const text = src.get(id);
          if (text === undefined) return null;
          return {
            code: id.endsWith('.svelte') ? compile(text, { filename: id.slice(1), generate: 'server', css: 'injected' }).js.code : text,
            moduleType: 'js'
          };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The index did not bundle');
  const { page } = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`)) as {
    page: () => { head: string; body: string };
  };
  const { head, body } = page();
  return `<!doctype html><html><head><meta charset="utf-8">${head}<style>body{margin:0}img{max-width:100%}.so-container{padding-inline:16px}</style></head><body dir="${state.site.language.startsWith('ar') ? 'rtl' : 'ltr'}">${body}</body></html>`;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

describe.skipIf(!existsSync(chromium.executablePath()))('the index layouts in a browser', () => {
  let browser: Browser;
  let page: Page;
  let html = '';

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) => {
      const name = new URL(route.request().url()).pathname;
      const size = name.includes('a_tall') ? [600, 900] : [1200, 600];
      return name.endsWith('.svg')
        ? route.fulfill({
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]}" height="${size[1]}"/>`
          })
        : route.fulfill({ contentType: 'text/html', body: html });
    });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function show(preset: ArchivePreset, width: number, language?: string) {
    html = await render(blog(preset, language));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${ORIGIN}/blog/`);
    await page.waitForFunction('[...document.images].every((i) => i.complete)');
  }
  /** Each post's picture and heading, newest first, where they are drawn. */
  const posts = () =>
    page.evaluate<Array<{ card: Box; image: Box; title: Box }>>(`[...document.querySelectorAll('article')].map((a) => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      return { card: box(a), image: box(a.querySelector('img')), title: box(a.querySelector('h2')) };
    })`);
  const sides = async () => (await posts()).map((p) => (p.image.x < p.title.x ? 'left' : 'right'));

  it.each([
    ['image-left', 'en-GB', ['left', 'left', 'left', 'left']],
    ['image-right', 'en-GB', ['right', 'right', 'right', 'right']],
    ['alternating', 'en-GB', ['left', 'right', 'left', 'right']],
    ['image-left', 'ar', ['left', 'left', 'left', 'left']],
    ['image-right', 'ar', ['right', 'right', 'right', 'right']],
    ['alternating', 'ar', ['right', 'left', 'right', 'left']]
  ] as const)(
    'puts the picture of %s (%s) beside the text on a wide screen, and on top on a phone',
    async (layout, language, expected) => {
      await show({ layout }, 1200, language);
      expect(await sides()).toEqual(expected);
      for (const p of await posts()) expect(p.title.y).toBeLessThan(p.image.y + p.image.height);
      // Still side by side on a tablet.
      await page.setViewportSize({ width: 800, height: 900 });
      expect(await sides()).toEqual(expected);
      for (const p of await posts()) expect(p.title.y).toBeLessThan(p.image.y + p.image.height);
      await page.setViewportSize({ width: 390, height: 800 });
      for (const p of await posts()) {
        expect(p.title.y).toBeGreaterThan(p.image.y + p.image.height);
        expect(p.image.width).toBeGreaterThan(p.card.width - 2);
      }
    },
    60_000
  );

  it('lays Grid in the columns chosen, every picture one shape', async () => {
    await show({ layout: 'grid', columns: 4, imageShape: '1/1' }, 1400);
    const four = await posts();
    expect(new Set(four.map((p) => Math.round(p.card.y))).size).toBe(1);
    for (const p of four) expect(Math.abs(p.image.width - p.image.height)).toBeLessThan(2);
    await page.setViewportSize({ width: 390, height: 800 });
    expect(new Set((await posts()).map((p) => Math.round(p.card.x))).size).toBe(1);
  }, 60_000);

  it('keeps each Masonry picture its own shape, in columns', async () => {
    await show({ layout: 'masonry', columns: 2 }, 1200);
    const cards = await posts();
    expect(new Set(cards.map((p) => Math.round(p.card.x))).size).toBe(2);
    // Newest first: Delta (tall), Charlie (wide).
    expect(cards[0].image.height / cards[0].image.width).toBeCloseTo(1.5, 1);
    expect(cards[1].image.height / cards[1].image.width).toBeCloseTo(0.5, 1);
  }, 60_000);

  it('opens a post from anywhere on its card, its Read more among it', async () => {
    await show({ layout: 'image-left', show: { readMore: true } }, 1200);
    const hits = await page.evaluate<string[]>(`['.so-archive__more', 'img'].map((selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('a')?.getAttribute('href');
    })`);
    expect(hits).toEqual(['/blog/delta/', '/blog/delta/']);
  }, 60_000);
});
