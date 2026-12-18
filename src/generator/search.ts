/**
 * Site search: visitors of the exported website search the titles and content of its pages and go to the one they
 * want. The generator writes two plain files into the site's runtime folder while a component of the site uses
 * them: the code that searches (`site-search.js`) and the index of the pages it searches (`search-index.js`). The
 * index loads as a script of its own the first time a visitor searches, so a page that never searches never loads
 * it, and the static build names it after its content, so no browser keeps reading an old copy after a new export.
 *
 * The index lists the site's pages in page order, then each collection's landing page (the first page of its index),
 * then its published collection entries (blog posts and the like), less drafts and those the author hides from site
 * search, each with its current address, its title, its language and the way that runs, the browser title the author
 * gave it, its description, and the words it shows: the content the page itself renders (never the shared header and
 * footer, which every page has), or an entry's excerpt, text and the words of its layout. A landing page is found by its
 * heading, the collection's own description and the words of its own layout: what it lists is the entries', each found,
 * or hidden, by its own settings. Old addresses kept for renamed pages and posts
 * only send visitors on, so they are never results; a page found always links to where it is now.
 */
import { SCREEN_SIZES, responsiveScopesAt } from '@shared/responsive-scopes';
import { customDisplay } from '@shared/styles';
import { collectionProtected, entryProtected, pageProtected } from '@shared/route-protection';
import type {
  Collection,
  ComponentDefinition,
  EntryDoc,
  GraphNode,
  InstanceNode,
  LinkValue,
  NodeTree,
  PageDoc,
  ProjectState,
  ResponsiveStyles,
  TableValue
} from '@shared/types';
import { isBinding, isEntryBinding, slotChildren } from '@shared/types';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { cellWords } from '@shared/table-cells';
import {
  archiveLayout,
  codePartsHidden,
  entryArticle,
  evaluate,
  fromRow,
  placementField,
  hiddenInDesignEverywhere,
  renderedContent,
  shippedCode,
  walkRendered,
  type RenderedContent
} from './checks';
import { showsBody } from './entry-template';
import { isMenuSection, menuSection } from './menu-section';
import { isScheduleSection, scheduleSection } from './schedule-section';
import { shownComparePlans } from './compare-plans';
import { siteEntries } from '@shared/collections';
import { archiveWords, collectionIndexRoutes } from '@shared/archives';
import { resolveLink } from './index';
import { isDraftPage } from '@engine/published-state';
import { publishedState } from '@engine/published-state';
import { shippedOutline } from './shipped-outlines';
import { publishesTable } from './table-content';
import { rendersAsShipped } from '@engine/shipped-copy';
import { siteMount } from '@shared/crawler-policy';
import { publicUrl } from '@shared/public-url';
import { searchService } from '@shared/site-search';
import { collectionDirection, collectionLanguage, pageDirection, pageLanguage, type TextDirection } from '@shared/languages';
import { entryTermLabels } from '@shared/entry-fields';

/** The search code, imported by the Site search component from the runtime folder. */
export const SEARCH_HELPER_FILE = 'site-search.js';
/** The index of the pages, loaded by the search code when a visitor first searches. */
export const SEARCH_INDEX_FILE = 'search-index.js';

/** One page as search knows it. */
export interface SearchEntry {
  route: string;
  title: string;
  /** The language it is written in, as a code, and the way its text runs: a search finds the pages in its own first. */
  language: string;
  dir: TextDirection;
  /** The browser title the author gave the page, when it says something other than its title. */
  alias?: string;
  description?: string;
  /** The words the page shows, one line per field. */
  text: string;
}

/** Text on one line. A value that is not text (a hand-edited document) is no text. */
const oneLine = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/**
 * Whether a page is left out of the site's own search. Read as the Inspector's switch reads it, so a hand-edited
 * value the switch shows as on hides the page too.
 */
export function searchHidden(page: PageDoc): boolean {
  return !!page.seo?.searchHidden;
}

const SIZES = SCREEN_SIZES;

/** Whether a size's own rule says anything about how the layer displays: a hide or show, an arrangement, or custom CSS. */
const touchesDisplay = (props: ResponsiveStyles['base']) =>
  !!props && (props.hidden !== undefined || props.layout !== undefined || props.customCss !== undefined);

/**
 * Whether a size's own rule writes a display of its own: a show, an arrangement, or custom CSS naming display. Other
 * custom CSS (a colour) leaves a narrower size's hide reaching it in force.
 */
const setsDisplay = (props: ResponsiveStyles['base']) =>
  !!props && (props.hidden !== undefined || props.layout !== undefined || customDisplay(props.customCss) !== undefined);

/**
 * Whether a layer's own styles certainly hide it at every size, in the two ways the generated CSS leaves no doubt:
 * each size hides it in its own rule (the size rules come last, and the hide is each rule's last word), or the
 * every-size rule hides it ("Hide at every size") and nothing after that rule says anything about its display. Any
 * other mix is read as shown, so its text stays searchable rather than visible text going missing.
 */
export function hiddenEverywhere(styles: ResponsiveStyles | undefined): boolean {
  if (!styles) return false;
  // Each size hidden by the last of its sizes' rules to say anything of its display (Desktop's reach a Wide screen).
  const sizeHides = (size: (typeof SIZES)[number]) =>
    responsiveScopesAt(size).reduce<boolean | undefined>(
      (h, s) => (s === 'base' ? h : styles[s]?.hidden === true ? true : setsDisplay(styles[s]) ? false : h),
      undefined
    ) === true;
  if (SIZES.every(sizeHides)) return true;
  const baseCss = styles.base?.customCss;
  return (
    styles.base?.hidden === true &&
    !(typeof baseCss === 'string' && /display/i.test(baseCss)) &&
    SIZES.every((size) => !touchesDisplay(styles[size]))
  );
}

/**
 * A placement of the theme's own code, as it ships, hidden whole at every size by its placement: its markup has one
 * root with its slots inside, so what its slots show hides with it. Other code may render a slot outside its root.
 */
export function shippedCodeHidden(state: ProjectState, n: GraphNode): boolean {
  const def = n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return (
    n.kind === 'instance' && def?.kind === 'code' && def.owner === 'theme' && rendersAsShipped(def) && codePartsHidden(def, n, ['root'])
  );
}

/**
 * The page's layers that hide themselves at every size, with everything inside them: nothing there is shown to
 * visitors, so nothing there is found. A placement hides by its own root override, which nothing else shows again.
 */
