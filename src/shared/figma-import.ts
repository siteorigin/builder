/**
 * A Figma frame as editable elements (#5377): the JSON Figma saves for a node (one frame of the REST API's nodes
 * response, a whole file holding one frame, or the bare node) read into one batch of operations that inserts it where
 * Insert puts a section, so the import is one change and one Undo.
 *
 * Auto Layout frames become Stacks (vertical) and Rows (horizontal) with their gap, padding and solid fill; text layers
 * become headings and paragraphs. What Builder can't edit yet (vectors and shapes, freely positioned layers) is left out
 * and named in what the import says, never failing the frame around it. Reading the envelope is apart from the walk, so a
 * frame fetched from Figma's API takes the same path.
 */
import type { EditOperation } from '@shared/ops';
import type { OwnerRef } from '@shared/types';
import { newId } from '@shared/ids';

/** Where the frame goes: a page's top level (parentId null), or inside an element or one of a placement's slots. */
export type FigmaPlace = { owner: OwnerRef; parentId: string | null; slot?: string; index?: number };

/** The most a saved export may weigh, read before it is parsed. */
export const MAX_FIGMA_FILE_BYTES = 5 * 1024 * 1024;
/** How deep a frame's layers may nest, and how many it may hold, before the import is refused as too large to edit. */
export const MAX_FIGMA_DEPTH = 40;
export const MAX_FIGMA_LAYERS = 1500;

type Rgba = { r?: unknown; g?: unknown; b?: unknown; a?: unknown };
type Paint = { type?: unknown; visible?: unknown; opacity?: unknown; color?: Rgba };

/** The parts of a Figma node this import reads (Figma's REST API node shape). */
export type FigmaNode = {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  visible?: unknown;
  children?: unknown;
  layoutMode?: unknown;
  layoutPositioning?: unknown;
  itemSpacing?: unknown;
  paddingTop?: unknown;
  paddingRight?: unknown;
  paddingBottom?: unknown;
  paddingLeft?: unknown;
  fills?: unknown;
  characters?: unknown;
  style?: { fontSize?: unknown } | null;
  characterStyleOverrides?: unknown;
};

