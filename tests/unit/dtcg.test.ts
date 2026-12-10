/**
 * Design tokens from a W3C DTCG file (#5371, shared/dtcg.ts): read into saved styles, reviewed and applied to Site
 * styles in one change (token.applyPreset), with every token left out said by its path.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectSession } from '../../src/main/project/session';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { effectiveTokens } from '@engine/effective-tokens';
import { previewStylePreset } from '@engine/style-preset';
import { generateTokensCss } from '@generator/tokens';
import { readPresetStyles } from '@shared/style-preset';
import {
  DTCG_MAX_TEXT,
  DTCG_MAX_TOKENS,
  dtcgColor,
  dtcgDimension,
  dtcgFontFamily,
  dtcgThemeTokens,
  readDtcgTokens,
  type DtcgImport
} from '@shared/dtcg';

const fresh = () => createStarterState('business', 'Studio', false);
const themeOf = (s: ProjectState) => getTheme(s.site.themeId).tokens;
const read = (file: unknown, s: ProjectState = fresh()) => {
  const r = readDtcgTokens(JSON.stringify(file), themeOf(s));
  if ('error' in r) throw new Error(r.error);
  return r;
};
const reason = (r: DtcgImport, path: string) => r.skipped.find((x) => x.path === path)?.reason;
const value = (s: ProjectState, id: string) => effectiveTokens(s).find((t) => t.id === id)?.value;
const srgb = (r: number, g: number, b: number, alpha?: number) => ({
  colorSpace: 'srgb',
  components: [r, g, b],
  ...(alpha === undefined ? {} : { alpha })
});

/** A file as a design tool writes one: primitives, semantic aliases, sizes, fonts and a few tokens not imported. */
const FILE = {
  color: {
    $type: 'color',
    palette: {
      blue: { $value: srgb(0, 0.4, 0.8), $description: 'The brand blue.' },
      ink: { $value: '#111111' }
    },
    brand: { $value: '{color.palette.blue}' },
    overlay: { $value: srgb(0, 0, 0, 0.5) },
    wide: { $value: { colorSpace: 'display-p3', components: [1, 0, 0] } }
  },
  spacing: {
    $type: 'dimension',
    md: { $value: { value: 20, unit: 'px' } },
    huge: { $value: { value: 6, unit: 'rem' } },
    vw: { $value: { value: 4, unit: 'vw' } }
  },
  radius: { $type: 'dimension', md: { $value: { value: 10, unit: 'px' } }, card: { $value: '{radius.md}' } },
  size: { $type: 'dimension', icon: { $value: { value: 24, unit: 'px' } } },
  font: { $type: 'fontFamily', body: { $value: ['Georgia', 'serif'] } },
  motion: { $type: 'duration', fast: { $value: { value: 100, unit: 'ms' } } }
};

/** Every path in `r` is either mapped or left out, never both. */
const disjoint = (r: DtcgImport) => {
  const mapped = new Set(r.mapped.map((m) => m.path));
  expect(r.skipped.filter((x) => mapped.has(x.path))).toEqual([]);
};

