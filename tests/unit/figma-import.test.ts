/**
 * Insert's Import from Figma (#5377): a saved Figma node export becomes editable Stacks, Rows, headings and paragraphs
 * with their gap, padding and solid fills, in one batch with one Undo, leaving out (and naming) what Builder can't edit
 * yet, and exports as plain Svelte and CSS.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementNode, GraphNode, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { introducedDiagnostics, validateState } from '@pipeline/validate';
import { generateProject, generateSharedSiteCss, generateSiteCss, splitsRouteCss } from '@generator/index';
import { insertAt } from '@shared/insert-at';
import {
  figmaFeedback,
  figmaFrameOf,
  figmaImageRefs,
  figmaImportOps,
  figmaTextTag,
  MAX_FIGMA_DEPTH,
  MAX_FIGMA_IMAGES,
  MAX_FIGMA_LAYERS,
  type FigmaNode,
  type FigmaPlace
} from '@shared/figma-import';
import { ProjectSession } from '../../src/main/project/session';
import { removeRendered, serverHtml } from './generated-site';

const dirs: string[] = [];
afterAll(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
  removeRendered();
});

const solid = (r: number, g: number, b: number, a = 1, opacity?: number) => ({
  type: 'SOLID',
  color: { r, g, b, a },
  ...(opacity !== undefined ? { opacity } : {})
});

/** A hero frame as Figma saves it: a vertical Auto Layout frame holding a heading, a multiline paragraph and a row of
 *  two cards, with a vector logo, a freely positioned badge and a hidden layer beside them. */
function hero(): FigmaNode {
  return {
    id: '1:2',
    name: 'Hero',
    type: 'FRAME',
    layoutMode: 'VERTICAL',
    itemSpacing: 24,
    paddingTop: 64,
    paddingRight: 32,
    paddingBottom: 48,
    paddingLeft: 40,
    fills: [solid(1, 1, 1)],
    children: [
      { id: '1:3', name: 'Logo', type: 'VECTOR' },
      {
        id: '1:4',
        name: 'Build {faster}',
        type: 'TEXT',
        characters: 'Build {faster} <today>',
        style: { fontSize: 48 },
        fills: [solid(0.1, 0.2, 0.3)]
      },
      {
        id: '1:5',
        name: 'Body',
        type: 'TEXT',
        characters: 'Line one\nLine two',
        style: { fontSize: 16 },
        characterStyleOverrides: [0, 0, 1, 1],
        fills: [solid(0, 0, 0, 0.5, 0.5)]
      },
      { id: '1:6', name: 'Hidden', type: 'TEXT', characters: 'Never seen', visible: false },
      { id: '1:7', name: 'Badge', type: 'FRAME', layoutPositioning: 'ABSOLUTE', layoutMode: 'NONE' },
      {
        id: '1:8',
        name: 'Cards',
        type: 'FRAME',
        layoutMode: 'HORIZONTAL',
        itemSpacing: -8,
        children: [
          { id: '1:9', name: 'H3 Card one', type: 'TEXT', characters: 'Card one', style: { fontSize: 14 } },
          {
            id: '1:10',
            name: 'Card two',
            type: 'FRAME',
            layoutMode: 'NONE',
            fills: [{ type: 'IMAGE', imageRef: 'abc' }],
            children: [
              { id: '1:11', name: 'Title', type: 'TEXT', characters: 'Second', style: { fontSize: 12 } },
              { id: '1:12', name: 'Dot', type: 'ELLIPSE' }
            ]
          }
        ]
      }
    ]
  };
}

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const pageOwner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const blank = () => createStarterState('blank', 'Expo', false);
const sectionPlace = (s: ProjectState): FigmaPlace => insertAt(s, pageOwner(s), 'section', null)!;

function imported(json: unknown = hero(), s = blank()) {
  const plan = figmaImportOps(json, sectionPlace(s));
  if (!plan.ok) throw new Error(plan.message);
  const r = applyOperations(s, plan.ops);
  return { s, plan, state: r.state };
}

/** A node's children, in order. */
const kids = (s: ProjectState, n: GraphNode): GraphNode[] => ((n as ElementNode).children ?? []).map((id) => home(s).nodes[id]);
const textOf = (n: GraphNode) => (n as TextNode).text;

describe('reading a saved Figma export', () => {
  it('takes the same frame from a bare node, a nodes response and a whole file holding one frame', () => {
    const node = hero();
    const nodes = { name: 'File', nodes: { '1:2': { document: node, components: {} } } };
    // Hidden pages and frames aren't the one meant.
    const file = {
      name: 'File',
      document: {
        type: 'DOCUMENT',
        children: [
          { type: 'CANVAS', visible: false, children: [hero()] },
          { type: 'CANVAS', children: [{ ...hero(), visible: false }, node, { type: 'VECTOR', name: 'Loose' }] }
        ]
      }
    };
    for (const json of [node, nodes, file]) {
      const r = figmaFrameOf(json);
      expect(r.ok && r.node).toBe(node);
    }
  });

  it('refuses a file that holds no single frame, saying what to export instead', () => {
    const two = { nodes: { a: { document: hero() }, b: { document: hero() } } };
    expect(figmaFrameOf(two)).toEqual({ ok: false, message: 'That export holds 2 frames. Export one frame at a time.' });
    expect(figmaFrameOf({ nodes: { a: null } })).toMatchObject({ ok: false, message: expect.stringMatching(/holds no frame/) });
    expect(figmaFrameOf({ type: 'VECTOR', name: 'Logo' })).toEqual({
      ok: false,
      message: '“Logo” is a vector, not a frame. Export a frame to import.'
    });
    expect(figmaFrameOf([1, 2])).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t a Figma node export/) });
    expect(figmaFrameOf({ hello: 'world' })).toMatchObject({ ok: false });
  });

  it('reads headings from the layer name first, then the font size', () => {
    expect(figmaTextTag({ name: 'H1 Welcome', style: { fontSize: 12 } })).toBe('h1');
    expect(figmaTextTag({ name: 'h4', style: { fontSize: 60 } })).toBe('h4');
    expect(figmaTextTag({ name: 'H2', style: { fontSize: 10 } })).toBe('h2');
    expect(figmaTextTag({ name: 'H5 fine print', style: { fontSize: 10 } })).toBe('h5');
    expect(figmaTextTag({ name: 'H6', style: { fontSize: 10 } })).toBe('h6');
    expect(figmaTextTag({ name: 'H7 is no level', style: { fontSize: 10 } })).toBe('p');
    expect(figmaTextTag({ name: 'Heading', style: { fontSize: 12 } })).toBe('h2');
    expect(figmaTextTag({ name: 'Titles are long', style: { fontSize: 12 } })).toBe('p');
    expect(figmaTextTag({ name: 'Big', style: { fontSize: 32 } })).toBe('h2');
    expect(figmaTextTag({ name: 'Medium', style: { fontSize: 24 } })).toBe('h3');
    expect(figmaTextTag({ name: 'Body', style: { fontSize: 23.5 } })).toBe('p');
    expect(figmaTextTag({ name: 'No style' })).toBe('p');
  });
});

