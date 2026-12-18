/** An attempt's setup, once it is open: what the request asks for, the hosts its tools reach, and its first message. */
import { contentModeOn } from '@pipeline/content-mode';
import { type ChatMessage, turnSteers } from '@shared/api';
import { storedGeneratedFiles } from '@shared/chat-downloads';
import { maskCode, maskMentions, mentionSpans } from '@shared/chat-mentions';
import { CONTINUE } from '@shared/chat-route';
import type { LayoutOwner } from '@shared/collection-grant';
import { healthRulesOf } from '@shared/health-rules';
import { withoutNoteFeedback } from '@shared/live/notes';
import { canCarryOn, turnState } from '@shared/turns';
import { attachedFileChars, attachedFileMap, messageTextFiles } from './attached-files';
import { briefWriteIntent } from './brief-tools';
import { codeWriterName } from './code-writer';
import { rememberPage } from './completeness';
import { diagnosticRank, diagnosticsChars, pageGlance, pageGlanceChars } from './context';
import { conversationMentions } from './conversation-digest';
import { definitionTarget } from './definition';
import { offerDeviceAdvice } from './device-advice';
import { asksForDirections } from './directions';
import { asksForDownload } from './downloads';
import {
  addressesIn,
  asksAboutImportingPosts,
  asksAboutVersions,
  asksForReviewEdition,
  asksHowTo,
  asksToCaptureReviewEdition,
  asksToImportImages,
  asksToImportPosts,
  asksToOpenInEditor,
  asksToRestoreVersion,
  asksToSaveToLibrary,
  asksToSaveVersion,
  asksToUseLibrary,
  asksForInstructions
} from './editor-nav';
import { notesAsked } from './note-tools';
import { PreviewCheck } from './preview-check';
import { layoutLabel } from './scope';
import { messagePins, messageScreenshots, screenshotImages } from './screenshots';
import { selectionTarget } from './selection';
import { asksAboutTasks, taskWriteIntent } from './task-tools';
import {
  asksAboutStopping,
  asksForBlocks,
  asksForCollection,
  asksForComponent,
  asksForEndpoint,
  asksForHistory,
  asksForPerformance,
  asksForPreview,
  asksForSeo,
  asksForShopify,
  asksForSource,
  asksToFindText,
  asksToManagePages,
  asksToOpenPage,
  asksToRemoveSource,
  asksToShowPage
} from './tools';
import { namedPageRemoval } from './tool-requests';
import { untilStopped } from './validation';
import { asksAboutLivePage, newWebRoom } from './web-page-tool';
import type { RunAttempt } from './orchestrator-attempt';
import {
  blueprintsNow,
  examplesNow,
  historyItems,
  nameSteer,
  readBranches,
  requestMessage,
  selectionNow,
  seoPosts,
  steerBranches,
  steerItem
} from './orchestrator-context';
import { openedGroups, runTools } from './orchestrator-groups';
import { toolHost } from './orchestrator-host';
import { adCaps, countBaseline, readState } from './orchestrator-project';
import { typedAnswer } from './orchestrator-shared';

