/**
 * A section copied in Webflow's Designer, made into Builder elements (#5385). Designer puts what it copies on the
 * clipboard as `@webflow/XscpData`: a flat list of nodes that name their children by ID, with the classes' CSS and
 * the interactions beside them. What a site can show as it is, containers, headings and paragraphs, becomes editable
 * Builder elements; everything else (embeds, symbols, images, forms, interactions) is left out and counted, so Insert
 * can say what it left out. The payload is checked whole before anything is made: every child it names must be one
 * of its nodes, held by one parent only, with no loops and no deeper nesting than a page could hold.
 *
 * Each element keeps the base styles of its class that Builder has controls for (#5389, engine/webflow-styles), and an
 * image, or a container's background picture, is kept by its address: the paste brings those pictures into Assets
 * first, through the checks any picture from the web has, and places each by the asset it became (`placeWebflowImages`).
 *
 * Pure: reading and planning only. Insert commits the operations as one change (lib/webflow-paste), and the canvas
 * paste (#5387) builds on the same reading.
 */
import type { EditOperation } from '@shared/ops';
import type { BackgroundImageLayer, ProjectState, RichText, StyleValue } from '@shared/types';
import { newId } from '@shared/ids';
import { insertOps, type InsertAt } from '@shared/insert-ops';
import { TEXT_LIMITS } from '@shared/text-limits';
import { linkFromTarget, type RichPages } from '@shared/richtext';
import { blocksFromDom, type RichDomNode } from '@shared/richtext-tree';
import { declaredTokens } from '@engine/tokens';
import { findParent, getTree } from '@engine/tree';
import { insertsInList } from '@engine/semantic-tags';
import { checkedStyleValue } from '@engine/apply-nodes';
import {
  stylesFor,
  webflowLook,
  type WebflowBackground,
  type WebflowFlex,
  type WebflowLook,
  type WebflowStyleKind
} from '@engine/webflow-styles';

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

/** Why a payload larger than its characters allow isn't pasted. */
export const WEBFLOW_TOO_LARGE = 'The copied Webflow content is too large to paste. Copy a smaller part of the page.';
/**
 * The stamp of a system clipboard that couldn't be read, or didn't answer in time, for ⌘V on the canvas (#5387): never a
 * payload's stamp (those are hex). A Copy in the editor that took it stays the newer copy, as ⌘V had it before.
 */
export const WEBFLOW_UNREAD = 'unread';

/** The base styles of an element's class that its kind takes, by Builder style ID (engine/webflow-styles). */
type Styled = { styles?: Record<string, StyleValue> };

/**
 * What a converted section holds: containers (a Stack, a Row, or a list or list item) with headings, paragraphs and
 * images, each with its class's styles. An image, and a container's background picture, name their picture by its
 * address until the paste has it in Assets, and by its asset after (`placeWebflowImages`).
 */
export type WebflowBlock =
  | ({
      kind: 'container';
      primitive: 'stack' | 'row';
      /** A list or list item; or, pasted as HTML (#5512), the section it was. */
      tag?: 'ul' | 'ol' | 'li' | 'section' | 'header' | 'footer' | 'nav' | 'figure' | 'blockquote';
      name?: string;
      children: WebflowBlock[];
      background?: WebflowBackground & { assetId?: string };
      /** Everything it held was left out: it stays for its background picture alone. */
      emptied?: true;
    } & Styled)
  | ({ kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string; name?: string } & Styled)
  /** `rich` (pasted as HTML, #5512): its words with the links and marks they had, as rich text; `text`, its words alone. */
  | ({ kind: 'paragraph'; text: string; tag?: 'blockquote' | 'figcaption'; rich?: RichDomNode[]; name?: string } & Styled)
  /** An image with no `url` (pasted as HTML, #5512) comes in empty, for the author to pick its picture. */
  | ({
      kind: 'image';
      url?: string;
      /** Pasted as HTML: the address on this site it showed its picture at, which may be one of the project's own. */
      src?: string;
      alt: string;
      decorative?: true;
      name?: string;
      assetId?: string;
    } & Styled)
  /** Pasted as HTML (#5512): a button, going to the address `href` names when it has one, and a rule. */
  | ({ kind: 'button'; label: string; href?: string; newTab?: boolean; appearance?: 'link'; name?: string } & Styled)
  | ({ kind: 'divider'; name?: string } & Styled);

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
/**
 * How Webflow's own flex layouts place their children before a class says otherwise: at the start, an H Flex's on one
 * line. A Row in Builder starts centred and wrapping, so an H Flex says so; a class's own alignment or wrap wins.
 */
