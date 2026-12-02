/**
 * A segmented control has one border, its tray's (#2988): the chosen option is marked by its face and weight, with no
 * ring of its own, and its face still stands clear of the tray on every surface the control sits on, in light and
 * dark. Forced colours mark it with the system's selected colours. The real stylesheets, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to these stylesheets reaches this test through the import graph (CI runs the tests a pull
// request's changes reach). The page reads them from disk below.
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/styles/reset.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [layers, ...['styles/tokens', 'styles/reset', 'styles/primitives'].map(read)].join('\n');

/** The surfaces a segmented control sits on: the window, a panel, a panel's quiet band, and a dialog. */
const SURFACES = ['--bg', '--panel', '--panel-2', '--raised'];

const tray = (state: string) =>
  `<div class="segmented" role="radiogroup">` +
  `<button role="radio" aria-checked="false"${state === 'off' ? ' disabled' : ''}>One</button>` +
  `<button role="radio" aria-checked="true"${state === 'off' ? ' disabled' : ''} data-chosen>Two</button>` +
  `<button role="radio" aria-checked="false"${state === 'off' ? ' disabled' : ''}>Three</button>` +
  `</div>`;

const BODY = SURFACES.map(
  (s) =>
    `<section data-surface="${s}" style="background: var(${s}); padding: 12px; display: flex; gap: 12px">` +
    `<div data-state="on">${tray('on')}</div><div data-state="off">${tray('off')}</div></section>`
).join('');

/** Each chosen option as drawn: its ring, weight, face and ink, and the tray's fill composited over its surface. */
const MEASURE = `(() => {
  const rgba = (s) => { const m = s.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  return [...document.querySelectorAll('section')].flatMap((section) => {
    const surface = rgba(getComputedStyle(section).backgroundColor);
    return [...section.querySelectorAll('[data-state]')].map((wrap) => {
      const trayEl = wrap.querySelector('.segmented');
      const chosen = wrap.querySelector('[data-chosen]');
      const other = wrap.querySelector('button:not([data-chosen])');
      const s = getComputedStyle(chosen);
      const trayFill = over(rgba(getComputedStyle(trayEl).backgroundColor), surface);
      const face = over(rgba(s.backgroundColor), trayFill);
      return {
        where: section.dataset.surface + ' ' + wrap.dataset.state,
        state: wrap.dataset.state,
        ringed: s.boxShadow.includes('inset') || parseFloat(s.borderTopWidth) > 0 || s.outlineStyle !== 'none',
        weight: Number(s.fontWeight),
        otherWeight: Number(getComputedStyle(other).fontWeight),
        faceStep: ratio(face, trayFill),
        ink: ratio(over(rgba(s.color), face), face)
      };
    });
  });
})()`;

interface Chosen {
  where: string;
  state: 'on' | 'off';
  ringed: boolean;
  weight: number;
  otherWeight: number;
  faceStep: number;
  ink: number;
}

describe.skipIf(!browserInstalled)('A segmented control’s chosen option', { timeout: 30_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = (appearance: 'light' | 'dark') =>
    page.setContent(`<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><style>${css}</style><body style="margin:0">${BODY}</body></html>`);

  it.each(['light', 'dark'] as const)('has no ring of its own and stands clear of its tray on every surface, in %s', async (appearance) => {
    await page.emulateMedia({ forcedColors: 'none' });
    await open(appearance);
    const options = (await page.evaluate(MEASURE)) as Chosen[];
    expect(options).toHaveLength(SURFACES.length * 2);
    for (const o of options) {
      expect(o.ringed, o.where).toBe(false);
      expect(o.weight, o.where).toBeGreaterThan(o.otherWeight);
      // The tray's border is the control's 3:1 edge; the face only has to read at a glance against the tray inside it.
      expect(o.faceStep, o.where).toBeGreaterThanOrEqual(o.state === 'on' ? 1.25 : 1.1);
      expect(o.ink, o.where).toBeGreaterThanOrEqual(o.state === 'on' ? 4.5 : 3);
    }
  });

  it('takes the system’s selected colours in forced colours, apart from the options beside it', async () => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open('light');
    const drawn = await page.evaluate(() => {
      const wrap = document.querySelector('[data-state="on"]')!;
      const fill = (el: Element | null) => getComputedStyle(el!).backgroundColor;
      return { chosen: fill(wrap.querySelector('[data-chosen]')), other: fill(wrap.querySelector('button:not([data-chosen])')) };
    });
    expect(drawn.chosen).not.toBe(drawn.other);
    expect(drawn.chosen).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  });
});
