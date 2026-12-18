/** The tools an attempt offers the model: which groups its request opens, and the tools those bring (#2342, #3863). */
import { CONTINUE } from '@shared/chat-route';
import { designStep } from './device-advice';
import { itemPositionHint } from './local-items';
import { quotedPassages } from './local-buttons';
import { projectReadWindow, repeatedProjectReads } from './read-guard';
import { latestSectionRead, sectionEditProperties, sharedPageHint } from './section-edit';
import { plainTool } from './tool-definitions';
import { SECTION_READ_HINT } from './device-prompt';
import { SHARED_LINK_EDIT } from './tool-descriptions';
import { updateBriefTool } from './brief-tools';
import { definitionTarget } from './definition';
import { recordedEditorContext } from './editor-message';
import { retrieveExamples } from './examples';
import { canEditContracts } from './scope';
import { updateTasksTool } from './task-tools';
import {
  COMPONENT_BUILD_GROUPS,
  CONFIRMED_GROUPS,
  DESIGN_TOOLS,
  DOMAIN_GROUPS,
  GROUP_IMPLIES,
  GROUP_TOOLS,
  SCHEMA_GROUPS,
  TOOL_GROUPS,
  type ToolGroup,
  addsTools,
  changesTools,
  groupTools,
  groupsForBranches,
  offeredGroups,
  requestToolsTool
} from './tool-groups';
import { TOOL_ROUTER_TIMEOUT_MS, type ToolRouterInput, askToolRouter } from './tool-router';
import {
  REBUILD_TOOLS,
  type RunTools,
  type ToolName,
  attachedComponentTool,
  contentModeRun,
  focusedTools,
  importImageTool,
  libraryTools,
  minimalTool,
  tasksReadTool,
  toolsForRun,
  wireOrder
} from './tools';
import type { ToolDefinition } from './types';
import { redirectsToPage } from '@shared/redirects';
import { draftTools } from './variations';
import type { RunAttempt } from './orchestrator-attempt';

/**
 * Tools offered only when the request needs them (#2342, tool-groups.ts): going to a page or an editor view (#1357,
 * #1406), saved versions (#1947), client review editions (#1984), a file to save (#1926) and the personal library
 * (#1970). A group is open from the first step when the app recognises the author's own words for it (`groupAsked`),
 * and from the step after the model asks for it with request_tools otherwise, whatever language the request is in.
 * Each is only ever offered where the run could be given it at all (`groupPossible`): never to a collaborator's
 * request, which never moves the host's editor; a question only reads, goes somewhere or makes a file; and a project
 * open read-only, whose conversations are never written, makes no file and imports nothing.
 */
export function groupPossible(attempt: RunAttempt, g: ToolGroup): boolean {
  const { run, runHost, session, ask, componentTask, gateText, howToAsked, library, imageLibrary, endpointHost, nativeMenu } = attempt;

  // A guest's request is offered only the domains it could be given (#3863): never the host's editor, files or library.
  if (run.delegation && !DOMAIN_GROUPS.has(g)) return false;
  // A new component from Create component has what building one takes, the same on every "continue" of it.
  if (componentTask && DOMAIN_GROUPS.has(g) && !(nativeMenu && COMPONENT_BUILD_GROUPS.has(g))) return false;
  switch (g) {
    case 'open_page':
    case 'editor_views':
      return !howToAsked;
    case 'import_posts':
      return !session.readOnly && !howToAsked;
    case 'versions':
      return !!session.versionsInfo && !!session.reviewVersion;
    case 'restore_version':
      return !ask && !!session.versionsInfo && !!session.reviewVersion && !!session.restoreVersionForRun;
    case 'save_version':
      return !ask && !!session.saveVersionForRun;
    case 'review_editions':
    case 'capture_review_edition':
      return !ask && !!runHost.reviewEditions && !!runHost.captureReviewEdition;
    case 'download':
      return !session.readOnly;
    case 'save_to_library':
    case 'use_library':
      return !ask && !!library;
    case 'import_images':
      return !ask && !session.readOnly && !!imageLibrary;
    // The domains a small model's set leaves out to keep its window, and endpoints and the shop for every model
    // (#3863): each only where the run could be given its tools. A guest's run reaches no source, endpoint, store,
    // preview, History or export measurement of the host's.
    case 'collection_entries':
    case 'seo':
    case 'checks':
      return true;
    case 'assets':
      return (
        ask || attempt.toolCaps.toolSelection === 'compact' || (attempt.toolCaps.toolSelection === 'progressive' && !smallRun(attempt))
      );
    case 'structure':
      return (
        !ask && (attempt.toolCaps.toolSelection === 'compact' || (attempt.toolCaps.toolSelection === 'progressive' && !smallRun(attempt)))
      );
    case 'site_settings':
      return !ask && attempt.toolCaps.toolSelection === 'progressive' && !smallRun(attempt);
    case 'section_details':
      return !ask && (shortCatalogue(attempt) || (attempt.toolCaps.toolSelection === 'progressive' && !smallRun(attempt)));
    case 'page_options':
      return !ask && attempt.toolCaps.toolSelection === 'compact';
    case 'component_details':
      return !ask && !run.delegation && nativeMenu;
    case 'ask_author':
      return ask && attempt.toolCaps.toolSelection === 'compact';
    case 'collection_schema':
    case 'collection_layouts':
    case 'brand':
    case 'page_manage':
    case 'section_blocks':
    case 'selection_fields':
    case 'advanced_styles':
      return !ask;
    // A guest never changes a component's design (checkEditBatch), so it is never offered the tool that makes one.
    case 'components':
      return !run.delegation || ask;
    case 'component_source':
      return (attempt.toolCaps.toolSelection === 'progressive' || attempt.toolCaps.toolSelection === 'compact') && (!run.delegation || ask);
    case 'find_replace':
    case 'shop':
      return true;
    case 'data_sources':
      return !run.delegation;
    case 'remove_source':
      return !ask && !run.delegation;
    case 'api_endpoints':
      return !!endpointHost;
    case 'preview':
      return !run.delegation && !!runHost.controlPreview && !howToAsked;
    case 'undo_redo':
      return !run.delegation && !ask && !!session.stepHistoryForRun && !CONTINUE.test(gateText);
    case 'performance':
      return !run.delegation;
  }
}

