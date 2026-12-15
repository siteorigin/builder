import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, OwnerRef, StyleValue } from '@shared/types';
import type { ContainerPreset, InsertSpec, LayoutStarter, Primitive } from '@shared/insert-search';
import { newId } from '@shared/ids';
import { STICKY_BELOW_HEADER } from '@shared/styles';
import { SLIDE_WIDTHS } from '@shared/element-stubs';
import { listCells, listItemLabel, listLabel, listStyles, type ListCellPlan } from '@shared/entry-list-recipe';

/** Where an inserted node goes: into a parent's list (or one of an instance's slots), or the owner's top level. */
export type InsertAt = { owner: OwnerRef; parentId: string | null; slot?: string; index?: number };
export type InsertRole = NonNullable<ComponentDefinition['insertAs']>;

/**
 * The operations that insert `spec` at `at`, as one change: an element placed on a page's top level goes into a new
 * Section made for it. What `spec` names is the last one inserted; `nodeId` names it, for operations in the same batch
 * that fill it.
 */
export function insertOps(at: InsertAt, spec: InsertSpec, role: InsertRole, nodeId?: string): EditOperation[] {
  const { columns, starter, preset, loop: loopOf, rows: entryList, slide, ...rest } = spec;
  if (slide !== undefined) {
    // A slide goes straight into its carousel's list: a Stack, made a list item in the same change, so the list never
    // holds anything but list items.
    const id = nodeId ?? newId('n');
    const startStyles = { base: { ...SLIDE_WIDTHS.base }, tablet: { ...SLIDE_WIDTHS.tablet } };
    return [
      {
        type: 'node.insert',
        newNodeId: id,
        owner: at.owner,
        parentId: at.parentId,
        slot: at.slot,
        index: at.index,
        primitive: 'stack',
        startStyles
      },
      { type: 'node.setContent', owner: at.owner, nodeId: id, field: 'tag', value: 'li' },
      { type: 'node.rename', owner: at.owner, nodeId: id, name: slide }
    ];
  }
  if (entryList !== undefined) return entryListOps(at, entryList, nodeId ?? newId('n'));
  if (loopOf !== undefined) {
    // A collection list: a Stack whose loop repeats each entry, starting with its title, for the author to design.
    const stack = nodeId ?? newId('n');
    const [loop, title] = [newId('n'), newId('n')];
    return [
      ...insertOps(at, { ...rest, primitive: 'stack' }, role, stack),
      { type: 'node.insert', newNodeId: loop, owner: at.owner, parentId: stack, primitive: 'repeat', query: { collectionId: loopOf } },
      { type: 'node.insert', newNodeId: title, owner: at.owner, parentId: loop, primitive: 'heading', text: 'Title' },
      { type: 'node.setBinding', owner: at.owner, nodeId: title, field: 'text', binding: { $item: 'title' } }
    ];
  }
  const layout =
    rest.primitive === 'grid'
      ? starterLayout(columns, starter)
      : rest.primitive === 'stack' && preset !== undefined && Object.hasOwn(CONTAINER_PRESETS, preset)
        ? CONTAINER_PRESETS[preset]
        : null;
  // A Grid that starts with its cells is named here, so the same change can fill it.
  const id = nodeId ?? (layout ? newId('n') : undefined);
  const named = id ? { newNodeId: id } : {};
  const what = {
    ...(Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as InsertSpec),
    // The layout's own styles are part of how the Grid starts, not changes made to it (#4172).
    ...(layout && Object.keys(layout.styles).length ? { startStyles: layout.styles } : {})
  };
  const fill = layout ? layoutOps(at.owner, id!, layout) : [];
  if (role === 'element' && at.owner.kind === 'page' && !at.parentId) {
    const sectionId = newId('n');
    return [
      { type: 'node.insert', newNodeId: sectionId, owner: at.owner, parentId: null, index: at.index, componentId: 'layout.section' },
      { type: 'node.insert', ...named, owner: at.owner, parentId: sectionId, slot: 'content', ...what },
      ...fill
    ];
  }
  return [{ type: 'node.insert', ...named, owner: at.owner, parentId: at.parentId, slot: at.slot, index: at.index, ...what }, ...fill];
}

