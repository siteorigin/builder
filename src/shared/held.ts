import type { EditOperation } from '@shared/ops';
import { visibilityNoindex } from '@shared/site-visibility';
import { propBindingSchema, propBindingValue } from '@shared/bindings';
import type { GraphNode, NodeTree, OwnerRef, PageDoc, ProjectState, PropSchema, RichSpan, TableValue } from '@shared/types';
import { conditionRef, isBinding, isComparison, styleScopeKey } from '@shared/types';
import { cellSpans, cellWords } from '@shared/table-cells';
import { tableCell } from '@engine/values';
import type { TableEdit } from '@engine/table';
import { keptPublishedAddresses } from '@shared/collections';
import { groupingName } from '@shared/archives';
import { siteTheme } from '@catalogue/index';
import { displayName, enclosingRepeatProp, getTree } from '@engine/tree';
import { loopMembers, loopScope } from '@engine/collection-sources';
import { entryFieldSchema } from '@shared/entry-fields';
import { boundSchema } from '@engine/schema';
import { followsPage, inheritedValue } from '@shared/page-teasers';
import { pagesWithin } from '@shared/page-tree';
import { toolOverrides } from '@shared/webmcp';
import { normalizeRoute, readablePath } from '@shared/routes';
import { itemStylesOf, placementItems, repeatedPartList } from '@shared/item-styles';
import { ownVisitorTextFor } from '@shared/visitor-text';
import { notFoundLinks } from '@shared/not-found';
import { BUSINESS_FIELDS, FOOD_FIELDS, coordinatesText, isFoodBusiness } from '@shared/site-identity';
import { knownCrawler } from '@shared/crawler-policy';
import { BRIEF_FIELDS, briefText } from '@shared/brief';
import { handoverNote } from '@shared/handover-note';
import { isTaskOp, projectTasks } from '@shared/tasks';
import { isPageStructuredType, STRUCTURED_FACTS } from '@shared/page-structured-data';
import { integration, isIntegrationId, type IntegrationId } from '@shared/integrations';
import { SITE_TEXT_KEYS, ownSiteTextFor } from '@shared/site-text';
import { projectAuthors } from '@shared/authors';

/**
 * A typed edit made while the AI is working is held, not dropped. Each operation it is made of names one
 * field (a page's browser title, a property, a style) and is read here twice: when the edit is held, as
 * the value the author was editing, and again before it is applied, once the AI has stopped and its
 * changes are undone. The edit applies only when every field it writes still holds that value.
 *
 * Only edits whose fields can be read this way are held. Gestures (insert, delete, move, paste, theme
 * switches) are refused as before: they carry no typed text, and replaying them later is not safe.
 */

/** A field the edit writes: its value when found, or what it belonged to when that no longer exists. */
export type FieldRead = { found: true; value: unknown } | { found: false; what: string };

const has = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);
const found = (value: unknown): FieldRead => ({ found: true, value });
const gone = (what: string): FieldRead => ({ found: false, what });

/** Entry fields `entry.update` can set, and where each is stored: most under their own name, search settings in `seo`. */
const ENTRY_FIELDS: Record<string, string[]> = {
  ...Object.fromEntries(
    [
      'title',
      'slug',
      'publishedAt',
      'updatedAt',
      'draft',
      'publishAt',
      'authors',
      'excerpt',
      'featuredImage',
      'featuredImageAlt',
      'featuredImageDecorative',
      'terms',
      'values',
      'body'
    ].map((k) => [k, [k]])
  ),
  // A change to one picture in the text is a change to the text.
  bodyPicture: ['body'],
  seoTitle: ['seo', 'title'],
  description: ['seo', 'description'],
  socialTitle: ['seo', 'socialTitle'],
  socialDescription: ['seo', 'socialDescription'],
  socialImage: ['seo', 'socialImage'],
  canonical: ['seo', 'canonical'],
  noindex: ['seo', 'noindex'],
  nofollow: ['seo', 'nofollow'],
  searchHidden: ['seo', 'searchHidden']
};

/** Page fields `page.update` can set, and where each is stored. */
const PAGE_FIELDS: Record<string, string[]> = {
  title: ['title'],
  route: ['route'],
  navLabel: ['navLabel'],
  seoTitle: ['seo', 'title'],
  description: ['seo', 'description'],
  socialTitle: ['seo', 'socialTitle'],
  socialDescription: ['seo', 'socialDescription'],
  noindex: ['seo', 'noindex'],
  nofollow: ['seo', 'nofollow'],
  searchHidden: ['seo', 'searchHidden'],
  draft: ['draft'],
  showHeader: ['showHeader'],
  showFooter: ['showFooter'],
  preferStaticHtml: ['preferStaticHtml'],
  socialImage: ['seo', 'socialImage'],
  canonical: ['seo', 'canonical'],
  updatedAt: ['updatedAt'],
  language: ['language']
};
const SITE_FIELDS = [
  'name',
  'language',
  'direction',
  'description',
  'baseUrl',
  'favicon',
  'socialImage',
  'notFoundSearch',
  'notFoundLinks',
  'noindex',
  'visibility',
  'llmsTxt',
  'llmsFull',
  'markdownMirrors',
  'llmsSummary',
  'webmcp',
  'languageSelector',
  'deployTarget',
  'headerMenuOrder',
  'languageSwitcher',
  'headCode',
  'globalCss'
];

/** The author's wording for these pieces of visitor text in a language: the one piece's text, or each piece's. */
function visitorTextRead(state: ProjectState, language: string, keys: string[]): unknown {
  // As the editor shows it and the site uses it, whatever case the language was kept under.
  const own: Record<string, string> = ownVisitorTextFor(state.site, language);
  const value = (key: string) => has(own, key);
  return keys.length === 1 ? value(keys[0]) : Object.fromEntries(keys.map((k) => [k, value(k)]));
}

/** The site's name or description (or both) in a language, as the site keeps them whatever case the language is under. */
function siteTextRead(state: ProjectState, patch: { language: string; name?: string; description?: string }): unknown {
  const own = ownSiteTextFor(state.site, patch.language);
  const pieces = SITE_TEXT_KEYS.filter((k) => patch[k] !== undefined);
  return pieces.length === 1 ? own[pieces[0]] : Object.fromEntries(pieces.map((k) => [k, own[k]]));
}

/** The identity fields a `site.update` writes. */
const identityKeys = (patch: Record<string, unknown>) =>
  Object.keys(patch)
    .filter((k) => patch[k] !== undefined)
    .sort();

/** The parts of a stored settings object an edit writes, as stored: the one part's value, each part's, or the whole object when it clears it. */
function partsRead(stored: unknown, patch: Record<string, unknown> | null): unknown {
  if (!patch) return stored;
  const own = (k: string) =>
    stored && typeof stored === 'object' && Object.hasOwn(stored, k) ? (stored as Record<string, unknown>)[k] : undefined;
  const keys = identityKeys(patch);
  return keys.length === 1 ? own(keys[0]) : Object.fromEntries(keys.map((k) => [k, own(k)]));
}

/** The identity fields an edit writes, as stored: the one field's value, each field's, or the whole identity when it clears it. */
function identityRead(state: ProjectState, patch: Record<string, unknown> | null): unknown {
  return partsRead(state.site.identity, patch);
}

/**
 * What a stored policy says of the crawlers no list names, each let in or kept out: "Also block" replaces those it
 * keeps out, and one let in meanwhile would be kept out by it, so either change is a conflict.
 */