/**
 * A small model's run (#3863): it chooses its domains itself, through request_tools, so its first step's tools never
 * hang on the words a request happens to use, in English or any other language ("Watch our videos" asks for no
 * blocks). A larger model's run keeps the shortcut, as its tools for them cost its window little.
 */
export function smallRun(attempt: RunAttempt) {
  return attempt.onlyFocused || focusedTools(attempt.toolCaps);
}

function shortCatalogue(attempt: RunAttempt) {
  return (
    attempt.toolCaps.toolCalling === 'constrained-json' &&
    (attempt.toolCaps.toolSelection === 'compact' || attempt.toolCaps.toolSelection === 'progressive')
  );
}

function firstSections(attempt: RunAttempt) {
  const { userMsg, session, ask, componentTask, gateText } = attempt;

  if (
    !shortCatalogue(attempt) ||
    ask ||
    componentTask ||
    attempt.rebuild ||
    (attempt.authority.kind !== 'page' && attempt.authority.kind !== 'site')
  )
    return undefined;
  const state = session.state;
  const pageId = attempt.authority.kind === 'page' ? attempt.authority.pageId : (userMsg.context?.pageId ?? state.site.homePageId);
  const revision = session.revision;
  if (attempt.sectionSample?.revision === revision && attempt.sectionSample.pageId === pageId) return attempt.sectionSample.ids;
  const page = state.pages[pageId];
  const ids = [
    ...retrieveExamples(state, gateText, 4, true, !!state.site.shopify).map((ex) => ex.componentId),
    // Keep both the opening and closing section even when the page has many sections.
    ...(page?.rootIds.length
      ? [page.rootIds[0], page.rootIds.at(-1)!, ...page.rootIds.slice(1, -1)].flatMap((id) => {
          const n = page.nodes[id];
          if (n?.kind !== 'instance') return [];
          const def = state.components[n.definitionId];
          return [def?.owner === 'theme' && def.componentId ? def.componentId : n.definitionId];
        })
      : [])
  ];
  attempt.sectionSample = { revision, pageId, ids };
  return ids;
}

/**
 * Hosted teaching asks the student to choose its groups with request_tools (#4919, #5498). A local recording
 * must present the device's actual menu, including any groups already opened by the author's words.
 */
export function wordsOpen(attempt: RunAttempt, g: ToolGroup): boolean {
  const { teacher, groupAsked } = attempt;
  if (g === 'page_manage' && attempt.removalTarget) return true;

  return (
    teacher !== 'siteorigin' && groupAsked[g] && !(DOMAIN_GROUPS.has(g) && (smallRun(attempt) || attempt.toolCaps.prompt === 'minimal'))
  );
}

export function branchOpen(attempt: RunAttempt, g: ToolGroup): boolean {
  const { branchSources } = attempt;

  if (attempt.branchGroups.from !== branchSources.size)
    attempt.branchGroups = { from: branchSources.size, groups: new Set(groupsForBranches([...branchSources.values()].map((b) => b.diff))) };
  return attempt.branchGroups.groups.has(g);
}

