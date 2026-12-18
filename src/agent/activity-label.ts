/**
 * The words the chat's step list shows for each tool call a run makes (#1929): plain language for every tool, with the
 * pages, entries, collections, sources, components and elements a call names by ID shown by their titles and names.
 * Neither a tool's own name nor an ID ever reaches the author: what cannot be named is said in general words.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { displayName } from '@engine/tree';
import { archiveRouteOwner, collectionRoutes } from '@shared/collections';
import { normalizeRoute } from '@shared/routes';
import { endpointRoute, isApiEndpointFile, newEndpointRoute } from '@shared/endpoints';
import { MOCK_SHOP_STORES } from '@shared/shopify/connection';
import { VIEWPORT_PRESET_NAMES } from '@shared/styles';
import { pageIdFor } from './context';
import { withScheme } from './website-tools';
import { findCollectionToOpen, findComponentToOpen, findEntryToOpen, findLayoutToOpen, findSectionToOpen } from './editor-nav';
import { findPageToOpen, TOOL_ARGS, type ToolName } from './tools';
import type { ToolCall } from './types';
import { indexName, publishedEntryAt } from '@shared/inspect-target';

/** What a label reads beside the call's arguments: the project as the call finds it, and the design a component run edits. */
export interface LabelContext {
  state: ProjectState;
  /** The design a run on one component is limited to, which its design tools name no ID for. */
  definitionId?: string;
  /** The page the author is on, where open_in_editor looks for a section first. */
  shownPageId?: string;
  /** The author asked for a section on the page they are on, and nowhere else. */
  onlyShownPage?: boolean;
}

type Args = Record<string, unknown>;

/** The label of a call to a tool the run does not have, which it refuses: never the name the model made up. */
export const UNKNOWN_TOOL_LABEL = 'Trying a step that is not available';
/** The label of a call whose words could not be put together even without its arguments. */
const FALLBACK_LABEL = 'Working on the request';

/** The editor's views as the activity line names them (open_in_editor, #1406). */
const EDITOR_VIEW_NAMES: Record<string, string> = {
  site_styles: 'Site styles',
  site_settings: 'Site settings',
  seo: 'the SEO view',
  content: 'Content',
  pages: 'Pages',
  layers: 'Layers',
  insert: 'Insert',
  assets: 'Assets',
  settings: 'Settings',
  project_health: 'Project health',
  history: 'History',
  versions: 'Versions',
  project_brief: 'the Project brief',
  export: 'Publish',
  client_review: 'Client review pages',
  share: 'Share',
  redirects: 'Redirects',
  api_endpoints: 'API endpoints',
  code_workspace: 'the code workspace',
  find_replace: 'Find and replace'
};

const text = (v: unknown, max = 80): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** An API endpoint by its route, as the author knows it: `the /api/search endpoint`. */
const endpointNamed = (file: unknown): string | null => (isApiEndpointFile(file) ? `the ${endpointRoute(file)} endpoint` : null);
const own = <T>(record: Record<string, T> | undefined, id: unknown): T | undefined =>
  typeof id === 'string' && record && Object.hasOwn(record, id) ? record[id] : undefined;

/** A page's title, found by its ID or its route, or undefined. */
function pageTitle(state: ProjectState, ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined;
  const id = pageIdFor(state, ref);
  return id ? text(state.pages[id]?.title) || undefined : undefined;
}

/** A published collection entry's page, named by its address (as inspect_layout takes one), by the entry's title. */
function entryPageTitle(state: ProjectState, ref: unknown): string | undefined {
  return typeof ref === 'string' ? text(publishedEntryAt(state, ref)?.entry.title) || undefined : undefined;
}

/** A page the author named to open (by ID, route or title), by its title. */
function openedPageTitle(state: ProjectState, ref: unknown): string | undefined {
  if (typeof ref !== 'string' || !ref.trim()) return undefined;
  const found = findPageToOpen(state, ref);
  return found.ok ? text(state.pages[found.pageId]?.title) || undefined : undefined;
}

const collectionName = (state: ProjectState, id: unknown): string | undefined =>
  text(own(state.collections ?? {}, id)?.settings?.name, 60) || undefined;
