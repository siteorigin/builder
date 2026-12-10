/**
 * A Figma frame as editable elements (#5377): the JSON Figma saves for a node (one frame of the REST API's nodes
 * response, a whole file holding one frame, or the bare node) read into one batch of operations that inserts it where
 * Insert puts a section, so the import is one change and one Undo.
 *
 * Auto Layout frames become Stacks (vertical) and Rows (horizontal) with their gap, padding and solid fill, and explicit
 * grid frames (a column count) become Grids with their column and row sizes and gaps (#5381); strokes become borders and
 * corner radii become radii; text layers become headings and paragraphs. A frame fetched by its link brings its
 * pictures (#5383): a rectangle or ellipse filled with an image becomes an Image, and a frame's image fill its
 * background picture, each showing the library Asset the picture was downloaded into (figmaImageRefs says which). What
 * Builder can't edit yet (vectors and other shapes, freely positioned layers, gradient and video fills) is left out and
 * named in what the import says, never failing the frame around it. Reading the envelope is apart from the walk, so a
 * frame fetched from Figma's API takes the same path.
 */
import type { EditOperation } from '@shared/ops';
import type { OwnerRef } from '@shared/types';
import { newId } from '@shared/ids';
import { MAX_GRID_TRACKS, MAX_ROW_SPAN, parseGridTemplate } from '@shared/styles';

/** Where the frame goes: a page's top level (parentId null), or inside an element or one of a placement's slots. */
export type FigmaPlace = { owner: OwnerRef; parentId: string | null; slot?: string; index?: number };

/** Where the frame came from: a saved export the author chose, or Figma's API by a link to it (#5378). */
export type FigmaSource = 'file' | 'link';

/** What a refusal tells the author to do instead, by where the frame came from. */
const ADVICE: Record<FigmaSource, { frame: string; smaller: string }> = {
  file: { frame: 'Export a frame to import.', smaller: 'Export a smaller frame.' },
  link: { frame: 'Copy the link to a frame instead.', smaller: 'Copy the link to a smaller frame.' }
};

/** The most a saved export may weigh, read before it is parsed. */
export const MAX_FIGMA_FILE_BYTES = 5 * 1024 * 1024;
/** How deep a frame's layers may nest, and how many it may hold, before the import is refused as too large to edit. */
export const MAX_FIGMA_DEPTH = 40;
export const MAX_FIGMA_LAYERS = 1500;

/** The most pictures one frame brings in (#5383): the first this many in the frame's order, each once however often it is used. */
export const MAX_FIGMA_IMAGES = 20;

/** The pictures of a frame fetched by its link (#5383): the library Asset each image fill's picture is now, by its imageRef. */
export type FigmaImages = Readonly<Record<string, string>>;

type Rgba = { r?: unknown; g?: unknown; b?: unknown; a?: unknown };
type Paint = {
  type?: unknown;
  visible?: unknown;
  opacity?: unknown;
  color?: Rgba;
  imageRef?: unknown;
  scaleMode?: unknown;
  imageTransform?: unknown;
};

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
  gridColumnCount?: unknown;
  gridRowCount?: unknown;
  gridColumnGap?: unknown;
  gridRowGap?: unknown;
  gridColumnSizes?: unknown;
  gridRowSizes?: unknown;
  gridColumnsSizing?: unknown;
  gridRowsSizing?: unknown;
  gridColumnSpan?: unknown;
  gridRowSpan?: unknown;
  gridColumnAnchorIndex?: unknown;
  gridRowAnchorIndex?: unknown;
  strokes?: unknown;
  strokeWeight?: unknown;
  individualStrokeWeights?: unknown;
  strokeDashes?: unknown;
  cornerRadius?: unknown;
  rectangleCornerRadii?: unknown;
  paddingTop?: unknown;
  paddingRight?: unknown;
  paddingBottom?: unknown;
  paddingLeft?: unknown;
  fills?: unknown;
  absoluteBoundingBox?: { width?: unknown; height?: unknown } | null;
  layoutSizingHorizontal?: unknown;
  layoutAlign?: unknown;
  layoutGrow?: unknown;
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
export function figmaFrameOf(json: unknown, from: FigmaSource = 'file'): { ok: true; node: FigmaNode } | { ok: false; message: string } {
  const notFigma = {
    ok: false as const,
    message:
      from === 'link'
        ? 'Figma sent a layer that couldn’t be read as a frame. Copy the link to a frame instead.'
        : 'That file isn’t a Figma node export. Save the JSON of one frame and choose it.'
  };
  if (!isObject(json)) return notFigma;
  if (isObject(json.nodes)) {
    const docs = Object.values(json.nodes)
      .map((v) => (isObject(v) && isObject(v.document) ? (v.document as FigmaNode) : null))
      .filter((v): v is FigmaNode => v !== null);
    if (docs.length === 1) return frameOrRefusal(docs[0], from);
    return docs.length
      ? { ok: false, message: `That export holds ${docs.length} frames. Export one frame at a time.` }
      : { ok: false, message: 'That export holds no frame. Export the frame to import.' };
  }
  if (isObject(json.document) && json.document.type === 'DOCUMENT') {
    const frames = childrenOf(json.document as FigmaNode)
      .filter((c) => c.type === 'CANVAS' && shown(c))
      .flatMap((c) => childrenOf(c).filter((f) => shown(f) && typeof f.type === 'string' && CONTAINERS.has(f.type)));
    if (frames.length === 1) return frameOrRefusal(frames[0], from);
    return frames.length
      ? { ok: false, message: `That file holds ${frames.length} frames. Export the one frame to import.` }
      : { ok: false, message: 'That file holds no frame. Export the frame to import.' };
  }
  if (typeof json.type === 'string') return frameOrRefusal(json as FigmaNode, from);
  return notFigma;
}

