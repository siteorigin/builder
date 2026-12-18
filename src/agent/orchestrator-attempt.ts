/** The state of one attempt at a request, which every part of the run reads and changes (orchestrator-loop.ts). */
import type { FrontierLevel } from './frontier-consult';
import type { Diagnostic } from '@pipeline/validate';
import type {
  ChatActivity,
  ChatCheck,
  ChatContext,
  ChatCopiedComponent,
  ChatGeneratedFile,
  ChatMessage,
  ChatSteer,
  ChatTextFile,
  ConversationState,
  DesignDirection,
  FieldLocation,
  RunStatus,
  SourceDraft
} from '@shared/api';
import type { ChatScreenshot } from '@shared/chat-screenshots';
import type { LayoutOwner } from '@shared/collection-grant';
import type { SentCommentPin } from '@shared/comment-pins';
import type { EarlierSummary } from '@shared/earlier-summary';
import type { healthRulesOf } from '@shared/health-rules';
import type { EditOperation } from '@shared/ops';
import type { ReviewPage, ReviewWidth } from '@shared/review-edition';
import type { EscalatedFrom } from '@shared/turn-model';
import type { HelpSource } from '@shared/help-docs/ref';
import type { ProjectState } from '@shared/types';
import type { Described } from './alt-text';
import type { AssetRemovalChoice } from './asset-removal';
import type { BriefWriteAllowance } from './brief-tools';
import type { WantedPage } from './completeness';
import type { diagnosticRank } from './context';
import type { BranchSource, DigestDetail, conversationMentions } from './conversation-digest';
import { readCopiedComponent } from './copied-component';
import type { DefinitionTarget } from './definition';
import type { EndpointToolHost } from './endpoint-tools';
import type { HelpLookup } from './help-tools';
import type { blueprintSection, exampleSection } from './examples';
import { newMacroMemory } from './macros';
import type { motionFindings } from './motion-check';
import { NoteStage, type notesAsked } from './note-tools';
import type { PreviewCheck } from './preview-check';
import { InspectionLog } from './report';
import type { RouteTarget } from './routing';
import type { Authority, CodePartTexts } from './scope';
import type { screenshotImages } from './screenshots';
import type { SelectionTarget } from './selection';
import type { ShopifyToolHost } from './shopify-tools';
import type { TaskWriteAllowance } from './task-tools';
import type { teacherFor } from './teacher';
import type { RebuildBrief } from './theme-rebuild';
import type { ToolGroup } from './tool-groups';
import type { EditorTools, RunTools, ToolHost } from './tools';
import type { CanonicalItem, ModelCapabilities } from './types';
import type { WebPageHost, newWebRoom } from './web-page-tool';
import type { ImageImport } from './orchestrator-prompts';
import {
  type ActiveRun,
  type AgentFontLibrary,
  type AgentImages,
  type AgentLibrary,
  type AgentPerf,
  NO_SPAN,
  type OpenedAdapter,
  type OrchestratorDeps,
  type RunDelegation,
  type RunHost,
  type RunSession,
  type RunUsage
} from './orchestrator-shared';

/** What an attempt needs of the orchestrator it runs for: what the author is told, and the conversations' own queue. */
export interface AttemptOwner {
  setStatus(run: ActiveRun, status: RunStatus): void;
  emitMessage(run: ActiveRun, message: ChatMessage): void;
  emitText(run: ActiveRun, message: ChatMessage, added?: string): void;
  /** Puts the run's conversation's design on the site (#5170): why it could not, or null. */
  designAtStart(run: ActiveRun, session: RunSession): Promise<string | null>;
  /** Whether routing still offers `target` as it was chosen (#3866). */
  offeredNow(target: RouteTarget): Promise<boolean>;
  /** `check`, timed as the span `name` while timing marks are on. */
  timedCheck<T>(name: string, check: () => T): T;
  readConversation(id: string): Promise<ConversationState>;
  queueFileChange<T>(change: () => Promise<T>): Promise<T>;
  /** The opening of the project now: another object once it has closed. */
  readonly opening: object;
}

/** The request an attempt is made at. */
interface AttemptInput {
  run: ActiveRun;
  userMsg: ChatMessage;
  msg: ChatMessage;
  /** The conversation before this request. */
  earlier: ChatMessage[];
  /** What the conversation holds of the messages before `start`, the first replayed in full. */
  summary: EarlierSummary | null;
  start: number;
  /** The request a "Continue" carries on, and its task. */
  request: string | undefined;
  requestTask: 'component' | undefined;
}