/**
 * The group a whole-site request's editor view is directly about, open from its first step whatever its words
 * (#5496): the SEO view's search settings, the open post's entries and the open collection layout's layouts. Read
 * against the run's reach now, so a run the author lets reach the whole site part way through opens it then.
 */
export function viewOpen(attempt: RunAttempt, g: ToolGroup): boolean {
  const { userMsg, shownLayout } = attempt;

  if (attempt.authority.kind !== 'site') return false;
  switch (g) {
    case 'seo':
      return !!userMsg.context?.seo;
    case 'collection_entries':
      return !!userMsg.context?.post;
    case 'collection_layouts':
      return !!shownLayout;
    default:
      return false;
  }
}

export function groupOpen(attempt: RunAttempt, g: ToolGroup): boolean {
  const { requested, macros } = attempt;

  return (
    groupPossible(attempt, g) &&
    (wordsOpen(attempt, g) ||
      requested.has(g) ||
      branchOpen(attempt, g) ||
      viewOpen(attempt, g) ||
      // A rejected page returns repair instructions. Its next call must be able to name the failed sections.
      (g === 'page_options' && macros.drafts.size > 0))
  );
}

/** A write opened only by the model's reading of the request asks the author first, each time (CONFIRMED_GROUPS). */
export function confirmsWrite(attempt: RunAttempt, g: ToolGroup): boolean {
  const { groupAsked, requested } = attempt;

  return CONFIRMED_GROUPS.has(g) && requested.has(g) && !groupAsked[g];
}

/**
 * A run's tools as they go out (#2072): those that stay as they are first, for a provider's cache, a small model's
 * too (#5497), then those made from the project; from the second request on, those already sent where they were.
 */
export function wireTools(attempt: RunAttempt, run: RunTools): { tools: ToolDefinition[]; stableTools?: number } {
  const { requested, minimal } = attempt;

  if (attempt.answerOnly && attempt.items.at(-1) === attempt.answerOnly) return { tools: [] };
  const tools = minimal ? run.tools.map(minimalTool) : run.tools;
  return wireOrder(tools, attempt.sentOrder, [...requested], run.widenable);
}

/** The run's tools, with update_project_brief when the author's message asked to change the brief. A narrower scope
 *  keeps it: the brief and the to-do list are the author's private notes, so the tools' own grants pass a page's or a
 *  selection's scope check without widening it (#2272). */
export function withBriefTool(attempt: RunAttempt, t: RunTools): RunTools {
  const { briefAllowance, taskAllowance, tasksAsked } = attempt;

  if (t.mode === 'layout' || (!briefAllowance && !taskAllowance && !tasksAsked)) return t;
  const tools = [...t.tools, ...(briefAllowance && t.mode !== 'ask' ? [updateBriefTool(briefAllowance.actions)] : [])];
  // A read of the whole list for a set without read_project (a post's, a small model's selection), when the author's
  // request is about it, so a task the prompt does not list (a done one, or one past its first few) can be found.
  if ((taskAllowance || tasksAsked) && !tools.some((x) => x.name === 'read_project')) tools.push(tasksReadTool());
  // The to-do list's tool, with the actions the author asked for.
  if (taskAllowance && t.mode !== 'ask') tools.push(updateTasksTool(taskAllowance));
  return tools.length === t.tools.length ? t : { ...t, tools };
}

/**
 * The library's own tools (#1970), when the author's message is about it: saving a component to it, and inserting one
 * from it, which a run limited to less than the site asks to widen for. Never a question's, a guest's, or a run
 * limited to one post or layout.
 */
function withLibraryTools(attempt: RunAttempt, t: RunTools, open: (g: ToolGroup) => boolean): RunTools {
  const wanted = { save: open('save_to_library'), use: open('use_library') };
  // An image can be wanted in anything a request changes (#3272): a page, a post, a layout or a component.
  if (open('import_images') && t.mode !== 'ask') t = { ...t, tools: [...t.tools, importImageTool()] };
  // The copied component the author attached (#3476) is placed on a page by its own tool, in a run that may change a
  // page: never a question's, a post's, a layout's or a component design's.
  if (
    attempt.attachedCopy &&
    (t.mode === 'selection' || t.mode === 'page' || t.mode === 'site' || t.mode === 'general') &&
    (attempt.authority.kind === 'site' ||
      attempt.authority.kind === 'page' ||
      (attempt.authority.kind === 'selection' && attempt.authority.owner.kind === 'page'))
  )
    t = { ...t, tools: [...t.tools, attachedComponentTool()] };
  return (wanted.save || wanted.use) && t.mode !== 'ask' && t.mode !== 'layout' && t.mode !== 'entry'
    ? { ...t, tools: [...t.tools, ...libraryTools(wanted).filter((x) => !t.tools.some((y) => y.name === x.name))] }
    : t;
}