export function hiddenLayers(tree: NodeTree): Set<string> {
  const out = new Set<string>();
  const hide = (id: string) => {
    if (out.has(id)) return;
    out.add(id);
    const n = tree.nodes[id];
    const inside =
      n?.kind === 'element' ? n.children : n?.kind === 'instance' ? Object.keys(n.slots ?? {}).flatMap((k) => slotChildren(n, k)) : [];
    for (const c of inside) hide(c);
  };
  for (const n of Object.values(tree.nodes))
    if (n && typeof n === 'object' && hiddenEverywhere(n.kind === 'instance' ? n.overrides?.root : n.styles)) hide(n.id);
  return out;
}

/**
 * The words a page shows, one line per field that shows any, in the order the page shows them: its text, rich text,
 * button labels and list items, with the words of Foundation's sections that only the designs standing for their
 * markup know of (shownWords), a section's before its layer's other words and its table's or comparison's after them.
 * A line shown twice is listed once.
 */
export function pageText(state: ProjectState, page: PageDoc): string {
  return [...treeLines(state, page)].join('\n');
}

/** What a walk of a collection's layout leaves out of its words, each of them found, or not, somewhere else. */
interface Leave {
  /** The entry layout the walked page was read from: what it shows of FOUND_OTHERWISE fields and terms is left out. */
  template?: NodeTree;
  /** Whether what a computed list shows (a list of posts) is left out: the words of other documents. */
  rows?: boolean;
}

/** pageText's lines, of a page or of a collection's layout. */
function treeLines(state: ProjectState, tree: NodeTree, leave: Leave = {}): Set<string> {
  const hidden = hiddenLayers(tree);
  const shown = shownWords(state, tree, hidden, leave);
  const content: Array<{ layer: string; line: string }> = [];
  for (const c of renderedContent(state, tree)) {
    // Where a link goes is not something the visitor reads, and what custom code shows of a setting is unknown. A
    // table's words come from shownWords, which leaves out a table a design hides.
    if (
      c.kind !== 'text' ||
      c.custom ||
      c.standby ||
      hidden.has(c.nodeId) ||
      tableWord(c) ||
      (leave.rows && c.computed) ||
      foundOtherwise(readsEntry(leave.template, c))
    )
      continue;
    const line = oneLine(textOf(c.value, c.rich));
    if (line) content.push({ layer: c.nodeId, line });
  }
  const last = new Map(content.map((c, i) => [c.layer, i]));
  const at = new Map(shown.order.map((l, i) => [l, i]));
  const out = new Set<string>();
  const put = (lines: readonly string[]) => {
    for (const line of lines) out.add(line);
  };
  const done = new Set<string>();
  // A layer whose words only the second walk finds goes where that walk met it, after the layers before it.
  let next = 0;
  const through = (layer: string | undefined) => {
    const stop = layer === undefined ? shown.order.length : (at.get(layer) ?? -1);
    for (; next < stop; next++) {
      const l = shown.order[next];
      if (done.has(l) || last.has(l)) continue;
      done.add(l);
      put(shown.outline(l));
      put(shown.extra(l));
    }
    if (next === stop) next++;
  };
  content.forEach((c, i) => {
    if (!done.has(c.layer)) {
      through(c.layer);
      done.add(c.layer);
      put(shown.outline(c.layer));
    }
    out.add(c.line);
    if (last.get(c.layer) === i) put(shown.extra(c.layer));
  });
  through(undefined);
  return out;
}

/** A table's column name or cell, which search reads with the table (shownWords), never as a field of its own. */
const tableWord = (c: RenderedContent) => !!c.inTable;

/** A field's words as plain text: rich text as its words, a number as written. */
function textOf(value: unknown, rich: boolean | undefined): string {
  if (typeof value === 'string' || typeof value === 'number') return rich && typeof value === 'string' ? plain(value) : String(value);
  return rich && Array.isArray(value) ? plain(value) : '';
}

/**
 * The words of Foundation's sections as the Markdown copies read them (generator/markdown.ts): through the designs
 * that stand for their markup (shipped-outlines.ts), which know the words the canvas cannot type over (a featured
 * card, both prices of a billing switch, a tab's name), the cells of the theme's plan comparison, and every table a
 * component shows in full (#3443, TableProp.published), whatever draws it. Like
 * the Markdown, it reads the panels a page ships while its state hides them (a tab not chosen yet), which visitors
 * reach, and leaves out what is hidden at every size: the page's own layers (`hidden`), and a section's parts its
 * placement hides.
 */
