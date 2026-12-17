/**
 * A segmented control has one border, its tray's (#2988): the chosen option is marked by its face and weight, with no
 * ring of its own, and its face still stands clear of the tray on every surface the control sits on, in light and
 * dark. A tray of screen sizes or of Edit and Preview draws the chosen glyph solid, the cue that holds 3:1 (#6809), and
 * one narrowed to a single size takes the accent, still with no ring. Forced colours mark it with the system's selected colours. The real stylesheets, in a real browser.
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
    `<button${role ? ` role="${role}"` : ''} ${on}="${chosen}"${STATES[state]}${chosen ? ' data-chosen' : ''}>${label}<i data-count style="color: var(--text-2)">3</i></button>`;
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
  `<div class="segmented"><div id="ref-lift" style="box-shadow: var(--shadow-sm); color: var(--disabled-ink)"></div></div>` +
  // The toolbar's and the Inspector's size trays: solid glyphs, and the same narrowed to one size.
  ['solid', 'solid narrowed']
    .map(
      (c) =>
        `<div class="segmented ${c}" data-glyphs="${c}" role="radiogroup">${[false, true]
          .map(
            (on) =>
              `<button role="radio" aria-checked="${on}"><svg class="lucide lucide-smartphone" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect width="14" height="20" x="5" y="2"/><path d="M12 18h.01"/></svg></button>`
          )
          .join('')}</div>`
    )
    .join('') +
  // A glyph whose mark is a line across it, and the chosen size unavailable, whose face is the flat one.
  [
    ['columns', 'lucide-columns-2', '<rect width="18" height="18" x="3" y="3"/><path d="M12 3v18"/>', ''],
    ['unavailable', 'lucide-smartphone', '<rect width="14" height="20" x="5" y="2"/><path d="M12 18h.01"/>', ' disabled']
  ]
    .map(
      ([name, icon, shapes, off]) =>
        `<div class="segmented solid" data-cut="${name}" role="radiogroup"><button role="radio" aria-checked="true"${off}><svg class="lucide ${icon}" viewBox="0 0 24 24" fill="none" stroke="currentColor">${shapes}</svg></button></div>`
    )
    .join('') +
  `<div class="segmented cards" id="card" role="radiogroup"><button role="radio" aria-checked="true"><span class="seg-card-head">One</span><span class="seg-card-detail">Why</span></button></div>` +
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
        edgeStep: ratio(rgba(t.borderTopColor), trayFill),
        ringed: s.boxShadow.includes('inset') || parseFloat(s.borderTopWidth) > 0 || s.outlineStyle !== 'none',
        lifted: s.boxShadow === lift.boxShadow,
        weight: Number(s.fontWeight),
        otherWeight: Math.max(...others.map((o) => Number(getComputedStyle(o).fontWeight))),
        othersBare: others.every((o) => { const c = getComputedStyle(o); return rgba(c.backgroundColor).a === 0 && c.boxShadow === 'none'; }),
        faceAbove: lum(face) > lum(trayFill),
        faceStep: ratio(face, trayFill),
        ink: ratio(over(rgba(s.color), face), face),
        offInk: s.color === lift.color,
        countInk: ratio(over(rgba(getComputedStyle(chosen.querySelector('[data-count]')).color), face), face)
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
      count: getComputedStyle(tray.querySelector('[data-chosen] [data-count]')).color === s.color,
      shadow: s.boxShadow,
      apart: s.backgroundColor !== other.backgroundColor || parseFloat(s.borderTopWidth) > parseFloat(other.borderTopWidth),
      edge: parseFloat(s.borderTopWidth)
    };
  });
})()`;

/** The size trays' chosen and unchosen glyphs: the body's fill, the mark cut out of it, and the button's face and ring. */
const GLYPHS = `(() => {
  ${COLOUR}
  return [...document.querySelectorAll('[data-glyphs]')].map((tray) => {
    const [other, chosen] = [...tray.querySelectorAll('button')].map((b) => {
      const [body, mark] = [...b.querySelector('svg').children].map((el) => getComputedStyle(el));
      const s = getComputedStyle(b);
      return { bodyFill: body.fill, mark: mark.stroke, face: s.backgroundColor, color: s.color, shadow: s.boxShadow };
    });
    const same = (a, b) => { const x = rgba(a), y = rgba(b); return Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b)) <= 1; };
    return {
      tray: tray.dataset.glyphs,
      otherFill: other.bodyFill,
      solid: same(chosen.bodyFill, chosen.color),
      cutOut: same(chosen.mark, chosen.face),
      contrast: ratio(rgba(chosen.bodyFill), rgba(chosen.face)),
      ring: chosen.shadow.includes('inset')
    };
  });
})()`;

