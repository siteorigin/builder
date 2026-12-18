import type { ChatChange, ChatChangeView, ChatCheck, SiteSettingsSection } from '@shared/api';
import { isSiteDetailsField, siteSettingsGroupOf } from '@shared/site-settings';
import { propBindingValue } from '@shared/bindings';
import type { EditOperation } from '@shared/ops';
import type { AltReview, GraphNode, ImageValue, OwnerRef, PageDoc, ProjectState, PropSchema } from '@shared/types';
import { isBinding, isEntryBinding } from '@shared/types';
import { ARCHIVE_LAYOUT_OPTIONS, resolveArchivePreset } from '@shared/archive-presets';
import { entryRoute, findEntry, hasArchivePages, hasDetailPages } from '@shared/collections';
import { entryFieldLabel } from '@shared/entry-fields';
import { normalizeCollectionQuery } from '@shared/collection-query';
import { listEmptyMessage, normalizeConnection } from '@shared/collection-rows';
import { STYLE_PROPS, type ViewportPreset } from '@shared/styles';
import { HOVER_PRESET_LABELS } from '@shared/hover-presets';
import { catalogueComponent, findTheme, getTheme } from '@catalogue/index';
import { effectiveMotion, themeMotion } from '@catalogue/motion';
import { declaredTokens, styleSection } from '@engine/tokens';
import { displayName, getTree, instancesOf } from '@engine/tree';
import { altStillToCheck } from '@engine/alt-review';
import type { HomeChange } from '@pipeline/apply';
import { sameValue } from '@engine/restore';
import { translationPeers } from '@shared/languages';
import { showsPart } from '@shared/page-shell';
import { patchPageStructuredData } from '@shared/page-structured-data';
import type { CheckCount, InspectionChecks } from '@shared/inspection';
import { shellPageLinks } from '@generator/checks';
import { projectTasks } from '@shared/tasks';
import { englishLanguageName } from '@shared/shell-languages';
import { isNotFoundTextKey } from '@shared/visitor-text';
import { normalizeRoute } from '@shared/routes';
import { indexName, publishedEntryAt } from '@shared/inspect-target';
import { MOTION_ENTRANCE_WORDS, siteMotion } from '@shared/motion';
import { DEFAULT_FONT_DISPLAY, FONT_DISPLAY_CHOICES } from '@shared/fonts';
import { ELEMENT_DEFAULT_LABELS, ELEMENT_FIELD_LABELS, type ElementDefaultField } from '@shared/element-defaults';

// ---------------------------------------------------------------------------
// Changes: what the run did, in words an author can act on
// ---------------------------------------------------------------------------

const PRIMITIVES: Record<string, string> = { richtext: 'rich text', repeat: 'repeated items', slot: 'content area' };
const CONTENT_FIELDS: Record<string, string> = {
  text: 'text',
  link: 'link',
  label: 'button text',
  appearance: 'button style',
  icon: 'icon',
  tag: 'heading level',
  anchor: 'anchor',
  dataAttributes: 'data attributes',
  collapseEmpty: 'hiding when empty',
  interactionGroup: 'interaction group',
  carousel: 'carousel',
  appear: 'entrance',
  stateEnter: 'entrance when shown',
  appearStagger: 'staggered entrances',
  webmcpToolName: 'agent tool name',
  webmcpToolDescription: 'agent tool description'
};
const SITE_FIELDS: Record<string, string> = {
  name: 'name',
  language: 'language',
  direction: 'text direction',
  description: 'description',
  siteText: 'name and description in another language',
  noindex: 'search engine visibility',
  visibility: 'who can see the site',
  holdingTitle: 'holding page title',
  holdingMessage: 'holding page message',
  password: 'site password',
  baseUrl: 'web address',
  favicon: 'favicon',
  socialImage: 'sharing image',
  notFoundSearch: 'not-found page search box',
  notFoundLinks: 'not-found page recovery links',
  notFoundLinkText: 'not-found page recovery link label',
  visitorText: 'visitor text',
  identity: 'publisher details',
  reconnectDetails: 'contact details on the pages',
  llmsTxt: 'llms.txt',
  llmsFull: 'llms-full.txt',
  markdownMirrors: 'Markdown copies',
  llmsSummary: 'llms.txt summary',
  webmcp: 'WebMCP tools',
  languageSelector: 'language selector',
  search: 'search service',
  crawlerPolicy: 'crawler policy',
  deployTarget: 'deployment target',
  storefront: 'storefront settings',
  headerMenuOrder: 'header menu order',
  languageSwitcher: 'language switcher',
  headCode: 'head code',
  globalCss: 'custom CSS',
  integrations: 'integrations',
  privacyConsent: 'consent banner',
  verification: 'search engine verification'
};
/**
 * The section of Site settings each site field other than Site details' is edited in (#2896); Site details' fields are in
 * its Site details group (#2894). The header menu order is set on the shared header, so it has none.
 */
const SITE_SECTIONS: Partial<Record<string, SiteSettingsSection>> = {
  visitorText: 'site-visitor-text',
  notFoundSearch: 'site-not-found',
  notFoundLinks: 'site-not-found',
  notFoundLinkText: 'site-not-found',
  noindex: 'site-visibility',
  visibility: 'site-visibility',
  holdingTitle: 'site-visibility',
  holdingMessage: 'site-visibility',
  password: 'site-visibility',
  llmsTxt: 'site-agents',
  llmsFull: 'site-agents',
  markdownMirrors: 'site-agents',
  llmsSummary: 'site-agents',
  webmcp: 'site-agents',
  search: 'site-search',
  crawlerPolicy: 'site-crawlers',
  deployTarget: 'site-deployment',
  storefront: 'site-deployment',
  headCode: 'site-code',
  globalCss: 'site-code',
  integrations: 'site-integrations',
  privacyConsent: 'site-integrations',
  verification: 'site-verification'
};
const PAGE_FIELDS = {
  title: 'title',
  route: 'address',
  navLabel: 'menu label',
  seoTitle: 'search title',
  description: 'description',
  socialTitle: 'sharing title',
  socialDescription: 'sharing description',
  noindex: 'search visibility',
  nofollow: 'link following',
  searchHidden: 'site search visibility',
  draft: 'draft status',
  showHeader: 'shared header',
  showFooter: 'shared footer',
  preferStaticHtml: 'static HTML preference',
  socialImage: 'sharing image',
  canonical: 'canonical URL',
  updatedAt: 'revision date',
  language: 'language',
  linkTranslationTo: 'translations',
  structuredData: 'structured data'
} as const;
type PageField = keyof typeof PAGE_FIELDS;

/** The normalized value a page holds for one `page.update` field, for comparing before and after a run. */
function pageFieldValue(state: ProjectState, page: PageDoc, field: PageField): unknown {
  const seo = page.seo && typeof page.seo === 'object' && !Array.isArray(page.seo) ? page.seo : undefined;
  switch (field) {
    case 'title':
      return page.title;
    case 'route':
      return page.route;
    case 'navLabel':
      return page.navLabel || undefined;
    case 'seoTitle':
      return seo?.title || undefined;
    case 'description':
      return seo?.description || undefined;
    case 'socialTitle':
      return seo?.socialTitle || undefined;
    case 'socialDescription':
      return seo?.socialDescription || undefined;
    case 'noindex':
      return Boolean(seo?.noindex);
    case 'nofollow':
      return Boolean(seo?.nofollow);
    case 'searchHidden':
      return Boolean(seo?.searchHidden);
    case 'draft':
      return page.draft === true;
    case 'showHeader':
      return showsPart(page, 'header');
    case 'showFooter':
      return showsPart(page, 'footer');
    case 'preferStaticHtml':
      return page.preferStaticHtml;
    case 'socialImage':
      return seo?.socialImage || undefined;
    case 'canonical':
      return seo?.canonical || undefined;
    case 'updatedAt':
      return page.updatedAt || undefined;
    case 'language':
      return page.language || undefined;
    case 'linkTranslationTo':
      return translationPeers(state, page)
        .map((p) => p.id)
        .sort();
    case 'structuredData':
      return seo?.structuredData;
  }
}

/** Apply `page.update` metadata changes to a tracked page snapshot so a later `page.duplicate` inherits them. */
function applyPageUpdateSnapshot(page: PageDoc, op: Extract<EditOperation, { type: 'page.update' }>) {
  if (op.title !== undefined) page.title = op.title.trim();
  if (op.draft !== undefined) {
    if (op.draft) page.draft = true;
    else delete page.draft;
  }
  if (op.navLabel !== undefined) page.navLabel = op.navLabel || undefined;
  if (!page.seo || typeof page.seo !== 'object' || Array.isArray(page.seo)) page.seo = {};
  if (op.description !== undefined) page.seo.description = op.description || undefined;
  if (op.socialTitle !== undefined) page.seo.socialTitle = op.socialTitle.trim() || undefined;
  if (op.socialDescription !== undefined) page.seo.socialDescription = op.socialDescription.trim() || undefined;
  if (op.noindex !== undefined) page.seo.noindex = op.noindex || undefined;
  if (op.nofollow !== undefined) page.seo.nofollow = op.nofollow || undefined;
  if (op.searchHidden !== undefined) page.seo.searchHidden = op.searchHidden || undefined;
  if (op.showHeader !== undefined) page.showHeader = op.showHeader;
  if (op.showFooter !== undefined) page.showFooter = op.showFooter;
  if (op.preferStaticHtml !== undefined) {
    if (op.preferStaticHtml === 'auto') delete page.preferStaticHtml;
    else page.preferStaticHtml = op.preferStaticHtml;
  }
  if (op.language !== undefined) {
    const language = op.language.trim();
    if (language) page.language = language;
    else delete page.language;
  }
  if (op.socialImage !== undefined) {
    if (op.socialImage) page.seo.socialImage = op.socialImage;
    else delete page.seo.socialImage;
  }
  if (op.updatedAt === null) delete page.updatedAt;
  else if (op.updatedAt !== undefined) page.updatedAt = op.updatedAt;
  if (op.structuredData !== undefined) {
    const next = patchPageStructuredData(page.seo.structuredData, op.structuredData);
    if (next.ok) {
      if (next.value) page.seo.structuredData = next.value;
      else delete page.seo.structuredData;
    }
  }
}

/** A property label as it reads inside a sentence: "Title" becomes "title", "CTA link" stays. */
const inSentence = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0].toLowerCase() + label.slice(1) : label);
const quoted = (s: string) => `“${s}”`;

/**
 * Whether a list source's change only sets, changes or removes what it says when nothing matches (#2870): a connected
 * list's query, fields and browsing, or a loop's query and browsing, all as they were.
 */
function onlyMessageChanged(was: unknown, now: unknown): boolean {
  const rest = (raw: unknown): string | null => {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { $query?: unknown; query?: unknown; fields?: unknown; browse?: unknown };
    if (Object.hasOwn(r, '$query')) return JSON.stringify({ q: normalizeCollectionQuery(r.$query), b: r.browse === true });
    const c = normalizeConnection({ ...r, empty: undefined });
    return c ? JSON.stringify(c) : null;
  };
  const message = (raw: unknown) => listEmptyMessage((raw as { empty?: unknown } | null)?.empty);
  const a = rest(was);
  return a !== null && a === rest(now) && message(was) !== message(now);
}
/** A task's title as a change names it: its first words, when it is long. */
const cutTitle = (t: string) =>
  t.length > 80
    ? `${t
        .slice(0, 79)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd()}…`
    : t;
/** Where a change to the to-do list opens: Notes & tasks (#2890). */
const TASKS_LINK = { view: { kind: 'tasks' } } as const;
/** "a", "a and b", "a, b and c". */
export function joinWords(items: string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The scripts a font library file can be for, as its file name spells them, with how a change reads them. */
const FONT_SCRIPTS: Array<[string, string]> = [
  ['latin', 'Latin'],
  ['latin-ext', 'Latin Extended'],
  ['cyrillic-ext', 'Cyrillic Extended'],
  ['cyrillic', 'Cyrillic'],
  ['greek-ext', 'Greek Extended'],
  ['greek', 'Greek'],
  ['vietnamese', 'Vietnamese'],
  ['devanagari', 'Devanagari'],
  ['hebrew', 'Hebrew'],
  ['arabic', 'Arabic'],
  ['thai', 'Thai'],
  ['japanese', 'Japanese'],
  ['korean', 'Korean'],
  ['chinese-simplified', 'Simplified Chinese'],
  ['chinese-traditional', 'Traditional Chinese']
];

/** The script a library font file is for, from its name ("outfit-latin-ext-wght-normal-….woff2"), when it says. */
function fontScript(originalName: string | undefined): string | undefined {
  const name = originalName?.toLowerCase();
  if (!name) return undefined;
  // The longest token first, so "latin-ext" is never read as "latin".
  return [...FONT_SCRIPTS]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([token]) => new RegExp(`(^|[-_.])${token}([-_.]|$)`).test(name))?.[1];
}