const sourceName = (state: ProjectState, id: unknown): string | undefined => text(own(state.sources ?? {}, id)?.name, 60) || undefined;
const componentName = (state: ProjectState, id: unknown): string | undefined => text(own(state.components, id)?.name, 60) || undefined;

function entryTitle(state: ProjectState, collectionId: unknown, entryId: unknown): string | undefined {
  const entry = own(own(state.collections ?? {}, collectionId)?.entries, entryId);
  return entry && typeof entry === 'object' ? text(entry.title) || undefined : undefined;
}

/** The design a design tool edits: the run's own. */
const designOf = (ctx: LabelContext): ComponentDefinition | undefined => own(ctx.state.components, ctx.definitionId);

/** An element of the design being edited, by its name in Layers. */
function designNode(ctx: LabelContext, nodeId: unknown): string | undefined {
  const def = designOf(ctx);
  const node = own(def?.tree?.nodes, nodeId);
  return node && def ? text(displayName(ctx.state, node, def)) || undefined : undefined;
}

const quoted = (name: string | undefined, fallback: string) => (name ? `"${name}"` : fallback);
/** "the Pricing card component", or "the component". */
const theDesign = (ctx: LabelContext) => {
  const name = text(designOf(ctx)?.name, 60);
  return name ? `the ${name} component` : 'the component';
};
/** A property of the design being edited, by its label. */
const propLabel = (ctx: LabelContext, prop: unknown) =>
  text((own(designOf(ctx)?.properties, prop) as { label?: unknown } | undefined)?.label, 60) || undefined;

/** What a set_preview call is switching to, in the toolbar's words. */
function previewLabel(args: Args, state: ProjectState): string {
  const parts: string[] = [];
  const preset = own(VIEWPORT_PRESET_NAMES, args.viewport);
  if (preset) parts.push(preset);
  else if (Number.isInteger(args.width)) parts.push(`${args.width as number} px`);
  const scheme = own({ light: 'light colors', dark: 'dark colors', system: "this computer's colors" }, args.scheme);
  if (scheme) parts.push(scheme);
  if (args.mode === 'edit' || args.mode === 'preview') parts.push(args.mode === 'edit' ? 'Edit' : 'Preview');
  // Component Studio's bar (#1980), in its own words.
  const studio = args.studio && typeof args.studio === 'object' && !Array.isArray(args.studio) ? (args.studio as Args) : null;
  const sample = own(
    { defaults: 'Starting content', long: 'Long copy', empty: 'Empty fields', rtl: 'Right-to-left table', largest: 'Largest table' },
    studio?.sample
  );
  if (sample) parts.push(sample);
  if (Array.isArray(studio?.variants) && studio.variants.length)
    parts.push(studio.variants.length === 1 ? 'another variant' : 'other variants');
  if (Array.isArray(studio?.states) && studio.states.length)
    parts.push(studio.states.length === 1 ? 'another UI state' : 'other UI states');
  // The page by its title, as open_page names it (#2747): never the ID or address the call gives.
  const page = args.page === undefined ? undefined : (openedPageTitle(state, args.page) ?? 'a page');
  if (page && !parts.length) return `Opening ${page}`;
  if (page) parts.push(page);
  return parts.length ? `Switching the preview to ${parts.join(', ')}` : 'Changing the preview';
}

/** A post's or a collection index's address, as what it shows: the post's title, or the collection's index. */
function collectionAddress(state: ProjectState, ref: string): string | undefined {
  if (!ref.includes('/')) return undefined;
  const route = normalizeRoute(ref);
  const held = collectionRoutes(state).find((o) => o.route === route) ?? archiveRouteOwner(state, route);
  if (held?.kind === 'entry') {
    const title = entryTitle(state, held.collectionId, held.entryId);
    return title ? `"${title}"` : undefined;
  }
  const name = held && 'collectionId' in held ? collectionName(state, held.collectionId) : undefined;
  return name ? `the ${name} index` : undefined;
}

