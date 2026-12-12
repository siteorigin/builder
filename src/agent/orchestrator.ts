import type { PaletteScheme } from '@shared/color-scheme';
import { cutAtWord, plainText, turnName } from './turn-name';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import {
  answeredImage,
  CHAT_EDIT_SCOPES,
  codeModeOff,
  replayedChoices,
  turnQuestions,
  turnSteers,
  TYPED_YES,
  type SavedInsertPlace,
  type SaveToLibraryResult,
  type BranchDirectionsResult,
  type ChatActivity,
  type ChatChange,
  type ChatCheck,
  type ChatContext,
  type ChatGeneratedFile,
  type ChatImageRef,
  type ChatMessage,
  type Conversation,
  type ChatMode,
  type ChatReviewEdition,
  type ChatSteer,
  type DesignDirection,
  type EditorOpening,
  type FieldLocation,
  type FormRoutingPrompt,
  type RunStatus,
  type SteerResult,
  type SourceDraft,
  type RestoreVersionResult,
  type VersionReview
} from '@shared/api';
import { type EditOperation, type ToolError, type ToolErrorCode } from '@shared/ops';
import type { LayoutOwner } from '@shared/collection-grant';
import { linkableIndexes, type ArchiveTerm } from '@shared/archives';
import { seoArchive, seoViewGlance } from './seo-view-context';
import { emptyShopifyIssue, emptyShopifyNudge, shopifyGuidance } from './shopify-tools';
import { emptyShopifyChoices } from '@engine/shopify-bindings';
import { runsOnNode } from '@shared/deploy-target';
import type { AssetRecord, ElementRef, GraphNode, ProjectState } from '@shared/types';
import type { LibraryFontRef } from '@catalogue/font-library';
import { withoutNoteFeedback } from '@shared/live/notes';
import {
  entryLabel,
  entryNoun,
  entryNounLower,
  inSentence,
  isArchiveGrouping,
  POSTS_COLLECTION_ID,
  postEntryNoun,
  withArticle
} from '@shared/collections';
import { autoTitle } from '@shared/conversations';
import { settledReplies } from '@shared/conversation-fork';
import { MAX_DIRECTIONS, storedDirections } from '@shared/design-directions';
import type { ComponentPreviewStep } from '@shared/component-preview';
import type { PreviewControlSettings } from '@shared/preview-control';
import { newId } from '@shared/ids';
import { STARTUP_BRIEF_NOTE, type StartupBrief } from '@shared/startup-brief';
import {
  generatedFilesDir,
  generatedFileStoredName,
  MAX_DOWNLOAD_TURN_BYTES,
  MAX_DOWNLOADS,
  storedGeneratedFiles,
  type DownloadFormat
} from '@shared/chat-downloads';
import { asksForDownload } from './downloads';
import { asksForDirections } from './directions';
import { canCarryOn, summaryNow, turnState } from '@shared/turns';
import { diagnosticKey, stopsExportOnly, type Diagnostic } from '@pipeline/validate';
import type {
  AdapterNote,
  AgentModelAdapter,
  CanonicalItem,
  CanonicalModelRequest,
  ContextOverflow,
  ModelEvent,
  ToolCall,
  ToolDefinition
} from './types';
import { describeOps, InspectionLog, pagesTouched, type Viewport } from './report';
import { narrowedInspection } from './layout-targets';
import { BRIEF_RUN_LABEL, briefOnly, briefWriteIntent, updateBriefTool, withoutBriefAsks } from './brief-tools';
import { NoteStage, noteChangeLabels, noteOutside, notesAsked, notesNamed, noteToolHost, stillApplying } from './note-tools';
import { activityLabel } from './activity-label';
import { VERSION_NAME_MAX, versionNameKey } from '@shared/version-review';
import {
  asksAboutVersions,
  asksForReviewEdition,
  asksToCaptureReviewEdition,
  asksForThisPage,
  asksToSaveToLibrary,
  asksToUseLibrary,
  asksToImportImages,
  addressesIn,
  withoutFragment,
  asksAboutImportingPosts,
  asksToImportPosts,
  asksToOpenInEditor,
  asksToRestoreVersion,
  asksToSaveVersion
} from './editor-nav';
import {
  addsTools,
  changesTools,
  CONFIRMED_GROUPS,
  COMPONENT_BUILD_GROUPS,
  DOMAIN_GROUPS,
  GROUP_IMPLIES,
  GROUP_TOOLS,
  DESIGN_TOOLS,
  groupTools,
  offeredGroups,
  groupHint,
  requestToolsTool,
  SCHEMA_GROUPS,
  TOOL_GROUPS,
  groupsForBranches,
  type ToolGroup
} from './tool-groups';
import {
  missingPictureWords,
  REVIEW_CAPTURE_STEP,
  reviewMissingPictures,
  type ReviewEditionResult,
  type ReviewPage,
  type ReviewWidth
} from '@shared/review-edition';
import { openingInSite } from '@shared/editor-opening';
import {
  attachedComponentTool,
  importImageTool,
  libraryAttachment,
  libraryTools,
  tasksReadTool,
  wireOrder,
  minimalTool,
  asksForBlocks,
  asksForCollection,
  asksForSeo,
  asksToFindText,
  asksToManagePages,
  asksForComponent,
  operationsOutside,
  pageOutside,
  asksForEndpoint,
  asksForShopify,
  asksForHistory,
  asksToStep,
  asksForPerformance,
  asksForPreview,
  asksForSource,
  asksAboutStopping,
  asksToOpenPage,
  asksToShowPage,
  asksToRemoveSource,
  CODE_OPERATIONS,
  decodedArguments,
  executeTool,
  findsOtherThemes,
  imageAnswer,
  imageLabel,
  imageRef,
  libraryImage,
  ownImageAnswer,
  measurePage,
  MUTATING_TOOLS,
  REVISION_BOUND_TOOLS,
  toolsForRun,
  focusedTools,
  CONTENT_MODE_DETAILS,
  contentModeBatchRefusal,
  contentModeRun,
  contentModeToolRefusal,
  refusedByContentMode,
  type EditorTools,
  type RemoteImageRequest,
  type RunTools,
  type ToolHost,
  REBUILD_TOOLS,
  type ToolName
} from './tools';
import { serializeResult, stamp, toolError, type ResultOutcome } from './result';
import { checksReached, inTurns, MEASURE_AT_ONCE, PreviewCheck, schemesOf, slots, WIDTH_ORDER } from './preview-check';
import { isSampleFinding } from '@pipeline/sample-content';
import { healthRulesOf, withoutTurnedOff } from '@shared/health-rules';
import { asksAboutLivePage, newWebRoom } from './web-page-tool';
import { designReferenceScale } from './theme-design-reference';
import { rebuildBrief, rebuildCheckFindings, rebuildCheckSteps, type RebuildBrief } from './theme-rebuild';
import { rebuildRefusal } from '@shared/theme-rebuild';
import { themeDefinition } from '@engine/install';
import { attachedFileChars, attachedFileMap, attachedFilesContext, messageTextFiles } from './attached-files';
import {
  messagePins,
  messageScreenshots,
  pinsBelong,
  pinsContext,
  replayedPins,
  replayedScreenshots,
  screenshotImages,
  screenshotsContext
} from './screenshots';
import { MAX_CHAT_SCREENSHOTS, readScreenshots } from '@shared/chat-screenshots';
import { MAX_PIN_BATCH, readSentPins } from '@shared/comment-pins';
import { checkTextFiles } from '@shared/chat-text-files';
import {
  compactProjectSummary,
  describeSelection,
  layoutGlance,
  diagnosticRank,
  diagnosticsChars,
  diagnosticsContext,
  pageGlance,
  pageGlanceChars,
  projectSummary,
  withoutSlotInfo,
  withThemeUpdates
} from './context';
import { outsideOffer } from './theme-update';
import { CONVERSATION_MENTION_NOTE, mentionedNow } from './mentions';
import { conversationDigests, conversationMentions, type BranchSource, type DigestDetail } from './conversation-digest';
import { attachedComponentNow, readCopiedComponent } from './copied-component';
import {
  maskCode,
  maskMentions,
  MAX_CODE_DRAFT_CHARS,
  MAX_MENTIONS,
  mentionSpans,
  messageMentions,
  plainMentions,
  readMentions,
  withoutCode
} from '@shared/chat-mentions';
import { assetUseLoss, type AssetRemovalChoice } from './asset-removal';
import {
  authorityCheck,
  authorityLabel,
  canEditContracts,
  checkAuthority,
  layoutLabel,
  liveEntry,
  liveLayout,
  pageLabel,
  requestAuthority,
  requestedAuthority,
  selectionGroupProblem,
  selectionRoots,
  singlePageChoice,
  widenChoices,
  type Authority
} from './scope';
import { connectPendingLinks, newMacroMemory } from './macros';
import { untilStopped } from './validation';
import { SAYS_DEVELOPER_MODE, developerModeCheck } from '@pipeline/developer-mode';
import type { MotionAt, MotionCheckResult } from '@shared/motion-check';
import { changedMotionCode, MAX_MOTION_CHECKS, motionFindings, motionPlacement } from './motion-check';
import { contentModeOn, contentModeRefusal } from '@pipeline/content-mode';
import {
  formRoutingPrompt,
  formRoutingQuestion,
  formRoutingReview,
  type FormRoutingGrant,
  type FormRoutingReview
} from '@engine/form-routing';
import { FORM_ROUTING_PROPS } from '@engine/form-destinations';
import { guestEditProblem } from '@engine/guest-edits';
import { recordedAdapter, recordedStream, withoutPictures, type CallContext, type ChatRecord } from './learning';
import { askCodeWriter, codeWriterName, codeWriterOutside, type CodeWriterAnswer } from './code-writer';
import { teacherCapabilities, teacherFor, teacherNote, teacherRefusal, teacherTools } from './teacher';
import { editorRequest, recordedEditorContext } from './editor-message';
import { askToolRouter, TOOL_ROUTER_TIMEOUT_MS, type ToolRouterInput } from './tool-router';
import { checkEditBatch } from '@shared/live/capabilities';
import { sourceHash } from '@pipeline/apply';
import { getTree } from '@engine/tree';
import { refExists } from '@shared/model';
import { selectedText, selectionTarget } from './selection';
import { definitionTarget } from './definition';
import {
  applyContextBudget,
  collapseOldestPart,
  contextVerdict,
  dropPictures,
  estimateRequestTokens,
  MIN_OUTPUT_TOKENS,
  PICTURE_REFUSED
} from './budget';
import { MAX_WEBSITE_INSPECTIONS } from './website-tools';
import { FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import { autoCompactAt } from '@shared/context-usage';
import {
  completenessNudge,
  describePage,
  findStubPages,
  missingPages,
  pageCreatesIn,
  rememberPage,
  savedPage,
  upsertCreatesIn,
  type MissingPage,
  type WantedPage
} from './completeness';
import { blueprintSection, exampleSection, retrieveBlueprints, retrieveExamples } from './examples';
import { changedComponents, introducedReusability, reusabilityNudge } from './reusability';
import {
  describedAltChecks,
  introducedMissingAlt,
  missingAltCheck,
  missingAltNudge,
  asksDecorative,
  newlyDecorative,
  noteDescription,
  type Described
} from './alt-text';
import { describedBy } from './describe-tool';
import { modelInfo } from './models';
import { chooseRoute, type Route, type RouteTarget } from './routing';
import { CONTINUE, continuesLowerTier, routeFacts } from '@shared/chat-route';
import { laneOf, planRuns, type RunLane } from './run-scheduler';
import { localStudentName } from '@shared/ai-students';
import { ESCALATION_TEXT, type EscalationReason } from '@shared/ai-routing';
import { asksAboutTasks, ticksOff, TASK_RUN_LABEL, taskWriteIntent, tasksOnly, updateTasksTool, withoutTaskAsks } from './task-tools';
import { MAX_REPLAYED_ANSWER, readRecipient, turnModelText, turnModelTexts, type EscalatedFrom } from '@shared/turn-model';
import {
  compactionBoundary,
  planReplay,
  readCompactions,
  replayStart,
  summarizeEarlier,
  summaryText,
  type EarlierSummary
} from '@shared/earlier-summary';
import {
  type ActiveRun,
  type AuthorSave,
  LIMITS,
  NO_SPAN,
  type OpenedAdapter,
  OVERLAPPING_TOOLS,
  QUESTION_TOOLS,
  REUSABILITY_CHECKS,
  RETRY_WAIT_CAP_MS,
  type ForkStart,
  type RunDelegation,
  type RunHost,
  type RunSession,
  type RunTranscript,
  type RunUsage,
  addUsage,
  endpointGuidance,
  guestRunLabel,
  plainFailure,
  repeatedFailureSummary,
  sleep,
  typedAnswer
} from './orchestrator-shared';
import {
  ASK_LOCATE_NUDGE,
  ASK_REPEAT_NUDGE,
  REBUILD_NUDGE,
  HELD_AFTER_DECLINE,
  HISTORY_REDO_YES,
  HISTORY_UNDO_YES,
  IMAGE_YES,
  type ImageImport,
  LIBRARY_YES,
  NOTE_WRITES,
  OFF_SITE_WRITES,
  READ_ONLY_REFUSAL,
  REPEATED_READ,
  RERUN_READS,
  REVIEW_YES,
  STEERED_NUDGE,
  STOPPED_ANSWER,
  UNAPPLIED_EDIT,
  UNAPPLIED_EDIT_CHECK,
  UNAPPLIED_EDIT_NUDGE,
  UNCHANGED,
  VERSION_YES,
  WRITE_NO,
  askDestination,
  attachedImages,
  batchChecks,
  claimsEdit,
  codeDesignIn,
  codeWriterInstructions,
  editingComponent,
  hasPrivateContext,
  mutatingCall,
  placedOnPage,
  pointsThroughEditor,
  readableComponent,
  readableSelection,
  savedImages,
  sentence,
  assignmentKeyFor,
  snapshotReadKey,
  systemPrompt,
  systemSplit,
  tasksReadOutside,
  steerReplay,
  steerText,
  viewOutside,
  withAttachments
} from './orchestrator-prompts';
import { ConversationStore, privateFolder } from './orchestrator-conversations';
import {
  directionAsk,
  directionContext,
  directionsIntro,
  draftable,
  draftTools,
  variationAsk,
  variationsReply,
  variationTitle
} from './variations';
export { repeatedFailureSummary, plainFailure, LIMITS, addUsage, endpointGuidance, guestRunLabel } from './orchestrator-shared';
export type {
  RunSession,
  AgentLibrary,
  AgentFontLibrary,
  AgentImages,
  OrchestratorDeps,
  AgentPerf,
  RunDelegation,
  RunHost,
  AuthorSave
} from './orchestrator-shared';
export {
  MAX_ATTACHED_IMAGES,
  snapshotReadKey,
  ASK_REPEAT_NUDGE,
  pointsThroughEditor,
  claimsEdit,
  UNAPPLIED_EDIT,
  UNAPPLIED_EDIT_CHECK,
  askDestination,
  CONTENT_MODE_GUIDANCE
} from './orchestrator-prompts';

/** The startup brief one Try variations shares among its variations (#5341): taken once, as the first is admitted. */
interface SharedStartupBrief {
  taken: boolean;
  brief: StartupBrief | null;
}

/** The address and name as they are now, even when this request waited for an earlier edit. */
function collectionPageGlance(state: ProjectState, collectionId: string) {
  const settings = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId].settings : null;
  if (!settings?.route) return { collectionId, gone: true };
  return {
    collectionId,
    name: settings.name,
    route: settings.route,
    custom: !!settings.archiveTemplate,
    note: 'The author is previewing this collection’s index in Pages. It lists published entries. The index settings control this listing and the entry layout controls individual entries. Do not create a duplicate page.'
  };
}

/**
 * Why an edit that waited its turn (#5169) can no longer change what it was sent about, or null when it still can: the
 * component design it edits everywhere is gone, or the element it was limited to is gone from where it was selected,
 * or is no longer the part of it the author chose (it would otherwise reach the whole placement). `selected`: what the
 * request was limited to when it was admitted, when that was an element.
 */
function waitedTargetGone(state: ProjectState, ctx: ChatContext | undefined, selected: { part: boolean } | undefined): string | null {
  if (!ctx) return null;
  if (ctx.listing && !linkableIndexes(state).some((index) => index.id === ctx.listing!.collectionId))
    return `The ${ctx.listing.name} index is no longer on the site.`;
  // An archive of the SEO view (#1962) the website no longer publishes.
  const seo = ctx.seo;
  if (seo?.view === 'archive' && !seoArchive(state, seo.collectionId, seo.term as ArchiveTerm | undefined))
    return `${seo.title || 'That archive'} is no longer on the site.`;
  if (ctx.component) {
    const def = Object.hasOwn(state.components, ctx.component.id) ? state.components[ctx.component.id] : undefined;
    if (def?.owner !== 'project' || !(def.kind === 'code' || (def.kind === 'managed' && def.tree)))
      return `${ctx.component.name || 'That component'} is no longer in the site.`;
  }
  const sel = ctx.selection;
  if (!selected || !sel) return null;
  const gone = `${ctx.selectionLabel || 'The selected element'} is no longer where it was.`;
  let exists: boolean;
  try {
    exists = refExists(state, sel);
  } catch {
    exists = false;
  }
  if (!exists) return gone;
  const now = requestAuthority(ctx, state);
  return now.kind === 'selection' && !!now.part === selected.part ? null : gone;
}

export class Orchestrator extends ConversationStore {
  /** `check`, timed as the span `name` while timing marks are on. */
  private timedCheck<T>(name: string, check: () => T): T {
    const end = this.deps.perfSpan?.(name);
    try {
      return check();
    } finally {
      end?.();
    }
  }
  /** The project is closing (see close): no request may start, or it would run on past the close unstopped. */
  private closing = false;
  /** Requests admitted, counted (#5169): the order those waiting go in, but for this computer's model (run-scheduler). */
  private admissions = 0;
  /**
   * The messages of the conversation this computer's model worked on last (#5169), whose prompt its server may still
   * hold: the next local request is weighed against them. Null until one has run in this opening.
   */
  private localAnchor: string[] | null = null;
  /** The local requests whose order was fixed when this computer's model last went to a new one (run-scheduler). */
  private localBatch: string[] = [];
  /** How each request still waiting starts, by its ID (#5169): taken, once, as it starts or is cancelled. */
  private launches = new Map<string, () => void>();
  /** Stops of every request (or every one on a session) under way: nothing waiting starts until each is done. */
  private holding = 0;
  /**
   * Counts every stop of every request and every new opening (#5169): a request still being admitted across one (its
   * model being read) is turned away, as it would otherwise start after the stop that should have ended it.
   */
  private generation = 0;
  /** Some request is admitted, waiting its turn or going, in this opening or still ending from the one before. */
  get busy() {
    return this.runs.size > 0;
  }

  /** A request that may change the site is running: it holds the project, so manual edits wait. A question never does. */
  get editing() {
    return this.editRunId !== null;
  }

  /**
   * The request that may change the site, holding the project: null while none is. A question never does, nor does an
   * edit still waiting its turn (#5169).
   */
  get editRunId(): string | null {
    // A variation's request works on its own draft (#5176): the project is the author's meanwhile.
    for (const r of this.runs.values()) if (r.mode === 'edit' && r.dispatched && r.target !== 'draft') return r.id;
    return null;
  }

  /** The request being worked on (the one holding the project, if any), so a caller can stop exactly that one. */
  get runId(): string | null {
    return this.editRunId ?? [...this.runs.values()].find((r) => r.dispatched)?.id ?? null;
  }

  /**
   * A request of this opening is filed in conversation `id`, waiting or going: each takes one at a time (#5169).
   * `ending`: one whose turn has its result, still letting go and saving, counts too.
   */
  private runIn(id: string, ending = true): boolean {
    return this.openingRuns().some((r) => r.transcript.conv.id === id && (ending || !r.message.result));
  }

  /**
   * The host a request admitted in `session` works on (RunHost): the one `deps.host` binds, or `session` with the tools
   * the deps name. Null turns the request away.
   */
  /** The startup brief the project keeps, taken; or, for a variation, the one its Try variations took for them all. */
  private takeStartupBrief(session: RunSession, shared?: SharedStartupBrief): StartupBrief | null {
    if (!shared) return this.deps.takeStartupBrief?.(session) ?? null;
    if (!shared.taken) {
      shared.taken = true;
      shared.brief = this.deps.takeStartupBrief?.(session) ?? null;
    }
    return shared.brief;
  }

  private hostFor(session: RunSession): RunHost | null {
    const d = this.deps;
    if (d.host) return d.host(session);
    return {
      session,
      compileAll: d.compileAll ? () => d.compileAll!() : async () => [],
      inspectLayout: d.inspectLayout ? (pageId, width, opts) => d.inspectLayout!(pageId, width, opts) : async () => ({ issues: [] }),
      controlPreview: d.controlPreview,
      fileDiagnostics: d.fileDiagnostics,
      performance: d.performance,
      inspectComponent: d.inspectComponent,
      checkMotion: d.checkMotion,
      describeImage: d.describeImage,
      sources: d.sources,
      endpoints: d.endpoints,
      shopify: d.shopify,
      library: d.library,
      fontLibrary: d.fontLibrary,
      images: d.images,
      reviewEditions: d.reviewEditions,
      captureReviewEdition: d.captureReviewEdition,
      notes: d.notes
    };
  }

  /**
   * The project is closing: stop every request, then let each finish rolling back and every queued change to the stored
   * conversations land (their turns' saves among them), waiting at most `waitMs`, before forgetting this opening.
   */
  async close(waitMs = 5000) {
    this.closing = true;
    const going = [...this.runs.values()];
    // Those waiting are cancelled before anything going is stopped, so none of them starts as another ends.
    this.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((r) => (timer = setTimeout(r, waitMs)));
    try {
      // A request that ended badly still ends: the close goes on.
      const settled = Promise.allSettled(going.map((r) => r.ended)).then(() => this.saving);
      await Promise.race([settled, deadline]);
    } finally {
      clearTimeout(timer);
      this.closing = false;
      this.reset();
    }
  }

  reset() {
    // A request still waiting from the opening before never starts in this one: it is cancelled, saving into none. None
    // starts as each is cancelled, whatever that frees: every one waiting goes.
    this.generation++;
    this.holding++;
    try {
      for (const run of [...this.runs.values()])
        if (!run.dispatched) this.cancelWaiting(run, 'The project was closed before this request started.');
    } finally {
      this.holding--;
    }
    this.localAnchor = null;
    this.localBatch = [];
    this.conversation = null;
    this.deleted = new Set();
    this.removing = new Set();
    this.names = new Map();
    this.unsaved = new Map();
    this.unread = new Set();
    this.opening = {};
    // A request still ending is filed in no conversation of the next opening, and sends its text whole again.
    for (const run of this.runs.values()) {
      run.conversationId = '';
      run.sentText = null;
    }
    // Another project never waits on this one's transcript write.
    this.saving = Promise.resolve();
  }

  // -------------------------------------------------------------------------
  // Runs
  // -------------------------------------------------------------------------

  /** A message of `run`'s, in the conversation it was filed in. */
  private emitMessage(run: ActiveRun, m: ChatMessage, title?: string) {
    // The editor's copy of the message is this one now, its text included.
    if (m.role === 'assistant') run.sentText = { id: m.id, text: m.text };
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'message',
      message: structuredClone(m),
      ...(title !== undefined ? { title } : {})
    });
  }

  /**
   * `run`'s turn's text, sent as the piece it gained when it only grew since the editor was last sent it (the run's own
   * `sentText`): a reply sent whole on every token would cost the square of its length to send (#974). Any other change
   * is sent whole. `added`: what the turn's text just gained, when what it had before was the text last sent (the
   * stream knows).
   */
  private emitText(run: ActiveRun, m: ChatMessage, added?: string) {
    const was = run.sentText?.id === m.id ? run.sentText.text : '';
    run.sentText = { id: m.id, text: m.text };
    const piece = added ?? (was.length > 0 && m.text.length > was.length && m.text.startsWith(was) ? m.text.slice(was.length) : null);
    const at = m.text.length - (piece?.length ?? 0);
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'text',
      ...(piece !== null && at > 0 ? { text: piece, at } : { text: m.text })
    });
  }

  private setStatus(run: ActiveRun, status: RunStatus) {
    run.status = status;
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'status',
      status,
      mode: run.mode,
      ...(this.saveable(run) ? { saveable: true } : {}),
      ...(run.capturing ? { capturing: true } : {}),
      ...(status === 'queued' && run.position !== undefined ? { position: run.position } : {}),
      ...(run.target ? { target: run.target } : {})
    });
  }

  /**
   * Start each waiting request that may start now, and tell those still waiting where they stand (#5169): see
   * run-scheduler. Each one is claimed before anything is awaited, so two calls never start the same request, or two
   * that need the same thing. Nothing starts while the project closes or every request is being stopped.
   */
  private pump() {
    if (this.holding || this.closing || !this.launches.size) return;
    const runs = [...this.runs.values()];
    const plan = planRuns(
      runs.map((r) => ({
        id: r.id,
        mode: r.mode,
        lane: r.lane,
        started: r.dispatched,
        seq: r.seq,
        prefix: r.prefix,
        ...(r.target ? { target: r.target } : {})
      })),
      this.localAnchor,
      this.localBatch
    );
    this.localBatch = plan.batch;
    for (const id of plan.start) {
      const run = this.runs.get(id);
      // Admitted in an opening that has closed since: it never starts in this one.
      if (run && run.transcript.opening !== this.opening) {
        this.cancelWaiting(run, 'The project was closed before this request started.', true);
        continue;
      }
      const launch = this.launches.get(id);
      this.launches.delete(id);
      try {
        launch?.();
      } catch (e) {
        // One that could not start never keeps the others from starting.
        console.error('AI request could not start', e);
      }
    }
    for (const { id, position } of plan.waiting) {
      const run = this.runs.get(id);
      if (!run || run.dispatched || run.position === position) continue;
      run.position = position;
      try {
        this.setStatus(run, 'queued');
      } catch (e) {
        // Where it stands is told again as it moves up; it waits all the same.
        console.error('AI request place could not be told', e);
      }
    }
  }

  /**
   * End request `run`, still waiting its turn (#5169), before it starts: its turn says why (`summary`) and is saved,
   * and the requests after it move up. `failed`: it could not start (its project closed); otherwise it was cancelled.
   * Nothing it would have held is let go, as it held nothing. Once only.
   */
  private cancelWaiting(run: ActiveRun, summary: string, failed = false) {
    if (run.dispatched || !this.launches.delete(run.id)) return;
    const status: RunStatus = failed ? 'failed' : 'cancelled';
    run.steerable = false;
    run.message.result = { status, summary, changes: [], validation: [], canUndo: false };
    if (run.message.model) run.message.model.unanswered = true;
    // Ended before anything is told of it, so a listener that throws never leaves it in the registry, or its end unsettled.
    if (this.runs.get(run.id) === run) this.runs.delete(run.id);
    // A variation's draft, and anything prepared of it, go with it (#5176).
    const disposed = run.dispose?.().catch(() => undefined);
    const saved = this.queueSave(run.transcript);
    void Promise.allSettled([saved, disposed]).then(() => run.finish?.());
    // Told after: one listener that throws keeps neither the rest from hearing nor the next waiting from going.
    const tell = (what: () => void) => {
      try {
        what();
      } catch (e) {
        console.error('AI request end could not be told', e);
      }
    };
    tell(() => run.learn?.({ type: 'stop' }));
    tell(() => this.setStatus(run, status));
    tell(() => this.emitMessage(run, run.message));
    tell(() => run.learn?.({ type: 'outcome', status, message: run.message }));
    tell(() => this.deps.onBusyChange(this.runs.size > 0));
    this.pump();
  }

  /**
   * Admit a save of the author's held edit while request `runId` waits for their answer (#1281), or null when it does
   * not: it is working, stopping, or asking the app's own question about where forms send. The answer waits for every
   * save admitted before it, so the model hears of each: `done` says what one changed, or null when nothing was saved.
   */
  admitSave(runId: string): { done: (edit: AuthorSave | null) => void } | null {
    const run = this.runs.get(runId);
    if (!run || !this.saveable(run)) return null;
    return this.admitted(run);
  }

  /**
   * Admit an image the author is adding as their answer to question `questionId` of request `runId` (#1968), or null
   * when that question is not the one waiting: answered, replaced by another, stopped, or one a picture never answers
   * (about scope or where forms send). Never for a live-session guest's request, whose model the host's library would
   * reach. `edit` says the image is saved beside the request, as a held edit is; otherwise (an Ask, or an edit request
   * that let the project go with a History step) it is an ordinary import.
   */
  admitAnswerImage(runId: string, questionId: string): { edit: boolean; done: () => void } | null {
    const run = this.runs.get(runId);
    const pending = run ? run.pendingQuestion : null;
    // Nor a variation's (#5176): an image added now goes into the site's Assets, which its draft never sees.
    if (
      !run ||
      !pending ||
      pending.id !== questionId ||
      run.delegation ||
      run.target === 'draft' ||
      run.status !== 'awaiting-input' ||
      run.abort.signal.aborted
    )
      return null;
    const q = run.message.questions?.find((x) => x.id === questionId);
    if (!q || q.widen || q.formRouting) return null;
    const edit = this.saveable(run);
    const admitted = this.admitted(run);
    return { edit, done: () => admitted.done(null) };
  }

  /** Hold the answer to `run`'s waiting question until the save admitted now is done. */
  private admitted(run: ActiveRun): { done: (edit: AuthorSave | null) => void } {
    const pending = run.pendingQuestion!;
    let finish!: () => void;
    const finished = new Promise<void>((r) => (finish = r));
    pending.saving.add(finished);
    let settled = false;
    return {
      done: (edit) => {
        if (settled) return;
        settled = true;
        if (edit) pending.edits.push(edit);
        pending.saving.delete(finished);
        finish();
      }
    };
  }

  /**
   * `conversationId` is the conversation the message was written in; it is sent only if that one is still open.
   * `delegation`: the request is a live-session collaborator's (RunDelegation), made by the host's main process alone.
   */
  async send(
    text: string,
    context: ChatContext,
    conversationId?: string,
    recipient?: unknown,
    delegation?: RunDelegation,
    variation?: { conv: Conversation; startupBrief?: SharedStartupBrief }
  ): Promise<{ ok: boolean; runId?: string; message?: string }> {
    // What a stop or a close turns away: a request still being admitted when either comes is never admitted after it.
    const generation = this.generation;
    const opening = this.opening;
    // The designs put on the site so far (#5170): one put there while this is checked was not what it was written for.
    const designs = this.deps.session()?.checkouts;
    // One being put there as this is sent goes first: the request is checked against what it leaves.
    if (this.switchingNow) await this.switched();
    // A collaborator's request goes now or not at all (#5169): their session follows one request of theirs at a time.
    const idle = { ok: false, message: 'The AI is already working on a request.' };
    if (delegation && this.runs.size) return idle;
    // Each conversation takes one request at a time: the next one there is the editor's to queue behind it.
    const working = { ok: false, message: 'The AI is already working on a request in this conversation.' };
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    const clearing = { ok: false, message: 'The conversation history is being cleared. Send your message again in a moment.' };
    if (this.clearing) return clearing;
    const compacting = { ok: false, message: 'The conversation is being compacted. Send your message again in a moment.' };
    if (this.compacting) return compacting;
    const session = this.deps.session();
    if (!session) return { ok: false, message: 'Open a project first.' };
    // A project another app is editing can still be asked about: a question writes nothing. A newer format is
    // not read reliably here, so it takes no requests at all.
    if (session.readOnly && !(context?.mode === 'ask' && session.readOnly.canUnlock))
      return { ok: false, message: session.readOnly.reason };
    if (!variation && !this.conversation) {
      await this.loadConversations();
      // Checked again: a request or a clear may have started while the list was loading.
      if (delegation && this.runs.size) return idle;
      if (this.clearing) return clearing;
      if (this.compacting) return compacting;
    }
    // A variation's request (#5176) goes in its own conversation, which is not the open one.
    const conv = variation?.conv ?? this.conversation!;
    /** The conversation it is sent in is still where it goes: the open one, or a variation's, not deleted since. */
    const here = () => (variation ? !this.goneNow(conv.id) && this.opening === opening : this.conversation === conv);
    if (conversationId !== undefined && conv.id !== conversationId)
      return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
    if (this.runIn(conv.id, false)) return working;
    // A variation whose request Try variations is still sending is that request's to start (#5176).
    if (!variation && this.variationsSending.has(conv.id)) return working;
    // A collaborator's request is an edit of the page, the selection or the whole site it sent, or a question about the
    // page or selection, which has no scope, and goes to whichever model the host's Settings choose: it names no model,
    // component, post, layout or images of its own.
    const delegatedShape =
      context?.mode === 'ask' ? context.scope === undefined : context?.mode === 'edit' && CHAT_EDIT_SCOPES.includes(context.scope as never);
    if (
      delegation &&
      (!delegatedShape ||
        recipient !== undefined ||
        context.component ||
        context.post ||
        context.template ||
        context.task ||
        context.assetIds?.length ||
        context.screenshots !== undefined ||
        context.pins !== undefined ||
        context.mentions !== undefined ||
        context.copiedComponent !== undefined)
    )
      return { ok: false, message: 'That request could not be read.' };
    // The message comes from the renderer: one that cannot be read never joins the conversation (nor starts a run that
    // could not name what it may change).
    if (
      typeof text !== 'string' ||
      !context ||
      typeof context !== 'object' ||
      Array.isArray(context) ||
      !readableSelection(context.selection) ||
      !readableComponent(context.component)
    )
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // A chosen scope is one the composer offers an edit on a page: a selection request has its selection, a page or
    // site request has none, and a page request is about a page the project still has (never another in its place).
    // An element chosen on a page is that page's own, or the shared header's or footer's: never another page, nor a
    // component's design (which is edited everywhere, with its own context). The whole site may also be chosen with a
    // post, a layout or a component's design open (#1961): it is then what "this" means, and nothing is selected.
    if (context.scope !== undefined) {
      const scope = context.scope as unknown;
      const selected = context.selection?.owner;
      if (
        !CHAT_EDIT_SCOPES.includes(scope as never) ||
        (context.component && (scope !== 'site' || context.selection)) ||
        (context.mode !== undefined && context.mode !== 'edit') ||
        (scope === 'selection') !== !!context.selection ||
        typeof context.pageId !== 'string' ||
        typeof context.pageTitle !== 'string' ||
        (selected && !(selected.kind === 'shell' || (selected.kind === 'page' && selected.id === context.pageId)))
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (scope === 'page' && !Object.hasOwn(session.state.pages, context.pageId))
        return {
          ok: false,
          message: `${context.pageTitle || 'That page'} is no longer in the site. Choose what to change, then send again.`
        };
    }
    // A request about a component edited everywhere names a component design the project still has, and anything
    // selected with it is one of that design's own nodes: the run is limited to what the author saw.
    if (context.component) {
      const def = Object.hasOwn(session.state.components, context.component.id)
        ? session.state.components[context.component.id]
        : undefined;
      // Only a project's own copy: a theme's original is changed through the copy "Edit everywhere" makes. A project
      // code component open in Component Studio is edited through its source, as a whole (#1410).
      const code = def?.kind === 'code' && def.owner === 'project';
      if (!code && (def?.kind !== 'managed' || def.owner !== 'project' || !def.tree))
        return {
          ok: false,
          message: `${context.component.name || 'That component'} is no longer in the site. Choose what to change, then send again.`
        };
      if (code && context.selection) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      // Its source changes only with Developer mode: an edit (a Continue or Try again too) waits for it to be on. A
      // collaborator never sends a component, and a question changes nothing.
      if (code && context.mode !== 'ask' && !((await this.deps.codeEnabled?.()) ?? true))
        return { ok: false, message: codeModeOff(def!.name) };
      // Checked again, as after loading the conversations: something may have started or changed while the setting was read.
      if (code && this.runIn(conv.id, false)) return working;
      if (code && delegation && this.runs.size) return idle;
      if (code && this.clearing) return clearing;
      if (code && this.closing) return { ok: false, message: 'The project is closing.' };
      if (code && !codeDesignIn(session.state, context.component.id))
        return {
          ok: false,
          message: `${context.component.name || 'That component'} is no longer in the site. Choose what to change, then send again.`
        };
      if (code && (!here() || this.deps.session() !== session))
        return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
      if (context.selection && (context.selection.owner.kind !== 'component' || context.selection.owner.id !== def.id))
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (context.selection && !Object.hasOwn(def!.tree!.nodes, context.selection.instancePath[0] ?? context.selection.nodeId))
        return {
          ok: false,
          message: `${context.selectionLabel || 'The selected element'} is no longer in ${def.name}. Choose what to change, then send again.`
        };
    }
    // Layers selected together (#2064) are whole layers beside the selection, in one list of its page or design, as the
    // author saw them: one gone or moved since is not guessed past, as it would change what the request is about.
    if (context.additionalSelections !== undefined) {
      // Bound to what the request is about: the component edited everywhere, or the request's own page.
      const owner = context.selection?.owner;
      const bound = context.component
        ? owner?.kind === 'component' && owner.id === context.component.id
        : owner?.kind === 'page' && owner.id === context.pageId;
      const problem =
        (context.scope !== undefined && context.scope !== 'selection') || !bound
          ? 'unreadable'
          : selectionGroupProblem(session.state, context.selection, context.additionalSelections);
      if (problem === 'unreadable') return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (problem === 'gone')
        return { ok: false, message: 'Some of the selected layers are no longer where they were. Choose what to change, then send again.' };
    }
    // A request about a post names it alone: the post the author had open, which its collection still has. It carries no
    // selection, component or scope, so nothing on the page under the writer can be taken for its target.
    if (context.post !== undefined) {
      const post = context.post as unknown as Record<string, unknown> | null;
      if (
        !post ||
        typeof post !== 'object' ||
        Array.isArray(post) ||
        typeof post.collectionId !== 'string' ||
        typeof post.entryId !== 'string' ||
        typeof post.title !== 'string' ||
        (post.noun !== undefined && typeof post.noun !== 'string') ||
        context.component ||
        context.selection ||
        (context.scope !== undefined && context.scope !== 'site')
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (!liveEntry(session.state, post.collectionId, post.entryId)) {
        const noun = postEntryNoun(post, session.state);
        const label = entryLabel(post.title, noun);
        return {
          ok: false,
          message: `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site. Open ${withArticle(inSentence(noun))}, then send again.`
        };
      }
    }
    // A request about a collection's layout names it alone: the layout open on the canvas, which its collection still
    // has. It carries no selection, component, post or scope, so the page behind it is never its target.
    if (context.template !== undefined) {
      const t = context.template as unknown as Record<string, unknown> | null;
      if (
        !t ||
        typeof t !== 'object' ||
        Array.isArray(t) ||
        typeof t.collectionId !== 'string' ||
        typeof t.name !== 'string' ||
        (t.archive !== undefined && t.archive !== true) ||
        (t.entryId !== undefined && typeof t.entryId !== 'string') ||
        context.component ||
        context.selection ||
        context.post ||
        (context.scope !== undefined && context.scope !== 'site')
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      const owner = { kind: t.archive ? ('archive' as const) : ('template' as const), id: t.collectionId };
      if (!liveLayout(session.state, owner)) {
        const label = layoutLabel(session.state, owner);
        return {
          ok: false,
          message: `${label[0].toUpperCase()}${label.slice(1)} is no longer in the site. Open it again, or a page, then send again.`
        };
      }
    }
    // A ready-made listing uses the collection's settings. It names no ordinary page, selection or editable layout.
    if (context.listing !== undefined) {
      const listing = context.listing;
      if (
        !listing ||
        typeof listing.collectionId !== 'string' ||
        typeof listing.name !== 'string' ||
        context.component ||
        context.selection ||
        context.post ||
        context.template ||
        context.seo ||
        context.task ||
        (context.mode === 'ask' ? context.scope !== undefined : context.scope !== 'site')
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (!linkableIndexes(session.state).some((index) => index.id === listing.collectionId))
        return { ok: false, message: `The ${listing.name} index is no longer on the site. Choose a page, then send again.` };
    }
    // A request from the SEO view's Overview or an archive (#1962) reaches the whole site, or is a question: it carries no
    // selection, component, post or layout, and an archive is one the website still publishes.
    if (context.seo !== undefined) {
      const v = context.seo as unknown as Record<string, unknown> | null;
      const term = v?.term as Record<string, unknown> | undefined;
      const readable =
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        (v.view === 'overview' ||
          (v.view === 'archive' &&
            typeof v.collectionId === 'string' &&
            typeof v.title === 'string' &&
            (term === undefined ||
              (!!term && typeof term === 'object' && isArchiveGrouping(term.taxonomy) && typeof term.id === 'string'))));
      if (
        !readable ||
        context.component ||
        context.selection ||
        context.post ||
        context.template ||
        context.task ||
        (context.mode === 'ask' ? context.scope !== undefined : context.scope !== 'site')
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (v.view === 'archive' && !seoArchive(session.state, v.collectionId as string, term as ArchiveTerm | undefined))
        return {
          ok: false,
          message: `${(v.title as string) || 'That archive'} is no longer on the site. Choose something in the SEO list, then send again.`
        };
    }
    // Make it my own (#3478): an edit that names one theme code component to rebuild as a design of the author's own,
    // and nothing else (no selection, component, post, layout, archive or scope). One that can't be made their own is
    // refused with its reason before the request joins the conversation, so no model is asked.
    if (context.task !== undefined && context.task !== 'component' && context.task !== 'rebuild')
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (context.task === 'rebuild' || context.rebuild !== undefined) {
      const r = context.rebuild as unknown as Record<string, unknown> | null | undefined;
      if (
        context.task !== 'rebuild' ||
        !r ||
        typeof r !== 'object' ||
        Array.isArray(r) ||
        typeof r.definitionId !== 'string' ||
        typeof r.name !== 'string' ||
        (context.mode !== undefined && context.mode !== 'edit') ||
        context.selection ||
        context.additionalSelections !== undefined ||
        context.component ||
        context.post ||
        context.template ||
        context.seo ||
        context.scope !== undefined
      )
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      const source = themeDefinition(session.state, r.definitionId);
      if (!source)
        return {
          ok: false,
          message: `${r.name ? `“${r.name}”` : 'That component'} is no longer in the site or its theme, so it can’t be made your own.`
        };
      const refused = rebuildRefusal(source);
      if (refused) return { ok: false, message: refused };
      if (contentModeOn(session.state))
        return {
          ok: false,
          message:
            'Content mode is on: the site’s design is protected, so no component can be made your own. The site’s owner can unlock design editing first.'
        };
    }
    // The items the message names with `@` (#1999): read as IDs alone, and told to the AI as the project has them when it
    // runs. One that is gone by then is said to be removed, never refused: the words still say what the author meant.
    const mentions = readMentions(context.mentions);
    if (mentions === null) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // Code added from the code editor (#4545) is carried in the words, within what such a message holds: a longer one is
    // refused whole, never cut.
    if (text.length > MAX_CODE_DRAFT_CHARS && mentionSpans(text).some((x) => x.mention.kind === 'code'))
      return {
        ok: false,
        message: `A message with code from the code editor can be up to ${MAX_CODE_DRAFT_CHARS.toLocaleString('en-US')} characters. Remove some code and send again.`
      };
    // The copied component the author attached (#3476): read as its ID alone, and told to the AI as the project has it
    // when it runs (one deleted by then is said to be removed). Only ever what the author attached, never the clipboard.
    const copiedComponent = readCopiedComponent(context.copiedComponent);
    if (copiedComponent === null) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // The model the message was written for, as the composer named it; one that cannot be read is not guessed at.
    const intended = recipient === undefined ? null : readRecipient(recipient, { allowOnDevice: !delegation });
    if (recipient !== undefined && !intended) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // Attached images are checked against the project as it is now, before the request joins the conversation.
    const attached = attachedImages(session.state, context.assetIds);
    if ('error' in attached) return { ok: false, message: attached.error };
    // So are its text files (#1925): each a whole, readable text file, within what a message carries.
    const texts = checkTextFiles(context.textFiles);
    if ('error' in texts) return { ok: false, message: texts.error };
    // And its comment pins (#4547), sent together from the canvas: each one the editor dropped, an edit of the page it
    // was sent from (or its shared header or footer), with its crop among the message's screenshots and its images among
    // those attached. A Send brings one crop for each pin, so such a message carries more screenshots than one written.
    const pins = context.pins === undefined ? undefined : readSentPins(context.pins);
    if (pins === null || (pins && !pinsBelong(pins, context, attached.images)))
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // And its canvas screenshots (#4538): each one the editor captured, at most as many as a message carries. Their
    // pictures are read from the project's private folder when the run starts.
    const screenshots = readScreenshots(context.screenshots, pins ? MAX_PIN_BATCH : MAX_CHAT_SCREENSHOTS);
    if (context.screenshots !== undefined && (!Array.isArray(context.screenshots) || screenshots.length !== context.screenshots.length))
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    // Each pin's crop is one of them.
    if (pins?.some((p) => p.screenshotId !== undefined && !screenshots.some((x) => x.id === p.screenshotId)))
      return { ok: false, message: 'Your message could not be read. Try sending it again.' };
    const runId = newId('run');
    // The request keeps the IDs it was checked with, so "Continue" and "Edit and try again" carry the same images.
    const stored = structuredClone(context);
    if (attached.images.length) stored.assetIds = attached.images.map((i) => i.assetId);
    else delete stored.assetIds;
    // And the files as checked: their text is kept with the request alone, in the project's private conversation.
    if (texts.files.length) stored.textFiles = texts.files;
    else delete stored.textFiles;
    if (screenshots.length) stored.screenshots = screenshots;
    else delete stored.screenshots;
    if (pins) stored.pins = pins;
    else delete stored.pins;
    if (mentions?.length) stored.mentions = mentions;
    else delete stored.mentions;
    if (copiedComponent) stored.copiedComponent = copiedComponent;
    else delete stored.copiedComponent;
    const userMsg: ChatMessage = {
      id: newId('m'),
      role: 'user',
      text: text.trim(),
      time: new Date().toISOString(),
      context: stored,
      ...(attached.images.length ? { images: attached.images } : {})
    };
    const assistant: ChatMessage = { id: newId('m'), role: 'assistant', text: '', time: new Date().toISOString(), runId, activities: [] };
    // A collaborator's turn says whose it is, in the host's conversation and on the guest's (#769).
    if (delegation) userMsg.guest = assistant.guest = { name: delegation.guestName, id: delegation.grantId };
    // The conversation before this request: its older messages as the stored summary, extended by any that have
    // left the replayed window since (built once for a conversation that has none), and the recent ones in full.
    // A collaborator's request hears only its own earlier turns, never the author's (nor their summary), which it could
    // otherwise ask the model to repeat.
    // Nor does the author's request hear a guest's turns: a guest's words are never replayed as the author's own, to a
    // run with the author's reach.
    // A compaction started while this request was being checked is saved, or put back, before any request goes (#4543).
    if (this.compacting) return compacting;
    const earlier = delegation ? conv.messages.filter((m) => m.guest?.id === delegation.grantId) : conv.messages.filter((m) => !m.guest);
    // The turns this request is sent after: another admitted in this conversation meanwhile would be missing from it.
    const turns = conv.messages.length;
    // The author's compactions (#4543) start the replayed window later; a collaborator's requests have none of their own.
    const replay = delegation ? { summary: null, start: replayStart(earlier) } : planReplay(earlier, conv.earlierSummary, conv.compactions);
    if (!delegation) {
      if (replay.summary) conv.earlierSummary = replay.summary;
      else delete conv.earlierSummary;
    }
    // The request a "continue" carries on with, read from the whole conversation: a long run of "continue"
    // messages can push it out of the history the model sees.
    // A saved request whose text cannot be read is not one to carry on with.
    const prior = [...earlier].reverse().find((m) => m.role === 'user' && typeof m.text === 'string' && !CONTINUE.test(m.text));
    const request = prior?.text;
    // A Create component request goes on building a component, however many times it is told to continue.
    const requestTask = prior?.context?.task === 'component' ? ('component' as const) : undefined;
    // A typed "continue" that attached no screenshots and carries an unfinished turn on (as the run decides: an edit,
    // after a turn `canCarryOn`) brings that turn's request's screenshots (#4538), as the result card's Continue sends
    // them again: the model sees them once more, and routing sends it where they can be seen. Anything else that says
    // "continue" is a request of its own, with what it attached.
    if (!delegation && !screenshots.length && !pins && context.mode !== 'ask' && CONTINUE.test(userMsg.text)) {
      const turnAt = earlier.findLastIndex((m) => m.role === 'assistant');
      const asked = turnAt > 0 ? earlier[turnAt - 1] : undefined;
      if (asked?.role === 'user' && canCarryOn(turnState(earlier[turnAt], session.historyInfo()))) {
        // And its comment pins (#4547), whose crops those are, when this "continue" is an edit of the page they are on:
        // told to continue on another page, or with an element selected, it carries none of them, nor their crops. The
        // images a pin names go with it only as far as this request attached them.
        const kept = new Set(attached.images.map((i) => i.assetId));
        const carriedPins = messagePins(asked).map(({ assetIds, ...p }) => {
          const still = (assetIds ?? []).filter((id) => kept.has(id));
          return still.length ? { ...p, assetIds: still } : p;
        });
        if (!carriedPins.length || (asked.context?.pageId === context.pageId && pinsBelong(carriedPins, context, attached.images))) {
          const carried = messageScreenshots(asked);
          if (carried.length) stored.screenshots = carried;
          if (carriedPins.length) stored.pins = carriedPins;
        }
      }
    }
    // Make it my own (#3478) is never carried on: told to continue, it would run as an ordinary request with its words.
    // Nor is "continue" sent as a Make it my own request itself (an old card's Continue): it would start a second design.
    const rebuiltPrior =
      context.task === 'rebuild'
        ? context.rebuild
        : prior?.context?.task === 'rebuild' && !context.task
          ? prior.context.rebuild
          : undefined;
    if (CONTINUE.test(text) && rebuiltPrior)
      return {
        ok: false,
        message: `Make it my own isn’t continued. Say what you want changed in your own words, or choose Make it my own on “${typeof rebuiltPrior.name === 'string' ? rebuiltPrior.name : 'the theme component'}” again.`
      };
    // Where the request goes, read before it is admitted (#5169): what it holds as it runs, and so when it may start,
    // depends on it. A chat that routes automatically (#3866) goes to the tier routing chooses for it now, and hands on
    // only as that route says. Without a route (a collaborator's request, no tiers to choose from, or the tiers could not
    // be read) it goes to the free tier the composer showed, never to whatever model Settings name. A request that names
    // no model goes to the one Settings name now, bound so that it never goes to another once it starts.
    const mode: ChatMode = context.mode === 'ask' ? 'ask' : 'edit';
    const routed = !!intended?.routed && !delegation && !!this.deps.routes;
    const named = !intended ? null : intended.routed ? { provider: intended.provider, model: intended.model } : intended;
    // A request whose turn here has its result is still letting go of what it held: the next one goes in once it has
    // (a follow-up the editor sends as soon as it hears the result), so it never refuses a thread that is done.
    const ending = this.openingRuns().find((r) => r.transcript.conv.id === conv.id);
    if (ending) await ending.ended;
    const planned = routed ? await this.planRoute(session, mode, userMsg, earlier, conv.id) : null;
    // Offline with no model on this computer to take it (#5178): nothing can, so it is never sent to the free tier.
    if (planned === 'offline') return { ok: false, message: OFFLINE_UNROUTED };
    const route = planned;
    const bound = named ?? (routed || !this.deps.defaultRecipient ? null : await this.deps.defaultRecipient().catch(() => null));
    // A request bound to a model over the network is not sent while the computer is offline (#5178), routed or not:
    // refused before it is admitted, it stays where the author sent it from.
    const destination = route ? route.start.recipient : bound;
    if (destination && destination.provider !== 'local' && this.deps.offline?.())
      return { ok: false, message: route ? OFFLINE_UNROUTED : OFFLINE_REMOTE };
    // Checked again once it is read: the project, the open conversation or a stop may have moved on meanwhile, and a
    // request admitted now goes in without another wait.
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    if (this.clearing) return clearing;
    if (this.compacting) return compacting;
    if (this.generation !== generation)
      return { ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' };
    if (this.deps.session() !== session || this.opening !== opening || !here())
      return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
    if (this.runIn(conv.id) || conv.messages.length !== turns) return working;
    if (delegation && this.runs.size) return idle;
    // A routed request holds this computer's model if any tier it may go to runs there.
    const lane: RunLane = route
      ? [route.start, route.escalate].some((t) => !!t && laneOf(t.recipient) === 'local')
        ? 'local'
        : 'hosted'
      : // A request Settings could not name a model for may go anywhere once it starts, this computer's model too.
        !bound && !named && !routed && this.deps.defaultRecipient
        ? 'local'
        : laneOf(bound);
    // Named by its first request with words in it, unless the author has named it.
    const titled = conv.named || conv.messages.some((m) => m.role === 'user' && typeof m.text === 'string' && m.text.trim());
    // A request works on the design of the conversation it is sent in (#5170): one open to be read while another's
    // design held the site, or a new one whose first request this is, has the site first, once the request is known to
    // be one that can go. A collaborator's never gives the site another design. While a request in another conversation
    // is going, which holds the site's design, it is sent as it is (#5169): its own design is put there as it starts.
    // A new conversation given the site for this request (nothing to put there: it takes it as it is) gives it back to
    // the one it was taken from if the request is not sent after all, as it then has nothing in it.
    let handBack = (r: { ok: boolean; message: string }) => r;
    const elsewhere = !!session.branchNow && session.branchNow() !== conv.id && this.goingBeside(conv.id);
    // A collaborator's question is about the preview they see, whichever conversation the host has open.
    const asIs = !!delegation && mode === 'ask';
    // An edit of a conversation whose design is not on the site works on a draft of that design (#5176), never the
    // site: a variation's always, and the author's own in a conversation with a design of its own, opened to be read
    // while the site holds another's, whether or not another request is going. Anything a draft can't hold (a
    // component's design, a post, a layout) has its design put on the site as it did, and so does a request with a
    // selection: what is selected on the canvas belongs to the design the site shows.
    const draft =
      !!this.deps.variation &&
      mode === 'edit' &&
      !delegation &&
      draftable(context) &&
      (!!variation || (!!session.branchNow && session.branchNow() !== conv.id && !!session.branchHead?.(conv.id) && !context.selection));
    if (variation && !draft) return { ok: false, message: 'That request can’t be tried as a variation.' };
    if (session.branchNow && session.branchNow() !== conv.id && !elsewhere && !asIs && !draft) {
      const unloaded = await this.designFor(conv, session, !!delegation, context?.mode === 'ask');
      if (unloaded) return { ok: false, message: unloaded };
      handBack = (r) => {
        if (!conv.messages.length) void session.giveBack?.(conv.id).catch(() => undefined);
        return r;
      };
      // Checked again: a request, a clear, a stop or a switch may have come while it waited its turn.
      if (this.runIn(conv.id) || conv.messages.length !== turns) return handBack(working);
      if (delegation && this.runs.size) return handBack(idle);
      if (this.generation !== generation)
        return handBack({ ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' });
      if (this.closing) return handBack({ ok: false, message: 'The project is closing.' });
      if (this.clearing) return handBack(clearing);
      if (this.compacting) return handBack(compacting);
      if (this.conversation !== conv || this.deps.session() !== session)
        return handBack({
          ok: false,
          message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
        });
    }
    // Where its steps reach the project and its preview, bound now (#5167): never whichever project is open at a step.
    // A draft's (#5176) is a draft of its conversation's design, with its own preview, let go of once the request ends.
    let host: RunHost | null;
    let dispose: (() => Promise<void>) | undefined;
    if (draft) {
      const made = await this.deps.variation!(session, conv.id).catch((e: unknown) => ({
        error: e instanceof Error ? e.message : String(e)
      }));
      if ('error' in made) return { ok: false, message: made.error };
      host = made.host;
      // Let go of once, however many ways the request ends (cancelled waiting, its end, a refusal now).
      let disposing: Promise<void> | null = null;
      dispose = () => (disposing ??= made.dispose());
      // Checked again once it is made: the project, the conversation or a stop may have moved on meanwhile.
      const moved = this.closing
        ? 'The project is closing.'
        : this.clearing
          ? clearing.message
          : this.compacting
            ? compacting.message
            : this.generation !== generation
              ? 'The AI was stopped, so your message was not sent. It is still in the message box.'
              : this.deps.session() !== session || this.opening !== opening || !here()
                ? 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
                : this.runIn(conv.id) || conv.messages.length !== turns
                  ? working.message
                  : null;
      // A page asked about is one the draft has: its conversation's design may have none by that ID.
      const missing =
        !moved && context.scope === 'page' && !Object.hasOwn(host.session.state.pages, context.pageId)
          ? `${context.pageTitle || 'That page'} isn’t in this conversation’s design. Choose a page it has, then send again.`
          : null;
      if (moved || missing) {
        await dispose().catch(() => undefined);
        return { ok: false, message: (moved ?? missing)! };
      }
    } else host = this.hostFor(session);
    if (!host)
      return handBack({ ok: false, message: 'The project changed, so your message was not sent. It is still in the message box.' });
    // Checked in the same moment the request is installed: a design put on the site since it was sent (another's
    // opened, or an Undo across a switch) is not what an edit, or a collaborator's question about their preview, was
    // written for. The author's question is about the site as it is.
    if (!draft && (mode === 'edit' || delegation) && session.checkouts !== designs)
      return handBack({
        ok: false,
        message: 'The site’s design changed while your message was being sent, so it was not sent: check it still fits, then send it again.'
      });
    // The last moment the request can be turned away: from here it is the collaborator's run, with nothing awaited
    // between taking it and installing it, so nothing the host decides meanwhile can slip past.
    const refusal = delegation?.accept(runId);
    if (refusal) return handBack({ ok: false, message: refusal });
    // What the author told the startup chat (#5341) goes with their first request admitted from here, once: never a
    // collaborator's. The variations of one Try variations share it, taken as the first of them is admitted.
    const startupBrief = delegation ? null : this.takeStartupBrief(session, variation?.startupBrief);
    // Sent in, it is the conversation whose design the site holds, whichever was shown as the project opened.
    if (!elsewhere && !asIs && !draft) this.knownOwner(conv);
    conv.messages.push(userMsg, assistant);
    if (!titled && text.trim()) conv.title = autoTitle(plainMentions(text));
    const transcript: RunTranscript = {
      opening: this.opening,
      session,
      dir: session.local('sessions', 'chat'),
      conv,
      deleted: this.deleted,
      names: this.names
    };
    const recorder = this.deps.learning?.() ?? null;
    const learned = conv.id;
    const learn = recorder
      ? (record: ChatRecord) => {
          try {
            recorder.record(learned, { ...withoutPictures(record), runId, ...(userMsg.guest ? { guest: userMsg.guest } : {}) });
          } catch {
            // Recording never reaches the run.
          }
        }
      : null;
    let ended!: () => void;
    const active: ActiveRun = {
      id: runId,
      host,
      sentText: null,
      ended: new Promise<void>((r) => (ended = r)),
      delegation: delegation ?? null,
      mode,
      abort: new AbortController(),
      // Until it starts, which is at once when nothing it needs is held (see pump).
      status: 'queued',
      pendingQuestion: null,
      steerable: true,
      authorEdits: [],
      message: assistant,
      conversationId: conv.id,
      designs,
      ...(elsewhere && !draft ? { designLater: true } : {}),
      // A draft's is checked as it starts against the draft, as one that waited its turn is against the site.
      ...(draft ? { target: 'draft' as const, dispose, waited: true } : {}),
      reached: false,
      recipient: bound,
      routed,
      route,
      transcript,
      learn,
      teacher: learn ? (recorder?.teacher ?? null) : null,
      dispatched: false,
      lane,
      seq: this.admissions++,
      prefix: [...earlier.map((m) => m.id), userMsg.id, assistant.id],
      ...(startupBrief ? { startupBrief } : {}),
      finish: () => ended()
    };
    // What an edit is limited to, as the project is now: one that waits its turn checks it again as it starts.
    const authority = mode === 'edit' ? requestAuthority(stored, host.session.state) : null;
    if (authority?.kind === 'selection') active.selected = { part: !!authority.part };
    learn?.({ type: 'user', mode: active.mode, project: session.dir, message: userMsg });
    this.runs.set(runId, active);
    this.launches.set(runId, () => {
      try {
        this.dispatch(active);
      } finally {
        // Its end is installed whatever telling the editor it started does: it always ends, and lets go.
        this.carryOut(active, userMsg, assistant, earlier, replay.summary, replay.start, request, requestTask);
      }
    });
    try {
      this.deps.onBusyChange(true);
      // The first request with words names the conversation: the editor's header shows that name at once.
      this.emitMessage(active, userMsg, !titled && text.trim() ? conv.title : undefined);
      this.emitMessage(active, assistant);
    } catch (e) {
      // Admitted all the same: it starts, or waits its turn, whatever telling the editor did.
      console.error('AI request could not be told', e);
    }
    // It starts now if nothing it needs is held, and otherwise waits its turn, saying where it stands (#5169).
    this.pump();
    if (!active.dispatched) active.waited = true;
    return { ok: true, runId };
  }

  /**
   * Try variations (#5176): `count` variations (two or three) of request `text`, sent with `context` from the open
   * conversation `conversationId`, each tried in a conversation of its own, on a draft of the design that conversation
   * has now, while the site stays as it is. The request and a reply saying where the variations are join the
   * conversation it was asked in, whose design they start from (variationSeed, held until each is forked from it);
   * each variation is a fork of that reply, sent its own way to take the request (variationAsk) and admitted as any
   * request is, so hosted ones go at once, up to the variations' share at a time, and this computer's model takes them
   * one by one (run-scheduler). Resolves with the conversation the request was asked in as it is now, and each
   * variation's conversation and request; a variation that could not be sent is said in `message`.
   */
  async tryVariations(
    text: unknown,
    context: ChatContext,
    count: unknown,
    conversationId?: string,
    recipient?: unknown
  ): Promise<{
    ok: boolean;
    message?: string;
    conversation?: Conversation;
    variations?: Array<{ conversationId: string; runId?: string }>;
  }> {
    const opening = this.opening;
    const generation = this.generation;
    const clears = this.clears;
    if (this.switchingNow) await this.switched();
    const unreadable = { ok: false, message: 'Your message could not be read. Try sending it again.' };
    if (count !== 2 && count !== 3) return unreadable;
    if (typeof text !== 'string' || !context || typeof context !== 'object' || Array.isArray(context)) return unreadable;
    if (!text.trim()) return { ok: false, message: 'Say what to try first, then choose Try variations.' };
    const session = this.deps.session();
    if (!session) return { ok: false, message: 'Open a project first.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    if (!this.deps.variation || !session.variationSeed || !session.branchNow)
      return { ok: false, message: 'Variations can’t be tried in this project.' };
    if (!draftable(context))
      return {
        ok: false,
        message: 'Variations are tried on a page, an element of it or the whole site. Choose one of those, then try again.'
      };
    // Each variation's run reads its pictures from its own conversation: a message's screenshots and pins stay with it.
    if (context.screenshots?.length || context.pins?.length)
      return { ok: false, message: 'Variations can’t be tried with screenshots or comment pins attached. Remove them, then try again.' };
    if (!this.conversation) await this.loadConversations();
    const parent = this.conversation;
    const notOpen = {
      ok: false as const,
      message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
    };
    const working = { ok: false as const, message: 'The AI is already working on a request in this conversation.' };
    const moved = (): { ok: false; message: string } | null =>
      this.closing
        ? { ok: false, message: 'The project is closing.' }
        : this.clearing
          ? { ok: false, message: 'The conversation history is being cleared. Send your message again in a moment.' }
          : this.compacting
            ? { ok: false, message: 'The conversation is being compacted. Send your message again in a moment.' }
            : this.generation !== generation
              ? { ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' }
              : this.deps.session() !== session || this.opening !== opening || this.conversation !== parent
                ? notOpen
                : parent && this.runIn(parent.id)
                  ? working
                  : null;
    if (!parent || (conversationId !== undefined && parent.id !== conversationId)) return notOpen;
    const before = moved();
    if (before) return before;
    // Its design: on the site, or its own while another's request holds the site. A conversation with neither (one
    // nothing was sent in yet) takes the site as it is first, as a request sent in it would.
    if (session.branchNow() !== parent.id && !session.branchHead?.(parent.id)) {
      if (this.goingBeside(parent.id))
        return {
          ok: false,
          message:
            'The AI is still working in another conversation, which holds the site, and this one has no design of its own yet. Try variations again once it finishes.'
        };
      const unloaded = await this.designFor(parent, session);
      if (unloaded) return { ok: false, message: unloaded };
      const after = moved();
      if (after) return after;
    }
    // What is selected on the canvas is part of the design the site shows: another conversation's, when this one's is
    // its own branch. Its variations would change whatever has that ID in their design.
    if (context.selection && session.branchNow() !== parent.id)
      return {
        ok: false,
        message:
          'What is selected belongs to the design on the site, not this conversation’s. Try variations of the page or the whole site.'
      };
    const runId = newId('run');
    let seed: ForkStart;
    try {
      seed = await session.variationSeed(parent.id, runId);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    const late = moved();
    if (late) {
      await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
      return late;
    }
    const titled = parent.named || parent.messages.some((m) => m.role === 'user' && typeof m.text === 'string' && m.text.trim());
    const time = new Date().toISOString();
    const asked: ChatMessage = { id: newId('m'), role: 'user', text: text.trim(), time, context: structuredClone(context) };
    const said = variationsReply(count);
    const reply: ChatMessage = {
      id: newId('m'),
      role: 'assistant',
      text: '',
      time,
      runId,
      result: { status: 'completed', summary: said, changes: [], validation: [], canUndo: false }
    };
    parent.messages.push(asked, reply);
    if (!titled) parent.title = autoTitle(plainMentions(text));
    const transcript: RunTranscript = {
      opening,
      session,
      dir: session.local('sessions', 'chat'),
      conv: parent,
      deleted: this.deleted,
      names: this.names
    };
    /** Whether the fan-out still goes on: never into a history cleared, a project closed or a Stop asked for since. */
    const going = () =>
      this.clears === clears &&
      !this.clearing &&
      !this.closing &&
      this.generation === generation &&
      this.opening === opening &&
      this.deps.session() === session;
    // Saved with the reply each variation is forked from before any is: a fork made once another conversation is
    // opened reads it from its file.
    await this.queueSave(transcript);
    const children: Conversation[] = [];
    let failed: string | null = null;
    try {
      for (let k = 1; k <= count; k++) {
        if (!going()) throw new Error('the project changed.');
        const made = await this.forkConversation(
          parent.id,
          { throughMessageId: reply.id, title: variationTitle(k, plainMentions(text)) },
          () => this.opening === opening,
          seed
        );
        // Its design is its branch's, kept in the project's History: the conversation's file names none. Being tried
        // from now, it opens to be read until its request is admitted, or turned away (draftingIn).
        const { designState: _designState, ...conv } = made;
        this.variationsSending.set(conv.id, conv);
        children.push(conv);
      }
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    } finally {
      if (children.length) session.unpinDesign?.(seed);
      else await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
    }
    const variations: Array<{ conversationId: string; runId?: string }> = [];
    const unsent: string[] = [];
    // The startup brief (#5341) goes with every variation of this request, or none: taken as the first is admitted.
    const startupBrief: SharedStartupBrief = { taken: false, brief: null };
    try {
      for (const [i, conv] of children.entries()) {
        // A Stop asked for during the fan-out stops the variations not sent yet too.
        const r = !going()
          ? { ok: false, message: 'The AI was stopped, so it was not sent.', runId: undefined }
          : await this.send(variationAsk(i + 1, children.length), structuredClone(context), undefined, recipient, undefined, {
              conv,
              startupBrief
            }).catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e), runId: undefined }));
        this.variationsSending.delete(conv.id);
        variations.push({ conversationId: conv.id, ...(r.runId ? { runId: r.runId } : {}) });
        if (!r.ok) unsent.push(`“${conv.title}” wasn’t started: ${r.message ?? 'it could not be sent.'}`);
      }
    } finally {
      for (const conv of children) this.variationsSending.delete(conv.id);
    }
    // The reply says what was tried: each variation whose request started.
    const started = variations.filter((v) => v.runId).length;
    if (!started)
      reply.result = {
        status: 'failed',
        summary: children.length
          ? `No variation could be started. ${unsent.join(' ')}`
          : `The variations could not be made: ${failed ?? 'the project changed.'}`,
        changes: [],
        validation: [],
        canUndo: false
      };
    else if (started < count) reply.result = { ...reply.result!, summary: variationsReply(started) };
    // A history cleared meanwhile took the conversation with it: saved now, it would come back.
    if (reply.result!.summary !== said && this.clears === clears && !this.clearing) await this.queueSave(transcript);
    const message = [
      failed && children.length ? `Only ${children.length} of ${count} variations could be made: ${failed}` : null,
      ...unsent
    ]
      .filter(Boolean)
      .join(' ');
    return {
      ok: started > 0,
      ...(message || !started ? { message: message || reply.result!.summary } : {}),
      conversation: structuredClone(parent),
      variations
    };
  }

  /**
   * Branch design directions (#5179): for each card `directionIds` of settled reply `messageId` in the open conversation
   * `conversationId`, the conversation branched for it. One made before and still there (its lineage names the reply and
   * the card) is given back as it is, never made again; each other is made now as a fork of that reply, named after its
   * direction, and sent the direction's brief as a variation is (#5176): on a draft of its own design, while the site
   * stays as it is. Every branch of one reply starts from one design: the one a direction branched from it before started
   * from, else the reply's as Fork from here takes it (directionSeed). One made but never sent its brief (stopped, or
   * turned away, as it was made) is sent it now rather than opened as it is. Calls for the same reply go one after
   * another, so a second click, or Compare all directions after Try this direction, finds the branches the first made.
   * `current` says whether the editor that asked still has this project open: once it doesn't, nothing more is made.
   * Resolves with every branch there is for the cards asked for; what could not be made or started is said in `message`.
   */
  async branchDirections(
    conversationId: unknown,
    messageId: unknown,
    directionIds: unknown,
    recipient?: unknown,
    current: () => boolean = () => true
  ): Promise<BranchDirectionsResult> {
    const opening = this.opening;
    const generation = this.generation;
    const clears = this.clears;
    if (this.switchingNow) await this.switched();
    const unreadable = { ok: false, message: 'Those design directions could not be read. Try again.' };
    if (typeof conversationId !== 'string' || typeof messageId !== 'string' || !Array.isArray(directionIds)) return unreadable;
    const ids = [...new Set(directionIds)];
    if (!ids.length || ids.length > MAX_DIRECTIONS || !ids.every((id): id is string => typeof id === 'string')) return unreadable;
    const session = this.deps.session();
    if (!session) return { ok: false, message: 'Open a project first.' };
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    if (!this.conversation) await this.loadConversations();
    const parent = this.conversation;
    const notOpen = { ok: false as const, message: 'That conversation is no longer open, so no direction was tried.' };
    if (!parent || parent.id !== conversationId || this.deps.session() !== session || this.opening !== opening) return notOpen;
    const reply = parent.messages.find((m) => m?.id === messageId);
    const cards = reply?.role === 'assistant' && typeof reply.result?.status === 'string' ? storedDirections(reply.result.directions) : [];
    const wanted = ids.map((id) => cards.find((d) => d.id === id));
    if (!reply || !wanted.every((d) => !!d)) return { ok: false, message: 'That reply no longer has those design directions.' };
    // One call for this reply at a time: a second waits, then finds what the first made.
    const key = `${parent.id}\n${reply.id}`;
    const before = this.directionsBranching.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = before.then(() => new Promise<void>((done) => (release = done)));
    this.directionsBranching.set(key, mine);
    await before;
    try {
      return await this.branchDirectionsNow(session, parent, reply, wanted as NonNullable<(typeof wanted)[number]>[], recipient, {
        opening,
        generation,
        clears,
        current
      });
    } finally {
      release();
      if (this.directionsBranching.get(key) === mine) this.directionsBranching.delete(key);
    }
  }

  /** branchDirections, once no other call for the same reply is going: see there. */
  private async branchDirectionsNow(
    session: RunSession,
    parent: Conversation,
    reply: ChatMessage,
    wanted: ReturnType<typeof storedDirections>,
    recipient: unknown,
    asked: { opening: object; generation: number; clears: number; current: () => boolean }
  ): Promise<BranchDirectionsResult> {
    const { opening, generation, clears, current } = asked;
    const changed = () =>
      this.closing
        ? 'The project is closing.'
        : this.clears !== clears || this.clearing
          ? 'The conversation history was cleared, so no direction was tried.'
          : this.deps.session() !== session || this.opening !== opening || !current()
            ? 'The project changed, so no direction was tried.'
            : this.goneNow(parent.id)
              ? 'That conversation was deleted, so no direction was tried.'
              : null;
    const first = changed();
    if (first) return { ok: false, message: first };
    // The branches made before, still there: each opened again rather than made twice.
    const listed = await this.loadConversations().catch(() => null);
    if (!listed) return { ok: false, message: 'This project’s conversations could not be read, so no direction was tried.' };
    // A history cleared, or the project closed, while the list was read: none of it is this opening's to give back.
    const read = changed();
    if (read) return { ok: false, message: read };
    /** This reply's direction branches, the first made first. */
    const made = listed.list
      .filter((c) => c.lineage?.parentId === parent.id && c.lineage.throughMessageId === reply.id && !!c.lineage.directionId)
      .filter((c) => !this.goneNow(c.id))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const branches: NonNullable<BranchDirectionsResult['branches']> = [];
    const missing: typeof wanted = [];
    /** Branches made before whose brief was never sent: the reply they were forked through is still their last message. */
    const unsent: Array<{ conv: Conversation; directionId: string; brief: string }> = [];
    for (const d of wanted) {
      const mine = made.find((c) => c.lineage?.directionId === d.id);
      if (!mine) {
        missing.push(d);
        continue;
      }
      const held = await this.unsentBranch(mine.id, reply.id);
      // Deleted while it was read: its card is branched again.
      if (this.goneNow(mine.id)) missing.push(d);
      else if (held) unsent.push({ conv: held, directionId: d.id, brief: directionAsk(d) });
      else branches.push({ directionId: d.id, conversationId: mine.id, existing: true });
    }
    // A history cleared, or the project closed, while they were read: none of them is this opening's to give back.
    const reread = changed();
    if (reread) return { ok: false, message: reread };
    /** In the order the cards were asked for. */
    const sorted = (list: typeof branches) =>
      list.sort((a, b) => wanted.findIndex((d) => d.id === a.directionId) - wanted.findIndex((d) => d.id === b.directionId));
    if (!missing.length && !unsent.length) return { ok: true, branches: sorted(branches) };
    const refuse = (message: string): BranchDirectionsResult => {
      const there = [
        ...branches,
        ...unsent.map((u) => ({ directionId: u.directionId, conversationId: u.conv.id, existing: true as const }))
      ];
      return there.length ? { ok: true, message, branches: sorted(there) } : { ok: false, message };
    };
    const late = changed();
    if (late) return refuse(late);
    if (session.readOnly) return refuse(session.readOnly.reason);
    if (!this.deps.variation || !session.directionSeed || !session.branchNow)
      return refuse('Design directions can’t be tried in this project.');
    if (this.generation !== generation) return refuse('The AI was stopped, so no direction was tried.');
    if (this.runIn(parent.id) || this.variationsSending.has(parent.id))
      return refuse('The AI is working on a request in this conversation. Try the direction once it finishes.');
    const asking = (() => {
      const at = parent.messages.indexOf(reply);
      for (let i = at - 1; i >= 0; i--) if (parent.messages[i]?.role === 'user') return parent.messages[i];
      return undefined;
    })();
    const context = directionContext(asking?.context, session.state);
    const latest = settledReplies(parent.messages).at(-1)?.id === reply.id;
    // One design for every branch this makes: the one this reply's first direction branch started from, while kept.
    let seed: ForkStart | null = null;
    if (missing.length)
      try {
        seed = await session.directionSeed(parent.id, {
          ...(reply.runId ? { runId: reply.runId } : {}),
          latest,
          ...(made[0] ? { sibling: made[0].id } : {})
        });
      } catch (e) {
        return refuse(e instanceof Error ? e.message : String(e));
      }
    /** Whether the fan-out still goes on: never into a history cleared, a project closed or a Stop asked for since. */
    const going = () => !changed() && this.generation === generation;
    // Each made now is tried from now, so it opens to be read until its request is admitted, or turned away (as Try
    // variations' are). One made before is checked again as its brief goes (below).
    const children: Array<{ conv: Conversation; directionId: string; brief: string; again?: true }> = unsent.map((u) => ({
      ...u,
      again: true as const
    }));
    /** The conversations this call marked as having a request on the way: let go of however it ends. */
    const claimed = new Set<string>();
    let failed: string | null = null;
    let forked = 0;
    if (seed)
      try {
        for (const d of missing) {
          if (!going()) throw new Error(changed() ?? 'The AI was stopped.');
          const fork = await this.forkConversation(
            parent.id,
            { throughMessageId: reply.id, title: d.title },
            () => this.opening === opening && current(),
            seed,
            d.id
          );
          // Its design is its branch's, kept in the project's History: the conversation's file names none.
          const { designState: _designState, ...conv } = fork;
          this.variationsSending.set(conv.id, conv);
          claimed.add(conv.id);
          children.push({ conv, directionId: d.id, brief: directionAsk(d) });
          forked++;
        }
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
      } finally {
        if (forked) session.unpinDesign?.(seed);
        else await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
      }
    const notStarted: string[] = [];
    try {
      for (const child of children) {
        const { directionId, brief } = child;
        // One made before goes only if it is still as it was left: never into a thread the author has opened or sent to
        // meanwhile. Checked and claimed at once, so no other request can start in it between.
        if (child.again) {
          const now = await this.unsentBranch(child.conv.id, reply.id);
          if (!now || this.runIn(now.id) || this.variationsSending.has(now.id) || this.conversation?.id === now.id) {
            branches.push({ directionId, conversationId: child.conv.id, existing: true });
            continue;
          }
          child.conv = now;
          this.variationsSending.set(now.id, now);
          claimed.add(now.id);
        }
        const { conv } = child;
        // A Stop asked for during the fan-out stops the directions not sent yet too.
        const r = !going()
          ? { ok: false, message: 'The AI was stopped, so it was not sent.', runId: undefined }
          : await this.send(brief, structuredClone(context), undefined, recipient, undefined, { conv }).catch((e: unknown) => ({
              ok: false,
              message: e instanceof Error ? e.message : String(e),
              runId: undefined
            }));
        this.variationsSending.delete(conv.id);
        branches.push({ directionId, conversationId: conv.id, ...(r.runId ? { runId: r.runId } : {}) });
        if (!r.ok)
          notStarted.push(
            `“${conv.title}” has a branch of its own, but its variation wasn’t started: ${r.message ?? 'it could not be sent.'}`
          );
      }
    } finally {
      for (const id of claimed) this.variationsSending.delete(id);
    }
    const message = [
      failed ? `${forked ? `Only ${forked} of ${missing.length} directions` : 'No direction'} could be tried: ${failed}` : null,
      ...notStarted
    ]
      .filter(Boolean)
      .join(' ');
    return { ok: branches.length > 0, ...(message ? { message } : {}), branches: sorted(branches) };
  }

  /**
   * Conversation `id`, a design direction's branch, as it is now, when it was made but never sent its direction (#5179):
   * nothing is going in it, it isn't open, and the reply `throughId` it was forked through is still its last message.
   * Null otherwise, or when it can't be read.
   */
  private async unsentBranch(id: string, throughId: string): Promise<Conversation | null> {
    const idle = () => !this.runIn(id) && !this.variationsSending.has(id) && this.conversation?.id !== id;
    if (!idle()) return null;
    const held = await this.readConversation(id).catch(() => null);
    if (!held || held.conversation.id !== id || held.conversation.messages.at(-1)?.id !== throughId || !idle()) return null;
    const { designState: _designState, ...conv } = held.conversation;
    return conv;
  }

  /**
   * Request `run` starts (pump): from here it holds what it needs (the project for an edit, this computer's model for a
   * local one) until it has ended, and a local one's conversation is what that model holds next.
   */
  private dispatch(run: ActiveRun) {
    run.dispatched = true;
    delete run.position;
    if (run.lane === 'local') this.localAnchor = run.prefix;
    // The editor learns the request is running, and in which thread, from its status: sent at once, before the model
    // is set up (a local server can take a while), so it can be shown and stopped from the start.
    this.setStatus(run, 'preparing');
    this.deps.onBusyChange(true);
  }

  /** Carry request `run` out, now it has started, and end it however that goes: its turn saved, the next one let in. */
  private carryOut(
    active: ActiveRun,
    userMsg: ChatMessage,
    assistant: ChatMessage,
    earlier: ChatMessage[],
    summary: EarlierSummary | null,
    start: number,
    request: string | undefined,
    requestTask: 'component' | undefined
  ) {
    const runId = active.id;
    void this.execute(active, userMsg, assistant, earlier, summary, start, request, requestTask)
      .catch((e: Error) => console.error('AI request failed', e))
      // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
      .finally(async () => {
        try {
          // A request that ended without a result (its rollback threw) still ends: nothing may wait on it.
          if (!assistant.result) {
            if (!active.reached && assistant.model) assistant.model.unanswered = true;
            assistant.result = {
              status: 'failed',
              summary: 'Something went wrong while ending this request. Check the project before going on.',
              changes: [],
              validation: [],
              canUndo: false
            };
            this.setStatus(active, 'failed');
            this.emitMessage(active, assistant);
          }
          // The run's outcome, however it ended: the turn as it was left, with its result, changes and checks.
          active.learn?.({ type: 'outcome', status: assistant.result.status, message: assistant });
          // The design state the turn left (#5168), for a fork from it later: one its commit recorded is kept. Queued
          // before the project's next change can be, so it is the project as the turn left it, and recorded before
          // the transcript that ends with the turn is saved, so a reply on disk always has its state.
          // A variation's (#5176) recorded its state as its draft was kept, if it was: the site's is not its own.
          const noted =
            active.transcript.opening === this.opening && active.target !== 'draft'
              ? active.transcript.session.noteTurnState?.(runId, active.transcript.conv.id).catch(() => undefined)
              : undefined;
          // Its draft, and the pages prepared of it, go now it has kept its changes or rolled them back: started at once,
          // waited for before the request is said to have ended (finally, below).
          void active.dispose?.().catch(() => undefined);
          // Only this run's own entry goes: the registry never loses another request's.
          if (this.runs.get(runId) === active) this.runs.delete(runId);
          // A thread that gained a turn while another was open has something new to read there (#5169), until opened.
          // One the author stopped has nothing they haven't seen, and one whose project closed belongs to no thread now.
          const thread = active.transcript.conv.id;
          if (assistant.result.status !== 'cancelled' && active.transcript.opening === this.opening && this.conversation?.id !== thread)
            this.unread.add(thread);
          // Queued before the app hears it is idle, so nothing it does on hearing that can land ahead of the save.
          // The project may have closed meanwhile; a chat log that cannot be written is not worth an unhandled error.
          const saved = this.queueSave(active.transcript, noted);
          this.deps.onBusyChange(this.runs.size > 0);
          // What it held is free: the next request waiting for it starts, once it has rolled back or kept its changes.
          this.pump();
          await saved;
        } finally {
          // However the end went (one of its steps threw), a variation's draft and isolated pages are gone before Stop,
          // or anything else waiting on the request, hears it has ended.
          await active.dispose?.().catch(() => undefined);
          active.finish?.();
        }
      });
  }

  /** Stop every request going (the project is closing, or the app is stopping the AI), or only those working on `session`. */
  stop(session?: RunSession) {
    // A request still being admitted (its model being read) is turned away too, and nothing waiting starts as each
    // one going is stopped: those waiting for the same project are cancelled with them.
    this.generation++;
    this.holding++;
    try {
      // A variation's request works on a draft of `session`'s project (#5176): it is that project's too.
      for (const run of [...this.runs.values()])
        if (!session || run.host.session === session || run.transcript.session === session) this.halt(run);
    } finally {
      this.holding--;
    }
    this.pump();
  }

  /**
   * Stop `run`: its question, if one waits, is answered as stopped, exactly once. One still waiting its turn (#5169) is
   * cancelled there and then, as it has nothing to undo.
   */
  private halt(run: ActiveRun) {
    if (!run.dispatched) return this.cancelWaiting(run, 'Canceled before it started.');
    if (run.status !== 'stopping') run.learn?.({ type: 'stop' });
    this.setStatus(run, 'stopping');
    run.steerable = false;
    run.abort.abort();
    const pending = run.pendingQuestion;
    run.pendingQuestion = null;
    pending?.resolve(STOPPED_ANSWER);
  }

  /**
   * Stop request `runId` and resolve once it has ended: its changes rolled back (or kept, when a file
   * changed outside the app) and the app told. A request that already ended, or one unknown here, is
   * left alone: `stopped` is false and nothing was stopped. Every other request goes on.
   */
  async stopRun(runId: string): Promise<{ stopped: boolean; status?: RunStatus }> {
    const run = this.runs.get(runId);
    if (!run) return { stopped: false };
    this.halt(run);
    await run.ended;
    return { stopped: true, status: run.message.result?.status ?? 'failed' };
  }

  /**
   * Answer the question the run is waiting on. The answer names that question, so one meant for an earlier
   * question (a double click, a reply typed as the next question appeared) is refused rather than misfiled.
   */
  answer(runId: string, questionId: string, answer: string | { assetId: string }): boolean {
    const run = this.runs.get(runId);
    const pending = run ? run.pendingQuestion : null;
    if (!run || !pending || pending.id !== questionId || run.abort.signal.aborted) return false;
    const q = run.message.questions?.find((x) => x.id === questionId);
    // An image answer is a library image still in the project: one the question offered, or the author's own (picked
    // from Assets or added just now, #1968), which the turn keeps by name since the question never listed it. A refused
    // one leaves the question waiting. Typed text is the user's own answer, even if it reads like an asset ID.
    let chosen: ChatImageRef | undefined;
    let own: AssetRecord | null = null;
    if (typeof answer !== 'string') {
      // A question about scope or where forms send is answered in words or by its own choices, never with a picture.
      if (q?.widen || q?.formRouting) return false;
      const id = answer && typeof answer === 'object' ? (answer as { assetId?: unknown }).assetId : undefined;
      // An image of the project the run works on, never another one opened meanwhile.
      const record = libraryImage(run.host.session.state, id);
      if (!record) return false;
      chosen = q?.images?.find((i) => i.assetId === record.id);
      if (!chosen) {
        own = record;
        chosen = imageRef(record);
      }
    }
    const text = chosen ? chosen.name : typeof answer === 'string' ? answer.trim() : '';
    if (!text) return false;
    run.pendingQuestion = null;
    if (q) {
      q.answered = text;
      if (chosen) q.answeredAssetId = chosen.assetId;
      if (chosen && own) q.answeredImage = chosen;
    }
    // The author's answer, as it was taken: a stop while it waits for a save to land still leaves it given.
    run.learn?.({ type: 'answer', questionId, answer: text, ...(chosen ? { assetId: chosen.assetId } : {}) });
    this.emitMessage(run, run.message);
    // An edit the author is saving as they answer reaches the project first, and the model hears of it with the answer.
    // Meanwhile no other save is admitted, and the editor hears so at once.
    const reply = () => {
      run.authorEdits = pending.edits;
      pending.resolve(own ? ownImageAnswer(own) : chosen ? imageAnswer(chosen) : text);
    };
    if (pending.saving.size) {
      this.setStatus(run, run.status);
      // A stop meanwhile ends the request at once rather than after a slow save (an image being imported, #1968): the
      // session's own order decides whether that save lands before the rollback.
      const stopped = new Promise<void>((r) =>
        run.abort.signal.aborted ? r() : run.abort.signal.addEventListener('abort', () => r(), { once: true })
      );
      void Promise.race([Promise.all(pending.saving), stopped]).then(() =>
        run.abort.signal.aborted ? pending.resolve(STOPPED_ANSWER) : reply()
      );
    } else reply();
    return true;
  }

  /**
   * Send the author's message into the running request `runId` (#4540): kept on its turn, and heard by the model at
   * its next step, with what the request has done so far kept. Refused, with why, once the request has started to end
   * (the editor then queues it to go after), while it waits on a question (the composer answers that), and for a
   * collaborator's request, which only its collaborator directs.
   */
  steer(runId: string, text: string): SteerResult {
    const run = this.runs.get(runId);
    const said = typeof text === 'string' ? text.trim() : '';
    if (!said) return { ok: false, message: 'Write a message first.' };
    if (!run || !run.conversationId || !run.steerable || run.abort.signal.aborted || run.status === 'stopping')
      return { ok: false, message: 'The request is finishing, so your message can’t be added to it.' };
    if (run.delegation) return { ok: false, message: 'Only the collaborator who sent this request can add to it.' };
    // One still waiting its turn (#5169) is sent as it was written: the editor queues the message to go after it.
    if (!run.dispatched) return { ok: false, message: 'The request hasn’t started yet, so your message can’t be added to it.' };
    if (run.pendingQuestion || run.status === 'awaiting-input') return { ok: false, message: 'Answer the AI’s question first.' };
    // Its model can't be reached offline (#5178), nor one not opened yet that may be over the network: the editor
    // keeps the message to go after the request instead.
    if (run.remote !== false && this.deps.offline?.())
      return { ok: false, message: 'This computer is offline, so your message can’t reach the AI now.' };
    if (messageMentions(said).length > MAX_MENTIONS)
      return { ok: false, message: `A message can name up to ${MAX_MENTIONS} items with @. Remove some and send again.` };
    const steer: ChatSteer = { id: newId('steer'), text: said, time: new Date().toISOString() };
    (run.message.steers ??= []).push(steer);
    run.learn?.({ type: 'steer', steerId: steer.id, text: said });
    this.emitMessage(run, run.message);
    return { ok: true };
  }

  /**
   * Undo a turn's change, when it is the newest step in History. The transcript keeps the turn as it was said:
   * whether its change is applied is History's to say, and a Redo from the toolbar or History reapplies it (issue 276).
   */
  async undoTurn(runId: string): Promise<{ ok: boolean; message?: string }> {
    const session = this.deps.session();
    if (!session) return { ok: false };
    // A request still running holds the project, even once its changes are kept while it captures a review edition (#1984).
    if (this.editing) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    const r = await session.undoGroup(runId);
    // An endpoint saved outside the app in the moment before it went back is the author's, and stays (#1974).
    if (r.ok && r.kept?.length)
      return { ok: true, message: `Undone, except ${r.kept.join(', ')}, which changed outside the app just then and was left as it is.` };
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message };
  }

  /**
   * `earlier`: the conversation before this request. `summary`: what it holds of the messages before the replayed
   * window; the rest are replayed in full unless the model's window needs more of them summarised.
   */
  private async execute(
    run: ActiveRun,
    userMsg: ChatMessage,
    msg: ChatMessage,
    earlier: ChatMessage[],
    summary: EarlierSummary | null,
    start: number,
    request?: string,
    requestTask?: 'component'
  ) {
    /** The project the run holds, bound when it was admitted: a handoff's checkpoint is only ever given back to it. */
    const session = run.host.session;
    // The share of the window past which the author's request compacts its conversation first (#4543), read before the
    // first attempt so that it waits on nothing once it has started. A collaborator's request never compacts the
    // author's conversation, nor does one in a project open read-only, which keeps no conversation changes.
    run.compactAt = run.delegation || session.readOnly || !this.deps.autoCompact ? 'off' : await this.deps.autoCompact().catch(() => null);
    // Routed (#3866): the tier that suited the request when it was admitted (#5169), and where a failing attempt may
    // hand it on. Its turn holds what that route needs.
    const route = run.routed ? (run.route ?? null) : null;
    if (route)
      run.learn?.({
        type: 'route',
        tier: route.start.tier,
        reason: route.reason,
        ...(route.escalate ? { escalate: route.escalate.tier } : {})
      });
    let carried: Handoff | null = null;
    /** Give back a checkpoint a handoff took (#3866); a run that has already let go is left as it is. */
    const release = async () => {
      if (run.mode !== 'ask') await session.abortRun().catch(() => undefined);
    };
    // One turn, whatever happens: at most two attempts, the second on a stronger tier, from the project as it was.
    for (;;) {
      const ctl: AttemptControl = {
        target: carried ? carried.to : (route?.start ?? null),
        next: carried ? null : (route?.escalate ?? null),
        carried,
        handedOff: null
      };
      try {
        // A handed-off attempt hears the conversation as the first left it, compacted or not (#4543).
        const replay = run.replay ?? { summary, start };
        await this.attempt(run, userMsg, msg, earlier, replay.summary, replay.start, request, requestTask, ctl);
      } finally {
        // A handed-off attempt starts holding the checkpoint its rollback took: however it ends, the project is never
        // left held (an attempt that ended cleanly has let go already, and this does nothing).
        if (carried) await release();
      }
      const handoff: Handoff | null = ctl.handedOff;
      if (!handoff) return;
      carried = handoff;
      try {
        run.learn?.({ type: 'escalate', from: handoff.from.tier, to: handoff.to.tier, reason: handoff.from.reason });
        // What the smaller model said and did went with its changes: the turn says so, and starts again.
        const to = turnModelText({
          provider: handoff.adapter.provider,
          label: modelInfo(handoff.adapter.provider, handoff.adapter.model).label,
          localServer: handoff.adapter.localServer
        });
        msg.text = '';
        msg.activities = [
          {
            id: newId('act'),
            label: `${turnModelText(handoff.from)} could not finish: ${ESCALATION_TEXT[handoff.from.reason]}. Its changes were undone, and the request went to ${to}.`,
            status: 'done',
            tool: 'route'
          }
        ];
        this.setStatus(run, 'preparing');
        this.emitMessage(run, msg);
      } catch (e) {
        // The checkpoint the rollback took is not left held by a turn that ends here.
        await release();
        throw e;
      }
    }
  }

  /**
   * The tier routing sends this request to (#3866), and where it may escalate, from the tiers the main process offers
   * now and what the editor sent: never from the request's words. Null when routing can offer none: the request goes to
   * the default model, which says what is missing.
   */
  private async planRoute(
    session: RunSession,
    mode: ChatMode,
    userMsg: ChatMessage,
    earlier: ChatMessage[],
    conversationId: string
  ): Promise<Route | 'offline' | null> {
    const options = await this.deps.routes?.().catch(() => null);
    if (!options) return null;
    const context = userMsg.context;
    // A project code component's design is changed through its source, which takes Developer mode (#1410).
    const def =
      context?.component && Object.hasOwn(session.state.components, context.component.id)
        ? session.state.components[context.component.id]
        : undefined;
    const codeComponent = mode === 'edit' && def?.kind === 'code' && def.owner === 'project' && ((await this.deps.codeEnabled?.()) ?? true);
    // "Continue" after a lower tier's turn that failed, stopped short or left work unfinished goes to the frontier, not
    // round again.
    const facts = routeFacts(context, {
      codeComponent,
      continuesLowerTier: continuesLowerTier(userMsg.text, earlier),
      conversationId,
      text: userMsg.text
    });
    const route = chooseRoute(facts, options);
    return route ?? (options.offline ? 'offline' : null);
  }

  /** Whether routing still offers `target` as it was chosen: the same tier, provider and model (#3866). */
  private async offeredNow(target: RouteTarget): Promise<boolean> {
    const now = await this.deps.routes?.().catch(() => null);
    const offered = now?.[target.tier];
    return (
      !!offered &&
      offered.provider === target.recipient.provider &&
      offered.model === target.recipient.model &&
      offered.onDevice === target.recipient.onDevice
    );
  }

  /**
   * One attempt at the request, on the run's model or the tier `ctl` names. An attempt that hands the request on sets
   * `ctl.handedOff`, its changes undone, and ends with no result: the next attempt gives the turn its result.
   */
  private async attempt(
    run: ActiveRun,
    userMsg: ChatMessage,
    msg: ChatMessage,
    earlier: ChatMessage[],
    summary: EarlierSummary | null,
    start: number,
    request: string | undefined,
    requestTask: 'component' | undefined,
    ctl: AttemptControl
  ) {
    /** The copied component the author attached to the request (#3476), if any: the only one a run ever hears of. */
    const attachedCopy = readCopiedComponent(userMsg.context?.copiedComponent) ?? null;
    const runId = run.id;
    const signal = run.abort.signal;
    /** Where the run's steps reach the project and its preview, bound when it was admitted (#5167). */
    const runHost = run.host;
    const session = runHost.session;
    const activities = msg.activities!;
    /** A read-only question: it never takes the project's write lock, changes nothing and leaves nothing to undo. */
    const ask = run.mode === 'ask';
    /**
     * This run has changed the project: only ever an edit, which holds the session's one checkpoint. A question beside
     * an edit (#5169) never reads that edit's changes as its own.
     */
    const changedHere = () => !ask && session.runChanged();
    /** Fields located for the answer, one per field, the latest finding kept. */
    const locations = new Map<string, FieldLocation>();
    /** The design directions the reply carries as cards (#5179): the last set the run proposed. */
    let directions: DesignDirection[] | null = null;
    /**
     * The answer a question gave before it was sent back to link the places it names (#1949): it stands unless the
     * check links something with an answer of its own, however the check ends.
     */
    let unlinked = '';
    /**
     * Code the run wrote that the project may not keep (spec 14.3): source patches the checks refused, and copies of the
     * ones that landed, kept until the run is either kept (and they let go) or undone (and they are named with the rest).
     * `lost`: a source that could not be kept, said on the result.
     */
    // An earlier attempt's copies are named on this turn's card too: their code was undone with that attempt (#3866).
    const drafts = {
      rejected: [...(ctl.carried?.sourceDrafts ?? [])] as SourceDraft[],
      applied: [] as SourceDraft[],
      reverted: false,
      lost: [...(ctl.carried?.lost ?? [])] as string[]
    };
    const carriedDrafts = new Set((ctl.carried?.sourceDrafts ?? []).map((d) => d.path));
    /** What this turn has opened in the editor, across a handoff (#3866): each opens once. */
    const opened = new Set(ctl.carried?.opened ?? []);
    const firstOpening = (what: unknown) => {
      const key = JSON.stringify(what);
      if (opened.has(key)) return false;
      opened.add(key);
      return true;
    };
    /**
     * What the session keeps each change under, so a tool call sent again is not applied twice: an escalated attempt's
     * own (#3866), since its model may number its calls as the attempt before did, whose changes are gone.
     */
    const applyKey = ctl.carried ? `${runId}:${ctl.carried.to.tier}` : runId;
    /** Something the run did that no rollback takes back (a component saved to the personal library). */
    let keptOutside = false;
    /** The run's span, from here to its result (scripts/perf: the ai scenario). */
    const perf = this.deps.perf?.on ? this.deps.perf : null;
    const endRun = perf ? perf.span('ai.run', { mode: run.mode }) : NO_SPAN;
    /** The versions this request saved (#1406), by name: the same one asked for twice is saved once. */
    const savedVersions = new Map<string, { ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }>();
    /**
     * The versions this request asked for as its changes leave the site (save_version when "after_changes", #1947), by
     * name: saved once those changes are checked and kept, never for a request left unfinished.
     */
    const versionsQueued = new Map<string, string>();
    /** What came of the queued versions: each saved, or why not, said on the card. */
    const versionChecks: ChatCheck[] = [];
    /** The queued versions, each said as not saved for `why`, and let go. */
    const versionsNotSaved = (why: string) => {
      for (const name of versionsQueued.values())
        versionChecks.push({ status: 'issue', text: `The version "${name}" was not saved: ${why}` });
      versionsQueued.clear();
    };
    /** The client review edition this request queued (capture_review_edition, #1984): captured once its changes are kept. */
    let reviewQueued: { pages: ReviewPage[]; widths: ReviewWidth[] } | null = null;
    /** The last change the run tried was refused and none landed after it: an edition now would show the site without it. */
    let editRefused = false;
    /**
     * Files the run made for the author to save (#1926), held until it ends: written with the conversation then, when
     * it is kept, and let go when it is stopped or fails.
     */
    const downloads: Array<{ file: ChatGeneratedFile; content: string }> = [];
    const keepDownload = (f: {
      name: string;
      format: DownloadFormat;
      content: string;
      bytes: number;
    }): { ok: true; file: ChatGeneratedFile } | { ok: false; message: string } => {
      // Asked for again under the same name, the newer content stands, in its place.
      const same = downloads.findIndex((d) => d.file.name === f.name);
      const others = downloads.filter((_, i) => i !== same);
      if (others.length >= MAX_DOWNLOADS)
        return {
          ok: false,
          message: `A reply can carry up to ${MAX_DOWNLOADS} files, and this one has them. Put the rest in one of those, or say what is left in your reply.`
        };
      if (others.reduce((n, d) => n + d.file.bytes, 0) + f.bytes > MAX_DOWNLOAD_TURN_BYTES)
        return {
          ok: false,
          message: `The files would come to more than the ${Math.round(MAX_DOWNLOAD_TURN_BYTES / 1024)} KB a reply can carry. Make this one shorter.`
        };
      const made = { file: { id: newId('gf', 12), name: f.name, format: f.format, bytes: f.bytes }, content: f.content };
      if (same >= 0) downloads[same] = made;
      else downloads.push(made);
      return { ok: true, file: { ...made.file } };
    };
    /**
     * The run's files written beside its conversation, when it is kept (#1926): its result names those written. Run in
     * turn with the conversation's other file changes, never into a conversation deleted, a project taken over or
     * closed meanwhile; a file that can't be written is said as a check, and the turn's outcome stays as it was.
     */
    const publishDownloads = async (status: RunStatus): Promise<{ files: ChatGeneratedFile[]; checks: ChatCheck[] }> => {
      const made = downloads.splice(0);
      if (!made.length || (status !== 'completed' && status !== 'partial' && status !== 'no-changes')) return { files: [], checks: [] };
      const { opening, session: owner, dir, conv, deleted } = run.transcript;
      const notSaved = (why: string): { files: ChatGeneratedFile[]; checks: ChatCheck[] } => ({
        files: [],
        checks: made.map((d): ChatCheck => ({ status: 'issue', text: `The file “${d.file.name}” could not be kept: ${why}` }))
      });
      const target = join(dir, ...generatedFilesDir(conv.id));
      const still = () => opening === this.opening && !owner.readOnly && !deleted.has(conv.id);
      try {
        const wrote = await this.queueFileChange(async () => {
          if (!still()) return false;
          await fs.mkdir(target, { recursive: true });
          // Only into the conversation's own folders: never through a link to somewhere else, the site's own files say.
          if (!(await privateFolder(owner.local(), conv.id)))
            throw new Error('its folder in the project’s chat history is not a plain folder.');
          // Only the files this run created are taken back when one can't be written.
          const created: string[] = [];
          try {
            for (const d of made) {
              if (!still()) throw new Error('the project or the conversation changed while it was saved.');
              const path = join(target, generatedFileStoredName(d.file));
              // Created, it is this run's: a write that fails after that is taken back with the rest.
              const handle = await fs.open(path, 'wx');
              created.push(path);
              try {
                await handle.writeFile(d.content);
              } finally {
                await handle.close();
              }
            }
          } catch (e) {
            await Promise.all(created.map((path) => fs.rm(path, { force: true }).catch(() => undefined)));
            throw e;
          }
          return true;
        });
        if (!wrote) return notSaved('the project or the conversation changed while it was made.');
      } catch (e) {
        return notSaved(`${e instanceof Error ? e.message : String(e)} Ask for it again.`);
      }
      return { files: made.map((d) => d.file), checks: [] };
    };
    /**
     * Make it my own (#3478): the original as the run starts with it, read in the room this model's window leaves, and
     * the one component the run builds from it (ToolHost.rebuild). Set once the project is held.
     */
    let rebuild: RebuildBrief | null = null;
    let rebuildPin: { sourceId: string; made?: string } | null = null;
    const finish = async (status: RunStatus, summary: string, extra: Partial<NonNullable<ChatMessage['result']>> = {}) => {
      // Nothing the author sends from here could be heard (#4540): the editor queues it to go after.
      run.steerable = false;
      // A handed-off attempt that ends before counting its own use still reports what the earlier one used (#3866).
      if (!extra.usage && ctl.carried) extra = { ...extra, usage: ctl.carried.usage };
      // A question whose label check is cut off or fails still has the answer it gave before the check; one stopped
      // stays stopped (a live session's host withholds it when it takes the AI away) and says that answer. A failure
      // the AI setup must fix keeps its error and its way to Settings.
      if (ask && unlinked && (status === 'cancelled' || (status === 'failed' && !extra.repair))) {
        if (status === 'failed') status = 'no-changes';
        summary = msg.text = unlinked;
        extra = { usage: extra.usage, ...(locations.size ? { locations: [...locations.values()] } : {}) };
      }
      endRun({ status });
      if (!drafts.reverted && drafts.applied.length) {
        // The run's changes are kept: the project holds what those copies hold. A copy that cannot be removed is
        // left in the recovery folder, which costs nothing but space.
        // A copy an earlier attempt made of the same code (the same path) stays: that attempt's card names it.
        await session
          .discardAppliedDrafts(
            runId,
            drafts.applied.map((d) => d.path).filter((p) => !carriedDrafts.has(p))
          )
          .catch(() => undefined);
        drafts.applied = [];
      }
      const sourceDrafts = [...drafts.rejected, ...drafts.applied];
      // A version the request saved stays however the run ends, and the card says so (#1406).
      const versionsSaved = [...savedVersions.values()].map((v) => v.name).filter((n): n is string => !!n);
      // A review edition queued by a request that never reached its capture (failed, stopped, out of steps) says so (#1984).
      const reviewLeft: ChatCheck[] = reviewQueued
        ? [{ status: 'issue', text: 'The client review edition was not captured, because this request did not finish. Ask for it again.' }]
        : [];
      reviewQueued = null;
      // A version queued for after the changes of a request that never kept them is not saved, and the card says why (#1947).
      if (versionsQueued.size)
        versionsNotSaved(
          status === 'cancelled' ? 'the request was stopped.' : 'this request did not finish. Ask for it again once the changes are made.'
        );
      // A run that made no file ends exactly as before: nothing is waited on.
      const kept = downloads.length ? await publishDownloads(status) : { files: [] as ChatGeneratedFile[], checks: [] as ChatCheck[] };
      const checks = [
        ...(extra.checks ?? []),
        ...reviewLeft,
        ...versionChecks,
        ...kept.checks,
        ...drafts.lost.map((text): ChatCheck => ({ status: 'issue', text })),
        ...versionsSaved.map((n): ChatCheck => ({ status: 'pass', text: `Saved the version "${n}" (History, Versions).` }))
      ];
      // A turn its model never answered (stopped before a reply, refused, never delivered) still says which model it
      // was for, and that it went unanswered: that model may not have its messages, so the next one still warns.
      if (!run.reached && msg.model) msg.model.unanswered = true;
      msg.result = {
        status,
        summary,
        changes: extra.changes ?? [],
        validation: checks.map((c) => c.text),
        ...(checks.length ? { checks } : {}),
        // A variation's change is its branch's (#5176): kept as one, never a step of the site's History to Undo.
        canUndo: !!extra.canUndo && run.target !== 'draft',
        ...(versionsSaved.length ? { versionsSaved } : {}),
        error: extra.error,
        usage: extra.usage,
        ...(extra.incomplete ? { incomplete: true } : {}),
        ...(extra.unfinished?.length ? { unfinished: extra.unfinished } : {}),
        ...(extra.pendingLinks?.length ? { pendingLinks: extra.pendingLinks.map((l) => ({ ...l })) } : {}),
        ...(ask ? { ask: true } : {}),
        ...(extra.locations?.length ? { locations: extra.locations } : {}),
        // Cards on a reply that ended with an answer; a failed or stopped one offers nothing to branch.
        ...(directions?.length && (status === 'completed' || status === 'partial' || status === 'no-changes') ? { directions } : {}),
        ...(extra.repair ? { repair: extra.repair } : {}),
        ...(extra.resend ? { resend: true } : {}),
        ...(extra.needs ? { needs: extra.needs } : {}),
        ...(sourceDrafts.length ? { sourceDrafts } : {}),
        ...(extra.reviewEdition ? { reviewEdition: extra.reviewEdition } : {}),
        ...(kept.files.length ? { files: kept.files } : {}),
        // The design Make it my own kept (#3478), for its card to compare it with the original.
        ...(rebuildPin?.made && extra.canUndo && Object.hasOwn(session.state.components, rebuildPin.made)
          ? { rebuilt: { from: rebuildPin.sourceId, definitionId: rebuildPin.made } }
          : {})
      };
      for (const a of activities)
        if (a.status === 'running') a.status = status === 'completed' || status === 'partial' || status === 'no-changes' ? 'done' : 'error';
      this.setStatus(run, status);
      this.emitMessage(run, msg);
    };

    // Routed (#3866): the tier routing chose, or the one an earlier attempt opened before handing the request to it.
    const ad = ctl.carried?.adapter ?? (await this.deps.adapter(signal, ctl.target?.recipient ?? run.recipient));
    // A handed-off attempt already holds the checkpoint the rollback took for it (#3866): one that ends before its work
    // gives the project back (nothing was changed under it, so nothing is undone), and says so if it cannot.
    const endBeforeWork = async (status: RunStatus, summary: string, extra: Partial<NonNullable<ChatMessage['result']>> = {}) => {
      if (ctl.carried && !ask) {
        try {
          await session.abortRun();
        } catch (e) {
          const why = (e as Error).message;
          return finish('failed', `${summary} The request could not let go of the project (${why}). Reopen the project before going on.`, {
            ...extra,
            error: why
          });
        }
      }
      return finish(status, summary, extra);
    };
    // Stopped while the adapter was prepared (a local server is asked about its model first): nothing is locked yet.
    if (signal.aborted) {
      await endBeforeWork('cancelled', 'Stopped.');
      return;
    }
    if ('error' in ad) {
      // Nothing was started, let alone changed; a question could never change anything, so it does not say so.
      await endBeforeWork('failed', ask ? ad.error : `${ad.error} ${UNCHANGED}`, {
        error: ad.error,
        ...(ad.repair ? { repair: ad.repair } : {})
      });
      return;
    }
    // A model on a server of the author's own (this computer or their network) may still answer offline.
    run.remote = ad.provider !== 'local';
    const label = ad.onDevice ? localStudentName(ad.onDevice) : modelInfo(ad.provider, ad.model).label;
    /**
     * Teacher mode (#4919, teacher.ts): a frontier model's attempt, while it is recorded, is held to its target's
     * contract. Every reading of what the model can do reads the target's capabilities, so its tools, editor context,
     * window and output cap are the target's; only its system message is the full one (see the request, below). Never
     * an attempt handed on from a smaller model (#3866): it is there because that model could not do it, and its
     * request says so, which its target's own request never would.
     */
    const teacher = ctl.carried ? null : teacherFor(run.teacher, ad.provider);
    const adCaps = () => (teacher ? teacherCapabilities(teacher) : ad.adapter.capabilities());
    // The message goes only where the composer said it would. The local server may offer another model first now, or
    // its address may have changed since: then nothing is sent, and the composer shows where the next one goes.
    // A local server counts as part of the recipient: two servers can offer the same model ID, and one may be on
    // another machine.
    const intended = ctl.target?.recipient ?? run.recipient;
    const server = ad.provider === 'local' ? (ad.localServer ?? null) : null;
    if (
      intended &&
      (intended.provider !== ad.provider ||
        intended.onDevice !== ad.onDevice ||
        (intended.model !== null && intended.model !== ad.model) ||
        (intended.provider === 'local' && (intended.localServer ?? null) !== server))
    ) {
      const [meant, now] = turnModelTexts([
        {
          provider: intended.provider,
          id: intended.model,
          label: intended.model === null ? "server's model" : modelInfo(intended.provider, intended.model).label,
          localServer: intended.localServer
        },
        { provider: ad.provider, id: ad.model, label, localServer: server }
      ]);
      const why = `Nothing was sent. This message was for ${meant}, but it would now go to ${now}. Check where your next message goes, then send it again.`;
      await endBeforeWork('failed', why, { error: 'recipient changed' });
      return;
    }
    // The turn names the model it goes to, fixed now: Settings may choose another model for the next message while
    // this one runs, and the transcript keeps saying which model each turn was for.
    // A routed turn says its tier, and an escalated one the tier that tried first (#3866). Until this model is named,
    // the turn is still the earlier one's, which had answered.
    msg.model = {
      provider: ad.provider,
      id: ad.model,
      label,
      ...(ad.onDevice ? { onDevice: ad.onDevice } : {}),
      ...(ad.auto ? { auto: true } : {}),
      ...(server ? { localServer: server } : {}),
      ...(ctl.target ? { tier: ctl.target.tier } : {}),
      ...(ctl.carried ? { escalatedFrom: ctl.carried.from } : {})
    };
    run.reached = false;
    // Where this request goes, for a question about it (#2910): fixed for the run, as the recipient is.
    const destination = askDestination({ provider: ad.provider, localServer: server, onDevice: !!ad.onDevice }, !!run.delegation);
    /**
     * Where the system message the request is fitted to says it goes: a teacher's is its student's (#4919), which says
     * it goes to its target, as the target's own request would. The teacher is told where its request really goes.
     */
    const fitDestination = teacher
      ? askDestination(
          { provider: teacher === 'siteorigin' ? 'siteorigin' : 'local', onDevice: teacher !== 'siteorigin' },
          !!run.delegation
        )
      : destination;
    this.emitMessage(run, msg);
    /** Working time the run may use, not counting time spent waiting for the user's answers. */
    const limitMs = ad.provider === 'local' ? LIMITS.localActiveMs : LIMITS.activeMs;
    const timeLimit = `the ${Math.round(limitMs / 60_000)}-minute time limit`;
    // One that waited its turn (#5169), or was sent while another conversation's request held the site, starts on its
    // own conversation's design (#5170), put there now if the site holds another's.
    const away =
      ask || ctl.carried || run.target === 'draft' || !(run.waited || run.designLater) ? null : await this.designAtStart(run, session);
    // Stopped while it was put there: the design stays, a step Undo takes back, and the request ends here.
    if (signal.aborted) {
      await endBeforeWork('cancelled', 'Stopped.');
      return;
    }
    if (away) {
      await finish('failed', away, { error: away });
      return;
    }
    // A handed-off attempt already holds the checkpoint its rollback took (#3866).
    const lockErr = ask || ctl.carried ? null : await session.beginRun(runId, run.conversationId, run.designs);
    if (lockErr) {
      await finish('failed', lockErr, { error: lockErr });
      return;
    }
    // A page removed since the request was sent (a removal already on its way lands before the lock) leaves nothing it
    // may change: the run lets go of the project and ends before anything is sent. So does an entry or a layout (#679).
    const entrySent = userMsg.context?.post;
    const entryGone = !!entrySent && !liveEntry(session.state, entrySent.collectionId, entrySent.entryId);
    const layoutSent = userMsg.context?.template;
    const layoutGone =
      !!layoutSent && !liveLayout(session.state, { kind: layoutSent.archive ? 'archive' : 'template', id: layoutSent.collectionId });
    // So do layers selected together (#2064) of which one has gone, or left the others, since the request was checked:
    // an edit already on its way lands before the lock, and the request is never carried out on only some of them.
    const sent = userMsg.context;
    const groupMoved =
      !!sent?.additionalSelections && selectionGroupProblem(session.state, sent.selection, sent.additionalSelections) !== null;
    // So does Make it my own (#3478) for a theme component that can't be made the author's own now: gone with its theme,
    // refused since (Content mode turned on), or with no release of its theme here to read.
    const rebuildSent = !ask && sent?.task === 'rebuild' ? sent.rebuild : undefined;
    const rebuildOf = rebuildSent ? themeDefinition(session.state, rebuildSent.definitionId) : undefined;
    let rebuildGone: string | null = null;
    if (rebuildSent) {
      rebuildGone = !rebuildOf
        ? `“${rebuildSent.name}” is no longer in the site or its theme.`
        : (rebuildRefusal(rebuildOf) ??
          (contentModeOn(session.state)
            ? 'Content mode is on: the site’s design is protected, so no component can be made your own.'
            : null));
      // Read once, here: a request that can't be given the original never runs as an ordinary one.
      if (!rebuildGone && rebuildOf) {
        // Read in the room this model's window leaves; at the default size when the model can't say.
        let scale: number | undefined;
        try {
          scale = designReferenceScale(adCaps().contextWindowTokens);
        } catch {
          scale = undefined;
        }
        // A brief that can't be read leaves nothing to rebuild from: refused below, letting go of the project.
        try {
          rebuild = rebuildBrief(session.state, rebuildOf, scale);
        } catch {
          rebuild = null;
        }
        if (rebuild) rebuildPin = { sourceId: rebuild.definitionId };
        else rebuildGone = `No release of the theme “${rebuildOf.name}” comes from is here to rebuild it from.`;
      }
    }
    // So does one that waited its turn (#5169) for an element or a component design that has gone meanwhile.
    let waitedGone = !ask && run.waited ? waitedTargetGone(session.state, sent, run.selected) : null;
    // A code component's source changes only with Developer mode, which may have been turned off meanwhile.
    const waitedCode =
      !ask && run.waited && sent?.component && Object.hasOwn(session.state.components, sent.component.id)
        ? session.state.components[sent.component.id]
        : undefined;
    // A setting that can't be read leaves it to the tools, which offer no source change without Developer mode.
    if (!waitedGone && waitedCode?.kind === 'code' && !((await this.deps.codeEnabled?.().catch(() => true)) ?? true))
      waitedGone = codeModeOff(waitedCode.name);
    if (
      !ask &&
      ((userMsg.context?.scope === 'page' && !Object.hasOwn(session.state.pages, userMsg.context.pageId)) ||
        entryGone ||
        layoutGone ||
        groupMoved ||
        rebuildGone ||
        waitedGone)
    ) {
      const entryGoneText = entryGone
        ? (() => {
            const l = entryLabel(entrySent!.title, postEntryNoun(entrySent, session.state));
            return `${l[0].toUpperCase()}${l.slice(1)} is no longer in the site.`;
          })()
        : '';
      const gone = rebuildGone
        ? rebuildGone
        : waitedGone
          ? waitedGone
          : groupMoved
            ? 'Some of the selected layers are no longer where they were.'
            : entryGone
              ? entryGoneText
              : layoutGone
                ? `The ${typeof layoutSent!.name === 'string' && layoutSent!.name.trim() ? layoutSent!.name.trim() : 'collection'} ${layoutSent!.archive ? 'index layout' : 'layout'} is no longer in the site.`
                : `${userMsg.context!.pageTitle || 'That page'} is no longer in the site.`;
      try {
        await session.abortRun();
      } catch (e) {
        // Nothing was changed, but the project may still be held: never reported as a clean end.
        const why = (e as Error).message;
        await finish('failed', `${gone} The request could not let go of the project (${why}). Reopen the project before going on.`, {
          error: why
        });
        return;
      }
      await finish('failed', `${gone} ${UNCHANGED}`, {
        error: rebuildGone
          ? 'rebuild refused'
          : waitedGone
            ? 'target removed'
            : groupMoved
              ? 'layers moved'
              : entryGone
                ? 'entry removed'
                : layoutGone
                  ? 'layout removed'
                  : 'page removed'
      });
      return;
    }
    // Moved to where a History step leaves the project (#2012): what the run changes is measured from there.
    let startState = structuredClone(session.state);
    // A question reads the site as it was asked about, even while the author goes on editing it.
    const startRevision = session.revision;
    // Problems the project already had (including components that already fail to build) are not the run's. Each is
    // known by where it is (`diagnosticKey`, as the save gate tells them, so a rename is not one) and counted: the same
    // message somewhere new is a new problem. Read with the state a question answers about, before anything is awaited.
    // A collaborator's request hears nothing of the project's external sources, whose problems name them.
    const projectDiagnostics = (): Diagnostic[] =>
      run.delegation
        ? session.diagnostics().filter((d) => !d.code?.startsWith('SOURCE_') && d.owner?.kind !== 'source')
        : session.diagnostics();
    let startDiagnostics: Diagnostic[] = projectDiagnostics();
    /** History as the request starts: whether each earlier turn's change is in the site it reads. */
    const steps = session.historyInfo();
    /** The project the run reads: as asked about for a question, as it is now for an edit. */
    // A collaborator's request reads the project as guests are given it in this respect: without the author's brief,
    // to-do list and external sources (shared/live/snapshot.ts). Its changes are still checked against the project as it is.
    let guestRead: { from: ProjectState; view: ProjectState } | null = null;
    const guestView = (state: ProjectState): ProjectState => {
      if (guestRead?.from !== state)
        guestRead = { from: state, view: { ...state, brief: undefined, tasks: undefined, sources: undefined } };
      return guestRead.view;
    };
    // A collaborator's question reads the site as it was asked about, as guests are given it (#1806).
    const readState = () =>
      ask ? (run.delegation ? guestView(startState) : startState) : run.delegation ? guestView(session.state) : session.state;
    const readRevision = () => (ask ? startRevision : session.revision);
    /**
     * A question's check of the live site (validate_project builds the project as it is now, inspect_layout measures
     * what the preview serves now) speaks for the site it is about only while the author has not changed it since, and a
     * measurement only when the preview served that revision: otherwise it found what a newer site does, and says so.
     */
    const askedAbout = (name: string, outcome: ResultOutcome): ResultOutcome => {
      if (!outcome.ok || (name !== 'validate_project' && name !== 'inspect_layout')) return outcome;
      // Checking the documents alone (validation's default profile) reads only the site as asked about.
      if (name === 'validate_project' && (outcome.content as { profile?: unknown }).profile === 'schema') return outcome;
      const content = outcome.content as { pageId?: unknown; viewport?: unknown; report?: { previewRevision?: unknown } };
      const served = name === 'inspect_layout' ? content.report?.previewRevision : startRevision;
      if (session.revision === startRevision && served === startRevision) return outcome;
      const details = name === 'inspect_layout' ? { details: { pageId: content.pageId, viewport: content.viewport } } : {};
      if (session.revision === startRevision)
        return stamp(
          toolError(
            'VALIDATION_FAILED',
            'Layout could not be inspected: the preview did not say it served the site this question is about.',
            details
          ),
          startRevision
        );
      const what = name === 'inspect_layout' ? 'the page could not be measured as it was' : 'it could not be validated as it was';
      return stamp(
        toolError(
          'STALE_REVISION',
          `The site has changed since this question was asked, so ${what}. Answer from what you read, and tell the author to ask again to check the site as it is now.`,
          { recoverable: false, ...details }
        ),
        startRevision
      );
    };
    let authority: Authority = await withCodePartTexts(session, requestAuthority(userMsg.context, session.state));
    /** What the selected part of a code component shows, read as the request started: the tools and the context say it too. */
    const partTexts = authority.kind === 'selection' ? authority.part?.texts : undefined;
    const startedSite = authority.kind === 'site';
    /** The collection layout open on the canvas as the request was sent: what it is about, even once it may change more (#1961). */
    const shownLayout: { owner: LayoutOwner; label: string } | null =
      authority.kind === 'template'
        ? { owner: authority.owner, label: authority.label }
        : userMsg.context?.template && !userMsg.context.post && !userMsg.context.component
          ? (() => {
              const owner: LayoutOwner = {
                kind: userMsg.context.template.archive ? 'archive' : 'template',
                id: userMsg.context.template.collectionId
              };
              return { owner, label: layoutLabel(session.state, owner) };
            })()
          : null;
    /** A request about a component's own design keeps the tools for it, even after the user widens it. */
    const definitionRun = authority.kind === 'component' || (authority.kind === 'selection' && authority.owner.kind === 'component');
    /** A new component asked for from the Create component dialog (or a "continue" of one), which the whole site may hold. */
    const componentTask =
      !ask &&
      authority.kind === 'site' &&
      (userMsg.context?.task === 'component' || (CONTINUE.test(userMsg.text) && requestTask === 'component'));
    /** The request as its tools are chosen from: a pinned note quoted in it (Fix with AI, #2000) is a participant's words, never the author's,
     *  and code added from the code editor (#4545) is material to read, never the author asking for anything. */
    const gateText = withoutNoteFeedback(maskCode(userMsg.text));
    /** And the request a "Continue" carries on, read the same way. */
    const requestGate = request ? withoutNoteFeedback(maskCode(request)) : request;
    /** A request typed into the chat that asks for a component (or a "continue" of one): a small site run is given the tool that builds one whole. */
    const componentAsked =
      !ask && (asksForComponent(gateText) || (CONTINUE.test(gateText) && !!requestGate && asksForComponent(requestGate)));
    const svelteAsked = /\bsvelte\b/i.test(gateText);
    // So does a request for a collection: a small site run is then offered the tools that make and show one.
    const collectionAsked =
      !ask &&
      (asksForCollection(gateText, session.state) ||
        (CONTINUE.test(gateText) && !!requestGate && asksForCollection(requestGate, session.state)));
    const sourceAsked =
      asksForSource(gateText, session.state) || (CONTINUE.test(gateText) && !!requestGate && asksForSource(requestGate, session.state));
    const performanceAsked = asksForPerformance(gateText) || (CONTINUE.test(gateText) && !!requestGate && asksForPerformance(requestGate));
    /** The author asks to find words, or change them wherever they are (#1948): only then is a run that may change the site offered the site-wide search and replace. */
    const contentAsked = asksToFindText(gateText) || (CONTINUE.test(gateText) && !!requestGate && asksToFindText(requestGate));
    /** The author asks for blocks in a section's slots (#2033): only then does the page tool type the blocks each slot takes. */
    const blockAsked =
      asksForBlocks(gateText, session.state) || (CONTINUE.test(gateText) && !!requestGate && asksForBlocks(requestGate, session.state));
    /** A request about the site's own API endpoints (#1974): only then is a run offered their tools. */
    const endpointAsked = asksForEndpoint(gateText) || (CONTINUE.test(gateText) && !!requestGate && asksForEndpoint(requestGate));
    /** A request about the site's shop (#3222): only then is a run offered the Shopify tools. */
    const shopifyAsked =
      asksForShopify(gateText, session.state) || (CONTINUE.test(gateText) && !!requestGate && asksForShopify(requestGate, session.state));
    // The brief is the author's own (#518): only their own message, asking in so many words, lets a run change it
    // (#1407). Never a guest's, a question, or the request a "Continue" carries on. A layout's run is offered it once the
    // author lets it change more than the layout (withBriefTool).
    // An item the message names with `@` (#1999) is read as its kind alone: its name never asks for anything.
    const briefAllowance = !ask && !run.delegation ? briefWriteIntent(maskMentions(gateText), session.state) : null;
    // So is the to-do list (#1928): only the author's own message, asking in so many words, offers its tool, with only the
    // actions it asks for.
    const taskAllowance = !ask && !run.delegation ? taskWriteIntent(maskMentions(gateText)) : null;
    /** The author's request is about the to-do list: a run without read_project is given the list's own read. */
    const tasksAsked = !run.delegation && asksAboutTasks(maskMentions(gateText));
    /**
     * Tools offered only when the request needs them (#2342, tool-groups.ts): going to a page or an editor view (#1357,
     * #1406), saved versions (#1947), client review editions (#1984), a file to save (#1926) and the personal library
     * (#1970). A group is open from the first step when the app recognises the author's own words for it (`groupAsked`),
     * and from the step after the model asks for it with request_tools otherwise, whatever language the request is in.
     * Each is only ever offered where the run could be given it at all (`groupPossible`): never to a collaborator's
     * request, which never moves the host's editor; a question only reads, goes somewhere or makes a file; and a project
     * open read-only, whose conversations are never written, makes no file and imports nothing.
     */
    const groupPossible = (g: ToolGroup): boolean => {
      // A guest's request is offered only the domains it could be given (#3863): never the host's editor, files or library.
      if (run.delegation && !DOMAIN_GROUPS.has(g)) return false;
      // A new component from Create component has what building one takes, the same on every "continue" of it.
      if (componentTask && DOMAIN_GROUPS.has(g) && !(nativeMenu && COMPONENT_BUILD_GROUPS.has(g))) return false;
      switch (g) {
        case 'open_page':
        case 'editor_views':
          return true;
        case 'import_posts':
          return !session.readOnly;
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
          return ask || toolCaps.toolSelection === 'compact' || (toolCaps.toolSelection === 'progressive' && !smallRun());
        case 'structure':
          return !ask && (toolCaps.toolSelection === 'compact' || (toolCaps.toolSelection === 'progressive' && !smallRun()));
        case 'site_settings':
          return !ask && toolCaps.toolSelection === 'progressive' && !smallRun();
        case 'section_details':
          return !ask && (shortCatalogue() || (toolCaps.toolSelection === 'progressive' && !smallRun()));
        case 'page_options':
          return !ask && toolCaps.toolSelection === 'compact';
        case 'component_details':
          return !ask && !run.delegation && nativeMenu;
        case 'ask_author':
          return ask && toolCaps.toolSelection === 'compact';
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
          return (toolCaps.toolSelection === 'progressive' || toolCaps.toolSelection === 'compact') && (!run.delegation || ask);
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
          return !run.delegation && !!runHost.controlPreview;
        case 'undo_redo':
          return !run.delegation && !ask && !!session.stepHistoryForRun && !CONTINUE.test(gateText);
        case 'performance':
          return !run.delegation;
      }
    };
    /** The request as the gates read it: an item the message names with `@` (#1999) is read as its kind alone. */
    const masked = maskMentions(gateText);
    /**
     * The author asks for distinct design directions to choose between (#5179): offered as cards in a question or an
     * edit of the author's own, never in a guest's request, a variation's (which tries one) or Content mode (the
     * design is not the AI's to change), nor to a small model (smallRun), whose window and schema it would cost.
     */
    const directionsAsked =
      !run.delegation &&
      run.target !== 'draft' &&
      !contentModeOn(session.state) &&
      // Cards it could never branch (asked beside another conversation's request, with no design of its own) are not offered.
      session.directionsReady?.(run.conversationId) !== false &&
      asksForDirections(masked);
    /** The author's words for the library asked for in a "continue" too: the request it carries on is theirs. */
    const libraryAsked = (asks: (text: string) => boolean) =>
      asks(masked) || (CONTINUE.test(gateText) && !!requestGate && asks(maskMentions(requestGate)));
    /** What the author wrote in this conversation, this request included: their own words, without a note quoted in them. */
    const authorTexts = [userMsg, ...earlier]
      .filter((m) => m?.role === 'user' && typeof m.text === 'string')
      .map((m) => withoutNoteFeedback(maskCode(m.text)));
    const groupAsked: Record<ToolGroup, boolean> = {
      open_page: asksToOpenPage(gateText, session.state),
      editor_views: asksToOpenInEditor(gateText, session.state),
      import_posts: asksToOpenInEditor(gateText, session.state) && asksToImportPosts(gateText),
      versions: asksAboutVersions(masked),
      // Restoring one names it: a version of the site, or one of the project's saved versions by name.
      restore_version:
        asksAboutVersions(masked) &&
        asksToRestoreVersion(masked, session.versionsInfo ? session.versionsInfo().list.flatMap((v) => [v.name, v.id]) : []),
      save_version: asksToSaveVersion(masked),
      review_editions: asksForReviewEdition(masked),
      // Asking which there are lists them, and captures nothing.
      capture_review_edition: asksForReviewEdition(masked) && asksToCaptureReviewEdition(masked),
      download:
        asksForDownload(masked) ||
        (CONTINUE.test(gateText) && !!requestGate && asksForDownload(maskMentions(requestGate))) ||
        // A conversation that has made one goes on offering it: "make another for the French pages".
        earlier.some((m) => m?.role === 'assistant' && storedGeneratedFiles(m.result?.files).length > 0),
      save_to_library: libraryAsked(asksToSaveToLibrary),
      use_library: libraryAsked(asksToUseLibrary),
      // A conversation about rebuilding a site goes on offering it: "now do the pricing page".
      import_images: asksToImportImages(masked) || authorTexts.some((t) => asksToImportImages(maskMentions(t))),
      // The domains (#3863), a step sooner for a larger model's plain English request (see smallRun).
      collection_entries: collectionAsked,
      collection_schema: collectionAsked && /\b(collections?|fields?|categories|taxonomy|tags?|schema|content type)\b/i.test(gateText),
      collection_layouts: collectionAsked && /\b(layouts?|templates?|indexes|index|archives?)\b/i.test(gateText),
      // Convenience shortcuts only. A model can ask for any applicable domain with request_tools, in any language.
      brand: /\b(brand(?:ing)?|palette|typography|fonts?|site (?:name|title|logo))\b/i.test(gateText),
      seo: asksForSeo(gateText),
      page_manage: asksToManagePages(gateText),
      data_sources: sourceAsked,
      remove_source: sourceAsked && asksToRemoveSource(gateText, session.state),
      api_endpoints: endpointAsked,
      shop: shopifyAsked,
      preview: asksForPreview(gateText) || asksToShowPage(gateText, session.state),
      undo_redo: asksForHistory(gateText),
      components: componentAsked || svelteAsked,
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
          gateText
        ),
      site_settings: /\b(?:site settings|custom css|head code|change the theme)\b/i.test(gateText),
      assets: /\b(?:assets?|images?|photos?|pictures?|alt text|logo)\b/i.test(gateText),
      checks: /\b(?:validate|validation|check (?:the )?layout|overflow|clipping|broken links?)\b/i.test(gateText),
      advanced_styles: /\b(?:style presets?|design tokens?|scroll motion|clip path|backdrop blur|blend modes?)\b/i.test(gateText)
    };
    /** The groups the model opened with request_tools in this run, with those they bring: never carried to the next request. */
    const requested = new Set<ToolGroup>();
    /**
     * Those of them the pre-turn tool router opened before the first step (#5501), which count as the model's own reading
     * of the request (a write among them asks the author first), kept apart so learning mode can tell them apart.
     */
    const routed = new Set<ToolGroup>();
    /** The router has been asked for this run, or will not be. */
    let routerAsked = false;
    /**
     * The compaction setting, held for the first step asked again after the router (#5501): only that step weighs it,
     * never a later one or another tier's attempt.
     */
    let compactRetry: { setting: number | 'off' | null | undefined } | null = null;
    const macros = newMacroMemory();
    /** The groups request_tools offered on a teacher's first request (#5498): what its recording says the run chose from. */
    let firstMenu: { initialMenu: ToolGroup[]; initialGroupTools: Record<string, string[]> } | undefined;
    /**
     * A small model's run (#3863): it chooses its domains itself, through request_tools, so its first step's tools never
     * hang on the words a request happens to use, in English or any other language ("Watch our videos" asks for no
     * blocks). A larger model's run keeps the shortcut, as its tools for them cost its window little.
     */
    const smallRun = () => onlyFocused || focusedTools(toolCaps);
    const shortCatalogue = () =>
      toolCaps.toolCalling === 'constrained-json' && (toolCaps.toolSelection === 'compact' || toolCaps.toolSelection === 'progressive');
    // Start the grammar with the request's relevant worked examples and the sections already in view.
    // No keyword determines access. The complete catalogue is one request away in any language.
    let sectionSample: { revision: number; pageId: string; ids: string[] } | undefined;
    const firstSections = () => {
      if (!shortCatalogue() || ask || componentTask || rebuild || (authority.kind !== 'page' && authority.kind !== 'site'))
        return undefined;
      const state = session.state;
      const pageId = authority.kind === 'page' ? authority.pageId : (userMsg.context?.pageId ?? state.site.homePageId);
      const revision = session.revision;
      if (sectionSample?.revision === revision && sectionSample.pageId === pageId) return sectionSample.ids;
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
      sectionSample = { revision, pageId, ids };
      return ids;
    };
    /**
     * The groups the author's words open from the first step. None in a teacher's run (#4919, #5498): its recordings teach
     * the student to choose every group itself, through request_tools, whatever words or language a request uses.
     */
    const wordsOpen = (g: ToolGroup): boolean =>
      !teacher && groupAsked[g] && !(DOMAIN_GROUPS.has(g) && (smallRun() || toolCaps.prompt === 'minimal'));
    /**
     * The edit groups the design branches the request names changed (#5178): their sections and components, open from
     * the first step whatever words the request uses ("Merge @A and @B"), a small model's run's too, as the branches say
     * what the work is. Read as branches are, so one a message sent into the run names opens its groups from the next step.
     */
    let branchGroups: { from: number; groups: ReadonlySet<ToolGroup> } = { from: -1, groups: new Set() };
    const branchOpen = (g: ToolGroup): boolean => {
      if (branchGroups.from !== branchSources.size)
        branchGroups = { from: branchSources.size, groups: new Set(groupsForBranches([...branchSources.values()].map((b) => b.diff))) };
      return branchGroups.groups.has(g);
    };
    /**
     * The group a whole-site request's editor view is directly about, open from its first step whatever its words
     * (#5496): the SEO view's search settings, the open post's entries and the open collection layout's layouts. Read
     * against the run's reach now, so a run the author lets reach the whole site part way through opens it then.
     */
    const viewOpen = (g: ToolGroup): boolean => {
      if (authority.kind !== 'site') return false;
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
    };
    const groupOpen = (g: ToolGroup): boolean =>
      groupPossible(g) &&
      (wordsOpen(g) ||
        requested.has(g) ||
        branchOpen(g) ||
        viewOpen(g) ||
        // A rejected page returns repair instructions. Its next call must be able to name the failed sections.
        (g === 'page_options' && macros.drafts.size > 0));
    /** A write opened only by the model's reading of the request asks the author first, each time (CONFIRMED_GROUPS). */
    const confirmsWrite = (g: ToolGroup): boolean => CONFIRMED_GROUPS.has(g) && requested.has(g) && !groupAsked[g];
    /**
     * The author asks about pinned notes (#2000): only their own request reads them, never a guest's, and pins or
     * resolves them only as it asks. A request that names notes by ID resolves those alone.
     */
    const notesWanted = !run.delegation && runHost.notes ? notesAsked(maskMentions(userMsg.text)) : null;
    const noteStage = new NoteStage();
    // Stopped while preparing: the run is ending, not running.
    if (!signal.aborted) this.setStatus(run, 'running');
    /** The build's errors as an edit starts (a question compiles nothing). */
    // Stopped meanwhile, the run ends without waiting for the build (it goes on in its workers, its result unused).
    const startBuild: Diagnostic[] = ask ? [] : await untilStopped(runHost.compileAll(), signal).catch(() => []);
    const baseline = new Map<string, number>();
    const countBaseline = (diags: Diagnostic[]) => {
      baseline.clear();
      for (const d of diags) if (d.severity === 'error') baseline.set(diagnosticKey(d), (baseline.get(diagnosticKey(d)) ?? 0) + 1);
    };
    if (!ask) countBaseline([...startDiagnostics, ...startBuild]);
    /** The errors among `diags` the run introduced, and those it found already there (each one matched once). */
    const sortErrors = (diags: Diagnostic[]) => {
      const left = new Map(baseline);
      const fresh: Diagnostic[] = [];
      const known: Diagnostic[] = [];
      for (const d of diags) {
        // A link to a draft is often what was asked for (a page published next); the website export says so itself.
        if (d.severity !== 'error' || stopsExportOnly(d)) continue;
        const n = left.get(diagnosticKey(d)) ?? 0;
        if (n > 0) {
          left.set(diagnosticKey(d), n - 1);
          known.push(d);
        } else fresh.push(d);
      }
      return { fresh, known };
    };
    /** Reusability warnings the run brought in on the components it made or changed. */
    const freshReusability = (diags: Diagnostic[]) =>
      introducedReusability(startDiagnostics, diags, () => changedComponents(startState, session.state));

    /** A collaborator's request (RunDelegation): held to what that guest could change by hand. */
    const delegation = run.delegation;
    // Never code for a collaborator, whatever the host's Developer mode says: code runs on the host's computer.
    const codeEnabled = delegation ? false : ((await this.deps.codeEnabled?.()) ?? true);
    /** The author's personal component library (#1970): never a guest's to read, since it is this computer's. */
    const library = delegation ? null : (runHost.library?.() ?? null);
    // A guest's request adds no fonts: in a live session the host adds them, as the editor says (#2284).
    const fontLibrary = delegation || ask ? null : (runHost.fontLibrary?.() ?? null);
    // A guest's request imports no images: they come into the host's library, from the host's computer (#3272).
    const imageLibrary = delegation || ask ? null : (runHost.images?.() ?? null);
    // The site's own API endpoints (#1974): only with Developer mode as Settings says it (never taken as on when the app
    // cannot say), never for a collaborator, and only in the project the run started in.
    const endpointHost =
      !delegation && codeEnabled && this.deps.codeEnabled && runHost.endpoints ? runHost.endpoints(session, runId, signal) : null;
    // The site's Shopify store (#3222): never for a collaborator, whose request never reaches which store the site sells
    // from, and only in the project the run started in.
    const shopifyHost = !delegation && runHost.shopify ? runHost.shopify(session, runId, signal) : null;
    // The image describer (#4267): where it would send a picture, read once for the run's prompts, and never a
    // collaborator's, whose request would send the host's pictures from the host's computer.
    // A teacher's (#4919) has none, as its target's chat has none: its pictures never go to another provider.
    const describer =
      !delegation && !teacher && !ad.onDevice && this.deps.describer && runHost.describeImage
        ? await this.deps
            .describer({ provider: ad.provider, model: ad.model, localServer: ad.provider === 'local' ? (ad.localServer ?? null) : null })
            .catch(() => null)
        : null;
    /**
     * The frontier model a hosted attempt may hand one component's code to (#4923, code-writer.ts): the one its route
     * would hand the request on to, as routing chose it when the request was sent, in a chat that routes automatically
     * (a chat sent to one model sends every request there), with Developer mode on as Settings say it (never taken as on
     * when the app cannot say). Never a collaborator's (whose chat never routes), a teacher's (#4919), a question's, or
     * an attempt handed on. Each call asks Settings again before anything is sent (writeCode).
     */
    const codeWriterTarget: RouteTarget | null =
      run.routed &&
      ctl.target?.tier === 'hosted' &&
      !ctl.carried &&
      ctl.next?.tier === 'frontier' &&
      ad.provider === 'siteorigin' &&
      !delegation &&
      !teacher &&
      !ask &&
      codeEnabled &&
      !!this.deps.codeEnabled
        ? ctl.next
        : null;
    const codeWriter = codeWriterTarget ? codeWriterName(codeWriterTarget.recipient) : null;
    /** What the describer made of each library picture this run had described, for the result card. */
    const described = new Map<string, Described>();
    /** The author asked for a picture to be decorative, in their request or an answer to the run's question. */
    // This request's own words and answers, read as the guard asks (an answer given during this run counts), and, for a
    // Continue that carries a request on (`continuing`, below), that request's words and every answer since it: an
    // earlier request's say-so is about another picture.
    const saidDecorative = () => {
      const since = continuing ? earlier.slice(earlier.findLastIndex((m) => m.role === 'user' && m.text === request) + 1) : [];
      const mentions = (t: string) => /\bdecorative\b/i.test(t);
      // An answer is about decorative when its question was ("No" to "Mark it decorative?" is a no). A picture chosen in
      // answer (its name may say anything) is not words about it.
      const said = (m: ChatMessage) =>
        (Array.isArray(m.questions) ? m.questions : [])
          .filter((q) => !q.answeredAssetId && typeof q.answered === 'string')
          .map((q) => ({ about: mentions(q.text ?? '') || mentions(q.answered!), yes: asksDecorative(q.answered!) }));
      const text = (t: string) => ({ about: mentions(t), yes: asksDecorative(t) });
      // In the order the author said them: the latest words about decorative decide, so a later no undoes an earlier yes.
      const words = [
        text(continuing ? maskCode(request ?? '') : ''),
        ...since.flatMap(said),
        text(withoutNoteFeedback(maskCode(userMsg.text))),
        ...said(msg)
      ];
      return words.findLast((w) => w.about)?.yes === true;
    };
    /**
     * A run the user could turn Developer mode on for, whose answer says the request needs it, offers Settings at that
     * switch. So does one that changed nothing after a question on the way said so ("Build a static version instead?",
     * answered no); one that went on to build what the user accepted instead does not.
     */
    const needs = (text: string, unchanged = false): { needs?: 'developer-mode' } =>
      !codeEnabled &&
      !delegation &&
      [text, ...(unchanged ? (msg.questions ?? []).map((q) => q.text) : [])].some((t) => SAYS_DEVELOPER_MODE.test(t))
        ? { needs: 'developer-mode' }
        : {};
    /**
     * The run's History step, which names the guest a collaborator's request was for. Its access is asked once more as
     * the run is decided: one taken away while it finished leaves nothing of it.
     */
    const completeRun = async (named: string, versions: string[] = []) => {
      // A run that changed only the brief is named for that, never with the request's (or the reply's) private words.
      const label = briefOnly(executedOps) ? BRIEF_RUN_LABEL : tasksOnly(executedOps) ? TASK_RUN_LABEL : named;
      if (delegation)
        return session.completeRun(
          guestRunLabel(label, delegation.guestName),
          { name: delegation.guestName, grant: delegation.grantId },
          () => !run.abort.signal.aborted && !delegation.check()
        );
      // The pinned notes it pinned or resolved (#2000) are kept with its step, and undone with it: only those that still
      // change something, so Undo never reopens a note someone else resolved meanwhile.
      const notes = noteStage.changes().length ? await stillApplying(noteStage.changes(), () => runHost.notes!.list()) : [];
      // A request with a review edition to capture (#1984), or versions to save as it leaves the site (#1947), is
      // stopped, and undone, up to the moment its changes are kept. So is one that stepped History (#2012): kept after a
      // Stop, its changes would take away the step's Redo. Stopped while the notes were read, or as the step is decided,
      // a request that changed notes keeps nothing of it: it is rolled back.
      // So is Make it my own (#3478): its design is kept only as the request it was checked for.
      // So is a variation's (#5176): stopped while its draft waits to be kept, its branch keeps the design it had.
      const stillWanted =
        reviewQueued || versionsQueued.size || stepped || noteStage.changes().length || rebuild || run.target === 'draft'
          ? () => !run.abort.signal.aborted
          : undefined;
      if (!versions.length || !session.completeRunWithVersions)
        return stillWanted ? session.completeRun(label, undefined, stillWanted, notes) : session.completeRun(label);
      // The versions are saved in the same turn of the project's queue as the commit: no edit of the author's lands
      // between the changes and the version that holds them. Stopped once the changes are kept, those not saved yet are not.
      const r = await session.completeRunWithVersions(label, versions, stillWanted, () => signal.aborted, notes);
      if (!r.committed)
        versionsNotSaved(
          'this request changed nothing in the end, so there was nothing new to save. Ask for it again to save the site as it is.'
        );
      for (const v of r.versions) {
        if (v.ok) savedVersions.set(`\u0000after:${versionNameKey(v.name)}`, v);
        else
          versionChecks.push({
            status: 'issue',
            text: `The version "${v.name}" was not saved: ${v.message === 'Canceled' ? 'the request was stopped after its changes were kept.' : (v.message ?? 'it could not be saved.')}`
          });
      }
      versionsQueued.clear();
      return r.committed;
    };
    const selected = selectionTarget(userMsg.context?.selection);
    if (selected && partTexts) selected.texts = partTexts;
    /** The component design the run starts limited to, if any: its definition tools address it for the whole turn. */
    const startDefinition = definitionTarget(authority);
    // Read once: a window a local server reports part way through the run must not take away a tool it already used.
    const capabilities = adCaps();
    const nativeMenu = capabilities.toolSelection === 'compact' && capabilities.toolCalling === 'native';
    /** The model reads its tools as signatures in the prompt and answers in grammar-constrained JSON. */
    const constrainedJson = capabilities.toolCalling === 'constrained-json';
    /**
     * The model was fine-tuned for Builder (#3862): it gets the short system message, its tools with their short
     * descriptions and no parameter descriptions (#5499), and an editor context with no examples or indentation.
     */
    const minimal = capabilities.prompt === 'minimal';
    /**
     * The tools the run's last request went out with, in their order (#5497): the next keeps them where they were and
     * adds what is new after them, so a server's prefix cache reads back all it can. Set as a request is sent, and
     * cleared when the run narrows to other tools before its first answer.
     */
    let sentOrder: string[] = [];
    /**
     * A run's tools as they go out (#2072): those that stay as they are first, for a provider's cache, a small model's
     * too (#5497), then those made from the project; from the second request on, those already sent where they were.
     */
    const wireTools = (run: RunTools): { tools: ToolDefinition[]; stableTools?: number } => {
      const tools = minimal ? run.tools.map(minimalTool) : run.tools;
      return wireOrder(tools, sentOrder, [...requested], run.widenable);
    };
    /** Set on the first turn, before any call, when the model's window cannot hold the request beside the general tools. */
    let onlyFocused = false;
    /**
     * What the tools are chosen for: the capabilities read at the start, with the smaller window a server reported when it
     * refused the run's first request, if the tools that window chooses make that request smaller (#3862).
     */
    let toolCaps = capabilities;
    /** Cleared on the first turn, before any call, when the request fits the model's window only without the brief. */
    // The brief is the author's own, kept from guests (shared/live/snapshot.ts): a collaborator's request never reads it.
    let briefShown = !delegation;
    /**
     * The History step this request took, when the author asked it to undo or redo (#1405): the author's own step, which
     * stays however the run ends. The run goes on from where it leaves the project (#2012), so a change asked for after
     * it is the run's own, undone with the run.
     */
    let stepped: { direction: 'undo' | 'redo'; steps: number; label?: string } | null = null;
    /** After the step, the last change the run tried was refused and none landed after it: the request is not finished. */
    let followUpRefused = false;
    /** A change landed after the step, whether or not the session still holds it as the run's (a commit that failed part way). */
    let landedAfterStep = false;
    /** The step as the card lists it: a change already in History, never one this turn's Undo takes back. */
    const stepChanges = (): ChatChange[] => (stepped ? [{ label: steppedText(stepped), historyStep: stepped.direction }] : []);
    /**
     * The saved version this request restored (#1947): the author's own step, as History's restore is, and its one change.
     * The run lets go of the project for it, so it can change nothing more.
     */
    let restored: { name: string } | null = null;
    /** The author declined, in this response, a write the model opened itself (#2342): set by confirmWrite, cleared per response. */
    let declinedWrite = false;
    /**
     * The editor's own controls (#1405), for the author's own requests: a guest's request never moves the host's view
     * or History. Undo and Redo only for a request that may change the site, from a session that can run them.
     */
    const editor: EditorTools = delegation
      ? {}
      : // A "continue" carries on a request that may have stepped History already: it never steps it again.
        {
          preview: !!runHost.controlPreview,
          history: !ask && !!session.stepHistoryForRun && !CONTINUE.test(gateText),
          asked: { preview: asksForPreview(gateText) || asksToShowPage(gateText, session.state), history: asksForHistory(gateText) }
        };
    /** What Undo and Redo would step now, read as each step's tools are chosen. */
    const historyNext = () => {
      const h = session.historyInfo();
      const cut = (l: string) => cutAtWord(l, 120);
      return { undoTakesBack: h.undoLabel ? cut(h.undoLabel) : null, redoPutsBack: h.redoLabel ? cut(h.redoLabel) : null };
    };
    /** The text files this request attached (#1925), and every one its run may read: these and the earlier requests' it hears. */
    const requestFiles = messageTextFiles(userMsg);
    const attachedFiles = attachedFileMap([...earlier, userMsg]);
    /**
     * The canvas screenshots this request attached (#4538), shown to the model beside its words throughout the run;
     * later requests hear only what they showed.
     */
    const requestShots = messageScreenshots(userMsg);
    /** The comment pins it sent (#4547), whose crops are among those screenshots. */
    const requestPins = messagePins(userMsg);
    const shots = requestShots.length
      ? await screenshotImages((...parts) => session.local(...parts), requestShots)
      : { images: [], shown: new Set<string>() };
    /**
     * The other conversations the request names with `@` (#5174), and those its steering messages name, each read with
     * its branch's design comparison before the model hears of it: a digest is worked out from what main has, never by
     * a model. One no longer in the project reads as none, so naming it never fails the run.
     */
    const branchSources = new Map<string, BranchSource>();
    const readBranches = async (ids: string[]) => {
      for (const id of new Set(ids)) {
        if (branchSources.has(id) || id === run.conversationId) continue;
        const conversation = await this.readConversation(id).then(
          (s) => structuredClone(s.conversation),
          () => null
        );
        const diff = conversation && session.branchDesignDiff ? await session.branchDesignDiff(id).catch(() => null) : null;
        // The state inspect_variation reads it at (#5178): the head its digest was compared at, or its head now when it
        // could not be compared.
        const head = !conversation
          ? null
          : diff?.ok && diff.head
            ? diff.head
            : session.branchDesignHead
              ? await session.branchDesignHead(id).catch(() => null)
              : null;
        branchSources.set(id, { conversation, diff, head });
      }
    };
    const steerBranches = (steers: ChatSteer[]) =>
      steers.flatMap((s) => conversationMentions(messageMentions(s.text)).map((m) => m.conversationId));
    const requestBranches = conversationMentions(userMsg.context?.mentions);
    await readBranches([...requestBranches.map((m) => m.conversationId), ...steerBranches(turnSteers(msg))]);
    /**
     * The branches a message sent into the run told the model in full digest (#5174): a later one that names one again
     * only names it. Those of the request are not counted, as its digests can be told in short or left out later.
     */
    const toldBranches = new Set<string>();
    /** How the request's branches are told: in full, until the window has no room for that (see the fitting below). */
    let branchDetail: DigestDetail = 'full';
    let branchDigests: { detail: DigestDetail; digests: Map<string, Record<string, unknown>> } | null = null;
    const branchDigest = (m: { conversationId: string }) => {
      if (branchDigests?.detail !== branchDetail)
        branchDigests = {
          detail: branchDetail,
          digests: conversationDigests(requestBranches, branchSources, { detail: branchDetail, currentId: run.conversationId })
        };
      return branchDigests.digests.get(m.conversationId);
    };
    /**
     * The web pages this run may read (#3270): those the author's own words name, in this request (or the one a
     * "Continue" carries on), in an earlier one, in an answer they typed, or in a message they sent into a run that its
     * model heard (#4540). Never a pinned note's words, a choice the model wrote, or a collaborator's request, whose run
     * never reaches the web from the host's computer.
     */
    const webPages = delegation ? null : (this.deps.webPages?.(signal) ?? null);
    const webRoom = newWebRoom(capabilities.contextWindowTokens);
    if (webPages) {
      const typed = (m: ChatMessage) => [
        ...(Array.isArray(m.questions) ? m.questions : []).flatMap((q) => typedAnswer(q) ?? []),
        ...turnSteers(m).flatMap((s) => (s.heard ? [s.text] : []))
      ];
      for (const m of earlier)
        for (const said of m.role === 'user' ? (typeof m.text === 'string' ? [m.text] : []) : typed(m))
          webPages.name(maskMentions(withoutNoteFeedback(maskCode(said))), true);
      webPages.name(masked);
    }
    /** The run's tools, with update_project_brief when the author's message asked to change the brief. A narrower scope
     *  keeps it: the brief and the to-do list are the author's private notes, so the tools' own grants pass a page's or a
     *  selection's scope check without widening it (#2272). */
    const withBriefTool = (t: RunTools): RunTools => {
      if (t.mode === 'layout' || (!briefAllowance && !taskAllowance && !tasksAsked)) return t;
      const tools = [...t.tools, ...(briefAllowance && t.mode !== 'ask' ? [updateBriefTool(briefAllowance.actions)] : [])];
      // A read of the whole list for a set without read_project (a post's, a small model's selection), when the author's
      // request is about it, so a task the prompt does not list (a done one, or one past its first few) can be found.
      if ((taskAllowance || tasksAsked) && !tools.some((x) => x.name === 'read_project')) tools.push(tasksReadTool());
      // The to-do list's tool, with the actions the author asked for.
      if (taskAllowance && t.mode !== 'ask') tools.push(updateTasksTool(taskAllowance));
      return tools.length === t.tools.length ? t : { ...t, tools };
    };
    /**
     * The library's own tools (#1970), when the author's message is about it: saving a component to it, and inserting one
     * from it, which a run limited to less than the site asks to widen for. Never a question's, a guest's, or a run
     * limited to one post or layout.
     */
    const withLibraryTools = (t: RunTools, open: (g: ToolGroup) => boolean): RunTools => {
      const wanted = { save: open('save_to_library'), use: open('use_library') };
      // An image can be wanted in anything a request changes (#3272): a page, a post, a layout or a component.
      if (open('import_images') && t.mode !== 'ask') t = { ...t, tools: [...t.tools, importImageTool()] };
      // The copied component the author attached (#3476) is placed on a page by its own tool, in a run that may change a
      // page: never a question's, a post's, a layout's or a component design's.
      if (
        attachedCopy &&
        (t.mode === 'selection' || t.mode === 'page' || t.mode === 'site' || t.mode === 'general') &&
        (authority.kind === 'site' || authority.kind === 'page' || (authority.kind === 'selection' && authority.owner.kind === 'page'))
      )
        t = { ...t, tools: [...t.tools, attachedComponentTool()] };
      return (wanted.save || wanted.use) && t.mode !== 'ask' && t.mode !== 'layout' && t.mode !== 'entry'
        ? { ...t, tools: [...t.tools, ...libraryTools(wanted).filter((x) => !t.tools.some((y) => y.name === x.name))] }
        : t;
    };
    // Content mode (#2407) has the last word on what is offered, whatever the request, its scope or the brief asks for.
    const stopAsked = asksAboutStopping(gateText);
    const importAsked = asksAboutImportingPosts(gateText);
    const webPageAsked = !!webPages && asksAboutLivePage(masked);
    /** The run's tools with each tool group open as `open` says. */
    const buildTools = (open: (g: ToolGroup) => boolean): RunTools =>
      (run.target === 'draft' ? draftTools : (t: RunTools) => t)(
        contentModeRun(
          withLibraryTools(
            withBriefTool({
              ...(stopAsked ? { stopAsked } : {}),
              ...(webPageAsked ? { webPageAsked } : {}),
              ...(importAsked || (open('import_posts') && !groupAsked.import_posts) ? { importAsked: true } : {}),
              ...toolsForRun({
                // A small model is offered the preview and History controls only when the request asks for them (#3863).
                editor: delegation ? editor : { ...editor, asked: { preview: open('preview'), history: open('undo_redo') } },
                state: session.state,
                selection: authority.kind === 'selection' && !authority.others?.length ? selected : null,
                // Layers selected together are each named by their ID (#2064).
                group: authority.kind === 'selection' && authority.others?.length ? authority.owner : null,
                // A part of a placement (as the run's authority reads it) never changes its component's design.
                ...(authority.kind === 'selection' ? { selectionPart: !!authority.part } : {}),
                widened: authority.kind === 'site' ? selected : null,
                capabilities: toolCaps,
                openGroup: open,
                firstSections: firstSections(),
                codeEnabled,
                // Contract edits are visual changes to managed components: offered whenever the run may change a component's
                // design (the whole site, a component edited everywhere, or a selection inside one), with or without
                // Developer mode.
                definitionOps: canEditContracts(authority),
                definition: definitionRun,
                // Until the user lets the run change more: a small model edits the design with its definition tools.
                definitionTarget: definitionTarget(authority),
                ...(componentTask ? { task: 'component' as const } : rebuild ? { task: 'rebuild' as const } : {}),
                // A small site run sent with a post or layout open, or a component's design, is about it, whatever its words (#1961).
                ...(open('components') || (authority.kind === 'site' && !!userMsg.context?.component) ? { componentRequest: true } : {}),
                ...(svelteAsked && !teacher ? { svelteRequest: true } : {}),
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
                ...(open('restore_version') && authority.kind === 'site' ? { restoreRequest: true } : {}),
                ...(open('review_editions') ? { reviewRequest: true } : {}),
                ...(open('capture_review_edition') ? { captureRequest: true } : {}),
                ...(open('download') ? { downloadRequest: true } : {}),
                ...(directionsAsked && !smallRun() ? { directionsRequest: true } : {}),
                ...(webPages?.named() && this.deps.inspectWebsite ? { websiteRequest: true } : {}),
                // Another conversation the request or a message sent into the run names (#5178): its design can be read exactly.
                ...(branchSources.size && !delegation ? { variationRequest: true } : {}),
                ...(describer ? { describer } : {}),
                ...(codeWriter ? { codeWriter } : {}),
                ...(notesWanted?.list ? { notesRequest: notesWanted } : {}),
                attachedImages: !!userMsg.images?.length,
                attachedFiles: attachedFiles.size > 0,
                ...(webPages?.named() ? { webPages: true } : {}),
                ask,
                focused: onlyFocused,
                page:
                  authority.kind === 'page' && Object.hasOwn(session.state.pages, authority.pageId)
                    ? { route: session.state.pages[authority.pageId].route }
                    : null,
                entry: authority.kind === 'entry' ? { collectionId: authority.collectionId, entryId: authority.entryId } : null,
                layout: authority.kind === 'template' ? { owner: authority.owner } : null
              })
            }),
            open
          ),
          session.state
        )
      );
    /**
     * The groups this step could be given and has not been (#2342): those whose tools the run would have with every group
     * it may be given open, and does not have now, or has with other parameters (SCHEMA_GROUPS, #3863).
     */
    const groupMenu = (actual: RunTools): { menu: ToolGroup[]; probe?: RunTools } => {
      const closed = TOOL_GROUPS.filter((g) => groupPossible(g) && !groupOpen(g));
      if (!closed.length) return { menu: [] };
      const probe = buildTools(groupPossible);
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
              (name) => name !== 'apply_operations' && (ask || !['read_component', 'search_components'].includes(name))
            )
          );
        if (!changesTools(actual, probe, GROUP_TOOLS[g])) return false;
        if (!SCHEMA_GROUPS.has(g)) return addsTools(actual, probe, GROUP_TOOLS[g]);
        const alone = new Set<ToolGroup>([g, ...(GROUP_IMPLIES[g] ?? [])]);
        return changesTools(
          actual,
          buildTools((x) => groupOpen(x) || (alone.has(x) && groupPossible(x))),
          GROUP_TOOLS[g]
        );
      });
      return { menu, probe };
    };
    const openedTools = (before: RunTools, next: RunTools, groups: ToolGroup[]) =>
      [...new Set(groups.flatMap((g) => [g, ...(GROUP_IMPLIES[g] ?? [])]).flatMap((g) => groupTools(g, before.operationGroups)))].filter(
        (name) => changesTools(before, next, [name])
      );
    /** For recording only, once per teacher run. Probe each choice independently before the project or scope changes.
     * E.g. advanced_styles can widen operations, expose a selection tool or expose a component tool, depending on the view. */
    const describeFirstMenu = (before: RunTools, initialMenu: ToolGroup[]) => {
      const initialGroupTools: Record<string, string[]> = {};
      for (const group of initialMenu) {
        const asked = new Set<ToolGroup>([group, ...(GROUP_IMPLIES[group] ?? [])]);
        const next = buildTools((g) => groupOpen(g) || (asked.has(g) && groupPossible(g)));
        initialGroupTools[group] = openedTools(before, next, [group]);
      }
      return { initialMenu, initialGroupTools };
    };
    /** Re-chosen each turn, because the user can widen a selection run to the whole site part way through, and the model can ask for more. */
    const runTools = (): RunTools => {
      const actual = buildTools(groupOpen);
      // Make it my own (#3478) keeps to its own tools, whatever the request's words or the run's reach would add.
      // Its prompt names no describer either: describe_image is not among them.
      if (rebuild) {
        const { describer: _describer, ...kept } = actual;
        return { ...kept, tools: actual.tools.filter((t) => REBUILD_TOOLS.includes(t.name as ToolName)), rebuild };
      }
      const { menu, probe } = groupMenu(actual);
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
    };
    let current = runTools();
    /** Pages this request tried to create in a change that never landed. */
    const wanted: WantedPage[] = [];
    /** A page this run asks for is owed only where one can be made: Content mode (#2407) refuses every new page. */
    const owe = (p: Parameters<typeof rememberPage>[1]) => {
      if (!contentModeOn(session.state)) rememberPage(wanted, p);
    };
    // "Continue" after an unfinished request still owes the pages that one never created.
    /** Where the messages replayed in full start; anything before it reaches the model through the summary. */
    let replayFrom = start;
    const before = [...earlier.slice(replayFrom)].reverse().find((h) => h.role === 'assistant');
    const previousTurn = before ? turnState(before, steps) : null;
    const previous = previousTurn?.result;
    // An unfinished request that changed the site carries on only while its changes are known to be in it.
    const continuing = !ask && CONTINUE.test(userMsg.text) && canCarryOn(previousTurn);
    // A request carried on reads exactly what it named, its queries too; a "continue" that carries on nothing does not.
    if (continuing && requestGate) webPages?.name(maskMentions(requestGate));
    /** The pages this request has asked to inspect so far (#3273), a failed opening included: MAX_WEBSITE_INSPECTIONS at most. */
    let websiteInspections = 0;
    if (continuing) {
      // Carried as they were, Content mode or not: pages owed from before it was turned on are still named as unfinished.
      for (const p of previous!.unfinished ?? [])
        rememberPage(wanted, {
          title: p.title,
          ...(p.route ? { route: p.route } : {}),
          ...(p.existing ? { existing: p.existing } : {}),
          reason: 'carried'
        });
      // Links that were waiting for a missing page; each is connected only if its slot is still empty.
      macros.pendingLinks.push(...(previous!.pendingLinks ?? []));
    }
    /** How much of a carried request the context repeats once the request has left the replayed conversation (#3863). */
    const CARRIED_REQUEST_CHARS = 1500;
    /** Whether the request a "continue" carries on has left the messages replayed in full, as they stand now. */
    const carriedOut = () => continuing && !!requestGate && !earlier.slice(replayFrom).some((m) => m.role === 'user' && m.text === request);
    /** What was asked for: a "continue" carries on with the request before it (a blank page there stays wanted blank). */
    // The author's words: code added from the code editor (#4545) never asks for pages, components or anything else.
    const requestRaw = (continuing && request) || userMsg.text;
    const requestText = maskCode(requestRaw);
    /** The earlier conversation as the model hears it: the summary, labelled, then the recent messages as they were said. */
    const historyItems = (): CanonicalItem[] => {
      const items: CanonicalItem[] = [];
      // Its standing is read from History now, so a turn undone after it was summarised says so.
      if (summary) items.push({ kind: 'user', text: summaryText(summary, steps) });
      for (const h of earlier.slice(replayFrom)) {
        // A transcript is read back from disk: an entry that is not a message is left out.
        if (!h || typeof h !== 'object') continue;
        if (h.role === 'user') {
          // A transcript is read back from disk: only text is replayed, never anything else a malformed one holds.
          const said = withAttachments(typeof h.text === 'string' ? h.text : '', h.images, messageTextFiles(h), [
            ...replayedScreenshots(h),
            ...replayedPins(h)
          ]);
          if (said) items.push({ kind: 'user', text: said });
        } else {
          // Questions asked during an earlier request, and their answers, are replayed in the order they were said, with
          // what the author sent into it as it ran (#4540) where the model heard it. One it never heard is not replayed.
          const unanswered: string[] = [];
          const steers = turnSteers(h).filter((s) => s.heard);
          const questions = turnQuestions(h);
          const steered = (from: number, to = from) => {
            for (const s of steers) {
              const at = typeof s.asked === 'number' ? s.asked : 0;
              if (at >= from && at <= to) items.push({ kind: 'user', text: steerReplay(s.text) });
            }
          };
          for (const [i, q] of questions.entries()) {
            steered(i);
            // A transcript is read back from disk: anything malformed is left out rather than stopping the request.
            if (typeof q?.text !== 'string' || !q.text.trim()) continue;
            if (typeof q.answered !== 'string') {
              // The pictures it offered are named, so "the second one" can still be found.
              const offered = savedImages(q.images);
              unanswered.push(
                `I asked "${q.text}", but the request ended before it was answered.${offered.length ? ` It offered ${offered.map(imageLabel).join(', ')}.` : ''}`
              );
              continue;
            }
            const images = savedImages(q.images);
            // A choice's line on what it entails is heard with it, so a follow-up can weigh the trade-off again (#2537).
            const choices = [...images.map(imageLabel), ...replayedChoices(q)];
            items.push({ kind: 'assistant', text: choices.length ? `${q.text}\nChoices: ${choices.join(' | ')}` : q.text, toolCalls: [] });
            // An image answer names the image it chose; a very long pasted answer is replayed in part, as a live tool
            // result would be.
            const picked = answeredImage(q, images);
            items.push({
              kind: 'user',
              text: picked
                ? imageAnswer(picked)
                : q.answered.length > MAX_REPLAYED_ANSWER
                  ? `${q.answered.slice(0, MAX_REPLAYED_ANSWER)}…`
                  : q.answered
            });
          }
          steered(questions.length, Infinity);
          // The turn as it was said, with where its change stands now: History's to say, not the summary's.
          const turn = h.result ? turnState(h, steps) : null;
          const r = turn?.result;
          const undone = turn?.standing === 'undone';
          // A run stopped at its budget lists what it already did, so "continue" picks up where it left off: only while
          // those changes are known to be in the site.
          const done =
            r?.incomplete && r.canUndo && r.changes.length && turn?.standing === 'applied' && !turn.partlyUndone
              ? ` Changes made so far: ${r.changes.map((c) => c.label).join('; ')}.`
              : '';
          const unsure = !!r?.incomplete && r.canUndo && turn?.standing === 'unknown';
          const standing = undone
            ? ' These changes were undone afterwards.'
            : turn?.partlyUndone
              ? ' Some of these changes were undone afterwards, and the rest kept.'
              : unsure
                ? ' Whether these changes are still in the site is not known.'
                : '';
          const summary = turn ? summaryNow(turn) : '';
          const said = summary || h.text ? (summary || h.text) + done + standing : '';
          const text = [said, ...unanswered].filter(Boolean).join(' ');
          if (text) items.push({ kind: 'assistant', text, toolCalls: [] });
        }
      }
      return items;
    };
    const items: CanonicalItem[] = historyItems();
    const ctx = userMsg.context;
    /** Whether the request names items with `@` (#1999), and code among them (#4545): the run is told how to read them. */
    // Code is read from the words the model hears, this request's or an earlier one's it still has, not the mentions sent
    // beside them: a follow-up about the code still reads it as code.
    const hasCode = (t: unknown) =>
      typeof t === 'string' && t.includes('](code:') && mentionSpans(t).some((x) => x.mention.kind === 'code');
    const mentioned: boolean | 'code' =
      hasCode(userMsg.text) || earlier.some((m) => m.role === 'user' && hasCode(m.text)) ? 'code' : !!ctx?.mentions?.length;
    // What a compact model can edit now. Restore the placement's other settings when the model requests them.
    const textOnly = () => current.tools.some((t) => t.name === 'set_selected_text') && !groupOpen('selection_fields');
    const selectionNow = () =>
      ctx
        ? describeSelection(readState(), ctx.selection, {
            operations: current.tools.some((t) => t.name === 'apply_operations'),
            texts: partTexts,
            ...(selected && textOnly() ? { textFields: selectedText(readState(), selected) } : {})
          })
        : null;
    let selection = selectionNow();
    /** The worked examples for the request, with shop sections once the run may place them: a small one asks for them (#3863). */
    const examplesNow = () =>
      authority.kind === 'site' && !ask && !minimal
        ? retrieveExamples(
            session.state,
            maskCode(userMsg.text),
            3,
            current.focused,
            (!current.focused && !current.progressive) || groupOpen('shop') || !!session.state.site.shopify,
            groupOpen('section_blocks')
          ).map(exampleSection)
        : [];
    let examples = examplesNow();
    // A component request, with the tool that builds one whole, starts from a worked call or two of that tool.
    // A small model asks for the components group itself (#3863): its blueprints come with the tool, on the step after.
    const blueprintsNow = () =>
      !minimal &&
      current.tools.some((t) => t.name === 'upsert_managed_component') &&
      (componentTask || asksForComponent(requestText) || requested.has('components'))
        ? retrieveBlueprints(session.state, requestText).map(blueprintSection)
        : [];
    let blueprints = blueprintsNow();
    /** How the context is written: a grammar-constrained local model reads every byte before its first token, so no indentation for it. */
    const indent = constrainedJson || minimal ? undefined : 1;
    /**
     * An edit that may change the page it was sent from starts with that page's sections, so it need not read the page
     * first: bounded by the model's window. A question, a selection and a component's design start from what they are about.
     */
    const glanceChars = pageGlanceChars(capabilities.contextWindowTokens);
    /** The room the request's attached files have for their text (#1925): shrunk, like a page's, when it does not fit. */
    let fileChars = attachedFileChars(capabilities.contextWindowTokens);
    /** The room a layout run's first look at its layout has: shrunk, like a page's, when the request does not fit. */
    let layoutChars = glanceChars;
    /** The room the page's first look has now: shrunk on the first turn when the request does not fit, and kept so. */
    let glanceRoom = glanceChars;
    let glance =
      !ask &&
      ctx &&
      !ctx.seo &&
      !ctx.listing &&
      !ctx.post &&
      !shownLayout &&
      !(componentTask && nativeMenu) &&
      (authority.kind === 'page' || authority.kind === 'site')
        ? pageGlance(readState(), authority.kind === 'page' ? authority.pageId : ctx.pageId, glanceChars, indent)
        : null;
    /** Whether the context says what slots placements have: the first thing to go when the request does not fit. */
    let slotDetails = true;
    /**
     * The problems the project already has, so the model knows them from the start: those on what the request is about
     * first, within room the model's window gives them (0: none), which shrinks before any tool is given up.
     */
    const diagnosticOrder = diagnosticRank(readState(), {
      pageId: ctx?.post || ctx?.listing ? undefined : authority.kind === 'page' ? authority.pageId : ctx?.pageId,
      selection: ctx?.selection ?? null,
      definitionId: ctx?.component?.id ?? (authority.kind === 'component' ? authority.definitionId : undefined),
      post: ctx?.post ? { collectionId: ctx.post.collectionId, entryId: ctx.post.entryId } : null
    });
    let diagnosticsRoom = diagnosticsChars(capabilities.contextWindowTokens);
    // A check the project turned off in Project health (#4553) is not one to point the AI at; its baseline keeps them.
    const startRules = healthRulesOf(readState().manifest);
    // An image still waiting for the author's own picture is the author's to choose (Project health and validate_project
    // list it): left out of what every request carries.
    const diagnostics = () =>
      diagnosticsContext(
        // Sample content still to replace is the author's to review in Project health, not a problem for every request
        // to carry: validate_project lists it, after the rest.
        withoutTurnedOff([...startDiagnostics, ...startBuild], startRules).filter(
          (d) => d.code !== 'IMAGE_UNFILLED' && !isSampleFinding(d)
        ),
        diagnosticOrder,
        diagnosticsRoom,
        current.tools.some((t) => t.name === 'validate_project') ? 'validate_project shows them' : 'the author sees them in Project health',
        indent
      );
    /**
     * The layers selected together with the selection (#2064), each described as the selection is while the room a page's
     * first look would have lasts, and past that by its ID alone, for inspect_element to read: every one is named.
     */
    const selectedTogether = (refs: ElementRef[]) => {
      let room = glanceChars;
      return refs.map((r) => {
        const d = describeSelection(readState(), r, { operations: !(constrainedJson && current.focused && !ask) });
        const size = d ? JSON.stringify(d).length : 0;
        if (d && size <= room) {
          room -= size;
          return d;
        }
        return { owner: r.owner, nodeId: r.nodeId, details: 'not shown here: inspect_element reads it' };
      });
    };
    /**
     * Whether the SEO view's note may name the post writer: a small site run has it only with its entries (#5496), and
     * until then the note points to request_tools.
     */
    const seoPosts = () => !(current.focused && current.mode === 'site') || current.tools.some((t) => t.name === 'upsert_collection_entry');
    // The flat tools take no page or node IDs. Keep unrelated IDs out of the choice and put the author's
    // latest words next to the answer, including on follow-ups, so an earlier edit is not replayed.
    const direct = () => textOnly() && !!selection?.text;
    /** This request's own message: what a new conversation would still have to send. */
    const requestMessage = () => {
      const context = JSON.stringify(
        {
          // A request handed on from a smaller model (#3866): what stopped it, so this attempt does not repeat it. The
          // app says it; nothing that model wrote is replayed.
          ...(ctl.carried ? { earlierAttempt: earlierAttemptNote(ctl.carried) } : {}),
          // A post open in the Posts workspace is what the request is about, not the page under the writer.
          ...(ctx?.post
            ? (() => {
                const stNow = readState();
                const col = Object.hasOwn(stNow.collections ?? {}, ctx.post.collectionId)
                  ? stNow.collections[ctx.post.collectionId]
                  : undefined;
                return {
                  currentPost: {
                    collectionId: ctx.post.collectionId,
                    entryId: ctx.post.entryId,
                    title: liveEntry(stNow, ctx.post.collectionId, ctx.post.entryId)?.title ?? ctx.post.title,
                    noun: col ? entryNoun(col) : postEntryNoun(ctx.post, stNow)
                  }
                };
              })()
            : shownLayout
              ? // A collection layout open on the canvas: what the request changes, with the collection whose entries it shows.
                { currentLayout: layoutGlance(readState(), shownLayout.owner, shownLayout.label, layoutChars, indent) }
              : ctx?.listing
                ? { currentCollectionPage: collectionPageGlance(readState(), ctx.listing.collectionId) }
                : ctx?.seo
                  ? // The SEO view's Overview or an archive (#1962): no page is in front, so none is named as the one in view.
                    {
                      seoView: seoViewGlance(readState(), ctx.seo, seoPosts())
                    }
                  : {
                      currentPage:
                        glance ??
                        (authority.kind === 'page' && ctx && authority.pageId !== ctx.pageId
                          ? { id: authority.pageId, title: readState().pages[authority.pageId]?.title }
                          : ctx
                            ? { ...(!direct() ? { id: ctx.pageId } : {}), title: ctx.pageTitle }
                            : null)
                    }),
          // What the author told the startup chat before the project was made (#5341): background, with the first request alone.
          ...(run.startupBrief ? { startupBrief: { note: STARTUP_BRIEF_NOTE, ...run.startupBrief } } : {}),
          // Edit everywhere: the request is about this component's design, shown through a placement on currentPage.
          ...(ctx?.component ? { editingComponent: editingComponent(readState(), ctx.component) } : {}),
          selection: selection ? { label: ctx?.selectionLabel, ...selection } : null,
          // The layers selected together with it in Layers (#2064): the request is about every one of them.
          ...(selection && ctx?.additionalSelections?.length ? { selectedTogether: selectedTogether(ctx.additionalSelections) } : {}),
          previewWidth: ctx?.viewport,
          // The request a "continue" carries on, once it has left the conversation the model hears in full (#3863): a
          // small model chooses its tools from it, which the summary may have cut short.
          ...(carriedOut() ? { continuesRequest: cutAtWord(withoutNoteFeedback(withoutCode(request!)), CARRIED_REQUEST_CHARS) } : {}),
          // What Undo and Redo would step, by History's labels (#1405): data like the rest, which a guest's edit may
          // have named, so it is never put in the tool's instructions.
          ...(current.tools.some((t) => t.name === 'step_history') ? { history: historyNext() } : {}),
          // The library images and documents the user attached: their names, a document's format, and asset IDs only,
          // never the files (#679, #1924); search_assets reads what the library says about them.
          // The items the message names with `@` (#1999), by their IDs, as the site has them now.
          ...(ctx?.mentions?.length ? { mentioned: mentionedNow(readState(), ctx.mentions, branchDigest) } : {}),
          // How to read the conversations among them (#5174), only when there are any.
          ...(requestBranches.length ? { mentionedConversations: CONVERSATION_MENTION_NOTE } : {}),
          // The copied component the author attached (#3476), by its ID, as the site has it now.
          ...(attachedCopy ? { attachedComponent: attachedComponentNow(readState(), attachedCopy) } : {}),
          ...(userMsg.images?.length
            ? {
                attachedImages: userMsg.images.map((i) => {
                  const live = libraryAttachment(session.state, i.assetId);
                  return live ? imageRef(live) : { ...i, removed: true };
                })
              }
            : {}),
          // The text files the user attached as source copy (#1925): each whole, or its start, within the window's room.
          ...(requestFiles.length ? { attachedFiles: attachedFilesContext(requestFiles, fileChars) } : {}),
          // The canvas screenshots the user captured (#4538): what each was taken of, beside the pictures themselves.
          ...(requestShots.length ? { screenshots: screenshotsContext(requestShots, shots.shown) } : {}),
          // The comment pins the user dropped on the canvas and sent together (#4547): the element each is on, by its IDs,
          // where, and which picture is its crop. The message names each by number.
          ...(requestPins.length ? { pins: pinsContext(requestPins, requestShots, shots.shown) } : {}),
          // A constrained edit run without code has no code tool to steer away from; a question may still be about code.
          ...(constrainedJson && !ask && !codeEnabled
            ? {}
            : {
                customCode: codeEnabled
                  ? 'allowed (code is checked before saving)'
                  : `not available for components: use theme components, primitives and styles only (a source's converter is not component code)${delegation ? '' : '. Developer mode is off: when what the user asks needs code, say that it needs Developer mode, which they can turn on in Settings > General (you cannot)'}`
              }),
          // The site's own server code, while its tools are offered (#1974): what they reach and who allows what.
          ...(current.tools.some((t) => t.name === 'list_endpoints')
            ? {
                apiEndpoints: endpointGuidance(
                  current.tools.some((t) => t.name === 'create_endpoint'),
                  runsOnNode(readState().site)
                )
              }
            : {}),
          // The site's Shopify store, while its tools are offered (#3222).
          ...(current.tools.some((t) => t.name === 'list_shopify_catalogue')
            ? { shopify: shopifyGuidance((n) => current.tools.some((t) => t.name === n)) }
            : {}),
          allowedScope: direct()
            ? 'Only the selection. Ask with request_wider_scope to change more.'
            : ask
              ? 'nothing: this is a read-only question'
              : authority.kind === 'site'
                ? 'whole site'
                : authority.kind === 'page'
                  ? `only ${authority.label} (page ${authority.pageId}): its sections and its own settings, unless the user approves more via request_clarification with widenScope`
                  : authority.kind === 'entry'
                    ? (() => {
                        const stNow = readState();
                        const col = Object.hasOwn(stNow.collections ?? {}, authority.collectionId)
                          ? stNow.collections[authority.collectionId]
                          : undefined;
                        const noun = col ? entryNounLower(col) : authority.collectionId === POSTS_COLLECTION_ID ? 'post' : 'entry';
                        return `only ${authority.label} (${authority.collectionId}/${authority.entryId}): its words and details, filed under categories the collection already has. A new ${noun}, a new category or any page needs the user's approval via request_clarification with widenScope`;
                      })()
                    : authority.kind === 'template'
                      ? `only ${authority.label} (owner ${authority.owner.kind}:${authority.owner.id}): its sections and elements, for every entry it shows. A page, the shared header or footer, a component's design, the collection's fields or its entries need the user's approval via request_clarification with widenScope`
                      : authority.kind === 'component'
                        ? `only the ${authority.label} component's own design (owner component:${authority.definitionId}): its nodes and its properties, defaults, parts, variants and slots, unless the user approves more via request_clarification with widenScope`
                        : authority.part
                          ? `only the selected part${authority.part.partId ? ` "${authority.part.partId}"` : ''}${authority.part.itemId ? ` of item ${authority.part.itemId}` : ''} of ${authority.label} (owner ${authority.owner.kind}:${authority.owner.id}, node ${authority.nodeId}): the content it shows and its styles, nothing else in the component, unless the user approves more via ${current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`
                          : authority.others?.length
                            ? `only ${authority.label}, the layers selected together (owner ${authority.owner.kind}:${authority.owner.id}, nodes ${selectionRoots(authority).join(', ')}, which a call's scope targetIds may name several of): each of them and what is inside it, never what holds them, unless the user approves more via ${current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`
                            : `only ${authority.label} (owner ${authority.owner.kind}:${authority.owner.id}, node ${authority.nodeId}) unless the user approves more via ${current.tools.some((t) => t.name === 'request_wider_scope') ? 'request_wider_scope' : 'request_clarification with widenScope'}`,
          ...(diagnosticsRoom > 0 ? { diagnostics: diagnostics() } : {}),
          // A selection, page or component edit needs that, not the whole site; the rest is one read away if it is widened.
          // As the run started: a narrow one allowed more keeps its compact summary, which its window was fitted to.
          project: textOnly()
            ? { revision: readRevision(), site: { name: readState().site.name } }
            : !startedSite || (current.focused && ((ask && current.progressive) || toolCaps.toolSelection === 'compact'))
              ? compactProjectSummary(readState(), readRevision(), authority.kind === 'page' ? authority.pageId : ctx?.pageId)
              : projectSummary(readState(), readRevision(), ctx?.pageId),
          // A page's sections whose installed components the theme has a newer version of (a site run's are in project).
          ...(authority.kind === 'page' && !ask ? withThemeUpdates(readState(), placedOnPage(readState(), authority.pageId)) : {}),
          ...(examples.length ? { workedExamples: examples } : {}),
          ...(blueprints.length ? { componentBlueprints: blueprints } : {})
        },
        // Wherever a placement is summarized: the page, a selection, the shared header and footer.
        slotDetails ? undefined : withoutSlotInfo,
        indent
      );
      return editorRequest(userMsg.text, context, direct() || toolCaps.toolSelection === 'compact');
    };
    const requestItem: Extract<CanonicalItem, { kind: 'user' }> = {
      kind: 'user',
      text: requestMessage(),
      ...(shots.images.length ? { images: shots.images } : {})
    };
    /** Whether the request's context names what Undo and Redo would step: only once the run is offered them. */
    let historyShown = current.tools.some((t) => t.name === 'step_history');
    /**
     * How many groups the model, and the branches the request's messages name (#5178), had opened when the request's
     * context was last written, and the step that first had them.
     */
    const openedGroups = () =>
      requested.size +
      TOOL_GROUPS.filter((g) => groupPossible(g) && branchOpen(g) && !requested.has(g)).length +
      // And the editor view's own group (#5496), which a run widened to the whole site part way through opens then.
      TOOL_GROUPS.filter((g) => groupPossible(g) && viewOpen(g) && !requested.has(g) && !branchOpen(g)).length +
      // inspect_variation, which a message sent into the run brings when it names the first branch.
      (branchSources.size && !delegation ? 1 : 0);
    let contextGroups = openedGroups();
    let seoPostsShown = seoPosts();
    let groupsTurn = 0;
    items.push(requestItem);
    /** A message the author sent into the run (#4540), as the model hears it, with the items it names as they are now. */
    const steerItem = (s: ChatSteer): CanonicalItem => {
      const named = messageMentions(s.text);
      // The conversations it names are told in short (#5174), so a message added mid-run never crowds out the request's
      // own; one an earlier message told the model of is named, never told again.
      const branches = conversationMentions(named);
      const fresh = branches.filter((m) => !toldBranches.has(m.conversationId));
      const digests = fresh.length ? conversationDigests(fresh, branchSources, { detail: 'compact', currentId: run.conversationId }) : null;
      for (const m of fresh) if (digests?.get(m.conversationId)?.design) toldBranches.add(m.conversationId);
      const text = steerText(
        s.text,
        mentionedNow(
          readState(),
          named,
          (m) => digests?.get(m.conversationId) ?? { kind: m.kind, conversationId: m.conversationId, name: m.label, toldAbove: true }
        )
      );
      return { kind: 'user', text: fresh.length ? `${text}\n${CONVERSATION_MENTION_NOTE}` : text };
    };
    /**
     * An address the author's message names is one they named (#3270), as one typed in an answer is: never one inside a
     * mention, which is the project's own.
     */
    const nameSteer = (s: ChatSteer) => webPages?.name(maskMentions(s.text));
    // What an earlier attempt's model heard of them goes with the request again: its work went, but they stand (#3866).
    for (const s of turnSteers(msg))
      if (s.heard) {
        items.push(steerItem(s));
        nameSteer(s);
      }
    /**
     * The conversations the messages waiting to be heard name (#5174), read before they are heard, so the model hears
     * each with its digest: again for any sent meanwhile, until none names one not read yet. Hearing them stays in one
     * tick with what follows it.
     */
    const readSteerBranches = async () => {
      for (;;) {
        const waiting = turnSteers(msg).filter((s) => !s.heard && !staged.includes(s));
        const ids = steerBranches(waiting).filter((id) => !branchSources.has(id) && id !== run.conversationId);
        if (!ids.length) return;
        await readBranches(ids);
      }
    };
    /** The messages in the request the model is answering, not yet heard: heard once it has answered it. */
    const staged: ChatSteer[] = [];
    /**
     * Put what the author has sent into the run since its last step into the next request, in the order they sent it
     * (#4540): true when there was any. Each keeps how many questions the turn had asked by then, so a later request
     * replays it in its place.
     */
    const hearSteers = (): boolean => {
      const waiting = turnSteers(msg).filter((s) => !s.heard && !staged.includes(s));
      if (!waiting.length) return false;
      const asked = turnQuestions(msg).length;
      for (const s of waiting) {
        items.push(steerItem(s));
        nameSteer(s);
        s.asked = asked;
        staged.push(s);
      }
      return true;
    };
    /**
     * The model has started answering a request with them in it: they are heard, true when there were any. A request
     * that never reached it (a limit met, a refusal for its length, Stop before it answered) leaves them unheard, which
     * the turn says.
     */
    const heardSteers = () => {
      if (!staged.length) return;
      for (const s of staged.splice(0)) s.heard = true;
      steeredSince = true;
      this.emitMessage(run, msg);
    };
    /** The model has heard something the author added since its last whole reply. */
    let steeredSince = false;

    let mutated = false;
    const executedOps: EditOperation[] = [];
    const opResults: unknown[] = [];
    /** The latest layout and image check of each page at each width. */
    let inspections = new InspectionLog();
    /** What the run changed of what pages show, for the preview check it passes before it finishes (#742). */
    let preview = new PreviewCheck(startState, requestText, ctx?.viewport);
    /**
     * The History step landed (#2012): the run goes on from the project it leaves, as if it had started there. What the
     * step brought back (a problem an undone fix had solved, say) is the author's, never the run's to repair, and a page
     * measured before it says nothing of the page now.
     */
    const startFromStep = async () => {
      startState = structuredClone(session.state);
      startDiagnostics = projectDiagnostics();
      const build = await untilStopped(runHost.compileAll(), signal).catch(() => []);
      countBaseline([...startDiagnostics, ...build]);
      inspections = new InspectionLog();
      preview = new PreviewCheck(startState, requestText, ctx?.viewport);
      executedOps.length = 0;
      opResults.length = 0;
      // A page draft rejected before the step names sections as they were then: never repaired onto the page now.
      for (const route of macros.drafts.keys()) (macros.outdated ??= new Set()).add(route);
      // Nor does a change that failed before it count against the same change sent after it.
      failures.clear();
    };
    /**
     * The final checks: each page check's latest result, then `unchecked` (changed pages the preview check left out),
     * then validation and the build, from `diags`.
     */
    const buildChecks = (diags: Diagnostic[], unchecked: ChatCheck[] = []): ChatCheck[] => {
      // Errors that were there before the run and still are: one the run fixed is not reported as remaining.
      const remaining = sortErrors(diags).known.length;
      // A component the run left showing the same fixed content everywhere still works, so it is said, not refused.
      const reuse = freshReusability(diags);
      // A picture the run placed without alt text is said, never refused (#3967): the author may set it later.
      const blankAlt = introducedMissingAlt(startDiagnostics, diags, startState, session.state);
      return [
        ...inspections.checks(session.state),
        ...unchecked,
        { status: 'pass', text: 'Project structure, links and references are valid.' },
        { status: 'pass', text: baseline.size ? 'No new build errors.' : 'All components build without errors.' },
        ...reuse.slice(0, REUSABILITY_CHECKS).map((d): ChatCheck => ({ status: 'issue', text: d.message })),
        ...(reuse.length > REUSABILITY_CHECKS
          ? [
              {
                status: 'issue' as const,
                text: `${reuse.length - REUSABILITY_CHECKS} more places in the changed components show the same fixed content or styles in every placement. Open Project health to see them.`
              }
            ]
          : []),
        ...blankAlt.map((d): ChatCheck => ({ status: 'issue', text: missingAltCheck(d) })),
        // Alt text written from a description is named for the author to check (#4267), and a decorative verdict offered.
        ...describedAltChecks(startState, session.state, described),
        ...(remaining ? [{ status: 'issue' as const, text: `${remaining} pre-existing issue${remaining === 1 ? '' : 's'} remain.` }] : [])
      ];
    };
    let turns = 0;
    /** The run's requests to the model, counted from 1, for learning mode: a step asked again (`continue outer`) keeps its step. */
    // Counted across a handoff (#3866), so learning mode never records two requests with one index in a turn.
    let requests = ctl.carried?.requests ?? 0;
    /** The frontier tier was confirmed still offered as its first request went out (#3866). */
    let frontierCleared = false;
    let toolCalls = 0;
    let repairs = 0;
    let activeMs = 0;
    let lastResume = Date.now();
    /**
     * The frontier model writes one component's code (#4923): checked as still offered by automatic routing, with
     * Developer mode still on, when a call needs it and again once its client is open, just before anything is sent;
     * sent one request with no tools; ended at once by Stop and by the run's time limit, whatever it is waiting on; and
     * recorded by learning mode in the run's conversation as a call of its own (`frontier_code`) beside the hosted
     * request whose tool call asked for it. It writes nothing to the project: the tool lands what comes back.
     */
    const writeCode = async (
      target: RouteTarget,
      request: { items: CanonicalItem[]; rewritten?: string },
      callId: string
    ): Promise<CodeWriterAnswer & { by?: string }> => {
      const by = codeWriterName(target.recipient);
      const cancelled = { ok: false as const, reason: 'cancelled' as const, message: 'Canceled', by };
      const timedOut = (message = 'The request ran out of time.') => ({ ok: false as const, reason: 'failed' as const, message, by });
      const withdrawn = (message: string) => ({ ok: false as const, reason: 'unavailable' as const, message, by });
      const left = limitMs - (activeMs + Date.now() - lastResume);
      if (signal.aborted) return cancelled;
      if (left <= 0) return timedOut();
      const child = new AbortController();
      let expired = false;
      const stop = () => child.abort();
      signal.addEventListener('abort', stop, { once: true });
      const deadline = setTimeout(() => {
        expired = true;
        child.abort();
      }, left);
      // Stop and the time limit end the call while Settings are read or the model's client opens, and outrank what
      // either then says.
      let halt: () => void = () => undefined;
      const halted = new Promise<null>((res) => {
        halt = () => res(null);
        child.signal.addEventListener('abort', halt, { once: true });
      });
      const ended = () => (expired && !signal.aborted ? timedOut() : cancelled);
      // A key removed, another model chosen or Developer mode turned off in Settings meanwhile sends nothing.
      const allowed = async () => (await this.offeredNow(target)) && (await this.deps.codeEnabled?.().catch(() => false)) === true;
      const notAllowed = 'automatic routing no longer offers it, or Developer mode is off, so nothing was sent.';
      try {
        const offered = await Promise.race([allowed(), halted]);
        if (child.signal.aborted) return ended();
        if (!offered) return withdrawn(notAllowed);
        const opened = await Promise.race([
          this.deps.adapter(child.signal, target.recipient).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
          halted
        ]);
        if (child.signal.aborted || !opened) return ended();
        if ('error' in opened) return withdrawn(opened.error);
        if (opened.provider !== target.recipient.provider || opened.model !== target.recipient.model)
          return withdrawn('Settings would now send it to another model, so nothing was sent.');
        const still = await Promise.race([allowed(), halted]);
        if (child.signal.aborted) return ended();
        if (!still) return withdrawn(notAllowed);
        // Its own request index, taken only when the request is sent (one too long to send takes none), after the
        // hosted request that asked for it, so no two requests of a turn share one.
        const parentRequestIndex = requests;
        const learn = run.learn;
        let recorded: AgentModelAdapter | null = null;
        const adapter: AgentModelAdapter = learn
          ? {
              capabilities: () => opened.adapter.capabilities(),
              streamTurn: (req, s, note) =>
                (recorded ??= recordedAdapter(opened.adapter, learn, {
                  call: 'frontier_code',
                  provider: opened.provider,
                  requestIndex: ++requests,
                  step: turns,
                  parentRequestIndex,
                  toolCallId: callId
                })).streamTurn(req, s, note)
            }
          : opened.adapter;
        const answer = await askCodeWriter(adapter, opened.model, codeWriterInstructions(), request.items, child.signal, request.rewritten);
        // The time limit, not Stop, ended it: the run's own clock ends the run at its next step.
        if (!answer.ok && answer.reason === 'cancelled' && expired && !signal.aborted)
          return timedOut('The request ran out of time while the code was being written.');
        return { ...answer, by };
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener('abort', stop);
        child.signal.removeEventListener('abort', halt);
      }
    };
    const failures = new Map<string, number>();
    // Small models sometimes send the successful edit again as their answer, with a fresh call ID each time.
    // Keep the first change and give them a chance to finish or do other work, without another save or activity.
    let assignment: { key: string; revision: number; reminded?: number } | undefined;
    /**
     * Each snapshot read a question made (#2858), by snapshotReadKey: the result it was sent, as sent. A read whose result
     * the context budget has since cut short or dropped may run again.
     */
    const readsDone = new Map<string, { item: CanonicalItem; content: string; turn: number }>();
    /** How many times a question asked for a read it already had, and whether it was told to answer (#2858). */
    let repeatedReads = 0;
    let repeatNudged = false;
    const readKey = (call: ToolCall): string | null =>
      ask ? snapshotReadKey(call.name, decodedArguments(call), startRevision, session.revision) : null;
    const alreadyRead = (key: string | null) => {
      const done = key ? readsDone.get(key) : undefined;
      return done && done.item.kind === 'tool_result' && done.item.content === done.content && items.includes(done.item) ? done : null;
    };
    /** How often each design change Content mode refused (#2407) was asked for, by the same key as failures. */
    const designRefusals = new Map<string, number>();
    /** The run's tokens, and each model turn's as the provider reported them (#977). */
    // An escalated attempt's usage adds to what the attempt before it used (#3866): the turn paid for both.
    let usage: RunUsage = ctl.carried ? structuredClone(ctl.carried.usage) : { inputTokens: 0, outputTokens: 0, turns: [] };
    let finalText = '';
    let truncations = 0;
    let nudged = false;
    /** The pages the completeness nudge named as stubs: only those has the model been told it may leave as they are. */
    const stubsNamed = new Set<string>();
    /** Whether a question looked up any place in the editor, found or not (#1949). */
    let lookedUp = false;
    /** Told once about components that are not reusable yet; apart from `nudged`, so neither nudge uses up the other. */
    let reuseNudged = false;
    /** Sent back once to ask the author what the pictures it left without alt text show (#3967). */
    let altNudged = false;
    /** Whether the run was sent back to choose a product or collection for a shop section it left showing nothing (#3604). */
    let shopNudged = false;
    // Content the motion check found hidden was sent back to the model (#3512): once a run.
    let motionNudged = false;
    /** Sent back once for a reply that says it changed the site when nothing changed (#2762). */
    let claimNudged = false;
    /** Make it my own (#3478) sent back once for building nothing. */
    let rebuildNudged = false;
    /** Whether the run had any change refused, to the site or off it, such as its notes (#2762). */
    let writeRefused = false;

    /**
     * Measure a page for the application's own preview check, never past Stop or the run's time limit (or `until`, the
     * final check's own deadline, as Date.now() reads it): an answer that comes later is ignored, and the check could
     * not run.
     */
    const measureLive = async (pageId: string, viewport: Viewport, until?: number, scheme?: PaletteScheme) => {
      const left = until !== undefined ? until - Date.now() : limitMs - (activeMs + Date.now() - lastResume);
      // Stopped, or out of time: the preview is not asked at all.
      if (signal.aborted || left <= 0)
        return measurePage(
          () => Promise.reject(new Error(signal.aborted ? 'Stopped.' : 'The request reached its time limit.')),
          pageId,
          viewport,
          session.revision,
          scheme
        );
      let release = () => {};
      const cut = new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error('The request reached its time limit.')), left);
        const stop = () => reject(new Error('Stopped.'));
        signal.addEventListener('abort', stop, { once: true });
        release = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        };
      });
      // Never raced when the preview call throws at once: never an unhandled rejection.
      cut.catch(() => undefined);
      try {
        // On a site with a dark palette, the palette is always named, never left to what the canvas shows (#2001).
        return await measurePage(
          (id, width) => Promise.race([scheme ? runHost.inspectLayout(id, width, { scheme }) : runHost.inspectLayout(id, width), cut]),
          pageId,
          viewport,
          session.revision,
          scheme
        );
      } finally {
        release();
      }
    };

    /** A source patch the checks refused is kept now; one that landed is kept until the run is kept or undone. */
    const keepDrafts = async (operations: EditOperation[], res: { ok: boolean; error?: { code: string } }) => {
      // Refused for what it says: the code checks, or the operation's own limits (a source grown too long, say).
      const kind = res.ok
        ? 'applied'
        : res.error?.code === 'VALIDATION_FAILED' || res.error?.code === 'INVALID_ARGUMENT'
          ? 'rejected'
          : null;
      if (!kind) return;
      for (const op of operations) {
        if (op.type !== 'component.updateSource') continue;
        const def = Object.hasOwn(session.state.components, op.definitionId) ? session.state.components[op.definitionId] : undefined;
        const name = def?.name ?? op.definitionId;
        const list = kind === 'applied' ? drafts.applied : drafts.rejected;
        try {
          const path = await session.keepSourceDraft(runId, op.definitionId, op.source, kind);
          if (path && !list.some((d) => d.path === path))
            list.push({ definitionId: op.definitionId, name, path, reason: kind === 'applied' ? 'reverted' : 'rejected' });
        } catch (e) {
          drafts.lost.push(
            `The ${kind === 'rejected' ? 'refused ' : ''}code for "${name}" could not be kept in the recovery folder (${(e as Error).message}).`
          );
        }
      }
    };
    /** A change the run itself refuses, at the revision the run reads (a question's is the one it started at). */
    /** `author`: what the author's step says of it, where the message names tools and operations for the model. */
    const refused = (code: ToolErrorCode, message: string, recoverable: boolean, author?: string) => ({
      ok: false as const,
      revision: readRevision(),
      error: { code, message, recoverable, ...(author ? { author } : {}) }
    });
    /** A call's result as the model receives it, in the one shape every tool result has. */
    // A change that worked landed, this time or the first time it was sent: a cut report of it never asks for it again.
    const resultItem = (call: ToolCall, outcome: ResultOutcome): CanonicalItem => {
      // (#1984) Every change to the site the model sends ends here, refused before it ran or not; only one that lands clears it.
      if (MUTATING_TOOLS.has(call.name as never) && !OFF_SITE_WRITES.has(call.name))
        editRefused = outcome.ok ? editRefused && !outcome.mutated : true;
      if (MUTATING_TOOLS.has(call.name as never) && !outcome.ok) writeRefused = true;
      // A change after the History step (#2012): one refused and never made leaves the request partly done. A second
      // step, refused, is not one of them.
      if (stepped && MUTATING_TOOLS.has(call.name as never) && !OFF_SITE_WRITES.has(call.name) && call.name !== 'step_history')
        followUpRefused = outcome.ok ? followUpRefused && !outcome.mutated : true;
      return resultItemOf(call, outcome);
    };
    const resultItemOf = (call: ToolCall, outcome: ResultOutcome): CanonicalItem => ({
      kind: 'tool_result',
      callId: call.id,
      name: call.name,
      content: serializeResult(outcome.content, call.name, outcome.ok && mutatingCall(call)),
      isError: !outcome.ok,
      // A picture goes only to a model that can see it (#3273), beside the result's text.
      ...(outcome.ok && outcome.image && capabilities.vision ? { image: outcome.image } : {})
    });
    /**
     * A tool call's result for learning mode: the item the model is sent, and what it did beside that (the edits it
     * applied, or its error whole, which the item may shorten).
     */
    const learnResult = (call: ToolCall, outcome: ResultOutcome) =>
      run.learn?.({
        type: 'tool_result',
        call,
        ok: outcome.ok,
        item: resultItem(call, outcome),
        ...(outcome.content.ok ? {} : { error: outcome.content.error }),
        ...(outcome.mutated ? { mutated: true, ops: outcome.ops ?? [], results: outcome.results ?? [] } : {})
      });
    /**
     * Ask the user a question and wait for the answer. `resume` is what the run goes back to once it is answered: the
     * app's own question, asked while the run checks its work, goes back to checking. `own`: the app's own question (a
     * source connection #1964, an endpoint save or test #1974), never saveable, shown with what it would do (`detail`).
     */
    const askUser = (
      question: string,
      choices: string[],
      widenScope?: boolean,
      images?: ChatImageRef[],
      resume: RunStatus = 'running',
      routing?: FormRoutingPrompt,
      own?: { detail?: string },
      descriptions?: (string | null)[]
    ) =>
      new Promise<string>((resolve) => {
        // Stopped before the question could be shown: there is nothing to wait for.
        if (signal.aborted) return resolve(STOPPED_ANSWER);
        activeMs += Date.now() - lastResume;
        // A question can never be granted more: nothing in it may change.
        const widen = !ask && !!widenScope && authority.kind !== 'site';
        const limit =
          authority.kind === 'component'
            ? 'the component'
            : authority.kind === 'page' || authority.kind === 'entry' || authority.kind === 'template'
              ? authority.label
              : 'the selection';
        const [yes, no] = widenChoices(authority);
        // A request that names exactly one other page may be allowed that page alone (#2611), and one sent from a selection
        // the page it is on (#2904), by its ID as it was offered.
        const single = widen ? singlePageChoice(readState(), authority, requestText, ctx?.mentions) : null;
        const offered = widen ? (single ? [yes, single.choice, no] : [yes, no]) : choices;
        const id = newId('q');
        run.pendingQuestion = {
          id,
          // Once the run let go of the project to restore a saved version (#1947), there is no run for a held edit to be saved into;
          // the app's own question (#1964, #1974) holds no edits of the author's to save: it allows exactly what it describes.
          saveable: !routing && !restored && !own,
          saving: new Set(),
          edits: [],
          resolve: (a) => {
            lastResume = Date.now();
            // Stop settles the question too; the run is stopping, not working again.
            if (signal.aborted) return resolve(a);
            this.setStatus(run, resume);
            // An address the author typed as their answer is one they named; a choice offered is the model's own words.
            const typed = typedAnswer(msg.questions?.find((q) => q.id === id));
            if (typed) webPages?.name(maskMentions(withoutNoteFeedback(typed)));
            if (widen && (a === yes || TYPED_YES.test(a))) {
              authority = { kind: 'site' };
              // The request's own context says so too, so its allowedScope never contradicts the answer (#1961).
              requestItem.text = requestMessage();
              resolve(`${a}. You may now change anything needed for this request.`);
            } else if (widen && single && a === single.choice) {
              // That page alone, for this request: the conversation's scope stays as it was, and nothing else may change.
              const page = Object.hasOwn(session.state.pages, single.pageId) ? session.state.pages[single.pageId] : undefined;
              if (!page)
                return resolve(`${a}. That page is no longer in the site, so nothing more is allowed. Keep changes within ${limit}.`);
              authority = { kind: 'page', pageId: single.pageId, label: pageLabel(page.title) };
              // The run goes on from that page's sections, in the room the first look had once the request fitted. A
              // selection's run had no first look, and none is added now, past the room it was measured in: it reads the page.
              if (glance) glance = pageGlance(readState(), single.pageId, glanceRoom, indent, slotDetails);
              requestItem.text = requestMessage();
              resolve(
                `${a}. You may now change only ${authority.label} (page ${single.pageId}): its sections and its own settings, ${single.current ? 'not other pages' : 'not the page this request was sent from'}. Keep changes within it.`
              );
            } else if (widen) resolve(`${a}. Keep changes within ${limit}.`);
            else resolve(a);
          }
        };
        // Each question is added to the turn, so earlier questions and their answers stay with it.
        // Only the app's own question about where a form sends (approveRouting) carries its review, for its dialog.
        (msg.questions ??= []).push({
          id,
          text: question,
          choices: offered,
          ...(widen ? { widen: true } : {}),
          ...(!widen && descriptions?.some((d) => d) && descriptions.length === choices.length ? { choiceDescriptions: descriptions } : {}),
          ...(!widen && images?.length ? { images } : {}),
          ...(!widen && routing ? { formRouting: routing } : {}),
          ...(!widen && own ? { own: true } : {}),
          ...(!widen && own?.detail ? { detail: own.detail } : {})
        });
        run.learn?.({ type: 'question', question: msg.questions.at(-1) });
        this.setStatus(run, 'awaiting-input');
        this.emitMessage(run, msg);
      });
    /**
     * A batch the session refused because it changes where a contact form sends (engine/form-routing), the site's
     * head code (engine/head-code-review, #2048), where Site search sends (engine/search-review, #2269), or whether
     * the site asks visitors for consent (engine/consent-review, #3615), or adds an embedded widget's scripts
     * (engine/widgets, #5511), sent again once the user allows exactly those
     * changes when the app asks, in its own words. The model never asks for it, words it, or answers it: only this question's Allow (or a
     * typed yes to it) grants the batch it names.
     */
    const approveRouting = async (review: FormRoutingReview, send: (grant: FormRoutingGrant) => ReturnType<RunSession['apply']>) => {
      const site = { headCode: review.headCode, search: review.search, consent: review.consent, widgets: review.widgets };
      const { text, choices, allow } = formRoutingQuestion(review.changes, site);
      // The editor shows it in its own dialog, each form's destination before and after (#1130), the head code whole
      // on each side, the address Site search sends to, and what loads without asking once the site stops asking.
      const answer = await askUser(
        text,
        choices,
        false,
        undefined,
        run.status === 'awaiting-input' ? 'running' : run.status,
        formRoutingPrompt(review.changes, site)
      );
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      if (answer !== allow && !TYPED_YES.test(answer)) {
        const kept = [
          review.changes.length ? 'where the contact form sends its messages' : '',
          review.headCode ? 'the site’s head code as it is' : '',
          review.search ? 'where Site search sends visitors’ searches' : '',
          review.consent ? 'the site asking visitors for consent' : '',
          review.widgets ? 'the site’s embedded widgets as they are' : ''
        ]
          .filter(Boolean)
          .join(' and ');
        const without = [
          review.changes.length ? `a form's ${FORM_ROUTING_PROPS.join(', ')}, or the design or code that decides them` : '',
          review.headCode ? 'the site’s headCode' : '',
          review.search
            ? `the site's search (its Upstash search (SearchSocket) provider or endpoint: searches would go to ${review.search.after})`
            : '',
          review.consent ? 'the site’s privacyConsent (keep it on)' : '',
          review.widgets ? 'an embed’s widget code (keep each embed’s url an address, or the widget code it already has)' : ''
        ]
          .filter(Boolean)
          .join(', or ');
        return refused(
          'SCOPE_MISMATCH',
          `The user kept ${kept}. Nothing in this batch was applied: send the rest of it again without changing ${without}.`,
          true
        );
      }
      // Only the session gives a grant, for the review it filed, while the project is as the user saw it.
      const grant = session.grantFormRouting(review.id);
      if (!grant)
        return refused(
          'STALE_REVISION',
          'The project changed while the user was asked, so their answer no longer covers this batch. Nothing in it was applied: read the latest state and send it again.',
          true
        );
      return send(grant);
    };
    type Inserted = Awaited<ReturnType<NonNullable<ToolHost['insertSaved']>>>;
    /**
     * Insert a saved component from the author's library (#1970) as one of this run's changes: the main process reads
     * and checks its package, asks the author about any code it brings, and lands it for the run, which its one History
     * step takes back. It brings components, site styles and images into the project, so it needs a run that may change
     * the whole site.
     */
    const landSaved = async (saved: { id: string; digest: string }, place: SavedInsertPlace, revision: number): Promise<Inserted> => {
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      if (restored) return refused('CONFLICT', restoredNothingMore(restored), false);
      if (authority.kind !== 'site') {
        const widen = current.tools.some((t) => t.name === 'request_wider_scope')
          ? 'request_wider_scope'
          : 'request_clarification (widenScope: true)';
        return refused(
          'SCOPE_MISMATCH',
          `A saved component comes into the project with its design, the components it needs, its site styles and images, which this request may not change. Nothing was inserted. Ask the user with ${widen} before inserting it.`,
          true,
          'This would change more than the assistant set out to change, so nothing was changed.'
        );
      }
      // The page it goes on is measured as it is now, for the preview check, as a placement there is (an insert's own
      // operations name no page).
      const placing: EditOperation[] = [
        {
          type: 'node.insert',
          owner: place.owner,
          parentId: place.parentId,
          ...(place.slot !== undefined ? { slot: place.slot } : {}),
          componentId: 'layout.section'
        }
      ];
      await preview.beforeApply(
        placing,
        session.state,
        (pageId, viewport, scheme) => measureLive(pageId, viewport, undefined, scheme),
        (pageId, viewport, scheme) => inspections.fresh(pageId, viewport, scheme)
      );
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      const before = session.state;
      const at = session.revision;
      const r = await library!.insert(runId, saved.id, saved.digest, place, revision, signal);
      if (r.ok && session.revision !== at) {
        const reach = preview.landed([...(r.ops ?? []), ...placing], before, session.state);
        // The components it brings are new, so no earlier check of one vouched for a page: only its page changed.
        inspections.invalidate(
          reach.shared || reach.lists ? 'all' : checksReached(reach, session.state),
          pagesTouched(placing, session.state)
        );
      }
      return r;
    };
    /** Each insert by its call: a call delivered again is answered as it was, never inserted twice. */
    const insertsByCall = new Map<string, { args: string; result: Promise<Inserted> }>();
    const insertSaved = (
      saved: { id: string; digest: string },
      place: SavedInsertPlace,
      revision: number,
      key: string
    ): Promise<Inserted> => {
      const args = JSON.stringify([saved.id, saved.digest, place, revision]);
      const prior = insertsByCall.get(key);
      if (prior)
        return prior.args === args
          ? prior.result
          : Promise.resolve(refused('INVALID_ARGUMENT', 'That tool call ID was already used for a different request.', true));
      const result = landSaved(saved, place, revision);
      insertsByCall.set(key, { args, result });
      return result;
    };
    /**
     * Why this run can't add a family from the font library now, or null: font tokens are the whole site's, so it needs a
     * run that may change the whole site, still going, and never one in Content mode, where the site's design is
     * protected. Asked before Fontsource is (#5569), so a request that can't add a font fetches nothing for it.
     */
    const fontRefusal = () => {
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      if (restored) return refused('CONFLICT', restoredNothingMore(restored), false);
      if (contentModeOn(session.state))
        return refused(
          'SCOPE_MISMATCH',
          'Content mode is on: the site’s design is protected, so no font can be added. Nothing was added.',
          false,
          'The site’s design is protected in Content mode, so nothing was changed.'
        );
      if (authority.kind !== 'site') {
        const widen = current.tools.some((t) => t.name === 'request_wider_scope')
          ? 'request_wider_scope'
          : 'request_clarification (widenScope: true)';
        return refused(
          'SCOPE_MISMATCH',
          `A font from the font library is added to the whole site's fonts, which this request may not change. Nothing was added. Ask the user with ${widen} before choosing it.`,
          true,
          'This would change more than the assistant set out to change, so nothing was changed.'
        );
      }
      return null;
    };
    /**
     * Add a family from the font library to the project as one of this run's changes, before a font token names it: one
     * the app ships (#2284), or one Fontsource lists (#5569), downloaded until the run is stopped. Its files and licence
     * land as the font picker adds them.
     */
    const addLibraryFont = async (ref: LibraryFontRef): Promise<Awaited<ReturnType<NonNullable<ToolHost['addLibraryFont']>>>> => {
      const refusal = fontRefusal();
      if (refusal) return refusal;
      const r = await fontLibrary!.add(runId, ref, signal);
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      if (!r.ok || !r.family || !r.stack) return refused('CONFLICT', r.message ?? 'The font could not be added.', false);
      return {
        ok: true,
        family: r.family,
        stack: r.stack,
        ops: r.ops ?? [],
        revision: readRevision(),
        ...(r.note ? { note: r.note } : {})
      };
    };
    /** Fontsource's families (#5569), to find one the model names: asked of Fontsource once a session, until the run stops. */
    const fontsourceFamilies = async (): ReturnType<NonNullable<ToolHost['fontsourceFamilies']>> => {
      const refusal = fontRefusal();
      if (refusal) return refusal;
      const r = await fontLibrary!.fontsource(signal);
      return signal.aborted ? refused('CANCELLED', 'Canceled', false) : r;
    };
    /** The addresses the author wrote whole: asking for one sends nowhere anything they did not. */
    const allowedAddresses = new Set(imageLibrary ? authorTexts.flatMap((t) => addressesIn(maskMentions(t))) : []);
    /** The sites the author refused an image of in this request: none of theirs is asked about again. */
    const refusedHosts = new Set<string>();
    /**
     * Import a picture from the web (#3272) as one of this run's changes. An address the author did not write is shown to
     * them before anything is asked of it, each one by itself: an address can carry the project's own words to whoever
     * answers it, a site the author trusts included. The library is the whole site's, so it needs a run that may change
     * the whole site.
     */
    const landImage = async (image: RemoteImageRequest): Promise<ImageImport> => {
      if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
      if (restored) return refused('CONFLICT', restoredNothingMore(restored), false);
      if (authority.kind !== 'site') {
        const widen = current.tools.some((t) => t.name === 'request_wider_scope')
          ? 'request_wider_scope'
          : 'request_clarification (widenScope: true)';
        return refused(
          'SCOPE_MISMATCH',
          `An image from the web is added to the whole site's library, which this request may not change. Nothing was imported. Ask the user with ${widen} before importing it.`,
          true,
          'This would change more than the assistant set out to change, so nothing was changed.'
        );
      }
      const failed = (why: string, author?: string) =>
        refused('VALIDATION_FAILED', `The image was not imported: ${why.replace(/\.$/, '')}.`, true, author);
      const problem = imageLibrary!.problem(image.url);
      if (problem) return failed(problem, `The image was not imported: ${problem}.`);
      const url = withoutFragment(image.url);
      const host = new URL(url).host;
      if (!allowedAddresses.has(url)) {
        const declined = () =>
          failed(
            `the author did not allow images from ${host}. Go on without them, and do not ask for another`,
            'You did not allow this image to be downloaded.'
          );
        if (refusedHosts.has(host)) return declined();
        const answer = await askUser(
          `Download an image from ${host} into Assets?`,
          [IMAGE_YES, WRITE_NO],
          false,
          undefined,
          run.status === 'awaiting-input' ? 'running' : run.status,
          undefined,
          { detail: url }
        );
        if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
        if (answer !== IMAGE_YES && !TYPED_YES.test(answer)) {
          refusedHosts.add(host);
          return declined();
        }
        allowedAddresses.add(url);
      }
      const r = await imageLibrary!.add(runId, { ...image, url }, signal);
      // One that landed as the run was stopped is told as it is, for the run to record it before it is rolled back.
      if (r.ok) return { ...r, revision: readRevision() };
      return signal.aborted
        ? refused('CANCELLED', 'Canceled', false)
        : failed(r.message, `The image was not imported: ${r.message.replace(/\.$/, '')}.`);
    };
    /** Each import by its call: a call delivered again is answered as it was, never downloaded twice. */
    const imagesByCall = new Map<string, { args: string; result: Promise<ImageImport> }>();
    const importImage = (image: RemoteImageRequest, key: string): Promise<ImageImport> => {
      const args = JSON.stringify(image);
      const prior = imagesByCall.get(key);
      // The change was recorded the first time: again, it is an image the library has.
      if (prior)
        return prior.args === args
          ? prior.result.then((r) =>
              !r.ok
                ? r
                : !Object.hasOwn(session.state.assets.assets, r.asset.id)
                  ? refused('CONFLICT', 'That image was imported, and is no longer in the library.', true)
                  : { ...r, existing: true, ops: [], revision: readRevision() }
            )
          : Promise.resolve(refused('INVALID_ARGUMENT', 'That tool call ID was already used for a different request.', true));
      const result = landImage(image);
      imagesByCall.set(key, { args, result });
      return result;
    };
    /**
     * Whether the author allows a write the model opened by its own reading of the request (#2342, CONFIRMED_GROUPS): the
     * app's own question, naming exactly what would be kept. Null when it may go ahead (or the author's own words opened
     * it); otherwise what the model is told, and the rest of the response waits until it has heard it.
     */
    const confirmWrite = async (
      g: ToolGroup,
      question: string,
      yes: string,
      what: string,
      must = confirmsWrite(g)
    ): Promise<string | null> => {
      if (!must) return null;
      const answer = await askUser(
        question,
        [yes, WRITE_NO],
        false,
        undefined,
        run.status === 'awaiting-input' ? 'running' : run.status,
        undefined,
        {}
      );
      if (answer === yes && !signal.aborted) return null;
      declinedWrite = true;
      const typed = answer !== WRITE_NO && answer !== STOPPED_ANSWER && answer.trim() ? ` They answered: "${answer.trim()}".` : '';
      return `the author did not confirm ${what}, so nothing was done.${typed} Act on their answer, and never do it without their "${yes}".`;
    };
    /** What the request may do with the library besides reading it: save to it, or insert from it, as its message asked. */
    const libraryWrites: Pick<ToolHost, 'saveToLibrary' | 'insertSaved'> = {
      ...(groupPossible('save_to_library')
        ? {
            saveToLibrary: async (definitionId: string): Promise<SaveToLibraryResult> => {
              if (signal.aborted) return { ok: false, message: 'Canceled' };
              const name =
                (Object.hasOwn(session.state.components, definitionId) ? session.state.components[definitionId]?.name : undefined) ??
                definitionId;
              const refused = await confirmWrite(
                'save_to_library',
                `Save the component “${name}” to your personal library, for your other projects? If you saved it before, this replaces that copy.`,
                LIBRARY_YES,
                `saving "${name}" to the library`
              );
              if (refused) return { ok: false, message: sentence(refused) };
              if (signal.aborted) return { ok: false, message: 'Canceled' };
              const saved = await library!.save(definitionId, () => !signal.aborted);
              // In the library, the component outlives any rollback of the run: the request is not handed on (#3866).
              if (saved.ok) keptOutside = true;
              return saved;
            }
          }
        : {}),
      ...(groupPossible('use_library') ? { insertSaved } : {})
    };
    /** Set when the author kept a library file whose uses this run had already removed (#2838): the run ends, rolled back. */
    let keptAsset: string | null = null;
    /** What the author chose for each library file in use that the run asked to delete (#2838). */
    const assetRemovals = new Map<string, AssetRemovalChoice>();
    /** Each design state inspect_variation has read this run (#5178), by its ref: read once, however many reads it serves. */
    const stateDocs = new Map<string, ReturnType<NonNullable<RunSession['designStateDocs']>>>();
    const readStateDocs = (ref: string) => {
      let docs = stateDocs.get(ref);
      if (!docs) {
        docs = session.designStateDocs!(ref).catch(() => ({ ok: false as const, unavailable: 'state-unreadable' as const }));
        stateDocs.set(ref, docs);
        void docs.then((r) => !r.ok && stateDocs.get(ref) === docs && stateDocs.delete(ref));
      }
      return docs;
    };
    const host: ToolHost = {
      macros,
      get basicComponent() {
        return offeredGroups(current.tools.find((t) => t.name === 'request_tools')).includes('component_details');
      },
      // Another conversation's exact design (#5178): only one the request or a message sent into the run names, never the
      // one it is in, read at the state its digest compared unless a save moved the branch on and that state has gone.
      ...(!delegation && session.designStateDocs
        ? {
            variationDocs: async (id: string) => {
              const source = branchSources.get(id);
              if (!source) return { ok: false as const, reason: 'not-named' as const };
              if (!source.conversation || !source.head) return { ok: false as const, reason: 'no-design' as const };
              let ref = source.head;
              let r = await readStateDocs(ref);
              if (!r.ok && r.unavailable === 'state-missing' && session.branchDesignHead) {
                const now = await session.branchDesignHead(id).catch(() => null);
                if (now && now !== ref) {
                  source.head = ref = now;
                  r = await readStateDocs(ref);
                }
              }
              if (!r.ok) return { ok: false as const, reason: 'unavailable' as const };
              // A project component's code is read only with Developer mode on, as read_source is.
              return { ok: true as const, headStateRef: ref, docs: codeEnabled ? r.docs : { ...r.docs, code: {} } };
            }
          }
        : {}),
      // The author's personal library (#1970), listed for any request of theirs, without what Developer mode would refuse
      // as it is set now.
      ...(library
        ? {
            savedComponents: async () => {
              const [list, code] = await Promise.all([library.list(readState()), this.deps.codeEnabled?.() ?? Promise.resolve(true)]);
              return list.filter((c) => code || !c.code);
            }
          }
        : {}),
      ...libraryWrites,
      ...(fontLibrary ? { addLibraryFont, fontsourceFamilies } : {}),
      ...(groupPossible('import_images') ? { importImage } : {}),
      // Stays valid for the rest of a turn in which the user widens the scope.
      selection: () => selected,
      definitionTarget: () => startDefinition,
      inspectionDefinition: () => (ask ? undefined : definitionTarget(authority)?.definitionId),
      selectionLimited: () => authority.kind === 'selection',
      selectionGroup: () => authority.kind === 'selection' && !!authority.others?.length,
      selectionNarrow: () => authority.kind === 'selection' && (!!authority.part || authority.owner.kind === 'component'),
      componentLimited: () => authority.kind === 'component',
      pageLimit: () => (authority.kind === 'page' ? { pageId: authority.pageId, label: authority.label } : null),
      entryLimit: () =>
        !ask && authority.kind === 'entry'
          ? { collectionId: authority.collectionId, entryId: authority.entryId, label: authority.label }
          : null,
      layoutLimit: () => (authority.kind === 'template' ? { owner: authority.owner, label: authority.label } : null),
      ...(rebuildPin ? { rebuild: rebuildPin } : {}),
      // Another installed theme's components are found by a question, or a run that can place them (#3800).
      findsOtherThemes: () => findsOtherThemes(current.tools, { ask, delegated: !!delegation }),
      // A small window takes a theme section's design reference in smaller parts (#3447), as a few reads would fill it.
      // The window as the adapter knows it now: a local server may report a smaller one part way through the run.
      designScale: () => designReferenceScale(Math.min(capabilities.contextWindowTokens, adCaps().contextWindowTokens)),
      // A question changes nothing, whatever it was sent with.
      siteWide: () => !ask && authority.kind === 'site',
      // What the run may change, asked of edits a tool plans before it sends them (replace_site_text keeps only matches in reach).
      outsideReach: (operations: EditOperation[]) => {
        if (ask) return READ_ONLY_REFUSAL;
        // A guest's request changes only what the guest could change by hand (see apply).
        const guest = delegation ? checkEditBatch('collaborator', { operations }) : null;
        if (guest && !guest.ok) return guest.error.message;
        // One edit is checked against the project as it is, as the first step of a walk would: without the walk's setup.
        const step = operations.length === 1 ? authorityCheck(session.state, operations, authority) : null;
        if (typeof step === 'function') return step(session.state, operations[0]);
        return operations.length === 1 ? step : checkAuthority(session.state, operations, authority);
      },
      state: readState,
      revision: readRevision,
      // A question reads the problems the project had as it was asked about.
      diagnostics: () => (ask ? startDiagnostics : projectDiagnostics()),
      ...(editor.preview ? { controlPreview: (settings: PreviewControlSettings) => runHost.controlPreview!(settings, signal) } : {}),
      // More tools, for what the author asked in whatever words and language (#2342): only groups this step offered.
      requestTools: (asked: string[]) => {
        const offered = offeredGroups(current.tools.find((t) => t.name === 'request_tools'));
        const unknown = [...new Set(asked)].filter((g) => !offered.includes(g as ToolGroup));
        if (unknown.length)
          return {
            ok: false,
            message: `${unknown.map((g) => `"${g}"`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not offered to this request.${offered.length ? ` It can ask for: ${offered.join(', ')}.` : ''}`
          };
        const groups = [...new Set(asked as ToolGroup[])];
        const added = groups.flatMap((g) => [g, ...(GROUP_IMPLIES[g] ?? [])]).filter((g) => !requested.has(g));
        for (const g of added) requested.add(g);
        const before = current;
        const next = runTools();
        // The tools it brings or changes: a group that types a tool the run has names that tool.
        const tools = openedTools(before, next, groups);
        // Offered with the tools the step was sent, but bringing none now: a call before it in the same reply changed what
        // the run may do (the author kept it to a page, say). Nothing is opened, and the model is told so.
        if (!tools.length) {
          for (const g of added) requested.delete(g);
          return {
            ok: false,
            message: `${groups.map((g) => `"${g}"`).join(', ')} no longer ${groups.length === 1 ? 'brings' : 'bring'} any tool to this request: what it may change has changed since this step's tools were sent.`
          };
        }
        return { ok: true, opened: groups, tools };
      },
      // The page on screen when the request was sent, for a section it asks to go to; never the model's to read (#1406).
      // Chips after the words leave "here" where it ends the request.
      onlyShownPage: () => asksForThisPage(maskCode(userMsg.text, true)),
      attachedComponent: () => attachedCopy,
      shownPageId: () =>
        typeof ctx?.shownPageId === 'string' && Object.hasOwn(readState().pages, ctx.shownPageId)
          ? ctx.shownPageId
          : (ctx?.pageId ?? readState().site.homePageId),
      // The code workspace and a code component open only with Developer mode on, never for a collaborator (#1937).
      developerMode: () => codeEnabled,
      delegated: () => !!delegation,
      ...(groupPossible('save_version')
        ? {
            saveVersion: async (name: string, when: 'now' | 'after_changes') => {
              if (signal.aborted) return { ok: false, message: 'Canceled' };
              const clean = name.replace(/\s+/g, ' ').trim();
              const key = versionNameKey(clean);
              if (when === 'after_changes') {
                // Saved once the changes are kept (#1947): its name is checked now, so a name the store refuses is said
                // while the model can still ask for another.
                if (!session.completeRunWithVersions)
                  return {
                    ok: false,
                    message:
                      'A version of the site as this request leaves it cannot be saved here. The author can save it from History, Versions, once this request finishes.'
                  };
                if (restored)
                  return {
                    ok: false,
                    message: `This request restored the version "${restored.name}", its one change, so no version is saved after it. The author can save one from History, Versions.`
                  };
                if (!clean) return { ok: false, message: 'Give the version a name.' };
                if (clean.length > VERSION_NAME_MAX) return { ok: false, message: `Use a name of at most ${VERSION_NAME_MAX} characters.` };
                // The same version asked for again is queued once, under the name it was first given.
                if (!versionsQueued.has(key)) {
                  const refused = await confirmWrite(
                    'save_version',
                    `Save a version of the site called “${clean}” once this request’s changes are kept?`,
                    VERSION_YES,
                    `saving the version "${clean}"`
                  );
                  if (refused) return { ok: false, message: refused };
                  if (signal.aborted) return { ok: false, message: 'Canceled' };
                  versionsQueued.set(key, clean);
                }
                return { ok: true, queued: true, name: versionsQueued.get(key)! };
              }
              const earlier = savedVersions.get(key);
              if (earlier) return { ...earlier };
              const refused = await confirmWrite(
                'save_version',
                `Save a version of the site as it is now, called “${clean}”?`,
                VERSION_YES,
                `saving the version "${clean}"`
              );
              if (refused) return { ok: false, message: refused };
              if (signal.aborted) return { ok: false, message: 'Canceled' };
              const r = await session.saveVersionForRun!(runId, name, () => signal.aborted);
              if (r.ok) savedVersions.set(key, r);
              return r;
            }
          }
        : {}),
      ...(groupPossible('versions')
        ? {
            versions: () => session.versionsInfo!(),
            reviewVersion: async (id: string) => {
              const r = await session.reviewVersion!(id);
              return { ...r, ...(!ask && session.runChanged() ? { includesRunChanges: true } : {}) };
            }
          }
        : {}),
      ...(groupPossible('restore_version')
        ? {
            restoreVersion: async (id: string, name: string, review: VersionReview): Promise<RestoreVersionResult> => {
              if (signal.aborted) return { ok: false, message: 'Canceled' };
              // Only a request that may change the whole site restores it, checked as the restore runs (a scope narrowed
              // since the tools were chosen never gets past this).
              if (authority.kind !== 'site')
                return {
                  ok: false,
                  message:
                    'Restoring a saved version changes the whole site, and this request may change only part of it. Nothing was restored: the author can choose Whole site and ask again, or restore it from History, Versions.'
                };
              if (restored)
                return {
                  ok: false,
                  message: `This request already restored the version "${restored.name}", its one change. Nothing was restored.`
                };
              // A History step it took moved the project from where the author's review was worked out (#2012).
              if (stepped)
                return {
                  ok: false,
                  message: `This request already ${steppedText(stepped).replace(/^./, (c) => c.toLowerCase())}, so it cannot also restore a version. Nothing was restored: the author can ask again in a new message, or restore it from History, Versions.`
                };
              // Notes it pinned or resolved (#2000) are kept with its own step, which a restore lets go of.
              if (noteStage.changes().length)
                return {
                  ok: false,
                  message:
                    'This request already pinned or resolved notes, which are kept with its own change, so it cannot also restore a version. Nothing was restored: the author can ask again in a new message, or restore it from History, Versions.'
                };
              const r = await session.restoreVersionForRun!(
                runId,
                id,
                review.revision,
                { files: review.files, replaced: review.replaced, others: review.others },
                () => signal.aborted
              );
              // The restore is the author's own step, as History's is: the run let go of the project for it.
              if (r.ok && !r.unchanged) restored = { name };
              return r;
            }
          }
        : {}),
      ...(groupPossible('review_editions')
        ? {
            reviewEditions: () => runHost.reviewEditions!()
          }
        : {}),
      ...(notesWanted?.list && !delegation
        ? {
            notes: noteToolHost({
              read: () => runHost.notes!.list(),
              make: (draft) => runHost.notes!.make(draft),
              stage: noteStage,
              pin: notesWanted.pin && !ask,
              resolve: notesWanted.resolve && !ask,
              only: notesNamed(maskCode(userMsg.text)),
              // Only notes inside what the request may change (#2270), as the run's scope stands when each is changed: a
              // widened one reaches them all.
              outside: (note) =>
                noteOutside(session.state, authority, note, {
                  pageId: userMsg.context?.pageId,
                  selection: userMsg.context?.selection ?? null
                }),
              selected: () => (authority.kind === 'selection' ? (userMsg.context?.selection ?? null) : null),
              // A request that stepped History (#1405) changes no notes: the step is the author's own, never this turn's,
              // and what it changes after it (#2012) is only the site. Nor does one that restored a saved version (#1947),
              // which let go of the project: the restore was its one change.
              blocked: () =>
                stepped
                  ? 'This request stepped History, so it changes no notes. The author can ask again for that.'
                  : restored
                    ? `This request restored the version "${restored.name}", its one change, so it changes no notes. The author can ask again for that.`
                    : null
            })
          }
        : {}),
      ...(groupPossible('capture_review_edition')
        ? {
            queueReviewEdition: async (pages: ReviewPage[], widths: ReviewWidth[]) => {
              const asked = { pages, widths };
              if (reviewQueued && JSON.stringify(reviewQueued) !== JSON.stringify(asked))
                return {
                  ok: false as const,
                  message: `This request already queued a client review edition of ${reviewQueued.pages.map((p) => p.route).join(', ')}: one edition per request. Tell the author they can ask for another once it is captured.`
                };
              if (!reviewQueued) {
                const what = `${pages.map((p) => (p.title ? `${p.title} (${p.route})` : p.route)).join(', ')} at ${widths.map((w) => `${w.label} (${w.width}px)`).join(' and ')}`;
                const refused = await confirmWrite(
                  'capture_review_edition',
                  `Capture a client review edition of ${what} once this request’s changes are kept?`,
                  REVIEW_YES,
                  'capturing a client review edition'
                );
                if (refused) return { ok: false as const, message: sentence(refused) };
                if (signal.aborted) return { ok: false as const, message: 'Canceled' };
                // Another call of the same response may have queued one while the author was asked.
                const queued = reviewQueued as typeof asked | null;
                if (queued && JSON.stringify(queued) !== JSON.stringify(asked))
                  return {
                    ok: false as const,
                    message: `This request already queued a client review edition of ${queued.pages.map((p) => p.route).join(', ')}: one edition per request.`
                  };
                reviewQueued = asked;
              }
              return { ok: true as const, ...reviewQueued };
            }
          }
        : {}),
      ...(editor.history
        ? {
            stepHistory: async (direction: 'undo' | 'redo', count: number) => {
              if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
              if (stepped)
                return refused(
                  'CONFLICT',
                  `This request already ${stepped.direction === 'undo' ? 'undid' : 'redid'} ${steppedName(stepped)}: one History step per request. For another, the author can ask again or use the toolbar.`,
                  false
                );
              // Notes it pinned or resolved (#2000) are kept with its own step, which a History step leaves it without.
              if (noteStage.changes().length)
                return refused(
                  'CONFLICT',
                  `This request already pinned or resolved notes, which are kept with its own change, so it cannot also ${direction}. The author can ${direction} from Notes once it finishes.`,
                  false
                );
              if (restored)
                return refused(
                  'CONFLICT',
                  `This request already restored the version "${restored.name}", its one change. For a History step, the author can ask again or use the toolbar.`,
                  false
                );
              // Opened only by the model's reading of the request (#3863): the author says yes to the step it names.
              const next = historyNext();
              const label = direction === 'undo' ? next.undoTakesBack : next.redoPutsBack;
              const yes = direction === 'undo' ? HISTORY_UNDO_YES : HISTORY_REDO_YES;
              const more =
                count > 1 ? ` and the ${count - 1} change${count > 2 ? 's' : ''} ${direction === 'undo' ? 'before' : 'after'} it` : '';
              // Only a step History would take is asked about (it refuses the rest below), a step with no label too. The
              // author's own words waive the question only for the one step they name: "undo my last change" is no Redo.
              const canStep =
                !changedHere() && session.historyInfo().entries.filter((e) => e.applied === (direction === 'undo')).length >= count;
              const named = label ? `“${label}”` : `the ${direction === 'undo' ? 'last' : 'next'} change`;
              const must =
                requested.has('undo_redo') &&
                !(count === 1 && asksToStep(maskMentions((continuing && requestGate) || gateText), direction));
              const declined = canStep
                ? await confirmWrite(
                    'undo_redo',
                    `${direction === 'undo' ? 'Undo' : 'Redo'} ${named}${more}?`,
                    yes,
                    `${direction === 'undo' ? 'undoing' : 'redoing'} ${label ? `"${label}"` : named}`,
                    must
                  )
                : null;
              if (declined) return refused('CONFLICT', sentence(declined), false);
              const r = await session.stepHistoryForRun!(runId, direction, count);
              if (r.ok) {
                stepped = { direction, steps: count, ...(r.label ? { label: r.label } : {}) };
                await startFromStep();
              }
              return r;
            }
          }
        : {}),
      // The author's own exports: a collaborator's request never reads them.
      performance: () => (delegation ? null : (runHost.performance?.() ?? null)),
      briefWrite: () => briefAllowance,
      taskWrite: () => taskAllowance,
      // The to-do list is the author's own: a collaborator's request never reads it (#1928).
      tasksReadable: () => !delegation,
      apply: async (operations, expectedRevision, label, key, grants, requested) => {
        // A question is offered no tool that changes the site; anything that tries anyway is refused here.
        // Nothing in this run can get past these: no corrected call would be applied.
        if (ask) return refused('SCOPE_MISMATCH', READ_ONLY_REFUSAL, false);
        if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
        // A request that restored a saved version has let go of the project: that restore was its change (#1947).
        if (restored) return refused('CONFLICT', restoredNothingMore(restored), false);
        // Asset records are created only by the verified importer, never by the model.
        if (operations.some((o) => o.type === 'asset.add' || o.type === 'asset.relink'))
          return refused(
            'SCOPE_MISMATCH',
            'Images are never added with operations. import_remote_image brings one in from its web address, where it is offered (or after request_tools with import_images); otherwise ask the user to add them in Assets, then use search_assets.',
            false
          );
        if (operations.some((o) => o.type === 'asset.convert'))
          return refused(
            'SCOPE_MISMATCH',
            'The assistant cannot convert images. Ask the user to do it in Assets, with Convert format.',
            false
          );
        if (operations.some((o) => o.type === 'asset.edit'))
          return refused(
            'SCOPE_MISMATCH',
            'The assistant cannot crop or turn images. Ask the user to do it in Assets, with Crop and rotate.',
            false
          );
        if (operations.some((o) => o.type === 'component.import'))
          return refused(
            'SCOPE_MISMATCH',
            'The assistant cannot import component packages. Ask the user to import the package from the component library.',
            false
          );
        // Content mode (#2407) before the run's scope: no wider scope, and no approval to widen, lets a design change through.
        const locked = contentModeRefusal(session.state, operations);
        if (locked) {
          const r = contentModeBatchRefusal(session.state, operations, locked.message);
          return {
            ok: false as const,
            revision: readRevision(),
            error: {
              code: 'SCOPE_MISMATCH' as const,
              message: r.message,
              recoverable: r.recoverable,
              author: 'The site’s design is protected in Content mode, so nothing was changed.',
              details: CONTENT_MODE_DETAILS
            }
          };
        }
        // A collaborator's request changes only what that collaborator could change by hand, checked as its own edits
        // are, and first: its limits on copies hold before anything below copies the project to check the batch.
        if (delegation) {
          const allowed = checkEditBatch('collaborator', { operations });
          if (!allowed.ok)
            return refused(
              'SCOPE_MISMATCH',
              `${allowed.error.message} This request was sent by a guest in a live session, so it can make only the edits a guest can. Nothing in this batch was applied.`,
              true
            );
        }
        // The scope the call asks for is checked against the run's, never taken as more (spec 13.3): one that reaches
        // further is refused, and a narrower one limits the call on top of the run's own limits.
        const asked = requested ? requestedAuthority(session.state, requested, authority) : null;
        const narrower = asked && !('code' in asked) && asked.authority !== authority ? asked.authority : null;
        // The shared header and footer are edited in place; removing one would empty it on every page.
        const shellRoot = operations.find(
          (o) =>
            (o.type === 'node.remove' || o.type === 'node.removeKeepContent') &&
            o.owner.kind === 'shell' &&
            session.state.site.shell[o.owner.id as 'header' | 'footer']?.rootIds?.includes(o.nodeId)
        );
        // Refused for that, or for the scope it asks for, a batch's reach is never looked at (Developer mode comes first).
        const reach = !shellRoot && !(asked && 'code' in asked);
        // Developer mode's copies, the run's reach and the narrower reach the call asks for are each checked against the
        // project as the batch's operations before them leave it, in one walk of the batch, as each walk of its own would.
        const [refusal, denied, own] = this.timedCheck('agent.authorityCheck', () => {
          // A reason Developer mode gives without a walk comes first: the batch's reach is not looked at then.
          const code = !codeEnabled ? developerModeCheck(session.state, operations) : null;
          const looked = reach && typeof code !== 'string';
          return batchChecks(session.state, operations, [
            code,
            looked ? authorityCheck(session.state, operations, authority, grants) : null,
            looked && narrower ? authorityCheck(session.state, operations, narrower, grants) : null
          ]);
        });
        // Code, and copies that would make new code (duplicating a code component, say), need Developer mode.
        if (!codeEnabled) {
          if (refusal)
            return refused(
              'SCOPE_MISMATCH',
              `${operations.some((o) => CODE_OPERATIONS.has(o.type)) ? `Custom code is turned off for this user (Developer mode is off${delegation ? '' : '; only they can turn it on, in Settings > General'}).` : `${refusal} Developer mode is off for this user.`} Build this with theme components, layout primitives and styles instead.`,
              false
            );
        }
        if (shellRoot)
          return refused(
            'SCOPE_MISMATCH',
            'The shared header and footer cannot be removed. Edit their properties with instance.setProp and instance.listInsert instead.',
            true,
            'The shared header and footer can’t be removed, so nothing was changed.'
          );
        const beyond = (denied: string) => {
          // Named as the run is offered it: the small selection tools ask with their own tool.
          const widen = current.tools.some((t) => t.name === 'request_wider_scope')
            ? 'request_wider_scope'
            : 'request_clarification (widenScope: true)';
          const limit =
            authority.kind === 'selection' ? (authority.part ? `one part of ${authority.label}` : authority.label) : 'a selection';
          const why =
            authority.kind === 'component'
              ? `This request is about the ${authority.label} component, edited everywhere, so changes are limited to its design.`
              : authority.kind === 'page'
                ? `This request is limited to ${authority.label}: its sections and its own settings.`
                : authority.kind === 'entry'
                  ? `This request was sent with ${authority.label} open, so changes are limited to its words and details, filed under categories it already has.`
                  : authority.kind === 'template'
                    ? `This request was sent with ${authority.label} open, so changes are limited to it: its sections and elements, not a page, the header or footer, or the collection's fields and entries.`
                    : `This request was sent with ${limit} selected, so changes are limited to it.`;
          const author = `This would change more than ${authority.kind === 'selection' ? 'the selection' : authorityLabel(authority)}, so nothing was changed.`;
          // Recoverable: the user can let the run change more.
          return refused(
            'SCOPE_MISMATCH',
            `${denied} ${why} Nothing in this batch was applied. Ask the user with ${widen} before changing more.`,
            true,
            author
          );
        };
        if (asked && 'code' in asked) {
          // A scope that names nothing (or something it cannot tell apart) is a wrong ID, not a request for more.
          if (asked.code === 'INVALID_ARGUMENT' || asked.reread)
            return refused(
              asked.code,
              `${asked.message} Nothing in this batch was applied.${asked.reread ? ' Read the project again for the right ID.' : ''}`,
              true
            );
          return beyond(asked.message);
        }
        if (denied) return beyond(denied);
        if (own)
          return refused(
            'SCOPE_MISMATCH',
            `${own} This call asked to change only ${authorityLabel(asked!.authority)}. Nothing in this batch was applied: send it with a scope that covers what it changes.`,
            true,
            'This would change more than the assistant set out to change, so nothing was changed.'
          );
        // The pages the batch will change are measured as they are, before this run reached them, for the preview check.
        const endBaselines = perf ? perf.span('ai.baselines') : NO_SPAN;
        await preview.beforeApply(
          operations,
          session.state,
          (pageId, viewport, scheme) => measureLive(pageId, viewport, undefined, scheme),
          (pageId, viewport, scheme) => inspections.fresh(pageId, viewport, scheme)
        );
        endBaselines();
        // Stopped while the preview measured: the batch never lands.
        if (signal.aborted) return refused('CANCELLED', 'Canceled', false);
        const before = session.state;
        const revision = session.revision;
        // Asked as the batch's turn comes and as it is saved: a guest whose access has gone since lands nothing, and no
        // batch may change what only the host decides (where a contact form sends its messages).
        const guest = delegation
          ? (next: ProjectState | null): ToolError | null => {
              const gone = delegation.check();
              if (gone) return { code: 'CANCELLED', message: gone, recoverable: false };
              const problem = next ? guestEditProblem(session.state, next) : null;
              return problem
                ? { code: 'SCOPE_MISMATCH', message: `${problem} Nothing in this batch was applied.`, recoverable: true }
                : null;
            }
          : undefined;
        // Nor may any change take away a use of a library file the author chose to keep, or to replace (#2838).
        const kept =
          guest || [...assetRemovals.values()].some((d) => d.choice !== 'remove')
            ? (next: ProjectState | null): ToolError | null =>
                guest?.(next) ?? (next ? assetUseLoss(assetRemovals, session.state, next, operations) : null)
            : undefined;
        // Nor mark a picture decorative because the describer found it so (#4267): that verdict is only offered, and the
        // author's own words (their request, or an answer they gave) are what mark one.
        const decorativeOffered = (next: ProjectState | null): ToolError | null => {
          const assetId = next && described.size ? newlyDecorative(session.state, next, described) : null;
          if (!assetId || saidDecorative()) return null;
          const name = Object.hasOwn(next!.assets.assets, assetId) ? next!.assets.assets[assetId].name : assetId;
          return {
            code: 'SCOPE_MISMATCH',
            message: `${name} looks decorative to the image describer, but that is only an offer: never mark it decorative yourself. Leave it as it is and say in your reply that it looks decorative and the author can mark it so, or ask them with request_clarification. Nothing in this batch was applied.`,
            recoverable: true
          };
        };
        const guard = kept || described.size ? (next: ProjectState | null) => kept?.(next) ?? decorativeOffered(next) : undefined;
        let res: Awaited<ReturnType<typeof session.apply>>;
        try {
          // A layout's run writes that layout: the grant is the run's own authority, never the model's (see shared/collection-grant).
          const collectionWrite =
            authority.kind === 'template' ? ({ kind: 'layout', owner: authority.owner } as const) : grants?.collectionWrite;
          const send = (formRouting?: FormRoutingGrant) =>
            session.apply(
              { operations, expectedRevision },
              {
                label,
                source: 'ai',
                runId,
                history: false,
                idempotencyKey: `${applyKey}:${key}`,
                ...(collectionWrite ? { collectionWrite } : {}),
                ...(grants?.sourceWrite ? { sourceWrite: grants.sourceWrite } : {}),
                ...(grants?.sourceConnect ? { sourceConnect: grants.sourceConnect } : {}),
                ...(grants?.sourceRemove ? { sourceRemove: grants.sourceRemove } : {}),
                ...(grants?.briefWrite ? { briefWrite: grants.briefWrite } : {}),
                ...(grants?.taskWrite ? { taskWrite: grants.taskWrite } : {}),
                ...(grants?.shopifyWrite ? { shopifyWrite: grants.shopifyWrite } : {}),
                // Never a guest's: a collaborator's run changes no author profile (#4332), as checkEditBatch also says.
                ...(grants?.authorWrite && !delegation ? { authorWrite: grants.authorWrite } : {}),
                ...(formRouting ? { formRouting } : {}),
                ...(guard ? { guard } : {}),
                // A guest's run credits no author the guest did not name (#4327).
                ...(delegation ? { guest: true } : {})
              }
            );
          res = await send();
          // Asked once: a batch refused again, with the user's say, changes something they were not shown. Never asked of
          // a guest: where a form sends is the host's alone, and a guest's batch that changes it is refused as it is.
          const review = res.ok || delegation ? null : formRoutingReview(res.error);
          if (review) res = await approveRouting(review, send);
          // Refused again, or a guest's batch refused: the model hears why, never the session's review of it.
          if (formRoutingReview(res.error))
            res = { ...res, error: { code: res.error!.code, message: res.error!.message, recoverable: res.error!.recoverable } };
        } catch (e) {
          // A save that failed part way may have published the source before it threw: the run is undone, so it is kept.
          await keepDrafts(operations, { ok: true });
          throw e;
        }
        if (res.ok && session.revision !== revision) {
          const reach = preview.landed(operations, before, session.state);
          // A page check made before the change no longer describes a page it changed the look of; a component check
          // stops vouching for any page whose content it sampled.
          inspections.invalidate(
            reach.shared || reach.lists ? 'all' : checksReached(reach, session.state),
            pagesTouched(operations, session.state)
          );
        }
        await keepDrafts(operations, res);
        return res;
      },
      compileAll: () => runHost.compileAll(),
      // Stop never waits for a page the preview is still measuring: its answer, when it comes, goes unused.
      inspectLayout: (pageId, width, opts) =>
        untilStopped(opts ? runHost.inspectLayout(pageId, width, opts) : runHost.inspectLayout(pageId, width), signal),
      // The pages the preview check would measure before the run finishes: those it changed, and a few that show a shared change.
      changedPageIds: () => [...new Set(preview.plan(session.state).targets.map((t) => t.pageId))],
      ...(runHost.fileDiagnostics ? { fileDiagnostics: () => runHost.fileDiagnostics!() } : {}),
      signal,
      ...(runHost.inspectComponent
        ? {
            inspectComponent: (steps: ComponentPreviewStep[], scheme?: PaletteScheme) => runHost.inspectComponent!(steps, signal, scheme)
          }
        : {}),
      // A collaborator's request never reaches the project's external sources, whose settings name the host's secrets.
      ...(runHost.sources && !delegation ? { sources: runHost.sources(signal, runId) } : {}),
      ...(endpointHost ? { endpoints: endpointHost } : {}),
      ...(shopifyHost ? { shopify: shopifyHost } : {}),
      attachedFile: (id) => attachedFiles.get(id) ?? null,
      ...(webPages
        ? {
            webPages: {
              read: (url: string) => webPages.read(url),
              room: () => webRoom.left(turns),
              took: (chars: number) => webRoom.took(chars)
            }
          }
        : {}),
      ...(webPages
        ? {
            siteMaps: {
              map: (url: string) => webPages.map(url),
              grant: (urls: string[]) => webPages.grant(urls),
              room: () => webRoom.left(turns),
              took: (chars: number) => webRoom.took(chars)
            }
          }
        : {}),
      ...(webPages && this.deps.inspectWebsite
        ? {
            inspectWebsite: async (url: string) => {
              // The pages fetch_web_page may read, and nothing else (#3270): the page opened is the address as the author
              // wrote it, however the model wrote it (another scheme, a www., a slash more).
              const named = webPages.allows(url);
              if (!named)
                return {
                  refused: `Only a page the author wrote in their messages, or a same-site link of a page read in this request, can be inspected, and ${url} is not one. Ask the author for the address if they want that page inspected.`
                };
              if (websiteInspections >= MAX_WEBSITE_INSPECTIONS)
                return {
                  refused: `At most ${MAX_WEBSITE_INSPECTIONS} pages can be inspected in one request: work from what the earlier inspections found.`
                };
              // Counted before it opens, so calls sent together never pass the limit between them.
              websiteInspections++;
              // A small window keeps its room for the work: the design is given in brief, with no picture. A local model
              // that sees still gets one (#3864), its windows being small as a rule: the request leaves it out if it would
              // not fit, as it does any picture.
              const now = adCaps();
              const compact = onlyFocused || now.contextWindowTokens < FOCUSED_WINDOW_TOKENS;
              const seesPictures = !!capabilities.vision && (!compact || ad.provider === 'local');
              // Stop never waits for the window to be set up or cleared: the inspector, told by the signal, ends on its own.
              const result = await untilStopped(this.deps.inspectWebsite!(named, { signal, picture: seesPictures }), signal);
              return { result, seesPictures, compact };
            }
          }
        : {}),
      ...(codeWriterTarget ? { writeComponentCode: (request, callId) => writeCode(codeWriterTarget, request, callId) } : {}),
      ...(describer
        ? {
            describeImage: async (args: { assetId: string; pageId?: string; collectionId?: string; entryId?: string }) => {
              // Stop never waits for the describer: it is told by the signal, and sends nothing after.
              const r = await untilStopped(runHost.describeImage!(session, args, signal, describer), signal);
              if (r.ok) noteDescription(described, args.assetId, r.description, describedBy(r.by));
              return r;
            }
          }
        : {}),
      ...(groupPossible('download')
        ? { makeDownload: (file: { name: string; format: DownloadFormat; content: string; bytes: number }) => keepDownload(file) }
        : {}),
      ask: (question, choices, widenScope, images, descriptions) =>
        askUser(question, choices, widenScope, images, 'running', undefined, undefined, descriptions),
      // The app's own question (#1964, #1974), worded by the tool from what the main process found, with what it would
      // do (`detail`) shown whole: the author's edits wait while it is asked, so the project stays as it was when the
      // question was worded, and the author allows exactly what it shows.
      // The run's checkpoint, which takes in what the author saved while it waited, as stopping it would restore.
      runStart: () => session.runStartState?.() ?? startState,
      assetRemovals,
      revertRun: (summary) => {
        keptAsset = summary;
      },
      confirm: (question, choices, detail) =>
        askUser(question, choices, false, undefined, run.status === 'awaiting-input' ? 'running' : run.status, undefined, {
          ...(detail ? { detail } : {})
        }),
      authorEdits: () => {
        const saves = run.authorEdits.splice(0);
        // What the author saved is in no page the run was refused before: such a page is sent whole again rather than
        // repaired from a draft that would put back what the author changed. It is still owed until then.
        if (saves.length) for (const route of macros.drafts.keys()) (macros.outdated ??= new Set()).add(route);
        // Nor in a check of the preview made before it: each page it reaches is measured again before the run finishes,
        // and what the author changed there is never the run's to repair.
        for (const s of saves) {
          const reach = preview.authorSaved(s.operations, s.before, s.after);
          inspections.invalidate(reach.shared || reach.lists ? 'all' : checksReached(reach, s.after), pagesTouched(s.operations, s.after));
        }
        return saves.map((s) => s.summary);
      }
    };

    const addActivity = (label: string, tool: string): ChatActivity => {
      // A repair pass is finished once the next real step starts.
      for (const x of activities) if (x.tool === 'repair' && x.status === 'running') x.status = 'done';
      const a: ChatActivity = { id: newId('act'), label, status: 'running', tool };
      activities.push(a);
      this.emitMessage(run, msg);
      return a;
    };

    /**
     * Wanted pages the project lacks. Pages tried while the run was limited to a selection count once the
     * user widens it, and never while it stays limited. Pages carried from the request being continued always
     * count: that request reached the whole site, even if this run starts from its original selection.
     */
    const missing = (): MissingPage[] =>
      missingPages(
        wanted.filter((w) => authority.kind === 'site' || w.reason === 'carried'),
        startState,
        session.state
      );
    /** What an unfinished result saves for a "continue": missing pages, then new pages whose whole build was rejected. */
    const unfinishedPages = () => {
      const out: NonNullable<NonNullable<ChatMessage['result']>['unfinished']> = missing().map((w) => savedPage(w, session.state));
      for (const [route, d] of macros.drafts)
        if (!d.pageId && !Object.values(session.state.pages).some((p) => p.route === route) && !out.some((o) => o.route === route))
          out.push({ title: d.title ?? route, route });
      return out;
    };
    const notCreated = (w: MissingPage) => `The page ${describePage(w)} was not created.`;
    /**
     * Capture the client review edition this request queued (#1984), now that its changes are kept: never for a request
     * left unfinished, whose edition would show pages it never made, nor once it was stopped. What came of it is said
     * as checks; `outcome` says whether it was captured, stopped or not captured, for a request that changed nothing.
     */
    const captureReview = async (
      unfinished: boolean
    ): Promise<{ checks: ChatCheck[]; reviewEdition?: ChatReviewEdition; outcome: 'none' | 'captured' | 'stopped' | 'failed' }> => {
      const asked = reviewQueued;
      reviewQueued = null;
      if (!asked || !runHost.captureReviewEdition) return { checks: [], outcome: 'none' };
      const not = (why: string): ChatCheck[] => [{ status: 'issue', text: `The client review edition was not captured: ${why}` }];
      if (unfinished)
        return {
          checks: not('this request is not finished. Ask for it again once the pages are as the client should see them.'),
          outcome: 'failed'
        };
      if (editRefused)
        return {
          checks: not('a change this request tried was not made. Ask for it again once the pages are as the client should see them.'),
          outcome: 'failed'
        };
      if (signal.aborted) return { checks: not('the request was stopped.'), outcome: 'stopped' };
      const step = addActivity('Capturing the client review edition', REVIEW_CAPTURE_STEP);
      // The editor learns its changes are kept, so Stop stops only the capture and says so (#1984).
      run.capturing = true;
      this.setStatus(run, run.status === 'stopping' ? 'stopping' : 'validating');
      const r = await runHost
        .captureReviewEdition(runId, { routes: asked.pages.map((p) => p.route), widths: asked.widths }, signal)
        .catch((e: unknown): ReviewEditionResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
      run.capturing = false;
      step.status = r.ok ? 'done' : 'error';
      this.emitMessage(run, msg);
      if (!r.ok)
        return r.stopped
          ? { checks: [{ status: 'issue', text: 'The client review edition was stopped: nothing of it was kept.' }], outcome: 'stopped' }
          : { checks: not(r.message), outcome: 'failed' };
      const m = r.edition;
      const captured = m.captures.filter((c) => c.status === 'captured').length;
      const pages = m.routes.map((p) => p.title || p.route).join(', ');
      const widths = m.widths.map((w) => w.label).join(' and ');
      return {
        checks: [
          { status: 'pass', text: `Captured a client review edition of ${pages} at ${widths}. ${r.message}` },
          ...reviewMissingPictures(m).map((p): ChatCheck => ({
            status: 'issue',
            text: `Not pictured in the review edition: ${missingPictureWords(p)}`
          }))
        ],
        reviewEdition: { editionId: m.editionId, createdAt: m.createdAt, captured, total: m.captures.length },
        outcome: 'captured'
      };
    };
    /** What the summary says of an edition that was not captured, after the model's words, which said it would be. */
    const reviewSaid = (review: Awaited<ReturnType<typeof captureReview>>) =>
      review.outcome === 'stopped' || review.outcome === 'failed' ? ` ${review.checks[0]?.text ?? ''}`.trimEnd() : '';
    /** captureReview's result as the fields a result takes. */
    const reviewFields = (review: Awaited<ReturnType<typeof captureReview>>, checks: ChatCheck[] = []) =>
      review.outcome === 'none'
        ? checks.length
          ? { checks }
          : {}
        : { checks: [...checks, ...review.checks], ...(review.reviewEdition ? { reviewEdition: review.reviewEdition } : {}) };
    const notMade = (): ChatCheck[] =>
      [...[...macros.drafts.keys()].map((r) => `The page ${r} was not built.`), ...missing().map(notCreated)].map((text) => ({
        status: 'issue',
        text
      }));
    /** Links an earlier request left on other pages, which a run limited to one page may not connect. */
    const leftWaiting = (route: string) =>
      `Links to ${route} on other pages are still waiting, because this request may change only ${authority.kind === 'page' ? authority.label : 'one page'}. To connect them, choose Whole site and reply "continue".`;

    /**
     * Whether this attempt may hand the request to a stronger tier (#3866): an edit routed automatically, with a tier to
     * go to, that has done nothing a rollback cannot take back (a History step, a version saved or restored, a component
     * saved to the library) and asked the author nothing, whose answer belongs to this exchange.
     */
    const mayHandOff = () =>
      !!ctl.next &&
      !ask &&
      !delegation &&
      !signal.aborted &&
      !stepped &&
      !restored &&
      !savedVersions.size &&
      !keptOutside &&
      !msg.questions?.length;
    /** The next tier's adapter, opened before anything is undone, so a tier that cannot be opened leaves the attempt as it is. */
    let nextAdapter: OpenedAdapter | null | undefined;
    const readyToHandOff = async (): Promise<boolean> => {
      if (!mayHandOff()) return false;
      if (nextAdapter === undefined) {
        // Settings may have changed since the route was chosen: a frontier model turned off, or its key removed, is
        // never called, so the tier is asked for again as it is offered now.
        const opened = (await this.offeredNow(ctl.next!)) ? await this.deps.adapter(signal, ctl.next!.recipient).catch(() => null) : null;
        nextAdapter = opened && !('error' in opened) ? opened : null;
      }
      return !!nextAdapter && !signal.aborted;
    };

    /**
     * `repair`: the AI setup failed, not the request, and the card offers the way to fix it and send it again. `resend`
     * in its place: the provider could not take the request (#3974), and the card offers it again unchanged.
     * `escalate`: why a routed attempt failed, when a stronger tier may succeed (#3866): once its changes are undone and
     * the project is exactly as it was, the request goes to that tier instead of ending here.
     */
    const revertAndFinish = async (
      status: RunStatus,
      summary: string,
      error?: string,
      repair?: NonNullable<ChatMessage['result']>['repair'] | 'resend',
      evidence: ChatCheck[] = [],
      escalate?: EscalationReason
    ) => {
      run.steerable = false;
      const handOff = escalate && status === 'failed' && (await readyToHandOff()) ? escalate : null;
      // A question holds nothing and changed nothing, so it just ends.
      if (ask) {
        await finish(status, summary, { error, usage, ...sendAgain(repair) });
        return;
      }
      // A saved version the run restored stays, however the run ends after it (#1947): it is the change the card reports,
      // never one undone with the run, and the request is not one to send again.
      if (restored) {
        const said = `Restored the version "${restored.name}"`;
        await finish('completed', `${said}. ${summary}`, {
          error,
          usage,
          changes: [{ label: said }],
          ...(notMade().length ? { checks: notMade() } : {})
        });
        return;
      }
      // A History step the run took stays, however the run ends after it (#1405): it is the author's, never undone with
      // the run. What the run changed after it is (#2012), back to where the step left the project.
      if (stepped) {
        const said = steppedText(stepped);
        const after = changedHere() || landedAfterStep;
        let r: Awaited<ReturnType<typeof session.abortRun>>;
        if (after) drafts.reverted = true;
        try {
          r = await session.abortRun();
        } catch (e) {
          const why = (e as Error).message;
          await finish(
            'failed',
            `${said}. ${summary} The changes made after it could not all be undone (${why}). Check the project before going on.`,
            { error: why, usage, changes: stepChanges() }
          );
          return;
        }
        if (r.conflict) {
          await finish(
            'conflicted',
            `${said}. ${summary} A file was changed outside the app, so the AI changes made after it were kept for you to review.`,
            { error, usage, changes: [...stepChanges(), ...describeOps(executedOps, startState, session.state, opResults)] }
          );
          return;
        }
        // Changes after the step that could not be confirmed undone (the project taken over, a save left unsettled):
        // reopening settles them, and the card never says they are gone.
        if (after && !r.restored) {
          await finish(
            'failed',
            `${said}. ${summary} The changes made after it could not be confirmed undone. Reopen the project and check it before going on.`,
            { error, usage, changes: stepChanges() }
          );
          return;
        }
        // The step stays, and the request ended before it finished: partly done, whatever came after the step.
        const left = [...evidence, ...notMade()];
        await finish('partial', `${said}. ${summary}${after ? ' The changes made after it were undone.' : ''}`, {
          error,
          usage,
          changes: stepChanges(),
          ...(left.length ? { checks: left } : {})
        });
        return;
      }
      let r: Awaited<ReturnType<typeof session.abortRun>>;
      // Whatever the rollback does, the code the run wrote is not what the project keeps: its copies are named.
      drafts.reverted = true;
      try {
        // A handoff takes the next attempt's checkpoint in the same step, so nothing reaches the project between them.
        r = await session.abortRun(handOff ? runId : undefined);
      } catch (e) {
        // The rollback itself failed: never reported as stopped or as a clean failure, whatever ended the run.
        const why = (e as Error).message;
        await finish('failed', `${summary} Its changes could not all be undone (${why}). Check the project before going on.`, {
          error: why,
          usage
        });
        return;
      }
      // Routed (#3866): with every change undone and nothing changed outside the app meanwhile, the next tier takes the
      // request from the project exactly as it was. Anything less ends the run here, as it would have ended unrouted.
      if (handOff && r.restarted && r.restored && !signal.aborted && nextAdapter && msg.model && ctl.target && ctl.next) {
        const from: EscalatedFrom = {
          provider: msg.model.provider,
          id: msg.model.id,
          label: msg.model.label,
          tier: ctl.target.tier,
          ...(msg.model.localServer ? { localServer: msg.model.localServer } : {}),
          reason: handOff
        };
        ctl.handedOff = {
          to: ctl.next,
          adapter: nextAdapter,
          from,
          usage,
          sourceDrafts: [...drafts.rejected, ...drafts.applied],
          lost: drafts.lost,
          opened: [...opened],
          requests,
          detail: failureDetail(error, evidence)
        };
        endRun({ status: 'escalated' });
        return;
      }
      // Stopped while the rollback took the next checkpoint: the project is restored, and is given back as it is.
      if (r.restarted) {
        try {
          await session.abortRun();
        } catch (e) {
          const why = (e as Error).message;
          await finish(
            'failed',
            `${summary} The project was restored, but the request could not let go of it (${why}). Reopen the project before going on.`,
            { error: why, usage }
          );
          return;
        }
      }
      // An endpoint file it wrote that was changed outside it since (#1974) is the author's now, and is left as it is.
      const keptFiles = (r.kept ?? []).map((p): ChatCheck => ({
        status: 'issue',
        text: `${p} was changed outside this request after it wrote it, so it was left as it is now.`
      }));
      if (r.conflict) {
        // The AI's edits stay in place, so list them: the card is where the user goes to review them.
        await finish('conflicted', `${summary} A file was changed outside the app, so the AI changes were kept for you to review.`, {
          error,
          usage,
          changes: describeOps(executedOps, startState, session.state, opResults),
          ...(keptFiles.length ? { checks: keptFiles } : {})
        });
        return;
      }
      // Pages the request still lacks are named, so "Edit and try again" knows what is left.
      const lost = [
        ...evidence,
        ...keptFiles,
        ...(status === 'failed' ? missing().map((w): ChatCheck => ({ status: 'issue', text: notCreated(w) })) : [])
      ];
      // A setup failure says plainly whether the site changed, since the request is about to be sent again. Changes
      // that could not be confirmed undone are checked first, so the request is not offered again until they are. One
      // the provider could not take is offered again as it was only when the run left nothing a rollback cannot take
      // back (a version saved, a component kept in the library, a file changed outside it), which sending it again
      // would make twice, and was not stopped meanwhile (#3974).
      // A request that ends changing nothing (#2838) says so only once its changes are confirmed undone.
      const unconfirmed = status === 'no-changes' && mutated && !r.restored;
      const outcome =
        mutated && r.restored
          ? ' The project was restored to how it was before this request.'
          : mutated && keptFiles.length
            ? ' The rest of its changes were undone.'
            : unconfirmed
              ? ' Its changes could not be confirmed undone. Check the project before going on.'
              : repair && !mutated
                ? ` ${UNCHANGED}`
                : '';
      await finish(unconfirmed ? 'failed' : status, `${summary}${outcome}`, {
        error,
        usage,
        ...sendAgain(
          mutated && !r.restored
            ? undefined
            : repair === 'resend' && (savedVersions.size || keptOutside || keptFiles.length || signal.aborted)
              ? undefined
              : repair
        ),
        ...(lost.length ? { checks: lost } : {})
      });
    };

    /** Connect links whose page now exists, recording the change like any other step of the run. */
    const connectLinks = async () => {
      const links = await connectPendingLinks(host, macros, `links:${turns}`);
      if (links.outcome?.mutated) {
        mutated = true;
        executedOps.push(...(links.outcome.ops ?? []));
        opResults.push(...(links.outcome.results ?? []));
      }
      return links;
    };

    /**
     * The application's own check of the pages the run changed, in the preview (#742), reusing any check the model made
     * after its last change and trying once more one that could not run. `broke`: what the run brought in; `unresolved`:
     * the card's rows for what it could not tell. `until` bounds the measurements instead of the run's time limit.
     */
    const previewCheck = async (until?: number) => {
      const { targets, unchecked } = preview.plan(session.state);
      const unmeasured = targets.filter((t) => !inspections.fresh(t.pageId, t.viewport, t.scheme)?.ok);
      if (unmeasured.length) {
        const endCheck = perf ? perf.span('ai.finalCheck', { targets: unmeasured.length }) : NO_SPAN;
        const p = addActivity('Checking the changed pages in the preview', 'inspect_layout');
        if (signal.aborted) throw new Error('Canceled');
        // The pages are measured together, a few at a time (none is asked once the run is stopped), and recorded in
        // the order the plan lists them.
        const measured = await inTurns(unmeasured, MEASURE_AT_ONCE, (t) => measureLive(t.pageId, t.viewport, until, t.scheme));
        if (signal.aborted) throw new Error('Canceled');
        unmeasured.forEach((t, i) => {
          const m = measured[i];
          // A check that could not run names its page and width in its error's details.
          inspections.record(t.pageId, t.viewport, m.ok, m.ok ? m.content : (m.content.error.details ?? {}), m.ok ? m.report : undefined);
        });
        p.status = 'done';
        endCheck();
      }
      // Every current check of a page in the set counts, the model's at other widths too.
      const checkedPages = [...new Set(targets.map((t) => t.pageId))];
      const schemes = schemesOf(session.state);
      const latest = checkedPages.flatMap((pageId) =>
        WIDTH_ORDER.flatMap((viewport) =>
          schemes.map((scheme) => ({ pageId, viewport, ...(scheme ? { scheme } : {}), m: inspections.fresh(pageId, viewport, scheme) }))
        )
      );
      return { broke: preview.introduced(session.state, latest), unresolved: [...preview.unresolved(session.state, latest), ...unchecked] };
    };

    /** Each motion check's answer by component and project revision: a repair that changed nothing is not loaded again. */
    const motionChecked = new Map<string, ReturnType<typeof motionFindings>>();
    /**
     * The app's own check of the motion in the code this run wrote (#3512): each changed code component that may move or
     * hide something, loaded with motion welcome and with reduced motion on a page that shows it, or alone in its isolated
     * preview when no page does. `rows` go on the card; `problems` are the content it leaves hidden, for the model to fix.
     */
    const motionCheck = async (deadline?: number): Promise<{ rows: ChatCheck[]; problems: string[] }> => {
      const check = runHost.checkMotion;
      const ids = check ? changedMotionCode(executedOps, opResults, session.state) : [];
      if (!check || !ids.length) return { rows: [], problems: [] };
      const prefer = [...new Set(preview.plan(session.state).targets.map((t) => t.pageId))];
      const rows: ChatCheck[] = [];
      const problems: string[] = [];
      const p = addActivity('Checking the changed components’ motion in the preview', 'inspect_layout');
      for (const id of ids.slice(0, MAX_MOTION_CHECKS)) {
        if (signal.aborted) throw new Error('Canceled');
        const def = session.state.components[id];
        const placed = motionPlacement(session.state, id, prefer);
        const at: MotionAt = placed ?? { definitionId: id };
        const key = `${id}\n${session.revision}`;
        let found = motionChecked.get(key);
        if (!found) {
          // A checker that throws, at once or later, leaves the component unchecked; it never ends the run. One with a
          // deadline (a run stopped at its limit) is called off when it passes.
          const time = new AbortController();
          const stop = () => time.abort();
          signal.addEventListener('abort', stop, { once: true });
          const timer = deadline === undefined ? undefined : setTimeout(stop, Math.max(0, deadline - Date.now()));
          const result = await untilStopped(
            Promise.resolve().then(() => check(at, time.signal)),
            time.signal
          )
            .catch((e: unknown): MotionCheckResult => ({
              status: 'unchecked',
              why:
                time.signal.aborted && !signal.aborted ? 'There was no time left to check it.' : e instanceof Error ? e.message : String(e)
            }))
            .finally(() => {
              clearTimeout(timer);
              signal.removeEventListener('abort', stop);
            });
          if (signal.aborted) throw new Error('Canceled');
          found = motionFindings(def.name, placed ? session.state.pages[placed.pageId].title : null, result);
          motionChecked.set(key, found);
        }
        rows.push(found.row);
        problems.push(...found.problems);
      }
      const left = ids.length - MAX_MOTION_CHECKS;
      if (left > 0)
        rows.push({
          status: 'unverified',
          text: `The motion of ${left} more changed component${left === 1 ? ' was' : 's was'} not checked.`
        });
      p.status = 'done';
      return { rows, problems };
    };

    /** Each rebuild check's answer by component and project revision: a repair that changed nothing is not shown again. */
    const rebuildChecked = new Map<string, { problems: string[]; row: ChatCheck; unchecked?: string }>();
    /**
     * Make it my own (#3478): the component the run built, shown on its own at phone and desktop widths before the run is
     * kept (rebuildCheckFindings). Null when it built none. `unchecked`: the check itself could not run (no preview, out
     * of time), which no repair can fix: nothing unchecked is kept.
     */
    const rebuildCheck = async (deadline?: number): Promise<{ problems: string[]; row: ChatCheck; unchecked?: string } | null> => {
      const id = rebuildPin?.made;
      const def = id && Object.hasOwn(session.state.components, id) ? session.state.components[id] : undefined;
      if (!id || !def) return null;
      const key = `${id}\n${session.revision}`;
      const known = rebuildChecked.get(key);
      if (known) return known;
      const check = runHost.inspectComponent;
      const cannot = (why: string) => ({
        problems: [why],
        row: { status: 'issue' as const, text: `“${def.name}” could not be shown on its own at phone and desktop widths: ${why}` },
        unchecked: why
      });
      if (!check) return cannot('The preview can’t show a component on its own here.');
      const p = addActivity(`Checking “${def.name}” at phone and desktop widths`, 'inspect_layout');
      // As the motion check: a checker that throws, or runs past a deadline, leaves it unchecked and never ends the run.
      const time = new AbortController();
      const stop = () => time.abort();
      signal.addEventListener('abort', stop, { once: true });
      const timer = deadline === undefined ? undefined : setTimeout(stop, Math.max(0, deadline - Date.now()));
      const measured = await untilStopped(
        Promise.resolve().then(() => check(rebuildCheckSteps(id), time.signal)),
        time.signal
      )
        .then((results) => ({ results }))
        .catch((e: unknown) => ({
          why: time.signal.aborted && !signal.aborted ? 'There was no time left to check it.' : e instanceof Error ? e.message : String(e)
        }))
        .finally(() => {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        });
      if (signal.aborted) throw new Error('Canceled');
      p.status = 'done';
      const found =
        'why' in measured
          ? cannot(measured.why)
          : !measured.results.length
            ? cannot('The preview showed nothing in time.')
            : rebuildCheckFindings(def.name, id, measured.results);
      rebuildChecked.set(key, found);
      return found;
    };

    /**
     * The run reached a budget. Valid work so far is checked like a finished run's, the preview included, then kept as
     * one undoable step and the run ends partial, so the user can ask to continue. Work that does not validate, build
     * or show cleanly in the preview is rolled back with no repair pass: the budget is spent.
     */
    const stopAtLimit = async (what: string, error: string) => {
      run.steerable = false;
      if (ask) {
        await finish('failed', `Stopped after ${what} before answering.`, { error, usage });
        return;
      }
      // Routed (#3866): a lower tier that ran out of steps, time or context hands the request on with its work undone,
      // rather than keeping part of it for the author to continue.
      const stall = STALLS[error];
      if (stall && (await readyToHandOff())) {
        await revertAndFinish('failed', `Stopped after ${what}.`, error, undefined, [], stall);
        return;
      }
      if (!changedHere()) {
        // A History step the run took is a change, which the card names (see revertAndFinish).
        await revertAndFinish(
          'failed',
          stepped || restored ? `Stopped after ${what}.` : `Stopped after ${what} without making any changes.`,
          error
        );
        return;
      }
      this.setStatus(run, 'validating');
      const v = addActivity('Checking the changes so far', 'validate');
      const links = await connectLinks();
      if (signal.aborted) throw new Error('Canceled');
      const diags = [...projectDiagnostics(), ...(await untilStopped(runHost.compileAll(), signal))];
      if (signal.aborted) throw new Error('Canceled');
      const { fresh } = sortErrors(diags);
      if (fresh.length) {
        v.status = 'error';
        v.detail = fresh.map((d) => d.message).join(' ');
        await revertAndFinish('failed', `Stopped after ${what}, and the changes so far had errors.`, error);
        return;
      }
      // The model's time is spent, but the preview check still gets its own: a page it could not measure is no proof
      // the run broke nothing.
      const remaining = limitMs - (activeMs + Date.now() - lastResume);
      const { broke, unresolved } = await previewCheck(Date.now() + Math.max(remaining, LIMITS.finalCheckMs));
      if (broke.length) {
        v.status = 'error';
        v.detail = broke.map((b) => b.problems).join(' ');
        await revertAndFinish(
          'failed',
          `Stopped after ${what}, and the changes so far caused problems in the preview.`,
          error,
          undefined,
          broke.map((b): ChatCheck => ({ status: 'issue', text: b.card }))
        );
        return;
      }
      v.status = 'done';
      // A design made one's own (#3478) is kept only once both widths have shown it, as for a finished run.
      const rebuilt = await rebuildCheck(Date.now() + LIMITS.finalCheckMs);
      if (rebuilt?.problems.length) {
        await revertAndFinish(
          'failed',
          `Stopped after ${what}, before the new design showed properly on its own at phone and desktop widths, so nothing was kept.`,
          error,
          undefined,
          [rebuilt.row]
        );
        return;
      }
      // The motion of the code it wrote is listed too, within the final check's time: kept with the rest, with no turn
      // left to fix what it found.
      const motion = await motionCheck(Date.now() + LIMITS.finalCheckMs);
      const changes = [
        ...describeOps(executedOps, startState, session.state, opResults),
        ...(endpointHost?.changes() ?? []).map((label) => ({ label })),
        ...(shopifyHost?.changes() ?? []).map((label) => ({ label })),
        ...noteChangeLabels(noteStage.changes()).map((label) => ({ label }))
      ];
      // A shop section it placed with nothing chosen yet (#3604), read against the run's checkpoint before it is cleared.
      const unchosen = emptyShopifyChoices(session.runStartState?.() ?? startState, session.state);
      const committed = await completeRun(`AI (partial): ${cutAtWord(plainText(withoutCode(requestRaw)), 60)}`);
      msg.text = '';
      // Connecting links can take the project back to how it was: then nothing is kept, and nothing is partial.
      if (!committed) {
        if (stepped)
          await finish('partial', `${steppedText(stepped)}. Stopped after ${what} without making any other changes.`, {
            error,
            usage,
            changes: stepChanges(),
            checks: [{ status: 'issue', text: `Stopped at ${what} before the request was finished.` }]
          });
        else
          await finish('failed', `Stopped after ${what} without making any changes.`, {
            error,
            usage,
            checks: [{ status: 'issue', text: `Stopped at ${what} before the request was finished.` }]
          });
        return;
      }
      // Make it my own (#3478) is never continued: a request carried on would build a second design rather than finish
      // this one. Its design is checked, kept and named; a change to it is a request of its own.
      const kept =
        rebuildPin?.made && Object.hasOwn(session.state.components, rebuildPin.made)
          ? session.state.components[rebuildPin.made].name
          : null;
      if (rebuild && kept) {
        await finish(
          'partial',
          `I reached ${what} before finishing. “${kept}” is built, shows at phone and desktop widths and is kept in Your components, and you can undo it in one step. Ask for any change still to make to it in a new request, or edit it in Component Studio.`,
          {
            changes: [...stepChanges(), ...changes],
            checks: [
              ...buildChecks(diags, unresolved),
              ...(rebuilt ? [rebuilt.row] : []),
              ...motion.rows,
              { status: 'issue', text: `Stopped at ${what} before the request was finished.` }
            ],
            canUndo: committed,
            usage,
            error
          }
        );
        return;
      }
      await finish(
        'partial',
        `I reached ${what} before finishing, so I stopped here. The changes so far are checked and kept, and you can undo them in one step. Reply "continue" to carry on.`,
        {
          changes: [...stepChanges(), ...changes],
          checks: [
            ...buildChecks(diags, unresolved),
            ...(rebuilt ? [rebuilt.row] : []),
            ...motion.rows,
            ...links.missing.map((r): ChatCheck => ({ status: 'issue', text: `Links to ${r} do not go anywhere yet.` })),
            ...missing().map((w): ChatCheck => ({ status: 'issue', text: notCreated(w) })),
            ...unchosen.map((e): ChatCheck => ({ status: 'issue', text: emptyShopifyIssue(e, !!session.state.site.shopify) })),
            { status: 'issue', text: `Stopped at ${what} before the request was finished.` }
          ],
          canUndo: committed,
          usage,
          error,
          incomplete: true,
          unfinished: unfinishedPages(),
          pendingLinks: macros.pendingLinks
        }
      );
    };

    /**
     * The request does not fit the model's window and nothing has changed. The advice depends on why: a model loaded
     * with too small a context for any request needs setting up again, while a long conversation only needs a new one.
     */
    const failForContext = async (system: string, tools: ToolDefinition[], error: string, reported?: ContextOverflow) => {
      run.steerable = false;
      // A local adapter has already taken in what the error reported, together with any size set in Settings. A
      // teacher's provider (#4919) refusing what it was sent speaks of its own window, not its target's.
      const caps = teacher && reported ? ad.adapter.capabilities() : adCaps();
      const windowTokens = caps.contextWindowKnown ? caps.contextWindowTokens : reported?.windowTokens;
      // A refusal of the adapter's own correction says nothing about the request the run sent.
      const v = contextVerdict({
        system,
        tools,
        items,
        current: requestItem,
        windowTokens,
        maxOutputTokens: caps.maxOutputTokens,
        reported,
        rejected: !!reported && !reported.retried,
        constrained: constrainedJson,
        shared: !!caps.sharedSchemas
      });
      const n = (t: number) => t.toLocaleString('en-US');
      const size = windowTokens ? `${n(windowTokens)}-token context` : 'context';
      const help =
        ad.adapter.contextHelp?.(v.recommendedTokens) ?? `Load the model with a context of ${n(v.recommendedTokens)} tokens or more.`;
      const needs = `The assistant needs at least ${n(v.minimumTokens)} tokens${v.estimated ? ' (an estimate)' : ''} for its instructions, its tools, your message and a short reply, and about ${n(v.recommendedTokens)} to work through a request.`;
      const history = items.indexOf(requestItem) > 0;
      const summary =
        v.kind === 'setup'
          ? `This model's ${size} cannot hold even a first request. ${needs} ${help} ${v.estimated && history ? 'Starting a new conversation is unlikely to help.' : 'Starting a new conversation will not help.'}`
          : v.kind === 'conversation'
            ? `This conversation has grown too long for the model's ${size}. Start a new conversation to carry on, or load the model with a larger context.`
            : v.kind === 'run'
              ? `The model's ${size} filled up while it worked on this request${stepped || restored ? '' : ', before anything changed'}. Try a smaller request, or load the model with a larger context.`
              : `The request is too long for this model's context. If this conversation is long, start a new one. If a new conversation fails too, the model needs a larger context: ${needs} ${help}`;
      // Only the compatible server's window is set in Settings. Builder's loader owns the device allocation.
      await revertAndFinish(
        'failed',
        summary,
        error,
        v.kind === 'setup' && ad.provider === 'local' && !ad.onDevice ? 'settings' : undefined,
        [],
        'context'
      );
    };

    /**
     * Offer only the small tools from now on, or those a smaller window the server has reported since the run began
     * chooses (#3862), when that actually makes the request smaller. A question, a definition
     * run the user let change more, or a selection the small tools cannot cover has nothing smaller to fall back to.
     */
    const narrowTools = () => {
      const size = (run: RunTools) =>
        estimateRequestTokens(
          systemPrompt(readState(), run, fitDestination, constrainedJson, briefShown, mentioned, minimal),
          wireTools(run).tools,
          [],
          constrainedJson,
          !!capabilities.sharedSchemas
        );
      let smallest = size(runTools());
      let narrowed = false;
      if (!onlyFocused) {
        onlyFocused = true;
        const focused = size(runTools());
        if (focused < smallest) [smallest, narrowed] = [focused, true];
        else onlyFocused = false;
      }
      // A window the server reported since the run began, smaller than the one the tools were chosen for, may take
      // smaller ones still: the page tool's compact form (#3862).
      const reported = adCaps().contextWindowTokens;
      if (reported < toolCaps.contextWindowTokens) {
        const was = toolCaps;
        toolCaps = { ...toolCaps, contextWindowTokens: reported };
        if (size(runTools()) < smallest) narrowed = true;
        else toolCaps = was;
      }
      return narrowed;
    };

    /**
     * Summarise one more exchange of the earlier conversation, oldest first, for the rest of this run; once every
     * earlier message is summarised, the summary's own oldest exchanges go. The stored summary keeps the usual window,
     * so a later request to a model with more room hears the recent messages in full again. False when nothing is left
     * to give up.
     */
    const foldHistory = (): boolean => {
      const carried = carriedOut();
      if (replayFrom < earlier.length) {
        // A request goes with its reply, so a question is never replayed without its answer.
        const pair = earlier[replayFrom]?.role === 'user' && earlier[replayFrom + 1]?.role === 'assistant';
        replayFrom = Math.min(earlier.length, replayFrom + (pair ? 2 : 1));
        summary = summarizeEarlier(earlier, replayFrom, summary);
      } else if (summary?.turns.length) {
        summary = summary.turns.length > 1 ? { ...summary, turns: summary.turns.slice(1), omitted: summary.omitted + 1 } : null;
      } else return false;
      items.splice(0, items.indexOf(requestItem), ...historyItems());
      // The request a "continue" carries on, folded into the summary just now, is repeated in its context.
      if (carriedOut() !== carried) requestItem.text = requestMessage();
      return true;
    };
    /**
     * Compact the conversation before the run's first request goes (#4543), as Compact conversation does, once that
     * request takes `threshold` percent of the model's window or more: the exchanges before the newest earlier one go
     * into the summary, and stay there for later requests. Only when the request comes out smaller. The conversation
     * keeps the compaction, saved with the turn, and the editor is told at once.
     */
    const compactFirst = (threshold: number, windowTokens: number, measure: () => number): void => {
      const conv = run.transcript.conv;
      const before = measure();
      if ((before / windowTokens) * 100 < threshold) return;
      const through = compactionBoundary(earlier, conv.compactions, summary);
      const at = through ? earlier.indexOf(through) + 1 : 0;
      if (!through || at <= replayFrom) return;
      const was = { replayFrom, summary };
      restoreHistory({ replayFrom: at, summary: summarizeEarlier(earlier, at, summary) });
      // Measured as it goes out: a summary longer than the messages it stands for gains nothing.
      if (measure() >= before) return restoreHistory(was);
      conv.compactions = [...readCompactions(conv.compactions), { throughId: through.id, time: new Date().toISOString() }];
      if (summary) conv.earlierSummary = summary;
      run.replay = { summary, start: replayFrom };
      this.deps.emit({ runId, conversationId: run.conversationId, kind: 'compacted', compactions: structuredClone(conv.compactions) });
    };
    /** Put the earlier conversation back as it was before `foldHistory` summarised more of it. */
    const restoreHistory = (to: { replayFrom: number; summary: EarlierSummary | null }) => {
      const carried = carriedOut();
      replayFrom = to.replayFrom;
      summary = to.summary;
      items.splice(0, items.indexOf(requestItem), ...historyItems());
      if (carriedOut() !== carried) requestItem.text = requestMessage();
    };
    /**
     * After the server refused a request as too long: summarise the earlier conversation until the request is smaller
     * by what the server counted over its window (scaled to the app's own estimate), or by half of the earlier
     * conversation when it gave no count. True only when the request did get smaller, so the same request is never sent again.
     */
    const foldForRefusal = (system: string, tools: ToolDefinition[], reported?: ContextOverflow): boolean => {
      const size = () => estimateRequestTokens(system, tools, items, constrainedJson, !!capabilities.sharedSchemas);
      const start = size();
      // The first refusal's earlier conversation, which the small tools get back if they are tried after it.
      if (turns === 1) beforeRefusals ??= { replayFrom, summary };
      const prompt = reported?.promptTokens;
      const window = reported?.windowTokens;
      // Over the window, or inside it with too little room left for a reply.
      const short = prompt && window ? Math.max(1, prompt - window + MIN_OUTPUT_TOKENS) : 0;
      const earlierTokens = estimateRequestTokens('', [], items.slice(0, items.indexOf(requestItem)));
      const excess = short ? Math.ceil((short * start) / prompt!) : Math.ceil(earlierTokens / 2);
      while (start - size() < excess && foldHistory());
      return size() < start;
    };
    /** The earlier conversation before the server first refused this run's first request as too long. */
    let beforeRefusals: { replayFrom: number; summary: EarlierSummary | null } | null = null;

    /**
     * Whether a run may be sent back to make a component reusable: only one that may change that component's whole
     * design and contract (the whole site, or the component edited everywhere), so every fix it is asked for is one it
     * can make. A narrower request never is; what it leaves is listed on the result.
     */
    const canFix = (d: Diagnostic) =>
      d.owner?.kind === 'component' &&
      (authority.kind === 'site' || (authority.kind === 'component' && authority.definitionId === d.owner.id));
    /** Room for a read, a fix, a check and another finish, so the advice never pushes a finished run into a limit. */
    const roomToFix = () =>
      turns + 4 <= LIMITS.modelTurns && toolCalls + 6 <= LIMITS.toolCalls && activeMs + (Date.now() - lastResume) < limitMs * 0.75;

    /**
     * Ask the pre-turn tool router (#5501) which of the groups request_tools offers this request's first step should bring,
     * and open those with it. Only for a focused run on a native model, the author's own and not a teacher's (whose
     * recordings teach the choice through request_tools, #5498), and only on the request's first attempt: a handoff's
     * tier chooses its own. Whatever it answers outside the menu is ignored, and a router that fails or is slow leaves
     * the first step as it was; either way request_tools still offers every group left closed.
     */
    const routeFirstStep = async (base: RunTools, sent: readonly ToolDefinition[]): Promise<boolean> => {
      const router = this.deps.routeToolGroups;
      if (!router || teacher || ctl.carried || toolCaps.toolCalling !== 'native' || !base.focused) return false;
      const menu = offeredGroups(base.tools.find((t) => t.name === 'request_tools'));
      if (!menu.length) return false;
      const { initialGroupTools } = describeFirstMenu(base, menu);
      const input: ToolRouterInput = {
        message: userMsg.text,
        editorContext: recordedEditorContext([requestItem], userMsg.text) ?? null,
        toolMode: base.mode,
        focused: true,
        // Sorted, as a router example records them (teacherNote).
        openGroups: TOOL_GROUPS.filter(groupOpen).sort(),
        tools: sent.map((t) => t.name),
        groups: menu.map((g) => ({ name: g, tools: initialGroupTools[g] ?? [] }))
      };
      const left = limitMs - (activeMs + Date.now() - lastResume);
      const decision = await askToolRouter(router, input, signal, Math.max(0, Math.min(TOOL_ROUTER_TIMEOUT_MS, left)));
      if (decision === 'cancelled') throw new Error('Canceled');
      // What it chose, with what each brings, that the run could be given and does not have open already.
      for (const g of decision.chosen.flatMap((c) => [c, ...(GROUP_IMPLIES[c] ?? [])]))
        if (groupPossible(g) && !groupOpen(g)) routed.add(g);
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
    };
    /**
     * The first request, with the groups the router opened, is more than the model's window holds: they close again and
     * the step goes as it would have without the router, request_tools offering them. False when it opened none.
     */
    const dropRouted = (why: string): boolean => {
      if (!routed.size) return false;
      const groups = TOOL_GROUPS.filter((g) => routed.has(g));
      for (const g of routed) requested.delete(g);
      routed.clear();
      // The request is written again, and its tools ordered afresh, whatever else opened meanwhile.
      contextGroups = -1;
      sentOrder = [];
      run.learn?.({ type: 'tool_router', source: 'pre_turn_router', discarded: why, groups });
      return true;
    };

    try {
      outer: while (true) {
        if (signal.aborted) throw new Error('Canceled');
        if (++turns > LIMITS.modelTurns) {
          await stopAtLimit(`the limit of ${LIMITS.modelTurns} steps`, 'turn limit');
          return;
        }
        activeMs += Date.now() - lastResume;
        lastResume = Date.now();
        if (activeMs > limitMs) {
          await stopAtLimit(timeLimit, 'time limit');
          return;
        }
        // A step that goes ahead takes the author's messages again, after hearing those sent since the last (#4540).
        run.steerable = true;
        await readSteerBranches();
        // Stopped, or the project closed, while they were read: nothing more is sent.
        if (signal.aborted) throw new Error('Canceled');
        hearSteers();
        current = runTools();
        /**
         * The model opened tool groups on the step before (#3863): tools it never had come with this step, so its request
         * is fitted to the window as the first one is, the request's own context making room before anything else goes.
         */
        const opened = openedGroups() !== contextGroups;
        // A retry of the same step (a request the provider found too long) is still that step.
        if (opened) groupsTurn = turns;
        const firstFit = turns === 1 || groupsTurn === turns;
        // The request's context names what Undo and Redo would step now, and carries the component tool's worked calls
        // and shop sections' examples.
        if (opened) {
          contextGroups = openedGroups();
          const historyNow = !historyShown && current.tools.some((t) => t.name === 'step_history');
          // The SEO view's note names the post writer once the entries' group brought it.
          const postsNow = !!ctx?.seo && seoPosts() !== seoPostsShown;
          const [nextExamples, nextBlueprints] = [examplesNow(), blueprintsNow()];
          // The first request has not gone yet (groups the router opened, #5501): it is written again in full.
          const unsent = turns === 1;
          const fieldsNow = (unsent || (!!selection?.text && !textOnly())) && capabilities.toolSelection === 'compact';
          if (fieldsNow) selection = selectionNow();
          if (
            unsent ||
            fieldsNow ||
            historyNow ||
            postsNow ||
            JSON.stringify([nextExamples, nextBlueprints]) !== JSON.stringify([examples, blueprints])
          ) {
            seoPostsShown = seoPosts();
            historyShown = current.tools.some((t) => t.name === 'step_history');
            [examples, blueprints] = [nextExamples, nextBlueprints];
            requestItem.text = requestMessage();
          }
        }
        // In the order the provider is sent them, the tools that stay as they are first (#2072): what is measured
        // against the window is what goes out, as a small model's tool list names a shared note beside its first use.
        let { tools, stableTools } = wireTools(current);
        let { text: system, stable: stableSystem } = systemSplit(
          readState(),
          current,
          fitDestination,
          constrainedJson,
          briefShown,
          mentioned,
          minimal
        );
        const caps = adCaps();
        // The author's request, past the share of the window chosen in Settings, compacts its conversation first (#4543):
        // weighed once a run, on the first request as it would go out, against this model's window.
        // Nothing chosen, a small window compacts at its default (#5306).
        const setting: number | 'off' | null | undefined = compactRetry ? compactRetry.setting : run.compactAt;
        compactRetry = null;
        const compactAt = setting !== undefined ? autoCompactAt(setting, caps.contextWindowTokens) : null;
        const compacts = () =>
          !!compactAt &&
          caps.contextWindowTokens > 0 &&
          (estimateRequestTokens(system, tools, items, caps.toolCalling === 'constrained-json', !!caps.sharedSchemas, !teacher) /
            caps.contextWindowTokens) *
            100 >=
            compactAt;
        // The groups the router opened (#5501) never make the first request compact the conversation: it goes without them,
        // and compaction is weighed on it as it would have been.
        if (turns === 1 && routed.size && compacts() && dropRouted('compaction')) {
          compactRetry = { setting };
          turns--;
          continue outer;
        }
        // Asked only of a first request that goes out as it is, with nothing compacted or shortened (below).
        const routable = turns === 1 && !routerAsked && !compacts();
        if (setting !== undefined) {
          run.compactAt = undefined;
          const threshold = autoCompactAt(setting, caps.contextWindowTokens);
          if (threshold && caps.contextWindowTokens > 0)
            compactFirst(threshold, caps.contextWindowTokens, () =>
              estimateRequestTokens(system, tools, items, caps.toolCalling === 'constrained-json', !!caps.sharedSchemas, !teacher)
            );
        }
        // Keep parts of long reads until everything else that can go has gone (see below).
        const fit = (evictParts = false) =>
          applyContextBudget(items, {
            system,
            tools,
            capabilities: caps,
            isMutation: (n) => MUTATING_TOOLS.has(n as never) && !NOTE_WRITES.has(n),
            argumentsOf: decodedArguments,
            revision: readRevision(),
            evictParts,
            // A teacher's (#4919) is fitted as its target's request, which replays none of the teacher's provider data.
            replay: !teacher
          });
        let budget = fit();
        if (turns === 1 && !routerAsked) {
          routerAsked = true;
          // The pre-turn tool router (#5501), once, on the first request as it would go out: what it reads is what the
          // model would be sent. One that already fills the window is not given more tools up front. The step is then
          // asked again, with what it opened and the author's messages sent meanwhile, and nothing goes after a Stop.
          if (routable && !budget.overflow && this.deps.routeToolGroups) {
            const asked = await routeFirstStep(current, tools);
            if (signal.aborted) throw new Error('Canceled');
            if (asked) {
              // The step is weighed for compaction again, with what the author sent meanwhile.
              compactRetry = { setting };
              turns--;
              continue outer;
            }
          }
        }
        // The first request with the groups the router opened goes only as it is: needing anything shortened, it goes
        // without them, as it would have.
        if (turns === 1 && budget.overflow && dropRouted('context limit')) {
          // A pass with the router's groups never compacts (above): the step goes on weighing it as it would have.
          compactRetry = { setting };
          turns--;
          continue outer;
        }
        // Too long before the first call: slot details go first, wherever they are, as a read shows them again.
        // A later step rebuilds the page's first look only while the run has changed nothing: the look the model acted on
        // names the sections as they were, and a fresh read shows them as they are. (An open layout is read afresh with
        // every request message, so shortening it changes nothing else.)
        const lookAgain = turns === 1 || !changedHere();
        if (budget.overflow && firstFit && caps.contextWindowKnown) {
          slotDetails = false;
          if (glance && ctx && lookAgain)
            glance = pageGlance(readState(), authority.kind === 'page' ? authority.pageId : ctx.pageId, glanceRoom, indent, false);
          requestItem.text = requestMessage();
          budget = fit();
        }
        // Still too long: the conversations the request names (#5174) are told in short, their latest requests and labels
        // left out and fewer rows of their changes kept, before any of the page's sections go.
        // Only the request's context changes, so on any step.
        if (budget.overflow && caps.contextWindowKnown && branchDetail === 'full' && requestBranches.length) {
          branchDetail = 'compact';
          requestItem.text = requestMessage();
          budget = fit();
        }
        // Still too long: the page's sections are a convenience, one read_page away, so fewer of them go (their words
        // first, then sections from the end), then none, before any tool is given up.
        for (const share of [2, 4, 0]) {
          if (!budget.overflow || !firstFit || !lookAgain || !caps.contextWindowKnown || !glance || ask || !ctx) break;
          glanceRoom = share ? Math.floor(glanceChars / share) : 0;
          glance = share
            ? pageGlance(readState(), authority.kind === 'page' ? authority.pageId : ctx.pageId, glanceRoom, indent, false)
            : null;
          requestItem.text = requestMessage();
          budget = fit();
        }
        // So is a layout's: fewer of its sections, then only its owner, read_layout away.
        for (const share of [2, 4, 0]) {
          if (!budget.overflow || !firstFit || !caps.contextWindowKnown || !shownLayout) break;
          layoutChars = share ? Math.floor(glanceChars / share) : 0;
          requestItem.text = requestMessage();
          budget = fit();
        }
        // Still too long: the project's diagnostics are one validate_project away, so the list shrinks to half its room
        // (or to how many there are), then goes, before the brief or any tool.
        for (const room of [Math.floor(diagnosticsRoom / 2), 0]) {
          if (!budget.overflow || !firstFit || !caps.contextWindowKnown || diagnosticsRoom <= 0 || !diagnostics()) break;
          diagnosticsRoom = room;
          requestItem.text = requestMessage();
          budget = fit();
        }
        // Still too long: the attached files' text is one read_attached_file away, so less of it is shown, then none.
        for (const share of [4, 0]) {
          if (!budget.overflow || !firstFit || !caps.contextWindowKnown || !requestFiles.length || fileChars <= 0) break;
          fileChars = share ? Math.floor(attachedFileChars(capabilities.contextWindowTokens) / share) : 0;
          requestItem.text = requestMessage();
          budget = fit();
        }
        // The brief is background the author can read for themselves: a request that fits only without it goes out
        // without it, for the rest of the run, before any tool is given up or the run stops. No call names it, so
        // unlike the tools it can go on any step.
        if (budget.overflow && (turns > 1 || caps.contextWindowKnown) && briefShown && hasPrivateContext(readState())) {
          briefShown = false;
          ({ text: system, stable: stableSystem } = systemSplit(
            readState(),
            current,
            fitDestination,
            constrainedJson,
            briefShown,
            mentioned,
            minimal
          ));
          budget = fit();
        }
        // The earlier conversation is next: its oldest exchanges are summarised, one at a time, keeping what was
        // decided, before any tool is given up or the run is refused. It is only text, so on any step.
        if (budget.overflow && (turns > 1 || caps.contextWindowKnown)) {
          const unfolded = { replayFrom, summary };
          while (budget.overflow && foldHistory()) budget = fit();
          // Not even with all of it summarised: the small tools are tried next, with the earlier conversation as it
          // was, so it is summarised only as far as they need.
          if (budget.overflow && turns === 1 && caps.contextWindowKnown && !current.focused) {
            restoreHistory(unfolded);
            budget = fit();
          }
        }
        // A known window that cannot hold the general tools may still hold the small set. Only before this run's
        // first call, so no call in the history names a tool that is no longer offered.
        if (budget.overflow && turns === 1 && caps.contextWindowKnown && narrowTools()) {
          current = runTools();
          sentOrder = [];
          ({ tools, stableTools } = wireTools(current));
          // The list says where the rest are with the tools it now has.
          requestItem.text = requestMessage();
          ({ text: system, stable: stableSystem } = systemSplit(
            readState(),
            current,
            fitDestination,
            constrainedJson,
            briefShown,
            mentioned,
            minimal
          ));
          budget = fit();
          while (budget.overflow && foldHistory()) budget = fit();
        }
        // Last, older parts of posts, pages and files the model can read again (#1925): only once the
        // earlier conversation is summarised as far as it goes, so parts that fit beside it are never given up.
        if (budget.overflow && (turns > 1 || caps.contextWindowKnown)) budget = fit(true);
        /**
         * A teacher (#4919) is sent the full system message for the tools the request offers, made from the same project
         * state, brief and tools as the student's it was fitted with (nothing has been awaited since), its tools'
         * parameters with their descriptions (#5499), and request_tools naming what its groups are for (teacherTools,
         * #5498). The request's record keeps the student's system message and tools beside it, with where each open
         * group came from.
         */
        const sentTools = teacher ? teacherTools(tools, current.tools) : tools;
        const taught = teacher
          ? {
              system: systemSplit(readState(), current, destination, constrainedJson, briefShown, mentioned, false),
              note: teacherNote(
                teacher,
                { text: system, stable: stableSystem, tools },
                current,
                TOOL_GROUPS.filter(groupOpen),
                {
                  wordsOpenedGroups: TOOL_GROUPS.filter((g) => groupPossible(g) && wordsOpen(g)),
                  branchGroups: TOOL_GROUPS.filter((g) => groupPossible(g) && branchOpen(g)),
                  viewGroups: TOOL_GROUPS.filter((g) => groupPossible(g) && viewOpen(g)),
                  requestedGroups: TOOL_GROUPS.filter((g) => groupPossible(g) && requested.has(g)),
                  ...(firstMenu ??= describeFirstMenu(current, offeredGroups(tools.find((t) => t.name === 'request_tools'))))
                },
                sentTools
              )
            }
          : null;
        /** The system message the request went out with, which a provider's refusal of it is about, as it is of `sentTools`. */
        const sentSystem = taught?.system.text ?? system;
        // A hosted student's window and reply allowance can exceed the teacher's. Also fit the actual
        // instructions, tool descriptions and provider history the teacher sees. Both use the same items.
        if (teacher && !budget.overflow) {
          const actual = ad.adapter.capabilities();
          const teaching = applyContextBudget(items, {
            system: sentSystem,
            tools: sentTools,
            capabilities: actual,
            isMutation: (n) => MUTATING_TOOLS.has(n as never) && !NOTE_WRITES.has(n),
            argumentsOf: decodedArguments,
            revision: readRevision(),
            evictParts: true
          });
          if (teaching.overflow && actual.contextWindowKnown) {
            if (changedHere()) await stopAtLimit("the teacher's context limit", 'context limit');
            else
              await failForContext(sentSystem, sentTools, 'teacher context limit', {
                windowTokens: actual.contextWindowTokens,
                promptTokens: teaching.estimate
              });
            return;
          }
          budget.maxOutputTokens = Math.min(budget.maxOutputTokens, teaching.maxOutputTokens);
        }
        // With only a guessed window the first request goes out regardless, as does the first with tools the model asked
        // for: only the server knows its exact count.
        if (budget.overflow && (!firstFit || caps.contextWindowKnown)) {
          if (changedHere() || !caps.contextWindowKnown) await stopAtLimit("the model's context limit", 'context limit');
          else await failForContext(system, tools, 'context limit');
          return;
        }
        // The frontier is asked once more as its first request goes out (#3866), whether routing chose it or handed the
        // request to it: one turned off, given another model or left without a key since is never sent the request.
        if (!frontierCleared && ctl.target?.tier === 'frontier') {
          if (!(await this.offeredNow(ctl.target))) {
            // Withdrawn because the computer went offline (#5178): said so, and offered again as it was once back online.
            if (this.deps.offline?.()) await revertAndFinish('failed', `${OFFLINE_RUN} ${UNCHANGED}`, 'offline', 'resend');
            else
              await revertAndFinish(
                'failed',
                `Automatic routing no longer offers ${turnModelText({ provider: ad.provider, label })}, so the request was not sent to it. ${UNCHANGED}`,
                'tier withdrawn'
              );
            return;
          }
          // A Stop pressed while Settings were read is not missed: nothing is sent after it.
          if (signal.aborted) throw new Error('Canceled');
          frontierCleared = true;
        }
        // Stream one model turn with bounded retries for temporary provider errors. The time limit also ends a
        // reply in progress, so a server that keeps streaming cannot outlast it; Stop still means Stop.
        let done: Extract<ModelEvent, { type: 'done' }> | null = null;
        let failed: Extract<ModelEvent, { type: 'error' }> | null = null;
        /** Measured once the turn is prepared, and before a retry, in case a busy loop held the timer back. */
        const remaining = () => limitMs - (activeMs + Date.now() - lastResume);
        if (remaining() <= 0) {
          await stopAtLimit(timeLimit, 'time limit');
          return;
        }
        let expired = false;
        const turn = new AbortController();
        const forwardStop = () => turn.abort();
        signal.addEventListener('abort', forwardStop, { once: true });
        const deadline = setTimeout(() => {
          expired = true;
          turn.abort();
        }, remaining());
        try {
          for (let attempt = 0; ; attempt++) {
            let turnText = '';
            let err: Extract<ModelEvent, { type: 'error' }> | null = null;
            // Reasoning models spend part of the output budget thinking, so the adapter's full budget is used.
            const request: CanonicalModelRequest = {
              model: ad.model,
              system: sentSystem,
              stableSystem: taught?.system.stable ?? stableSystem,
              items,
              tools: sentTools,
              stableTools,
              maxOutputTokens: budget.maxOutputTokens
            };
            // Offline (#5178), a model over the network is never asked, nor asked again: the turn fails as a lost
            // connection does, its work undone as for any failure, for the author to try again once back online.
            if (run.remote && this.deps.offline?.()) {
              failed = { type: 'error', code: 'network', message: OFFLINE_RUN };
              break;
            }
            const learnCall: CallContext = { call: 'turn', provider: ad.provider, requestIndex: ++requests, step: turns, attempt };
            // A teacher's request its target could not take is refused as the target's adapter refuses it.
            const refused = teacher ? teacherRefusal(teacher, request) : null;
            if (!refused) sentOrder = tools.map((t) => t.name);
            const send = (note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent> =>
              refused
                ? (async function* () {
                    yield refused;
                  })()
                : ad.adapter.streamTurn(request, turn.signal, note);
            for await (const ev of run.learn ? recordedStream(run.learn, learnCall, request, send, taught?.note) : send()) {
              // Anything but an error is the model answering, so it has this turn's request.
              if (ev.type !== 'error') {
                run.reached = true;
                heardSteers();
              }
              if (signal.aborted) throw new Error('Canceled');
              if (expired) break;
              if (ev.type === 'text') {
                // Within an attempt, the text before this piece is the one last sent (the same string), so the piece
                // goes as it is; the attempt's first piece is checked against what was sent.
                const follows = turnText !== '' && run.sentText?.id === msg.id && run.sentText.text === msg.text;
                turnText += ev.delta;
                msg.text = finalText + turnText;
                this.emitText(run, msg, follows ? ev.delta : undefined);
              } else if (ev.type === 'done') done = ev;
              else if (ev.type === 'error') err = ev;
            }
            if (signal.aborted) throw new Error('Canceled');
            // A reply that finished in time is used; one cut off by the limit is not.
            if (done) break;
            if (expired) break;
            if (!err || err.code === 'cancelled') throw new Error('Canceled');
            // The free SiteOrigin tier's wait is the service's own (#3865): asking again sooner only meets another refusal,
            // so it is waited out in full when the run has the time, and the run ends when it hasn't.
            const asked = ad.provider === 'siteorigin' ? err.retryAfterMs : undefined;
            const fits = asked === undefined || asked <= RETRY_WAIT_CAP_MS || asked < remaining();
            if (['rate_limit', 'overloaded', 'network'].includes(err.code) && attempt < LIMITS.providerRetries && fits) {
              const wait = asked ?? Math.min(err.retryAfterMs ?? 1000 * 3 ** attempt, RETRY_WAIT_CAP_MS);
              const a = addActivity(
                wait > RETRY_WAIT_CAP_MS ? `${err.message} Retrying in ${Math.ceil(wait / 1000)} seconds…` : `${err.message} Retrying…`,
                'provider'
              );
              await sleep(wait, turn.signal);
              if (signal.aborted) throw new Error('Canceled');
              if (expired || remaining() <= 0) {
                expired = true;
                break;
              }
              a.status = 'done';
              continue;
            }
            failed = err;
            break;
          }
        } finally {
          clearTimeout(deadline);
          signal.removeEventListener('abort', forwardStop);
        }
        if (expired && !done) {
          // Valid work so far is kept, as at any other limit.
          msg.text = finalText;
          await stopAtLimit(timeLimit, 'time limit');
          return;
        }
        if (failed) {
          // The provider's count is the real one: a request it finds too long keeps the valid work so far.
          const tooLong =
            failed.code === 'invalid_request' &&
            (!!failed.context || /context.{0,20}(length|window|limit)|too long|too many tokens|maximum context/i.test(failed.message));
          // A request with a website's picture (#3273) the provider would not take, for whatever reason it gives about
          // the image (its size, its type, its data, a model that takes none): asked again without it, as below.
          const pictureRefused =
            !tooLong &&
            (failed.code === 'invalid_request' || failed.code === 'unknown') &&
            /(?<![a-z])(?:images?|vision)(?![a-z])/i.test(failed.message) &&
            items.some((i) => i.kind === 'tool_result' && !!i.image);
          // The same step is asked again without the brief, before anything else gives way, as when the app's own
          // estimate finds it too long. It does not count against the step limit, and nothing it showed is kept.
          // The groups the router opened before the first request go before anything else (#5501).
          if (tooLong && turns === 1 && dropRouted('context limit')) {
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // The first request goes again without the project's diagnostics, before the brief or any tool.
          if (tooLong && firstFit && diagnosticsRoom > 0 && diagnostics()) {
            diagnosticsRoom = 0;
            requestItem.text = requestMessage();
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          if (tooLong && briefShown && hasPrivateContext(readState())) {
            briefShown = false;
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // Then a website's picture (#3273), whose result keeps the design it measured, and the same step asked again:
          // nothing is lost, whatever the run has changed.
          if ((tooLong || pictureRefused) && dropPictures(items, pictureRefused ? PICTURE_REFUSED : undefined)) {
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // Then the conversations the request names, told in short (#5174), and the same step asked again: only the
          // request's context changes, so nothing is lost, whatever the run has changed.
          if (tooLong && branchDetail === 'full' && requestBranches.length) {
            branchDetail = 'compact';
            requestItem.text = requestMessage();
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          if (tooLong && changedHere()) {
            await stopAtLimit("the model's context limit", 'context limit');
            return;
          }
          // The first request's attached files show less of their text (a quarter, then none), the rest one
          // read_attached_file away, and the same step is asked again (#1925).
          if (tooLong && firstFit && requestFiles.length && fileChars > 0) {
            const quarter = Math.floor(attachedFileChars(capabilities.contextWindowTokens) / 4);
            fileChars = fileChars > quarter ? quarter : 0;
            requestItem.text = requestMessage();
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // Then the earlier conversation, summarised further and the same step asked again, as long as each refusal
          // leaves it smaller. Nothing has changed yet, so a refusal after that still loses no work.
          if (tooLong && foldForRefusal(sentSystem, sentTools, failed.context)) {
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // Then an older part of a post, page or file, one per refusal, which the model can read again (#1925).
          if (tooLong && collapseOldestPart(items, readRevision())) {
            turns--;
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          // The first request of a run, refused by the server's own count: the small tools may still fit. The same
          // turn is asked again, so it does not count against the step limit, and nothing it showed is kept.
          if (tooLong && failed.context && turns === 1 && narrowTools()) {
            // The small tools may hold what the general ones could not: they start from the earlier conversation as
            // it was before the refusals, summarised again only as far as they need.
            if (beforeRefusals) restoreHistory(beforeRefusals);
            turns--;
            current = runTools();
            // The refused request's order holds nothing a server kept: the small tools start their own.
            sentOrder = [];
            requestItem.text = requestMessage();
            msg.text = finalText;
            this.emitText(run, msg);
            continue outer;
          }
          if (tooLong && failed.context) {
            await failForContext(sentSystem, sentTools, failed.message, failed.context);
            return;
          }
          // A rejected key, or a server or model that is not usable as set up, is fixed in AI settings; an account with
          // no credit, on the provider's billing page.
          // The free SiteOrigin tier has no key: a refused session is tested in Settings, and a used-up allowance waits
          // for its reset or another provider, neither on a billing page (#3865).
          const free = ad.provider === 'siteorigin';
          // A request the provider could not take (offline, overloaded, rate limiting) was fine: it is offered again as it
          // was once the provider is back (#3974).
          const repair =
            failed.billing && !free
              ? 'billing'
              : failed.code === 'auth'
                ? free
                  ? 'settings'
                  : 'key'
                : failed.setup || failed.code === 'quota_exhausted'
                  ? 'settings'
                  : RESEND.has(failed.code)
                    ? 'resend'
                    : undefined;
          const said =
            failed.code === 'auth' && !free
              ? 'The AI provider rejected the API key. Update it in Settings.'
              : `The AI request failed: ${failed.message}`;
          // A lower tier that stopped answering, answered with nothing usable, could not fit the request, or whose service
          // could not take it, hands it on (#3866).
          const escalate: EscalationReason | undefined = failed.stalled
            ? 'stalled'
            : failed.malformed
              ? 'malformed'
              : tooLong
                ? 'context'
                : UNAVAILABLE.has(failed.code)
                  ? 'unavailable'
                  : undefined;
          await revertAndFinish('failed', said, failed.message, repair, [], escalate);
          return;
        }
        if (!done) throw new Error('Canceled');
        usage = addUsage(usage, done.usage);
        if (done.stopReason === 'max_tokens' && !done.toolCalls.length) {
          // A cut-off turn is dropped from the history (an empty assistant message is invalid for some
          // providers) and the model is asked to redo it in smaller steps.
          if (++truncations > LIMITS.truncationRetries) {
            await revertAndFinish(
              'failed',
              'The model response was cut off before it finished, even in smaller steps.',
              'truncated',
              undefined,
              [],
              'stalled'
            );
            return;
          }
          msg.text = finalText;
          items.push({
            kind: 'user',
            text: ask
              ? 'Your last response reached the output limit before it finished. Answer again, more briefly.'
              : 'Your last response reached the output limit before it finished, so nothing in it was applied. Redo it in smaller steps: at most about 10 operations per apply_operations call (for example one page or one section at a time).'
          });
          continue;
        }
        truncations = 0;
        // Once the model has answered what the author added, an answer kept from before it no longer fits what they
        // asked for, as after an answered question.
        if (steeredSince) {
          steeredSince = false;
          unlinked = '';
        }
        items.push({ kind: 'assistant', text: done.text, toolCalls: done.toolCalls, providerData: done.providerData });
        if (done.stopReason === 'refusal') {
          await revertAndFinish('failed', 'The model declined this request.', 'refusal');
          return;
        }

        if (!done.toolCalls.length) {
          // What the author sent while this reply was written is heard before the run may end (#4540); with nothing
          // sent, the run takes no more from this tick on, so nothing is taken that no step would hear.
          await readSteerBranches();
          if (signal.aborted) throw new Error('Canceled');
          if (hearSteers()) continue outer;
          run.steerable = false;
          finalText = done.text.trim();
          // A question is answered once the model says so: there is nothing to check, keep or undo.
          if (ask) {
            // An answer that points through the Inspector ("A → B → C") without having located anything made the
            // labels up. It is sent back once to find them; the Inspector's own path is what the author follows.
            if (!lookedUp && !nudged && pointsThroughEditor(finalText)) {
              nudged = true;
              unlinked = finalText;
              finalText = '';
              msg.text = '';
              addActivity('Checking the editor labels', 'completeness').status = 'done';
              items.push({ kind: 'user', text: ASK_LOCATE_NUDGE });
              continue outer;
            }
            // Asked to link its directions, an answer that found nothing gives way to the one it was asked about: the
            // check only offered links, and never takes the guidance back.
            if (unlinked && (!locations.size || !finalText)) finalText = unlinked;
            // Cards that came with no words of their own (#5179) are introduced, so the reply is never empty.
            if (!finalText && directions?.length) finalText = directionsIntro(directions.length);
            msg.text = finalText;
            if (!finalText)
              await finish('failed', 'The AI finished without an answer. Try asking again.', { usage, error: 'empty answer' });
            else {
              // The layout checks it ran are on its card, as an edit's are; once the author has changed the site since,
              // each says it was of the site before those changes.
              if (session.revision !== startRevision) inspections.invalidate('all');
              await finish('no-changes', finalText, {
                usage,
                locations: [...locations.values()],
                checks: inspections.checks(readState()),
                ...needs(finalText, true)
              });
            }
            return;
          }
          const resumeForNudge = (text: string) => {
            nudged = true;
            finalText = '';
            msg.text = '';
            this.setStatus(run, 'running');
            addActivity('Checking every requested page is finished', 'completeness').status = 'done';
            // The author may have dropped part of the request while it ran (#4540): that part is never brought back.
            items.push({ kind: 'user', text: turnSteers(msg).some((s) => s.heard) ? text + STEERED_NUDGE : text });
          };
          // Links a "continue" brought back connect as soon as their page exists, even when nothing else changed.
          const carried = !changedHere() && macros.pendingLinks.length ? await connectLinks() : null;
          const waiting = carried?.missing ?? [];
          if (signal.aborted) throw new Error('Canceled');
          // A page that was rejected or skipped and never retried counts even if nothing else changed.
          if (!restored && !changedHere() && (macros.drafts.size || missing().length || waiting.length) && !nudged) {
            resumeForNudge(
              completenessNudge(
                [],
                waiting,
                current.tools.some((t) => t.name === 'upsert_page_with_sections'),
                [...macros.drafts.keys()],
                missing(),
                authority.kind === 'page' ? authority.label : undefined
              )
            );
            continue outer;
          }
          // The model says it is finished: the application decides whether it really is.
          if (changedHere()) {
            this.setStatus(run, 'validating');
            const v = addActivity('Checking the result', 'validate');
            // Before validating, so a link write is checked with everything else.
            const links = await connectLinks();
            if (signal.aborted) throw new Error('Canceled');
            const diags = [...projectDiagnostics(), ...(await untilStopped(runHost.compileAll(), signal))];
            if (signal.aborted) throw new Error('Canceled');
            const { fresh } = sortErrors(diags);
            if (fresh.length) {
              v.status = 'error';
              v.detail = fresh.map((d) => d.message).join(' ');
              if (repairs >= LIMITS.repairPasses) {
                await revertAndFinish(
                  'failed',
                  'The changes introduced errors that could not be repaired.',
                  v.detail,
                  undefined,
                  [],
                  'validation'
                );
                return;
              }
              repairs++;
              this.setStatus(run, 'repairing');
              addActivity('Fixing a problem', 'repair');
              // Each is named with where it is, since an error the project already had may say the same thing.
              const where = (d: Diagnostic) =>
                d.owner ? ` (${d.owner.kind} ${d.owner.id}${d.nodeId ? `, node ${d.nodeId}` : ''})` : d.site ? ` (at ${d.site})` : '';
              items.push({
                kind: 'user',
                text: `Validation found new errors. Fix them, then finish:\n${fresh.map((d) => `- ${d.message}${where(d)}`).join('\n')}`
              });
              msg.text = '';
              continue outer;
            }
            v.status = 'done';
            // A run may not call itself finished with requested pages left as stubs. It is told once.
            // A run limited to one page is held to that page.
            const limitedTo = authority.kind === 'page' ? authority.pageId : null;
            // What the request asks of the brief or the to-do list is no page work: a note or a task about pages to build
            // later never asks for them now.
            const pageRequest = taskAllowance
              ? withoutTaskAsks(briefAllowance ? withoutBriefAsks(requestText) : requestText)
              : briefAllowance
                ? withoutBriefAsks(requestText)
                : requestText;
            // Make it my own (#3478) builds no page, whatever pages its words name: none is left unfinished by it.
            const stubs =
              !rebuild && (authority.kind === 'site' || limitedTo)
                ? findStubPages(startState, session.state, pageRequest).filter((p) => !limitedTo || p.pageId === limitedTo)
                : [];
            const rejected = [...macros.drafts.keys()];
            const absent = missing();
            if ((stubs.length || links.missing.length || rejected.length || absent.length) && !nudged) {
              for (const s of stubs) stubsNamed.add(s.pageId);
              resumeForNudge(
                completenessNudge(
                  stubs,
                  links.missing,
                  current.tools.some((t) => t.name === 'upsert_page_with_sections'),
                  rejected,
                  absent,
                  authority.kind === 'page' ? authority.label : undefined
                )
              );
              continue outer;
            }
            // The nudge lets the model leave a page that is already what was asked for, so a new page it named that holds an
            // opening section with something in it, for a request that built nothing out, stands as the model left it (#2822).
            const unfinished = [
              ...stubs
                .filter((s) => !(s.mayStand && stubsNamed.has(s.pageId)))
                .map((s) => `${s.title} still has ${s.sections ? 'only an opening section' : 'no sections'}.`),
              ...links.missing.map((r) => `Links to ${r} do not go anywhere yet.`),
              ...links.deferred.map(leftWaiting),
              ...rejected.map((r) => `The page ${r} was not built.`),
              ...absent.map(notCreated)
            ];
            // A shop section the run placed or emptied that shows visitors nothing for want of a product or collection
            // (#3604) is sent back once, while the run can read the store and choose one. One it still leaves, though it
            // could choose (sent back or out of room to be), leaves the request unfinished (its work kept, Continue
            // offered); one it had no way to choose (no store connected, no bind tool) is listed on the result.
            const unchosen = emptyShopifyChoices(session.runStartState?.() ?? startState, session.state);
            const bindable = current.tools.some((t) => t.name === 'bind_shopify_product' || t.name === 'bind_shopify_collection');
            // A small model gets the bind tools by asking for the shop (#3863): it can choose all the same.
            const shopAskable = !bindable && offeredGroups(current.tools.find((t) => t.name === 'request_tools')).includes('shop');
            const canChoose = !!session.state.site.shopify && (bindable || shopAskable);
            if (unchosen.length && !shopNudged && canChoose && roomToFix()) {
              shopNudged = true;
              finalText = '';
              msg.text = '';
              this.setStatus(run, 'running');
              addActivity('Checking the shop sections show something', 'completeness').status = 'done';
              items.push({
                kind: 'user',
                text: `${shopAskable ? 'Call request_tools with groups ["shop"] first, for the tools named below. ' : ''}${emptyShopifyNudge(unchosen)}`
              });
              continue outer;
            }
            // A finished request whose new or changed components would show the same sample in every placement is sent
            // back once to bind their content, link site styles and expose their parts. What it leaves is listed on the
            // result, never refused.
            const fixable = !unfinished.length && !reuseNudged && roomToFix() ? freshReusability(diags).filter(canFix) : [];
            if (fixable.length) {
              reuseNudged = true;
              finalText = '';
              msg.text = '';
              this.setStatus(run, 'running');
              addActivity('Checking the components can be reused', 'reusability').status = 'done';
              items.push({ kind: 'user', text: reusabilityNudge(fixable, current.mode === 'definition') });
              continue outer;
            }
            // Pictures the run placed without alt text (#3967) are sent back once, while the model can ask the author what
            // they show: it cannot see them. What it still leaves blank is listed on the result, never refused.
            const describes = current.tools.some((t) => t.name === 'describe_image');
            const blankAlt =
              !unfinished.length &&
              !altNudged &&
              roomToFix() &&
              (describes || current.tools.some((t) => t.name === 'request_clarification'))
                ? introducedMissingAlt(startDiagnostics, diags, startState, session.state)
                : [];
            if (blankAlt.length) {
              altNudged = true;
              finalText = '';
              msg.text = '';
              this.setStatus(run, 'running');
              addActivity('Checking the pictures have alt text', 'completeness').status = 'done';
              items.push({ kind: 'user', text: missingAltNudge(blankAlt, describes ? { state: session.state } : undefined) });
              continue outer;
            }
            // After the reusability repair is decided, which the shop sections never hold up.
            if (canChoose) unfinished.push(...unchosen.map((e) => emptyShopifyIssue(e)));
            // The application checks the pages the run changed in the preview itself (#742). What the run broke goes back
            // to the model on the validation errors' repair budget.
            const { broke, unresolved } = await previewCheck();
            if (broke.length) {
              if (repairs >= LIMITS.repairPasses) {
                // What the run brought in is shown with the rollback: the changes it describes are gone.
                const evidence = broke.map((b): ChatCheck => ({ status: 'issue', text: b.card }));
                await revertAndFinish(
                  'failed',
                  'The changes caused problems in the preview that could not be repaired.',
                  broke.map((b) => b.problems).join(' '),
                  undefined,
                  evidence,
                  'validation'
                );
                return;
              }
              repairs++;
              this.setStatus(run, 'repairing');
              addActivity('Fixing a problem', 'repair');
              items.push({
                kind: 'user',
                text: `The app checked the changed pages in the preview and found problems this request brought in. Fix them, then finish:\n${broke.map((b) => `- ${b.problems}`).join('\n')}`
              });
              msg.text = '';
              continue outer;
            }
            // A design made one's own (#3478) is kept only once both widths show it. What they find goes back to the model
            // on the repair budget; a check that cannot run, or problems left once it is spent, keep nothing.
            const rebuilt = await rebuildCheck();
            if (rebuilt?.unchecked) {
              await revertAndFinish(
                'failed',
                `The new design could not be checked at phone and desktop widths, so nothing was kept. ${rebuilt.unchecked}`,
                rebuilt.unchecked,
                undefined,
                [rebuilt.row],
                'validation'
              );
              return;
            }
            if (rebuilt?.problems.length) {
              if (repairs >= LIMITS.repairPasses) {
                await revertAndFinish(
                  'failed',
                  'The new design did not show properly on its own at phone and desktop widths, so nothing was kept.',
                  rebuilt.problems.join(' '),
                  undefined,
                  [rebuilt.row],
                  'validation'
                );
                return;
              }
              repairs++;
              this.setStatus(run, 'repairing');
              addActivity('Fixing a problem', 'repair');
              items.push({
                kind: 'user',
                text: `The app showed the new component on its own at phone and desktop widths and found problems. Fix them with upsert_managed_component and definitionId "${rebuildPin!.made}", then finish:\n${rebuilt.problems.map((m) => `- ${m}`).join('\n')}`
              });
              msg.text = '';
              continue outer;
            }
            // So is the motion of the code it wrote (#3512). Content it leaves hidden goes back to the model once, on a
            // budget of its own (never the repairs a broken page needs); what is left after that is listed, never rolled
            // back: the check may misread a page, and nothing measured it before the run.
            const motion = await motionCheck();
            if (motion.problems.length && !motionNudged && roomToFix()) {
              motionNudged = true;
              this.setStatus(run, 'repairing');
              addActivity('Fixing a problem', 'repair');
              items.push({
                kind: 'user',
                text: `The app loaded the changed code in the preview with motion allowed and with reduced motion, and found content it keeps hidden. Keep the content visible as written (use the motion helpers), then finish:\n${motion.problems.map((m) => `- ${m}`).join('\n')}`
              });
              msg.text = '';
              continue outer;
            }
            const checks: ChatCheck[] = [
              ...buildChecks(diags, unresolved),
              ...(canChoose
                ? []
                : unchosen.map((e): ChatCheck => ({ status: 'issue', text: emptyShopifyIssue(e, !!session.state.site.shopify) }))),
              ...(rebuilt ? [rebuilt.row] : []),
              ...motion.rows,
              ...unfinished.map((text): ChatCheck => ({ status: 'issue', text }))
            ];
            // What it did to the site's endpoints and variables (#1974) is listed with its document changes.
            const changes = [
              ...describeOps(executedOps, startState, session.state, opResults),
              ...(endpointHost?.changes() ?? []).map((label) => ({ label })),
              ...(shopifyHost?.changes() ?? []).map((label) => ({ label })),
              ...noteChangeLabels(noteStage.changes()).map((label) => ({ label }))
            ];
            const label = turnName(finalText, withoutCode(userMsg.text));
            // The versions asked for as the changes leave the site (#1947) are saved only from a finished request whose last
            // change was made: never one that left pages unbuilt or a change refused.
            // Nor one whose reply says part of it needs Developer mode: that part was never made.
            const partly = !!needs(finalText).needs;
            const versions = !unfinished.length && !editRefused && !partly ? [...versionsQueued.values()] : [];
            // An unfinished request is never labelled with the model's claim that it is done. Those it does not save are
            // said once it is decided: until then, a Stop still undoes it, as for any request with versions queued.
            const committed = await completeRun(
              unfinished.length ? `AI (partial): ${cutAtWord(plainText(withoutCode(requestRaw)), 60)}` : `AI: ${label}`,
              versions
            );
            if (versionsQueued.size)
              versionsNotSaved(
                unfinished.length
                  ? 'this request is not finished. Ask for it again once the changes are made.'
                  : partly
                    ? 'part of this request needs Developer mode. Ask for it again once the changes are made.'
                    : 'a change this request tried was not made. Ask for it again once the changes are made.'
              );
            msg.text = finalText;
            // The model's own summary may call the request done; what is missing is the project's to say.
            // Links left on other pages say how to connect them: Continue would send the same limited request again.
            const again = links.deferred.length ? '' : ' Press Continue, or reply "continue", to finish it.';
            // An unfinished request is never reported as a success: it is partial, its valid work kept as one step. One whose
            // changes came to nothing (a link put back as it was) kept nothing, so it is unfinished with no changes.
            const kept = unfinished.length
              ? committed
                ? `The changes made so far are checked and kept.${again}`
                : `Nothing was changed.${again ? ' Press Continue, or reply "continue", to try again.' : ''}`
              : '';
            const summary = unfinished.length ? `This request is not finished yet. ${unfinished.join(' ')} ${kept}` : finalText || 'Done.';
            const left = needs(finalText, !committed);
            // After a History step, a change the run tried and never made leaves the request partly done (#2012).
            const refusedAfterStep = !unfinished.length && followUpRefused;
            // Changes kept beside what the answer says still needs Developer mode are part of the request, not all of it
            // (#2049). It is not left unfinished for Continue: what is left waits on the setting, not on another pass.
            const status = unfinished.length
              ? committed
                ? 'partial'
                : 'no-changes'
              : (committed && left.needs) || refusedAfterStep
                ? 'partial'
                : 'completed';
            // A request left partly for Developer mode is not finished either: no client review edition of it.
            const review = await captureReview(unfinished.length > 0 || !!left.needs || refusedAfterStep);
            const notDone: ChatCheck[] = refusedAfterStep ? [{ status: 'issue', text: FOLLOW_UP_REFUSED }] : [];
            // An unfinished request already says so; its check says why no edition was captured.
            await finish(status, `${summary}${unfinished.length ? '' : reviewSaid(review)}`, {
              changes: [...stepChanges(), ...(unfinished.length && !committed ? [] : changes)],
              ...reviewFields(review, [...checks, ...notDone]),
              canUndo: committed,
              usage,
              ...(unfinished.length ? { incomplete: true, unfinished: unfinishedPages(), pendingLinks: macros.pendingLinks } : {}),
              ...left
            });
          } else if (stepped) {
            // The request's change was the History step it took (#1405): the author's own step, which Undo and Redo
            // in the toolbar take back, never this turn's. The run lets go of the project, having changed nothing after it.
            await completeRun('AI (no changes)');
            msg.text = finalText;
            const said = steppedText(stepped);
            // A version queued for after the changes is not saved after a step that was all the request changed (#1947).
            if (versionsQueued.size)
              versionsNotSaved(
                `this request ${steppedText(stepped).replace(/^./, (c) => c.toLowerCase())} and changed nothing after it, so no version is saved after that. The author can save one from History, Versions.`
              );
            // A change it tried after the step and never made, a page it did not build, or what it says waits on Developer
            // mode (#2049), leaves it partly done (#2012).
            const left = [...notMade(), ...(followUpRefused ? [{ status: 'issue', text: FOLLOW_UP_REFUSED } satisfies ChatCheck] : [])];
            const dev = needs(finalText, true);
            const review = await captureReview(left.length > 0 || !!dev.needs);
            await finish(left.length || dev.needs ? 'partial' : 'completed', `${finalText || `${said}.`}${reviewSaid(review)}`, {
              usage,
              changes: stepChanges(),
              ...reviewFields(review, left),
              ...dev
            });
          } else if (restored) {
            // The request's change was the saved version it restored (#1947): the author's own step, which Undo in the
            // toolbar takes back, never this turn's. The run already let go of the project for it.
            msg.text = finalText;
            const said = `Restored the version "${restored.name}"`;
            if (versionsQueued.size)
              versionsNotSaved(
                `this request restored the version "${restored.name}" instead, and no version is saved after that. The author can save one from History, Versions.`
              );
            const left = notMade();
            const review = await captureReview(left.length > 0);
            await finish('completed', `${finalText || `${said}.`}${reviewSaid(review)}`, {
              usage,
              changes: [{ label: said }],
              ...reviewFields(review, left)
            });
          } else {
            // A run that changed only pinned notes (#2000) keeps them as its step, which its turn's Undo takes back.
            const noted = noteStage.changes().length > 0;
            // Nothing landed, but the request asked for pages that a rejected or skipped change never made.
            const unfinished = [
              ...[...macros.drafts.keys()].map((r) => `The page ${r} was not built.`),
              ...waiting.map((r) => `Links to ${r} do not go anywhere yet.`),
              ...(carried?.deferred ?? []).map(leftWaiting),
              ...missing().map(notCreated)
            ];
            // A reply that says it changed the site when nothing changed (#2762) is sent back once to make the change, or
            // to say why none was made. Said again, it is never shown above "No changes made": the card says the edit was not made.
            // Sent back, a reply that says nothing more ("Done.") leaves the change it described unmade.
            const unapplied = !noted && !unfinished.length && (claimsEdit(finalText) || (claimNudged && /^(?:done\.?)?$/i.test(finalText)));
            // Make it my own (#3478) that built nothing is sent back once to build it, or to ask what the author meant.
            if (rebuild && !rebuildPin?.made && !rebuildNudged && roomToFix()) {
              rebuildNudged = true;
              finalText = '';
              msg.text = '';
              this.emitText(run, msg);
              this.setStatus(run, 'running');
              addActivity('Checking the design was built', 'completeness').status = 'done';
              items.push({ kind: 'user', text: REBUILD_NUDGE });
              continue outer;
            }
            // A request whose change was refused has been told why already: it is not sent back. A read or a change that
            // found nothing to change leaves the model free to make it.
            if (unapplied && !claimNudged && !writeRefused && roomToFix()) {
              claimNudged = true;
              finalText = '';
              msg.text = '';
              this.emitText(run, msg);
              this.setStatus(run, 'running');
              addActivity('Checking the change was made', 'completeness').status = 'done';
              items.push({ kind: 'user', text: UNAPPLIED_EDIT_NUDGE });
              continue outer;
            }
            const committed = await completeRun(noted ? `AI: ${turnName(finalText, withoutCode(userMsg.text))}` : 'AI (no changes)');
            const kept: { changes?: Array<{ label: string }>; canUndo?: boolean } =
              committed && noted ? { changes: noteChangeLabels(noteStage.changes()).map((label) => ({ label })), canUndo: true } : {};
            msg.text = finalText;
            if (versionsQueued.size) versionsNotSaved('this request made no changes. Ask for it again to save the site as it is.');
            // An edition of the site as it is would not show the change the reply describes.
            const review = await captureReview(unfinished.length > 0 || unapplied);
            if (unfinished.length)
              await finish(
                kept.canUndo ? 'partial' : 'no-changes',
                `This request is not finished: ${kept.canUndo ? 'only its note changes were kept' : 'nothing was changed'}. ${unfinished.join(' ')}${carried?.deferred.length ? '' : ' Press Continue, or reply "continue", to try again.'}`,
                {
                  usage,
                  ...kept,
                  checks: [
                    ...inspections.checks(session.state),
                    ...unfinished.map((text): ChatCheck => ({ status: 'issue', text })),
                    ...review.checks
                  ],
                  incomplete: true,
                  unfinished: unfinishedPages(),
                  pendingLinks: macros.pendingLinks,
                  ...needs(finalText, true)
                }
              );
            else if (unapplied) {
              msg.text = UNAPPLIED_EDIT;
              await finish('no-changes', UNAPPLIED_EDIT, {
                usage,
                checks: [...inspections.checks(session.state), { status: 'issue', text: UNAPPLIED_EDIT_CHECK }, ...review.checks],
                ...needs(finalText, true)
              });
            }
            // A request that only captured an edition changed nothing: stopped, it was stopped; not captured, it failed.
            else if (review.outcome === 'stopped' || review.outcome === 'failed')
              await finish(
                review.outcome === 'stopped' ? 'cancelled' : kept.canUndo ? 'partial' : 'failed',
                review.checks[0]?.text ?? 'The client review edition was not captured.',
                { usage, ...kept, checks: inspections.checks(session.state) }
              );
            else
              await finish(
                kept.canUndo ? (editRefused ? 'partial' : 'completed') : 'no-changes',
                finalText || (kept.canUndo ? 'Done.' : 'No changes were needed.'),
                { usage, ...kept, ...reviewFields(review, inspections.checks(session.state)), ...needs(finalText, !kept.canUndo) }
              );
          }
          return;
        }

        // Calls are reported in order, and reads that come one after another run together. Only the first change of
        // a turn is applied: each change moves the revision, so later ones in the same turn were planned against stale state.
        let mutationTried = false;
        /** The History step landed in this response: every change after it here was planned before it (#2012). */
        let steppedNow = false;
        // A change in this response that was refused: a task ticked off after it in the same response was planned as if
        // its work had landed (#1928).
        let changeRefused = false;
        // An answer that says the author saved edits of their own while it waited (#1281): every change after it in this
        // response was planned before the model knew of them.
        let authorEdited = false;
        declinedWrite = false;
        const endTurn = perf
          ? perf.span('ai.turnTools', {
              turn: turns,
              calls: done.toolCalls.length,
              reads: done.toolCalls.filter((c) => !MUTATING_TOOLS.has(c.name as never)).length
            })
          : NO_SPAN;
        const runCall = async (call: ToolCall) => {
          const endTool = perf ? perf.span('ai.tool', { tool: call.name, turn: turns }) : NO_SPAN;
          try {
            const outcome = await executeTool(call.name, call.arguments, host, call.id);
            return ask ? askedAbout(call.name, outcome) : outcome;
          } finally {
            endTool();
          }
        };
        /** Reads started with the first of them, before their turn comes; page checks among them a few at a time. */
        const started = new Map<ToolCall, Promise<ResultOutcome>>();
        const measuring = slots(MEASURE_AT_ONCE);
        /**
         * The reads offered from `index` on, up to the response's next other call, started together: every call before
         * them has finished, and none of them changes what the others read. Only as many as the tool limit has room for,
         * each still checked against the limits when its turn comes.
         */
        const startReads = (index: number) => {
          for (let i = index, n = toolCalls - 1; i < done.toolCalls.length; i++) {
            const c = done.toolCalls[i];
            if (!OVERLAPPING_TOOLS.has(c.name) || !tools.some((t) => t.name === c.name) || ++n > LIMITS.toolCalls) break;
            if (started.has(c)) continue;
            // The same read asked for again, here or earlier, is answered from the first when its turn comes (#2858).
            const key = readKey(c);
            const seen = alreadyRead(key);
            // Nothing after a read that will end the question is started: it would never be reported.
            if (seen && repeatNudged && seen.turn < turns) break;
            if (key && (seen || done.toolCalls.slice(0, i).some((e) => readKey(e) === key))) continue;
            // Nothing is started once the run is stopped or out of time: those calls are never reported. A page check
            // waiting for its slot looks again when it gets one.
            if (signal.aborted || activeMs + Date.now() - lastResume > limitMs) break;
            const stillOn = () => !signal.aborted && activeMs + Date.now() - lastResume <= limitMs;
            const p =
              c.name === 'inspect_layout'
                ? measuring(() =>
                    stillOn()
                      ? runCall(c)
                      : Promise.resolve(
                          stamp(toolError('CANCELLED', 'Not run: the request was stopped or reached its time limit.'), readRevision())
                        )
                  )
                : runCall(c);
            // A read whose turn never comes (the run stopped at a limit first) is let go.
            p.catch(() => undefined);
            started.set(c, p);
          }
        };
        // The project as the model planned this response's calls against: as the run left it, before the author saved
        // anything while it waited for an answer (taken again as each question is asked).
        let planned = readState();
        /** How many reads this response asked for again whose results the question already had (#2858). */
        let repeatedNow = 0;
        for (const [index, call] of done.toolCalls.entries()) {
          if (signal.aborted) throw new Error('Canceled');
          if (QUESTION_TOOLS.has(call.name)) planned = readState();
          const mutating = mutatingCall(call);
          // Page and selection tools work from the current project, so several can safely run in one turn.
          const revisionBound = REVISION_BOUND_TOOLS.has(call.name as never);
          // What the call asks for, however it was encoded; the history keeps the text the model sent.
          const args = decodedArguments(call);
          if (mutating && authorEdited && tools.some((t) => t.name === call.name)) {
            const skipped = stamp(
              toolError(
                'STALE_REVISION',
                `Skipped, not applied: the author saved edits of their own while you waited for the answer before this, and this change was planned before you knew of them. Read what they changed (the answer's authorEdits), then send it again in your next step, against the current revision (${readRevision()}).`
              ),
              readRevision()
            );
            learnResult(call, skipped);
            items.push(resultItem(call, skipped));
            if (!NOTE_WRITES.has(call.name)) changeRefused = true;
            // A page it would have made is still owed, whichever tool was to make it.
            for (const p of call.name === 'apply_operations'
              ? pageCreatesIn(args)
              : call.name === 'upsert_page_with_sections'
                ? upsertCreatesIn(args, planned)
                : [])
              owe({ ...p, reason: 'skipped' });
            continue;
          }
          // The author declined a write earlier in this response that the model opened itself (#2342): what comes after it
          // here was planned as if it had been kept ("save a version first, then …"), so it waits for the model to hear it.
          if (declinedWrite && (mutating || HELD_AFTER_DECLINE.has(call.name)) && tools.some((t) => t.name === call.name)) {
            const skipped = stamp(
              toolError(
                'CONFLICT',
                'Skipped, not applied: the author did not confirm an earlier step in this response, and this was planned as if they had. Act on their answer first; send it again in your next step only if it still fits what they want.'
              ),
              readRevision()
            );
            learnResult(call, skipped);
            items.push(resultItem(call, skipped));
            if (!NOTE_WRITES.has(call.name)) changeRefused = true;
            for (const p of call.name === 'apply_operations'
              ? pageCreatesIn(args)
              : call.name === 'upsert_page_with_sections'
                ? upsertCreatesIn(args, planned)
                : [])
              owe({ ...p, reason: 'skipped' });
            continue;
          }
          // After a restore, a change is refused for good, never sent again (see host.apply).
          if (revisionBound && restored && tools.some((t) => t.name === call.name)) {
            // A page it would have made is still owed: the card names it.
            if (call.name === 'apply_operations') for (const p of pageCreatesIn(args)) owe({ ...p, reason: 'rejected' });
            items.push(
              resultItem(
                call,
                stamp(toolError('CONFLICT', `Not applied: ${restoredNothingMore(restored)}`, { recoverable: false }), readRevision())
              )
            );
            continue;
          }
          // A change sent beside the History step in the same response was planned against the project before it (#2012):
          // it is sent back, to be made in the next step against what the step left. A note change never could be: the
          // note host refuses it for the rest of the run, and says why.
          if (
            mutating &&
            stepped &&
            steppedNow &&
            call.name !== 'step_history' &&
            !NOTE_WRITES.has(call.name) &&
            tools.some((t) => t.name === call.name)
          ) {
            const skipped = stamp(
              toolError(
                'STALE_REVISION',
                `Skipped, not applied: step_history ${stepped.direction === 'undo' ? 'undid' : 'redid'} ${steppedName(stepped)} earlier in this response, so this change was planned against the project before that. Read again whatever it changes, then send it in your next step, against the current revision (${readRevision()}).`
              ),
              readRevision()
            );
            learnResult(call, skipped);
            items.push(resultItem(call, skipped));
            if (!NOTE_WRITES.has(call.name)) changeRefused = true;
            // Which pages it would create is read from the project the step left, as its retry will be.
            for (const p of call.name === 'apply_operations'
              ? pageCreatesIn(args)
              : call.name === 'upsert_page_with_sections'
                ? upsertCreatesIn(args, readState())
                : [])
              owe({ ...p, reason: 'skipped' });
            continue;
          }
          if (revisionBound && mutationTried) {
            const skipped = stamp(
              toolError(
                'ONE_CHANGE_PER_TURN',
                `Skipped, not applied: one response can make only one apply_operations or apply_source_patch call, and an earlier change in this response already did. This does not end the request and needs no reply from the user: send this change again in your next step, against the current revision (${readRevision()}) and any page or node IDs the earlier change returned.`
              ),
              readRevision()
            );
            learnResult(call, skipped);
            items.push(resultItem(call, skipped));
            changeRefused = true;
            if (call.name === 'apply_operations' && tools.some((t) => t.name === call.name))
              for (const p of pageCreatesIn(args)) owe({ ...p, reason: 'skipped' });
            continue;
          }
          if (call.name === 'update_project_tasks' && changeRefused && ticksOff(args)) {
            const skipped = stamp(
              toolError(
                'CONFLICT',
                'Skipped, not applied: an earlier change in this response was refused, so the work this ticks off may not be done. Fix it first, then tick the task off in a later step.'
              ),
              readRevision()
            );
            learnResult(call, skipped);
            items.push(resultItem(call, skipped));
            continue;
          }
          // Only a change the step offered counts: one refused unoffered (a write in a question) leaves the next to its own refusal.
          if (revisionBound && tools.some((t) => t.name === call.name)) mutationTried = true;
          // A tool started now would run past the time limit; the work so far is kept instead.
          if (activeMs + Date.now() - lastResume > limitMs) {
            await stopAtLimit(timeLimit, 'time limit');
            return;
          }
          if (++toolCalls > LIMITS.toolCalls) {
            // Every call of the turn still needs a result before the next request; none is sent.
            await stopAtLimit(`the limit of ${LIMITS.toolCalls} tool calls`, 'tool limit');
            return;
          }
          const assignmentKey = assignmentKeyFor(call.name, args);
          if (
            assignmentKey &&
            assignment?.key === assignmentKey &&
            assignment.revision === readRevision() &&
            tools.some((t) => t.name === call.name)
          ) {
            const same = stamp(
              {
                ok: true,
                content: {
                  alreadyApplied: true,
                  note: 'This edit already succeeded. Do only the remaining work or finish now.'
                }
              },
              readRevision()
            );
            learnResult(call, same);
            items.push(resultItem(call, same));
            if (assignment.reminded !== undefined && assignment.reminded < turns) {
              await stopAtLimit('the limit for repeated edits', 'repeated edit');
              return;
            }
            assignment.reminded = turns;
            continue;
          }
          const activity = addActivity(
            activityLabel(
              { name: call.name, arguments: args },
              {
                state: readState(),
                definitionId: startDefinition?.definitionId,
                shownPageId: host.shownPageId?.(),
                onlyShownPage: host.onlyShownPage?.()
              }
            ),
            call.name
          );
          // Only tools offered for this run can be called.
          const offered = tools.some((t) => t.name === call.name);
          // A component the update tool does not offer this run is refused, even from a model that ignored its choices.
          const outside =
            offered && call.name === 'upsert_page_with_sections'
              ? pageOutside(tools, args)
              : offered && call.name === 'update_theme_component'
                ? outsideOffer(
                    tools.find((t) => t.name === call.name),
                    args
                  )
                : offered && call.name === 'read_project'
                  ? tasksReadOutside(
                      tools.find((t) => t.name === call.name),
                      args
                    )
                  : offered && call.name === 'open_in_editor'
                    ? viewOutside(
                        tools.find((t) => t.name === call.name),
                        args
                      )
                    : // A small site run's apply_operations writes code components alone (#4920): its other changes go
                      // through the tools that check them.
                      offered && call.name === 'apply_operations' && ((current.focused && current.mode === 'site') || current.progressive)
                      ? operationsOutside(
                          tools.find((t) => t.name === call.name),
                          args,
                          current.progressive && !contentModeOn(session.state)
                            ? offeredGroups(tools.find((t) => t.name === 'request_tools'))
                            : undefined,
                          current.operationGroups
                        )
                      : // The frontier model writes only what the run's offer names (#4923): nothing is sent for anything else.
                        offered && call.name === 'write_component_code'
                        ? codeWriterOutside(
                            tools.find((t) => t.name === call.name),
                            args
                          )
                        : null;
          // Content mode (#2407) refuses a design tool by name, offered earlier or not, so the model can tell the user why.
          const protectedDesign = contentModeToolRefusal(session.state, call.name);
          // A question asking again for a read it already has is answered from it (#2858), and ends once it has been
          // told to answer and asks again.
          const snapshot = offered && !protectedDesign ? readKey(call) : null;
          const seen = alreadyRead(snapshot);
          // One that also reads beside the site runs again, and is a repeat only when it says the same.
          const rerun = seen && RERUN_READS.has(call.name) ? await (startReads(index), started.get(call) ?? runCall(call)) : null;
          const repeat = seen && (!rerun || serializeResult(rerun.content, call.name, false) === seen.content) ? seen : null;
          // Only a read the model has seen the result of: the same new read sent twice in one response is answered from the first.
          if (repeat && repeatNudged && repeat.turn < turns) {
            activity.status = 'error';
            await stopAtLimit(
              'repeating the same step',
              'The AI kept asking for the same information it already had instead of answering. Try asking again, or use a larger model.'
            );
            return;
          }
          // Only a read whose result the model has seen counts: the same new read sent twice in one response is no loop.
          if (repeat && repeat.turn < turns) repeatedNow++;
          const reached: ResultOutcome = repeat
            ? stamp(
                {
                  ok: false,
                  content: {
                    error: {
                      code: 'INVALID_ARGUMENT',
                      message: REPEATED_READ,
                      recoverable: true,
                      author: 'Already read: the same step was asked for again.'
                    }
                  }
                },
                readRevision()
              )
            : rerun
              ? rerun
              : protectedDesign
                ? stamp(toolError('SCOPE_MISMATCH', protectedDesign, { recoverable: false, details: CONTENT_MODE_DETAILS }), readRevision())
                : !offered
                  ? // A question is never offered a change, so none can be made in it; elsewhere one may be offered once the scope widens.
                    stamp(
                      toolError('INVALID_ARGUMENT', `Unknown tool "${call.name}".${groupHint(tools, call.name)}`, {
                        recoverable: !(ask && mutating)
                      }),
                      readRevision()
                    )
                  : outside
                    ? stamp(toolError('SCOPE_MISMATCH', outside), readRevision())
                    : await (startReads(index), started.get(call) ?? runCall(call));
          // A question reads the site as it was asked about: a page deleted since then cannot be opened, and the model
          // is told so rather than told it is open (#1357).
          const outcome: ResultOutcome =
            reached.ok && reached.openPage && !Object.hasOwn(session.state.pages, reached.openPage)
              ? stamp(
                  toolError('INVALID_ARGUMENT', 'That page was deleted while you answered. Nothing was opened: tell the author so.'),
                  readRevision()
                )
              : reached.ok && reached.openEditor && !openingInSite(session.state, reached.openEditor)
                ? stamp(
                    toolError(
                      'INVALID_ARGUMENT',
                      `${STALE_OPENING[reached.openEditor.kind] ?? 'That was deleted'} while you answered. Nothing was opened: tell the author so.`
                    ),
                    readRevision()
                  )
                : reached;
          // Kept before a repeated failure can end the run with this result never sent. A call Stop cut short is not,
          // unless its change landed first: the outcome says whether it was rolled back.
          if (!signal.aborted || outcome.mutated) learnResult(call, outcome);
          // The author kept a file whose uses this request had already removed (#2838): everything it changed goes back.
          if (keptAsset && !signal.aborted) {
            activity.status = 'done';
            await revertAndFinish('no-changes', keptAsset);
            return;
          }
          if (!outcome.ok && mutatingCall(call) && !NOTE_WRITES.has(call.name)) changeRefused = true;
          // Record a landed edit before honouring Stop, so the stopped result reports the rollback truthfully.
          if (outcome.ok && outcome.mutated) {
            assignment = assignmentKey ? { key: assignmentKey, revision: readRevision() } : undefined;
            // Whatever comes later in this turn was planned against the revision this just moved.
            mutationTried = true;
            if (call.name === 'step_history') steppedNow = true;
            else if (stepped) landedAfterStep = true;
            mutated = true;
            executedOps.push(...(outcome.ops ?? []));
            opResults.push(...(outcome.results ?? (outcome.ops ?? []).map(() => ({}))));
          }
          if (signal.aborted) throw new Error('Canceled');
          activity.status = outcome.ok ? 'done' : 'error';
          // A page the author asked to go to opens now. The editor moves, the site does not: nothing is recorded as a change.
          // An attempt handed on (#3866) opens nothing the one before it already opened: the author may have moved since.
          if (outcome.ok && outcome.openPage && firstOpening({ page: outcome.openPage })) {
            this.deps.emit({ runId, conversationId: run.conversationId, kind: 'open-page', pageId: outcome.openPage });
          }
          // So does an entry, a section or an editor view it asked to open (#1406).
          if (outcome.ok && outcome.openEditor && firstOpening({ editor: outcome.openEditor })) {
            this.deps.emit({ runId, conversationId: run.conversationId, kind: 'open-editor', opening: outcome.openEditor });
          }
          if (call.name === 'locate_field') lookedUp = true;
          if (outcome.ok && outcome.directions?.length) directions = outcome.directions;
          if (outcome.ok && outcome.location) {
            const l = outcome.location;
            // One place once, however often it was located: the destination's IDs, never the labels found on the way.
            const d = l.destination;
            const key = JSON.stringify(
              Object.keys(d)
                .sort()
                .map((k) => [k, (d as Record<string, unknown>)[k]])
            );
            locations.delete(key);
            locations.set(key, l);
          }
          // An answered question is a finished step that says what was asked; the answer is shown with it.
          const asked = msg.questions?.at(-1);
          if (outcome.ok && QUESTION_TOOLS.has(call.name) && asked?.answered !== undefined) activity.label = `Asked: ${asked.text}`;
          // Once the author has answered a question, the answer from before it no longer fits what they asked for.
          if (QUESTION_TOOLS.has(call.name) && asked?.answered !== undefined) unlinked = '';
          // So does restore_version's own question (#1947): what the author saved while it waited is theirs.
          if (
            outcome.ok &&
            (QUESTION_TOOLS.has(call.name) || call.name === 'restore_version') &&
            Array.isArray((outcome.content as { authorEdits?: unknown }).authorEdits)
          )
            authorEdited = true;
          const key = `${call.name}:${args}`;
          if (outcome.ok) failures.delete(key);
          else {
            // The author is told in their own words where the failure has some; the model's message is the model's.
            activity.detail = outcome.content.ok ? undefined : (outcome.content.error.author ?? plainFailure(outcome.content.error.code));
            // Only a change that keeps failing ends the run; a read or check that fails (a preview that is
            // not running) costs a step but never throws away the work.
            // A tool this step did not offer never ran, so it says nothing about the change itself.
            // A second History step, refused, is no failure of the change: it never ends the run and its work. After a
            // restore every change is refused for good (#1947): that is no failure of the change itself. Nor is a note
            // change refused (#2270), which never changes the site.
            // Nor is one Content mode refused (#2407): the design stays protected however often it is asked for. Such a
            // refusal tells the model not to try again unless the batch held content to send alone.
            const designLocked = !outcome.content.ok && refusedByContentMode(outcome.content.error);
            // Nor is an image that can't be had (#3272): the site goes on without it.
            const counts =
              mutating &&
              offered &&
              !restored &&
              !designLocked &&
              !(stepped && call.name === 'step_history') &&
              !NOTE_WRITES.has(call.name) &&
              call.name !== 'import_remote_image';
            // A rejected batch is all or nothing: the pages it would have created are still owed.
            if (mutating && offered && call.name === 'apply_operations')
              for (const p of pageCreatesIn(args)) owe({ ...p, reason: 'rejected' });
            const n = counts ? (failures.get(key) ?? 0) + 1 : 0;
            if (counts) failures.set(key, n);
            // The same design change asked for again, after it was refused as one not to try again: the run ends with
            // the content it changed kept and checked, and says why.
            if (designLocked) {
              const again = (designRefusals.get(key) ?? 0) + 1;
              designRefusals.set(key, again);
              if (again >= LIMITS.repeatedFailures) {
                await stopAtLimit(
                  'asking again for a design change',
                  'The site’s design is protected in Content mode. The site’s owner can unlock design editing in the editor to change it.'
                );
                return;
              }
            }
            if (n >= LIMITS.repeatedFailures) {
              // A change the model kept getting wrong may be one a stronger tier gets right (#3866); one the project or
              // the request's reach refuses is refused whoever asks.
              await revertAndFinish(
                'failed',
                repeatedFailureSummary(activity.detail),
                activity.detail,
                undefined,
                [],
                !outcome.content.ok && MODEL_MISTAKES.has(outcome.content.error.code) ? 'validation' : undefined
              );
              return;
            }
          }
          // A check that could not run names what it was checking in its error's details.
          const checked = (outcome.content.ok ? outcome.content : (outcome.content.error.details ?? {})) as Record<string, unknown>;
          if (call.name === 'inspect_layout') {
            // Keyed by the page the tool resolved (a route and an ID name the same page), so a repeated
            // check replaces the earlier result instead of adding another line.
            // A check of chosen elements (refs) never stands for the page: it is left out of the card, passed or failed.
            const c = checked as { pageId?: string; viewport?: string };
            inspections.record(c.pageId ?? `?${args}`, c.viewport ?? '', outcome.ok, checked, outcome.report, narrowedInspection(args));
          }
          if (call.name === 'inspect_component') {
            // Keyed by the component the tool resolved and its sample; each window of cases is kept apart, and a
            // repeated check of a window replaces the last.
            // Each palette apart (#2001): a component clean in light colors is not checked in dark ones.
            const c = checked as { definitionId?: string; placement?: unknown; offset?: number; scheme?: unknown };
            inspections.recordComponent(
              c.definitionId ? JSON.stringify([c.definitionId, c.placement ?? null, ...(c.scheme === 'dark' ? ['dark'] : [])]) : `?${args}`,
              Number(c.offset) || 0,
              outcome.ok,
              checked
            );
          }
          this.emitMessage(run, msg);
          const item = resultItem(call, outcome);
          items.push(item);
          if (snapshot && !repeat && item.kind === 'tool_result') readsDone.set(snapshot, { item, content: item.content, turn: turns });
          if (mutatingCall(call)) msg.text = '';
        }
        endTurn();
        repeatedReads += repeatedNow;
        if (repeatedReads >= LIMITS.repeatedReads && !repeatNudged) {
          repeatNudged = true;
          items.push({ kind: 'user', text: ASK_REPEAT_NUDGE });
        }
      }
    } catch (e) {
      const cancelled = signal.aborted || (e as Error).message === 'Canceled';
      if (cancelled) await revertAndFinish('cancelled', 'Stopped.');
      else await revertAndFinish('failed', `Something went wrong: ${(e as Error).message}`, (e as Error).message);
    }
  }
}

/**
 * A selection of one part of a code component, with the text its code shows there (scope.ts codePartReach), read from
 * the code as the request starts. Any other authority is returned as it is, and so is a part whose code cannot be read.
 */
async function withCodePartTexts(session: RunSession, authority: Authority): Promise<Authority> {
  if (authority.kind !== 'selection' || !authority.part?.partId || authority.part.nested || !session.codePartTexts) return authority;
  let inst: GraphNode | undefined;
  try {
    inst = getTree(session.state, authority.owner).nodes[authority.nodeId];
  } catch {
    return authority;
  }
  const def =
    inst?.kind === 'instance' && Object.hasOwn(session.state.components, inst.definitionId)
      ? session.state.components[inst.definitionId]
      : undefined;
  if (def?.kind !== 'code' || def.tree || typeof def.source !== 'string') return authority;
  const source = def.source;
  const read = await session.codePartTexts(source).catch(() => null);
  const own = read && Object.hasOwn(read, authority.part.partId) ? read[authority.part.partId] : null;
  return {
    ...authority,
    part: {
      ...authority.part,
      texts: {
        sourceHash: sourceHash(source),
        paths: own?.paths ?? [],
        keep: own?.keep ?? [],
        perItem: own?.perItem ?? [],
        parts: own?.parts ?? []
      }
    }
  };
}

/** How a History step a request took is named: its entry's label, or how many it took. */
/** What the card says of a change a request tried after its History step and never made (#2012). */
/** Why a request's model over the network was not asked (#5178). */
const OFFLINE_RUN = 'This computer is offline, so the AI could not be reached. Send the request again once you are back online.';
/** A request sent offline to the model chosen for its chat, one reached over the internet (#5178). */
const OFFLINE_REMOTE =
  'This computer is offline, and the AI model chosen for this chat is reached over the internet, so it was not sent. Send it again once you are back online.';
/** A routed request sent offline with no model on this computer to take it (#5178). */
const OFFLINE_UNROUTED =
  'This computer is offline, and no AI model on it can take this request, so it was not sent. Send it again once you are back online.';
const FOLLOW_UP_REFUSED = 'A change this request tried after that step was not made. Ask for it again in a new message.';
/** The limits a routed lower tier hands the request on at (#3866), and why. */
const STALLS: Partial<Record<string, EscalationReason>> = {
  'repeated edit': 'stalled',
  'turn limit': 'stalled',
  'tool limit': 'stalled',
  'time limit': 'stalled',
  'context limit': 'context'
};
/** Model errors that say the tier could not take the request (after its retries), not that the request is wrong. */
const UNAVAILABLE = new Set<string>(['network', 'overloaded', 'rate_limit', 'unreachable', 'quota_exhausted']);
/** Provider failures the request did not cause and no setting fixes (#3974): the same request is offered again. */
const RESEND = new Set<string>(['network', 'overloaded', 'rate_limit', 'unreachable']);
/** How a failed result offers its request again: a way to fix the setup first (`repair`), or as it was (`resend`). */
const sendAgain = (
  again: NonNullable<ChatMessage['result']>['repair'] | 'resend' | undefined
): Pick<NonNullable<ChatMessage['result']>, 'repair' | 'resend'> =>
  again === 'resend' ? { resend: true } : again ? { repair: again } : {};
/** Tool errors that are the model's own mistakes, which a stronger model may not make. */
const MODEL_MISTAKES = new Set<string>(['INVALID_ARGUMENT', 'VALIDATION_FAILED']);

/** Where an attempt goes (#3866), and what an earlier one left it. */
interface AttemptControl {
  /** The tier routing chose for this attempt, or null: the run's own recipient. */
  target: RouteTarget | null;
  /** Where a failing attempt may hand the request, or null. */
  next: RouteTarget | null;
  /** What the attempt before this one handed on, or null for the first. */
  carried: Handoff | null;
  /** Set when this attempt hands the request on, its changes undone. */
  handedOff: Handoff | null;
}

/** A request handed from one tier to the next (#3866), with what the turn keeps of the attempt that handed it on. */
interface Handoff {
  to: RouteTarget;
  /** The next tier's adapter, opened before the attempt's changes were undone. */
  adapter: OpenedAdapter;
  from: EscalatedFrom;
  usage: RunUsage;
  sourceDrafts: SourceDraft[];
  lost: string[];
  /** What the attempt opened in the editor, which the next one does not open again. */
  opened: string[];
  /** Model requests the turn has made so far, for learning mode's request index. */
  requests: number;
  /** What failed, in the app's words (the error and the checks that failed), for the next attempt's editor context. */
  detail: string;
}

/** The app's account of a failed attempt: the error and the checks that failed. */
const failureDetail = (error: string | undefined, evidence: readonly ChatCheck[]) =>
  [error, ...evidence.filter((c) => c.status === 'issue').map((c) => c.text)].filter((t): t is string => !!t?.trim()).join(' ');

/**
 * What the escalated model is told of the attempt before it (#3866), at most 800 characters in all. The checks may
 * name things only the undone changes had, and it is told so.
 */
const earlierAttemptNote = (h: Pick<Handoff, 'from' | 'detail'>) => {
  const note = `A smaller model tried this request first and could not finish: ${ESCALATION_TEXT[h.from.reason]}. Its changes were undone, so the project is as it was before the request.${h.detail ? ` What failed (it may name things only those changes had): ${h.detail}` : ''}`;
  return note.length > 800 ? `${note.slice(0, 799)}…` : note;
};

const steppedName = (s: { steps: number; label?: string }) => (s.label ? `"${s.label}"` : `${s.steps} changes`);
/** The step, said on the result card (#1405). */
const steppedText = (s: { direction: 'undo' | 'redo'; steps: number; label?: string }) =>
  `${s.direction === 'undo' ? 'Undid' : 'Redid'} ${steppedName(s)}`;
/** What a request that restored a saved version (#1947) is told of a change it tries after: the restore was its one change. */
const restoredNothingMore = (r: { name: string }) =>
  `This request restored the version "${r.name}", its one change, so it can change nothing more. Tell the user what was done; they can ask for more changes in a new message.`;

/** What an opening found before the site changed under a question names, for the model (#1406, #1937). */
const STALE_OPENING: Partial<Record<EditorOpening['kind'], string>> = {
  sourceSettings: 'That collection was deleted',
  import: 'That collection was deleted',
  entry: 'That entry was deleted',
  section: 'That section was deleted',
  outline: 'That page was deleted',
  pageSettings: 'That page was deleted',
  component: 'That component was deleted',
  layout: "That collection's layout was turned off, or the collection deleted,"
};
