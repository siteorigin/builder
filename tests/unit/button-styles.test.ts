/**
 * Buttons in Site styles (#1475, #4184). Foundation's buttons take their corners from `radius.button`, which follows Pill
 * until it is given a value of its own, and their label from `text.button` (font, size, weight, case, letter
 * spacing). The label's size sizes the whole button, since its padding is in em. A change to either reaches every
 * button the theme draws and nothing else: badges and filter pills keep following Pill. The secondary (outlined)
 * button's text, edge and edge width are the site's too (`color.button-secondary`, `color.button-secondary-edge`,
 * `space.button-secondary-edge`): untouched it follows the text around it, and on dark and brand grounds it always does.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState, TokenDef } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme, listThemes, registerPacks } from '@catalogue/index';
import { restorePacks } from './fixtures/packs';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, generateTokensCss } from '@generator/index';
import { TYPE_SCALE_ROLES } from '@shared/type-scale';
import { buttonOnlyIds, buttonStyleIds, hasButtonStyles, tokenFollowers } from '@shared/button-styles';
import { menuTokens } from '@shared/styles';
import { evaluatePairs, pairsOf } from '@shared/contrast';
import { findTokenCycle } from '@engine/tokens';
import { routeCss } from './fixtures/route-css';

const THEMES = ['foundation', 'foundation-alt'];
const starter = (themeId = 'foundation') => {
  const s = createStarterState('blank', 'Buttons', false);
  return themeId === s.site.themeId ? s : { ...s, site: { ...s.site, themeId } };
};
const set = (s: ProjectState, tokenId: string, value: unknown) => applyOperations(s, [{ type: 'token.set', tokenId, value }]).state;
const declared = (themeId: string, id: string) => getTheme(themeId).tokens.find((t) => t.id === id);

describe.each(THEMES)('the %s theme', (themeId) => {
  const theme = getTheme(themeId);

  it('declares the button corners, following Pill, and the button label with the type buttons had', () => {
    expect(declared(themeId, 'radius.button')).toMatchObject({ group: 'radius', value: { token: 'radius.pill' } });
    expect(declared(themeId, 'text.button')).toMatchObject({
      group: 'text',
      value: { family: { token: 'font.body' }, size: '0.97rem', lineHeight: '1.2', weight: 550, tracking: '-0.005em', transform: 'none' }
    });
    expect(buttonStyleIds(theme.tokens)).toEqual({
      radius: 'radius.button',
      text: 'text.button',
      secondary: 'color.button-secondary',
      secondaryEdge: 'color.button-secondary-edge',
      secondaryEdgeWidth: 'space.button-secondary-edge'
    });
  });

  it('declares the secondary button following the text around it, with the edge it had', () => {
    expect(declared(themeId, 'color.button-secondary')).toMatchObject({ group: 'color', value: 'currentColor' });
    expect(declared(themeId, 'color.button-secondary-edge')).toMatchObject({
      group: 'color',
      value: 'color-mix(in srgb, currentColor 52%, transparent)'
    });
    expect(declared(themeId, 'space.button-secondary-edge')).toMatchObject({ group: 'space', value: '1px' });
    // A border width is never offered as a gap, padding or margin.
    expect(menuTokens(theme.tokens, 'space').map((t) => t.id)).not.toContain('space.button-secondary-edge');
    expect(menuTokens(theme.tokens, 'space').length).toBeGreaterThan(0);
    // A colour that follows the text has none of its own to link to, until it is given one.
    const colors = (tokens: TokenDef[]) => menuTokens(tokens, 'color').map((t) => t.id);
    expect(colors(theme.tokens)).toContain('color.brand');
    expect(colors(theme.tokens)).not.toContain('color.button-secondary');
    // One that follows it is hidden with it; a tint of the text of the site's own is its own to offer.
    const extra: TokenDef[] = [
      { id: 'color.custom-outline', label: 'Outline', group: 'color', value: { token: 'color.button-secondary' } },
      { id: 'color.custom-wash', label: 'Wash', group: 'color', value: 'color-mix(in srgb, currentColor 12%, transparent)' }
    ];
    expect(colors([...theme.tokens, ...extra])).not.toContain('color.custom-outline');
    expect(colors([...theme.tokens, ...extra])).toContain('color.custom-wash');
    expect(colors(theme.tokens)).not.toContain('color.button-secondary-edge');
    expect(colors(theme.tokens.map((t) => (t.id === 'color.button-secondary' ? { ...t, value: '#1f5a4c' } : t)))).toContain(
      'color.button-secondary'
    );
  });

  it('checks the secondary button’s own colours, once it has them, as it checks the primary button’s', () => {
    const pairs = theme.contrastPairs ?? [];
    const ids = (r: ReturnType<typeof evaluatePairs>) => r.map((x) => x.pair.id);
    // At rest its text is the text around it, which that text's own pairs check. Over its hover tint, and its edge (a
    // shade of it), are measured as drawn, and read.
    const untouched = evaluatePairs(theme.tokens, pairs);
    expect(ids(untouched).filter((id) => id.startsWith('secondary-button'))).toEqual([
      'secondary-button-hover-background',
      'secondary-button-hover-surface',
      'secondary-button-hover-surface-alt',
      'secondary-button-edge-background',
      'secondary-button-edge-surface',
      'secondary-button-edge-surface-alt'
    ]);
    expect(untouched.filter((r) => r.status !== 'pass')).toEqual([]);
    const result = (r: ReturnType<typeof evaluatePairs>, id: string) => r.find((x) => x.pair.id === id);
    // A paler Primary text, still readable on the page, leaves the edge (a shade of it) too faint.
    const grey = evaluatePairs(theme.tokens, pairs, undefined, { 'color.text': '#5f5f5f' });
    expect(result(grey, 'text-background')).toMatchObject({ status: 'pass' });
    expect(result(grey, 'secondary-button-edge-background')).toMatchObject({ status: 'fail' });
    // Primary text's own fix takes in the hover that follows it; the edge, which only a colour of its own can fix, is the edge's.
    expect(pairsOf(pairs, 'color.text', theme.tokens).map((p) => p.id)).toContain('secondary-button-hover-surface');
    expect(pairsOf(pairs, 'color.text', theme.tokens, { owned: true }).map((p) => p.id)).not.toContain('secondary-button-edge-surface');
    // A palette made anew still keeps it readable: it depends on the text all the same.
    expect(pairsOf(pairs, 'color.text', theme.tokens).map((p) => p.id)).toContain('secondary-button-edge-surface');
    // Through a colour it follows, too.
    const alias = [
      ...theme.tokens.map((t) => (t.id === 'color.button-secondary' ? { ...t, value: { token: 'color.custom-ink' } } : t)),
      { id: 'color.custom-ink', label: 'Ink', group: 'color' as const, value: 'currentColor' }
    ];
    expect(pairsOf(pairs, 'color.text', alias).map((p) => p.id)).toContain('secondary-button-hover-surface');
    expect(
      pairsOf(
        pairs,
        'color.text',
        theme.tokens.map((t) => (t.id === 'color.button-secondary' ? { ...t, value: '#000000' } : t))
      ).map((p) => p.id)
    ).not.toContain('secondary-button-edge-surface');
    // A text colour of its own takes the untouched edge with it.
    const own = evaluatePairs(theme.tokens, pairs, undefined, { 'color.button-secondary': '#000000' });
    expect(result(own, 'secondary-button-edge-background')).toMatchObject({ status: 'pass' });
    expect(
      result(evaluatePairs(theme.tokens, pairs, undefined, { 'color.button-secondary': '#888888' }), 'secondary-button-edge-background')
    ).toMatchObject({
      status: 'fail'
    });
    // A pale text and edge fail on all three light grounds, at rest and on hover.
    const pale = evaluatePairs(theme.tokens, pairs, undefined, {
      'color.button-secondary': '#d8d8d8',
      'color.button-secondary-edge': '#eeeeee'
    });
    const failing = pale.filter((r) => r.status === 'fail').map((r) => r.pair.id);
    for (const g of ['background', 'surface', 'surface-alt'])
      expect(failing).toEqual(
        expect.arrayContaining([`secondary-button-${g}`, `secondary-button-hover-${g}`, `secondary-button-edge-${g}`])
      );
    // The brand, which reads on every light ground, passes.
    const brand = evaluatePairs(theme.tokens, pairs, undefined, {
      'color.button-secondary': '#1f5a4c',
      'color.button-secondary-edge': '#1f5a4c'
    });
    expect(brand.filter((r) => r.pair.id.startsWith('secondary-button')).map((r) => r.status)).toEqual(Array(9).fill('pass'));
  });

  it('draws every button from them, with nothing about its shape or type fixed', () => {
    const rule = theme.baseCss.slice(theme.baseCss.indexOf('.so-btn {'), theme.baseCss.indexOf('}', theme.baseCss.indexOf('.so-btn {')));
    for (const v of [
      'radius-button',
      'text-button-family',
      'text-button-size',
      'text-button-weight',
      'text-button-line-height',
      'text-button-tracking',
      'text-button-transform'
    ])
      expect(rule).toContain(`var(--so-${v})`);
    expect(rule).not.toMatch(/radius-pill|font-body|font-weight: 550|letter-spacing: -0\.005em|font-size: 0\.97rem/);
    // The header's call to action, the pricing switch's track and the search and signup rows follow the buttons.
    const source = (id: string) => theme.components.find((c) => c.componentId === id)!.source!;
    // As it is, never in calc(), where a size such as x-large is not valid: on the bar, and in both phone menus.
    const cta = [...source('shell.header').matchAll(/\.so-header__cta \{([^}]*)\}/g)]
      .map((m) => m[1])
      .filter((d) => d.includes('font-size'));
    expect(cta).toHaveLength(3);
    for (const d of cta) expect(d).toContain('font-size: var(--so-text-button-size);');
    expect(source('pricing.toggle')).toMatch(/\.billing__switch \{[^}]*border-radius: var\(--so-radius-button\)/);
    for (const id of ['site.search', 'block.signup']) {
      expect(source(id), id).toContain('calc(var(--so-radius-button) - var(--so-space-2xs) - 1px)');
      expect(source(id), id).not.toContain('calc(var(--so-radius-pill) - var(--so-space-2xs) - 1px)');
    }
    // Badges and filter pills are not buttons: they stay pills.
    expect(theme.baseCss).toMatch(/\.so-filter__pill \{[^}]*border-radius: var\(--so-radius-pill\)/);
    expect(source('pricing.plans')).toMatch(/\.pricing__badge \{[^}]*border-radius: var\(--so-radius-pill\)/);
  });

  it('writes the defaults out as links and metrics, and a change to either as the site stylesheet', () => {
    const s0 = starter(themeId);
    const css0 = generateTokensCss(s0);
    expect(css0).toContain('--so-radius-button: var(--so-radius-pill);');
    expect(css0).toContain('--so-text-button-family: var(--so-font-body);');
    expect(css0).toContain('--so-text-button-weight: 550;');
    let s = set(s0, 'radius.button', '0px');
    s = set(s, 'text.button', {
      family: { token: 'font.display' },
      transform: 'uppercase',
      tracking: '0.08em',
      weight: 700,
      size: '1.125rem',
      lineHeight: '1.4'
    });
    const css = generateTokensCss(s);
    expect(css).toContain('--so-text-button-weight: 700;');
    expect(css).toContain('--so-text-button-line-height: 1.4;');
    expect(css).toContain('--so-radius-button: 0px;');
    expect(css).toContain('--so-text-button-family: var(--so-font-display);');
    expect(css).toContain('--so-text-button-transform: uppercase;');
    expect(css).toContain('--so-text-button-tracking: 0.08em;');
    expect(css).toContain('--so-text-button-size: 1.125rem;');
    // Pill itself is untouched.
    expect(css).toContain(`--so-radius-pill: ${declared(themeId, 'radius.pill')!.value};`);
    // A partial change keeps the other metrics; a reset goes back to following Pill.
    expect(set(s0, 'text.button', { weight: 700 }).tokens.overrides['text.button']).toEqual({
      family: { token: 'font.body' },
      size: '0.97rem',
      lineHeight: '1.2',
      weight: 700,
      tracking: '-0.005em',
      transform: 'none'
    });
    expect(generateTokensCss(set(s, 'radius.button', null))).toContain('--so-radius-button: var(--so-radius-pill);');
  });
});

describe('the type scale', () => {
  it('leaves the button label alone', () => {
    expect(TYPE_SCALE_ROLES).not.toContain('text.button');
  });
});

describe('the Buttons styles a theme declares', () => {
  const tok = (id: string, group: TokenDef['group'], value: TokenDef['value']): TokenDef => ({ id, label: id, group, value });

  it('are found only under their own ids and groups', () => {
    const none = { radius: null, text: null, secondary: null, secondaryEdge: null, secondaryEdgeWidth: null };
    expect(buttonStyleIds([])).toEqual(none);
    expect(hasButtonStyles(buttonStyleIds([]))).toBe(false);
    // A theme with only one of them still shows it; one of the wrong kind is not a button style.
    expect(buttonStyleIds([tok('radius.button', 'radius', '4px')])).toEqual({ ...none, radius: 'radius.button' });
    expect(
      buttonStyleIds([tok('text.button', 'text', { family: 'serif', size: '1rem', lineHeight: '1.2', weight: 500, tracking: '0' })])
    ).toEqual({ ...none, text: 'text.button' });
    expect(buttonStyleIds([tok('radius.button', 'space', '4px'), tok('text.button', 'font', 'serif')])).toEqual(none);
    // The secondary button alone is enough for a Buttons section; its colours are in Colors too, its width only here.
    const secondary = buttonStyleIds([
      tok('color.button-secondary', 'color', '#123456'),
      tok('space.button-secondary-edge', 'space', '2px'),
      tok('color.button-secondary-edge', 'space', '2px')
    ]);
    expect(secondary).toEqual({ ...none, secondary: 'color.button-secondary', secondaryEdgeWidth: 'space.button-secondary-edge' });
    expect(hasButtonStyles(secondary)).toBe(true);
    expect(buttonOnlyIds(secondary)).toEqual(['space.button-secondary-edge']);
  });

  it('take a secondary edge width only as a border width a button can give its padding to', () => {
    const at = (value: unknown) => applyOperations(starter(), [{ type: 'token.set', tokenId: 'space.button-secondary-edge', value }]);
    for (const ok of ['2px', '0.125rem', '8px']) expect(at(ok).state.tokens.overrides['space.button-secondary-edge']).toBe(ok);
    // With its unit, since the theme takes it from a length, where a bare 0 is not one.
    expect(at('0').state.tokens.overrides['space.button-secondary-edge']).toBe('0px');
    for (const bad of ['-1px', '10%', '9px', '0.75rem', 'clamp(1px, 1vw, 3px)', 'thick']) expect(() => at(bad), bad).toThrow(/edge width/);
    // Never another style, whose value could become one no border takes.
    expect(() => at({ token: 'space.2xs' })).toThrow(/width of its own/);
    // Any other spacing step still takes a percentage.
    expect(applyOperations(starter(), [{ type: 'token.set', tokenId: 'space.md', value: '10%' }]).state.tokens.overrides['space.md']).toBe(
      '10%'
    );
  });

  it('name the styles that already follow one, directly or along a chain, so a link to them is never offered', () => {
    // The indirect follower comes first, so one pass over the list would miss it.
    const tokens = [
      tok('radius.lg', 'radius', { token: 'radius.md' }),
      tok('radius.md', 'radius', { token: 'radius.pill' }),
      tok('radius.sm', 'radius', '6px'),
      tok('radius.pill', 'radius', { token: 'radius.button' }),
      tok('radius.button', 'radius', '0px'),
      tok('color.brand', 'color', { token: 'radius.button' })
    ];
    expect([...tokenFollowers(tokens, 'radius.button', 'radius')].sort()).toEqual(['radius.lg', 'radius.md', 'radius.pill']);
    expect([...tokenFollowers(tokens, 'radius.sm', 'radius')]).toEqual([]);
    // The colour picker's loop filter reads the same helper, within its own group.
    const colors = [
      tok('color.accent', 'color', { token: 'color.link' }),
      tok('color.link', 'color', { token: 'color.brand' }),
      tok('color.brand', 'color', '#123456')
    ];
    expect([...tokenFollowers(colors, 'color.brand', 'color')].sort()).toEqual(['color.accent', 'color.link']);
    expect([...tokenFollowers(colors, 'color.brand', 'radius')]).toEqual([]);
  });

  it('can all be put back in one step after Pill was made to follow the button corners', () => {
    let s = set(starter(), 'radius.button', '0px');
    s = set(s, 'radius.pill', { token: 'radius.button' });
    // Putting the button corners back first would make them follow Pill, which follows them.
    expect(() => applyOperations(s, [{ type: 'token.set', tokenId: 'radius.button', value: null }])).toThrow(/loop/);
    const back = applyOperations(s, [{ type: 'token.resetAll' }]).state;
    expect(back.tokens.overrides).toEqual({});
  });
});

describe('putting every style back on a theme whose colours follow each other', () => {
  afterAll(() => restorePacks());
  const color = (id: string, value: TokenDef['value']): TokenDef => ({ id: `color.${id}`, label: id.toUpperCase(), group: 'color', value });
  const link = (id: string) => ({ token: `color.${id}` });
  /** A project on a theme of these colours, with these light and dark values of its own. */
  function linked(themeColors: TokenDef[], light: Record<string, unknown>, dark: Record<string, unknown>): ProjectState {
    const base = getTheme('foundation');
    registerPacks([
      ...listThemes().filter((t) => t.id !== 'linked'),
      { ...base, id: 'linked', name: 'Linked', tokens: [...base.tokens, ...themeColors] }
    ]);
    const s = starter();
    const own = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`color.${k}`, v]));
    return {
      ...s,
      site: { ...s.site, themeId: 'linked' },
      tokens: {
        ...s.tokens,
        overrides: own(light) as ProjectState['tokens']['overrides'],
        darkOverrides: own(dark) as NonNullable<ProjectState['tokens']['darkOverrides']>
      }
    };
  }
  /** The project with every style put back in one step, which must leave nothing of the owner's and no loop in either palette. */
  function resetAll(s: ProjectState): ProjectState {
    expect(findTokenCycle(s)).toBeNull();
    const back = applyOperations(s, [{ type: 'token.resetAll' }]).state;
    expect(back.tokens.overrides).toEqual({});
    expect(findTokenCycle(back)).toBeNull();
    return back;
  }

  it('resets styles that cannot all be put back one at a time in their saved order, or along the theme chains', () => {
    const saved = linked(
      [
        color('a', link('u')),
        color('u', link('b')),
        color('b', link('y')),
        color('x', link('a')),
        color('w', link('x')),
        color('v', '#111111'),
        color('y', '#222222')
      ],
      { x: '#333333', a: link('v'), b: link('w') },
      { u: '#444444', w: '#555555', v: link('b'), y: link('x') }
    );
    expect(() =>
      applyOperations(
        saved,
        Object.keys(saved.tokens.overrides).map((tokenId) => ({ type: 'token.set' as const, tokenId, value: null }))
      )
    ).toThrow(/loop/);
    resetAll(saved);
    resetAll(
      linked(
        [
          color('a', link('c')),
          color('b', link('a')),
          color('c', link('d')),
          color('f', link('b')),
          color('d', '#111111'),
          color('e', '#222222')
        ],
        { b: link('e'), a: '#333333', c: link('f') },
        { a: '#444444', f: '#555555', d: link('b'), e: link('c') }
      )
    );
  });

  it('resets a style an old dark link would loop through, with the dark palette made from the restored colors', () => {
    // A follows B in the theme; A has a color of its own, and in the dark palette B follows A (#2201).
    const s = linked([color('a', link('b')), color('b', '#111111')], { a: '#333333' }, { b: link('a') });
    expect(() => applyOperations(s, [{ type: 'token.set', tokenId: 'color.a', value: null }])).toThrow(/loop/);
    const back = resetAll(s);
    const fresh = applyOperations({ ...s, tokens: { ...s.tokens, overrides: {}, darkOverrides: undefined } }, [
      { type: 'token.setColorScheme', mode: 'system' }
    ]).state;
    expect(back.tokens.darkOverrides).toEqual(fresh.tokens.darkOverrides);
  });
});