/** The run's tools with each tool group open as `open` says. */
function buildTools(attempt: RunAttempt, open: (g: ToolGroup) => boolean): RunTools {
  const {
    run,
    userMsg,
    session,
    ask,
    teacher,
    definitionRun,
    componentTask,
    svelteAsked,
    directionsAsked,
    groupAsked,
    notesWanted,
    delegation,
    codeEnabled,
    endpointHost,
    shopifyHost,
    describer,
    codeWriter,
    selected,
    editor,
    attachedFiles,
    branchSources,
    webPages,
    stopAsked,
    importAsked,
    webPageAsked,
    deps
  } = attempt;

  const available = (run.target === 'draft' ? draftTools : (t: RunTools) => t)(
    contentModeRun(
      withLibraryTools(
        attempt,
        withBriefTool(attempt, {
          ...(stopAsked ? { stopAsked } : {}),
          ...(webPageAsked ? { webPageAsked } : {}),
          ...(importAsked || (open('import_posts') && !groupAsked.import_posts) ? { importAsked: true } : {}),
          ...toolsForRun({
            // A small model is offered the preview and History controls only when the request asks for them (#3863).
            editor: delegation ? editor : { ...editor, asked: { preview: open('preview'), history: open('undo_redo') } },
            state: session.state,
            selection: attempt.authority.kind === 'selection' && !attempt.authority.others?.length ? selected : null,
            // Layers selected together are each named by their ID (#2064).
            group: attempt.authority.kind === 'selection' && attempt.authority.others?.length ? attempt.authority.owner : null,
            // A part of a placement (as the run's authority reads it) never changes its component's design.
            ...(attempt.authority.kind === 'selection' ? { selectionPart: !!attempt.authority.part } : {}),
            widened: attempt.authority.kind === 'site' ? selected : null,
            capabilities: attempt.toolCaps,
            openGroup: open,
            firstSections: firstSections(attempt),
            codeEnabled,
            // Contract edits are visual changes to managed components: offered whenever the run may change a component's
            // design (the whole site, a component edited everywhere, or a selection inside one), with or without
            // Developer mode.
            definitionOps: canEditContracts(attempt.authority),
            definition: definitionRun,
            // Until the user lets the run change more: a small model edits the design with its definition tools.
            definitionTarget: definitionTarget(attempt.authority),
            ...(componentTask ? { task: 'component' as const } : attempt.rebuild ? { task: 'rebuild' as const } : {}),
            // A small site run sent with a post or layout open, or a component's design, is about it, whatever its words (#1961).
            ...(open('components') || (attempt.authority.kind === 'site' && !!userMsg.context?.component)
              ? { componentRequest: true }
              : {}),
            ...(svelteAsked && teacher !== 'siteorigin' ? { svelteRequest: true } : {}),
            ...(open('collection_entries') ? { collectionEntriesRequest: true } : {}),
            ...(open('collection_schema') ? { collectionSchemaRequest: true } : {}),
            ...(open('collection_layouts') ? { collectionLayoutRequest: true } : {}),
            ...(open('brand') ? { brandRequest: true } : {}),
            ...(open('seo') ? { seoRequest: true } : {}),
            ...(open('page_manage') ? { pageManageRequest: true } : {}),
            ...(open('data_sources') ? { sourceRequest: true } : {}),
            ...(open('remove_source') ? { sourceRemoval: true } : {}),
            ...(open('performance') ? { performanceRequest: true } : {}),
            ...(open('find_replace') ? { contentRequest: true } : {}),
            ...(open('section_blocks') ? { blockRequest: true } : {}),
            ...(open('advanced_styles') ? { advancedStyleRequest: true } : {}),
            ...(open('selection_fields') ? { selectionFields: true } : {}),
            // Shop section schemas take room in a small model's request: it asks for them with the shop (#3863).
            ...(open('shop') ? { shopRequest: true } : {}),
            ...(endpointHost ? { endpoints: true } : {}),
            ...(open('api_endpoints') ? { endpointRequest: true } : {}),
            ...(shopifyHost ? { shopify: true } : {}),
            ...(open('shop') ? { shopifyRequest: true } : {}),
            ...(delegation ? { delegated: true } : {}),
            ...(open('open_page') ? { pageRequest: true } : {}),
            ...(open('editor_views') ? { openRequest: true } : {}),
            ...(open('import_posts') ? { importRequest: true } : {}),
            ...(session.readOnly ? { readOnly: true } : {}),
            ...(open('save_version') ? { versionRequest: true } : {}),
            ...(open('versions') ? { versionReadRequest: true } : {}),
            // Only while it may change the whole site.
            ...(open('restore_version') && attempt.authority.kind === 'site' ? { restoreRequest: true } : {}),
            ...(open('review_editions') ? { reviewRequest: true } : {}),
            ...(open('capture_review_edition') ? { captureRequest: true } : {}),
            ...(open('download') ? { downloadRequest: true } : {}),
            ...(directionsAsked && !smallRun(attempt) ? { directionsRequest: true } : {}),
            ...(webPages?.named() && deps.inspectWebsite ? { websiteRequest: true } : {}),
            // Another conversation the request or a message sent into the run names (#5178): its design can be read exactly.
            ...(branchSources.size && !delegation ? { variationRequest: true } : {}),
            ...(describer ? { describer } : {}),
            ...(codeWriter ? { codeWriter } : {}),
            ...(attempt.consult ? { consult: attempt.consult } : {}),
            ...(notesWanted?.list ? { notesRequest: notesWanted } : {}),
            attachedImages: !!userMsg.images?.length,
            attachedFiles: attachedFiles.size > 0,
            ...(webPages?.named() ? { webPages: true } : {}),
            // Studio Help (#5810) for every question, and beside an edit's tools for one that asks how to do something.
            ...(deps.help && (ask || attempt.helpAsked) ? { help: true } : {}),
            ask,
            focused: attempt.onlyFocused,
            page:
              attempt.authority.kind === 'page' && Object.hasOwn(session.state.pages, attempt.authority.pageId)
                ? { route: session.state.pages[attempt.authority.pageId].route }
                : null,
            entry:
              attempt.authority.kind === 'entry'
                ? { collectionId: attempt.authority.collectionId, entryId: attempt.authority.entryId }
                : null,
            layout: attempt.authority.kind === 'template' ? { owner: attempt.authority.owner } : null
          })
        }),
        open
      ),
      session.state
    )
  );
  // These actions come from read_page, not request_tools. Keep the hint
  // identical in the current menu and in each group probe so read_page stays
  // in the stable prefix when a group opens.
  if (
    sectionEditAuthority(attempt) &&
    attempt.toolCaps.sectionInserts &&
    (available.mode === 'site' || available.mode === 'page') &&
    available.tools.some((t) => t.name === 'upsert_page_with_sections')
  ) {
    available.tools = available.tools.map((tool) =>
      tool.name === 'read_page'
        ? {
            ...tool,
            description: tool.description + ' ' + SECTION_READ_HINT,
            brief: (tool.brief ?? tool.description) + ' ' + SECTION_READ_HINT
          }
        : tool
    );
  }
  const page = attempt.removalTarget && session.state.pages[attempt.removalTarget];
  if (!page || page.id === session.state.site.homePageId) return available;
  // Replacing Home with an empty page is a different operation from sending
  // visitors to Home. Show only the options for removing the named page.
  const tools = available.tools.map((tool) => {
    if (tool.name !== 'delete_page') return tool;
    const properties = { ...(tool.parameters.properties as Record<string, unknown>) };
    properties.pageId = { type: 'string', enum: [page.id, page.route] };
    delete properties.newHome;
    const legacy = redirectsToPage(session.state, page.id).length > 0;
    if (!legacy) delete properties.retireOldAddresses;
    const description =
      'Delete this page after confirmation. Set replacementPageId to the destination ID or route for links ("/" for Home). Set keepAddress true to redirect the deleted page’s address there.' +
      (legacy ? ' Existing redirects go there too unless retireOldAddresses is true.' : '');
    return { ...tool, description, brief: description, parameters: { ...tool.parameters, properties } };
  });
  return { ...available, tools };
}