/** Where an attempt goes (#3866), and what an earlier one left it. */
export interface AttemptControl {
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
export interface Handoff {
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

/** What putting a saved component into the page came to. */
export type Inserted = Awaited<ReturnType<NonNullable<ToolHost['insertSaved']>>>;

/**
 * One attempt at a request: everything its parts share, from the model it opened to the answer it is writing.
 *
 * Its setup (orchestrator-opening.ts, then orchestrator-setup.ts) fills in the fields marked `!`, in order, before the
 * run loop (orchestrator-loop.ts) starts, so a part reads only what is set by the time it runs. What is set once stands
 * for the whole attempt, and functions take it out at their top; what the run changes is always read as `attempt.x`,
 * as it is now.
 */
export class RunAttempt {
  readonly run: ActiveRun;
  readonly userMsg: ChatMessage;
  readonly msg: ChatMessage;
  /** The conversation before this request. */
  readonly earlier: ChatMessage[];
  /** What the model is told of the messages before the replayed window. */
  summary: EarlierSummary | null;
  readonly start: number;
  /** The request a "Continue" carries on, and its task. */
  readonly request: string | undefined;
  readonly requestTask: 'component' | undefined;

  /** The copied component the author attached to the request (#3476), if any: the only one a run ever hears of. */
  readonly attachedCopy: ChatCopiedComponent | null;
  readonly runId: string;
  readonly signal: AbortSignal;
  /**
   * Stopped either way (#6943): what changes nothing (the model, side calls, reads, questions) listens to this one, and
   * ends at once. A change, and the checks of what is kept, listen to `signal`: only Stop and undo cuts those short.
   */
  readonly work: AbortSignal;
  /** The project's revision as the call in hand began (applyChange); null for a change of the app's own. */
  callRevision: number | null = null;
  /** Ending as the author asked, what it finished being checked and kept (stopAsAsked). */
  endingAsAsked = false;
  /** Where the run's steps reach the project and its preview, bound when it was admitted (#5167). */
  readonly runHost: RunHost;
  readonly session: RunSession;
  readonly activities: ChatActivity[];
  /** A read-only question: it never takes the project's write lock, changes nothing and leaves nothing to undo. */
  readonly ask: boolean;
  /** Fields located for the answer, one per field, the latest finding kept. */
  readonly locations = new Map<string, FieldLocation>();
  /** The design directions the reply carries as cards (#5179): the last set the run proposed. */
  directions: DesignDirection[] | null = null;
  /**
   * The answer a question gave before it was sent back to link the places it names (#1949): it stands unless the
   * check links something with an answer of its own, however the check ends. `unlinkedSources`: the Help it cites.
   */
  unlinked = '';
  unlinkedSources: HelpSource[] = [];
  /**
   * The Studio Help sections this attempt read (#5810, help-tools.ts citeHelp), from the results it accepted: never a
   * search's, a failed read's, or a link in the model's words. A handed-off attempt reads its own. A reply cites them
   * only where it ends with the model's own answer, which passes them to finish.
   */
  helpSources: HelpSource[] = [];
  /**
   * The attempt's Help lookup, made by its first Help call (help-tools.ts createHelpLookup): a section is read only by an
   * ID one of its own searches offered, and a request that never looks in Help never starts a search.
   */
  helpLookup: HelpLookup | null = null;
  /**
   * Code the run wrote that the project may not keep (spec 14.3): source patches the checks refused, and copies of the
   * ones that landed, kept until the run is either kept (and they let go) or undone (and they are named with the rest).
   * `lost`: a source that could not be kept, said on the result.
   */
  // An earlier attempt's copies are named on this turn's card too: their code was undone with that attempt (#3866).
  readonly drafts: { rejected: SourceDraft[]; applied: SourceDraft[]; reverted: boolean; lost: string[] };
  readonly carriedDrafts: Set<string>;
  /** What this turn has opened in the editor, across a handoff (#3866): each opens once. */
  readonly opened: Set<string>;
  /**
   * What the session keeps each change under, so a tool call sent again is not applied twice: an escalated attempt's
   * own (#3866), since its model may number its calls as the attempt before did, whose changes are gone.
   */
  readonly applyKey: string;
  /** Something the run did that no rollback takes back (a component saved to the personal library). */
  keptOutside = false;
  /** The run's span, from here to its result (scripts/perf: the ai scenario). */
  readonly perf: AgentPerf | null;
  readonly endRun: ReturnType<AgentPerf['span']>;
  /** The versions this request saved (#1406), by name: the same one asked for twice is saved once. */
  readonly savedVersions = new Map<string, { ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }>();
  /**
   * The versions this request asked for as its changes leave the site (save_version when "after_changes", #1947), by
   * name: saved once those changes are checked and kept, never for a request left unfinished.
   */
  readonly versionsQueued = new Map<string, string>();
  /** What came of the queued versions: each saved, or why not, said on the card. */
  readonly versionChecks: ChatCheck[] = [];
  /** The client review edition this request queued (capture_review_edition, #1984): captured once its changes are kept. */
  reviewQueued: { pages: ReviewPage[]; widths: ReviewWidth[] } | null = null;
  /** The last change the run tried was refused and none landed after it: an edition now would show the site without it. */
  editRefused = false;
  /** Includes assignments of the existing value, even when no operation was needed. */
  triedSiteWrite = false;
  /** Evidence for one existing page link. A second attempted write makes it ambiguous. */
  checkedDeviceLink?: { revision: number; target: string; route: string };
  /**
   * Files the run made for the author to save (#1926), held until it ends: written with the conversation then, when
   * it is kept, and let go when it is stopped or fails.
   */
  readonly downloads: Array<{ file: ChatGeneratedFile; content: string }> = [];
  /**
   * Make it my own (#3478): the original as the run starts with it, read in the room this model's window leaves, and
   * the one component the run builds from it (ToolHost.rebuild). Set once the project is held.
   */
  rebuild: RebuildBrief | null = null;
  rebuildPin: { sourceId: string; made?: string } | null = null;

