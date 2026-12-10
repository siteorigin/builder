/**
 * Foundation's Section, made taller with Style > Min height rather than a named Height (#4067), in a real browser as
 * the exported Home page ships it: its Content position places the content (Middle in the middle, Bottom at the foot),
 * at the sizes its Min height applies, and a Section given only a minimum height keeps its content at the top, where
 * the author left it, as a named Height does with no Content position chosen.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { StyleScope } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject } from '@generator/index';
import { removeRendered, serverHtml } from './generated-site';
import { scopedStyles } from './fixtures/split-layout-styles';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://section-position.test';

/**
 * A blank site whose Home page holds one Section with a heading and a line of text, 560px tall from its Min height at
 * `scope` (none: no Min height).
 */
function site(variants: Record<string, string>, scope: StyleScope | null = 'base'): Map<string, string> {
  const s = createStarterState('blank', 'Position', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const placed = applyOperations(s, [
    { type: 'node.insert', newNodeId: 'n_band', owner, componentId: 'layout.section', variants },
    ...(scope ? [{ type: 'node.setStyle', owner, nodeId: 'n_band', scope, property: 'minHeight', value: '560px' }] : []),
    { type: 'node.insert', newNodeId: 'n_heading', owner, parentId: 'n_band', slot: 'content', primitive: 'heading', text: 'Visit us' },
    { type: 'node.insert', newNodeId: 'n_line', owner, parentId: 'n_band', slot: 'content', primitive: 'paragraph', text: 'Open daily' }
  ] as EditOperation[]);
  return generateProject(placed.state);
}

async function pageHtml(files: Map<string, string>): Promise<string> {
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, 'section-position-'));
  const styles = [
    ...[...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''), routeCss(files)],
    css
  ].join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

interface Placement {
  /** The section's height, and the room above and below its content inside its padding, and either side of it. */
  height: number;
  above: number;
  below: number;
  start: number;
  end: number;
}

afterAll(removeRendered);

describe.skipIf(!browserInstalled)('Foundation’s Section made tall by its Min height (#4067)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function placement(variants: Record<string, string>, scope?: StyleScope | null, width = 1280): Promise<Placement> {
    const body = await pageHtml(site(variants, scope));
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
      await page.goto(`${ORIGIN}/`);
      return (await page.evaluate(`(() => {
        const band = document.querySelector('section.section');
        const inner = band.querySelector('.section__inner');
        const b = band.getBoundingClientRect();
        const i = inner.getBoundingClientRect();
        const cs = getComputedStyle(band);
        return {
          height: b.height,
          above: i.top - b.top - parseFloat(cs.paddingTop),
          below: b.bottom - parseFloat(cs.paddingBottom) - i.bottom,
          start: i.left - b.left - parseFloat(cs.paddingLeft),
          end: b.right - parseFloat(cs.paddingRight) - i.right
        };
      })()`)) as Placement;
    } finally {
      await page.close();
    }
  }

  it('centres its content when Content position is Middle', async () => {
    const p = await placement({ position: 'center' });
    expect(p.height).toBeGreaterThanOrEqual(559);
    // Room both sides, and the same room: the content sits in the middle, not at the top.
    expect(p.above).toBeGreaterThan(40);
    expect(Math.abs(p.above - p.below)).toBeLessThanOrEqual(1);
    // Still centred across the band at its own width, as a block would be.
    expect(Math.abs(p.start - p.end)).toBeLessThanOrEqual(1);
  }, 60_000);

  it('puts its content at the foot when Content position is Bottom', async () => {
    const p = await placement({ position: 'end' });
    expect(p.height).toBeGreaterThanOrEqual(559);
    expect(Math.abs(p.below)).toBeLessThanOrEqual(1);
    expect(p.above).toBeGreaterThan(40);
  }, 60_000);

  it('keeps its content at the top when no Content position is chosen', async () => {
    const p = await placement({});
    expect(p.height).toBeGreaterThanOrEqual(559);
    expect(Math.abs(p.above)).toBeLessThanOrEqual(1);
    expect(p.below).toBeGreaterThan(40);
  }, 60_000);

  it('keeps a named Height’s content at the top when no Content position is chosen, and moves it when one is', async () => {
    for (const height of ['medium', 'tall']) {
      const top = await placement({ height }, null);
      expect(Math.abs(top.above), height).toBeLessThanOrEqual(1);
      expect(top.below, height).toBeGreaterThan(40);
      const foot = await placement({ height, position: 'end' }, null);
      expect(Math.abs(foot.below), height).toBeLessThanOrEqual(1);
      expect(foot.above, height).toBeGreaterThan(40);
    }
  }, 60_000);

  it('centres its content where a desktop-only Min height makes room, and changes nothing at phone width', async () => {
    const desktop = await placement({ position: 'center' }, 'desktop', 1280);
    expect(desktop.height).toBeGreaterThanOrEqual(559);
    expect(desktop.above).toBeGreaterThan(40);
    expect(Math.abs(desktop.above - desktop.below)).toBeLessThanOrEqual(1);
    const phone = await placement({ position: 'center' }, 'desktop', 390);
    expect(phone.height).toBeLessThan(559);
    expect(Math.abs(phone.above)).toBeLessThanOrEqual(1);
    expect(Math.abs(phone.below)).toBeLessThanOrEqual(1);
  }, 60_000);
});
