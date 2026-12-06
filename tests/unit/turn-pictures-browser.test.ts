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
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'components/TurnPictures.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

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
  'let root;',
  "window.mount = (entryId = 'h1', workspaceKey = 'opening-1') => (root ??= createRoot(document.getElementById('root'))).render(h(TurnPictures, { entryId, workspaceKey, load }));"
].join('\n');

/** A PNG of `w` × `h` pixels as a data URL, drawn in the page. */
const png = (page: Page, w: number, h: number, color: string) =>
  page.evaluate<string>(`(() => {
    const c = document.createElement('canvas');
    c.width = ${w};
    c.height = ${h};
    const g = c.getContext('2d');
    g.fillStyle = ${JSON.stringify(color)};
    g.fillRect(0, 0, ${w}, ${h});
    return c.toDataURL('image/png');
  })()`);

type Box = { left: number; right: number; top: number; height: number; width: number };
/** Each picture's box on the page, and the column's. */
const boxes = (page: Page) =>
  page.evaluate<{ images: Box[]; root: Box }>(`(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, height: b.height, width: b.width }; };
    return { images: [...document.images].map(r), root: r(document.getElementById('root')) };
  })()`);
/** Each component's figure: its name, how many pictures it shows, and what it says in their place. */
const figures = (page: Page) =>
  page.evaluate<Array<{ name: string; images: number; note: string | null }>>(
    `[...document.querySelectorAll('figure')].map((f) => ({ name: f.querySelector('figcaption').textContent, images: f.querySelectorAll('img').length, note: f.querySelector('.turn-picture-note')?.textContent ?? null }))`
  );
