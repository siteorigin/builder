/**
 * Tools offered in a shape of their own to some runs: a question's reads, a layout's, a collection's, a component's.
 */
import { z } from 'zod';
import type { OwnerRef, ProjectState } from '@shared/types';
import { LINK_HELP_MARK, VIDEO_HELP_MARK } from './propschema';
import type { ToolDefinition } from './types';
import { builderHelpTopics } from './builder-help';
import { helpToolDefinitions } from './help-tools';
import { connectListSchema } from './collection-lists';
import { hasSources } from './source-tools';
import { collectionCompanionSchemas, collectionToolSchemas, OPEN_COLLECTION_ID, defineCollectionSchema } from './collection-tools';
import { hasCollections } from '@shared/entry-feed';
import { MANAGED_COMPONENT_FOCUSED_DESCRIPTION, compactComponentSchema, managedComponentSchema } from './managed-component';
import { hasDetailPages } from '@shared/collections';
import type { LayoutOwner } from '@shared/collection-grant';
import { WRITE_COMPONENT_CODE_ARGS } from './code-writer';
import { updateThemeComponentTool, updateThemeReleaseTool, type UpdateReach } from './theme-update';
import {
  TOOL_ARGS,
  TASK_READ_LIMIT,
  type ToolName,
  LAYOUT_OWNER,
  MAX_BATCH_OPERATIONS,
  OPEN_SOURCE_VIEWS,
  openViewText,
  openCollectionText
} from './tool-args';
import { ASK_FOCUSED_INSPECT_BRIEF, describe, openDescription, openBrief, DESCRIPTIONS, BRIEFS } from './tool-descriptions';
import { CONTENT_TOOLS, ASK_TOOLS, SOURCE_CHANGE_TOOLS, LAYOUT_READS, COMPONENT_CHECK } from './tool-names';
import { FOCUSED_LAYOUT_OPERATIONS, LAYOUT_OPERATIONS, offeredOperations } from './tool-operations';
import { plainTool, toolDefinitions } from './tool-definitions';

export const contentTools = (): ToolDefinition[] => CONTENT_TOOLS.map(plainTool);

/**
 * Whether a selection's tool takes an asset: an image by its assetId, or, while the library holds a downloadable
 * document or a video, a link that can go to one (#1924) or a video field that can play one.
 */
export const usesAsset = (state: ProjectState, tools: ToolDefinition[]) =>
  tools.some(
    (t) => (t.name === 'update_selected_props' || t.name === 'edit_selected_list') && JSON.stringify(t.parameters).includes('"assetId"')
  ) ||
  // A video field in any of its tools (a list item's too), while there is a library video to play in it (#1899).
  (Object.values(state.assets.assets).some((a) => a?.kind === 'video') &&
    tools.some((t) => JSON.stringify(t.parameters).includes(VIDEO_HELP_MARK))) ||
  // Any of its content tools (a list item's link too), while there is a document to link to.
  (Object.values(state.assets.assets).some((a) => a?.kind === 'document') &&
    tools.some((t) => JSON.stringify(t.parameters).includes(LINK_HELP_MARK)));

/**
 * read_project as a run without it reads the to-do list (#1928): that section alone, a page at a time. Offered beside
 * update_project_tasks to a small tool set that has no read_project, so a task the prompt does not list can be found.
 */
export function tasksReadTool(): ToolDefinition {
  const args = z.object({
    sections: z
      .array(z.enum(['tasks']))
      .min(1)
      .max(1),
    offset: TOOL_ARGS.read_project.shape.offset,
    limit: TASK_READ_LIMIT.describe('At most this many, when long notes would not fit your window.')
  });
  const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
  delete schema.$schema;
  const text =
    'Read the author\'s private to-do list: every task with its ID, title, done state, note and link, in their order. sections is ["tasks"]; offset goes on from nextOffset.';
  return { name: 'read_project', description: text, brief: text, parameters: schema };
}

/** The tools of a read-only question: the same small set for every model, with or without a selection. A project with
 *  collections can also have its posts read. */
