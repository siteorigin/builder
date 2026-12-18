/**
 * The assistant's tools (spec 13): running a call (executeTool). What each takes, says and does, and the set a run is
 * offered, are in the modules exported here, none of which imports this one.
 */
import type { z } from 'zod';
import { type AUDIT_SEO_ARGS, seoReport } from './seo-report';
import { type AUDIT_PERFORMANCE_ARGS, performanceReport } from './performance-report';
import { newMacroMemory, runUpsert, supersedeDraft, type UPSERT_ARGS } from './macros';
import { type BRAND_ARGS, runBrand } from './brand';
import {
  type DELETE_PAGE_ARGS,
  type MANAGE_PAGES_ARGS,
  type MANAGE_REDIRECTS_ARGS,
  runDeletePage,
  runManagePages,
  runManageRedirects
} from './page-tools';
import { type ARCHIVE_SEO_ARGS, type PAGE_SEO_ARGS, runArchiveSeo, runPageSeo, runSiteSeo, type SITE_SEO_ARGS } from './seo-tools';
import type { CONNECT_LIST_ARGS } from './collection-lists';
import {
  type CREATE_ENDPOINT_ARGS,
  type DECLARE_ENDPOINT_VARIABLES_ARGS,
  type DELETE_ENDPOINT_ARGS,
  type READ_ENDPOINT_ARGS,
  runCreateEndpoint,
  runDeclareEndpointVariables,
  runDeleteEndpoint,
  runListEndpoints,
  runReadEndpoint,
  runTestEndpoint,
  runUpdateEndpoint,
  type TEST_ENDPOINT_ARGS,
  type UPDATE_ENDPOINT_ARGS
} from './endpoint-tools';
import {
  type BIND_SHOPIFY_COLLECTION_ARGS,
  type BIND_SHOPIFY_PRODUCT_ARGS,
  type CONNECT_SHOPIFY_DEMO_ARGS,
  type INSPECT_UNRESOLVED_SHOPIFY_ARGS,
  type LIST_SHOPIFY_CATALOGUE_ARGS,
  runBindShopify,
  runConnectShopifyDemo,
  runInspectUnresolvedShopify,
  runInstallShopifyEndpoints,
  runListShopifyCatalogue
} from './shopify-tools';
import {
  type CONNECT_SOURCE_ARGS,
  type INSPECT_SOURCE_ARGS,
  type REMOVE_SOURCE_ARGS,
  runConnectSource,
  runInspectSource,
  runRemoveSource,
  runSyncSource,
  runWriteSource,
  type SYNC_SOURCE_ARGS,
  type WRITE_SOURCE_ARGS
} from './source-tools';
import {
  type REORDER_ENTRIES_ARGS,
  runReorderEntries,
  runUpdateTerm,
  type UPDATE_TERM_ARGS,
  type DEFINE_COLLECTION_ARGS,
  runDefineCollection,
  type LIST_ENTRIES_ARGS,
  type READ_ENTRY_ARGS,
  runListEntries,
  runReadEntry,
  runUpsertEntry,
  type UPSERT_ENTRY_ARGS
} from './collection-tools';
import { runManagedComponent } from './managed-component';
import { addSection, editSection, moveSection } from './section-edit';
import { runSelectionTool, type SELECTION_ARGS } from './selection';
import { runDefinitionTool, type DefinitionToolName } from './definition';
import { builderHelp } from './builder-help';
import { READ_HELP, SEARCH_HELP } from './help-tools';
import {
  type LIST_VERSIONS_ARGS,
  type RESTORE_VERSION_ARGS,
  type REVIEW_VERSION_ARGS,
  runListVersions,
  runRestoreVersion,
  runReviewVersion
} from './version-tools';
import { runValidateProject, type VALIDATE_ARGS } from './validation';
import { runUpdateBrief, type UPDATE_BRIEF_ARGS } from './brief-tools';
import { runUpdateTasks, type UPDATE_TASKS_ARGS } from './task-tools';
import { type READ_AUTHORS_ARGS, runReadAuthors, runUpdateAuthors, type UPDATE_AUTHORS_ARGS } from './author-tools';
import { executeNoteTool, type NoteToolName } from './note-tools';
import { MAX_RESULT_CHARS, stamp, toolError, type ResultOutcome, type ToolOutcome } from './result';
import { type FETCH_WEB_PAGE_ARGS, runFetchWebPage } from './web-page-tool';
import { type MAP_WEBSITE_ARGS, runMapWebsite } from './site-map-tool';
import { type REPLACE_TEXT_ARGS, runReplaceText, runSearchContent, type SEARCH_CONTENT_ARGS } from './content-tools';
import { runInspectWebsite } from './website-tools';
import { type DESCRIBE_IMAGE_ARGS, runDescribeImage } from './describe-tool';
import { type ConsultFrontierArgs, runConsultFrontier } from './frontier-consult';
import { runInspectVariation, type InspectVariationArgs } from './variation-tool';
import { runWriteComponentCode, type WriteComponentCodeArgs } from './code-writer';
import {
  runUpdateThemeComponent,
  runUpdateThemeRelease,
  type UPDATE_THEME_COMPONENT_ARGS,
  type UPDATE_THEME_RELEASE_ARGS
} from './theme-update';
import { TOOL_ARGS, decodeToolArgs, type ToolName } from './tool-args';
import type { ToolHost } from './tool-host';
import { readProject, readPage, inspectElement } from './project-reads';
import { searchAssets, importRemoteImage } from './asset-tools';
import { searchComponents, readComponentTool, readComponents } from './component-reads';
import { locateField, stepHistory, openPage, saveVersion, runSetPreview, runOpenInEditor, findPageToOpen } from './editor-tools';
import { inspectLayout, inspectComponent } from './inspection-tools';
import { readSource, applySourcePatch } from './code-tools';
import { applyOperations } from './operation-tools';
import { connectCollectionList, readLayout, runEditLayout } from './layout-tools';
import { saveComponentToLibrary, insertSavedComponent, placeAttachedComponent } from './library-tools';
import { listReviewEditions, captureReviewEdition } from './review-tools';
import { readAttachedFile, proposeDesignDirections, createDownload, requestTools, requestClarification } from './chat-tools';