function unlistedOverrides(overrides: unknown): Record<string, unknown> {
  if (!overrides || typeof overrides !== 'object') return {};
  return Object.fromEntries(
    Object.entries(overrides)
      .filter(([token]) => !knownCrawler(token))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
}

/**
 * The parts of the crawler policy an edit writes, as stored, with the preset they belong to (leaving Custom drops its
 * rules); the whole policy when the edit resets it. "Also block" reads only the crawlers it lists, so a listed
 * crawler's row changed meanwhile is no conflict.
 */
function crawlerPolicyRead(state: ProjectState, patch: Record<string, unknown> | null): unknown {
  const stored: unknown = state.site.crawlerPolicy;
  if (!patch) return stored;
  const own = (k: string) =>
    stored && typeof stored === 'object' && Object.hasOwn(stored, k) ? (stored as Record<string, unknown>)[k] : undefined;
  return {
    preset: own('preset'),
    ...Object.fromEntries(identityKeys(patch).map((k) => [k, k === 'alsoBlock' ? unlistedOverrides(own('overrides')) : own(k)]))
  };
}

/** What a page is for search engines, as stored: its record, whatever shape it was saved in. */
const structuredRecord = (page: PageDoc): unknown => (page.seo && typeof page.seo === 'object' ? page.seo.structuredData : undefined);

/**
 * The parts of a page's structured data an edit writes, as stored: the one fact's value, or each fact's. Choosing a
 * type keeps or drops every fact, so it reads the whole record (null when there is none).
 */
function structuredDataRead(page: PageDoc, patch: Record<string, unknown>): unknown {
  const stored = structuredRecord(page);
  if (patch.type !== undefined) return stored ?? null;
  const own = (k: string) =>
    stored && typeof stored === 'object' && Object.hasOwn(stored, k) ? (stored as Record<string, unknown>)[k] : undefined;
  const keys = identityKeys(patch);
  return keys.length === 1 ? own(keys[0]) : Object.fromEntries(keys.map((k) => [k, own(k)]));
}

/** The type a page's structured data has; null when it has none. */
function structuredTypeRead(page: PageDoc): unknown {
  const stored = structuredRecord(page);
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? ((stored as Record<string, unknown>).type ?? null) : null;
}

/** The kind of publisher the site has chosen; null when none is chosen (or the identity is cleared). */
function publisherRead(state: ProjectState): unknown {
  const stored: unknown = state.site.identity;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? ((stored as Record<string, unknown>).kind ?? null) : null;
}

function treeOf(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  if (owner.kind === 'page') return has(state.pages, owner.id);
  if (owner.kind === 'shell') return owner.id === 'header' || owner.id === 'footer' ? state.site.shell[owner.id] : undefined;
  if (owner.kind === 'template') return has(state.collections ?? {}, owner.id)?.settings.template;
  if (owner.kind === 'archive') return has(state.collections ?? {}, owner.id)?.settings.archiveTemplate;
  return has(state.components, owner.id)?.tree;
}

function nodeOf(state: ProjectState, owner: OwnerRef, nodeId: string): GraphNode | string {
  const tree = treeOf(state, owner);
  if (!tree)
    return owner.kind === 'page'
      ? 'page'
      : owner.kind === 'shell'
        ? 'header or footer'
        : owner.kind === 'template' || owner.kind === 'archive'
          ? 'collection'
          : 'component';
  return has(tree.nodes, nodeId) ?? 'element';
}

const at = (v: unknown, path: string[]) =>
  path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v);

/** Text with a Markdown link to a site address is resolved against the page routes when it is applied, so
 *  the page each address names is part of what it writes: a route the AI changed and stopping restored can
 *  send the link somewhere else. Other routes, and links elsewhere, do not matter. */