function shownWords(
  state: ProjectState,
  tree: NodeTree,
  hidden: Set<string>,
  leave: Leave
): { order: string[]; outline: (layer: string) => string[]; extra: (layer: string) => string[] } {
  const order: string[] = [];
  const outlined = new Map<string, string[]>();
  const extras = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, layer: string, values: readonly unknown[]) => {
    for (const v of values) {
      const text = oneLine(typeof v === 'number' ? String(v) : v);
      if (!text) continue;
      const lines = to.get(layer);
      if (lines) lines.push(text);
      else to.set(layer, [text]);
    }
  };
  const outlines = new WeakSet<ComponentDefinition>();
  // Whether what is shown is left out: `binding` is what reads it, and `prop` the placement's own property it comes from.
  // Only the words are dropped: every value stays as the website has it, so conditions and lists read the same.
  const left = (binding: unknown, scope: Parameters<typeof fromRow>[1], layer: string, prop: string | undefined) =>
    (!!leave.rows && fromRow(binding, scope)) || (prop !== undefined && foundOtherwise(entryProp(leave.template, layer, prop)));
  walkRendered(state, tree, {
    kept: true,
    // Every layer of the page in its order, for the words of one that shows nothing else.
    enter: (n) => void order.push(n.id),
    outline: (def) => {
      const o = shippedOutline(state, def);
      if (o) outlines.add(o);
      return o;
    },
    prune: (n, scope, reportId, def) =>
      hidden.has(reportId) ||
      (!!def?.tree && def.tree.nodes[n.id] === n && hiddenInDesignEverywhere(def, n.id, scope)) ||
      shippedCodeHidden(state, n),
    text: (n, scope, reportId, _inDef, def) => {
      if (def && outlines.has(def) && !left(n.text, scope, reportId, placementField(n.text, scope)?.prop))
        add(outlined, reportId, [textOf(evaluate(n.text, scope), n.rich)]);
    },
    link: (n, scope, reportId, _inDef, _ownId, def) => {
      if (!def || !outlines.has(def) || left(n.label, scope, reportId, placementField(n.label, scope)?.prop)) return;
      // A button with nowhere to go is left out of the site; a plain link still shows its words.
      const appearance = String(evaluate(n.appearance, scope) ?? '');
      if (appearance === 'plain' || appearance === 'link' || resolveLink(evaluate(n.link, scope) as LinkValue | undefined, { state }))
        add(outlined, reportId, [evaluate(n.label, scope)]);
    },
    code: (def, values, reportId, _placement, n, scope, inDef) => {
      if (codePartsHidden(def, n, ['root'])) return;
      const shipped = rendersAsShipped(def);
      const dataTable = shipped && shippedCode(state, def) === 'data.table';
      // Every table a component shows in full (#3443), whatever draws it; the theme's Data table is read below.
      if (!dataTable) {
        for (const key of Object.keys(def.properties)) {
          if (!publishesTable(def, key)) continue;
          const binding = Object.hasOwn(n.props, key) ? n.props[key] : undefined;
          if (!left(binding, scope, reportId, inDef ? placementField(binding, scope)?.prop : key))
            add(extras, reportId, tableWords(values[key]));
        }
      }
      // The theme's own table and comparison, as the app ships them: any other code's markup decides what it shows.
      if (!shipped) return;
      const props = Object.fromEntries(
        Object.entries(values).filter(([key]) => {
          const binding = Object.hasOwn(n.props, key) ? n.props[key] : undefined;
          // A list connected to a collection shows its entries' rows, as a computed list does.
          if (leave.rows && Object.hasOwn(n.listSources ?? {}, key)) return false;
          return !left(binding, scope, reportId, inDef ? placementField(binding, scope)?.prop : key);
        })
      );
      if (def.componentId === 'pricing.compare') add(extras, reportId, comparisonWords(state, def, props, n));
      else if (isMenuSection(def)) {
        const { heading, groups } = menuSection(def, props, n);
        // Before the words its canvas marks, which come in the items' own order: the page shows them by category.
        add(outlined, reportId, [
          props.eyebrow,
          heading,
          props.lead,
          ...groups.flatMap((g) => [g.label, ...g.items.flatMap((it) => [it.name, it.price, it.description, ...it.badges])]),
          props.note
        ]);
      } else if (isScheduleSection(def)) {
        const { heading, days } = scheduleSection(def, props, n);
        // Before the words its canvas marks, in the order the page shows them: each item's time before its title.
        add(outlined, reportId, [
          props.eyebrow,
          heading,
          props.lead,
          ...days.flatMap((d) => [d.label, ...d.items.flatMap((it) => [it.time, it.title, it.details, it.place])]),
          // Its button, unless it goes nowhere or the placement hides it, as the site leaves it out.
          !codePartsHidden(def, n, ['action']) && resolveLink(props.actionLink as LinkValue | undefined, { state }) ? props.actionLabel : ''
        ]);
      } else if (dataTable) add(extras, reportId, tableWords(props.table));
    }
  });
  return { order, outline: (layer) => outlined.get(layer) ?? [], extra: (layer) => extras.get(layer) ?? [] };
}

/** A table's words: its column names, then each row's cells in the columns' order. */
function tableWords(value: unknown): unknown[] {
  const table = value as Partial<TableValue> | null;
  const columns = Array.isArray(table?.columns) ? table.columns.filter((c) => c && typeof c === 'object' && typeof c.id === 'string') : [];
  const rows = (Array.isArray(table?.rows) ? table.rows : []).filter(
    (r) => r && typeof r === 'object' && r.cells && typeof r.cells === 'object'
  );
  const out: unknown[] = columns.map((c) => c.label);
  // A cell's words, as visitors read them: never its marks or where its links go.
  for (const r of rows) for (const c of columns) out.push(cellWords(Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : []));
  return out;
}

/**
 * Foundation's comparison of plans, as the release shows it (and its Markdown writes it): each plan (the third and
 * fourth only while they are named) with its price and period, each feature with its detail and each plan's value
 * and note (the included and excluded labels where a plan uses them), and the plans' buttons that go somewhere. A
 * part its placement hides at every size is left out.
 */
function comparisonWords(state: ProjectState, def: ComponentDefinition, props: Record<string, unknown>, n: InstanceNode): unknown[] {
  const hiddenPart = (part: string, itemId?: string) => codePartsHidden(def, n, [part], itemId);
  const plans = shownComparePlans(props, (name) => !!oneLine(name));
  const schema = def.properties.features;
  const fields = schema?.type === 'list' ? schema.fields : {};
  // A row's value the placement never set is its field's default, as the site fills it in; a list handed in by the
  // design around it arrives as that design gives it.
  const filled = !isBinding(n.props.features);
  const field = (r: Record<string, unknown>, k: string) =>
    Object.hasOwn(r, k) || !filled ? r[k] : Object.hasOwn(fields, k) ? (fields[k] as { default?: unknown }).default : undefined;
  const features = Array.isArray(props.features)
    ? (props.features as Array<Record<string, unknown>>).filter((r) => r && typeof r === 'object')
    : [];
  const shown = !hiddenPart('plans');
  const out: unknown[] = plans.flatMap((p) => [p.name, ...(shown ? [hiddenPart('price') ? '' : p.price, p.period] : [])]);
  for (const r of features) {
    const id = typeof r.id === 'string' ? r.id : undefined;
    out.push(hiddenPart('feature', id) ? '' : field(r, 'feature'), field(r, 'detail'));
    for (const p of plans) {
      const v = field(r, p.key);
      out.push(v === 'included' ? props.includedLabel : v === 'excluded' ? props.excludedLabel : '', field(r, `${p.key}Note`));
    }
  }
  for (const p of plans) if (resolveLink(p.actionLink as LinkValue | undefined, { state })) out.push(p.actionLabel);
  return out;
}

function plain(value: unknown): string {
  try {
    return richTextToPlain(toRichText(value));
  } catch {
    return '';
  }
}

/**
 * Whether an entry is left out of the site's own search. Read as the post writer's switch reads it, as a page's is.
 */
export function entrySearchHidden(entry: EntryDoc): boolean {
  return !!entry.seo?.searchHidden;
}

