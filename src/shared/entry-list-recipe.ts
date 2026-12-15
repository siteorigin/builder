/**
 * How Studio first shows an entry's list field (#2937, #6305), in a record's default layout and when an author inserts
 * "{List} rows" into a collection's layout: one recipe, so both start the same. The list sits under its own name (an
 * `h2` styled as the theme's third heading), its rows a `ul` of `li` items divided by a hairline, each row its cells one
 * after another, read from the row and shown only while the row holds them.
 *
 * A row's title cell becomes its heading only when the row has more to show under it: a list of named things (rooms,
 * each with its size and a note) reads as small headed items, while a list of simple values (viewing times, access
 * notes; a WordPress import marks its one cell as the title) reads as plain items at body size, never as a run of
 * headings.
 */
import type { ListFieldCellSchema, ListFieldSchema, ResponsiveStyles } from './types';

/** The hairline the theme's Key facts rule pairs with: the text's own colour, faint, so it shows on any band. */
export const HAIRLINE = '1px solid color-mix(in srgb, currentColor 14%, transparent)';

/**
 * What one cell of a row shows as: the row's heading (`title`), words (`text`, keeping line breaks for `lines`), rich
 * text, a picture, a link named as the cell is, a yes/no cell's name while it holds (`flag`), or a recording.
 */
export type ListCellRole = 'title' | 'text' | 'lines' | 'rich' | 'image' | 'link' | 'flag' | 'audio';

export interface ListCellPlan {
  /** The cell's key in the row, read as `{ $item: key }`. */
  key: string;
  /** The cell's label, the name its element goes by. */
  label: string;
  role: ListCellRole;
}

/** A cell whose value reads as words: text, a number or a choice. */
const isWords = (c: ListFieldCellSchema | undefined) => !!c && (c.type === 'string' || c.type === 'number' || c.type === 'enum');

/** The role a cell takes when it is not the row's heading; none for a kind no element shows. */
function roleOf(c: ListFieldCellSchema): Exclude<ListCellRole, 'title'> | undefined {
  switch (c.type) {
    case 'string':
      return c.multiline ? 'lines' : 'text';
    case 'number':
    case 'enum':
      return 'text';
    case 'richtext':
      return 'rich';
    case 'image':
      return 'image';
    case 'link':
      return 'link';
    case 'boolean':
      return 'flag';
    case 'audio':
      return 'audio';
    default:
      return undefined;
  }
}

/**
 * The cells a row shows, in the field's order with its title first: the field's title cell is the row's heading when
 * it holds words and the row has another cell to show beneath it; alone, it is the row's words like any other.
 * `audio` is left out when nothing can play it.
 */
export function listCells(f: Pick<ListFieldSchema, 'fields' | 'titleField'>, { audio = true }: { audio?: boolean } = {}): ListCellPlan[] {
  const cells = Object.entries(f.fields && typeof f.fields === 'object' ? f.fields : {}).filter(
    (e): e is [string, ListFieldCellSchema] => !!e[1] && typeof e[1] === 'object'
  );
  const label = (c: ListFieldCellSchema, k: string) => (typeof c.label === 'string' && c.label.trim() ? c.label.trim() : k);
  const shown = cells
    .map(([k, c]) => ({ key: k, label: label(c, k), role: roleOf(c) }))
    .filter((c): c is ListCellPlan & { role: Exclude<ListCellRole, 'title'> } => !!c.role && (audio || c.role !== 'audio'));
  const title =
    typeof f.titleField === 'string' && isWords(cells.find(([k]) => k === f.titleField)?.[1]) && shown.length > 1
      ? f.titleField
      : undefined;
  if (!title) return shown;
  return [...shown.filter((c) => c.key === title).map((c) => ({ ...c, role: 'title' as const })), ...shown.filter((c) => c.key !== title)];
}

/** The field's name, as its block and heading are called. */
export const listLabel = (f: Pick<ListFieldSchema, 'label'>): string =>
  typeof f.label === 'string' && f.label.trim() ? f.label.trim() : 'List';

/** What one row is called: the field's name for one of its items, else "Item". */
export const listItemLabel = (f: Pick<ListFieldSchema, 'itemLabel'>): string =>
  typeof f.itemLabel === 'string' && f.itemLabel.trim() ? f.itemLabel.trim().slice(0, 60) : 'Item';

/**
 * The recipe's styles, by part: the block (its heading close over its list), the heading, the list, each row, a row's
 * heading, words that keep their line breaks, a yes/no cell's name, and a picture. `band` and `column` are for a list
 * placed on a layout's top level, outside the layout's own bands: the band takes the page's gutter and keeps clear of
 * what comes before and after it, and the column the page's reading measure, as the layout's own content does.
 */
export const LIST_STYLES = {
  block: { base: { layout: 'stack', gap: { token: 'space.sm' } } },
  heading: { base: { textStyle: { token: 'text.h3' } } },
  list: { base: { layout: 'stack' } },
  row: { base: { layout: 'stack', gap: { token: 'space.xs' }, paddingBlock: { token: 'space.sm' }, borderBlockStart: HAIRLINE } },
  title: { base: { textStyle: { token: 'text.h4' } } },
  lines: { base: { customCss: 'white-space: pre-line' } },
  flag: { base: { textStyle: { token: 'text.small' } } },
  image: { base: { width: 'fill', radius: { token: 'radius.md' } } },
  band: { base: { layout: 'stack', paddingInline: { token: 'container.gutter' }, paddingBlock: { token: 'space.lg' } } },
  column: {
    base: { layout: 'stack', width: 'fill', maxWidth: { token: 'container.reading' }, marginInline: 'auto', gap: { token: 'space.sm' } }
  }
} satisfies Record<string, ResponsiveStyles>;

/**
 * The recipe's styles without the values that name a site style the site lacks (`tokens`: the ones it declares), as
 * the record default layout keeps a theme's styles, so a list inserted in any theme starts with what that theme has.
 */
export function listStyles(tokens?: ReadonlySet<string>): typeof LIST_STYLES {
  if (!tokens) return LIST_STYLES;
  const kept = (styles: ResponsiveStyles): ResponsiveStyles =>
    Object.fromEntries(
      Object.entries(styles).map(([scope, props]) => [
        scope,
        Object.fromEntries(
          Object.entries(props ?? {}).filter(([, v]) => {
            const token = v && typeof v === 'object' ? (v as { token?: unknown }).token : undefined;
            return typeof token !== 'string' || tokens.has(token);
          })
        )
      ])
    ) as ResponsiveStyles;
  return Object.fromEntries(Object.entries(LIST_STYLES).map(([part, styles]) => [part, kept(styles)])) as typeof LIST_STYLES;
}
