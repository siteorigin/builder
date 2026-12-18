import type {
  AssetRecord,
  ComponentDefinition,
  ElementRef,
  GraphNode,
  ImageValue,
  InstanceNode,
  NodeTree,
  PageDoc,
  ProjectState,
  PropSchema
} from '@shared/types';
import { siteNoindex, type SeoFinding } from '@shared/seo';
import { choosesEntries } from '@shared/entry-feed';
import { propBindingValue } from '@shared/bindings';
import { isBinding } from '@shared/types';
import { workingClickAction } from '@shared/button-actions';
import { collectionHasBody, entryNounLower, isSyncedCollection, keptPublishedAddresses } from '@shared/collections';
import { isRichBlock, richTextToPlain } from '@shared/richtext';
import { isParkedRedirect } from '@shared/redirects';
import { cellWords } from '@shared/table-cells';
import { childLists, headerMenuRoom } from '@engine/tree';
import { codePartTags, codePartTextPaths, codeTextValue, itemImageLabels } from '@shared/code-text';
import { codeImageList, renderedContentKnown, soImageReads, unfilledImages, walkRendered } from '@generator/checks';
import { rendersAsShipped } from '@engine/shipped-copy';
import { codeTextShown, codeTextTarget, descOf, isCodePart, listPropFor, refLabel, resolveRef } from '@shared/model';
import { contentModeOn } from '@shared/content-mode';

/**
 * The starters offered in an empty AI conversation. Each is chosen from what the project holds right now (the page
 * being edited, the selection, the pages that exist, the images available), so none names a page, an image or an
 * element that is not there. The text is both what the button says and what goes into the composer, so a starter
 * keeps its target, and its page, once it is edited, sent or restored from a draft. One starter can be about how well
 * the site is found and read by search engines and AI agents, chosen from the SEO audit's findings (#599).
 */
/** `workspace` and `ask` are a workspace's own (workspaceStarters): they fill the box and never widen its reach. */
export type SuggestionKind = 'page' | 'cross-page' | 'create-page' | 'selection' | 'site' | 'workspace' | 'ask';

export interface ChatSuggestion {
  kind: SuggestionKind;
  text: string;
}

export interface SuggestionInput {
  state: ProjectState;
  /** How many places use each asset, project-wide (the snapshot's `assetUsage`). */
  assetUsage: Record<string, number>;
  /** The page being viewed. */
  pageId: string | null;
  selection: ElementRef | null;
  /** What the next message is scoped to; the same switches the message is sent with. */
  context: { page: boolean; selection: boolean };
  /** The SEO audit's findings for the project as it is (pipeline/seo-audit), when the chat has them: the SEO starter's source. */
  seoFindings?: readonly SeoFinding[];
  /**
   * Whether a component's property says where a contact form sends (engine/form-destinations), which Content mode keeps
   * for the site's setup. Read only in Content mode; without it, no property is taken for one.
   */
  formDestination?: FormDestination;
  /**
   * The chat runs on Studio One, chosen for it (#6981): one small edit to something the page or the selection shows,
   * named by its own words, rather than work on another page, a new page or the whole site.
   */
  focused?: boolean;
}

export type FormDestination = (definitionId: string, prop: string) => boolean;

/** A page with this little of its own copy is mostly empty: a title and a line or two. */
const SPARSE_UNITS = 3;
const SPARSE_CHARS = 200;