/** Node types that hold other layers and become a Stack or a Row. */
const CONTAINERS = new Set(['FRAME', 'GROUP', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION']);

/** What each layer Builder can't edit yet is, in words. */
const KIND_WORDS: Record<string, string> = {
  VECTOR: 'a vector',
  BOOLEAN_OPERATION: 'a combined shape',
  STAR: 'a star',
  LINE: 'a line',
  ELLIPSE: 'an ellipse',
  REGULAR_POLYGON: 'a polygon',
  POLYGON: 'a polygon',
  RECTANGLE: 'a rectangle',
  SLICE: 'a slice',
  STICKY: 'a sticky note',
  CONNECTOR: 'a connector',
  SHAPE_WITH_TEXT: 'a shape',
  WIDGET: 'a widget',
  EMBED: 'an embed',
  LINK_UNFURL: 'a link preview',
  TABLE: 'a table',
  TABLE_CELL: 'a table cell',
  WASHI_TAPE: 'washi tape',
  CANVAS: 'a page'
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const shown = (n: FigmaNode) => n.visible !== false;
const childrenOf = (n: FigmaNode): FigmaNode[] => (Array.isArray(n.children) ? n.children.filter(isObject) : []);
const nameOf = (n: FigmaNode): string => (typeof n.name === 'string' ? n.name.replace(/\s+/g, ' ').trim() : '');
const kindWords = (type: unknown): string =>
  typeof type === 'string' && type ? (KIND_WORDS[type] ?? `a ${type.toLowerCase().replace(/_/g, ' ')} layer`) : 'an unknown layer';

/**
 * The frame a saved export holds: the one node of a `GET /v1/files/:key/nodes` response, the one visible top-level
 * frame of a whole file (`GET /v1/files/:key`), or a bare node. Anything else, or more than one frame, says what to
 * export instead.
 */
export function figmaFrameOf(json: unknown): { ok: true; node: FigmaNode } | { ok: false; message: string } {
  const notFigma = { ok: false as const, message: 'That file isn’t a Figma node export. Save the JSON of one frame and choose it.' };
  if (!isObject(json)) return notFigma;
  if (isObject(json.nodes)) {
    const docs = Object.values(json.nodes)
      .map((v) => (isObject(v) && isObject(v.document) ? (v.document as FigmaNode) : null))
      .filter((v): v is FigmaNode => v !== null);
    if (docs.length === 1) return frameOrRefusal(docs[0]);
    return docs.length
      ? { ok: false, message: `That export holds ${docs.length} frames. Export one frame at a time.` }
      : { ok: false, message: 'That export holds no frame. Export the frame to import.' };
  }
  if (isObject(json.document) && json.document.type === 'DOCUMENT') {
    const frames = childrenOf(json.document as FigmaNode)
      .filter((c) => c.type === 'CANVAS' && shown(c))
      .flatMap((c) => childrenOf(c).filter((f) => shown(f) && typeof f.type === 'string' && CONTAINERS.has(f.type)));
    if (frames.length === 1) return frameOrRefusal(frames[0]);
    return frames.length
      ? { ok: false, message: `That file holds ${frames.length} frames. Export the one frame to import.` }
      : { ok: false, message: 'That file holds no frame. Export the frame to import.' };
  }
  if (typeof json.type === 'string') return frameOrRefusal(json as FigmaNode);
  return notFigma;
}

function frameOrRefusal(node: FigmaNode): { ok: true; node: FigmaNode } | { ok: false; message: string } {
  if (typeof node.type === 'string' && CONTAINERS.has(node.type)) return { ok: true, node };
  const name = nameOf(node);
  return { ok: false, message: `${name ? `“${name}”` : 'That layer'} is ${kindWords(node.type)}, not a frame. Export a frame to import.` };
}

/** What the import left out or changed, by layer name, for the author to read. */
export type FigmaNotes = {
  /** Layers left out: shapes and vectors, and freely positioned layers inside an Auto Layout frame. */
  skipped: Array<{ name: string; why: string }>;
  /** Frames without Auto Layout, whose layers are stacked in their order instead. */
  stacked: string[];
  /** Grid Auto Layout frames, whose layers are stacked in their order until grids are mapped. */
  grids: string[];
  /** Frames whose negative spacing (overlapping layers) became no gap. */
  overlap: string[];
  /** Layers whose fill Builder doesn't take yet (an image or a gradient), or whose fills beyond the first were left. */
  fills: string[];
  /** Text layers whose mixed styling was left for their own style. */
  mixed: string[];
};

export type FigmaImport =
  { ok: true; ops: EditOperation[]; rootId: string; name: string; notes: FigmaNotes } | { ok: false; message: string };

/** A CSS length in pixels, never negative: Builder takes no negative gap or padding. */
const px = (n: number) => `${Math.round(Math.max(0, n) * 100) / 100}px`;
const channel = (v: unknown) => Math.round(Math.min(1, Math.max(0, num(v) ?? 0)) * 255);

/** The first visible solid paint as a CSS color, with the paint's opacity and the color's own alpha, and whether any other paint was left. */
function solidFill(fills: unknown): { color?: string; left: boolean } {
  const paints = (Array.isArray(fills) ? fills.filter(isObject) : []) as Paint[];
  const visible = paints.filter((p) => p.visible !== false && (num(p.opacity) ?? 1) > 0);
  const solid = visible.find((p) => p.type === 'SOLID' && isObject(p.color));
  if (!solid) return { left: visible.length > 0 };
  const c = solid.color!;
  const [r, g, b] = [channel(c.r), channel(c.g), channel(c.b)];
  const alpha = Math.round(Math.min(1, Math.max(0, (num(c.a) ?? 1) * (num(solid.opacity) ?? 1))) * 1000) / 1000;
  const hex = (v: number) => v.toString(16).padStart(2, '0');
  return {
    color: alpha >= 1 ? `#${hex(r)}${hex(g)}${hex(b)}` : `rgba(${r}, ${g}, ${b}, ${alpha})`,
    left: visible.length > 1
  };
}

/**
 * How a text layer is read: `H1` to `H6` at the start of its layer name names that heading; a name starting with
 * "Heading" or "Title" is a second-level heading; otherwise text of 32px and over is a second-level heading, 24px to
 * under 32px a third-level one, and anything smaller a paragraph.
 */
export function figmaTextTag(node: FigmaNode): 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'p' {
  const name = nameOf(node);
  const level = /^h([1-6])\b/i.exec(name);
  if (level) return `h${level[1]}` as 'h1';
  if (/^(heading|title)\b/i.test(name)) return 'h2';
  const size = num(node.style?.fontSize) ?? 0;
  return size >= 32 ? 'h2' : size >= 24 ? 'h3' : 'p';
}

/**
 * The operations that insert `json`'s frame at `at`, parent first, each node named here so one batch can fill it,
 * with what was left out. A frame at a page's top level is a section element of its own, its fill and padding on the
 * section itself. Refused (inserting nothing) when the file holds no single frame, or one too deep or too large to edit.
 */
export function figmaImportOps(json: unknown, at: FigmaPlace): FigmaImport {
  const frame = figmaFrameOf(json);
  if (!frame.ok) return frame;
  const notes: FigmaNotes = { skipped: [], stacked: [], grids: [], overlap: [], fills: [], mixed: [] };
  const ops: EditOperation[] = [];
  const { owner } = at;
  let layers = 0;
  let refusal: string | null = null;
  const style = (nodeId: string, property: string, value: string) =>
    ops.push({ type: 'node.setStyle', owner, nodeId, scope: 'base', property, value });

  const walk = (node: FigmaNode, parent: FigmaPlace, depth: number): string | null => {
    if (refusal) return null;
    if (depth > MAX_FIGMA_DEPTH) {
      refusal = `That frame nests its layers more than ${MAX_FIGMA_DEPTH} deep. Export a smaller frame.`;
      return null;
    }
    if (++layers > MAX_FIGMA_LAYERS) {
      refusal = `That frame holds more than ${MAX_FIGMA_LAYERS} layers. Export a smaller frame.`;
      return null;
    }
    const name = nameOf(node);
    const where = { owner, parentId: parent.parentId, slot: parent.slot, index: parent.index };
    const id = newId('n');
    if (node.type === 'TEXT') {
      const text = typeof node.characters === 'string' ? node.characters.replace(/\r\n?/g, '\n') : '';
      if (!text.trim()) return null;
      const tag = figmaTextTag(node);
      ops.push({ type: 'node.insert', newNodeId: id, ...where, primitive: tag === 'p' ? 'paragraph' : 'heading', text });
      // A heading starts as the theme's second level; a paragraph is a paragraph.
      if (tag !== 'p' && tag !== 'h2') ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'tag', value: tag });
      const fill = solidFill(node.fills);
      if (fill.color) style(id, 'color', fill.color);
      if (fill.left) notes.fills.push(name || text.slice(0, 40));
      if (text.includes('\n')) style(id, 'whiteSpace', 'pre-line');
      if (Array.isArray(node.characterStyleOverrides) && node.characterStyleOverrides.some((s) => s !== 0))
        notes.mixed.push(name || text.slice(0, 40));
      return id;
    }
    if (typeof node.type !== 'string' || !CONTAINERS.has(node.type)) {
      notes.skipped.push({ name: name || 'Unnamed layer', why: kindWords(node.type) });
      return null;
    }
    const mode = node.layoutMode;
    const auto = mode === 'VERTICAL' || mode === 'HORIZONTAL';
    ops.push({ type: 'node.insert', newNodeId: id, ...where, primitive: mode === 'HORIZONTAL' ? 'row' : 'stack' });
    if (name) ops.push({ type: 'node.rename', owner, nodeId: id, name: name.slice(0, 60) });
    if (parent === at && at.parentId === null && (owner.kind === 'page' || owner.kind === 'template' || owner.kind === 'archive'))
      ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'tag', value: 'section' });
    const kids = childrenOf(node).filter(shown);
    if (auto) {
      const gap = num(node.itemSpacing) ?? 0;
      if (gap < 0) notes.overlap.push(name || 'Unnamed frame');
      style(id, 'gap', px(gap));
      const sides = [
        ['paddingBlockStart', node.paddingTop],
        ['paddingInlineEnd', node.paddingRight],
        ['paddingBlockEnd', node.paddingBottom],
        ['paddingInlineStart', node.paddingLeft]
      ] as const;
      for (const [property, v] of sides) {
        const n = num(v);
        if (n !== undefined) style(id, property, px(n));
      }
    } else if (kids.length > 1) (mode === 'GRID' ? notes.grids : notes.stacked).push(name || 'Unnamed frame');
    const fill = solidFill(node.fills);
    if (fill.color) style(id, 'background', fill.color);
    if (fill.left) notes.fills.push(name || 'Unnamed frame');
    for (const child of kids) {
      // A freely positioned layer in an Auto Layout frame sits over the others, which no Stack or Row lays out.
      if (auto && child.layoutPositioning === 'ABSOLUTE') {
        notes.skipped.push({ name: nameOf(child) || 'Unnamed layer', why: 'positioned freely over the others' });
        continue;
      }
      walk(child, { owner, parentId: id }, depth + 1);
    }
    return id;
  };

  const rootId = walk(frame.node, at, 1);
  if (refusal) return { ok: false, message: refusal };
  if (!rootId) return { ok: false, message: 'That frame holds nothing Builder can edit yet.' };
  return { ok: true, ops, rootId, name: nameOf(frame.node) || 'Figma frame', notes };
}