/**
 * The groups this step could be given and has not been (#2342): those whose tools the run would have with every group
 * it may be given open, and does not have now, or has with other parameters (SCHEMA_GROUPS, #3863).
 */
function groupMenu(attempt: RunAttempt, actual: RunTools): { menu: ToolGroup[]; probe?: RunTools } {
  const closed = TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && !groupOpen(attempt, g));
  if (!closed.length) return { menu: [] };
  const probe = buildTools(attempt, (g) => groupPossible(attempt, g));
  const operationGroups = new Set(Object.values(actual.operationGroups ?? {}));
  // A group that changes a tool the run has (its schema, as the page tool's blocks or open_in_editor's import views)
  // is told by that tool's parameters, with that group alone opened: another group may change the same tool.
  const menu = closed.filter((g) => {
    // Several domains extend the same operation union. Compare membership, so a different group changing
    // apply_operations cannot make a group appear, and we never rebuild a full tool list per operation domain.
    if (operationGroups.has(g)) return true;
    if (g === 'structure') return addsTools(actual, probe, DESIGN_TOOLS.structure);
    if (g === 'site_settings') return false;
    // A compact selection gains image lookup with the fields that can take an image. Opening
    // assets alone cannot bring it, even though the all-groups probe includes search_assets.
    if (g === 'assets') return actual.progressive === true && addsTools(actual, probe, ['search_assets', 'describe_image']);
    if (g === 'components' && actual.progressive)
      return addsTools(
        actual,
        probe,
        GROUP_TOOLS.components.filter(
          (name) => name !== 'apply_operations' && (attempt.ask || !['read_component', 'search_components'].includes(name))
        )
      );
    if (!changesTools(actual, probe, GROUP_TOOLS[g])) return false;
    if (!SCHEMA_GROUPS.has(g)) return addsTools(actual, probe, GROUP_TOOLS[g]);
    const alone = new Set<ToolGroup>([g, ...(GROUP_IMPLIES[g] ?? [])]);
    return changesTools(
      actual,
      buildTools(attempt, (x) => groupOpen(attempt, x) || (alone.has(x) && groupPossible(attempt, x))),
      GROUP_TOOLS[g]
    );
  });
  return { menu, probe };
}

