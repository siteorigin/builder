/**
 * The arguments each of the assistant's tools takes, and how a call's raw arguments are read against them. A tool's schema,
 * its result and its name all follow TOOL_ARGS.
 */
import { z } from 'zod';
import { CHOICE_DESCRIPTION_MAX, CHOICE_LABEL_MAX, EDITOR_VIEWS } from '@shared/api';
import { EditOperationSchema } from '@shared/ops';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { TEXT_LIMITS } from '@shared/text-limits';
import { VISITOR_TEXT_KEYS } from '@shared/visitor-text';
import { AUDIT_SEO_ARGS } from './seo-report';
import { AUDIT_PERFORMANCE_ARGS } from './performance-report';
import { UPSERT_ARGS } from './macros';
import { BRAND_ARGS } from './brand';
import { DELETE_PAGE_ARGS, MANAGE_PAGES_ARGS, MANAGE_REDIRECTS_ARGS } from './page-tools';
import { ARCHIVE_SEO_ARGS, PAGE_SEO_ARGS, SITE_SEO_ARGS } from './seo-tools';
import { CONNECT_LIST_ARGS } from './collection-lists';
import {
  CREATE_ENDPOINT_ARGS,
  DECLARE_ENDPOINT_VARIABLES_ARGS,
  DELETE_ENDPOINT_ARGS,
  LIST_ENDPOINTS_ARGS,
  READ_ENDPOINT_ARGS,
  TEST_ENDPOINT_ARGS,
  UPDATE_ENDPOINT_ARGS
} from './endpoint-tools';
import {
  BIND_SHOPIFY_COLLECTION_ARGS,
  BIND_SHOPIFY_PRODUCT_ARGS,
  CONNECT_SHOPIFY_DEMO_ARGS,
  INSPECT_UNRESOLVED_SHOPIFY_ARGS,
  INSTALL_SHOPIFY_ENDPOINTS_ARGS,
  LIST_SHOPIFY_CATALOGUE_ARGS
} from './shopify-tools';
import { CONNECT_SOURCE_ARGS, INSPECT_SOURCE_ARGS, REMOVE_SOURCE_ARGS, SYNC_SOURCE_ARGS, WRITE_SOURCE_ARGS } from './source-tools';
import {
  REORDER_ENTRIES_ARGS,
  UPDATE_TERM_ARGS,
  DEFINE_COLLECTION_ARGS,
  LIST_ENTRIES_ARGS,
  READ_ENTRY_ARGS,
  UPSERT_ENTRY_ARGS
} from './collection-tools';
import { PROJECT_SECTIONS } from './budget';
import { MANAGED_COMPONENT_ARGS } from './managed-component';
import { ADD_SECTION_ARGS, EDIT_SECTION_ARGS, MOVE_SECTION_ARGS } from './section-edit';
import { SELECTION_ARGS } from './selection';
import { DEFINITION_ARGS } from './definition';
import { TOOL_GROUPS } from './tool-groups';
import { BUILDER_TOPICS } from './builder-help';
import { SEARCH_ARGS as HELP_SEARCH_ARGS } from './help-tools';
import { LIST_VERSIONS_ARGS, RESTORE_VERSION_ARGS, REVIEW_VERSION_ARGS } from './version-tools';
import { ENTRY_FIELDS, PAGE_FIELDS, SITE_FIELDS } from '@engine/locate';
import { VALIDATE_ARGS } from './validation';
import { UPDATE_BRIEF_ARGS } from './brief-tools';
import { UPDATE_TASKS_ARGS } from './task-tools';
import { READ_AUTHORS_ARGS, UPDATE_AUTHORS_ARGS } from './author-tools';
import { NOTE_TOOL_ARGS } from './note-tools';
import { LAYOUT_TARGET, MAX_LAYOUT_TARGETS } from './layout-targets';
import { MAX_REVIEW_WIDTH, MIN_REVIEW_WIDTH } from '@shared/review-edition';
import { DEFAULT_FILE_PAGE, MAX_FILE_PAGE } from './attached-files';
import { FETCH_WEB_PAGE_ARGS } from './web-page-tool';
import { MAP_WEBSITE_ARGS } from './site-map-tool';
import { REPLACE_TEXT_ARGS, SEARCH_CONTENT_ARGS } from './content-tools';
import { DOWNLOAD_FORMATS } from '@shared/chat-downloads';
import { DIRECTION_LIMITS, MAX_DIRECTIONS, MAX_SWATCHES, MIN_DIRECTIONS, MIN_SWATCHES } from '@shared/design-directions';
import { INSPECT_WEBSITE_ARGS } from './website-tools';
import { DESCRIBE_IMAGE_ARGS } from './describe-tool';
import { INSPECT_VARIATION_ARGS } from './variation-tool';
import { WRITE_COMPONENT_CODE_ARGS } from './code-writer';
import { CONSULT_FRONTIER_ARGS } from './frontier-consult';
import { UPDATE_THEME_COMPONENT_ARGS, UPDATE_THEME_RELEASE_ARGS } from './theme-update';

