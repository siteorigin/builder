/**
 * Visitor light and dark palettes (issue #389): the dark palette made from the light one, the edits that keep it, and
 * what the generated site gets in each mode. A site with one palette gets exactly what it always did.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ProjectState, TokenDef } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { darkBlocksKeep, findTokenCycle } from '@engine/tokens';
import { validateState } from '@pipeline/validate';
import { RUNTIME_DIR, STYLES_DIR, generateProject, generateTokensCss } from '@generator/index';
import { effectiveTokens } from '@engine/effective-tokens';
import { GenerationCache } from '@generator/cache';
import { THEME_TOGGLE_FILE, themeBootstrap, themeStorageKey, themeToggleJs } from '@generator/color-scheme';
import { siteColors, themeColorMeta } from '@generator/site-icons';
import { colorSchemeMode, deriveDarkPalette, withDarkPalette } from '@shared/color-scheme';
import { evaluatePairs, type ContrastPair } from '@shared/contrast';
import { parseColor, rgbToOklab } from '@shared/color';
import { tokensSummary } from '../../src/agent/context';
import { fieldKey } from '@shared/held';

const fresh = () => createStarterState('business', 'Palette Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const withMode = (s: ProjectState, mode: 'single' | 'system' | 'toggle') => run(s, { type: 'token.setColorScheme', mode });
const pairsOf = (s: ProjectState) => getTheme(s.site.themeId).contrastPairs ?? [];
const failing = (s: ProjectState, scheme: 'light' | 'dark') =>
  evaluatePairs(effectiveTokens(s, scheme), pairsOf(s)).filter((r) => r.status !== 'pass');

describe('the dark palette made from the light one', () => {
  it('keeps every pair Foundation sets against each other readable, the same every time', () => {
    const s = fresh();
    const dark = deriveDarkPalette(effectiveTokens(s), getTheme(s.site.themeId).tokens, pairsOf(s));
    expect(dark).toEqual(deriveDarkPalette(effectiveTokens(s), getTheme(s.site.themeId).tokens, pairsOf(s)));
    expect(Object.values(dark).every((v) => typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v))).toBe(true);
    const tokens = withDarkPalette(effectiveTokens(s), dark);
    const results = evaluatePairs(tokens, pairsOf(s));
    expect(results.length).toBeGreaterThan(10);
    expect(results.filter((r) => r.status !== 'pass')).toEqual([]);
    // Dark grounds, light text, and the brand's hue kept.
    expect(dark['color.background']).toMatch(/^#[0-2]/);
    expect(dark['color.text']).toMatch(/^#[d-f]/);
  });

  it('turns a theme’s error colours light and keeps them red, with their messages and field edges readable (#1016)', () => {
    const s = fresh();
    const pairs = pairsOf(s);
    expect(pairs.filter((p) => p.fg.startsWith('color.error'))).toHaveLength(8);
    const light = effectiveTokens(s);
    const theme = getTheme(s.site.themeId).tokens;
    expect(evaluatePairs(light, pairs).filter((r) => r.status !== 'pass')).toEqual([]);
    const dark = deriveDarkPalette(light, theme, pairs);
    expect(evaluatePairs(withDarkPalette(light, dark), pairs).filter((r) => r.status !== 'pass')).toEqual([]);
    // Both error colours turn light and stay red: one for the dark grounds, one for dark sections.
    for (const id of ['color.error', 'color.error-on-inverse']) {
      const [L, a, b] = rgbToOklab(parseColor(String(dark[id]))!);
      expect(L, id).toBeCloseTo(0.78, 2);
      expect(Math.hypot(a, b), id).toBeGreaterThan(0.06);
      expect(Math.abs((((Math.atan2(b, a) * 180) / Math.PI - 27 + 540) % 360) - 180), id).toBeLessThan(20);
    }
  });

  it('follows the brand the author chose, and stays readable for a bright one', () => {
    const s = run(
      fresh(),
      { type: 'token.set', tokenId: 'color.brand', value: '#ff2d55' },
      { type: 'token.set', tokenId: 'color.accent', value: '#ffe600' }
    );
    const on = withMode(s, 'system');
    expect(on.tokens.darkOverrides?.['color.brand']).not.toEqual(withMode(fresh(), 'system').tokens.darkOverrides?.['color.brand']);
    expect(failing(on, 'dark')).toEqual([]);
  });

  it('turns the colors of a theme with roles of its own dark too, and keeps each hue', () => {
    const theme: TokenDef[] = [
      { id: 'color.paper', label: 'Paper', group: 'color', value: '#ffffff' },
      { id: 'color.ink', label: 'Ink', group: 'color', value: '#222222' },
      { id: 'color.sea', label: 'Sea', group: 'color', value: '#1f6fbf' }
    ];
    const pairs: ContrastPair[] = [{ id: 'ink', use: 'Ink on paper', fg: 'color.ink', bg: 'color.paper', state: 'rest', group: 'ink' }];
    const dark = deriveDarkPalette(theme, theme, pairs);
    const L = (id: string) => rgbToOklab(parseColor(String(dark[id]))!)[0];
    expect(L('color.paper')).toBeLessThan(0.3);
    expect(L('color.ink')).toBeGreaterThan(0.7);
    expect(evaluatePairs(withDarkPalette(theme, dark), pairs).every((r) => r.status === 'pass')).toBe(true);
    // A blue stays blue.
    const [, a, b] = rgbToOklab(parseColor(String(dark['color.sea']))!);
    const [, a0, b0] = rgbToOklab(parseColor('#1f6fbf')!);
    expect(Math.abs(Math.atan2(b, a) - Math.atan2(b0, a0))).toBeLessThan(0.15);
    // A color of the site's own keeps its light value.
    const own: TokenDef = { id: 'color.custom-x', label: 'X', group: 'color', value: '#123456' };
    expect(deriveDarkPalette([...theme, own], theme, pairs)).not.toHaveProperty('color.custom-x');
    // A site's value that cannot be read takes its lightness from the theme's; a translucent overlay is left as it is.
    const site = theme.map((t) => (t.id === 'color.paper' ? { ...t, value: 'color-mix(in srgb, white 50%, white)' } : t));
    const scrim: TokenDef = { id: 'color.scrim', label: 'Scrim', group: 'color', value: 'rgb(0 0 0 / 0.5)' };
    const made = deriveDarkPalette([...site, scrim], [...theme, scrim], pairs);
    expect(rgbToOklab(parseColor(String(made['color.paper']))!)[0]).toBeLessThan(0.3);
    expect(made).not.toHaveProperty('color.scrim');
    // A colour the theme draws from the text around it (#4184) follows the text again in the dark when the site's own
    // cannot be mirrored; one that can be is mirrored, and an untouched one is left to follow the text.
    const label: TokenDef = { id: 'color.button-secondary', label: 'Secondary button', group: 'color', value: 'currentColor' };
    const tinted = { ...label, value: 'rgb(20 40 60 / 0.6)' };
    expect(deriveDarkPalette([...theme, tinted], [...theme, label], pairs)['color.button-secondary']).toBe('currentColor');
    expect(
      rgbToOklab(
        parseColor(
          String(deriveDarkPalette([...theme, { ...label, value: '#1f5a4c' }], [...theme, label], pairs)['color.button-secondary'])
        )!
      )[0]
    ).toBeGreaterThan(0.6);
    expect(deriveDarkPalette([...theme, label], [...theme, label], pairs)).not.toHaveProperty('color.button-secondary');
  });

  it('keeps a role that follows another following it, within the dark palette', () => {
    const s = run(fresh(), { type: 'token.set', tokenId: 'color.brand-strong', value: { token: 'color.brand' } });
    const on = withMode(s, 'system');
    expect(on.tokens.darkOverrides).not.toHaveProperty('color.brand-strong');
    const dark = effectiveTokens(on, 'dark');
    expect(dark.find((t) => t.id === 'color.brand-strong')?.value).toEqual({ token: 'color.brand' });
  });
});

describe('choosing the palettes', () => {
  it('makes the dark palette the first time, keeps it while one palette is chosen, and makes it again on request', () => {
    const s = fresh();
    expect(colorSchemeMode(s.tokens)).toBe('single');
    expect(s.tokens).not.toHaveProperty('colorSchemeMode');
    expect(s.tokens).not.toHaveProperty('darkOverrides');
    const on = withMode(s, 'system');
    expect(on.tokens.colorSchemeMode).toBe('system');
    expect(Object.keys(on.tokens.darkOverrides ?? {})).toContain('color.background');
    const edited = run(on, { type: 'token.set', tokenId: 'color.background', value: '#000000', scheme: 'dark' });
    const off = withMode(edited, 'single');
    expect(off.tokens).not.toHaveProperty('colorSchemeMode');
    expect(off.tokens.darkOverrides?.['color.background']).toBe('#000000');
    // Turned on straight to the switch, it is made too.
    expect(withMode(s, 'toggle').tokens.darkOverrides).toEqual(on.tokens.darkOverrides);
    // Back on (either way), as it was left.
    expect(withMode(off, 'toggle').tokens.darkOverrides?.['color.background']).toBe('#000000');
    const remade = run(edited, { type: 'token.setColorScheme', mode: 'system', regenerate: true });
    expect(remade.tokens.darkOverrides?.['color.background']).toBe(on.tokens.darkOverrides?.['color.background']);
    expect(() => run(off, { type: 'token.setColorScheme', mode: 'single', regenerate: true })).toThrow(/one palette/);
  });

  it('makes the dark palette again from the restored colors when every style is reset, shown or kept (#2201)', () => {
    const created = applyOperations(fresh(), [{ type: 'token.create', group: 'color', label: 'Sea green', value: '#2e8b57' }]);
    const sea = created.results[0].tokenId as string;
    const edited = run(
      created.state,
      { type: 'token.set', tokenId: 'color.brand', value: '#0a7d32' },
      { type: 'token.setColorScheme', mode: 'toggle' },
      { type: 'token.set', tokenId: 'color.accent', value: '#ff5a5f', scheme: 'dark' },
      { type: 'token.set', tokenId: sea, value: '#9fe0bb', scheme: 'dark' }
    );
    // What "Remake dark colors" gives for the restored light palette.
    const remade = withMode(created.state, 'toggle').tokens.darkOverrides;
    for (const mode of ['toggle', 'system', 'single'] as const) {
      const before = withMode(edited, mode);
      const back = run(before, { type: 'token.resetAll' });
      expect(back.tokens.overrides).toEqual({});
      expect(back.tokens.darkOverrides).toEqual(remade);
      expect(back.tokens.colorSchemeMode).toBe(before.tokens.colorSchemeMode);
      // Your own style keeps its light color; its dark one goes with the old palette, as when it is remade.
      expect(back.tokens.custom).toEqual(before.tokens.custom);
      expect(back.tokens.darkOverrides).not.toHaveProperty(sea);
      expect(validateState(back).filter((d) => d.severity === 'error')).toEqual([]);
    }
  });

  it('resets every style without making a dark palette the site never had (#2201)', () => {
    const edited = run(fresh(), { type: 'token.set', tokenId: 'color.brand', value: '#0a7d32' });
    const back = run(edited, { type: 'token.resetAll' });
    expect(back.tokens).toEqual(fresh().tokens);
    // Dark colors imported components brought, for colors of their own, stay staged for the first palette.
    const created = applyOperations(edited, [{ type: 'token.create', group: 'color', label: 'Foam', value: '#e8f4f0' }]);
    const foam = created.results[0].tokenId as string;
    const pending = structuredClone(created.state);
    pending.tokens.darkOverrides = { [foam]: '#ffffff' };
    pending.tokens.darkPending = true;
    const staged = run(pending, { type: 'token.resetAll' });
    expect(staged.tokens.overrides).toEqual({});
    expect(staged.tokens.darkOverrides).toEqual({ [foam]: '#ffffff' });
    expect(staged.tokens.darkPending).toBe(true);
  });

  it('sets, links and resets dark colors, and only colors, only with a dark palette', () => {
    const s = fresh();
    expect(() => run(s, { type: 'token.set', tokenId: 'color.text', value: '#ffffff', scheme: 'dark' })).toThrow(/one palette/);
    const on = withMode(s, 'toggle');
    expect(() => run(on, { type: 'token.set', tokenId: 'space.md', value: '20px', scheme: 'dark' })).toThrow(/Only colors/);
    expect(() => run(on, { type: 'token.set', tokenId: 'color.text', value: 'red; x', scheme: 'dark' })).toThrow();
    expect(() => run(on, { type: 'token.set', tokenId: 'color.text', value: { token: 'space.md' }, scheme: 'dark' })).toThrow(
      /color style/
    );
    // A link must lead to a color further along too.
    const dangling = structuredClone(on);
    dangling.tokens.darkOverrides!['color.accent'] = { token: 'color.gone' };
    expect(() => run(dangling, { type: 'token.set', tokenId: 'color.focus', value: { token: 'color.accent' }, scheme: 'dark' })).toThrow(
      /does not exist/
    );
    const linked = run(on, { type: 'token.set', tokenId: 'color.focus', value: { token: 'color.accent' }, scheme: 'dark' });
    expect(linked.tokens.darkOverrides?.['color.focus']).toEqual({ token: 'color.accent' });
    // The light palette is untouched by dark edits.
    expect(linked.tokens.overrides).toEqual(s.tokens.overrides);
    const reset = run(linked, { type: 'token.set', tokenId: 'color.focus', value: null, scheme: 'dark' });
    expect(reset.tokens.darkOverrides).not.toHaveProperty('color.focus');
    expect(effectiveTokens(reset, 'dark').find((t) => t.id === 'color.focus')?.value).toEqual(
      effectiveTokens(reset).find((t) => t.id === 'color.focus')?.value
    );
    expect(validateState(linked).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('refuses links that loop once the dark palette is laid over the light one, turned on or not', () => {
    // Dark Accent follows Brand; Brand has no dark color of its own and follows Accent in the light palette: each map
    // alone is fine, together they loop in the dark palette.
    let s = withMode(fresh(), 'system');
    s = run(
      s,
      { type: 'token.set', tokenId: 'color.brand', value: null, scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' }, scheme: 'dark' }
    );
    expect(() => run(s, { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.accent' } })).toThrow(
      /dark palette's colors refer to each other in a loop/
    );
    expect(() => run(withMode(s, 'single'), { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.accent' } })).toThrow(
      /loop/
    );
    // The other way round too: a dark link that closes a loop through light links.
    const lit = run(fresh(), { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.accent' } });
    const on = run(withMode(lit, 'system'), { type: 'token.set', tokenId: 'color.brand', value: null, scheme: 'dark' });
    expect(() => run(on, { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' }, scheme: 'dark' })).toThrow(/loop/);
    // A hand-edited loop is reported.
    const hand = structuredClone(on);
    hand.tokens.darkOverrides!['color.accent'] = { token: 'color.brand' };
    expect(['color.brand', 'color.accent']).toContain(findTokenCycle(hand));
  });

  it('keeps the dark palette right when one of your own colors is replaced or removed', () => {
    let s = withMode(fresh(), 'toggle');
    const created = applyOperations(s, [{ type: 'token.create', group: 'color', label: 'Sea green', value: '#2e8b57' }]);
    const sea = created.results[0].tokenId as string;
    s = run(
      created.state,
      { type: 'token.set', tokenId: sea, value: '#9fe0bb', scheme: 'dark' },
      { type: 'token.set', tokenId: 'color.focus', value: { token: sea }, scheme: 'dark' }
    );
    // Used only by the dark palette, it still needs a replacement or its value kept.
    expect(() => run(s, { type: 'token.remove', tokenId: sea })).toThrow(/is used 1 time/);
    // Named in a dark color's CSS, it cannot be removed at all until that changes.
    const mixed = run(s, {
      type: 'token.set',
      tokenId: 'color.muted',
      value: `color-mix(in srgb, var(--so-${sea.replace('.', '-')}) 50%, white)`,
      scheme: 'dark'
    });
    expect(() => run(mixed, { type: 'token.remove', tokenId: sea, detach: true })).toThrow(/dark palette's "Muted text"/);
    const shouted = run(s, {
      type: 'token.set',
      tokenId: 'color.muted',
      value: `color-mix(in srgb, VAR(--so-${sea.replace('.', '-')}) 50%, white)`,
      scheme: 'dark'
    });
    expect(() => run(shouted, { type: 'token.remove', tokenId: sea, replacementTokenId: 'color.brand' })).toThrow(
      /dark palette's "Muted text"/
    );
    // Replaced: the dark palette's link moves with every other use.
    const replaced = run(s, { type: 'token.remove', tokenId: sea, replacementTokenId: 'color.accent' });
    expect(replaced.tokens.darkOverrides?.['color.focus']).toEqual({ token: 'color.accent' });
    expect(replaced.tokens.darkOverrides).not.toHaveProperty(sea);
    // Kept as values: each palette keeps the color it showed.
    const kept = run(s, { type: 'token.remove', tokenId: sea, detach: true });
    expect(kept.tokens.darkOverrides?.['color.focus']).toBe('#9fe0bb');
    expect(kept.tokens.darkOverrides).not.toHaveProperty(sea);
    // A light link to it, with no dark color of its own, kept the dark color it showed.
    const aliased = run(
      s,
      { type: 'token.set', tokenId: 'color.border', value: { token: sea } },
      { type: 'token.set', tokenId: 'color.border', value: null, scheme: 'dark' }
    );
    const detached = run(aliased, { type: 'token.remove', tokenId: sea, detach: true });
    expect(detached.tokens.overrides['color.border']).toBe('#2e8b57');
    expect(detached.tokens.darkOverrides?.['color.border']).toBe('#9fe0bb');
    // Used directly by a page, a color that differs between palettes cannot be kept as one value.
    const home = s.pages[s.site.homePageId];
    const styled = run(s, {
      type: 'node.setStyle',
      owner: { kind: 'page', id: home.id },
      nodeId: home.rootIds[0],
      scope: 'base',
      property: 'color',
      value: { token: sea }
    } as EditOperation);
    expect(() => run(styled, { type: 'token.remove', tokenId: sea, detach: true })).toThrow(/different color in the dark palette/);
    // The panel never offers keeping the value there (#2307): it agrees with the engine.
    expect(
      darkBlocksKeep(
        styled,
        styled.tokens.custom.find((t) => t.id === sea)!
      )
    ).toBe(true);
    expect(
      darkBlocksKeep(
        s,
        s.tokens.custom.find((t) => t.id === sea)!
      )
    ).toBe(false);
    // So too while the dark palette is turned off: turning it back on must find the page as it was.
    expect(() => run(withMode(styled, 'single'), { type: 'token.remove', tokenId: sea, detach: true })).toThrow(
      /kept for when it is turned back on/
    );
    expect(
      run(withMode(styled, 'single'), { type: 'token.remove', tokenId: sea, replacementTokenId: 'color.brand' }).tokens.custom.some(
        (t) => t.id === sea
      )
    ).toBe(false);
  });

  it('keeps no dark colour for a theme colour while the dark palette is still to be made, which makes its own then (#1441)', () => {
    // A colour an imported component brought, with its dark colour kept for when the site first has a dark palette.
    const created = applyOperations(fresh(), [{ type: 'token.create', group: 'color', label: 'Foam', value: '#e8f4f0' }]);
    const foam = created.results[0].tokenId as string;
    const pending = structuredClone(created.state);
    pending.tokens.darkOverrides = { [foam]: '#ffffff' };
    pending.tokens.darkPending = true;
    const s = run(
      pending,
      { type: 'token.set', tokenId: 'color.background', value: { token: foam } },
      { type: 'token.set', tokenId: 'color.border', value: { token: foam } }
    );
    const custom = applyOperations(s, [{ type: 'token.create', group: 'color', label: 'Mist', value: { token: foam } }]);
    const mist = custom.results[0].tokenId as string;
    const detached = run(custom.state, { type: 'token.remove', tokenId: foam, detach: true });
    expect(detached.tokens.overrides['color.background']).toBe('#e8f4f0');
    expect(detached.tokens.darkOverrides).not.toHaveProperty('color.background');
    expect(detached.tokens.darkOverrides).not.toHaveProperty('color.border');
    // A colour of the site's own gets none made: it keeps the dark colour it followed.
    expect(detached.tokens.darkOverrides?.[mist]).toBe('#ffffff');
    // Turned on: the theme's colours are made from the light palette, the site's own kept.
    const on = run(detached, { type: 'token.setColorScheme', mode: 'system' });
    const theme = getTheme(on.site.themeId);
    expect(on.tokens.darkOverrides).toEqual({
      ...deriveDarkPalette(effectiveTokens(detached), theme.tokens, theme.contrastPairs ?? []),
      [mist]: '#ffffff'
    });
  });
});

describe('what the site gets in each mode', () => {
  const files = (s: ProjectState, instrument = false) => generateProject(s, { instrument });
  const tokensCss = (s: ProjectState) => files(s).get(`${STYLES_DIR}/tokens.css`)!;

  it('gives a site with one palette exactly what it always had, whatever dark colors it keeps', () => {
    const plain = fresh();
    const css = tokensCss(plain);
    // No palette rules: the only media rules are the site grid's count at each width (#4902).
    expect(css).not.toMatch(/color-scheme|data-so-theme/);
    expect(css.match(/@media [^{]*\{\n\t[^{]*\{\n\t\t([\w-]+):/g)?.every((r) => r.includes('--so-grid-columns-at-width'))).toBe(true);
    expect(css.endsWith('}\n')).toBe(true);
    // Turned on and off again: the kept dark colors change nothing.
    const off = withMode(
      run(withMode(plain, 'toggle'), { type: 'token.set', tokenId: 'color.text', value: '#ffffff', scheme: 'dark' }),
      'single'
    );
    expect(off.tokens.darkOverrides).toBeDefined();
    for (const instrument of [false, true]) expect([...files(off, instrument)]).toEqual([...files(plain, instrument)]);
    const layout = files(plain).get('src/routes/+layout.svelte')!;
    expect(layout).not.toContain('localStorage');
    expect(layout).not.toContain('ThemeToggle');
    expect(files(plain).has(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).toBe(false);
    expect(files(plain).get(`${RUNTIME_DIR}/visitor-text.js`)).not.toContain('themeToggle');
    expect(files(plain).get(`${STYLES_DIR}/site.css`)).not.toContain('so-theme-toggle');
  });

  it('adds the dark palette on screens that ask for dark, and prints the light one, for a site that follows the device', () => {
    const base = fresh();
    const s = withMode(base, 'system');
    const css = tokensCss(s);
    const light = tokensCss(base);
    // The light palette is as it was, and says so.
    expect(css.startsWith(light.slice(0, -2))).toBe(true);
    expect(css).toContain('\tcolor-scheme: light;\n}');
    expect(css).toContain('@media screen and (prefers-color-scheme: dark) {\n\t:root {\n\t\tcolor-scheme: dark;');
    expect(css).toContain(`\t\t--so-color-background: ${s.tokens.darkOverrides!['color.background']};`);
    expect(css).toContain(`\t\t--so-color-text: ${s.tokens.darkOverrides!['color.text']};`);
    expect(css).toContain('@media print {\n\t:root {\n\t\tcolor-scheme: light;');
    expect(css).not.toContain('data-so-theme');
    // Only the stylesheet and the browser's theme colour change: no switch, no script. The dark colour comes first,
    // for a device set to dark, and the light one applies otherwise.
    const layout = files(s).get('src/routes/+layout.svelte')!;
    expect(themeColorMeta(base)).toBe(`<meta name="theme-color" content="${s.tokens.overrides['color.brand'] ?? '#1f5a4c'}" />`);
    expect(themeColorMeta(s)).toBe(
      `<meta name="theme-color" content="${s.tokens.darkOverrides!['color.brand']}" media="(prefers-color-scheme: dark)" />\n\t${themeColorMeta(base)}`
    );
    expect(layout).toEqual(files(base).get('src/routes/+layout.svelte')!.replace(themeColorMeta(base), themeColorMeta(s)));
    expect(layout).not.toContain('MutationObserver');
    expect(files(s).has(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).toBe(false);
  });

  it('names the switch in the page’s language inside the site’s own header on a page in another (issue #2841)', () => {
    const base = withMode(fresh(), 'toggle');
    const about = Object.values(base.pages).find((p) => p.title === 'About')!.id;
    const s = run(base, { type: 'page.update', pageId: about, language: 'ar' });
    for (const instrument of [false, true]) {
      const layout = files(s, instrument).get('src/routes/+layout.svelte')!;
      expect(layout).toContain('const toggleLang = visitorTextLang(() => shellHeaderLang);');
      expect(layout).toContain("return startThemeToggle(() => text().themeToggle, () => toggleLang('themeToggle'));");
      expect(() => compile(layout, { generate: 'client', filename: '+layout.svelte', runes: true })).not.toThrow();
    }
    // The switch marks its name with the language it is given, and takes the mark off again when given none.
    const toggle = files(s).get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)!;
    expect(toggle).toContain('export function startThemeToggle(label, lang) {');
    expect(toggle).toContain("if (said) button.lang = said;\n\t\telse button.removeAttribute('lang');");
    // The site's header on its own pages says nothing more.
    expect(files(base).get('src/routes/+layout.svelte')).toContain('return startThemeToggle(() => text().themeToggle);');
  });

  it('adds the switch, its rules and the remembered choice for a site whose visitors switch', () => {
    const s = run(withMode(fresh(), 'toggle'), {
      type: 'token.set',
      tokenId: 'color.focus',
      value: { token: 'color.accent' },
      scheme: 'dark'
    });
    const css = tokensCss(s);
    expect(css).toContain('@media screen and (prefers-color-scheme: dark) {\n\t:root:not([data-so-theme="light"]) {');
    expect(css).toContain('@media screen {\n\t:root[data-so-theme="dark"] {');
    expect(css).toContain('\t\t--so-color-focus: var(--so-color-accent);');
    expect(css).toContain('\t.so-theme-toggle {\n\t\tdisplay: none !important;');
    const clean = files(s);
    const layout = clean.get('src/routes/+layout.svelte')!;
    expect(layout).toContain(`<svelte:head>\n\t${themeBootstrap(themeStorageKey(s))}`);
    expect(themeStorageKey(s)).toBe(`so-theme:${s.manifest.projectId}`);
    expect(layout).toContain(`import { followThemeChoice, startThemeToggle } from '../lib/siteorigin/runtime/${THEME_TOGGLE_FILE}';`);
    expect(layout).toContain('return startThemeToggle(() => text().themeToggle);');
    // Every page follows a choice made in another tab, a page that hides the header too (#1421): its own effect, never
    // behind the header's.
    expect(layout).toContain(
      "\tconst showFooter = $derived(!pagesWithoutFooter.has(page.route.id ?? ''));\n\t// Every page, header or not, follows a choice made in another tab of the site.\n\t$effect(() => followThemeChoice());\n"
    );
    expect(layout.match(/followThemeChoice\(/g)).toHaveLength(1);
    expect(clean.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).toContain('export function followThemeChoice()');
    // The browser's theme colour follows the visitor's choice as well as the device, on every page.
    const [light, dark] = [siteColors(effectiveTokens(s)).brand, siteColors(effectiveTokens(s, 'dark')).brand];
    expect(light).not.toBe(dark);
    expect(layout).toContain(
      `<meta name="theme-color" content={chosenScheme === 'light' ? "${light}" : "${dark}"} media="(prefers-color-scheme: dark)" />\n\t<meta name="theme-color" content={chosenScheme === 'dark' ? "${dark}" : "${light}"} />`
    );
    // Read at once (a remembered choice is already on <html>), then whenever it changes.
    expect(layout).toContain('\t\tread();\n\t\tconst watch = new MutationObserver(read);');
    expect(layout).toContain("watch.observe(root, { attributes: true, attributeFilter: ['data-so-theme'] });");
    expect(layout).toContain('return () => watch.disconnect();');
    expect(clean.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).toContain('localStorage.setItem(KEY, next)');
    expect(clean.get(`${RUNTIME_DIR}/visitor-text.js`)).toContain('"themeToggle": "Dark mode"');
    expect(clean.get(`${STYLES_DIR}/site.css`)).toContain('.so-theme-toggle {');
    // The editor's preview has the switch but remembers nothing, so the canvas's own Light and Dark stay in charge.
    const dev = files(s, true);
    expect(dev.get('src/routes/+layout.svelte')).not.toContain('localStorage');
    expect(dev.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).not.toContain('localStorage');
    // Its presses ask the canvas for the other palette, which the bridge passes on, and never set one of its own.
    expect(dev.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).toContain("new CustomEvent('siteorigin:color-scheme'");
    expect(dev.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).not.toContain('root.dataset.soTheme =');
    expect(themeToggleJs('k', true)).toEqual(
      dev.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)!.replace(JSON.stringify(themeStorageKey(s)), '"k"')
    );
    expect(dev.get('src/routes/+layout.svelte')).toContain('startThemeToggle');
    expect(dev.get('src/routes/+layout.svelte')).not.toContain('followThemeChoice');
    expect(dev.get(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`)).not.toContain('followThemeChoice');
    for (const [path, source] of [...clean, ...dev])
      if (path.endsWith('.svelte'))
        for (const generate of ['server', 'client'] as const)
          expect(() => compile(source, { filename: path, generate, runes: true }), path).not.toThrow();
  });

  it('never writes an unsafe or broken dark declaration from a hand-edited document', () => {
    const s = withMode(fresh(), 'toggle');
    s.tokens.darkOverrides = {
      'color.text': '#fff; } body { visibility: hidden',
      'color.muted': { token: 'space.md' },
      'space.md': '99px',
      'color.border': 12 as never,
      'color.nope': '#000',
      'color.focus': { token: 'color.gone' },
      'color.accent': '12px'
    };
    const css = generateTokensCss(s);
    expect(css).not.toContain('visibility');
    expect(css).not.toMatch(/--so-color-muted: var\(--so-space/);
    expect(css).not.toMatch(/\t\t--so-space-md/);
    expect(css).not.toContain('--so-color-border: 12');
    expect(css).not.toContain('--so-color-nope');
    expect(css).not.toContain('color-gone');
    expect(css).not.toContain('--so-color-accent: 12px');
    // Everything that reads the dark palette leaves it out alike: the color shows its light value.
    expect(effectiveTokens(s, 'dark').find((t) => t.id === 'color.accent')?.value).toEqual(
      effectiveTokens(s).find((t) => t.id === 'color.accent')?.value
    );
    // Each one left out is said.
    const said = validateState(s).filter((d) => d.message.includes('dark palette'));
    expect(said.filter((d) => d.severity === 'warning')).toHaveLength(5);
    expect(said.map((d) => d.message).join('\n')).toMatch(/"space\.md", which is not a color/);
    // A link that leads nowhere is an error, as in the light palette, so no edit can bring one in.
    expect(said.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([
      `The dark palette's "color.muted" follows "space.md", which is not a color style.`,
      `The dark palette's "color.focus" follows "color.gone", which does not exist.`
    ]);
  });

  it('makes again only what a change of palettes reaches, the same bytes as a full run', () => {
    const cache = new GenerationCache();
    let s = fresh();
    for (const mode of ['toggle', 'system', 'single', 'toggle'] as const) {
      s = withMode(s, mode);
      for (const opts of [{}, { instrument: true }]) expect([...generateProject(s, opts, cache)]).toEqual([...generateProject(s, opts)]);
    }
    s = run(s, { type: 'token.set', tokenId: 'color.text', value: '#fafafa', scheme: 'dark' });
    expect([...generateProject(s, {}, cache)]).toEqual([...generateProject(s)]);
    // A page reads no token, so a dark color leaves it as it was.
    expect(cache.made).toContain('tokens.css');
    expect(cache.made.some((k) => k.startsWith('page:'))).toBe(false);
  });
});

describe('the assistant and held edits', () => {
  it('tells the assistant each color in both palettes', () => {
    expect(tokensSummary(fresh()).find((t) => t.id === 'color.text')).not.toHaveProperty('darkValue');
    const s = withMode(fresh(), 'system');
    const text = tokensSummary(s).find((t) => t.id === 'color.text');
    expect(text).toMatchObject({ darkValue: s.tokens.darkOverrides!['color.text'], darkOverridden: true });
    expect(tokensSummary(s).find((t) => t.id === 'space.md')).not.toHaveProperty('darkValue');
    const reset = run(s, { type: 'token.set', tokenId: 'color.text', value: null, scheme: 'dark' });
    expect(tokensSummary(reset).find((t) => t.id === 'color.text')).toMatchObject({
      darkValue: effectiveTokens(reset).find((t) => t.id === 'color.text')?.value,
      darkOverridden: false
    });
  });

  it('keeps a dark color and its light one as different fields', () => {
    const light: EditOperation = { type: 'token.set', tokenId: 'color.brand', value: '#000000' };
    expect(fieldKey([light])).not.toBe(fieldKey([{ ...light, scheme: 'dark' } as EditOperation]));
    expect(fieldKey([{ ...light, scheme: 'dark' } as EditOperation])).toContain('["scheme","dark"]');
    expect(fieldKey([{ ...light, scheme: 'dark' } as EditOperation])).toBe(
      fieldKey([{ ...light, value: '#ffffff', scheme: 'dark' } as EditOperation])
    );
  });
});
