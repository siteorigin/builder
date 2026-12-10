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
import type { ProjectState, StyleValue } from '@shared/types';
import { newId } from '@shared/ids';
import { insertOps, type InsertAt } from '@shared/insert-at';
import { declaredTokens } from '@engine/tokens';
import { treeFor } from '@shared/model';

/** What Designer's clipboard payload names itself. */
export const WEBFLOW_TYPE = '@webflow/XscpData';

/**
 * How much a pasted payload may hold: its characters, its nodes and how deep they nest, the characters of one text and
 * of all of them, and the operations its insert takes (within what a collaborator's change in a live session carries).
 * A Layers name is cut to the length names take.
 */
export const WEBFLOW_LIMITS = {
  chars: 1_048_576,
  nodes: 4000,
  depth: 40,
  text: 16_384,
  allText: 65_536,
  operations: 240,
  name: 60
} as const;

/** What a converted section holds: containers (a Stack, a Row, or a list or list item) with headings and paragraphs. */
export type WebflowBlock =
  | { kind: 'container'; primitive: 'stack' | 'row'; tag?: 'ul' | 'ol' | 'li'; name?: string; children: WebflowBlock[] }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; name?: string }
  | { kind: 'paragraph'; text: string; tag?: 'blockquote'; name?: string };

/** What was left out, by what the author would call it. */
export type WebflowSkip = 'embed' | 'symbol' | 'interaction' | 'image' | 'link' | 'form' | 'other';

export type WebflowReading =
  { ok: true; blocks: WebflowBlock[]; made: number; skipped: Partial<Record<WebflowSkip, number>> } | { ok: false; error: string };

type RawNode = {
  _id: string;
  type?: unknown;
  tag?: unknown;
  text?: unknown;
  v?: unknown;
  children?: unknown;
  classes?: unknown;
  data?: unknown;
};