/** What the request asks for, read once: which tools its words bring, and what its author allowed. */
function readRequest(attempt: RunAttempt) {
  const { run, userMsg, earlier, request, requestTask, runHost, session, ask } = attempt;

  attempt.partTexts = attempt.authority.kind === 'selection' ? attempt.authority.part?.texts : undefined;
  attempt.startedSite = attempt.authority.kind === 'site';
  attempt.shownLayout =
    attempt.authority.kind === 'template'
      ? { owner: attempt.authority.owner, label: attempt.authority.label }
      : userMsg.context?.template && !userMsg.context.post && !userMsg.context.component
        ? (() => {
            const owner: LayoutOwner = {
              kind: userMsg.context.template.archive ? 'archive' : 'template',
              id: userMsg.context.template.collectionId
            };
            return { owner, label: layoutLabel(session.state, owner) };
          })()
        : null;
  attempt.definitionRun =
    attempt.authority.kind === 'component' || (attempt.authority.kind === 'selection' && attempt.authority.owner.kind === 'component');
  attempt.componentTask =
    !ask &&
    attempt.authority.kind === 'site' &&
    (userMsg.context?.task === 'component' || (CONTINUE.test(userMsg.text) && requestTask === 'component'));
  attempt.gateText = withoutNoteFeedback(maskCode(userMsg.text));
  attempt.requestGate = request ? withoutNoteFeedback(maskCode(request)) : request;
  attempt.howToAsked =
    asksHowTo(attempt.gateText) || (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksHowTo(attempt.requestGate));
  attempt.helpAsked =
    !ask &&
    !!attempt.deps.help &&
    (asksForInstructions(attempt.gateText) ||
      (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForInstructions(attempt.requestGate)));
  /** A request typed into the chat that asks for a component (or a "continue" of one): a small site run is given the tool that builds one whole. */
  const componentAsked =
    !ask &&
    (asksForComponent(attempt.gateText) ||
      (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForComponent(attempt.requestGate)));
  attempt.svelteAsked = /\bsvelte\b/i.test(attempt.gateText);
  // So does a request for a collection: a small site run is then offered the tools that make and show one.
  const collectionAsked =
    !ask &&
    (asksForCollection(attempt.gateText, session.state) ||
      (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForCollection(attempt.requestGate, session.state)));
  const sourceAsked =
    asksForSource(attempt.gateText, session.state) ||
    (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForSource(attempt.requestGate, session.state));
  const performanceAsked =
    asksForPerformance(attempt.gateText) ||
    (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForPerformance(attempt.requestGate));
  /** The author asks to find words, or change them wherever they are (#1948): only then is a run that may change the site offered the site-wide search and replace. */
  const contentAsked =
    asksToFindText(attempt.gateText) || (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksToFindText(attempt.requestGate));
  /** The author asks for blocks in a section's slots (#2033): only then does the page tool type the blocks each slot takes. */
  const blockAsked =
    asksForBlocks(attempt.gateText, session.state) ||
    (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForBlocks(attempt.requestGate, session.state));
  /** A request about the site's own API endpoints (#1974): only then is a run offered their tools. */
  const endpointAsked =
    asksForEndpoint(attempt.gateText) || (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForEndpoint(attempt.requestGate));
  /** A request about the site's shop (#3222): only then is a run offered the Shopify tools. */
  const shopifyAsked =
    asksForShopify(attempt.gateText, session.state) ||
    (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForShopify(attempt.requestGate, session.state));
  attempt.briefAllowance = !ask && !run.delegation ? briefWriteIntent(maskMentions(attempt.gateText), session.state) : null;
  attempt.taskAllowance = !ask && !run.delegation ? taskWriteIntent(maskMentions(attempt.gateText)) : null;
  attempt.tasksAsked = !run.delegation && asksAboutTasks(maskMentions(attempt.gateText));
  attempt.masked = maskMentions(attempt.gateText);
  attempt.directionsAsked =
    !run.delegation &&
    run.target !== 'draft' &&
    !contentModeOn(session.state) &&
    // Cards it could never branch (asked beside another conversation's request, with no design of its own) are not offered.
    session.directionsReady?.(run.conversationId) !== false &&
    asksForDirections(attempt.masked);
  /** The author's words for the library asked for in a "continue" too: the request it carries on is theirs. */
  const libraryAsked = (asks: (text: string) => boolean) =>
    asks(attempt.masked) || (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asks(maskMentions(attempt.requestGate)));
  attempt.authorTexts = [userMsg, ...earlier]
    .filter((m) => m?.role === 'user' && typeof m.text === 'string')
    .map((m) => withoutNoteFeedback(maskCode(m.text)));
  attempt.groupAsked = {
    open_page: asksToOpenPage(attempt.gateText, session.state),
    editor_views: asksToOpenInEditor(attempt.gateText, session.state),
    import_posts: asksToOpenInEditor(attempt.gateText, session.state) && asksToImportPosts(attempt.gateText),
    versions: asksAboutVersions(attempt.masked),
    // Restoring one names it: a version of the site, or one of the project's saved versions by name.
    restore_version:
      asksAboutVersions(attempt.masked) &&
      asksToRestoreVersion(attempt.masked, session.versionsInfo ? session.versionsInfo().list.flatMap((v) => [v.name, v.id]) : []),
    save_version: asksToSaveVersion(attempt.masked),
    review_editions: asksForReviewEdition(attempt.masked),
    // Asking which there are lists them, and captures nothing.
    capture_review_edition: asksForReviewEdition(attempt.masked) && asksToCaptureReviewEdition(attempt.masked),
    download:
      asksForDownload(attempt.masked) ||
      (CONTINUE.test(attempt.gateText) && !!attempt.requestGate && asksForDownload(maskMentions(attempt.requestGate))) ||
      // A conversation that has made one goes on offering it: "make another for the French pages".
      earlier.some((m) => m?.role === 'assistant' && storedGeneratedFiles(m.result?.files).length > 0),
    save_to_library: libraryAsked(asksToSaveToLibrary),
    use_library: libraryAsked(asksToUseLibrary),
    // A conversation about rebuilding a site goes on offering it: "now do the pricing page".
    import_images: asksToImportImages(attempt.masked) || attempt.authorTexts.some((t) => asksToImportImages(maskMentions(t))),
    // The domains (#3863), a step sooner for a larger model's plain English request (see smallRun).
    collection_entries: collectionAsked,
    collection_schema:
      collectionAsked && /\b(collections?|fields?|categories|taxonomy|tags?|schema|content type)\b/i.test(attempt.gateText),
    collection_layouts: collectionAsked && /\b(layouts?|templates?|indexes|index|archives?)\b/i.test(attempt.gateText),
    // Convenience shortcuts only. A model can ask for any applicable domain with request_tools, in any language.
    brand: /\b(brand(?:ing)?|palette|typography|fonts?|site (?:name|title|logo))\b/i.test(attempt.gateText),
    seo: asksForSeo(attempt.gateText),
    page_manage: asksToManagePages(attempt.gateText),
    data_sources: sourceAsked,
    remove_source: sourceAsked && asksToRemoveSource(attempt.gateText, session.state),
    api_endpoints: endpointAsked,
    shop: shopifyAsked,
    preview: asksForPreview(attempt.gateText) || asksToShowPage(attempt.gateText, session.state),
    undo_redo: asksForHistory(attempt.gateText),
    components: componentAsked || attempt.svelteAsked,
    component_source: false,
    component_details: false,
    performance: performanceAsked,
    find_replace: contentAsked,
    section_blocks: blockAsked,
    section_details: false,
    page_options: false,
    ask_author: false,
    selection_fields: false,
    structure:
      /\b(?:move|reorder|delete|remove|duplicate|wrap|unwrap|insert)\b[^.!?]*\b(?:sections?|elements?|containers?|layers?)\b/i.test(
        attempt.gateText
      ),
    site_settings: /\b(?:site settings|custom css|head code|change the theme)\b/i.test(attempt.gateText),
    assets: /\b(?:assets?|images?|photos?|pictures?|alt text|logo)\b/i.test(attempt.gateText),
    checks: /\b(?:validate|validation|check (?:the )?layout|overflow|clipping|broken links?)\b/i.test(attempt.gateText),
    advanced_styles: /\b(?:style presets?|design tokens?|scroll motion|clip path|backdrop blur|blend modes?)\b/i.test(attempt.gateText)
  };
  attempt.notesWanted = !run.delegation && runHost.notes ? notesAsked(maskMentions(userMsg.text)) : null;
}