const BROWSER = existsSync(chromium.executablePath());
let browser: Browser | undefined;
beforeAll(async () => {
  if (BROWSER) browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath(), timeout: 30_000 });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

type Look = {
  radius: string;
  family: string;
  size: string;
  weight: string;
  transform: string;
  tracking: string;
  lineHeight: string;
  height: number;
  paddingTop: string;
};

describe.runIf(BROWSER)('a button in a browser', () => {
  /** A primary button, a text button and a filter pill, under the stylesheets a site loads, in the order it loads them. */
  async function looks(s: ProjectState): Promise<Record<'primary' | 'text' | 'pill', Look>> {
    const files = generateProject(s);
    const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
      '\n'
    );
    const tab = await browser!.newPage({ viewport: { width: 1200, height: 600 } });
    try {
      await tab.setContent(
        `<!doctype html><html><head><style>${css}</style></head><body><a id="primary" class="so-btn so-btn--primary" href="#">Book a visit</a> <a id="text" class="so-btn so-btn--text" href="#">See services</a> <button id="pill" class="so-filter__pill">All</button></body></html>`
      );
      return (await tab.evaluate(`(() => Object.fromEntries(['primary', 'text', 'pill'].map((id) => {
        const el = document.getElementById(id);
        const c = getComputedStyle(el);
        return [id, { radius: c.borderTopLeftRadius, family: c.fontFamily, size: c.fontSize, weight: c.fontWeight, transform: c.textTransform, tracking: c.letterSpacing, lineHeight: c.lineHeight, height: Math.round(el.getBoundingClientRect().height), paddingTop: c.paddingTop }];
      })))()`)) as Record<'primary' | 'text' | 'pill', Look>;
    } finally {
      await tab.close();
    }
  }

  it('looks as it always did until Buttons is changed', async () => {
    const { primary, text, pill } = await looks(starter());
    expect(primary).toMatchObject({ radius: '999px', weight: '550', transform: 'none', size: '15.52px' });
    expect(primary.family).toMatch(/Inter/);
    expect(primary.height).toBeGreaterThanOrEqual(46);
    expect(text.radius).toBe('0px');
    expect(pill.radius).toBe('999px');
  });

  it('takes its corners and label from Buttons, while pills stay pills and text buttons stay flat', async () => {
    let s = set(starter(), 'radius.button', '4px');
    s = set(s, 'text.button', {
      family: { token: 'font.display' },
      transform: 'uppercase',
      tracking: '0.08em',
      weight: 700,
      size: '1.25rem',
      lineHeight: '1.5'
    });
    const { primary, text, pill } = await looks(s);
    expect(primary.lineHeight).toBe('30px');
    expect(primary).toMatchObject({ radius: '4px', weight: '700', transform: 'uppercase', size: '20px', tracking: '1.6px' });
    expect(primary.family).toMatch(/Fraunces/);
    // The padding is in em, so a bigger label makes a bigger button.
    expect(primary.paddingTop).toBe('14px');
    expect(primary.height).toBeGreaterThan(46);
    // A text button takes the label's type, and keeps its own flat shape.
    expect(text).toMatchObject({
      radius: '0px',
      transform: 'uppercase',
      weight: '700',
      size: '20px',
      tracking: '1.6px',
      paddingTop: '4px'
    });
    expect(text.family).toMatch(/Fraunces/);
    expect(pill.radius).toBe('999px');
  });

  type Secondary = { color: string; edge: string; width: string; height: number; paddingTop: string };
  /** A colour the browser computed, as 0-255 channels and an alpha: its float precision differs from one Chromium to the next. */
  const channels = (css: string) => {
    const n = (css.match(/[\d.]+/g) ?? []).map(Number);
    const srgb = css.startsWith('color(srgb');
    return [...n.slice(0, 3).map((x) => Math.round(srgb ? x * 255 : x)), n[3] ?? 1];
  };
  /**
   * A secondary button on the page, on a dark band, on a light card inside that band, on a brand band, and one the
   * Inspector coloured, with a primary button beside the first, under the stylesheets a site loads.
   */
  async function secondaries(
    s: ProjectState
  ): Promise<Record<'page' | 'band' | 'card' | 'brand' | 'styled', Secondary> & { primary: number }> {
    const files = generateProject(s);
    const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
      '\n'
    );
    const tab = await browser!.newPage({ viewport: { width: 1200, height: 800 } });
    try {
      await tab.setContent(
        `<!doctype html><html><head><style>${css} body { color: rgb(10, 20, 30); } .x--tone-inverse { color: rgb(240, 240, 230); background: #14211d; } .x--tone-brand { color: rgb(255, 255, 255); background: #1f5a4c; } .so-surface { color: rgb(25, 26, 24); background: #fff; }</style></head><body>` +
          `<a id="primary" class="so-btn so-btn--primary" href="#">Start</a> <a id="page" class="so-btn so-btn--secondary" href="#">About</a>` +
          `<section class="x--tone-inverse"><a id="band" class="so-btn so-btn--secondary" href="#">About</a><div class="so-surface"><a id="card" class="so-btn so-btn--secondary" href="#">About</a></div></section>` +
          `<section class="x--tone-brand"><a id="brand" class="so-btn so-btn--secondary" href="#">About</a></section>` +
          `<a id="styled" class="so-btn so-btn--secondary" style="--so-btn-fg: rgb(200, 0, 0)" href="#">About</a></body></html>`
      );
      return (await tab.evaluate(`(() => ({ primary: Math.round(document.getElementById('primary').getBoundingClientRect().height), ...Object.fromEntries(['page', 'band', 'card', 'brand', 'styled'].map((id) => {
        const el = document.getElementById(id);
        const c = getComputedStyle(el);
        return [id, { color: c.color, edge: c.borderTopColor, width: c.borderTopWidth, height: Math.round(el.getBoundingClientRect().height), paddingTop: c.paddingTop }];
      })) }))()`)) as Record<'page' | 'band' | 'card' | 'brand' | 'styled', Secondary> & { primary: number };
    } finally {
      await tab.close();
    }
  }

  it('draws a secondary button as it always did until Buttons is changed', async () => {
    const b = await secondaries(starter());
    // The text around it, an edge of that text at 52%, 1px, and the size of a primary button.
    expect(b.page).toMatchObject({ color: 'rgb(10, 20, 30)', width: '1px' });
    expect(channels(b.page.edge)).toEqual([10, 20, 30, 0.52]);
    expect(b.page.height).toBe(b.primary);
    expect(b.band).toMatchObject({ color: 'rgb(240, 240, 230)', width: '1px' });
    expect(b.card.color).toBe('rgb(25, 26, 24)');
    expect(b.styled.color).toBe('rgb(200, 0, 0)');
  });

  it('takes its colours and edge from Buttons on light grounds, and the text around it on dark and brand ones', async () => {
    let s = set(starter(), 'color.button-secondary', '#1f5a4c');
    s = set(s, 'color.button-secondary-edge', { token: 'color.accent' });
    s = set(s, 'space.button-secondary-edge', '3px');
    const b = await secondaries(s);
    expect(b.page).toMatchObject({ color: 'rgb(31, 90, 76)', edge: 'rgb(217, 143, 72)', width: '3px' });
    // The heavier edge comes out of the padding: the button stays the size of a primary one.
    expect(b.page.height).toBe(b.primary);
    expect(parseFloat(b.page.paddingTop)).toBeCloseTo(15.52 * 0.7 - 2, 1);
    // A light card in a dark band starts afresh, with the site's colours.
    expect(b.card).toMatchObject({ color: 'rgb(31, 90, 76)', edge: 'rgb(217, 143, 72)', width: '3px' });
    // On the dark band and the brand one it follows their text, edge and all, and keeps the width.
    expect(b.band).toMatchObject({ color: 'rgb(240, 240, 230)', width: '3px' });
    expect(channels(b.band.edge)).toEqual([240, 240, 230, 0.52]);
    expect(b.brand).toMatchObject({ color: 'rgb(255, 255, 255)', width: '3px' });
    expect(channels(b.brand.edge)).toEqual([255, 255, 255, 0.52]);
    // A colour the Inspector gives a button still wins.
    expect(b.styled.color).toBe('rgb(200, 0, 0)');
  });

  it('follows Pill until it has corners of its own', async () => {
    const following = await looks(set(starter(), 'radius.pill', '10px'));
    expect(following.primary.radius).toBe('10px');
    const own = await looks(set(set(starter(), 'radius.button', '2px'), 'radius.pill', '10px'));
    expect(own.primary.radius).toBe('2px');
    expect(own.pill.radius).toBe('10px');
    // Linked to another step, it follows that step instead.
    const md = await looks(set(set(starter(), 'radius.button', { token: 'radius.md' }), 'radius.md', '3px'));
    expect(md.primary.radius).toBe('3px');
    expect(md.pill.radius).toBe('999px');
  });
});