const owner = z.object({ kind: z.enum(['page', 'shell', 'component', 'template', 'archive']), id: z.string() });

/** What a mutating call asks to change (spec 13.3), checked against what the request may change. */
const REQUESTED_SCOPE = z.object({
  kind: z.enum(['selection', 'page', 'component', 'site']),
  targetIds: z.array(z.string()).optional().describe('One pageId, definitionId or node ID; none for site.')
});
const SCOPE_NOTE = 'What this call changes. Wider than the request may change is refused; narrower limits the call.';

/** The preview widths the toolbar takes (renderer lib/layout VIEWPORT_LIMITS). */
const VIEWPORT_WIDTHS = { min: 240, max: 2560 };
/** The most History steps one step_history call takes. */
const MAX_HISTORY_STEPS = 10;

/** The most operations one apply_operations call takes. */
export const MAX_BATCH_OPERATIONS = 30;

/** A collection's own layout, as a whole-site run names it (#1408): its entry pages' layout or its index layout. */
export const LAYOUT_OWNER = z.object({
  kind: z
    .enum(['template', 'archive'])
    .describe(
      '"template": the page every entry has. "archive": the collection\'s index at its address, with its later pages and category pages.'
    ),
  id: z.string().describe("The collection's ID.")
});

/**
 * open_in_editor's text with or without a collection's Connect external source and the import of posts (#1964): a
 * request that asks about neither is offered the tool without them (openInEditorTool), keeping a small window for the rest.
 */
export const OPEN_SOURCE_VIEWS: ReadonlySet<string> = new Set(['source_settings', 'import']);
export const openViewText = (sources: boolean) =>
  `What to open: an entry of a collection in Content, a section on a page, a page's outline, Find and replace, a component in Component Studio, a collection's entry or index layout, a page's settings or its Search & sharing, ${sources ? "a collection's Connect external source, Import, " : ''}or one of the editor views.`;
export const openCollectionText = (sources: boolean) =>
  `For entry, optional: the collection it is in, by ID or name. For entry_layout and archive_layout: the collection whose layout opens, by ID or name.${sources ? ' For source_settings: the collection whose Connect external source opens. For import, optional: the collection what is imported goes into (default the blog: Posts; without Posts, the first collection by ID that posts can be imported into; else a new Posts).' : ''}`;

/** The most components one batched read_component names. */
const MAX_BATCH_COMPONENTS = 8;