function frameOrRefusal(node: FigmaNode, from: FigmaSource): { ok: true; node: FigmaNode } | { ok: false; message: string } {
  if (typeof node.type === 'string' && CONTAINERS.has(node.type)) return { ok: true, node };
  const name = nameOf(node);
  return { ok: false, message: `${name ? `“${name}”` : 'That layer'} is ${kindWords(node.type)}, not a frame. ${ADVICE[from].frame}` };
}

/** What the import left out or changed, by layer name, for the author to read. */
export type FigmaNotes = {
  /** Layers left out: shapes and vectors, and freely positioned layers inside an Auto Layout frame. */
  skipped: Array<{ name: string; why: string }>;
  /** Frames without Auto Layout, whose layers are stacked in their order instead. */
  stacked: string[];
  /** Grid frames without an explicit column count, whose layers are stacked in their order. */
  grids: string[];
  /** Frames whose negative spacing (overlapping layers) became no gap. */
  overlap: string[];
  /** Layers with a fill Builder doesn't take (a gradient or a video, say), or fills beyond those it takes, by kind. */
  fills: Array<{ name: string; kind: FigmaFillKind }>;
  /** Layers whose image fill didn't come in, and why: a saved file holds no picture, Figma didn't send it, or the frame has more than MAX_FIGMA_IMAGES. */
  images: Array<{ name: string; why: 'file' | 'missing' | 'limit' }>;
  /** Layers whose stroke Builder doesn't take (an image or a gradient), or whose strokes beyond the first were left. */
  strokes: string[];
  /** Text layers whose mixed styling was left for their own style. */
  mixed: string[];
};

/** A kind of fill left out: one Builder can't show yet, or one beyond those a layer takes. */
export type FigmaFillKind = 'gradient' | 'video' | 'emoji' | 'pattern' | 'translucent' | 'text' | 'extra' | 'other';

export type FigmaImport =
  | {
      ok: true;
      ops: EditOperation[];
      rootId: string;
      name: string;
      notes: FigmaNotes;
      /**
       * Every picture the frame's image fills show, each once, in the frame's order (the ones it brings in, and more): its
       * imageRef, and the name of the first layer showing it, for its file.
       */
      imageRefs: Array<{ ref: string; name: string }>;
    }
  | { ok: false; message: string };

/** The most a gap or padding comes in as, so no length is written in a form CSS can't read (1e+25px). */
const MAX_LENGTH = 10000;
/** A CSS length in pixels, never negative (Builder takes no negative gap or padding), nor past `MAX_LENGTH`. */
const px = (n: number) => `${Math.round(Math.min(MAX_LENGTH, Math.max(0, n)) * 100) / 100}px`;
const channel = (v: unknown) => Math.round(Math.min(1, Math.max(0, num(v) ?? 0)) * 255);

/** How opaque a paint shows: its own opacity times its color's alpha, from 0 to 1. */
const alphaOf = (p: Paint) => Math.min(1, Math.max(0, (num(p.color?.a) ?? 1) * (num(p.opacity) ?? 1)));

/**
 * The topmost visible solid paint (Figma lists paints bottom first, as it does layers) as a CSS color, with the
 * paint's opacity and the color's own alpha, and whether any other visible paint was left.
 */
function solidFill(fills: unknown): { color?: string; left: boolean } {
  const paints = (Array.isArray(fills) ? fills.filter(isObject) : []) as Paint[];
  const visible = paints.filter((p) => p.visible !== false && (num(p.opacity) ?? 1) > 0);
  const solid = [...visible].reverse().find((p) => p.type === 'SOLID' && isObject(p.color) && alphaOf(p) > 0);
  if (!solid) return { left: visible.some((p) => p.type !== 'SOLID') };
  return { color: cssColor(solid), left: visible.length > 1 };
}