function withRoutes(state: ProjectState, value: unknown, read: Record<string, unknown>): FieldRead {
  if (typeof value !== 'string') return found(read);
  const paths = [...value.matchAll(/\]\((\/[^)\s#?]*)/g)].map((m) => m[1]);
  if (!paths.length) return found(read);
  const slash = (r: string) => (r.endsWith('/') ? r : `${r}/`);
  const pageAt = (path: string) => Object.values(state.pages).find((p) => slash(p.route) === slash(readablePath(path)))?.id ?? null;
  return found({ ...read, links: Object.fromEntries(paths.map((p) => [p, pageAt(p)])) });
}

/** Whose the old address kept at `route` is (a page's ID, an entry, a document or an address it sends visitors to), or null. */
function keptFor(state: ProjectState, route: string): unknown {
  const key = route.toLowerCase();
  const kept: unknown[] = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...keptPublishedAddresses(state)];
  const holder = kept.find(
    (r) => typeof (r as { from?: unknown })?.from === 'string' && (r as { from: string }).from.toLowerCase() === key
  ) as { pageId?: unknown; entryId?: unknown; assetId?: unknown; suffix?: unknown; to?: unknown } | undefined;
  if (!holder) return null;
  if (holder.pageId !== undefined) return holder.pageId;
  if (holder.entryId !== undefined) return { entryId: holder.entryId };
  if (holder.assetId !== undefined) return { assetId: holder.assetId, ...(holder.suffix !== undefined ? { suffix: holder.suffix } : {}) };
  return holder.to !== undefined ? { to: holder.to } : null;
}

/**
 * One table step of the editor's as a step on a table, whichever table it is: a placement's (`instance.editTable`) or a
 * design's default (`component.setPropDefault` with `tableEdit`). Null for any other edit.
 */
export function tableStep(op: EditOperation): TableEdit | null {
  if (op.type === 'instance.editTable') return op;
  if (op.type === 'component.setPropDefault' && op.tableEdit) return op.tableEdit;
  return null;
}

/**
 * A table cell's or column name's field, typed in `table` (what the editor showed): its row and column by ID, and its
 * row's name (its first cell) and whether it is a group heading, so a row given other content under the same ID is not
 * the one the author edited. Other cells may change (another held edit to the same row) without making this a different field.
 */
function tableCellField(shown: unknown, step: TableEdit, definitionId: string): FieldRead {
  const table = shown as Partial<TableValue> | undefined;
  const column = (Array.isArray(table?.columns) ? table.columns : []).find((c) => c && c.id === step.columnId);
  if (!column) return gone('table column');
  if (step.action === 'renameColumn') return found({ definitionId, value: column.label });
  const row = (Array.isArray(table?.rows) ? table.rows : []).find((r) => r && r.id === step.rowId);
  if (!row) return gone('table row');
  const first = (Array.isArray(table?.columns) ? table.columns : []).find((c) => c && typeof c.id === 'string');
  const name = first && first.id !== column.id ? { name: row.cells?.[first.id] ?? [], nameColumnId: first.id } : {};
  // A row made a group heading, or an ordinary row again, since the edit was typed is no longer the row it was typed in.
  const group = typeof row.groupColumnId === 'string' ? { groupColumnId: row.groupColumnId } : {};
  return found({ definitionId, value: row.cells?.[column.id] ?? [], ...name, ...group });
}

/**
 * Read the field `op` writes, as it is in `state`. Returns null for an operation that is not a field
 * edit (it is never held).
 */
export function readField(state: ProjectState, op: EditOperation): FieldRead | null {
  switch (op.type) {
    case 'page.update': {
      // Linking translations changes other pages too: a gesture, never held.
      if (op.linkTranslationTo !== undefined) return null;
      const page = has(state.pages, op.pageId);
      if (!page) return gone('page');
      const keys = Object.keys(PAGE_FIELDS).filter((k) => (op as Record<string, unknown>)[k] !== undefined);
      // A fact belongs to a type: once the page is no type that states it, it has gone. An edit choosing the type has not.
      if (op.structuredData && op.structuredData.type === undefined) {
        const type = structuredTypeRead(page);
        const facts = isPageStructuredType(type) && type !== 'WebPage' ? STRUCTURED_FACTS[type] : [];
        if (identityKeys(op.structuredData).some((k) => !(facts as readonly string[]).includes(k))) return gone('page type');
      }
      const read = Object.fromEntries(keys.map((k) => [k, at(page, PAGE_FIELDS[k])]));
      // A new address moves the pages inside the page too: pages added there, or moved, since change what it does.
      // And a published page takes over an old address kept at its destination, a draft never (#1363): whose that is,
      // and whether the page is a draft, matter as well.
      if (op.route !== undefined) {
        read.inside = Object.fromEntries(pagesWithin(state.pages, page.id).map((id) => [id, state.pages[id].route]));
        read.keptFor = keptFor(state, normalizeRoute(op.route));
        if (op.draft === undefined) read.draft = at(page, PAGE_FIELDS.draft);
      } else if (op.draft === false) {
        // Publishing a draft takes over an old address kept where it is: where that is, and whose, matter too.
        read.address = page.route;
        read.keptFor = keptFor(state, page.route);
      }
      // What the page is, fact by fact: a held price waits on no change to the currency. A fact belongs to the type it
      // was typed for, though: a page made another type meanwhile is a conflict, never turned back by the fact.
      if (op.structuredData !== undefined) {
        read.structuredData = structuredDataRead(page, op.structuredData);
        if (op.structuredData.type === undefined) read.structuredType = structuredTypeRead(page);
      }
      return found(read);
    }
    case 'entry.update': {
      // Linking translations changes other entries too: a gesture, never held.
      if (op.linkTranslationTo !== undefined) return null;
      // A post's fields, each as stored: its text is one field, so typing in it never waits on its title or date.
      const c = has(state.collections, op.collectionId);
      const entry = c ? has(c.entries, op.entryId) : undefined;
      if (!entry) return gone('post');
      const keys = Object.keys(ENTRY_FIELDS).filter((k) => (op as Record<string, unknown>)[k] !== undefined);
      const read: Record<string, unknown> = Object.fromEntries(keys.map((k) => [k, at(entry, ENTRY_FIELDS[k])]));
      // Custom fields and groupings one by one, so a value typed for one field never waits on, or replaces, another's.
      // A field is read with its schema: one removed, made another kind or given another default meanwhile is a conflict.
      if (op.values) {
        const fields = c?.settings.fields && typeof c.settings.fields === 'object' ? c.settings.fields : {};
        // A field removed meanwhile has nowhere for the value to go: its text is offered to copy, never to replace.
        if (Object.keys(op.values).some((k) => !Object.hasOwn(fields, k))) return gone('field');
        read.values = Object.fromEntries(
          Object.keys(op.values).map((k) => [k, { value: at(entry, ['values', k]), schema: Object.hasOwn(fields, k) ? fields[k] : null }])
        );
      }
      if (op.terms) read.terms = Object.fromEntries(Object.keys(op.terms).map((k) => [k, at(entry, ['terms', k])]));
      // A featured image's words and whether it is decorative belong to the picture they were set for: another picture
      // chosen meanwhile is a conflict, even when neither has words of its own (#2786).
      if (op.featuredImageAlt !== undefined || op.featuredImageDecorative !== undefined)
        read.featuredImageOf = at(entry, ['featuredImage']);
      return found(read);
    }
    case 'site.update': {
      // Giving the pages a detail's new value is a button's press, never typed: a gesture.
      if (op.reconnectDetails !== undefined) return null;
      const keys = SITE_FIELDS.filter((k) => (op as Record<string, unknown>)[k] !== undefined);
      const fields: Record<string, unknown> = Object.fromEntries(
        keys.map((k) => [k, (state.site as unknown as Record<string, unknown>)[k]])
      );
      // Hide from search engines is the setting of the mode the site is in; the holding page's text piece by piece (#2616).
      if (op.noindex !== undefined) fields.noindex = visibilityNoindex(state.site);
      if (op.holdingTitle !== undefined) fields.holdingTitle = state.site.holdingPage?.title;
      if (op.holdingMessage !== undefined) fields.holdingMessage = state.site.holdingPage?.message;
      // Visitor text is read piece by piece, so wording typed for one piece never waits on a change to another.
      if (op.visitorText) fields.visitorText = visitorTextRead(state, op.visitorText.language, Object.keys(op.visitorText.text));
      // So is the site's name and description in another language, piece by piece.
      if (op.siteText) fields.siteText = siteTextRead(state, op.siteText);
      // So is who publishes it: a held name waits on no change to the profiles. A field belongs to the publisher it was
      // typed for, though: one cleared, or made another kind, meanwhile is a conflict, never recreated by the field.
      if (op.identity !== undefined) {
        fields.identity = identityRead(state, op.identity);
        if (op.identity) fields.publisher = publisherRead(state);
        // A cuisine, menu or reservations belong to a food or drink type: one typed for a Restaurant is a conflict once it is a Dentist.
        if (op.identity && FOOD_FIELDS.some((k) => (op.identity as Record<string, unknown>)[k] !== undefined))
          fields.food = isFoodBusiness((state.site.identity as Record<string, unknown> | undefined)?.businessType);
      }
      // Which search the site runs, setting by setting: an address held for an AI turn never waits on, or replaces, the
      // section typed meanwhile. Going back to the site's own index (null) forgets them all, so it reads them all.
      if (op.search !== undefined) fields.search = partsRead(state.site.search, op.search);
      // A recovery link's label on its own: a label typed during an AI turn never waits on, or replaces, the other links.
      if (op.notFoundLinkText) {
        const { type, target } = op.notFoundLinkText.link;
        const row = notFoundLinks(state.site).find((l) => l.link.type === type && l.link.target === target);
        if (!row) return gone('link');
        fields.notFoundLinkText = row.label;
      }
      // The crawler policy part by part: paths typed during an AI turn never wait on, or replace, crawlers named meanwhile.
      if (op.crawlerPolicy !== undefined) fields.crawlerPolicy = crawlerPolicyRead(state, op.crawlerPolicy);
      // Each integration on its own, setting by setting: a site ID typed for one never waits on, or replaces, a change
      // to another, nor its address a change to its own site ID. Removing one reads it whole; one removed meanwhile
      // reads as nothing, a conflict with any setting typed for it.
      if (op.integrations) {
        const own: unknown = state.site.integrations;
        const given = op.integrations as Record<string, Record<string, unknown> | null | undefined>;
        fields.integrations = Object.fromEntries(
          identityKeys(given).map((k) => {
            const stored = own && typeof own === 'object' ? has(own as Record<string, unknown>, k) : undefined;
            const patch = given[k];
            if (!patch || !stored || typeof stored !== 'object') return [k, stored];
            return [k, Object.fromEntries(identityKeys(patch).map((f) => [f, (stored as Record<string, unknown>)[f]]))];
          })
        );
      }
      // The storefront's settings, each on its own: never its templates, which are no field's.
      if (op.storefront) fields.storefront = partsRead(state.site.storefront, op.storefront);
      // Each verification code on its own: one typed for Bing never waits on, or replaces, a change to Google's.
      if (op.verification) fields.verification = partsRead(state.site.verification, op.verification);
      return found(fields);
    }
    case 'collection.update': {
      // What a collection's index, or one term's archive, tells search engines: each its own field. Any other setting
      // of a collection is a gesture, never held.
      const keys = Object.keys(op).filter((k) => k !== 'type' && k !== 'collectionId' && (op as Record<string, unknown>)[k] !== undefined);
      if (!keys.length || keys.some((k) => k !== 'seoTitle' && k !== 'description' && k !== 'termSearch')) return null;
      // Only the term's search title or its description is typed, one at a time; a term's search-engine switch is a gesture.
      const typed = op.termSearch && termSearchText(op.termSearch);
      if (op.termSearch && !typed) return null;
      const c = has(state.collections ?? {}, op.collectionId);
      if (!c) return gone('collection');
      const read: Record<string, unknown> = {};
      if (op.seoTitle !== undefined) read.seoTitle = c.settings.seoTitle ?? '';
      if (op.description !== undefined) read.description = c.settings.description ?? '';
      if (op.termSearch && typed) {
        const { taxonomyId, termId } = op.termSearch;
        const term = has(has(c.settings.taxonomies ?? {}, taxonomyId)?.terms ?? {}, termId);
        if (!term) return gone(taxonomyId === 'categories' ? 'category' : taxonomyId === 'tags' ? 'tag' : 'term');
        // Read with the term's name: another term given the ID meanwhile is not the one it was typed for.
        read.termSearch = term[typed] ?? '';
        read.term = term.label;
      }
      return found(read);
    }
    case 'author.update': {
      // An author's portrait, placed as an image import lands (the Authors dialog). Any other change to an author is a
      // gesture, never held.
      const keys = Object.keys(op).filter((k) => k !== 'type' && k !== 'authorId' && (op as Record<string, unknown>)[k] !== undefined);
      if (keys.length !== 1 || keys[0] !== 'avatar') return null;
      const author = has(projectAuthors(state), op.authorId);
      return author ? found({ avatar: author.avatar ?? null }) : gone('author');
    }
    case 'brief.update':
      // Each field of the brief is its own, read as the panel shows it: "" for one the project has not written.
      return found(Object.fromEntries(BRIEF_FIELDS.filter((k) => op[k] !== undefined).map((k) => [k, briefText(state.brief, k)])));
    case 'handover.update':
      return found({ note: handoverNote(state.handover) });
    case 'task.update': {
      // A task's title and note are typed, each its own field; where it leads is chosen, a gesture never held.
      if (op.target !== undefined || op.queued !== undefined) return null;
      const task = projectTasks(state).find((t) => t.id === op.taskId);
      if (!task) return gone('task');
      const read: Record<string, unknown> = {};
      if (op.title !== undefined) read.title = task.title;
      if (op.note !== undefined) read.note = task.note ?? '';
      return found(read);
    }
    case 'node.rename': {
      const node = nodeOf(state, op.owner, op.nodeId);
      return typeof node === 'string' ? gone(node) : found(node.name);
    }
    case 'node.setContent': {
      const node = nodeOf(state, op.owner, op.nodeId);
      if (typeof node === 'string') return gone(node);
      // A form's tool name and description are kept together on the placement (shared/webmcp.ts), each its own field,
      // and only for the form they were typed for.
      if (op.field === 'webmcpToolName' || op.field === 'webmcpToolDescription') {
        if (node.kind !== 'instance') return gone('element');
        const tool = toolOverrides(node);
        return found({ form: node.definitionId, value: op.field === 'webmcpToolName' ? tool.toolName : tool.toolDescription });
      }
      const value = (node as unknown as Record<string, unknown>)[op.field];
      // In component editing, bound content writes the property's default, so that property is the field.
      const bound = isBinding(value) && '$prop' in value ? value : null;
      const def = bound && op.owner.kind === 'component' ? has(state.components, op.owner.id) : undefined;
      // One field of an object writes that field of the object's default.
      return withRoutes(state, op.value, {
        kind: node.kind,
        value,
        schema: bound && def ? propBindingSchema(def.properties, bound) : undefined,
        ...(bound?.field !== undefined && def ? { shows: propBindingValue(has(def.properties, bound.$prop)?.default, bound) } : {})
      });
    }
    case 'instance.setProp': {
      const node = nodeOf(state, op.owner, op.nodeId);
      if (typeof node === 'string') return gone(node);
      if (node.kind !== 'instance') return gone('element');
      // The property's schema is part of the field: an unset property shows its default, and the schema
      // decides how the value is read.
      const schema = has(has(state.components, node.definitionId)?.properties, op.prop);
      const value = has(node.props, op.prop);
      // One field of an object is its own field: an edit to another field of the same object does not touch it.
      if (!op.itemId && op.field !== undefined)
        return withRoutes(state, op.value, {
          definitionId: node.definitionId,
          schema,
          value: propBindingValue(value === undefined ? schema?.default : value, { field: op.field })
        });
      if (!op.itemId) return withRoutes(state, op.value, { definitionId: node.definitionId, schema, value });
      // A placement without its own list shows (and edits) the definition's items.
      const items = value === undefined && schema?.type === 'list' ? schema.default : value;
      const item = Array.isArray(items)
        ? items.find((i) => i && typeof i === 'object' && (i as { id?: unknown }).id === op.itemId)
        : undefined;
      if (!item) return gone('list item');
      const row = item as Record<string, unknown>;
      // A page list's card shows its page's values in the fields it leaves empty: the page it links to, and what
      // that page gives the field, are part of what the author saw there.
      const teaser =
        schema?.type === 'list' && schema.pageTeaser
          ? { page: row[schema.pageTeaser.link], shows: op.field ? inheritedValue(state, schema, row, op.field) : undefined }
          : {};
      return withRoutes(state, op.value, { definitionId: node.definitionId, schema, value: op.field ? row[op.field] : item, ...teaser });
    }
    case 'instance.editTable': {
      // A cell's text and a column's name are typed fields. Adding, removing and moving rows or columns are
      // gestures, and are refused while the AI works like any other.
      if (op.action !== 'setCell' && op.action !== 'renameColumn') return null;
      const node = nodeOf(state, op.owner, op.nodeId);
      if (typeof node === 'string') return gone(node);
      if (node.kind !== 'instance') return gone('element');
      const schema = has(has(state.components, node.definitionId)?.properties, op.prop);
      // A placement without its own table shows (and edits) the definition's.
      const own = has(node.props, op.prop);
      return tableCellField(own === undefined && schema?.type === 'table' ? schema.default : own, op, node.definitionId);
    }
    case 'node.setScrollMotion': {
      // One value, its distance and range together (#5054): a rise changed meanwhile is never written over.
      const node = nodeOf(state, op.owner, op.nodeId);
      if (typeof node === 'string') return gone(node);
      return found({ kind: node.kind, value: (node as { scrollMotion?: unknown }).scrollMotion });
    }
    case 'node.setStyle': {
      // A variant rule lives on the component definition with every other rule of that option: not one field.
      if (op.variant !== undefined) return null;
      const node = nodeOf(state, op.owner, op.nodeId);
      // A state's rule is kept beside its size's resting one (`phone:hover`).
      const key = styleScopeKey(op.scope, op.state);
      if (typeof node === 'string') return gone(node);
      if (node.kind === 'instance') {
        // A part is a name for one element of the component: which element it names is part of the field.
        const partId = op.partId ?? 'root';
        const def = has(state.components, node.definitionId);
        const part = has(def?.parts, partId);
        if (op.itemId === undefined)
          return found({ definitionId: node.definitionId, part, value: at(node.overrides, [partId, key, op.property]) });
        // One item's own value: the item must still be in the list the part repeats over (reordering keeps it).
        const list = def ? repeatedPartList(def, partId) : undefined;
        if (!def || !list || !placementItems(def, node, list).some((i) => i.id === op.itemId)) return gone('list item');
        return found({
          definitionId: node.definitionId,
          part,
          list,
          value: at(itemStylesOf(def, node, partId, op.itemId), [key, op.property])
        });
      }
      return found({ kind: node.kind, value: at((node as { styles?: unknown }).styles, [key, op.property]) });
    }
    case 'token.set': {
      // A theme style's value is its override over the theme's default, so the theme is part of the field.
      // A custom style is read whole: one deleted and created again under the same ID is not the same style.
      const custom = state.tokens.custom.find((t) => t.id === op.tokenId);
      if (!custom && !siteTheme(state).tokens.some((t) => t.id === op.tokenId)) return gone('site style');
      // A colour of the dark palette is its own field: its dark value over the light one, read whole.
      if (op.scheme === 'dark')
        return found({
          themeId: state.site.themeId,
          scheme: 'dark',
          override: has(state.tokens.darkOverrides ?? {}, op.tokenId),
          light: has(state.tokens.overrides, op.tokenId),
          custom
        });
      return found({ themeId: state.site.themeId, override: has(state.tokens.overrides, op.tokenId), custom });
    }
    case 'token.rename': {
      const custom = state.tokens.custom.find((t) => t.id === op.tokenId);
      return custom ? found({ custom }) : gone('site style');
    }
    // A style preset's name, and each of its styles, is a field of its own (#5388).
    case 'stylePreset.rename': {
      const preset = has(state.tokens.stylePresets, op.presetId);
      return preset ? found({ name: preset.name }) : gone('style preset');
    }
    case 'stylePreset.setStyle': {
      const preset = has(state.tokens.stylePresets, op.presetId);
      return preset ? found({ value: has(preset.styles as Record<string, unknown>, op.property) }) : gone('style preset');
    }
    case 'asset.update': {
      const asset = has(state.assets.assets, op.assetId);
      if (!asset) return gone('file');
      // Renaming a font family rewrites every style that names it, anywhere in the project: the whole
      // project is what it writes. Other details are the file's own, each one its own field.
      if (op.font) return found({ asset, project: state });
      const keys = Object.keys(op).filter((k) => k !== 'type' && k !== 'assetId' && (op as Record<string, unknown>)[k] !== undefined);
      return found({ asset: Object.fromEntries(keys.map((k) => [k, (asset as unknown as Record<string, unknown>)[k]])) });
    }
    case 'component.rename': {
      const def = has(state.components, op.definitionId);
      return def ? found({ name: def.name, description: def.description }) : gone('component');
    }
    case 'node.setBinding': {
      // Text or a number typed for a condition to compare with is held. Choosing what a condition reads, or how it
      // compares, is a gesture. The list the node repeats for is part of the field: a field of the same name in
      // another list is another field, and so is the property or field it reads when its type or options change.
      const typed = op.eq ?? op.ne;
      if ((op.field !== 'when' && op.field !== 'unless') || !op.binding || (typeof typed !== 'string' && typeof typed !== 'number'))
        return null;
      const def = op.owner.kind === 'component' ? has(state.components, op.owner.id) : undefined;
      // A collection's layout reads its entry's field, and a collection loop's row its entry's: the collection and,
      // for a row, the loop it is in are part of the field, as a component's list is.
      if (op.owner.kind === 'template' || '$item' in op.binding) {
        const read = entryConditionRead(state, op.owner, op.nodeId, op.binding);
        if (read)
          return read.found
            ? found({
                value: (read.node as unknown as Record<string, unknown>)[op.field],
                schema: read.schema,
                collection: read.collection,
                ...(read.loop ? { loop: read.loop } : {})
              })
            : gone(read.what);
      }
      if (!def?.tree) return gone('component');
      const node = has(def.tree.nodes, op.nodeId);
      if (!node) return gone('element');
      const schema = boundSchema(def, node.id, op.binding);
      if (!schema) return gone('property');
      // Only an item field depends on the list around the node; a property reads the same whatever repeats it.
      return found({
        value: node[op.field],
        schema,
        ...('$item' in op.binding ? { list: enclosingRepeatProp(def, node.id) ?? null } : {})
      });
    }
    case 'component.setPropDefault': {
      // The schema is part of the field: it decides how the default is read.
      const schema = has(has(state.components, op.definitionId)?.properties, op.prop);
      // One step of a default table's editor reads only the cell or column it types in, as a placement's does.
      if (op.tableEdit) {
        if (op.tableEdit.action !== 'setCell' && op.tableEdit.action !== 'renameColumn') return null;
        return schema?.type === 'table' ? tableCellField(schema.default, op.tableEdit, op.definitionId) : gone('property');
      }
      return schema ? withRoutes(state, op.value, { schema, value: schema.default }) : gone('property');
    }
    default:
      // Not a field edit, so never held.
      break;
  }
  return null;
}

/**
 * The node and field schema a condition of a collection's layout (`$entry`) or of a collection loop's row (`$item`)
 * reads, or null when the binding reads neither (a component's own property or item field).
 */
function entryConditionRead(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  binding: object
): ({ found: true; node: GraphNode; schema: PropSchema; collection: string; loop?: string } | { found: false; what: string }) | null {
  let tree: NodeTree;
  try {
    tree = getTree(state, owner);
  } catch {
    return { found: false, what: owner.kind === 'template' ? 'layout' : owner.kind === 'component' ? 'component' : 'page' };
  }
  const node = has(tree.nodes, nodeId);
  if (!node) return { found: false, what: 'element' };
  const b = binding as Record<string, unknown>;
  if (typeof b.$item === 'string') {
    const loop = loopMembers(tree).get(node.id);
    if (!loop) return owner.kind === 'component' ? null : { found: false, what: 'list' };
    // A collection loop's entry, or a row of the list field of the entry a layout shows.
    const scope = loopScope(state, owner, loop);
    const schema = scope?.field(b.$item);
    const collection = scope?.collection?.settings.id ?? (owner.kind === 'template' ? owner.id : undefined);
    // A row of a list field is that list's: the same cell of another list the repeat is switched to is another field.
    const which = scope?.list ? `${loop.id}|${String((loop.list as { $entry?: unknown }).$entry)}` : loop.id;
    return scope && schema && collection ? { found: true, node, schema, collection, loop: which } : { found: false, what: 'field' };
  }
  if (owner.kind !== 'template' || typeof b.$entry !== 'string') return null;
  const collection = has(state.collections, owner.id);
  const schema = collection ? entryFieldSchema(collection, b.$entry) : undefined;
  return collection && schema ? { found: true, node, schema, collection: collection.settings.id } : { found: false, what: 'field' };
}

/** null and a missing value both mean "not set". (Empty text does not: an empty property hides its default.) */
const blank = (v: unknown) => v === undefined || v === null;

/** Compare two field values: object key order does not matter, and null equals a missing value. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (blank(a) && blank(b)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    return [...new Set([...Object.keys(ao), ...Object.keys(bo)])].every((k) => sameValue(ao[k], bo[k]));
  }
  return Object.is(a, b);
}

/** The fields a batch writes, as it is in `state`; null when any operation is not a field edit. */
export function readFields(state: ProjectState, operations: EditOperation[]): FieldRead[] | null {
  if (!operations.length) return null;
  const reads = operations.map((op) => readField(state, op) ?? companionClear(state, op, operations));
  return reads.every((r): r is FieldRead => r !== null) ? reads : null;
}

/**
 * A condition cleared in the same batch as a value typed for the node's other condition (Entry content saves a whole
 * rule: `when` compared, `unless` cleared), read too, so a rule changed meanwhile in either slot is never written over.
 * Cleared on its own, a condition is a gesture and is not read.
 */
function companionClear(state: ProjectState, op: EditOperation, operations: EditOperation[]): FieldRead | null {
  if (op.type !== 'node.setBinding' || op.binding !== null || (op.field !== 'when' && op.field !== 'unless')) return null;
  const typed = operations.find(
    (o) =>
      o !== op &&
      o.type === 'node.setBinding' &&
      o.nodeId === op.nodeId &&
      JSON.stringify(o.owner) === JSON.stringify(op.owner) &&
      (o.field === 'when' || o.field === 'unless') &&
      o.field !== op.field &&
      o.binding &&
      (typeof (o.eq ?? o.ne) === 'string' || typeof (o.eq ?? o.ne) === 'number')
  );
  if (!typed) return null;
  let tree: NodeTree;
  try {
    tree = getTree(state, op.owner);
  } catch {
    return gone('element');
  }
  const node = has(tree.nodes, op.nodeId);
  return node ? found({ value: node[op.field] ?? null }) : gone('element');
}

export type HeldCheck =
  /** Every field still holds what the author edited: apply it. */
  | { kind: 'apply' }
  /** What the edit was for no longer exists (the AI created it, and stopping removed it). */
  | { kind: 'gone'; what: string }
  /** A field holds something else now (the AI had changed it, and stopping undid that). `current` is
   *  what the fields hold now: the author reviews it, and it is checked again before it is replaced. */
  | { kind: 'changed'; current: unknown[] };

/** Check a held batch against `state`, given what its fields held when it was made (`base`). */
export function checkHeld(state: ProjectState, operations: EditOperation[], base: unknown[]): HeldCheck {
  const now = readFields(state, operations);
  // Never null for a batch that was held: the operations are the same ones.
  if (!now) return { kind: 'gone', what: 'change' };
  const missing = now.find((r) => !r.found);
  if (missing && !missing.found) return { kind: 'gone', what: missing.what };
  const current = now.map((r) => (r.found ? r.value : undefined));
  return current.every((v, i) => sameValue(v, base[i])) ? { kind: 'apply' } : { kind: 'changed', current };
}

/** The edit that could account for a table cell's row name changing while the cell itself stayed the same. */
export function tableRowNameEdit(operations: EditOperation[], base: unknown[], current: unknown[]): EditOperation | null {
  const [op] = operations;
  const step = operations.length === 1 ? tableStep(op) : null;
  if (step?.action !== 'setCell') return null;
  const before = base[0] as { name?: unknown } | undefined;
  const after = current[0] as { name?: unknown; nameColumnId?: string } | undefined;
  // A cell is its spans; text from before cells kept their marks reads as its words.
  const name = typeof after?.name === 'string' ? after.name : Array.isArray(after?.name) ? (after.name as RichSpan[]) : null;
  if (!before || !after?.nameColumnId || name === null || !sameValue({ ...before, name }, after)) return null;
  if (op.type === 'component.setPropDefault') return { ...op, tableEdit: { ...step, columnId: after.nameColumnId, value: name } };
  return { ...op, columnId: after.nameColumnId, value: name } as EditOperation;
}

/**
 * Whether a typed edit's fields changed only in which publisher the site has (readField's `publisher`, as it is in
 * `state`): each identity field it writes still holds what it held when typing began, and still belongs to the
 * publisher there is now (service areas, hours, prices and a map position only to a local business). An identity cleared meanwhile
 * is never recreated by the field. A publisher the author chose themselves meanwhile (#2156) is then no conflict.
 */
export function publisherOnlyChange(state: ProjectState, operations: EditOperation[], base: unknown[], current: unknown[]): boolean {
  if (!operations.length || operations.some((op) => op.type !== 'site.update' || !op.identity)) return false;
  const stored: unknown = state.site.identity;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return false;
  const business = (op: EditOperation) =>
    op.type === 'site.update' && !!op.identity && BUSINESS_FIELDS.some((k) => (op.identity as Record<string, unknown>)[k] !== undefined);
  const publisher = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>).publisher : undefined);
  if (operations.some((op, i) => business(op) && publisher(current[i]) !== 'LocalBusiness')) return false;
  // `food` stays in what is compared: a food detail never survives the type it was typed for changing.
  const rest = (v: unknown) => (v && typeof v === 'object' ? { ...(v as Record<string, unknown>), publisher: undefined } : v);
  return current.some((v, i) => !sameValue(v, base[i])) && current.every((v, i) => sameValue(rest(v), rest(base[i])));
}

