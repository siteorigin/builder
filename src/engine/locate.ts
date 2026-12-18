import type { EditorDestination, LocatedDestination } from '@shared/api';
import { SITE_SETTINGS_GROUP_LIST, SITE_SETTINGS_SECTION_NAMES } from '@shared/site-settings';
import { isBinding, type ListItem, type NodeTree, type OwnerRef, type ProjectState, type PropSchema } from '@shared/types';
import { groupFields, listItemImage, listRowTitle } from '@shared/fields';
import { effectiveItem } from '@shared/page-teasers';
import { itemActionHidden } from './item-actions';
import { displayName } from './tree';
import { pageShowing, partName, showsPart } from '@shared/page-shell';
import { collectionHasBody, collectionKind, entryNoun, hasArchivePages, hasDetailPages, isSyncedCollection } from '@shared/collections';
import { hasDarkPalette } from '@shared/color-scheme';
import { articleProblem, richTextToPlain } from '@shared/richtext';
import { agentDiscovery } from '@shared/llms';
import { SITE_VISIBILITY_LABELS, siteVisibility, visibilityNoindex } from '@shared/site-visibility';
import { webMcpOn } from '@shared/webmcp';
import { SEARCH_PROVIDERS, searchProvider } from '@shared/site-search';
import { CRAWLER_PRESET_LABELS, crawlerRules } from '@shared/crawler-policy';
import { VERIFICATION_SERVICES, verificationSet } from '@shared/site-verification';
import { asksConsent } from '@shared/integrations';
import { ENTITY_KIND_LABELS, ENTITY_KIND_UNSET_LABEL, isEntityKind } from '@shared/site-identity';
import { PAGE_STRUCTURED_TYPE_LABELS, inspectPageStructuredData } from '@shared/page-structured-data';
import { ENTRY_STRUCTURED_TYPE_LABELS, entryType } from '@shared/entry-structured-data';
import { translationReview } from '@shared/translation-review';
import { effectiveTokens } from './effective-tokens';
import { placementHiddenProps, unusedProps } from './unused-props';
import { cellText, columnTitle, readTable, rowTitle as tableRowTitle } from './table';

/** A content field of a placed component, named by IDs. */
export type FieldTarget = Omit<Extract<EditorDestination, { kind: 'prop' }>, 'kind'>;

/**
 * Where a field is now. `path` is what the editor shows on the way to it; `pageId` is the page to open a page's or
 * the shared header's or footer's field on (a layout's or a component design's opens where it is edited). A failure
 * has a `message` for the author and a `hint` that lists what the AI could have named instead. `description` is what
 * the field's schema says it does, when it says anything: a table's covers its rows, cells and column names too.
 */
export type Located =
  | { ok: true; pageId?: string; owner: OwnerRef; path: string[]; value: unknown; shown?: string; description?: string }
  | { ok: false; message: string; hint?: string };
/** Where any place the AI can point to is now: `path` is the labels the editor shows on the way to it. */
export type LocatedPlace =
  { ok: true; path: string[]; value: unknown; shown?: string; description?: string } | { ok: false; message: string; hint?: string };

const has = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);
/** For a choice, the option label the Inspector shows for a stored value. */
const shownAs = (schema: PropSchema, value: unknown): { shown?: string } => {
  const option = schema.type === 'enum' ? schema.options.find((o) => o.value === value) : undefined;
  return option && option.label !== value ? { shown: option.label } : {};
};
const describedAs = (schema: PropSchema): { description?: string } => (schema.description ? { description: schema.description } : {});
const fieldsOf = <T extends PropSchema>(schemas: Record<string, T>, hidden: string[] = []) =>
  groupFields(
    Object.entries(schemas)
      .filter(([key]) => !hidden.includes(key))
      .map(([key, schema]) => ({ key, schema, data: null }))
  );

