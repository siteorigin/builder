/**
 * Clean Markdown of what a page or collection entry says, for AI agents (see shared/llms.ts): its headings,
 * paragraphs, lists, quotes, links, tables and questions with their answers, without the header, footer, layout or
 * styling around them.
 *
 * A page is read as its generated page renders it (walkRendered): the page's own content only, never the shared
 * header and footer; what is hidden at every size left out (its own layers, as site search leaves them out, and a
 * component's parts its design or placement hides); and the panels a component keeps in the page while its state hides
 * them (a tab not chosen yet) kept, since the page ships their words. Code components are read only where the site
 * knows what they show: every bundled theme's sections, exactly as the app ships them, through the outlines their
 * themes declare for their markup (shipped-outlines.ts), Foundation's table, plan comparison, forms and video here;
 * and every table a component shows in full (#3443, TableProp.published), read like the rest of the page. Any other
 * code's output is unknown, so nothing else of it is written.
 *
 * Nothing about a document agents are not told of reaches the Markdown of another: the rows of news and post lists
 * and the cards of page lists that lead to one are left out where the list is filled, before any design hands them
 * on; and a link to one keeps its words but not where it goes.
 */
import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  LinkValue,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  TableValue
} from '@shared/types';
import { isBinding } from '@shared/types';
import { propBindingSchema } from '@shared/bindings';
import {
  linkRuns,
  cleanSpans,
  fenceToMarkdown,
  isImageBlock,
  isListBlock,
  isTableBlock,
  NumberMarks,
  withListStarts,
  toRichText,
  type RichBlock,
  type RichImageBlock,
  type RichListType,
  type RichSpan,
  type RichText
} from '@shared/richtext';
import { findEntry } from '@shared/collections';
import { cellSpans, columnAlign, groupColumnOf } from '@shared/table-cells';
import { codePartsHidden, evaluate, hiddenInDesignEverywhere, shippedCode, walkRendered, type Scope } from './checks';
import { isMenuSection, menuSection } from './menu-section';
import { isScheduleSection, scheduleSection } from './schedule-section';
import { hiddenLayers, shippedCodeHidden } from './search';
import { resolveLink, sortedBrokenCards } from './index';
import { cardKey, isCardLink } from '@engine/card-links';
import { derived } from './cache';
import { isFormContract } from '@shared/form-contract';
import { selectedVariants } from '@shared/variants';
import { rendersAsShipped } from '@engine/shipped-copy';
import { bundledOutline, itemHeadingTag } from './shipped-outlines';
import { publishesTable } from './table-content';
import { mapDirectionsUrl, readMap } from '@shared/map';
import { checkVideoValue } from '@shared/video';
import { parseEmbedUrl } from '@shared/embed';
import { visitorTextPiece } from '@shared/visitor-text';
import { pageLanguage } from '@shared/languages';
import { shownComparePlans } from './compare-plans';

