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
import { DTCG_MAX_TEXT, DTCG_MAX_TOKENS, dtcgColor, dtcgDimension, dtcgFontFamily, readDtcgTokens, type DtcgImport } from '@shared/dtcg';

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
    expect(r.styles.custom.find((t) => t.id === 'color.custom-overlay')?.value).toBe('rgb(0 0 0 / 0.5)');
    expect(r.styles.custom.find((t) => t.id === 'space.custom-huge')?.value).toBe('6rem');
    // Saved styles take it as it is: what the import builds passes the op's own checks.
    expect(readPresetStyles(JSON.parse(JSON.stringify(r.styles)))).toEqual(r.styles);
  });

  it('keeps an alias to one of the author’s own styles as a link, and takes the value of any other', () => {
    const r = read(FILE);
    expect(r.styles.overrides['color.brand']).toEqual({ token: 'color.custom-palette-blue' });
    // A theme style may be refused the file's value and keep its own, so an alias to one takes the value instead.
    expect(r.styles.custom.find((t) => t.id === 'radius.custom-card')?.value).toBe('10px');
    // The target is left out (no spacing or radius name), so the alias takes its value.
    const s = read({ size: { $type: 'dimension', base: { $value: { value: 8, unit: 'px' } } }, radius: { sm: { $value: '{size.base}' } } });
    expect(s.styles.overrides['radius.sm']).toBe('8px');
    expect(reason(s, 'size.base')).toMatch(/spacing or radius/);
  });

  it('says why each token is left out, by its path', () => {
    const r = read(FILE);
    expect(reason(r, 'color.wide')).toMatch(/Only sRGB colors.*display-p3/);
    expect(reason(r, 'spacing.vw')).toMatch(/Only px and rem.*vw/);
    expect(reason(r, 'size.icon')).toMatch(/spacing or radius/);
    expect(reason(r, 'motion.fast')).toMatch(/Durations are not imported/);
    expect(r.mapped.map((m) => m.path)).not.toContain('motion.fast');
  });

  it('names a missing alias target and the loop an alias makes', () => {
    const r = read({
      color: {
        $type: 'color',
        a: { $value: '{color.b}' },
        b: { $value: '{color.c}' },
        c: { $value: '{color.a}' },
        lost: { $value: '{color.gone}' },
        chain: { $value: '{color.lost}' }
      }
    });
    expect(reason(r, 'color.a')).toBe('It refers to itself in a loop: {color.a} → {color.b} → {color.c} → {color.a}.');
    expect(reason(r, 'color.b')).toMatch(/loop: \{color\.b\} → \{color\.c\} → \{color\.a\} → \{color\.b\}/);
    expect(reason(r, 'color.lost')).toBe('It follows {color.gone}, which the file doesn’t have.');
    expect(reason(r, 'color.chain')).toBe('It follows {color.lost}, which follows {color.gone}, which the file doesn’t have.');
    expect(r.mapped).toEqual([]);
  });

  it('takes an alias’s type from the token it follows, and a group’s type down to its tokens', () => {
    const r = read({ base: { $type: 'color', red: { $value: '#ff0000' } }, color: { danger: { $value: '{base.red}' } } });
    expect(r.styles.custom.find((t) => t.id === 'color.custom-danger')?.value).toEqual({ token: 'color.custom-base-red' });
    expect(reason(read({ thing: { $value: '#fff' } }), 'thing')).toMatch(/no \$type/);
  });

  it('reads typography, its font family a link when that comes in', () => {
    const r = read({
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
        broken: {
          $value: { fontFamily: 'Georgia', fontSize: { value: 2, unit: 'em' }, fontWeight: 400, lineHeight: 1, letterSpacing: '0px' }
        }
      }
    });
    expect(r.styles.overrides['text.h1']).toEqual({
      family: { token: 'font.custom-brand' },
      size: '48px',
      lineHeight: '1.1',
      weight: 700,
      tracking: '-0.02rem'
    });
    expect(reason(r, 'typography.broken')).toMatch(/font size: Only px and rem/);
  });

  it('refuses what is not a tokens file, and bounds what it reads', () => {
    expect(readDtcgTokens('{', [])).toEqual({ error: expect.stringMatching(/not JSON/) });
    expect(readDtcgTokens('[1]', [])).toEqual({ error: expect.stringMatching(/not a design tokens file/) });
    expect(readDtcgTokens('{}', [])).toEqual({ error: 'The file holds no design tokens.' });
    expect(readDtcgTokens(' '.repeat(DTCG_MAX_TEXT + 1), [])).toEqual({ error: expect.stringMatching(/larger than/) });
    const many = {
      color: {
        $type: 'color',
        ...Object.fromEntries(Array.from({ length: DTCG_MAX_TOKENS + 5 }, (_, i) => [`c${i}`, { $value: '#000000' }]))
      }
    };
    const r = read(many);
    expect(r.tokens).toBe(DTCG_MAX_TOKENS);
    expect(r.skipped.filter((x) => /more than/.test(x.reason))).toHaveLength(1);
    // The author's own styles stop at a project's limit.
    expect(r.styles.custom).toHaveLength(200);
    expect(r.skipped.filter((x) => /at most 200/.test(x.reason)).length).toBe(DTCG_MAX_TOKENS - 200);
    let deep: Record<string, unknown> = { leaf: { $type: 'color', $value: '#000000' } };
    for (let i = 0; i < 40; i++) deep = { [`g${i}`]: deep };
    expect(read(deep).skipped[0].reason).toMatch(/nest more than/);
  });

  it('reports names, references and groups it can’t take', () => {
    const r = read({
      'a.b': { $type: 'color', $value: '#000000' },
      ref: { $type: 'color', $value: { $ref: '#/color/x' } },
      ext: { $extends: '{color}', x: { $type: 'color', $value: '#000000' } },
      note: 'hello'
    });
    expect(reason(r, 'a.b')).toMatch(/brace or a dot/);
    expect(reason(r, 'ref')).toMatch(/\$ref/);
    expect(reason(r, 'ext')).toMatch(/\$extends/);
    expect(reason(r, 'note')).toMatch(/neither a token/);
  });

  it('converts single values', () => {
    expect(dtcgColor({ colorSpace: 'srgb', components: ['none', 1, 0] })).toEqual({ ok: true, value: '#00ff00' });
    expect(dtcgColor({ colorSpace: 'srgb', components: [2, 0, 0], hex: '#abcdef' })).toEqual({ ok: true, value: '#abcdef' });
    expect(dtcgColor({ colorSpace: 'srgb', components: [0, 0, 0], alpha: 2 }).ok).toBe(false);
    expect(dtcgColor('red').ok).toBe(false);
    expect(dtcgDimension('1.50rem')).toEqual({ ok: true, value: '1.5rem' });
    expect(dtcgFontFamily(['Open Sans', 'Arial', 'sans-serif'])).toEqual({ ok: true, value: "'Open Sans', 'Arial', sans-serif" });
    expect(dtcgFontFamily(['Evil"; }']).ok).toBe(false);
  });
});