/**
 * Find a content field the way the Inspector shows it: the placed component, its Content section, the field's
 * group or list, the list item by its title, then the field by its visible label. The labels come from the same
 * grouping the Inspector renders with, so an answer that quotes them matches what the author sees. The field is
 * found by IDs, so it is still found after its component or item moves on its page, and is reported gone once it is.
 */
export function locateField(state: ProjectState, target: FieldTarget, currentPageId?: string | null): Located {
  const { owner, nodeId, prop } = target;
  let tree: NodeTree | undefined;
  let pageId: string | undefined;
  let where: string;
  let gone: string;
  if (owner?.kind === 'page') {
    // Only on its own page: a component moves within its page, and one on another page with the same ID (copied
    // documents can share IDs) is not the one that was found.
    const page = has(state.pages, owner.id);
    if (!page) return { ok: false, message: 'That page is no longer in the site.' };
    if (!has(page.nodes, nodeId)) return { ok: false, message: `That component is no longer on ${page.title}.` };
    tree = page;
    pageId = page.id;
    where = page.title;
    gone = `on ${page.title}`;
  } else if (owner?.kind === 'shell' && (owner.id === 'header' || owner.id === 'footer')) {
    tree = state.site.shell[owner.id];
    // The page being viewed when it shows this part, else the first page that does: pages choose each on its own.
    // A language's own version shows on that language's pages (shared/shell-languages.ts).
    pageId = pageShowing(state, owner.id, currentPageId, nodeId);
    if (!pageId) return { ok: false, message: `No page shows ${partName(owner.id)}.` };
    where = owner.id === 'header' ? 'Header' : 'Footer';
    gone = `in the shared ${owner.id}`;
  } else if (owner?.kind === 'template' || owner?.kind === 'archive') {
    // A collection's layout, named as the Inspector heads it: "Posts layout", "Posts index layout".
    const collection = has(state.collections ?? {}, owner.id);
    if (!collection) return { ok: false, message: 'That collection is no longer in the site.' };
    const layout = owner.kind === 'template' ? collection.settings.template : collection.settings.archiveTemplate;
    if (!layout || typeof layout !== 'object')
      return {
        ok: false,
        message: `The ${collection.settings.name} collection has no ${owner.kind === 'template' ? '' : 'index '}layout.`
      };
    // An index layout shows on the collection's index, and one turned off has nowhere to show it.
    if (owner.kind === 'archive' && !hasArchivePages(collection.settings))
      return { ok: false, message: `The ${collection.settings.name} collection has no index page, so its index layout cannot be opened.` };
    tree = layout;
    where = `${collection.settings.name} ${owner.kind === 'template' ? '' : 'index '}layout`;
    gone = `in the ${where}`;
  } else if (owner?.kind === 'component') {
    // A component placed inside another component's design, edited in Component Studio.
    const design = has(state.components, owner.id);
    if (!design || design.kind !== 'managed' || !design.tree)
      return { ok: false, message: 'That component design is no longer in the project.' };
    // Component Studio edits the project's own components; a theme's is copied before it is changed.
    if (design.owner !== 'project') return { ok: false, message: `${design.name} is a theme component: its design is not edited here.` };
    tree = design.tree;
    where = design.name;
    gone = `in the ${design.name} design`;
  } else
    return {
      ok: false,
      message:
        'Only fields of a component placed on a page, in the shared header or footer, in a collection layout or in a component design can be opened in the Inspector.'
    };
  const node = has(tree?.nodes, nodeId);
  if (!node) return { ok: false, message: `That component is no longer ${gone}.` };
  if (node.kind !== 'instance')
    return {
      ok: false,
      message: 'Only the Content fields of a placed component can be opened in the Inspector.',
      hint: `"${nodeId}" is a ${node.kind} element. Name the component it belongs to and the property bound to it.`
    };
  const def = has(state.components, node.definitionId);
  if (!def) return { ok: false, message: 'That component is missing from the project.' };
  const name = displayName(state, node);
  // Content leaves out the settings that change nothing as the others stand: a contact form's unused services, a
  // header's logo size without a logo, an embed's height with an aspect ratio, a video's playback unless it is a file,
  // what the Posts section's layout does not use.
  const groups = fieldsOf(def.properties, placementHiddenProps(state, def, node.props, node.variants, node.listSources));
  const group = groups.find((g) => g.items.some((i) => i.key === prop));
  const entry = group?.items.find((i) => i.key === prop);
  // Kept for when the design shows it again (#6508): said, since the placement still holds a value for it.
  if (!entry && unusedProps(state, def).includes(prop))
    return {
      ok: false,
      message: `Nothing in the design of ${name} shows ${def.properties[prop].label}, so it has no field in its Content.`,
      hint: 'Its value is kept. Show the property in the component’s design to bring the field back.'
    };
  const keys = (gs: typeof groups) => gs.flatMap((g) => g.items.map((i) => i.key)).join(', ');
  if (!group || !entry) return { ok: false, message: `${name} has no such field in its Content.`, hint: `Its fields: ${keys(groups)}.` };
  // A property bound to something else (an entry's field in a layout, the design's own property, each item of a list)
  // has no field of its own in Content.
  if (isBinding(has(node.props, prop)))
    return {
      ok: false,
      message: `${entry.label ?? entry.schema.label} in ${name} is filled in by the ${where}${owner.kind === 'component' ? ' design' : ''}, not set here.`
    };
  // A button inside a declared group ("Actions") is a group of its own within it.
  const inner = group.groups?.find((g) => g.items.some((i) => i.key === prop));
  const head = [where, name, 'Content', ...(group.title ? [group.title] : []), ...(inner?.title ? [inner.title] : [])];
  const schema = entry.schema as PropSchema;
  if (schema.type === 'object') {
    // An object shows its fields under its own name; one field is opened by `field`.
    if (target.itemId !== undefined)
      return {
        ok: false,
        message: `${schema.label} is an object, not a list.`,
        hint: `Leave out itemId; give field, one of ${Object.keys(schema.fields).join(', ')}.`
      };
    const objectValue = has(node.props, prop) ?? schema.default;
    if (target.field === undefined)
      return {
        ok: true,
        ...(pageId ? { pageId } : {}),
        owner,
        path: [...head, entry.label ?? schema.label],
        value: objectValue,
        ...describedAs(schema)
      };
    const f = has(schema.fields, target.field);
    if (!f)
      return {
        ok: false,
        message: `${schema.label} has no field "${target.field}".`,
        hint: `Its fields: ${Object.keys(schema.fields).join(', ')}.`
      };
    const fieldValue =
      objectValue && typeof objectValue === 'object' && Object.hasOwn(objectValue, target.field)
        ? (objectValue as Record<string, unknown>)[target.field]
        : f.default;
    return {
      ok: true,
      ...(pageId ? { pageId } : {}),
      owner,
      path: [...head, entry.label ?? schema.label, f.label],
      value: fieldValue,
      ...shownAs(f, fieldValue),
      ...describedAs(f)
    };
  }
  if (schema.type === 'table') {
    // A table shows its rows, each a disclosure holding one field per column, then its columns' names: a cell is
    // named by its row (itemId) and column (field), a column's name by field alone.
    const table = readTable(has(node.props, prop) ?? schema.default, schema.default);
    const at = [...head, entry.label ?? schema.label];
    if (target.itemId === undefined && target.field === undefined)
      return { ok: true, ...(pageId ? { pageId } : {}), owner, path: at, value: table, ...describedAs(schema) };
    // Names cut short, so a full table's every ID fits in the reply.
    const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);
    const listed = `Rows: ${table.rows.map((r, i) => `${r.id} (${short(tableRowTitle(table, r, i))})`).join(', ') || 'none'}. Columns: ${table.columns.map((c, i) => `${c.id} (${short(columnTitle(c, i))})`).join(', ') || 'none'}.`;
    const ci = target.field === undefined ? -1 : table.columns.findIndex((c) => c.id === target.field);
    if (target.field !== undefined && ci < 0)
      return {
        ok: false,
        message: `${schema.label} in ${name} no longer has that column.`,
        hint: `Give field as a column ID, and itemId as a row ID for one cell. ${listed}`
      };
    const column = table.columns[ci];
    if (target.itemId === undefined)
      return {
        ok: true,
        ...(pageId ? { pageId } : {}),
        owner,
        path: [...at, 'Columns', columnTitle(column, ci)],
        value: typeof column.label === 'string' ? column.label : '',
        ...describedAs(schema)
      };
    const ri = table.rows.findIndex((r) => r.id === target.itemId);
    if (ri < 0)
      return {
        ok: false,
        message: `${schema.label} in ${name} no longer has that row.`,
        hint: `Give itemId as a row ID, and field as a column ID for one cell. ${listed}`
      };
    const row = table.rows[ri];
    const rowAt = [...at, 'Rows', tableRowTitle(table, row, ri)];
    // A whole row: each column's text in order, by the name its field shows (two columns may share a name).
    if (!column)
      return {
        ok: true,
        ...(pageId ? { pageId } : {}),
        owner,
        path: rowAt,
        value: table.columns.map((c, i) => ({ column: columnTitle(c, i), text: cellText(row, c.id) })),
        ...describedAs(schema)
      };
    return {
      ok: true,
      ...(pageId ? { pageId } : {}),
      owner,
      path: [...rowAt, columnTitle(column, ci)],
      value: cellText(row, column.id),
      ...describedAs(schema)
    };
  }
  if (schema.type !== 'list') {
    if (target.itemId !== undefined || target.field !== undefined)
      return { ok: false, message: `${schema.label} is a single field, not a list.`, hint: 'Leave out itemId and field.' };
    const value = has(node.props, prop) ?? schema.default;
    return {
      ok: true,
      ...(pageId ? { pageId } : {}),
      owner,
      path: [...head, entry.label ?? schema.label],
      value,
      ...shownAs(schema, value),
      ...describedAs(schema)
    };
  }
  const value = has(node.props, prop) ?? schema.default;
  const items = (Array.isArray(value) ? value : []).filter((it): it is ListItem => !!it && typeof it === 'object');
  const itemFields = fieldsOf(schema.fields);
  // A row is named as the Inspector shows it: a page list's card by its page's title while it has none of its own.
  const rowTitle = (it: ListItem, i: number) => {
    const shown = effectiveItem(state, schema, it);
    return listRowTitle(schema, shown, i, listItemImage(schema, shown, state.assets.assets)?.name);
  };
  const listed = `Items: ${items.map((it, i) => `${it.id} (${rowTitle(it, i)})`).join(', ') || 'none'}. Item fields: ${keys(itemFields)}.`;
  if (target.itemId === undefined || target.field === undefined)
    return {
      ok: false,
      message: `${schema.label} is a list: open one field of one ${schema.itemLabel.toLowerCase()}.`,
      hint: `Give itemId and field. ${listed}`
    };
  const index = items.findIndex((it) => it.id === target.itemId);
  if (index < 0)
    return { ok: false, message: `${schema.label} in ${name} no longer has that ${schema.itemLabel.toLowerCase()}.`, hint: listed };
  // An item's link its click action doesn't follow has no field in its row (#4093).
  const unused = itemActionHidden(def, prop, items[index]);
  const rowFields = unused.length ? fieldsOf(schema.fields, unused) : itemFields;
  const itemGroup = rowFields.find((g) => g.items.some((i) => i.key === target.field));
  const itemInner = itemGroup?.groups?.find((g) => g.items.some((i) => i.key === target.field));
  const field = itemGroup?.items.find((i) => i.key === target.field);
  if (!itemGroup || !field)
    return {
      ok: false,
      message: `A ${schema.itemLabel.toLowerCase()} has no such field.`,
      hint: rowFields === itemFields ? listed : `Fields of this ${schema.itemLabel.toLowerCase()}: ${keys(rowFields)}.`
    };
  // A page list's card field that follows its page reads as the page's value, as the card shows it.
  const item = items[index];
  const itemValue = has(effectiveItem(state, schema, item), target.field);
  return {
    ok: true,
    ...(pageId ? { pageId } : {}),
    owner,
    path: [
      ...head,
      schema.label,
      rowTitle(item, index),
      ...(itemGroup.title ? [itemGroup.title] : []),
      ...(itemInner?.title ? [itemInner.title] : []),
      field.label ?? field.schema.label
    ],
    value: itemValue,
    ...shownAs(field.schema as PropSchema, itemValue),
    ...describedAs(field.schema as PropSchema)
  };
}