describe('inserting a Figma frame', () => {
  it('places the frame as a section of the page, with Stacks, Rows, headings and paragraphs in Figma’s order', () => {
    const { s, plan, state } = imported();
    expect(home(state).rootIds).toEqual([...home(s).rootIds, plan.rootId]);
    const root = home(state).nodes[plan.rootId] as ElementNode;
    expect(root).toMatchObject({ kind: 'element', tag: 'section', name: 'Hero', styles: { base: { layout: 'stack' } } });
    expect(kids(state, root)).toHaveLength(3);
    const [title, body, cards] = kids(state, root);
    expect(title).toMatchObject({ kind: 'text', tag: 'h2', text: 'Build {faster} <today>' });
    expect(body).toMatchObject({ kind: 'text', tag: 'p', text: 'Line one\nLine two' });
    expect(cards).toMatchObject({ kind: 'element', name: 'Cards', styles: { base: { layout: 'row' } } });
    expect(kids(state, cards)).toHaveLength(2);
    const [one, two] = kids(state, cards);
    expect(one).toMatchObject({ kind: 'text', tag: 'h3', text: 'Card one' });
    expect(two).toMatchObject({ kind: 'element', name: 'Card two', styles: { base: { layout: 'stack' } } });
    expect(kids(state, two).map(textOf)).toEqual(['Second']);
    expect(kids(state, two)[0]).toMatchObject({ tag: 'h2' });
    // Nothing hidden in Figma comes in.
    expect(Object.values(home(state).nodes).some((n) => textOf(n) === 'Never seen')).toBe(false);
    // Valid as it lands: what the design itself is advised about (its contrast, its heading levels) is only advice.
    expect(introducedDiagnostics(validateState(s), validateState(state)).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('sets Auto Layout’s gap and padding, and solid fills as background and text colors', () => {
    const { plan, state } = imported();
    const root = home(state).nodes[plan.rootId] as ElementNode;
    expect(root.styles?.base).toMatchObject({
      gap: '24px',
      paddingBlockStart: '64px',
      paddingInlineEnd: '32px',
      paddingBlockEnd: '48px',
      paddingInlineStart: '40px',
      background: '#ffffff'
    });
    const [title, body, cards] = kids(state, root);
    expect(title.styles?.base).toMatchObject({ color: '#1a334d' });
    // The color's alpha times the paint's opacity, and the line breaks kept.
    expect(body.styles?.base).toMatchObject({ color: 'rgba(0, 0, 0, 0.25)', whiteSpace: 'pre-wrap' });
    // Overlapping layers (negative spacing) get no gap rather than failing the frame.
    expect(cards.styles?.base).toMatchObject({ gap: '0px' });
    // A frame without Auto Layout keeps the Stack's own spacing, and a saved file's image fill holds no picture to show.
    const two = kids(state, cards)[1];
    expect(plan.ops.filter((op) => op.type === 'node.setStyle' && op.nodeId === two.id)).toEqual([]);
    expect(two.styles?.base?.background).toBeUndefined();
  });

  it('names each layer it left out or changed, without failing the frame', () => {
    const { plan } = imported();
    expect(plan.notes.skipped).toEqual([
      { name: 'Logo', why: 'a vector' },
      { name: 'Badge', why: 'positioned freely over the others' },
      { name: 'Dot', why: 'an ellipse' }
    ]);
    expect(plan.notes).toMatchObject({
      stacked: ['Card two'],
      grids: [],
      overlap: ['Cards'],
      fills: [],
      images: [{ name: 'Card two', why: 'file' }],
      mixed: ['Body']
    });
    expect(figmaFeedback(plan)).toBe(
      'Imported “Hero” from Figma. Left out 3 layers Builder can’t edit yet: “Logo” (a vector); “Badge” (positioned freely over the others); “Dot” (an ellipse). ' +
        '“Card two” has no Auto Layout, so its layers are stacked in order. “Cards” overlapped its layers, which now have no gap. ' +
        'Image fills on “Card two” come in only when a frame is imported by its link, so they were left out. Mixed text styling in “Body” was left out.'
    );
  });

  it('stacks a grid frame’s layers in order, saying it is a grid', () => {
    const grid: FigmaNode = {
      type: 'FRAME',
      name: 'Gallery',
      layoutMode: 'GRID',
      children: [
        { type: 'TEXT', name: 'A', characters: 'One' },
        { type: 'TEXT', name: 'B', characters: 'Two' }
      ]
    };
    const { plan, state } = imported(grid);
    expect(home(state).nodes[plan.rootId]).toMatchObject({ styles: { base: { layout: 'stack' } } });
    expect(kids(state, home(state).nodes[plan.rootId]).map(textOf)).toEqual(['One', 'Two']);
    expect(plan.notes).toMatchObject({ grids: ['Gallery'], stacked: [] });
    expect(figmaFeedback(plan)).toBe(
      'Imported “Gallery” from Figma. “Gallery” is a grid without a column count, so its layers are stacked in order.'
    );
  });

  it('turns an explicit grid into a Grid with its tracks and gaps, editable as ordinary styles', () => {
    const grid: FigmaNode = {
      type: 'FRAME',
      name: 'Gallery',
      layoutMode: 'GRID',
      gridColumnCount: 3,
      gridRowCount: 2,
      gridColumnGap: 16,
      gridRowGap: 8,
      gridColumnSizes: [
        { type: 'FIXED', value: 200 },
        { type: 'FLEX', value: 1 },
        { type: 'FLEX', value: 2 }
      ],
      paddingTop: 10,
      children: [
        { type: 'TEXT', name: 'A', characters: 'One' },
        { type: 'TEXT', name: 'B', characters: 'Two' }
      ]
    };
    const { plan, state } = imported(grid);
    const root = home(state).nodes[plan.rootId] as ElementNode;
    expect(root.styles?.base).toMatchObject({
      layout: 'grid',
      gridTemplate: '200px 1fr 2fr',
      columnGap: '16px',
      rowGap: '8px',
      paddingBlockStart: '10px'
    });
    expect(root.styles?.base?.gridTemplateRows).toBeUndefined();
    expect(kids(state, root).map(textOf)).toEqual(['One', 'Two']);
    expect(plan.notes.grids).toEqual([]);
    const equal = imported({ ...grid, gridColumnSizes: undefined, gridRowSizes: [{ type: 'FIXED', value: 50 }, { type: 'HUG' }] });
    expect((home(equal.state).nodes[equal.plan.rootId] as ElementNode).styles?.base).toMatchObject({
      gridTemplate: 'repeat(3, 1fr)',
      gridTemplateRows: 'minmax(50px, auto) auto'
    });
    // The REST API's form: CSS track strings; a tiny flex share never becomes 0fr.
    const rest = imported({ ...grid, gridColumnSizes: undefined, gridColumnsSizing: '200px 1fr 2fr', gridRowsSizing: '50px auto' });
    expect((home(rest.state).nodes[rest.plan.rootId] as ElementNode).styles?.base).toMatchObject({
      gridTemplate: '200px 1fr 2fr',
      gridTemplateRows: 'minmax(50px, auto) auto'
    });
    const tiny = imported({ ...grid, gridColumnSizes: [{ type: 'FLEX', value: 0.001 }, { type: 'FLEX' }, { type: 'HUG' }] });
    expect((home(tiny.state).nodes[tiny.plan.rootId] as ElementNode).styles?.base?.gridTemplate).toBe('0.01fr 1fr auto');
    // Fixed row heights are least heights; a size list of another length than the count is not used.
    const rows = imported({ ...grid, gridRowCount: 2, gridRowsSizing: '40px 40px' });
    expect((home(rows.state).nodes[rows.plan.rootId] as ElementNode).styles?.base?.gridTemplateRows).toBe(
      'minmax(40px, auto) minmax(40px, auto)'
    );
    const mixed = imported({ ...grid, gridRowCount: 2, gridRowsSizing: '50px minmax(20px, auto)' });
    expect((home(mixed.state).nodes[mixed.plan.rootId] as ElementNode).styles?.base?.gridTemplateRows).toBe(
      'minmax(50px, auto) minmax(20px, auto)'
    );
    const long = imported({ ...grid, gridRowCount: 12, gridRowsSizing: Array(12).fill('100.333336px').join(' ') });
    expect((home(long.state).nodes[long.plan.rootId] as ElementNode).styles?.base?.gridTemplateRows).toBe(
      Array(12).fill('100.333336px').join(' ')
    );
    const wrong = imported({ ...grid, gridColumnSizes: undefined, gridColumnsSizing: '1fr 1fr' });
    expect((home(wrong.state).nodes[wrong.plan.rootId] as ElementNode).styles?.base?.gridTemplate).toBe('repeat(3, 1fr)');
    // Layers go in row order, each in its own column (the first column is anchor 0).
    const ordered = imported({
      ...grid,
      children: [
        { type: 'TEXT', name: 'B', characters: 'Two', gridRowAnchorIndex: 0, gridColumnAnchorIndex: 2 },
        { type: 'TEXT', name: 'A', characters: 'One', gridRowAnchorIndex: 0, gridColumnAnchorIndex: 0 }
      ]
    });
    const inOrder = kids(ordered.state, home(ordered.state).nodes[ordered.plan.rootId]);
    expect(inOrder.map(textOf)).toEqual(['One', 'Two']);
    expect((inOrder[0] as ElementNode).styles?.base?.columnStart).toBe('1');
    // A span past the last column is cut to fit.
    const past = imported({
      ...grid,
      children: [{ type: 'TEXT', name: 'A', characters: 'One', gridColumnAnchorIndex: 2, gridColumnSpan: 3 }]
    });
    expect((kids(past.state, home(past.state).nodes[past.plan.rootId])[0] as ElementNode).styles?.base).toMatchObject({ columnStart: '3' });
    // Where a layer sits: its column and spans.
    const placed = imported({
      ...grid,
      children: [{ type: 'TEXT', name: 'A', characters: 'One', gridColumnAnchorIndex: 1, gridColumnSpan: 2, gridRowSpan: 2 }]
    });
    const [only] = kids(placed.state, home(placed.state).nodes[placed.plan.rootId]);
    expect((only as ElementNode).styles?.base).toMatchObject({ columnStart: '2', columnSpan: '2', rowSpan: '2' });
    const tooWide = imported({ ...grid, gridColumnCount: 40 });
    expect(tooWide.plan.notes.grids).toEqual(['Gallery']);
  });

  it('maps uniform and uneven strokes and corner radii to border and radius styles', () => {
    const framed = (extra: FigmaNode): FigmaNode => ({ type: 'FRAME', name: 'Card', layoutMode: 'VERTICAL', ...extra });
    const base = (n: FigmaNode) => {
      const { plan, state } = imported(n);
      return { plan, styles: (home(state).nodes[plan.rootId] as ElementNode).styles?.base ?? {} };
    };
    expect(base(framed({ strokes: [solid(1, 0, 0)], strokeWeight: 2, cornerRadius: 8 })).styles).toMatchObject({
      border: '2px solid #ff0000',
      radius: '8px'
    });
    expect(base(framed({ strokes: [solid(0, 0, 0)], strokeWeight: 1, strokeDashes: [4, 2] })).styles.border).toBe('1px dashed #000000');
    const uneven = base(framed({ strokes: [solid(0, 0, 0)], individualStrokeWeights: { top: 0, right: 0, bottom: 3, left: 0 } })).styles;
    expect(uneven).toMatchObject({ borderBlockEnd: '3px solid #000000' });
    expect(uneven.border).toBeUndefined();
    expect(uneven.borderBlockStart).toBeUndefined();
    const corners = base(framed({ rectangleCornerRadii: [4, 8, 0, 12] })).styles;
    expect(corners).toMatchObject({ radiusStartStart: '4px', radiusStartEnd: '8px', radiusEndStart: '12px' });
    expect(corners.radiusEndEnd).toBeUndefined();
    expect(base(framed({ rectangleCornerRadii: [6, 6, 6, 6] })).styles.radius).toBe('6px');
    const none = base(framed({ strokes: [{ type: 'GRADIENT_LINEAR' }], strokeWeight: 2 }));
    expect(none.styles.border).toBeUndefined();
    expect(none.plan.notes.strokes).toEqual(['Card']);
    expect(figmaFeedback(none.plan)).toContain('Gradient, image and extra strokes on “Card” were left out.');
  });

  it('goes after the selected section, and into a component’s design without a section tag', () => {
    let s = blank();
    for (let i = 0; i < 2; i++)
      s = applyOperations(s, [{ type: 'node.insert', owner: pageOwner(s), parentId: null, componentId: 'layout.section' }]).state;
    const [first, last] = home(s).rootIds;
    const at = insertAt(s, pageOwner(s), 'section', { owner: pageOwner(s), instancePath: [], nodeId: first })!;
    const plan = figmaImportOps(hero(), at);
    if (!plan.ok) throw new Error(plan.message);
    const state = applyOperations(s, plan.ops).state;
    expect(home(state).rootIds).toEqual([first, plan.rootId, last]);
    // Inside an element, or in a component's design, the frame is an element like any other.
    const sectionTag = (o: { ops: Array<{ type: string; field?: string; value?: unknown }> }) =>
      o.ops.some((op) => op.type === 'node.setContent' && op.field === 'tag' && op.value === 'section');
    const inside = figmaImportOps(hero(), { owner: pageOwner(s), parentId: 'n_parent' });
    const design = figmaImportOps(hero(), { owner: { kind: 'component', id: 'proj.card-ab12c' }, parentId: null });
    expect(inside.ok && design.ok).toBe(true);
    expect(inside.ok && sectionTag(inside)).toBe(false);
    expect(design.ok && sectionTag(design)).toBe(false);
    expect(plan.ok && sectionTag(plan)).toBe(true);
  });

  it('refuses a frame nested too deep to edit, and one holding nothing it can edit', () => {
    let deep: FigmaNode = { type: 'FRAME', name: 'Leaf', layoutMode: 'VERTICAL' };
    for (let i = 0; i < MAX_FIGMA_DEPTH + 2; i++) deep = { type: 'FRAME', name: `L${i}`, layoutMode: 'VERTICAL', children: [deep] };
    const s = blank();
    expect(figmaImportOps(deep, sectionPlace(s))).toEqual({
      ok: false,
      message: `That frame nests its layers more than ${MAX_FIGMA_DEPTH} deep. Export a smaller frame.`
    });
    // One short of the depth is still taken.
    let fits: FigmaNode = { type: 'FRAME', name: 'Leaf', layoutMode: 'VERTICAL' };
    for (let i = 1; i < MAX_FIGMA_DEPTH; i++) fits = { type: 'FRAME', name: `L${i}`, layoutMode: 'VERTICAL', children: [fits] };
    expect(figmaImportOps(fits, sectionPlace(s)).ok).toBe(true);
    // An empty frame is still a frame to fill.
    expect(figmaImportOps({ type: 'FRAME', name: 'Empty' }, sectionPlace(s)).ok).toBe(true);
  });

  it('refuses a frame holding more layers than it takes, the ones it leaves out counted too', () => {
    const s = blank();
    const many = (n: number, child: (i: number) => FigmaNode): FigmaNode => ({
      type: 'FRAME',
      name: 'Many',
      layoutMode: 'VERTICAL',
      children: Array.from({ length: n }, (_, i) => child(i))
    });
    const refused = { ok: false, message: `That frame holds more than ${MAX_FIGMA_LAYERS} layers. Export a smaller frame.` };
    const text = (i: number): FigmaNode => ({ type: 'TEXT', name: `T${i}`, characters: `T${i}` });
    expect(figmaImportOps(many(MAX_FIGMA_LAYERS - 1, text), sectionPlace(s)).ok).toBe(true);
    expect(figmaImportOps(many(MAX_FIGMA_LAYERS, text), sectionPlace(s))).toEqual(refused);
    const loose = (i: number): FigmaNode => ({ type: 'FRAME', name: `F${i}`, layoutPositioning: 'ABSOLUTE' });
    expect(figmaImportOps(many(MAX_FIGMA_LAYERS * 2, loose), sectionPlace(s))).toEqual(refused);
  });

  it('keeps every length CSS can read, the topmost visible solid fill, and whole emoji in names', () => {
    const frame: FigmaNode = {
      type: 'FRAME',
      name: `${'a'.repeat(59)}😀 and more`,
      layoutMode: 'VERTICAL',
      itemSpacing: 1e25,
      paddingTop: 1e308,
      paddingBottom: 0.004,
      // Bottom first: the opaque red sits under a see-through green and an invisible blue.
      fills: [solid(1, 0, 0), solid(0, 1, 0, 0.5), solid(0, 0, 1, 0)],
      children: [{ type: 'TEXT', name: 'Clear', characters: 'Clear', fills: [solid(0, 0, 0, 0)] }]
    };
    const { plan, state } = imported(frame);
    const root = home(state).nodes[plan.rootId] as ElementNode;
    expect(root.name).toBe('a'.repeat(59));
    expect(root.styles?.base).toMatchObject({
      gap: '10000px',
      paddingBlockStart: '10000px',
      paddingBlockEnd: '0px',
      background: 'rgba(0, 255, 0, 0.5)'
    });
    // A paint nothing shows of is not a color to set.
    expect(kids(state, root)[0].styles?.base?.color).toBeUndefined();
  });

  it('says when a frame without Auto Layout holds even one layer, since its place may move', () => {
    const { plan } = imported({
      type: 'FRAME',
      name: 'Free',
      children: [{ type: 'TEXT', name: 'Offset', characters: 'Moved' }]
    });
    expect(plan.notes.stacked).toEqual(['Free']);
  });

  it('names every layer left out of a kind, up to twenty, then how many more', () => {
    const vectors = (n: number): FigmaNode => ({
      type: 'FRAME',
      name: 'Icons',
      layoutMode: 'HORIZONTAL',
      children: [
        { type: 'TEXT', name: 'Label', characters: 'Label' },
        ...Array.from({ length: n }, (_, i) => ({ type: 'VECTOR', name: `V${i + 1}` }))
      ]
    });
    const four = imported(vectors(4)).plan;
    expect(figmaFeedback(four)).toBe(
      'Imported “Icons” from Figma. Left out 4 layers Builder can’t edit yet: “V1”, “V2”, “V3” and “V4” (a vector).'
    );
    const many = imported(vectors(22)).plan;
    expect(figmaFeedback(many)).toContain('“V19”, “V20” and 2 more (a vector).');
    expect(figmaFeedback(many)).not.toContain('“V21”');
  });

  it('is one change with one Undo, and its elements edit like any others', async () => {
    const s = blank();
    const dir = mkdtempSync(join(tmpdir(), 'so-figma-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, s);
    const before = structuredClone(home(session.state));
    const plan = figmaImportOps(hero(), sectionPlace(session.state));
    if (!plan.ok) throw new Error(plan.message);
    const entries = session.historyInfo().entries.length;
    const r = await session.apply({ operations: plan.ops }, { label: 'Import Hero from Figma' });
    expect(r.ok).toBe(true);
    expect(session.historyInfo().undoLabel).toBe('Import Hero from Figma');
    expect(session.historyInfo().entries.length).toBe(entries + 1);
    const landed = structuredClone(home(session.state));
    // One Undo takes the whole frame back, and Redo brings the same elements.
    await session.undo();
    expect(home(session.state)).toEqual(before);
    await session.redo();
    expect(home(session.state)).toEqual(landed);
    const root = home(session.state).nodes[plan.rootId] as ElementNode;
    const titleId = root.children[0];
    // Edited after it landed: its words, its padding and its heading level.
    const owner = pageOwner(session.state);
    const edit = await session.apply(
      {
        operations: [
          { type: 'node.setContent', owner, nodeId: titleId, field: 'text', value: 'Build sites faster' },
          { type: 'node.setContent', owner, nodeId: titleId, field: 'tag', value: 'h1' },
          { type: 'node.setStyle', owner, nodeId: plan.rootId, scope: 'base', property: 'paddingBlockStart', value: { token: 'space.xl' } }
        ]
      },
      { label: 'Edit' }
    );
    expect(edit.ok).toBe(true);
    expect(home(session.state).nodes[titleId]).toMatchObject({ text: 'Build sites faster', tag: 'h1' });
    await session.undo();
    await session.undo();
    expect(home(session.state)).toEqual(before);
  });

  it('exports as plain Svelte and CSS, the text escaped and nothing of the editor or Figma in the site', async () => {
    const { plan, state } = imported();
    const files = generateProject(state);
    const html = (await serverHtml(files, 'figma-import-')).replace(/<!--[\s\S]*?-->/g, '');
    expect(html).toMatch(/<section[^>]*>/);
    expect(html).toContain('Build {faster} &lt;today>');
    expect(html).toContain('Line one\nLine two');
    expect(html).toContain('<h3');
    // The stylesheet the exported site ships, as generateProject writes it: the whole site.css, or the shared one
    // beside the routes' own stylesheets while the site splits them (see generateProject).
    const css = [...files]
      .filter(([path]) => path.endsWith('.css'))
      .map(([, source]) => source)
      .join('\n');
    const siteCss = splitsRouteCss(state) ? generateSharedSiteCss(state) : generateSiteCss(state);
    expect(css).toContain(siteCss.trim().slice(0, 200));
    const root = home(state).nodes[plan.rootId];
    expect(css).toMatch(new RegExp(`\\.so-n-${root.id} \\{[^}]*background: #ffffff;`));
    expect(css).toMatch(new RegExp(`\\.so-n-${root.id} \\{[^}]*padding-block-start: 64px;`));
    for (const [path, source] of files) {
      if (!path.startsWith('src/')) continue;
      expect(source, path).not.toMatch(/figma/i);
      expect(source, path).not.toMatch(/data-so-node|siteorigin-builder/);
    }
  });
});

describe('bringing in a frame’s pictures (#5383)', () => {
  const picture = (ref: string, scaleMode = 'FILL', more: Record<string, unknown> = {}) => ({
    type: 'IMAGE',
    imageRef: ref,
    scaleMode,
    ...more
  });
  const box = (width: number, height: number) => ({ absoluteBoundingBox: { x: 0, y: 0, width, height } });
  const record = (id: string) => ({
    id,
    name: id,
    file: `static/assets/${id}-1a2b3c4d.jpg`,
    mime: 'image/jpeg',
    bytes: 10,
    width: 800,
    height: 600,
    hash: id,
    kind: 'image' as const,
    createdAt: 'now'
  });
  const IMAGES = { r_photo: 'a_photo', r_avatar: 'a_avatar', r_banner: 'a_banner' };

  /** A frame placing pictures as Figma does: rectangles and an ellipse filled with them, and frames with a picture fill. */
  function gallery(): FigmaNode {
    return {
      type: 'FRAME',
      name: 'Gallery',
      layoutMode: 'VERTICAL',
      children: [
        {
          type: 'RECTANGLE',
          name: 'Photo',
          // A hidden picture painted over it shows nothing, and is asked for by no one.
          fills: [picture('r_photo'), picture('r_unseen', 'FILL', { visible: false })],
          cornerRadius: 8,
          strokes: [solid(0, 0, 0)],
          strokeWeight: 2,
          ...box(320, 200)
        },
        { type: 'ELLIPSE', name: 'Avatar', fills: [picture('r_avatar', 'FIT', { opacity: 0.5 })], ...box(64, 64) },
        // The same picture again, stretched across the stack.
        { type: 'RECTANGLE', name: 'Wide', fills: [picture('r_photo', 'STRETCH')], layoutSizingHorizontal: 'FILL', ...box(900, 300) },
        // Cropped to its right third (Crop, saved as a stretched fill moved by its imageTransform).
        {
          type: 'RECTANGLE',
          name: 'Crop',
          fills: [
            picture('r_photo', 'STRETCH', {
              imageTransform: [
                [1 / 3, 0, 2 / 3],
                [0, 1, 0]
              ]
            })
          ],
          ...box(200, 200)
        },
        // Tiled: a box repeating the picture at its own size.
        { type: 'RECTANGLE', name: 'Texture', fills: [picture('r_avatar', 'TILE')], cornerRadius: 4, ...box(640, 160) },
        // A scale Figma doesn't have is a fill's; a box past what a length is keeps its proportions.
        { type: 'RECTANGLE', name: 'Odd', fills: [picture('r_avatar', 'constructor')], ...box(20000, 10000) },
        {
          type: 'FRAME',
          name: 'Strip',
          layoutMode: 'HORIZONTAL',
          children: [
            { type: 'TEXT', name: 'Caption', characters: 'Beside it' },
            { type: 'RECTANGLE', name: 'Grow', fills: [picture('r_photo')], layoutSizingHorizontal: 'FILL', ...box(500, 250) },
            // As older files say it: growing along the row.
            { type: 'RECTANGLE', name: 'Older grow', fills: [picture('r_photo')], layoutGrow: 1, ...box(300, 150) }
          ]
        },
        // Under a white color, with a see-through black over it.
        {
          type: 'FRAME',
          name: 'Banner',
          layoutMode: 'VERTICAL',
          fills: [solid(1, 1, 1), picture('r_banner', 'TILE'), solid(0, 0, 0, 0.4)],
          children: [{ type: 'TEXT', name: 'Over', characters: 'Over the picture' }],
          ...box(1200, 400)
        },
        { type: 'FRAME', name: 'Cover', layoutMode: 'VERTICAL', fills: [picture('r_banner', 'FIT')], ...box(1200, 600) },
        // Holding only a layer that doesn't come in, it takes its picture's box, cropped to its lower half.
        {
          type: 'FRAME',
          name: 'Backdrop',
          layoutMode: 'VERTICAL',
          fills: [
            picture('r_banner', 'STRETCH', {
              imageTransform: [
                [1, 0, 0],
                [0, 0.5, 0.5]
              ]
            })
          ],
          children: [{ type: 'TEXT', name: 'Floating', characters: 'Free', layoutPositioning: 'ABSOLUTE' }],
          ...box(800, 400)
        },
        { type: 'RECTANGLE', name: 'Hidden photo', visible: false, fills: [picture('r_hidden')] },
        { type: 'RECTANGLE', name: 'Loose photo', layoutPositioning: 'ABSOLUTE', fills: [picture('r_loose')] }
      ]
    };
  }

  function placed(json: unknown, images: Record<string, string> = IMAGES, from: 'file' | 'link' = 'link') {
    const s = applyOperations(
      blank(),
      Object.values(IMAGES).map((id) => ({ type: 'asset.add' as const, asset: record(id) }))
    ).state;
    const plan = figmaImportOps(json, sectionPlace(s), from, images);
    if (!plan.ok) throw new Error(plan.message);
    const r = applyOperations(s, plan.ops);
    return { plan, state: r.state, root: home(r.state).nodes[plan.rootId] as ElementNode };
  }

  it('makes image-filled rectangles and ellipses Images, and a frame’s image fill its background picture', () => {
    const { plan, state, root } = placed(gallery());
    expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
    const [photo, avatar, wide, crop, texture, odd, strip, banner, cover, backdrop] = kids(state, root);
    expect(photo).toMatchObject({ kind: 'image', name: 'Photo', image: { assetId: 'a_photo' } });
    expect(photo.styles?.base).toMatchObject({
      aspectRatio: '320/200',
      width: '320px',
      maxWidth: '100%',
      objectFit: 'cover',
      radius: '8px',
      border: '2px solid #000000'
    });
    expect(avatar).toMatchObject({ kind: 'image', image: { assetId: 'a_avatar' } });
    expect(avatar.styles?.base).toMatchObject({ aspectRatio: '64/64', objectFit: 'contain', radius: '50%', opacity: '0.5' });
    // One picture shown twice is one Asset; filling the stack's width, it takes all of it.
    expect(wide).toMatchObject({ kind: 'image', image: { assetId: 'a_photo' } });
    expect(wide.styles?.base).toMatchObject({ objectFit: 'fill', width: '100%' });
    expect(wide.styles?.base?.maxWidth).toBeUndefined();
    // A crop covers its box, kept on the part it shows.
    expect(crop.styles?.base).toMatchObject({ objectFit: 'cover', objectPosition: '100% 50%' });
    expect(texture).toMatchObject({ kind: 'element', name: 'Texture', children: [] });
    expect(texture.styles?.base?.objectFit).toBeUndefined();
    expect(texture.styles?.base).toMatchObject({
      backgroundImage: { layers: [{ type: 'image', assetId: 'a_avatar', size: 'tile' }] },
      aspectRatio: '640/160',
      width: '640px',
      radius: '4px'
    });
    expect(odd.styles?.base).toMatchObject({ objectFit: 'cover', aspectRatio: '10000/5000' });
    // Filling its row, it grows from its own width into what the row has left.
    const [, grow, older] = kids(state, strip);
    expect(grow.styles?.base).toMatchObject({ width: '500px', maxWidth: '100%', flexGrow: '1' });
    expect(older.styles?.base).toMatchObject({ width: '300px', flexGrow: '1' });
    expect(banner.styles?.base).toMatchObject({
      background: '#ffffff',
      backgroundImage: {
        layers: [
          { type: 'color', color: 'rgba(0, 0, 0, 0.4)' },
          { type: 'image', assetId: 'a_banner', size: 'tile' }
        ]
      }
    });
    // A frame holding layers is as tall as they are; one holding nothing takes its picture's box.
    expect(banner.styles?.base?.aspectRatio).toBeUndefined();
    expect(cover.styles?.base).toMatchObject({
      backgroundImage: { layers: [{ type: 'image', assetId: 'a_banner', size: 'contain' }] },
      aspectRatio: '1200/600'
    });
    expect(backdrop.styles?.base).toMatchObject({
      backgroundImage: { layers: [{ type: 'image', assetId: 'a_banner', position: '50% 100%' }] },
      aspectRatio: '800/400'
    });
    expect(kids(state, root)).toHaveLength(10);
    expect(plan.notes).toMatchObject({
      fills: [],
      images: [],
      skipped: [
        { name: 'Floating', why: 'positioned freely over the others' },
        { name: 'Loose photo', why: 'positioned freely over the others' }
      ]
    });
    expect(figmaFeedback(plan)).not.toMatch(/fill/i);
    // The pictures the walk shows, each once: none hidden or left out.
    expect(plan.imageRefs).toEqual([
      { ref: 'r_photo', name: 'Photo' },
      { ref: 'r_avatar', name: 'Avatar' },
      { ref: 'r_banner', name: 'Banner' }
    ]);
    expect(figmaImageRefs(gallery())).toEqual(plan.imageRefs);
  });

  /** A frame's first layer, with fills it can show. */
  const headlineOf = (frame: FigmaNode): FigmaNode => ({ ...(frame.children as FigmaNode[])[0], fills: [] });

  it('says which pictures didn’t come in, and each kind of fill it can’t show, by layer', () => {
    const frame: FigmaNode = {
      type: 'FRAME',
      name: 'Mixed',
      layoutMode: 'VERTICAL',
      children: [
        { type: 'TEXT', name: 'Headline', characters: 'Filled with a photo', fills: [picture('r_text')] },
        // Its picture under its color doesn't show.
        { type: 'TEXT', name: 'Byline', characters: 'Under a color', fills: [picture('r_byline'), solid(0, 0, 0)] },
        {
          type: 'FRAME',
          name: 'Promo',
          layoutMode: 'VERTICAL',
          fills: [picture('r_missing'), { type: 'GRADIENT_LINEAR', gradientStops: [] }]
        },
        { type: 'FRAME', name: 'Wave', layoutMode: 'VERTICAL', fills: [{ type: 'EMOJI' }] },
        { type: 'FRAME', name: 'Teaser', layoutMode: 'VERTICAL', fills: [{ type: 'VIDEO', videoRef: 'v' }] },
        { type: 'FRAME', name: 'Tiles', layoutMode: 'VERTICAL', fills: [{ type: 'PATTERN' }] },
        { type: 'FRAME', name: 'Faded', layoutMode: 'VERTICAL', fills: [picture('r_faded', 'FILL', { opacity: 0.5 })] },
        // A see-through picture over another: the one under it shows.
        {
          type: 'FRAME',
          name: 'Layered',
          layoutMode: 'VERTICAL',
          fills: [picture('r_banner'), picture('r_grain', 'FILL', { opacity: 0.5 })]
        },
        // Painted over by an opaque color, the picture doesn't show in Figma either, and isn't missed.
        { type: 'FRAME', name: 'Covered', layoutMode: 'VERTICAL', fills: [picture('r_covered'), solid(0.2, 0.2, 0.2)] },
        { type: 'RECTANGLE', name: 'Lost photo', fills: [{ type: 'GRADIENT_RADIAL', gradientStops: [] }, picture('r_lost')] }
      ]
    };
    const { plan, state, root } = placed(frame);
    // Only the pictures that would show are asked for; the text's and the see-through one's never are.
    expect(plan.imageRefs.map((r) => r.ref)).toEqual(['r_missing', 'r_banner', 'r_lost']);
    expect(figmaImageRefs(frame)).toEqual(plan.imageRefs);
    // A picture Figma didn't send leaves its frame in place without it, and its rectangle out.
    const [headline, byline, promo, , , , , layered, covered] = kids(state, root);
    expect(kids(state, root)).toHaveLength(9);
    expect(byline.styles?.base).toMatchObject({ color: '#000000' });
    expect(headline.styles?.base?.color).toBeUndefined();
    expect(promo.styles?.base?.backgroundImage).toBeUndefined();
    expect(layered.styles?.base?.backgroundImage).toEqual({ layers: [{ type: 'image', assetId: 'a_banner' }] });
    expect(covered.styles?.base).toMatchObject({ background: '#333333' });
    expect(covered.styles?.base?.backgroundImage).toBeUndefined();
    expect(plan.notes.images).toEqual([
      { name: 'Promo', why: 'missing' },
      { name: 'Lost photo', why: 'missing' }
    ]);
    expect(plan.notes.skipped).toEqual([]);
    expect(figmaFeedback(plan)).toBe(
      'Imported “Mixed” from Figma. The images on “Promo” and “Lost photo” couldn’t be brought in from Figma, so they were left out. ' +
        'Gradient fills on “Promo” and “Lost photo”, video fills on “Teaser”, emoji fills on “Wave”, pattern fills on “Tiles”, ' +
        'see-through image fills on “Faded” and “Layered” and image fills on the text “Headline” were left out.'
    );
    // One picture missing is said as one.
    const solo = placed({
      type: 'FRAME',
      name: 'Solo',
      layoutMode: 'VERTICAL',
      children: [{ type: 'RECTANGLE', name: 'Lone', fills: [picture('r_lone')] }, headlineOf(frame)]
    });
    expect(figmaFeedback(solo.plan)).toBe(
      'Imported “Solo” from Figma. The image on “Lone” couldn’t be brought in from Figma, so it was left out.'
    );
  });

  it('says a saved file’s pictures come in only by the frame’s link, and asks for none', () => {
    // Even given Assets for them: a file has no addresses its pictures could have been downloaded from.
    const { plan, state, root } = placed(gallery(), IMAGES, 'file');
    expect(kids(state, root).map((n) => n.name)).toEqual(['Strip', 'Banner', 'Cover', 'Backdrop']);
    expect(JSON.stringify(home(state).nodes)).not.toMatch(/a_photo|a_banner|a_avatar/);
    expect(new Set(plan.notes.images.map((i) => i.why))).toEqual(new Set(['file']));
    expect(figmaFeedback(plan)).toContain(
      'Image fills on “Photo”, “Avatar”, “Wide”, “Crop”, “Texture”, “Odd”, “Grow”, “Older grow”, “Banner”, “Cover” and “Backdrop” come in only when a frame is imported by its link, so they were left out.'
    );
  });

  it('brings in the first pictures up to the most a frame takes, each once, and names the layers past it', () => {
    const rects = Array.from({ length: MAX_FIGMA_IMAGES + 2 }, (_, i) => ({
      type: 'RECTANGLE',
      name: `Shot ${i + 1}`,
      fills: [picture(`r${i}`)],
      ...box(100, 100)
    }));
    // The first picture again, past the limit: it is one of those already brought in.
    const frame = { type: 'FRAME', name: 'Wall', layoutMode: 'VERTICAL', children: [...rects, { ...rects[0], name: 'Shot again' }] };
    expect(MAX_FIGMA_IMAGES).toBe(20);
    const refs = figmaImageRefs(frame).map((r) => r.ref);
    expect(refs).toEqual(Array.from({ length: MAX_FIGMA_IMAGES }, (_, i) => `r${i}`));
    // Given an Asset for every picture, those past the limit still aren't placed.
    const all = rects.map((_, i) => `r${i}`);
    const s = applyOperations(
      blank(),
      all.map((r) => ({ type: 'asset.add' as const, asset: record(`a_${r}`) }))
    ).state;
    const plan = figmaImportOps(frame, sectionPlace(s), 'link', Object.fromEntries(all.map((r) => [r, `a_${r}`])));
    if (!plan.ok) throw new Error(plan.message);
    const state = applyOperations(s, plan.ops).state;
    const shots = kids(state, home(state).nodes[plan.rootId]);
    expect(shots).toHaveLength(MAX_FIGMA_IMAGES + 1);
    expect(shots.at(-1)).toMatchObject({ name: 'Shot again', image: { assetId: 'a_r0' } });
    expect(plan.notes.images).toEqual([
      { name: `Shot ${MAX_FIGMA_IMAGES + 1}`, why: 'limit' },
      { name: `Shot ${MAX_FIGMA_IMAGES + 2}`, why: 'limit' }
    ]);
    expect(figmaFeedback(plan)).toContain(
      `Only the first ${MAX_FIGMA_IMAGES} different images in a frame come in, so the images on “Shot ${MAX_FIGMA_IMAGES + 1}” and “Shot ${MAX_FIGMA_IMAGES + 2}” were left out.`
    );
  });

  it('asks for no picture of a frame it would refuse', () => {
    let deep: FigmaNode = { type: 'RECTANGLE', name: 'Deep photo', fills: [picture('r_deep')] };
    for (let i = 0; i < MAX_FIGMA_DEPTH; i++) deep = { type: 'FRAME', name: `L${i}`, children: [deep] };
    // Its own picture, found before the walk is refused, isn't asked for either.
    deep = { ...deep, fills: [picture('r_root')] };
    expect(figmaImageRefs(deep)).toEqual([]);
    expect(figmaImageRefs({ type: 'RECTANGLE', name: 'Alone', fills: [picture('r')] })).toEqual([]);
  });
});