export function openedTools(before: RunTools, next: RunTools, groups: ToolGroup[]) {
  return [...new Set(groups.flatMap((g) => [g, ...(GROUP_IMPLIES[g] ?? [])]).flatMap((g) => groupTools(g, before.operationGroups)))].filter(
    (name) => changesTools(before, next, [name])
  );
}

/** For recording only, once per teacher run. Probe each choice independently before the project or scope changes.
 * E.g. advanced_styles can widen operations, expose a selection tool or expose a component tool, depending on the view. */
export function describeFirstMenu(attempt: RunAttempt, before: RunTools, initialMenu: ToolGroup[]) {
  const initialGroupTools: Record<string, string[]> = {};
  for (const group of initialMenu) {
    const asked = new Set<ToolGroup>([group, ...(GROUP_IMPLIES[group] ?? [])]);
    const next = buildTools(attempt, (g) => groupOpen(attempt, g) || (asked.has(g) && groupPossible(attempt, g)));
    initialGroupTools[group] = openedTools(before, next, [group]);
  }
  return { initialMenu, initialGroupTools };
}

function sectionEditAuthority(attempt: RunAttempt) {
  const { authority } = attempt;
  return attempt.toolCaps.sectionEdits &&
    !attempt.ask &&
    !attempt.delegation &&
    !attempt.rebuild &&
    attempt.run.target !== 'draft' &&
    (authority.kind === 'site' || authority.kind === 'page')
    ? authority
    : undefined;
}

/** A section is only addressable from the current request's most recent page read.
 * This runs before there is any history on the first turn, and again when the tool runs. */
export function sectionRead(attempt: RunAttempt) {
  const authority = sectionEditAuthority(attempt);
  if (!authority) return;
  const read = latestSectionRead(attempt.items ?? [], authority.kind === 'site' ? attempt.userMsg.text : undefined);
  if (!read || (authority.kind === 'page' && (read.shared || read.pageId !== authority.pageId))) return;
  if (read.wholePage && attempt.toolCaps.sectionInserts && quotedPassages(attempt.userMsg.text).some((text) => text.length >= 32))
    read.passage = true;
  return read;
}

/** An on-device editor can spend the whole context opening unrelated groups
 * while looking for a tool that does not exist. After three discovery-only
 * turns let it use what it has, ask for clarification or finish. A read or
 * edit makes any remaining groups available again. */
function discoveryOnly(attempt: RunAttempt) {
  if (!attempt.toolCaps.sectionEdits) return false;
  const items = attempt.items ?? [];
  let count = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'user') break;
    if (item.kind !== 'assistant') continue;
    if (!item.toolCalls.length || item.toolCalls.some((call) => call.name !== 'request_tools')) break;
    if (++count === 3) return true;
  }
  return false;
}