/** A list of names said in words, the first few of them and how many more. */
function namesIn(names: string[], most = 3): string {
  const quoted = names.slice(0, most).map((n) => `“${n}”`);
  const more = names.length - quoted.length;
  if (more > 0) return `${quoted.join(', ')} and ${more} more`;
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : (quoted[0] ?? '');
}

/** What an import says once it has landed: what came in, then each kind of thing left out or changed, by layer name. */
export function figmaFeedback(imp: Extract<FigmaImport, { ok: true }>): string {
  const { notes } = imp;
  const lines = [`Imported “${imp.name}” from Figma.`];
  if (notes.skipped.length) {
    const byWhy = new Map<string, string[]>();
    for (const s of notes.skipped) byWhy.set(s.why, [...(byWhy.get(s.why) ?? []), s.name]);
    const parts = [...byWhy].map(([why, names]) => `${namesIn(names)} (${why})`);
    lines.push(
      `Left out ${notes.skipped.length === 1 ? 'a layer' : `${notes.skipped.length} layers`} Builder can’t edit yet: ${parts.join('; ')}.`
    );
  }
  if (notes.stacked.length)
    lines.push(
      `${namesIn(notes.stacked)} ${notes.stacked.length === 1 ? 'has' : 'have'} no Auto Layout, so ${notes.stacked.length === 1 ? 'its' : 'their'} layers are stacked in order.`
    );
  if (notes.grids.length)
    lines.push(
      `${namesIn(notes.grids)} ${notes.grids.length === 1 ? 'is a grid' : 'are grids'}, so ${notes.grids.length === 1 ? 'its' : 'their'} layers are stacked in order.`
    );
  if (notes.overlap.length)
    lines.push(`${namesIn(notes.overlap)} overlapped ${notes.overlap.length === 1 ? 'its' : 'their'} layers, which now have no gap.`);
  if (notes.fills.length) lines.push(`Image, gradient and extra fills on ${namesIn(notes.fills)} were left out.`);
  if (notes.mixed.length) lines.push(`Mixed text styling in ${namesIn(notes.mixed)} was left out.`);
  return lines.join(' ');
}