/** A solid paint as a CSS color, with the paint's opacity and the color's own alpha. */
function cssColor(solid: Paint): string {
  const c = solid.color ?? {};
  const [r, g, b] = [channel(c.r), channel(c.g), channel(c.b)];
  // Written to three places, never as nothing for a paint that shows at all.
  const alpha = Math.max(0.001, Math.round(alphaOf(solid) * 1000) / 1000);
  const hex = (v: number) => v.toString(16).padStart(2, '0');
  return alpha >= 1 ? `#${hex(r)}${hex(g)}${hex(b)}` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * What a picture fill is drawn as, by how Figma scales it: an Image's fit, and a background picture's size. A tiled
 * shape is a box repeating its picture, and a stretched one (Crop, as the API saves it) is stretched only when it isn't
 * cropped (cropOf).
 */
const IMAGE_FIT: Record<string, { fit: string; size: 'cover' | 'contain' | 'tile' }> = {
  FILL: { fit: 'cover', size: 'cover' },
  FIT: { fit: 'contain', size: 'contain' },
  STRETCH: { fit: 'fill', size: 'cover' },
  TILE: { fit: 'cover', size: 'tile' }
};

/**
 * How a stretched picture fill is cropped, from its imageTransform (which maps the layer's box into the picture, so a
 * crop to its right third is [[1/3, 0, 2/3], [0, 1, 0]]): null when it isn't, and otherwise the part the crop shows as
 * the focus that keeps it in view when the picture covers its box ("X% Y%" across and down), or none for one turned,
 * skewed or shrunk, covered from its middle.
 */
function cropOf(transform: unknown): { focus?: string } | null {
  if (!Array.isArray(transform) || transform.length !== 2) return null;
  const [[a, b, tx], [c, d, ty]] = transform.map((r) =>
    Array.isArray(r) && r.length === 3 ? r.map((v) => num(v) ?? NaN) : [NaN, NaN, NaN]
  );
  if (![a, b, tx, c, d, ty].every(Number.isFinite)) return null;
  const near = (v: number, to: number) => Math.abs(v - to) < 1e-4;
  if (near(a, 1) && near(b, 0) && near(tx, 0) && near(c, 0) && near(d, 1) && near(ty, 0)) return null;
  if (!near(b, 0) || !near(c, 0) || a <= 0 || d <= 0 || a > 1 + 1e-4 || d > 1 + 1e-4) return {};
  const at = (start: number, span: number) => (span >= 1 - 1e-4 ? 50 : Math.round(Math.min(1, Math.max(0, start / (1 - span))) * 100));
  return { focus: `${at(tx, a)}% ${at(ty, d)}%` };
}

/** What a layer's fills come in as, and the kinds of those left out. */
type Fills = {
  /** The topmost solid under its picture (or of them all, without one): a text's color, a frame's background color. */
  color?: string;
  /** A frame's see-through solid painted over its picture, as a color layer above it. */
  tint?: string;
  /** The topmost picture with nothing opaque painted over it: how it is scaled, the part a crop keeps, how opaque it is. */
  image?: { ref: string; fit: string; size: 'cover' | 'contain' | 'tile'; focus?: string; alpha: number };
  left: FigmaFillKind[];
};

/** What a paint left out is, in kind. */
function leftKind(p: Paint, text: boolean): FigmaFillKind {
  const type = typeof p.type === 'string' ? p.type : '';
  if (type.startsWith('GRADIENT_')) return 'gradient';
  if (type === 'VIDEO') return 'video';
  if (type === 'EMOJI') return 'emoji';
  if (type === 'PATTERN') return 'pattern';
  if (type === 'IMAGE') return text ? 'text' : 'extra';
  return type === 'SOLID' ? 'extra' : 'other';
}

/**
 * A layer's fills (Figma lists them bottom first) as `takes` draws them: text takes a color, a shape its one picture, a
 * frame a color under one picture and a see-through color over it. Nothing under the topmost opaque solid shows, so
 * nothing there is taken or said to be left out. On a frame, a picture that is itself see-through is left out rather
 * than shown at full strength, and the next one down is taken in its place.
 */
function fillsOf(fills: unknown, takes: 'text' | 'shape' | 'frame'): Fills {
  const paints = ((Array.isArray(fills) ? fills.filter(isObject) : []) as Paint[]).filter(
    (p) => p.visible !== false && (num(p.opacity) ?? 1) > 0 && !(p.type === 'SOLID' && (!isObject(p.color) || alphaOf(p) <= 0))
  );
  const out: Fills = { left: [] };
  const taken = new Set<number>();
  let floor = 0;
  for (let i = paints.length - 1; i > 0; i--)
    if (paints[i].type === 'SOLID' && alphaOf(paints[i]) >= 1) {
      floor = i;
      break;
    }
  let at = -1;
  if (takes !== 'text')
    for (let i = paints.length - 1; i >= floor; i--) {
      const p = paints[i];
      if (p.type !== 'IMAGE' || typeof p.imageRef !== 'string' || !p.imageRef) continue;
      const alpha = Math.min(1, Math.max(0, num(p.opacity) ?? 1));
      if (takes === 'frame' && alpha < 1) {
        out.left.push('translucent');
        taken.add(i);
        continue;
      }
      const mode = typeof p.scaleMode === 'string' && Object.hasOwn(IMAGE_FIT, p.scaleMode) ? p.scaleMode : 'FILL';
      const crop = mode === 'STRETCH' ? cropOf(p.imageTransform) : null;
      out.image = { ref: p.imageRef, ...(crop ? { fit: 'cover', size: 'cover' as const, ...crop } : IMAGE_FIT[mode]), alpha };
      taken.add(i);
      at = i;
      break;
    }
  const solid = (from: number, to: number) => {
    for (let i = to - 1; i >= from; i--) if (paints[i].type === 'SOLID') return i;
    return -1;
  };
  if (takes !== 'shape') {
    const under = solid(floor, at >= 0 ? at : paints.length);
    if (under >= 0) {
      out.color = cssColor(paints[under]);
      taken.add(under);
    }
    const over = at >= 0 && takes === 'frame' ? solid(at + 1, paints.length) : -1;
    if (over >= 0) {
      out.tint = cssColor(paints[over]);
      taken.add(over);
    }
  }
  paints.forEach((p, i) => i < floor || taken.has(i) || out.left.push(leftKind(p, takes === 'text')));
  return out;
}

/** A track size Figma saves ({ type: 'FIXED' | 'FLEX' | 'HUG', value }) as a CSS track. */
function trackOf(v: unknown): string | null {
  if (!isObject(v)) return null;
  const n = num(v.value);
  if (v.type === 'HUG') return 'auto';
  if (v.type === 'FIXED' && n !== undefined && n > 0) return px(n);
  if (v.type === 'FLEX') return `${n !== undefined && n > 0 ? Math.max(0.01, Math.round(Math.min(n, 100) * 100) / 100) : 1}fr`;
  return null;
}

/** `count` tracks from a frame's saved sizes, or equal ones when it saved none that fit; null for rows left to the grid. */
function tracksOf(count: number, sizes: unknown, sizing: unknown, axis: 'columns' | 'rows', equal: boolean): string | null {
  const out = tracksIn(count, sizes, sizing, axis, equal);
  // A fixed row height is a least one: a row never clips or overlaps what a narrower screen needs it to hold.
  if (axis !== 'rows' || !out) return out;
  // Each top-level fixed length (never one inside minmax() or repeat()), kept as written when that would make the value too long.
  let depth = 0;
  let wrapped = '';
  for (const part of out.split(/(\(|\)|\s+)/)) {
    if (part === '(') depth++;
    else if (part === ')') depth--;
    wrapped += depth === 0 && /^\d+(?:\.\d+)?px$/.test(part) ? `minmax(${part}, auto)` : part;
  }
  return wrapped.length <= 250 ? wrapped : out;
}

function tracksIn(count: number, sizes: unknown, sizing: unknown, axis: 'columns' | 'rows', equal: boolean): string | null {
  // The REST API's own form: CSS track sizes in one string, used when Builder reads them as that many tracks.
  if (typeof sizing === 'string' && sizing.trim()) {
    const parsed = parseGridTemplate(sizing, axis);
    if (typeof parsed !== 'string' && parsed.css !== 'none' && parsed.fr.length === count && !/auto-(fit|fill)/i.test(parsed.css))
      return sizing.trim();
  }
  const list = Array.isArray(sizes) && sizes.length === count ? sizes.map(trackOf) : [];
  if (list.length && list.every((t): t is string => t !== null)) return list.join(' ');
  return equal ? `repeat(${count}, 1fr)` : null;
}

/** Whether a frame is a grid with a column count Builder can write (an explicit simple grid). */
const gridColumns = (n: FigmaNode): number | null => {
  const c = num(n.gridColumnCount);
  return n.layoutMode === 'GRID' && c !== undefined && Number.isInteger(c) && c >= 1 && c <= MAX_GRID_TRACKS ? c : null;
};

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

/** A box's proportions as an aspect ratio: both sides scaled together until neither is past what a length is taken as. */
function ratioOf(w: number, h: number): string {
  const k = Math.min(1, MAX_LENGTH / Math.max(w, h));
  const term = (n: number) => Math.max(0.01, Math.round(n * k * 100) / 100);
  return `${term(w)}/${term(h)}`;
}

/**
 * The pictures of a frame fetched by its link (#5383), by imageRef, each once, in the frame's order and at most
 * MAX_FIGMA_IMAGES: those to download for figmaImportOps to place, as the walk that places them finds them. None for a
 * frame it would refuse.
 */
export function figmaImageRefs(json: unknown): Array<{ ref: string; name: string }> {
  const plan = figmaImportOps(json, { owner: { kind: 'page', id: '' }, parentId: null }, 'link');
  return plan.ok ? plan.imageRefs.slice(0, MAX_FIGMA_IMAGES) : [];
}

/**
 * The operations that insert `json`'s frame at `at`, parent first, each node named here so one batch can fill it,
 * with what was left out. A frame at a page's top level is a section element of its own, its fill and padding on the
 * section itself. Refused (inserting nothing) when the file holds no single frame, or one too deep or too large to edit.
 * `images` are the library Assets its pictures were downloaded into (#5383): an image fill whose picture isn't among
 * them is left out and said.
 */
export function figmaImportOps(json: unknown, at: FigmaPlace, from: FigmaSource = 'file', images: FigmaImages = {}): FigmaImport {
  const frame = figmaFrameOf(json, from);
  if (!frame.ok) return frame;
  const notes: FigmaNotes = { skipped: [], stacked: [], grids: [], overlap: [], fills: [], images: [], strokes: [], mixed: [] };
  const ops: EditOperation[] = [];
  const { owner } = at;
  let layers = 0;
  let refusal: string | null = null;
  const style = (nodeId: string, property: string, value: Extract<EditOperation, { type: 'node.setStyle' }>['value']) =>
    ops.push({ type: 'node.setStyle', owner, nodeId, scope: 'base', property, value });
  /** Each picture the frame shows, by imageRef: where it comes in the frame's order, and the first layer showing it's name. */
  const refs = new Map<string, { at: number; name: string }>();
  /** The Asset showing picture `ref` on `node`, or null, said for `label`, when it isn't one this import was given. */
  const picture = (ref: string, node: FigmaNode, label: string): string | null => {
    if (!refs.has(ref)) refs.set(ref, { at: refs.size, name: nameOf(node) || 'Figma image' });
    const over = refs.get(ref)!.at >= MAX_FIGMA_IMAGES;
    const asset = from === 'link' && !over && Object.hasOwn(images, ref) ? images[ref] : undefined;
    if (typeof asset === 'string' && asset) return asset;
    notes.images.push({ name: label, why: from === 'file' ? 'file' : over ? 'limit' : 'missing' });
    return null;
  };
  const leftOut = (fills: Fills, label: string) => {
    for (const kind of fills.left) notes.fills.push({ name: label, kind });
  };

  /**
   * A shape's box: its proportions, and its width, or (filling its parent's width) the rest of its row from there, or a
   * stack's or grid cell's whole width.
   */
  const boxSize = (node: FigmaNode, id: string, row: boolean) => {
    const [w, h] = [num(node.absoluteBoundingBox?.width) ?? 0, num(node.absoluteBoundingBox?.height) ?? 0];
    if (!(w > 0 && h > 0)) return;
    style(id, 'aspectRatio', ratioOf(w, h));
    const fills = node.layoutSizingHorizontal === 'FILL' || (row ? num(node.layoutGrow) === 1 : node.layoutAlign === 'STRETCH');
    if (fills && !row) return void style(id, 'width', '100%');
    style(id, 'width', px(w));
    style(id, 'maxWidth', '100%');
    if (fills) style(id, 'flexGrow', '1');
  };

  /**
   * A rectangle or ellipse filled with a picture, as an Image showing its Asset (cropped or fitted as Figma scales the
   * picture, kept on the part a crop shows), or one tiled with it as a box repeating it: its box (boxSize), its corners
   * (an ellipse is round), see-through as the fill is, and its stroke as a border.
   */
  const shapeLayer = (node: FigmaNode, fill: Fills, assetId: string, where: FigmaPlace, id: string, label: string, row: boolean) => {
    const image = fill.image!;
    const tiled = image.size === 'tile';
    ops.push({ type: 'node.insert', newNodeId: id, ...where, primitive: tiled ? 'stack' : 'image' });
    if (tiled) style(id, 'backgroundImage', { layers: [{ type: 'image', assetId, size: 'tile' }] });
    else ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'image', value: assetId });
    const name = nameOf(node);
    if (name) ops.push({ type: 'node.rename', owner, nodeId: id, name: clipName(name) });
    boxSize(node, id, row);
    if (!tiled) style(id, 'objectFit', image.fit);
    if (!tiled && image.focus) style(id, 'objectPosition', image.focus);
    if (node.type === 'ELLIPSE') style(id, 'radius', '50%');
    else cornerStyles(node, id);
    if (image.alpha < 1) style(id, 'opacity', String(Math.max(0.01, Math.round(image.alpha * 100) / 100)));
    strokeStyles(node, id, label);
    leftOut(fill, label);
  };

  /** A uniform stroke as one border, an uneven one as the sides it has, in the topmost solid stroke's color. */
  const strokeStyles = (node: FigmaNode, id: string, label: string) => {
    const stroke = solidFill(node.strokes);
    if (stroke.left) notes.strokes.push(label);
    if (!stroke.color) return;
    const dashed = Array.isArray(node.strokeDashes) && node.strokeDashes.some((d) => (num(d) ?? 0) > 0);
    const line = `${dashed ? 'dashed' : 'solid'} ${stroke.color}`;
    if (isObject(node.individualStrokeWeights)) {
      const w = node.individualStrokeWeights;
      const edges = [
        ['borderBlockStart', w.top],
        ['borderInlineEnd', w.right],
        ['borderBlockEnd', w.bottom],
        ['borderInlineStart', w.left]
      ] as const;
      for (const [property, v] of edges) if ((num(v) ?? 0) > 0) style(id, property, `${px(num(v)!)} ${line}`);
      return;
    }
    const weight = num(node.strokeWeight);
    if (weight !== undefined && weight > 0) style(id, 'border', `${px(weight)} ${line}`);
  };

  /** One radius for equal corners, each corner's own otherwise (Figma lists them top left, top right, bottom right, bottom left). */
  const cornerStyles = (node: FigmaNode, id: string) => {
    const each = Array.isArray(node.rectangleCornerRadii) ? node.rectangleCornerRadii.map((v) => num(v) ?? 0) : null;
    if (each && each.length === 4 && !each.every((r) => r === each[0])) {
      const corners = ['radiusStartStart', 'radiusStartEnd', 'radiusEndEnd', 'radiusEndStart'];
      each.forEach((r, i) => r > 0 && style(id, corners[i], px(r)));
      return;
    }
    const r = each?.length === 4 ? each[0] : num(node.cornerRadius);
    if (r !== undefined && r > 0) style(id, 'radius', px(r));
  };

  /** Where a layer sits in its grid: its column and how many columns and rows it spans. */
  const gridPlacement = (child: FigmaNode, id: string, columns: number) => {
    const whole = (v: unknown, max: number) => {
      const n = num(v);
      return n !== undefined && Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;
    };
    const start = whole((num(child.gridColumnAnchorIndex) ?? -1) + 1, columns);
    const colSpan = whole(child.gridColumnSpan, columns - (start ?? 1) + 1);
    const rowSpan = whole(child.gridRowSpan, MAX_ROW_SPAN);
    if (start) style(id, 'columnStart', String(start));
    if (colSpan && colSpan > 1) style(id, 'columnSpan', String(colSpan));
    if (rowSpan && rowSpan > 1) style(id, 'rowSpan', String(rowSpan));
  };

  /** `row`: whether `parent` lays its layers out across, as a Row. */
  const walk = (node: FigmaNode, parent: FigmaPlace, depth: number, row: boolean): string | null => {
    if (refusal) return null;
    if (depth > MAX_FIGMA_DEPTH) {
      refusal = `That frame nests its layers more than ${MAX_FIGMA_DEPTH} deep. ${ADVICE[from].smaller}`;
      return null;
    }
    if (++layers > MAX_FIGMA_LAYERS) {
      refusal = `That frame holds more than ${MAX_FIGMA_LAYERS} layers. ${ADVICE[from].smaller}`;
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
      const fill = fillsOf(node.fills, 'text');
      if (fill.color) style(id, 'color', fill.color);
      leftOut(fill, name || text.slice(0, 40));
      // Line breaks and the spaces that line up columns, as Figma shows them.
      if (text.includes('\n')) style(id, 'whiteSpace', 'pre-wrap');
      if (Array.isArray(node.characterStyleOverrides) && node.characterStyleOverrides.some((s) => s !== 0))
        notes.mixed.push(name || text.slice(0, 40));
      return id;
    }
    // A picture placed in Figma is a rectangle (or, cropped round, an ellipse) filled with it.
    if (node.type === 'RECTANGLE' || node.type === 'ELLIPSE') {
      const fill = fillsOf(node.fills, 'shape');
      if (fill.image) {
        const label = name || 'Unnamed layer';
        const assetId = picture(fill.image.ref, node, label);
        if (!assetId) {
          // Its other fills are said too, beside the picture's own note.
          leftOut(fill, label);
          return null;
        }
        shapeLayer(node, fill, assetId, where, id, label, row);
        return id;
      }
    }
    if (typeof node.type !== 'string' || !CONTAINERS.has(node.type)) {
      notes.skipped.push({ name: name || 'Unnamed layer', why: kindWords(node.type) });
      return null;
    }
    const mode = node.layoutMode;
    const columns = gridColumns(node);
    const auto = mode === 'VERTICAL' || mode === 'HORIZONTAL' || columns !== null;
    ops.push({
      type: 'node.insert',
      newNodeId: id,
      ...where,
      primitive: columns !== null ? 'grid' : mode === 'HORIZONTAL' ? 'row' : 'stack'
    });
    if (name) ops.push({ type: 'node.rename', owner, nodeId: id, name: clipName(name) });
    if (parent === at && at.parentId === null && (owner.kind === 'page' || owner.kind === 'template' || owner.kind === 'archive'))
      ops.push({ type: 'node.setContent', owner, nodeId: id, field: 'tag', value: 'section' });
    const kids = childrenOf(node).filter(shown);
    // A grid's layers are read row by row, so each lands in its row when its column is set (rows can't be set).
    if (columns !== null && kids.every((k) => num(k.gridRowAnchorIndex) !== undefined))
      kids.sort(
        (a, b) =>
          num(a.gridRowAnchorIndex)! - num(b.gridRowAnchorIndex)! ||
          (num(a.gridColumnAnchorIndex) ?? 0) - (num(b.gridColumnAnchorIndex) ?? 0)
      );
    if (auto) {
      if (columns !== null) {
        const rows = num(node.gridRowCount);
        style(id, 'gridTemplate', tracksOf(columns, node.gridColumnSizes, node.gridColumnsSizing, 'columns', true)!);
        const rowTracks =
          rows !== undefined && Number.isInteger(rows) && rows >= 1 && rows <= MAX_GRID_TRACKS
            ? tracksOf(rows, node.gridRowSizes, node.gridRowsSizing, 'rows', false)
            : null;
        if (rowTracks && rowTracks !== Array(rows).fill('auto').join(' ')) style(id, 'gridTemplateRows', rowTracks);
        const [cg, rg] = [num(node.gridColumnGap) ?? 0, num(node.gridRowGap) ?? 0];
        if (cg < 0 || rg < 0) notes.overlap.push(name || 'Unnamed frame');
        style(id, 'columnGap', px(cg));
        style(id, 'rowGap', px(rg));
      } else {
        const gap = num(node.itemSpacing) ?? 0;
        if (gap < 0) notes.overlap.push(name || 'Unnamed frame');
        style(id, 'gap', px(gap));
      }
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
      // Laid out some other way, even one layer may have been placed where a Stack won't put it.
    } else if (kids.length) (mode === 'GRID' ? notes.grids : notes.stacked).push(name || 'Unnamed frame');
    const fill = fillsOf(node.fills, 'frame');
    if (fill.color) style(id, 'background', fill.color);
    // Its picture as its background picture (kept on the part a crop shows), under the see-through color over it.
    const assetId = fill.image ? picture(fill.image.ref, node, name || 'Unnamed frame') : null;
    if (fill.image && assetId) {
      const layer = { type: 'image' as const, assetId, size: fill.image.size, ...(fill.image.focus ? { position: fill.image.focus } : {}) };
      style(id, 'backgroundImage', { layers: fill.tint ? [{ type: 'color', color: fill.tint }, layer] : [layer] });
    }
    leftOut(fill, name || 'Unnamed frame');
    strokeStyles(node, id, name || 'Unnamed frame');
    cornerStyles(node, id);
    let placed = 0;
    for (const child of kids) {
      // A freely positioned layer in an Auto Layout frame sits over the others, which no Stack or Row lays out.
      if (auto && child.layoutPositioning === 'ABSOLUTE') {
        // Counted as a layer all the same, so no frame holds more than the most there can be of them.
        if (++layers > MAX_FIGMA_LAYERS) {
          refusal = `That frame holds more than ${MAX_FIGMA_LAYERS} layers. ${ADVICE[from].smaller}`;
          return null;
        }
        notes.skipped.push({ name: nameOf(child) || 'Unnamed layer', why: 'positioned freely over the others' });
        continue;
      }
      const childId = walk(child, { owner, parentId: id }, depth + 1, mode === 'HORIZONTAL' && columns === null);
      if (childId) placed++;
      if (childId && columns !== null) gridPlacement(child, childId, columns);
    }
    // A frame showing a picture with nothing in it takes its box's proportions, so the picture shows.
    const [w, h] = [num(node.absoluteBoundingBox?.width) ?? 0, num(node.absoluteBoundingBox?.height) ?? 0];
    if (assetId && !placed && w > 0 && h > 0) style(id, 'aspectRatio', ratioOf(w, h));
    return id;
  };

  const rootId = walk(frame.node, at, 1, false);
  if (refusal) return { ok: false, message: refusal };
  if (!rootId) return { ok: false, message: 'That frame holds nothing Builder can edit yet.' };
  return {
    ok: true,
    ops,
    rootId,
    name: nameOf(frame.node) || 'Figma frame',
    notes,
    imageRefs: [...refs].map(([ref, { name }]) => ({ ref, name }))
  };
}