/** Re-chosen each turn, because the user can widen a selection run to the whole site part way through, and the model can ask for more. */
export function runTools(attempt: RunAttempt): RunTools {
  const { constrainedJson, minimal } = attempt;

  const actual = buildTools(attempt, (g) => groupOpen(attempt, g));
  // The guard keeps the original read receipts even when the prompt budget
  // has shortened one. Only the next local request needs this reminder.
  const last = attempt.items?.at(-1);
  if (
    attempt.toolCaps.sectionEdits &&
    !attempt.ask &&
    !attempt.delegation &&
    last?.kind === 'tool_result' &&
    !last.isError &&
    attempt.recentReadResults.size >= 2 &&
    repeatedProjectReads(projectReadWindow(attempt.items, new Map(attempt.recentReadResults))) >= 2
  )
    actual.repeatedRead = true;
  if (
    attempt.toolCaps.pageEvidence &&
    attempt.ask &&
    !attempt.delegation &&
    attempt.run.target !== 'draft' &&
    actual.tools.some((t) => t.name === 'read_page')
  )
    actual.pageEvidence = true;
  // Make it my own (#3478) keeps to its own tools, whatever the request's words or the run's reach would add.
  // Its prompt names no describer either: describe_image is not among them.
  if (attempt.rebuild) {
    const { describer: _describer, ...kept } = actual;
    return { ...kept, tools: actual.tools.filter((t) => REBUILD_TOOLS.includes(t.name as ToolName)), rebuild: attempt.rebuild };
  }
  if ((actual.mode === 'site' || actual.mode === 'page') && actual.tools.some((t) => t.name === 'upsert_page_with_sections')) {
    if (sectionEditAuthority(attempt)?.kind === 'site') actual.sharedLinks = true;
    const read = sectionRead(attempt);
    if (read && read.revision === attempt.session.revision) {
      if (read.props.size) {
        const tool = plainTool('edit_section');
        const properties = tool.parameters.properties as Record<string, unknown>;
        const parameters = {
          ...tool.parameters,
          properties: sectionEditProperties(read, properties, attempt.session.state),
          ...(read.shared ? { required: ['nodeId', 'action', 'field', 'text'] } : {})
        };
        const full = read.shared ? SHARED_LINK_EDIT : tool.description;
        const brief = read.shared ? SHARED_LINK_EDIT : tool.brief;
        const links = read.namedSections?.map((s) => s.route + '#' + s.nodeId);
        const sectionHint = links?.length
          ? ' For a link to the quoted section set text to ' + links.join(' or ') + '. Studio creates or reuses its public anchor.'
          : '';
        const names = read.shared ? sharedPageHint : itemPositionHint;
        const paragraph = read.passage ? ' Use add_section for a paragraph after a section. An insert here adds a list item.' : '';
        const hint = sectionHint + names(attempt.session.state, read, attempt.userMsg.text) + paragraph;
        actual.tools = [...actual.tools, { ...tool, description: full + hint, ...(brief ? { brief: brief + hint } : {}), parameters }];
      }
      if (attempt.toolCaps.sectionInserts && read.wholePage) {
        const insert = plainTool('add_section');
        if (read.passage) {
          const hint = ' For one paragraph, put the entire quote in body. Leave heading and eyebrow empty unless requested.';
          insert.description += hint;
          if (insert.brief) insert.brief += hint;
        }
        const fields = { ...(insert.parameters.properties as Record<string, unknown>) };
        const after = { type: 'string', enum: ['start', 'end', ...read.props.keys()] };
        // "start" and "end" alone cannot distinguish a reference from the destination.
        // Keep a single page as simple as before. A move already names a specific node.
        if (!read.confirmRoute) delete fields.route;
        const parameters: Record<string, unknown> = { ...insert.parameters, properties: { ...fields, after } };
        if (read.confirmRoute) {
          const hint = ' Confirm the destination with route. Read that whole page last.';
          insert.description += hint;
          if (insert.brief) insert.brief += hint;
          parameters.required = [...(insert.parameters.required as string[]), 'route'];
        }
        actual.tools = [...actual.tools, { ...insert, parameters }];
        if (read.props.size > 1) {
          const move = plainTool('move_section');
          const nodeId = { type: 'string', enum: [...read.props.keys()] };
          actual.tools.push({ ...move, parameters: { ...move.parameters, properties: { nodeId, after } } });
        }
      }
    }
  }
  const step = designStep(attempt, actual);
  if (step) return step;
  if (attempt.run?.deviceAdvice?.component && last?.kind === 'tool_result' && last.name === 'consult_frontier' && !last.isError)
    actual.adviceStep =
      'Use the reference for style only. Choose a section with the requested fields. Check all copy and prices against the saved page. Say which options are missing.';
  if (discoveryOnly(attempt)) return actual;
  const { menu, probe } = groupMenu(attempt, actual);
  if (!menu.length || !probe) return actual;
  // The tools the run has that a group on the menu would change, directly or through what it brings (#5497): they go
  // out after those that stay as they are, so opening it changes the request only from there.
  const opened = new Map(probe.tools.map((t) => [t.name, JSON.stringify(t)]));
  const widenable = actual.tools.filter((t) => opened.has(t.name) && opened.get(t.name) !== JSON.stringify(t)).map((t) => t.name);
  return {
    ...actual,
    tools: [...actual.tools, requestToolsTool(menu, minimal || !!actual.focused || constrainedJson)],
    ...(widenable.length ? { widenable } : {})
  };
}