/**
 * The entry fields a record's layout shows that search does not read from its page: the title, excerpt and text, found
 * as the entry's own, and the links to the entries before and after it, which name other records.
 */
const FOUND_OTHERWISE: ReadonlySet<string> = new Set([
  'title',
  'excerpt',
  'body',
  'prevEntry',
  'prevEntry.title',
  'prevEntry.label',
  'nextEntry',
  'nextEntry.title',
  'nextEntry.label',
  'entryNavLabel'
]);

/** Whether an entry field is the names of the entry's terms, which search reads from the entry, not its page. */
const readsTerms = (field: string | undefined): boolean =>
  field !== undefined && (field.startsWith('terms.') || field === 'categories' || field === 'categories.links' || field === 'tags.links');

/** Whether an entry field a layout shows is one search reads from the entry, or leaves to another record. */
const foundOtherwise = (field: string | undefined): boolean => field !== undefined && (FOUND_OTHERWISE.has(field) || readsTerms(field));

/** The entry field a placement's property reads, by the layout's own binding at that node. */
function entryProp(template: NodeTree | undefined, layer: string, prop: string): string | undefined {
  const node = template?.nodes && Object.hasOwn(template.nodes, layer) ? template.nodes[layer] : undefined;
  const props = node && 'props' in node ? (node.props as Record<string, unknown> | undefined) : undefined;
  const binding = props && Object.hasOwn(props, prop) ? props[prop] : undefined;
  return isEntryBinding(binding) ? binding.$entry : undefined;
}

/** The entry field a piece of an entry's page reads, by the layout's own binding at the node that shows it. */
function readsEntry(template: NodeTree | undefined, c: RenderedContent): string | undefined {
  const node =
    template?.nodes && Object.hasOwn(template.nodes, c.nodeId)
      ? (template.nodes[c.nodeId] as unknown as Record<string, unknown>)
      : undefined;
  if (!node || !c.source) return undefined;
  const props = node.props as Record<string, unknown> | undefined;
  const binding =
    c.source.kind === 'node'
      ? node[c.source.field]
      : !('itemId' in c.source && c.source.itemId) && props && Object.hasOwn(props, c.source.prop)
        ? props[c.source.prop]
        : undefined;
  return isEntryBinding(binding) ? binding.$entry : undefined;
}

/**
 * The words of an entry search finds: its excerpt, and its text where its page shows it (a collection layout without
 * the entry's text leaves it off the website, as the Markdown copies do), one line per field that has any. It is also
 * found by everything else its page shows, as a page is: its fields as its layout places them (a price as the site
 * writes it, a choice by its label), and the layout's own words and tables, less what a condition or a hide leaves
 * off its page. Every entry is found by the names of its terms, one line per grouping.
 */
export function entryText(state: ProjectState, collection: Collection, entry: EntryDoc): string {
  // The page in full, its text included, so a section that shows something only beside the text shows it here too;
  // the text itself is read once, from the entry.
  const article = entryArticle(state, collection, entry, { body: true });
  const lines = [oneLine(entry.excerpt), showsBody(collection, article) ? oneLine(plain(entry.body)) : ''];
  // One at a time: a large table's lines are more than one call takes as arguments.
  for (const line of treeLines(state, article, { template: collection.settings.template })) lines.push(line);
  // The names of its terms, in every grouping, whether or not its page shows them: visitors look for an entry by the
  // category, tag or region it is filed under.
  for (const taxonomy of Object.keys(collection.settings.taxonomies ?? {}))
    lines.push(oneLine(entryTermLabels(collection, entry, taxonomy).join(', ')));
  return lines.filter(Boolean).join('\n');
}

/**
 * Every page visitors can find, in page order, then every collection's landing page, by collection ID, then every
 * published entry: the collections by ID, each one's entries in its own order. A search that matches two of them equally
 * lists them in this order. Category and tag archives, and an index's later pages, are never results.
 */
export function buildSearchIndex(state: ProjectState): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    // A draft is not a page of the website: like the sitemap, the index never lists one.
    // Nor a password protected one (#5515): the index is a public file, and its words would give the page away.
    if (!page || searchHidden(page) || isDraftPage(state, page) || pageProtected(state, page)) continue;
    const alias = oneLine(page.seo?.title);
    // A result is a link named by its title: a page with none is named by its browser title, else its address.
    const title = oneLine(page.title) || alias || page.route;
    const entry: SearchEntry = {
      route: page.route,
      title,
      language: pageLanguage(state.site, page),
      dir: pageDirection(state.site, page),
      text: pageText(state, page)
    };
    if (alias && alias !== title) entry.alias = alias;
    const description = oneLine(page.seo?.description);
    if (description) entry.description = description;
    out.push(entry);
  }
  // Drafts leave before addresses are shared out, so a post whose address a draft held first is found where it is.
  const live = publishedState(state);
  // Collections, and their entries, are written in each collection's language.
  const locale = (settings: Collection['settings'] | undefined) => ({
    language: collectionLanguage(live, settings),
    dir: collectionDirection(live, settings)
  });
  for (const [collectionId, route] of Object.entries(collectionIndexRoutes(live))) {
    if (entryProtected(live, collectionId)) continue;
    // Named by the heading it shows. Its description is the author's own only: the one written for search engines in
    // its absence is the site's, which would find every collection by the same words.
    const title = oneLine(archiveWords(live, { collectionId, page: 1, pages: 1 }).heading) || route;
    // And by the words of its own layout, never by what it lists.
    const layout = archiveLayout(live, collectionId);
    const found: SearchEntry = {
      route,
      title,
      ...locale(live.collections[collectionId].settings),
      text: layout ? [...treeLines(live, layout, { rows: true })].join('\n') : ''
    };
    const description = oneLine(live.collections[collectionId].settings.description);
    if (description) found.description = description;
    out.push(found);
  }
  for (const { collection, entry, route } of siteEntries(live)) {
    if (entrySearchHidden(entry) || collectionProtected(collection.settings)) continue;
    const alias = oneLine(entry.seo?.title);
    const title = oneLine(entry.title) || alias || route;
    const found: SearchEntry = { route, title, ...locale(collection.settings), text: entryText(live, collection, entry) };
    if (alias && alias !== title) found.alias = alias;
    const description = oneLine(entry.seo?.description) || oneLine(entry.excerpt);
    if (description) found.description = description;
    out.push(found);
  }
  return out;
}