/**
 * An entry's list (#2937), as the shared recipe first lays one out (shared/entry-list-recipe.ts, #6305), the record
 * default layout's list block: the list's name as its heading over a `ul` repeating each of the entry's rows as an
 * `li`, each row its cells (a named row's title as its heading, then its details), each read from the row and shown
 * while the row holds it. The block shows only on an entry with rows, so an entry with none has no heading and no
 * blank band. On a layout's top level, outside the layout's own bands, it is a band of its own with the page's gutter
 * and a reading column inside, so it lines up with the layout's text; inside a container it takes that container's.
 */
function entryListOps(at: InsertAt, rows: NonNullable<InsertSpec['rows']>, block: string): EditOperation[] {
  const { owner } = at;
  const bound = { $entry: rows.field };
  const label = listLabel(rows.list);
  const LIST_STYLES = listStyles(rows.tokens ? new Set(rows.tokens) : undefined);
  const ops: EditOperation[] = [];
  const add = (
    parentId: string,
    op: Omit<Extract<EditOperation, { type: 'node.insert' }>, 'type' | 'owner' | 'parentId' | 'newNodeId'>,
    name?: string
  ) => {
    const id = newId('n');
    ops.push({ type: 'node.insert', owner, parentId, newNodeId: id, ...op });
    if (name) ops.push({ type: 'node.rename', owner, nodeId: id, name });
    return id;
  };
  const bind = (nodeId: string, field: 'text' | 'image' | 'link' | 'when', binding: unknown) =>
    ops.push({ type: 'node.setBinding', owner, nodeId, field, binding } as EditOperation);
  const tag = (nodeId: string, value: string) => ops.push({ type: 'node.setContent', owner, nodeId, field: 'tag', value });
  const top = !at.parentId && owner.kind === 'template';
  ops.push(
    {
      type: 'node.insert',
      newNodeId: block,
      owner,
      parentId: at.parentId,
      slot: at.slot,
      index: at.index,
      primitive: 'stack',
      startStyles: top ? LIST_STYLES.band : LIST_STYLES.block
    },
    { type: 'node.rename', owner, nodeId: block, name: label }
  );
  bind(block, 'when', bound);
  const inner = top ? add(block, { primitive: 'stack', startStyles: LIST_STYLES.column }, 'Reading column') : block;
  add(inner, { primitive: 'heading', text: label, startStyles: LIST_STYLES.heading }, 'Heading');
  const list = add(inner, { primitive: 'stack', startStyles: { base: { ...LIST_STYLES.list.base, gap: '0' } } }, 'List');
  tag(list, 'ul');
  const repeat = add(list, { primitive: 'repeat', entryList: rows.field }, 'Rows');
  const row = add(repeat, { primitive: 'stack', startStyles: LIST_STYLES.row }, listItemLabel(rows.list));
  tag(row, 'li');
  for (const cell of listCells(rows.list, { audio: !!rows.player })) cellOps(cell);
  return ops;

  function cellOps({ key, label: name, role }: ListCellPlan) {
    const item = { $item: key };
    let id: string;
    switch (role) {
      case 'title':
        id = add(row, { primitive: 'heading', text: name, startStyles: LIST_STYLES.title }, name);
        tag(id, 'h3');
        bind(id, 'text', item);
        break;
      case 'text':
      case 'lines':
        id = add(row, { primitive: 'paragraph', text: name, ...(role === 'lines' ? { startStyles: LIST_STYLES.lines } : {}) }, name);
        bind(id, 'text', item);
        break;
      case 'rich':
        id = add(row, { primitive: 'richtext', text: name }, name);
        bind(id, 'text', item);
        break;
      case 'image':
        id = add(row, { primitive: 'image', startStyles: LIST_STYLES.image }, name);
        bind(id, 'image', item);
        break;
      case 'link':
        id = add(row, { primitive: 'button', text: name }, name);
        ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'appearance', value: 'secondary' });
        bind(id, 'link', item);
        break;
      case 'flag':
        id = add(row, { primitive: 'paragraph', text: name, startStyles: LIST_STYLES.flag }, name);
        break;
      case 'audio':
        // The theme's audio player, playing the row's recording.
        // Titled with the cell's name and no artist, as the record default layout places it, not the theme's sample.
        id = add(
          row,
          {
            componentId: rows.player!.componentId,
            ...(rows.player!.packId ? { packId: rows.player!.packId } : {}),
            props: { ...(rows.player!.title ? { title: name } : {}), ...(rows.player!.artist ? { artist: '' } : {}) }
          },
          name
        );
        ops.push({ type: 'node.setBinding', owner, nodeId: id, field: 'prop', prop: 'audio', binding: item } as EditOperation);
        break;
    }
    bind(id, 'when', item);
  }
}