describe('reading a DTCG file', () => {
  it('converts colors, sizes and fonts, maps paths onto the theme and adds the rest as the author’s own', () => {
    const r = read(FILE);
    expect(r.tokens).toBe(13);
    // A theme style named by the path takes the value; `spacing.md` names `space.md`.
    expect(r.styles.overrides['space.md']).toBe('20px');
    expect(r.styles.overrides['radius.md']).toBe('10px');
    expect(r.styles.overrides['font.body']).toBe("'Georgia', serif");
    expect(r.styles.themeTokens['space.md']).toEqual({ group: 'space', label: expect.any(String) });
    const blue = r.styles.custom.find((t) => t.id === 'color.custom-palette-blue')!;
    expect(blue).toMatchObject({ group: 'color', label: 'Palette blue', value: '#0066cc', description: 'The brand blue.' });
    expect(r.styles.custom.find((t) => t.id === 'color.custom-palette-ink')?.value).toBe('#111111');
    expect(r.styles.custom.find((t) => t.id === 'color.custom-overlay')?.value).toBe('rgb(0 0 0 / 0.5)');
    expect(r.styles.custom.find((t) => t.id === 'space.custom-huge')?.value).toBe('6rem');
    expect(r.mapped).toHaveLength(9);
    disjoint(r);
    // Saved styles take it as it is: what the import builds passes the op's own checks.
    expect(readPresetStyles(JSON.parse(JSON.stringify(r.styles)))).toEqual(r.styles);
  });

  it('gives each alias the value it leads to', () => {
    const r = read(FILE);
    expect(r.styles.overrides['color.brand']).toBe('#0066cc');
    expect(r.styles.custom.find((t) => t.id === 'radius.custom-card')?.value).toBe('10px');
    // The target is left out (no spacing or radius name), and the alias still takes its value.
    const s = read({ size: { $type: 'dimension', base: { $value: { value: 8, unit: 'px' } } }, radius: { sm: { $value: '{size.base}' } } });
    expect(s.styles.overrides['radius.sm']).toBe('8px');
    expect(reason(s, 'size.base')).toMatch(/spacing or radius/);
    // Through every hop of a chain.
    const hops = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`h${i}`, { $value: i ? `{color.h${i - 1}}` : '#123456' }]));
    const chain = read({ color: { $type: 'color', ...hops, text: { $value: '{color.h11}' } } });
    expect(chain.styles.overrides['color.text']).toBe('#123456');
  });

  it('says why each token is left out, by its path, and maps none of them', () => {
    const r = read(FILE);
    expect(reason(r, 'color.wide')).toMatch(/Only sRGB colors.*display-p3/);
    expect(reason(r, 'spacing.vw')).toMatch(/Only px and rem.*vw/);
    expect(reason(r, 'size.icon')).toMatch(/spacing or radius/);
    expect(reason(r, 'motion.fast')).toMatch(/Durations are not imported/);
    expect(r.skipped).toHaveLength(4);
    disjoint(r);
  });

  it('names a missing alias target and the loop an alias makes', () => {
    const r = read({
      color: {
        $type: 'color',
        a: { $value: '{color.b}' },
        b: { $value: '{color.c}' },
        c: { $value: '{color.a}' },
        into: { $value: '{color.b}' },
        lost: { $value: '{color.gone}' },
        chain: { $value: '{color.lost}' },
        deep: { $value: '{color.chain}' }
      }
    });
    expect(reason(r, 'color.a')).toBe('It refers to itself in a loop: {color.a} → {color.b} → {color.c} → {color.a}.');
    expect(reason(r, 'color.b')).toBe('It refers to itself in a loop: {color.b} → {color.c} → {color.a} → {color.b}.');
    expect(reason(r, 'color.c')).toBe('It refers to itself in a loop: {color.c} → {color.a} → {color.b} → {color.c}.');
    expect(reason(r, 'color.into')).toBe('It follows {color.b}, which leads into a loop through {color.b}.');
    expect(reason(r, 'color.lost')).toBe('It follows {color.gone}, which the file doesn’t have.');
    expect(reason(r, 'color.chain')).toBe('It follows {color.lost}, which leads to {color.gone}, which the file doesn’t have.');
    expect(reason(r, 'color.deep')).toBe('It follows {color.chain}, which leads to {color.gone}, which the file doesn’t have.');
    expect(r.mapped).toEqual([]);
    // However long the name a chain ends at, every reason stays short.
    const far = `x${'y'.repeat(5000)}`;
    const many = read({
      color: { $type: 'color', ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`a${i}`, { $value: `{${far}}` }])) }
    });
    expect(many.skipped).toHaveLength(50);
    expect(Math.max(...many.skipped.map((x) => x.reason.length))).toBeLessThan(160);
  });

  it('walks a long failing chain once, with reasons of a bounded length', () => {
    const n = DTCG_MAX_TOKENS;
    const ring = Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, { $value: `{color.c${(i + 1) % n}}` }]));
    const line = Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, { $value: `{color.c${i + 1}}` }]));
    for (const group of [ring, line]) {
      const started = performance.now();
      const r = read({ color: { $type: 'color', ...group } });
      expect(performance.now() - started).toBeLessThan(1000);
      expect(r.skipped).toHaveLength(n);
      expect(Math.max(...r.skipped.map((x) => x.reason.length))).toBeLessThan(200);
    }
  });

  it('takes a type from the token itself, then the token it follows, then its group', () => {
    const r = read({ base: { $type: 'color', red: { $value: '#ff0000' } }, color: { danger: { $value: '{base.red}' } } });
    expect(r.styles.custom.find((t) => t.id === 'color.custom-danger')?.value).toBe('#ff0000');
    // A color alias in a group of fonts is a color: the token it follows says so before the group.
    const typed = read({
      base: { $type: 'color', red: { $value: '#ff0000' } },
      font: { $type: 'fontFamily', red: { $value: '{base.red}' } }
    });
    expect(typed.styles.custom.find((t) => t.id === 'color.custom-font-red')?.value).toBe('#ff0000');
    // Its own $type comes before the one it follows: a dimension alias to a color is no color.
    const own = read({
      base: { $type: 'color', red: { $value: '#ff0000' } },
      spacing: { odd: { $type: 'dimension', $value: '{base.red}' } }
    });
    expect(reason(own, 'spacing.odd')).toMatch(/not a px or rem size/);
    expect(reason(read({ thing: { $value: '#fff' } }), 'thing')).toMatch(/no \$type/);
  });

  it('reads a group’s $root token and a whole-token $ref', () => {
    const r = read({
      color: {
        $type: 'color',
        accent: { $root: { $value: '#ff8800' }, soft: { $value: '#ffddbb' } },
        brand: { $value: '{color.accent.$root}' },
        sea: { $value: '#0a7a8f' },
        surface: { $ref: '#/color/sea/$value' },
        border: { $ref: '#/color/sea' },
        inside: { $ref: '#/color/sea/$value/components/0' },
        far: { $ref: 'other.json#/color/sea' },
        text: { $value: '{color.surface}' }
      }
    });
    // A $root token sets its group's style, and aliases name it by $root.
    expect(r.styles.overrides['color.accent']).toBe('#ff8800');
    expect(r.styles.overrides['color.brand']).toBe('#ff8800');
    expect(r.mapped.find((m) => m.id === 'color.accent')?.path).toBe('color.accent.$root');
    expect(r.styles.overrides['color.surface']).toBe('#0a7a8f');
    expect(r.styles.overrides['color.border']).toBe('#0a7a8f');
    expect(r.styles.overrides['color.text']).toBe('#0a7a8f');
    expect(reason(r, 'color.inside')).toMatch(/inside a value/);
    expect(reason(r, 'color.far')).toMatch(/outside the file/);
    // Tokens left out on the way are counted with the rest.
    expect(r.tokens).toBe(9);
    disjoint(r);
    // A pointer may be percent-encoded; a group with a $ref beside its tokens extends another, which is not read.
    const more = read({
      color: {
        $type: 'color',
        'Brand Blue': { $value: '#0000ff' },
        link: { $ref: '#/color/Brand%20Blue' },
        a: { b: { $value: '#00ff00' } },
        'a~b': { $value: '#ff0000' },
        split: { $ref: '#/color/a%2Fb' },
        tilde: { $ref: '#/color/a~0b' }
      },
      kit: { $ref: '#/color', extra: { $type: 'color', $value: '#000000' } }
    });
    expect(more.styles.custom.find((t) => t.id === 'color.custom-link')?.value).toBe('#0000ff');
    // An encoded slash parts steps, as a slash does; `~0` is a tilde in a name.
    expect(more.styles.custom.find((t) => t.id === 'color.custom-split')?.value).toBe('#00ff00');
    expect(more.styles.custom.find((t) => t.id === 'color.custom-tilde')?.value).toBe('#ff0000');
    expect(reason(more, 'kit')).toMatch(/extends another/);
    expect(more.mapped.map((m) => m.path)).not.toContain('kit.extra');
  });

  it('sets a theme style whatever its ID looks like', () => {
    const r = readDtcgTokens(JSON.stringify({ brand: { $type: 'color', $value: '#000000' } }), [
      { id: 'brand', group: 'color', label: 'Brand' }
    ]);
    expect('error' in r ? r.error : r.styles.overrides).toEqual({ brand: '#000000' });
  });

  it('gives an exact path a theme style before another word for its kind, whatever the order', () => {
    const r = read({ colors: { brand: { $type: 'color', $value: '#0000ff' } }, color: { brand: { $type: 'color', $value: '#ff0000' } } });
    expect(r.styles.overrides['color.brand']).toBe('#ff0000');
    expect(r.styles.custom.find((t) => t.value === '#0000ff')?.id).toBe('color.custom-brand');
  });

  it('reads typography, keeping a theme text style’s casing and font settings', () => {
    const s = fresh();
    const r = read(
      {
        font: { $type: 'fontFamily', brand: { $value: 'Georgia' } },
        typography: {
          $type: 'typography',
          h1: {
            $value: {
              fontFamily: '{font.brand}',
              fontSize: { value: 48, unit: 'px' },
              fontWeight: 'bold',
              lineHeight: 1.1,
              letterSpacing: { value: -0.02, unit: 'rem' }
            }
          },
          eyebrow: { $value: { fontFamily: 'Georgia', fontSize: '12px', fontWeight: 600, lineHeight: 1.2, letterSpacing: '1px' } },
          broken: {
            $value: { fontFamily: 'Georgia', fontSize: { value: 2, unit: 'em' }, fontWeight: 400, lineHeight: 1, letterSpacing: '0px' }
          },
          heavy: { $value: { fontFamily: 'Georgia', fontSize: '12px', fontWeight: 'extra-black', lineHeight: 1, letterSpacing: '0px' } },
          tiny: { $value: { fontFamily: 'Georgia', fontSize: '-12px', fontWeight: 400, lineHeight: 1, letterSpacing: '0px' } },
          flat: { $value: { fontFamily: 'Georgia', fontSize: '12px', fontWeight: 400, lineHeight: 0.00001, letterSpacing: '0px' } },
          long: {
            $value: {
              fontFamily: Array.from({ length: 5 }, (_, i) => `${'Very Long Family Name '.repeat(3)}${i}`),
              fontSize: '12px',
              fontWeight: 400,
              lineHeight: 1,
              letterSpacing: '0px'
            }
          }
        }
      },
      s
    );
    expect(r.styles.overrides['text.h1']).toEqual({
      family: "'Georgia'",
      size: '48px',
      lineHeight: '1.1',
      weight: 700,
      tracking: '-0.02rem'
    });
    const eyebrow = themeOf(s).find((t) => t.id === 'text.eyebrow')!.value as Record<string, unknown>;
    expect(eyebrow.transform).toBe('uppercase');
    expect(r.styles.overrides['text.eyebrow']).toMatchObject({ size: '12px', weight: 600, transform: 'uppercase' });
    // The casing and font settings the site gave its eyebrow are kept, not the theme's.
    const own = applyOperations(s, [
      { type: 'token.set', tokenId: 'text.eyebrow', value: { transform: 'lowercase', features: '"smcp" 1', variations: '"wdth" 90' } }
    ]).state;
    const mine = readDtcgTokens(
      JSON.stringify({
        typography: {
          $type: 'typography',
          eyebrow: { $value: { fontFamily: 'Georgia', fontSize: '12px', fontWeight: 600, lineHeight: 1.2, letterSpacing: '1px' } }
        }
      }),
      dtcgThemeTokens(themeOf(own), own.tokens.overrides)
    );
    if ('error' in mine) throw new Error(mine.error);
    expect(mine.styles.overrides['text.eyebrow']).toMatchObject({ transform: 'lowercase', features: '"smcp" 1', variations: '"wdth" 90' });
    const kept = applyOperations(own, [{ type: 'token.applyPreset', styles: mine.styles }]).state;
    expect(value(kept, 'text.eyebrow')).toMatchObject({ size: '12px', transform: 'lowercase', features: '"smcp" 1' });
    expect(reason(r, 'typography.broken')).toMatch(/font size: Only px and rem/);
    expect(reason(r, 'typography.heavy')).toMatch(/weight is 950: text styles take weights from 100 to 900/);
    expect(reason(r, 'typography.tiny')).toMatch(/font size must be larger than 0/);
    expect(reason(r, 'typography.flat')).toMatch(/line height must be a number larger than 0/);
    expect(reason(r, 'typography.long')).toMatch(/longer than 200 characters/);
    disjoint(r);
    // Applied, the theme's eyebrow keeps its casing.
    const after = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]).state;
    expect(value(after, 'text.eyebrow')).toMatchObject({ size: '12px', transform: 'uppercase' });
  });

  it('refuses what is not a tokens file, and bounds what it reads', () => {
    expect(readDtcgTokens('{', [])).toEqual({ error: expect.stringMatching(/not JSON/) });
    expect(readDtcgTokens('[1]', [])).toEqual({ error: expect.stringMatching(/not a design tokens file/) });
    expect(readDtcgTokens('{}', [])).toEqual({ error: 'The file holds no design tokens.' });
    expect(readDtcgTokens(' '.repeat(DTCG_MAX_TEXT + 1), [])).toEqual({ error: expect.stringMatching(/larger than/) });
    // Its size as it is saved: fewer characters than the limit, more bytes.
    const multibyte = JSON.stringify({ color: { $type: 'color', a: { $value: '#000000', $description: '界'.repeat(400_000) } } });
    expect(multibyte.length).toBeLessThan(DTCG_MAX_TEXT);
    expect(readDtcgTokens(multibyte, [])).toEqual({ error: expect.stringMatching(/larger than 1 MB/) });
    const many = {
      color: { $type: 'color', ...Object.fromEntries(Array.from({ length: 2005 }, (_, i) => [`c${i}`, { $value: '#000000' }])) }
    };
    const r = read(many);
    expect(r.tokens).toBe(2000);
    expect(r.skipped.filter((x) => /more than/.test(x.reason)).map((x) => x.path)).toEqual(['color.c2000']);
    // The author's own styles stop at a project's limit.
    expect(r.styles.custom).toHaveLength(200);
    expect(r.styles.custom.at(-1)?.id).toBe('color.custom-c199');
    expect(r.skipped.filter((x) => /at most 200/.test(x.reason)).length).toBe(1800);
    let deep: Record<string, unknown> = { leaf: { $type: 'color', $value: '#000000' } };
    for (let i = 0; i < 30; i++) deep = { [`g${i}`]: deep };
    expect(read(deep).skipped[0].reason).toMatch(/nest more than 24/);
    let fits: Record<string, unknown> = { leaf: { $type: 'color', $value: '#000000' } };
    for (let i = 0; i < 20; i++) fits = { [`g${i}`]: fits };
    expect(read(fits).mapped).toHaveLength(1);
    // Long names are not copied into every path below them, and a file of anything is looked at only so far.
    const longName = 'n'.repeat(150);
    const wide = read({
      [longName]: Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`c${i}`, { $type: 'color', $value: '#000000' }]))
    });
    expect(wide.skipped).toHaveLength(1);
    expect(wide.skipped[0].path.length).toBeLessThan(130);
    // Names each within bounds, nested past the longest path, are not read below it either.
    let tall: Record<string, unknown> = { leaf: { $type: 'color', $value: '#000000' } };
    for (let i = 0; i < 4; i++) tall = { [`${'g'.repeat(90)}${i}`]: tall };
    const t = read(tall);
    expect(t.mapped).toEqual([]);
    expect(t.skipped[0].reason).toMatch(/too long to read/);
    const junk = read({ ...Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`x${i}`, 1])) });
    expect(junk.skipped).toHaveLength(5001);
    expect(junk.skipped.at(-1)?.reason).toMatch(/more than 5000 entries/);
  });

  it('reports names, references and groups it can’t take', () => {
    const r = read({
      'a.b': { $type: 'color', $value: '#000000' },
      ref: { $type: 'color', $value: { $ref: '#/color/x' } },
      ext: { $extends: '{color}', x: { $type: 'color', $value: '#000000' } },
      note: 'hello',
      color: { $type: 'color', [`${'x'.repeat(100)}`]: { $value: '#000000' } }
    });
    expect(reason(r, 'a.b')).toMatch(/brace or a dot/);
    expect(reason(r, 'ref')).toMatch(/\$ref inside a value/);
    expect(reason(r, 'ext')).toMatch(/\$extends/);
    expect(reason(r, 'note')).toMatch(/neither a token/);
    // Room is left for the numbers two styles of the same name take.
    expect(reason(r, `color.${'x'.repeat(100)}`)).toMatch(/too long/);
    expect(r.mapped).toEqual([]);
  });

  it('converts single values', () => {
    expect(dtcgColor({ colorSpace: 'srgb', components: ['none', 1, 0] })).toEqual({ ok: true, value: '#00ff00' });
    expect(dtcgColor({ colorSpace: 'srgb', components: [2, 0, 0], hex: '#abcdef' })).toEqual({ ok: true, value: '#abcdef' });
    expect(dtcgColor({ colorSpace: 'srgb', components: [0, 0, 0], alpha: 2 }).ok).toBe(false);
    expect(dtcgColor('red').ok).toBe(false);
    // A short hex is the same color as the object form gives.
    expect(dtcgColor('#FFF')).toEqual(dtcgColor({ colorSpace: 'srgb', components: [1, 1, 1] }));
    expect(dtcgColor('#f00f')).toEqual({ ok: true, value: '#ff0000' });
    expect(dtcgColor('#f008')).toEqual({ ok: true, value: '#ff000088' });
    expect(dtcgColor('#ff0000ff')).toEqual({ ok: true, value: '#ff0000' });
    expect(dtcgDimension('1.50rem')).toEqual({ ok: true, value: '1.5rem' });
    expect(dtcgDimension(`${'9'.repeat(24)}px`).ok).toBe(false);
    expect(dtcgDimension({ value: 1e308, unit: 'px' }).ok).toBe(false);
    // A long run of digits is turned away at once, never backtracked over.
    const started = performance.now();
    expect(dtcgDimension(`${'1'.repeat(40000)}pt`).ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
    expect(dtcgDimension({ value: 3, unit: 'em' }).ok).toBe(false);
    expect(dtcgFontFamily(['Open Sans', 'Arial', 'sans-serif'])).toEqual({ ok: true, value: "'Open Sans', 'Arial', sans-serif" });
    expect(dtcgFontFamily(['Evil"; }']).ok).toBe(false);
  });
});

