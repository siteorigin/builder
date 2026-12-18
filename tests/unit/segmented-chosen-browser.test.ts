/**
 * A segmented control has one border, its tray's (#2988): the chosen option is marked by its face and weight, with no
 * ring of its own, and its face still stands clear of the tray on every surface the control sits on, in light and
 * dark. A tray of screen sizes or of Edit and Preview keeps the chosen glyph an outline (#6809). The two size trays
 * have a lighter edge, a hover that is a lighter chosen face, and one chosen face for every size, a size styled alone
 * included, its glyph drawn heavier (#7030). Forced colours mark it with the system's selected colours. The real stylesheets, in a real browser.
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
import '../../src/renderer/src/panels/StyleControls.css?raw';
import '../../src/renderer/src/panels/Toolbar.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [layers, ...['styles/tokens', 'styles/reset', 'styles/primitives', 'panels/StyleControls', 'panels/Toolbar'].map(read)].join(
  '\n'
);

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
  // The toolbar's and the Inspector's size trays: outlined glyphs, and the same narrowed to one size.
  ['plain', 'narrowed']
    .map(
      (c) =>
        `<div class="segmented sizes ${c}" data-glyphs="${c}" role="radiogroup">${[false, true]
          .map(
            (on) =>
              `<button role="radio" aria-checked="${on}"><svg class="lucide lucide-smartphone" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect width="14" height="20" x="5" y="2"/><path d="M12 18h.01"/></svg></button>`
          )
          .join('')}</div>`
    )
    .join('') +
  `<div class="segmented cards" id="card" role="radiogroup"><button role="radio" aria-checked="true"><span class="seg-card-head">One</span><span class="seg-card-detail">Why</span></button></div>` +
  `<div id="ref-selected" style="forced-color-adjust: none; background: SelectedItem; color: SelectedItemText"></div>`;

/** The two size trays as the app draws them, each with Desktop or Phone chosen, for every size or for that one alone. */
const DEVICE = {
  Desktop:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" data-device><rect width="20" height="14" x="2" y="3"/></svg>',
  Phone:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" data-device><rect width="14" height="20" x="5" y="2"/></svg>'
};
const PENCILS = ['narrowed-pencil halo', 'narrowed-pencil']
  .map((c) => `<svg class="${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20 20 4"/></svg>`)
  .join('');
const DOT = '<span class="style-scope-dot"></span>';
/** The toolbar's tray, or the Style band's: All sizes in words first, and every choice there marked with changes. */
const sizeTray = (place: 'toolbar' | 'band', chosen: 'All sizes' | keyof typeof DEVICE, narrowed: boolean, state = '') => {
  const band = place === 'band';
  const button = (size: string, body: string) =>
    `<button role="radio" aria-label="${size}${band ? ', has its own changes' : ''}" data-size="${size}" aria-checked="${size === chosen}"${state}>${body}</button>`;
  return (
    `<div class="${band ? 'style-scope-row' : 'toolbar'}"><div class="segmented sizes${narrowed ? ' narrowed' : ''}" role="radiogroup"` +
    ` aria-label="${band ? 'Edit styles for' : 'Preview width'}" data-tray="${place} ${chosen}${narrowed ? ' alone' : ''}${state && ' off'}">` +
    (band
      ? button('All sizes', `<span class="seg-label style-scope-all" data-label="All sizes"><span>All sizes</span>${DOT}</span>`)
      : '') +
    (['Desktop', 'Phone'] as const)
      .map((size) => button(size, DEVICE[size] + (band ? DOT : narrowed && size === chosen ? PENCILS : '')))
      .join('') +
    `</div></div>`
  );
};
const SIZES =
  (['toolbar', 'band'] as const)
    .flatMap((place) => [
      ...(['Desktop', 'Phone'] as const).flatMap((size) => [false, true].map((alone) => sizeTray(place, size, alone))),
      sizeTray(place, 'Phone', false, ' disabled'),
      sizeTray(place, 'Desktop', false, ' aria-disabled="true"')
    ])
    .join('') +
  sizeTray('band', 'All sizes', false) +
  // The toolbar's other tray, which takes the hover alone.
  `<div class="toolbar"><div class="segmented" role="radiogroup" aria-label="Mode" data-mode><button role="radio" aria-checked="true">${DEVICE.Desktop}Edit</button><button role="radio" aria-checked="false">${DEVICE.Desktop}Preview</button></div></div>` +
  // What each part is to be drawn with, resolved by the browser for comparison.
  `<div id="ref-face" style="background: var(--seg-face); color: var(--text); box-shadow: var(--shadow-sm)"></div>` +
  `<div id="ref-hover" style="background: color-mix(in srgb, var(--seg-face) 60%, transparent)"></div>` +
  `<div id="ref-edge-light" style="background: #a9b2c2"></div><div id="ref-edge-dark" style="background: var(--border-strong)"></div>` +
  `<div id="ref-edge" style="background: var(--border-control-tinted)"></div><div id="ref-edge-plain" style="background: var(--border-control)"></div>` +
  `<div id="ref-off" style="background: var(--seg-disabled-ink)"></div>` +
  `<div id="ref-accent" style="background: var(--accent)"></div><div id="ref-plum" style="background: var(--plum)"></div>` +
  `<div id="ref-pale" style="background: color-mix(in srgb, var(--plum) 72%, var(--text))"></div>`;