const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/** A title as a prompt names it: one line, curly-quoted, with no quote of its own to end it early. */
export function quoted(text: string): string {
  // By code point, so a long title is never cut through an emoji.
  const one = [...text.replace(/\s+/g, ' ').replace(/["“”]/g, "'").trim()];
  return `“${one.length > 60 ? `${one.slice(0, 59).join('').trimEnd()}…` : one.join('')}”`;
}

/** How a page is named in a prompt: by its title, with its address when another page has the same title. */
export function pageName(state: ProjectState, page: PageDoc): string {
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  const twin = Object.values(state.pages).some((p) => p.id !== page.id && norm(p.title) === norm(page.title));
  return twin ? `${quoted(page.title)} (${page.route})` : quoted(page.title);
}

// ---------------------------------------------------------------------------
// What a page, or part of one, holds
// ---------------------------------------------------------------------------

interface ImageSlot {
  /** The placed image, or null for an image field that has none (or one that no longer exists). */
  asset: AssetRecord | null;
  alt: string;
  decorative: boolean;
  /** The component describes the image itself (its name, say) when it has no text of its own. */
  fallback: boolean;
  /** Content mode lets a change set its picture and alt text where it is (writableProp). */
  writable: boolean;
}

interface Content {
  /** Pieces of copy: a text, a button label, a string or rich text property, a list item's field. */
  units: number;
  chars: number;
  /**
   * Of those, the pieces Content mode lets a change rewrite (#5244): words written on the page or in the shared header
   * and footer, and a placement's own text properties. Not copy written into a design, nor a value taken from elsewhere.
   */
  editable: number;
  images: ImageSlot[];
}

function plainOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.length && v.every(isRichBlock)) {
    try {
      return richTextToPlain(v);
    } catch {
      // A block whose spans are not text (a hand-edited document) holds no copy to count.
      return '';
    }
  }
  return '';
}

function slotOf(state: ProjectState, v: unknown, fallback = false, writable = true): ImageSlot | null {
  if (!v || typeof v !== 'object' || isBinding(v)) return null;
  const image = v as Partial<ImageValue>;
  const asset = typeof image.assetId === 'string' ? own(state.assets.assets, image.assetId) : undefined;
  return {
    asset: asset?.kind === 'image' ? asset : null,
    alt: typeof image.alt === 'string' ? image.alt : '',
    decorative: image.decorative === true,
    fallback,
    writable
  };
}

type ImageDescription = (key: string, list?: string, item?: Record<string, unknown>) => boolean;
/** An image described by the design itself needs no second description. For code themes
 * every use of the field must pass a label and the current row must actually have one. */
function describedImages(def: ComponentDefinition | undefined): ImageDescription {
  if (def?.kind === 'code' && def.source?.includes('fallbackAlt')) {
    const labels = itemImageLabels(def.source);
    const reads = soImageReads(def);
    return (key, list, item) => {
      if (!list || !item) return false;
      const schema = own(def.properties, list);
      const tags = reads.get(`${list}.${key}`);
      return (
        schema?.type === 'list' &&
        !!tags?.length &&
        tags.every((at) => {
          const name = labels.get(at);
          return !!name && !!plainOf(Object.hasOwn(item, name) ? item[name] : own(schema.fields, name)?.default).trim();
        })
      );
    };
  }
  const out = new Set<string>();
  for (const n of Object.values(def?.tree?.nodes ?? {})) {
    if (n.kind !== 'image' || n.fallbackAlt === undefined || !isBinding(n.image) || '$entry' in n.image) continue;
    out.add('$prop' in n.image ? n.image.$prop : n.image.$item);
  }
  return (key) => out.has(key);
}

/**
 * What the nodes under these IDs hold. `top` is the tree the page (or selection) is in: a component's own tree is
 * read as well for the copy written into it, but the values it takes from the component's properties are counted
 * where the component is placed, and its images are edited there too. Bound values count as copy in `top`.
 */
function contentOf(state: ProjectState, tree: NodeTree, rootIds: string[], top = true): Content {
  const out: Content = { units: 0, chars: 0, editable: 0, images: [] };
  const seen = new Set<string>();
  // `writable`: Content mode would let a change rewrite it where it is (pipeline/content-mode.ts).
  const copy = (v: unknown, writable = top) => {
    if (isBinding(v)) {
      if (top) out.units++;
      return;
    }
    const text = plainOf(v).trim();
    if (text) {
      out.units++;
      out.chars += text.length;
      if (writable) out.editable++;
    }
  };
  const field = (
    schema: PropSchema,
    v: unknown,
    key: string,
    described: ImageDescription,
    writable: boolean,
    list?: string,
    row?: Record<string, unknown>
  ) => {
    if (schema.type === 'string' || schema.type === 'richtext') copy(v, writable);
    else if (schema.type === 'table') {
      // A table's column names and cells are its copy, counted as one piece of text.
      const t = (v && typeof v === 'object' ? v : schema.default) as { columns?: unknown; rows?: unknown };
      const texts = [
        ...(Array.isArray(t.columns) ? t.columns : []).map((c) => (c && typeof c === 'object' ? (c as { label?: unknown }).label : '')),
        ...(Array.isArray(t.rows) ? t.rows : []).flatMap((r) =>
          Object.values((r && typeof r === 'object' && (r as { cells?: object }).cells) || {}).map(cellWords)
        )
      ];
      // A table is changed as a whole, which Content mode keeps for the design.
      copy(texts.filter((x) => typeof x === 'string' && x.trim()).join(' '), false);
    } else if (schema.type === 'image') {
      const slot = slotOf(state, v, described(key, list, row), writable);
      if (slot) out.images.push(slot);
    } else if (schema.type === 'list' && Array.isArray(v)) {
      for (const item of v) {
        if (!item || typeof item !== 'object') continue;
        // A field a stored item leaves out is shown as the list's own default for it.
        for (const [k, f] of Object.entries(schema.fields))
          field(
            f,
            Object.hasOwn(item, k) ? (item as Record<string, unknown>)[k] : f.default,
            k,
            described,
            writable,
            key,
            item as Record<string, unknown>
          );
      }
    }
  };
  const visit = (id: string) => {
    const n = own(tree.nodes, id);
    if (!n || seen.has(id)) return;
    seen.add(id);
    // Inside a component's own tree, copy that only shows on a condition, or once per list item, is not on the page for sure.
    if (!top && (n.when !== undefined || n.unless !== undefined || n.kind === 'repeat')) return;
    if (n.kind === 'text') copy(n.text);
    else if (n.kind === 'link') copy(n.label);
    else if (n.kind === 'image') {
      const slot = top ? slotOf(state, n.image, n.fallbackAlt !== undefined) : null;
      if (slot) out.images.push(slot);
    } else if (n.kind === 'instance') {
      // The properties as the page shows them: what is set, else the component's own default.
      const def = own(state.components, n.definitionId);
      const described = describedImages(def);
      const props = n.props ?? {};
      const feed = isFeed(def);
      for (const [key, schema] of Object.entries(def?.properties ?? {})) {
        const writable = top && !!def && writableProp(n, def, key, feed);
        field(schema, Object.hasOwn(props, key) ? props[key] : schema.default, key, described, writable);
      }
      // Copy written into the component itself (a component made from a filled section) is on the page too.
      if (top && def?.tree) {
        const inner = contentOf(state, def.tree, def.tree.rootIds, false);
        out.units += inner.units;
        out.chars += inner.chars;
        out.editable += inner.editable;
      }
    }
    for (const list of childLists(n)) list.ids.forEach(visit);
  };
  rootIds.forEach(visit);
  return out;
}

const pageContent = (state: ProjectState, page: PageDoc): Content => contentOf(state, page, page.rootIds);

/** Whether a component shows a feed of a collection's entries, which its query properties choose. */
const isFeed = (def: ComponentDefinition | undefined): boolean =>
  Object.values(def?.properties ?? {}).some((p) => p.type === 'list' && p.feed === 'entries');

/**
 * Where a contact form sends, for the one call working the starters out (chatSuggestions, workspaceStarters): their
 * input's, read while they run, so every reading of the page's copy shares it.
 */
let formDestination: FormDestination = () => false;
function withDestinations<T>(lookup: FormDestination | undefined, run: () => T): T {
  const was = formDestination;
  formDestination = lookup ?? (() => false);
  try {
    return run();
  } finally {
    formDestination = was;
  }
}

/**
 * Whether Content mode lets a change set this property of a placement (pipeline/content-mode.ts), as far as its kind of
 * value allows: not which entries a feed shows, a list filled from elsewhere (its rows kept here are not what shows),
 * or a property that also says where a contact form sends.
 */
function writableProp(n: InstanceNode, def: ComponentDefinition, key: string, feed = isFeed(def)): boolean {
  const schema = own(def.properties, key);
  return (
    !(feed && choosesEntries(def.properties, key)) &&
    !(schema?.type === 'list' && schema.feed === 'entries') &&
    !Object.hasOwn(n.listSources ?? {}, key) &&
    !formDestination(n.definitionId, key)
  );
}

const isSparse = (c: Content) => c.units <= SPARSE_UNITS && c.chars < SPARSE_CHARS;

const imageAssets = (state: ProjectState) => Object.values(state.assets.assets).filter((a) => a.kind === 'image');
/** Newest first; the ID breaks a tie so the same project always offers the same image. */
const newestFirst = (a: AssetRecord, b: AssetRecord) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);

// ---------------------------------------------------------------------------
// Starters for the page being edited, and the pages around it
// ---------------------------------------------------------------------------

/**
 * Steps with pictures draws each step's picture in two places (with its words on a phone, in one pane on a wider
 * screen), which unfilledImages does not read: an empty one shows a placeholder all the same. Sections are read where
 * unfilledImages reads code: those the page places and renders, not one inside a design or a collection's list.
 */
function emptyStepPicture(state: ProjectState, tree: NodeTree): boolean {
  let found = false;
  walkRendered(state, tree, {
    everyState: true,
    code: (def, props, _reportId, _placement, n, _scope, inDef) => {
      if (found || inDef || n.listSources?.steps || def.componentId !== 'content.steps-media' || !rendersAsShipped(def)) return;
      const schema = own(def.properties, 'steps');
      if (schema?.type !== 'list' || !Array.isArray(props.steps)) return;
      found = props.steps.some((step: Record<string, unknown> | null) => {
        if (!step) return false;
        const image = (Object.hasOwn(step, 'image') ? step.image : schema.fields.image?.default) as Partial<ImageValue> | undefined;
        return image?.assetId === null && image.decorative !== true;
      });
    }
  });
  return found;
}