export function askTools(
  state: ProjectState,
  codeEnabled: boolean,
  _entry?: { collectionId: string; entryId: string } | null,
  layout?: { owner: LayoutOwner } | null,
  sources = true,
  focused = false,
  lookup = false,
  help = false
): ToolDefinition[] {
  const names: ToolName[] = [
    ...ASK_TOOLS,
    ...(codeEnabled ? (['read_source'] as const) : []),
    // With Help, the topics are read_builder_help's beside its sections (helpTools).
    ...(lookup && !help ? (['read_builder_help'] as const) : [])
  ];
  const tools = names.map((name): ToolDefinition => {
    // A question can never widen what may change: nothing may. A small model's question measures whole pages: the
    // elements a check narrows to are what an edit fixes.
    const args =
      name === 'request_clarification'
        ? TOOL_ARGS.request_clarification.omit({ widenScope: true })
        : name === 'inspect_layout' && focused
          ? TOOL_ARGS.inspect_layout.omit({ refs: true })
          : TOOL_ARGS[name];
    const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    // A question asks back only when it is ambiguous, which the question's own instructions say.
    const brief =
      name === 'request_clarification'
        ? 'Ask the author one short question and wait for the answer, with up to four short, concrete choices ({label, description} for a trade-off); to choose between images, pass assetIds: they see the pictures.'
        : name === 'inspect_layout' && focused
          ? ASK_FOCUSED_INSPECT_BRIEF
          : undefined;
    // A small native model reads the description rather than the brief: it says the same.
    return {
      name,
      ...describe(name),
      ...(brief ? { brief } : {}),
      ...(name === 'inspect_layout' && focused ? { description: ASK_FOCUSED_INSPECT_BRIEF } : {}),
      parameters: schema
    };
  });
  // A question may read how a design is built too (#3447): "how is the Features section made?" is a question.
  // A question changes nothing, so it may list and read every post, the open one included (#2789).
  const posts = entryReads(state);
  // A question asked with a collection's layout open reads that layout as it is. One about the site may read what an
  // external source the author connected has, and its authors (#4332), and change nothing.
  return [
    ...tools,
    ...posts,
    ...authorTools(state, true),
    ...(layout ? [pinnedReadLayout()] : []),
    ...(sources && hasSources(state) ? [plainTool('inspect_source_sample')] : []),
    ...(help ? helpTools(state) : [])
  ];
}

/**
 * Studio Help's two tools (#5810), as help-tools.ts defines them for every assistant, with the open project's topics:
 * search_builder_help finds sections of the installed manual, and read_builder_help reads one of them or one topic about
 * how this project is set up (builder-help.ts). They read and change nothing, and are answered by the run's lookup
 * (ToolHost.help).
 */
export function helpTools(state: ProjectState): ToolDefinition[] {
  return helpToolDefinitions(builderHelpTopics(() => state));
}

/**
 * The site's author directory (#4332): read_site_authors while the site has posts to credit or authors already, and
 * update_site_authors beside it for any run but a live session guest's, whose request never changes the directory. A
 * site with neither is offered neither until its first collection is made: they come with it at the run's next step
 * (LIVE_TOOLS), as the collection's index tool does.
 */
export function authorTools(state: ProjectState, delegated: boolean): ToolDefinition[] {
  if (!hasCollections(state) && !Object.keys(state.authors?.authors ?? {}).length) return [];
  return delegated ? [plainTool('read_site_authors')] : [plainTool('read_site_authors'), plainTool('update_site_authors')];
}

/** The reads of a collection's entries, while the project has a collection to read, or `open` (#1952): in a run offered
 *  define_collection, from its first step, naming any collection. */
export function entryReads(state: ProjectState, open = false): ToolDefinition[] {
  if (!open && !hasCollections(state)) return [];
  const schemas = collectionToolSchemas(state, undefined, open);
  return [
    { name: 'list_collection_entries', ...describe('list_collection_entries'), parameters: schemas.list },
    { name: 'read_collection_entry', ...describe('read_collection_entry'), parameters: schemas.read }
  ];
}

/** connect_external_source always; sync_external_source while the project has a source; remove_external_source when asked to remove one. */
export function sourceChangeTools(state: ProjectState, removal?: boolean): ToolDefinition[] {
  const has = hasSources(state);
  return SOURCE_CHANGE_TOOLS.filter((n) => n === 'connect_external_source' || (has && (n === 'sync_external_source' || !!removal))).map(
    plainTool
  );
}