describe('applying imported tokens', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('changes the site’s styles and its generated CSS', () => {
    const s = fresh();
    const r = read(FILE, s);
    const plan = previewStylePreset(s, r.styles);
    expect(plan.changed).toBe(true);
    // The theme's font list holds no "Georgia"-only rule against it: a system font is taken as it is.
    expect(plan.changes.map((c) => c.id)).toEqual(expect.arrayContaining(['color.brand', 'space.md', 'radius.md', 'font.body']));
    expect(plan.added.map((a) => a.id)).toEqual(
      expect.arrayContaining(['color.custom-palette-blue', 'color.custom-overlay', 'space.custom-huge', 'radius.custom-card'])
    );

    const out = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]);
    expect(value(out.state, 'space.md')).toBe('20px');
    expect(value(out.state, 'color.brand')).toEqual({ token: 'color.custom-palette-blue' });
    const css = generateTokensCss(out.state);
    expect(css).toContain('--so-color-custom-palette-blue: #0066cc;');
    expect(css).toContain('--so-color-brand: var(--so-color-custom-palette-blue);');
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
      const r = await s.apply(
        { operations: [{ type: 'token.applyPreset', styles: read(FILE, s.state).styles }], expectedRevision: s.revision },
        { label: 'Import design tokens' }
      );
      expect(r.ok).toBe(true);
      expect(value(s.state, 'space.md')).toBe('20px');
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens).toEqual(before);
      expect(generateTokensCss(s.state)).not.toContain('--so-color-custom-palette-blue');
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
    expect(plan.skipped.find((x) => x.id === 'font.body')?.reason).toMatch(/not installed/);
    expect(plan.changes.map((c) => c.id)).toContain('color.brand');
  });

  it('adds an imported style beside the site’s own when the ID is taken by a different one', () => {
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

  it('leaves out an alias to one of the author’s own styles that is refused, rather than leave it following nothing', () => {
    const s = fresh();
    const r = read({ font: { $type: 'fontFamily', brand: { $value: 'Nonexistent Grotesk' }, body: { $value: '{font.brand}' } } }, s);
    expect(r.styles.overrides['font.body']).toEqual({ token: 'font.custom-brand' });
    const plan = previewStylePreset(s, r.styles);
    expect(plan.skipped.find((x) => x.id === 'font.custom-brand')?.reason).toMatch(/not installed/);
    expect(plan.skipped.find((x) => x.id === 'font.body')?.reason).toMatch(/left out/);
    expect(plan.changed).toBe(false);
  });
});
