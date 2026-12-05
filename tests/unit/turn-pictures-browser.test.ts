/**
 * A component's pictures before and after an AI turn (#3477), as the turn's chat result and its review in History show
 * them: the pair side by side, a pair the project's cache let go of or one that failed to render said in its place,
 * pictures still being taken asked for again until they are there, and nothing for a turn with nothing to show. Runs
 * the real component in Chromium, with the editor's stylesheets, against answers given as main gives them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiTurnCapture, AiTurnCaptures } from '@shared/api';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://turn-pictures.test';
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'components/TurnPictures.css'].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8')).join('\n');

// Mounted by the test once it has said what main answers: each call takes the next answer, the last one standing.
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { TurnPictures } from ${JSON.stringify(resolve('src/renderer/src/components/TurnPictures'))};`,
  'window.calls = [];',
  'const load = (entryId, key) => {',
  '  window.calls.push([entryId, key]);',
  '  const next = window.answers.length > 1 ? window.answers.shift() : window.answers[0];',
  // An answer held back until the test lets it go (window.release), as a slow one from main.
  '  if (next && next.hold) return new Promise((r) => (window.release = () => r(next.hold)));',
  '  return next === "reject" ? Promise.reject(new Error("IPC failed")) : Promise.resolve(next);',
  '};',
  "let root;",
  "window.mount = (entryId = 'h1', workspaceKey = 'opening-1') => (root ??= createRoot(document.getElementById('root'))).render(h(TurnPictures, { entryId, workspaceKey, load }));"
].join('\n');

/** A PNG of `w` × `h` pixels as a data URL, drawn in the page. */
const png = (page: Page, w: number, h: number, color: string) =>
  page.evaluate(([w, h, color]) => {
    const c = document.createElement('canvas');
    c.width = w as number;
    c.height = h as number;
    const g = c.getContext('2d')!;
    g.fillStyle = color as string;
    g.fillRect(0, 0, w as number, h as number);
    return c.toDataURL('image/png');
  }, [w, h, color] as const);

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'turn-pictures',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The pictures did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the pictures of an AI turn’s components', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 520, height: 700 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="root" style="width: 400px"></div><script src="/app.js"></script></body>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
  });

  const found = (captures: AiTurnCapture[]): AiTurnCaptures => ({ state: 'found', entryId: 'h1', runId: 'run_1', captures });
  const mount = async (...answers: Array<AiTurnCaptures | 'reject'>) => {
    await page.evaluate((a) => ((window as unknown as { answers: unknown[] }).answers = a), answers);
    await page.evaluate(() => (window as unknown as { mount: () => void }).mount());
  };

  it('shows a changed component before and after, side by side, each picture loaded whole within the column', async () => {
    const before = await png(page, 600, 200, '#c33');
    const after = await png(page, 600, 300, '#36c');
    await mount(found([{ definitionId: 'c_card', name: 'Card', state: 'ready', before, after }]));
    const group = page.getByRole('group', { name: 'Components before and after this turn' });
    await group.waitFor();
    await expect.poll(() => page.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0))).toBe(true);
    expect(await group.locator('figcaption').textContent()).toBe('Card');
    expect(await page.getByRole('img', { name: 'Card before this turn' }).getAttribute('src')).toBe(before);
    expect(await page.getByRole('img', { name: 'Card after this turn' }).getAttribute('src')).toBe(after);
    const boxes = await page.evaluate(() => [...document.images].map((i) => i.getBoundingClientRect().toJSON() as DOMRect));
    const root = await page.evaluate(() => document.getElementById('root')!.getBoundingClientRect().toJSON() as DOMRect);
    // Before on the left, After on the right, on one row, neither past the column.
    expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left);
    expect(Math.abs(boxes[0].top - boxes[1].top)).toBeLessThan(1);
    for (const b of boxes) {
      expect(b.width).toBeGreaterThan(0);
      expect(b.right).toBeLessThanOrEqual(root.right + 0.5);
    }
    // Each keeps its own proportions: the taller after picture is drawn taller.
    expect(boxes[1].height).toBeGreaterThan(boxes[0].height);
    expect(await page.evaluate(() => [...document.querySelectorAll('.turn-picture-label')].map((l) => l.textContent))).toEqual(['Before', 'After']);
  });

  it('says in place of the pictures when a pair was pruned or failed to render', async () => {
    const before = await png(page, 40, 20, '#c33');
    await mount(
      found([
        { definitionId: 'c_badge', name: 'Badge', state: 'gone' },
        { definitionId: 'c_card', name: 'Card', state: 'failed', message: 'After the change: The component threw while rendering.' },
        { definitionId: 'c_hero', name: 'Hero', state: 'ready', before, after: before }
      ])
    );
    await page.getByRole('group', { name: 'Components before and after this turn' }).waitFor();
    const figures = await page.evaluate(() => [...document.querySelectorAll('figure')].map((f) => ({ name: f.querySelector('figcaption')!.textContent, images: f.querySelectorAll('img').length, note: f.querySelector('.turn-picture-note')?.textContent ?? null })));
    expect(figures).toEqual([
      { name: 'Badge', images: 0, note: 'Its before and after pictures are no longer kept: only the most recent turns keep theirs.' },
      { name: 'Card', images: 0, note: 'It couldn’t be pictured before and after. After the change: The component threw while rendering.' },
      { name: 'Hero', images: 2, note: null }
    ]);
  });

  it('asks again while the pictures are being taken, and shows them once they are', async () => {
    const before = await png(page, 40, 20, '#c33');
    const after = await png(page, 40, 20, '#36c');
    const pending = found([{ definitionId: 'c_card', name: 'Card', state: 'pending' }]);
    await mount(pending, pending, found([{ definitionId: 'c_card', name: 'Card', state: 'ready', before, after }]));
    await page.getByText('Picturing it before and after…').waitFor();
    expect(await page.locator('figure').getAttribute('aria-busy')).toBe('true');
    await page.getByRole('img', { name: 'Card after this turn' }).waitFor({ timeout: 10_000 });
    expect(await page.locator('figure').getAttribute('aria-busy')).toBeNull();
    const calls = await page.evaluate(() => (window as unknown as { calls: string[][] }).calls);
    expect(calls).toHaveLength(3);
    expect(calls.every(([entryId, key]) => entryId === 'h1' && key === 'opening-1')).toBe(true);
    // Once they are there, nothing more is asked.
    await page.waitForTimeout(2000);
    expect(await page.evaluate(() => (window as unknown as { calls: string[][] }).calls.length)).toBe(3);
  });

  it('never shows an answer for a project or turn no longer shown, nor asks again for it', async () => {
    const pic = await png(page, 40, 20, '#c33');
    const pending = found([{ definitionId: 'c_card', name: 'Card', state: 'pending' }]);
    const other = { state: 'found', entryId: 'h1', runId: 'run_9', captures: [{ definitionId: 'c_hero', name: 'Hero', state: 'ready', before: pic, after: pic }] } as const;
    // The first answer, for the project opened first, is held back while another project is opened.
    await mount({ hold: pending } as never, other);
    await expect.poll(() => page.evaluate(() => (window as unknown as { calls: unknown[] }).calls.length)).toBe(1);
    await page.evaluate(() => (window as unknown as { mount: (e: string, k: string) => void }).mount('h1', 'opening-2'));
    await page.getByRole('img', { name: 'Hero after this turn' }).waitFor();
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    // The late answer said its pictures were still being taken: it is neither shown nor asked about again.
    await page.waitForTimeout(2500);
    expect(await page.evaluate(() => [...document.querySelectorAll('figcaption')].map((f) => f.textContent))).toEqual(['Hero']);
    expect(await page.evaluate(() => (window as unknown as { calls: string[][] }).calls)).toEqual([
      ['h1', 'opening-1'],
      ['h1', 'opening-2']
    ]);
  });

  it('shows nothing for a turn with nothing to picture, one History let go of, or an answer that failed', async () => {
    for (const answer of [found([]), { state: 'gone' } as const, { state: 'unavailable', message: 'That project is no longer open.' } as const, 'reject' as const]) {
      await page.reload();
      await mount(answer);
      await expect.poll(() => page.evaluate(() => (window as unknown as { calls: unknown[] }).calls.length)).toBe(1);
      await page.waitForTimeout(50);
      expect(await page.evaluate(() => document.getElementById('root')!.innerHTML)).toBe('');
    }
  });
});