/**
 * What an insert selects once it has landed: the node it inserted (named `nodeId` in `ops`), or a column layout's
 * first column (or a list's loop), so the next element inserted fills that column rather than adding a cell beside
 * the columns. An entry's list selects its row, so the next element inserted goes in every row. A card is selected
 * whole: what it starts holding is content, not a place to fill.
 */
export function insertSelection(ops: EditOperation[], nodeId: string): string {
  const rows = ops.find((op) => op.type === 'node.insert' && op.primitive === 'repeat' && op.entryList !== undefined);
  const row = rows?.type === 'node.insert' && ops.find((op) => op.type === 'node.insert' && op.parentId === rows.newNodeId);
  if (row && row.type === 'node.insert' && row.newNodeId) return row.newNodeId;
  const first = ops.find((op) => op.type === 'node.insert' && op.parentId === nodeId);
  return (first?.type === 'node.insert' && (first.primitive === 'stack' || first.primitive === 'repeat') && first.newNodeId) || nodeId;
}

/** Styles a starter sets, by size. */
type StarterStyles = Partial<Record<'base' | 'tablet' | 'desktop', Record<string, StyleValue>>>;

/** What a layout starter makes: a Grid (or a preset's Stack) with its name and styles, and the cells it starts with,
 *  each an empty Stack named for its place unless it says what it is (a card's heading, text and button). */
type Layout = {
  name: string;
  styles: StarterStyles;
  cells: Array<{ name?: string; primitive?: Primitive; tag?: string; styles?: StarterStyles }>;
};

/** A cell spanning `n` of a twelve-track grid's columns from tablet up; on phones it takes the one column. */
const span = (n: number, also: Record<string, StyleValue> = {}): StarterStyles => ({
  tablet: { ...also, columnSpan: String(n) },
  desktop: { ...also, columnSpan: String(n) }
});

/** A grid of twelve even tracks from tablet up, one column on phones (the Grid's own start), with its usual 24px gutter. */
const TWELVE: StarterStyles = { tablet: { columns: 12 }, desktop: { columns: 12 } };

/**
 * The uneven layout starters. Each stacks its cells in one column on phones as any Grid starts. The twelve-track ones
 * (#4898) lay their cells on twelve even columns from tablet up, each cell spanning its share, so a column edge always
 * falls on a track of the site's twelve-column grid; their tracks and spans are set for tablet and desktop alike, so
 * neither size grows tracks to fit a span. The bento goes two to a row on tablets, with its spans set for desktop alone,
 * where it has its three columns.
 */