type SiteField = Extract<EditorDestination, { kind: 'site' }>['field'];
type PageField = Extract<EditorDestination, { kind: 'pageSeo' }>['field'];
/** The fields the assistant locates: not the entry's pictures, which only a finding leads to. */
type EntryField = Exclude<Extract<EditorDestination, { kind: 'entry' }>['field'], 'featuredImage' | 'socialImage'>;

/** An image setting's value as the editor names it: the library image's name, or none. */
const imageNamed = (state: ProjectState, id: unknown) => (typeof id === 'string' && id ? (has(state.assets.assets, id)?.name ?? id) : null);
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Each site setting under Site settings: its section, the group inside it when it has one, and the control's label
 * (see SiteDetails, AgentDiscovery, CrawlerPolicy, SiteSearchFields and RedirectsManager), with the value it holds.
 */
function siteSetting(state: ProjectState, field: SiteField): { path: string[]; value: unknown } {
  const site = state.site;
  const identity = record(site.identity);
  const details = (group: string, label: string, value: unknown) => ({ path: ['Site details', group, label], value });
  switch (field) {
    case 'name':
      return details('Website', 'Site name', site.name);
    case 'description':
      return details('Website', 'Default search description', site.description);
    case 'baseUrl':
      return details('Website', 'Public URL', site.baseUrl);
    case 'favicon':
      return details('Images', 'Favicon', imageNamed(state, site.favicon));
    case 'socialImage':
      return details('Images', 'Social sharing image', imageNamed(state, site.socialImage));
    case 'identity':
      return details(
        'Publisher',
        'Published by',
        isEntityKind(identity.kind) ? ENTITY_KIND_LABELS[identity.kind] : ENTITY_KIND_UNSET_LABEL
      );
    case 'language':
      return details('Language and direction', 'Language', site.language);
    case 'privacyConsent':
      return { path: ['Integrations', 'Ask visitors for consent'], value: asksConsent(site) };
    case 'publisherUrl':
      return details('Publisher', 'Home page', identity.url ?? null);
    case 'logo':
      return details('Publisher', identity.kind === 'Person' ? 'Publisher photo' : 'Publisher logo', imageNamed(state, identity.logo));
    case 'sameAs':
      return details('Publisher', 'Profiles', identity.sameAs ?? []);
    case 'noindex':
      return { path: ['Site visibility', 'Hide from search engines'], value: visibilityNoindex(site) };
    case 'visibility':
      return { path: ['Site visibility', 'Who can see the site'], value: SITE_VISIBILITY_LABELS[siteVisibility(site)] };
    case 'llmsTxt':
      return { path: ['AI agents', 'Page index for AI tools'], value: agentDiscovery(site).llmsTxt };
    case 'webmcp':
      return { path: ['AI agents', 'Forms and search for browser assistants'], value: webMcpOn(site) };
    case 'crawlerPolicy':
      return { path: ['Crawlers', 'Crawler policy'], value: CRAWLER_PRESET_LABELS[crawlerRules(site).preset] };
    case 'notFound':
      // Its wording, links and search box are each their own setting, so none stands for the page.
      return { path: ['Not-found page'], value: null };
    case 'redirects':
      // The list holds the redirects the site keeps for addresses its pages had too, so no count is given here.
      return { path: ['Redirects'], value: null };
    case 'verification': {
      // Which search engines have a code: the codes themselves are on the way there.
      const set = verificationSet(site).map((id) => VERIFICATION_SERVICES.find((s) => s.id === id)!.name);
      return { path: ['Search engine verification'], value: set.length ? set.join(', ') : null };
    }
    case 'headCode':
      return { path: ['Custom code', 'Head code'], value: clipped(typeof site.headCode === 'string' ? site.headCode : '') };
    case 'search': {
      const provider = searchProvider(site);
      return { path: ['Site search'], value: SEARCH_PROVIDERS.find(([id]) => id === provider)?.[1] ?? provider };
    }
  }
}

