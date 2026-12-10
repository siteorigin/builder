/**
 * A saved Figma `/variables/local` response for the Figma variables import's tests (#5375): primitives, a themed
 * collection with Light and Dark modes, a second themed collection it follows by mode name, a library's collection and
 * one extending the themed one, with aliases that resolve, loop, or lead to a library variable the export doesn't
 * include.
 */
export const rgb = (r: number, g: number, b: number, a = 1) => ({ r, g, b, a });
export const alias = (id: string) => ({ type: 'VARIABLE_ALIAS', id });

type Values = Record<string, unknown>;
export const variable = (
  id: string,
  name: string,
  collection: string,
  type: string,
  valuesByMode: Values,
  extra: Record<string, unknown> = {}
) => ({
  id,
  name,
  key: `key-${id}`,
  variableCollectionId: collection,
  resolvedType: type,
  valuesByMode,
  remote: false,
  description: '',
  hiddenFromPublishing: false,
  scopes: ['ALL_SCOPES'],
  codeSyntax: {},
  ...extra
});
export const collection = (
  id: string,
  name: string,
  /** Each mode's ID and name, and in an extended collection the parent's mode it extends. */
  modes: ([string, string] | [string, string, string])[],
  variableIds: string[],
  extra: Record<string, unknown> = {}
) => ({
  id,
  name,
  key: `key-${id}`,
  modes: modes.map(([modeId, n, parentModeId]) => ({ modeId, name: n, ...(parentModeId ? { parentModeId } : {}) })),
  defaultModeId: modes[0][0],
  remote: false,
  hiddenFromPublishing: false,
  variableIds,
  ...extra
});
/** A `/variables/local` response holding `collections` and `variables`. */
export const response = (collections: ReturnType<typeof collection>[], variables: ReturnType<typeof variable>[]) => ({
  status: 200,
  error: false,
  meta: {
    variableCollections: Object.fromEntries(collections.map((c) => [c.id, c])),
    variables: Object.fromEntries(variables.map((v) => [v.id, v]))
  }
});

export const PRIMITIVES = 'VariableCollectionId:1:0';
export const THEME = 'VariableCollectionId:2:0';
export const BRAND = 'VariableCollectionId:3:0';
export const LIBRARY = 'VariableCollectionId:feedfacefeedfacefeedfacefeedfacefeedface/9:0';
export const EXTENSION = 'VariableCollectionId:4:0';
export const LIBRARY_RED = 'VariableID:feedfacefeedfacefeedfacefeedfacefeedface/7:1';
export const NOT_EXPORTED = 'VariableID:0123456789abcdef0123456789abcdef01234567/5:12';
export const LIGHT = '2:0';
export const DARK = '2:1';