  // ---- its model, and the project as it starts

  // Routed (#3866): the tier routing chose, or the one an earlier attempt opened before handing the request to it.
  ad!: OpenedAdapter;
  label!: string;
  /**
   * Teacher mode (#4919, teacher.ts): a frontier model's attempt, while it is recorded, is held to its target's
   * contract. Every reading of what the model can do reads the target's capabilities, so its tools, editor context,
   * window and output cap are the target's; only its system message is the full one (see addressStep). Never
   * an attempt handed on from a smaller model (#3866): it is there because that model could not do it, and its
   * request says so, which its target's own request never would.
   */
  teacher!: ReturnType<typeof teacherFor>;
  // Where this request goes, for a question about it (#2910): fixed for the run, as the recipient is.
  destination!: string;
  /**
   * Where the system message the request is fitted to says it goes: a teacher's is its student's (#4919), which says
   * it goes to its target, as the target's own request would. The teacher is told where its request really goes.
   */
  fitDestination!: string;
  /** Working time the run may use, not counting time spent waiting for the user's answers. */
  limitMs!: number;
  timeLimit!: string;
  // Moved to where a History step leaves the project (#2012): what the run changes is measured from there.
  startState!: ProjectState;
  // A question reads the site as it was asked about, even while the author goes on editing it.
  startRevision!: number;
  startDiagnostics!: Diagnostic[];
  /** History as the request starts: whether each earlier turn's change is in the site it reads. */
  steps!: ReturnType<RunSession['historyInfo']>;
  /** The project the run reads: as asked about for a question, as it is now for an edit. */
  // A collaborator's request reads the project as guests are given it in this respect: without the author's brief,
  // to-do list and external sources (shared/live/snapshot.ts). Its changes are still checked against the project as it is.
  guestRead: { from: ProjectState; view: ProjectState } | null = null;
  authority!: Authority;
  /** What the selected part of a code component shows, read as the request started: the tools and the context say it too. */
  partTexts!: CodePartTexts | undefined;
  startedSite!: boolean;
  /** The collection layout open on the canvas as the request was sent: what it is about, even once it may change more (#1961). */
  shownLayout!: { owner: LayoutOwner; label: string } | null;
  /** A request about a component's own design keeps the tools for it, even after the user widens it. */
  definitionRun!: boolean;
  /** A new component asked for from the Create component dialog (or a "continue" of one), which the whole site may hold. */
  componentTask!: boolean;

  // ---- what the request asks for

