/**
 * Rich text read from a tree of elements: the small, plain copy of an editable element the canvas and the Posts
 * writer send (see RichDomNode), or the tree an imported post's HTML is read into. No DOM is needed, so the editor's
 * main process reads imports with the same rules the editor applies to what is typed.
 */
import type { LinkValue, RichBlock, RichListBlock, RichSpan, RichText, RichTextBlock } from './types';
import {
  cleanBlocks,
  codeLang,
  DOCUMENT_LINK_PREFIX,
  documentMode,
  HEADING_ID_RE,
  isListStart,
  linkFromTarget,
  mergeLists,
  spanRuns,
  takesHeadingId,
  type RichIndexes,
  type RichPages,
  type RichRoutes
} from './richtext';
import { withCount } from './link-count';

/** A text node, or an element by tag name with its children. `b` and `i` carry an inline style's bold or
 *  italic (true) or its explicit removal (false), as the browser's own commands can leave them. `check` marks a
 *  check list, `start` the number a numbered list says it begins at, `href`, `newTab`, `rel` (its authored
 *  relationships, see LINK_RELS) and `event` (how its clicks are
 *  counted, as LINK_EVENT_ATTR says it: a name, or empty for its words) a link, `lang` a block of code's language (on
 *  its `pre`, or the `code` directly inside it). */
export type RichDomNode =
  | string
  | {
      tag: string;
      b?: boolean;
      i?: boolean;
      check?: boolean;
      start?: number;
      href?: string;
      newTab?: boolean;
      /** A library file link that opens its file rather than downloading it (LinkValue.open). */
      open?: boolean;
      rel?: string[];
      event?: string;
      /**
       * Whether a link to a library file had a `download` attribute, said only by a reader of a real anchor (a page's
       * rendered text, an imported post's HTML): with it the file downloads, without it the file opens (#6192).
       */
      download?: boolean;
      image?: RichDomImage;
      lang?: string;
      /**
       * The element's own ID, kept on a section heading only where the reader asks for it (see ArticleRead.sectionId). On
       * a `span`, in an article, the place its words begin, which links go to (see RichSpan.id).
       */
      id?: string;
      children: RichDomNode[];
    };
/** A picture placed in an article's text (the Posts writer's figures): read only in article mode. */
export interface RichDomImage {
  assetId: string;
  alt: string;
  caption?: string;
  decorative?: boolean;
}

/**
 * How the Posts writer reads its text: section headings (h2), pictures, code, tables, rules and lists inside lists are an
 * article's, and links can go to entries.
 */
