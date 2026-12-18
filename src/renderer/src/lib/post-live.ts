/**
 * Live writing (#5505): the post written where its collection's layout shows it, on the site's own page in a frame of the
 * writer's. What the layout lets the author type into there, read from the layout itself and never from the words the
 * page shows: the elements of the layout's own tree that show the entry's title, excerpt, text or featured image. A list
 * row (another entry), a section placed in the layout and the site's header and footer are never the entry's fields.
 *
 * The page's own inline editor (runtime/bridge/inline-text.js) does the typing. What it hands back is the writer's: the
 * text goes into the writer's own article, which its draft saves (lib/post-draft), and the title and excerpt are saved
 * as the writer's fields are. So the post's text has one draft, whichever way it is written.
 */
import type { BridgeDesc } from '@shared/model';
import type { Collection, EntryDoc, ProjectState, RichSpan, RichText } from '@shared/types';
import { dialString } from '@shared/contact-links';
import { isEntryBinding } from '@shared/types';
import { entryRoute, hasDetailPages } from '@shared/collections';
import { customFieldName } from '@shared/entry-fields';
import { MAX_MESSAGE_CHARS } from '@shared/bridge';
import { linkFromTarget } from '@shared/richtext';
import { blocksFromDom, type ArticleRead } from '@shared/richtext-tree';
import { collectionIndexRoutes, linkRoutes, linkShown } from '@shared/archives';
import { siteFeedGap } from '@shared/rss-files';
import { articleLinks } from './article-links';
import { keepUnshownLinks, richDom } from './richtext';

/** A field of the entry the layout shows that Live writes in place. */
export type LiveField = 'title' | 'excerpt' | 'body' | 'featuredImage';

/** How each field is called where Live speaks of it. */
export const LIVE_FIELD_NAMES: Record<LiveField, string> = {
  title: 'title',
  excerpt: 'excerpt',
  body: 'text',
  featuredImage: 'featured image'
};

/** The bridge's name for the layout's own tree (ctxOf, shared/model): no placement around it. */
export const layoutCtx = (collectionId: string) => `template:${collectionId}`;

/**
 * The elements of a collection's layout that show one of the entry's fields Live writes, by node ID: a text bound
 * whole to the entry's title, excerpt or text, and a picture bound to its featured image. Only the layout's own
 * elements: what a repeat or a placed section shows is not read here.
 */
export function liveFieldNodes(collection: Collection): Map<string, LiveField> {
  const out = new Map<string, LiveField>();
  const nodes = collection.settings.template?.nodes;
  if (!nodes || typeof nodes !== 'object') return out;
  for (const [id, node] of Object.entries(nodes)) {
    if (!node || typeof node !== 'object') continue;
    if (node.kind === 'text') {
      const b = node.text;
      if (!isEntryBinding(b) || b.fields !== undefined) continue;
      // The text as a line of words, or the article as rich text: a title shown as rich text (or the text as a line)
      // would be stored as something else than it is.
      if ((b.$entry === 'title' || b.$entry === 'excerpt') && !node.rich) out.set(id, b.$entry);
      else if (b.$entry === 'body' && node.rich) out.set(id, 'body');
    } else if (node.kind === 'image') {
      const b = node.image;
      if (isEntryBinding(b) && b.fields === undefined && b.$entry === 'featuredImage') out.set(id, 'featuredImage');
    }
  }
  return out;
}

/**
 * The elements of a collection's layout that show one of the entry's other fields (#6932), by node ID: a text, a
 * picture or a link's label bound whole to a field of the collection's own. Live does not write these on the page: a press on one brings
 * the field forward in the entry's details. Only the layout's own elements, as for liveFieldNodes.
 */
export function liveDetailNodes(collection: Collection): Map<string, string> {
  const out = new Map<string, string>();
  const nodes = collection.settings.template?.nodes;
  const declared = collection.settings.fields ?? {};
  if (!nodes || typeof nodes !== 'object') return out;
  for (const [id, node] of Object.entries(nodes)) {
    if (!node || typeof node !== 'object') continue;
    const b = node.kind === 'text' ? node.text : node.kind === 'image' ? node.image : node.kind === 'link' ? node.label : undefined;
    if (!isEntryBinding(b) || b.fields !== undefined) continue;
    // `field.<name>`, or a reference's linked form: the field it reads, as the collection declares it.
    const name = customFieldName(b.$entry);
    if (name !== undefined && Object.hasOwn(declared, name)) out.set(id, name);
  }
  return out;
}

/** Where a press on the page landed: a field Live writes there, or one of the entry's other fields, by its name. */
export type LivePress = { field: LiveField; desc: BridgeDesc; detail?: undefined } | { detail: string; field?: undefined };