  /** The request as its tools are chosen from: a pinned note quoted in it (Fix with AI, #2000) is a participant's words, never the author's,
   *  and code added from the code editor (#4545) is material to read, never the author asking for anything. */
  gateText!: string;
  /** On device, a named deletion needs the page tool, never a substitute draft. */
  removalTarget?: string;
  /** And the request a "Continue" carries on, read the same way. */
  requestGate!: string | undefined;
  /**
   * A request that asks how or where to do something ("Hey, how do I import my old site from WordPress?", #5776), or a
   * "continue" of one, is answered in words: it never moves the editor or the preview, nor opens Import, whoever asks
   * for the tools.
   */
  howToAsked!: boolean;
  /**
   * A request typed in Edit that asks how to do something (#5810), where the app has Help: offered Studio Help beside
   * its usual tools, which it keeps, so nothing a misread request may do changes.
   */
  helpAsked!: boolean;
  svelteAsked!: boolean;
  // The brief is the author's own (#518): only their own message, asking in so many words, lets a run change it
  // (#1407). Never a guest's, a question, or the request a "Continue" carries on. A layout's run is offered it once the
  // author lets it change more than the layout (withBriefTool).
  // An item the message names with `@` (#1999) is read as its kind alone: its name never asks for anything.
  briefAllowance!: BriefWriteAllowance | null;
  // So is the to-do list (#1928): only the author's own message, asking in so many words, offers its tool, with only the
  // actions it asks for.
  taskAllowance!: TaskWriteAllowance | null;
  /** The author's request is about the to-do list: a run without read_project is given the list's own read. */
  tasksAsked!: boolean;
  /** The request as the gates read it: an item the message names with `@` (#1999) is read as its kind alone. */
  masked!: string;
  /**
   * The author asks for distinct design directions to choose between (#5179): offered as cards in a question or an
   * edit of the author's own, never in a guest's request, a variation's (which tries one) or Content mode (the
   * design is not the AI's to change), nor to a small model (smallRun), whose window and schema it would cost.
   */
  directionsAsked!: boolean;
  /** What the author wrote in this conversation, this request included: their own words, without a note quoted in them. */
  authorTexts!: string[];
  groupAsked!: Record<ToolGroup, boolean>;
  /** The groups the model opened with request_tools in this run, with those they bring: never carried to the next request. */
  readonly requested = new Set<ToolGroup>();
  /**
   * Those of them the pre-turn tool router opened before the first step (#5501), which count as the model's own reading
   * of the request (a write among them asks the author first), kept apart so learning mode can tell them apart.
   */
  readonly routed = new Set<ToolGroup>();
  /** The router has been asked for this run, or will not be. */
  routerAsked = false;
  /**
   * The compaction setting, held for the first step asked again after the router (#5501): only that step weighs it,
   * never a later one or another tier's attempt.
   */
  compactRetry: { setting: number | 'off' | null | undefined } | null = null;
  readonly macros = newMacroMemory();
  /** The groups request_tools offered on a teacher's first request (#5498): what its recording says the run chose from. */
  firstMenu: { initialMenu: ToolGroup[]; initialGroupTools: Record<string, string[]> } | undefined;
  // Start the grammar with the request's relevant worked examples and the sections already in view.
  // No keyword determines access. The complete catalogue is one request away in any language.
  sectionSample: { revision: number; pageId: string; ids: string[] } | undefined;
  /**
   * The edit groups the design branches the request names changed (#5178): their sections and components, open from
   * the first step whatever words the request uses ("Merge @A and @B"), a small model's run's too, as the branches say
   * what the work is. Read as branches are, so one a message sent into the run names opens its groups from the next step.
   */
  branchGroups: { from: number; groups: ReadonlySet<ToolGroup> } = { from: -1, groups: new Set() };
  /**
   * The author asks about pinned notes (#2000): only their own request reads them, never a guest's, and pins or
   * resolves them only as it asks. A request that names notes by ID resolves those alone.
   */
  notesWanted!: ReturnType<typeof notesAsked> | null;
  readonly noteStage = new NoteStage();

  // ---- the hosts its tools reach