/**
 * The collection's shape, and connecting lists to its entries (#679). `owner`: the one owner a run limited to a page or
 * a layout connects lists in. Connecting needs a collection to connect to, unless `open` (#1952): a run offered
 * define_collection connects lists to the one it makes, from its first step.
 */
export const defineCollectionTool = (): ToolDefinition => ({
  name: 'define_collection',
  ...describe('define_collection'),
  parameters: defineCollectionSchema()
});
export const connectListTools = (state: ProjectState, owner?: OwnerRef, open = false): ToolDefinition[] =>
  open || hasCollections(state)
    ? [{ name: 'connect_collection_list', ...describe('connect_collection_list'), parameters: connectListSchema(state, owner, open) }]
    : [];

/**
 * The tools of a run limited to one collection layout (#679): the layout read as it is now, its nodes one at a time,
 * operations on it alone (an element bound to the entry its page is for, on the entry layout), lists connected to
 * collections there, and the catalogue, images and the author to ask, who may let the run change more (#1961).
 */
export function layoutTools(state: ProjectState, owner: LayoutOwner, focused: boolean): ToolDefinition[] {
  const general = toolDefinitions({
    codeEnabled: false,
    definitionOps: false,
    operations: focused ? FOCUSED_LAYOUT_OPERATIONS : LAYOUT_OPERATIONS,
    layout: owner.kind === 'archive' ? 'row' : 'entry'
  }).filter((t) => LAYOUT_READS.has(t.name as ToolName) && (!focused || t.name !== 'validate_project'));
  return [pinnedReadLayout(), ...general, ...connectListTools(state, owner), plainTool('request_clarification')];
}

/** read_layout in a run limited to one layout: it reads that layout, which it never names. */
function pinnedReadLayout(): ToolDefinition {
  const schema = z.toJSONSchema(TOOL_ARGS.read_layout.omit({ owner: true }), { unrepresentable: 'any', io: 'input' }) as Record<
    string,
    unknown
  >;
  delete schema.$schema;
  return { name: 'read_layout', ...describe('read_layout'), parameters: schema };
}

/**
 * A whole-site run's tools for its collections' own layouts (#1408): each layout read as it is now, the index's own
 * layout started in place of the ready-made cards, and either changed with a layout run's operations. Offered while a
 * collection has pages of its own to lay out; a small model gets the few operations a layout run's small set has.
 * `open` (#1952): offered from a run's first step to name any collection, as one offered define_collection lays out
 * the one it makes.
 */
export function siteLayoutTools(state: ProjectState, focused: boolean, open = false): ToolDefinition[] {
  const ids = Object.keys(state.collections ?? {})
    .filter((id) => hasDetailPages(state.collections[id]?.settings))
    .sort();
  if (!open && !ids.length) return [];
  const owner = LAYOUT_OWNER.extend({
    id: open ? z.string().describe(OPEN_COLLECTION_ID) : z.enum(ids as [string, ...string[]]).describe("The collection's ID.")
  });
  const operations = z
    .array(offeredOperations(false, false, focused ? FOCUSED_LAYOUT_OPERATIONS : LAYOUT_OPERATIONS, 'entry', true))
    .min(1)
    .max(MAX_BATCH_OPERATIONS)
    .optional()
    .describe(TOOL_ARGS.edit_collection_layout.shape.operations.description ?? '');
  const json = (args: z.ZodType) => {
    const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    return schema;
  };
  return [
    {
      name: 'read_layout',
      description:
        "Read a collection's own layout as it is now, which every one of its pages shows: its entry pages' (owner kind \"template\") or its index's (\"archive\"), with its sections' props, styles, bindings and nested content, or one node's subtree. An index still showing the ready-made cards says so.",
      brief: "A collection's entry layout (template) or index layout (archive) as it is now, or one node of it.",
      parameters: json(TOOL_ARGS.read_layout.extend({ owner }))
    },
    {
      name: 'edit_collection_layout',
      ...describe('edit_collection_layout'),
      parameters: json(TOOL_ARGS.edit_collection_layout.extend({ owner, operations }))
    }
  ];
}

/** The tool that writes a post, while the project has a collection to write one in, or `open` (#1952): in a run offered
 *  define_collection, from its first step, naming any collection. Beside it, while the project has a collection whose
 *  entries and terms already exist, the tools that order its entries and rename or remove a term (#1953): a run that only
 *  makes a collection never needs them, and their schemas stay out of its window. */
