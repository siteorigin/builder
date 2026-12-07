/**
 * A segmented control has one border, its tray's (#2988): the chosen option is marked by its face and weight, with no
 * ring of its own, and its face still stands clear of the tray on every surface the control sits on, in light and
 * dark. Forced colours mark it with the system's selected colours. The real stylesheets, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to these stylesheets reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page reads them from disk below.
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
/** The three ways a tray marks its chosen option: a radio group, a tab list, and toggles built by hand. */
const KINDS = [
  { kind: 'radio', group: 'radiogroup', role: 'radio', on: 'aria-checked' },
  { kind: 'tab', group: 'tablist', role: 'tab', on: 'aria-selected' },
  { kind: 'pressed', group: 'group', role: '', on: 'aria-pressed' }
];
/** Available, unavailable as a native button, and unavailable but still focusable to explain why. */
const STATES = { on: '', off: ' disabled', explained: ' aria-disabled="true"' };

const tray = ({ kind, group, role, on }: (typeof KINDS)[number], state: keyof typeof STATES) => {
  const option = (label: string, chosen: boolean) =>
    `<button${role ? ` role="${role}"` : ''} ${on}="${chosen}"${STATES[state]}${chosen ? ' data-chosen' : ''}>${label}</button>`;
  return `<div class="segmented" role="${group}" data-kind="${kind}" data-state="${state}">${option('One', false)}${option('Two', true)}${option('Three', false)}</div>`;
};

const BODY =
  SURFACES.map(
    (s) =>
      `<section data-surface="${s}" style="background: var(${s}); padding: 12px; display: flex; flex-wrap: wrap; gap: 12px">` +
      KINDS.flatMap((k) => (Object.keys(STATES) as (keyof typeof STATES)[]).map((state) => tray(k, state))).join('') +
      `</section>`
  ).join('') +
  // What the chosen option is drawn with, resolved by the browser for comparison.
  `<div id="ref-lift" style="box-shadow: var(--shadow-sm); color: var(--disabled-ink)"></div>` +
  `<div id="ref-selected" style="forced-color-adjust: none; background: SelectedItem; color: SelectedItemText"></div>`;

/** Resolves any computed colour (rgb, color(), oklab, …) to sRGB 0–255 by painting it. */
const COLOUR = `
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = (s) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = s; ctx.fillRect(0, 0, 1, 1); const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data; return { r, g, b, a: a / 255 }; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
`;

/** Each tray as drawn: its edge, and its chosen option's ring, lift, weight, face and ink against the options beside it. */
const MEASURE = `(() => {
  ${COLOUR}
  const lift = getComputedStyle(document.getElementById('ref-lift'));
  return [...document.querySelectorAll('section')].flatMap((section) => {
    const surface = rgba(getComputedStyle(section).backgroundColor);
    return [...section.querySelectorAll('.segmented')].map((tray) => {
      const chosen = tray.querySelector('[data-chosen]');
      const others = [...tray.querySelectorAll('button:not([data-chosen])')];
      const s = getComputedStyle(chosen);
      const t = getComputedStyle(tray);
      const trayFill = over(rgba(t.backgroundColor), surface);
      const face = over(rgba(s.backgroundColor), trayFill);
      return {
        where: section.dataset.surface + ' ' + tray.dataset.kind + ' ' + tray.dataset.state,
        state: tray.dataset.state,
        trayEdge: parseFloat(t.borderTopWidth),
        ringed: s.boxShadow.includes('inset') || parseFloat(s.borderTopWidth) > 0 || s.outlineStyle !== 'none',
        lifted: s.boxShadow === lift.boxShadow,
        weight: Number(s.fontWeight),
        otherWeight: Math.max(...others.map((o) => Number(getComputedStyle(o).fontWeight))),
        othersBare: others.every((o) => { const c = getComputedStyle(o); return rgba(c.backgroundColor).a === 0 && c.boxShadow === 'none'; }),
        faceAbove: lum(face) > lum(trayFill),
        faceStep: ratio(face, trayFill),
        ink: ratio(over(rgba(s.color), face), face),
        offInk: s.color === lift.color
      };
    });
  });
})()`;

/** The chosen option in forced colours, beside the system's selected colours and the options beside it. */
const FORCED = `(() => {
  const ref = getComputedStyle(document.getElementById('ref-selected'));
  return [...document.querySelectorAll('section[data-surface="--panel"] .segmented')].map((tray) => {
    const s = getComputedStyle(tray.querySelector('[data-chosen]'));
    const other = getComputedStyle(tray.querySelector('button:not([data-chosen])'));
    return {
      where: tray.dataset.kind + ' ' + tray.dataset.state,
      state: tray.dataset.state,
      selected: s.backgroundColor === ref.backgroundColor && s.color === ref.color,
      shadow: s.boxShadow,
      apart: s.backgroundColor !== other.backgroundColor || parseFloat(s.borderTopWidth) > parseFloat(other.borderTopWidth),
      edge: parseFloat(s.borderTopWidth)
    };
  });
})()`;

interface Chosen {
  where: string;
  state: keyof typeof STATES;
  trayEdge: number;
  ringed: boolean;
  lifted: boolean;
  weight: number;
  otherWeight: number;
  othersBare: boolean;
  faceAbove: boolean;
  faceStep: number;
  ink: number;
  offInk: boolean;
}

interface Forced {
  where: string;
  state: keyof typeof STATES;
  selected: boolean;
  shadow: string;
  apart: boolean;
  edge: number;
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
    page.setContent(
      `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><style>${css}</style><body style="margin:0">${BODY}</body></html>`
    );

  it.each(['light', 'dark'] as const)('has no ring of its own and stands clear of its tray on every surface, in %s', async (appearance) => {
    await page.emulateMedia({ forcedColors: 'none' });
    await open(appearance);
    const trays = (await page.evaluate(MEASURE)) as Chosen[];
    expect(trays).toHaveLength(SURFACES.length * KINDS.length * Object.keys(STATES).length);
    for (const o of trays) {
      const available = o.state === 'on';
      // The tray's border is the control's one edge.
      expect(o.trayEdge, o.where).toBe(1);
      expect(o.ringed, o.where).toBe(false);
      expect(o.othersBare, o.where).toBe(true);
      expect(o.weight, o.where).toBeGreaterThan(o.otherWeight);
      // The face stands up out of the tray: lighter than it, by a step that reads at a glance. Available, it is lifted;
      // unavailable, it lies flat and keeps its words in the unavailable ink.
      expect(o.faceAbove, o.where).toBe(true);
      expect(o.faceStep, o.where).toBeGreaterThanOrEqual(available ? 1.25 : 1.2);
      expect(o.lifted, o.where).toBe(available);
      expect(o.offInk, o.where).toBe(!available);
      expect(o.ink, o.where).toBeGreaterThanOrEqual(available ? 4.5 : 3);
    }
  });

  it('takes the system’s selected colours in forced colours, and a GrayText edge when unavailable', async () => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open('light');
    const trays = (await page.evaluate(FORCED)) as Forced[];
    expect(trays).toHaveLength(KINDS.length * Object.keys(STATES).length);
    for (const o of trays) {
      expect(o.apart, o.where).toBe(true);
      if (o.state === 'on') {
        expect(o.selected, o.where).toBe(true);
        expect(o.shadow, o.where).toBe('none');
      } else expect(o.edge, o.where).toBe(1);
    }
  });
});