/** A file as a design system keeps one: primitives, a themed collection with Light and Dark, and one it follows by mode name. */
export const FILE = response(
  [
    collection(
      PRIMITIVES,
      'Primitives',
      [['1:0', 'Value']],
      ['VariableID:1:1', 'VariableID:1:2', 'VariableID:1:3', 'VariableID:1:4', 'VariableID:1:5', 'VariableID:1:9']
    ),
    collection(
      THEME,
      'Theme',
      [
        [LIGHT, 'Light'],
        [DARK, 'Dark']
      ],
      Array.from({ length: 20 }, (_, i) => `VariableID:2:${i + 1}`)
    ),
    // Its modes' names in another case: Theme's Light follows its light.
    collection(
      BRAND,
      'Brand',
      [
        ['3:0', 'light'],
        ['3:1', 'dark']
      ],
      ['VariableID:3:1']
    ),
    collection(LIBRARY, 'Library colors', [['9:0', 'Default']], [LIBRARY_RED], { remote: true }),
    // Brand B extends Theme: its own brand color in each mode, the rest inherited, and one color of its own.
    collection(
      EXTENSION,
      'Brand B',
      [
        ['4:0', 'Light', LIGHT],
        ['4:1', 'Dark', DARK]
      ],
      [...Array.from({ length: 20 }, (_, i) => `VariableID:2:${i + 1}`), 'VariableID:4:1'],
      {
        isExtension: true,
        parentVariableCollectionId: THEME,
        rootVariableCollectionId: THEME,
        variableOverrides: { 'VariableID:2:1': { '4:0': rgb(0.8, 0, 0.4), '4:1': rgb(1, 0.6, 0.8) } }
      }
    )
  ],
  [
    variable('VariableID:1:1', 'blue/500', PRIMITIVES, 'COLOR', { '1:0': rgb(0, 0.4, 0.8) }),
    variable('VariableID:1:2', 'blue/300', PRIMITIVES, 'COLOR', { '1:0': rgb(0.4, 0.6, 1) }),
    variable('VariableID:1:3', 'gray/900', PRIMITIVES, 'COLOR', { '1:0': rgb(17 / 255, 17 / 255, 17 / 255) }),
    variable('VariableID:1:4', 'white', PRIMITIVES, 'COLOR', { '1:0': rgb(1, 1, 1) }),
    variable('VariableID:1:5', 'spacing/md', PRIMITIVES, 'FLOAT', { '1:0': 20 }, { scopes: ['GAP'] }),
    // Deleted in Figma, but still followed.
    variable('VariableID:1:9', 'old-blue', PRIMITIVES, 'COLOR', { '1:0': rgb(0, 0, 1) }, { deletedButReferenced: true }),
    variable('VariableID:2:1', 'color/brand', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:1'), [DARK]: alias('VariableID:1:2') }),
    variable('VariableID:2:2', 'color/background', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:4'), [DARK]: alias('VariableID:1:3') }),
    variable('VariableID:2:3', 'color/text', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:3'), [DARK]: alias('VariableID:1:4') }),
    variable('VariableID:2:4', 'color/accent', THEME, 'COLOR', { [LIGHT]: alias('VariableID:3:1'), [DARK]: alias('VariableID:3:1') }),
    variable('VariableID:2:5', 'color/library-ink', THEME, 'COLOR', { [LIGHT]: alias(NOT_EXPORTED), [DARK]: alias(NOT_EXPORTED) }),
    variable('VariableID:2:6', 'color/loop-a', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:7'), [DARK]: alias('VariableID:2:7') }),
    variable('VariableID:2:7', 'color/loop-b', THEME, 'COLOR', { [LIGHT]: alias('VariableID:2:6'), [DARK]: alias('VariableID:2:6') }),
    variable('VariableID:2:8', 'color/from-library', THEME, 'COLOR', { [LIGHT]: alias(LIBRARY_RED), [DARK]: alias(LIBRARY_RED) }),
    variable('VariableID:2:9', 'color/old', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:9'), [DARK]: alias('VariableID:1:9') }),
    variable('VariableID:2:10', 'radius/card', THEME, 'FLOAT', { [LIGHT]: 8, [DARK]: 8 }, { scopes: ['CORNER_RADIUS'] }),
    variable('VariableID:2:11', 'size/4', THEME, 'FLOAT', { [LIGHT]: 16, [DARK]: 16 }, { scopes: ['GAP'] }),
    variable('VariableID:2:12', 'opacity/muted', THEME, 'FLOAT', { [LIGHT]: 0.5, [DARK]: 0.5 }, { scopes: ['OPACITY'] }),
    variable('VariableID:2:13', 'font-family/body', THEME, 'STRING', { [LIGHT]: 'Georgia', [DARK]: 'Georgia' }),
    variable(
      'VariableID:2:14',
      'font/family/display',
      THEME,
      'STRING',
      { [LIGHT]: 'Georgia', [DARK]: 'Georgia' },
      { scopes: ['FONT_FAMILY'] }
    ),
    variable('VariableID:2:15', 'copy/tagline', THEME, 'STRING', { [LIGHT]: 'Hello', [DARK]: 'Hello' }, { scopes: ['TEXT_CONTENT'] }),
    variable('VariableID:2:16', 'flags/dark', THEME, 'BOOLEAN', { [LIGHT]: false, [DARK]: true }),
    variable('VariableID:2:17', 'color/no-dark', THEME, 'COLOR', { [LIGHT]: rgb(0.2, 0.2, 0.2) }),
    variable('VariableID:2:18', 'color/mismatch', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:5'), [DARK]: alias('VariableID:1:5') }),
    variable('VariableID:2:19', 'color/ghost', THEME, 'COLOR', { [LIGHT]: alias('VariableID:1:99'), [DARK]: alias('VariableID:1:99') }),
    variable('VariableID:2:20', 'color/ghost-chain', THEME, 'COLOR', {
      [LIGHT]: alias('VariableID:2:19'),
      [DARK]: alias('VariableID:2:19')
    }),
    variable('VariableID:3:1', 'accent', BRAND, 'COLOR', { '3:0': rgb(0.85, 0.55, 0.3), '3:1': rgb(1, 0.8, 0.6) }),
    // Brand B's own: it follows the brand color, which Brand B gives its own value.
    variable('VariableID:4:1', 'color/highlight', EXTENSION, 'COLOR', { '4:0': alias('VariableID:2:1'), '4:1': alias('VariableID:2:1') }),
    variable(LIBRARY_RED, 'red', LIBRARY, 'COLOR', { '9:0': rgb(1, 0, 0) }, { remote: true })
  ]
);