/**
 * Whether Content mode lets a change fill this empty image: an image the page holds, or a placement's own picture
 * field, not one a design draws, a list filled from elsewhere, or a property that also says where a form sends.
 */
function fillable(state: ProjectState, page: PageDoc, u: ReturnType<typeof unfilledImages>[number]): boolean {
  const n = own(page.nodes, u.nodeId);
  if (n?.kind === 'image') return true;
  const def = n?.kind === 'instance' ? own(state.components, n.definitionId) : undefined;
  return !!u.field && n?.kind === 'instance' && !!def && writableProp(n, def, u.field.prop);
}

/** The one starter about the page's pictures: the first of an image to describe, an empty image to fill, a new image to place. */
function imageStarter(state: ProjectState, usage: Record<string, number>, page: PageDoc, content: Content, locked: boolean): string | null {
  const on = pageName(state, page);
  const undescribed = content.images.find((s) => s.asset && !s.decorative && !s.fallback && !s.alt.trim() && (!locked || s.writable));
  if (undescribed?.asset) return `Write alt text for the ${quoted(undescribed.asset.name)} image on the ${on} page`;
  const library = imageAssets(state).sort(newestFirst);
  const unused = library.filter((a) => !(usage[a.id] > 0));
  // Only an empty image the page shows a placeholder for, as Project health counts them: a logo or a card's picture
  // that is left out until it is chosen is not one to fill. In Content mode, only one the page itself holds: an empty
  // image drawn by a design is the design's.
  const unfilled = unfilledImages(state, page);
  if (
    locked
      ? // One the page holds, or a placement's field fills: not a picture drawn by a design, which is the design's.
        unfilled.some((u) => fillable(state, page, u)) || emptyStepPicture(state, page)
      : unfilled.length || emptyStepPicture(state, page)
  ) {
    // Only an image nothing uses yet is named; one already in use (a logo, say) is for the AI to judge.
    if (unused[0]) return `Place the ${quoted(unused[0].name)} image in the empty image on the ${on} page`;
    return library.length
      ? `Fill the empty image on the ${on} page with one of my images`
      : `Suggest what kind of photo suits the empty image on the ${on} page`;
  }
  // Placing a new image adds it to the page, and moving one rearranges it: Content mode keeps both for the design.
  if (locked) return null;
  if (unused[0]) return `Place the ${quoted(unused[0].name)} image on the ${on} page, where it fits best`;
  const placed = content.images.flatMap((s) => (s.asset && !s.decorative ? [s.asset] : [])).sort(newestFirst)[0];
  return placed ? `Improve the placement and alt text of the ${quoted(placed.name)} image on the ${on} page` : null;
}

/**
 * The one starter about the page's own copy. In Content mode, only copy a change may rewrite: no sections are added to
 * an empty page, and a page whose words are all the design's has none to offer.
 */
function contentStarter(state: ProjectState, page: PageDoc, content: Content, locked: boolean): string | null {
  const on = pageName(state, page);
  if (locked) {
    if (!content.editable) return null;
    // The words it may change, wherever they are: its opening may be the design's.
    return isSparse(content)
      ? `Tighten the wording on the ${on} page`
      : `Rewrite the words on the ${on} page to be specific to my business`;
  }
  // An empty page is where an author arrives with its copy already written: the starter is the first line of a message
  // the copy is pasted under.
  if (!page.rootIds.length) return `Start the ${on} page with the copy I paste below`;
  if (isSparse(content)) return `Build out the mostly empty ${on} page with the copy I paste below`;
  return page.id === state.site.homePageId
    ? `Rewrite the opening of the ${on} page to say what my business does and for whom`
    : `Rewrite the opening of the ${on} page to be specific to my business`;
}

/** What to do on a page that is not the one being edited, marked as such so it cannot be taken for the open page. */
function otherPageStarter(state: ProjectState, page: PageDoc, locked: boolean): string | null {
  const on = pageName(state, page);
  if (locked) {
    const content = pageContent(state, page);
    if (!content.editable) return null;
    return isSparse(content)
      ? `On another page, ${on}: tighten its wording`
      : `On another page, ${on}: shorten its words so they are easier to scan`;
  }
  if (!page.rootIds.length) return `On another page, ${on}: add an introduction and the sections it needs`;
  if (isSparse(pageContent(state, page))) return `On another page, ${on}: build out its content, it is mostly empty`;
  return `On another page, ${on}: shorten the opening so it is easier to scan`;
}

// ---------------------------------------------------------------------------
// Pages that are missing
// ---------------------------------------------------------------------------

/** The pages a small site usually wants, in the order they are offered, with the names such a page goes by. */
const DESTINATIONS: Array<{ name: string; about: string; aliases: string[] }> = [
  {
    name: 'Contact',
    about: 'a short note, how to get in touch and a simple way to send a message',
    aliases: [
      'contact',
      'contact us',
      'get in touch',
      'reach us',
      'enquiries',
      'enquiry',
      'inquiry',
      'inquiries',
      'お問い合わせ',
      'お問合せ',
      'お問合わせ',
      '問い合わせ',
      'コンタクト',
      'contacto',
      'kontakt',
      'contatto',
      'contato',
      'contactez nous',
      '联系我们',
      '문의'
    ]
  },
  {
    name: 'About',
    about: 'who is behind the site, what it stands for and a call to action',
    aliases: [
      'about',
      'about us',
      'our story',
      'who we are',
      'about me',
      '会社概要',
      '私たちについて',
      '会社情報',
      'acerca de',
      'sobre nosotros',
      'uber uns',
      'über uns',
      'a propos',
      'à propos',
      '关于我们',
      '소개'
    ]
  },
  {
    name: 'Services',
    about: 'three or four services as cards, each with a short description',
    aliases: [
      'services',
      'service',
      'what we do',
      'our services',
      'offerings',
      'サービス',
      '事業内容',
      'servicios',
      'dienstleistungen',
      'leistungen',
      '服务',
      '서비스'
    ]
  },
  {
    name: 'FAQ',
    about: 'the questions people ask most, with short answers',
    aliases: ['faq', 'faqs', 'frequently asked questions', 'よくある質問', 'preguntas frecuentes', 'häufige fragen', '常见问题']
  }
];

const isCjk = (s: string) => /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(s);
/** Lower case, with every run of punctuation and symbols read as a space and a plural read as its singular. */
const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((w) => (w.length > 3 && w.endsWith('s') && !isCjk(w) ? w.slice(0, -1) : w))
    .join(' ');

/** Whether a name (a title, a menu label, an address segment) is one of the names a destination goes by. */
function goesBy(name: string, aliases: string[]): boolean {
  const w = words(name);
  if (!w) return false;
  return aliases.some((a) => {
    const alias = words(a);
    return isCjk(alias) ? w.includes(alias) : ` ${w} `.includes(` ${alias} `);
  });
}