/** The sections of a page's own settings (see the page Inspector), and the label of each setting in them. */
const PAGE_SETTINGS: Record<PageField, [section: string, label: string]> = {
  pageTitle: ['Page', 'Title'],
  route: ['Page', 'Address'],
  draft: ['Page', 'Keep as draft'],
  showHeader: ['Header & footer', 'Show shared header'],
  showFooter: ['Header & footer', 'Show shared footer'],
  title: ['Search & sharing', 'Search title'],
  description: ['Search & sharing', 'Description'],
  socialTitle: ['Search & sharing', 'Sharing title'],
  socialDescription: ['Search & sharing', 'Sharing description'],
  socialImage: ['Search & sharing', 'Sharing image'],
  noindex: ['Search & sharing', 'Hide from search engines'],
  canonical: ['Search & sharing', 'Canonical URL'],
  structuredData: ['Structured data', 'Page type'],
  translationReview: ['Translation review', 'Mark up to date']
};
export const SITE_FIELDS: readonly SiteField[] = [
  'name',
  'description',
  'baseUrl',
  'favicon',
  'socialImage',
  'identity',
  'language',
  'privacyConsent',
  'publisherUrl',
  'logo',
  'sameAs',
  'llmsTxt',
  'webmcp',
  'crawlerPolicy',
  'redirects',
  'search',
  'headCode',
  'verification',
  'noindex',
  'visibility',
  'notFound'
];
export const PAGE_FIELDS = Object.keys(PAGE_SETTINGS) as PageField[];
export const ENTRY_FIELDS: readonly EntryField[] = [
  'title',
  'excerpt',
  'seoTitle',
  'seoDescription',
  'socialTitle',
  'socialDescription',
  'canonical',
  'structuredType',
  'body'
];

