/**
 * A section copied in Webflow's Designer, made into Builder elements (#5385). Designer puts what it copies on the
 * clipboard as `@webflow/XscpData`: a flat list of nodes that name their children by ID, with the classes' CSS and
 * the interactions beside them. What a site can show as it is, containers, headings and paragraphs, becomes editable
 * Builder elements; everything else (embeds, symbols, images, forms, interactions) is left out and counted, so Insert
 * can say what it left out. The payload is checked whole before anything is made: every child it names must be one
 * of its nodes, held by one parent only, with no loops and no deeper nesting than a page could hold.
 *
 * Pure: reading and planning only. Insert commits the operations as one change (lib/webflow-paste), and the canvas
 * paste (#5387) and the style and image mapping (#5389) build on the same reading.
 */
import type { EditOperation } from '@shared/ops';
import type { StyleValue } from '@shared/types';
import { newId } from '@shared/ids';
import { insertOps, type InsertAt } from '@shared/insert-at';

/** What Designer's clipboard payload names itself. */
export const WEBFLOW_TYPE = '@webflow/XscpData';

/** How much a pasted payload may hold: its text, its nodes, how deep they nest, and the Builder elements made. */
export const WEBFLOW_LIMITS = { chars: 4_000_000, nodes: 4000, depth: 40, made: 400, name: 60 } as const;

/** What a converted section holds: containers (a Stack, a Row, or a list or list item) with headings and paragraphs. */
export type WebflowBlock =
  | { kind: 'container'; primitive: 'stack' | 'row'; tag?: 'ul' | 'ol' | 'li'; name?: string; children: WebflowBlock[] }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; name?: string }
  | { kind: 'paragraph'; text: string; tag?: 'blockquote'; name?: string };

/** What was left out, by what the author would call it. */
export type WebflowSkip = 'embed' | 'symbol' | 'interaction' | 'image' | 'link' | 'form' | 'other';

export type WebflowReading =
  | { ok: true; blocks: WebflowBlock[]; made: number; skipped: Partial<Record<WebflowSkip, number>> }
  | { ok: false; error: string };

type RawNode = { _id: string; type?: unknown; tag?: unknown; text?: unknown; v?: unknown; children?: unknown; classes?: unknown; data?: unknown };

/** Containers, by Webflow's node type: the ones that lay their children out in a line are Rows. */
const STACKS = new Set([
  'Section',
  'Container',
  'Block',
  'DivBlock',
  'VFlex',
  'Grid',
  'Layout',
  'Cell',
  'Column',
  'RichText',
  'List',
  'ListItem',
  'Blockquote'
]);
const ROWS = new Set(['Row', 'Columns', 'HFlex']);
/** Inline types whose text joins the line of text around them. */
const INLINE = new Set(['Span', 'Strong', 'Emphasis', 'Superscript', 'Subscript', 'InlineCode', 'LineBreak', 'Link']);
const EMBEDS = new Set(['HtmlEmbed', 'Video', 'YouTubeVideo', 'BackgroundVideoWrapper', 'MapWidget', 'Twitter', 'FacebookPage', 'Lottie', 'Spline', 'Rive']);
const IMAGES = new Set(['Image']);
const LINKS = new Set(['LinkBlock', 'Link', 'NavbarLink', 'DropdownLink']);

/**
 * Whether `text` is a Webflow Designer payload at all, by its first characters, without reading all of it: so a paste
 * of something else (a Builder copy, ordinary text) is left to whatever takes it.
 */