/** What the request is limited to and what its model can take. */
function readModel(attempt: RunAttempt) {
  const { userMsg, earlier, runHost, session, ask, partTexts, gateText, howToAsked, delegation } = attempt;

  attempt.selected = selectionTarget(userMsg.context?.selection);
  if (attempt.selected && partTexts) attempt.selected.texts = partTexts;
  attempt.startDefinition = definitionTarget(attempt.authority);
  attempt.capabilities = adCaps(attempt);
  attempt.nativeMenu = attempt.capabilities.toolSelection === 'compact' && attempt.capabilities.toolCalling === 'native';
  attempt.constrainedJson = attempt.capabilities.toolCalling === 'constrained-json';
  attempt.minimal = attempt.capabilities.prompt === 'minimal';
  attempt.toolCaps = attempt.capabilities;
  if (!ask && !delegation && !attempt.selected && attempt.startedSite && attempt.toolCaps.sectionEdits)
    attempt.removalTarget = namedPageRemoval(gateText, session.state);
  attempt.briefShown = !delegation;
  attempt.editor = delegation
    ? {}
    : // A "continue" carries on a request that may have stepped History already: it never steps it again.
      {
        preview: !!runHost.controlPreview && !howToAsked,
        history: !ask && !!session.stepHistoryForRun && !CONTINUE.test(gateText),
        asked: { preview: asksForPreview(gateText) || asksToShowPage(gateText, session.state), history: asksForHistory(gateText) }
      };
  attempt.requestFiles = messageTextFiles(userMsg);
  attempt.attachedFiles = attachedFileMap([...earlier, userMsg]);
  attempt.requestShots = messageScreenshots(userMsg);
  attempt.requestPins = messagePins(userMsg);
}