  /** The build's errors as an edit starts (a question compiles nothing). */
  // Stopped meanwhile, the run ends without waiting for the build (it goes on in its workers, its result unused).
  startBuild!: Diagnostic[];
  readonly baseline = new Map<string, number>();
  /** A collaborator's request (RunDelegation): held to what that guest could change by hand. */
  delegation!: RunDelegation | null;
  // Never code for a collaborator, whatever the host's Developer mode says: code runs on the host's computer.
  codeEnabled!: boolean;
  /** The author's personal component library (#1970): never a guest's to read, since it is this computer's. */
  library!: AgentLibrary | null;
  // A guest's request adds no fonts: in a live session the host adds them, as the editor says (#2284).
  fontLibrary!: AgentFontLibrary | null;
  // A guest's request imports no images: they come into the host's library, from the host's computer (#3272).
  imageLibrary!: AgentImages | null;
  // The site's own API endpoints (#1974): only with Developer mode as Settings says it (never taken as on when the app
  // cannot say), never for a collaborator, and only in the project the run started in.
  endpointHost!: EndpointToolHost | null;
  // The site's Shopify store (#3222): never for a collaborator, whose request never reaches which store the site sells
  // from, and only in the project the run started in.
  shopifyHost!: ShopifyToolHost | null;
  // The image describer (#4267): where it would send a picture, read once for the run's prompts, and never a
  // collaborator's, whose request would send the host's pictures from the host's computer.
  // A teacher's (#4919) has none, as its target's chat has none: its pictures never go to another provider.
  describer!: string | null;
  /**
   * The frontier model a hosted attempt may hand one component's code to (#4923, code-writer.ts): the one its route
   * would hand the request on to, as routing chose it when the request was sent, in a chat that routes automatically
   * (a chat sent to one model sends every request there), with Developer mode on as Settings say it (never taken as on
   * when the app cannot say). Never a collaborator's (whose chat never routes), a teacher's (#4919), a question's, or
   * an attempt handed on. Each call asks Settings again before anything is sent (writeCode).
   */
  codeWriterTarget!: RouteTarget | null;
  codeWriter!: string | null;
  /**
   * Frontier access (frontier-consult.ts): only a teacher's attempt (#4919) for the hosted model, in a launch recorded
   * with it, whose questions go to the adviser the launch opened
   * (OrchestratorDeps.consultant), at the launch's level. Null: the attempt is never offered consult_frontier.
   */
  consult!: FrontierLevel | null;
  /** How many questions this attempt has sent to it (MAX_CONSULTS). */
  consults = 0;
  /** What the describer made of each library picture this run had described, for the result card. */
  readonly described = new Map<string, Described>();

  // ---- what it is limited to, and what its model can take

  selected!: SelectionTarget | null;
  /** The component design the run starts limited to, if any: its definition tools address it for the whole turn. */
  startDefinition!: DefinitionTarget | null;
  // Read once: a window a local server reports part way through the run must not take away a tool it already used.
  capabilities!: ModelCapabilities;
  nativeMenu!: boolean;
  /** The model reads its tools as signatures in the prompt and answers in grammar-constrained JSON. */
  constrainedJson!: boolean;
  /**
   * The model was fine-tuned for SiteOrigin Studio (#3862): it gets the short system message, its tools with their short
   * descriptions and no parameter descriptions (#5499), and an editor context with no examples or indentation.
   */
  minimal!: boolean;
  /**
   * The tools the run's last request went out with, in their order (#5497): the next keeps them where they were and
   * adds what is new after them, so a server's prefix cache reads back all it can. Set as a request is sent, and
   * cleared when the run narrows to other tools before its first answer.
   */
  sentOrder: string[] = [];
  /** Set on the first turn, before any call, when the model's window cannot hold the request beside the general tools. */
  onlyFocused = false;
  /**
   * What the tools are chosen for: the capabilities read at the start, with the smaller window a server reported when it
   * refused the run's first request, if the tools that window chooses make that request smaller (#3862).
   */
  toolCaps!: ModelCapabilities;
  /** Cleared on the first turn, before any call, when the request fits the model's window only without the brief. */
  // The brief is the author's own, kept from guests (shared/live/snapshot.ts): a collaborator's request never reads it.
  briefShown!: boolean;
  /**
   * The History step this request took, when the author asked it to undo or redo (#1405): the author's own step, which
   * stays however the run ends. The run goes on from where it leaves the project (#2012), so a change asked for after
   * it is the run's own, undone with the run.
   */
  stepped: { direction: 'undo' | 'redo'; steps: number; label?: string } | null = null;
  /** After the step, the last change the run tried was refused and none landed after it: the request is not finished. */
  followUpRefused = false;
  /** A change landed after the step, whether or not the session still holds it as the run's (a commit that failed part way). */
  landedAfterStep = false;
  /**
   * The saved version this request restored (#1947): the author's own step, as History's restore is, and its one change.
   * The run lets go of the project for it, so it can change nothing more.
   */
  restored: { name: string } | null = null;
  /** The author declined, in this response, a write the model opened itself (#2342): set by confirmWrite, cleared per response. */
  declinedWrite = false;
  /** After declining a local change the author can ask for a different edit in a fresh turn. */
  declinedLocalChange = false;
  /** One chance to compare a proposed heading with its near match before asking the author. */
  checkedSimilarHeading = false;
  /** Pages the author has explicitly declined to remove during this request. */
  readonly retainedPages = new Set<string>();
  /**
   * The editor's own controls (#1405), for the author's own requests: a guest's request never moves the host's view
   * or History. Undo and Redo only for a request that may change the site, from a session that can run them.
   */
  editor!: EditorTools;

