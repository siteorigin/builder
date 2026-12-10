/**
 * Figma variables from a saved `/variables/local` export (#5375, shared/figma-variables.ts): a collection and mode
 * picked, aliases followed across collections, library variables the export lacks said plainly, and a second mode as
 * the dark palette, reviewed and applied to Site styles in one change (token.applyPreset) as DTCG files are.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectSession } from '../../src/main/project/session';
import { readTokenFile } from '../../src/main/text-file';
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
  EXTENSION,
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
/** The value a variable brought in, as the theme's style or one of the site's own. */
const got = (r: DtcgImport, path: string) => {
  const id = idOf(r, path);
  return id && (r.styles.overrides[id] ?? r.styles.custom.find((c) => c.id === id)?.value);
};

describe('reading a Figma variables export', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('chooses a file up to 5 MB from disk, more than a DTCG file may be', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'figma-file-'));
    dirs.push(dir);
    const at = (name: string, bytes: number) => {
      writeFileSync(join(dir, name), ' '.repeat(bytes));
      return join(dir, name);
    };
    const fits = await readTokenFile(at('fits.json', TOKEN_FILE_MAX_BYTES));
    expect(fits).toMatchObject({ ok: true, name: 'fits.json', bytes: TOKEN_FILE_MAX_BYTES });
    expect(fits.ok && fits.text.length).toBe(TOKEN_FILE_MAX_BYTES);
    expect(await readTokenFile(at('big.json', TOKEN_FILE_MAX_BYTES + 1))).toEqual({
      ok: false,
      message: 'big.json is larger than 5 MB, more than the token import reads.'
    });
    // Saved as UTF-16: its text, and its size as the file is.
    const json = JSON.stringify({ color: { $type: 'color', a: { $value: '#000000' } } });
    writeFileSync(join(dir, 'utf16.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]));
    expect(await readTokenFile(join(dir, 'utf16.json'))).toEqual({ ok: true, name: 'utf16.json', text: json, bytes: 2 + 2 * json.length });
  });

  it('recognizes the REST response and its meta, says Figma’s own errors, and leaves DTCG files to the DTCG reader', () => {
    expect(readTokenSource(JSON.stringify(FILE))).toMatchObject({ kind: 'figma' });
    expect(readTokenSource(JSON.stringify(FILE.meta))).toMatchObject({ kind: 'figma' });
    expect(readTokenSource(JSON.stringify({ status: 403, error: true, message: 'Limited by Figma plan' }))).toEqual({
      error: expect.stringMatching(/error Figma answered with \(403: Limited by Figma plan\)/),
      figma: true
    });
    // DTCG groups that happen to share Figma's names are still DTCG.
    const dtcg = {
      variables: { ink: { $type: 'color', $value: '#000000' } },
      variableCollections: { $type: 'color', paper: { $value: '#ffffff' } }
    };
    expect(readTokenSource(JSON.stringify(dtcg))).toMatchObject({ kind: 'dtcg' });
    // Empty groups are DTCG too: empty, they are Figma's only inside its response.
    const empty = { meta: { variables: {}, variableCollections: {} }, color: { $type: 'color', ink: { $value: '#000000' } } };
    expect(readTokenSource(JSON.stringify(empty))).toMatchObject({ kind: 'dtcg' });
    expect(readTokenSource(JSON.stringify({ status: 200, error: false, meta: { variables: {}, variableCollections: {} } }))).toEqual({
      error: 'The file has no variable collections to import.',
      figma: true
    });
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
    // In bytes as the file is saved: under a million characters, but more than a million bytes.
    const wide = JSON.stringify({ color: { $type: 'color', a: { $value: '#000000', $description: '界'.repeat(400_000) } } });
    expect(wide.length).toBeLessThan(DTCG_MAX_TEXT);
    expect(readTokenSource(wide)).toEqual({ error: expect.stringMatching(/larger than 1 MB/) });
    expect(readTokenSource(' '.repeat(TOKEN_FILE_MAX_BYTES + 1))).toEqual({ error: expect.stringMatching(/larger than 5 MB/) });
    expect(readTokenSource(`"${'é'.repeat(TOKEN_FILE_MAX_BYTES / 2)}"`)).toEqual({ error: expect.stringMatching(/larger than 5 MB/) });
    // Its size on disk, when known, is what counts: a small file said to be larger, and a wide one saved smaller (UTF-16).
    const small = JSON.stringify({ color: { $type: 'color', a: { $value: '#000000' } } });
    expect(readTokenSource(small, DTCG_MAX_TEXT + 1)).toEqual({ error: expect.stringMatching(/larger than 1 MB/) });
    expect(readTokenSource(small, DTCG_MAX_TEXT)).toMatchObject({ kind: 'dtcg' });
    expect(readTokenSource(wide, 2 * wide.length)).toMatchObject({ kind: 'dtcg' });
    expect(readTokenSource(small, TOKEN_FILE_MAX_BYTES + 1)).toEqual({ error: expect.stringMatching(/larger than 5 MB/) });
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

  it('offers the file’s own collections, extended ones too, and says why a library’s or a broken one isn’t offered', () => {
    const model = modelOf(FILE);
    // A variable deleted in Figma isn't counted; an extended collection has those it inherits and its own.
    expect(model.collections.map((c) => [c.name, c.variables, c.modes.map((m) => m.name)])).toEqual([
      ['Primitives', 5, ['Value']],
      ['Theme', 20, ['Light', 'Dark']],
      ['Brand', 1, ['light', 'dark']],
      ['Brand B', 21, ['Light', 'Dark']]
    ]);
    expect(model.excluded).toEqual([{ name: 'Library colors', reason: expect.stringMatching(/comes from a library/) }]);
    // An extended collection whose modes don't say which they extend, or that extends itself, can't be read.
    const broken = modelOf(
      response(
        [
          collection(THEME, 'Theme', [[LIGHT, 'Light']], []),
          collection('VariableCollectionId:7:0', 'No parent mode', [['7:0', 'Light']], [], {
            isExtension: true,
            parentVariableCollectionId: THEME
          }),
          collection('VariableCollectionId:8:0', 'Loop', [['8:0', 'Light', '8:0']], [], {
            isExtension: true,
            parentVariableCollectionId: 'VariableCollectionId:8:0'
          })
        ],
        []
      )
    );
    expect(broken.collections.map((c) => c.name)).toEqual(['Theme']);
    expect(broken.excluded).toEqual([
      { name: 'No parent mode', reason: 'Its Light mode doesn’t say which mode it extends.' },
      { name: 'Loop', reason: 'It extends itself in a loop.' }
    ]);
    // One whose parent the file doesn't include, or that extends a mode its parent doesn't have, can't be read either.
    const orphan = modelOf(
      response(
        [
          collection(THEME, 'Theme', [[LIGHT, 'Light']], []),
          collection('VariableCollectionId:7:0', 'Orphan', [['7:0', 'Light', '6:0']], [], {
            isExtension: true,
            parentVariableCollectionId: 'VariableCollectionId:6:0'
          }),
          collection('VariableCollectionId:8:0', 'Wrong mode', [['8:0', 'Light', 'gone']], [], {
            isExtension: true,
            parentVariableCollectionId: THEME
          })
        ],
        []
      )
    );
    expect(orphan.excluded).toEqual([
      { name: 'Orphan', reason: 'It extends a collection the file doesn’t include.' },
      { name: 'Wrong mode', reason: 'Its Light mode extends a mode the collection it extends doesn’t have.' }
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
    // The deleted variable itself isn't imported from its collection, though the collection lists it.
    const primitives = read(FILE, { collectionId: PRIMITIVES });
    expect(primitives.tokens).toBe(5);
    expect([...primitives.mapped, ...primitives.skipped].map((m) => m.path)).not.toContain('old-blue');
    // A collection with no mode of the name follows its default mode, which needn't be its first.
    const surfaces = 'VariableCollectionId:5:0';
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
        ),
        collection(
          surfaces,
          'Surfaces',
          [
            ['5:0', 'Compact'],
            ['5:1', 'Roomy']
          ],
          ['VariableID:5:1'],
          { defaultModeId: '5:1' }
        )
      ],
      [
        variable('VariableID:2:1', 'color/surface', THEME, 'COLOR', { [LIGHT]: alias('VariableID:5:1'), [DARK]: alias('VariableID:5:1') }),
        variable('VariableID:5:1', 'surface', surfaces, 'COLOR', { '5:0': rgb(0, 0, 0), '5:1': rgb(0.8, 0.8, 0.8) })
      ]
    );
    expect(got(read(file, { collectionId: THEME }), 'color/surface')).toBe('#cccccc');
  });

  it('reads an extended collection: its own values where it gives them, else those of the mode it extends', () => {
    const light = read(FILE, { collectionId: EXTENSION, darkModeId: '4:1' });
    expect(light.tokens).toBe(21);
    // Its brand color is its own; the rest are Theme's in the mode extended.
    expect(light.styles.overrides['color.brand']).toBe('#cc0066');
    expect(light.styles.overrides['color.background']).toBe('#ffffff');
    expect(light.styles.overrides['color.accent']).toBe('#d98c4d');
    // Its own color follows the brand color, as Brand B gives it.
    expect(light.styles.custom.find((c) => c.id === 'color.custom-highlight')?.value).toBe('#cc0066');
    expect(light.styles.darkOverrides).toMatchObject({
      'color.brand': '#ff99cc',
      'color.background': '#111111',
      'color.accent': '#ffcc99',
      'color.custom-highlight': '#ff99cc'
    });
    // Theme itself keeps its own brand color.
    expect(read(FILE, { collectionId: THEME }).styles.overrides['color.brand']).toBe('#0066cc');
  });

  it('reads an extension of an extension, and one that lists its variables only as inherited and its own', () => {
    // Base ← Brand ← Campaign: each level's own value wins over those further up, and an alias into Base reads it so.
    const [base, brand, campaign] = ['VariableCollectionId:7:0', 'VariableCollectionId:8:0', 'VariableCollectionId:9:0'];
    const ids = ['VariableID:7:1', 'VariableID:7:2', 'VariableID:7:3'];
    const file = response(
      [
        collection(base, 'Base', [['7:0', 'Default']], ids),
        collection(brand, 'Brand', [['8:0', 'Default', '7:0']], [], {
          isExtension: true,
          parentVariableCollectionId: base,
          inheritedVariableIds: ids,
          localVariableIds: [],
          variableOverrides: { 'VariableID:7:1': { '8:0': rgb(1, 0, 0) }, 'VariableID:7:2': { '8:0': rgb(0, 1, 0) } }
        }),
        collection(campaign, 'Campaign', [['9:0', 'Default', '8:0']], [], {
          isExtension: true,
          parentVariableCollectionId: brand,
          inheritedVariableIds: ids,
          localVariableIds: ['VariableID:9:1'],
          variableOverrides: { 'VariableID:7:1': { '9:0': rgb(0, 0, 1) } }
        })
      ],
      [
        variable('VariableID:7:1', 'color/brand', base, 'COLOR', { '7:0': rgb(0, 0, 0) }),
        variable('VariableID:7:2', 'color/accent', base, 'COLOR', { '7:0': rgb(0, 0, 0) }),
        variable('VariableID:7:3', 'color/link', base, 'COLOR', { '7:0': alias('VariableID:7:1') }),
        variable('VariableID:9:1', 'color/sale', campaign, 'COLOR', { '9:0': alias('VariableID:7:2') })
      ]
    );
    expect(modelOf(file).collections.map((c) => [c.name, c.variables])).toEqual([
      ['Base', 3],
      ['Brand', 3],
      ['Campaign', 4]
    ]);
    const r = read(file, { collectionId: campaign });
    expect(r.styles.overrides['color.brand']).toBe('#0000ff');
    expect(r.styles.overrides['color.accent']).toBe('#00ff00');
    expect(got(r, 'color/link')).toBe('#0000ff');
    expect(got(r, 'color/sale')).toBe('#00ff00');
    expect(read(file, { collectionId: brand }).styles.overrides['color.brand']).toBe('#ff0000');
    expect(read(file, { collectionId: base }).styles.overrides['color.brand']).toBe('#000000');
  });

  it('says plainly when a variable follows a library the export doesn’t include, a loop, or a variable the file lacks', () => {
    const r = read(FILE, { collectionId: THEME });
    expect(reason(r, 'color/library-ink')).toBe(
      'It follows a variable from a Figma library that this export doesn’t include, so its value isn’t known.'
    );
    expect(reason(r, 'color/loop-a')).toBe('It refers to itself in a loop: “color/loop-a” → “color/loop-b” → “color/loop-a”.');
    expect(reason(r, 'color/loop-b')).toBe('It refers to itself in a loop: “color/loop-b” → “color/loop-a” → “color/loop-b”.');
    expect(reason(r, 'color/ghost')).toBe('It follows a variable the file doesn’t have, so its value isn’t known.');
    expect(reason(r, 'color/ghost-chain')).toBe('It follows “color/ghost”, which follows a variable the file doesn’t have.');
    expect(reason(r, 'color/mismatch')).toBe('It is a color but follows “spacing/md”, which is a number.');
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

  it('names the variable a chain ends at, and stops where a chain changes kind', () => {
    const file = response(
      [
        collection(
          THEME,
          'Theme',
          [
            [LIGHT, 'Light'],
            [DARK, 'Dark']
          ],
          [
            'VariableID:2:1',
            'VariableID:2:2',
            'VariableID:2:3',
            'VariableID:2:4',
            'VariableID:2:5',
            'VariableID:2:6',
            'VariableID:2:7',
            'VariableID:2:8',
            'VariableID:2:9',
            'VariableID:2:10',
            'VariableID:2:11',
            'VariableID:2:12',
            'VariableID:2:13'
          ]
        )
      ],
      [
        // a → b → c, and only c has no Dark value.
        variable('VariableID:2:1', 'color/a', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:2'), [DARK]: alias('VariableID:2:2') }),
        variable('VariableID:2:2', 'color/b', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:3'), [DARK]: alias('VariableID:2:3') }),
        variable('VariableID:2:3', 'color/c', THEME, 'COLOR', { [LIGHT]: rgb(0, 0, 0) }),
        // A color that follows a number that follows a color is no color.
        variable('VariableID:2:4', 'color/odd', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:5'), [DARK]: alias('VariableID:2:5') }),
        variable('VariableID:2:5', 'size/odd', THEME, 'FLOAT', { [LIGHT]: alias('VariableID:2:6'), [DARK]: alias('VariableID:2:6') }),
        variable('VariableID:2:6', 'color/real', THEME, 'COLOR', { [LIGHT]: rgb(1, 0, 0), [DARK]: rgb(1, 0, 0) }),
        // A library-shaped ID whose entry the file has but can't read is said as unreadable.
        variable('VariableID:2:7', 'color/broken', THEME, 'COLOR', { [LIGHT]: alias(LIBRARY_RED), [DARK]: alias(LIBRARY_RED) }),
        // Into a mismatch, and further on.
        variable('VariableID:2:8', 'color/near', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:4'), [DARK]: alias('VariableID:2:4') }),
        variable('VariableID:2:9', 'color/far', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:8'), [DARK]: alias('VariableID:2:8') }),
        // Into a loop, and further on.
        variable('VariableID:2:10', 'color/p', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:11'), [DARK]: alias('VariableID:2:11') }),
        variable('VariableID:2:11', 'color/q', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:10'), [DARK]: alias('VariableID:2:10') }),
        variable('VariableID:2:12', 'color/x', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:10'), [DARK]: alias('VariableID:2:10') }),
        variable('VariableID:2:13', 'color/y', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:12'), [DARK]: alias('VariableID:2:12') })
      ]
    );
    (file.meta.variables as Record<string, unknown>)[LIBRARY_RED] = { id: LIBRARY_RED, name: 7 };
    const dark = read(file, { collectionId: THEME, modeId: DARK });
    expect(reason(dark, 'color/a')).toBe('It follows “color/b”, which leads to “color/c”, with no value in the Dark mode.');
    expect(reason(dark, 'color/b')).toBe('It follows “color/c”, which has no value in the Dark mode.');
    expect(reason(dark, 'color/c')).toBe('It has no value in the Dark mode.');
    expect(reason(dark, 'color/odd')).toBe('It is a color but follows “size/odd”, which is a number.');
    expect(reason(dark, 'size/odd')).toBe('It is a number but follows “color/real”, which is a color.');
    expect(idOf(dark, 'color/odd')).toBeUndefined();
    expect(reason(dark, 'color/broken')).toBe(
      'It follows a variable whose entry in the file this import can’t read, so its value isn’t known.'
    );
    expect(reason(dark, 'color/near')).toBe('It follows “color/odd”, which is a color but follows “size/odd”, a number.');
    expect(reason(dark, 'color/far')).toBe(
      'It follows “color/near”, which leads to “color/odd”, a color that follows “size/odd”, a number.'
    );
    expect(reason(dark, 'color/x')).toBe('It follows “color/p”, which refers to itself in a loop.');
    expect(reason(dark, 'color/y')).toBe('It follows “color/x”, which leads to “color/p”, which refers to itself in a loop.');
  });

  it('reads a color made from another and an opacity, each followed in the mode picked', () => {
    const file = response(
      [
        collection(
          THEME,
          'Theme',
          [
            [LIGHT, 'Light'],
            [DARK, 'Dark']
          ],
          [
            'VariableID:2:1',
            'VariableID:2:2',
            'VariableID:2:3',
            'VariableID:2:4',
            'VariableID:2:5',
            'VariableID:2:6',
            'VariableID:2:7',
            'VariableID:2:8',
            'VariableID:2:9'
          ]
        )
      ],
      [
        variable('VariableID:2:1', 'color/ink', THEME, 'COLOR', { [LIGHT]: rgb(0, 0.4, 0.8), [DARK]: rgb(0.4, 0.6, 1) }),
        // A literal opacity, and opacities past 0 to 100, which Figma holds to them.
        variable('VariableID:2:7', 'color/ink-literal', THEME, 'COLOR', {
          [LIGHT]: { color: alias('VariableID:2:1'), opacity: 50 },
          [DARK]: { color: alias('VariableID:2:1'), opacity: 50 }
        }),
        variable('VariableID:2:8', 'opacity/over', THEME, 'FLOAT', { [LIGHT]: 120, [DARK]: -5 }, { scopes: ['OPACITY'] }),
        variable('VariableID:2:9', 'color/ink-clamped', THEME, 'COLOR', {
          [LIGHT]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:8') },
          [DARK]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:8') }
        }),
        variable('VariableID:2:2', 'opacity/half', THEME, 'FLOAT', { [LIGHT]: 50, [DARK]: 25 }, { scopes: ['OPACITY'] }),
        variable('VariableID:2:3', 'color/ink-soft', THEME, 'COLOR', {
          [LIGHT]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:2') },
          [DARK]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:2') }
        }),
        variable('VariableID:2:4', 'color/ink-fixed', THEME, 'COLOR', {
          [LIGHT]: { color: rgb(0, 0, 0, 0.5), opacity: alias('VariableID:2:2') },
          [DARK]: { color: rgb(0, 0, 0, 0.5), opacity: alias('VariableID:2:2') }
        }),
        variable('VariableID:2:5', 'color/from-library', THEME, 'COLOR', {
          [LIGHT]: { color: alias(NOT_EXPORTED), opacity: 50 },
          [DARK]: { color: alias(NOT_EXPORTED), opacity: 50 }
        }),
        variable('VariableID:2:6', 'color/odd-opacity', THEME, 'COLOR', {
          [LIGHT]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:1') },
          [DARK]: { color: alias('VariableID:2:1'), opacity: alias('VariableID:2:1') }
        })
      ]
    );
    const r = read(file, { collectionId: THEME, darkModeId: DARK });
    const custom = (id: string) => r.styles.custom.find((c) => c.id === id)?.value;
    expect(custom('color.custom-ink-soft')).toBe('rgb(0 102 204 / 0.5)');
    expect(r.styles.darkOverrides?.['color.custom-ink-soft']).toBe('rgb(102 153 255 / 0.25)');
    expect(custom('color.custom-ink-fixed')).toBe('rgb(0 0 0 / 0.25)');
    expect(reason(r, 'color/from-library')).toBe(
      'Its color follows a variable from a Figma library that this export doesn’t include, so its value isn’t known.'
    );
    expect(reason(r, 'color/odd-opacity')).toBe('Its opacity follows “color/ink”, which is a color.');
    expect(custom('color.custom-ink-literal')).toBe('rgb(0 102 204 / 0.5)');
    expect(custom('color.custom-ink-clamped')).toBe('#0066cc');
    expect(r.styles.darkOverrides?.['color.custom-ink-clamped']).toBe('rgb(102 153 255 / 0)');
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
    // A name that says nothing: a scope alone places it, and nothing else does.
    const plain = read(
      response(
        [
          collection(
            PRIMITIVES,
            'Tokens',
            [['1:0', 'Value']],
            ['VariableID:1:1', 'VariableID:1:2', 'VariableID:1:3', 'VariableID:1:4', 'VariableID:1:5', 'VariableID:1:6', 'VariableID:1:7']
          )
        ],
        [
          variable('VariableID:1:1', 'size/4', PRIMITIVES, 'FLOAT', { '1:0': 4 }),
          variable('VariableID:1:2', 'card/round', PRIMITIVES, 'FLOAT', { '1:0': 12 }, { scopes: ['CORNER_RADIUS'] }),
          variable('VariableID:1:3', 'between/a', PRIMITIVES, 'FLOAT', { '1:0': 24 }, { scopes: ['GAP'] }),
          variable('VariableID:1:7', 'card/inner', PRIMITIVES, 'FLOAT', { '1:0': 6 }, { scopes: ['CORNER_RADIUS', 'WIDTH_HEIGHT'] }),
          variable('VariableID:1:4', 'avatar/48', PRIMITIVES, 'FLOAT', { '1:0': 48 }, { scopes: ['GAP', 'WIDTH_HEIGHT'] }),
          variable('VariableID:1:5', 'type/heading', PRIMITIVES, 'STRING', { '1:0': 'Inter' }, { scopes: ['FONT_FAMILY'] }),
          variable('VariableID:1:6', 'type/caption', PRIMITIVES, 'STRING', { '1:0': 'Inter' })
        ]
      ),
      { collectionId: PRIMITIVES }
    );
    expect(reason(plain, 'size/4')).toMatch(/give it only the Gap or only the Corner radius scope in Figma/);
    expect(idOf(plain, 'card/round')).toBe('radius.custom-card-round');
    expect(idOf(plain, 'between/a')).toBe('space.custom-between-a');
    expect(reason(plain, 'card/inner')).toMatch(/give it only the Gap or only the Corner radius scope in Figma/);
    expect(reason(plain, 'avatar/48')).toMatch(/give it only the Gap or only the Corner radius scope in Figma/);
    expect(idOf(plain, 'type/heading')).toBe('font.custom-type-heading');
    expect(reason(plain, 'type/caption')).toMatch(/only as font families/);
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
    // Only colors have dark values, and only they are read in the dark mode: sizes and fonts say nothing there.
    expect(r.skipped.filter((x) => x.path.endsWith('(Dark)')).map((x) => x.path)).toEqual(['color/no-dark (Dark)']);
    expect(Object.keys(r.styles.darkOverrides ?? {}).every((id) => id.startsWith('color.'))).toBe(true);
    // The whole passes the saved-styles reader as it is.
    expect(readPresetStyles(r.styles)).toEqual(r.styles);
  });

  it('keeps a site’s Light/Dark switch', () => {
    expect(read(FILE, { collectionId: THEME, darkModeId: DARK }, fresh(), 'toggle').styles.colorSchemeMode).toBe('toggle');
  });

  it('pairs a dark value with the variable the light one came from, whichever path claimed the theme style', () => {
    // `color/brand` names the theme's brand exactly, but its light value can't be known: `colors/brand` sets it, and the
    // dark value is `colors/brand`'s, never `color/brand`'s, nor that of another collection's variable of the same name.
    const [other, after] = ['VariableCollectionId:6:0', 'VariableCollectionId:7:0'];
    const file = response(
      [
        collection(other, 'Other', [['6:0', 'Value']], ['VariableID:6:1']),
        collection(after, 'After', [['7:0', 'Value']], ['VariableID:7:1']),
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
        variable('VariableID:6:1', 'colors/brand', other, 'COLOR', { '6:0': rgb(0, 1, 0) }),
        variable('VariableID:2:1', 'colors/brand', THEME, 'COLOR', { [LIGHT]: rgb(0, 0, 0.5), [DARK]: rgb(0, 0, 1) }),
        variable('VariableID:2:2', 'color/brand', THEME, 'COLOR', { [LIGHT]: alias(NOT_EXPORTED), [DARK]: rgb(1, 0, 0) }),
        variable('VariableID:7:1', 'colors/brand', after, 'COLOR', { '7:0': rgb(1, 1, 0) })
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
