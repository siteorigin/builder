/**
 * The tools a run is offered (toolsForRun): chosen by what is selected or open, what the request asks for and what the
 * model can take.
 */
import type { FrontierLevel } from './frontier-consult';
import { z } from 'zod';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { OperationType } from '@shared/ops';
import { compactPageTool, FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import type { RebuildBrief } from './theme-rebuild';
import type { ModelCapabilities, ToolDefinition } from './types';
import { pageIdFor, hasMorePages, selectionAbridged } from './context';
import { upsertToolSchema } from './macros';
import { BRAND_FOCUSED_DESCRIPTION, brandToolSchema } from './brand';
import { archiveSeoToolSchema, pageSeoToolSchema, SITE_SEO_FOCUSED_DESCRIPTION, siteSeoToolSchema } from './seo-tools';
import { hasSources } from './source-tools';
import { collectionToolSchemas, UPSERT_PINNED_ENTRY_BRIEF, UPSERT_PINNED_ENTRY_DESCRIPTION } from './collection-tools';
import { runsOnNode } from '@shared/deploy-target';
import {
  partOperations,
  selectionHasList,
  selectionTakesBackground,
  selectionTools,
  selectionTakesScrollMotion,
  type SelectionTarget
} from './selection';
import { definitionAbridged, definitionTools, type DefinitionTarget } from './definition';
import type { ToolGroup } from './tool-groups';
import { READ_HELP, SEARCH_HELP } from './help-tools';
import { helpTools } from './tool-variants';
import { discloseTools } from './tool-disclosure';
import { VALIDATE_ARGS, VALIDATE_FOCUSED_BRIEF } from './validation';
import type { LayoutOwner } from '@shared/collection-grant';
import { wholeSelection, type UpdateReach } from './theme-update';
import type { ToolName } from './tool-args';
import { describeUpsert, describe } from './tool-descriptions';
import {
  COMPONENT_CHECK,
  DIRECTION_TOOLS,
  WEBSITE_TOOLS,
  VARIATION_TOOLS,
  DESCRIBE_TOOLS,
  CONSULT_TOOLS,
  ENDPOINT_TOOLS,
  ENDPOINT_READS,
  SHOPIFY_TOOLS,
  SHOPIFY_READS,
  SHOPIFY_PAGE_TOOLS,
  REBUILD_TOOLS,
  COMPONENT_BUILD_TOOLS,
  FOCUSED_GROUP_TOOLS,
  SOURCE_TOOLS
} from './tool-names';
import {
  COMPONENT_BUILD_OPERATIONS,
  FOCUSED_GROUP_OPERATIONS,
  FOCUSED_PAGE_OPERATIONS,
  LAYOUT_CONTROL_OPERATIONS,
  PAGE_OPERATIONS
} from './tool-operations';
import { plainTool, toolDefinitions } from './tool-definitions';
import {
  definitionInspection,
  codeWriterTool,
  managedComponentTool,
  askTools,
  layoutTools,
  sourceTools,
  contentTools,
  connectListTools,
  definitionRead,
  themeUpdateTools,
  usesAsset,
  siteLayoutTools,
  entryReads,
  defineCollectionTool,
  entryWrite,
  termTools,
  authorTools,
  sourceChangeTools,
  openInEditorTool,
  narrowQuestion
} from './tool-variants';

type ToolCapabilities = Pick<ModelCapabilities, 'toolCalling' | 'contextWindowTokens' | 'prompt' | 'toolSelection'>;

/** A long context does not give a small model the ability to choose between hundreds of operations. */
export function focusedTools(capabilities: ToolCapabilities): boolean {
  return (
    capabilities.toolSelection === 'compact' ||
    capabilities.toolCalling === 'constrained-json' ||
    capabilities.contextWindowTokens < FOCUSED_WINDOW_TOKENS
  );
}

/** A model that reads its instructions in brief and its tools on demand looks up how SiteOrigin Studio works rather than being told. */
const looksUp = (capabilities: ToolCapabilities) => !!capabilities.toolSelection && capabilities.toolSelection !== 'all';

export type ToolMode = 'selection' | 'page' | 'site' | 'definition' | 'source' | 'general' | 'ask' | 'entry' | 'layout';

export interface RunTools {
  tools: ToolDefinition[];
  /** The full editor in on-demand groups. Operations use the same tool name in several groups. */
  progressive?: boolean;
  /**
   * A question for a model that reads its tools on demand (compact or progressive tool selection): it is told in brief and
   * looks up how SiteOrigin Studio works (read_builder_help) rather than being told (orchestrator-prompts.ts).
   */
  lookup?: boolean;
  /** Whole-page reads include measured tags and the resolved title and description. */
  pageEvidence?: boolean;
  /** A whole-site request can address an existing link via an explicit header or footer read. */
  sharedLinks?: boolean;
  /** A local edit just made the same successful lookup twice without a change. */
  repeatedRead?: boolean;
  /** Only schema and component validation fit this request. Do not suggest a project audit. */
  documentValidationOnly?: boolean;
  operationGroups?: Readonly<Record<string, ToolGroup>>;
  /** selection: the selected element's tools. page: the page tool for one page. site: page and brand tools. definition: a component's own design, on a small model. source: a code component's own source, on any model. general: a selection they cannot cover, or a design on a larger model. ask: reading only. entry: one post, open in the Posts workspace. layout: one collection layout, open on the canvas. */
  mode: ToolMode;
  /** Only the small tool set is offered. */
  focused: boolean;
  /** The run builds a new component, asked for from the Create component dialog. */
  task?: 'component' | 'rebuild';
  /** The run may consult a frontier model (frontier-consult.ts), this much: its guidance says so. */
  consult?: FrontierLevel;
  adviceStep?: string;
  /** Make it my own (#3478): the theme component the run rebuilds, and the original as its instructions give it. */
  rebuild?: RebuildBrief;
  /** The request asks how to stop or recover (asksAboutStopping): a focused run is told only then. */
  stopAsked?: boolean;
  /** The request is about importing posts (asksAboutImportingPosts): the run is told what importing again does (#2796). */
  importAsked?: boolean;
  /** The request seems to mean a web page the author has not named yet (#3270): the run is told it can read one once they do. */
  webPageAsked?: boolean;
  /** A page run: Developer mode is on, so a new component it asks to widen for may be written in code. A source run:
   *  Developer mode is on, so the code component's source may change. */
  code?: boolean;
  /**
   * Whether the author's Developer mode is on, whatever the run's reach or Content mode leaves it (#3512): unset for a
   * collaborator's run, whose host's setting is not theirs to change.
   */
  developerMode?: boolean;
  /** Where describe_image sends a picture (#4267), when it is offered: the prompts name it. */
  describer?: string;
  /** The frontier model write_component_code hands code to (#4923), when it is offered: the prompts name it. */
  codeWriter?: string;
  /**
   * The tools the run has that a group request_tools offers would change, opened (#5497): their schema (the selection
   * style tool's every property) or one a tool it brings asks for. wireOrder sends them after the tools that stay as they are.
   */
  widenable?: string[];
}

/**
 * A focused edit keeps the two document checks. A read-only question with enough room may
 * also page through the site's launch checks. Phone measurements stay in inspect_layout.
 */
export function toolsForRun(
  opts: Parameters<typeof runTools>[0] & {
    editor?: EditorTools;
    pageRequest?: boolean;
    openRequest?: boolean;
    importRequest?: boolean;
    /** The project is open read-only (#2342): open_in_editor never opens the import of posts or a source's settings. */
    readOnly?: boolean;
    versionRequest?: boolean;
    versionReadRequest?: boolean;
    restoreRequest?: boolean;
    reviewRequest?: boolean;
    captureRequest?: boolean;
    attachedFiles?: boolean;
    /** The author has named a web page this run may read (#3270). */
    webPages?: boolean;
    downloadRequest?: boolean;
    /**
     * The author asks for distinct design directions to choose between (#5179): propose_design_directions is offered,
     * never to a guest, a dedicated task or a small model's focused set, whose window and schema it would cost.
     */
    directionsRequest?: boolean;
    /** The run has a host for the site's own API endpoints (#1974): Developer mode is on and it is the author's own. */
    endpoints?: boolean;
    /** The request asks about endpoints (see asksForEndpoint): only then are their tools offered, whatever the window. */
    endpointRequest?: boolean;
    /** The run has a host for the site's Shopify store (#3222): never a live-session guest's. */
    shopify?: boolean;
    /** The request asks about the shop (see asksForShopify): only then are the Shopify tools offered, whatever the window. */
    shopifyRequest?: boolean;
    /** The request asks about pinned notes (#2000): list, and resolve or pin when it asks to. */
    notesRequest?: { list: boolean; resolve: boolean; pin: boolean };
    /** The author has named a web page (as for webPages), and the run can open one in a window (#3273). */
    websiteRequest?: boolean;
    /**
     * The request, or a message sent into its run, names another conversation, a design branch, with @ (#5174):
     * inspect_variation reads its exact design (#5178). Absent, the tool and its schema are not sent at all.
     */
    variationRequest?: boolean;
    /**
     * Where the run's image describer sends a picture (#4267), when it has one: describe_image is offered wherever the
     * run can look up library pictures (search_assets), never to a collaborator, whose request would send the host's.
     */
    describer?: string;
    /**
     * The frontier model a hosted run may hand one component's code to (#4923), in words the prompts give the model:
     * write_component_code is offered beside the code tools the run has (withCodeWriter).
     */
    codeWriter?: string;
    /**
     * The run has frontier access (frontier-consult.ts): consult_frontier is offered to an Edit run, whatever its reach,
     * never to a question or a collaborator's run. Absent, the tool and its guidance are not sent at all.
     */
    consult?: FrontierLevel;
  }
): RunTools {
  const notes = opts.notesRequest;
  const base = runTools(opts);
  const part = opts.selectionPart ?? (!!opts.selection && !wholeSelection(opts.state, opts.selection));
  // Whether the run has Help or not (#5810): only how its model reads its tools decides how a question's are offered.
  const lookup = base.mode === 'ask' && opts.openGroup && looksUp(opts.capabilities);
  const compactPage = !!opts.openGroup && opts.capabilities.toolSelection === 'compact' && (base.mode === 'page' || base.mode === 'site');
  const compactComponent = base.task === 'component' && usesComponentMenu(opts);
  const initial =
    progressive(opts) ||
    lookup ||
    compactPage ||
    compactComponent ||
    (base.mode === 'definition' && opts.capabilities.toolSelection === 'compact' && opts.openGroup && !opts.definitionTarget?.part)
      ? discloseTools(base, {
          open: (group) =>
            !!opts.openGroup?.(group) ||
            (base.mode !== 'definition' && group === 'components' && !!(opts.svelteRequest || opts.componentRequest)),
          selected: part ? 'part' : opts.selection || opts.group || opts.definitionTarget?.nodeId ? 'selection' : null,
          part: opts.selection && part ? partOperations(opts.state, opts.selection) : undefined,
          definition: !!opts.definitionTarget,
          needsElement: !!opts.selection && selectionAbridged(opts.state, opts.selection),
          compactQuestion: opts.capabilities.toolSelection === 'compact' && base.mode === 'ask',
          compactPage,
          compactComponent,
          pageListComplete: !hasMorePages(opts.state),
          attachedImages: !!opts.attachedImages
        })
      : base;
  // Component Studio measures the design on screen. The general set already has an unpinned inspection,
  // while the focused tools gain a check only when requested.
  if (
    opts.definitionTarget &&
    !opts.ask &&
    !initial.task &&
    (initial.mode !== 'source' || initial.code) &&
    (opts.openGroup?.('checks') || initial.tools.some((t) => t.name === COMPONENT_CHECK))
  ) {
    initial.tools = [
      ...initial.tools.filter((tool) => tool.name !== COMPONENT_CHECK),
      definitionInspection(opts.definitionTarget.definitionId)
    ];
  }
  const chosen = withEditorTools(
    withEditorNav(initial, {
      page: !!opts.pageRequest,
      open: !!opts.openRequest,
      sourceViews: (!!opts.sourceRequest || !!opts.importRequest) && !opts.readOnly,
      version: !!opts.versionRequest && !opts.ask,
      versions: !!opts.versionReadRequest || (!!opts.restoreRequest && !opts.ask),
      restore: !!opts.restoreRequest && !opts.ask,
      review: !!opts.reviewRequest && !opts.ask,
      capture: !!opts.reviewRequest && !!opts.captureRequest && !opts.ask,
      notes: !!notes?.list,
      resolveNotes: !!notes?.list && !!notes.resolve && !opts.ask,
      pinNote: !!notes?.list && !!notes.pin && !opts.ask
    }),
    opts.editor,
    !!opts.ask,
    !!opts.definitionTarget
  );
  // Studio Help (#5810) beside an edit's tools when it asks how to do something: a question has it already (askTools).
  // Never a dedicated task's, whose request comes from its own dialog.
  const helped =
    opts.help && !chosen.task && !chosen.tools.some((t) => t.name === SEARCH_HELP)
      ? { ...chosen, tools: [...chosen.tools.filter((t) => t.name !== READ_HELP), ...helpTools(opts.state)] }
      : chosen;
  // Text files the user attached are read whatever the task, a question's and a small model's runs included (#1925).
  const files = opts.attachedFiles ? { ...helped, tools: [...helped.tools, plainTool('read_attached_file')] } : helped;
  // So is a web page the author named (#3270): reading one changes nothing. Never by a collaborator's run, whose words
  // would have the host's computer ask for it.
  // A site of theirs can be mapped then too (#3282), to plan a rebuild of several of its pages.
  const read =
    opts.webPages && !opts.delegated ? { ...files, tools: [...files.tools, plainTool('fetch_web_page'), plainTool('map_website')] } : files;
  // So is a file to save, when the request asks for one (#1926): a question's too, as it changes nothing on the site.
  // Never a collaborator's, whose turn has nowhere to offer it.
  const filed =
    opts.downloadRequest && !opts.delegated && !read.task ? { ...read, tools: [...read.tools, plainTool('create_download')] } : read;
  // So are design directions to choose between (#5179), as cards: a question's too, as they change nothing on the site.
  const saved =
    opts.directionsRequest && !opts.delegated && !filed.task && !filed.focused
      ? { ...filed, tools: [...filed.tools, ...DIRECTION_TOOLS.map(plainTool)] }
      : filed;
  // A website the author named (#3273), whatever the task, as fetch_web_page: it reads another site and changes nothing. Never a
  // collaborator's, whose request would open pages from the host's computer.
  const website = opts.websiteRequest && !opts.delegated ? { ...saved, tools: [...saved.tools, ...WEBSITE_TOOLS.map(plainTool)] } : saved;
  // A design branch the request names (#5178), whatever the task, a question's and a small model's included: reading it
  // changes nothing. Never a collaborator's, whose request names none.
  const inspected =
    opts.variationRequest && !opts.delegated ? { ...website, tools: [...website.tools, ...VARIATION_TOOLS.map(plainTool)] } : website;
  const all =
    opts.describer && !opts.delegated && inspected.tools.some((t) => t.name === 'search_assets')
      ? { ...inspected, tools: [...inspected.tools, ...DESCRIBE_TOOLS.map(plainTool)], describer: opts.describer }
      : inspected;
  // The export's measurements are the author's: never a collaborator's to read. A small window keeps its room for the
  // edit itself unless the request is about speed (as Project health's Improve with AI is).
  const dropped = opts.delegated || (all.focused && all.mode !== 'ask' && !opts.performanceRequest);
  const run = {
    ...withConsult(
      withCodeWriter(
        withShopifyTools(
          withEndpointTools(dropped ? { ...all, tools: all.tools.filter((t) => t.name !== 'audit_performance') } : all, opts),
          opts
        ),
        opts
      ),
      opts
    ),
    ...(opts.delegated ? {} : { developerMode: opts.codeEnabled !== false })
  };
  if (!run.focused || !run.tools.some((t) => t.name === 'validate_project')) return run;
  // A forced reduction after a context refusal cannot rely on the advertised window.
  const audit =
    run.mode === 'ask' &&
    !opts.focused &&
    !opts.delegated &&
    opts.capabilities.toolCalling === 'native' &&
    opts.capabilities.contextWindowTokens >= 20_480;
  const description = audit
    ? VALIDATE_FOCUSED_BRIEF +
      ' Use "project" for a launch review. Use warningCountsByCode for totals. For details follow nextOffset with list and offset.'
    : VALIDATE_FOCUSED_BRIEF;
  const schema = z.toJSONSchema(
    z.object(
      audit
        ? {
            profile: VALIDATE_ARGS.shape.profile.unwrap().extract(['schema', 'component', 'project']).optional(),
            list: VALIDATE_ARGS.shape.list.unwrap().exclude(['pages']).optional(),
            offset: VALIDATE_ARGS.shape.offset
          }
        : { profile: VALIDATE_ARGS.shape.profile.unwrap().extract(['schema', 'component']).optional() }
    ),
    {
      unrepresentable: 'any',
      io: 'input'
    }
  ) as Record<string, unknown>;
  delete schema.$schema;
  return {
    ...run,
    documentValidationOnly: !audit,
    tools: run.tools.map((t) => (t.name === 'validate_project' ? { ...t, description, brief: description, parameters: schema } : t))
  };
}

/**
 * write_component_code beside the code tools a run has (#4923), when it may hand code to the frontier model
 * (`opts.codeWriter`, the words that name it): writing a new component where apply_operations offers
 * component.createCode, and rewriting one where apply_source_patch is offered (pinned to the one component a source run
 * edits). Only for a run that may change the whole site, build a component or edit one code component's source: never a
 * question, a collaborator's run, or one limited to a page, a selection, a post or a layout.
 */
function withCodeWriter(run: RunTools, opts: { codeWriter?: string; delegated?: boolean; ask?: boolean }): RunTools {
  if (!opts.codeWriter || opts.delegated || opts.ask || run.mode === 'ask') return run;
  if (run.mode !== 'site' && run.mode !== 'source' && run.task !== 'component') return run;
  const patch = run.tools.find((t) => t.name === 'apply_source_patch');
  const create = run.tools.some((t) => t.name === 'apply_operations' && JSON.stringify(t.parameters).includes('"component.createCode"'));
  if (!patch && !create) return run;
  const pinned = (patch?.parameters as { properties?: { definitionId?: { enum?: unknown[] } } } | undefined)?.properties?.definitionId
    ?.enum?.[0];
  return {
    ...run,
    tools: [...run.tools, codeWriterTool(!!patch, create, typeof pinned === 'string' ? pinned : undefined)],
    codeWriter: opts.codeWriter
  };
}

/** consult_frontier beside an Edit run's tools, last, when the run has frontier access (frontier-consult.ts). */
function withConsult(run: RunTools, opts: { consult?: FrontierLevel; delegated?: boolean; ask?: boolean }): RunTools {
  if (!opts.consult || opts.delegated || opts.ask || run.mode === 'ask') return run;
  return { ...run, tools: [...run.tools, ...CONSULT_TOOLS.map(plainTool)], consult: opts.consult };
}

/**
 * The site's own API endpoints beside a run's tools (#1974): every tool to a whole-site run, the reads to a question,
 * nothing to a run limited to less (it asks to widen first). Only with Developer mode and a host for them, never for a
 * live-session guest, and only when the request asks about endpoints, as the source tools are, so every other request
 * keeps its window.
 */
function withEndpointTools(
  run: RunTools,
  opts: {
    endpoints?: boolean;
    endpointRequest?: boolean;
    codeEnabled: boolean;
    delegated?: boolean;
    selection?: unknown;
    entry?: unknown;
    layout?: unknown;
    definitionTarget?: unknown;
  }
): RunTools {
  if (!opts.endpoints || !opts.codeEnabled || opts.delegated || run.task || !opts.endpointRequest) return run;
  // A question about a selection, a component, a post or a layout reads that, never the site's server code.
  const scoped = !!(opts.selection || opts.entry || opts.layout || opts.definitionTarget);
  const names = run.mode === 'site' ? ENDPOINT_TOOLS : run.mode === 'ask' && !scoped ? ENDPOINT_READS : [];
  const extra = names.filter((n) => !run.tools.some((t) => t.name === n)).map(plainTool);
  return extra.length ? { ...run, tools: [...run.tools, ...extra] } : run;
}

/**
 * The site's Shopify store beside a run's tools (#3222): every tool to a whole-site run, the reads to a question, and to
 * a run limited to a page or a selection on one (#3604) the reads and the bind tools, since choosing a product or
 * collection for one of its own placements is a change of that size. Connecting a store and installing its endpoints
 * change the whole site, so they wait for a wider scope. A post's run reads the catalogue alone, and a collection layout
 * or a component's own design gets none: no bind tool names a placement in them. Only with a host for it, never for a live-session guest, and only when
 * the request asks about the shop, as the endpoint tools are. The endpoints' install only where endpoints are offered
 * (Developer mode) on a site with a server.
 */
function withShopifyTools(
  run: RunTools,
  opts: {
    state: ProjectState;
    shopify?: boolean;
    shopifyRequest?: boolean;
    endpoints?: boolean;
    codeEnabled: boolean;
    delegated?: boolean;
    selection?: { owner: OwnerRef } | null;
    group?: OwnerRef | null;
    page?: unknown;
    entry?: unknown;
    layout?: unknown;
    definition?: boolean;
    definitionTarget?: unknown;
  }
): RunTools {
  if (!opts.shopify || opts.delegated || run.task || !opts.shopifyRequest) return run;
  const scoped = !!(opts.selection || opts.group || opts.page || opts.entry || opts.layout || opts.definitionTarget);
  // Endpoints run only on a site with a server: a static site is never offered an install that can only be refused.
  const install = !!opts.endpoints && opts.codeEnabled && runsOnNode(opts.state.site);
  // A selection (or layers selected together) on a page or in the shared header and footer: what a bind tool names.
  const within = opts.selection?.owner ?? opts.group;
  const placed = !!within && (within.kind === 'page' || within.kind === 'shell') && !opts.definition && !opts.definitionTarget;
  const pageSized = run.mode === 'page' || ((run.mode === 'selection' || run.mode === 'general') && placed);
  // A post's run may name a product or link to one in its text: it reads the catalogue, and chooses for no placement.
  const names =
    run.mode === 'site'
      ? SHOPIFY_TOOLS.filter((n) => n !== 'install_shopify_endpoints' || install)
      : run.mode === 'ask'
        ? scoped
          ? []
          : SHOPIFY_READS
        : pageSized
          ? SHOPIFY_PAGE_TOOLS
          : run.mode === 'entry'
            ? (['list_shopify_catalogue'] as ToolName[])
            : [];
  const extra = names.filter((n) => !run.tools.some((t) => t.name === n)).map(plainTool);
  return extra.length ? { ...run, tools: [...run.tools, ...extra] } : run;
}

/** Which of the editor's own controls a run may use (#1405): the app must be able to run them, for the author's own request. */
export interface EditorTools {
  /** The preview controls: every request, a question too, since they change nothing on the site. */
  preview?: boolean;
  /** Undo and Redo: a request that may change the site, never a question. */
  history?: boolean;
  /** What the request typed into the chat asks for (asksForPreview, asksForHistory): a small model is offered only that, keeping its window for the rest. */
  asked?: { preview: boolean; history: boolean };
}

/** The run's tools with the editor's controls after them, whatever task chose the rest. */
function withEditorTools(run: RunTools, editor: EditorTools | undefined, ask: boolean, aboutDesign = false): RunTools {
  // A small model on a component's own design, a question about it included, keeps the preview: Component Studio's bar
  // shows it another way ("show the second tab", "the muted variant") in words no keyword list covers (#1980).
  const design = aboutDesign || run.mode === 'definition' || run.mode === 'source';
  const wanted = (k: 'preview' | 'history') =>
    !!editor?.[k] && ((!run.focused && !run.progressive) || !!editor.asked?.[k] || (k === 'preview' && design));
  const extra = [
    ...(wanted('preview') ? [plainTool('set_preview')] : []),
    ...(wanted('history') && !ask ? [plainTool('step_history')] : [])
  ];
  return extra.length ? { ...run, tools: [...run.tools, ...extra] } : run;
}

function progressive(opts: { capabilities: ToolCapabilities; focused?: boolean }): boolean {
  return opts.capabilities.toolSelection === 'progressive' && !opts.focused && !focusedTools(opts.capabilities);
}

function usesComponentMenu(opts: { capabilities: ToolCapabilities; openGroup?: (g: ToolGroup) => boolean }): boolean {
  return !!opts.openGroup && opts.capabilities.toolSelection === 'compact' && opts.capabilities.toolCalling === 'native';
}

/**
 * The tools for this step of a run, chosen by task. The small sets are the design target: every model gets
 * them. A cloud model with room to spare also keeps the general tools for anything they cannot express, and a
 * selection they cannot cover (a layout element, say) always uses the general tools. A component's own design gets
 * its definition tools on a small model, and the general tools on a larger one.
 */
function runTools(opts: {
  state: ProjectState;
  selection: SelectionTarget | null;
  capabilities: ToolCapabilities;
  openGroup?: (g: ToolGroup) => boolean;
  /** A grammar's first sections, chosen from the request and the page. */
  firstSections?: readonly string[];
  codeEnabled: boolean;
  definitionOps: boolean;
  /** The run is about a component's own design (edited everywhere): the general tools for a larger model, and for any
   *  model once the user lets it change more. */
  definition?: boolean;
  /** The design a run is still limited to (the component, or a node selected in it): a small model gets its definition
   *  tools instead of the general ones. Null once the user lets the run change more. */
  definitionTarget?: DefinitionTarget | null;
  attachedImages?: boolean;
  ask?: boolean;
  /**
   * The run has Studio Help (#5810, OrchestratorDeps.help) and is a question, or an edit that asks how to do something
   * (asksForInstructions): search_builder_help and read_builder_help are offered from its first step (helpTools),
   * beside its other tools, whatever its model.
   */
  help?: boolean;
  /** The small set whatever the window: the request would not fit beside the general tools. */
  focused?: boolean;
  /** The selection a run started from, once the user has let it change more. */
  widened?: SelectionTarget | null;
  /** Several layers selected together in this page's or design's tree (#2064), which the run is limited to: the
   *  operations address each by its ID, where the one-element tools would reach only the selection among them. */
  group?: OwnerRef | null;
  /** The selection is a part of a placement, as the run's authority reads it (see scope.ts authorityFor). Unset, it is
   *  worked out from the selection, which cannot tell a bound element inside a placement from the whole of it. */
  selectionPart?: boolean;
  /** The page a run is limited to: its page tool builds only that page, and nothing site-wide is offered. */
  page?: { route: string } | null;
  /** The request asks for a new component (the Create component dialog), or a theme's rebuilt as the author's own (Make it my own, #3478). */
  task?: 'component' | 'rebuild';
  /** The request typed into the chat asks for a component (see asksForComponent): a small site run is offered the tool
   *  that builds one whole, which it otherwise leaves out to keep its window for pages. */
  componentRequest?: boolean;
  /** The request names Svelte, so it asks for code even when it never says "component". */
  svelteRequest?: boolean;
  /** The post a run is limited to (sent from the Posts workspace): it reads and writes only that entry. */
  entry?: { collectionId: string; entryId: string } | null;
  /** The collection layout a run is limited to (sent while it was open on the canvas): it reads and writes only that layout. */
  layout?: { owner: LayoutOwner } | null;
  /** The run opened collection_entries (#5496): a small site run is offered the entry tools and the site's authors,
   *  which it otherwise leaves out to keep its window for pages. */
  collectionEntriesRequest?: boolean;
  /** The run opened collection_schema: a small run is offered define_collection, update_collection_term and
   *  connect_collection_list, and its entry and layout tools may name a collection it makes. */
  collectionSchemaRequest?: boolean;
  /** The run opened collection_layouts: a small site run is offered read_layout and edit_collection_layout. */
  collectionLayoutRequest?: boolean;
  /** The run opened brand (#5496): a small site run is offered update_site_brand. */
  brandRequest?: boolean;
  /** The run opened seo: a small site run is offered the site's, a page's and an archive's search settings, audit_seo
   *  and manage_redirects. */
  seoRequest?: boolean;
  /** The run opened page_manage: a small site run is offered manage_pages and delete_page. */
  pageManageRequest?: boolean;
  /** The request asks about an external source (see asksForSource): a small site run is offered the source tools, and
   *  every site run connect_external_source and, while the project has a source, sync_external_source (#1964). */
  sourceRequest?: boolean;
  /** The request asks to remove a source (see asksToRemoveSource): remove_external_source is offered too. */
  sourceRemoval?: boolean;
  /** The request asks about the website's speed (see asksForPerformance): a small run is offered audit_performance. */
  performanceRequest?: boolean;
  /** The run is a live-session collaborator's (#769): it reads nothing of the author's own exports. */
  delegated?: boolean;
  /** The request asks to find words or change them wherever they are (see asksToFindText): a run that may change the
   *  site is offered the site-wide search and replace, which it otherwise leaves out to keep its window. A question
   *  always has the search. */
  contentRequest?: boolean;
  /** The request calls for blocks in a section's slots (see asksForBlocks): the page tool then types the blocks each
   *  slot takes, which it otherwise leaves out to keep the window. */
  blockRequest?: boolean;
  /** The request asks about a shop. Its sections are also offered when the site already has a store. */
  shopRequest?: boolean;
  /**
   * The run opened advanced_styles (#5306): a small model's selection style tool takes every style property and value
   * shape, not the core ones alone.
   */
  advancedStyleRequest?: boolean;
  /** A compact selection has asked for the placement's other fields, variants, lists or tables. */
  selectionFields?: boolean;
}): RunTools {
  const { state, selection, capabilities, codeEnabled, definitionOps } = opts;
  const focused = !!opts.focused || focusedTools(capabilities);
  const defer = focused || progressive(opts);
  const compactSection = (scope: 'site' | 'page') =>
    progressive(opts)
      ? !opts.openGroup?.('section_details') && (!opts.blockRequest || capabilities.prompt === 'minimal')
      : compactPageTool(capabilities, scope);
  const offerShop = !defer || !!opts.shopRequest || !!state.site.shopify;
  const first =
    opts.blockRequest || opts.openGroup?.('section_details') || !opts.firstSections
      ? undefined
      : {
          ids: opts.firstSections,
          ...(capabilities.toolSelection === 'compact'
            ? {
                fields: {
                  // A small choice of short public routes keeps the grammar small even on a large site.
                  routes: state.site.pageOrder
                    .flatMap((id) => {
                      const page = state.pages[id];
                      return page && !page.draft && page.route.length <= 80 ? [page.route] : [];
                    })
                    .slice(0, 8),
                  omitImages: !opts.attachedImages
                }
              }
            : {})
        };
  // Small models tend to fill every optional field in a grammar, including unrequested translations and
  // made-up image IDs. Offer the page's content first and let the model request its settings separately.
  const pageBuilder = (route?: string): ToolDefinition => {
    const parameters = upsertToolSchema(
      state,
      route,
      focused,
      !!opts.blockRequest,
      offerShop,
      compactSection(route ? 'page' : 'site'),
      first
    );
    const name = 'upsert_page_with_sections';
    if (capabilities.toolSelection !== 'compact' || !opts.openGroup || opts.openGroup('page_options'))
      return { name, ...describeUpsert(!!opts.blockRequest), parameters };
    const { slug, title, sections } = parameters.properties as Record<string, unknown>;
    const description = route
      ? `Add sections only to the page at ${route}. Use its slug.`
      : 'Create or update one page. Use its path as slug. For menu links, request page_options first.';
    return {
      name,
      description,
      brief: description,
      parameters: {
        ...parameters,
        properties: { slug, title, sections }
      }
    };
  };
  // A small model's selection style tool keeps to the core properties until the run asks for the rest (#5306).
  const compactStyles = defer && !opts.advancedStyleRequest;
  const componentTool = () => managedComponentTool(focused, usesComponentMenu(opts) ? !!opts.openGroup?.('component_details') : undefined);
  // A small model's question reads a source only when it asks about one.
  if (opts.ask)
    return {
      tools: askTools(
        state,
        codeEnabled,
        opts.entry,
        opts.layout,
        !defer || !!opts.sourceRequest,
        focused,
        looksUp(capabilities),
        !!opts.help
      ),
      mode: 'ask',
      focused,
      ...(looksUp(capabilities) ? { lookup: true } : {})
    };
  // One collection layout, for every model: nothing else is in reach until the author lets the run change more.
  if (opts.layout) return { tools: layoutTools(state, opts.layout.owner, focused), mode: 'layout', focused };
  // One post, for every model: its text read a part at a time and written back, the library's images, and the author to
  // ask for more. Nothing names another entry, nor creates one.
  if (opts.entry) {
    const pinned = collectionToolSchemas(state, opts.entry);
    return {
      tools: [
        { name: 'read_collection_entry', ...describe('read_collection_entry'), parameters: pinned.read },
        {
          name: 'upsert_collection_entry',
          description: UPSERT_PINNED_ENTRY_DESCRIPTION,
          brief: UPSERT_PINNED_ENTRY_BRIEF,
          parameters: pinned.upsert
        },
        // The entry's pictures are library images, named by assetId (#1960).
        plainTool('search_assets'),
        // The site's authors its byline may credit, by authorId (#4332).
        plainTool('read_site_authors'),
        plainTool('request_clarification')
      ],
      mode: 'entry',
      focused
    };
  }
  // Make it my own (#3478), for every model: the original read (and Foundation's blocks found, for a table, map or embed
  // inside it), one design of the author's own built from it, the library's images and the author to ask. Nothing else
  // is in reach: the orchestrator keeps the run to these (REBUILD_TOOLS).
  if (opts.task === 'rebuild')
    return {
      tools: REBUILD_TOOLS.map((name) => (name === 'upsert_managed_component' ? managedComponentTool(focused) : plainTool(name))),
      mode: 'general',
      focused,
      task: 'rebuild'
    };
  // A new component is built with the general tools, which the page and selection tools cannot replace; a small model
  // gets only what building one takes, so the request still fits beside them.
  if (opts.task === 'component') {
    const tools = focused
      ? toolDefinitions({ codeEnabled, definitionOps, operations: COMPONENT_BUILD_OPERATIONS }).filter((t) =>
          COMPONENT_BUILD_TOOLS.has(t.name as ToolName)
        )
      : toolDefinitions({ codeEnabled, definitionOps });
    // The whole component in one call comes first: the operations stay for finer changes to what it built.
    return { tools: [componentTool(), ...tools], mode: 'general', focused, task: 'component' };
  }
  // A code component's design is its source (#1410): every model reads and patches that one component, and asks the
  // author before anything else. Without Developer mode its source cannot change, so the run only asks.
  const designed =
    opts.definitionTarget && !opts.definitionTarget.nodeId && Object.hasOwn(state.components, opts.definitionTarget.definitionId)
      ? state.components[opts.definitionTarget.definitionId]
      : undefined;
  if (designed?.kind === 'code')
    return {
      tools: codeEnabled
        ? [
            ...sourceTools(designed.id),
            ...toolDefinitions({ codeEnabled, definitionOps: true, operations: LAYOUT_CONTROL_OPERATIONS }).filter(
              (t) => t.name === 'apply_operations'
            ),
            plainTool('search_assets'),
            plainTool('request_clarification')
          ]
        : [plainTool('request_clarification')],
      mode: 'source',
      focused,
      code: codeEnabled
    };
  // A component's own design on a small model: tools built from that design as it is now, beside its contract and
  // design to read and the author to ask, so the general operations never crowd out the request (#360).
  // A design or selected node that is gone (removed by the run itself, say) keeps the small set's reads and question: the
  // run may change nothing more, and the general tools would only crowd out its answer.
  // Several layers selected together (#2064): no small tool set addresses more than one element, so every model gets
  // the operations, which name each layer by its ID, and connects a list in them to a collection with its own tool.
  // A small model gets the few operations that change what is in them, and what it reads them and asks with.
  // Words in them are found and replaced as in one selected layer's run, when the request asks (#1948).
  if (opts.group) {
    const found = opts.contentRequest && opts.group.kind !== 'component' ? contentTools() : [];
    return focused
      ? {
          tools: [
            ...toolDefinitions({ codeEnabled: false, definitionOps: false, operations: FOCUSED_GROUP_OPERATIONS }).filter((t) =>
              FOCUSED_GROUP_TOOLS.has(t.name as ToolName)
            ),
            ...found,
            ...connectListTools(state, opts.group)
          ],
          mode: 'general',
          focused
        }
      : {
          tools: [...toolDefinitions({ codeEnabled, definitionOps }), ...found, ...connectListTools(state, opts.group)],
          mode: 'general',
          focused: false
        };
  }
  if (focused && opts.definitionTarget) {
    const micro = definitionTools(state, opts.definitionTarget) ?? [];
    // Text too long to show whole can still be read whole, a part at a time, before it is rewritten. Images are always
    // looked up: any design can take an image property, whose default is an assetId.
    const reads = definitionAbridged(state, opts.definitionTarget) ? [plainTool('inspect_element')] : [];
    return {
      tools: [
        ...micro,
        definitionRead(opts.definitionTarget.definitionId),
        ...reads,
        plainTool('search_assets'),
        plainTool('request_clarification')
      ],
      mode: 'definition',
      focused
    };
  }
  // Scroll motion's operation is in the schema only while the selection is a container that can take it (#5055).
  const general = toolDefinitions({
    codeEnabled,
    definitionOps,
    scrollMotion: !!selection && selectionTakesScrollMotion(state, selection)
  });
  // Words found and replaced across the site: a run gets them only when the request asks, whatever its window.
  const content = opts.contentRequest ? contentTools() : [];
  // An installed theme component the run needs a newer version of is updated first: offered while there is one this run
  // may update and then change with the tools it has.
  const update = (reach: UpdateReach) => themeUpdateTools(state, reach);
  // Moving the site to a newer release of its theme restyles every page (#5353): a whole-site run of the host's own takes
  // it, never a live session collaborator's, whose batch the session refuses.
  const release = !opts.delegated;
  if (selection) {
    const micro = selectionTools(state, selection, {
      compact: compactStyles,
      simpleText: capabilities.toolSelection === 'compact',
      selectionFields: opts.selectionFields
    });
    // A part of a placement never changes its component; a small model's selection tools change the selected placement alone.
    const whole = opts.selectionPart === undefined ? wholeSelection(state, selection) : !opts.selectionPart;
    const mine = (ownOnly: boolean) =>
      whole ? update({ kind: 'selection', owner: selection.owner, nodeId: selection.nodeId, ownOnly }) : [];
    // A whole placement's list, or a loop in it, is connected to a collection with its own tool (the raw operations are never offered).
    const lists = whole ? connectListTools(state, selection.owner) : [];
    // A selection inside a component's design changes no site content Find reads.
    if (!micro)
      return {
        tools: [...mine(false), ...general, ...(selection.owner.kind === 'component' ? [] : content), ...lists],
        mode: 'general',
        focused: false
      };
    // An image can only be chosen by its asset ID, so a selection with one (a background image included), or a request that attached images, can
    // also look them up and ask the user to choose between them by sight.
    const assets =
      usesAsset(state, micro) || selectionTakesBackground(state, selection) || opts.attachedImages
        ? general.filter((t) => t.name === 'search_assets' || t.name === 'request_clarification')
        : [];
    // Content too long to show whole in the selection can still be read whole, a part at a time, before it is changed.
    const abridged = selectionAbridged(state, selection);
    const directory = hasMorePages(state) && opts.openGroup?.('checks');
    const reads = general.filter((t) => (t.name === 'inspect_element' && abridged) || (t.name === 'read_project' && directory));
    // Words in the selection are replaced with the rest of the site's matches left alone, which it may not change.
    return {
      tools: focused
        ? [...micro, ...mine(true), ...reads, ...assets, ...content]
        : [...micro, ...mine(false), ...general, ...content, ...lists],
      mode: 'selection',
      focused
    };
  }
  // A component's own design changes no placement; once the user lets the run change more, it may update one.
  // So is a collection loop in a component's design, or a list of a component placed in it.
  if (opts.definition) {
    const lists = connectListTools(
      state,
      opts.definitionTarget ? { kind: 'component', id: opts.definitionTarget.definitionId } : undefined
    );
    return {
      tools: opts.definitionTarget
        ? [...general, ...lists]
        : [...themeUpdateTools(state, { kind: 'site' }, release), ...general, ...lists, ...siteLayoutTools(state, false)],
      mode: 'general',
      focused: false
    };
  }
  if (opts.page) {
    // Operations only for the page's own sections and settings, and no code edits: a component's source shows on every
    // page. A small model gets the few that address one section by its ID, which the page tool cannot.
    const own = toolDefinitions({
      codeEnabled,
      definitionOps: false,
      operations: focused ? FOCUSED_PAGE_OPERATIONS : PAGE_OPERATIONS
    }).filter((t) => t.name !== 'apply_source_patch' && t.name !== COMPONENT_CHECK);
    // A fine-tuned native model, or a native call in a small window, gets the compact form, which leaves room for the
    // reply (#3862, #5494).
    const upsert = pageBuilder(opts.page.route);
    // Its own search settings, by its ID alone; the site's are the whole site's, so they wait for a wider scope.
    const pageId = pageIdFor(state, opts.page.route);
    const seo: ToolDefinition[] = pageId
      ? [{ name: 'update_page_seo', ...describe('update_page_seo'), parameters: pageSeoToolSchema(pageId) }]
      : [];
    // A feed of posts is placed with the page tool; the posts themselves can be read, and are changed once widened.
    const updates = pageId ? update({ kind: 'page', pageId, sectionsOnly: focused }) : [];
    // A list on the page shows a collection's entries through connect_collection_list, for this page's own sections.
    const lists = pageId && (!defer || opts.collectionSchemaRequest) ? connectListTools(state, { kind: 'page', id: pageId }) : [];
    return {
      tools: [upsert, ...seo, ...own, ...content, ...updates, ...lists, ...entryReads(state)],
      mode: 'page',
      focused,
      code: codeEnabled
    };
  }
  // A small model's collections come in three groups, each only once the run opens it (#5496): the entries and their
  // authors, the collection's shape with its terms and lists, and its layouts. Widened from a section that lists items
  // (#2536), the run may be asked to move them into a collection: a small one gets the tools that make, fill and show
  // one, and the collection's layouts only once it asks for them.
  const listed = selectionHasList(state, opts.widened);
  const defines = !defer || !!opts.collectionSchemaRequest || listed;
  const entries = !defer || !!opts.collectionEntriesRequest || listed;
  const layouts = !defer || !!opts.collectionLayoutRequest;
  // So are the site's brand, its search settings and the tools that delete, copy and arrange its pages (#5496), which
  // a larger model always has.
  const brand = !defer || !!opts.brandRequest;
  const seo = !defer || !!opts.seoRequest;
  const macros: ToolDefinition[] = [
    pageBuilder(),
    // A focused run's site tools also set the site settings a large model sends as operations (#1950).
    ...(brand
      ? [
          {
            name: 'update_site_brand',
            ...describe('update_site_brand'),
            ...(focused ? { description: BRAND_FOCUSED_DESCRIPTION } : {}),
            parameters: brandToolSchema(state, focused)
          }
        ]
      : []),
    ...(seo
      ? [
          { name: 'update_page_seo', ...describe('update_page_seo'), parameters: pageSeoToolSchema() },
          {
            name: 'update_site_seo',
            ...describe('update_site_seo'),
            ...(focused ? { description: SITE_SEO_FOCUSED_DESCRIPTION } : {}),
            parameters: siteSeoToolSchema(focused)
          },
          // A collection's index and its category and tag archives say what their collection and terms do (#1962).
          ...(Object.keys(state.collections ?? {}).length
            ? [{ name: 'update_archive_seo', ...describe('update_archive_seo'), parameters: archiveSeoToolSchema() }]
            : [])
        ]
      : []),
    // Deleting, copying and arranging pages and their old addresses: a large model sends page.remove, page.duplicate,
    // page.reorder, page.setHome and redirect.* as operations, which a small model is never offered (#1909, #1950).
    ...(focused && opts.pageManageRequest ? (['delete_page', 'manage_pages'] as const).map(plainTool) : []),
    ...(focused && opts.seoRequest ? [plainTool('manage_redirects')] : []),
    ...(!defer || opts.componentRequest ? [componentTool()] : []),
    // A new kind of content (a Team, Projects) is a collection, made and shown with these: a small model gets them when
    // the request asks for one or names one the project has, so its window stays for pages otherwise.
    // Offered define_collection, the run fills, shows and lays out what it makes with the rest from its first step,
    // naming any collection (#1952): tools first offered once one exists read to a model as tools it never has.
    ...(defines ? [defineCollectionTool(), ...connectListTools(state, undefined, true)] : []),
    // A collection's index and entry pages are its layouts', changed with their own tools (#1408): naming any collection
    // only beside define_collection, which may make it.
    ...(layouts ? siteLayoutTools(state, focused, defines) : []),
    ...(entries ? entryWrite(state, defines) : []),
    ...(defines ? termTools(state, true) : []),
    ...(entries ? entryReads(state, defines) : []),
    // The site's authors (#4332), whom posts credit: read beside the posts, and changed only by the host's own run.
    ...(entries ? authorTools(state, !!opts.delegated) : []),
    // How a connected source's records become entries: a small model gets these when the request asks about a source.
    ...(hasSources(state) && (!defer || opts.sourceRequest) ? SOURCE_TOOLS.map(plainTool) : []),
    // Connecting a collection to a source, syncing it and removing one (#1964): only when the author's own request asks
    // about a source (never what a record says), and never for a live-session collaborator, whose run reaches no source.
    ...(opts.sourceRequest && !opts.delegated ? sourceChangeTools(state, opts.sourceRemoval) : [])
  ];
  // A small model widened from a selection keeps its style tool for the selected element, which nothing else it has can
  // do (styling every card of a selected one, say).
  const kept =
    focused && opts.widened
      ? (selectionTools(state, opts.widened, { widened: true, compact: compactStyles }) ?? []).filter(
          (t) => t.name === 'style_selected_element'
        )
      : [];
  // A small model's page tool changes top-level sections alone: it may update only what it can then change.
  // A whole-site run asked for a component (its components group open) or for Svelte can also write it in code, in
  // Developer mode (#4920): that one operation, and the page tool places what it made. A page run reaches this only once
  // the author let it widen.
  const code =
    focused && codeEnabled && (opts.componentRequest || opts.svelteRequest)
      ? toolDefinitions({
          codeEnabled,
          definitionOps: false,
          operations: new Set<OperationType>(['component.createCode']),
          focused
        }).filter((t) => t.name === 'apply_operations')
      : [];
  return {
    tools: [
      ...macros,
      ...content,
      ...kept,
      ...code,
      ...themeUpdateTools(state, focused ? { kind: 'sections' } : { kind: 'site' }, release),
      ...(focused
        ? general.filter((t) => t.name !== 'apply_operations' && t.name !== COMPONENT_CHECK && (seo || t.name !== 'audit_seo'))
        : general)
    ],
    mode: 'site',
    focused
  };
}

/**
 * The editor's navigation beside a run's own tools, each only when the request asks for it, in every mode a request
 * can be typed in, as the editor's own controls can be clicked from any of them: open_page when it asks to go to a page
 * (asksToOpenPage, #1357), open_in_editor when it asks to open an entry, a section or a view (asksToOpenInEditor), and
 * save_version, from a request that may change the site, when it asks to save a version (asksToSaveVersion, #1406),
 * list_versions and review_version when it asks about saved versions (asksAboutVersions, #1947), restore_version, from a
 * request that may change the whole site, when it asks to restore one (asksToRestoreVersion), and
 * list_review_editions, from the author's own request that may change the site, when it asks about client review
 * editions (asksForReviewEdition, #1984), and capture_review_edition when it asks to capture one (asksToCaptureReviewEdition),
 * and list_notes when the author's own request asks about pinned notes (notesAsked, #2000), with resolve_notes and
 * pin_note when it asks to resolve or pin them.
 * None changes the site, so none widens a run; a request that never asks for them is never offered them, so no edit
 * moves the editor. Create component keeps its own set. Ambiguity is asked about in the same run, which a set without
 * the question tool could not do.
 */
function withEditorNav(
  run: RunTools,
  asked: {
    page: boolean;
    open: boolean;
    sourceViews: boolean;
    version: boolean;
    versions: boolean;
    restore: boolean;
    review: boolean;
    capture: boolean;
    notes: boolean;
    resolveNotes: boolean;
    pinNote: boolean;
  }
): RunTools {
  if (run.task) return run;
  const has = (name: ToolName) => run.tools.some((t) => t.name === name);
  const extra = (
    [
      ['open_page', asked.page],
      ['open_in_editor', asked.open],
      ['save_version', asked.version],
      ['list_versions', asked.versions],
      ['review_version', asked.versions],
      ['restore_version', asked.restore],
      ['list_review_editions', asked.review],
      ['capture_review_edition', asked.capture],
      ['list_notes', asked.notes],
      ['resolve_notes', asked.resolveNotes],
      ['pin_note', asked.pinNote]
    ] as const
  )
    .filter(([name, wanted]) => wanted && !has(name))
    .map(([name]) => (name === 'open_in_editor' ? openInEditorTool(asked.sourceViews) : plainTool(name)));
  if (!extra.length) return run;
  return { ...run, tools: [...run.tools, ...extra, ...(has('request_clarification') ? [] : [narrowQuestion()])] };
}

/** Whether the run's open_in_editor opens a collection's Connect external source and Import (openInEditorTool). */
export function opensSourceViews(run: RunTools): boolean {
  const view = (run.tools.find((t) => t.name === 'open_in_editor')?.parameters.properties as { view?: { enum?: unknown[] } } | undefined)
    ?.view;
  return !!view?.enum?.includes('import');
}