/** The run's first tools, and what an unfinished request before this one still owes. */
function startTools(attempt: RunAttempt) {
  const { userMsg, earlier, start, request, ask, steps, gateText, requestGate, masked, macros, delegation, capabilities, deps } = attempt;

  attempt.webPages = delegation ? null : (deps.webPages?.(attempt.work) ?? null);
  attempt.webRoom = newWebRoom(capabilities.contextWindowTokens);
  if (attempt.webPages) {
    const typed = (m: ChatMessage) => [
      ...(Array.isArray(m.questions) ? m.questions : []).flatMap((q) => typedAnswer(q) ?? []),
      ...turnSteers(m).flatMap((s) => (s.heard ? [s.text] : []))
    ];
    for (const m of earlier)
      for (const said of m.role === 'user' ? (typeof m.text === 'string' ? [m.text] : []) : typed(m))
        attempt.webPages.name(maskMentions(withoutNoteFeedback(maskCode(said))), true);
    attempt.webPages.name(masked);
  }
  attempt.stopAsked = asksAboutStopping(gateText);
  attempt.importAsked = asksAboutImportingPosts(gateText);
  attempt.webPageAsked = !!attempt.webPages && asksAboutLivePage(masked);
  attempt.current = runTools(attempt);
  attempt.replayFrom = start;
  const before = [...earlier.slice(attempt.replayFrom)].reverse().find((h) => h.role === 'assistant');
  const previousTurn = before ? turnState(before, steps) : null;
  const previous = previousTurn?.result;
  attempt.continuing = !ask && CONTINUE.test(userMsg.text) && canCarryOn(previousTurn);
  // A request carried on reads exactly what it named, its queries too; a "continue" that carries on nothing does not.
  if (attempt.continuing && requestGate) attempt.webPages?.name(maskMentions(requestGate));
  if (attempt.continuing) {
    // Carried as they were, Content mode or not: pages owed from before it was turned on are still named as unfinished.
    for (const p of previous!.unfinished ?? [])
      rememberPage(attempt.wanted, {
        title: p.title,
        ...(p.route ? { route: p.route } : {}),
        ...(p.existing ? { existing: p.existing } : {}),
        reason: 'carried'
      });
    // Links that were waiting for a missing page; each is connected only if its slot is still empty.
    macros.pendingLinks.push(...(previous!.pendingLinks ?? []));
  }
  attempt.requestRaw = (attempt.continuing && request) || userMsg.text;
  attempt.requestText = maskCode(attempt.requestRaw);
}