/** What the Markdown of one document is written for. */
export interface MarkdownContext {
  state: ProjectState;
  /** The address of the document being written ("/about/"), which its links within the page are read against. */
  route: string;
  /** Whether agents are told of a page or an entry: a link to anything else keeps only its words. */
  listedPage: (pageId: string) => boolean;
  listedEntry: (collectionId: string, entryId: string) => boolean;
  /** A path of the site ("/contact/#hours", "/guide.pdf") as a link of this output writes it. */
  href: (path: string) => string;
  /** A destination outside the site ("https://…", "mailto:…") as a link writes it, or null to keep only its words. Absent: as it is. */
  external?: (href: string) => string | null;
  /** The words a picture of an article's text is written as, or null for none. Absent: its caption in italics. */
  image?: (block: RichImageBlock) => string | null;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Characters that would read as Markdown inside a line. */
const escapeInline = (text: string) => text.replace(/[\\`*_[\]<]/g, '\\$&');

/**
 * A line kept from reading as a block marker: a heading's #s, a quote's >, a list's bullet or number, a rule, a
 * setext underline or a code fence keeps its marker literal. For a line's start, and the start after a quote's marker.
 */
export const escapeLineStart = (line: string) =>
  line
    .replace(/^(\s*)(#{1,6}(?=\s|$)|>|[+-](?=\s|$))/, '$1\\$2')
    .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, '$1$2\\$3')
    .replace(/^(\s*)([-=~])(?=\2\2)/, '$1\\$2');

/** Lines of one block, each kept from reading as a marker, with a hard line break between them (as `<br>` shows them). */
const brokenLines = (lines: string[], indent = '') => lines.map(escapeLineStart).join(`\\\n${indent}`);

/** Text as quoted lines. */
const quoted = (lines: string[]) => lines.map((l, i) => `> ${escapeLineStart(l)}${i < lines.length - 1 ? '\\' : ''}`).join('\n');

/** The whitespace before and after text, and the text between, found in one pass whatever its length. */
function aroundSpace(text: string): [string, string, string] {
  let a = 0;
  let b = text.length;
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [text.slice(0, a), text.slice(a, b), text.slice(b)];
}

/** Plain text as Markdown paragraphs: blank lines part them, its other line breaks are kept, and every line is written literally. */
function paragraphs(value: string): string[][] {
  return value
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split('\n')
        .map((l) => escapeInline(l.replace(/[ \t]+/g, ' ').trim()))
        .filter(Boolean)
    )
    .filter((lines) => lines.length > 0);
}

/** Text on one line, written literally: for headings, list items, table cells and link words. */
export const inlineMarkdown = (value: string) => escapeInline(value.replace(/\s+/g, ' ').trim());
const inline = inlineMarkdown;

/**
 * A link's destination, in angle brackets when it holds a space or a bracket. An `&` that would read as a character
 * reference (`&copy;`, `&#116;`) is kept literal, so the link goes where its address says.
 */
const destination = (href: string) => {
  const literal = href.replace(/&(?=#?[A-Za-z0-9]+;)/g, '\\&');
  return /[()\s<>]/.test(literal) ? `<${literal.replace(/[<>]/g, encodeURIComponent)}>` : literal;
};

/** Words as a link to `href`, or the words alone without one. */
const linked = (words: string, href: string | null) => (href && words ? `[${words}](${destination(href)})` : words);

/** Whether a destination is a page or an entry agents are told of; any other kind of destination is no document. */
function listedTarget(ctx: MarkdownContext, link: unknown): boolean {
  if (!link || typeof link !== 'object') return true;
  const { type, target } = link as Partial<LinkValue>;
  if (type === 'page') return typeof target === 'string' && ctx.listedPage(target);
  if (type !== 'entry') return true;
  const found = typeof target === 'string' ? findEntry(ctx.state, target) : undefined;
  return !!found && ctx.listedEntry(found.collection.settings.id, found.entry.id);
}

/** Where a link goes, as this output writes it; null for a link that goes nowhere, or to a document agents are not told of. */
export function markdownHref(ctx: MarkdownContext, link: LinkValue | null | undefined): string | null {
  if (!link || typeof link !== 'object' || !listedTarget(ctx, link)) return null;
  const resolved = resolveLink(link, { state: ctx.state });
  if (!resolved) return null;
  const { href } = resolved;
  // A link within the page goes to that place on the page, not in its Markdown.
  if (href.startsWith('#')) return ctx.href(ctx.route + href);
  if (href.startsWith('/')) return ctx.href(href);
  return ctx.external ? ctx.external(href) : href;
}

/** Code within a line: between runs of backticks longer than any it holds, padded when it starts or ends with one. */
function inlineCode(text: string): string {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length)) + 1);
  const pad = /^`|`$/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Spans as Markdown lines: marks and links inline, a line for each line break, empty lines left out. */
function spansMarkdown(ctx: MarkdownContext, spans: RichSpan[]): string[] {
  const marked = (s: RichSpan) => {
    const text = typeof s.text === 'string' ? s.text : '';
    if (!text) return '';
    // Marks hold to the words: spaces around them stay outside, where Markdown needs them.
    const [lead, words, trail] = aroundSpace(text);
    const mark = s.strong && s.em ? '***' : s.strong ? '**' : s.em ? '*' : '';
    const body = words ? `${mark}${s.code ? inlineCode(words) : escapeInline(words)}${mark}` : '';
    return lead + body + trail;
  };
  // A place links go to is on the page, not in its Markdown: the words on either side of it are written as one run.
  const whole = spans.some((s) => s?.id) ? cleanSpans(spans.map(({ id: _id, ...s }) => s)) : spans;
  const parts = linkRuns(whole).map(({ link, spans: run }) => {
    const [lead, words, trail] = aroundSpace(run.map(marked).join(''));
    return lead + (link && words ? linked(words, markdownHref(ctx, link)) : words) + trail;
  });
  // A ! just before a link would make it a picture: kept literal.
  let prev = -1;
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    if (prev >= 0 && parts[i].startsWith('[') && parts[prev].endsWith('!')) parts[prev] = `${parts[prev].slice(0, -1)}\\!`;
    prev = i;
  }
  return parts
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** A heading's level in Markdown: `shift` levels below the one it has, at most six. */
const headingMark = (level: number, shift: number) => '#'.repeat(Math.min(6, Math.max(1, level + shift)));

/** A table of an article's text: its heading row (empty when it has none), a line of dashes, then its rows. */
function richTableMarkdown(ctx: MarkdownContext, rows: RichSpan[][][], head: boolean): string {
  const width = rows[0]?.length ?? 0;
  if (!width) return '';
  const cell = (spans: RichSpan[]) => spansMarkdown(ctx, spans).join('<br>').replace(/\|/g, '\\|');
  const row = (cells: string[]) => `| ${cells.map((c) => c || ' ').join(' | ')} |`;
  const body = rows.map((r) => row(r.map(cell)));
  return [head ? body[0] : row(Array(width).fill('')), row(Array(width).fill('---')), ...(head ? body.slice(1) : body)].join('\n');
}

/**
 * Where a list's items start, by depth: a list inside a list item is indented to its item's words. Kept across the
 * blocks of one text, since a list inside an item is a block of its own (see RichListBlock).
 */
interface ListColumns {
  at: number[];
  /** The numbers of its numbered items. */
  marks: NumberMarks;
}
const listColumns = (): ListColumns => ({ at: [], marks: new NumberMarks() });

/** One block of rich text: a heading, a paragraph, a list, a quote, code, a table, a rule, or a picture's caption. */
function richBlockMarkdown(
  ctx: MarkdownContext,
  b: RichBlock,
  lists: ListColumns = listColumns()
): { heading?: number; text: string } | null {
  const columns = lists.at;
  // Anything but a list ends the lists before it. A list right after one in what is written has another mark after its
  // numbers: a picture that writes nothing parts none.
  if (!isListBlock(b)) columns.length = 0;
  if (isImageBlock(b)) {
    const words = ctx.image ? ctx.image(b) : typeof b.caption === 'string' ? b.caption.trim() : '';
    if (!words) return null;
    lists.marks.of(b);
    return { text: `*${inline(words)}*` };
  }
  const number = lists.marks.of(b);
  if (b.type === 'hr') return { text: '---' };
  if (b.type === 'pre') return { text: fenceToMarkdown(b.spans.map((s) => s.text).join(''), b.lang) };
  if (isTableBlock(b)) return { text: richTableMarkdown(ctx, b.rows, !!b.head) };
  if (isListBlock(b)) {
    const depth = Math.min(b.depth ?? 0, columns.length);
    const indent = ' '.repeat(depth ? columns[depth - 1] : 0);
    // An item with no words is kept where it holds the list after it.
    const items = b.items.map((it) => spansMarkdown(ctx, it)).filter((lines, i) => lines.length || i === b.items.length - 1);
    if (!items.length) return null;
    let last = indent.length;
    const text = items
      .map((lines, i) => {
        const marker = b.type === 'ol' ? `${number(i)} ` : b.type === 'check' ? '- [x] ' : '- ';
        const width = b.type === 'check' ? 2 : marker.length;
        last = indent.length + width;
        return indent + marker + brokenLines(lines, ' '.repeat(last));
      })
      .join('\n');
    columns.length = depth;
    columns.push(last);
    return { text };
  }
  const lines = spansMarkdown(ctx, b.spans);
  if (!lines.length) return null;
  const level = { h2: 2, h3: 3, h4: 4 }[b.type as string];
  if (level) return { heading: level, text: lines.join(' ') };
  if (b.type === 'blockquote') return { text: quoted(lines) };
  return { text: brokenLines(lines) };
}

/** Rich text as Markdown blocks, its headings `shift` levels below their own. */
export function richTextMarkdown(ctx: MarkdownContext, blocks: RichText, shift = 0): string {
  const columns = listColumns();
  return withListStarts(blocks)
    .map((b) => richBlockMarkdown(ctx, b, columns))
    .filter((b): b is { heading?: number; text: string } => !!b)
    .map((b) => (b.heading ? `${headingMark(b.heading, shift)} ${b.text}` : b.text))
    .join('\n\n');
}

/**
 * A table as Markdown: its column names, each column's alignment, then each row's cells in the columns' order, with
 * their marks and the links agents are told of. A group heading, which a pipe table cannot span, has its words in the
 * first field.
 */
export function tableMarkdown(ctx: MarkdownContext, value: unknown): string {
  const table = value as Partial<TableValue> | null;
  const columns = Array.isArray(table?.columns) ? table.columns.filter((c) => c && typeof c === 'object' && typeof c.id === 'string') : [];
  if (!columns.length) return '';
  const pipes = (s: string) => s.replace(/\|/g, '\\|');
  const label = (v: unknown) => (typeof v === 'string' ? pipes(inline(v)) : '');
  const cell = (v: unknown) => pipes(spansMarkdown(ctx, cellSpans(v)).join(' '));
  const row = (cells: string[]) => `| ${cells.map((c) => c || ' ').join(' | ')} |`;
  const rule = (c: unknown) => ({ start: '---', center: ':---:', end: '---:' })[columnAlign(c)];
  const rows = (Array.isArray(table?.rows) ? table.rows : []).filter(
    (r) => r && typeof r === 'object' && r.cells && typeof r.cells === 'object'
  );
  return [
    row(columns.map((c) => label(c.label))),
    row(columns.map(rule)),
    ...rows.map((r) => {
      const g = groupColumnOf(r, columns);
      if (g) return row(columns.map((_, i) => (i === 0 ? cell(Object.hasOwn(r.cells, g) ? r.cells[g] : []) : '')));
      return row(columns.map((c) => cell(Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : [])));
    })
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/**
 * Where the content inside an element goes while it is written: a list collects its items, an item or a quote its
 * blocks, an inline element (a paragraph, a question's summary) its words on one line; anything else passes its
 * content on. A linked card (any of them) hands its first words its link.
 */
type Frame = (
  | { kind: 'root' | 'item' | 'quote'; blocks: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'inline'; bold: boolean; parts: string[] }
  | { kind: 'pass' }
) & { link?: string | null };
type Sink = Extract<Frame, { kind: 'root' | 'item' | 'quote' | 'list' | 'inline' }>;

const TAG_LEVEL: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

/** A tag as the page renders it: a fixed one, or the one a property chooses. */
const tagOf = (tag: unknown, scope: Scope) => {
  const v = typeof tag === 'string' ? tag : evaluate(tag, scope);
  return typeof v === 'string' ? v : '';
};

/** Whether a block of an item is a quote or a list, which a paragraph after it must leave a blank line below. */
const endsOwnBlock = (block: string) => /^(>|[-+*] |\d+[.)] )/.test(block);

/**
 * A page's content as Markdown, its headings one level below their own: the document's title is its only top heading.
 * Empty when it shows no words. `page` is a page, or a layout read as one (an entry's page, a collection's index):
 * `owner` then names the layout, whose cards the site's card analysis keys by it.
 */
export function pageMarkdown(
  ctx: MarkdownContext,
  page: NodeTree & Partial<Pick<PageDoc, 'id' | 'language'>>,
  owner: OwnerRef = { kind: 'page', id: page.id ?? '' }
): string {
  const { state } = ctx;
  const hidden = hiddenLayers(page);
  const root: Frame = { kind: 'root', blocks: [] };
  const stack: Frame[] = [root];
  const SHIFT = 1;

  /** The innermost frame that collects content. */
  const sink = (): Sink => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const f = stack[i];
      if (f.kind !== 'pass') return f;
    }
    return root as Sink;
  };
  /** The link a card hands the first words inside it, taken once. */
  const cardLink = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const f = stack[i];
      if (f.link) {
        const href = f.link;
        f.link = null;
        return href;
      }
    }
    return null;
  };
  /** Adds a block: a heading (`level`), a paragraph, or Markdown already formed (a list, a table, a quote). */
  const add = (text: string, level?: number) => {
    if (!text) return;
    const to = sink();
    if (to.kind === 'inline') return void to.parts.push(level ? `**${text}**` : text);
    if (to.kind === 'list') return void to.items.push(level ? `**${text}**` : text);
    // A heading inside a list item reads as its strong first words.
    if (level && to.kind === 'item') return void to.blocks.push(`**${text}**`);
    to.blocks.push(level ? `${headingMark(level, SHIFT)} ${text}` : text);
  };
  const addRich = (value: unknown, plainAs?: RichListType) => {
    const blocks = withListStarts(toRichText(value, plainAs));
    const columns = listColumns();
    for (const b of blocks) {
      const md = richBlockMarkdown(ctx, b, columns);
      if (!md) continue;
      // A card's link goes on its first words: a heading's, or a paragraph's without a link of its own.
      const plain = md.heading !== undefined || (b.type === 'p' && !md.text.includes(']('));
      add(plain ? linked(md.text, cardLink()) : md.text, md.heading);
    }
  };
  /** Plain words, as a heading (`level`) or paragraphs, linked by their own destination (`own`) or else the card's. */
  const addPlain = (value: unknown, level?: number, own?: string | null) => {
    const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
    const href = () => own || cardLink();
    if (level) {
      const words = inline(text);
      if (words) add(linked(words, href()), level);
      return;
    }
    paragraphs(text).forEach((lines, i) => add(i === 0 ? linked(brokenLines(lines), href()) : brokenLines(lines)));
  };