const calls = (page: Page) => page.evaluate<string[][]>('window.calls');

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
        name: 'turn-pictures',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="root" style="width: 400px"></div><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
  });

  const found = (captures: AiTurnCapture[], entryId = 'h1'): AiTurnCaptures => ({ state: 'found', entryId, runId: 'run_1', captures });
  /** Say what main answers, in order (`{ hold }`: held back until released), then show the pictures of `at`. */
  const mount = async (
    answers: Array<AiTurnCaptures | 'reject' | { hold: AiTurnCaptures }>,
    at: [string, string] = ['h1', 'opening-1']
  ) => {
    await page.evaluate(`window.answers = ${JSON.stringify(answers)}`);
    await page.evaluate(`window.mount(${JSON.stringify(at[0])}, ${JSON.stringify(at[1])})`);
  };
  const show = (entryId: string, workspaceKey: string) =>
    page.evaluate(`window.mount(${JSON.stringify(entryId)}, ${JSON.stringify(workspaceKey)})`);

  it('shows a changed component before and after, side by side, each picture loaded whole within the column', async () => {
    const before = await png(page, 600, 200, '#c33');
    const after = await png(page, 600, 300, '#36c');
    await mount([found([{ definitionId: 'c_card', name: 'Card', state: 'ready', before, after }])]);
    const group = page.getByRole('group', { name: 'Components before and after this turn' });
    await group.waitFor();
    await expect.poll(() => page.evaluate<boolean>('[...document.images].every((i) => i.complete && i.naturalWidth > 0)')).toBe(true);
    expect(await group.locator('figcaption').textContent()).toBe('Card');
    expect(await page.getByRole('img', { name: 'Card before this turn' }).getAttribute('src')).toBe(before);
    expect(await page.getByRole('img', { name: 'Card after this turn' }).getAttribute('src')).toBe(after);
    const { images, root } = await boxes(page);
    // Before on the left, After on the right, on one row, neither past the column.
    expect(images[0].right).toBeLessThanOrEqual(images[1].left);
    expect(Math.abs(images[0].top - images[1].top)).toBeLessThan(1);
    for (const b of images) {
      expect(b.width).toBeGreaterThan(0);
      expect(b.right).toBeLessThanOrEqual(root.right + 0.5);
    }
    // Each is drawn whole, in its own proportions (inside its 1px border): the taller after picture is drawn taller.
    expect(images[0].height - 2).toBeCloseTo(((images[0].width - 2) * 200) / 600, 0);
    expect(images[1].height - 2).toBeCloseTo(((images[1].width - 2) * 300) / 600, 0);
    expect(await page.evaluate('[...document.querySelectorAll(".turn-picture-label")].map((l) => l.textContent)')).toEqual([
      'Before',
      'After'
    ]);
  });

  it('puts After under Before in a narrow column', async () => {
    const pic = await png(page, 600, 200, '#c33');
    await page.evaluate(`document.getElementById('root').style.width = '220px'`);
    await mount([found([{ definitionId: 'c_card', name: 'Card', state: 'ready', before: pic, after: pic }])]);
    await page.getByRole('img', { name: 'Card after this turn' }).waitFor();
    const { images, root } = await boxes(page);
    expect(images[1].top).toBeGreaterThanOrEqual(images[0].top + images[0].height);
    for (const b of images) expect(b.right).toBeLessThanOrEqual(root.right + 0.5);
  });

  it('says in place of the pictures when a pair was pruned or failed to render', async () => {
    const before = await png(page, 40, 20, '#c33');
    await mount([
      found([
        { definitionId: 'c_badge', name: 'Badge', state: 'gone' },
        { definitionId: 'c_card', name: 'Card', state: 'failed', message: 'After the change: The component threw while rendering.' },
        { definitionId: 'c_hero', name: 'Hero', state: 'ready', before, after: before }
      ])
    ]);
    await page.getByRole('group', { name: 'Components before and after this turn' }).waitFor();
    expect(await figures(page)).toEqual([
      { name: 'Badge', images: 0, note: 'Its before and after pictures aren’t available. Only the most recent AI turns keep theirs.' },
      { name: 'Card', images: 0, note: 'It couldn’t be pictured before and after. After the change: The component threw while rendering.' },
      { name: 'Hero', images: 2, note: null }
    ]);
  });

  it('asks again while any picture is being taken, through a failed read, and stops once all are there', async () => {
    const pic = await png(page, 40, 20, '#c33');
    const card = { definitionId: 'c_card', name: 'Card' };
    const hero = { definitionId: 'c_hero', name: 'Hero' };
    await mount([
      found([
        { ...card, state: 'pending' },
        { ...hero, state: 'pending' }
      ]),
      // The first is there while the second is still being taken.
      found([
        { ...card, state: 'ready', before: pic, after: pic },
        { ...hero, state: 'pending' }
      ]),
      'reject',
      found([
        { ...card, state: 'ready', before: pic, after: pic },
        { ...hero, state: 'ready', before: pic, after: pic }
      ])
    ]);
    await page.getByText('Picturing it before and after…').first().waitFor();
    expect(await page.locator('figure[aria-busy="true"]').count()).toBe(2);
    await page.getByRole('img', { name: 'Card after this turn' }).waitFor({ timeout: 10_000 });
    expect(await figures(page)).toEqual([
      { name: 'Card', images: 2, note: null },
      { name: 'Hero', images: 0, note: 'Picturing it before and after…' }
    ]);
    // The failed read leaves what was shown, and the next one brings the rest.
    await page.getByRole('img', { name: 'Hero after this turn' }).waitFor({ timeout: 10_000 });
    expect(await page.locator('figure[aria-busy="true"]').count()).toBe(0);
    expect(await calls(page)).toEqual(Array(4).fill(['h1', 'opening-1']));
    // Once they are there, nothing more is asked.
    await page.waitForTimeout(3500);
    expect(await calls(page)).toHaveLength(4);
  });

  it('never shows an answer for a project or turn no longer shown, nor asks again for it', async () => {
    const pic = await png(page, 40, 20, '#c33');
    const pending = found([{ definitionId: 'c_card', name: 'Card', state: 'pending' }]);
    // Another project opened, then another turn of the same project, each while the answer before it is held back.
    for (const [i, at] of [
      ['h1', 'opening-2'],
      ['h2', 'opening-1']
    ].entries()) {
      if (i) await page.reload();
      const other = found([{ definitionId: 'c_hero', name: 'Hero', state: 'ready', before: pic, after: pic }], at[0]);
      await mount([{ hold: pending }, other]);
      await expect.poll(() => calls(page)).toHaveLength(1);
      await show(at[0], at[1]);
      await page.getByRole('img', { name: 'Hero after this turn' }).waitFor();
      await page.evaluate('window.release()');
      // The late answer said its pictures were still being taken: it is neither shown nor asked about again.
      await page.waitForTimeout(3500);
      expect((await figures(page)).map((f) => f.name)).toEqual(['Hero']);
      expect(await calls(page)).toEqual([['h1', 'opening-1'], at]);
    }
  });

  it('shows nothing for a turn with nothing to picture, one History let go of, or an answer that failed', async () => {
    const answers: Array<AiTurnCaptures | 'reject'> = [
      found([]),
      { state: 'gone' },
      { state: 'unavailable', message: 'That project is no longer open.' },
      'reject'
    ];
    for (const answer of answers) {
      await page.reload();
      await mount([answer]);
      await expect.poll(() => calls(page)).toHaveLength(1);
      await page.waitForTimeout(100);
      expect(await page.evaluate('document.getElementById("root").innerHTML')).toBe('');
    }
  });
});
