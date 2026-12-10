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
  figmaImportOps,
  figmaTextTag,
  MAX_FIGMA_DEPTH,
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
    // A frame without Auto Layout keeps the Stack's own spacing, and an image fill is left for later.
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
    expect(plan.notes).toMatchObject({ stacked: ['Card two'], grids: [], overlap: ['Cards'], fills: ['Card two'], mixed: ['Body'] });
    expect(figmaFeedback(plan)).toBe(
      'Imported “Hero” from Figma. Left out 3 layers Builder can’t edit yet: “Logo” (a vector); “Badge” (positioned freely over the others); “Dot” (an ellipse). ' +
        '“Card two” has no Auto Layout, so its layers are stacked in order. “Cards” overlapped its layers, which now have no gap. ' +
        'Image, gradient and extra fills on “Card two” were left out. Mixed text styling in “Body” was left out.'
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