  /** What is hidden at every size: the page's own layers, and a component's parts its design, options or placement hide. */
  const pruned = (n: GraphNode, scope: Scope, reportId: string, def: ComponentDefinition | undefined) =>
    hidden.has(reportId) ||
    (!!def?.tree && def.tree.nodes[n.id] === n && hiddenInDesignEverywhere(def, n.id, scope)) ||
    shippedCodeHidden(state, n);

  let broken: Set<string> | undefined;
  /** Whether the website renders an element as a card: one with a destination, and nothing interactive inside it. */
  const isCard = (n: GraphNode, def: ComponentDefinition | undefined) => {
    if (!isCardLink(n)) return false;
    broken ??= new Set(derived(state, 'brokenCards', sortedBrokenCards));
    return !broken.has(cardKey({ owner: def ? { kind: 'component', id: def.id } : owner, cardId: n.id }));
  };

  const open = (n: GraphNode, scope: Scope, def: ComponentDefinition | undefined): Frame => {
    if (n.kind !== 'element') return { kind: 'pass' };
    // A card: the whole container is a link where the website makes it one (see engine/card-links.ts), while it goes
    // somewhere and no other action takes the click.
    const action = n.action === undefined || n.action === null ? undefined : evaluate(n.action, scope);
    const href =
      isCard(n, def) && (action === undefined || action === 'link') ? markdownHref(ctx, evaluate(n.link, scope) as LinkValue) : null;
    const link = href ? { link: href } : {};
    const tag = tagOf(n.tag, scope);
    if (tag === 'ul' || tag === 'ol') return { kind: 'list', ordered: tag === 'ol', items: [], ...link };
    if (tag === 'li') return { kind: 'item', blocks: [], ...link };
    if (tag === 'blockquote') return { kind: 'quote', blocks: [], ...link };
    if (tag === 'summary' || tag === 'dt') return { kind: 'inline', bold: true, parts: [], ...link };
    if (tag === 'p' || tag === 'dd') return { kind: 'inline', bold: false, parts: [], ...link };
    return { kind: 'pass', ...link };
  };