// The assistant's tools as everything outside these modules imports them.
export { MAX_BATCH_OPERATIONS, TOOL_ARGS, type ToolName, decodeToolArgs, decodedArguments } from './tool-args';
export { SITE_CODE_READ_MAX } from './project-reads';
export { copiesCode, PAGE_OPERATIONS, FOCUSED_PAGE_OPERATIONS, LAYOUT_OPERATIONS, FOCUSED_LAYOUT_OPERATIONS } from './tool-operations';
export { REBUILD_TOOLS, REVISION_BOUND_TOOLS, ASK_TOOLS, MUTATING_TOOLS } from './tool-names';
export { toolDefinitions, minimalTool, wireOrder } from './tool-definitions';
export {
  asksForSeo,
  asksToManagePages,
  asksToFindText,
  asksToRemoveSource,
  asksForSource,
  asksForPagePerItem,
  asksForCollection,
  asksForShopify,
  asksForEndpoint,
  asksForPreview,
  asksForHistory,
  asksToStep,
  asksAboutStopping,
  asksToOpenPage,
  asksToShowPage,
  asksForPerformance,
  asksForBlocks,
  asksForComponent
} from './tool-requests';
export { focusedTools, type ToolMode, type RunTools, toolsForRun, type EditorTools, opensSourceViews } from './run-tools';
export { tasksReadTool, attachedComponentTool, libraryTools, importImageTool } from './tool-variants';
export {
  contentModeBatchRefusal,
  CONTENT_MODE_DETAILS,
  refusedByContentMode,
  contentModeToolRefusal,
  contentModeRun
} from './content-mode-tools';
export { findPageToOpen } from './editor-tools';
export { pageOutside, operationsOutside } from './offered-checks';
export { searchProjectComponents, searchSavedComponents, themeReferenceRead, findsOtherThemes } from './component-reads';
export { libraryAttachment, libraryImage, assetSummary, imageRef, imageAnswer, ownImageAnswer, imageLabel } from './asset-tools';
export type { ToolHost, RemoteImageRequest, ImportedImage } from './tool-host';
export { measurePage, fitInspection } from './inspection-tools';
export { labelForOps } from './operation-tools';
/** Operations that need Developer mode, shown only to runs that have it. */
export { CODE_OPERATIONS } from '@pipeline/developer-mode';
/** Below this window a model only gets the focused tools: the general operation schema alone would crowd it out. */
export { FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
export { MAX_RESULT_CHARS, serializeResult } from './result';
export type { ToolOutcome } from './result';

/**
 * Run one tool call. Its result always has the one shape every tool's has (see result.ts), with the revision the call
 * read wherever the tool does not name the one it reflects (a change names the revision it made).
 */
export async function executeTool(name: string, rawArgs: string, host: ToolHost, callId: string): Promise<ResultOutcome> {
  const revision = host.revision();
  return stamp(await runTool(name, rawArgs, host, callId, revision), revision);
}

async function runTool(
  name: string,
  rawArgs: string,
  host: ToolHost,
  callId: string,
  revision: number
): Promise<ToolOutcome | ResultOutcome> {
  // An own key only: "constructor" is no tool either.
  if (!Object.hasOwn(TOOL_ARGS, name)) return toolError('INVALID_ARGUMENT', `Unknown tool "${name}".`);
  // Studio Help's own lookup checks its arguments (#5810): read_builder_help takes a section or a topic there.
  if ((name === SEARCH_HELP || name === READ_HELP) && host.help) return host.help(name, rawArgs);
  let parsed: unknown;
  try {
    parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return toolError('INVALID_ARGUMENT', 'Arguments were not valid JSON.');
  }
  parsed = decodeToolArgs(name, parsed);
  // Its own checks name each problem by its path, and keep the call for a repair that sends only what was wrong.
  if (name === 'upsert_managed_component') return runManagedComponent(parsed, host, callId, (host.macros ??= newMacroMemory()));
  const schema = TOOL_ARGS[name as ToolName];
  const r = schema.safeParse(parsed);
  if (!r.success && name === 'upsert_page_with_sections' && host.macros) supersedeDraft(host.state(), host.macros, parsed);
  if (!r.success)
    return toolError(
      'INVALID_ARGUMENT',
      r.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`)
        .join('; ')
    );
  const args = r.data as never;
  const state = host.state();
  switch (name as ToolName) {
    case 'read_builder_help': {
      const { topic } = args as z.infer<typeof TOOL_ARGS.read_builder_help>;
      return { ok: true, content: { revision: host.revision(), topic, answer: builderHelp(state, topic) } };
    }
    // Only offered where the run has Help, which answers it above.
    case 'search_builder_help':
      return toolError('VALIDATION_FAILED', 'Studio Help isn’t available in this request.', { recoverable: false });
    case 'read_project':
      return readProject(args as z.infer<(typeof TOOL_ARGS)['read_project']>, state, host, parsed);
    case 'read_page':
      return readPage(args as z.infer<(typeof TOOL_ARGS)['read_page']>, state, host);
    case 'inspect_element':
      return inspectElement(args as z.infer<(typeof TOOL_ARGS)['inspect_element']>, state, host);
    case 'search_components':
      return searchComponents(args as z.infer<(typeof TOOL_ARGS)['search_components']>, state, host);
    case 'read_component': {
      const a = args as z.infer<(typeof TOOL_ARGS)['read_component']>;
      if (a.componentIds === undefined) return readComponentTool(state, host, a);
      return readComponents(state, host, a);
    }
    case 'search_assets':
      return searchAssets(args as z.infer<(typeof TOOL_ARGS)['search_assets']>, state);
    case 'import_remote_image':
      return importRemoteImage(args as z.infer<(typeof TOOL_ARGS)['import_remote_image']>, host, callId);
    case 'apply_operations':
      return applyOperations(args as z.infer<(typeof TOOL_ARGS)['apply_operations']>, state, host, callId);
    case 'read_source':
      return readSource(args as z.infer<(typeof TOOL_ARGS)['read_source']>, state, host);
    case 'apply_source_patch':
      return applySourcePatch(args as z.infer<(typeof TOOL_ARGS)['apply_source_patch']>, state, host, callId);
    case 'inspect_layout':
      return inspectLayout(args as z.infer<(typeof TOOL_ARGS)['inspect_layout']>, state, host, revision);
    case 'inspect_component':
      return inspectComponent(args as z.infer<(typeof TOOL_ARGS)['inspect_component']>, state, host);
    case 'validate_project':
      return runValidateProject(args as z.infer<typeof VALIDATE_ARGS>, host);
    case 'audit_seo': {
      const report = seoReport(state, host.revision(), args as z.infer<typeof AUDIT_SEO_ARGS>, MAX_RESULT_CHARS - 200);
      return report.ok ? { ok: true, content: report.content } : toolError('INVALID_ARGUMENT', report.message);
    }
    case 'audit_performance': {
      const report = performanceReport(
        state,
        host.revision(),
        host.performance?.() ?? null,
        args as z.infer<typeof AUDIT_PERFORMANCE_ARGS>,
        MAX_RESULT_CHARS - 200
      );
      return report.ok ? { ok: true, content: report.content } : toolError('INVALID_ARGUMENT', report.message);
    }
    case 'search_site_content':
      return runSearchContent(args as z.infer<typeof SEARCH_CONTENT_ARGS>, host);
    case 'replace_site_text':
      return runReplaceText(args as z.infer<typeof REPLACE_TEXT_ARGS>, host, callId);
    case 'locate_field':
      return locateField(args as z.infer<(typeof TOOL_ARGS)['locate_field']>, state, host);
    case 'read_attached_file':
      return readAttachedFile(args as z.infer<(typeof TOOL_ARGS)['read_attached_file']>, host);
    case 'fetch_web_page':
      return runFetchWebPage(args as z.infer<typeof FETCH_WEB_PAGE_ARGS>, host.webPages);
    case 'map_website':
      return runMapWebsite(args as z.infer<typeof MAP_WEBSITE_ARGS>, host.siteMaps);
    case 'inspect_website':
      return runInspectWebsite(args as z.infer<(typeof TOOL_ARGS)['inspect_website']>, host);
    case 'describe_image':
      return runDescribeImage(args as z.infer<typeof DESCRIBE_IMAGE_ARGS>, host);
    case 'inspect_variation':
      return runInspectVariation(args as InspectVariationArgs, host);
    // The frontier model's code lands through the tools' own handlers, as if the hosted model had sent it (#4923).
    case 'write_component_code':
      return runWriteComponentCode(args as WriteComponentCodeArgs, host, callId, (tool, landed) =>
        runTool(tool, JSON.stringify(landed), host, callId, revision)
      );
    // A question to a frontier model, or the open model standing in for one in a teacher run: advice, never an edit.
    case 'consult_frontier':
      return runConsultFrontier(args as ConsultFrontierArgs, host, callId);
    case 'propose_design_directions':
      return proposeDesignDirections(args as z.infer<(typeof TOOL_ARGS)['propose_design_directions']>, host);
    case 'create_download':
      return createDownload(args as z.infer<(typeof TOOL_ARGS)['create_download']>, host);
    case 'set_preview':
      return runSetPreview(args as z.infer<(typeof TOOL_ARGS)['set_preview']>, state, host);
    case 'step_history':
      return stepHistory(args as z.infer<(typeof TOOL_ARGS)['step_history']>, host);
    case 'request_tools':
      return requestTools(args as z.infer<(typeof TOOL_ARGS)['request_tools']>, host);
    case 'open_page':
      return openPage(args as z.infer<(typeof TOOL_ARGS)['open_page']>, state, host);
    case 'open_in_editor':
      return runOpenInEditor(args as z.infer<(typeof TOOL_ARGS)['open_in_editor']>, state, host);
    case 'save_version':
      return saveVersion(args as z.infer<(typeof TOOL_ARGS)['save_version']>, host);
    case 'list_notes':
    case 'pin_note':
    case 'resolve_notes':
      return executeNoteTool(name as NoteToolName, args, host, findPageToOpen);
    case 'list_versions':
      return runListVersions(args as z.infer<typeof LIST_VERSIONS_ARGS>, host);
    case 'review_version':
      return runReviewVersion(args as z.infer<typeof REVIEW_VERSION_ARGS>, host);
    case 'restore_version':
      return runRestoreVersion(args as z.infer<typeof RESTORE_VERSION_ARGS>, host);
    case 'list_review_editions':
      return listReviewEditions(host);
    case 'capture_review_edition':
      return captureReviewEdition(args as z.infer<(typeof TOOL_ARGS)['capture_review_edition']>, state, host);
    case 'save_component_to_library':
      return saveComponentToLibrary(args as z.infer<(typeof TOOL_ARGS)['save_component_to_library']>, state, host);
    case 'insert_saved_component':
      return insertSavedComponent(args as z.infer<(typeof TOOL_ARGS)['insert_saved_component']>, state, host, callId);
    case 'place_attached_component':
      return placeAttachedComponent(args as z.infer<(typeof TOOL_ARGS)['place_attached_component']>, state, host, callId);
    case 'request_clarification':
      return requestClarification(args as z.infer<(typeof TOOL_ARGS)['request_clarification']>, state, host);
    case 'move_section':
      return moveSection(args as z.infer<(typeof TOOL_ARGS)['move_section']>, host, callId);
    case 'add_section':
      return addSection(args as z.infer<(typeof TOOL_ARGS)['add_section']>, host, callId);
    case 'edit_section':
      return editSection(args as z.infer<(typeof TOOL_ARGS)['edit_section']>, host, callId);
    case 'upsert_page_with_sections':
      return runUpsert(args as z.infer<typeof UPSERT_ARGS>, host, callId, (host.macros ??= newMacroMemory()));
    case 'upsert_managed_component':
      return runManagedComponent(args, host, callId, (host.macros ??= newMacroMemory()));
    case 'update_site_brand':
      return runBrand(args as z.infer<typeof BRAND_ARGS>, host, callId);
    case 'update_page_seo':
      return runPageSeo(args as z.infer<typeof PAGE_SEO_ARGS>, host, callId);
    case 'update_site_seo':
      return runSiteSeo(args as z.infer<typeof SITE_SEO_ARGS>, host, callId);
    case 'update_archive_seo':
      return runArchiveSeo(args as z.infer<typeof ARCHIVE_SEO_ARGS>, host, callId);
    case 'delete_page':
      return runDeletePage(args as z.infer<typeof DELETE_PAGE_ARGS>, host, callId);
    case 'manage_pages':
      return runManagePages(args as z.infer<typeof MANAGE_PAGES_ARGS>, host, callId);
    case 'manage_redirects':
      return runManageRedirects(args as z.infer<typeof MANAGE_REDIRECTS_ARGS>, host, callId);
    case 'list_collection_entries':
      return runListEntries(args as z.infer<typeof LIST_ENTRIES_ARGS>, host);
    case 'read_collection_entry':
      return runReadEntry(args as z.infer<typeof READ_ENTRY_ARGS>, host);
    case 'upsert_collection_entry':
      return runUpsertEntry(args as z.infer<typeof UPSERT_ENTRY_ARGS>, host, callId);
    case 'reorder_collection_entries':
      return runReorderEntries(args as z.infer<typeof REORDER_ENTRIES_ARGS>, host, callId);
    case 'update_collection_term':
      return runUpdateTerm(args as z.infer<typeof UPDATE_TERM_ARGS>, host, callId);
    case 'define_collection':
      return runDefineCollection(args as z.infer<typeof DEFINE_COLLECTION_ARGS>, host, callId);
    case 'connect_collection_list':
      return connectCollectionList(args as z.infer<typeof CONNECT_LIST_ARGS>, state, host, callId);
    case 'read_layout':
      return readLayout(args as z.infer<(typeof TOOL_ARGS)['read_layout']>, host);
    case 'edit_collection_layout':
      return runEditLayout(args as z.infer<(typeof TOOL_ARGS)['edit_collection_layout']>, host, callId);
    case 'inspect_source_sample':
      return runInspectSource(args as z.infer<typeof INSPECT_SOURCE_ARGS>, host);
    case 'write_source_converter':
      return runWriteSource(args as z.infer<typeof WRITE_SOURCE_ARGS>, host, callId);
    case 'connect_external_source':
      return runConnectSource(args as z.infer<typeof CONNECT_SOURCE_ARGS>, host, callId);
    case 'sync_external_source':
      return runSyncSource(args as z.infer<typeof SYNC_SOURCE_ARGS>, host, callId);
    case 'remove_external_source':
      return runRemoveSource(args as z.infer<typeof REMOVE_SOURCE_ARGS>, host, callId);
    case 'list_endpoints':
      return runListEndpoints(host);
    case 'read_endpoint':
      return runReadEndpoint(args as z.infer<typeof READ_ENDPOINT_ARGS>, host);
    case 'create_endpoint':
      return runCreateEndpoint(args as z.infer<typeof CREATE_ENDPOINT_ARGS>, host);
    case 'update_endpoint':
      return runUpdateEndpoint(args as z.infer<typeof UPDATE_ENDPOINT_ARGS>, host);
    case 'delete_endpoint':
      return runDeleteEndpoint(args as z.infer<typeof DELETE_ENDPOINT_ARGS>, host);
    case 'declare_endpoint_variables':
      return runDeclareEndpointVariables(args as z.infer<typeof DECLARE_ENDPOINT_VARIABLES_ARGS>, host);
    case 'test_endpoint':
      return runTestEndpoint(args as z.infer<typeof TEST_ENDPOINT_ARGS>, host);
    case 'connect_shopify_demo':
      return runConnectShopifyDemo(args as z.infer<typeof CONNECT_SHOPIFY_DEMO_ARGS>, host, callId);
    case 'list_shopify_catalogue':
      return runListShopifyCatalogue(args as z.infer<typeof LIST_SHOPIFY_CATALOGUE_ARGS>, host);
    case 'bind_shopify_product':
      return runBindShopify('product', args as z.infer<typeof BIND_SHOPIFY_PRODUCT_ARGS>, host, callId);
    case 'bind_shopify_collection':
      return runBindShopify('collection', args as z.infer<typeof BIND_SHOPIFY_COLLECTION_ARGS>, host, callId);
    case 'inspect_unresolved_shopify_bindings':
      return runInspectUnresolvedShopify(args as z.infer<typeof INSPECT_UNRESOLVED_SHOPIFY_ARGS>, host);
    case 'install_shopify_endpoints':
      return runInstallShopifyEndpoints(host, callId);
    case 'update_project_brief':
      return runUpdateBrief(args as z.infer<typeof UPDATE_BRIEF_ARGS>, host, callId);
    case 'update_project_tasks':
      return runUpdateTasks(args as z.infer<typeof UPDATE_TASKS_ARGS>, host, callId);
    case 'read_site_authors':
      return runReadAuthors(args as z.infer<typeof READ_AUTHORS_ARGS>, host);
    case 'update_site_authors':
      return runUpdateAuthors(args as z.infer<typeof UPDATE_AUTHORS_ARGS>, host, callId);
    case 'update_theme_component':
      return runUpdateThemeComponent(args as z.infer<typeof UPDATE_THEME_COMPONENT_ARGS>, host, callId);
    case 'update_theme_release':
      return runUpdateThemeRelease(args as z.infer<typeof UPDATE_THEME_RELEASE_ARGS>, host, callId);
    case 'set_selected_style':
    case 'set_selected_text':
    case 'update_selected_props':
    case 'edit_selected_list':
    case 'edit_selected_table':
    case 'style_selected_element':
    case 'request_wider_scope':
      return runSelectionTool(name as keyof typeof SELECTION_ARGS, args, host, callId);
    case 'edit_definition_node':
    case 'bind_definition_field':
    case 'manage_component_prop':
    case 'manage_component_state':
    case 'set_component_placement':
    case 'style_definition_element':
    case 'add_definition_variant':
    case 'insert_definition_node':
    case 'remove_definition_node':
      return runDefinitionTool(name as DefinitionToolName, args, host, callId);
  }
}