export function looksLikeWebflow(text: string): boolean {
  const head = text.slice(0, 200).replace(/\s+/g, '');
  return head.startsWith('{') && head.includes(`"type":"${WEBFLOW_TYPE}"`);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const typeOf = (n: RawNode): string => (typeof n.type === 'string' ? n.type : '');
const tagOf = (n: RawNode): string => {
  const data = isObj(n.data) ? n.data : {};
  const t = typeof data.tag === 'string' ? data.tag : typeof n.tag === 'string' ? n.tag : '';
  return t.toLowerCase();
};
const isText = (n: RawNode) => n.text === true;
/** A Link styled as a button, which stands on its own rather than as words in a sentence. */
const isButton = (n: RawNode) => isObj(n.data) && n.data.button === true;
const isSymbol = (n: RawNode) => /^Symbol/.test(typeOf(n)) || (isObj(n.data) && ('sym' in n.data || 'symbolId' in n.data));

/** Text on one line, its runs of spaces and line breaks made single spaces. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Why a payload can't be read, said to the author. */
const refuse = (error: string): WebflowReading => ({ ok: false, error });

/**
 * Read `input` (the clipboard's text, or its parsed JSON) as a Webflow Designer payload, checked whole first: every
 * node has its own ID, every child it names is one of the payload's nodes held by no other parent, there are no
 * loops, and it nests no deeper and holds no more than the limits. Then its top-level nodes, in order, made into
 * blocks, with what was left out counted.
 */
export function readWebflow(input: unknown): WebflowReading {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > WEBFLOW_LIMITS.chars) return refuse('The copied Webflow content is too large to paste. Copy a smaller part of the page.');
    try {
      data = JSON.parse(input);
    } catch {
      return refuse('That isn’t content copied from Webflow’s Designer.');
    }
  }
  if (!isObj(data) || data.type !== WEBFLOW_TYPE || !isObj(data.payload)) return refuse('That isn’t content copied from Webflow’s Designer.');
  const payload = data.payload;
  const list = payload.nodes;
  if (!Array.isArray(list) || !list.length) return refuse('The copied Webflow content holds no elements.');
  if (list.length > WEBFLOW_LIMITS.nodes)
    return refuse(`The copied Webflow content has more than ${WEBFLOW_LIMITS.nodes} elements. Copy a smaller part of the page.`);
  const broken = refuse('The copied Webflow content is damaged: its elements don’t fit together. Copy it again in Webflow.');

  // Every node, by its ID, kept in a Map so an ID such as "__proto__" is only an ID.
  const nodes = new Map<string, RawNode>();
  for (const raw of list) {
    if (!isObj(raw) || typeof raw._id !== 'string' || !raw._id || nodes.has(raw._id)) return broken;
    if (raw.children !== undefined && (!Array.isArray(raw.children) || raw.children.some((c) => typeof c !== 'string'))) return broken;
    nodes.set(raw._id, raw as RawNode);
  }
  const kids = (n: RawNode): string[] => (Array.isArray(n.children) ? (n.children as string[]) : []);
  // Each child named once, by one parent, and one of the nodes: a tree, or a list of trees.
  const parentOf = new Map<string, string>();
  for (const n of nodes.values()) {
    if (isText(n) && kids(n).length) return broken;
    for (const c of kids(n)) {
      if (!nodes.has(c) || parentOf.has(c) || c === n._id) return broken;
      parentOf.set(c, n._id);
    }
  }
  const roots = [...nodes.keys()].filter((id) => !parentOf.has(id));
  // Walked from the top-level nodes without recursion: a node left unreached sits in a loop.
  const depthOf = new Map<string, number>();
  const stack: Array<[string, number]> = roots.map((id) => [id, 1]);
  while (stack.length) {
    const [id, depth] = stack.pop()!;
    if (depth > WEBFLOW_LIMITS.depth)
      return refuse(`The copied Webflow content nests more than ${WEBFLOW_LIMITS.depth} levels deep. Copy a smaller part of the page.`);
    depthOf.set(id, depth);
    for (const c of kids(nodes.get(id)!)) stack.push([c, depth + 1]);
  }
  if (depthOf.size !== nodes.size || !roots.length) return broken;

  // Class names by style ID, for naming the containers in Layers as they were in Webflow.
  const classNames = new Map<string, string>();
  if (Array.isArray(payload.styles))
    for (const s of payload.styles)
      if (isObj(s) && typeof s._id === 'string' && typeof s.name === 'string' && s.name.trim()) classNames.set(s._id, s.name.trim());
  const nameOf = (n: RawNode): string | undefined => {
    const first = Array.isArray(n.classes) ? n.classes.find((c) => typeof c === 'string' && classNames.has(c)) : undefined;
    const name = typeof first === 'string' ? classNames.get(first) : undefined;
    return name ? name.slice(0, WEBFLOW_LIMITS.name) : undefined;
  };

  const skipped: Partial<Record<WebflowSkip, number>> = {};
  const skip = (why: WebflowSkip) => void (skipped[why] = (skipped[why] ?? 0) + 1);

  /** The text inside `n` as it reads, inline elements and all, spacing as it was. */
  const raw = (n: RawNode): string => {
    const out: string[] = [];
    const walk = (id: string) => {
      const m = nodes.get(id)!;
      if (isText(m)) out.push(typeof m.v === 'string' ? m.v : '');
      else if (typeOf(m) === 'LineBreak' || tagOf(m) === 'br') out.push(' ');
      else kids(m).forEach(walk);
    };
    kids(n).forEach(walk);
    return out.join('');
  };
  /** The words inside `n`, on one line. */
  const words = (n: RawNode): string => oneLine(raw(n));
  const heading = (n: RawNode): WebflowBlock | null => {
    const text = words(n);
    const level = Number(/^h([1-6])$/.exec(tagOf(n))?.[1] ?? 2) as 1 | 2 | 3 | 4 | 5 | 6;
    return text ? { kind: 'heading', level, text, ...named(n) } : null;
  };
  const named = (n: RawNode) => {
    const name = nameOf(n);
    return name ? { name } : {};
  };
  /** Why a node that isn't made is left out. */
  const reason = (n: RawNode): WebflowSkip => {
    const t = typeOf(n);
    if (isSymbol(n)) return 'symbol';
    if (EMBEDS.has(t)) return 'embed';
    if (IMAGES.has(t)) return 'image';
    if (LINKS.has(t)) return 'link';
    if (/^Form/.test(t)) return 'form';
    return 'other';
  };
  /** `n`'s children as blocks: a run of loose text and inline elements between them becomes a paragraph of its own. */
  const blocksIn = (n: RawNode): WebflowBlock[] => {
    const out: WebflowBlock[] = [];
    let run: string[] = [];
    const flush = () => {
      const text = oneLine(run.join(''));
      run = [];
      if (text) out.push({ kind: 'paragraph', text });
    };
    for (const id of kids(n)) {
      const m = nodes.get(id)!;
      if (isText(m)) run.push(typeof m.v === 'string' ? m.v : '');
      else if (INLINE.has(typeOf(m)) && !isSymbol(m) && !(typeOf(m) === 'Link' && isButton(m)))
        run.push(typeOf(m) === 'LineBreak' ? ' ' : raw(m));
      else {
        flush();
        const b = block(m);
        if (b) out.push(b);
      }
    }
    flush();
    return out;
  };
  /** One node as a block, or null when it is left out (counted) or holds nothing to show. */
  const block = (n: RawNode): WebflowBlock | null => {
    const t = typeOf(n);
    if (isText(n)) {
      const text = oneLine(typeof n.v === 'string' ? n.v : '');
      return text ? { kind: 'paragraph', text } : null;
    }
    if (isSymbol(n)) return void skip('symbol'), null;
    if (t === 'Heading') return heading(n);
    if (t === 'Paragraph') {
      const text = words(n);
      return text ? { kind: 'paragraph', text, ...named(n) } : null;
    }
    if (STACKS.has(t) || ROWS.has(t)) {
      if (t === 'Blockquote') {
        const text = words(n);
        return text ? { kind: 'paragraph', text, tag: 'blockquote', ...named(n) } : null;
      }
      // Rich text's own elements are tags rather than Webflow types: its headings and paragraphs come as they are.
      const children = t === 'RichText' ? richBlocks(n) : blocksIn(n);
      const tag = t === 'List' ? (tagOf(n) === 'ol' ? 'ol' : 'ul') : t === 'ListItem' ? 'li' : undefined;
      // A list holds only its items: anything else in one goes into an item of its own.
      const fitted = tag === 'ul' || tag === 'ol' ? children.map((c) => (c.kind === 'container' && c.tag === 'li' ? c : asItem(c))) : children;
      return { kind: 'container', primitive: ROWS.has(t) ? 'row' : 'stack', ...(tag ? { tag } : {}), ...named(n), children: fitted };
    }
    return void skip(reason(n)), null;
  };
  const asItem = (b: WebflowBlock): WebflowBlock => ({ kind: 'container', primitive: 'stack', tag: 'li', children: [b] });
  /** A rich text block's children, which Webflow keeps by tag (h2, p, ul, blockquote) with no type of their own. */
  const richBlocks = (n: RawNode): WebflowBlock[] =>
    kids(n).flatMap((id): WebflowBlock[] => {
      const m = nodes.get(id)!;
      const tag = tagOf(m);
      if (typeOf(m) || isText(m)) {
        const b = block(m);
        return b ? [b] : [];
      }
      if (/^h[1-6]$/.test(tag)) {
        const b = heading(m);
        return b ? [b] : [];
      }
      if (tag === 'p' || tag === 'blockquote') {
        const text = words(m);
        return text ? [{ kind: 'paragraph', text, ...(tag === 'blockquote' ? { tag: 'blockquote' as const } : {}) }] : [];
      }
      if (tag === 'ul' || tag === 'ol') {
        const items = kids(m).flatMap((li): WebflowBlock[] => {
          const text = words(nodes.get(li)!);
          return text ? [{ kind: 'container', primitive: 'stack', tag: 'li', children: [{ kind: 'paragraph', text }] }] : [];
        });
        return items.length ? [{ kind: 'container', primitive: 'stack', tag, children: items }] : [];
      }
      if (tag === 'figure' || tag === 'img') return void skip('image'), [];
      skip('other');
      return [];
    });

  const blocks = roots.flatMap((id) => {
    const b = block(nodes.get(id)!);
    return b ? [b] : [];
  });
  const ix = (isObj(payload.ix2) && Array.isArray(payload.ix2.interactions) ? payload.ix2.interactions.length : 0) +
    (Array.isArray(payload.ix1) ? payload.ix1.length : 0);
  if (ix) skipped.interaction = ix;
  const count = (b: WebflowBlock): number => 1 + (b.kind === 'container' ? b.children.reduce((sum, c) => sum + count(c), 0) : 0);
  const made = blocks.reduce((sum, b) => sum + count(b), 0);
  if (!made)
    return refuse(
      `Nothing in the copied Webflow content can be added: only containers, headings and paragraphs come across.${skippedText(skipped) ? ` ${skippedText(skipped)}` : ''}`
    );
  if (made > WEBFLOW_LIMITS.made)
    return refuse(`The copied Webflow content would make more than ${WEBFLOW_LIMITS.made} elements. Copy a smaller part of the page.`);
  return { ok: true, blocks, made, skipped };
}