  const close = (f: Frame) => {
    switch (f.kind) {
      case 'list': {
        if (!f.items.length) return;
        const lines = f.items.map((it, i) => {
          const marker = f.ordered ? `${i + 1}. ` : '- ';
          // Continuation lines sit under the item's words; a blank line stays blank.
          return (
            marker +
            it
              .split('\n')
              .map((l, j) => (j === 0 || !l ? l : ' '.repeat(marker.length) + l))
              .join('\n')
          );
        });
        const to = sink();
        // A list inside a list's item is part of that item.
        if (to.kind === 'item') to.blocks.push(lines.join('\n'));
        else add(lines.join('\n'));
        return;
      }
      case 'item': {
        if (!f.blocks.length) return;
        // A paragraph after a quote or a list in the same item starts afresh, so it is not read as part of them.
        const text = f.blocks.map((b, i) => (i === 0 ? b : `${endsOwnBlock(f.blocks[i - 1]) ? '\n\n' : '\n'}${b}`)).join('');
        const to = sink();
        if (to.kind === 'list') to.items.push(text);
        else add(text);
        return;
      }
      case 'quote':
        if (f.blocks.length)
          add(
            f.blocks
              .join('\n\n')
              .split('\n')
              .map((l) => (l ? `> ${l}` : '>'))
              .join('\n')
          );
        return;
      case 'inline': {
        const text = f.parts
          .join(' ')
          .replace(/[ \t]+/g, ' ')
          .trim();
        if (text) add(f.bold && !/^\*\*.*\*\*$/s.test(text) ? `**${text}**` : text);
        return;
      }
      case 'pass':
      case 'root':
        // Nothing of their own to write as they close.
        return;
    }
  };