/**
 * Whether the author's own save of a row's first cell (`saved`, the text they typed) is what `rowName` (tableRowNameEdit)
 * found there: the text read as the project reads a cell (`/about` is the page at /about/), compared as spans.
 */
export function savedRowName(saved: string | null | undefined, rowName: EditOperation, state: ProjectState): boolean {
  const step = tableStep(rowName);
  if (!step || typeof saved !== 'string') return false;
  if (!Array.isArray(step.value)) return saved === typedText(rowName);
  try {
    return JSON.stringify(tableCell(state)(saved, '')) === JSON.stringify(cellSpans(step.value));
  } catch {
    return false;
  }
}

/** Keys that say which field an operation writes; every other key is the value written. */
const TARGET_KEYS = new Set([
  'owner',
  'nodeId',
  'pageId',
  'collectionId',
  'entryId',
  'prop',
  'itemId',
  'field',
  'partId',
  'variant',
  'axis',
  'scope',
  'state',
  'property',
  'tokenId',
  // A style preset's name or style is its own field, preset by preset (#5388).
  'presetId',
  'scheme',
  'assetId',
  'definitionId',
  'action',
  'rowId',
  'columnId',
  'taskId'
]);

/** Identifies the fields a batch writes, so a newer edit of the same fields replaces an older held one. */
export function fieldKey(operations: EditOperation[]): string {
  return JSON.stringify(
    operations.map((op) => {
      const o: Record<string, unknown> = { ...op };
      // An instance's style with no part is its root's.
      if (op.type === 'node.setStyle' && o.partId === undefined) o.partId = 'root';
      // A condition is one rule, whether it compares with "is" or "is not": a newer value for it replaces an older one.
      if (op.type === 'node.setBinding' && o.ne !== undefined) {
        o.eq = o.ne;
        delete o.ne;
      }
      return Object.entries(o)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => {
          if (TARGET_KEYS.has(k)) return [k, v];
          // A text style is set part by part (size, line height, tracking): each part is its own field.
          if (op.type === 'token.set' && k === 'value' && v && typeof v === 'object' && !Array.isArray(v) && !('token' in v))
            return [k, Object.keys(v).sort()];
          // Visitor text is set piece by piece, in one language at a time: each piece in each language is its own field.
          if (op.type === 'site.update' && k === 'visitorText' && op.visitorText)
            return [k, op.visitorText.language.toLowerCase(), Object.keys(op.visitorText.text).sort()];
          // So is the site's name and description in another language: each piece in each language is its own field.
          if (op.type === 'site.update' && k === 'siteText' && op.siteText)
            return [k, op.siteText.language.toLowerCase(), SITE_TEXT_KEYS.filter((p) => op.siteText![p] !== undefined)];
          // Who publishes the site is set field by field: each is its own; clearing it all writes every one.
          if (op.type === 'site.update' && k === 'identity') return [k, op.identity ? identityKeys(op.identity) : null];
          // And which search the site runs, setting by setting.
          if (op.type === 'site.update' && k === 'search') return [k, op.search ? identityKeys(op.search) : null];
          // Each recovery link's label is a field of its own, known by where the link goes.
          if (op.type === 'site.update' && k === 'notFoundLinkText' && op.notFoundLinkText)
            return [k, op.notFoundLinkText.link.type, op.notFoundLinkText.link.target];
          // Each integration's settings are their own fields, and removing one is another.
          if (op.type === 'site.update' && k === 'integrations' && op.integrations) {
            const given = op.integrations as Record<string, Record<string, unknown> | null | undefined>;
            return [k, identityKeys(given).map((id) => (given[id] ? `${id}.${identityKeys(given[id]!).join(',')}` : id))];
          }
          // So is the crawler policy, part by part: its paths and the crawlers it names are separate fields.
          if (op.type === 'site.update' && k === 'crawlerPolicy') return [k, op.crawlerPolicy ? identityKeys(op.crawlerPolicy) : null];
          // And the storefront's settings.
          if (op.type === 'site.update' && k === 'storefront' && op.storefront) return [k, identityKeys(op.storefront)];
          // And each search engine's verification code.
          if (op.type === 'site.update' && k === 'verification' && op.verification) return [k, identityKeys(op.verification)];
          // And what a page is, fact by fact; choosing its type is a field of its own.
          if (op.type === 'page.update' && k === 'structuredData' && op.structuredData) return [k, identityKeys(op.structuredData)];
          // And each term's search title and description, by its grouping and ID.
          if (op.type === 'collection.update' && k === 'termSearch' && op.termSearch)
            return [k, op.termSearch.taxonomyId, op.termSearch.termId, termSearchText(op.termSearch) ?? ''];
          // And an entry's custom fields and groupings, each its own.
          if (op.type === 'entry.update' && (k === 'values' || k === 'terms') && v && typeof v === 'object')
            return [k, Object.keys(v).sort()];
          // A default table's step is its cell or column, by ID, as a placement's is.
          if (op.type === 'component.setPropDefault' && k === 'tableEdit' && op.tableEdit)
            return [k, op.tableEdit.action, op.tableEdit.rowId ?? null, op.tableEdit.columnId ?? null];
          return [k];
        })
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    })
  );
}