describe('applying imported tokens', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('changes the site’s styles and its generated CSS, and the preview leaves the site as it was', () => {
    const s = fresh();
    const before = structuredClone(s.tokens);
    const r = read(FILE, s);
    const plan = previewStylePreset(s, r.styles);
    expect(s.tokens).toEqual(before);
    expect(plan.changed).toBe(true);
    expect(plan.skipped).toEqual([]);
    expect(plan.changes.map((c) => c.id)).toEqual(expect.arrayContaining(['color.brand', 'space.md', 'radius.md', 'font.body']));
    expect(plan.added.map((a) => a.id)).toEqual(
      expect.arrayContaining(['color.custom-palette-blue', 'color.custom-overlay', 'space.custom-huge', 'radius.custom-card'])
    );

    const out = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]);
    expect(value(out.state, 'space.md')).toBe('20px');
    expect(value(out.state, 'color.brand')).toBe('#0066cc');
    const css = generateTokensCss(out.state);
    expect(css).toContain('--so-color-custom-palette-blue: #0066cc;');
    expect(css).toContain('--so-color-brand: #0066cc;');
    expect(css).toContain('--so-space-md: 20px;');
    expect(css).toContain('--so-radius-custom-card: 10px;');
    expect(css).toContain('--so-radius-md: 10px;');
    expect(css).toContain("--so-font-body: 'Georgia', serif;");
    expect(css).toContain('--so-color-custom-overlay: rgb(0 0 0 / 0.5);');
  });

  it('is one History step that one Undo takes back whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dtcg-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, fresh());
    try {
      const before = structuredClone(s.state.tokens);
      const cssBefore = generateTokensCss(s.state);
      const r = await s.apply(
        { operations: [{ type: 'token.applyPreset', styles: read(FILE, s.state).styles }], expectedRevision: s.revision },
        { label: 'Import design tokens' }
      );
      expect(r.ok).toBe(true);
      expect(value(s.state, 'space.md')).toBe('20px');
      expect(value(s.state, 'color.custom-palette-blue')).toBe('#0066cc');
      expect(generateTokensCss(s.state)).toContain('--so-color-custom-palette-blue: #0066cc;');
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens).toEqual(before);
      expect(generateTokensCss(s.state)).toBe(cssBefore);
      // Nothing of it is left to undo: the step before is the project's own.
      expect((await s.redo()).ok).toBe(true);
      expect(value(s.state, 'space.md')).toBe('20px');
      expect(value(s.state, 'color.custom-palette-blue')).toBe('#0066cc');
    } finally {
      await s.close();
    }
  });

  it('lists a font the project lacks as left out, and applies the rest', () => {
    const s = fresh();
    const r = read(
      { font: { $type: 'fontFamily', body: { $value: 'Nonexistent Grotesk' } }, color: { brand: { $type: 'color', $value: '#123456' } } },
      s
    );
    const plan = previewStylePreset(s, r.styles);
    expect(plan.skipped.map((x) => x.id)).toEqual(['font.body']);
    expect(plan.skipped[0].reason).toMatch(/not installed/);
    expect(plan.changes.find((c) => c.id === 'color.brand')?.after).toBe('#123456');
    const after = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]).state;
    expect(value(after, 'color.brand')).toBe('#123456');
    expect(value(after, 'font.body')).toEqual(value(s, 'font.body'));
  });

  it('adds an imported style beside the site’s own when the ID is taken by a different one, and finds it again', () => {
    let s = fresh();
    s = applyOperations(s, [
      { type: 'token.applyPreset', styles: read({ color: { $type: 'color', sea: { $value: '#000000' } } }, s).styles }
    ]).state;
    const r = read({ color: { $type: 'color', sea: { $value: '#0a7a8f' } } }, s);
    const after = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]).state;
    expect(value(after, 'color.custom-sea')).toBe('#000000');
    expect(value(after, 'color.custom-sea-2')).toBe('#0a7a8f');
    // The same file again finds its style already there, and changes nothing.
    expect(previewStylePreset(after, r.styles).changed).toBe(false);
  });

  it('finds a font style brought in again, though the project spells the font its own way', () => {
    let s = fresh();
    const file = { font: { $type: 'fontFamily', brand: { $value: 'Inter' } } };
    s = applyOperations(s, [{ type: 'token.applyPreset', styles: read(file, s).styles }]).state;
    const stored = s.tokens.custom.find((t) => t.id === 'font.custom-brand')?.value;
    expect(stored).toBeDefined();
    const again = previewStylePreset(s, read(file, s).styles);
    expect(again.changed).toBe(false);
    expect(again.reused.map((x) => x.id)).toEqual(['font.custom-brand']);
  });

  it('gives a theme style an alias’s value even when the style it names is refused', () => {
    const s = fresh();
    // The secondary button's edge takes at most 8px, so it is refused; spacing md still takes 24px.
    const r = read(
      { space: { $type: 'dimension', 'button-secondary-edge': { $value: '24px' }, md: { $value: '{space.button-secondary-edge}' } } },
      s
    );
    expect(r.styles.overrides['space.md']).toBe('24px');
    const plan = previewStylePreset(s, r.styles);
    expect(plan.skipped.map((x) => x.id)).toEqual(['space.button-secondary-edge']);
    expect(plan.changes.find((c) => c.id === 'space.md')?.after).toBe('24px');
  });

  it('gives a style that takes no link the value an alias leads to', () => {
    const s = fresh();
    // The button edge takes a width of its own, never a link to another style.
    const r = read(
      { space: { $type: 'dimension', hairline: { $value: '2px' }, 'button-secondary-edge': { $value: '{space.hairline}' } } },
      s
    );
    const after = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]).state;
    expect(value(after, 'space.button-secondary-edge')).toBe('2px');
    expect(value(after, 'space.custom-hairline')).toBe('2px');
  });
});

