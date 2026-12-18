/**
 * The assistant's tools by what they are for: the sets a run is offered them from, and those that change the site.
 */
import { SELECTION_ARGS } from './selection';
import { DEFINITION_ARGS, type DefinitionToolName } from './definition';
import { NOTE_TOOLS } from './note-tools';
import type { ToolName } from './tool-args';

export const CODE_TOOLS = new Set<ToolName>(['read_source', 'apply_source_patch']);
/** What a small model's run about layers selected together reads and asks with, beside its operations. */
export const FOCUSED_GROUP_TOOLS = new Set<ToolName>([
  'read_project',
  'inspect_element',
  'read_component',
  'search_assets',
  'apply_operations',
  'request_clarification'
]);
/** What a layout run reads and asks with, beside its own operations and tools. */
export const LAYOUT_READS = new Set<ToolName>([
  'read_project',
  'inspect_element',
  'search_components',
  'read_component',
  'search_assets',
  'validate_project',
  'apply_operations'
]);
/** Every tool a Make it my own run (#3478) is offered, in order: whatever else would join a run's tools is left out. */
export const REBUILD_TOOLS: readonly ToolName[] = [
  'read_component',
  'search_components',
  'upsert_managed_component',
  'search_assets',
  'request_clarification'
];
/** The tools a small model gets for building a new component, beside those operations. */
export const COMPONENT_BUILD_TOOLS = new Set<ToolName>([
  'read_project',
  'read_page',
  'search_components',
  'read_component',
  'search_assets',
  'apply_operations',
  'validate_project',
  'inspect_component',
  'request_clarification',
  'read_source',
  'apply_source_patch'
]);
/** Measures a component's own design: left out where the run cannot change one (a page) or has room only for the small set. */
export const COMPONENT_CHECK: ToolName = 'inspect_component';

/** Tools that take a revision or hash the model read earlier: only one of these can run per turn. */
export const REVISION_BOUND_TOOLS = new Set<ToolName>([
  'edit_section',
  'add_section',
  'move_section',
  'apply_operations',
  'apply_source_patch',
  'write_component_code',
  'edit_collection_layout',
  'insert_saved_component',
  'place_attached_component',
  'replace_site_text'
]);
const MACRO_TOOLS: ToolName[] = [
  'upsert_page_with_sections',
  'update_site_brand',
  'update_page_seo',
  'update_site_seo',
  'update_archive_seo',
  'delete_page',
  'manage_pages',
  'manage_redirects',
  'upsert_managed_component',
  'upsert_collection_entry',
  'reorder_collection_entries',
  'update_collection_term',
  'define_collection',
  'connect_collection_list',
  'update_site_authors'
];
/** Reads of a collection's entries, offered with the tools of a run that has collections to read. */
const ENTRY_READS: ToolName[] = ['list_collection_entries', 'read_collection_entry'];
/** The site's author directory read (#4332): offered by authorTools beside the posts, never as part of the general set. */
const AUTHOR_READS: ToolName[] = ['read_site_authors'];
const SELECTION_TOOLS = Object.keys(SELECTION_ARGS) as ToolName[];
export const DEFINITION_TOOLS = Object.keys(DEFINITION_ARGS) as DefinitionToolName[];
/** Reads and writes of the project's external sources (#680), offered while it has one and the run may change the site. */
export const SOURCE_TOOLS: ToolName[] = ['inspect_source_sample', 'write_source_converter'];
/** Connecting, syncing and removing a collection's source (#1964): offered only when the author's own request asks about one. */
export const SOURCE_CHANGE_TOOLS: ToolName[] = ['connect_external_source', 'sync_external_source', 'remove_external_source'];
/**
 * The site's own API endpoints (#1974): offered by toolsForRun only with Developer mode and a host for them (never to a
 * live-session guest) to a request about endpoints, the reads to a question too, never as part of the general set.
 */
export const ENDPOINT_READS: ToolName[] = ['list_endpoints', 'read_endpoint'];
export const ENDPOINT_TOOLS: ToolName[] = [
  ...ENDPOINT_READS,
  'create_endpoint',
  'update_endpoint',
  'delete_endpoint',
  'declare_endpoint_variables',
  'test_endpoint'
];
/**
 * The site's Shopify store (#3222): offered by toolsForRun only with a host for it (never to a live-session guest) to a
 * request about the shop, the reads to a question too, never as part of the general set. The endpoints' install needs
 * Developer mode and a site with a server, as every endpoint does.
 */