/**
 * The field a press on the page landed in, and for a field Live writes the element the page names it by: the
 * innermost element of the pick's chain that is one of the layout's field elements (liveFieldNodes, liveDetailNodes),
 * shown once for the page itself (not in a list's row, nor through a placement). Null anywhere else.
 */
export function liveFieldAt(collection: Collection, chain: readonly unknown[]): LivePress | null {
  const fields = liveFieldNodes(collection);
  const details = liveDetailNodes(collection);
  const ctx = layoutCtx(collection.settings.id);
  for (const d of chain) {
    if (!d || typeof d !== 'object') continue;
    const desc = d as Partial<BridgeDesc>;
    if (desc.ctx !== ctx || typeof desc.node !== 'string' || (desc.items ?? '') !== '') continue;
    // Something a code component marks, a part or a slot of a placement, is never the layout's own element.
    if (desc.bind !== undefined || desc.part !== undefined || desc.slot !== undefined) continue;
    const field = fields.get(desc.node);
    if (field) return { field, desc: { ctx, node: desc.node, items: '' } };
    const detail = details.get(desc.node);
    if (detail !== undefined) return { detail };
  }
  return null;
}

/** How deep a list inside lists may sit in text written on the page: the page's copy of what it shows keeps to a depth. */
export const LIVE_LIST_DEPTH = 3;

/**
 * Why the entry's text is not written on its page, when it is not: the page's editor hands back the words, their marks,
 * links, headings, quotes, lists and tables, but not a picture, nor a block of code's language. Text that big would not
 * come back from the page whole. Null when it can be written there.
 */
export function liveBodyProblem(body: RichText): string | null {
  if (body.some((b) => b.type === 'image')) return 'it has pictures';
  if (body.some((b) => b.type === 'pre')) return 'it has blocks of code';
  // The page hands back what it shows to a depth: a list inside lists four deep, with marks and links in it, is past it.
  if (body.some((b) => 'depth' in b && (b.depth ?? 0) > LIVE_LIST_DEPTH)) return 'it has lists nested too deeply';
  // The page's copy of it is larger than its text: kept well under what one message from the page takes.
  if (JSON.stringify(body).length > MAX_MESSAGE_CHARS / 4) return 'it is too long';
  return null;
}

/** Why the excerpt is not written on the page: the page's editor keeps one line, and would join the excerpt's lines. */
export const liveExcerptProblem = (excerpt: string | undefined): string | null =>
  excerpt && /\n/.test(excerpt.trim()) ? 'it has more than one line' : null;

/**
 * Whether a post can be written in Live: its collection gives it a page of its own, made from a layout that shows at
 * least one field Live writes, and the post has an address. Null when it can; else why not.
 */
export function liveUnavailable(collection: Collection, entry: EntryDoc): string | null {
  if (!hasDetailPages(collection.settings)) return 'This collection’s entries have no page of their own.';
  if (entryRoute(collection, entry) === undefined) return 'This entry has no address yet.';
  if (!liveFieldNodes(collection).size) return 'This collection’s layout shows none of the fields Live writes.';
  return null;
}

/**
 * The fields the layout has a place for that the page does not show for this entry: empty ones its layout leaves out
 * (an excerpt or a picture not given yet, no text written yet). Live says where each is written instead.
 */
export function liveHiddenFields(collection: Collection, entry: EntryDoc): LiveField[] {
  const shown = new Set(liveFieldNodes(collection).values());
  const empty: Record<LiveField, boolean> = {
    title: !entry.title,
    excerpt: !entry.excerpt?.trim(),
    body: !Array.isArray(entry.body) || entry.body.length === 0,
    featuredImage: !entry.featuredImage
  };
  return (['title', 'excerpt', 'body', 'featuredImage'] as const).filter((f) => shown.has(f) && empty[f]);
}

/**
 * How a link on the page reads back: as the writer reads its own (a page, an entry or a file it stores by ID), else by
 * the address the page shows it with, an entry's page and a collection's index included, as the canvas reads one.
 */
export function liveArticleRead(state: ProjectState): ArticleRead {
  const own = articleLinks(state);
  const indexes = collectionIndexRoutes(state);
  const routes = linkRoutes(state);
  return { link: (href, newTab, rel) => own.link(href, newTab, rel) ?? linkFromTarget(href, state.pages, newTab, rel, indexes, routes) };
}

/**
 * How a Live edit reads the links of the page's copy: as `addresses` had their addresses (the latest project in which
 * every address went where it went as the edit began, or since it first had a page), and an address it had not as the
 * project has it now. The edit is asked back as soon as an address goes elsewhere (liveAddressesMoved), so every link
 * typed or pasted in it went where the page said.
 */