/** Containers, by Webflow's node type: the ones that lay their children out in a line are Rows. */
const STACKS = new Set(['Section', 'Container', 'Block', 'DivBlock', 'VFlex', 'Grid', 'Layout', 'Cell', 'Column', 'RichText', 'ListItem']);
const ROWS = new Set(['Row', 'Columns', 'HFlex']);
/** Inline types whose text joins the line of text around them. */
const INLINE = new Set(['Span', 'Strong', 'Emphasis', 'Superscript', 'Subscript', 'InlineCode', 'LineBreak', 'Link']);
const EMBEDS = new Set([
  'HtmlEmbed',
  'Video',
  'YouTubeVideo',
  'BackgroundVideoWrapper',
  'MapWidget',
  'Twitter',
  'FacebookPage',
  'Lottie',
  'Spline',
  'Rive'
]);
const IMAGES = new Set(['Image']);
const LINKS = new Set(['LinkBlock', 'Link', 'NavbarLink', 'DropdownLink']);
/** Rich text's inline elements, which Designer keeps by tag with no type. */
const INLINE_TAGS = new Set(['span', 'strong', 'b', 'em', 'i', 'a', 'sup', 'sub', 'code', 'u', 's', 'small', 'mark', 'br']);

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
    if (input.length > WEBFLOW_LIMITS.chars)
      return refuse('The copied Webflow content is too large to paste. Copy a smaller part of the page.');
    try {
      data = JSON.parse(input);
    } catch {
      return refuse('That isn’t content copied from Webflow’s Designer.');
    }
  }
  if (!isObj(data) || data.type !== WEBFLOW_TYPE || !isObj(data.payload))
    return refuse('That isn’t content copied from Webflow’s Designer.');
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
  let tooLong = false;
  let total = 0;
  /** Text as it shows, on one line, counted against the limits on each text and on all of them. */
  const shown = (s: string): string => {
    const text = oneLine(s);
    total += text.length;
    if (text.length > WEBFLOW_LIMITS.text || total > WEBFLOW_LIMITS.allText) tooLong = true;
    return text;
  };
  /** Why a node that isn't made is left out. */
  const reason = (n: RawNode): WebflowSkip => {
    const t = typeOf(n);
    if (isSymbol(n)) return 'symbol';
    if (EMBEDS.has(t)) return 'embed';
    if (IMAGES.has(t) || (!t && (tagOf(n) === 'img' || tagOf(n) === 'figure'))) return 'image';
    if (LINKS.has(t)) return 'link';
    if (/^Form/.test(t)) return 'form';
    return 'other';
  };
  /** Whether `n` is words in a line of text (a span, emphasis, a link in a sentence): rich text's by tag alone. */
  const inline = (n: RawNode): boolean => {
    if (isSymbol(n)) return false;
    const t = typeOf(n);
    if (t) return INLINE.has(t) && !(t === 'Link' && isButton(n));
    return INLINE_TAGS.has(tagOf(n));
  };
  /** The text of `n`'s children as it reads, spacing as it was: inline elements give their words, anything else (a
   *  symbol, an embed, an image inside the text) is left out and counted, words and all. */
  const raw = (n: RawNode): string => {
    const out: string[] = [];
    for (const id of kids(n)) {
      const m = nodes.get(id)!;
      if (isText(m)) out.push(typeof m.v === 'string' ? m.v : '');
      else if (!inline(m)) skip(reason(m));
      else if (typeOf(m) === 'LineBreak' || tagOf(m) === 'br') out.push(' ');
      else out.push(raw(m));
    }
    return out.join('');
  };
  const named = (n: RawNode) => {
    const name = nameOf(n);
    return name ? { name } : {};
  };
  const heading = (n: RawNode): WebflowBlock | null => {
    const text = shown(raw(n));
    const level = Number(/^h([1-6])$/.exec(tagOf(n))?.[1] ?? 2) as 1 | 2 | 3 | 4 | 5 | 6;
    return text ? { kind: 'heading', level, text, ...named(n) } : null;
  };
  const paragraph = (n: RawNode, quote = false): WebflowBlock | null => {
    const text = shown(raw(n));
    return text ? { kind: 'paragraph', text, ...(quote ? { tag: 'blockquote' as const } : {}), ...named(n) } : null;
  };
  /** A list's items: its own list items as they are, anything else in an item of its own, as a list holds only items. */
  const items = (n: RawNode): WebflowBlock[] =>
    kids(n).flatMap((id): WebflowBlock[] => {
      const m = nodes.get(id)!;
      if (!isSymbol(m) && (typeOf(m) === 'ListItem' || (!typeOf(m) && tagOf(m) === 'li'))) {
        const inside = blocksIn(m);
        // Kept empty when it was empty in Webflow; not when all it held was left out.
        return inside.length || !kids(m).length
          ? [{ kind: 'container', primitive: 'stack', tag: 'li', ...named(m), children: inside }]
          : [];
      }
      const b = isText(m) || inline(m) ? (paragraphOf([id]) ?? null) : block(m);
      return b ? [{ kind: 'container', primitive: 'stack', tag: 'li', children: [b] }] : [];
    });
  /** A paragraph of the loose text and inline elements `ids` name, or none when they hold no words. */
  const paragraphOf = (ids: string[]): WebflowBlock | undefined => {
    const text = shown(raw({ _id: '', children: ids }));
    return text ? { kind: 'paragraph', text } : undefined;
  };
  /** `n`'s children as blocks: a run of loose text and inline elements between them becomes a paragraph of its own. */
  const blocksIn = (n: RawNode): WebflowBlock[] => {
    const out: WebflowBlock[] = [];
    let run: string[] = [];
    const flush = () => {
      const p = run.length ? paragraphOf(run) : undefined;
      run = [];
      if (p) out.push(p);
    };
    for (const id of kids(n)) {
      const m = nodes.get(id)!;
      if (isText(m) || inline(m)) run.push(id);
      else {
        flush();
        const b = block(m);
        if (b) out.push(b);
      }
    }
    flush();
    return out;
  };
  /**
   * One node as a block, or null when it is left out (counted) or shows nothing. A container keeps its place when it
   * was empty in Webflow, ready to fill, but not when everything it held was left out: that would add an empty box.
   */
  const block = (n: RawNode): WebflowBlock | null => {
    const t = typeOf(n);
    if (isText(n)) return paragraphOf([n._id]) ?? null;
    if (isSymbol(n)) return (void skip('symbol'), null);
    // Rich text's own elements have tags rather than Webflow types.
    const tag = t ? '' : tagOf(n);
    if (t === 'Heading' || /^h[1-6]$/.test(tag)) return heading(n);
    if (t === 'Paragraph' || tag === 'p') return paragraph(n);
    if (t === 'Blockquote' || tag === 'blockquote') return paragraph(n, true);
    if (t === 'List' || tag === 'ul' || tag === 'ol') {
      const list = items(n);
      return list.length || !kids(n).length
        ? { kind: 'container', primitive: 'stack', tag: tagOf(n) === 'ol' ? 'ol' : 'ul', ...named(n), children: list }
        : null;
    }
    if (STACKS.has(t) || ROWS.has(t) || tag === 'div') {
      const children = blocksIn(n);
      if (!children.length && kids(n).length) return null;
      return { kind: 'container', primitive: ROWS.has(t) ? 'row' : 'stack', ...named(n), children };
    }
    return (void skip(reason(n)), null);
  };

  const blocks = roots.flatMap((id) => {
    const b = block(nodes.get(id)!);
    return b ? [b] : [];
  });
  if (tooLong)
    return refuse(
      `The copied Webflow content has more text than a paste can take (${WEBFLOW_LIMITS.text.toLocaleString('en-US')} characters in one text, ${WEBFLOW_LIMITS.allText.toLocaleString('en-US')} in all). Copy a smaller part of the page.`
    );
  // Interactions, counted once each: Interactions 2.0 keeps them as interactions or, in newer copies, as the events that
  // start them (their action lists are what they do, not more of them); classic interactions are listed apart.
  const records = (v: unknown) => (Array.isArray(v) ? v.filter(isObj).length : 0);
  const ix2 = isObj(payload.ix2) ? payload.ix2 : {};
  const ix = Math.max(records(ix2.interactions), records(ix2.events)) + records(payload.ix1);
  if (ix) skipped.interaction = ix;
  if (!blocks.length) {
    const left = skippedText(skipped);
    return refuse(
      `Nothing in the copied Webflow content can be added: only containers, headings and paragraphs come across.${left ? ` ${left}` : ''}`
    );
  }
  const made = blocks.reduce((sum, b) => sum + count(b), 0);
  // The operations it takes, with two more at most for what goes around it: a Stack around several blocks, and a new
  // Section around it on a page or the list item it becomes in a list.
  if (blocks.reduce((sum, b) => sum + operations(b), 2) > WEBFLOW_LIMITS.operations)
    return refuse('The copied Webflow content would make too many elements to paste at once. Copy a smaller part of the page.');
  return { ok: true, blocks, made, skipped };
}