interface Draft {
  key: string;
  operations: Set<string>;
  details: string[];
  /** How many operations the entry stands for ("Added 2 items"). */
  count: number;
  render: (details: string[], count: number) => string;
  link: Omit<ChatChange, 'label' | 'operations'>;
}

/**
 * The completion card's change list. Each entry names what changed and where, links to the element when
 * there is one, and keeps the raw operation types as technical detail. Content edits to one element are
 * merged into one entry ("Set the image and alt text of Image on Contact"), and so are its style edits.
 */
export function describeOps(ops: EditOperation[], before: ProjectState, after: ProjectState, results: unknown[]): ChatChange[] {
  const drafts = new Map<string, Draft>();
  const add = (op: EditOperation, key: string, render: Draft['render'], link: Draft['link'] = {}, detail?: string) => {
    let d = drafts.get(key);
    if (!d) drafts.set(key, (d = { key, operations: new Set(), details: [], count: 0, render, link }));
    d.operations.add(op.type);
    d.count++;
    if (detail && !d.details.includes(detail)) d.details.push(detail);
  };
  const tree = (state: ProjectState, o: OwnerRef) => {
    try {
      return getTree(state, o);
    } catch {
      return null;
    }
  };
  const nodeIn = (state: ProjectState, o: OwnerRef, id: string | undefined): GraphNode | undefined =>
    id ? tree(state, o)?.nodes[id] : undefined;
  const componentName = (id: string) => after.components[id]?.name ?? before.components[id]?.name ?? 'component';
  const collectionName = (id: string) => after.collections[id]?.settings.name ?? before.collections[id]?.settings.name ?? id;
  const where = (o: OwnerRef) => {
    switch (o.kind) {
      case 'page':
        return after.pages[o.id]?.title ?? before.pages[o.id]?.title ?? 'a page';
      case 'shell':
        return o.id === 'header' ? 'the shared header' : 'the shared footer';
      // A layout's owner is its collection: each entry's page, or its index.
      case 'template':
        return `the ${quoted(collectionName(o.id))} entry layout`;
      case 'archive':
        return `the ${quoted(collectionName(o.id))} index layout`;
      default:
        return `the ${quoted(componentName(o.id))} component`;
    }
  };
  /** The element's name as the Layers panel shows it, from after the run or, for a removed one, before it. */
  const name = (o: OwnerRef, id: string) => {
    const now = nodeIn(after, o, id);
    if (now) return displayName(after, now);
    const was = nodeIn(before, o, id);
    return was ? displayName(before, was) : 'an element';
  };
  /** Where the card's link goes: the element when it still exists, otherwise its page. */
  const linkTo = (o: OwnerRef, id?: string): Draft['link'] => {
    const exists = !!nodeIn(after, o, id);
    if (o.kind === 'page') return after.pages[o.id] ? { owner: o, pageId: o.id, ...(exists ? { nodeId: id } : {}) } : {};
    if (o.kind === 'shell') return exists ? { owner: o, nodeId: id } : {};
    if (o.kind === 'template' || o.kind === 'archive')
      return layoutShown(o) ? { owner: o, collectionId: o.id, ...(exists ? { nodeId: id } : {}) } : {};
    return designLink(o.id, exists ? id : undefined);
  };
  /** A layout can be opened while its collection has pages to show it on: entry pages, or an index (see lib/result changeTarget). */
  const layoutShown = (o: OwnerRef) => {
    const settings = after.collections[o.id]?.settings;
    if (!settings) return false;
    return o.kind === 'archive' ? !!settings.archiveTemplate && hasArchivePages(settings) : !!settings.template && hasDetailPages(settings);
  };
  /** A project component, opened in Component Studio while it is still in the site. */
  const designLink = (definitionId: unknown, nodeId?: string): Draft['link'] =>
    typeof definitionId === 'string' && after.components[definitionId]?.owner === 'project'
      ? { owner: { kind: 'component', id: definitionId }, definitionId, ...(nodeId ? { nodeId } : {}) }
      : {};
  /** A collection's entries, while it is still in the site. */
  const collectionLink = (collectionId: string): Draft['link'] => (after.collections[collectionId] ? { collectionId } : {});
  /** One entry, while it is still in the site: never its collection in its place. */
  const entryLink = (collectionId: string, entryId: unknown): Draft['link'] =>
    typeof entryId === 'string' && after.collections[collectionId] && Object.hasOwn(after.collections[collectionId].entries, entryId)
      ? { collectionId, entryId }
      : {};
  const ownerKey = (o: OwnerRef) => `${o.kind}:${o.id}`;
  const propSchema = (o: OwnerRef, nodeId: string, prop: string): PropSchema | undefined => {
    const n = nodeIn(after, o, nodeId) ?? nodeIn(before, o, nodeId);
    if (n?.kind !== 'instance') return undefined;
    return (after.components[n.definitionId] ?? before.components[n.definitionId])?.properties[prop];
  };
  /** An element edited in this run that did not exist before it was "set"; an existing one was "changed". */
  const verb = (o: OwnerRef, id: string) => (nodeIn(before, o, id) ? 'Changed' : 'Set');
  /** The element and where it is, said once: the shared header's own Header is "the shared header", not "Header on the shared header". */
  const nameOn = (o: OwnerRef, id: string) => {
    const n = name(o, id);
    return o.kind === 'shell' && n.trim().toLowerCase() === o.id ? where(o) : `${n} on ${where(o)}`;
  };
  const contentEdit = (op: EditOperation & { owner: OwnerRef; nodeId: string }, detail: string) =>
    add(
      op,
      `content:${ownerKey(op.owner)}:${op.nodeId}`,
      (d) => `${verb(op.owner, op.nodeId)} the ${joinWords(d)} of ${nameOn(op.owner, op.nodeId)}`,
      linkTo(op.owner, op.nodeId),
      detail
    );
  const styleEdit = (op: EditOperation & { owner: OwnerRef; nodeId: string }, detail: string) =>
    add(
      op,
      `style:${ownerKey(op.owner)}:${op.nodeId}`,
      (d) => `Changed the ${joinWords(d)} of ${nameOn(op.owner, op.nodeId)}`,
      linkTo(op.owner, op.nodeId),
      detail
    );
  /** An image value as shown: one bound to a component property shows that property's default. */
  const shownImage = (state: ProjectState, o: OwnerRef, value: unknown): Partial<ImageValue> => {
    const v =
      isBinding(value) && '$prop' in value && o.kind === 'component'
        ? propBindingValue(state.components[o.id]?.properties[value.$prop]?.default, value)
        : value;
    return (v && typeof v === 'object' && !isBinding(v) ? v : {}) as Partial<ImageValue>;
  };
  /** What an image edit changed: the picture, its alt text, or whether it is decorative. */
  const imageParts = (a: Partial<ImageValue>, b: Partial<ImageValue>, label = 'image'): string[] => {
    const asset = b.assetId ? (after.assets.assets[b.assetId]?.name ?? null) : null;
    const parts: string[] = [];
    if ((a.assetId ?? null) !== (b.assetId ?? null)) parts.push(asset ? `${label} (${quoted(asset)})` : label);
    if ((a.alt ?? '') !== (b.alt ?? '')) parts.push('alt text');
    if (!!a.decorative !== !!b.decorative) parts.push('decorative setting');
    return parts.length ? parts : [label];
  };
  const tokenLabel = (id: string) => [...declaredTokens(after), ...declaredTokens(before)].find((t) => t.id === id)?.label ?? id;
  const presetLabel = (id: string) => after.tokens.stylePresets?.[id]?.name ?? before.tokens.stylePresets?.[id]?.name ?? id;
  const view = (v: ChatChangeView): Draft['link'] => ({ view: v });
  /** Site styles at a style, in the section it is edited in after the run (or before it, for one gone since). */
  const styleView = (tokenId: string, scheme?: 'light' | 'dark'): Draft['link'] =>
    view({
      kind: 'siteStyles',
      section: styleSection(after, tokenId) ?? styleSection(before, tokenId) ?? 'tok-custom',
      tokenId,
      ...(scheme === 'dark' ? { scheme } : {})
    });
  const redirects = view({ kind: 'siteSettings', group: 'redirects', section: 'site-redirects' });
  const assetName = (id: string | null | undefined) =>
    id ? (after.assets.assets[id]?.name ?? before.assets.assets[id]?.name ?? 'an image') : 'an image';
  const entryTitle = (cid: string, id: string) =>
    after.collections[cid]?.entries[id]?.title ?? before.collections[cid]?.entries[id]?.title ?? id;
  /** "Posts categories": a collection's grouping, by the names they had before the change. */
  const termGrouping = (cid: string, tax: string) => {
    const c = before.collections[cid] ?? after.collections[cid];
    const t = c?.settings.taxonomies?.[tax] ?? after.collections[cid]?.settings.taxonomies?.[tax];
    return `${collectionName(cid)} ${(t?.label ?? tax).toLowerCase()}`;
  };
  const termLabel = (cid: string, tax: string, id: string) => before.collections[cid]?.settings.taxonomies?.[tax]?.terms?.[id]?.label ?? id;
  /**
   * What a bound field reads, in words: UI state, the entry a layout or a collection loop is showing, one field of a
   * repeated item, or (the rest) a property of the component it is in.
   */
  const bindingSource = (o: OwnerRef, b: unknown): string => {
    if (!b || typeof b !== 'object') return 'what it read';
    if ('$state' in b) return 'UI state';
    if (isEntryBinding(b)) {
      const c = o.kind === 'template' || o.kind === 'archive' ? (after.collections[o.id] ?? before.collections[o.id]) : undefined;
      return `the entry’s ${c ? inSentence(entryFieldLabel(c, b.$entry)) : 'details'}`;
    }
    if ('$item' in b) return 'a field of the repeated item';
    return 'a property';
  };
  /** A task's title, wherever the run's changes left it: as it is now, as it was, or as the run added it. */
  const taskTitle = (id: string): string =>
    projectTasks(after).find((t) => t.id === id)?.title ??
    projectTasks(before).find((t) => t.id === id)?.title ??
    ops.find((o): o is Extract<EditOperation, { type: 'task.add' }> => o.type === 'task.add' && o.taskId === id)?.title ??
    'a task';
  /** The run's last operation of a type on a task. */
  const lastOp = <T extends 'task.setDone' | 'task.update'>(type: T, id: string) =>
    ops.findLast((o): o is Extract<EditOperation, { type: T }> => o.type === type && (o as { taskId?: string }).taskId === id);
  /** A task.update that only lines a task up for the AI or takes it off (#4032), which the card names apart. */
  const queueOnly = (o: Extract<EditOperation, { type: 'task.update' }>) =>
    o.title === undefined && o.note === undefined && o.target === undefined && o.queued !== undefined;
  const plain = (op: EditOperation, label: string, link: Draft['link'] = {}) =>
    add(op, `plain:${label}:${JSON.stringify(link)}`, () => label, link);
  const items = (n: number) => (n === 1 ? 'an item' : `${n} items`);
  /** Initial settings of pages created or duplicated in this run, so later `page.update` ops compare against them. */
  const createdPages = new Map<string, PageDoc>();
  const trackLive = ops.some((o) => o.type === 'page.duplicate');
  const livePages = new Map<string, PageDoc>();
  const pageIn = (state: ProjectState, id: string): PageDoc | undefined => (Object.hasOwn(state.pages, id) ? state.pages[id] : undefined);
  const baselinePage = (id: string): PageDoc | undefined => pageIn(before, id) ?? createdPages.get(id);
  const livePage = (id: string): PageDoc | undefined => livePages.get(id) ?? baselinePage(id);

  /** Each list source as the run's earlier operations left it, so a later one is compared with that (#2870). */
  const sources = new Map<string, unknown>();
  const sourceBefore = (key: string, stored: () => unknown) => (sources.has(key) ? sources.get(key) : stored());
  // The site's motion style as the run's operations so far have left it (token.setMotion): its own, else its theme's.
  let motionSoFar = effectiveMotion(before);
  ops.forEach((op, i) => {
    const res = (results[i] ?? {}) as Record<string, string | undefined>;
    switch (op.type) {
      case 'page.create': {
        const createdId = res.pageId ?? op.pageId;
        if (createdId && !pageIn(before, createdId)) {
          const finalPage = pageIn(after, createdId);
          const language = op.language?.trim();
          createdPages.set(createdId, {
            schemaVersion: 1,
            id: createdId,
            title: op.title.trim(),
            route: res.route ?? (op.route ? normalizeRoute(op.route) : (finalPage?.route ?? '/')),
            seo: {},
            showHeader: true,
            showFooter: true,
            rootIds: [],
            nodes: {},
            ...(op.draft ? { draft: true } : {}),
            ...(language ? { language } : {})
          });
        }
        return plain(
          op,
          `Added page ${quoted(op.title)}${res.route ? ` (${res.route})` : ''}`,
          res.pageId && after.pages[res.pageId] ? { owner: { kind: 'page', id: res.pageId }, pageId: res.pageId } : {}
        );
      }
      case 'page.update': {
        if (trackLive) {
          const cur = livePage(op.pageId);
          if (cur) {
            const updated = structuredClone(cur);
            applyPageUpdateSnapshot(updated, op);
            livePages.set(op.pageId, updated);
          }
        }
        const o: OwnerRef = { kind: 'page', id: op.pageId };
        const render = (d: string[]) => `Changed the ${joinWords(d)} of page ${where(o)}`;
        const next = pageIn(after, op.pageId);
        if (next) {
          const prev = baselinePage(op.pageId);
          const fields = (Object.keys(PAGE_FIELDS) as PageField[]).filter(
            (f) =>
              (op as Record<string, unknown>)[f] !== undefined &&
              (!prev || !sameValue(pageFieldValue(before, prev, f), pageFieldValue(after, next, f)))
          );
          fields.forEach((f) => add(op, `page:${op.pageId}`, render, linkTo(o), PAGE_FIELDS[f]));
        }
        // A new address moves the pages inside the page too (see shared/page-tree.ts): say so, naming them.
        // Where each is at the end of the run, when its address actually ended up somewhere else.
        const moved =
          ((results[i] ?? {}) as { moved?: Array<{ pageId: string }> }).moved?.filter((m) => {
            if (m.pageId === op.pageId) return false;
            const movedAfter = pageIn(after, m.pageId);
            if (!movedAfter) return false;
            const movedBefore = baselinePage(m.pageId);
            return !movedBefore || movedBefore.route !== movedAfter.route;
          }) ?? [];
        if (moved.length)
          plain(
            op,
            `Moved ${joinWords(moved.map((m) => `${where({ kind: 'page', id: m.pageId })} (now ${after.pages[m.pageId].route})`))} with it`
          );
        return;
      }
      case 'page.duplicate': {
        const copyId = res.pageId;
        const src = livePage(op.pageId);
        if (copyId && src && !pageIn(before, copyId)) {
          const title = op.title?.trim() || `${src.title} copy`;
          const seo = src.seo && typeof src.seo === 'object' && !Array.isArray(src.seo) ? { ...src.seo } : {};
          delete seo.title;
          delete seo.socialTitle;
          delete seo.canonical;
          const copy: PageDoc = {
            ...src,
            id: copyId,
            title,
            route: res.route ?? pageIn(after, copyId)?.route ?? '/',
            seo,
            rootIds: [],
            nodes: {},
            ...(op.draft ? { draft: true } : {})
          };
          delete copy.translationGroup;
          delete copy.translationReview;
          delete copy.importedFrom;
          delete copy.liveAddress;
          if (title !== src.title) delete copy.navLabel;
          createdPages.set(copyId, copy);
        }
        return plain(
          op,
          `Duplicated page ${where({ kind: 'page', id: op.pageId })}`,
          res.pageId && after.pages[res.pageId] ? { owner: { kind: 'page', id: res.pageId }, pageId: res.pageId } : {}
        );
      }
      case 'page.reorder':
        return plain(op, 'Reordered the pages');
      case 'page.remove': {
        if (res.newHomePageId && !pageIn(before, res.newHomePageId)) {
          createdPages.set(res.newHomePageId, {
            schemaVersion: 1,
            id: res.newHomePageId,
            title: 'Home',
            route: '/',
            seo: {},
            showHeader: true,
            showFooter: true,
            rootIds: [],
            nodes: {}
          });
        }
        // Its cards in page lists went with it: name the pages those lists are on, from the removal's own result.
        const cards = ((results[i] ?? {}) as { removedCards?: unknown }).removedCards;
        const where = Array.isArray(cards) ? cards.filter((w): w is string => typeof w === 'string') : [];
        const on = [...new Set(where.map(quoted))];
        const also = on.length ? ` and its card${where.length === 1 ? '' : 's'} on ${joinWords(on)}` : '';
        const blank = op.newHome ? ', leaving a new blank Home page at /' : '';
        return plain(op, `Removed page ${quoted(before.pages[op.pageId]?.title ?? 'page')}${also}${blank}`);
      }
      case 'page.setHeaderMenu':
        return plain(
          op,
          `${op.inMenu ? 'Added' : 'Removed'} page ${quoted(after.pages[op.pageId]?.title ?? before.pages[op.pageId]?.title ?? 'page')} ${op.inMenu ? 'to' : 'from'} the header menu`
        );
      case 'page.setHome': {
        // The addresses this promotion moved, from its own result: a later edit in the run may move them again.
        const change = (results[i] ?? {}) as Partial<HomeChange>;
        const title = (id: string) => quoted(after.pages[id]?.title ?? before.pages[id]?.title ?? 'page');
        const moved = (change.moved ?? []).map((m) => `${title(m.pageId)} moved from ${m.from} to ${m.to}`);
        // Only while it is still true at the end of the run: a later edit may have given the address to a page.
        const stillKept = (Array.isArray(after.site.redirects) ? after.site.redirects : []).some(
          (r) => r.from.toLowerCase() === change.kept?.toLowerCase() && r.pageId === op.pageId
        );
        const kept = change.kept && stillKept ? ` ${change.kept} still works and sends visitors to ${title(op.pageId)}.` : '';
        // Header and footer links keep their words but now lead to the new addresses: name them for review.
        const links = shellPageLinks(
          after,
          (change.moved ?? []).map((m) => m.pageId)
        ).map((l) => (l.label ? quoted(l.label) : 'a link without text'));
        const review = links.length
          ? ` Check the header and footer links ${joinWords([...new Set(links)])}: they keep their words and go to the new addresses.`
          : '';
        const label = `Made ${where({ kind: 'page', id: op.pageId })} the home page${moved.length ? `: ${joinWords(moved)}.` : ''}${kept}${review}`;
        return plain(op, label, linkTo({ kind: 'page', id: op.pageId }));
      }
      case 'node.insert': {
        const what = op.componentId
          ? (catalogueComponent(op.packId ?? after.site.themeId, op.componentId)?.name ?? op.componentId)
          : op.definitionId
            ? componentName(op.definitionId)
            : op.primitive
              ? (PRIMITIVES[op.primitive] ?? op.primitive)
              : 'an element';
        return plain(op, `Added ${what} to ${where(op.owner)}`, linkTo(op.owner, res.nodeId));
      }
      case 'node.remove':
        return plain(op, `Removed ${name(op.owner, op.nodeId)} from ${where(op.owner)}`, linkTo(op.owner));
      case 'node.removeKeepContent': {
        // The first of what took its place that the run left in place.
        const kept = ((results[i] ?? {}) as { nodeIds?: string[] }).nodeIds?.find((id) => nodeIn(after, op.owner, id));
        return plain(op, `Removed ${name(op.owner, op.nodeId)} from ${where(op.owner)}, keeping what it held`, linkTo(op.owner, kept));
      }
      case 'node.move':
        return plain(op, `Moved ${name(op.owner, op.nodeId)} on ${where(op.owner)}`, linkTo(op.owner, op.nodeId));
      case 'node.wrap': {
        const what = op.nodeIds.length > 2 ? `${op.nodeIds.length} elements` : joinWords(op.nodeIds.map((id) => name(op.owner, id)));
        return plain(
          op,
          `Wrapped ${what} in a ${op.primitive === 'grid' ? 'Grid' : op.primitive === 'row' ? 'Row' : 'Stack'} on ${where(op.owner)}`,
          linkTo(op.owner, res.nodeId)
        );
      }
      case 'node.unwrap': {
        const was = op.nodeIds.map((id) => nodeIn(before, op.owner, id));
        const what =
          op.nodeIds.length > 2
            ? `${op.nodeIds.length} containers`
            : joinWords(was.map((n) => (n ? displayName(before, n) : 'a container')));
        return plain(op, `Ungrouped ${what} on ${where(op.owner)}`, linkTo(op.owner, res.nodeId));
      }
      case 'node.duplicate':
        return plain(op, `Duplicated ${name(op.owner, op.nodeId)} on ${where(op.owner)}`, linkTo(op.owner, res.nodeId));
      case 'node.copy': {
        const from = op.owner.kind === op.toOwner.kind && op.owner.id === op.toOwner.id ? '' : ` from ${where(op.owner)}`;
        return plain(op, `Copied ${name(op.owner, op.nodeId)}${from} to ${where(op.toOwner)}`, linkTo(op.toOwner, res.nodeId));
      }
      case 'node.paste': {
        const pasted = nodeIn(after, op.toOwner, res.nodeId);
        return plain(
          op,
          `Pasted ${pasted ? displayName(after, pasted) : 'an element'} into ${where(op.toOwner)}`,
          linkTo(op.toOwner, res.nodeId)
        );
      }
      case 'node.rename': {
        const was = nodeIn(before, op.owner, op.nodeId);
        const old = was ? displayName(before, was) : 'an element';
        return plain(op, `Renamed ${old} to ${quoted(op.name)} on ${where(op.owner)}`, linkTo(op.owner, op.nodeId));
      }
      case 'node.setLocked': {
        // Never sent by a run: the author's own (#2404).
        const n = nodeIn(after, op.owner, op.nodeId);
        return plain(
          op,
          `${op.locked ? 'Locked' : 'Unlocked'} ${n ? displayName(after, n) : 'an element'} on ${where(op.owner)}`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'node.setStyle': {
        const prop = inSentence(STYLE_PROPS.find((p) => p.id === op.property)?.label ?? op.property);
        const scope = op.scope && op.scope !== 'base' ? ` (${op.scope})` : '';
        // A part of a component ("Heading") is named, so two parts' paddings are two details.
        const n = op.partId && op.partId !== 'root' ? nodeIn(after, op.owner, op.nodeId) : undefined;
        const part =
          n?.kind === 'instance'
            ? after.components[n.definitionId]?.parts[op.partId!]?.label
            : op.partId && op.partId !== 'root'
              ? op.partId
              : undefined;
        return styleEdit(op, `${part ? `${inSentence(part)} ` : ''}${prop}${scope}`);
      }
      case 'node.resetStyles':
        return styleEdit(op, 'styles (reset)');
      case 'node.setStylePresets':
        return styleEdit(op, op.presetIds.length ? 'style presets' : 'style presets (removed)');
      case 'node.setHoverPreset':
        return styleEdit(op, `${inSentence(HOVER_PRESET_LABELS[op.preset])} hover (${op.on ? 'applied' : 'removed'})`);
      case 'node.setScrollMotion':
        return styleEdit(op, `scroll motion (${op.motion ? op.motion.preset : 'removed'})`);
      case 'instance.resetProp': {
        const schema = propSchema(op.owner, op.nodeId, op.prop);
        return contentEdit(op, `${inSentence(schema?.label ?? op.prop)} (back to the component's default)`);
      }
      case 'instance.setVariant': {
        const n = nodeIn(after, op.owner, op.nodeId);
        const def = n?.kind === 'instance' ? after.components[n.definitionId] : undefined;
        const axis = op.axis ?? Object.entries(def?.variantAxes ?? {}).find(([, a]) => Object.hasOwn(a.options, op.variant))?.[0];
        return styleEdit(op, inSentence((axis && def?.variantAxes?.[axis]?.label) || 'style option'));
      }
      case 'node.setContent': {
        if (op.field !== 'image') return contentEdit(op, CONTENT_FIELDS[op.field] ?? op.field);
        const was = nodeIn(before, op.owner, op.nodeId);
        const now = nodeIn(after, op.owner, op.nodeId);
        const wasShown = was?.kind === 'image' ? shownImage(before, op.owner, was.image) : {};
        const nowShown = now?.kind === 'image' ? shownImage(after, op.owner, now.image) : shownImage(after, op.owner, op.value);
        return imageParts(wasShown, nowShown).forEach((p) => contentEdit(op, p));
      }
      case 'node.setBinding': {
        if (op.field === 'when' || op.field === 'unless') {
          const rule = op.field === 'when' ? 'when it shows' : 'when it hides';
          return plain(
            op,
            `${op.binding ? 'Set' : 'Cleared'} ${rule} for ${name(op.owner, op.nodeId)} in ${where(op.owner)}`,
            linkTo(op.owner, op.nodeId)
          );
        }
        const field = op.field === 'prop' ? (op.prop ?? 'property') : (CONTENT_FIELDS[op.field] ?? op.field);
        const cleared = (results[i] as { cleared?: unknown } | undefined)?.cleared;
        // Clearing a field that read nothing changed nothing (a picture's fallback alt text is removed either way).
        if (!op.binding && cleared === undefined && op.field !== 'fallbackAlt') return;
        // Disconnecting names what the field read before the run, as connecting names what it reads now.
        const label = op.binding
          ? `Connected the ${field} of ${name(op.owner, op.nodeId)} to ${bindingSource(op.owner, op.binding)} in ${where(op.owner)}`
          : `Disconnected the ${field} of ${name(op.owner, op.nodeId)} from ${bindingSource(op.owner, cleared)} in ${where(op.owner)}`;
        return plain(op, label, linkTo(op.owner, op.nodeId));
      }
      case 'instance.setProp': {
        // A page write may echo every property to preserve the section. Only
        // name the values that actually changed on this placement.
        const was = nodeIn(before, op.owner, op.nodeId);
        const now = nodeIn(after, op.owner, op.nodeId);
        if (
          was?.kind === 'instance' &&
          now?.kind === 'instance' &&
          was.definitionId === now.definitionId &&
          sameValue(was.props[op.prop], now.props[op.prop])
        )
          return;
        const schema = propSchema(op.owner, op.nodeId, op.prop);
        const label = inSentence(schema?.label ?? op.prop);
        if (op.itemId) {
          const fieldLabel = (f: string | undefined) => (schema?.type === 'list' && f ? (schema.fields[f]?.label ?? f) : f);
          const field = fieldLabel(op.field);
          contentEdit(op, field ? `${inSentence(field)} in ${label}` : label);
          // An email or phone link that moved with its visible text is part of the same edit.
          const followed = (results[i] as { followed?: unknown } | undefined)?.followed;
          if (Array.isArray(followed)) for (const f of followed) contentEdit(op, `${inSentence(fieldLabel(String(f))!)} in ${label}`);
          return;
        }
        if (schema?.type !== 'image') return contentEdit(op, label);
        const wasValue = was?.kind === 'instance' ? shownImage(before, op.owner, was.props[op.prop]) : {};
        const nowValue = shownImage(after, op.owner, now?.kind === 'instance' ? now.props[op.prop] : op.value);
        return imageParts(wasValue, nowValue, label).forEach((p) => contentEdit(op, p));
      }
      case 'instance.setListSource': {
        const label = inSentence(propSchema(op.owner, op.nodeId, op.prop)?.label ?? op.prop);
        const key = `list:${ownerKey(op.owner)}:${op.nodeId}:${op.prop}`;
        const wasSource = sourceBefore(key, () => {
          const wasNode = nodeIn(before, op.owner, op.nodeId);
          return wasNode?.kind === 'instance' ? wasNode.listSources?.[op.prop] : undefined;
        });
        sources.set(key, op.source ?? undefined);
        if (op.source && wasSource && onlyMessageChanged(wasSource, op.source))
          return plain(
            op,
            `${listEmptyMessage(op.source.empty) ? 'Changed' : 'Removed'} what the ${label} of ${name(op.owner, op.nodeId)} on ${where(op.owner)} says when nothing matches`,
            linkTo(op.owner, op.nodeId)
          );
        const collection = op.source ? String((op.source.query as { collectionId?: unknown }).collectionId ?? '') : '';
        return plain(
          op,
          op.source
            ? `Showed ${quoted(collection)} in the ${label} of ${name(op.owner, op.nodeId)} on ${where(op.owner)}`
            : `Showed the ${label} of ${name(op.owner, op.nodeId)} on ${where(op.owner)} from its own items again`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'instance.setChoiceSource': {
        // The question by its label, as it was asked before or after the change (a placement copying its questions first gives them new IDs).
        const rows = [nodeIn(after, op.owner, op.nodeId), nodeIn(before, op.owner, op.nodeId)].flatMap((n) =>
          n?.kind === 'instance' && Array.isArray(n.props.fields) ? (n.props.fields as Array<{ id?: unknown; label?: unknown }>) : []
        );
        const label = rows.find((r) => r?.id === op.itemId && typeof r.label === 'string' && r.label.trim())?.label as string | undefined;
        const question = label ? `the ${quoted(label.trim())} question` : 'a question';
        if (!op.source)
          return plain(
            op,
            `Gave ${question} in ${name(op.owner, op.nodeId)} on ${where(op.owner)} its own choices again`,
            linkTo(op.owner, op.nodeId)
          );
        if (!op.source.query)
          return plain(
            op,
            `Changed the choices of ${question} in ${name(op.owner, op.nodeId)} on ${where(op.owner)}`,
            linkTo(op.owner, op.nodeId)
          );
        return plain(
          op,
          `Offered the entries of ${quoted(collectionName(op.source.query.collectionId))} as the choices of ${question} in ${name(op.owner, op.nodeId)} on ${where(op.owner)}`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'node.setRepeatSource': {
        const key = `loop:${ownerKey(op.owner)}:${op.nodeId}`;
        const wasList = sourceBefore(key, () => {
          const wasNode = nodeIn(before, op.owner, op.nodeId);
          return wasNode?.kind === 'repeat' ? wasNode.list : undefined;
        });
        sources.set(key, op.source);
        if (onlyMessageChanged(wasList, op.source))
          return plain(
            op,
            `${listEmptyMessage((op.source as { empty?: unknown }).empty) ? 'Changed' : 'Removed'} what ${name(op.owner, op.nodeId)} on ${where(op.owner)} says when nothing matches`,
            linkTo(op.owner, op.nodeId)
          );
        if ('$entry' in op.source)
          return plain(op, `Changed which list ${name(op.owner, op.nodeId)} repeats on ${where(op.owner)}`, linkTo(op.owner, op.nodeId));
        return plain(op, `Changed which entries ${name(op.owner, op.nodeId)} shows on ${where(op.owner)}`, linkTo(op.owner, op.nodeId));
      }
      case 'instance.listInsert':
      case 'instance.listRemove':
      case 'instance.listMove': {
        const label = inSentence(propSchema(op.owner, op.nodeId, op.prop)?.label ?? op.prop);
        const what = (n: number) =>
          op.type === 'instance.listInsert'
            ? `Added ${items(n)} to the ${label}`
            : op.type === 'instance.listRemove'
              ? `Removed ${items(n)} from the ${label}`
              : `Reordered the ${label}`;
        return add(
          op,
          `${op.type}:${ownerKey(op.owner)}:${op.nodeId}:${op.prop}`,
          (_d, n) => `${what(n)} of ${name(op.owner, op.nodeId)} on ${where(op.owner)}`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'instance.editTable': {
        const label = inSentence(propSchema(op.owner, op.nodeId, op.prop)?.label ?? op.prop);
        // A cell or column name, a row or column added, removed or moved: each is counted.
        const count = (n: number, one: string) => (n === 1 ? `a ${one}` : `${n} ${one}s`);
        const what = (n: number) => {
          switch (op.action) {
            case 'setCell':
              return `Changed ${count(n, 'cell')} in the ${label}`;
            case 'renameColumn':
              return `Renamed ${count(n, 'column')} in the ${label}`;
            case 'insertRow':
              return `Added ${count(n, 'row')} to the ${label}`;
            case 'duplicateRow':
              return `Duplicated ${count(n, 'row')} in the ${label}`;
            case 'importRows':
              return op.mode === 'replace' ? `Replaced the rows of the ${label}` : `Added rows to the ${label}`;
            case 'pasteCells':
              return `Pasted cells into the ${label}`;
            case 'insertColumn':
              return `Added ${count(n, 'column')} to the ${label}`;
            case 'removeRow':
              return `Removed ${count(n, 'row')} from the ${label}`;
            case 'removeColumn':
              return `Removed ${count(n, 'column')} from the ${label}`;
            case 'moveRow':
              return `Reordered the rows of the ${label}`;
            case 'alignColumn':
              return `Aligned ${count(n, 'column')} of the ${label}`;
            case 'setRowKind':
              if (op.value === 'heading')
                return n === 1 ? `Made a row a group heading in the ${label}` : `Made ${n} rows group headings in the ${label}`;
              return n === 1
                ? `Made a group heading an ordinary row in the ${label}`
                : `Made ${n} group headings ordinary rows in the ${label}`;
            default:
              return `Reordered the columns of the ${label}`;
          }
        };
        // Adding rows and replacing them are told apart.
        return add(
          op,
          `${op.type}:${op.action}:${op.action === 'importRows' ? (op.mode ?? '') : op.action === 'setRowKind' ? String(op.value) : ''}:${ownerKey(op.owner)}:${op.nodeId}:${op.prop}`,
          (_d, n) => `${what(n)} of ${name(op.owner, op.nodeId)} on ${where(op.owner)}`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'token.set':
        if (op.scheme === 'dark')
          return plain(
            op,
            `${op.value === null ? 'Reset' : 'Changed'} the dark palette's ${quoted(tokenLabel(op.tokenId))}`,
            styleView(op.tokenId, 'dark')
          );
        return plain(
          op,
          `${op.value === null ? 'Reset' : 'Changed'} the site style ${quoted(tokenLabel(op.tokenId))}`,
          styleView(op.tokenId)
        );
      case 'token.setColorScheme':
        // Colors, in the dark palette the site now has.
        return plain(
          op,
          op.mode === 'single'
            ? 'Gave the site one color palette'
            : op.lightFromDark
              ? // Its own colors kept as the dark palette (#5771): what is new is the light one.
                `Kept the site's colors as its dark palette and made light colors from them${op.mode === 'toggle' ? ', with a Light/Dark switch in the header' : ''}`
              : `Gave the site a dark palette${op.mode === 'toggle' ? ' with a Light/Dark switch in the header' : " that follows the visitor's device"}${op.regenerate ? ', made afresh' : ''}`,
          view({
            kind: 'siteStyles',
            section: 'tok-color',
            ...(op.mode === 'single' || op.lightFromDark ? {} : { scheme: 'dark' as const })
          })
        );
      case 'token.setMotion': {
        // Said against the style as the run's earlier edits of it left it, so a change of the page transition alone says so.
        const was = motionSoFar ?? { entrance: 'none', speed: 'standard' };
        const fades = op.motion?.pageTransition === 'cross-fade';
        const turned = fades !== (was.pageTransition === 'cross-fade');
        const theme = themeMotion(after);
        motionSoFar = op.motion ? siteMotion({ motion: op.motion }) : theme;
        const sentence = !op.motion
          ? theme
            ? "Put the site's motion style back to its theme's default"
            : "Removed the site's motion style"
          : turned && op.motion.entrance === was.entrance && op.motion.speed === was.speed
            ? `Made the site's pages ${fades ? 'cross-fade into one another' : 'change at once'}`
            : `Set the site's default section entrance to ${op.motion.entrance === 'none' ? 'none' : MOTION_ENTRANCE_WORDS[op.motion.entrance]}, at a ${op.motion.speed} speed${fades ? ', with pages that cross-fade' : turned ? ', with pages that change at once' : ''}`;
        return plain(op, sentence, view({ kind: 'siteStyles', section: 'tok-motion' }));
      }
      case 'token.setFontDisplay':
        return plain(
          op,
          `Set how ${op.family} loads to ${quoted(FONT_DISPLAY_CHOICES[op.display ?? DEFAULT_FONT_DISPLAY].label.toLowerCase())}`,
          view({ kind: 'siteStyles', section: 'tok-basics' })
        );
      case 'token.setElementDefault': {
        const what = ELEMENT_DEFAULT_LABELS[op.tag] ?? op.tag;
        const fields = Object.entries(op.patch ?? {}).filter(([, v]) => v !== undefined);
        const names = fields.map(([f]) => ELEMENT_FIELD_LABELS[f as ElementDefaultField] ?? f).join(' and ');
        const sentence = !op.patch
          ? `Put ${what} back to the theme's look`
          : fields.length && fields.every(([, v]) => v === null)
            ? `Put the ${names} of ${what} back to the theme's`
            : `Set the site's default ${names || 'style'} for ${what}`;
        return plain(op, sentence, view({ kind: 'siteStyles', section: 'tok-elements' }));
      }
      case 'token.resetAll':
        return plain(op, 'Put the site styles back to the theme', view({ kind: 'siteStyles', section: 'tok-basics' }));
      case 'token.applyPreset':
        return plain(op, 'Applied site styles from a saved style or a tokens file', view({ kind: 'siteStyles', section: 'tok-basics' }));
      case 'token.applyColorScheme':
        return plain(op, `Used the ${quoted(op.name)} color scheme`, view({ kind: 'siteStyles', section: 'tok-basics' }));
      case 'token.create':
        return plain(
          op,
          `Added the site style ${quoted(op.label)}`,
          typeof res.tokenId === 'string' ? styleView(res.tokenId) : view({ kind: 'siteStyles', section: 'tok-custom' })
        );
      case 'token.rename':
        // A name is edited in the author's own styles, where only they are renamed.
        return plain(
          op,
          `Renamed the site style ${quoted(declaredTokens(before).find((t) => t.id === op.tokenId)?.label ?? op.tokenId)} to ${quoted(op.label)}`,
          view({ kind: 'siteStyles', section: 'tok-custom', tokenId: op.tokenId })
        );
      case 'token.remove':
        // Only the author's own styles are removed: their list is where it went.
        return plain(op, `Removed the site style ${quoted(tokenLabel(op.tokenId))}`, view({ kind: 'siteStyles', section: 'tok-custom' }));
      case 'token.replace':
        return plain(
          op,
          `Replaced the site style ${quoted(tokenLabel(op.tokenId))} with ${quoted(tokenLabel(op.withTokenId))}`,
          styleView(op.withTokenId)
        );
      // A preset is managed with the author's own styles.
      case 'stylePreset.create':
        return plain(op, `Added the style preset ${quoted(op.name)}`, view({ kind: 'siteStyles', section: 'tok-custom' }));
      case 'stylePreset.setStyle':
        return plain(
          op,
          `Changed ${inSentence(STYLE_PROPS.find((p) => p.id === op.property)?.label ?? op.property)} in the style preset ${quoted(presetLabel(op.presetId))}`,
          view({ kind: 'siteStyles', section: 'tok-custom' })
        );
      case 'stylePreset.rename':
        return plain(
          op,
          `Renamed the style preset ${quoted(before.tokens.stylePresets?.[op.presetId]?.name ?? op.presetId)} to ${quoted(op.name)}`,
          view({ kind: 'siteStyles', section: 'tok-custom' })
        );
      case 'stylePreset.remove':
        return plain(
          op,
          `Removed the style preset ${quoted(presetLabel(op.presetId))}`,
          view({ kind: 'siteStyles', section: 'tok-custom' })
        );
      case 'redirect.add':
      case 'redirect.update': {
        const from = typeof res.from === 'string' ? res.from : op.from;
        // Said as it was kept: the address as routes spell it, and nothing about whether anything is there yet.
        const target =
          op.pageId !== undefined
            ? quoted(after.pages[op.pageId]?.title ?? op.pageId)
            : op.entryId !== undefined
              ? quoted(findEntry(after, op.entryId)?.entry.title ?? findEntry(before, op.entryId)?.entry.title ?? op.entryId)
              : // A document, named or given by the address it has now.
                typeof res.assetId === 'string'
                ? quoted(after.assets.assets[res.assetId]?.name ?? res.assetId)
                : (res.to ?? op.to ?? '');
        const kind = res.temporary ? ' (temporary, 302)' : op.temporary === false ? ' (permanent, 301)' : '';
        return plain(
          op,
          `${op.type === 'redirect.add' ? 'Added a redirect from' : 'Changed the redirect from'} ${from} to ${target}${kind}`,
          redirects
        );
      }
      case 'redirect.remove':
        return plain(op, `Removed the redirect from ${typeof res.from === 'string' ? res.from : op.from}`, redirects);
      case 'shell.localize':
        return plain(op, `Gave the ${op.part} a version of its own for ${englishLanguageName(op.language)} pages`);
      case 'shell.unlocalize':
        return plain(op, `Removed the ${op.part}'s own version for ${englishLanguageName(op.language)} pages`);
      case 'site.update': {
        // One entry for Site details, linked to the first of its fields that changed, and one for each section of Site
        // settings the other fields are in, linked to it; a field with neither has its own.
        const render = (d: string[]) => `Changed the site ${d.length ? joinWords(d) : 'settings'}`;
        const fields = Object.keys(SITE_FIELDS).filter((f) => (op as Record<string, unknown>)[f] !== undefined);
        if (!fields.length) return add(op, 'site', render);
        return fields.forEach((f) => {
          // The pages take the publisher's details from its fields there.
          const details = f === 'reconnectDetails' ? 'identity' : f;
          if (isSiteDetailsField(details))
            return add(op, 'site:details', render, view({ kind: 'siteSettings', group: 'details', field: details }), SITE_FIELDS[f]);
          // Not-found wording is edited in the Not-found page section, the rest of the visitor text in Visitor text.
          const text = f === 'visitorText' ? (op as { visitorText?: { text?: Record<string, unknown> } }).visitorText?.text : undefined;
          const section =
            f === 'visitorText' && text && Object.keys(text).length && Object.keys(text).every(isNotFoundTextKey)
              ? 'site-not-found'
              : SITE_SECTIONS[f];
          add(
            op,
            `site:${section ?? ''}`,
            render,
            section ? view({ kind: 'siteSettings', group: siteSettingsGroupOf(section), section }) : {},
            SITE_FIELDS[f]
          );
        });
      }
      case 'storefront.customize':
        return plain(
          op,
          `Made the ${op.kind === 'product' ? 'Product' : 'Collection'} template the site’s own`,
          designLink(res.definitionId)
        );
      case 'component.create':
        return plain(op, `Created the component ${quoted(op.name.trim())}`, designLink(res.definitionId));
      case 'component.upsert':
        return plain(
          op,
          `${op.definitionId === undefined ? 'Built' : 'Rebuilt'} the component ${quoted(op.name.trim())}`,
          designLink(res.definitionId ?? op.definitionId)
        );
      case 'component.createFromNode':
        return plain(
          op,
          `Made ${name(op.owner, op.nodeId)} on ${where(op.owner)} into the reusable component ${quoted(op.name)}`,
          linkTo(op.owner, res.nodeId ?? op.nodeId)
        );
      case 'component.makeUnique':
        return plain(
          op,
          `Made ${name(op.owner, op.nodeId)} on ${where(op.owner)} a separate copy`,
          linkTo(op.owner, res.nodeId ?? op.nodeId)
        );
      case 'instance.swapComponent': {
        // The design it showed just before this change, which an earlier swap in the run may have chosen.
        const was = nodeIn(before, op.owner, op.nodeId);
        const from = typeof res.from === 'string' ? res.from : was ? displayName(before, was) : name(op.owner, op.nodeId);
        const to =
          typeof res.definitionId === 'string'
            ? componentName(res.definitionId)
            : op.definitionId
              ? componentName(op.definitionId)
              : (catalogueComponent(after, op.componentId ?? '')?.name ?? 'another design');
        const lost = Array.isArray(res.dropped) ? res.dropped.filter((d): d is string => typeof d === 'string') : [];
        return plain(
          op,
          `Changed ${from} on ${where(op.owner)} to ${quoted(to)}${lost.length ? `, dropping ${joinWords(lost.map(quoted))}` : ''}`,
          linkTo(op.owner, op.nodeId)
        );
      }
      case 'component.detachInstance':
        return plain(
          op,
          `Detached ${typeof res.label === 'string' ? res.label : name(op.owner, op.nodeId)} on ${where(op.owner)} into its own elements`,
          linkTo(op.owner, res.nodeId ?? op.nodeId)
        );
      case 'component.duplicate':
        return plain(
          op,
          `Copied the ${quoted(componentName(op.definitionId))} component as ${quoted(op.name)}`,
          designLink(res.definitionId)
        );
      case 'component.rename':
        return plain(
          op,
          `Renamed the ${quoted(before.components[op.definitionId]?.name ?? 'component')} component to ${quoted(op.name)}`,
          designLink(op.definitionId)
        );
      case 'component.setInsertAs': {
        const name = quoted(before.components[op.definitionId]?.name ?? 'component');
        return plain(
          op,
          op.insertAs === null
            ? `Let the editor choose where the ${name} component is inserted`
            : `Set the ${name} component to insert as ${op.insertAs === 'section' ? 'a page section' : 'a subcomponent'}`,
          designLink(op.definitionId)
        );
      }
      case 'component.fork': {
        const copy = typeof res.definitionId === 'string' ? res.definitionId : op.definitionId;
        const original = quoted(before.components[op.definitionId]?.name ?? componentName(op.definitionId));
        // A project's own component is already its own: forking all of it copies nothing.
        if (copy === op.definitionId) return plain(op, `Kept the ${original} component as it was: it is already the project's own`);
        // The copy is named, and linked while it is still in the site, with how many of the original's placements it took
        // when it was made.
        const counts = (results[i] ?? {}) as { moved?: unknown; of?: unknown };
        const took = typeof counts.moved === 'number' ? counts.moved : instancesOf(after, copy).length;
        const had = typeof counts.of === 'number' ? counts.of : instancesOf(before, op.definitionId).length;
        const share =
          took >= had
            ? took === 1
              ? 'its one placement'
              : `all ${took} of its placements`
            : `${took === 1 ? 'one' : took} of its ${had} placements`;
        return plain(
          op,
          `Copied the ${original} component into the project as ${quoted(componentName(copy))}, for ${share}`,
          after.components[copy] ? { owner: { kind: 'component', id: copy }, definitionId: copy } : {}
        );
      }
      case 'component.convertToCode':
        return plain(
          op,
          `Converted ${name(op.owner, op.nodeId)} on ${where(op.owner)} to a code component`,
          linkTo(op.owner, res.nodeId ?? op.nodeId)
        );
      case 'component.createCode':
        return plain(op, `Created the code component ${quoted(op.name)}`, designLink(res.definitionId));
      case 'component.updateSource': {
        const renamed = op.renames?.length
          ? ` and renamed ${joinWords(op.renames.map((r) => `${quoted(r.from)} to ${quoted(r.to)}`))}`
          : '';
        return plain(
          op,
          `Updated the code of the ${quoted(componentName(op.definitionId))} component${renamed}`,
          designLink(op.definitionId)
        );
      }
      case 'component.remove':
        return plain(op, `Removed the ${quoted(before.components[op.definitionId]?.name ?? 'component')} component`);
      case 'component.import': {
        const what = quoted(res.definitionId ? componentName(res.definitionId) : 'component');
        // A saved component an AI run inserted (#1970) is said where it went, linked to the placement.
        const nodeId = typeof res.nodeId === 'string' ? res.nodeId : undefined;
        const page = nodeId ? Object.values(after.pages).find((p) => Object.hasOwn(p.nodes, nodeId)) : undefined;
        if (page && nodeId)
          return plain(
            op,
            `Inserted the ${what} component from your library on ${where({ kind: 'page', id: page.id })}`,
            linkTo({ kind: 'page', id: page.id }, nodeId)
          );
        return plain(op, `Imported the ${what} component`, designLink(res.definitionId));
      }
      case 'component.setPropSchema':
      case 'component.removePropSchema': {
        const had = before.components[op.definitionId]?.properties[op.prop];
        const label =
          (op.type === 'component.setPropSchema' ? (op.schema.label as string | undefined) : undefined) ?? had?.label ?? op.prop;
        const how = op.type === 'component.removePropSchema' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the property ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'component.orderProperties':
        return plain(
          op,
          `Reordered the properties of the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      case 'component.setPropDefault': {
        const label = before.components[op.definitionId]?.properties[op.prop]?.label ?? op.prop;
        return plain(
          op,
          `Changed the default ${quoted(label)} of the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'component.setPart':
      case 'component.removePart': {
        const had = before.components[op.definitionId]?.parts[op.partId];
        const label = op.type === 'component.setPart' ? op.label : (had?.label ?? op.partId);
        const how = op.type === 'component.removePart' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the part ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          linkTo({ kind: 'component', id: op.definitionId }, op.type === 'component.setPart' ? op.nodeId : undefined)
        );
      }
      case 'component.setPartVariable':
      case 'component.removePartVariable': {
        const had = Object.values(before.components[op.definitionId]?.parts ?? {}).find((p) =>
          Object.hasOwn(p.variables ?? {}, op.variable)
        );
        const label = op.type === 'component.setPartVariable' ? op.declaration.label : (had?.variables?.[op.variable].label ?? op.variable);
        const how = op.type === 'component.removePartVariable' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the layout control ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'component.setVariant':
      case 'component.removeVariant': {
        const axes = before.components[op.definitionId]?.variantAxes ?? {};
        const had = Object.values(axes).find((a) => Object.hasOwn(a.options, op.variant))?.options[op.variant];
        const label = op.type === 'component.setVariant' ? op.label : (had?.label ?? op.variant);
        const how = op.type === 'component.removeVariant' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the option ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'component.setState':
      case 'component.removeState': {
        const had = before.components[op.definitionId]?.state?.[op.state];
        const label = (op.type === 'component.setState' ? op.schema.label : undefined) || had?.label || op.state;
        const how = op.type === 'component.removeState' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the UI state ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'node.setStateAction':
        return plain(
          op,
          `${op.action ? 'Set' : 'Cleared'} what ${name(op.owner, op.nodeId)} does to UI state in ${where(op.owner)}`,
          linkTo(op.owner, op.nodeId)
        );
      case 'component.setSlot':
      case 'component.removeSlot': {
        const had = before.components[op.definitionId]?.slots?.[op.slot];
        const label = op.type === 'component.setSlot' ? op.label : (had?.label ?? op.slot);
        const how = op.type === 'component.removeSlot' ? 'Removed' : had ? 'Changed' : 'Added';
        return plain(
          op,
          `${how} the content area ${quoted(label)} ${how === 'Removed' ? 'from' : 'of'} the ${quoted(componentName(op.definitionId))} component`,
          designLink(op.definitionId)
        );
      }
      case 'component.containerToSlot': {
        const kept =
          op.keep === 'placements'
            ? ', moving what it held into each placement'
            : op.keep === 'fallback'
              ? ', keeping what it held as what the slot shows while it is empty'
              : '';
        return plain(
          op,
          `Turned ${name({ kind: 'component', id: op.definitionId }, op.nodeId)} into the content area ${quoted(op.label)} of the ${quoted(componentName(op.definitionId))} component${kept}`,
          linkTo({ kind: 'component', id: op.definitionId }, res.nodeId)
        );
      }
      case 'theme.applyVariation': {
        if (op.variationId === null)
          return plain(
            op,
            `Put the site's styles back to the ${quoted(findTheme(after.site.themeId)?.name ?? after.site.themeId)} theme's own look`
          );
        const v = findTheme(after.site.themeId)?.styleVariations?.find((x) => x.id === op.variationId);
        return plain(op, `Applied the ${quoted(v?.name ?? op.variationId)} style variation`);
      }
      case 'pattern.insert': {
        const p = findTheme(op.packId ?? after.site.themeId)?.patterns?.find((x) => x.id === op.patternId);
        return plain(op, `Added the ${quoted(p?.name ?? op.patternId)} pattern`);
      }
      case 'theme.apply': {
        let theme = op.themeId;
        try {
          theme = getTheme(op.themeId).name;
        } catch {
          /* an unknown theme keeps its ID */
        }
        return plain(op, `Applied the ${quoted(theme)} theme`);
      }
      case 'theme.refresh': {
        // The components it updated, by name: one the request needed, or every one Project health could.
        const updated = (results[i] as { updated?: unknown } | undefined)?.updated;
        // A newer release of the site's theme, taken whole (#5353): said by its version, however many components moved.
        if (op.release) {
          const n = Array.isArray(updated) ? updated.length : 0;
          const theme = findTheme(after.site.themeId)?.name ?? 'its theme';
          return plain(op, `Updated the site to ${theme} ${op.release.to.version}${n ? `, with ${n} component${n === 1 ? '' : 's'}` : ''}`);
        }
        const names = Array.isArray(updated)
          ? updated.filter((id): id is string => typeof id === 'string').map((id) => quoted(componentName(id)))
          : [];
        if (!names.length) return plain(op, 'Updated components to the latest theme version');
        if (names.length > 3) return plain(op, `Updated ${names.length} components to the theme's newer version`);
        const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
        return plain(op, `Updated the ${list} component${names.length === 1 ? '' : 's'} to the theme's newer version`);
      }
      case 'asset.add': {
        // A library font lands as one file per script: one line for the family, naming the scripts it came in.
        if (op.asset.kind === 'font') {
          const script = fontScript(op.asset.originalName);
          const name = quoted(op.asset.name);
          const order = (label: string) => FONT_SCRIPTS.findIndex(([, l]) => l === label);
          // One family face: its name, its package and its weight and style, so two fonts sharing a name stay apart.
          const face = `${op.asset.name}|${op.asset.fontSource?.package ?? ''}|${op.asset.font?.weight ?? ''}|${op.asset.font?.style ?? ''}`;
          return add(
            op,
            `font:${face}`,
            (scripts) =>
              `Added the font ${name} to the library${scripts.length > 1 ? ` (${joinWords([...scripts].sort((a, b) => order(a) - order(b)))})` : ''}`,
            view({ kind: 'assets', assetId: op.asset.id }),
            script
          );
        }
        return plain(op, `Added the image ${quoted(op.asset.name)} to the library`, view({ kind: 'assets', assetId: op.asset.id }));
      }
      case 'asset.update':
        return plain(
          op,
          `Changed the details of ${quoted(assetName(op.assetId))} in the library`,
          view({ kind: 'assets', assetId: op.assetId })
        );
      case 'asset.remove':
        return plain(op, `Removed ${quoted(assetName(op.assetId))} from the library`, view({ kind: 'assets' }));
      case 'asset.replace': {
        // Uses whose alt text was the author's own, or went with no suggestion to replace it, are worth a look: those
        // the run has not changed or removed since.
        const review = (results[i] as { altReview?: unknown } | undefined)?.altReview;
        const n = Array.isArray(review) ? altStillToCheck(after, op.withAssetId, review as AltReview[]).length : 0;
        const check = n ? `; check the alt text in ${n === 1 ? 'one place' : `${n} places`}` : '';
        const where = op.uses
          ? `in ${op.uses.length === 1 ? 'one chosen place' : `${op.uses.length} chosen places`}`
          : 'wherever it was used';
        return plain(
          op,
          `Replaced ${quoted(assetName(op.assetId))} with ${quoted(assetName(op.withAssetId))} ${where}${check}`,
          view({ kind: 'assets', assetId: op.withAssetId })
        );
      }
      case 'asset.relink':
        return plain(op, `Gave ${quoted(assetName(op.assetId))} a new image file`, view({ kind: 'assets', assetId: op.assetId }));
      case 'asset.edit':
        return plain(
          op,
          op.edit
            ? `Cropped or turned ${quoted(assetName(op.assetId))}`
            : `Showed ${quoted(assetName(op.assetId))} as it was before it was cropped or turned`,
          view({ kind: 'assets', assetId: op.assetId })
        );
      case 'asset.convert':
        return plain(
          op,
          `Converted ${quoted(assetName(op.assetId))} to ${op.mime === 'image/avif' ? 'AVIF' : 'WebP'}`,
          view({ kind: 'assets', assetId: op.assetId })
        );
      case 'asset.fillAlt':
        return plain(
          op,
          `Gave ${quoted(assetName(op.assetId))} alt text written with AI, and filled its uses that had none`,
          view({ kind: 'assets', assetId: op.assetId })
        );
      case 'collection.create':
        return plain(
          op,
          `Added the ${quoted(after.collections[op.collectionId]?.settings.name ?? op.collectionId)} collection`,
          collectionLink(op.collectionId)
        );
      case 'collection.update':
        // Starting the index layout is the first step of editing it, and goes to it.
        if (op.archiveTemplate === 'start')
          return plain(
            op,
            `Started the ${quoted(collectionName(op.collectionId))} index layout`,
            linkTo({ kind: 'archive', id: op.collectionId })
          );
        // A change of the index's ready-made layout alone says which one the index now shows, while it shows one.
        if (
          op.archivePreset !== undefined &&
          Object.entries(op).every(
            ([key, value]) => value === undefined || key === 'type' || key === 'collectionId' || key === 'archivePreset'
          )
        ) {
          const now = after.collections[op.collectionId]?.settings;
          if (now && !now.archiveTemplate)
            return plain(
              op,
              `Laid out the ${quoted(collectionName(op.collectionId))} index as ${ARCHIVE_LAYOUT_OPTIONS[resolveArchivePreset(now).layout].label}`,
              collectionLink(op.collectionId)
            );
        }
        return plain(
          op,
          `Changed the settings of the ${quoted(collectionName(op.collectionId))} collection`,
          collectionLink(op.collectionId)
        );
      case 'collection.remove':
        return plain(
          op,
          `Deleted the ${quoted(before.collections[op.collectionId]?.settings.name ?? op.collectionId)} collection and its entries`
        );
      case 'collection.createTerm':
        return plain(
          op,
          `Added ${quoted(op.label.trim())} to the ${termGrouping(op.collectionId, op.taxonomyId)}`,
          collectionLink(op.collectionId)
        );
      case 'collection.renameTerm':
        // Its name kept, only its ID (and so its archive's address) changed (#2820).
        if (
          op.label.trim() === termLabel(op.collectionId, op.taxonomyId, op.termId) &&
          op.newTermId !== undefined &&
          op.newTermId !== op.termId
        )
          return plain(
            op,
            `Changed the ID of ${quoted(op.label.trim())} in the ${termGrouping(op.collectionId, op.taxonomyId)} to ${quoted(op.newTermId)}, which its archive's address ends in`,
            collectionLink(op.collectionId)
          );
        return plain(
          op,
          `Renamed ${quoted(termLabel(op.collectionId, op.taxonomyId, op.termId))} to ${quoted(op.label.trim())} in the ${termGrouping(op.collectionId, op.taxonomyId)}`,
          collectionLink(op.collectionId)
        );
      case 'collection.removeTerm':
        return plain(
          op,
          `Deleted ${quoted(termLabel(op.collectionId, op.taxonomyId, op.termId))} from the ${termGrouping(op.collectionId, op.taxonomyId)}`,
          collectionLink(op.collectionId)
        );
      case 'entry.create':
        return plain(
          op,
          `Added the entry ${quoted(op.title)} to ${quoted(collectionName(op.collectionId))}`,
          entryLink(op.collectionId, res.entryId ?? op.entryId)
        );
      case 'entry.update': {
        // A new slug is said, with the address the run left it at: a rename moves one no export delivered with its
        // title (#6936). Only its own slug: a collection that moved takes every entry along, and says so itself.
        const own = (s: ProjectState) => {
          const c = Object.hasOwn(s.collections, op.collectionId) ? s.collections[op.collectionId] : undefined;
          const e = c && Object.hasOwn(c.entries, op.entryId) ? c.entries[op.entryId] : undefined;
          return c && e ? { c, e } : undefined;
        };
        const was = own(before)?.e.slug;
        const now = own(after);
        const to = now && was !== undefined && now.e.slug !== was ? entryRoute(now.c, now.e) : undefined;
        const label = `Changed the entry ${quoted(entryTitle(op.collectionId, op.entryId))}`;
        return plain(op, to !== undefined ? `${label} and moved it to ${to}` : label, entryLink(op.collectionId, op.entryId));
      }
      case 'entry.reorder':
        return plain(op, `Reordered the entries of ${quoted(collectionName(op.collectionId))}`, collectionLink(op.collectionId));
      case 'entry.remove':
        return plain(
          op,
          `Deleted the entry ${quoted(before.collections[op.collectionId]?.entries[op.entryId]?.title ?? op.entryId)}`,
          collectionLink(op.collectionId)
        );
      case 'brief.update':
        // Never what it says: the brief is the author's own.
        // Linked to the field it changed, in Site settings' Project group (#2897): the notes, else the summary.
        return plain(
          op,
          'Changed the project brief',
          view({ kind: 'brief', field: op.notes !== undefined && op.description === undefined ? 'notes' : 'description' })
        );
      case 'handover.update':
        // Never sent by a run: the session refuses it from one.
        return plain(op, 'Changed the handover note', view({ kind: 'brief', field: 'handover' }));
      case 'health.setRule':
        // Never sent by a run either: the session refuses it from one.
        return plain(op, 'Changed a Project health check');
      // Never sent by a run either: the session refuses each from one.
      case 'wordpressMigration.record':
        return plain(op, 'Recorded what the WordPress import found');
      case 'wordpressMigration.manage':
        return plain(
          op,
          op.action === 'dismiss'
            ? 'Dismissed the WordPress migration scorecard'
            : op.action === 'restore'
              ? 'Showed the WordPress migration scorecard again'
              : 'Cleared the WordPress migration record'
        );
      case 'wordpressMigration.resolve':
        return plain(op, op.resolved ? 'Marked a WordPress migration item as resolved' : 'Put a WordPress migration item back to do');
      // The to-do list (#1928): each task by its title, linked to Notes & tasks, where the list is.
      case 'task.add':
        return add(
          op,
          `task:add:${op.taskId}`,
          () => `Added task ${quoted(cutTitle(op.title))}${op.queued ? ' to Up next for AI' : ''}`,
          TASKS_LINK
        );
      // Ticked off and opened again, or a note cleared and rewritten, in one run: the card says where the task ended up.
      case 'task.setDone':
        return add(
          op,
          `task:done:${op.taskId}`,
          () => `${lastOp('task.setDone', op.taskId)?.done ? 'Ticked off' : 'Reopened'} task ${quoted(cutTitle(taskTitle(op.taskId)))}`,
          TASKS_LINK
        );
      // Lined up for the AI or taken back to To do (#4032), with the move to the end of the queue: where it ended up.
      case 'task.update':
        if (queueOnly(op))
          return add(
            op,
            `task:queue:${op.taskId}`,
            () =>
              projectTasks(after).find((t) => t.id === op.taskId)?.queued
                ? `Lined up task ${quoted(cutTitle(taskTitle(op.taskId)))} for AI`
                : `Took task ${quoted(cutTitle(taskTitle(op.taskId)))} out of Up next for AI`,
            TASKS_LINK
          );
        return add(
          op,
          `task:update:${op.taskId}`,
          () => {
            const last = ops.findLast(
              (o): o is Extract<EditOperation, { type: 'task.update' }> =>
                o.type === 'task.update' && o.taskId === op.taskId && !queueOnly(o)
            )!;
            return `${last.title === undefined && last.target === undefined ? (last.note ? 'Changed the note on' : 'Removed the note from') : 'Changed'} task ${quoted(cutTitle(taskTitle(op.taskId)))}`;
          },
          TASKS_LINK
        );
      case 'task.remove':
        return add(op, `task:remove:${op.taskId}`, () => `Removed task ${quoted(cutTitle(taskTitle(op.taskId)))}`, TASKS_LINK);
      case 'task.move':
        // A run moves a task only as it lines it up for the AI: one change with that.
        if (ops.some((o) => o.type === 'task.update' && o.taskId === op.taskId && o.queued !== undefined))
          return add(op, `task:queue:${op.taskId}`, () => `Lined up task ${quoted(cutTitle(taskTitle(op.taskId)))} for AI`, TASKS_LINK);
        return plain(op, 'Changed the project’s to-do list', TASKS_LINK);
      case 'task.clearCompleted':
        // Never sent by a run (update_project_tasks never composes it), and never what a task says.
        return plain(op, 'Changed the project’s to-do list', TASKS_LINK);
      // Never sent by a run yet (the assistant has no author tools): each author by name (#4325).
      case 'author.create':
        return plain(op, `Added the author ${quoted(op.name.trim())}`);
      case 'author.update':
        return plain(op, `Changed the author ${quoted(before.authors?.authors[op.authorId]?.name ?? op.name?.trim() ?? op.authorId)}`);
      case 'author.remove':
        return plain(op, `Removed the author ${quoted(before.authors?.authors[op.authorId]?.name ?? op.authorId)}`);
      case 'source.upsert':
        return plain(op, `Changed the external source ${quoted(op.name)}`);
      case 'source.remove':
        return plain(op, `Deleted the external source ${quoted(before.sources?.[op.sourceId]?.name ?? op.sourceId)}`);
      // Never sent by a run: the session refuses them from one.
      case 'shopify.connect':
        return plain(op, 'Connected the site to a Shopify store');
      case 'shopify.disconnect':
        return plain(op, 'Disconnected the site from its Shopify store');
      case 'shopify.remapBinding':
        return plain(op, `Chose the ${op.to.kind} “${op.to.handle}” from the connected Shopify store`);
      default: {
        // Every operation type has a sentence; a new one fails the type check here until it gets one.
        const unknown: never = op;
        return plain(unknown, 'Made a change');
      }
    }
  });
  return [...drafts.values()].map((d) => ({ label: d.render(d.details, d.count), ...d.link, operations: [...d.operations] }));
}

// ---------------------------------------------------------------------------
// Checks: the final result of each check the run made, said once
// ---------------------------------------------------------------------------

/** A preset width the run measures pages at, by name (VIEWPORT_PRESETS): Wide desktop is 1920px (#4844). */
export type Viewport = ViewportPreset;
/** A preset width in the words a check says it in: "at wide desktop width". */
export const viewportWords = (viewport: unknown): string => (viewport === 'wide' ? 'wide desktop' : String(viewport));

/** What the preview bridge reports about the page's images (see runtime/bridge/layout.js). */
interface ImageSummary {
  total: number;
  loaded: number;
  failed: number;
  unverified: number;
  failedFiles?: string[];
}

interface InspectionContent {
  pageId?: string;
  viewport?: string;
  /** On a site with a dark palette, the palette measured (#2001). */
  scheme?: unknown;
  report?: {
    issues?: Array<{ kind: string; message?: string }>;
    images?: ImageSummary;
    documentWidth?: number;
    viewportWidth?: number;
    checks?: Partial<InspectionChecks>;
    runtimeErrors?: unknown[];
  };
}

/** How each readability check's failures read on the result card, one and many. */
const READABILITY_ROWS: Array<[keyof InspectionChecks, string, string]> = [
  ['contrast', 'text with low contrast', 'text elements with low contrast'],
  ['overlaps', 'overlapping boxes', 'overlapping boxes'],
  ['clippedText', 'text cut off by its box', 'boxes that cut off text'],
  // Said for a site owner: what a tap target under 44px is like to use.
  ['tapTargets', 'a link or button too small to tap easily', 'links or buttons too small to tap easily']
];

/**
 * The readability checks (contrast, overlaps, cut-off text, tap targets) as at most two rows: what failed, and what
 * could not be measured without pixels; or one pass once every check that applies measured something. Reports
 * from before these checks have none.
 */
function readabilityChecks(checks: Partial<InspectionChecks> | undefined, at: string): ChatCheck[] {
  if (!checks || typeof checks !== 'object') return [];
  const count = (c: CheckCount | undefined, k: 'checked' | 'failed' | 'unverified') => (c && typeof c[k] === 'number' ? c[k] : 0);
  const failed = READABILITY_ROWS.flatMap(([key, one, many]) => {
    const n = count(checks[key], 'failed');
    return n ? [n === 1 ? one : `${n} ${many}`] : [];
  });
  const out: ChatCheck[] = [];
  if (failed.length) out.push({ status: 'issue', text: `Found ${joinWords(failed)} ${at}.` });
  const unverified = count(checks.contrast, 'unverified');
  if (unverified)
    out.push({
      status: 'unverified',
      text: `Couldn't confirm the contrast of ${unverified === 1 ? 'text' : `${unverified} text elements`} over images or mixed backgrounds ${at}.`
    });
  // A page too large (or odd) to measure in full is never vouched for.
  if (READABILITY_ROWS.some(([key]) => checks[key]?.incomplete))
    out.push({ status: 'unverified', text: `Couldn't check all of the page's readability ${at}.` });
  if (!out.length && READABILITY_ROWS.some(([key]) => count(checks[key], 'checked') > 0)) {
    const applied = READABILITY_ROWS.filter(([key]) => checks[key] && !checks[key]!.skipped).map(
      ([key]) => ({ contrast: 'text contrast', overlaps: 'overlaps', clippedText: 'cut-off text', tapTargets: 'tap targets' })[key]
    );
    out.push({ status: 'pass', text: `No problems with ${joinWords(applied)} ${at}.` });
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The layout and image checks for one inspection of one page at one width. */
/** Which palette a check measured, said on its card row: nothing on a site with one palette. */
const inScheme = (scheme: unknown) => (scheme === 'light' || scheme === 'dark' ? ` in ${scheme} mode` : '');

/** The palette a check is filed under: a site with one palette has only the light one. */
const schemeOf = (content: unknown): 'light' | 'dark' => ((content as { scheme?: unknown } | null)?.scheme === 'dark' ? 'dark' : 'light');

export function inspectionChecks(ok: boolean, content: unknown, onPage = ''): ChatCheck[] {
  const c = (content ?? {}) as InspectionContent;
  const at = `at ${c.viewport ? viewportWords(c.viewport) : 'that'} width${onPage}${inScheme(c.scheme)}`;
  if (!ok || !c.report) return [{ status: 'unverified', text: `Couldn't check the layout ${at}.` }];
  const issues = c.report.issues ?? [];
  const kinds = new Set(issues.map((i) => i.kind));
  // The widths are measured whatever the issue list kept: a capped list cannot turn overflow into a pass.
  const { documentWidth, viewportWidth } = c.report;
  const wide = typeof documentWidth === 'number' && typeof viewportWidth === 'number' && documentWidth > viewportWidth + 1;
  const out: ChatCheck[] = [
    wide || kinds.has('horizontal-overflow') || kinds.has('element-overflow')
      ? { status: 'issue', text: `Content is wider than the screen ${at}.` }
      : kinds.has('text-overflow')
        ? { status: 'issue', text: `Some text overflows its box ${at}.` }
        : { status: 'pass', text: `Fits the screen ${at}.` }
  ];
  // Older bridges report only broken images, as issues; newer ones count every image.
  const images: ImageSummary = c.report.images ?? {
    total: 0,
    loaded: 0,
    failed: issues.filter((i) => i.kind === 'broken-image').length,
    unverified: 0
  };
  const files = (images.failedFiles ?? []).slice(0, 3);
  if (images.failed > 0) {
    const more = images.unverified ? ` ${plural(images.unverified, 'other')} could not be checked.` : '';
    out.push({
      status: 'issue',
      text: `${images.failed === 1 ? 'An image' : `${images.failed} images`} failed to load ${at}${files.length ? ` (${files.join(', ')})` : ''}.${more}`
    });
  } else if (images.unverified > 0) {
    out.push({
      status: 'unverified',
      text: `Couldn't confirm that ${images.unverified === 1 ? 'an image' : `${images.unverified} images`} loaded ${at}.`
    });
  } else if (images.total > 0) {
    out.push({ status: 'pass', text: images.total === 1 ? `The image loads ${at}.` : `All ${images.total} images load ${at}.` });
  }
  // A script that failed in the page is a problem whatever the layout measured.
  const errors = Array.isArray(c.report.runtimeErrors) ? c.report.runtimeErrors.map(String).filter((e) => e.trim()) : [];
  if (errors.length) {
    const first = errors[0].trim().replace(/\.$/, '');
    out.push({
      status: 'issue',
      text: `Found ${errors.length === 1 ? 'a script error' : `${errors.length} script errors`} ${at} (${first.length > 120 ? `${first.slice(0, 119)}…` : first}).`
    });
  }
  out.push(...readabilityChecks(c.report.checks, at));
  return out;
}

/**
 * The pages an edit can change the look of: the page it is on, or every page for what they share (header,
 * footer, components, site styles and settings, the theme, the image library). A new page changes no other.
 */
export function pagesTouched(ops: EditOperation[], state?: ProjectState): Set<string> | 'all' {
  const pages = new Set<string>();
  for (const op of ops) {
    if (op.type === 'node.copy' || op.type === 'node.paste') {
      // The copy lands in toOwner; the original stays as it was.
      if (op.toOwner.kind !== 'page') return 'all';
      pages.add(op.toOwner.id);
    } else if ('owner' in op) {
      if (op.owner.kind !== 'page') return 'all';
      pages.add(op.owner.id);
    } else if (op.type === 'page.create') {
      // A new page's menu links show on other pages.
      if (op.addToNavigation || op.addToFooter) return 'all';
    } else if (op.type === 'page.setHeaderMenu') {
      // The header is on every page.
      return 'all';
    } else if (op.type === 'page.setHome') {
      // Header and footer links change destination on every page, and a page can be styled by where its links go.
      return 'all';
    } else if (op.type === 'page.update' && op.route !== undefined) {
      // A new address moves the pages inside the page too, and changes where links to them lead on every page.
      return 'all';
    } else if (
      op.type === 'page.remove' ||
      (op.type === 'page.update' && (op.title !== undefined || op.description !== undefined || op.socialImage !== undefined))
    ) {
      // Page lists elsewhere show a page's title, description and sharing image, and drop its card when it goes.
      return 'all';
    } else if (op.type === 'page.duplicate') {
      // A copy is an ordinary page: no other page lists it.
    } else if (op.type === 'page.update') pages.add(op.pageId);
    else if (op.type === 'page.reorder') {
      // A header menu that follows the pages moves with them, on every page.
      if (state?.site.headerMenuOrder === 'follow') return 'all';
    } else return 'all';
  }
  return pages;
}

/**
 * The address a refused check asked for, from its key (`?` and the raw arguments), when the target was no page of
 * the project (an entry's page, or a mistyped address). Only that refusal says its width and no page: arguments
 * refused before the target was looked up are never read as an address, and neither is an ID.
 */
function askedAddress(key: string, content: unknown): string | undefined {
  if (!(content as InspectionContent | null)?.viewport) return undefined;
  let asked: unknown;
  try {
    asked = (JSON.parse(key.slice(1)) as { pageId?: unknown } | null)?.pageId;
  } catch {
    return undefined;
  }
  // A URL, with a scheme or without one (`//host/`), is not an address of this site.
  if (typeof asked !== 'string' || !asked.includes('/') || asked.includes('://') || asked.trim().startsWith('//')) return undefined;
  const route = normalizeRoute(asked);
  return route.length <= 200 ? route : undefined;
}

/**
 * Inspections made during a run, keyed by page and width: a later check of the same page at the same width
 * replaces the earlier one, so the card shows each check's final state once. A check made before a later edit
 * to its page no longer describes the final page, so it is reported as not confirmed.
 */
export class InspectionLog {
  /** `report`: the measurement as the preview gave it, before it was cut to fit a tool result. */
  /** `good`: the last measurement that ran, kept while a later check of the unchanged page could not run. */
  private latest = new Map<
    string,
    { pageId: string; viewport: string; ok: boolean; content: unknown; report?: unknown; stale: boolean; good?: { report?: unknown } }
  >();
  /**
   * Component checks (inspect_component), by component and sample, each window of cases kept by its offset;
   * `pageId`: the page of the placement whose content was the sample.
   */
  private components = new Map<string, { windows: Map<number, { ok: boolean; content: unknown; stale: boolean }>; pageId?: string }>();

  /**
   * `narrowed`: a check of chosen elements (inspect_layout with refs). It never says how the page fared, so it
   * changes no row: an earlier whole-page check stays as it was, before later changes included.
   */
  record(pageId: string, viewport: string, ok: boolean, content: unknown, report?: unknown, narrowed = false) {
    if (narrowed) return;
    // Each palette is its own check: a page that passes in light colors may not in dark ones (#2001).
    const key = `${pageId}\n${viewport}\n${schemeOf(content)}`;
    // A check that could not run says nothing new about a page that has not changed since it was measured: the card
    // shows it could not run, and the measurement before it still stands for the application's own check.
    const known = this.latest.get(key);
    const good = ok || !known || known.stale ? undefined : known.ok ? { report: known.report } : known.good;
    // Setting an existing key keeps the order of first inspection while the result is the latest one.
    this.latest.set(key, { pageId, viewport, ok, content, report, stale: false, ...(good ? { good } : {}) });
  }

  /**
   * The latest measurement of a page at a width that ran, while no later edit has changed the page; else whether the
   * latest check could not run.
   */
  fresh(pageId: string, viewport: string, scheme: 'light' | 'dark' = 'light'): { ok: boolean; report?: unknown } | undefined {
    const e = this.latest.get(`${pageId}\n${viewport}\n${scheme}`);
    if (!e || e.stale) return undefined;
    return e.ok ? { ok: true, report: e.report } : e.good ? { ok: true, report: e.good.report } : { ok: false };
  }

  /** A check of one component on its own; `key` names the component and its sample, `offset` the window of its cases. */
  recordComponent(key: string, offset: number, ok: boolean, content: unknown) {
    const owner = (content as { placement?: { owner?: { kind?: unknown; id?: unknown } } } | null)?.placement?.owner;
    let e = this.components.get(key);
    if (!e)
      this.components.set(
        key,
        (e = { windows: new Map(), ...(owner?.kind === 'page' && typeof owner.id === 'string' ? { pageId: owner.id } : {}) })
      );
    e.windows.set(offset, { ok, content, stale: false });
    // A sweep that now has fewer cases (a variant removed) leaves no window past its end.
    const total = ok ? sweepTotal(offset, content) : undefined;
    if (total !== undefined) for (const at of [...e.windows.keys()]) if (at > offset && at >= total) e.windows.delete(at);
  }

  /**
   * An edit landed on these pages (or on what every page shares) after their checks ran. `samples`: the pages whose
   * content component checks sampled that it reached, when that differs from what it changed of how pages look.
   */
  invalidate(pages: Set<string> | 'all', samples: Set<string> | 'all' = pages) {
    for (const e of this.latest.values()) if (pages === 'all' || pages.has(e.pageId)) e.stale = true;
    // A component's design, the site's styles and the theme reach every page; an edit of one page's content reaches
    // only a check whose sample was a placement on it.
    for (const e of this.components.values())
      if (samples === 'all' || (e.pageId && samples.has(e.pageId))) for (const w of e.windows.values()) w.stale = true;
  }

  /**
   * Each check names its page, so a check is never read as being about another page the run changed. A check of no
   * page names the address asked for, and rows that then read the same are said once.
   */
  checks(state: ProjectState): ChatCheck[] {
    const stale = (rows: ChatCheck[]) =>
      rows.map((r): ChatCheck => ({ ...r, status: 'unverified', text: `${r.text.replace(/\.$/, '')}, before later changes.` }));
    const unknownRows = new Set<string>();
    const pages = [...this.latest.values()].flatMap((e) => {
      const page = Object.hasOwn(state.pages, e.pageId) ? state.pages[e.pageId] : undefined;
      // A published collection entry's page, checked by its address (#2738), is named by the entry's title.
      const entry = page ? undefined : publishedEntryAt(state, e.pageId)?.entry;
      // A collection's index, checked by its address (#2850), is named by its collection.
      const index = page || entry ? undefined : indexName(state, e.pageId);
      // A page, entry or index the run removed after checking it has nothing left to report on; an unknown page has no title.
      if (!page && !entry && !index && !e.pageId.startsWith('?')) return [];
      // The card reads the measurement whole; the copy cut to fit the model's result may have dropped some of it.
      const address = page || entry || index ? undefined : askedAddress(e.pageId, e.content);
      const on = page ? page.title : entry ? entry.title : (index ?? address);
      const rows = inspectionChecks(
        e.ok,
        e.ok && e.report && typeof e.content === 'object' ? { ...(e.content as object), report: e.report } : e.content,
        on ? ` on ${on}` : ''
      );
      // A page of the site says where it was measured, so the card can open it there (#6772).
      const placed = page
        ? rows.map((r): ChatCheck => ({ ...r, pageId: e.pageId, ...(e.viewport ? { viewport: e.viewport } : {}) }))
        : rows;
      const said = e.stale ? stale(placed) : placed;
      // Refused targets are keyed by their raw arguments, so several can come to the same words.
      return page || entry || index ? said : said.filter((r) => !unknownRows.has(r.text) && !!unknownRows.add(r.text));
    });
    const components = [...this.components.values()].flatMap((e) => {
      const windows = [...e.windows].sort((a, b) => a[0] - b[0]).map(([, w]) => w);
      const row = componentCheck(windows);
      return windows.some((w) => w.stale) ? stale([row]) : [row];
    });
    return [...pages, ...components];
  }
}

/** Where a component check's window of cases ends, and how many cases its sweep has, from what it reported. */
const sweepEnd = (offset: number, c: ComponentContent) =>
  c.next ? Number(c.next.offset) || 0 : offset + (Array.isArray(c.cases) ? c.cases.length : 0);
const sweepTotal = (offset: number, content: unknown) => {
  const c = (content ?? {}) as ComponentContent;
  return c.incomplete ? undefined : sweepEnd(offset, c) + (Number(c.next?.remaining) || 0);
};

type ComponentContent = {
  scheme?: unknown;
  offset?: unknown;
  cases?: unknown[];
  next?: { offset?: unknown; remaining?: unknown };
  name?: unknown;
  findings?: unknown[];
  omittedFindings?: unknown;
  runtimeErrors?: unknown[];
  omittedRuntimeErrors?: unknown;
  incomplete?: unknown;
  unverifiedContrast?: unknown;
};

/**
 * One component's checks as the result card lists them, over every window of its cases (in order): problems found
 * in any, part of it not run (a window that failed or stopped short, or cases left after the last), or none found.
 */
export function componentCheck(windows: Array<{ ok: boolean; content: unknown }>): ChatCheck {
  const contents = windows.map((w) => (w.content ?? {}) as ComponentContent);
  const found = contents.map((c) => c.name).find((n): n is string => typeof n === 'string' && !!n);
  // Which palette it was shown in, on a site with a dark palette (#2001).
  const scheme = inScheme(contents.map((c) => c.scheme).find((x) => x === 'light' || x === 'dark'));
  const named = found ? `${found}${scheme}` : undefined;
  const name = named ?? `the component${scheme}`;
  const problems = contents.reduce(
    (n, c, i) =>
      n +
      (windows[i].ok
        ? (c.findings?.length ?? 0) +
          (Number(c.omittedFindings) || 0) +
          (c.runtimeErrors?.length ?? 0) +
          (Number(c.omittedRuntimeErrors) || 0)
        : 0),
    0
  );
  if (problems)
    return { status: 'issue', text: `${name} has ${plural(problems, 'problem')} in its variants or with long or empty content.` };
  if (!windows.some((w) => w.ok))
    return { status: 'unverified', text: `Couldn't check ${named ?? 'a component'} in its variants and with long and empty content.` };
  // Every case from the first to the last measured: no window failed or stopped short, none missing between them.
  let covered = 0;
  for (const [i, c] of contents.entries())
    covered = windows[i].ok && (Number(c.offset) || 0) <= covered ? Math.max(covered, sweepEnd(Number(c.offset) || 0, c)) : -1;
  if (covered < 0 || windows.some((w) => !w.ok) || contents.some((c) => c.incomplete) || contents.at(-1)?.next)
    return { status: 'unverified', text: `Only part of ${name} could be checked in its variants and with long and empty content.` };
  const unverified = contents.reduce((n, c) => n + (Number(c.unverifiedContrast) || 0), 0);
  if (unverified)
    return {
      status: 'unverified',
      text: `${name} has no layout problems in its variants or with long and empty content, but the contrast of ${plural(unverified, 'text')} over pictures or effects could not be measured.`
    };
  return { status: 'pass', text: `${name} has no layout or readability problems in its variants or with long and empty content.` };
}