/** The section open_in_editor names, by its name in Layers, found as the tool finds it (runOpenInEditor). */
function sectionName({ state, shownPageId, onlyShownPage = false }: LabelContext, args: Args): string | undefined {
  const target = text(args.target, 600);
  if (!target) return undefined;
  // Any page given is looked for, blank or not, as the tool looks for it.
  const page = typeof args.page === 'string' && args.page ? findPageToOpen(state, args.page) : null;
  // A page the tool cannot find refuses the call, whichever page it would have looked on.
  if (page && !page.ok) return undefined;
  const shown = shownPageId && Object.hasOwn(state.pages, shownPageId) ? shownPageId : state.site.homePageId;
  const found = findSectionToOpen(state, target, shown, page?.ok && !onlyShownPage ? { pageId: page.pageId } : undefined, onlyShownPage);
  if (!found.ok) return undefined;
  const { owner, nodeId } = found.value.ref;
  const tree = owner.kind === 'page' ? state.pages[owner.id] : state.site.shell[owner.id as 'header' | 'footer'];
  const node = own(tree?.nodes, nodeId);
  return node ? text(displayName(state, node)) || undefined : undefined;
}

/**
 * Every tool's label, one for each the assistant has: a tool added without one is a type error, so none can fall
 * back to showing its own name.
 */