  // ---- what came with the request

  /** The text files this request attached (#1925), and every one its run may read: these and the earlier requests' it hears. */
  requestFiles!: ChatTextFile[];
  attachedFiles!: Map<string, ChatTextFile>;
  /**
   * The canvas screenshots this request attached (#4538), shown to the model beside its words throughout the run;
   * later requests hear only what they showed.
   */
  requestShots!: ChatScreenshot[];
  /** The comment pins it sent (#4547), whose crops are among those screenshots. */
  requestPins!: SentCommentPin[];
  shots!: Awaited<ReturnType<typeof screenshotImages>>;
  /**
   * The other conversations the request names with `@` (#5174), and those its steering messages name, each read with
   * its branch's design comparison before the model hears of it: a digest is worked out from what main has, never by
   * a model. One no longer in the project reads as none, so naming it never fails the run.
   */
  readonly branchSources = new Map<string, BranchSource>();
  requestBranches!: ReturnType<typeof conversationMentions>;
  /**
   * The branches a message sent into the run told the model in full digest (#5174): a later one that names one again
   * only names it. Those of the request are not counted, as its digests can be told in short or left out later.
   */
  readonly toldBranches = new Set<string>();
  /** How the request's branches are told: in full, until the window has no room for that (see shortenStep). */
  branchDetail: DigestDetail = 'full';
  branchDigests: { detail: DigestDetail; digests: Map<string, Record<string, unknown>> } | null = null;
  /**
   * The web pages this run may read (#3270): those the author's own words name, in this request (or the one a
   * "Continue" carries on), in an earlier one, in an answer they typed, or in a message they sent into a run that its
   * model heard (#4540). Never a pinned note's words, a choice the model wrote, or a collaborator's request, whose run
   * never reaches the web from the host's computer.
   */
  webPages!: WebPageHost | null;
  webRoom!: ReturnType<typeof newWebRoom>;
  // Content mode (#2407) has the last word on what is offered, whatever the request, its scope or the brief asks for.
  stopAsked!: boolean;
  importAsked!: boolean;
  webPageAsked!: boolean;

  // ---- its tools, and the work it carries on

  current!: RunTools;
  /** Pages this request tried to create in a change that never landed. */
  readonly wanted: WantedPage[] = [];
  // "Continue" after an unfinished request still owes the pages that one never created.
  /** Where the messages replayed in full start; anything before it reaches the model through the summary. */
  replayFrom!: number;
  // An unfinished request that changed the site carries on only while its changes are known to be in it.
  continuing!: boolean;
  /** The pages this request has asked to inspect so far (#3273), a failed opening included: MAX_WEBSITE_INSPECTIONS at most. */
  websiteInspections = 0;
  /** What was asked for: a "continue" carries on with the request before it (a blank page there stays wanted blank). */
  // The author's words: code added from the code editor (#4545) never asks for pages, components or anything else.
  requestRaw!: string;
  requestText!: string;

  // ---- the conversation as the model is sent it