/**
 * The one text an edit to a term's archive types: its search title or its description. Undefined for an edit of both, of
 * neither, or of whether search engines may list it, which is a gesture.
 */
const termSearchText = (search: { seoTitle?: string; description?: string; noindex?: boolean }): 'seoTitle' | 'description' | undefined =>
  search.noindex !== undefined || (search.seoTitle === undefined) === (search.description === undefined)
    ? undefined
    : search.seoTitle !== undefined
      ? 'seoTitle'
      : 'description';

/** A list of lines (profile addresses, opening hours) or a map position, as the field it was typed in shows it. */
const listText = (v: unknown) => {
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join('\n');
  const geo = v && typeof v === 'object' ? (v as { latitude?: unknown; longitude?: unknown }) : null;
  return geo && typeof geo.latitude === 'number' && typeof geo.longitude === 'number'
    ? coordinatesText(geo as { latitude: number; longitude: number })
    : v;
};

/** A part of the crawler policy as the field it is typed in shows it: the paths, or the crawlers it also blocks, one per line. */
function crawlerPartText(key: string, v: unknown): string | null {
  if (key === 'disallowPaths' || key === 'alsoBlock') {
    if (Array.isArray(v)) return v.filter((x) => typeof x === 'string').join('\n');
    // As read from the project: the crawlers no list names that it keeps out.
    return v && typeof v === 'object'
      ? Object.keys(v)
          .filter((token) => (v as Record<string, unknown>)[token] === 'disallow')
          .join('\n')
      : '';
  }
  return shownValue(v);
}

