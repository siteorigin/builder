/**
 * The assistant's tools in Content mode (#2407): those it withholds, and how it refuses a change to the design.
 */
import type { ProjectState } from '@shared/types';
import type { EditOperation, OperationType } from '@shared/ops';
import { contentModeOn, contentModeRefusal } from '@pipeline/content-mode';
import { SOURCE_CHANGE_TOOLS, ENDPOINT_TOOLS, ENDPOINT_READS, DEFINITION_TOOLS } from './tool-names';
import { toolDefinitions } from './tool-definitions';
import type { RunTools } from './run-tools';

/**
 * The operations Content mode (#2403) can let through: an element's words, pictures and links, a page's title and search
 * details and a picture's descriptions. Posts are written with their own tools. pipeline/content-mode.ts decides each one.
 */
const CONTENT_OPERATIONS = new Set<OperationType>([
  'node.setContent',
  'instance.setProp',
  'instance.resetProp',
  'page.update',
  'asset.update'
]);

/**
 * The tools a run in Content mode is never offered (#2407): each changes the site's design or how it is arranged, or
 * writes or runs its code, whatever it is sent. Page sections are placed and lists' items written whole, which Content
 * mode refuses too, so their copy is changed with the content operations instead.
 */
const CONTENT_MODE_WITHHELD: ReadonlySet<string> = new Set<string>([
  'upsert_page_with_sections',
  'update_site_brand',
  'update_site_seo',
  'update_archive_seo',
  'delete_page',
  'manage_pages',
  'manage_redirects',
  'upsert_managed_component',
  'define_collection',
  'update_collection_term',
  'connect_collection_list',
  'edit_collection_layout',
  'update_theme_component',
  'update_theme_release',
  'insert_saved_component',
  'place_attached_component',
  'restore_version',
  'set_selected_style',
  'style_selected_element',
  'edit_selected_list',
  'edit_selected_table',
  'apply_source_patch',
  'write_component_code',
  'write_source_converter',
  ...SOURCE_CHANGE_TOOLS,
  ...ENDPOINT_TOOLS.filter((n) => !ENDPOINT_READS.includes(n)),
  // Which store the site sells from, the server code that asks it, and which product or collection a component shows,
  // which Content mode keeps as the design chose it (pipeline/content-mode.ts) (#3222).
  'connect_shopify_demo',
  'install_shopify_endpoints',
  'bind_shopify_product',
  'bind_shopify_collection',
  ...DEFINITION_TOOLS
]);

/**
 * A Content mode refusal of a batch (#2407), as the model is told it: the reason, that no wider scope allows it, and
 * what it can do instead. Recoverable only when some of the batch is content, which can be sent again on its own: a
 * batch of nothing but design changes is never tried again.
 */
export function contentModeBatchRefusal(
  state: ProjectState,
  operations: readonly EditOperation[],
  reason: string
): { message: string; recoverable: boolean } {
  const content = operations.some((o) => contentModeRefusal(state, [o]) === null);
  const next = content
    ? 'send the content changes on their own, and tell the user the design is protected.'
    : 'do not send it again: tell the user the design is protected and offer a content-only alternative.';
  return {
    message: `${reason} The site’s owner has turned on Content mode, so no request or scope can change the design. Nothing in this batch was applied: ${next}`,
    recoverable: content
  };
}

/**
 * Marks a Content mode refusal (#2407): the design stays as it is however often it is asked for, so a refusal is the
 * answer, never a failure of the change that ends the run, nor a page still owed.
 */
export const CONTENT_MODE_DETAILS = { contentMode: true } as const;

/** Whether a refused call was refused by Content mode. */
export const refusedByContentMode = (error: { details?: unknown } | undefined): boolean =>
  !!error?.details && typeof error.details === 'object' && (error.details as { contentMode?: unknown }).contentMode === true;

/** Why a run in Content mode may not call `name`, or null when it may (or the project is not in Content mode). */
export function contentModeToolRefusal(state: ProjectState, name: string): string | null {
  return contentModeOn(state) && CONTENT_MODE_WITHHELD.has(name)
    ? `${name} changes or runs the site’s design, structure or code, which the site’s owner has protected with Content mode: nothing was changed, and no request or scope can allow it. Tell the user the design is protected, offer a content-only alternative, and say that the site’s owner can unlock design editing in the editor.`
    : null;
}

/**
 * A run's tools in Content mode (#2407): none that changes the design, structure or code, and the operations narrowed
 * to content, offered to every run that changes pages (a small model's too, whose page tool is withheld). A question,
 * a post's run and a layout's are as they were: a question changes nothing, a post is content, and a layout is design.
 */
export function contentModeRun(run: RunTools, state: ProjectState): RunTools {
  if (!contentModeOn(state) || run.mode === 'ask') return run;
  const tools = run.tools.filter((t) => !CONTENT_MODE_WITHHELD.has(t.name));
  const edits = run.mode === 'selection' || run.mode === 'page' || run.mode === 'site' || run.mode === 'general';
  if (edits || tools.some((t) => t.name === 'apply_operations')) {
    const content = toolDefinitions({ codeEnabled: false, definitionOps: false, operations: CONTENT_OPERATIONS }).find(
      (t) => t.name === 'apply_operations'
    )!;
    const at = tools.findIndex((t) => t.name === 'apply_operations');
    if (at >= 0) tools[at] = content;
    else if (!tools.some((t) => t.name === 'set_selected_text')) tools.push(content);
  }
  return { ...run, tools, operationGroups: undefined };
}