interface Glyphs {
  tray: string;
  otherFill: string;
  solid: boolean;
  cutOut: boolean;
  contrast: number;
  ring: boolean;
}

interface Chosen {
  where: string;
  state: keyof typeof STATES;
  trayEdge: number;
  edgeStep: number;
  ringed: boolean;
  lifted: boolean;
  weight: number;
  otherWeight: number;
  othersBare: boolean;
  faceAbove: boolean;
  faceStep: number;
  ink: number;
  offInk: boolean;
  countInk: number;
}

interface Forced {
  where: string;
  state: keyof typeof STATES;
  selected: boolean;
  count: boolean;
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
      if (available) expect(o.edgeStep, o.where).toBeGreaterThanOrEqual(3);
      expect(o.ringed, o.where).toBe(false);
      expect(o.othersBare, o.where).toBe(true);
      expect(o.weight, o.where).toBeGreaterThan(o.otherWeight);
      // The face stands up out of the tray: lighter than it, by a step that reads at a glance (about 3:1 in dark, where
      // the face has the room; light's is white already). Available, it is lifted;
      // unavailable, it lies flat and keeps its words in the unavailable ink.
      expect(o.faceAbove, o.where).toBe(true);
      expect(o.faceStep, o.where).toBeGreaterThanOrEqual(!available ? 1.2 : appearance === 'dark' ? 3 : 1.4);
      expect(o.lifted, o.where).toBe(available);
      expect(o.offInk, o.where).toBe(!available);
      expect(o.ink, o.where).toBeGreaterThanOrEqual(available ? 4.5 : 3);
      // A count in the quiet ink takes the chosen one's on the face, so it holds there too (a tab's and a radio's).
      if (available && !o.where.includes('pressed')) expect(o.countInk, o.where).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['light', 'dark', 'forced'] as const)('draws a size tray’s chosen glyph solid, with no ring, in %s', async (look) => {
    await page.emulateMedia({ forcedColors: look === 'forced' ? 'active' : 'none' });
    await open(look === 'dark' ? 'dark' : 'light');
    const trays = (await page.evaluate(GLYPHS)) as Glyphs[];
    expect(trays.map((t) => t.tray)).toEqual(['solid', 'solid narrowed']);
    for (const t of trays) {
      expect(t.otherFill, t.tray).toBe('none');
      expect(t.solid, t.tray).toBe(true);
      expect(t.cutOut, t.tray).toBe(true);
      expect(t.contrast, t.tray).toBeGreaterThanOrEqual(3);
      expect(t.ring, t.tray).toBe(false);
    }
  });

  it.each([
    ['light', 'none'],
    ['dark', 'none'],
    ['light', 'active'],
    ['dark', 'active']
  ] as const)('cuts a glyph’s mark out in the face it is on, in %s with forced colours %s', async (appearance, forcedColors) => {
    await page.emulateMedia({ forcedColors });
    await open(appearance);
    const cuts = await page.evaluate<Record<string, boolean>>(`(() => {
      ${COLOUR}
      return Object.fromEntries([...document.querySelectorAll('[data-cut]')].map((tray) => {
        const b = tray.querySelector('button');
        return [tray.dataset.cut, ratio(rgba(getComputedStyle(b.querySelector('path')).stroke), rgba(getComputedStyle(b).backgroundColor)) < 1.02];
      }));
    })()`);
    expect(cuts).toEqual({ columns: true, unavailable: true });
  });

  it('draws a chosen card’s words in the system’s selected colours in forced colours', async () => {
    await page.emulateMedia({ forcedColors: 'active' });
    await open('light');
    const card = await page.evaluate<string[][]>(`(() => {
      const ref = getComputedStyle(document.getElementById('ref-selected'));
      const of = (s) => getComputedStyle(document.querySelector('#card ' + s));
      return [[of('button').backgroundColor, of('.seg-card-head').color, of('.seg-card-detail').color], [ref.backgroundColor, ref.color, ref.color]];
    })()`);
    expect(card[0]).toEqual(card[1]);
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
        // A count beside the words is drawn in the selected ink with them.
        expect(o.count, o.where).toBe(true);
        expect(o.shadow, o.where).toBe('none');
      } else expect(o.edge, o.where).toBe(1);
    }
  });
});