  items!: CanonicalItem[];
  ctx!: ChatContext | undefined;
  mentioned!: boolean | 'code';
  selection!: Record<string, unknown> | null;
  examples!: Array<ReturnType<typeof exampleSection>>;
  blueprints!: Array<ReturnType<typeof blueprintSection>>;
  /** How the context is written: a grammar-constrained local model reads every byte before its first token, so no indentation for it. */
  indent!: 1 | undefined;
  /**
   * An edit that may change the page it was sent from starts with that page's sections, so it need not read the page
   * first: bounded by the model's window. A question, a selection and a component's design start from what they are about.
   */
  glanceChars!: number;
  /** The room the request's attached files have for their text (#1925): shrunk, like a page's, when it does not fit. */
  fileChars!: number;
  /** The room a layout run's first look at its layout has: shrunk, like a page's, when the request does not fit. */
  layoutChars!: number;
  /** The room the page's first look has now: shrunk on the first turn when the request does not fit, and kept so. */
  glanceRoom!: number;
  glance!: Record<string, unknown> | null;
  /** Whether the context says what slots placements have: the first thing to go when the request does not fit. */
  slotDetails = true;
  /**
   * The problems the project already has, so the model knows them from the start: those on what the request is about
   * first, within room the model's window gives them (0: none), which shrinks before any tool is given up.
   */
  diagnosticOrder!: ReturnType<typeof diagnosticRank>;
  diagnosticsRoom!: number;
  // A check the project turned off in Project health (#4553) is not one to point the AI at; its baseline keeps them.
  startRules!: ReturnType<typeof healthRulesOf>;
  requestItem!: Extract<CanonicalItem, { kind: 'user' }>;
  /** Whether the request's context names what Undo and Redo would step: only once the run is offered them. */
  historyShown!: boolean;
  contextGroups!: number;
  seoPostsShown!: boolean;
  groupsTurn = 0;

  // ---- what it has done so far

  /** The messages in the request the model is answering, not yet heard: heard once it has answered it. */
  readonly staged: ChatSteer[] = [];
  /** The model has heard something the author added since its last whole reply. */
  steeredSince = false;
  mutated = false;
  readonly executedOps: EditOperation[] = [];
  readonly opResults: unknown[] = [];
  /** The latest layout and image check of each page at each width. */
  inspections = new InspectionLog();
  /** What the run changed of what pages show, for the preview check it passes before it finishes (#742). */
  preview!: PreviewCheck;
  turns = 0;
  /** The run's requests to the model, counted from 1, for learning mode: a step asked again keeps its step. */
  // Counted across a handoff (#3866), so learning mode never records two requests with one index in a turn.
  requests!: number;
  /**
   * The request index of the run's latest turn, whose reply the tools now running came from: the parent of each side
   * call they make (sideCall), however many side calls before it in that reply took their own index.
   */
  turnRequest = 0;
  /** The frontier tier was confirmed still offered as its first request went out (#3866). */
  frontierCleared = false;
  toolCalls = 0;
  repairs = 0;
  activeMs = 0;
  lastResume!: number;
  readonly failures = new Map<string, number>();
  /**
   * Failed changes not made since, by retryKeyFor (#6941), each with what an implicit target was read from: the request's
   * reach and the section read (none for a change that names its target). A later call that makes the same change from
   * the same reach marks each as retried.
   */
  readonly failedChanges = new Map<string, Array<{ step: ChatActivity; reach: Authority | null; read: string }>>();
  /** Failed local writes since the last applied change or author response, including retries with new arguments. */
  deviceWriteFailures = 0;
  // Small models sometimes send the successful edit again as their answer, with a fresh call ID each time.
  // Keep the first change and give them a chance to finish or do other work, without another save or activity.
  assignment: { key: string; revision: number; reminded?: number; unchanged?: boolean; recovery?: CanonicalItem } | undefined;
  /**
   * Each snapshot read a question made (#2858), by snapshotReadKey: the result it was sent, as sent. A read whose result
   * the context budget has since cut short or dropped may run again.
   */
  readonly readsDone = new Map<string, { item: CanonicalItem; content: string; turn: number }>();
  /** Original results of recent editing reads, before the request budget shortens them. */
  readonly recentReadResults = new Map<CanonicalItem, string>();
  /** How many times a question asked for a read it already had, and whether it was told to answer (#2858). */
  repeatedReads = 0;
  repeatNudged = false;
  /** Only the reply immediately following this local directions reminder is text only. */
  answerOnly?: CanonicalItem;
  /** How often each design change Content mode refused (#2407) was asked for, by the same key as failures. */
  readonly designRefusals = new Map<string, number>();
  /** The run's tokens, and each model turn's as the provider reported them (#977). */
  // An escalated attempt's usage adds to what the attempt before it used (#3866): the turn paid for both.
  usage!: RunUsage;

  // ---- the answer, and what it was sent back for

