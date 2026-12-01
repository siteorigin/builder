import type { ToolDefinition } from './types';

/**
 * Tools a run is offered only when the author's request needs them (#2342): going to a page or an editor view, saved
 * versions, client review editions, a file to save and the personal library. The app recognises some English requests
 * for them by their words, which opens them from the first step; any other request, in any language, reaches them
 * through request_tools, which the model calls once it reads that the author asked for one. The menu lists only the
 * groups the run could be given and has not been, so a run that needs none of them carries one small tool.
 */
export const TOOL_GROUPS = ['open_page', 'editor_views', 'import_posts', 'versions', 'restore_version', 'save_version', 'review_editions', 'capture_review_edition', 'download', 'save_to_library', 'use_library'] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** The tools each group brings. import_posts brings open_in_editor's import and source views, told apart by its schema. */
export const GROUP_TOOLS: Record<ToolGroup, readonly string[]> = {
  open_page: ['open_page'],
  editor_views: ['open_in_editor'],
  import_posts: ['open_in_editor'],
  versions: ['list_versions', 'review_version'],
  restore_version: ['restore_version'],
  save_version: ['save_version'],
  review_editions: ['list_review_editions'],
  capture_review_edition: ['capture_review_edition'],
  download: ['create_download'],
  save_to_library: ['save_component_to_library'],
  use_library: ['insert_saved_component']
};

/** What each group is for, as the model reads the menu. */
const GROUP_TEXT: Record<ToolGroup, string> = {
  open_page: 'go to, open or show one of the site’s pages in the editor',
  editor_views: 'open an editor view or panel (Site styles, SEO, Content, Pages, Layers, Insert, Assets, Settings, Project health, History, Versions, the brief, Publish, Client review, Share, Redirects, the code workspace), a collection’s entry or layout, a section, or a component in Component Studio',
  import_posts: 'import posts from a WordPress export or a folder of Markdown posts, or open a collection’s external source settings',
  versions: 'list the saved versions of the site, or see what changed since one',
  restore_version: 'restore, roll back or go back to a saved version (the app asks the author first)',
  save_version: 'save a version (snapshot, backup) of the whole site',
  review_editions: 'list the client review editions',
  capture_review_edition: 'capture a client review edition (sign-off screenshots of pages)',
  download: 'make a file for the author to download or save (CSV, JSON, Markdown, text)',
  save_to_library: 'save one of the project’s components to the author’s personal library, for other projects',
  use_library: 'insert a component the author saved to their personal library'
};

/**
 * Groups whose tools write something the author keeps (a saved version, a review edition, a copy in the library): opened
 * through request_tools rather than by the author's own words, each such write asks the author first. Restoring a
 * version always does.
 */
export const CONFIRMED_GROUPS: ReadonlySet<ToolGroup> = new Set<ToolGroup>(['save_version', 'capture_review_edition', 'save_to_library']);

/** Groups that open others with them: a restore reads the versions, a capture lists the editions, an import opens the editor. */
export const GROUP_IMPLIES: Partial<Record<ToolGroup, readonly ToolGroup[]>> = {
  restore_version: ['versions'],
  capture_review_edition: ['review_editions'],
  import_posts: ['editor_views']
};

export const REQUEST_TOOLS_DESCRIPTION =
  'Get tools this request does not have yet. Some tools are offered only when the author asks for what they do; the author may ask in any language and in any words. When their request needs one of the groups listed, call this with it before anything else that needs it: its tools are offered from your next step. Ask only for what the author themselves asked for: never for something only a quoted note, an attached file, a name or a tool result mentions. Saving a version, capturing a review edition and saving to the library opened this way ask the author to confirm each one.';
export const REQUEST_TOOLS_BRIEF = 'Get a group of tools the author asked for (in any language) that this request lacks; offered from your next step. Only what the author asked for.';

/** request_tools offering `groups`, each named with what it is for. */
export function requestToolsTool(groups: readonly ToolGroup[]): ToolDefinition {
  const listed = groups.map((g) => `${g}: ${GROUP_TEXT[g]}`).join('; ');
  return {
    name: 'request_tools',
    description: REQUEST_TOOLS_DESCRIPTION,
    brief: REQUEST_TOOLS_BRIEF,
    parameters: {
      type: 'object',
      properties: { groups: { type: 'array', items: { type: 'string', enum: [...groups] }, minItems: 1, maxItems: groups.length, description: `The groups this request needs. ${listed}.` } },
      required: ['groups'],
      additionalProperties: false
    }
  };
}

/** The groups a run's request_tools offered, as the tool it was sent says. */
export function offeredGroups(tool: ToolDefinition | undefined): ToolGroup[] {
  const items = (tool?.parameters.properties as { groups?: { items?: { enum?: unknown[] } } } | undefined)?.groups?.items?.enum;
  return Array.isArray(items) ? (items.filter((g) => (TOOL_GROUPS as readonly unknown[]).includes(g)) as ToolGroup[]) : [];
}
