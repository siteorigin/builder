/**
 * The assistant's tools as a provider is sent them: name, description and JSON schema, and the order they go in.
 */
import { z } from 'zod';
import { fixedJsonSchema } from './schema-cache';
import { PROJECT_SECTIONS } from './budget';
import type { OperationType } from '@shared/ops';
import type { ToolDefinition } from './types';
import { withoutDescriptions } from './wire-schema';
import { GROUP_TOOLS, type ToolGroup } from './tool-groups';
import { TOOL_ARGS, type ToolName, MAX_BATCH_OPERATIONS } from './tool-args';
import { describe } from './tool-descriptions';
import { TASK_TOOLS, CODE_TOOLS } from './tool-names';
import { offeredOperations } from './tool-operations';

/** Each tool's arguments as JSON Schema, by tool (and apply_operations by what it offers): toolDefinitions. */
const schemaCache = new Map<string, Record<string, unknown>>();

// The other sections are long, paginated or have their own arguments. Offer exactly the combinations
// readProject accepts. Keep its specific recovery messages for calls that ignore the schema.
const together = ['tokens', 'catalogue', 'components'] as const satisfies readonly (typeof PROJECT_SECTIONS)[number][];
const alone = PROJECT_SECTIONS.filter((s) => !together.some((name) => name === s));
const projectRead = TOOL_ARGS.read_project.extend({
  sections: z.union([z.array(z.enum(together)), z.array(z.enum(alone)).length(1)]).optional()
});

/**
 * Tool definitions for one run. Without Developer mode, code tools and code operations are left out. Component
 * contract operations are offered when `definitionOps` says the run may change a component's design. `focused` gives
 * the operations as a focused run is offered them (offeredOperations).
 */
export function toolDefinitions(
  opts: {
    codeEnabled?: boolean;
    definitionOps?: boolean;
    operations?: ReadonlySet<OperationType>;
    layout?: 'entry' | 'row';
    focused?: boolean;
    /** The selection is a container that can rise with the scroll (selectionTakesScrollMotion): the operation is offered. */
    scrollMotion?: boolean;
  } = {}
): ToolDefinition[] {
  const codeEnabled = opts.codeEnabled ?? true;
  const definitionOps = opts.definitionOps ?? codeEnabled;
  return (Object.keys(TOOL_ARGS) as ToolName[])
    .filter((name) => !TASK_TOOLS.has(name) && (codeEnabled || !CODE_TOOLS.has(name)))
    .map((name) => {
      // Converting a schema is most of what building the tools costs, and every step of every run builds them: each
      // tool's arguments are fixed, apply_operations' by the operations offered, so each converts once.
      const key =
        name === 'apply_operations'
          ? JSON.stringify([
              codeEnabled,
              definitionOps,
              opts.operations && [...opts.operations].sort(),
              opts.layout,
              opts.focused,
              opts.scrollMotion
            ])
          : name;
      let schema = schemaCache.get(key);
      if (!schema) {
        const args =
          name === 'apply_operations'
            ? TOOL_ARGS.apply_operations.extend({
                operations: z
                  .array(
                    offeredOperations(codeEnabled, definitionOps, opts.operations, opts.layout, false, opts.focused, opts.scrollMotion)
                  )
                  .min(1)
                  .max(MAX_BATCH_OPERATIONS)
              })
            : name === 'read_project'
              ? projectRead
              : TOOL_ARGS[name];
        schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
        delete schema.$schema;
        schemaCache.set(key, schema);
      }
      return { name, ...describe(name), parameters: structuredClone(schema) };
    });
}

/**
 * Tools made from the project as it is now that a step of the run can change, add or take away (#2072): the page tool
 * types each component and collection the site has, the brand tool its fonts; a collection's index and terms tools
 * and the site's author tools (#4332) come with the first collection, the source tools with a source, and the theme update tool while an update applies.
 * fetch_web_page, map_website and inspect_website come with the first address the author names, which can be an answer
 * part way through (#3270, #3282, #3273).
 * Every other tool stays as it is for the whole run (a new scope aside): a whole-site run's collection tools take any
 * collection ID, and a run offered none of them cannot make a collection.
 */
const LIVE_TOOLS = new Set<string>([
  'request_tools',
  'fetch_web_page',
  'map_website',
  'inspect_website',
  'inspect_variation',
  'edit_section',
  'add_section',
  'move_section',
  'upsert_page_with_sections',
  'update_site_brand',
  'update_archive_seo',
  'reorder_collection_entries',
  'update_collection_term',
  'read_site_authors',
  'update_site_authors',
  'inspect_source_sample',
  'write_source_converter',
  'sync_external_source',
  'remove_external_source',
  'update_theme_component',
  'update_theme_release'
]);

/**
 * A tool as a model on the `minimal` prompt profile is sent it (#3862, #5499): its brief, when it has words, for its
 * description, and its parameters without their descriptions, which the model's fine-tuning taught it. A teacher
 * (#4919) is sent the same tool with its full parameters (teacherTools).
 */
export function minimalTool(t: ToolDefinition): ToolDefinition {
  return { ...t, description: t.brief || t.description, parameters: withoutDescriptions(t.parameters) };
}

/**
 * A run's tools in the order a provider is sent them, with how many lead them unchanged for the whole run (#2072): the
 * tools that stay as they are first, in their own order, then those made from the project now, or that a group
 * request_tools still offers would change (`widenable`, RunTools), in theirs. A provider caches the first ones apart (anthropic.ts), and reads them back when a new
 * component or font changes the rest.
 *
 * `previous` names the tools the run's last request went out with, in its order (#5497). Every model turn sends every
 * tool again, and a server reuses what it read last time only as far as the bytes stay the same, so those still offered
 * keep their places, a small model's too, and only what is new goes after them: first the tools of the groups the
 * model opened, in the order it opened them (`opened`), then any other, the stable ones before the live. request_tools
 * goes last, as its menu shrinks with each group opened.
 */
export function wireOrder(
  tools: ToolDefinition[],
  previous: readonly string[] = [],
  opened: readonly ToolGroup[] = [],
  widenable: readonly string[] = []
): { tools: ToolDefinition[]; stableTools: number } {
  const live = (t: ToolDefinition) => LIVE_TOOLS.has(t.name) || widenable.includes(t.name);
  const menu = tools.filter((t) => t.name === 'request_tools');
  const rest = tools.filter((t) => t.name !== 'request_tools');
  const byName = new Map(rest.map((t) => [t.name, t]));
  const kept = [...new Set(previous)].flatMap((name) => byName.get(name) ?? []);
  const sent = new Set(kept.map((t) => t.name));
  const groupRank = (t: ToolDefinition) => {
    const i = opened.findIndex((g) => GROUP_TOOLS[g].includes(t.name));
    return i < 0 ? opened.length : i;
  };
  const fresh = rest
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !sent.has(t.name))
    .sort((a, b) => groupRank(a.t) - groupRank(b.t) || Number(live(a.t)) - Number(live(b.t)) || a.i - b.i)
    .map(({ t }) => t);
  const ordered = [...kept, ...fresh, ...menu];
  const stableTools = ordered.findIndex(live);
  return { tools: ordered, stableTools: stableTools < 0 ? ordered.length : stableTools };
}

/** A tool as its arguments describe it, for a small set that offers it unchanged. */
export function plainTool(name: ToolName): ToolDefinition {
  return { name, ...describe(name), parameters: fixedJsonSchema(TOOL_ARGS[name], { unrepresentable: 'any', io: 'input' }) };
}