/** The conversation as the model is sent it, with the request's own message last. */
function writeRequest(attempt: RunAttempt) {
  const { userMsg, msg, earlier, ask, shownLayout, componentTask, capabilities, nativeMenu, constrainedJson, minimal, shots } = attempt;

  attempt.items = historyItems(attempt);
  attempt.ctx = userMsg.context;
  /** Whether the request names items with `@` (#1999), and code among them (#4545): the run is told how to read them. */
  // Code is read from the words the model hears, this request's or an earlier one's it still has, not the mentions sent
  // beside them: a follow-up about the code still reads it as code.
  const hasCode = (t: unknown) => typeof t === 'string' && t.includes('](code:') && mentionSpans(t).some((x) => x.mention.kind === 'code');
  attempt.mentioned =
    hasCode(userMsg.text) || earlier.some((m) => m.role === 'user' && hasCode(m.text)) ? 'code' : !!attempt.ctx?.mentions?.length;
  attempt.selection = selectionNow(attempt);
  attempt.examples = examplesNow(attempt);
  attempt.blueprints = blueprintsNow(attempt);
  attempt.indent = constrainedJson || minimal ? undefined : 1;
  attempt.glanceChars = pageGlanceChars(capabilities.contextWindowTokens);
  attempt.fileChars = attachedFileChars(capabilities.contextWindowTokens);
  attempt.layoutChars = attempt.glanceChars;
  attempt.glanceRoom = attempt.glanceChars;
  attempt.glance =
    !ask &&
    attempt.ctx &&
    !attempt.ctx.seo &&
    !attempt.ctx.listing &&
    !attempt.ctx.post &&
    !shownLayout &&
    !(componentTask && nativeMenu) &&
    (attempt.authority.kind === 'page' || attempt.authority.kind === 'site')
      ? pageGlance(
          readState(attempt),
          attempt.authority.kind === 'page' ? attempt.authority.pageId : attempt.ctx.pageId,
          attempt.glanceChars,
          attempt.indent
        )
      : null;
  attempt.diagnosticOrder = diagnosticRank(readState(attempt), {
    pageId:
      attempt.ctx?.post || attempt.ctx?.listing
        ? undefined
        : attempt.authority.kind === 'page'
          ? attempt.authority.pageId
          : attempt.ctx?.pageId,
    selection: attempt.ctx?.selection ?? null,
    definitionId: attempt.ctx?.component?.id ?? (attempt.authority.kind === 'component' ? attempt.authority.definitionId : undefined),
    post: attempt.ctx?.post ? { collectionId: attempt.ctx.post.collectionId, entryId: attempt.ctx.post.entryId } : null
  });
  attempt.diagnosticsRoom = diagnosticsChars(capabilities.contextWindowTokens);
  attempt.startRules = healthRulesOf(readState(attempt).manifest);
  attempt.requestItem = {
    kind: 'user',
    text: requestMessage(attempt),
    ...(shots.images.length ? { images: shots.images } : {})
  };
  attempt.historyShown = attempt.current.tools.some((t) => t.name === 'step_history');
  attempt.contextGroups = openedGroups(attempt);
  attempt.seoPostsShown = seoPosts(attempt);
  attempt.items.push(attempt.requestItem);
  // What an earlier attempt's model heard of them goes with the request again: its work went, but they stand (#3866).
  for (const s of turnSteers(msg))
    if (s.heard) {
      attempt.items.push(steerItem(attempt, s));
      nameSteer(attempt, s);
    }
}