const FLEX_LAYOUTS: Record<string, Record<string, StyleValue>> = {
  HFlex: { align: 'start', wrap: false },
  VFlex: { align: 'start' }
};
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
/** The alt text Designer writes for an image marked decorative, and for one that takes its asset's description. */
const DECORATIVE = '__wf_reserved_decorative';
const RESERVED = /^__wf_reserved_/;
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
    if (input.length > WEBFLOW_LIMITS.chars) return refuse(WEBFLOW_TOO_LARGE);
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

  // Class names by style ID, for naming the containers in Layers as they were in Webflow, and the base classes' styles.
  const classNames = new Map<string, string>();
  const baseStyles = new Map<string, string>();
  if (Array.isArray(payload.styles))
    for (const s of payload.styles) {
      if (!isObj(s) || typeof s._id !== 'string') continue;
      if (typeof s.name === 'string' && s.name.trim()) classNames.set(s._id, s.name.trim());
      // A combo class (`comb: "&"`) adds to the class before it, which stays out of scope: only a base class styles.
      if (typeof s.styleLess === 'string' && (s.comb === undefined || s.comb === '')) baseStyles.set(s._id, s.styleLess);
    }
  // The site's pictures by asset ID: their addresses, for an image or background that names its picture by asset.
  const assetUrls = new Map<string, string>();
  if (Array.isArray(payload.assets))
    for (const a of payload.assets)
      if (isObj(a) && typeof a._id === 'string' && typeof a.cdnUrl === 'string' && /^https?:\/\//i.test(a.cdnUrl.trim()))
        assetUrls.set(a._id, a.cdnUrl.trim());
  const looks = new Map<string, WebflowLook>();
  /** The styles of `n`'s base class (the first of its classes that is one), read as an element of its type has them. */
  const lookOf = (n: RawNode): WebflowLook | undefined => {
    const id = Array.isArray(n.classes) ? n.classes.find((c): c is string => typeof c === 'string' && baseStyles.has(c)) : undefined;
    if (id === undefined) return undefined;
    const t = typeOf(n);
    const flex: WebflowFlex | undefined = t === 'HFlex' ? 'row' : t === 'VFlex' ? 'column' : undefined;
    const key = `${flex ?? ''}:${id}`;
    if (!looks.has(key))
      looks.set(
        key,
        webflowLook(baseStyles.get(id)!, (asset) => assetUrls.get(asset), flex)
      );
    return looks.get(key);
  };
  const styled = (n: RawNode, kind: WebflowStyleKind): Styled => {
    const t = typeOf(n);
    const own = kind === 'element' && Object.hasOwn(FLEX_LAYOUTS, t) ? FLEX_LAYOUTS[t] : {};
    const styles = stylesFor(kind, { ...own, ...lookOf(n)?.styles });
    return Object.keys(styles).length ? { styles } : {};
  };
  /** An Image's picture: the address it shows, or its asset's, by the asset ID Designer gives it. */
  const imageUrl = (n: RawNode): string | undefined => {
    const data = isObj(n.data) ? n.data : {};
    const attr = isObj(data.attr) ? data.attr : {};
    const src = typeof attr.src === 'string' ? attr.src.trim() : '';
    if (/^https?:\/\//i.test(src)) return src;
    const img = isObj(data.img) ? data.img : {};
    return typeof img.id === 'string' ? assetUrls.get(img.id) : undefined;
  };
  /** The name of `n`'s base class, as Navigator leads with it; else of its first class with a name. */
  const nameOf = (n: RawNode): string | undefined => {
    const hasName = (c: unknown): c is string => typeof c === 'string' && classNames.has(c);
    const first = Array.isArray(n.classes)
      ? (n.classes.find((c) => hasName(c) && baseStyles.has(c)) ?? n.classes.find(hasName))
      : undefined;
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
    if (IMAGES.has(t) || (!t && tagOf(n) === 'img')) return 'image';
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
    return text ? { kind: 'heading', level, text, ...named(n), ...styled(n, 'text') } : null;
  };
  const paragraph = (n: RawNode, quote = false): WebflowBlock | null => {
    const text = shown(raw(n));
    return text ? { kind: 'paragraph', text, ...(quote ? { tag: 'blockquote' as const } : {}), ...named(n), ...styled(n, 'text') } : null;
  };
  /** An Image, by its picture's address and its alt text; left out (counted) when it names no picture on the web. */
  const image = (n: RawNode): WebflowBlock | null => {
    const url = imageUrl(n);
    if (!url) return (void skip('image'), null);
    const attr = isObj(n.data) && isObj(n.data.attr) ? n.data.attr : {};
    const said = typeof attr.alt === 'string' ? oneLine(attr.alt) : '';
    // Alt text longer than an image's can be is left for the author to write again, rather than cut short.
    const alt = RESERVED.test(said) || said.length > TEXT_LIMITS.imageAlt ? '' : said;
    return { kind: 'image', url, alt, ...(said === DECORATIVE ? { decorative: true as const } : {}), ...named(n), ...styled(n, 'image') };
  };
  /** A container's styles and background picture, from its class; a picture it names that the copy can't give, counted. */
  const boxed = (n: RawNode) => {
    const look = lookOf(n);
    if (look?.lostPicture) skip('image');
    return { ...styled(n, 'element'), ...(look?.background ? { background: look.background } : {}) };
  };
  /** A list's items: its own list items as they are, anything else in an item of its own, as a list holds only items. */
  const items = (n: RawNode): WebflowBlock[] =>
    kids(n).flatMap((id): WebflowBlock[] => {
      const m = nodes.get(id)!;
      if (!isSymbol(m) && (typeOf(m) === 'ListItem' || (!typeOf(m) && tagOf(m) === 'li'))) {
        const inside = blocksIn(m);
        // Kept empty when it was empty in Webflow; not when all it held was left out.
        return inside.length || !kids(m).length
          ? [{ kind: 'container', primitive: 'stack', tag: 'li', ...named(m), ...boxed(m), children: inside }]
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
   * was empty in Webflow, ready to fill, but not when everything it held was left out (that would add an empty box),
   * unless it shows a picture of its own.
   */
  const block = (n: RawNode): WebflowBlock | null => {
    const t = typeOf(n);
    if (isText(n)) return paragraphOf([n._id]) ?? null;
    if (isSymbol(n)) return (void skip('symbol'), null);
    // Rich text's own elements have tags rather than Webflow types.
    const tag = t ? '' : tagOf(n);
    if (t === 'Heading' || /^h[1-6]$/.test(tag)) return heading(n);
    if (t === 'Paragraph' || tag === 'p' || tag === 'figcaption') return paragraph(n);
    if (t === 'Blockquote' || tag === 'blockquote') return paragraph(n, true);
    if (IMAGES.has(t) || tag === 'img') return image(n);
    if (t === 'List' || tag === 'ul' || tag === 'ol') {
      const list = items(n);
      return list.length || !kids(n).length
        ? { kind: 'container', primitive: 'stack', tag: tagOf(n) === 'ol' ? 'ol' : 'ul', ...named(n), ...boxed(n), children: list }
        : null;
    }
    // Rich text's pictures are figures: the picture, in a div, and its caption. An empty one is a picture lost.
    if (tag === 'figure') {
      const children = blocksIn(n);
      if (children.length) return { kind: 'container', primitive: 'stack', ...named(n), ...boxed(n), children };
      if (!kids(n).length) skip('image');
      return null;
    }
    if (STACKS.has(t) || ROWS.has(t) || tag === 'div') {
      const children = blocksIn(n);
      const box = boxed(n);
      if (!children.length && kids(n).length && !box.background) return null;
      return {
        kind: 'container',
        primitive: ROWS.has(t) ? 'row' : 'stack',
        ...named(n),
        ...box,
        ...(!children.length && kids(n).length ? { emptied: true as const } : {}),
        children
      };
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
      `Nothing in the copied Webflow content can be added: only containers, headings, paragraphs and images come across.${left ? ` ${left}` : ''}`
    );
  }
  const made = blocks.reduce((sum, b) => sum + blockCount(b), 0);
  // The operations it takes, with two more at most for what goes around it: a Stack around several blocks, and a new
  // Section around it on a page or the list item it becomes in a list.
  if (blocks.reduce((sum, b) => sum + blockOperations(b), 2) > WEBFLOW_LIMITS.operations)
    return refuse('The copied Webflow content would make too many elements to paste at once. Copy a smaller part of the page.');
  return { ok: true, blocks, made, skipped };
}

/** How many Builder elements `b` makes, itself and everything inside it. */
export const blockCount = (b: WebflowBlock): number =>
  1 + (b.kind === 'container' ? b.children.reduce((sum, c) => sum + blockCount(c), 0) : 0);
/**
 * How many operations `b` takes to insert: one each, one more for each tag or Layers name it carries, one more for an
 * image's picture, and one more for where a button goes. Its styles go in with it.
 */
export const blockOperations = (b: WebflowBlock): number =>
  1 +
  (tagOps(b) ? 1 : 0) +
  (b.name ? 1 : 0) +
  (b.kind === 'image' ? 1 : 0) +
  (b.kind === 'button' ? (b.href ? 1 : 0) + (b.appearance ? 1 : 0) : 0) +
  (b.kind === 'paragraph' && b.rich ? 1 : 0) +
  (b.kind === 'container' ? b.children.reduce((sum, c) => sum + blockOperations(c), 0) : 0);
/** The tag a block's node takes beyond how its kind starts: a heading of another level than h2, a list, a quote, a section. */
const tagOps = (b: WebflowBlock): string | undefined =>
  b.kind === 'heading' ? (b.level !== 2 ? `h${b.level}` : undefined) : b.kind === 'container' || b.kind === 'paragraph' ? b.tag : undefined;

/** Every picture `blocks` show, images and backgrounds, by address: each once, in the order they come. */
export function webflowImages(blocks: WebflowBlock[]): string[] {
  const out = new Set<string>();
  const walk = (b: WebflowBlock) => {
    if (b.kind === 'image' && b.url) out.add(b.url);
    if (b.kind !== 'container') return;
    if (b.background) out.add(b.background.url);
    b.children.forEach(walk);
  };
  blocks.forEach(walk);
  return [...out];
}

/**
 * `blocks` with each picture named by the asset `assetOf` says its address became, and how many pictures had none: an
 * image without one is left out, with a container that held nothing else and has no picture of its own, and a
 * background without one is dropped from its container, which keeps its colour and the rest of its styles. A container
 * empty in Webflow stays.
 */
export function placeWebflowImages(
  blocks: WebflowBlock[],
  assetOf: (url: string) => string | undefined
): { blocks: WebflowBlock[]; missing: number } {
  let missing = 0;
  const place = (b: WebflowBlock): WebflowBlock | null => {
    // An empty image (pasted as HTML) stays empty.
    if (b.kind === 'image' && !b.url) return b;
    if (b.kind === 'image') {
      const assetId = assetOf(b.url!);
      if (!assetId) return (missing++, null);
      return { ...b, assetId };
    }
    if (b.kind !== 'container') return b;
    const children = b.children.flatMap((c) => {
      const p = place(c);
      return p ? [p] : [];
    });
    const { background, ...rest } = b;
    const assetId = background && assetOf(background.url);
    if (background && !assetId) missing++;
    // Emptied by what was left out, it goes too, unless it still shows its own picture.
    if ((b.children.length || b.emptied) && !children.length && !assetId) return null;
    return { ...rest, children, ...(background && assetId ? { background: { ...background, assetId } } : {}) };
  };
  const out = blocks.flatMap((b) => {
    const p = place(b);
    return p ? [p] : [];
  });
  return { blocks: out, missing };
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

/** A heading's text style by its level, where the site declares it: the type scale's styles go down to h4. */
const HEADING_STYLE: Record<number, string> = { 1: 'text.h1', 3: 'text.h3', 4: 'text.h4', 5: 'text.h4', 6: 'text.h4' };

/**
 * The operations that insert `blocks` at `at` as one change, the first a node named `rootId`: the one container when
 * that is all there is, else a Stack holding them, so a paste is always one container to select, move or undo, placed
 * and checked against where it goes as a Stack is (a lone heading among them too). On a page's top level it goes
 * into a new Section, as anything Insert places there does (insertOps). A heading starts in its level's text style
 * when `state` declares that style, and in the heading's own otherwise. Each element starts with its class's styles
 * (part of how it starts, so they read as its own and change like any other), each one `state` would refuse left
 * out; an image shows the library image `placeWebflowImages` named, and one without a picture in the library is left
 * out, as is a background picture.
 */
export function webflowOps(state: ProjectState, at: InsertAt, blocks: WebflowBlock[], rootId: string = newId('n')): EditOperation[] {
  let root: WebflowBlock =
    blocks.length === 1 && blocks[0].kind === 'container' ? blocks[0] : { kind: 'container', primitive: 'stack', children: blocks };
  // Put into a list (a selected one, or a component's slot that renders in one), it is one of the list's items: itself, or an item holding it when it has a tag of its own.
  if (at.parentId && insertsInList(state, at.owner, at.parentId, at.slot) && root.kind === 'container')
    root = root.tag ? { kind: 'container', primitive: 'stack', tag: 'li', children: [root] } : { ...root, tag: 'li' };
  const owner = at.owner;
  // The project's pages, which a button's address can name by their own.
  const pages: RichPages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));
  // A text style the site declares as one, which a heading can start in.
  const declared = new Set(
    declaredTokens(state)
      .filter((t) => t.group === 'text')
      .map((t) => t.id)
  );
  /** Styles as the project takes them, each checked as the Inspector's are: one it would refuse is left out. */
  const checked = (styles: Record<string, StyleValue>): Record<string, StyleValue> => {
    const out: Record<string, StyleValue> = {};
    for (const [prop, value] of Object.entries(styles)) {
      try {
        out[prop] = checkedStyleValue(state, prop, value);
      } catch {
        // Not one this project takes (a colour it can't read, say): the element comes without it.
      }
    }
    return out;
  };
  /** A library image by `assetId`, which a picture is shown by. */
  const isImage = (assetId: string | undefined): assetId is string =>
    !!assetId && Object.hasOwn(state.assets.assets, assetId) && state.assets.assets[assetId].kind === 'image';
  /** A container's background picture as its one layer, once the picture is in the library. */
  const layerOf = (b: Extract<WebflowBlock, { kind: 'container' }>): Record<string, StyleValue> => {
    const bg = b.background;
    if (!bg || !isImage(bg.assetId)) return {};
    const layer: BackgroundImageLayer = {
      type: 'image',
      assetId: bg.assetId,
      ...(bg.size ? { size: bg.size } : {}),
      ...(bg.repeat ? { repeat: bg.repeat } : {}),
      ...(bg.position ? { position: bg.position } : {})
    };
    return { backgroundImage: { layers: [layer] } };
  };
  /** A rich paragraph's words with their links and marks (a link the project can't take keeps its words), once each. */
  const richOf = new Map<WebflowBlock, RichText | null>();
  const rich = (b: WebflowBlock): RichText | null => {
    if (b.kind !== 'paragraph' || !b.rich) return null;
    if (!richOf.has(b)) {
      const read = blocksFromDom(b.rich, pages).blocks;
      richOf.set(b, read.length ? read : null);
    }
    return richOf.get(b)!;
  };
  /** How a block's node starts: its kind, its text, and its styles (a heading's level's text style first). */
  const start = (b: WebflowBlock) => {
    const own = b.kind === 'container' ? { ...b.styles, ...layerOf(b) } : { ...b.styles };
    const level = b.kind === 'heading' && Object.hasOwn(HEADING_STYLE, b.level) ? HEADING_STYLE[b.level] : undefined;
    const base = checked({ ...(level && declared.has(level) ? { textStyle: { token: level } } : {}), ...own });
    const startStyles = Object.keys(base).length ? { startStyles: { base } } : {};
    if (b.kind === 'container') return { primitive: b.primitive, ...startStyles };
    // Rich text starts empty and takes its words as they were read: its words alone would be read as Markdown.
    if (b.kind === 'paragraph' && rich(b)) return { primitive: 'richtext' as const, text: '', ...startStyles };
    if (b.kind === 'paragraph') return { primitive: 'paragraph' as const, text: b.text, ...startStyles };
    if (b.kind === 'image') return { primitive: 'image' as const, ...startStyles };
    if (b.kind === 'button') return { primitive: 'button' as const, text: b.label, ...startStyles };
    if (b.kind === 'divider') return { primitive: 'divider' as const, ...startStyles };
    return { primitive: 'heading' as const, text: b.text, ...startStyles };
  };
  /**
   * The tag, picture, destination, look and Layers name a block's node takes beyond how its kind starts. `landmark`: it
   * goes inside a header or footer, so a header or footer of its own is a plain container.
   */
  const finish = (b: WebflowBlock, id: string, landmark: boolean): EditOperation[] => {
    const own = tagOps(b);
    const tag = landmark && (own === 'header' || own === 'footer') ? undefined : own;
    const link = b.kind === 'button' && b.href ? linkFromTarget(b.href, pages, b.newTab) : null;
    const text = rich(b);
    // A picture pasted as HTML is the library's own when the paste found it there; otherwise it comes in empty.
    const picture = b.kind === 'image' ? (b.url ? b.assetId! : isImage(b.assetId) ? b.assetId : null) : null;
    return [
      ...(text ? [{ type: 'node.setContent' as const, owner, nodeId: id, field: 'text' as const, value: text }] : []),
      ...(tag ? [{ type: 'node.setContent' as const, owner, nodeId: id, field: 'tag' as const, value: tag }] : []),
      ...(b.kind === 'image'
        ? [
            {
              type: 'node.setContent' as const,
              owner,
              nodeId: id,
              field: 'image' as const,
              value: { assetId: picture, alt: b.alt, ...(b.decorative ? { decorative: true } : {}) }
            }
          ]
        : []),
      // A destination the project can't take (another site's relative address) leaves the button going nowhere.
      ...(link ? [{ type: 'node.setContent' as const, owner, nodeId: id, field: 'link' as const, value: link }] : []),
      ...(b.kind === 'button' && b.appearance
        ? [{ type: 'node.setContent' as const, owner, nodeId: id, field: 'appearance' as const, value: b.appearance }]
        : []),
      ...(b.name ? [{ type: 'node.rename' as const, owner, nodeId: id, name: b.name }] : [])
    ];
  };
  const isLandmark = (b: WebflowBlock) => b.kind === 'container' && (b.tag === 'header' || b.tag === 'footer');
  const inside = (b: WebflowBlock, id: string, landmark: boolean): EditOperation[] =>
    b.kind !== 'container'
      ? []
      : b.children.flatMap((c) => {
          // An image whose picture isn't in the library (not brought in, or gone since) is left out; one pasted as HTML
          // names no picture, and comes in empty.
          if (c.kind === 'image' && c.url && !isImage(c.assetId)) return [];
          const cid = newId('n');
          return [
            { type: 'node.insert' as const, newNodeId: cid, owner, parentId: id, ...start(c) },
            ...finish(c, cid, landmark),
            ...inside(c, cid, landmark || isLandmark(c))
          ];
        });
  // Whether it goes inside a header or footer already, or may: in a component's slot or the site's header, footer or a
  // component's design, whose outside renders somewhere this tree doesn't say.
  let landmark = !!at.slot || (owner.kind !== 'page' && owner.kind !== 'template' && owner.kind !== 'archive');
  try {
    const tree = getTree(state, owner);
    const seen = new Set<string>();
    for (let id = at.parentId ?? null; id && !landmark && !seen.has(id); id = findParent(tree, id)?.parentId ?? null) {
      seen.add(id);
      const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
      if (node?.kind === 'instance' || (node?.kind === 'element' && (node.tag === 'header' || node.tag === 'footer'))) landmark = true;
    }
  } catch {
    // Where it goes is checked again as it is inserted.
  }
  const { startStyles, ...spec } = start(root) as ReturnType<typeof start> & { startStyles?: Record<string, Record<string, StyleValue>> };
  const first = insertOps(at, spec, 'element', rootId).map((op) =>
    op.type === 'node.insert' && op.newNodeId === rootId && startStyles ? { ...op, startStyles } : op
  );
  return [...first, ...finish(root, rootId, landmark), ...inside(root, rootId, landmark || isLandmark(root))];
}