/** The longest text value a located field reports: a post's whole text is not what the author asked to find. */
const VALUE_CHARS = 400;
const clipped = (v: string) => {
  const chars = Array.from(v);
  return chars.length > VALUE_CHARS ? `${chars.slice(0, VALUE_CHARS).join('')}…` : v;
};

/**
 * Find any place the AI can point the author to, by the labels the editor shows on the way to it: a site setting or
 * colour in Site settings or Site styles, a page's own setting in the Inspector, a field of a collection entry in its writer, or a
 * placed component's content field (see locateField). It is found by IDs, so it is reported gone once it is.
 */
export function locate(state: ProjectState, dest: LocatedDestination, currentPageId?: string | null): LocatedPlace {
  if (dest.kind === 'site') {
    if (!SITE_FIELDS.includes(dest.field))
      return { ok: false, message: 'Site settings have no such setting.', hint: `Its settings: ${SITE_FIELDS.join(', ')}.` };
    const { path, value } = siteSetting(state, dest.field);
    // Every site setting is in Site settings, in its group (#2894, #2896): the group's name once, then the section's.
    const group =
      path[0] === 'Site details'
        ? undefined
        : SITE_SETTINGS_GROUP_LIST.find((g) => g.sections.some((x) => SITE_SETTINGS_SECTION_NAMES[x] === path[0]))?.label;
    return { ok: true, path: ['Site settings', ...(group && group !== path[0] ? [group] : []), ...path], value };
  }
  if (dest.kind === 'colors') {
    const dual = hasDarkPalette(state.tokens);
    if (dest.scheme === 'dark' && !dual)
      return { ok: false, message: 'The site has only one palette: it has no dark colors.', hint: 'Use scheme "light".' };
    const palette = dual ? [dest.scheme === 'dark' ? 'Dark colors' : 'Light colors'] : [];
    const colors = effectiveTokens(state, dest.scheme).filter((t) => t.group === 'color');
    if (dest.token === undefined) return { ok: true, path: ['Site styles', 'Colors', ...palette], value: null };
    const token = colors.find((t) => t.id === dest.token);
    if (!token)
      return {
        ok: false,
        message: 'Colors has no such color.',
        hint: `Its colors: ${colors.map((t) => `${t.id} (${t.label})`).join(', ')}.`
      };
    return { ok: true, path: ['Site styles', 'Colors', ...palette, token.label], value: token.value };
  }
  if (dest.kind === 'pageSeo') {
    const page = has(state.pages, dest.pageId);
    if (!page) return { ok: false, message: 'That page is no longer in the site.' };
    const setting = has(PAGE_SETTINGS, dest.field);
    if (!setting) return { ok: false, message: 'A page has no such setting.', hint: `Its settings: ${PAGE_FIELDS.join(', ')}.` };
    const home = state.site.homePageId === page.id;
    // The Home page is always published, and always at /.
    if (dest.field === 'draft' && home) return { ok: false, message: 'The home page is always published: it has no draft setting.' };
    // Shown only while another version changed since this one was last updated (#2127).
    const review = translationReview(state, page);
    if (dest.field === 'translationReview' && !review.length)
      return {
        ok: false,
        message: 'No version of this page in another language has changed since it was last updated: it has no Translation review.'
      };
    const seo = record(page.seo);
    const values: Record<PageField, unknown> = {
      pageTitle: page.title,
      route: home ? '/' : page.route,
      draft: !!page.draft,
      showHeader: showsPart(page, 'header'),
      showFooter: showsPart(page, 'footer'),
      title: seo.title ?? '',
      description: seo.description ?? '',
      socialTitle: seo.socialTitle ?? '',
      socialDescription: seo.socialDescription ?? '',
      socialImage: imageNamed(state, seo.socialImage),
      noindex: !!seo.noindex,
      canonical: seo.canonical ?? '',
      structuredData: PAGE_STRUCTURED_TYPE_LABELS[inspectPageStructuredData(seo.structuredData).type],
      translationReview:
        review
          .filter((e) => e.state === 'pending')
          .map((e) => e.page.title)
          .join(', ') || null
    };
    return { ok: true, path: [page.title, ...setting], value: values[dest.field] };
  }
  if (dest.kind === 'entry') {
    const collection = has(state.collections ?? {}, dest.collectionId);
    if (!collection) return { ok: false, message: 'That collection is no longer in the site.' };
    const entry = has(collection.entries, dest.entryId);
    const name = collection.settings.name;
    if (!entry) return { ok: false, message: `That entry is no longer in ${name}.` };
    if (isSyncedCollection(collection.settings))
      return { ok: false, message: `${name} is synced from an external source: its entries are changed there, not in the editor.` };
    // The writer's own labels (see PostWriter and PostSearchFields): a record's excerpt is in its own form, and a
    // collection without pages of its own has no search settings.
    const noun = entryNoun(collection);
    // An entry without a title is listed in Content as Untitled.
    const head = ['Content', name, typeof entry.title === 'string' && entry.title ? entry.title : 'Untitled'];
    const paged = hasDetailPages(collection.settings);
    const fields: Record<EntryField, string[] | string> = {
      title: [`${noun} title`],
      excerpt: collectionKind(collection.settings) === 'structured' ? ['Excerpt'] : [`${noun} details`, 'Excerpt'],
      seoTitle: paged ? ['Search & sharing', 'Search title'] : `${name} has no pages of its own, so its entries have no search settings.`,
      seoDescription: paged
        ? ['Search & sharing', 'Description']
        : `${name} has no pages of its own, so its entries have no search settings.`,
      socialTitle: paged
        ? ['Search & sharing', 'Sharing title']
        : `${name} has no pages of its own, so its entries have no search settings.`,
      socialDescription: paged
        ? ['Search & sharing', 'Sharing description']
        : `${name} has no pages of its own, so its entries have no search settings.`,
      canonical: paged ? ['Search & sharing', 'Canonical URL'] : `${name} has no pages of its own, so its entries have no search settings.`,
      structuredType: paged
        ? ['Search & sharing', 'Search engines read it as']
        : `${name} has no pages of its own, so its entries have no search settings.`,
      body: collectionHasBody(collection.settings) ? [`${noun} text`] : `Entries of ${name} have no text of their own.`
    };
    const at = has(fields, dest.field);
    if (at === undefined) return { ok: false, message: 'An entry has no such field.', hint: `Its fields: ${ENTRY_FIELDS.join(', ')}.` };
    if (typeof at === 'string') return { ok: false, message: at };
    if (dest.field === 'body') {
      // Text the writer cannot read is shown there as unreadable, with nothing to edit.
      const problem = articleProblem(entry.body);
      if (problem) return { ok: false, message: `The text of ${head[2]} cannot be edited in the writer: ${problem}` };
      return { ok: true, path: [...head, ...at], value: clipped(richTextToPlain(entry.body)) };
    }
    const seo = record(entry.seo);
    const values: Record<Exclude<EntryField, 'body'>, unknown> = {
      title: entry.title,
      excerpt: entry.excerpt ?? '',
      seoTitle: seo.title ?? '',
      seoDescription: seo.description ?? '',
      socialTitle: seo.socialTitle ?? '',
      socialDescription: seo.socialDescription ?? '',
      canonical: seo.canonical ?? '',
      structuredType: ENTRY_STRUCTURED_TYPE_LABELS[entryType(collection.settings, entry)]
    };
    return { ok: true, path: [...head, ...at], value: has(values, dest.field) };
  }
  const { kind: _kind, ...target } = dest;
  const found = locateField(state, target, currentPageId);
  if (!found.ok) return found;
  const { pageId: _pageId, owner: _owner, ...place } = found;
  return place;
}