/** The run's counters, checks and tool host, as its first step starts. */
function startRun(attempt: RunAttempt) {
  const { ctl, authorTexts, imageLibrary, requestText, ctx } = attempt;

  attempt.preview = new PreviewCheck(attempt.startState, requestText, ctx?.viewport);
  attempt.requests = ctl.carried?.requests ?? 0;
  attempt.lastResume = Date.now();
  attempt.usage = ctl.carried ? structuredClone(ctl.carried.usage) : { inputTokens: 0, outputTokens: 0, turns: [] };

  attempt.allowedAddresses = new Set(imageLibrary ? authorTexts.flatMap((t) => addressesIn(maskMentions(t))) : []);

  attempt.host = toolHost(attempt);
}

/** Read the request, open what its tools reach and write the first message: everything before the first step. */
export async function setUpAttempt(attempt: RunAttempt) {
  const { run, userMsg, msg, ctl, runId, signal, runHost, session, ask, ad, teacher, owner, deps } = attempt;
  readRequest(attempt);
  // Stopped while preparing: the run is ending, not running.
  if (!signal.aborted) owner.setStatus(run, 'running');
  attempt.startBuild = ask ? [] : await untilStopped(runHost.compileAll(), signal).catch(() => []);
  if (!ask) countBaseline(attempt, [...attempt.startDiagnostics, ...attempt.startBuild]);
  attempt.delegation = run.delegation;
  attempt.codeEnabled = attempt.delegation ? false : ((await deps.codeEnabled?.()) ?? true);
  attempt.library = attempt.delegation ? null : (runHost.library?.() ?? null);
  attempt.fontLibrary = attempt.delegation || ask ? null : (runHost.fontLibrary?.() ?? null);
  attempt.imageLibrary = attempt.delegation || ask ? null : (runHost.images?.() ?? null);
  attempt.endpointHost =
    !attempt.delegation && attempt.codeEnabled && deps.codeEnabled && runHost.endpoints ? runHost.endpoints(session, runId, signal) : null;
  attempt.shopifyHost = !attempt.delegation && runHost.shopify ? runHost.shopify(session, runId, signal, attempt.work) : null;
  attempt.describer =
    !attempt.delegation && !teacher && !ad.onDevice && deps.describer && runHost.describeImage
      ? await deps
          .describer({ provider: ad.provider, model: ad.model, localServer: ad.provider === 'local' ? (ad.localServer ?? null) : null })
          .catch(() => null)
      : null;
  attempt.codeWriterTarget =
    run.routed &&
    ctl.target?.tier === 'hosted' &&
    !ctl.carried &&
    ctl.next?.tier === 'frontier' &&
    ad.provider === 'siteorigin' &&
    !attempt.delegation &&
    !teacher &&
    !ask &&
    attempt.codeEnabled &&
    !!deps.codeEnabled
      ? ctl.next
      : null;
  attempt.codeWriter = attempt.codeWriterTarget ? codeWriterName(attempt.codeWriterTarget.recipient) : null;
  // The two grants are separate. A teaching launch can use only its designated adviser.
  attempt.consult = teacher
    ? !attempt.delegation && !ask && teacher === 'siteorigin' && deps.consultant
      ? (run.teacherFrontier ?? null)
      : null
    : await offerDeviceAdvice(attempt);

  readModel(attempt);

  attempt.shots = attempt.requestShots.length
    ? await screenshotImages((...parts) => session.local(...parts), attempt.requestShots)
    : { images: [], shown: new Set<string>() };
  attempt.requestBranches = conversationMentions(userMsg.context?.mentions);
  await readBranches(attempt, [...attempt.requestBranches.map((m) => m.conversationId), ...steerBranches(turnSteers(msg))]);

  startTools(attempt);
  writeRequest(attempt);
  startRun(attempt);
}