/** How many Builder elements `b` makes, itself and everything inside it. */
const count = (b: WebflowBlock): number => 1 + (b.kind === 'container' ? b.children.reduce((sum, c) => sum + count(c), 0) : 0);
/** How many operations `b` takes to insert: one each, and one more for each tag or Layers name it carries. */
const operations = (b: WebflowBlock): number =>
  1 + (tagOps(b) ? 1 : 0) + (b.name ? 1 : 0) + (b.kind === 'container' ? b.children.reduce((sum, c) => sum + operations(c), 0) : 0);
/** The tag a block's node takes beyond how its kind starts: a heading of another level than h2, a list, a quote. */
const tagOps = (b: WebflowBlock): string | undefined => (b.kind === 'heading' ? (b.level !== 2 ? `h${b.level}` : undefined) : b.tag);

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

/** A heading's text style by its level, where the site declares it: the type scale's styles go down to h4. */
const HEADING_STYLE: Record<number, string> = { 1: 'text.h1', 3: 'text.h3', 4: 'text.h4', 5: 'text.h4', 6: 'text.h4' };

/**
 * The operations that insert `blocks` at `at` as one change, the first a node named `rootId`: the one container when
 * that is all there is, else a Stack holding them, so a paste is always one container to select, move or undo, placed
 * and checked against where it goes as a Stack is (a lone heading among them too). On a page's top level it goes
 * into a new Section, as anything Insert places there does (insertOps). A heading starts in its level's text style
 * when `state` declares that style, and in the heading's own otherwise.
 */
export function webflowOps(state: ProjectState, at: InsertAt, blocks: WebflowBlock[], rootId: string = newId('n')): EditOperation[] {
  let root: WebflowBlock =
    blocks.length === 1 && blocks[0].kind === 'container' ? blocks[0] : { kind: 'container', primitive: 'stack', children: blocks };
  // Put into a list, it is one of the list's items: itself, or an item holding it when it has a tag of its own.
  const holder = at.parentId ? treeFor(state, at.owner)?.nodes : undefined;
  const parent = holder && at.parentId && Object.hasOwn(holder, at.parentId) ? holder[at.parentId] : undefined;
  if (parent?.kind === 'element' && (parent.tag === 'ul' || parent.tag === 'ol') && root.kind === 'container')
    root = root.tag ? { kind: 'container', primitive: 'stack', tag: 'li', children: [root] } : { ...root, tag: 'li' };
  const owner = at.owner;
  // A text style the site declares as one, which a heading can start in.
  const declared = new Set(
    declaredTokens(state)
      .filter((t) => t.group === 'text')
      .map((t) => t.id)
  );
  const start = (b: WebflowBlock) => {
    if (b.kind === 'container') return { primitive: b.primitive };
    if (b.kind === 'paragraph') return { primitive: 'paragraph' as const, text: b.text };
    const style = Object.hasOwn(HEADING_STYLE, b.level) ? HEADING_STYLE[b.level] : undefined;
    return {
      primitive: 'heading' as const,
      text: b.text,
      ...(style && declared.has(style) ? { startStyles: { base: { textStyle: { token: style } as StyleValue } } } : {})
    };
  };
  /** The tag and Layers name a block's node takes beyond how its kind starts. */
  const finish = (b: WebflowBlock, id: string): EditOperation[] => {
    const tag = tagOps(b);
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
          return [{ type: 'node.insert' as const, newNodeId: cid, owner, parentId: id, ...start(c) }, ...finish(c, cid), ...inside(c, cid)];
        });
  const { startStyles, ...spec } = start(root) as ReturnType<typeof start> & { startStyles?: Record<string, Record<string, StyleValue>> };
  const first = insertOps(at, spec, 'element', rootId).map((op) =>
    op.type === 'node.insert' && op.newNodeId === rootId && startStyles ? { ...op, startStyles } : op
  );
  return [...first, ...finish(root, rootId), ...inside(root, rootId)];
}
