/**
 * Design variations (#5176): what a request working on a variation's draft may be about and may use, and what Try
 * variations says in the conversations it makes. The runs themselves are ordinary requests (orchestrator.ts), each in
 * a conversation of its own, working on a draft of that conversation's branch head (main/project/isolated-draft.ts).
 */
import type { ChatContext, DesignDirection } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { RunTools } from './tools';

/** How many variations Try variations makes at once: two, or three when asked for. */
export const VARIATION_COUNTS = [2, 3] as const;
export type VariationCount = (typeof VARIATION_COUNTS)[number];

/**
 * Whether an edit sent with `context` can be worked on in a draft: one of the page, an element of it or the whole site,
 * never a component's design, a post, a layout, Make it my own, a new component or a pasted one, each of which is about
 * something only the open site holds as the author sees it.
 */
export function draftable(context: ChatContext): boolean {
  return (
    context.mode !== 'ask' &&
    (context.scope === undefined || context.scope === 'page' || context.scope === 'selection' || context.scope === 'site') &&
    !context.component &&
    !context.post &&
    !context.template &&
    !context.task &&
    !context.rebuild &&
    context.copiedComponent === undefined
  );
}

/**
 * Tools a request on a draft is never given: each reaches past the draft's documents, to the open site (its History,
 * versions, preview and editor views), the project's own files and settings (code, sources, endpoints, the shop, the
 * project's brief, tasks and authors, comment notes, review editions and downloads), the component library or the
 * network's images, none of which a variation may change before it is chosen.
 */
const OFF_DRAFT = new Set<string>([
  'import_remote_image',
  'step_history',
  'save_version',
  'list_versions',
  'review_version',
  'restore_version',
  'list_review_editions',
  'capture_review_edition',
  'save_component_to_library',
  'insert_saved_component',
  'place_attached_component',
  'open_page',
  'open_in_editor',
  'set_preview',
  'apply_source_patch',
  'write_component_code',
  'update_theme_component',
  'update_theme_release',
  'inspect_component',
  'audit_performance',
  'describe_image',
  'create_download',
  'inspect_source_sample',
  'write_source_converter',
  'connect_external_source',
  'sync_external_source',
  'remove_external_source',
  'list_endpoints',
  'read_endpoint',
  'create_endpoint',
  'update_endpoint',
  'delete_endpoint',
  'declare_endpoint_variables',
  'test_endpoint',
  'connect_shopify_demo',
  'list_shopify_catalogue',
  'bind_shopify_product',
  'bind_shopify_collection',
  'inspect_unresolved_shopify_bindings',
  'install_shopify_endpoints',
  'update_project_brief',
  'update_project_tasks',
  'update_site_authors',
  'pin_note',
  'resolve_notes',
  // A variation tries one direction: it proposes none of its own (#5179).
  'propose_design_directions'
]);

/** Whether a request on a draft may be given tool `name`. */
export const draftTool = (name: string): boolean => !OFF_DRAFT.has(name);

/** A run's tools as a request on a draft has them: none that reach past the draft. */
export function draftTools(tools: RunTools): RunTools {
  return { ...tools, tools: tools.tools.filter((t) => draftTool(t.name)) };
}

/** How each variation is asked to differ from the others, in order: the first takes the request as it is. */
const TAKES = [
  'the most straightforward take on the request above, doing what it asks as directly as the site allows',
  'a bolder, more distinctive take on the request above, clearly different from the most straightforward one',
  'an unexpected take on the request above, different from both the straightforward and the bold ones'
];

/** What variation `k` (from 1) of `count` is asked, after the request they share. */
export function variationAsk(k: number, count: number): string {
  return `Variation ${k} of ${count}: ${TAKES[Math.min(k, TAKES.length) - 1]}. Change only this variation’s design; the others are tried in conversations of their own.`;
}

/** The reply the request Try variations was asked with gets, in the conversation it was asked in. */
export function variationsReply(count: number): string {
  return `Trying ${count} variations of this, each in a new conversation of its own. Open one to see it on the site, or compare them side by side in Design Variations.`;
}

/** The name variation `k` (from 1) is given: the request's own first words, after its number. */
export function variationTitle(k: number, request: string): string {
  const words = request.replace(/\s+/g, ' ').trim();
  const short = words.length > 48 ? `${words.slice(0, 47).trimEnd()}…` : words;
  return short ? `Variation ${k}: ${short}` : `Variation ${k}`;
}

/**
 * What a design direction's branch is asked (#5179): to give its design the direction its card proposed, every part of
 * it, as one variation among the reply's others.
 */
export function directionAsk(d: DesignDirection): string {
  const colors = d.palette.map((s) => (s.name ? `${s.name} (${s.color})` : s.color)).join(', ');
  return [
    `Design direction “${d.title}”: give this variation’s design this direction.`,
    d.rationale,
    `Colors: ${colors}.`,
    `Fonts: ${d.headingFont} for headings and ${d.bodyFont} for body text, or the closest the site can use.`,
    `Layout and sections: ${d.emphasis}`,
    'Change only this variation’s design; the other directions are tried in conversations of their own.'
  ].join('\n');
}

/**
 * The context a design direction's brief is sent with (#5179): an edit of the whole site, which a variation's draft can
 * take, about the page the request that asked for the directions was about (the home page when it was about none the
 * site still has), with nothing selected or attached: the reply's own request may have been a question.
 */
export function directionContext(asked: ChatContext | undefined, state: ProjectState): ChatContext {
  const pageId = typeof asked?.pageId === 'string' && Object.hasOwn(state.pages, asked.pageId) ? asked.pageId : state.site.homePageId;
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  return {
    pageId,
    pageTitle: page?.title ?? '',
    selection: null,
    selectionLabel: null,
    viewport: typeof asked?.viewport === 'number' && Number.isFinite(asked.viewport) && asked.viewport > 0 ? asked.viewport : 1280,
    mode: 'edit',
    scope: 'site'
  };
}

/** A reply whose design directions came with no words of their own (#5179): what it says above its cards. */
export const directionsIntro = (count: number): string =>
  `Here are ${count} design directions to choose from. Branch one to try it as a variation, or compare them all side by side.`;