describe('a paired dark file (#5372)', () => {
  const DARK = {
    color: {
      $type: 'color',
      palette: { blue: { $value: srgb(0.4, 0.7, 1) }, ink: { $value: '#eeeeee' } },
      brand: { $value: '{color.palette.blue}' },
      missing: { $value: '#123456' }
    },
    spacing: { $type: 'dimension', md: { $value: { value: 8, unit: 'px' } } }
  };
  const readPair = (dark: unknown, s: ProjectState = fresh(), mode: 'system' | 'toggle' = 'system') => {
    const r = readDtcgTokens(JSON.stringify(FILE), themeOf(s), { text: JSON.stringify(dark), mode });
    if ('error' in r) throw new Error(r.error);
    return r;
  };

  it('sets dark colors on the IDs the light file got, and reports a path the light file lacks without dropping the rest', () => {
    const r = readPair(DARK);
    expect(r.styles.colorSchemeMode).toBe('system');
    expect(r.styles.darkOverrides).toEqual({
      'color.custom-palette-blue': '#66b3ff',
      'color.custom-palette-ink': '#eeeeee',
      'color.brand': '#66b3ff'
    });
    expect(r.dark?.matched.map((m) => m.path)).toEqual(['color.palette.blue', 'color.palette.ink', 'color.brand']);
    expect(r.dark?.skipped.map((x) => x.path).sort()).toEqual(['color.missing', 'spacing.md']);
    expect(r.dark?.skipped.find((x) => x.path === 'color.missing')?.reason).toMatch(/no color at this path/);
  });

  it('writes the dark palette through the preset, into the generated CSS', () => {
    const s = fresh();
    const r = readPair(DARK, s, 'toggle');
    const out = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]);
    expect(out.state.tokens.colorSchemeMode).toBe('toggle');
    expect(out.state.tokens.darkOverrides?.['color.brand']).toBe('#66b3ff');
    const css = generateTokensCss(out.state);
    // The light palette is the light file's, and the dark colors sit in the dark rules after it.
    const at = css.indexOf('The dark palette');
    expect(at).toBeGreaterThan(0);
    const [light, darkCss] = [css.slice(0, at), css.slice(at)];
    expect(light).toContain('--so-color-brand: #0066cc;');
    expect(light).not.toContain('#66b3ff');
    expect(darkCss).toContain('--so-color-brand: #66b3ff;');
    expect(darkCss).toContain('--so-color-custom-palette-ink: #eeeeee;');
    expect(darkCss).toContain('.so-theme-toggle');
  });

  it('leaves the light import alone when no dark color matches or the dark file is unreadable', () => {
    const none = readPair({ color: { $type: 'color', nowhere: { $value: '#000000' } } });
    expect(none.styles.colorSchemeMode).toBeUndefined();
    expect(none.styles.darkOverrides).toBeUndefined();
    expect(none.dark?.matched).toEqual([]);
    expect(none.dark?.skipped.map((x) => x.path)).toEqual(['color.nowhere']);
    const bad = readDtcgTokens(JSON.stringify(FILE), themeOf(fresh()), { text: 'nope', mode: 'system' });
    expect('error' in bad ? '' : bad.dark?.error).toMatch(/not JSON/);
    expect('error' in bad ? 0 : bad.mapped.length).toBe(read(FILE).mapped.length);
    // A dark file is held to the same size, as it is saved.
    const wide = JSON.stringify({ color: { $type: 'color', brand: { $value: '#000000', $description: '界'.repeat(400_000) } } });
    const big = readDtcgTokens(JSON.stringify(FILE), themeOf(fresh()), { text: wide, mode: 'system' });
    expect('error' in big ? '' : big.dark?.error).toMatch(/larger than 1 MB/);
  });

  it('reports a dark alias that follows a token the dark file lacks', () => {
    const r = readPair({ color: { $type: 'color', brand: { $value: '{color.palette.blue}' } } });
    expect(r.dark?.matched).toEqual([]);
    expect(r.dark?.skipped[0]).toMatchObject({ path: 'color.brand' });
    expect(r.dark?.skipped[0].reason).toMatch(/doesn’t have/);
  });
});