function liveLinkRead(state: ProjectState, addresses?: ProjectState): ArticleRead {
  const now = liveArticleRead(state);
  if (!addresses || addresses === state) return now;
  const then = liveArticleRead(addresses);
  return { link: (href, newTab, rel) => then.link(href, newTab, rel) ?? now.link(href, newTab, rel) };
}

/** Where each address of the site a link can go goes: pages, collection indexes, entries, terms and files. */
const addressBooks = new WeakMap<ProjectState, Map<string, string>>();
function addressBook(state: ProjectState): Map<string, string> {
  let book = addressBooks.get(state);
  if (book) return book;
  book = new Map();
  for (const [at, to] of Object.entries(linkRoutes(state))) book.set(at, JSON.stringify(to));
  for (const [id, at] of Object.entries(collectionIndexRoutes(state))) book.set(at.toLowerCase(), `collection:${id}`);
  for (const p of Object.values(state.pages ?? {})) if (p?.route) book.set(p.route.toLowerCase(), `page:${p.id}`);
  addressBooks.set(state, book);
  return book;
}

/**
 * Whether an address `began` had goes somewhere else in `now`, or nowhere (a page moved, removed, or another taking its
 * address): text being typed on a page from `began` is handed back then, before a link to it can be read otherwise.
 */
export function liveAddressesMoved(began: ProjectState, now: ProjectState): boolean {
  if (began === now) return false;
  const then = addressBook(began);
  const after = addressBook(now);
  for (const [at, to] of then) if (after.get(at) !== to) return true;
  return false;
}

/**
 * The entry's text as the page hands it back (its copy of what the edited element holds), in the form the writer
 * stores, with the links of `before` that the page shows as words alone put back on them. Null for a copy that is not
 * one. `began`: the project the edit began in, which its page showed: links are judged shown as it had them, and read
 * (liveLinkRead) with its addresses, or those of `addresses`, the latest project with every one of them unmoved.
 */
export function liveBodyFromCopy(
  copy: unknown,
  state: ProjectState,
  before: RichText,
  began?: ProjectState,
  addresses: ProjectState | undefined = began
): RichText | null {
  const dom = richDom(copy);
  if (!dom) return null;
  const shown = began ?? state;
  const { blocks } = blocksFromDom(dom, state.pages, liveLinkRead(state, addresses));
  return keepUnshownLinks(
    before,
    blocks,
    linkShown(shown, () => !siteFeedGap(shown))
  );
}

/** Whether an edit is open on Live's page now, as the frame showing it says (one at a time: the writer in front). */
let liveEditing: (() => boolean) | null = null;

/** The Live frame says how to tell whether an edit is open on its page; returns the unregister. */
export function setLiveEditing(open: () => boolean): () => void {
  liveEditing = open;
  return () => {
    if (liveEditing === open) liveEditing = null;
  };
}

/** Whether text is being typed on Live's page now: Edit → Undo and Redo are then the page's own, inside that text. */
export const liveEditOpen = (): boolean => !!liveEditing?.();

/** The words of rich text in reading order, spaces collapsed: what the page shows of it, whatever its marks and links. */
export function richWords(text: RichText): string {
  const runs = (spans: Array<{ text: string }>) => spans.map((s) => s.text).join('');
  const parts: string[] = [];
  for (const b of text) {
    if ('spans' in b) parts.push(runs(b.spans));
    else if ('items' in b) for (const item of b.items) parts.push(runs(item));
    else if (b.type === 'table') for (const row of b.rows) for (const cell of row) parts.push(runs(cell));
    else if (b.type === 'image' && b.caption) parts.push(b.caption);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** A line of words as the page shows it: spaces collapsed, ends trimmed. */
export const lineWords = (text: string | undefined | null): string => (text ?? '').replace(/\s+/g, ' ').trim();

/**
 * Text in the form the page hands it back whatever spelling it was saved with, to tell whether the page shows the text
 * the project holds: a non-breaking space comes back as a space, a phone number as the generator dials it, and a list
 * item with no words not at all. Anything the page shows otherwise (a link it leaves off) is not the same text.
 */
export function liveComparable(text: RichText): string {
  const span = (s: RichSpan): RichSpan => {
    const out: RichSpan = { ...s, text: s.text.replace(/ /g, ' ') };
    if (out.link?.type === 'tel') out.link = { ...out.link, target: dialString(out.link.target) };
    return out;
  };
  const run = (spans: RichSpan[]) => spans.map(span);
  return JSON.stringify(
    text.map((b) =>
      'spans' in b
        ? { ...b, spans: run(b.spans) }
        : 'items' in b
          ? { ...b, items: b.items.filter((item) => item.some((s) => s.text.trim())).map(run) }
          : b.type === 'table'
            ? { ...b, rows: b.rows.map((row) => row.map(run)) }
            : b
    )
  );
}