export function entryWrite(state: ProjectState, open = false): ToolDefinition[] {
  if (!open && !hasCollections(state)) return [];
  const upsert: ToolDefinition = {
    name: 'upsert_collection_entry',
    ...describe('upsert_collection_entry'),
    parameters: collectionToolSchemas(state, undefined, open).upsert
  };
  if (!hasCollections(state)) return [upsert];
  const companions = collectionCompanionSchemas(state, open);
  return [upsert, { name: 'reorder_collection_entries', ...describe('reorder_collection_entries'), parameters: companions.reorder }];
}

/** The tool that renames or removes a collection's term (#1953), while the project has a collection whose terms already
 *  exist: in a small run, with the collection's shape (collection_schema, #5496) rather than its entries. */
export function termTools(state: ProjectState, open = false): ToolDefinition[] {
  if (!hasCollections(state)) return [];
  return [
    { name: 'update_collection_term', ...describe('update_collection_term'), parameters: collectionCompanionSchemas(state, open).term }
  ];
}

/** write_component_code as a run is offered it: a new component's name only where it may create one, a definitionId only where it may rewrite one. */
export function codeWriterTool(rewrite: boolean, create: boolean, pinned?: string): ToolDefinition {
  const base = WRITE_COMPONENT_CODE_ARGS;
  const args = !create
    ? base.omit({ name: true, description: true }).extend({ definitionId: z.string().describe('The project code component to rewrite.') })
    : !rewrite
      ? base.omit({ definitionId: true, renames: true }).extend({
          name: z.string().min(1).max(60).describe('The new component’s name.'),
          task: base.shape.task.describe('Describe the whole component, its appearance, behavior and editable properties.')
        })
      : base;
  const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as { properties: Record<string, unknown> } & Record<
    string,
    unknown
  >;
  delete schema.$schema;
  const parameters = pinned
    ? { ...schema, properties: { ...schema.properties, definitionId: { type: 'string', enum: [pinned] } } }
    : schema;
  const action = create ? 'write a new Svelte component' : 'rewrite an existing Svelte component';
  const guidance =
    create && rewrite
      ? describe('write_component_code')
      : {
          description: `Ask the frontier model to ${action} from task. Use only for complex code. The result is saved and checked.`,
          brief: `Ask the frontier model to ${action} from task. Complex code only.`
        };
  return { name: 'write_component_code', ...guidance, parameters };
}

/**
 * open_in_editor, with a collection's Connect external source and the import of posts only when the request asks about a
 * source or importing posts (#1964): any other request is offered it without them.
 */
