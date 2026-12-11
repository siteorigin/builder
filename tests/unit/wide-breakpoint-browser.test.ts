/**
 * Wide as a screen size of its own (#5384), in a real browser: styles set through the operations the editor and the AI
 * send, written by the generator, read back as the browser computes them at 1439px, 1440px and 1920px. Desktop's rules
 * reach a Wide screen unless Wide sets its own, which then win; clearing Wide's own brings Desktop's back; a hide on
 * Desktop with Wide shown again stops at 1440px; a container width still beats Wide, and a hover still beats resting
 * values there.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateSiteCss } from '@generator/index';
import { validateOperation, type EditOperation } from '@shared/ops';
import { pageNodeClass } from '@shared/component-names';
import { applyOperations } from '@pipeline/apply';
import type { ElementNode, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
/** Evaluated in the page, as a string: this test project's types have no DOM. */
const HOVER_OPACITY = `getComputedStyle(document.getElementById('hover')).opacity`;

const box = (id: string, children: string[] = []): ElementNode => ({ id, kind: 'element', tag: 'div', children }) as ElementNode;

/** Applies operations as the session does: each parsed by its schema, then applied as one batch. */
function apply(s: ProjectState, ops: unknown[]): ProjectState {
  const parsed = ops.map((o) => {
    const v = validateOperation(o);
    if (!v.ok) throw new Error(v.message);
    return v.op;
  });
  return applyOperations(s, parsed as EditOperation[]).state;
}

function site(): ProjectState {
  const s = createStarterState('business', 'Wide', false);
  const home = s.pages[s.site.homePageId];
  for (const n of [box('n_fade'), box('n_hide'), box('n_query', ['n_inner']), box('n_inner'), box('n_hover')]) home.nodes[n.id] = n;
  home.rootIds.push('n_fade', 'n_hide', 'n_query', 'n_hover');
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const set = (nodeId: string, scope: string, property: string, value: unknown) => ({
    type: 'node.setStyle',
    owner,
    nodeId,
    scope,
    property,
    value
  });
  return apply(s, [
    set('n_fade', 'base', 'opacity', 0.5),
    set('n_fade', 'desktop', 'opacity', 0.8),
    set('n_fade', 'wide', 'opacity', 0.3),
    set('n_hide', 'desktop', 'hidden', true),
    set('n_hide', 'wide', 'hidden', false),
    set('n_query', 'base', 'containerType', 'inline-size'),
    set('n_inner', 'wide', 'opacity', 0.3),
    set('n_inner', 'cq-wide', 'opacity', 0.6),
    set('n_hover', 'desktop', 'opacity', 0.8),
    set('n_hover', 'wide', 'opacity', 0.3),
    { type: 'node.setStyle', owner, nodeId: 'n_hover', scope: 'wide', state: 'hover', property: 'opacity', value: 0.9 }
  ]);
}

const markup = (css: string) =>
  `<style>${css}\nbody { margin: 0; }</style>` +
  `<div id="fade" class="${pageNodeClass('n_fade')}">Fade</div>` +
  `<div id="hide" class="${pageNodeClass('n_hide')}">Hide</div>` +
  `<div class="${pageNodeClass('n_query')}"><div id="inner" class="${pageNodeClass('n_inner')}">Inner</div></div>` +
  `<div id="hover" class="${pageNodeClass('n_hover')}" style="height: 40px">Hover</div>`;

describe.skipIf(!browserInstalled)('Wide (1440px and over) as a styleable screen size (#5384)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** What the browser computes for `prop` on `#id` at each width, once the stylesheet of `s` is shown. */
  async function at(s: ProjectState, id: string, prop: string, widths: number[]): Promise<string[]> {
    await page.setContent(markup(generateSiteCss(s)));
    const out: string[] = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 });
      out.push(
        await page.evaluate<string>(
          `getComputedStyle(document.getElementById(${JSON.stringify(id)})).getPropertyValue(${JSON.stringify(prop)})`
        )
      );
    }
    return out;
  }

  it('writes Wide in its own media query after Desktop', () => {
    const css = generateSiteCss(site());
    const desktop = css.indexOf('@media (min-width: 1024px) {');
    const wide = css.indexOf('@media (min-width: 1440px) {');
    expect(desktop).toBeGreaterThan(-1);
    expect(wide).toBeGreaterThan(desktop);
  });

  it('applies Desktop up to 1439px and Wide from 1440px, and Desktop again once Wide is cleared', async () => {
    const s = site();
    expect(await at(s, 'fade', 'opacity', [1023, 1439, 1440, 1920])).toEqual(['0.5', '0.8', '0.3', '0.3']);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const cleared = apply(s, [{ type: 'node.setStyle', owner, nodeId: 'n_fade', scope: 'wide', property: 'opacity', value: null }]);
    expect(cleared.pages[s.site.homePageId].nodes.n_fade).toMatchObject({ styles: { desktop: { opacity: 0.8 } } });
    expect(await at(cleared, 'fade', 'opacity', [1439, 1440, 1920])).toEqual(['0.8', '0.8', '0.8']);
    // A reset of Wide alone leaves Desktop's.
    const reset = apply(s, [{ type: 'node.resetStyles', owner, nodeId: 'n_fade', scope: 'wide' }]);
    expect(await at(reset, 'fade', 'opacity', [1023, 1439, 1440, 1920])).toEqual(['0.5', '0.8', '0.8', '0.8']);
  });

  it('stops a Desktop hide at 1440px where Wide shows it, and hides Wide again once that is cleared', async () => {
    const s = site();
    expect(await at(s, 'hide', 'display', [1023, 1439, 1440, 1920])).toEqual(['block', 'none', 'block', 'block']);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const cleared = apply(s, [{ type: 'node.setStyle', owner, nodeId: 'n_hide', scope: 'wide', property: 'hidden', value: null }]);
    expect(await at(cleared, 'hide', 'display', [1439, 1440, 1920])).toEqual(['none', 'none', 'none']);
  });

  it('keeps a container width over Wide, and a hover over Wide’s resting value', async () => {
    const s = site();
    expect(await at(s, 'inner', 'opacity', [1920])).toEqual(['0.6']);
    expect(await at(s, 'hover', 'opacity', [1439, 1920])).toEqual(['0.8', '0.3']);
    await page.hover('#hover');
    expect(await page.evaluate(HOVER_OPACITY)).toBe('0.9');
    await page.setViewportSize({ width: 1439, height: 800 });
    await page.hover('#hover');
    expect(await page.evaluate(HOVER_OPACITY)).toBe('0.8');
  });
});