const OWNER_KINDS: readonly string[] = ['page', 'shell', 'template', 'archive', 'component'];
const isText = (v: unknown): v is string => typeof v === 'string';

/** Whether a location read back from disk is one the chat can still open: anything else is left out, never shown broken. */
export function isLocatedDestination(v: unknown): v is LocatedDestination {
  if (!v || typeof v !== 'object') return false;
  const d = v as Record<string, unknown>;
  switch (d.kind) {
    case 'site':
      return SITE_FIELDS.includes(d.field as SiteField);
    case 'colors':
      return (d.scheme === 'light' || d.scheme === 'dark') && (d.token === undefined || isText(d.token));
    case 'pageSeo':
      return isText(d.pageId) && PAGE_FIELDS.includes(d.field as PageField);
    case 'entry':
      // A located entry field never names a picture: one read back with it is not what the AI located.
      return isText(d.collectionId) && isText(d.entryId) && ENTRY_FIELDS.includes(d.field as EntryField) && d.picture === undefined;
    case 'prop': {
      const owner = record(d.owner);
      const owned =
        OWNER_KINDS.includes(owner.kind as string) &&
        isText(owner.id) &&
        (owner.kind !== 'shell' || owner.id === 'header' || owner.id === 'footer');
      // Each is optional on its own: a list item's field names both, an object's field or a table's column only the
      // field, a table's row only the item.
      const at = (d.itemId === undefined || isText(d.itemId)) && (d.field === undefined || isText(d.field));
      return owned && at && isText(d.nodeId) && isText(d.prop);
    }
    default:
      return false;
  }
}
