/**
 * A background picture's modern formats in a real browser (#4221): the generated stylesheet on a page, and the files
 * the browser fetches for it. Chromium reads type() in image-set(), so it takes the AVIF copy at the width the screen
 * needs; without the switch the stylesheet sets only where type() is understood (what a browser that can't read it
 * gets), the same rules paint the original format at the same width, never nothing.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateSiteCss } from '@generator/index';
import { typesCss } from '@generator/background';
import { pageNodeClass } from '@shared/component-names';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://formats.test';

/** A photo the library holds in AVIF and WebP too, at its own width and each copy's. */
const KITCHEN: AssetRecord = {
  id: 'a_kitchen',
  name: 'Kitchen',
  file: 'static/assets/kitchen.jpg',
  mime: 'image/jpeg',
  bytes: 200,
  width: 2400,
  height: 1600,
  hash: 'h-kitchen',
  kind: 'image',
  variants: [960, 1440, 2400].flatMap((w) =>
    ['jpg', 'webp', 'avif']
      .filter((ext) => !(w === 2400 && ext === 'jpg'))
      .map((ext) => ({ width: w, file: `static/assets/kitchen${w === 2400 ? '' : `-${w}w`}.${ext}` }))
  ),
  createdAt: '2026-01-01T00:00:00.000Z'
};

function site(): string {
  const s: ProjectState = createStarterState('blank', 'Formats', false);
  s.assets.assets = { a_kitchen: structuredClone(KITCHEN) };
  const page = s.pages[s.site.homePageId];
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band');
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const next = applyOperations(s, [
    {
      type: 'node.setStyle',
      owner,
      nodeId: 'n_band',
      scope: 'base',
      property: 'backgroundImage',
      value: {
        layers: [
          { type: 'color', color: '#0008' },
          { type: 'image', assetId: 'a_kitchen' }
        ]
      }
    }
  ]).state;
  return generateSiteCss(next);
}

describe.skipIf(!browserInstalled)('a background picture in modern formats, in a browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** The pictures a page with `css` fetches for the band, on a screen `width` CSS pixels wide. */
  async function fetched(css: string, width: number): Promise<{ files: string[]; painted: string }> {
    const page = await browser.newPage({ viewport: { width, height: 600 }, deviceScaleFactor: 1 });
    const files: string[] = [];
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><style>${css}</style><div class="${pageNodeClass('n_band')}" style="height:300px"></div>`
        });
      files.push(path);
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${SITE}/`);
    // goto() waits for the load event, which the stylesheet's first picture requests hold back.
    const painted = (await page.evaluate(
      `getComputedStyle(document.querySelector('.${pageNodeClass('n_band')}')).backgroundImage`
    )) as string;
    await page.close();
    return { files, painted };
  }

  it('fetches the AVIF copy where the browser reads type(), at the width each screen takes', async () => {
    const css = site();
    expect(css).toContain(typesCss());
    expect((await fetched(css, 1280)).files).toEqual(['/assets/kitchen.avif']);
    expect((await fetched(css, 400)).files).toEqual(['/assets/kitchen-960w.avif']);
  });

  it('paints the original format at the same widths where the switch is never set', async () => {
    const css = site().replace(typesCss(), '');
    expect(css).not.toContain('@supports (background-image: image-set(');
    const wide = await fetched(css, 1280);
    expect(wide.files).toEqual(['/assets/kitchen.jpg']);
    expect(wide.painted).toContain('/assets/kitchen.jpg');
    expect(wide.painted).not.toContain('avif');
    expect((await fetched(css, 400)).files).toEqual(['/assets/kitchen-960w.jpg']);
  });
});
