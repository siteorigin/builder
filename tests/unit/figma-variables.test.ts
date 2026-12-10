/**
 * Figma variables from a saved `/variables/local` export (#5375, shared/figma-variables.ts): a collection and mode
 * picked, aliases followed across collections, library variables the export lacks said plainly, and a second mode as
 * the dark palette, reviewed and applied to Site styles in one change (token.applyPreset) as DTCG files are.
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
import { DTCG_MAX_TEXT, dtcgThemeTokens, type DtcgImport } from '@shared/dtcg';
import { FIGMA_MAX_VARIABLES, figmaChoice, figmaVariablesOf, importFigmaVariables, type FigmaVariables } from '@shared/figma-variables';
import { TOKEN_FILE_MAX_BYTES, readTokenSource } from '@shared/token-file';
import {
  DARK,
  FILE,
  LIBRARY,
  LIBRARY_RED,
  LIGHT,
  NOT_EXPORTED,
  PRIMITIVES,
  THEME,
  alias,
  collection,
  response,
  rgb,
  variable
} from './helpers/figma-variables';

const fresh = () => createStarterState('business', 'Studio', false);
const themeOf = (s: ProjectState) => dtcgThemeTokens(getTheme(s.site.themeId).tokens, s.tokens.overrides);
const value = (s: ProjectState, id: string) => effectiveTokens(s).find((t) => t.id === id)?.value;

const modelOf = (file: unknown): FigmaVariables => {
  const m = figmaVariablesOf(file);
  if (!m || 'error' in m) throw new Error(m ? m.error : 'not a Figma file');
  return m;
};
const read = (
  file: unknown,
  choice: { collectionId: string; modeId?: string; darkModeId?: string | null },
  s: ProjectState = fresh(),
  mode: 'system' | 'toggle' = 'system'
): DtcgImport => {
  const model = modelOf(file);
  const r = importFigmaVariables(model, figmaChoice(model, choice)!, themeOf(s), mode);
  if ('error' in r) throw new Error(r.error);
  return r;
};
const reason = (r: DtcgImport, path: string) => r.skipped.find((x) => x.path === path)?.reason;
const idOf = (r: DtcgImport, path: string) => r.mapped.find((m) => m.path === path)?.id;

describe('reading a Figma variables export', () => {
  it('recognizes the REST response and its meta, says Figma’s own errors, and leaves DTCG files to the DTCG reader', () => {
    expect(readTokenSource(JSON.stringify(FILE))).toMatchObject({ kind: 'figma' });
    expect(readTokenSource(JSON.stringify(FILE.meta))).toMatchObject({ kind: 'figma' });
    expect(readTokenSource(JSON.stringify({ status: 403, error: true, message: 'Limited by Figma plan' }))).toEqual({
      error: expect.stringMatching(/error Figma answered with \(403: Limited by Figma plan\)/)
    });
    // DTCG groups that happen to share Figma's names are still DTCG.
    const dtcg = {
      variables: { ink: { $type: 'color', $value: '#000000' } },
      variableCollections: { $type: 'color', paper: { $value: '#ffffff' } }
    };
    expect(readTokenSource(JSON.stringify(dtcg))).toMatchObject({ kind: 'dtcg' });
    expect(readTokenSource('{ nope')).toEqual({ error: expect.stringMatching(/not JSON/) });
  });

  it('reads a Figma export past the DTCG size limit, and bounds both', () => {
    const big = response(
      [collection(PRIMITIVES, 'Primitives', [['1:0', 'Value']], ['VariableID:1:1'])],
      [variable('VariableID:1:1', 'color/brand', PRIMITIVES, 'COLOR', { '1:0': rgb(0, 0, 0) }, { description: 'x'.repeat(DTCG_MAX_TEXT) })]
    );
    const text = JSON.stringify(big);
    expect(text.length).toBeGreaterThan(DTCG_MAX_TEXT);
    expect(readTokenSource(text)).toMatchObject({ kind: 'figma' });
    expect(
      readTokenSource(JSON.stringify({ color: { $type: 'color', a: { $value: '#000000', $description: 'x'.repeat(DTCG_MAX_TEXT) } } }))
    ).toEqual({
      error: expect.stringMatching(/larger than 1 MB/)
    });
    expect(readTokenSource(' '.repeat(TOKEN_FILE_MAX_BYTES + 1))).toEqual({ error: expect.stringMatching(/larger than 5 MB/) });
    const many = Object.fromEntries(
      Array.from({ length: FIGMA_MAX_VARIABLES + 1 }, (_, i) => [
        `VariableID:1:${i}`,
        variable(`VariableID:1:${i}`, `c/${i}`, PRIMITIVES, 'COLOR', {})
      ])
    );
    expect(
      figmaVariablesOf({ meta: { variableCollections: { [PRIMITIVES]: FILE.meta.variableCollections[PRIMITIVES] }, variables: many } })
    ).toEqual({
      error: expect.stringMatching(/more than 10000 variables/)
    });
  });

  it('offers the file’s own collections, and says why a library’s or an extended one isn’t offered', () => {
    const model = modelOf(FILE);
    expect(model.collections.map((c) => [c.name, c.variables, c.modes.map((m) => m.name)])).toEqual([
      ['Primitives', 5, ['Value']],
      ['Theme', 20, ['Light', 'Dark']],
      ['Brand', 1, ['Light', 'Dark']]
    ]);
    expect(model.excluded).toEqual([
      { name: 'Library colors', reason: expect.stringMatching(/comes from a library/) },
      { name: 'Theme extension', reason: expect.stringMatching(/extends another collection/) }
    ]);
    // A choice it can take: the first collection in its default mode, no dark palette unless picked, never the same mode twice.
    expect(figmaChoice(model)).toEqual({ collectionId: PRIMITIVES, modeId: '1:0', darkModeId: null });
    expect(figmaChoice(model, { collectionId: THEME, modeId: DARK, darkModeId: DARK })).toEqual({
      collectionId: THEME,
      modeId: DARK,
      darkModeId: null
    });
    expect(figmaChoice(model, { collectionId: THEME, modeId: 'gone', darkModeId: DARK })).toEqual({
      collectionId: THEME,
      modeId: LIGHT,
      darkModeId: DARK
    });
    // A file whose only collections are a library's has nothing to import, and says why.
    const libraryOnly = response(
      [collection(LIBRARY, 'Library colors', [['9:0', 'Default']], [LIBRARY_RED], { remote: true })],
      [variable(LIBRARY_RED, 'red', LIBRARY, 'COLOR', { '9:0': rgb(1, 0, 0) }, { remote: true })]
    );
    expect(figmaVariablesOf(libraryOnly)).toEqual({
      error: expect.stringMatching(/None of the file’s variable collections can be imported\. “Library colors”: It comes from a library/)
    });
  });

  it('imports the collection in the mode picked', () => {
    const light = read(FILE, { collectionId: THEME });
    expect(light.styles.overrides['color.brand']).toBe('#0066cc');
    expect(light.styles.overrides['color.background']).toBe('#ffffff');
    expect(light.styles.overrides['color.text']).toBe('#111111');
    expect(light.styles.darkOverrides).toBeUndefined();
    expect(light.styles.colorSchemeMode).toBeUndefined();
    const dark = read(FILE, { collectionId: THEME, modeId: DARK });
    expect(dark.styles.overrides['color.brand']).toBe('#6699ff');
    expect(dark.styles.overrides['color.background']).toBe('#111111');
    expect(dark.styles.overrides['color.text']).toBe('#ffffff');
    expect(light.tokens).toBe(20);
    // Primitives' one mode: spacing md sets the theme's style.
    const primitives = read(FILE, { collectionId: PRIMITIVES });
    expect(primitives.styles.overrides['space.md']).toBe('20px');
    expect(primitives.styles.custom.map((c) => c.id)).toEqual([
      'color.custom-blue-500',
      'color.custom-blue-300',
      'color.custom-gray-900',
      'color.custom-white'
    ]);
  });

  it('follows aliases into another collection by the mode’s name, else its default mode', () => {
    const light = read(FILE, { collectionId: THEME });
    const dark = read(FILE, { collectionId: THEME, modeId: DARK });
    // Brand has Light and Dark too: each mode follows its namesake.
    expect(light.styles.overrides['color.accent']).toBe('#d98c4d');
    expect(dark.styles.overrides['color.accent']).toBe('#ffcc99');
    // Primitives has one mode, its default, whichever mode is picked.
    expect(light.styles.overrides['color.brand']).toBe('#0066cc');
    // A library variable the export includes, and a variable deleted in Figma that something still uses, both lead to a value.
    expect(light.styles.custom.find((c) => c.id === 'color.custom-from-library')?.value).toBe('#ff0000');
    expect(light.styles.custom.find((c) => c.id === 'color.custom-old')?.value).toBe('#0000ff');
    // The deleted variable itself isn't imported from its collection.
    expect(read(FILE, { collectionId: PRIMITIVES }).mapped.map((m) => m.path)).not.toContain('old-blue');
  });

  it('says plainly when a variable follows a library the export doesn’t include, a loop, or a variable the file lacks', () => {
    const r = read(FILE, { collectionId: THEME });
    expect(reason(r, 'color/library-ink')).toBe(
      'It follows a variable from a Figma library that this export doesn’t include, so its value isn’t known.'
    );
    expect(reason(r, 'color/loop-a')).toBe('It refers to itself in a loop: “color/loop-a” → “color/loop-b” → “color/loop-a”.');
    expect(reason(r, 'color/loop-b')).toBe('It refers to itself in a loop: “color/loop-b” → “color/loop-a” → “color/loop-b”.');
    expect(reason(r, 'color/ghost')).toBe('It follows a variable the file doesn’t have.');
    expect(reason(r, 'color/ghost-chain')).toBe('It follows “color/ghost”, which follows a variable the file doesn’t have.');
    expect(reason(r, 'color/mismatch')).toBe('It is a color but follows a number.');
    // Each is left out and nothing else is: every other variable is mapped or left out for its type.
    const mapped = new Set(r.mapped.map((m) => m.path));
    expect(r.skipped.filter((x) => mapped.has(x.path))).toEqual([]);
    expect(r.mapped.length + r.skipped.length).toBe(20);
  });

  it('a chain through a library variable the export lacks names the variable it passes', () => {
    const file = response(
      [collection(PRIMITIVES, 'Tokens', [['1:0', 'Value']], ['VariableID:1:1', 'VariableID:1:2'])],
      [
        variable('VariableID:1:1', 'color/brand', PRIMITIVES, 'COLOR', { '1:0': alias('VariableID:1:2') }),
        variable('VariableID:1:2', 'color/brand-base', PRIMITIVES, 'COLOR', { '1:0': alias(NOT_EXPORTED) })
      ]
    );
    const r = read(file, { collectionId: PRIMITIVES });
    expect(reason(r, 'color/brand')).toBe(
      'It follows “color/brand-base”, which follows a variable from a Figma library that this export doesn’t include.'
    );
    expect(r.mapped).toEqual([]);
  });

  it('takes numbers used for spacing or corners, and text used as a font family', () => {
    const r = read(FILE, { collectionId: THEME });
    // By the words in its name, or by its scopes when the name says nothing.
    expect(idOf(r, 'radius/card')).toBe('radius.custom-card');
    expect(r.styles.custom.find((c) => c.id === 'radius.custom-card')?.value).toBe('8px');
    expect(idOf(r, 'size/4')).toBe('space.custom-size-4');
    expect(reason(r, 'opacity/muted')).toMatch(/something other than spacing or corners/);
    // A family under font-family, or with the Font family scope: `font/family/display` is the theme's display font.
    expect(r.styles.overrides['font.body']).toBe("'Georgia'");
    expect(r.styles.overrides['font.display']).toBe("'Georgia'");
    expect(reason(r, 'copy/tagline')).toMatch(/only as font families/);
    expect(reason(r, 'flags/dark')).toMatch(/True or false variables are not imported/);
    // A number no name or scope places says how to place it.
    const plain = read(
      response(
        [collection(PRIMITIVES, 'Tokens', [['1:0', 'Value']], ['VariableID:1:1'])],
        [variable('VariableID:1:1', 'size/4', PRIMITIVES, 'FLOAT', { '1:0': 4 })]
      ),
      { collectionId: PRIMITIVES }
    );
    expect(reason(plain, 'size/4')).toMatch(/give it the Gap or Corner radius scope in Figma/);
  });
});

describe('a mode for the dark palette', () => {
  it('gives each color brought in its dark mode’s value, and the site a dark palette that follows the device', () => {
    const r = read(FILE, { collectionId: THEME, darkModeId: DARK });
    expect(r.styles.colorSchemeMode).toBe('system');
    expect(r.styles.darkOverrides).toMatchObject({
      'color.brand': '#6699ff',
      'color.background': '#111111',
      'color.text': '#ffffff',
      'color.accent': '#ffcc99',
      'color.custom-from-library': '#ff0000'
    });
    // A color with no Dark value keeps its light one there, and says why.
    expect(idOf(r, 'color/no-dark')).toBe('color.custom-no-dark');
    expect(r.styles.darkOverrides?.['color.custom-no-dark']).toBeUndefined();
    expect(reason(r, 'color/no-dark (Dark)')).toBe('It has no value in the Dark mode.');
    // Only colors have dark values; the whole passes the saved-styles reader as it is.
    expect(Object.keys(r.styles.darkOverrides ?? {}).every((id) => id.startsWith('color.'))).toBe(true);
    expect(readPresetStyles(r.styles)).toEqual(r.styles);
  });

  it('keeps a site’s Light/Dark switch', () => {
    expect(read(FILE, { collectionId: THEME, darkModeId: DARK }, fresh(), 'toggle').styles.colorSchemeMode).toBe('toggle');
  });

  it('pairs a dark value with the variable the light one came from, whichever path claimed the theme style', () => {
    // `color/brand` names the theme's brand exactly, but its light value can't be known: `colors/brand` sets it, and the
    // dark value is `colors/brand`'s, never `color/brand`'s.
    const file = response(
      [
        collection(
          THEME,
          'Theme',
          [
            [LIGHT, 'Light'],
            [DARK, 'Dark']
          ],
          ['VariableID:2:1', 'VariableID:2:2']
        )
      ],
      [
        variable('VariableID:2:1', 'colors/brand', THEME, 'COLOR', { [LIGHT]: rgb(0, 0, 0.5), [DARK]: rgb(0, 0, 1) }),
        variable('VariableID:2:2', 'color/brand', THEME, 'COLOR', { [LIGHT]: alias(NOT_EXPORTED), [DARK]: rgb(1, 0, 0) })
      ]
    );
    const r = read(file, { collectionId: THEME, darkModeId: DARK });
    expect(idOf(r, 'colors/brand')).toBe('color.brand');
    expect(r.styles.overrides['color.brand']).toBe('#000080');
    expect(r.styles.darkOverrides).toEqual({ 'color.brand': '#0000ff' });
  });

  it('leaves the palette alone when no dark value can be read', () => {
    const file = response(
      [
        collection(
          THEME,
          'Theme',
          [
            [LIGHT, 'Light'],
            [DARK, 'Dark']
          ],
          ['VariableID:2:1']
        )
      ],
      [variable('VariableID:2:1', 'color/brand', THEME, 'COLOR', { [LIGHT]: rgb(0, 0, 0.5), [DARK]: alias(NOT_EXPORTED) })]
    );
    const r = read(file, { collectionId: THEME, darkModeId: DARK });
    expect(r.styles.colorSchemeMode).toBeUndefined();
    expect(r.styles.darkOverrides).toBeUndefined();
    expect(reason(r, 'color/brand (Dark)')).toMatch(/Figma library that this export doesn’t include/);
  });
});

describe('applying imported Figma variables', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('writes both palettes into the generated CSS, and the preview leaves the site as it was', () => {
    const s = fresh();
    const before = structuredClone(s.tokens);
    const r = read(FILE, { collectionId: THEME, darkModeId: DARK }, s);
    const plan = previewStylePreset(s, r.styles);
    expect(s.tokens).toEqual(before);
    expect(plan.changed).toBe(true);
    expect(plan.settings).toEqual([expect.objectContaining({ kind: 'colorScheme', before: undefined, after: 'system' })]);
    expect(plan.changes.filter((c) => c.scheme === 'dark').map((c) => c.id)).toEqual(
      expect.arrayContaining(['color.brand', 'color.background'])
    );

    const out = applyOperations(s, [{ type: 'token.applyPreset', styles: r.styles }]).state;
    expect(value(out, 'color.brand')).toBe('#0066cc');
    expect(out.tokens.colorSchemeMode).toBe('system');
    expect(out.tokens.darkOverrides?.['color.brand']).toBe('#6699ff');
    const css = generateTokensCss(out);
    const [light, dark] = css.split('/* The dark palette');
    expect(light).toContain('--so-color-brand: #0066cc;');
    expect(light).toContain('--so-color-custom-from-library: #ff0000;');
    expect(dark).toContain('@media screen and (prefers-color-scheme: dark)');
    expect(dark).toContain('--so-color-brand: #6699ff;');
    expect(dark).toContain('--so-color-background: #111111;');
    expect(dark).toContain('--so-color-text: #ffffff;');
  });

  it('is one History step that one Undo takes back whole, its dark color landing on a style renamed beside the site’s own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'figma-vars-'));
    dirs.push(dir);
    const sea = (light: ReturnType<typeof rgb>, dark: ReturnType<typeof rgb>) =>
      response(
        [
          collection(
            THEME,
            'Theme',
            [
              [LIGHT, 'Light'],
              [DARK, 'Dark']
            ],
            ['VariableID:2:1']
          )
        ],
        [variable('VariableID:2:1', 'color/sea', THEME, 'COLOR', { [LIGHT]: light, [DARK]: dark })]
      );
    // The site already has a style named color.custom-sea, of another color.
    const start = applyOperations(fresh(), [
      { type: 'token.applyPreset', styles: read(sea(rgb(0, 0, 0), rgb(1, 1, 1)), { collectionId: THEME }).styles }
    ]).state;
    const s = await ProjectSession.create(dir, start);
    try {
      const before = structuredClone(s.state.tokens);
      const cssBefore = generateTokensCss(s.state);
      const styles = read(sea(rgb(0, 0.5, 0.5), rgb(0, 0.2, 0.2)), { collectionId: THEME, darkModeId: DARK }, s.state).styles;
      const r = await s.apply(
        { operations: [{ type: 'token.applyPreset', styles }], expectedRevision: s.revision },
        { label: 'Import Figma variables' }
      );
      expect(r.ok).toBe(true);
      expect(value(s.state, 'color.custom-sea')).toBe('#000000');
      expect(value(s.state, 'color.custom-sea-2')).toBe('#008080');
      expect(s.state.tokens.darkOverrides?.['color.custom-sea-2']).toBe('#003333');
      expect(s.state.tokens.darkOverrides?.['color.custom-sea']).not.toBe('#003333');
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.tokens).toEqual(before);
      expect(generateTokensCss(s.state)).toBe(cssBefore);
      expect((await s.redo()).ok).toBe(true);
      expect(value(s.state, 'color.custom-sea-2')).toBe('#008080');
      expect(s.state.tokens.darkOverrides?.['color.custom-sea-2']).toBe('#003333');
    } finally {
      await s.close();
    }
  });
});