/** The one part of the crawler policy an edit writes, as text; null when it writes more than one. */
function crawlerPolicyText(patch: unknown, read: (key: string) => unknown): string | null {
  const keys = patch && typeof patch === 'object' ? identityKeys(patch as Record<string, unknown>) : [];
  return keys.length === 1 ? crawlerPartText(keys[0], read(keys[0])) : null;
}

/** Text for a value a field holds or will hold, to show the author; null for structured values. */
export function shownValue(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

/** What the author typed into a batch: the value its first operation writes, when that is plain text. */
export function typedText(op: EditOperation): string | null {
  const o = op as Record<string, unknown>;
  if (
    op.type === 'page.update' ||
    op.type === 'site.update' ||
    op.type === 'asset.update' ||
    op.type === 'entry.update' ||
    op.type === 'brief.update' ||
    op.type === 'handover.update' ||
    op.type === 'task.update'
  ) {
    const key = Object.keys(o).find((k) => k !== 'type' && !TARGET_KEYS.has(k) && o[k] !== undefined);
    if (key === 'font') return shownValue((o.font as { family?: unknown } | undefined)?.family);
    if (key === 'visitorText') {
      const text = Object.values((o.visitorText as { text?: Record<string, unknown> } | undefined)?.text ?? {});
      return text.length === 1 ? shownValue(text[0]) : null;
    }
    if (key === 'siteText') {
      const patch = o.siteText as Record<string, unknown> | undefined;
      const text = SITE_TEXT_KEYS.map((k) => patch?.[k]).filter((v) => v !== undefined);
      return text.length === 1 ? shownValue(text[0]) : null;
    }
    if (key === 'identity' || key === 'structuredData' || key === 'verification' || key === 'storefront') {
      const given = Object.values((o[key] ?? {}) as Record<string, unknown>).filter((v) => v !== undefined);
      return given.length === 1 ? shownValue(listText(given[0])) : null;
    }
    if (key === 'crawlerPolicy') return crawlerPolicyText(o.crawlerPolicy, (k) => (o.crawlerPolicy as Record<string, unknown>)[k]);
    if (key === 'notFoundLinkText') return shownValue((o.notFoundLinkText as { label?: unknown } | undefined)?.label);
    // An integration's setting as typed (its site ID, domain, address...); a removal types nothing.
    if (key === 'integrations') {
      const typed = typedIntegration(op);
      if (!typed) return null;
      const given = (o.integrations as Record<string, Record<string, unknown> | null>)[typed.id];
      return given === null ? '' : settingsText(typed, given ?? {});
    }
    // One custom field's value.
    if (key === 'values') {
      const given = Object.values((o.values ?? {}) as Record<string, unknown>);
      return given.length === 1 ? shownValue(given[0]) : null;
    }
    return key ? shownValue(o[key]) : null;
  }
  if (op.type === 'node.rename' || op.type === 'component.rename') return shownValue(op.name);
  if (op.type === 'node.setBinding') return shownValue(op.eq ?? op.ne);
  if (op.type === 'token.rename') return shownValue(op.label);
  if (op.type === 'component.setPropDefault' && op.tableEdit) return shownValue(op.tableEdit.value);
  return shownValue(o.value);
}

/**
 * The integration settings an edit of the integrations types: those it gives (a script address gives two), or its first
 * (the one it is added by) when it removes it. None when it changes more than one integration.
 */
function typedIntegration(op: EditOperation): { id: IntegrationId; keys: string[] } | null {
  if (op.type !== 'site.update' || !op.integrations) return null;
  const ids = Object.keys(op.integrations).filter((k) => (op.integrations as Record<string, unknown>)[k] !== undefined);
  const id = ids.length === 1 ? ids[0] : undefined;
  if (!isIntegrationId(id)) return null;
  const given = Object.keys(op.integrations[id] ?? {}).filter((k) => (op.integrations![id] as Record<string, unknown>)[k] !== undefined);
  // A removal of a service with no setting names none.
  return {
    id,
    keys: given.length
      ? given
      : integration(id)
          .fields.slice(0, 1)
          .map((f) => f.key)
  };
}

/** Those settings' values as one text, the empty ones left out. */
function settingsText({ keys }: { keys: string[] }, settings: unknown): string | null {
  const values = keys.map((key) => shownValue((settings as Record<string, unknown>)[key]));
  return values.every((v) => v === null) ? null : values.filter(Boolean).join(', ');
}

/** What the field `op` writes holds, as read by `readField`, as text to show the author ("" when empty). */
export function shownField(op: EditOperation, read: unknown): string | null {
  const o = (read && typeof read === 'object' ? read : {}) as Record<string, unknown>;
  let v: unknown = read;
  if (op.type === 'entry.update') {
    v = Object.values(o)[0];
    // A custom field is read with its schema (see readField): its value is what it holds.
    if (op.values && o.values && typeof o.values === 'object') {
      const reads = Object.values(o.values as Record<string, { value?: unknown; schema?: { default?: unknown } | null }>);
      // A field the entry has no value of its own for shows its default.
      v = reads.length === 1 ? (reads[0]?.value !== undefined ? reads[0].value : reads[0]?.schema?.default) : undefined;
    }
  } else if (op.type === 'site.update' && op.integrations) {
    // An integration is shown by the settings typed for it, or nothing once it was removed.
    const typed = typedIntegration(op);
    const own = (o.integrations && typeof o.integrations === 'object' ? o.integrations : {}) as Record<string, unknown>;
    const settings = typed ? own[typed.id] : undefined;
    v = typed && settings && typeof settings === 'object' ? (settingsText(typed, settings) ?? undefined) : undefined;
  } else if (op.type === 'site.update' && op.crawlerPolicy) {
    const part = (o.crawlerPolicy && typeof o.crawlerPolicy === 'object' ? o.crawlerPolicy : {}) as Record<string, unknown>;
    return crawlerPolicyText(op.crawlerPolicy, (k) => part[k]);
  } else if (
    op.type === 'page.update' ||
    op.type === 'site.update' ||
    op.type === 'component.rename' ||
    op.type === 'brief.update' ||
    op.type === 'handover.update' ||
    op.type === 'task.update'
  )
    v = listText(Object.values(o)[0]);
  else if (op.type === 'collection.update') v = op.termSearch ? o.termSearch : op.seoTitle !== undefined ? o.seoTitle : o.description;
  else if (op.type === 'asset.update') {
    const asset = (o.asset ?? {}) as Record<string, unknown>;
    const key = Object.keys(op).find((k) => k !== 'type' && k !== 'assetId');
    v = key === 'font' ? (asset.font as { family?: unknown } | undefined)?.family : key ? asset[key] : undefined;
  } else if (op.type === 'token.set') v = o.override ?? (o.custom as { value?: unknown } | undefined)?.value;
  else if (op.type === 'token.rename') v = (o.custom as { label?: unknown } | undefined)?.label;
  else if (op.type === 'stylePreset.rename') v = o.name;
  else if (op.type === 'instance.setProp' && !op.itemId) v = o.value ?? (o.schema as { default?: unknown } | undefined)?.default;
  // A page list's empty card field shows its page's value, which is what the author sees there.
  else if (op.type === 'instance.setProp' && followsPage(o.value) && typeof o.shows === 'string' && o.shows.trim()) v = o.shows;
  // A condition is shown whole: what it reads and how, so a rule replaced by another is never shown as nothing.
  else if (op.type === 'node.setBinding') v = conditionText(o.value);
  // A table cell is its words, as the grid shows them.
  else if (tableStep(op)?.action === 'setCell') v = cellWords(o.value);
  else if (op.type !== 'node.rename') v = o.value;
  return blank(v) ? '' : shownValue(v);
}

/** A saved condition in words: `title is “Draft”`, "seats is not 1", "featured has a value"; undefined for none. */
function conditionText(c: unknown): string | undefined {
  const ref = conditionRef(c);
  if (!ref) return undefined;
  const name = '$state' in ref ? ref.$state : '$prop' in ref ? ref.$prop : '$item' in ref ? ref.$item : ref.$entry;
  if (!isComparison(c)) return `${name} has a value`;
  const shown = (v: unknown) => (typeof v === 'string' ? `“${v}”` : String(v));
  return 'eq' in c ? `${name} is ${shown(c.eq)}` : `${name} is not ${shown(c.ne)}`;
}

/** Where the field `op` writes is, in the author's words: a page title, "Header", a style or file name. */
export function placeOf(state: ProjectState, op: EditOperation): string {
  const o = op as Record<string, unknown>;
  if (typeof o.pageId === 'string') return has(state.pages, o.pageId)?.title ?? 'Page';
  if (typeof o.entryId === 'string' && typeof o.collectionId === 'string')
    return has(has(state.collections, o.collectionId)?.entries, o.entryId)?.title ?? 'Post';
  if (o.owner && typeof o.owner === 'object') {
    const owner = o.owner as OwnerRef;
    if (owner.kind === 'page') return has(state.pages, owner.id)?.title ?? 'Page';
    if (owner.kind === 'shell') return owner.id === 'footer' ? 'Footer' : 'Header';
    if (owner.kind === 'template') return `${has(state.collections ?? {}, owner.id)?.settings.name ?? 'Collection'} layout`;
    if (owner.kind === 'archive') return `${has(state.collections ?? {}, owner.id)?.settings.name ?? 'Collection'} index layout`;
    return has(state.components, owner.id)?.name ?? 'Component';
  }
  if (typeof o.tokenId === 'string')
    return [...siteTheme(state).tokens, ...state.tokens.custom].find((t) => t.id === o.tokenId)?.label ?? 'Site style';
  if (typeof o.assetId === 'string') return has(state.assets.assets, o.assetId)?.name ?? 'File';
  if (typeof o.definitionId === 'string') return has(state.components, o.definitionId)?.name ?? 'Component';
  if (op.type === 'brief.update') return 'Project brief';
  if (op.type === 'handover.update') return 'Handover note';
  if (isTaskOp(op)) return 'Project tasks';
  if (op.type === 'collection.update') {
    const c = has(state.collections ?? {}, op.collectionId);
    const name = c?.settings.name ?? 'Collection';
    const search = op.termSearch;
    const term = search ? has(has(c?.settings.taxonomies ?? {}, search.taxonomyId)?.terms ?? {}, search.termId) : undefined;
    // A term of another grouping says which, since two may have a term of one name.
    const which =
      search && search.taxonomyId !== 'tags' && search.taxonomyId !== 'categories'
        ? ` (${c ? groupingName(c, search.taxonomyId) : search.taxonomyId})`
        : '';
    return search
      ? `${term?.label ?? (search.taxonomyId === 'tags' ? 'Tag' : search.taxonomyId === 'categories' ? 'Category' : 'Term')}${which} archive of ${name}`
      : `${name} index`;
  }
  return 'Site settings';
}

/** A held edit's heading: its label and where it is, in parentheses as labels name it ("Edit heading (Home)"). A label
 *  that already ends with the place ("Edit Hero on Home") stands alone, so the place is never said twice. */
export function heldHeading(label: string, place: string): string {
  const t = label.trimEnd();
  // "Change browser title (Home)" and "Edit Heading in the Posts layout" name it as well.
  const bare = t.replace(/\)$/, '');
  const names = (tail: string) => bare.endsWith(` ${tail}`) || bare.endsWith(`(${tail}`);
  return t === place || [`on ${place}`, `in ${place}`, `in the ${place}`].some(names) || bare.endsWith(`(${place}`) ? t : `${t} (${place})`;
}