const LABELS: { [K in ToolName]: (args: Args, ctx: LabelContext) => string } = {
  // A topic is about the open project's own setup; a section is the installed manual's (#5810).
  read_builder_help: (a) =>
    a.section !== undefined && a.section !== null ? 'Reading SiteOrigin Studio Help' : 'Checking SiteOrigin Studio help',
  search_builder_help: () => 'Searching SiteOrigin Studio Help',
  read_project: (a) =>
    Array.isArray(a.sections) && a.sections.includes('tasks') ? 'Reading the project to-do list' : 'Reading the project',
  read_page: (a, { state }) => `Reading ${pageTitle(state, a.pageId) ?? 'the page'}`,
  inspect_element: () => 'Inspecting the selected element',
  search_components: (a) => `Looking for ${text(a.query) || 'components'} components`,
  read_component: (a, { state }) => {
    if (Array.isArray(a.componentIds) && a.componentIds.length > 1) return 'Reading components';
    const name = componentName(state, a.definitionId);
    return name ? `Reading the ${name} component` : 'Reading a component';
  },
  search_assets: () => 'Looking through assets',
  // The library picture by its name (#4267): what the author called it, never its file or ID.
  describe_image: (a, { state }) => {
    const asset =
      typeof a.assetId === 'string' && Object.hasOwn(state.assets.assets, a.assetId) ? state.assets.assets[a.assetId] : undefined;
    const name = asset?.kind === 'image' ? text(asset.name, 60) : '';
    return name ? `Describing “${name}”` : 'Describing a picture';
  },
  // Another conversation's design read exactly (#5178): what of it, never its ID.
  inspect_variation: (a) =>
    a.read === 'tokens'
      ? 'Reading a design variation’s styles'
      : a.read === 'component'
        ? 'Reading a component in a design variation'
        : a.read === 'section'
          ? 'Reading a section in a design variation'
          : a.read === 'css'
            ? 'Reading a design variation’s CSS'
            : 'Reading a design variation’s pages',
  // The frontier model writing a component's code for a hosted run (#4923): the component by its name.
  write_component_code: (a, { state }) => {
    const name = typeof a.definitionId === 'string' ? componentName(state, a.definitionId) : text(a.name, 60);
    return name ? `Having a frontier model write the ${name} code` : 'Having a frontier model write component code';
  },
  // A question a hosted run asks a frontier model (frontier-consult.ts).
  consult_frontier: () => 'Asking a frontier model for advice',
  import_remote_image: (a) => {
    // Its site alone: an address can be long, and can hold more than its name.
    const host = typeof a.url === 'string' && URL.canParse(a.url) ? text(new URL(a.url).hostname, 60) : '';
    return `Importing an image${host ? ` from ${host}` : ''}`;
  },
  search_site_content: (a) => (text(a.query, 40) ? `Searching the site for “${text(a.query, 40)}”` : 'Searching the site'),
  replace_site_text: (a) => (text(a.query, 40) ? `Replacing “${text(a.query, 40)}”` : 'Replacing text'),
  apply_operations: (a) => {
    const ops = (Array.isArray(a.operations) ? a.operations.filter((o) => o && typeof o === 'object') : []) as Array<{
      type: string;
      title?: unknown;
      owner?: { kind: string };
    }>;
    const created = ops.find((o) => o.type === 'page.create');
    if (created) return `Adding ${text(created.title) || 'a'} page`;
    if (ops.some((o) => o.owner?.kind === 'shell')) return 'Updating shared navigation';
    if (ops.some((o) => o.type === 'token.set' || o.type === 'token.resetAll')) return 'Updating site styles';
    if (ops.some((o) => o.type === 'node.insert')) return 'Adding sections';
    if (ops.some((o) => o.type === 'node.setStyle')) return 'Adjusting styles';
    if (ops.some((o) => o.type === 'component.setPartVariable' || o.type === 'component.removePartVariable'))
      return 'Changing layout controls';
    return 'Updating content';
  },
  read_source: (a, { state }) => `Reading the ${componentName(state, a.definitionId) ?? 'component'} source`,
  apply_source_patch: (a, { state }) => `Editing the ${componentName(state, a.definitionId) ?? 'component'} source`,
  inspect_layout: (a, { state }) =>
    `Checking ${pageTitle(state, a.pageId) ?? entryPageTitle(state, a.pageId) ?? (typeof a.pageId === 'string' ? indexName(state, a.pageId) : undefined) ?? 'the page'} at ${own({ wide: 'wide desktop', desktop: 'desktop', tablet: 'tablet', phone: 'phone' }, a.viewport) ?? 'desktop'} width`,
  inspect_component: (a, { state }) =>
    `Checking ${componentName(state, a.definitionId) ?? 'a component'} in its variants and with long and empty content`,
  validate_project: () => 'Validating the project',
  audit_performance: (a, { state }) => {
    // Looked up whole, as the audit reads it: a clipped address could name another page.
    const route = typeof a.route === 'string' ? a.route.trim() : '';
    if (!route) return 'Reading site performance';
    return `Reading the performance of ${pageTitle(state, route) ?? collectionAddress(state, route) ?? 'a page'}`;
  },
  audit_seo: (a, { state }) =>
    typeof a.pageId === 'string' && a.pageId ? `Checking SEO for ${pageTitle(state, a.pageId) ?? 'a page'}` : 'Checking site SEO',
  request_clarification: () => 'Waiting for your answer',
  request_tools: () => 'Getting the tools for your request',
  locate_field: () => 'Finding it in the editor',
  open_page: (a, { state }) => `Opening ${openedPageTitle(state, a.page) ?? 'a page'}`,
  open_in_editor: (a, ctx) => {
    const { state } = ctx;
    if (a.view === 'entry') {
      const found =
        typeof a.target === 'string' && a.target.trim()
          ? findEntryToOpen(state, a.target, typeof a.collection === 'string' ? a.collection : undefined)
          : null;
      return `Opening ${quoted(found?.ok ? entryTitle(state, found.value.collectionId, found.value.entryId) : undefined, 'an entry')} in Content`;
    }
    if (a.view === 'section') return `Showing ${quoted(sectionName(ctx, a), 'a section')}`;
    // The places #1937 added, named as the tool finds them, or not at all.
    if (a.view === 'outline') {
      const title = openedPageTitle(state, a.page);
      return title ? `Showing the outline of ${title}` : 'Showing the page outline';
    }
    if (a.view === 'component_studio') {
      const found = typeof a.target === 'string' && a.target.trim() ? findComponentToOpen(state, a.target, true) : null;
      const name = found?.ok ? componentName(state, found.value.definitionId) : undefined;
      return `Opening ${name ? `the ${name} component` : 'a component'} in Component Studio`;
    }
    if (a.view === 'entry_layout' || a.view === 'archive_layout') {
      const archive = a.view === 'archive_layout';
      const found = typeof a.collection === 'string' && a.collection.trim() ? findLayoutToOpen(state, a.collection, archive) : null;
      const name = found?.ok ? collectionName(state, found.value.collectionId) : undefined;
      return name
        ? `Opening the ${name} ${archive ? 'index layout' : 'layout'}`
        : `Opening a collection's ${archive ? 'index layout' : 'layout'}`;
    }
    if (a.view === 'page_settings' || a.view === 'page_seo') {
      const title = openedPageTitle(state, a.page);
      return a.view === 'page_seo' ? `Opening Search & sharing for ${title ?? 'a page'}` : `Opening the settings of ${title ?? 'a page'}`;
    }
    // #1964: a collection's source settings, named as the tool finds it, and the import of posts by its kind.
    if (a.view === 'source_settings') {
      const found = typeof a.collection === 'string' && a.collection.trim() ? findCollectionToOpen(state, a.collection) : null;
      const name = found?.ok ? collectionName(state, found.value.collectionId) : undefined;
      return `Opening the source settings of ${name ?? 'a collection'}`;
    }
    if (a.view === 'import') return 'Opening Import';
    return `Opening ${typeof a.view === 'string' ? (own(EDITOR_VIEW_NAMES, a.view) ?? 'the editor view') : 'the editor view'}`;
  },
  save_version: (a) => `${a.when === 'after_changes' ? 'Queuing' : 'Saving'} the version ${text(a.name) ? `"${text(a.name)}"` : ''}`.trim(),
  list_versions: () => 'Listing the saved versions',
  review_version: (a) => `Comparing ${text(a.version) ? `"${text(a.version)}"` : 'a saved version'} with the site`,
  restore_version: (a) => `Restoring ${text(a.version) ? `"${text(a.version)}"` : 'a saved version'}`,
  list_review_editions: () => 'Listing the client review editions',
  capture_review_edition: () => 'Queuing a client review edition',
  save_component_to_library: (a, { state }) => `Saving ${componentName(state, a.definitionId) ?? 'a component'} to your library`,
  insert_saved_component: (a, { state }) =>
    `Inserting a saved component${pageTitle(state, a.pageId) ? ` on ${pageTitle(state, a.pageId)}` : ''}`,
  place_attached_component: (a, { state }) =>
    `Placing the copied component${pageTitle(state, a.pageId) ? ` on ${pageTitle(state, a.pageId)}` : ''}`,
  list_notes: () => 'Reading the pinned notes',
  pin_note: () => 'Pinning a note',
  resolve_notes: () => 'Resolving pinned notes',
  edit_section: () => 'Editing a section',
  add_section: () => 'Adding a section',
  move_section: () => 'Moving a section',
  upsert_page_with_sections: (a) => (text(a.title) ? `Building the ${text(a.title)} page` : 'Building a page'),
  update_site_brand: () => 'Updating the site brand',
  update_page_seo: (a, { state }) => `Updating search settings for ${pageTitle(state, a.pageId) ?? 'a page'}`,
  update_site_seo: () => 'Updating site search settings',
  read_site_authors: () => 'Reading the site’s authors',
  update_site_authors: (a) =>
    text(a.name) ? `Updating the author ${text(a.name)}` : a.authorId ? 'Updating an author' : 'Adding an author',
  delete_page: (a, { state }) => `Deleting ${pageTitle(state, a.pageId) ?? 'a page'}`,
  manage_pages: (a, { state }) =>
    a.action === 'reorder'
      ? 'Reordering pages'
      : a.action === 'setHome'
        ? `Making ${pageTitle(state, a.pageId) ?? 'a page'} the Home page`
        : `Duplicating ${pageTitle(state, a.pageId) ?? 'a page'}`,
  manage_redirects: (a) =>
    a.action === 'remove' ? 'Removing a redirect' : a.action === 'update' ? 'Changing a redirect' : 'Adding a redirect',
  update_archive_seo: (a, { state }) => {
    const name = collectionName(state, a.collectionId);
    if (typeof a.termId === 'string') return `Updating search settings for an archive of ${name ?? 'a collection'}`;
    return `Updating search settings for ${name ? `the ${name} index` : 'a collection index'}`;
  },
  upsert_managed_component: (a) => `${a.definitionId ? 'Rebuilding' : 'Building'} the ${text(a.name, 60) || 'new'} component`,
  list_collection_entries: (a, { state }) => `Listing the ${collectionName(state, a.collectionId) ?? 'collection'} entries`,
  read_collection_entry: (a, { state }) => `Reading ${quoted(entryTitle(state, a.collectionId, a.entryId), 'an entry')}`,
  upsert_collection_entry: (a, { state }) => {
    const collection = collectionName(state, a.collectionId);
    if (a.action === 'delete')
      return `Deleting ${quoted(entryTitle(state, a.collectionId, a.entryId), 'an entry')}${collection ? ` from ${collection}` : ''}`;
    if (typeof a.entryId === 'string' && a.entryId) {
      // Only an entry the collection has is named: a title sent with an unknown ID is no entry yet.
      const title = entryTitle(state, a.collectionId, a.entryId);
      return title ? `Updating "${title}"${collection ? ` in ${collection}` : ''}` : 'Updating an entry';
    }
    return `Adding ${quoted(text(a.title) || undefined, 'an entry')}${collection ? ` to ${collection}` : ''}`;
  },
  reorder_collection_entries: (a, { state }) => {
    const name = collectionName(state, a.collectionId);
    if (a.entryIds === null) return `Sorting ${name ? `the ${name} entries` : 'entries'} newest first`;
    return `Reordering ${name ? `the ${name} entries` : 'entries'}`;
  },
  update_collection_term: (a, { state }) => {
    const c =
      typeof a.collectionId === 'string' && Object.hasOwn(state.collections ?? {}, a.collectionId)
        ? state.collections[a.collectionId]
        : undefined;
    const taxonomy =
      typeof a.taxonomyId === 'string' && c && Object.hasOwn(c.settings.taxonomies ?? {}, a.taxonomyId)
        ? c.settings.taxonomies[a.taxonomyId]
        : undefined;
    const term =
      typeof a.termId === 'string' && taxonomy?.terms && Object.hasOwn(taxonomy.terms, a.termId)
        ? taxonomy.terms[a.termId].label
        : undefined;
    const where = taxonomy ? ` in ${taxonomy.label}` : '';
    if (a.action === 'remove') return `Removing ${quoted(term, 'a term')}${where}`;
    return (a.label === undefined || (typeof a.label === 'string' && a.label.trim() === term)) && typeof a.newTermId === 'string'
      ? `Changing the address of ${quoted(term, 'a term')}${where}`
      : `Renaming ${quoted(term, 'a term')}${where}`;
  },
  define_collection: (a, { state }) => {
    const name = text(a.name, 60) || collectionName(state, a.collectionId);
    const verb = a.action === 'delete' ? 'Deleting' : a.action === 'update' ? 'Changing' : 'Adding';
    return name ? `${verb} the ${name} collection` : `${verb} a collection`;
  },
  connect_collection_list: (a, { state }) => {
    if (a.disconnect) return 'Disconnecting a list';
    return `Showing ${collectionName(state, (a.query as { collectionId?: unknown } | undefined)?.collectionId) ?? 'entries'} in a list`;
  },
  inspect_source_sample: (a, { state }) => `Reading sample records from ${sourceName(state, a.sourceId) ?? 'a source'}`,
  write_source_converter: (a, { state }) => `Setting how ${sourceName(state, a.sourceId) ?? 'a source'} fills its collection`,
  // Never where it reads: an address, or settings a model wrote, are no part of an activity line (#1964).
  connect_external_source: (a, { state }) => `Connecting ${collectionName(state, a.collectionId) ?? 'a collection'} to its source`,
  sync_external_source: (a, { state }) =>
    `Syncing ${own(state.sources ?? {}, a.sourceId) ? `the source ${text(a.sourceId, 60)}` : 'a source'}`,
  remove_external_source: (a, { state }) =>
    `Removing ${own(state.sources ?? {}, a.sourceId) ? `the source ${text(a.sourceId, 60)}` : 'a source'}`,
  list_endpoints: () => 'Reading the site’s API endpoints',
  read_endpoint: (a) => `Reading ${endpointNamed(a.file) ?? 'an API endpoint'}`,
  create_endpoint: (a) => {
    const route = typeof a.route === 'string' ? newEndpointRoute(a.route) : null;
    return `Making ${route ? `the ${route} endpoint` : 'an API endpoint'}`;
  },
  update_endpoint: (a) => `Changing ${endpointNamed(a.file) ?? 'an API endpoint'}`,
  delete_endpoint: (a) => `Deleting ${endpointNamed(a.file) ?? 'an API endpoint'}`,
  declare_endpoint_variables: (a) => {
    const names = Array.isArray(a.names)
      ? a.names.filter((n): n is string => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(n))
      : [];
    return names.length === 1
      ? `Declaring the ${names[0]} variable`
      : names.length
        ? `Declaring ${names.length} variables`
        : 'Declaring variables';
  },
  test_endpoint: (a) => {
    const path = typeof a.path === 'string' ? text(a.path.split('?')[0], 60) : '';
    const method = typeof a.method === 'string' && /^[A-Z]{3,7}$/.test(a.method) ? a.method : '';
    return path.startsWith('/api/') ? `Testing ${method ? `${method} ` : ''}${path}` : 'Testing an API endpoint';
  },
  // The store by its demo name only: a model's address, handle or query is no part of an activity line (#3222).
  connect_shopify_demo: (a) => {
    const store = MOCK_SHOP_STORES.find((s) => s.domain === a.store);
    return store ? `Connecting the ${store.name} demo store` : 'Connecting a demo store';
  },
  list_shopify_catalogue: (a) => (a.kind === 'collection' ? 'Reading the store’s collections' : 'Reading the store’s products'),
  bind_shopify_product: () => 'Choosing a product from the store',
  bind_shopify_collection: () => 'Choosing a collection from the store',
  inspect_unresolved_shopify_bindings: () => 'Checking the products and collections the site shows',
  install_shopify_endpoints: () => 'Installing the Shopify endpoints',
  update_project_brief: (a) =>
    a.action === 'set_description'
      ? 'Updating the project description'
      : a.action === 'read_notes'
        ? 'Reading the project brief notes'
        : a.action === 'replace_note'
          ? 'Changing a note in the project brief'
          : a.action === 'remove_note'
            ? 'Removing a note from the project brief'
            : 'Adding a note to the project brief',
  update_project_tasks: (a) => {
    const changes: Array<{ action?: unknown }> = Array.isArray(a.changes) ? a.changes : [];
    const only = (action: string) => changes.length > 0 && changes.every((c) => c?.action === action);
    if (only('add')) return changes.length === 1 ? 'Adding a task to the to-do list' : `Adding ${changes.length} tasks to the to-do list`;
    if (only('complete')) return changes.length === 1 ? 'Ticking off a task' : `Ticking off ${changes.length} tasks`;
    return 'Updating the project to-do list';
  },
  read_layout: () => 'Reading the layout',
  edit_collection_layout: (a, { state }) => {
    const o = a.owner as { kind?: unknown; id?: unknown } | undefined;
    const which = o?.kind === 'archive' ? 'index layout' : 'layout';
    return `${a.action === 'start' ? 'Starting' : 'Changing'} the ${collectionName(state, o?.id) ?? 'collection'} ${which}`;
  },
  update_theme_component: (a, { state }) =>
    `Updating ${componentName(state, a.definitionId) ?? 'a component'} to the theme's newer version`,
  update_theme_release: (a) => `Updating the site to its theme's ${typeof a.version === 'string' ? a.version : 'newer'} release`,
  read_attached_file: () => 'Reading an attached file',
  // Never which: the address is the model's to write, and can be long or hold a token.
  fetch_web_page: () => 'Fetching a web page',
  map_website: () => 'Mapping a website',
  // The site's host alone: a path or query may carry what the author would not show in the feed.
  inspect_website: (a) => {
    let host = '';
    try {
      host = typeof a.url === 'string' ? new URL(withScheme(a.url)).hostname.replace(/^www\./, '') : '';
    } catch {
      host = '';
    }
    return host ? `Inspecting the design of ${host.slice(0, 80)}` : 'Inspecting a website’s design';
  },
  propose_design_directions: (a) => {
    const n = Array.isArray(a.directions) ? a.directions.length : 0;
    return n >= 2 && n <= 3 ? `Proposing ${n} design directions` : 'Proposing design directions';
  },
  create_download: (a) =>
    `Making ${typeof a.filename === 'string' && a.filename.trim() ? `“${a.filename.trim().slice(0, 60)}”` : 'a file to save'}`,
  set_preview: (a, { state }) => previewLabel(a, state),
  step_history: (a) => {
    const n = Number.isInteger(a.steps) && (a.steps as number) > 1 ? (a.steps as number) : 1;
    const what = n === 1 ? 'the latest change' : `the latest ${n} changes`;
    return a.direction === 'redo' ? `Redoing ${what.replace('latest', 'latest undone')}` : `Undoing ${what}`;
  },
  set_selected_style: () => 'Styling the selection',
  set_selected_text: () => 'Changing the selected text',
  update_selected_props: () => 'Updating the selection',
  edit_selected_list: () => 'Updating the selection',
  edit_selected_table: () => 'Updating the selection',
  style_selected_element: () => 'Styling the selection',
  request_wider_scope: () => 'Waiting for your answer',
  edit_definition_node: (a, ctx) => `Editing ${quoted(designNode(ctx, a.nodeId), 'an element')} in ${theDesign(ctx)}`,
  bind_definition_field: (a, ctx) => `Connecting ${quoted(designNode(ctx, a.nodeId), 'an element')} to ${theDesign(ctx)}'s settings`,
  manage_component_state: (a, ctx) => {
    const change = (a.change ?? {}) as Args;
    if (change.action === 'add') return `Adding the ${quoted(text(change.label, 60) || undefined, 'new')} state to ${theDesign(ctx)}`;
    if (change.action === 'on_click') return `Setting what ${quoted(designNode(ctx, change.nodeId), 'an element')} does when clicked`;
    return `Removing a state from ${theDesign(ctx)}`;
  },
  manage_component_prop: (a, ctx) => {
    const change = (a.change ?? {}) as Args;
    if (change.action === 'add') return `Adding the ${quoted(text(change.label, 60) || undefined, 'new')} property to ${theDesign(ctx)}`;
    if (change.action === 'set_default') {
      const prop = propLabel(ctx, change.prop);
      return prop ? `Setting the default "${prop}" in ${theDesign(ctx)}` : `Setting a default in ${theDesign(ctx)}`;
    }
    if (change.action === 'order') return `Reordering the properties of ${theDesign(ctx)}`;
    return `Removing ${quoted(propLabel(ctx, change.prop), 'a property')} from ${theDesign(ctx)}`;
  },
  set_component_placement: (a, ctx) =>
    a.insertAs === 'section'
      ? `Setting ${theDesign(ctx)} to insert as a section`
      : a.insertAs === 'element'
        ? `Setting ${theDesign(ctx)} to insert as an element`
        : `Letting the editor choose where ${theDesign(ctx)} inserts`,
  style_definition_element: (a, ctx) => {
    const def = designOf(ctx);
    const part = text(own(def?.parts, a.partId)?.label, 60) || undefined;
    return `Styling ${quoted(designNode(ctx, a.nodeId) ?? part, 'an element')} in ${theDesign(ctx)}`;
  },
  add_definition_variant: (a, ctx) => `Adding the ${quoted(text(a.label, 60) || undefined, 'new')} variant to ${theDesign(ctx)}`,
  insert_definition_node: (a, ctx) =>
    `Adding ${text(a.primitive, 20) ? `a ${String(a.primitive)}` : 'an element'} to ${quoted(designNode(ctx, a.parentId), theDesign(ctx))}`,
  remove_definition_node: (a, ctx) => `Removing ${quoted(designNode(ctx, a.nodeId), 'an element')} from ${theDesign(ctx)}`
};

const isToolName = (name: string): name is ToolName => Object.hasOwn(TOOL_ARGS, name);

/** The step list's words for one call, from its arguments as the model sent them (any JSON at all, or none). */
export function activityLabel(call: Pick<ToolCall, 'name' | 'arguments'>, ctx: LabelContext): string {
  if (!isToolName(call.name)) return UNKNOWN_TOOL_LABEL;
  const label = LABELS[call.name];
  let args: Args = {};
  try {
    // Labels are built before the arguments are validated, so they may be any JSON at all.
    const parsed = JSON.parse(call.arguments || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
  } catch {
    /* ignore */
  }
  // Arguments that cannot even be named (an object with no way to be text, say) get the tool's plain label, so the
  // call still runs and is refused in a result like any other, never ending the run.
  try {
    return label(args, ctx);
  } catch {
    /* fall through */
  }
  try {
    return label({}, ctx);
  } catch {
    return FALLBACK_LABEL;
  }
}