/** Each size tray as drawn: its edge, its chosen option's face, ink, lift and dot, and every glyph's line. */
const SIZE_TRAYS = `(() => {
  const line = (el) => el && parseFloat(getComputedStyle(el).strokeWidth);
  return [...document.querySelectorAll('[data-tray]')].map((tray) => {
    const chosen = tray.querySelector('[aria-checked="true"]');
    const s = getComputedStyle(chosen);
    const t = getComputedStyle(tray);
    return {
      tray: tray.dataset.tray,
      edge: [t.borderTopWidth, t.borderTopColor],
      chosen: [s.backgroundColor, s.color, s.boxShadow],
      lines: Object.fromEntries([...tray.querySelectorAll('[data-device]')].map((el) => [el.parentElement.dataset.size, line(el)])),
      pencils: [...chosen.querySelectorAll('.narrowed-pencil')].map(line),
      halo: chosen.querySelector('.halo') && getComputedStyle(chosen.querySelector('.halo')).color,
      dots: [...tray.querySelectorAll('.style-scope-dot')].map((el) => {
        const d = getComputedStyle(el);
        return { on: chosen.contains(el), fill: d.backgroundColor, halo: d.boxShadow };
      })
    };
  });
})()`;

interface SizeTray {
  tray: string;
  edge: string[];
  chosen: string[];
  lines: Record<string, number>;
  pencils: number[];
  halo: string | null;
  dots: Array<{ on: boolean; fill: string; halo: string }>;
}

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

/** The size trays' chosen and unchosen glyphs: the body's fill and stroke, and the button's face and ring. */
const GLYPHS = `(() => {
  ${COLOUR}
  return [...document.querySelectorAll('[data-glyphs]')].map((tray) => {
    const [other, chosen] = [...tray.querySelectorAll('button')].map((b) => {
      const parts = [...b.querySelector('svg').children].map((el) => getComputedStyle(el));
      const s = getComputedStyle(b);
      return { fills: parts.map((c) => c.fill), strokes: parts.map((c) => c.stroke), face: s.backgroundColor, color: s.color, shadow: s.boxShadow };
    });
    const same = (a, b) => { const x = rgba(a), y = rgba(b); return Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b)) <= 1; };
    return {
      tray: tray.dataset.glyphs,
      fills: [...other.fills, ...chosen.fills],
      inked: chosen.strokes.every((c) => same(c, chosen.color)),
      contrast: ratio(rgba(chosen.strokes[0]), rgba(chosen.face)),
      ring: chosen.shadow.includes('inset')
    };
  });
})()`;

