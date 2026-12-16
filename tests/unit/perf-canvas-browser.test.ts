import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canvasTarget, selectionGrip } from '../../scripts/perf/canvas';

describe.skipIf(!existsSync(chromium.executablePath()))('what the canvas performance check points at', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  });
  afterAll(async () => {
    await browser?.close();
  });
  const hero = `<style>
       body{margin:0}h1{margin:0;height:100px}
       [data-so-node], .inner{display:contents}
       section{height:100px} .row{width:600px;height:50px;margin-left:40px}
     </style>
     <main>
       <div data-so-node="hero"><div class="inner">
         <section><h1>Example</h1></section>
         <aside class="row"></aside>
       </div></div>`;
  const other = '<div data-so-node="next"><div class="inner"><section class="row">Second</section></div></div>';
  it('checks the union of a hero’s visible roots and the section under the pointer', async () => {
    await page.setContent(hero + other + '</main>');
    const html = page.locator('html');
    expect((await html.evaluate(canvasTarget, { heading: 'Example' })).boxes).toEqual([{ x: 0, y: 0, width: 800, height: 150 }]);
    expect(await page.locator('[data-so-node="next"]').evaluate(canvasTarget, { element: true as const })).toEqual({
      boxes: [{ x: 40, y: 150, width: 600, height: 50 }],
      viewWidth: 800,
      spot: null
    });
    const { spot } = await html.evaluate(canvasTarget, { awayFrom: 'Example' });
    expect(spot).toEqual({ x: 340, y: 175 });
    expect((await html.evaluate(canvasTarget, { point: spot! })).boxes).toEqual([{ x: 40, y: 150, width: 600, height: 50 }]);
    expect((await html.evaluate(canvasTarget, { heading: 'Missing' })).boxes).toEqual([]);
    expect((await html.evaluate(canvasTarget, { awayFrom: 'Missing' })).spot).toBeNull();
  });
  it('rejects the hero itself, pinned, clipped, empty and covered sections and elements outside the page', async () => {
    const html = page.locator('html');
    for (const contents of [
      '</main>' + other,
      '<div style="position:sticky;top:0">' + other + '</div></main>',
      '<div style="position:fixed;top:300px">' + other + '</div></main>',
      '<div style="height:425px"></div>' + other + '</main>',
      '<div data-so-node="empty" style="display:none"></div></main>',
      other + '<div style="position:fixed;inset:0"></div></main>'
    ]) {
      await page.setContent(hero + contents);
      expect((await html.evaluate(canvasTarget, { awayFrom: 'Example' })).spot, contents).toBeNull();
    }
  });
  it('uses the actual grip whether the toolbar carries it or leaves it on the outline', async () => {
    for (const handle of ['<span class="icon-btn grip"></span>', '<span data-testid="canvas-move-grip"></span>']) {
      await page.setContent(
        `<style>span{position:absolute;left:93px;top:35px;width:20px;height:24px}</style><div class="ov-chip"><button aria-label="Drag to move">Label</button>${handle}</div>`
      );
      expect(await selectionGrip(page)).toEqual({ x: 93, y: 35, width: 20, height: 24 });
    }
  });
});