  /** A link's words, linked where it goes; empty for a button that goes nowhere, or only changes what its component shows. */
  const linkText = (words: string, link: LinkValue | undefined) => {
    if (!words) return '';
    const href = markdownHref(ctx, link);
    if (href) return linked(words, href);
    // A link to a document agents are not told of keeps its words.
    return resolveLink(link, { state }) ? words : '';
  };
  const addLink = (words: string, link: LinkValue | undefined) => add(linkText(words, link));

  /** How a rich text property reads text given as plain strings (its `plainAs`), as the website resolves it. */
  const plainAsOf = (b: unknown, scope: Scope, def: ComponentDefinition | undefined): RichListType | undefined => {
    if (!isBinding(b)) return undefined;
    const schema =
      '$prop' in b ? (def ? propBindingSchema(def.properties, b) : undefined) : '$item' in b ? scope.fields?.[b.$item] : undefined;
    return schema?.type === 'richtext' ? schema.plainAs : undefined;
  };

  /**
   * Foundation's comparison of plans, as the release shows it: its introduction, then a table of the plans (the third
   * and fourth only while they are named, the recommended one marked) with their prices, each feature's value for each, and their
   * buttons, then its note. A part its placement hides at every size is left out, as the site leaves it out.
   */
  const compare = (def: ComponentDefinition, props: Record<string, unknown>, n: InstanceNode, scope: Scope) => {
    const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const hidden = (part: string, itemId?: string) => codePartsHidden(def, n, [part], itemId);
    /** Words for one cell, written literally (`line` keeps its pipes from ending it). */
    const cell = (...parts: unknown[]) => inline(parts.map(text).filter(Boolean).join(' '));
    addPlain(props.eyebrow);
    if (!hidden('heading')) addPlain(props.heading, TAG_LEVEL[String(props.headingLevel)]);
    addPlain(props.lead);
    // The recommended plan: the placement's choice, or what the design around it hands it, else the axis's default.
    const axis = def.variantAxes?.highlight;
    const chosen = selectedVariants(def, n.variants).highlight;
    const picked = typeof chosen === 'string' ? chosen : evaluate(chosen, scope);
    const highlight = axis && typeof picked === 'string' && Object.hasOwn(axis.options, picked) ? picked : axis?.default;
    const plans = shownComparePlans(props, (name) => !!text(name));
    // A row's value the placement never set is its field's default, as the site fills it in.
    const schema = def.properties.features;
    const fields = schema?.type === 'list' ? schema.fields : {};
    // A list handed in by the design around it arrives as that design gives it.
    const filled = !isBinding(n.props.features);
    const field = (r: Record<string, unknown>, k: string) =>
      Object.hasOwn(r, k) || !filled ? r[k] : Object.hasOwn(fields, k) ? (fields[k] as { default?: unknown }).default : undefined;
    // An icon says whether a plan includes a feature: its accessible name where it is given one, else its mark.
    const value = (v: unknown) =>
      v === 'included' ? text(props.includedLabel) || '✓' : v === 'excluded' ? text(props.excludedLabel) || '—' : '';
    const features = Array.isArray(props.features)
      ? (props.features as Array<Record<string, unknown>>).filter((r) => r && typeof r === 'object')
      : [];
    const shown = !hidden('plans');
    const recommended = text(props.highlightLabel);
    // Each value names its plan where the columns stack, so the names show with the plans' row hidden.
    const header = [
      '',
      ...plans.map((p) => cell(p.name) + (shown && p.key === highlight && recommended ? ` (${inline(recommended)})` : ''))
    ];
    const rows = [
      ['', ...plans.map((p) => (shown ? cell(hidden('price') ? '' : p.price, p.period) : ''))],
      ...features.map((r) => {
        const id = typeof r.id === 'string' ? r.id : undefined;
        const name = hidden('feature', id) ? '' : text(field(r, 'feature'));
        const detail = text(field(r, 'detail'));
        return [
          inline(name && detail ? `${name}: ${detail}` : name || detail),
          ...plans.map((p) => cell(value(field(r, p.key)), field(r, `${p.key}Note`)))
        ];
      }),
      ['', ...plans.map((p) => linkText(inline(text(p.actionLabel)), p.actionLink as LinkValue | undefined))]
    ].filter((r) => r.some(Boolean));
    const line = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|') || ' ').join(' | ')} |`;
    add([line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n'));
    addPlain(props.note);
  };

  /**
   * Foundation's Menu / price list, as the release shows it: its introduction, then each category's heading over its
   * items, each with its price beside its name, its description and its badges, then its note.
   */
  const menu = (def: ComponentDefinition, props: Record<string, unknown>, n: InstanceNode) => {
    const { heading, categoryLevel, groups } = menuSection(def, props, n);
    addPlain(props.eyebrow);
    addPlain(heading, TAG_LEVEL[String(props.headingLevel)] ?? 2);
    addPlain(props.lead);
    for (const group of groups) {
      addPlain(group.label, categoryLevel);
      const rows = group.items.map((it) => {
        const name = inline(it.name);
        const badges = it.badges.length ? `(${inline(it.badges.join(', '))})` : '';
        return escapeLineStart(
          [[name && `**${name}**`, inline(it.price)].filter(Boolean).join(' — '), inline(it.description), badges].filter(Boolean).join(' ')
        );
      });
      const list = rows.filter(Boolean).map((row) => `- ${row}`);
      add(list.join('\n'));
    }
    addPlain(props.note);
  };

  /**
   * Foundation's Schedule, as the release shows it: its introduction, then each run of items under its day's heading,
   * each item with its time first, then its title, details and place, then its button.
   */
  const schedule = (def: ComponentDefinition, props: Record<string, unknown>, n: InstanceNode) => {
    const { heading, dayLevel, days } = scheduleSection(def, props, n);
    addPlain(props.eyebrow);
    addPlain(heading, TAG_LEVEL[String(props.headingLevel)] ?? 2);
    addPlain(props.lead);
    for (const day of days) {
      addPlain(day.label, dayLevel);
      const rows = day.items.map((it) => {
        const time = inline(it.time);
        const place = inline(it.place);
        return escapeLineStart(
          [[time && `**${time}**`, inline(it.title)].filter(Boolean).join(' — '), inline(it.details), place && `(${place})`]
            .filter(Boolean)
            .join(' ')
        );
      });
      add(
        rows
          .filter(Boolean)
          .map((row) => `- ${row}`)
          .join('\n')
      );
    }
    if (!codePartsHidden(def, n, ['action']))
      addLink(inline(typeof props.actionLabel === 'string' ? props.actionLabel.trim() : ''), props.actionLink as LinkValue | undefined);
  };

  /** What the theme's own code components show: their words around the table, form, video or recording, and a table's cells. */
  const code = (def: ComponentDefinition, props: Record<string, unknown>, n: InstanceNode, scope: Scope) => {
    // Hidden whole by its placement inside a design (a page's own placements are left out before they are walked).
    if (codePartsHidden(def, n, ['root'])) return;
    const which = shippedCode(state, def);
    // Every table a component shows in full (#3443), whatever draws it, where the page shows it: the theme's Data
    // table is written below, with its heading and caption.
    if (which !== 'data.table') {
      for (const key of Object.keys(def.properties)) if (publishesTable(def, key)) add(tableMarkdown(ctx, props[key]));
    }
    if (def.componentId === 'pricing.compare' && rendersAsShipped(def)) return compare(def, props, n, scope);
    if (isMenuSection(def)) return menu(def, props, n);
    if (isScheduleSection(def)) return schedule(def, props, n);
    // The compact video's only words are its caption, and it shows nothing while it has no video to play (#4676).
    if (which === 'block.video') return void (checkVideoValue(props.url, state.assets.assets).status === 'ok' && addPlain(props.caption));
    // A map's place: its address and a link to directions, which work without the map. An embed's content is
    // another site's, so only the words around it.
    const place = () => {
      const at = readMap(props);
      if (!at) return;
      if (at.address) addPlain(at.address);
      // In the page's words for it, as the map's link says it.
      add(`[${inline(visitorTextPiece(state.site, pageLanguage(state.site, page), 'mapDirections'))}](${mapDirectionsUrl(at)})`);
    };
    // As the compact map shows them: the map's address and link, then its caption.
    if (which === 'block.map') return void (readMap(props) && (place(), addPlain(props.caption)));
    if (which === 'block.embed') return void (parseEmbedUrl(props.url) && addPlain(props.caption));
    // A product grid's own words; its products are the store's, read as the page opens.
    if (which === 'shop.product-grid') {
      if (!codePartsHidden(def, n, ['root', 'heading']))
        addPlain(props.heading, (rendersAsShipped(def) && TAG_LEVEL[String(props.headingLevel)]) || 2);
      if (!codePartsHidden(def, n, ['root', 'lead'])) addPlain(props.lead);
      return;
    }
    const audio = which === 'media.audio' || which === 'block.audio';
    if (
      which !== 'data.table' &&
      !isFormContract(which) &&
      which !== 'media.video' &&
      which !== 'media.map' &&
      which !== 'media.embed' &&
      !audio
    )
      return;
    const words = (key: string) => (Array.isArray(props[key]) ? addRich(props[key]) : addPlain(props[key]));
    if (which !== 'block.audio') {
      // Each of its words is left out where its placement hides that part at every size (#4177).
      if (!codePartsHidden(def, n, ['root', 'eyebrow'])) words('eyebrow');
      // The release's own sections take their heading's level from their placement; another theme's form keeps its code's.
      const fixed = which === 'block.signup' ? 3 : 2;
      if (!codePartsHidden(def, n, ['root', 'heading']))
        addPlain(props.heading, (rendersAsShipped(def) && TAG_LEVEL[String(props.headingLevel)]) || fixed);
      if (!codePartsHidden(def, n, ['root', 'lead'])) words('lead');
    }
    // A recording (#1945) is read as its title, who made it, and what is said in it: the transcript visitors can open.
    if (audio) {
      addPlain(props.title);
      addPlain(props.artist);
      if (Array.isArray(props.transcript)) addRich(props.transcript);
      return;
    }
    if (which === 'media.map') place();
    // A form's privacy notice, with its links: what its answers are used for.
    if (isFormContract(which)) return words('privacyNotice');
    if (which !== 'data.table') return;
    const caption = typeof props.caption === 'string' ? inline(props.caption) : '';
    if (caption) add(`**${caption}**`);
    const table = tableMarkdown(ctx, props.table);
    if (table) add(table);
  };

  walkRendered(state, page, {
    kept: true,
    // The rows of news and post lists, and the cards of page lists, leading to a document agents are not told of.
    listed: (link) => listedTarget(ctx, link),
    // Bundled themes' sections, through the outlines that stand for their markup.
    outline: (def) => bundledOutline(state, def),
    prune: pruned,
    node: (n, scope, _reportId, _inDef, def) => void stack.push(open(n, scope, def)),
    done: () => {
      const f = stack.pop();
      if (f) close(f);
    },
    text: (n, scope, _reportId, _inDef, def) => {
      const value = evaluate(n.text, scope);
      if (n.rich) return addRich(value, plainAsOf(n.text, scope, def));
      // An item's title in a shipped section's design sits one level below the heading its placement chooses.
      const tag = itemHeadingTag(n, scope.props) ?? tagOf(n.tag, scope);
      if (tag === 'blockquote') {
        const paras = paragraphs(typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');
        if (paras.length) add(paras.map(quoted).join('\n>\n'));
        return;
      }
      // Words that lead somewhere as a whole (a linked heading) are that link's words.
      const own = n.link !== undefined ? markdownHref(ctx, evaluate(n.link, scope) as LinkValue | undefined) : null;
      addPlain(value, TAG_LEVEL[tag], own);
    },
    link: (n, scope) => {
      const label = evaluate(n.label, scope);
      // A button that changes the component's state (a tab, a toggle) or goes nowhere says nothing of the page's content.
      addLink(
        typeof label === 'string' || typeof label === 'number' ? inline(String(label)) : '',
        evaluate(n.link, scope) as LinkValue | undefined
      );
    },
    code: (def, props, _reportId, _placement, n, scope) => code(def, props, n, scope)
  });
  return root.blocks.join('\n\n');
}