const SKIP_WORDS: Record<WebflowSkip, [string, string]> = {
  embed: ['embed', 'embeds'],
  symbol: ['symbol', 'symbols'],
  interaction: ['interaction', 'interactions'],
  image: ['image', 'images'],
  link: ['link block or button', 'link blocks or buttons'],
  form: ['form element', 'form elements'],
  other: ['other element', 'other elements']
};

/** What was left out, in one short sentence ("Left out 2 embeds and 1 symbol."), or "" when nothing was. */
export function skippedText(skipped: Partial<Record<WebflowSkip, number>>): string {
  const parts = (Object.keys(SKIP_WORDS) as WebflowSkip[])
    .filter((k) => (skipped[k] ?? 0) > 0)
    .map((k) => `${skipped[k]} ${SKIP_WORDS[k][skipped[k] === 1 ? 0 : 1]}`);
  if (!parts.length) return '';
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Left out ${list}.`;
}

/** A heading's text style by its level: the type scale has styles down to h4, which the smaller levels share. */
const HEADING_STYLE: Record<number, string> = { 1: 'text.h1', 2: 'text.h2', 3: 'text.h3', 4: 'text.h4', 5: 'text.h4', 6: 'text.h4' };

/**
 * The operations that insert `blocks` at `at` as one change, the first a node named `rootId`: the one block when
 * there is one, else a Stack holding them all, so a paste is one thing to select, move or undo. On a page's top level
 * it goes into a new Section, as anything Insert places there does (insertOps).
 */
export function webflowOps(at: InsertAt, blocks: WebflowBlock[], rootId: string = newId('n')): EditOperation[] {
  const root: WebflowBlock = blocks.length === 1 ? blocks[0] : { kind: 'container', primitive: 'stack', children: blocks };
  const owner = at.owner;
  const start = (b: WebflowBlock) =>
    b.kind === 'container'
      ? { primitive: b.primitive }
      : b.kind === 'heading'
        ? {
            primitive: 'heading' as const,
            text: b.text,
            ...(b.level !== 2 ? { startStyles: { base: { textStyle: { token: HEADING_STYLE[b.level] } as StyleValue } } } : {})
          }
        : { primitive: 'paragraph' as const, text: b.text };
  /** The tag and Layers name a block's node takes beyond how its kind starts. */
  const finish = (b: WebflowBlock, id: string): EditOperation[] => {
    const tag = b.kind === 'heading' ? (b.level !== 2 ? `h${b.level}` : undefined) : b.tag;
    return [
      ...(tag ? [{ type: 'node.setContent' as const, owner, nodeId: id, field: 'tag' as const, value: tag }] : []),
      ...(b.name ? [{ type: 'node.rename' as const, owner, nodeId: id, name: b.name }] : [])
    ];
  };
  const inside = (b: WebflowBlock, id: string): EditOperation[] =>
    b.kind !== 'container'
      ? []
      : b.children.flatMap((c) => {
          const cid = newId('n');
          return [
            { type: 'node.insert' as const, newNodeId: cid, owner, parentId: id, ...start(c) },
            ...finish(c, cid),
            ...inside(c, cid)
          ];
        });
  const { startStyles, ...spec } = start(root);
  const first = insertOps(at, spec, 'element', rootId).map((op) =>
    op.type === 'node.insert' && op.newNodeId === rootId && startStyles ? { ...op, startStyles } : op
  );
  return [...first, ...finish(root, rootId), ...inside(root, rootId)];
}