interface Glyphs {
  tray: string;
  fills: string[];
  inked: boolean;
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

  it.each(['light', 'dark', 'forced'] as const)(
    'keeps a size tray’s chosen glyph an outline in the option’s ink, with no ring, in %s',
    async (look) => {
      await page.emulateMedia({ forcedColors: look === 'forced' ? 'active' : 'none' });
      await open(look === 'dark' ? 'dark' : 'light');
      const trays = (await page.evaluate(GLYPHS)) as Glyphs[];
      expect(trays.map((t) => t.tray)).toEqual(['plain', 'narrowed']);
      for (const t of trays) {
        expect(new Set(t.fills), t.tray).toEqual(new Set(['none']));
        expect(t.inked, t.tray).toBe(true);
        expect(t.contrast, t.tray).toBeGreaterThanOrEqual(3);
        expect(t.ring, t.tray).toBe(false);
      }
    }
  );

  const openSizes = (appearance: 'light' | 'dark', defining = false) =>
    page.setContent(
      `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><style>${css}</style><style>* { transition: none }</style><body style="margin:0"><div class="editor${defining ? ' defining' : ''}" style="display: block">${SIZES}</div></body></html>`
    );
  const styleOf = (selector: string, property: string) =>
    page.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)}))[${JSON.stringify(property)}]`);

  it.each([
    ['light', false],
    ['light', true],
    ['dark', false],
    ['dark', true]
  ] as const)('draws both size trays with a light edge and one chosen face, in %s (component design: %s)', async (appearance, defining) => {
    await page.emulateMedia({ forcedColors: 'none' });
    await openSizes(appearance, defining);
    const edge = await styleOf(`#ref-edge-${appearance}`, 'backgroundColor');
    const face = [
      await styleOf('#ref-face', 'backgroundColor'),
      await styleOf('#ref-face', 'color'),
      await styleOf('#ref-face', 'boxShadow')
    ];
    const dot = await styleOf(defining ? '#ref-plum' : '#ref-accent', 'backgroundColor');
    // On the chosen dark face a component's plum dot is a paler one, whichever size is chosen.
    const chosenDot = defining && appearance === 'dark' ? await styleOf('#ref-pale', 'backgroundColor') : dot;
    const trays = ((await page.evaluate(SIZE_TRAYS)) as SizeTray[]).filter((t) => !t.tray.endsWith('off'));
    expect(trays).toHaveLength(9);
    for (const t of trays) {
      expect(t.edge, t.tray).toEqual(['1px', edge]);
      // A size styled alone has the face, ink and lift any chosen size has.
      expect(t.chosen, t.tray).toEqual(face);
      // The chosen glyph's line is heavier, the smaller Phone's by more so the two draw alike; a pencil keeps its own.
      expect(t.lines, t.tray).toEqual({
        Desktop: t.tray.includes('Desktop') ? 3 : 2,
        Phone: t.tray.includes('Phone') ? 3.5 : t.tray.startsWith('toolbar') ? 2.29 : 2.33
      });
      expect(t.pencils, t.tray).toEqual(t.tray.startsWith('toolbar') && t.tray.endsWith('alone') ? [8, 2.75] : []);
      if (t.halo) expect(t.halo, t.tray).toBe(face[0]);
      expect(t.dots, t.tray).toHaveLength(t.tray.startsWith('band') ? 3 : 0);
      for (const d of t.dots) {
        expect(d.fill, t.tray).toBe(d.on ? chosenDot : dot);
        // Cut out of the face it sits on, or out of the tray.
        expect(d.halo.startsWith(face[0]), t.tray).toBe(d.on);
      }
    }
  });

  it.each(['light', 'dark'] as const)('answers the pointer on a size tray with a flat, lighter chosen face, in %s', async (appearance) => {
    await page.emulateMedia({ forcedColors: 'none' });
    await openSizes(appearance);
    const hover = [await styleOf('#ref-hover', 'backgroundColor'), await styleOf('#ref-face', 'color'), 'none'];
    for (const place of ['toolbar', 'band']) {
      const option = `[data-tray="${place} Phone"] [data-size="Desktop"]`;
      expect(await styleOf(option, 'backgroundColor'), place).toBe('rgba(0, 0, 0, 0)');
      await page.hover(option);
      expect([await styleOf(option, 'backgroundColor'), await styleOf(option, 'color'), await styleOf(option, 'boxShadow')], place).toEqual(
        hover
      );
      // The chosen size under the pointer stays as it is.
      const chosen = `[data-tray="${place} Phone"] [data-size="Phone"]`;
      await page.hover(chosen);
      expect(await styleOf(chosen, 'backgroundColor'), place).toBe(await styleOf('#ref-face', 'backgroundColor'));
    }
    // Edit and Preview answer alike, and keep the 3:1 edge and their glyphs' own line.
    const mode = '[data-mode] [aria-checked="false"]';
    await page.hover(mode);
    expect([await styleOf(mode, 'backgroundColor'), await styleOf(mode, 'color'), await styleOf(mode, 'boxShadow')]).toEqual(hover);
    expect(await styleOf('[data-mode]', 'borderTopColor')).toBe(
      await styleOf(appearance === 'light' ? '#ref-edge' : '#ref-edge-plain', 'backgroundColor')
    );
    expect(parseFloat(await styleOf('[data-mode] [aria-checked="true"] svg', 'strokeWidth'))).toBe(2);
  });

  it('keeps an unavailable size tray drawn off, and the system’s selected colours in forced colours', async () => {
    await page.emulateMedia({ forcedColors: 'none' });
    await openSizes('light');
    const strong = await styleOf('#ref-edge-dark', 'backgroundColor');
    const ink = await styleOf('#ref-off', 'backgroundColor');
    const off = ((await page.evaluate(SIZE_TRAYS)) as SizeTray[]).filter((t) => t.tray.endsWith('off'));
    expect(off).toHaveLength(4);
    for (const t of off) {
      expect(t.edge, t.tray).toEqual(['1px', strong]);
      expect(t.chosen.slice(1), t.tray).toEqual([ink, 'none']);
      // The pointer changes nothing on an option that cannot be chosen.
      const option = `[data-tray="${t.tray}"] [data-size][aria-checked="false"] >> nth=-1`;
      await page.hover(option);
      expect(
        await page.locator(option).evaluate((el) => {
          const s = getComputedStyle(el);
          return [(el as HTMLElement).matches(':hover'), s.backgroundColor, s.color];
        }),
        t.tray
      ).toEqual([true, 'rgba(0, 0, 0, 0)', ink]);
    }
    // Dark component design has a dot colour of its own, which the system's has to win over.
    await openSizes('dark', true);
    await page.emulateMedia({ forcedColors: 'active' });
    const system = await page.evaluate<string[]>(`(() => {
      const el = document.body.appendChild(document.createElement('div'));
      el.style.cssText = 'forced-color-adjust: none; background: SelectedItem; color: SelectedItemText';
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color, 'none'];
    })()`);
    for (const t of ((await page.evaluate(SIZE_TRAYS)) as SizeTray[]).filter((t) => !t.tray.endsWith('off'))) {
      expect(t.chosen, t.tray).toEqual(system);
      if (t.halo) expect(t.halo, t.tray).toBe(system[0]);
      for (const d of t.dots.filter((d) => d.on)) {
        expect(d.fill, t.tray).toBe(system[1]);
        expect(d.halo.startsWith(system[0]), t.tray).toBe(true);
      }
    }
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