export const TOOL_ARGS = {
  read_builder_help: z.object({ topic: z.enum(BUILDER_TOPICS) }).strict(),
  /** Studio Help's sections (#5810): offered, and answered, only where the run has Help (helpTools, ToolHost.help). */
  search_builder_help: HELP_SEARCH_ARGS,
  read_project: z.object({
    sections: z.array(z.enum(PROJECT_SECTIONS)).optional(),
    pageQuery: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .optional()
      .describe('pageIndex alone: match a title or route. Omit to list all pages in order.'),
    language: z.string().max(100).optional().describe('visitorText: one language ("fr", "pt-BR").'),
    // The pieces' names are checked, not listed: every tool signature a model reads carries this argument.
    keys: z
      .array(
        z.string().refine((k) => (VISITOR_TEXT_KEYS as readonly string[]).includes(k), 'not a visitor text piece; name one a result lists')
      )
      .max(VISITOR_TEXT_KEYS.length)
      .optional()
      .describe('visitorText: only these pieces, as moreKeys lists them.'),
    offset: z.number().int().min(0).optional().describe('Continue the same section with its nextOffset.')
  }),
  read_page: z.object({ pageId: z.string(), nodeId: z.string().optional().describe('Optional subtree to read.') }),
  inspect_element: z.object({
    owner,
    nodeId: z.string(),
    prop: z
      .string()
      .optional()
      .describe('Read one content field whole instead of the node: a property of a placed component, or "text" for a text element.'),
    itemId: z.string().optional().describe('With prop, for a list: the item whose field to read.'),
    field: z.string().optional().describe('With prop and itemId: the field of that item.'),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('With prop: where to go on reading a long value, from the next a previous read returned.')
  }),
  search_components: z.object({
    query: z.string().describe('Words such as "pricing", "team", "image text".'),
    limit: z.number().int().min(1).max(20).optional()
  }),
  read_component: z.object({
    componentId: z.string().optional(),
    componentIds: z
      .array(z.string().max(120))
      .min(1)
      .max(MAX_BATCH_COMPONENTS)
      .optional()
      .describe(
        'Several components at once, up to 8: each contract in one result, an unknown ID reported beside the others. Alone: no structure.'
      ),
    packId: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe("With componentId or componentIds: another installed theme's, from search_components."),
    definitionId: z.string().optional(),
    structure: z.boolean().optional().describe('Its design too.'),
    section: z.enum(['markup', 'css', 'tokens']).optional(),
    offset: z.number().int().min(0).optional().describe('With structure: next, from the last read.'),
    placement: z.string().optional().describe('With structure: a node ID placing it, for its overrides.')
  }),
  search_assets: z.object({
    query: z.string().optional(),
    limit: z.number().int().min(1).max(50).optional(),
    unusedOnly: z.boolean().optional()
  }),
  import_remote_image: z.object({
    url: z.string().min(1).max(2048).describe("The image's own http:// or https:// address, never a web page's."),
    filename: z.string().max(200).optional().describe('What to call it, such as "kiln-logo"; its address names it otherwise.'),
    alt: z
      .string()
      .max(TEXT_LIMITS.altSuggestion)
      .optional()
      .describe("What the image shows, as the author or the page says (you can't see it), kept as its suggested alt text.")
  }),
  search_site_content: SEARCH_CONTENT_ARGS,
  replace_site_text: REPLACE_TEXT_ARGS,
  apply_operations: z.object({
    expectedRevision: z.number().int().describe('The revision you last read. Mismatches are rejected; read again and retry.'),
    scope: REQUESTED_SCOPE.optional().describe(SCOPE_NOTE),
    operations: z.array(EditOperationSchema).min(1).max(MAX_BATCH_OPERATIONS)
  }),
  read_source: z.object({ definitionId: z.string(), startLine: z.number().int().min(1).optional(), endLine: z.number().int().optional() }),
  apply_source_patch: z.object({
    definitionId: z.string(),
    expectedRevision: z.number().int().describe('The revision read_source returned. On a mismatch, read it again.'),
    expectedHash: z.string().describe('Hash returned by read_source.'),
    scope: REQUESTED_SCOPE.describe(
      `${SCOPE_NOTE} From a selection, only code placed nowhere else: component.convertToCode the selected placement, then patch the copy.`
    ),
    edits: z
      .array(z.object({ find: z.string(), replace: z.string() }))
      .optional()
      .describe('Exact text replacements applied in order. Each find must match exactly once.'),
    source: z.string().optional().describe('Full replacement source, instead of edits.'),
    properties: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('The whole new property schema, when the code takes other properties.'),
    expectedPropertiesHash: z.string().optional().describe('With properties: the propertiesHash read_source returned.'),
    renames: z
      .array(z.object({ from: z.string(), to: z.string() }))
      .max(60)
      .optional()
      .describe('With properties: renamed ones; placements keep their values.')
  }),
  inspect_layout: z.object({
    pageId: z.string(),
    viewport: z.enum(['phone', 'tablet', 'desktop', 'wide']),
    refs: z
      .array(LAYOUT_TARGET)
      .min(1)
      .max(MAX_LAYOUT_TARGETS)
      .optional()
      .describe("Findings' refs, or elements by owner and nodeId: measure only those. Omit for the whole page."),
    scheme: z
      .enum(['light', 'dark'])
      .optional()
      .describe(
        "A site with a dark palette: measure in its light or dark colors, which contrast depends on. Omitted, the colors the preview shows. The result's scheme names the colors measured."
      )
  }),
  inspect_component: z.object({
    definitionId: z.string().optional().describe('A component of the project.'),
    componentId: z.string().optional().describe('Or a theme catalog component, whether or not the project has it yet.'),
    owner: owner.optional().describe('Or, with nodeId, a placement: its own content and variant choices are the starting point.'),
    nodeId: z.string().optional(),
    offset: z.number().int().min(0).optional().describe('Continue a sweep: the offset a previous call returned in next.'),
    scheme: z
      .enum(['light', 'dark'])
      .optional()
      .describe(
        "A site with a dark palette: measure in its light or dark colors, which contrast depends on. Omitted, the colors the preview shows. The result's scheme names the colors measured."
      )
  }),
  validate_project: VALIDATE_ARGS,
  audit_seo: AUDIT_SEO_ARGS,
  audit_performance: AUDIT_PERFORMANCE_ARGS,
  request_clarification: z.object({
    question: z.string().min(1).max(300),
    // A choice is its label, or a label with one line on what it entails (#2537); the answer is the label.
    choices: z
      .array(
        z.union([
          z.string().max(CHOICE_LABEL_MAX),
          z.object({ label: z.string().max(CHOICE_LABEL_MAX), description: z.string().max(CHOICE_DESCRIPTION_MAX) })
        ])
      )
      .max(4)
      .optional(),
    assetIds: z
      .array(z.string())
      .max(4)
      .optional()
      .describe(
        'Library images to offer as choices, by the assetId search_assets returns. The user sees each picture and its name; the answer names the chosen assetId.'
      ),
    widenScope: z
      .boolean()
      .optional()
      .describe(
        "Set true to ask permission to change more than the selected element. The app shows yes/no choices; on yes, the run may change anything, with the whole site's tools (entries and posts too)."
      )
  }),
  locate_field: z.object({
    target: z
      .discriminatedUnion('kind', [
        z.object({
          kind: z.literal('prop'),
          owner,
          nodeId: z.string().describe('The placed component (an instance node ID from read_page).'),
          prop: z.string().describe('Its property, as read_page shows it, for example "items".'),
          itemId: z.string().optional().describe('For a list property: the id of one item. For a table: one row\'s id ("row_…").'),
          field: z
            .string()
            .optional()
            .describe(
              'For a list item, or an object property: its field, for example "value". For a table: one column\'s id ("col_…"); with itemId that row\'s cell, alone the column\'s name.'
            )
        }),
        z.object({
          kind: z.literal('site'),
          field: z.enum(SITE_FIELDS as [string, ...string[]]).describe('The site setting, in Site settings.')
        }),
        z.object({
          kind: z.literal('colors'),
          scheme: z.enum(['light', 'dark']).describe('The palette: dark only on a site with dark colors.'),
          token: z.string().optional().describe('A color token ID; leave out for the palette itself.')
        }),
        z.object({
          kind: z.literal('pageSeo'),
          pageId: z.string().describe('The page: its ID or route.'),
          field: z
            .enum(PAGE_FIELDS as [string, ...string[]])
            .describe(
              'The page setting: pageTitle, route, draft, showHeader, showFooter, or a Search & sharing setting (title is its search title), or structuredData.'
            )
        }),
        z.object({
          kind: z.literal('entry'),
          collectionId: z.string(),
          entryId: z.string(),
          field: z.enum(ENTRY_FIELDS as [string, ...string[]]).describe('The field of the entry in its writer; body is its text.')
        })
      ])
      .describe(
        "What to find: a placed component's content field (prop), a site setting (site), a color (colors), a page's own setting (pageSeo), or a collection entry's field (entry)."
      )
  }),
  open_page: z.object({
    page: z.string().min(1).max(600).describe('The page to open: its ID, its route (such as /about/) or its title, as the author named it.')
  }),
  // Its groups are those request_tools offers in the step (tool-groups.ts): the run checks each against them (#2342).
  request_tools: z.object({ groups: z.array(z.string().max(40)).min(1).max(TOOL_GROUPS.length) }),
  open_in_editor: z.object({
    view: z
      .enum([
        'entry',
        'section',
        'outline',
        'find_replace',
        'component_studio',
        'entry_layout',
        'archive_layout',
        'page_settings',
        'page_seo',
        'source_settings',
        'import',
        ...EDITOR_VIEWS
      ])
      .describe(openViewText(true)),
    target: z
      .string()
      .min(1)
      .max(600)
      .optional()
      .describe(
        "For entry: its ID, address, title or slug. For section: its node ID or its name. For component_studio: the component's ID or name. Nothing else takes it."
      ),
    collection: z.string().min(1).max(200).optional().describe(openCollectionText(true)),
    page: z
      .string()
      .min(1)
      .max(600)
      .optional()
      .describe(
        'For section, optional: the page it is on (ID, route or title) when the author names one; otherwise the page they are on. For outline, optional: the page whose headings to show. For page_settings and page_seo: the page whose settings open.'
      ),
    query: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('For find_replace, optional: the words to look for, exactly as the author wrote them, when they named any.')
  }),
  save_version: z.object({
    name: z.string().min(1).max(200).describe('The name the author gave the version, as they wrote it.'),
    when: z
      .enum(['now', 'after_changes'])
      .describe(
        'now: the site as it is before this request changes anything ("save a backup first"). after_changes: the site as the changes this request makes leave it, saved once they are checked and kept ("…, then save a version").'
      )
  }),
  list_versions: LIST_VERSIONS_ARGS,
  review_version: REVIEW_VERSION_ARGS,
  restore_version: RESTORE_VERSION_ARGS,
  list_review_editions: z.object({}),
  ...NOTE_TOOL_ARGS,
  capture_review_edition: z.object({
    routes: z
      .array(z.string().min(1).max(600))
      .min(1)
      .max(50)
      .describe('The address of each page to capture, such as / or /about/, in the order the client should see them.'),
    widths: z
      .array(
        z.object({
          label: z.string().min(1).max(64).describe('Its name, such as "Desktop" or "Phone".'),
          width: z.number().int().min(MIN_REVIEW_WIDTH).max(MAX_REVIEW_WIDTH).describe('In CSS pixels.')
        })
      )
      .min(1)
      .max(8)
      .optional()
      .describe('The viewport widths to picture each page at. Leave it out for Desktop (1440) and Phone (390).')
  }),
  save_component_to_library: z.object({
    definitionId: z.string().min(1).max(200).describe("The project component's definitionId (one of the project's own, never the theme's).")
  }),
  insert_saved_component: z.object({
    savedId: z.string().min(1).max(200).describe('The savedId search_components listed.'),
    digest: z.string().min(1).max(200).describe('The digest listed with it: the saved copy to insert.'),
    expectedRevision: z.number().int().describe('The revision you last read. Mismatches are rejected; read again and retry.'),
    pageId: z.string().min(1).max(600).describe('The page to place it on: its ID or route.'),
    parentId: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe("The node to place it in; omitted or null, among the page's sections (an element then goes in a section of its own)."),
    slot: z.string().min(1).max(100).optional().describe("The parent's slot, when it has more than one."),
    index: z.number().int().min(0).optional().describe("Its position among the parent's children; omitted, last.")
  }),
  place_attached_component: z.object({
    expectedRevision: z.number().int().describe('The revision you last read. Mismatches are rejected; read again and retry.'),
    pageId: z.string().min(1).max(600).describe('The page to place it on: its ID or route.'),
    nodeId: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'A node on the page to place it by, as Insert does with that node selected: a section goes just after the top-level section holding the node; an element goes into the container or component slot the node is, else just after it.'
      ),
    slot: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe('With nodeId of a placed component: the slot of it to put the component in, when it should not go in the first.'),
    index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Instead of nodeId: its position among the page's sections (0 is first). An element goes in a new section of its own there."
      )
  }),
  edit_section: EDIT_SECTION_ARGS,
  add_section: ADD_SECTION_ARGS,
  move_section: MOVE_SECTION_ARGS,
  upsert_page_with_sections: UPSERT_ARGS,
  update_site_brand: BRAND_ARGS,
  update_page_seo: PAGE_SEO_ARGS,
  update_site_seo: SITE_SEO_ARGS,
  update_archive_seo: ARCHIVE_SEO_ARGS,
  delete_page: DELETE_PAGE_ARGS,
  manage_pages: MANAGE_PAGES_ARGS,
  manage_redirects: MANAGE_REDIRECTS_ARGS,
  upsert_managed_component: MANAGED_COMPONENT_ARGS,
  list_collection_entries: LIST_ENTRIES_ARGS,
  read_collection_entry: READ_ENTRY_ARGS,
  upsert_collection_entry: UPSERT_ENTRY_ARGS,
  reorder_collection_entries: REORDER_ENTRIES_ARGS,
  update_collection_term: UPDATE_TERM_ARGS,
  define_collection: DEFINE_COLLECTION_ARGS,
  connect_collection_list: CONNECT_LIST_ARGS,
  inspect_source_sample: INSPECT_SOURCE_ARGS,
  write_source_converter: WRITE_SOURCE_ARGS,
  connect_external_source: CONNECT_SOURCE_ARGS,
  sync_external_source: SYNC_SOURCE_ARGS,
  remove_external_source: REMOVE_SOURCE_ARGS,
  list_endpoints: LIST_ENDPOINTS_ARGS,
  read_endpoint: READ_ENDPOINT_ARGS,
  create_endpoint: CREATE_ENDPOINT_ARGS,
  update_endpoint: UPDATE_ENDPOINT_ARGS,
  delete_endpoint: DELETE_ENDPOINT_ARGS,
  declare_endpoint_variables: DECLARE_ENDPOINT_VARIABLES_ARGS,
  test_endpoint: TEST_ENDPOINT_ARGS,
  connect_shopify_demo: CONNECT_SHOPIFY_DEMO_ARGS,
  list_shopify_catalogue: LIST_SHOPIFY_CATALOGUE_ARGS,
  bind_shopify_product: BIND_SHOPIFY_PRODUCT_ARGS,
  bind_shopify_collection: BIND_SHOPIFY_COLLECTION_ARGS,
  inspect_unresolved_shopify_bindings: INSPECT_UNRESOLVED_SHOPIFY_ARGS,
  install_shopify_endpoints: INSTALL_SHOPIFY_ENDPOINTS_ARGS,
  update_project_brief: UPDATE_BRIEF_ARGS,
  update_project_tasks: UPDATE_TASKS_ARGS,
  read_site_authors: READ_AUTHORS_ARGS,
  update_site_authors: UPDATE_AUTHORS_ARGS,
  read_layout: z.object({
    owner: LAYOUT_OWNER.optional().describe('The collection layout to read, in a request that may change the whole site.'),
    nodeId: z.string().optional().describe('Optional subtree to read.')
  }),
  edit_collection_layout: z.object({
    owner: LAYOUT_OWNER,
    expectedRevision: z.number().int().describe('The revision you last read. Mismatches are rejected; read again and retry.'),
    action: z
      .enum(['start', 'edit'])
      .describe(
        '"start" begins the index\'s own layout in place of the ready-made cards and returns it; "edit" applies operations to the layout.'
      ),
    operations: z
      .array(z.record(z.string(), z.unknown()))
      .min(1)
      .max(MAX_BATCH_OPERATIONS)
      .optional()
      .describe("edit only: the changes, applied atomically. Each names no owner: the call's owner is theirs.")
  }),
  update_theme_component: UPDATE_THEME_COMPONENT_ARGS,
  update_theme_release: UPDATE_THEME_RELEASE_ARGS,
  set_preview: z.object({
    viewport: z
      .enum(['wide', 'desktop', 'tablet', 'phone'])
      .optional()
      .describe(
        `A width preset: wide ${VIEWPORT_PRESETS.wide}px, desktop ${VIEWPORT_PRESETS.desktop}px, tablet ${VIEWPORT_PRESETS.tablet}px, phone ${VIEWPORT_PRESETS.phone}px.`
      ),
    width: z.number().int().min(VIEWPORT_WIDTHS.min).max(VIEWPORT_WIDTHS.max).optional().describe('Or a width in CSS px.'),
    scheme: z
      .enum(['light', 'dark', 'system'])
      .optional()
      .describe("Preview colors: the site's light or dark palette, or this computer's setting."),
    mode: z.enum(['edit', 'preview']).optional().describe('edit: click to select and change; preview: use the site as a visitor would.'),
    studio: z
      .object({
        sample: z
          .enum(['defaults', 'long', 'empty', 'rtl', 'largest'])
          .optional()
          .describe(
            'The sample content: defaults (Starting content), long (Long copy), empty (Empty fields), or for a component with a table, rtl (Right-to-left table) or largest (Largest table).'
          ),
        variants: z
          .array(z.object({ axis: z.string(), option: z.string() }).strict())
          .min(1)
          .max(20)
          .optional()
          .describe('The option to show on each variant axis named, by their IDs.'),
        states: z
          .array(z.object({ name: z.string(), value: z.union([z.boolean(), z.string(), z.number().int().min(0), z.null()]) }).strict())
          .min(1)
          .max(20)
          .optional()
          .describe(
            "The value to preview each UI state at: true or false, an option's value, or an item's position from 0; null for where visitors start."
          )
      })
      .strict()
      .optional()
      .describe("Component Studio's preview bar, while it is open: what the component is shown with. Never changes the design."),
    page: z
      .string()
      .min(1)
      .max(600)
      .optional()
      .describe('A page to show on the canvas, as Pages opens it: its ID, its route (such as /team/sofia/) or its title. Not with studio.')
  }),
  read_attached_file: z.object({
    fileId: z
      .string()
      .describe('The fileId of a text file the user attached: from <editor_context> attachedFiles, or named with an earlier request.'),
    offset: z.number().int().min(0).optional().describe('The character to read from: 0 for the start, or the nextOffset given before.'),
    limit: z.number().int().min(500).max(MAX_FILE_PAGE).optional().describe(`How many characters to read (default ${DEFAULT_FILE_PAGE}).`)
  }),
  fetch_web_page: FETCH_WEB_PAGE_ARGS,
  map_website: MAP_WEBSITE_ARGS,
  inspect_website: INSPECT_WEBSITE_ARGS,
  describe_image: DESCRIBE_IMAGE_ARGS,
  inspect_variation: INSPECT_VARIATION_ARGS,
  write_component_code: WRITE_COMPONENT_CODE_ARGS,
  consult_frontier: CONSULT_FRONTIER_ARGS,
  create_download: z.object({
    filename: z.string().min(1).max(200).describe('The name to offer it under, without a folder: its extension comes from format.'),
    format: z.enum(DOWNLOAD_FORMATS).describe('md (Markdown), csv, json or txt (plain text).'),
    content: z.string().min(1).describe('The whole file, exactly as it should be saved.')
  }),
  propose_design_directions: z.object({
    directions: z
      .array(
        z.object({
          title: z.string().min(1).max(DIRECTION_LIMITS.title).describe('Its name, a few words: the branch made from it is called this.'),
          rationale: z
            .string()
            .min(1)
            .max(DIRECTION_LIMITS.rationale)
            .describe('Why it suits this site and its audience, in one or two sentences.'),
          palette: z
            .array(
              z.object({
                color: z
                  .string()
                  .regex(/^#[0-9a-fA-F]{6}$/)
                  .describe('Six-digit hex, like #1f3a5c.'),
                name: z
                  .string()
                  .max(DIRECTION_LIMITS.swatchName)
                  .optional()
                  .describe('What it is called or used for, like "Ink" or "Accent".')
              })
            )
            .min(MIN_SWATCHES)
            .max(MAX_SWATCHES)
            .describe(`Its colors, ${MIN_SWATCHES} to ${MAX_SWATCHES}, the main ones first.`),
          headingFont: z.string().min(1).max(DIRECTION_LIMITS.font).describe('The font for headings, by name.'),
          bodyFont: z.string().min(1).max(DIRECTION_LIMITS.font).describe('The font for body text, by name.'),
          emphasis: z
            .string()
            .min(1)
            .max(DIRECTION_LIMITS.emphasis)
            .describe('The layout and sections it puts weight on, in a sentence: what it changes about how the site is laid out.')
        })
      )
      .min(MIN_DIRECTIONS)
      .max(MAX_DIRECTIONS)
  }),
  step_history: z.object({
    direction: z.enum(['undo', 'redo']),
    steps: z.number().int().min(1).max(MAX_HISTORY_STEPS).optional().describe('How many History steps, 1 unless the user asks for more.')
  }),
  ...SELECTION_ARGS,
  ...DEFINITION_ARGS
} as const;