export interface ArticleRead {
  link: (href: string, newTab: boolean, rel: string[]) => LinkValue | null;
  /** Told of each top heading (h1) of the text, none in a list or a table, as it is read: the type its blocks are given until the reader, which made it, changes it back. */
  topHeading?: () => string;
  /**
   * Told of each section heading (h2) with an ID of its own, none in a list or a table, as it is read: the type its block
   * is given until the reader, which made it, changes it back (#5967).
   */
  sectionId?: (id: string) => string;
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer']);
/** Elements that end a line of a block of code, as a browser shows them inside one. */
export const CODE_LINES = new Set(['div', 'p', 'li', 'tr']);

/** A block of code's text: its words exactly as written, a `<br>` or a line of its own (a typed `<div>`) a new line. */
function preText(nodes: RichDomNode[]): string {
  let out = '';
  const walk = (n: RichDomNode) => {
    if (typeof n === 'string') return void (out += n);
    const tag = n.tag.toLowerCase();
    if (tag === 'br') return void (out += '\n');
    const line = CODE_LINES.has(tag);
    if (line && out && !out.endsWith('\n')) out += '\n';
    n.children.forEach(walk);
    if (line && !out.endsWith('\n')) out += '\n';
  };
  nodes.forEach(walk);
  return out;
}

/** A table's rows, each its cells, as written: rows inside its head, body and foot sections included, a nested table's not. */
function tableRows(table: Exclude<RichDomNode, string>): Array<{ head: boolean; cells: Array<Exclude<RichDomNode, string>> }> {
  const rows: Array<{ head: boolean; cells: Array<Exclude<RichDomNode, string>> }> = [];
  const walk = (n: RichDomNode, inHead: boolean) => {
    if (typeof n === 'string') return;
    const tag = n.tag.toLowerCase();
    if (tag === 'tr') {
      const cells = n.children.filter(
        (c): c is Exclude<RichDomNode, string> => typeof c !== 'string' && (c.tag.toLowerCase() === 'td' || c.tag.toLowerCase() === 'th')
      );
      rows.push({ head: inHead || (cells.length > 0 && cells.every((c) => c.tag.toLowerCase() === 'th')), cells });
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') n.children.forEach((c) => walk(c, tag === 'thead'));
  };
  table.children.forEach((c) => walk(c, false));
  return rows;
}
const TEXT_BLOCKS_ON_PAGE: Record<string, RichTextBlock['type']> = {
  h1: 'h3',
  h2: 'h3',
  h3: 'h3',
  h4: 'h4',
  h5: 'h4',
  h6: 'h4',
  blockquote: 'blockquote'
};
/** In an article, a section heading stays one: the title above it is the page's h1. */
const ARTICLE_BLOCK: Record<string, RichTextBlock['type']> = { ...TEXT_BLOCKS_ON_PAGE, h1: 'h2', h2: 'h2' };

/**
 * A picture inside an item's list comes after that list, and parts the numbered list around it: its items after the
 * picture say the number they go on from, where nothing before them does any more.
 */
function countOn(blocks: RichBlock[], lists: Iterable<RichListBlock[]>): void {
  let parted = 0;
  const partsBefore = new Map<RichBlock, number>();
  for (const b of blocks) partsBefore.set(b, 'items' in b ? parted : ++parted);
  for (const all of lists) {
    if (all[0].type !== 'ol') continue;
    let next = all[0].start ?? 1;
    let picture = false;
    all.forEach((b, k) => {
      picture ||= k > 0 && partsBefore.get(b) !== partsBefore.get(all[k - 1]);
      // A block with no items goes, and the next one has the number.
      if (picture && b.items.length) {
        if (isListStart(next)) b.start = next;
        picture = false;
      }
      next += b.items.length;
    });
  }
}

/**
 * The blocks the edited element now holds. `droppedLinks` counts links whose destination cannot be stored; their
 * words stay as plain text.
 */
export function blocksFromDom(
  nodes: RichDomNode[],
  pages: RichPages,
  article?: ArticleRead,
  indexes?: RichIndexes,
  routes?: RichRoutes
): { blocks: RichText; droppedLinks: number } {
  const TEXT_BLOCK = article ? ARTICLE_BLOCK : TEXT_BLOCKS_ON_PAGE;
  const blocks: RichBlock[] = [];
  let run: RichSpan[] = [];
  let list: RichListBlock | null = null;
  /** Reading a table's caption, whose headings are none of the text's. */
  let inCaption = false;
  /** Whether the list item being read has put an item in its list yet. */
  let itemPut = false;
  /** The words the list item being read has so far: its further paragraphs, and words after a picture in it, go on in them. */
  let own: RichSpan[] | null = null;
  let inItem = false;
  /** Words of a list item after a list inside it: they go on in that item's own words, after a line break. */
  let after: RichSpan[] | null = null;
  /** The blocks each list at a level is in, in order, where lists inside its items part it. */
  const parts = new Map<RichListBlock, RichListBlock[]>();
  let type: RichTextBlock['type'] = 'p';
  /** The ID of the heading being read, which its block keeps (see RichTextBlock.id, #6258). */
  let headingId: string | undefined;
  /** A place links go to whose words are still to come: an empty anchor's are the next (see RichSpan.id, #6187). */
  let place: string | undefined;
  let droppedLinks = 0;
  /** The breaks read from <br>: the last one in a block shows no line (see flush). */
  const brs = new WeakSet<RichSpan>();
  /** Runs of text that show something: words, or a non-breaking space (which a page never collapses). */
  const shown = new WeakSet<RichSpan>();
  const flush = () => {
    // A <br> that ends a block shows nothing: it is the browser's own, holding the caret on the empty line after a
    // Shift+Enter, or the one the page adds after a block that ends with a break (RichText.svelte). Only the
    // breaks before it are the writer's.
    let last = run.length - 1;
    while (last >= 0 && !brs.has(run[last]) && !shown.has(run[last])) last--;
    if (last >= 0 && brs.has(run[last])) run.splice(last, 1);
    if (run.some((s) => s.text.trim())) {
      // One span at a time: a run can hold more spans than one call takes as arguments.
      const words = after ?? own;
      if (list && words) {
        if (words.length) words.push({ text: '\n' });
        for (const s of run) words.push(s);
      } else if (list) {
        list.items.push(run);
        itemPut = true;
        if (inItem) own = run;
      } else blocks.push({ type, spans: run, ...(headingId ? { id: headingId } : {}) });
    }
    run = [];
  };
  /** A cell's words as one run: its blocks' lines one after another, a line break between them. */
  const cellRun = (cell: Exclude<RichDomNode, string>): RichSpan[] => {
    const read = blocksFromDom(cell.children, pages, article && { link: article.link }, indexes, routes);
    droppedLinks += read.droppedLinks;
    const out: RichSpan[] = [];
    for (const r of read.blocks.flatMap(spanRuns)) {
      if (out.length) out.push({ text: '\n' });
      for (const s of r) out.push(s);
    }
    if (place && out.length) {
      out.unshift({ text: '', id: place });
      place = undefined;
    }
    return out;
  };
  const walk = (n: RichDomNode, marks: Omit<RichSpan, 'text'>) => {
    if (typeof n === 'string') {
      // Whitespace in the text itself (a line feed in pasted or source markup) collapses, as the page shows it: only
      // a <br> is a line break. Browsers type non-breaking spaces into editable text wherever a plain space would
      // collapse.
      const text = { text: n.replace(/[ \t\r\n\f]+/g, ' ').replace(/\u00a0/g, ' '), ...marks };
      if (/[^ \t\r\n\f]/.test(n)) shown.add(text);
      if (place && /\S/.test(n)) {
        run.push({ text: '', id: place });
        place = undefined;
      }
      run.push(text);
      return;
    }
    const tag = n.tag.toLowerCase();
    // A line break inside the block (Shift+Enter), not a new paragraph.
    if (tag === 'br') {
      const br = { text: '\n', ...marks };
      brs.add(br);
      run.push(br);
      return;
    }
    // The nearest to the words is theirs: a note's own ID, rather than that of the list it begins.
    if (article && tag === 'span' && n.id && HEADING_ID_RE.test(n.id)) place = n.id;
    const inner = { ...marks };
    const strong = tag === 'strong' || tag === 'b' ? true : (n.b ?? marks.strong);
    const em = tag === 'em' || tag === 'i' ? true : (n.i ?? marks.em);
    if (strong) inner.strong = true;
    else delete inner.strong;
    if (em) inner.em = true;
    else delete inner.em;
    // Code within a line, in an article.
    if (article && (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt')) inner.code = true;
    // A block of code, a rule and a table, in an article: each ends the block before it.
    if (article && tag === 'pre' && !list) {
      flush();
      const inner = n.children.find((c): c is Exclude<RichDomNode, string> => typeof c !== 'string' && c.tag.toLowerCase() === 'code');
      const lang = codeLang(inner?.lang) ?? codeLang(n.lang);
      // Code and a picture have no place for a link to go to: one before them is never the words' after them.
      place = undefined;
      blocks.push({ type: 'pre', spans: [{ text: preText(n.children) }], ...(lang ? { lang } : {}) });
      return;
    }
    if (article && tag === 'hr' && !list) {
      flush();
      blocks.push({ type: 'hr' });
      return;
    }
    if (article && tag === 'table' && !list) {
      flush();
      // Its caption reads before it, as words of their own.
      for (const c of n.children)
        if (typeof c !== 'string' && c.tag.toLowerCase() === 'caption') {
          const was = inCaption;
          inCaption = true;
          walk({ tag: 'p', children: c.children }, {});
          inCaption = was;
        }
      flush();
      const rows = tableRows(n);
      blocks.push({ type: 'table', rows: rows.map((r) => r.cells.map(cellRun)), ...(rows[0]?.head ? { head: true as const } : {}) });
      return;
    }
    // A picture between paragraphs, in an article: it ends the block before it, and its caption is its own.
    if (article && tag === 'figure') {
      flush();
      place = undefined;
      const img = n.image;
      if (img && typeof img.assetId === 'string' && img.assetId)
        blocks.push({
          type: 'image',
          assetId: img.assetId,
          alt: img.alt ?? '',
          ...(img.caption ? { caption: img.caption } : {}),
          ...(img.decorative ? { decorative: true } : {})
        });
      return;
    }
    if (tag === 'a' && n.href !== undefined) {
      const rel = Array.isArray(n.rel) ? n.rel : [];
      const read = article ? article.link(n.href, !!n.newTab, rel) : linkFromTarget(n.href, pages, !!n.newTab, rel, indexes, routes);
      // A library file at its address opens or downloads as its anchor says (#6192); its text form says so itself.
      const found =
        read?.type === 'document' && typeof n.download === 'boolean' && !n.href.trim().startsWith(DOCUMENT_LINK_PREFIX)
          ? documentMode(read, !n.download)
          : read;
      // Counted as it was, while it is still a link that can be.
      const counted = found && withCount(found, typeof n.event === 'string' ? { event: n.event } : undefined);
      // Only a link to a library file opens one; a new tab of its own goes with it.
      const link =
        counted?.type === 'document' && n.open ? { ...counted, open: true as const, ...(n.newTab ? { newTab: true } : {}) } : counted;
      if (link) inner.link = link;
      else droppedLinks++;
    }
    const children = () => n.children.forEach((c) => walk(c, inner));
    if (tag === 'ul' || tag === 'ol') {
      flush();
      // Outside an article, a list inside a list has no stored form: its items join the outer one.
      if (list && !article) return (children(), flush());
      const outer: RichListBlock | null = list;
      // In an article it is a list of its own one level down, belonging to the item it is in: an item with no words
      // before it holds it all the same.
      if (outer && !itemPut) outer.items.push([]);
      // A second list in the same item is that item's too, though the items after the first have a block of their own.
      const holder = outer ? (after ?? outer.items[outer.items.length - 1]) : null;
      const depth = outer ? (outer.depth ?? 0) + 1 : 0;
      const inner: RichListBlock = {
        type: tag === 'ol' ? 'ol' : n.check ? 'check' : 'ul',
        items: [],
        ...(depth ? { depth } : {}),
        ...(tag === 'ol' && isListStart(n.start) ? { start: n.start } : {})
      };
      list = inner;
      blocks.push(inner);
      const was = itemPut;
      const wasAfter = after;
      const item = { own, inItem };
      after = own = null;
      inItem = false;
      children();
      flush();
      ({ own, inItem } = item);
      if (outer) {
        // The outer list's items after this one go on in a block of their own.
        list = { type: outer.type, items: [], ...(outer.depth ? { depth: outer.depth } : {}) };
        blocks.push(list);
        const all = parts.get(outer) ?? [outer];
        all.push(list);
        parts.set(list, all);
        itemPut = true;
        after = holder;
      } else {
        list = null;
        itemPut = was;
        after = wasAfter;
      }
    } else if (tag === 'li' && list) {
      flush();
      const was = itemPut;
      const wasAfter = after;
      const item = { own, inItem };
      itemPut = false;
      after = own = null;
      inItem = true;
      children();
      flush();
      ({ own, inItem } = item);
      itemPut = was;
      after = wasAfter;
    } else if ((tag === 'td' || tag === 'th') && list) {
      // A table inside a list item keeps its cells' words apart.
      run.push({ text: ' ', ...inner });
      children();
    } else if (Object.hasOwn(TEXT_BLOCK, tag) && !list) {
      flush();
      const outer = type;
      type = (tag === 'h1' && !inCaption && (article?.topHeading?.() as RichTextBlock['type'] | undefined)) || TEXT_BLOCK[tag];
      if (type === 'h2' && n.id && !inCaption && article?.sectionId) type = article.sectionId(n.id) as RichTextBlock['type'];
      const outerId = headingId;
      headingId = n.id && !inCaption && takesHeadingId(type) && HEADING_ID_RE.test(n.id) ? n.id : undefined;
      children();
      flush();
      type = outer;
      headingId = outerId;
    } else if (tag === 'li' || BLOCK.has(tag) || Object.hasOwn(TEXT_BLOCK, tag)) {
      flush();
      children();
      flush();
    } else children();
  };
  for (const n of nodes) walk(n, {});
  flush();
  countOn(blocks, new Set(parts.values()));
  return { blocks: mergeLists(cleanBlocks(blocks)), droppedLinks };
}