/** The element the field `op` writes belongs to, and where it is, in the author's words: "Split hero on Home",
 *  "Logo in Header". A field of no element (a page or site setting) is just where it is. */
export function whereOf(state: ProjectState, op: EditOperation): string {
  const o = op as Record<string, unknown>;
  const place = placeOf(state, op);
  if (!o.owner || typeof o.owner !== 'object' || typeof o.nodeId !== 'string') return place;
  const owner = o.owner as OwnerRef;
  const node = nodeOf(state, owner, o.nodeId);
  return typeof node === 'string' ? place : `${displayName(state, node)} ${owner.kind === 'page' ? 'on' : 'in'} ${place}`;
}

/** The most of a value a held edit's summary for the AI quotes. */
const SUMMARY_VALUE_MAX = 200;

/**
 * A held edit in words for the AI, told of it with the answer it was saved beside (#1281): what it is, where, and what
 * it wrote there, e.g. `Update site settings in Site settings (site.update: baseUrl = "https://example.com")`. The
 * values are what the field holds now, which a run with no tool to read it again cannot see otherwise.
 */
export function heldSummary(state: ProjectState, operations: EditOperation[], label: string): string {
  const where = [...new Set(operations.map((op) => whereOf(state, op)))].join(', ');
  const shown = (v: unknown) => {
    const text = JSON.stringify(v) ?? 'null';
    return text.length > SUMMARY_VALUE_MAX ? `${text.slice(0, SUMMARY_VALUE_MAX)}…` : text;
  };
  const writes = operations.map((op) => {
    const o = op as Record<string, unknown>;
    // The to-do list is the author's alone (#1927): the AI is told which of a task's fields changed, never what they say
    // or which task it was (an ID written by hand can say something too).
    const target = isTaskOp(op)
      ? []
      : Object.keys(o)
          .filter((k) => TARGET_KEYS.has(k) && (typeof o[k] === 'string' || typeof o[k] === 'number'))
          .map((k) => `${k} ${JSON.stringify(o[k])}`);
    const fields = Object.keys(o)
      .filter((k) => k !== 'type' && !TARGET_KEYS.has(k) && o[k] !== undefined)
      .map((k) => (isTaskOp(op) ? k : `${k} = ${shown(o[k])}`));
    return `${op.type}${target.length ? ` ${target.join(' ')}` : ''}: ${fields.join(', ')}`;
  });
  return `${label} in ${where} (${writes.join('; ')})`;
}