export type ToolName = keyof typeof TOOL_ARGS;

/** How many tasks a small window's read of the list takes at a time. */
export const TASK_READ_LIMIT = z.number().int().min(1).max(50).optional();

type ContainerKind = 'array' | 'object';

/** What a parameter takes, when it takes only lists or objects: none when it can take text or any other value. */
function containerKinds(schema: unknown): ContainerKind[] {
  const def = (schema as { def: { type: string; innerType?: unknown; options?: unknown[] } }).def;
  if (def.type === 'optional' || def.type === 'nullable' || def.type === 'default') return containerKinds(def.innerType);
  if (def.type === 'array' || def.type === 'tuple') return ['array'];
  if (def.type === 'object' || def.type === 'record') return ['object'];
  if (def.type !== 'union') return [];
  const options = def.options!.map(containerKinds);
  return options.every((k) => k.length) ? options.flat() : [];
}

/**
 * A call's arguments with every list or object a model sent as a JSON string of it read back (#2045). Only the tool's
 * own parameters that take nothing else, one level deep; any other text is left for the schema to refuse.
 */
export function decodeToolArgs(name: string, parsed: unknown): unknown {
  if (!Object.hasOwn(TOOL_ARGS, name) || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  let out: Record<string, unknown> | null = null;
  for (const [key, schema] of Object.entries(TOOL_ARGS[name as ToolName].shape)) {
    const sent = Object.hasOwn(parsed, key) ? (parsed as Record<string, unknown>)[key] : undefined;
    if (typeof sent !== 'string') continue;
    const kinds = containerKinds(schema);
    if (!kinds.length) continue;
    let value: unknown;
    try {
      value = JSON.parse(sent);
    } catch {
      continue;
    }
    if (!value || typeof value !== 'object' || !kinds.includes(Array.isArray(value) ? 'array' : 'object')) continue;
    out ??= { ...(parsed as Record<string, unknown>) };
    out[key] = value;
  }
  return out ?? parsed;
}

/** A call's raw arguments as its tool reads them, for whatever else reads them: the same text when nothing was encoded. */
export function decodedArguments(call: { name: string; arguments: string }): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    return call.arguments;
  }
  const decoded = decodeToolArgs(call.name, parsed);
  if (decoded === parsed) return call.arguments;
  try {
    return JSON.stringify(decoded);
  } catch {
    // Nested too deeply to write out: the call is left for the tool to refuse, never ending the run here.
    return call.arguments;
  }
}
