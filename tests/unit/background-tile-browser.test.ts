/**
 * A tiled background image in a real browser (#1137): the generated stylesheet painted with a small viewBox-only SVG
 * pattern and a raster grain, read back pixel by pixel, and the panel's Fill and Tile width fields.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, BackgroundImageLayer, BackgroundImageValue, ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateSiteCss, generateTokensCss } from '@generator/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { pageNodeClass } from '@shared/component-names';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://tile.test';

/** A dot grid drawn to a viewBox alone: a red 10 by 5 corner in each 20 by 10 tile, white elsewhere. */
const DOTS_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10" fill="#ffffff"/><rect width="10" height="5" fill="#ff0000"/></svg>';

/** An 8px grain: blue in its top left quarter, white elsewhere. */
function grainPng(): Buffer {
  const side = 8;
  const rows = Buffer.concat(
    Array.from({ length: side }, (_, y) =>
      Buffer.from([0, ...Array.from({ length: side }, (_, x) => (x < 4 && y < 4 ? [0, 0, 255] : [255, 255, 255])).flat()])
    )
  );
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const asset = (id: string, file: string, mime: string, width: number, height: number): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${file}`,
  mime,
  bytes: 200,
  width,
  height,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A project whose home page has an empty band, with the two patterns in its library. */
function studio(): ProjectState {
  const s = createStarterState('blank', 'Tiles', false);
  s.assets.assets = {
    a_dots: asset('a_dots', 'dots.svg', 'image/svg+xml', 20, 10),
    a_grain: asset('a_grain', 'grain.png', 'image/png', 8, 8)
  };
  const page = s.pages[s.site.homePageId];
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band');
  return s;
}

const setBg = (s: ProjectState, value: BackgroundImageValue) =>
  applyOperations(s, [
    {
      type: 'node.setStyle',
      owner: { kind: 'page', id: s.site.homePageId },
      nodeId: 'n_band',
      scope: 'base',
      property: 'backgroundImage',
      value
    }
  ]).state;

type Rgb = number[];

/** A picture layer of the stack. */
const pic = (assetId: string, more: Partial<BackgroundImageLayer> = {}): BackgroundImageLayer => ({ type: 'image', assetId, ...more });
/** A stack of one picture, under a colour or gradient overlay when one is given. */
const stack = (picture: BackgroundImageLayer, overlay?: string): BackgroundImageValue => ({
  layers: [
    ...(overlay
      ? [/gradient\(/i.test(overlay) ? ({ type: 'gradient', gradient: overlay } as const) : ({ type: 'color', color: overlay } as const)]
      : []),
    picture
  ]
});

describe.skipIf(!browserInstalled)('a tiled background image in a browser (#1137)', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The colours the site paints at these points of a band 100 wide, 100 tall unless said, on a light device or a dark one. */
  async function paint(s: ProjectState, points: Array<[number, number]>, height = 100, dark = false): Promise<Rgb[]> {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      colorScheme: dark ? 'dark' : 'light'
    });
    try {
      await page.route(`${SITE}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/assets/dots.svg') return route.fulfill({ contentType: 'image/svg+xml', body: DOTS_SVG });
        if (path === '/assets/grain.png') return route.fulfill({ contentType: 'image/png', body: grainPng() });
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><style>${generateTokensCss(s)}</style><style>${generateSiteCss(s)}</style><style>body{margin:0}.${pageNodeClass('n_band')}{width:100px;height:${height}px}</style><div class="${pageNodeClass('n_band')}"></div>`
        });
      });
      await page.goto(`${SITE}/`, { waitUntil: 'networkidle' });
      const shot = (await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 100 } })).toString('base64');
      return (await page.evaluate(`(async () => {
        const img = new Image();
        img.src = 'data:image/png;base64,${shot}';
        await img.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: 100, height: 100 });
        const g = canvas.getContext('2d');
        g.drawImage(img, 0, 0);
        return ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3));
      })()`)) as Rgb[];
    } finally {
      await page.close();
    }
  }

  const RED = [255, 0, 0];
  const BLUE = [0, 0, 255];
  const WHITE = [255, 255, 255];

  it('repeats a viewBox-only SVG at its own width, and at the width set', async () => {
    const own = setBg(studio(), stack(pic('a_dots', { size: 'tile' })));
    // 20 across and 10 down.
    expect(
      await paint(own, [
        [5, 2],
        [15, 2],
        [25, 2],
        [5, 7],
        [5, 12],
        [85, 92],
        [95, 97]
      ])
    ).toEqual([RED, WHITE, RED, WHITE, RED, RED, WHITE]);
    // 40 across, and 20 down in proportion.
    const wide = setBg(studio(), stack(pic('a_dots', { size: 'tile', tileSize: 40 })));
    expect(
      await paint(wide, [
        [15, 7],
        [25, 7],
        [55, 7],
        [15, 15],
        [15, 27],
        [95, 87]
      ])
    ).toEqual([RED, WHITE, RED, WHITE, RED, RED]);
  });

  it('repeats a raster grain, takes its place on replacement, and stops repeating when it fills the box again', async () => {
    const dots = setBg(studio(), stack(pic('a_dots', { size: 'tile', tileSize: 16 })));
    const grain = applyOperations(dots, [{ type: 'asset.replace', assetId: 'a_dots', withAssetId: 'a_grain' }]).state;
    expect(
      await paint(grain, [
        [3, 3],
        [12, 3],
        [19, 3],
        [83, 83],
        [92, 92]
      ])
    ).toEqual([BLUE, WHITE, BLUE, BLUE, WHITE]);
    // Without a width, the grain keeps its own 8px.
    expect(
      await paint(setBg(studio(), stack(pic('a_grain', { size: 'tile' }))), [
        [2, 2],
        [6, 2],
        [10, 2],
        [90, 90]
      ])
    ).toEqual([BLUE, WHITE, BLUE, BLUE]);
    // Filling a 100 by 60 box: the square grain drawn once at 100px, cropped top and bottom around its centre, so one
    // blue corner 50 across and 30 deep, reaching the box's left edge (shown whole, it would start 20px in).
    const covered = setBg(grain, stack(pic('a_grain', { tileSize: 16 })));
    expect(
      await paint(
        covered,
        [
          [5, 10],
          [40, 20],
          [70, 10],
          [20, 45],
          [83, 53]
        ],
        60
      )
    ).toEqual([BLUE, BLUE, WHITE, WHITE, WHITE]);
  });

  it('paints an overlay layer that follows a site colour in each palette, and the picture under one a browser can’t paint (#2330)', async () => {
    const s = studio();
    s.tokens.overrides['color.background'] = '#ff0000';
    s.tokens.colorSchemeMode = 'system';
    s.tokens.darkOverrides = { ...s.tokens.darkOverrides, 'color.background': '#00ff00' };
    const faded = setBg(s, stack(pic('a_grain', { size: 'tile' }), 'color-mix(in srgb, var(--so-color-background) 50%, transparent)'));
    const near = (got: Rgb[], want: Rgb[]) => got.every((c, i) => c.every((v, k) => Math.abs(v - want[i][k]) <= 2));
    // Half red over the grain's blue and white corners; in dark, half green.
    const light = await paint(faded, [
      [2, 2],
      [6, 2]
    ]);
    expect(
      near(light, [
        [128, 0, 128],
        [255, 128, 128]
      ]),
      JSON.stringify(light)
    ).toBe(true);
    const dark = await paint(
      faded,
      [
        [2, 2],
        [6, 2]
      ],
      100,
      true
    );
    expect(
      near(dark, [
        [0, 128, 128],
        [128, 255, 128]
      ]),
      JSON.stringify(dark)
    ).toBe(true);
    // A dark value the colour field lets through but no browser paints: the overlay is a clear layer, the picture stays.
    faded.tokens.darkOverrides = { ...faded.tokens.darkOverrides, 'color.background': 'rgb(0 0)' };
    expect(
      await paint(
        faded,
        [
          [2, 2],
          [6, 2],
          [10, 2]
        ],
        100,
        true
      )
    ).toEqual([BLUE, WHITE, BLUE]);
    // So does an overlay the grammar lets through but no browser can paint: a site colour the site no longer has. The engine
    // refuses to store one, so the project is written with a valid overlay and the missing colour put in its place directly.
    // (Colour syntax the grammar itself refuses, such as comma channels of mixed kinds, drops the picture as well; see
    // src/generator/background.ts.)
    const refused = setBg(studio(), stack(pic('a_grain', { size: 'tile' }), 'var(--so-color-background)'));
    const bandStyles = (refused.pages[refused.site.homePageId].nodes.n_band as ElementNode).styles as unknown as {
      base: { backgroundImage: BackgroundImageValue };
    };
    bandStyles.base.backgroundImage.layers[0] = { type: 'color', color: 'var(--so-color-gone)' };
    expect(
      await paint(refused, [
        [2, 2],
        [6, 2]
      ])
    ).toEqual([BLUE, WHITE]);
  });

  it('draws the overlay layer once over the whole box while the tile repeats under it', async () => {
    const s = setBg(studio(), stack(pic('a_dots', { size: 'tile' }), 'linear-gradient(rgba(0, 0, 0, 0), #000000)'));
    // The same point of the white part of a tile, down the box: ever darker, never starting over.
    const down = (
      await paint(s, [
        [15, 5],
        [15, 25],
        [15, 45],
        [15, 65],
        [15, 85]
      ])
    ).map(([r]) => r);
    for (let i = 1; i < down.length; i++) expect(down[i]).toBeLessThan(down[i - 1] - 20);
    // And the pattern still repeats under it.
    const [[r, g], [, white]] = await paint(s, [
      [5, 82],
      [15, 82]
    ]);
    expect(r).toBeGreaterThan(g);
    expect(white).toBeGreaterThan(0);
  });
});

const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** What the panel starts with: Darken-ish over the grain, its focus set. */
const OVER = { type: 'color', color: '#0008' } as const;
const START: BackgroundImageValue = { layers: [OVER, pic('a_grain', { position: '30% 20%' })] };
/** What shows through on a phone from All sizes: the grain tiled 64px wide. */
const UNDER: BackgroundImageValue = { layers: [pic('a_grain', { size: 'tile', tileSize: 64 })] };

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { BackgroundImageControl, describeBackgroundImage } from ${renderer('panels/BackgroundImageControl')};`,
  'window.__describe = describeBackgroundImage;',
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } }));",
  'window.__saved = [];',
  'function Host() {',
  "  const inherited = location.search === '?inherited';",
  `  const [value, setValue] = useState(inherited ? undefined : ${JSON.stringify(START)});`,
  `  return h(BackgroundImageControl, { label: 'Background layers', value, tokens: window.__tokens, underText: '', under: inherited ? ${JSON.stringify(UNDER)} : undefined, underFrom: 'From All sizes', clears: !inherited, scope: inherited ? 'phone' : 'base', size: 'desktop', previewed: false, onSet: (v) => { window.__saved.push(v); setValue(v ?? undefined); return Promise.resolve({ ok: true, revision: 1 }); } });`,
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'tile-panel',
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
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the background image control did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the Tile option in the panel (#1137)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    const [script, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    browser = launched;
    page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const project = JSON.stringify(studio()).replace(/</g, '\\u003c');
    const tokens = JSON.stringify(effectiveTokens(studio())).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__tokens = ${tokens};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const saved = () => page.evaluate<BackgroundImageValue[]>('window.__saved');
  const last = async () => (await saved()).at(-1);

  it('names the layers in its summary, top first, whatever the picture’s fill (#4602)', async () => {
    const described = (value: unknown) => page.evaluate<string>(`window.__describe(${JSON.stringify(value)})`);
    expect(await described(stack(pic('a_grain', { size: 'tile' })))).toBe('Picture');
    expect(await described(stack(pic('a_grain', { size: 'tile', tileSize: 24 })))).toBe('Picture');
    expect(await described(stack(pic('a_grain', { tileSize: 24 }), '#0008'))).toBe('Color, picture');
    expect(await described(stack(pic('a_grain'), 'linear-gradient(#000, #fff)'))).toBe('Gradient, picture');
    expect(await described({ layers: [pic('a_grain'), pic('a_dots', { size: 'tile' })] })).toBe('Picture, picture');
    // An empty stack turns off the layers beneath; anything else is no stack at all.
    expect(await described({ layers: [] })).toBe('None');
    expect(await described({ assetId: 'a_grain', size: 'tile' })).toBe('');
  });

  it('shows an inherited tile’s width as it comes through', async () => {
    await page.goto(`${SITE}/?inherited`);
    const width = page.getByRole('textbox', { name: 'Background layers: Picture: width in pixels' });
    await width.waitFor();
    expect(await width.inputValue()).toBe('64');
    // Shown quietly, as coming from elsewhere: nothing is saved here until it is changed.
    expect(await width.getAttribute('class')).toContain('is-inherited');
    expect(await page.locator('.style-custom-hint').textContent()).toContain('Showing the layers from All sizes.');
    expect(await saved()).toEqual([]);
    await page.goto(`${SITE}/`);
  });

  it('sets the tile and its width, keeps the focus for Cover, and refuses a width it cannot save', async () => {
    const fill = page.getByLabel('Background layers: Picture: fill', { exact: true });
    const width = page.getByRole('textbox', { name: 'Background layers: Picture: width in pixels' });
    const focus = page.getByRole('group', { name: 'Focus', exact: true });
    await fill.waitFor();
    expect(await width.count()).toBe(0);
    expect(await focus.count()).toBe(1);

    await fill.selectOption('tile');
    expect(await last()).toEqual({ layers: [OVER, pic('a_grain', { size: 'tile', position: '30% 20%' })] });
    expect(await focus.count()).toBe(0);
    expect(await width.getAttribute('placeholder')).toBe('Automatic');

    await width.fill('48px');
    await width.press('Enter');
    await expect.poll(last).toEqual({ layers: [OVER, pic('a_grain', { size: 'tile', tileSize: 48, position: '30% 20%' })] });

    const count = (await saved()).length;
    for (const refused of ['0', '1.5', '4001']) {
      await width.fill(refused);
      await width.press('Tab');
      await page.getByRole('alert').filter({ hasText: 'whole number of pixels' }).waitFor();
      expect((await saved()).length, refused).toBe(count);
    }

    await width.fill('');
    await width.press('Enter');
    await expect.poll(last).toEqual({ layers: [OVER, pic('a_grain', { size: 'tile', position: '30% 20%' })] });
    expect(await page.getByRole('alert').count()).toBe(0);

    await width.fill('32');
    await width.press('Enter');
    await expect.poll(async () => ((await last())?.layers.at(-1) as BackgroundImageLayer | undefined)?.tileSize).toBe(32);
    await fill.selectOption('cover');
    expect(await last()).toEqual({ layers: [OVER, pic('a_grain', { tileSize: 32, position: '30% 20%' })] });
    expect(await width.count()).toBe(0);
    expect(await focus.count()).toBe(1);

    // Nothing is cropped while the whole picture shows, either.
    await fill.selectOption('contain');
    expect(await focus.count()).toBe(0);
    expect(await width.count()).toBe(0);

    // The width waited for the next tiling.
    await fill.selectOption('tile');
    expect(await width.inputValue()).toBe('32');
    expect(errors).toEqual([]);
  });
});