export type HeldAction = 'save-now' | 'stop-apply' | 'apply' | 'replace' | 'copy' | 'retry' | 'discard' | 'dismiss';

/** The most of a field's text a held edit's status quotes. */
const QUOTE_MAX = 120;

/** What a held edit's row says, and the actions it offers, in each phase. */
export function heldPrompt(
  h: {
    phase: string;
    text: string | null;
    currentText?: string | null;
    note?: string;
    stopping?: boolean;
    writing?: boolean;
    cause?: 'elsewhere' | 'offline';
    uncertain?: boolean;
    waitsForEnd?: boolean;
    save?: 'failed' | 'unfinished' | 'blocked';
  },
  aiBusy: boolean,
  phase: 'working' | 'asking' | 'checking' | 'stopping' | 'keeping' | null = null,
  /** The AI waits for an answer its held edits can be saved beside, without stopping it (#1281). */
  saveable = false
): { message: string; actions: HeldAction[] } {
  // Said in the row's status, which is read out: long text (working notes) is cut short there, and shown in full above it.
  const quote = (t: string | null | undefined) =>
    t === '' ? 'nothing' : t ? `“${t.length > QUOTE_MAX ? `${t.slice(0, QUOTE_MAX).trimEnd()}…` : t}”` : null;
  // Its save did not reach the project's folder (#1435): the note says why and what to do. Nothing more is saved until
  // Retry in Project health (#3840), or a reopen, finishes one that did not finish, so neither that one nor one refused
  // meanwhile (`blocked`) is tried again here. Retry finishes the first, so dismissing its row leaves that to happen,
  // where discarding would say the edit goes; one refused meanwhile goes with its row, or is saved again once it is done.
  if (h.phase === 'failed' && h.save) {
    const copy: HeldAction[] = h.text ? ['copy'] : [];
    const message =
      h.note ??
      (h.save === 'unfinished'
        ? 'This edit is not saved yet. Choose Retry in Project health to finish saving it.'
        : 'This edit could not be saved.');
    if (h.save === 'unfinished') return { message, actions: [...copy, 'dismiss'] };
    return { message, actions: h.save === 'blocked' ? [...copy, 'discard'] : ['retry', ...copy, 'discard'] };
  }
  // Typed into a field that changed somewhere else meanwhile (a file saved outside the app): both are kept, the
  // newer value in the project and the typed text here, until the author chooses.
  if (h.cause === 'elsewhere' && (h.phase === 'changed' || h.phase === 'failed')) {
    const copy: HeldAction[] = h.text ? ['copy'] : [];
    if (h.phase === 'failed')
      return { message: `Not saved: ${h.note ?? 'the change could not be made.'}`, actions: ['retry', ...copy, 'discard'] };
    const now = quote(h.currentText);
    return {
      message: `Not saved: this changed somewhere else while you were typing${now ? ` and now holds ${now}` : ''}. Replace it with your edit, or keep it and discard yours?`,
      actions: ['replace', ...copy, 'discard']
    };
  }
  // Typed in a live session's host's project while the connection was down (#4650): sent once it is back, unless the
  // host changed what it writes meanwhile, which is never written over. Its words can be copied or let go throughout.
  if (h.cause === 'offline' && h.phase !== 'applying') {
    const copy: HeldAction[] = h.text ? ['copy'] : [];
    if (h.phase === 'waiting')
      return {
        message: h.uncertain
          ? 'Not confirmed: the connection dropped as this was sent. It is checked against the host’s project once the connection is back.'
          : 'Not sent yet: you’re offline from the live session. It is sent once the connection is back, unless the host changes this first.',
        actions: [...copy, 'discard']
      };
    if (h.phase === 'changed') {
      const now = quote(h.currentText);
      return {
        message: h.uncertain
          ? `Not confirmed: the connection dropped as this was sent, so the host may have it${now ? `. This now holds ${now}` : ''}. Copy your text to keep it.`
          : `Not sent: the host changed this while you were offline${now ? ` and it now holds ${now}` : ''}. Copy your text to keep it.`,
        actions: [...copy, 'discard']
      };
    }
    if (h.phase === 'failed')
      return { message: `Not sent: ${h.note ?? 'the change could not be made.'}`, actions: ['retry', ...copy, 'discard'] };
  }
  switch (h.phase) {
    case 'applying':
      // Once the write is on its way it cannot be called back, so nothing is offered.
      if (h.writing) return { message: 'Saving your edit.', actions: [] };
      return {
        message: h.stopping
          ? 'Stopping the AI. Your edit is applied once its changes are undone.'
          : 'Checking your edit before it is applied.',
        actions: ['discard']
      };
    case 'changed': {
      const now = quote(h.currentText);
      return {
        message: `Not applied: this changed while the AI was working${now ? ` and now holds ${now}` : ''}. Replace it with your edit?`,
        actions: ['replace', 'discard']
      };
    }
    case 'gone':
      return {
        message: `Not applied: the ${h.note ?? 'item'} this edit was for no longer exists, so there is nothing to apply it to.${h.text ? ' Copy your text to use it elsewhere.' : ''}`,
        actions: h.text ? ['copy', 'discard'] : ['discard']
      };
    case 'failed':
      return { message: `Not applied: ${h.note ?? 'the change could not be made.'}`, actions: ['retry', 'discard'] };
  }
  // While the AI waits for an answer, nothing moves under the edit: it can be saved now, unless the request changed
  // what it writes (`waitsForEnd`), when it waits for the request to end as it would while the AI works.
  const now: HeldAction[] = aiBusy && phase === 'asking' && saveable && !h.waitsForEnd && h.cause !== 'elsewhere' ? ['save-now'] : [];
  // Stopped, what it finished being checked and kept (#6943): applying this now would undo what the author keeps.
  if (aiBusy && phase === 'keeping')
    return { message: 'Not saved yet: the AI is stopping and its changes are being checked, then kept.', actions: ['discard'] };
  if (aiBusy)
    return {
      message: `Not saved yet: the AI is ${phase === 'asking' ? 'waiting for your answer' : phase === 'stopping' ? 'stopping' : 'working'}.${h.note ? ` ${h.note}` : ''}`,
      actions: [...now, 'stop-apply', 'discard']
    };
  return {
    message: 'Not saved yet: the AI has finished. Your edit is checked against its changes before it is applied.',
    actions: ['apply', 'discard']
  };
}