export const LAYOUT_STARTERS: Record<LayoutStarter, Layout> = {
  'grid-12': { name: 'Twelve-column grid', styles: TWELVE, cells: [{ name: 'Column 1', styles: span(12) }] },
  'split-5-7': {
    name: '5 / 7 split',
    styles: TWELVE,
    cells: [
      { name: 'Column 1', styles: span(5) },
      { name: 'Column 2', styles: span(7) }
    ]
  },
  'split-7-5': {
    name: '7 / 5 split',
    styles: TWELVE,
    cells: [
      { name: 'Column 1', styles: span(7) },
      { name: 'Column 2', styles: span(5) }
    ]
  },
  // The sidebar stays pinned below the site header while the main column scrolls past, released at the grid's end.
  'sidebar-4-8': {
    name: '4 / 8 sidebar',
    styles: TWELVE,
    cells: [
      { name: 'Sidebar', styles: span(4, STICKY_BELOW_HEADER) },
      { name: 'Main', styles: span(8) }
    ]
  },
  'columns-4': {
    name: '4 columns',
    styles: TWELVE,
    cells: [1, 2, 3, 4].map((i) => ({ name: `Column ${i}`, styles: span(3) }))
  },
  // Three columns: a featured tile two wide and a tile two tall beside it, with two tiles under the featured one.
  bento: {
    name: 'Bento grid',
    styles: { tablet: { columns: 2 }, desktop: { columns: 3 } },
    cells: [
      { name: 'Featured tile', styles: { desktop: { columnSpan: '2' } } },
      { name: 'Tall tile', styles: { desktop: { rowSpan: '2' } } },
      { name: 'Tile 3' },
      { name: 'Tile 4' }
    ]
  }
};

/**
 * The Stacks Insert makes ready-made. A card (#4898): a padded box on the site's surface color with its border and
 * rounded corners, holding a heading, a line of text and a button, to size and place as one unit in a grid.
 */
export const CONTAINER_PRESETS: Record<ContainerPreset, Layout> = {
  card: {
    name: 'Card',
    styles: {
      base: {
        paddingBlock: { token: 'space.lg' },
        paddingInline: { token: 'space.lg' },
        radius: { token: 'radius.md' },
        background: { token: 'color.surface' },
        border: { token: 'border.default' }
      }
    },
    cells: [
      { primitive: 'heading', tag: 'h3', styles: { base: { textStyle: { token: 'text.h3' } } } },
      { primitive: 'paragraph' },
      { primitive: 'button' }
    ]
  }
};

/**
 * The cells a Grid starts with: a layout starter's, or two to four even columns side by side on desktop. None for a
 * starter that is not one, or a count that is not two to four.
 */
function starterLayout(columns: number | undefined, starter: LayoutStarter | undefined): Layout | null {
  if (starter !== undefined) return Object.hasOwn(LAYOUT_STARTERS, starter) ? LAYOUT_STARTERS[starter] : null;
  if (columns === undefined || !Number.isInteger(columns) || columns < 2 || columns > 4) return null;
  return {
    name: 'Columns',
    // Two to a row on tablets, which sit between phone and desktop widths; one on phones, the Grid's own start.
    styles: { tablet: { columns: 2 }, desktop: { columns } },
    cells: Array.from({ length: columns }, (_, i) => ({ name: `Column ${i + 1}` }))
  };
}

/**
 * The rest of a column layout, once its Grid is in (with the layout's styles): its name, then each cell an empty Stack
 * named for its place, starting with its own styles, so Layers and Insert's line say which cell is which and a click on
 * the cell's frame on the canvas selects it for Insert to fill.
 */
function layoutOps(owner: OwnerRef, gridId: string, layout: Layout): EditOperation[] {
  const ops: EditOperation[] = [{ type: 'node.rename', owner, nodeId: gridId, name: layout.name }];
  for (const cell of layout.cells) {
    const id = newId('n');
    ops.push({
      type: 'node.insert',
      newNodeId: id,
      owner,
      parentId: gridId,
      primitive: cell.primitive ?? 'stack',
      ...(cell.styles && Object.keys(cell.styles).length ? { startStyles: cell.styles } : {})
    });
    if (cell.tag) ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'tag', value: cell.tag });
    if (cell.name) ops.push({ type: 'node.rename', owner, nodeId: id, name: cell.name });
  }
  return ops;
}