/** A layer's name as Layers takes it: at most 60 characters, never cutting an emoji in two. */
function clipName(name: string): string {
  let out = '';
  for (const ch of name) {
    if (out.length + ch.length > 60) break;
    out += ch;
  }
  return out;
}

/** A list of names said in words: every one of them up to `most` (the notice scrolls), then how many more. */
function namesIn(names: string[], most = 20): string {
  const quoted = names.slice(0, most).map((n) => `“${n}”`);
  const more = names.length - quoted.length;
  if (more > 0) return `${quoted.join(', ')} and ${more} more`;
  return listed(quoted);
}

/** Phrases said as one list: "a", "a and b", "a, b and c". */
const listed = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');

/** How each kind of fill left out is said, in the order they are said. */
const FILL_KINDS: Array<[FigmaFillKind, (names: string) => string]> = [
  ['gradient', (names) => `gradient fills on ${names}`],
  ['video', (names) => `video fills on ${names}`],
  ['emoji', (names) => `emoji fills on ${names}`],
  ['pattern', (names) => `pattern fills on ${names}`],
  ['translucent', (names) => `see-through image fills on ${names}`],
  ['text', (names) => `image fills on the text ${names}`],
  ['other', (names) => `fills Builder can’t show yet on ${names}`],
  ['extra', (names) => `extra fills on ${names}`]
];