/** The labels the shared header and footer give the links that lead to a page: a page renamed later is still known by them. */
function linkLabelsTo(state: ProjectState, pageId: string): string[] {
  const out: string[] = [];
  for (const tree of [state.site.shell.header, state.site.shell.footer]) {
    for (const n of Object.values(tree.nodes)) {
      if (n.kind !== 'instance') continue;
      for (const [key, schema] of Object.entries(own(state.components, n.definitionId)?.properties ?? {})) {
        const items = schema.type === 'list' ? (Object.hasOwn(n.props ?? {}, key) ? n.props[key] : schema.default) : null;
        if (!Array.isArray(items)) continue;
        for (const item of items as Array<{ label?: unknown; link?: { type?: unknown; target?: unknown } }>) {
          if (item?.link?.type === 'page' && item.link.target === pageId && typeof item.label === 'string') out.push(item.label);
        }
      }
    }
  }
  return out;
}

/** The last part of an address: a page below another (/services/repairs/) is not the landing page the name stands for. */
function lastSegment(route: string): string {
  const last = route.split('/').filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** Every name a live page answers to: its title, menu labels, address, and the old addresses that lead to it. */
function namesOf(state: ProjectState, page: PageDoc): string[] {
  const old = [...(state.site.redirects ?? []), ...keptPublishedAddresses(state)]
    .filter((r) => r?.pageId === page.id && !isParkedRedirect(r))
    .map((r) => r.from);
  // Home is where a deleted page's links are sent, still carrying their labels, so its links say nothing about what it is.
  const labels = page.id === state.site.homePageId ? [] : linkLabelsTo(state, page.id);
  return [page.title, page.navLabel ?? '', ...labels, ...[page.route, ...old].map((r) => lastSegment(String(r)))];
}

/** Whether the shared header's menu has room for one more link. */
function menuHasRoom(state: ProjectState): boolean {
  // The new page is a top-level one, so it needs room on the bar (#1931).
  return !!headerMenuRoom(state)?.top;
}

/** The first page this site is missing, as an explicit request to create it. A page that goes by the name already (in any title, menu label or address) is never asked for again. */
function createPageStarter(state: ProjectState): string | null {
  const pages = state.site.pageOrder.map((id) => own(state.pages, id)).filter((p): p is PageDoc => !!p);
  const missing = DESTINATIONS.find((d) => !pages.some((p) => namesOf(state, p).some((n) => goesBy(n, d.aliases))));
  if (!missing) return null;
  return `Create a new ${missing.name} page with ${missing.about}${menuHasRoom(state) ? ', and link it from the header menu' : ''}`;
}

// ---------------------------------------------------------------------------
// Search & AI readiness
// ---------------------------------------------------------------------------

type PageTextFinding = SeoFinding & { destination: { kind: 'pageSeo'; pageId: string; field: 'title' | 'description' } };
const isPageText = (f: SeoFinding): f is PageTextFinding =>
  f.aiFixable && f.destination?.kind === 'pageSeo' && (f.destination.field === 'title' || f.destination.field === 'description');

/** "search title", "meta description" or both, as a request names the fields these findings are about. */
function fieldWords(found: PageTextFinding[], plural: boolean): string {
  const s = plural ? 's' : '';
  const title = found.some((f) => f.destination.field === 'title');
  const description = found.some((f) => f.destination.field === 'description');
  return [title ? `search title${s}` : '', description ? `meta description${s}` : ''].filter(Boolean).join(' and ');
}

/** The identity search engines and AI agents read a site's structured data for: who runs it, and their profiles elsewhere. */
const IDENTITY_CODES = new Set(['SEO_ENTITY_IDENTITY_MISSING', 'SEO_ENTITY_SAME_AS_MISSING']);

/**
 * The one starter about how well the site is found, shared and read by search engines and AI agents, from the audit's
 * findings, best first: the search title and meta description of the page the message goes to (or Home hidden from
 * search engines), then other pages' search titles and meta descriptions, then the site's structured data and llms.txt
 * for AI agents, then an audit of anything else the AI can fix. A page is named only once it has copy of its own: an
 * empty page has nothing to describe yet, and a site with no copy anywhere has nothing to set up for search yet.
 */
function seoStarter(
  state: ProjectState,
  findings: readonly SeoFinding[],
  page: PageDoc | undefined,
  locked = contentModeOn(state)
): ChatSuggestion | null {
  const copy = new Map<string, boolean>();
  const hasCopy = (p: PageDoc | undefined): p is PageDoc => {
    if (!p) return false;
    if (!copy.has(p.id)) copy.set(p.id, p.rootIds.length > 0 && !isSparse(pageContent(state, p)));
    return copy.get(p.id)!;
  };
  const texts = findings.filter(isPageText);
  // Home kept out of search engines needs no copy to fix.
  // In Content mode, only while the page's own setting is what hides it: the whole site's is the site's settings.
  if (
    page &&
    !(locked && siteNoindex(state.site)) &&
    findings.some((f) => f.aiFixable && f.code === 'SEO_HOME_NOINDEX' && f.owner?.id === page.id)
  )
    return { kind: 'page', text: `Let search engines list the ${pageName(state, page)} page again` };
  if (hasCopy(page)) {
    const on = pageName(state, page);
    const mine = texts.filter((f) => f.destination.pageId === page.id);
    if (mine.length)
      return {
        kind: 'page',
        text: mine.every((f) => f.code.endsWith('_MISSING'))
          ? `Write the missing ${fieldWords(mine, false)} for the ${on} page`
          : `Improve the ${fieldWords(mine, false)} of the ${on} page for search results and AI answers`
      };
  }
  const others = texts.filter((f) => f.destination.pageId !== page?.id && hasCopy(own(state.pages, f.destination.pageId)));
  if (others.length)
    return {
      kind: 'site',
      text: others.every((f) => f.code.endsWith('_MISSING'))
        ? `Write the missing ${fieldWords(others, true)} for the site’s pages`
        : `Improve the ${fieldWords(others, true)} the audit flags on the site’s pages`
    };
  // Content mode lets through a page's own search details, never the site's settings the rest are fixed in.
  if (locked) return null;
  // Who runs the site is the author's to say, so the AI asks for it rather than making it up.
  const identity = findings.some((f) => IDENTITY_CODES.has(f.code));
  if (identity && state.site.pageOrder.some((id) => hasCopy(own(state.pages, id))))
    return {
      kind: 'site',
      text: 'Set up the site’s structured data for search engines and AI agents, and ask me for any details you need'
    };
  // Titles and descriptions of pages with no copy yet wait for it.
  if (findings.some((f) => f.aiFixable && !isPageText(f)))
    return { kind: 'site', text: 'Audit the site’s SEO and AI readiness and fix what you can' };
  return null;
}

// ---------------------------------------------------------------------------
// Starters for a selection
// ---------------------------------------------------------------------------

/**
 * A value a node takes from its component's properties, read where the component is placed: the placement's own
 * value, else the component's default, and for a repeated item's field the selected item's. Unknown when it cannot
 * be told (a value the placement itself takes from an enclosing component, or an item that is gone).
 */
function resolved(r: ReturnType<typeof resolveRef>, ref: ElementRef, v: unknown): { known: true; value: unknown } | { known: false } {
  if (!isBinding(v)) return { known: true, value: v };
  const { instance, def } = r;
  if (!instance || !def) return { known: false };
  const props = instance.props ?? {};
  let value: unknown;
  if ('$prop' in v) value = propBindingValue(Object.hasOwn(props, v.$prop) ? props[v.$prop] : own(def.properties, v.$prop)?.default, v);
  else if (!('$item' in v)) return { known: false };
  else {
    const listProp = listPropFor(def, ref.nodeId);
    const schema = listProp ? own(def.properties, listProp) : undefined;
    const itemId = ref.itemPath?.[ref.itemPath.length - 1];
    if (!listProp || schema?.type !== 'list' || !itemId) return { known: false };
    const items = Object.hasOwn(props, listProp) ? props[listProp] : schema.default;
    const item = Array.isArray(items)
      ? (items.find((i) => i && typeof i === 'object' && (i as { id?: unknown }).id === itemId) as Record<string, unknown> | undefined)
      : undefined;
    if (!item) return { known: false };
    value = Object.hasOwn(item, v.$item) ? item[v.$item] : schema.fields[v.$item]?.default;
  }
  return isBinding(value) ? { known: false } : { known: true, value };
}

/**
 * Whether a node at the top of the shared header or footer is that part itself: its own component (or a copy made of
 * it), or the one element of that tag holding everything in it.
 */
function isWholeShell(state: ProjectState, tree: NodeTree | undefined, n: GraphNode, shell: string): boolean {
  if (!tree?.rootIds.includes(n.id)) return false;
  if (n.kind === 'element') return n.tag === shell && tree.rootIds.length === 1;
  if (n.kind !== 'instance') return false;
  const def = own(state.components, n.definitionId);
  return def?.componentId === `shell.${shell}` || def?.provenance?.componentId === `shell.${shell}`;
}

function textStarters(forText: string, empty: boolean, focused = false): string[] {
  // Studio One keeps to the words that are there, or the author's own: nothing that needs a fact about the business.
  if (focused)
    return empty
      ? [`Write ${forText} using the words I type below`]
      : [`Shorten ${forText} so it is easier to scan, keeping its facts`, `Fix any spelling or grammar mistakes in ${forText}`];
  return empty
    ? [`Write the text for ${forText}`, `Suggest three ways to write ${forText}`]
    : [
        `Rewrite ${forText} to be specific to my business`,
        `Shorten ${forText} so it is easier to scan`,
        `Suggest three ways to rewrite ${forText}`
      ];
}

/**
 * The starters for a selection. In Content mode (`locked`), only what it lets a change do to that element: rewrite its
 * words, change its picture and alt text, retarget its link, where the page (or the shared header or footer) holds
 * them. Empty when there is nothing of that kind, rather than the page's starters, since the message still goes to it.
 */
function selectionStarters(input: SuggestionInput, ref: ElementRef, locked: boolean): ChatSuggestion[] | null {
  const { state, focused } = input;
  let r: ReturnType<typeof resolveRef>;
  try {
    r = resolveRef(state, ref);
  } catch {
    return null;
  }
  const n = r.node;
  const label = refLabel(state, ref);
  // Resolve only a direct, editable text marker. A wrapper can show several fields, and a
  // repeated part may have no selected item. Neither should be presented as a single value.
  if (!n && r.def && ref.partId && Object.hasOwn(r.def.parts, ref.partId)) {
    if (locked) return [];
    if (r.instance && r.def.source && isCodePart(state, ref)) {
      const paths = codePartTextPaths(r.def.source, ref.partId);
      const itemId = ref.itemPath?.at(-1);
      if (paths.length === 1 && paths[0].includes('.') === !!itemId) {
        const field = codeTextTarget(state, { ...descOf(state, ref), bind: codeTextValue(paths[0], itemId) });
        if (field && (!itemId || r.def.parts[ref.partId].list === field.prop)) {
          const value = codeTextShown(state, field);
          if (!isBinding(value))
            return textStarters(`the ${label}`, !plainOf(value).trim(), focused).map((text) => ({ kind: 'selection', text }));
        }
      }
      // A repeated decorative picture is a layout choice, with no description to write.
      const image = itemId ? codeImageList(r.def) : null;
      if (
        image &&
        r.def.parts[ref.partId].list === image.prop &&
        !Object.hasOwn(r.instance.listSources ?? {}, image.prop) &&
        codePartTags(r.def.source, ref.partId).some((tag) => /^<SoImage\b/.test(tag))
      ) {
        const rows = r.instance.props[image.prop] ?? r.def.properties[image.prop].default;
        const row = Array.isArray(rows) ? rows.find((row) => row?.id === itemId) : null;
        if (slotOf(state, row?.[image.field])?.decorative) return [{ kind: 'selection', text: `Suggest a better layout for the ${label}` }];
      }
    }
    const part = `the ${label} in ${r.def.name}`;
    return [`Make ${part} stand out more`, `Improve the spacing around ${part} on phones`].map((text) => ({ kind: 'selection', text }));
  }
  // A selection that no longer exists has nothing to start from; it goes once it is cleared.
  if (!n) return null;
  // The shared header or footer itself, whatever its layer is called, is named once: not the Footer in the site footer.
  const shell = ref.owner.kind === 'shell' ? ref.owner.id : null;
  const whole = !!shell && !ref.instancePath.length && isWholeShell(state, r.tree, n, shell);
  const the = whole ? `the site ${shell}` : `the ${label}`;
  const where = whole ? '' : shell ? ` in the site ${shell}` : ref.owner.kind === 'component' ? ' wherever it is used' : '';
  const out: string[] = [];
  // Whether Content mode lets a change rewrite this value where the selection is: the page's or the shared header or
  // footer's own. Inside a placed design, a value is the design's or a property the placement may show elsewhere too,
  // which a change kept to the selection cannot reach for certain: the placement's own starters cover its words.
  const placed = ref.owner.kind !== 'component';
  const writable = (v: unknown): boolean => !locked || (placed && !ref.instancePath.length && !isBinding(v));

  if (locked && !placed) return [];
  if (n.kind === 'text') {
    const t = resolved(r, ref, n.text);
    // Studio One's edit stays with the selected text: a property it shows that another part shows too is not its own.
    const shared = focused && isBinding(n.text) && '$prop' in n.text && !!r.def && bindsElsewhere(r.def, n.id, n.text.$prop);
    if (writable(n.text) && !shared) out.push(...textStarters(the + where, t.known && !plainOf(t.value).trim(), focused));
  } else if (n.kind === 'link') {
    const link = resolved(r, ref, n.link);
    const target = link.known && link.value && typeof link.value === 'object' ? (link.value as { type?: string; target?: string }) : null;
    const dest = target?.type === 'page' && target.target ? own(state.pages, target.target) : undefined;
    const other = state.site.pageOrder
      .map((id) => own(state.pages, id))
      .find((p): p is PageDoc => !!p && p.id !== (ref.owner.kind === 'page' ? ref.owner.id : ''));
    if (writable(n.label)) {
      // A button that copies, calls an endpoint or changes the component's state does something without a link: its
      // label can say what, and it is never offered a page to lead to, which would take its action away.
      const acts = !!workingClickAction(n) || !!n.stateAction;
      if (dest) out.push(`Reword ${the}${where} so it clearly leads to the ${pageName(state, dest)} page`);
      // Studio One is never handed a destination the author did not choose.
      else if (!focused && !acts && target && (target.type === 'none' || !target.target) && other && writable(n.link))
        out.push(`Link ${the}${where} to the ${pageName(state, other)} page and reword it to match`);
      // What happens next is only there to say when the button does something: not when it is unlinked with no action,
      // or its page is gone.
      const nowhere = !acts && !!target && (target.type === 'none' || !target.target || (target.type === 'page' && !dest));
      if (!nowhere) out.push(`Reword ${the}${where} to say what happens next`);
      out.push(`Shorten ${the}${where} so it is easier to scan`);
    }
  } else if (n.kind === 'image') {
    if (!writable(n.image)) return [];
    const v = resolved(r, ref, n.image);
    const slot = v.known ? slotOf(state, v.value) : null;
    const others = imageAssets(state).filter((a) => a.id !== slot?.asset?.id);
    if (v.known && !slot?.asset)
      out.push(others.length ? `Choose an image for ${the}${where} from my images` : `Suggest what kind of photo suits ${the}${where}`);
    else {
      if (!slot?.decorative) out.push(`Write better alt text for ${the}${where}`);
      if (others.length) out.push(`Find a better image for ${the}${where} from my images`);
    }
  } else if (n.kind === 'icon') {
    // An icon is part of the design.
    if (!locked) out.push(`Choose a better icon for ${the}${where}`);
  } else if (n.kind === 'instance' || n.kind === 'element' || n.kind === 'repeat') {
    const holds = contentOf(state, r.tree ?? { rootIds: [], nodes: {} }, [n.id]);
    const shorten = `Shorten the text in ${the}${where} so it is easier to scan`;
    // Studio One keeps a section's words and their facts, or adds the author's own: no layout, and no copy it must invent.
    if (focused) {
      if (locked ? holds.editable && !ref.instancePath.length : holds.units) out.push(`${shorten}, keeping its facts`);
    }
    // In Content mode only its words can change, and only those the page holds: a part inside a design is the design's.
    else if (locked) {
      if (holds.editable && !ref.instancePath.length)
        out.push(
          `Rewrite the text in ${the}${where} to be specific to my business`,
          `Shorten the text in ${the}${where} so it is easier to scan`
        );
    } else if (!holds.units)
      out.push(`Add a heading, some text and a button to ${the}${where}`, `Suggest a better layout for ${the}${where}`);
    else
      out.push(
        `Rewrite the text in ${the}${where} to be specific to my business`,
        `Shorten the text in ${the}${where} so it is easier to scan`,
        `Suggest a better layout for ${the}${where}`
      );
  }
  // Something is always worth asking about a selected element, outside Content mode; Studio One is offered only an edit.
  if (!out.length && !locked && !focused) out.push(`Suggest a better layout for ${the}${where}`);
  return out.slice(0, 3).map((text) => ({ kind: 'selection', text }));
}

// ---------------------------------------------------------------------------

/** The starters to offer, best first: a scoped selection's own, else the page's pictures or copy, search and AI readiness, the page's copy, another page, and a missing page. */
/** Told of every time the starters are worked out, for the editor's timing marks (lib/perf-panels.tsx); unset otherwise. */
let countStarters: (() => void) | null = null;
export function countChatStarters(count: typeof countStarters): void {
  countStarters = count;
}

export function chatSuggestions(input: SuggestionInput): ChatSuggestion[] {
  countStarters?.();
  try {
    return withDestinations(input.formDestination, () => suggest(input));
  } catch {
    // This runs while the chat renders. A project document with something unexpected in it must not take the editor
    // down over a convenience: no starters are offered, and the composer still works.
    return [];
  }
}

function suggest(input: SuggestionInput): ChatSuggestion[] {
  const { state, context } = input;
  // Content mode protects the design (#5244): only what it lets a change do is offered.
  const locked = contentModeOn(state);
  // A selection that is no longer in the project has nothing to start from, so the page's starters stand in for it.
  const picked = context.selection && input.selection ? selectionStarters(input, input.selection, locked) : null;
  if (picked) return picked;
  const home = own(state.pages, state.site.homePageId);
  // Where a message goes without a selection: the page being viewed, or Home when the page is left out of it.
  const page = (context.page && input.pageId ? own(state.pages, input.pageId) : undefined) ?? home;
  // Studio One's edit is to the page in the message, by name: with the page left out of it, or gone, there is none.
  if (input.focused) {
    const open = context.page && input.pageId ? own(state.pages, input.pageId) : undefined;
    return open ? focusedStarters(state, open, locked) : [];
  }
  const out: ChatSuggestion[] = [];
  if (page) {
    const content = pageContent(state, page);
    const image = imageStarter(state, input.assetUsage, page, content, locked);
    if (image) out.push({ kind: 'page', text: image });
    const copy = contentStarter(state, page, content, locked);
    if (copy) out.push({ kind: 'page', text: copy });
    // Another page only when the open page is in play: with it left out, nothing says which page "this" is.
    if (context.page) {
      const others = state.site.pageOrder.map((id) => own(state.pages, id)).filter((p): p is PageDoc => !!p && p.id !== page.id);
      const other = others.find((p) => p.id !== state.site.homePageId) ?? others[0];
      const text = other ? otherPageStarter(state, other, locked) : null;
      if (text) out.push({ kind: 'cross-page', text });
    }
  }
  // A new page is part of how the site is arranged, which Content mode protects.
  const create = locked ? null : createPageStarter(state);
  if (create) out.push({ kind: 'create-page', text: create });
  // Second, so it shows beside the page's own first starter, of the three the chat shows.
  const seo = input.seoFindings ? seoStarter(state, input.seoFindings, page, locked) : null;
  if (seo) out.splice(Math.min(1, out.length), 0, seo);
  // A small site with little to point at still gets something to try that does not depend on any page. In Content
  // mode that is a new post in a collection written here, since the brand's colors are the design's.
  if (out.length < 3) {
    const text = locked ? entryStarter(state) : 'Make the brand color a deep navy blue across the whole site';
    if (text) out.push({ kind: 'site', text });
  }
  return out;
}

/** Copy this long is a paragraph, an introduction say, worth shortening: more than a heading or a button label. */
const LONG_CHARS = 120;

/**
 * Studio One's starters for a page (#6981): one small edit to words the page shows and a change may rewrite, named by
 * those words, so it never invents a target or a fact. The first long piece (an introduction) is shortened, keeping
 * its facts; a page with only short ones has its first made clearer. An empty page takes the author's own words. Nothing on another
 * page, no new page and nothing site-wide: every one is about this page, so none widens the chat's reach.
 */
function focusedStarters(state: ProjectState, page: PageDoc, locked: boolean): ChatSuggestion[] {
  const on = pageName(state, page);
  const pieces = focusPieces(state, page).map((p) => ({ ...p, opening: quoted(p.text) }));
  // Named by its opening words: two pieces the page shows that open alike could each be the one meant, so neither is
  // offered, whether or not the other is one a change may make.
  const openings = new Map<string, number>();
  for (const p of pieces) openings.set(p.opening, (openings.get(p.opening) ?? 0) + 1);
  const named = pieces.filter((p) => p.editable && openings.get(p.opening) === 1);
  const long = named.find((p) => p.text.length >= LONG_CHARS);
  const out: string[] = [];
  if (long) out.push(`Shorten the text that starts ${long.opening} on the ${on} page, keeping its facts`);
  else if (named.length) out.push(`Make ${named[0].opening} on the ${on} page clearer, keeping its facts`);
  // A blank page gets a heading and a paragraph in the author's words; Content mode adds no sections.
  else if (!page.rootIds.length && !locked) out.push(`Add a heading and a short paragraph to the ${on} page using the words I type below`);
  return out.map((text) => ({ kind: 'page', text }));
}

/**
 * The words the page shows, in its order (renderedContentKnown), and whether a change to this page may rewrite them
 * where they are: the page's own text and button labels, and a placement's own text fields. Not words fixed in a
 * design, read only by a custom component's code, shown from a list's entries or a table, or shown only while a form
 * cannot work; nor a locked node's, nor a field Content mode keeps (writableProp).
 */
/** Each node's parent, when any node of the tree is locked (engine/locks reads locks the same way); else none. */
function lockParents(tree: NodeTree): Map<string, string> | null {
  if (!Object.values(tree.nodes).some((n) => n.locked === true)) return null;
  const up = new Map<string, string>();
  for (const n of Object.values(tree.nodes)) for (const list of childLists(n)) for (const id of list.ids) if (!up.has(id)) up.set(id, n.id);
  return up;
}

/** Whether the node, or one it sits inside, is locked. */
function lockedAt(tree: NodeTree, nodeId: string, up: Map<string, string>): boolean {
  const seen = new Set<string>();
  for (let id: string | undefined = nodeId; id && !seen.has(id); id = up.get(id)) {
    seen.add(id);
    if (own(tree.nodes, id)?.locked === true) return true;
  }
  return false;
}

/** Whether another node of a design reads this property, to show it or to decide what shows. */
function bindsElsewhere(def: ComponentDefinition, nodeId: string, prop: string): boolean {
  const needle = JSON.stringify({ $prop: prop }).slice(1, -1);
  return Object.values(def.tree?.nodes ?? {}).some((n) => n.id !== nodeId && JSON.stringify(n).includes(needle));
}

function focusPieces(state: ProjectState, page: PageDoc): Array<{ text: string; editable: boolean }> {
  const { content, known } = renderedContentKnown(state, page);
  // A locked node, or one inside a locked node, is the author's to unlock first.
  const up = lockParents(page);
  const editable = (c: (typeof content)[number]): boolean => {
    if (!known.has(c) || c.custom || c.computed || c.inTable || !c.source) return false;
    if (up && lockedAt(page, c.nodeId, up)) return false;
    if (c.source.kind === 'node') return true;
    if (c.source.kind !== 'prop') return false;
    const n = own(page.nodes, c.nodeId);
    const def = n?.kind === 'instance' ? own(state.components, n.definitionId) : undefined;
    if (n?.kind !== 'instance' || !def || !writableProp(n, def, c.source.prop)) return false;
    // Words, not a choice among options that shows its label (an enum), which is changed by choosing another. A list
    // row's or an object's field is its own.
    const schema = own(def.properties, c.source.prop);
    const field = (schema?.type === 'list' || schema?.type === 'object') && c.source.field ? own(schema.fields, c.source.field) : schema;
    return field?.type === 'string' || field?.type === 'richtext';
  };
  const out: Array<{ text: string; editable: boolean }> = [];
  for (const c of content) {
    // Only words the page is known to show: a custom component's or a computed list's may not be.
    if (c.kind !== 'text' || c.alt || c.standby || !known.has(c) || c.custom || c.computed) continue;
    const text = plainOf(c.value).replace(/\s+/g, ' ').trim();
    if (text) out.push({ text, editable: editable(c) });
  }
  return out;
}

/** A new entry for the first collection whose entries are written here, not synced from a source elsewhere. */
function entryStarter(state: ProjectState): string | null {
  const c = Object.values(state.collections ?? {}).find((x) => x?.settings && !isSyncedCollection(x.settings));
  if (!c) return null;
  return `Draft a new ${entryNounLower(c)} for ${quoted(c.settings.name?.trim() || c.settings.id)} and ask me what it should cover`;
}

// ---------------------------------------------------------------------------
// Starters for a workspace that covers the page (#2059)
// ---------------------------------------------------------------------------

/** What covers the canvas page while the chat is open, as the composer's scope names it (lib/chatTarget's ComposerScope). */
export interface WorkspaceScope {
  component: { id: string; name: string } | null;
  selection: ElementRef | null;
  selectionLabel: string | null;
  post?: { collectionId: string; entryId: string; title: string } | null;
  empty?: true;
  seo?: { view: 'overview' } | { view: 'archive'; collectionId: string; term?: { taxonomy: string; id: string }; title: string };
  template?: { collectionId: string; archive?: true; name: string } | null;
  listing?: { collectionId: string; name: string };
}

export interface WorkspaceStarterInput {
  state: ProjectState;
  scope: WorkspaceScope;
  /** A question (Ask) rather than a change (Edit). */
  ask: boolean;
  /** The next message keeps to the selection. */
  toSelection: boolean;
  /** Developer mode is on, so the AI may change a code component's source (#1410). */
  developerMode: boolean;
  seoFindings?: readonly SeoFinding[];
  /** How an entry of the post's collection is called in a sentence ("post", "essay"). */
  entryNoun?: string;
  /** As SuggestionInput's. */
  formDestination?: FormDestination;
}

/** A slot outlet with no fallback of its own: it draws nothing, so an edit kept to it has nothing to restyle. */
function emptyOutlet(state: ProjectState, componentId: string, nodeId: string): boolean {
  const def = own(state.components, componentId);
  const node = def?.kind === 'managed' && def.tree ? own(def.tree.nodes, nodeId) : undefined;
  return node?.kind === 'slot' && !node.children?.length;
}

const AUDIT_STARTER = 'Audit the site’s SEO and AI readiness and fix what you can';
const SITE_TEXTS_STARTER = 'Improve the search titles and meta descriptions of the site’s pages';

/** Up to three distinct starters of one kind, in order. */
const workspaceList = (texts: Array<string | null | undefined>, kind: WorkspaceSuggestionKind): ChatSuggestion[] =>
  [...new Set(texts.filter((t): t is string => !!t))].slice(0, 3).map((text) => ({ kind, text }));

export type WorkspaceSuggestionKind = 'workspace' | 'ask';

/**
 * The starters for a workspace in front of the canvas: the SEO view's Overview or an archive, a post in the writer,
 * a component edited everywhere, or a collection layout. Each names what that workspace shows, never the page out of
 * sight under it, and asks only for what a request from there can do. Null when no such workspace is in front, so the
 * page's own starters apply; empty when one is, with nothing to offer (the writer with no post open, a synced entry
 * or a code component without Developer mode in Edit).
 */
export function workspaceStarters(input: WorkspaceStarterInput): ChatSuggestion[] | null {
  try {
    const { scope } = input;
    if (scope.post || scope.template || scope.component || scope.seo || scope.listing) countStarters?.();
    return withDestinations(input.formDestination, () => workspace(input));
  } catch {
    // Read while the chat renders: a damaged document offers nothing rather than taking the editor down.
    return [];
  }
}

function workspace(input: WorkspaceStarterInput): ChatSuggestion[] | null {
  const { state, scope, ask } = input;
  const kind: WorkspaceSuggestionKind = ask ? 'ask' : 'workspace';
  // Content mode protects the design (#5244): a layout, a component and a collection's own search details are part of
  // it, so a change asked for there has nothing to start from. Questions change nothing, and stay.
  const locked = !ask && contentModeOn(state);
  if (scope.post) {
    const noun = input.entryNoun || 'post';
    const title = quoted(scope.post.title);
    const c = own(state.collections ?? {}, scope.post.collectionId);
    // An entry with no body of its own is only its fields: nothing opens it.
    const body = collectionHasBody(c?.settings);
    if (ask)
      return workspaceList(
        [
          `Summarize the ${noun} ${title} in a few sentences`,
          body
            ? `What would make the opening of the ${noun} ${title} clearer?`
            : `Which details of the ${noun} ${title} are missing or unclear?`
        ],
        kind
      );
    // A synced collection's entries change at their source, never here.
    if (isSyncedCollection(c?.settings)) return [];
    return workspaceList(
      [
        `Proofread the ${noun} ${title} and fix spelling and grammar`,
        body
          ? `Tighten the opening paragraph of the ${noun} ${title}`
          : `Ask me for any details the ${noun} ${title} is missing, then fill them in`
      ],
      kind
    );
  }
  if (scope.listing) {
    const name = quoted(scope.listing.name);
    if (ask)
      return workspaceList(
        [`Where do I change the layout of the ${name} listing page?`, `Which entries appear on the ${name} page?`],
        kind
      );
    if (locked || isSyncedCollection(own(state.collections, scope.listing.collectionId)?.settings)) return [];
    return workspaceList(
      [`Show the entries on the ${name} page in a grid`, `Improve the search description for the ${name} listing page`],
      kind
    );
  }
  if (scope.template) {
    const layout = `${quoted(scope.template.name.trim() || 'Collection')} ${scope.template.archive ? 'index layout' : 'entry layout'}`;
    if (ask) return workspaceList([`Which fields does the ${layout} show?`, `How do I change what the ${layout} shows, and where?`], kind);
    if (locked) return [];
    return workspaceList(
      scope.template.archive
        ? [`Add more space between the entries in the ${layout}`, `Make each entry’s title stand out more in the ${layout}`]
        : [`Make the title stand out more in the ${layout}`, `Improve the spacing of the ${layout} on phones`],
      kind
    );
  }
  if (scope.component) {
    const name = quoted(scope.component.name);
    const sel = scope.selectionLabel?.toLowerCase();
    const selected = input.toSelection && !!scope.selection && !!sel;
    if (ask)
      return workspaceList(
        [
          selected
            ? `What does the ${sel} in ${name} show, and where does it come from?`
            : `Which properties can I change on ${name}, and where?`,
          `What defaults and variants does ${name} define?`
        ],
        kind
      );
    if (locked) return [];
    const code = own(state.components, scope.component.id)?.kind === 'code';
    // A code component's source changes only with Developer mode on: a starter it could not send is not offered.
    if (code)
      return input.developerMode
        ? workspaceList([`Make the layout of ${name} work better on phones`, `Fix any accessibility issues in the markup of ${name}`], kind)
        : [];
    // A selected element inside the component: its look alone, which an edit kept to it can always change. Its words
    // may come from the component's properties or a repeated item, which an edit of the element cannot rewrite.
    if (selected && emptyOutlet(state, scope.component.id, scope.selection!.nodeId)) return [];
    if (selected) return workspaceList([`Make the ${sel} stand out more`, `Improve the spacing around the ${sel} on phones`], kind);
    return workspaceList(
      [`Make the spacing in ${name} work better on phones`, `Improve the contrast and readability of the text in ${name}`],
      kind
    );
  }
  if (scope.seo) {
    const findings = input.seoFindings ?? [];
    if (scope.seo.view === 'archive') {
      const isIndex = !scope.seo.term;
      const what = `${quoted(scope.seo.title.trim() || 'Untitled')} ${isIndex ? 'index' : 'archive'}`;
      if (ask)
        return workspaceList(
          [
            `What title and description does the site give the ${what} in search results?`,
            `How do search engines and AI agents find the entries in the ${what}?`
          ],
          kind
        );
      if (locked) return [];
      // A synced collection's index and archives change at its source: what can still change is the rest of the site.
      const c = own(state.collections ?? {}, scope.seo.collectionId);
      if (isSyncedCollection(c?.settings)) return workspaceList([AUDIT_STARTER, SITE_TEXTS_STARTER], kind);
      // A tag's archive is asked about by its search title, which changes without renaming the tag (#5949).
      const tag = scope.seo.term?.taxonomy === 'tags';
      return workspaceList(
        [
          tag
            ? `Write a clearer search title for the ${what}, keeping the tag’s name`
            : `Write a better search description for the ${what}`,
          tag ? null : `Improve how the ${what} reads in search results and link previews`,
          AUDIT_STARTER
        ],
        kind
      );
    }
    if (ask) {
      const pageTexts = findings.some(isPageText);
      return workspaceList(
        [
          'Which SEO findings should I fix first, and why?',
          pageTexts ? 'Which pages are missing a search title or meta description?' : null,
          'How well can AI agents read and cite this site?'
        ],
        kind
      );
    }
    // In Content mode, the pages' own search details alone: an audit would reach the site's settings.
    // Pages with no words of their own a change may rewrite have nothing to describe yet.
    const described =
      !locked || state.site.pageOrder.some((id) => (own(state.pages, id) ? pageContent(state, state.pages[id]).editable > 0 : false));
    return workspaceList(
      [seoStarter(state, findings, undefined, locked)?.text, locked ? null : AUDIT_STARTER, described ? SITE_TEXTS_STARTER : null],
      kind
    );
  }
  // The writer with no post open: nothing is in front to start from.
  if (scope.empty) return [];
  return null;
}