export const SHOPIFY_READS: ToolName[] = ['list_shopify_catalogue', 'inspect_unresolved_shopify_bindings'];
/** What a run limited to a page or a selection may do with the store (#3604): read it, and choose for its own placements. */
export const SHOPIFY_PAGE_TOOLS: ToolName[] = [...SHOPIFY_READS, 'bind_shopify_product', 'bind_shopify_collection'];
export const SHOPIFY_TOOLS: ToolName[] = ['connect_shopify_demo', ...SHOPIFY_PAGE_TOOLS, 'install_shopify_endpoints'];
/** The editor's own controls (#1405): offered by toolsForRun when the app can run them, never as part of the general set. */
const EDITOR_TOOLS: ToolName[] = ['set_preview', 'step_history'];
/** The text files the user attached (#1925): offered by toolsForRun while the run has any to read. */
const ATTACHED_FILE_TOOLS: ToolName[] = ['read_attached_file'];
/** Reading a web page the author named (#3270): offered by toolsForRun once they have named one, never to a collaborator's run. */
const WEB_PAGE_TOOLS: ToolName[] = ['fetch_web_page', 'map_website'];
/** Finding and replacing words across the site (#1948): offered by mode, the replacement only where the run may change the site. */
export const CONTENT_TOOLS: ToolName[] = ['search_site_content', 'replace_site_text'];

/** A file the author asked for to save (#1926): offered by toolsForRun when the request asks for one. */
const DOWNLOAD_TOOLS: ToolName[] = ['create_download'];
/** Design directions as cards (#5179): offered by toolsForRun when the author asks for distinct looks to choose between. */
export const DIRECTION_TOOLS: ToolName[] = ['propose_design_directions'];
/** A public website's design (#3273): offered by toolsForRun when the author's own message names a page, never to a guest. */
export const WEBSITE_TOOLS: ToolName[] = ['inspect_website'];
/** A library picture described for its alt text (#4267): offered by toolsForRun when the run has an image describer. */
export const DESCRIBE_TOOLS: ToolName[] = ['describe_image'];
/** Another conversation's design, exactly (#5178): offered by toolsForRun when the request names a design branch with @. */
export const VARIATION_TOOLS: ToolName[] = ['inspect_variation'];
/** A component's code written by the frontier model (#4923): offered by toolsForRun to a hosted run that may hand it on. */
const CODE_WRITER_TOOLS: ToolName[] = ['write_component_code'];
/** A question to a frontier model: offered by toolsForRun to a hosted run with frontier access (frontier-consult.ts). */
export const CONSULT_TOOLS: ToolName[] = ['consult_frontier'];
/** Offered by task mode (see toolsForRun), never as part of the general set. */
export const TASK_TOOLS = new Set<ToolName>([
  'edit_section',
  'add_section',
  'move_section',
  'read_builder_help',
  'search_builder_help',
  ...MACRO_TOOLS,
  ...ENTRY_READS,
  ...AUTHOR_READS,
  ...CONTENT_TOOLS,
  ...SOURCE_TOOLS,
  ...SOURCE_CHANGE_TOOLS,
  ...ENDPOINT_TOOLS,
  ...SHOPIFY_TOOLS,
  ...SELECTION_TOOLS,
  ...DEFINITION_TOOLS,
  ...EDITOR_TOOLS,
  ...ATTACHED_FILE_TOOLS,
  ...WEB_PAGE_TOOLS,
  ...DOWNLOAD_TOOLS,
  ...DIRECTION_TOOLS,
  ...WEBSITE_TOOLS,
  ...DESCRIBE_TOOLS,
  ...VARIATION_TOOLS,
  ...CODE_WRITER_TOOLS,
  ...CONSULT_TOOLS,
  'locate_field',
  'open_page',
  'request_tools',
  'open_in_editor',
  'save_version',
  'list_versions',
  'review_version',
  'restore_version',
  'list_review_editions',
  'capture_review_edition',
  ...NOTE_TOOLS,
  'save_component_to_library',
  'insert_saved_component',
  'place_attached_component',
  'import_remote_image',
  'update_theme_component',
  'update_theme_release',
  'read_layout',
  'edit_collection_layout',
  'update_project_brief',
  'update_project_tasks'
]);
/**
 * Everything a read-only question may use: reads of the project, the catalogue and images, its SEO audit, its Project
 * health diagnostics and a build of its components in memory (validate_project), measurements of its pages in the
 * preview the editor already runs (inspect_layout), finding a field, and a plain question to the author. Nothing that
 * changes the site.
 */
export const ASK_TOOLS: readonly ToolName[] = [
  'read_project',
  'read_page',
  'inspect_element',
  'read_component',
  'search_components',
  'search_assets',
  'search_site_content',
  'audit_seo',
  'audit_performance',
  'validate_project',
  'inspect_layout',
  'locate_field',
  'request_clarification'
];
export const MUTATING_TOOLS = new Set<ToolName>([
  ...REVISION_BOUND_TOOLS,
  ...MACRO_TOOLS,
  'import_remote_image',
  'step_history',
  'restore_version',
  'write_source_converter',
  ...SOURCE_CHANGE_TOOLS,
  'create_endpoint',
  'update_endpoint',
  'delete_endpoint',
  'declare_endpoint_variables',
  'connect_shopify_demo',
  'bind_shopify_product',
  'bind_shopify_collection',
  'install_shopify_endpoints',
  'update_project_brief',
  'update_project_tasks',
  'update_site_authors',
  'update_theme_component',
  'update_theme_release',
  'set_selected_style',
  'set_selected_text',
  'update_selected_props',
  'edit_selected_list',
  'edit_selected_table',
  'style_selected_element',
  ...DEFINITION_TOOLS,
  'pin_note',
  'resolve_notes'
]);