/** What an import says once it has landed: what came in, then each kind of thing left out or changed, by layer name. */
export function figmaFeedback(imp: Extract<FigmaImport, { ok: true }>): string {
  const { notes } = imp;
  const lines = [`Imported “${imp.name}” from Figma.`];
  if (notes.skipped.length) {
    const byWhy = new Map<string, string[]>();
    for (const s of notes.skipped) {
      const names = byWhy.get(s.why);
      if (names) names.push(s.name);
      else byWhy.set(s.why, [s.name]);
    }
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
      `${namesIn(notes.grids)} ${notes.grids.length === 1 ? 'is a grid' : 'are grids'} without a column count, so ${notes.grids.length === 1 ? 'its' : 'their'} layers are stacked in order.`
    );
  if (notes.overlap.length)
    lines.push(`${namesIn(notes.overlap)} overlapped ${notes.overlap.length === 1 ? 'its' : 'their'} layers, which now have no gap.`);
  const images = (why: FigmaNotes['images'][number]['why']) => [...new Set(notes.images.filter((i) => i.why === why).map((i) => i.name))];
  if (images('file').length)
    lines.push(`Image fills on ${namesIn(images('file'))} come in only when a frame is imported by its link, so they were left out.`);
  const missing = images('missing');
  if (missing.length)
    lines.push(
      missing.length === 1
        ? `The image on ${namesIn(missing)} couldn’t be brought in from Figma, so it was left out.`
        : `The images on ${namesIn(missing)} couldn’t be brought in from Figma, so they were left out.`
    );
  const over = images('limit');
  if (over.length)
    lines.push(
      `Only the first ${MAX_FIGMA_IMAGES} different images in a frame come in, so the ${over.length === 1 ? 'image' : 'images'} on ${namesIn(over)} ${over.length === 1 ? 'was' : 'were'} left out.`
    );
  if (notes.fills.length) {
    const parts = FILL_KINDS.flatMap(([kind, words]) => {
      const names = [...new Set(notes.fills.filter((f) => f.kind === kind).map((f) => f.name))];
      return names.length ? [words(namesIn(names))] : [];
    });
    const said = listed(parts);
    lines.push(`${said[0].toUpperCase()}${said.slice(1)} were left out.`);
  }
  if (notes.strokes.length) lines.push(`Gradient, image and extra strokes on ${namesIn(notes.strokes)} were left out.`);
  if (notes.mixed.length) lines.push(`Mixed text styling in ${namesIn(notes.mixed)} was left out.`);
  return lines.join(' ');
}