/**
 * How many groups the model, and the branches the request's messages name (#5178), had opened when the request's
 * context was last written, and the step that first had them.
 */
export function openedGroups(attempt: RunAttempt) {
  const { requested, delegation, branchSources } = attempt;

  return (
    requested.size +
    TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && branchOpen(attempt, g) && !requested.has(g)).length +
    // And the editor view's own group (#5496), which a run widened to the whole site part way through opens then.
    TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && viewOpen(attempt, g) && !requested.has(g) && !branchOpen(attempt, g)).length +
    // inspect_variation, which a message sent into the run brings when it names the first branch.
    (branchSources.size && !delegation ? 1 : 0)
  );
}

/**
 * Ask the pre-turn tool router (#5501) which of the groups request_tools offers this request's first step should bring,
 * and open those with it. Only for a focused run on a native model, the author's own and not a teacher's (whose
 * recordings teach the choice through request_tools, #5498), and only on the request's first attempt: a handoff's
 * tier chooses its own. Whatever it answers outside the menu is ignored, and a router that fails or is slow leaves
 * the first step as it was; either way request_tools still offers every group left closed.
 */
export async function routeFirstStep(attempt: RunAttempt, base: RunTools, sent: readonly ToolDefinition[]): Promise<boolean> {
  const { run, userMsg, ctl, signal, teacher, limitMs, requested, routed, requestItem, deps } = attempt;

  const router = deps.routeToolGroups;
  if (!router || teacher || ctl.carried || attempt.toolCaps.toolCalling !== 'native' || !base.focused) return false;
  const menu = offeredGroups(base.tools.find((t) => t.name === 'request_tools'));
  if (!menu.length) return false;
  const { initialGroupTools } = describeFirstMenu(attempt, base, menu);
  const input: ToolRouterInput = {
    message: userMsg.text,
    editorContext: recordedEditorContext([requestItem], userMsg.text) ?? null,
    toolMode: base.mode,
    focused: true,
    // Sorted, as a router example records them (teacherNote).
    openGroups: TOOL_GROUPS.filter((g) => groupOpen(attempt, g)).sort(),
    tools: sent.map((t) => t.name),
    groups: menu.map((g) => ({ name: g, tools: initialGroupTools[g] ?? [] }))
  };
  const left = limitMs - (attempt.activeMs + Date.now() - attempt.lastResume);
  const decision = await askToolRouter(router, input, signal, Math.max(0, Math.min(TOOL_ROUTER_TIMEOUT_MS, left)));
  if (decision === 'cancelled') throw new Error('Canceled');
  // What it chose, with what each brings, that the run could be given and does not have open already.
  for (const g of decision.chosen.flatMap((c) => [c, ...(GROUP_IMPLIES[c] ?? [])]))
    if (groupPossible(attempt, g) && !groupOpen(attempt, g)) routed.add(g);
  for (const g of routed) requested.add(g);
  run.learn?.({
    type: 'tool_router',
    source: 'pre_turn_router',
    outcome: decision.outcome,
    eligible: menu,
    chosen: decision.chosen,
    opened: TOOL_GROUPS.filter((g) => routed.has(g)),
    ignored: decision.ignored,
    ms: decision.ms,
    ...(decision.error ? { error: decision.error } : {})
  });
  return true;
}

/**
 * The first request, with the groups the router opened, is more than the model's window holds: they close again and
 * the step goes as it would have without the router, request_tools offering them. False when it opened none.
 */
export function dropRouted(attempt: RunAttempt, why: string): boolean {
  const { run, requested, routed } = attempt;

  if (!routed.size) return false;
  const groups = TOOL_GROUPS.filter((g) => routed.has(g));
  for (const g of routed) requested.delete(g);
  routed.clear();
  // The request is written again, and its tools ordered afresh, whatever else opened meanwhile.
  attempt.contextGroups = -1;
  attempt.sentOrder = [];
  run.learn?.({ type: 'tool_router', source: 'pre_turn_router', discarded: why, groups });
  return true;
}