export function openInEditorTool(sources: boolean): ToolDefinition {
  if (sources) return plainTool('open_in_editor');
  const args = TOOL_ARGS.open_in_editor;
  const lean = args.extend({
    view: z.enum(args.shape.view.options.filter((v) => !OPEN_SOURCE_VIEWS.has(v)) as [string, ...string[]]).describe(openViewText(false)),
    collection: args.shape.collection.describe(openCollectionText(false))
  });
  const schema = z.toJSONSchema(lean, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
  delete schema.$schema;
  return { name: 'open_in_editor', description: openDescription(false), brief: openBrief(false), parameters: schema };
}

/** request_clarification without widenScope: asking which page widens nothing. */
export function narrowQuestion(): ToolDefinition {
  const schema = z.toJSONSchema(TOOL_ARGS.request_clarification.omit({ widenScope: true }), {
    unrepresentable: 'any',
    io: 'input'
  }) as Record<string, unknown>;
  delete schema.$schema;
  return { name: 'request_clarification', ...describe('request_clarification'), parameters: schema };
}

/**
 * A whole managed component in one call (#359). It needs a run that may change the whole site (a rebuild moves every
 * placement), and no Developer mode: a managed design is not code.
 */
export function managedComponentTool(focused: boolean, details?: boolean): ToolDefinition {
  const name = 'upsert_managed_component';
  if (details === false) {
    const brief =
      'Create a component with flat nodes and one root. Give editable fields defaults and bind $prop or $item. Use layout (stack, row, grid), gap and marginBlockStart. Use repair only for a rejected component call. For rebuilds, slots, nested components, variants, interactions or layered styles request component_details.';
    return {
      name,
      brief,
      description:
        brief +
        ' Use children to name node IDs. Prefer theme tokens. Repeated children read list fields. For a repair, send only the corrected nodes or properties.',
      parameters: compactComponentSchema(false)
    };
  }
  return {
    name,
    ...describe(name),
    ...(focused ? { description: MANAGED_COMPONENT_FOCUSED_DESCRIPTION } : {}),
    ...(details
      ? {
          brief:
            'Create a component or rebuild one by definitionId. Use flat nodes with one root. Bind $prop and $item. For repair send only corrected properties and nodes.'
        }
      : {}),
    parameters: details ? compactComponentSchema(true) : managedComponentSchema(focused)
  };
}

/**
 * The theme update tool, while the project has an installed theme component this run can update; and for a whole-site
 * run (`release`), the one that moves the site onto a newer release of its theme, while one can be taken (#5353).
 */
export const themeUpdateTools = (state: ProjectState, reach: UpdateReach, release = false): ToolDefinition[] => {
  const t = updateThemeComponentTool(state, describe('update_theme_component'), reach);
  const r = release ? updateThemeReleaseTool(state, describe('update_theme_release')) : null;
  return [...(t ? [t] : []), ...(r ? [r] : [])];
};

/** The tool that places the copied component attached to a request (#3476), offered only to a request that has one. */
export const attachedComponentTool = (): ToolDefinition => plainTool('place_attached_component');

/** The personal library's tools (#1970), offered by the orchestrator as the author's message asks: saving to it, using it. */
export function libraryTools(wanted: { save: boolean; use: boolean }): ToolDefinition[] {
  return [...(wanted.save ? [plainTool('save_component_to_library')] : []), ...(wanted.use ? [plainTool('insert_saved_component')] : [])];
}

/** Importing an image from the web (#3272), offered by the orchestrator as the request asks. */
export const importImageTool = (): ToolDefinition => plainTool('import_remote_image');

export function definitionInspection(definitionId: string): ToolDefinition {
  const { offset, scheme } = plainTool(COMPONENT_CHECK).parameters.properties as Record<string, unknown>;
  return {
    name: COMPONENT_CHECK,
    description: 'Check this component at phone and desktop widths with different variants and content. Continue at offset=next.',
    brief: 'Check this component at phone and desktop widths. Continue at offset=next.',
    parameters: {
      type: 'object',
      properties: { definitionId: { type: 'string', enum: [definitionId] }, offset, scheme },
      required: ['definitionId'],
      additionalProperties: false
    }
  };
}

/** read_component for the one design a run edits, with its structure read a part at a time. */
export function definitionRead(definitionId: string): ToolDefinition {
  const schema = z.toJSONSchema(TOOL_ARGS.read_component.omit({ componentId: true, componentIds: true, packId: true }), {
    unrepresentable: 'any',
    io: 'input'
  }) as { properties: Record<string, unknown> };
  return {
    name: 'read_component',
    ...describe('read_component'),
    description: `${DESCRIPTIONS.read_component.replace(' componentIds: up to 8 contracts in one call.', '')}`,
    ...(BRIEFS.read_component !== undefined
      ? { brief: BRIEFS.read_component.replace(' componentIds: up to 8 contracts in one call.', '') }
      : {}),
    parameters: {
      type: 'object',
      properties: { ...schema.properties, definitionId: { type: 'string', enum: [definitionId] } },
      required: ['definitionId'],
      additionalProperties: false
    }
  };
}

/** read_source and apply_source_patch for the one code component a run edits: no other definition can be named, and a
 *  patch's scope is that component. */
export function sourceTools(definitionId: string): ToolDefinition[] {
  const scope = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['component'] },
      targetIds: { type: 'array', items: { type: 'string', enum: [definitionId] }, minItems: 1, maxItems: 1 }
    },
    required: ['kind', 'targetIds'],
    additionalProperties: false
  };
  return (['read_source', 'apply_source_patch'] as const).map((name) => {
    const t = plainTool(name);
    const schema = t.parameters as { properties: Record<string, unknown> };
    return {
      ...t,
      parameters: {
        ...schema,
        properties: {
          ...schema.properties,
          definitionId: { type: 'string', enum: [definitionId] },
          ...(name === 'apply_source_patch' ? { scope } : {})
        }
      }
    };
  });
}
