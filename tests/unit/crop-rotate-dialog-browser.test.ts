/**
 * Crop and rotate in Assets (#1932): the dialog shows the picture an image was added as, turned as its edit says, with
 * the crop drawn over it. Turning, a shape, a drag of the box or a handle (Escape puts a drag back), and the arrow keys
 * change only the dialog's own draft, which the fields under the picture show to the pixel and the status line names;
 * Apply sends the edit as the engine takes it, and Restore original sends none.
 * The real dialog runs in a real browser with the editor's styles, which size the picture and the handles.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AssetRecord } from '@shared/types';
import type { ImageEdit } from '@shared/image-edit';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://crop-dialog.test';
const DEV = 'http://preview.crop-dialog.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/CropRotateDialog.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
/** A 1 × 1 PNG, for the picture the dialog loads: the dialog draws it at the size the library records. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CropRotateDialog } from ${src('renderer/src/panels/CropRotateDialog')};`,
  'window.applied = [];',
  'window.dismissed = 0;',
  'window.openDialog = (asset) => {',
  "  const root = createRoot(document.getElementById('root'));",
  `  flushSync(() => root.render(h(CropRotateDialog, { asset, devUrl: ${JSON.stringify(DEV)}, busy: false, onApply: (e) => window.applied.push(e), onClose: () => window.dismissed++ })));`,
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'crop-dialog',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialog did not bundle');
  return chunk.code;
}

const photo = (over: Partial<AssetRecord> = {}): AssetRecord => ({
  id: 'a_team',
  name: 'Team photo',
  file: 'static/assets/team-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 40_000,
  hash: '1'.repeat(64),
  width: 400,
  height: 300,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
});

describe.skipIf(!browserInstalled)('Crop and rotate (#1932)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let loaded: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    loaded = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(
      `${DEV}/**`,
      (route) => (loaded.push(new URL(route.request().url()).pathname), route.fulfill({ contentType: 'image/png', body: PNG }))
    );
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (asset: AssetRecord) => {
    await page.evaluate((a) => (globalThis as unknown as { openDialog(a: unknown): void }).openDialog(a), asset as unknown);
    await page.locator('.crop-dialog-crop').waitFor();
    // The dialog's entrance moves it: measured before it settles, a drag would land off its mark.
    await page.evaluate('Promise.all(document.getAnimations().map((a) => a.finished))');
  };
  const applied = () => page.evaluate(() => (globalThis as unknown as { applied: Array<ImageEdit | null> }).applied);
  const apply = () => page.getByRole('button', { name: 'Apply', exact: true });
  /** The crop box and the picture's stage, in the page's pixels. */
  const boxes = async () => {
    const stage = (await page.locator('.crop-dialog-stage').boundingBox())!;
    const crop = (await page.locator('.crop-dialog-crop').boundingBox())!;
    return { stage, crop, scale: stage.width };
  };
  /** What the fields under the picture say: the crop's size, then where it sits. */
  const fields = () => page.evaluate<number[]>(`[...document.querySelectorAll('.crop-dialog-input')].map((e) => Number(e.value))`);
  const size = async () => (await fields()).slice(0, 2).join(' × ');
  const status = () => page.locator('.crop-dialog-status').textContent();

  it('names what Rotate left and Rotate right do with the app tooltip, not a native title (#2973)', async () => {
    await open(photo());
    // The dialog's own first focus (on Rotate left) names nothing, so the first Escape is the dialog's.
    expect(await page.locator('.tip').count()).toBe(0);
    const left = page.getByRole('button', { name: 'Rotate left' });
    expect(await left.getAttribute('title')).toBeNull();
    await left.hover();
    await expect.poll(() => page.locator('.tip').innerText()).toBe('Rotate left\nA quarter turn anticlockwise');
    await page.getByRole('button', { name: 'Rotate right' }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect.poll(() => page.locator('.tip').innerText()).toBe('Rotate right\nA quarter turn clockwise');
    // The reason is also the button's description for a screen reader, and the tooltip itself is hidden from one.
    expect(await page.getByRole('button', { name: 'Rotate right' }).getAttribute('aria-description')).toBe('A quarter turn clockwise');
  });

  it('opens on the whole picture, and sends a turn as the engine takes it', async () => {
    await open(photo());
    // The picture as it was added, from the preview.
    expect(loaded).toEqual(['/assets/team-1a2b3c4d.jpg']);
    await expect.poll(size).toBe('400 × 300');
    expect(await status()).toBe('The whole picture, as it was added');
    // Nothing to apply yet, and no original to restore: the picture is as it was added.
    expect(await apply().isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Restore original' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Rotate right' }).click();
    // Turned, the stage is tall and the crop still covers the whole picture.
    const { stage, crop } = await boxes();
    expect(stage.height).toBeGreaterThan(stage.width);
    expect(crop).toEqual(stage);
    await expect.poll(size).toBe('300 × 400');
    expect(await status()).toBe('Rotated 90° right · from the 400 × 300 original');
    await apply().click();
    expect(await applied()).toEqual([{ rotate: 90 }]);
  });

  it('holds a chosen shape, its direction following a turn', async () => {
    await open(photo());
    await page.getByRole('radio', { name: '16:9' }).click();
    await expect.poll(size).toBe('400 × 225');
    expect(await status()).toBe('16:9 · from the 400 × 300 original');
    // Only corners resize a held shape.
    expect(await page.locator('.crop-dialog-handle').count()).toBe(4);
    await page.getByRole('radio', { name: 'Tall' }).click();
    await expect.poll(size).toBe('169 × 300');
    // Held tall, the shape is written the way it is held, in the tray and the status alike.
    expect(await status()).toBe('9:16 · from the 400 × 300 original');
    expect(await page.getByRole('radio', { name: '9:16' }).getAttribute('aria-checked')).toBe('true');
    // Turned, a tall crop of the wide picture is a wide crop of the tall one.
    await page.getByRole('button', { name: 'Rotate left' }).click();
    expect(await page.getByRole('radio', { name: 'Wide' }).getAttribute('aria-checked')).toBe('true');
    await expect.poll(size).toBe('300 × 169');
    expect(await status()).toBe('16:9 · rotated 90° left · from the 400 × 300 original');
    // A square, as large as the turned picture holds, centred where the crop was.
    await page.getByRole('radio', { name: '1:1' }).click();
    await apply().click();
    expect(await applied()).toEqual([{ rotate: 270, crop: { x: 0, y: 50, width: 300, height: 300 } }]);
  });

  it('offers both directions before a shape is chosen, following the picture until one is picked (#4091)', async () => {
    await open(photo({ width: 300, height: 400 }));
    const direction = page.getByRole('radiogroup', { name: 'Shape’s direction' });
    const wide = direction.getByRole('radio', { name: 'Wide' });
    const tall = direction.getByRole('radio', { name: 'Tall' });
    for (const name of ['Free', 'Original', '1:1']) {
      await page.getByRole('radio', { name, exact: true }).click();
      expect(await wide.isEnabled()).toBe(true);
      expect(await tall.getAttribute('aria-checked')).toBe('true');
    }
    await page.getByRole('button', { name: 'Start over' }).click();
    // From the keyboard: the picked direction relabels the shapes and leaves the crop as it is.
    await tall.focus();
    await page.keyboard.press('ArrowLeft');
    expect(await wide.getAttribute('aria-checked')).toBe('true');
    await expect.poll(size).toBe('300 × 400');
    await page.getByRole('radio', { name: '16:9' }).click();
    await expect.poll(size).toBe('300 × 169');
    expect(await status()).toBe('16:9 · from the 300 × 400 original');
    // The direction picked stays through a shape that has none; Start over follows the picture again.
    await page.getByRole('radio', { name: '1:1' }).click();
    expect(await wide.getAttribute('aria-checked')).toBe('true');
    expect(await page.getByRole('radio', { name: '4:3' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Start over' }).click();
    expect(await tall.getAttribute('aria-checked')).toBe('true');
    expect(await page.getByRole('radio', { name: '3:4' }).count()).toBe(1);
  });

  it('crops a portrait to the largest wide shape, and a landscape to a tall one, the direction picked first (#4091)', async () => {
    await open(photo({ width: 1024, height: 1280 }));
    // A direction alone changes nothing of the picture, and Start over takes it back.
    await page.getByRole('radio', { name: 'Wide' }).click();
    expect(await apply().isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Start over' }).click();
    expect(await page.getByRole('radio', { name: 'Tall' }).getAttribute('aria-checked')).toBe('true');
    await page.getByRole('radio', { name: 'Wide' }).click();
    await page.getByRole('radio', { name: '16:9' }).click();
    await apply().click();
    expect(await applied()).toEqual([{ rotate: 0, crop: { x: 0, y: 352, width: 1024, height: 576 } }]);
  });

  it('lists tall shapes for a landscape picture from Original, leaving the crop as it is (#4091)', async () => {
    await open(photo());
    await page.getByRole('radio', { name: 'Original' }).click();
    await page.getByRole('radio', { name: 'Tall' }).click();
    await expect.poll(size).toBe('400 × 300');
    expect(await status()).toBe('The whole picture, as it was added');
    await page.getByRole('radio', { name: '9:16' }).click();
    await expect.poll(size).toBe('169 × 300');
  });

  it('flips a shape held on a square picture when it is rotated', async () => {
    await open(photo({ width: 400, height: 400 }));
    await page.getByRole('radio', { name: '16:9' }).click();
    await page.getByRole('button', { name: 'Rotate right' }).click();
    expect(await page.getByRole('radio', { name: 'Tall' }).getAttribute('aria-checked')).toBe('true');
    await expect.poll(size).toBe('225 × 400');
    // Rotated back, nothing is pinned: with the shape let go, there is nothing left to start over.
    await page.getByRole('button', { name: 'Rotate left' }).click();
    await page.getByRole('radio', { name: 'Original' }).click();
    await page.getByRole('radio', { name: 'Free', exact: true }).click();
    expect(await page.getByRole('button', { name: 'Start over' }).isDisabled()).toBe(true);
  });

  it('keeps following the picture when Home or End lands on the direction already chosen (#4091)', async () => {
    await open(photo({ width: 300, height: 400 }));
    await page.getByRole('radio', { name: 'Tall' }).focus();
    await page.keyboard.press('End');
    expect(await page.getByRole('button', { name: 'Start over' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Rotate right' }).click();
    expect(await page.getByRole('radio', { name: 'Wide' }).getAttribute('aria-checked')).toBe('true');
  });

  it('keeps a framing through a change of direction (#4091)', async () => {
    await open(photo());
    const width = page.getByRole('spinbutton', { name: 'Width in pixels' });
    await width.fill('200');
    await width.press('Enter');
    await page.getByRole('radio', { name: 'Tall' }).click();
    await expect.poll(size).toBe('200 × 300');
    await page.getByRole('radio', { name: '9:16' }).click();
    await expect.poll(size).toBe('169 × 300');
    await page.getByRole('radio', { name: 'Wide' }).click();
    await expect.poll(size).toBe('200 × 113');
  });

  it('reopens a saved wide crop of a portrait picture as Wide (#4091)', async () => {
    const source = { file: 'static/assets/team-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 40_000, hash: '1'.repeat(64) };
    await open(
      photo({
        width: 1024,
        height: 576,
        edit: { rotate: 0, crop: { x: 0, y: 352, width: 1024, height: 576 }, source: { ...source, width: 1024, height: 1280 } }
      })
    );
    expect(await page.getByRole('radio', { name: 'Wide' }).getAttribute('aria-checked')).toBe('true');
    expect(await page.getByRole('radio', { name: '16:9' }).getAttribute('aria-checked')).toBe('true');
  });

  it('drags a corner and the box within the picture, and Escape puts a drag back without closing', async () => {
    await open(photo());
    const { stage } = await boxes();
    const scale = stage.width / 400;
    const corner = (await page.getByRole('button', { name: 'Bottom right corner' }).boundingBox())!;
    const cx = corner.x + corner.width / 2;
    const cy = corner.y + corner.height / 2;
    // In by a quarter of the picture each way.
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 100 * scale, cy - 75 * scale, { steps: 4 });
    await page.mouse.up();
    // To the pixel, as far as the pointer's own rounding allows.
    const [w, h] = await fields();
    expect(Math.abs(w - 300)).toBeLessThanOrEqual(1);
    expect(Math.abs(h - 225)).toBeLessThanOrEqual(1);
    // The box moves, and stops at the picture's edge.
    const box = (await page.locator('.crop-dialog-crop').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 500, box.y + box.height / 2 + 500, { steps: 4 });
    await page.mouse.up();
    // A drag Escaped ends where it began, and the dialog stays.
    const before = (await page.locator('.crop-dialog-crop').boundingBox())!;
    await page.mouse.move(before.x + 10, before.y + 10);
    await page.mouse.down();
    await page.mouse.move(before.x - 60, before.y - 60, { steps: 3 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await page.locator('.crop-dialog-crop').boundingBox()).toEqual(before);
    expect(await page.evaluate(() => (globalThis as unknown as { dismissed: number }).dismissed)).toBe(0);
    await apply().click();
    // Moved as far as the picture lets it: to its bottom right corner.
    expect(await applied()).toEqual([{ rotate: 0, crop: { x: 400 - w, y: 300 - h, width: w, height: h } }]);
  });

  it('moves the box and its edges with the arrow keys', async () => {
    await open(photo());
    await page.getByRole('button', { name: 'Left edge' }).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
    const { scale } = await boxes().then((b) => ({ scale: b.stage.width / 400 }));
    // Shift is ten of the picture's pixels, or ten of the dialog's on a picture drawn smaller; a plain arrow is one.
    const step = Math.max(10, Math.round(10 / scale));
    await page.getByRole('group', { name: 'Crop frame' }).focus();
    await page.keyboard.press('ArrowLeft');
    await apply().click();
    // The left edge went in three steps; the box then moved back one of the picture's pixels.
    const [edit] = await applied();
    expect(edit).toEqual({ rotate: 0, crop: { x: 3 * step - 1, y: 0, width: 400 - 3 * step, height: 300 } });
  });

  it('starts from an image’s edit, made of its source, and restores the original', async () => {
    const edited = photo({
      file: 'static/assets/team-5e6f7a8b.jpg',
      hash: '2'.repeat(64),
      width: 200,
      height: 100,
      edit: {
        rotate: 90,
        crop: { x: 10, y: 20, width: 200, height: 100 },
        source: {
          file: 'static/assets/team-1a2b3c4d.jpg',
          mime: 'image/jpeg',
          bytes: 40_000,
          hash: '1'.repeat(64),
          width: 400,
          height: 300
        }
      }
    });
    await open(edited);
    // The source is shown, never the edited picture.
    expect(loaded).toEqual(['/assets/team-1a2b3c4d.jpg']);
    await expect.poll(size).toBe('200 × 100');
    expect(await status()).toBe('As it is now · 2:1 · rotated 90° right · from the 400 × 300 original');
    expect(await apply().isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Restore original' }).click();
    expect(await applied()).toEqual([null]);
    // Start over is the dialog's own: back to the whole picture, unturned, which Apply would then restore.
    await page.getByRole('button', { name: 'Start over' }).click();
    await expect.poll(size).toBe('400 × 300');
    expect(await status()).toBe('The whole picture, as it was added');
    await apply().click();
    expect(await applied()).toEqual([null, null]);
  });
});