/** A module path that names the search code, with or without its extension, however the path leads to it. */
const NAMES_HELPER = /['"`][^'"`\n]*site-search(?:\.js)?['"`]/;

/**
 * Whether a component of the site searches it: its code names the search code (however it spells the path there).
 * Naming it without importing it only writes two files the build leaves alone.
 */
export function usesSiteSearch(state: ProjectState): boolean {
  return Object.values(state.components).some(
    (def) => def.kind === 'code' && typeof def.source === 'string' && NAMES_HELPER.test(def.source)
  );
}

/** Whether a code component searches the site: its code names the search code, as usesSiteSearch reads it. */
export function searchesSite(def: ComponentDefinition): boolean {
  return def.kind === 'code' && typeof def.source === 'string' && NAMES_HELPER.test(def.source);
}

/**
 * Code that reads its page's address, not only a form it submits: `location.search`, `new URL(location.href)` or
 * SvelteKit's `page.url.searchParams`, with a `q` parameter read from it (directly, or through a variable).
 */
const READS_ADDRESS = /\blocation\.search\b|new\s+URL\(\s*(?:window\.|document\.)?location(?:\.href)?\s*\)|\bpage\.url\.searchParams\b/;
const READS_Q = /\.get\(\s*['"`]q['"`]\s*\)/;

/**
 * Whether a component runs a search of the site from its page's address (`?q=` in the URL), as the theme's Site search
 * does for a link to a search: its code names the search code and reads the `q` parameter of its page's address.
 */
export function searchesFromAddress(def: ComponentDefinition | undefined): boolean {
  return (
    !!def &&
    def.kind === 'code' &&
    typeof def.source === 'string' &&
    NAMES_HELPER.test(def.source) &&
    READS_ADDRESS.test(def.source) &&
    READS_Q.test(def.source)
  );
}

/** The index as a module: the same pages always give the same bytes. */
export function generateSearchIndex(state: ProjectState): string {
  const data = JSON.stringify(buildSearchIndex(state)).replace(/</g, '\\u003c');
  return `// Generated by SiteOrigin Studio from the pages in siteorigin/pages/ and the collections in siteorigin/collections/. Do not edit: changes are overwritten.\n// The pages Site search finds, in page order, then the collections' landing pages, then the posts.\nexport default ${data};\n`;
}

/** The search code's line naming the SearchSocket service it asks: none, for the site's own index. */
const SERVICE_LINE = `/**
 * The SearchSocket service this website asks (src/shared/site-search.ts in SiteOrigin Studio), with the address the
 * website is published at; null while it searches its own index.
 */
const SERVICE = null;`;

/**
 * How site search and collection browsing compare text, as source for the code they ship: lower case, without accents,
 * every other mark kept with its letter, a Japanese voicing mark joined to its kana. `fold(text)` is the text as compared,
 * and `findTerm(searchTerm(word), texts)` finds a folded word searched for in texts as compared.
 */
export const FOLD_JS = `const ASCII = /^[\\x00-\\x7f]*$/;
/** What belongs to the character before it: an accent or other mark, or an emoji's skin tone. */
const JOINS = /^[\\p{M}\\p{Emoji_Modifier}\\uff9e\\uff9f]/u;
const MARK = /^\\p{M}/u;

/**
 * The marks search ignores: accents on Latin, Greek and Cyrillic letters, the optional points of Hebrew and Arabic
 * (an Arabic hamza or madda too, as Arabic search usually does: "القران" finds "الْقُرْآن"), and variation selectors.
 * Every other mark is part of its letter: a Hindi or Tamil vowel sign ("दिन" is not "दान"), a nukta, a Japanese
 * voicing mark.
 */
const ACCENTS = /(?=\\p{M})[\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\ufe20-\\ufe2f\\u0591-\\u05bd\\u05bf\\u05c1\\u05c2\\u05c4\\u05c5\\u05c7\\u0610-\\u061a\\u064b-\\u065f\\u0670\\u06d6-\\u06dc\\u06df-\\u06e4\\u06e7\\u06e8\\u06ea-\\u06ed\\u302e\\u302f\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}]/gu;

/** One character as search compares it: lower case, without accents, a final sigma like any other and a sharp s as "ss". */
function foldChar(c) {
	if (c.charCodeAt(0) < 0x80) return c.toLowerCase();
	const d = c.normalize('NFKD');
	return (d.includes('\\u3099') || d.includes('\\u309a') ? d.normalize('NFC') : d).replace(ACCENTS, '').toLowerCase().replace(/\\u03c2/g, '\\u03c3').replace(/\\u00df/g, 'ss');
}

/**
 * Adds the next folded character to the folded characters so far, and returns how many it added. A Japanese voicing
 * mark is part of its kana ("か" and "が" are different letters), so it joins the kana before it, however the text
 * spells it, precomposed or not: that adds none. Any other mark kept joins the letter before it in Unicode's order, so
 * marks typed in either order compare the same ("กุ้ง" with its tone mark typed before its vowel sign is "กุ้ง").
 */
function join(parts, f) {
	if (!f) return 0;
	if (parts.length && (f === '\\u3099' || f === '\\u309a')) {
		const last = parts[parts.length - 1];
		const c = (last.slice(-1) + f).normalize('NFC');
		if (c.length === 1) {
			parts[parts.length - 1] = last.slice(0, -1) + c;
			return 0;
		}
	}
	if (parts.length && MARK.test(f)) {
		const last = parts[parts.length - 1];
		const c = (last + f).normalize('NFD');
		if (c.length === last.length + f.length) {
			parts[parts.length - 1] = c;
			return f.length;
		}
	}
	parts.push(f);
	return f.length;
}

/** Text as search compares it. */
function fold(text) {
	if (ASCII.test(text)) return text.toLowerCase();
	const parts = [];
	for (const c of text) join(parts, foldChar(c));
	return parts.join('');
}

/** Chinese characters and Japanese kana, whose words are written without spaces between them. */
const UNSPACED = /[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]/u;
/** A word long enough to tell something by: two characters or more. */
const LONG = /^.{2}/su;
/** A single character that says something by itself ("犬", a dog): a Chinese character, but not a common particle. */
const TELLING = /^(?![的了之和与與])\\p{Script=Han}$/u;
const PUNCTUATION = /^\\p{P}+$/u;
let segmenter;

/**
 * A folded word searched for, and what finds it when it is not found whole: for Chinese or Japanese typed without
 * spaces ("小児科予約"), the words in it ("小児科" and "予約"), as the browser's dictionary tells them apart. All of
 * them are needed (\`parts\`). A result marks (\`marks\`) the longer ones and telling single characters, not kana or
 * letters on their own, which show nearly anywhere. Punctuation only parts the words. A word with fewer than two
 * different longer ones in it ("東京都") is only found whole.
 */
function searchTerm(word) {
	const term = { word, parts: null, marks: null };
	if (!UNSPACED.test(word) || typeof Intl.Segmenter !== 'function') return term;
	segmenter ??= new Intl.Segmenter('ja', { granularity: 'word' });
	const parts = new Set();
	const marks = new Set();
	const long = new Set();
	// Composed again first: folding takes Korean syllables apart, and the dictionary reads them whole.
	for (const s of segmenter.segment(word.normalize('NFC'))) {
		if (PUNCTUATION.test(s.segment)) continue;
		if (!s.isWordLike) return term;
		const part = fold(s.segment);
		parts.add(part);
		if (LONG.test(s.segment)) long.add(part);
		if (LONG.test(s.segment) || TELLING.test(s.segment)) marks.add(part);
	}
	if (long.size > 1) {
		term.parts = [...parts];
		term.marks = [...marks];
	}
	return term;
}

/** What of a word searched for to mark in folded texts: the word, else the words in it; null when they have neither. */
function findTerm(term, texts) {
	const has = (w) => texts.some((t) => t.includes(w));
	if (has(term.word)) return [term.word];
	return term.parts && term.parts.every(has) ? term.marks : null;
}
`;

/**
 * The search code as the website runs it. Plain JavaScript with no dependencies, so the site needs nothing else to
 * search. Matching ignores case and accents ("cafe" finds "Café") but not Japanese voicing marks ("かぎ" is not "かき") or
 * the vowel signs of scripts such as Hindi and Tamil ("दिन" is not "दान"), and a page matches when every word searched for
 * is in its title, browser title, description or content (Chinese or Japanese typed without spaces by the words in it,
 * after pages that have it as typed). A page named exactly by the search comes first, then pages
 * whose title has the words as a phrase, then pages that have the phrase anywhere, then the rest, each group in page
 * order. Highlights and passages are cut where they never split a character from its accents.
 */
export const SEARCH_JS = `// Generated by SiteOrigin Studio. Site search for this website: finds the pages that have every word searched for.

/** The pages that can be found, from the index generated with the site. Loaded the first time a visitor searches. */
export function loadPages() {
	return import('./${SEARCH_INDEX_FILE}').then((m) => m.default);
}

${SERVICE_LINE}

/** How many results show at once. */
export const SHOWN = 20;
/** About how many characters of a page's text show under its title, and how many of them come before the match. */
const EXCERPT = 180;
const LEAD = 60;

${FOLD_JS}
/**
 * Text as search compares it, with where each folded character's character starts and ends in the text, so a match
 * maps back to what the visitor sees (\`from\` and \`to\` are absent when they are the same).
 */
function foldMap(text) {
	if (ASCII.test(text)) return { text: text.toLowerCase() };
	const parts = [];
	const from = [];
	const to = [];
	let i = 0;
	for (const c of text) {
		const f = foldChar(c);
		const added = join(parts, f);
		if (!added && f) to[to.length - 1] = i + c.length;
		for (let k = 0; k < added; k++) {
			from.push(i);
			to.push(i + c.length);
		}
		i += c.length;
	}
	return { text: parts.join(''), from, to };
}

const startOf = (f, at) => (f.from ? f.from[at] : at);
const endOf = (f, end) => (f.to ? f.to[end - 1] : end);

/**
 * The nearest place at or after \`i\` that splits no character: not inside a surrogate pair, not before the accents
 * of the character before it, not inside a sequence joined by a zero-width joiner.
 */
function settle(text, i) {
	while (i > 0 && i < text.length) {
		const code = text.charCodeAt(i);
		const before = text.charCodeAt(i - 1);
		if (code >= 0xdc00 && code <= 0xdfff && before >= 0xd800 && before <= 0xdbff) i++;
		else if (code === 0x200d || before === 0x200d || JOINS.test(text.slice(i, i + 2))) i += text.codePointAt(i) > 0xffff ? 2 : 1;
		else break;
	}
	return i;
}

/** The words searched for, folded. */
export function searchWords(query) {
	return fold(String(query ?? '')).split(/\\s+/).filter(Boolean);
}

// Each page is folded once, the first time it is searched.
const prepared = new WeakMap();
function prepare(page) {
	let p = prepared.get(page);
	if (!p) {
		const f = (s) => (typeof s === 'string' && s ? fold(s) : '');
		p = { title: f(page.title), alias: f(page.alias), description: f(page.description), text: f(page.text) };
		prepared.set(page, p);
	}
	return p;
}

/**
 * Short text as parts to show, every place a word searched for is in it marked: overlapping places are one mark,
 * and so are places only spaces part, so a phrase found reads as one.
 */
function highlight(text, words) {
	const f = foldMap(text);
	const ranges = [];
	for (const w of words) {
		for (let at = f.text.indexOf(w); at >= 0; at = f.text.indexOf(w, at + 1)) ranges.push([startOf(f, at), settle(text, endOf(f, at + w.length))]);
	}
	ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	const out = [];
	let at = 0;
	let open = null;
	const close = () => {
		if (open[0] > at) out.push({ text: text.slice(at, open[0]), mark: false });
		out.push({ text: text.slice(open[0], open[1]), mark: true });
		at = open[1];
	};
	for (const r of ranges) {
		if (open && (r[0] <= open[1] || !text.slice(open[1], r[0]).trim())) open[1] = Math.max(open[1], r[1]);
		else {
			if (open) close();
			open = [r[0], r[1]];
		}
	}
	if (open) close();
	if (text.length > at) out.push({ text: text.slice(at), mark: false });
	return out;
}

/** Where the character a place in the folded text came from starts in the text. Reads no further than that place. */
function originalAt(text, at) {
	if (ASCII.test(text)) return at;
	const parts = [];
	let folded = 0;
	let i = 0;
	for (const c of text) {
		folded += join(parts, foldChar(c));
		if (folded > at) return i;
		i += c.length;
	}
	return i;
}

/**
 * A line that ends its own sentence or leads into the next (a semicolon is also how Greek asks), whatever closes
 * after it: quotes, brackets, marks, and the space French puts before a closing quote.
 */
const ENDED = /[\\p{Sentence_Terminal}…:：;][\\p{Quotation_Mark}\\p{Pe}\\p{Bidi_Control}\\p{M}\\s]*$/u;

/**
 * A passage as parts to show. Each line of a page's text is a field of its own, so where a line has no punctuation to
 * end it (a heading, a button label), a dot keeps it apart from the next. The dot is never marked.
 */
function fields(text, words) {
	const out = [];
	let run = '';
	for (const line of text.split('\\n').filter(Boolean)) {
		if (run && !ENDED.test(run)) {
			out.push(...highlight(run, words), { text: ' · ', mark: false });
			run = '';
		}
		run += (run ? ' ' : '') + line;
	}
	out.push(...highlight(run, words));
	return out;
}

/** A passage of the text around a place in its folded form (its start, without one), cut at spaces where it can. */
function passage(text, words, at) {
	const center = at >= 0 ? originalAt(text, at) : 0;
	let start = Math.max(0, center - LEAD);
	if (start > 0) {
		// From the first space before the match; in writing without spaces, from where the passage would start.
		const space = text.slice(start, center).search(/\\s/);
		start = settle(text, space >= 0 ? start + space + 1 : start);
	}
	let end = Math.min(text.length, start + EXCERPT);
	if (end < text.length) {
		const space = Math.max(text.lastIndexOf(' ', end), text.lastIndexOf('\\n', end));
		end = space > center ? space : settle(text, end);
	}
	const out = fields(text.slice(start, end), words);
	if (start > 0) out.unshift({ text: '…', mark: false });
	if (end < text.length) out.push({ text: '…', mark: false });
	return out;
}

/** Where in folded text a search matched: the whole phrase, else the earliest word. -1 when nothing did. */
function firstMatch(text, words, phrase) {
	const at = text.indexOf(phrase);
	if (at >= 0) return at;
	let first = -1;
	for (const w of words) {
		const i = text.indexOf(w);
		if (i >= 0 && (first < 0 || i < first)) first = i;
	}
	return first;
}

/** The passage that shows why a page matched: from its content, else its description, else how either starts. */
function excerpt(page, p, words, phrase) {
	for (const key of ['text', 'description']) {
		if (!p[key]) continue;
		const at = firstMatch(p[key], words, phrase);
		if (at >= 0) return passage(page[key], words, at);
	}
	const key = p.description ? 'description' : p.text ? 'text' : null;
	return key ? passage(page[key], words, -1) : [];
}

/** Whether a page is written in a language, as the site's layout names it (any case). */
const writtenIn = (page, language) => typeof page.language === 'string' && page.language.toLowerCase() === language;

/**
 * Search the pages. Returns how many pages matched and the first \`limit\` of them, best first, each with its
 * address, its title and a passage of its text, as parts to show with the words searched for marked. Searched from a
 * page in \`language\`, only the pages in that language are found while any of them match; when none does, the pages in
 * other languages are, each with its language and the way its text runs (\`lang\` and \`dir\`) to show it in.
 */
export function searchPages(pages, query, limit = SHOWN, language) {
	const words = searchWords(query);
	if (!words.length || !Array.isArray(pages)) return { total: 0, results: [] };
	const phrase = words.join(' ');
	const terms = [...new Set(words)].map(searchTerm);
	const found = [];
	pages.forEach((page, order) => {
		if (!page || typeof page.route !== 'string') return;
		const p = prepare(page);
		const fields = [p.title, p.alias, p.description, p.text].filter(Boolean);
		const marks = new Set();
		let split = false;
		for (const term of terms) {
			const matched = findTerm(term, fields);
			if (!matched) return;
			if (matched === term.marks) split = true;
			for (const w of matched) marks.add(w);
		}
		let score = 0;
		if (p.title === phrase) score += 1000;
		else if (p.alias === phrase) score += 500;
		if (p.title.includes(phrase)) score += 300;
		else if (p.alias.includes(phrase)) score += 200;
		else if (fields.some((t) => t.includes(phrase))) score += 100;
		for (const w of marks) if (p.title.includes(w) || p.alias.includes(w)) score += 10;
		found.push({ page, p, marks: [...marks], split, score, order });
	});
	const code = typeof language === 'string' && language ? language.toLowerCase() : null;
	const own = code ? found.filter(({ page }) => writtenIn(page, code)) : found;
	const shown = own.length ? own : found;
	// A page that has every word as typed comes before one that only has the words within one.
	shown.sort((a, b) => Number(a.split) - Number(b.split) || b.score - a.score || a.order - b.order);
	return {
		total: shown.length,
		results: shown.slice(0, Math.max(0, limit)).map(({ page, p, marks }) => {
			const result = {
				route: page.route,
				title: typeof page.title === 'string' ? highlight(page.title, marks) : [],
				excerpt: excerpt(page, p, marks, phrase)
			};
			// A page in another language than the one searched from says which, so it reads in its own.
			if (code && typeof page.language === 'string' && !writtenIn(page, code)) {
				result.lang = page.language;
				if (page.dir === 'ltr' || page.dir === 'rtl') result.dir = page.dir;
			}
			return result;
		})
	};
}

/** Text on one line, or nothing for anything that is not text. */
const line = (value) => (typeof value === 'string' ? value.replace(/\\s+/g, ' ').trim() : '');

/** Words for a text directive (\`#:~:text=\`), encoded so none of them reads as its syntax: a dash, comma or ampersand. */
const directive = (text) => encodeURIComponent(text).replace(/-/g, '%2D');

/** The address a root-relative result is read against. A result that names this host still reads as from the root. */
const ROOT = 'https://site.invalid';

/**
 * Where a result of the search service leads on this website: its page's address from the site's root, and the part
 * of the page after it (\`#…\`). The service names a page from the built site's root ("/about/"), or by its full
 * published address on this website. Null for anything else: another website, or an address no link should follow.
 */
function siteAddress(value) {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text || /[\\u0000-\\u001f\\u007f\\\\]/.test(text)) return null;
	const rooted = text.startsWith('/') && !text.startsWith('//');
	if (!rooted && !/^https?:\\/\\//i.test(text)) return null;
	let url;
	try {
		url = new URL(text, ROOT + '/');
	} catch {
		return null;
	}
	if (url.username || url.password) return null;
	let route = url.pathname;
	if (!rooted) {
		const here = typeof location !== 'undefined' ? location.origin : null;
		if (url.origin !== here && url.origin !== SERVICE.origin) return null;
		// A full address is where the website is published: under its sub-path, which the link puts back.
		const base = SERVICE.base;
		if (base) {
			if (route !== base && !route.startsWith(base + '/')) return null;
			route = route.slice(base.length) || '/';
		}
	}
	// The address as a link to the site's page takes it (SvelteKit's resolve reads brackets and parentheses as a route's
	// parameters and groups, and refuses "//"), its page's address as the site writes it: with its closing slash.
	if (!/^(?:\\/[^/[\\]()]+)*\\/?$/.test(route) || /%(?![0-9a-f]{2})|%2f|%5c/i.test(route)) return null;
	try {
		// Escapes that spell no text (invalid UTF-8) are refused by the router as the visitor follows the link.
		decodeURIComponent(route);
	} catch {
		return null;
	}
	if (!route.endsWith('/') && !/\\.[a-z0-9]+$/i.test(route.slice(route.lastIndexOf('/')))) route += '/';
	return { route, hash: url.hash.replace(/:~:.*$/, '').replace(/^#$/, '') };
}

/**
 * The words a result's page is opened at: the heading of the part that matched, else the start of the passage found,
 * when it reads as the page shows it (no Markdown marks). Nothing when neither will do.
 */
function textTarget(row) {
	const chunk = Array.isArray(row.chunks) && row.chunks[0] && typeof row.chunks[0] === 'object' ? row.chunks[0] : {};
	// A heading as the page shows it; one the service shortened says less than the page does.
	const heading = [row.sectionTitle, chunk.sectionTitle].map(line).find((h) => h && !/\\u2026|\\.{3}/.test(h));
	if (heading) return heading;
	// Else the longest run of the passage between the service's ellipses, from its first word.
	const passage = line(typeof chunk.snippet === 'string' ? chunk.snippet : row.snippet)
		.split(/\\s*(?:\\u2026|\\.{3,})\\s*/)
		.reduce((a, b) => (b.length > a.length ? b : a), '');
	if (!passage || /[*_\`[\\]<>#|]/.test(passage)) return '';
	return passage.split(' ').slice(0, 12).join(' ');
}

/** A passage the service gave, cut to about the length of the site's own, at a space where it can be. */
function clip(text) {
	if (text.length <= EXCERPT) return text;
	const space = text.lastIndexOf(' ', EXCERPT);
	return text.slice(0, space > LEAD ? space : settle(text, EXCERPT)) + '…';
}

/**
 * Ask the SearchSocket service. Its pages come in its own order, best first, each once, without those that lead off
 * this website. A search the service cannot answer (it is unreachable, refuses the website, or answers with
 * something that is not a search) fails, as a search of the site's own index that cannot load does.
 */
async function askService(query, signal, limit) {
	const words = searchWords(query);
	if (!words.length) return { total: 0, results: [] };
	if (!SERVICE.endpoint) throw new Error('Site search has no SearchSocket address to ask.');
	const request = { q: String(query).trim(), topK: Math.min(100, Math.max(1, limit)), groupBy: 'page' };
	if (SERVICE.pathPrefix) request.pathPrefix = SERVICE.pathPrefix;
	const response = await fetch(SERVICE.endpoint, {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify(request),
		credentials: 'omit',
		signal
	});
	if (!response.ok) throw new Error('The search service answered ' + response.status + '.');
	const answer = await response.json();
	if (!answer || typeof answer !== 'object' || !Array.isArray(answer.results)) throw new Error('The search service did not answer with results.');
	const unique = [...new Set(words)];
	const seen = new Set();
	const results = [];
	for (const row of answer.results) {
		if (results.length >= limit) break;
		if (!row || typeof row !== 'object') continue;
		const at = siteAddress(row.url);
		if (!at || seen.has(at.route)) continue;
		seen.add(at.route);
		let fragment = '';
		// Text a link can't carry (a lone surrogate) opens the page where its address leads, losing no other result.
		try {
			const target = SERVICE.scrollToText ? textTarget(row) : '';
			if (target) fragment = (at.hash || '#') + ':~:text=' + directive(target);
		} catch {
			fragment = '';
		}
		const passage = line(Array.isArray(row.chunks) && row.chunks[0] && typeof row.chunks[0].snippet === 'string' ? row.chunks[0].snippet : row.snippet);
		results.push({
			route: at.route,
			hash: fragment || at.hash,
			reload: !!fragment,
			title: highlight(line(row.title) || at.route, unique),
			excerpt: passage ? highlight(clip(passage), unique) : []
		});
	}
	return { total: results.length, results };
}

/**
 * Search the site the way its settings say: in the index written with it, or by asking its SearchSocket service.
 * Returns how many pages matched and the first \`limit\` of them, best first, each with its address on the site
 * (\`route\`), what follows that address in its link (\`hash\`, none for the site's own index), whether the link loads
 * its page afresh (\`reload\`: the browser then scrolls to the words in \`hash\`), and its title and a passage as parts
 * to show. \`signal\` stops a request to the service no longer wanted. \`language\`, the language of the page searched
 * from, keeps the results to the pages in it while any match (searchPages); the search service is asked as it is.
 */
export async function searchSite(query, { signal, limit = SHOWN, language } = {}) {
	const most = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : SHOWN;
	if (SERVICE) return askService(query, signal, most);
	const pages = await loadPages();
	return searchPages(pages, query, most, language);
}
`;

/**
 * The search code of a site: SEARCH_JS, bound to the SearchSocket service while the site's settings choose one. The
 * address the service is asked at and the part of the site it searches are the settings', never the caller's, so code
 * that imports the search code cannot point it anywhere else.
 */
export function searchJs(state: ProjectState): string {
  const service = searchService(state.site);
  if (!service) return SEARCH_JS;
  const url = publicUrl(state.site);
  const value = {
    endpoint: service.endpoint ?? '',
    pathPrefix: service.pathPrefix,
    scrollToText: service.scrollToText,
    base: siteMount(state.site),
    origin: url ? new URL(url).origin : null
  };
  const bound = SERVICE_LINE.replace('const SERVICE = null;', () => `const SERVICE = ${JSON.stringify(value).replace(/</g, '\\u003c')};`);
  return SEARCH_JS.replace(SERVICE_LINE, () => bound);
}