  finalText = '';
  truncations = 0;
  /** At most one retry of an unparseable native response across the whole run attempt. */
  deviceReplyRetried = false;
  nudged = false;
  /** The pages the completeness nudge named as stubs: only those has the model been told it may leave as they are. */
  readonly stubsNamed = new Set<string>();
  /** Whether a question looked up any place in the editor, found or not (#1949). */
  lookedUp = false;
  /** Told once about components that are not reusable yet; apart from `nudged`, so neither nudge uses up the other. */
  reuseNudged = false;
  /** Sent back once to ask the author what the pictures it left without alt text show (#3967). */
  altNudged = false;
  /** Whether the run was sent back to choose a product or collection for a shop section it left showing nothing (#3604). */
  shopNudged = false;
  // Content the motion check found hidden was sent back to the model (#3512): once a run.
  motionNudged = false;
  /** Sent back once for a reply that says it changed the site when nothing changed (#2762). */
  claimNudged = false;
  /** Make it my own (#3478) sent back once for building nothing. */
  rebuildNudged = false;
  /** Whether the run had any change refused, to the site or off it, such as its notes (#2762). */
  writeRefused = false;

  // ---- what its tools keep between calls

  /** Each insert by its call: a call delivered again is answered as it was, never inserted twice. */
  readonly insertsByCall = new Map<string, { args: string; result: Promise<Inserted> }>();
  /** The addresses the author wrote whole: asking for one sends nowhere anything they did not. */
  allowedAddresses!: Set<string>;
  /** The sites the author refused an image of in this request: none of theirs is asked about again. */
  readonly refusedHosts = new Set<string>();
  /** Each import by its call: a call delivered again is answered as it was, never downloaded twice. */
  readonly imagesByCall = new Map<string, { args: string; result: Promise<ImageImport> }>();
  /** Set when the author kept a library file whose uses this run had already removed (#2838): the run ends, rolled back. */
  keptAsset: string | null = null;
  /** What the author chose for each library file in use that the run asked to delete (#2838). */
  readonly assetRemovals = new Map<string, AssetRemovalChoice>();
  /** Each design state inspect_variation has read this run (#5178), by its ref: read once, however many reads it serves. */
  readonly stateDocs = new Map<string, ReturnType<NonNullable<RunSession['designStateDocs']>>>();
  host!: ToolHost;
  /** The next tier's adapter, opened before anything is undone, so a tier that cannot be opened leaves the attempt as it is. */
  nextAdapter: OpenedAdapter | null | undefined;
  /** Each motion check's answer by component and project revision: a repair that changed nothing is not loaded again. */
  readonly motionChecked = new Map<string, ReturnType<typeof motionFindings>>();
  /** Each rebuild check's answer by component and project revision: a repair that changed nothing is not shown again. */
  readonly rebuildChecked = new Map<string, { problems: string[]; row: ChatCheck; unchecked?: string }>();
  /** The earlier conversation before the server first refused this run's first request as too long. */
  beforeRefusals: { replayFrom: number; summary: EarlierSummary | null } | null = null;

  constructor(
    readonly owner: AttemptOwner,
    readonly deps: OrchestratorDeps,
    input: AttemptInput,
    readonly ctl: AttemptControl
  ) {
    const { run, userMsg, msg } = input;
    this.run = run;
    this.userMsg = userMsg;
    this.msg = msg;
    this.earlier = input.earlier;
    this.summary = input.summary;
    this.start = input.start;
    this.request = input.request;
    this.requestTask = input.requestTask;
    this.attachedCopy = readCopiedComponent(userMsg.context?.copiedComponent) ?? null;
    this.runId = run.id;
    this.signal = run.abort.signal;
    this.work = AbortSignal.any([run.abort.signal, run.keep.signal]);
    this.runHost = run.host;
    this.session = run.host.session;
    this.activities = msg.activities!;
    this.ask = run.mode === 'ask';
    this.drafts = {
      rejected: [...(ctl.carried?.sourceDrafts ?? [])],
      applied: [],
      reverted: false,
      lost: [...(ctl.carried?.lost ?? [])]
    };
    this.carriedDrafts = new Set((ctl.carried?.sourceDrafts ?? []).map((d) => d.path));
    this.opened = new Set(ctl.carried?.opened ?? []);
    this.applyKey = ctl.carried ? `${run.id}:${ctl.carried.to.tier}` : run.id;
    this.perf = deps.perf?.on ? deps.perf : null;
    this.endRun = this.perf ? this.perf.span('ai.run', { mode: run.mode }) : NO_SPAN;
  }

  /** The author stopped the run and keeps what it finished (#6943), and has not asked to undo it since. */
  get keepAsked(): boolean {
    return this.run.keep.signal.aborted && !this.run.abort.signal.aborted;
  }
}
