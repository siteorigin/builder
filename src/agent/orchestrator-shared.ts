import type { FrontierLevel } from './frontier-consult';
import type { EarlierSummary } from '@shared/earlier-summary';
import type { DesignDiffResult, DesignStateDocs, DesignSwatches } from '@shared/design-diff';
import type { PaletteScheme } from '@shared/color-scheme';
import {
  type SavedComponent,
  type SavedInsertPlace,
  type SavedInsertResult,
  type SaveToLibraryResult,
  type AiEvent,
  type ChatMessage,
  type ChatMode,
  type Conversation,
  type ConversationCheckout,
  type ConversationDesignState,
  type DescribeImageResult,
  type InspectLayoutOptions,
  type ProviderId,
  type RunStatus,
  type RestoreVersionResult,
  type TokenUsage,
  type VersionReview,
  type VersionsInfo
} from '@shared/api';
import { type EditOperation, type ToolError, type ToolErrorCode } from '@shared/ops';
import type { CollectionWriteGrant } from '@shared/collection-grant';
import type { SourceConnectGrant, SourceRemoveGrant, SourceWriteGrant } from '@shared/sources';
import { type SourceToolHost } from './source-tools';
import type { EndpointToolHost } from './endpoint-tools';
import type { HelpLibrary } from './help-tools';
import type { EditorLocale } from '@shared/i18n/locales';
import { type ShopifyToolHost } from './shopify-tools';
import type { AssetRecord, ElementRef, ProjectState } from '@shared/types';
import type { FontsourceListing, LibraryFontRef } from '@catalogue/font-library';
import { type LiveNote, type NoteChange } from '@shared/live/notes';
import type { PerformanceStatus } from '@shared/performance';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import type { PreviewControlResult, PreviewControlSettings } from '@shared/preview-control';
import { type TurnHistory } from '@shared/turns';
import { type Diagnostic } from '@pipeline/validate';
import type { AgentModelAdapter } from './types';
import type { Route, RouteOptions } from './routing';
import type { ToolRouter } from './tool-router';
import type { RunLane } from './run-scheduler';
import type { BriefWriteGrant } from '@shared/brief';
import type { StartupBrief } from '@shared/startup-brief';
import type { TaskWriteGrant } from '@shared/tasks';
import type { ShopifyWriteGrant } from '@shared/shopify-setup';
import type { AuthorWriteGrant } from '@shared/authors';
import { type ReviewEditionManifest, type ReviewEditionResult, type ReviewWidth } from '@shared/review-edition';
import { type RemoteImageRequest } from './tools';
import { type WebPageHost } from './web-page-tool';
import type { MotionAt, MotionCheckResult } from '@shared/motion-check';
import { type FormRoutingGrant } from '@engine/form-routing';
import { type ChatRecord, type ChatRecorder } from './learning';
import type { TeacherTarget } from './teacher';
import type { ASTRA } from '@shared/frontier-endpoint';
import type { TeacherEndpointId } from '@shared/teacher-endpoints';
import type { WebsitePageResult } from '@shared/website-design';
import { type Recipient } from '@shared/turn-model';

/**
 * Budgets for one run. They are sized for building a whole multi-page site in one request; a run that
 * reaches one with valid work keeps that work and ends partial (see stopAtLimit) so the user can say "continue".
 */

/** The summary of a run that stopped on a repeated failure: it points to the steps when a step says what went wrong. */
export function repeatedFailureSummary(detail: string | undefined): string {
  return detail
    ? 'Stopped because the same step failed twice. The details are in the steps.'
    : 'Stopped because the same step failed twice.';
}

/**
 * What the author reads for a failed step with no wording of its own (#6941): what kind of problem it was, from its code,
 * never the model's message (#1975). `change`: the step was a change. `allOrNothing`: one that is made in a single write
 * or refused whole, so a refusal can say that none of it landed.
 */
export function plainFailure(code: ToolErrorCode, change = false, allOrNothing = false): string {
  const said = PLAIN_FAILURES[code](change);
  return change && allOrNothing && !SAYS_WHAT_LANDED.has(code) ? `${said} None of it was applied.` : said;
}

const PLAIN_FAILURES: Record<ToolErrorCode, (change: boolean) => string> = {
  INVALID_ARGUMENT: (change) =>
    change
      ? 'The assistant sent this change in a form that could not be used.'
      : 'The assistant asked for this in a form that could not be used.',
  STALE_REVISION: () => 'The site changed in the meantime, so this was not applied.',
  SCOPE_MISMATCH: (change) => (change ? 'This went beyond what the request may change.' : 'This went beyond what the request may look at.'),
  PATH_DENIED: () => 'This needed a file the request may not use.',
  VALIDATION_FAILED: (change) => (change ? 'The change did not pass the site’s checks.' : 'This did not pass the site’s checks.'),
  CONFLICT: () => 'This could not go ahead as things stood.',
  CANCELLED: () => 'This was canceled.',
  BUSY: () => 'Something this step needed was busy at the time.',
  ONE_CHANGE_PER_TURN: () => 'Another change was being made at the same time, so this one waited.',
  UPDATE_HELD: () => 'This needs a theme update the project cannot take yet.',
  SAVE_FAILED: () => 'The change could not be saved to the project folder.'
};

/** Codes whose wording already says what came of the change, or for which no more can be said for sure. */
const SAYS_WHAT_LANDED = new Set<ToolErrorCode>(['STALE_REVISION', 'CANCELLED', 'SAVE_FAILED']);

/**
 * The changes made in one write of their operations, or refused whole before anything lands (#6941). A tool that writes
 * anything first (a font it adds, one of several files) says so in its own wording when the rest is refused.
 */
/**
 * The changes whose target is not all in what they send (#6941): the request's pinned selection, or the section last read.
 * The same words aim elsewhere once the request's reach widens or another section is read.
 */
export const IMPLICIT_TARGET = new Set([
  'set_selected_style',
  'set_selected_text',
  'update_selected_props',
  'edit_selected_list',
  'edit_selected_table',
  'style_selected_element',
  'edit_section',
  'add_section',
  'move_section'
]);

export const ALL_OR_NOTHING = new Set([
  'apply_operations',
  'set_selected_style',
  'set_selected_text',
  'update_selected_props',
  'edit_selected_list',
  'edit_selected_table',
  'style_selected_element',
  'edit_section',
  'add_section',
  'move_section',
  'upsert_page_with_sections'
]);

/** The temporary provider errors a run asks again after. */
export type ProviderRetryCode = 'rate_limit' | 'overloaded' | 'network';

/** What a provider retry's step says once asking again worked (#6941): the problem is over, so its error is not repeated. */
export function providerRecovered(code: ProviderRetryCode): string {
  return code === 'network' ? 'The connection to the provider came back.' : 'The provider was busy for a moment, then answered.';
}

export const LIMITS = {
  modelTurns: 50,
  toolCalls: 100,
  repairPasses: 2,
  activeMs: 10 * 60_000,
  /** A model on the user's own computer can spend minutes reading each long prompt before it answers. */
  localActiveMs: 30 * 60_000,
  /**
   * The least time the application's own preview check of a run stopped at a budget gets, whatever is left of the
   * run's time: the model is done, but what it kept is still checked in the preview before it is kept.
   */
  finalCheckMs: 60_000,
  repeatedFailures: 2,
  deviceWriteFailures: 3,
  /** How many times a question may ask again for a read it already has before it is told to answer (#2858). */
  repeatedReads: 2,
  providerRetries: 3,
  truncationRetries: 2
};

/** The longest a run waits before asking a provider again after a rate limit or an overload. */
export const RETRY_WAIT_CAP_MS = 20_000;

/** How many places in components that are not reusable yet the result card names; the rest are counted. */
export const REUSABILITY_CHECKS = 5;

/**
 * What the author typed as their answer to a question, or null when they chose what it offered (the model's words, or a
 * picture's name), or the app itself asked it. A stored question that cannot be read has none.
 */
export const typedAnswer = (q: NonNullable<ChatMessage['questions']>[number] | null | undefined): string | null =>
  q &&
  typeof q.answered === 'string' &&
  Array.isArray(q.choices) &&
  !q.choices.includes(q.answered) &&
  !q.answeredAssetId &&
  !q.formRouting &&
  !q.own
    ? q.answered
    : null;

/** Tools that ask the user a question and wait for the answer. */
export const QUESTION_TOOLS = new Set(['request_clarification', 'request_wider_scope']);
/**
 * Reads of the project, the catalogue, images and the live preview: none changes anything or asks the author, so the
 * ones a response asks for one after another run together (#976), each still reported in its turn.
 */
export const OVERLAPPING_TOOLS = new Set([
  'read_attached_file',
  'read_project',
  'read_page',
  'read_layout',
  'read_component',
  'read_source',
  'inspect_element',
  'search_components',
  'search_assets',
  'search_site_content',
  'list_collection_entries',
  'read_collection_entry',
  'read_site_authors',
  'audit_seo',
  'audit_performance',
  'locate_field',
  'inspect_layout'
]);
export type RunUsage = TokenUsage & { turns: Array<TokenUsage | null> };

/**
 * A run's tokens with one more answered model turn's: the totals, and the turn in order, null when the provider did not
 * report it, so each keeps its place. A cache figure is counted once any turn reports one; the turns that did not say
 * add nothing to it.
 */
export function addUsage(run: RunUsage, turn: TokenUsage | null | undefined): RunUsage {
  if (!turn) return { ...run, turns: [...run.turns, null] };
  const sum = (k: 'cachedInputTokens' | 'cacheWriteTokens' | 'reasoningTokens') =>
    run[k] === undefined && turn[k] === undefined ? {} : { [k]: (run[k] ?? 0) + (turn[k] ?? 0) };
  return {
    inputTokens: run.inputTokens + turn.inputTokens,
    outputTokens: run.outputTokens + turn.outputTokens,
    ...sum('cachedInputTokens'),
    ...sum('cacheWriteTokens'),
    ...sum('reasoningTokens'),
    turns: [...run.turns, { ...turn }]
  };
}

/** Wait, but wake as soon as the run is stopped. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** How a code component reaches the site's endpoints, as the strict code check allows it (#2830). */
const CALLED_FROM_CODE =
  "A code component calls one from the browser with fetch and its fixed address written in place through resolve, which adds the sub-path the site may be published under: import { resolve } from '$app/paths', then fetch(resolve('/api/interest'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), redirect: 'error' }) inside an event handler, onMount or $effect. A GET that sends values passes them in the query, encoded where it is written: fetch(resolve('/api/shopify/product') + '?' + new URLSearchParams({ handle }), { redirect: 'error' }), or `?handle=${encodeURIComponent(handle)}` after the written path. The code check refuses any other request, an address held in a variable or with its path built at run time, a query value not encoded in place, and options without redirect: 'error'. A form that sends to one says so, as <form method=\"post\" action={resolve('/api/interest')} data-project-endpoint onsubmit={send}>, whose send calls e.preventDefault() and then fetch before awaiting anything else (or the browser posts the form as well, and a live test misses the send): the editor's preview answers a form's sends with a practice reply, and sends a real one to the endpoint only when the author tests that form live.";

/**
 * What a run with the endpoint tools is told of the site's own API endpoints (#1974): `writes`, whether it may change
 * them; `node`, whether the site is built as a Node.js server, which runs them for visitors.
 */
export function endpointGuidance(writes: boolean, node: boolean): string {
  const deploy = node
    ? 'The site is set to Site with server, which runs them for visitors once published or exported as a Node.js server.'
    : 'The site is set to Static site: Publish to web publishes a site whose endpoint answers each request differently with a server by itself, but exporting it as a Node.js server needs Site with server (deployTarget "node"), or the export stops.';
  if (!writes)
    return `The site's own server code under /api/ (src/routes/api/**/+server.ts or .js) can be listed and read (list_endpoints, read_endpoint). ${CALLED_FROM_CODE} ${deploy}`;
  return `The site's own server code under /api/ (src/routes/api/**/+server.ts or .js): list_endpoints, read_endpoint, create_endpoint, update_endpoint, delete_endpoint (only when the author asks to remove one), declare_endpoint_variables, test_endpoint. Once their names are declared, read each variable by a named import of its own name, as import { CRM_KEY } from "$app/env/private" (there is no env object there); a public variable (its name starts with PUBLIC_, its value sent to every visitor's browser, never a secret) is read the same way from "$app/env/public", by a component too; never write a secret into code: the author types values in Site settings > Deployment and API endpoints > API endpoints. The author allows each save, deletion and test request in the app's words. ${CALLED_FROM_CODE} ${deploy}`;
}

/**
 * A fork's design state as it was asked for (#5168, main/project/session-branches.ts): held by the session, from any
 * sweep, until the fork is recorded or given up. `enrolled`: the head the fork made its parent a branch at, if it did.
 */
export interface ForkStart {
  ref: string;
  enrolled: string | null;
  /** How many designs had been put on the site as it started (#5170). */
  checkouts: number;
}

/** A request going on in this opening, by its conversation and that conversation's name (RunSession.checkoutBranch). */
export type RunningConversation = { id: string; title: string | null };

export interface RunSession {
  dir: string;
  state: ProjectState;
  revision: number;
  /** Set while the project is open for inspection only: chat is readable and nothing is stored. */
  readOnly?: { reason: string; canUnlock?: boolean } | null;
  local(...parts: string[]): string;
  /** `conversationId`: the conversation the request was made in (#5168), whose branch its committed changes move. */
  beginRun(runId: string, conversationId?: string | null, designs?: number): Promise<string | null>;
  /**
   * Conversation branches' design states (#5168, main/project/session-branches.ts). Optional: a session that keeps none
   * (a test's) forks, deletes and runs as before.
   */
  ownBranch?(id: string | null): Promise<void>;
  /** The conversation whose branch the author's saves belong to now (main/project/session-branches.ts branchNow). */
  branchNow?(): string | null;
  /**
   * Conversation `id` is opened (#5170): the site takes the design its own changes left it with, when it can, and the
   * author's saves are its branch's from then (main/project/session-branches.ts checkoutBranch). `current`: whether the
   * open is still the one wanted, asked as its turn comes; null when it no longer was, and nothing was done.
   */
  checkoutBranch?(
    id: string,
    ask: {
      title: string;
      running: RunningConversation | null | (() => RunningConversation | null);
      drafting?: () => boolean;
      unknownOwner?: boolean;
      adopt?: boolean;
      current?: () => boolean;
      keepSite?: boolean;
      keepSaves?: string;
      reading?: boolean;
      sentWith?: number;
    }
  ): Promise<ConversationCheckout | null>;
  /**
   * The project opens with conversation `id` shown, picked without being asked for (#5170): the author's saves go to
   * the branch whose design the site holds, else to `id`'s. Which conversation that is, and whether the site is its
   * design (`exact`).
   */
  settleBranch?(id: string): Promise<{ owner: string; exact: boolean }>;
  /**
   * Conversation `id` took the site for a request that was not sent after all (#5170): the site goes back to the
   * conversation it was taken from, unless it has changed hands since.
   */
  giveBack?(id: string): Promise<void>;
  /** How many times another conversation's design has been put on the site (#5170). */
  readonly checkouts?: number;
  noteTurnState?(runId: string, conversationId?: string): Promise<void>;
  forkStart?(parentId: string): Promise<ForkStart>;
  forkRecord?(
    start: ForkStart,
    parentId: string,
    childId: string,
    turn: { runId?: string } | null,
    parentRunId: string | null,
    requireDesign?: boolean
  ): Promise<ConversationDesignState>;
  /** Which of chat turns `runIds` still have their design kept, for a fork to start from (#5173). */
  keptTurnDesigns?(runIds: readonly string[]): Promise<Set<string>>;
  forkAbandon?(start: ForkStart, parentId: string, childId: string | null): Promise<void>;
  dropBranches?(ids: string[] | null): Promise<void>;
  /**
   * Of conversations `ids` (all, for null), those whose own design deleting them would lose (#5429, main/project/
   * session-branches.ts designsLost): off the site, and no branch left has it as its head.
   */
  designsLost?(ids: string[] | null): Promise<string[]>;
  /**
   * The design variations of conversation `parentId` start from (#5176, main/project/session-branches.ts
   * variationSeed), as its reply `runId` that says so is added: held until let go of (unpinDesign) or given up
   * (forkAbandon).
   */
  variationSeed?(parentId: string, runId: string): Promise<ForkStart>;
  /**
   * The design a reply's design directions branch from (#5179, main/project/session-branches.ts directionSeed): the one
   * a direction branched from it before (`sibling`) started from, while kept; else the conversation's design now for its
   * latest reply, else the design that reply's turn (`runId`) left. Held until let go of (unpinDesign) or given up
   * (forkAbandon).
   */
  directionSeed?(parentId: string, reply: { runId?: string; latest: boolean; sibling?: string }): Promise<ForkStart>;
  /** Whether a reply in conversation `id` could branch design directions now: they are offered only then (#5179). */
  directionsReady?(id: string): boolean;
  /** Let go of a design held from sweeps (a variations' seed once each variation is forked from it, #5176). */
  unpinDesign?(pin: ForkStart): void;
  /** The head of conversation `id`'s branch, or null when it has no design of its own (#5168). */
  branchHead?(id: string): string | null;
  /** What conversation `id`'s row shows of its branch's design at a glance (#5171), or null when it can't be compared. */
  branchDesignSwatches?(id: string): Promise<DesignSwatches | null>;
  /** The comparison of conversation `id`'s branch, head with base (#5174), or null when it has no design state of its own. */
  branchDesignDiff?(id: string): Promise<DesignDiffResult | null>;
  /** The design state conversation `id`'s branch is at now (#5178), or null when it has none of its own. */
  branchDesignHead?(id: string): Promise<string | null>;
  /** The documents design state `ref` holds (#5178), for inspect_variation, or why they can't be read. */
  designStateDocs?(
    ref: string
  ): Promise<{ ok: true; docs: DesignStateDocs } | { ok: false; unavailable: 'state-missing' | 'state-unreadable' }>;
  /**
   * `guest`: the live-session guest the run was for (#769), named on its History step, and their admission. `stillWanted`: asked last
   * before the run is decided; false throws a cancellation with the run still open, for it to be rolled back.
   */
  completeRun(label: string, guest?: { name: string; grant: string }, stillWanted?: () => boolean, notes?: NoteChange[]): Promise<boolean>;
  /**
   * `kept`: project files the run wrote besides its documents (#1974) that changed outside it since, left as they are.
   * `restart`: take a fresh checkpoint for a handed-off attempt in the same step, once everything is restored (#3866).
   * `wanted`: asked as it is about to start; when it says no, nothing is undone and `calledOff` says so (#6943).
   */
  abortRun(
    restart?: string,
    wanted?: () => boolean
  ): Promise<{ restored: boolean; conflict?: string; kept?: string[]; restarted?: true; calledOff?: true }>;
  /** Keep a source the run wrote or tried to write in the recovery folder; its project-relative path, or null. */
  keepSourceDraft(runId: string, definitionId: string, source: string, kind: 'rejected' | 'applied'): Promise<string | null>;
  /** Let go of the kept sources of patches that landed, once the run that made them is kept. */
  discardAppliedDrafts(runId: string, paths: string[]): Promise<void>;
  runChanged(): boolean;
  /** The project the active run's checkpoint holds: where it started, with what the author saved during it (#2838). */
  runStartState?(): ProjectState | null;
  /** The text each part of a code component's code shows, by part (main/codecheck.ts codePartTexts); null when it cannot be read. */
  codePartTexts?(source: string): Promise<Record<string, { paths: string[]; keep: string[]; perItem: string[]; parts: string[] }> | null>;
  /** `collectionWrite`: the post tool's grant for this one batch, never the model's (see shared/collection-grant). */
  /**
   * `formRouting`: the grant `grantFormRouting` gave, once the user allowed a batch that changes where a form sends
   * (engine/form-routing). `guard`: asked as the batch's turn comes and just before it is saved, with the project as it
   * would leave it (CommitOptions).
   */
  apply(
    batch: { operations: EditOperation[]; expectedRevision?: number },
    opts: {
      label: string;
      source: 'ai';
      runId: string;
      history: boolean;
      idempotencyKey?: string;
      collectionWrite?: CollectionWriteGrant;
      sourceWrite?: SourceWriteGrant;
      sourceConnect?: SourceConnectGrant;
      sourceRemove?: SourceRemoveGrant;
      briefWrite?: BriefWriteGrant;
      taskWrite?: TaskWriteGrant;
      shopifyWrite?: ShopifyWriteGrant;
      authorWrite?: AuthorWriteGrant;
      formRouting?: FormRoutingGrant;
      guard?: (next: ProjectState | null) => ToolError | null;
    }
  ): Promise<{ ok: boolean; revision: number; results?: unknown[]; error?: ToolError }>;
  /** The main process's single-use grant for a form routing review the user allowed when the app asked; null when it no longer holds. */
  grantFormRouting(reviewId: string): FormRoutingGrant | null;
  diagnostics(): Diagnostic[];
  undoGroup(runId: string): Promise<{ ok: boolean; error?: { message: string }; kept?: string[] }>;
  /**
   * Undo or redo `steps` History entries for the run, which the author asked for (#1405): the toolbar's step, the
   * author's own. Only a run that has changed nothing can, once; the run goes on from where the step leaves the project (#2012).
   */
  stepHistoryForRun?(
    runId: string,
    direction: 'undo' | 'redo',
    steps: number
  ): Promise<{ ok: boolean; revision: number; label?: string; error?: ToolError }>;
  /** Save a named version for the run, which the author asked for (#1406): only while the run has changed nothing. */
  saveVersionForRun?(
    runId: string,
    name: string,
    stopped?: () => boolean
  ): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }>;
  /**
   * completeRun, then save each of `names` as a version of the site as the run left it, in the same turn of the queue
   * (#1947): only once the run is committed (`committed`). `stopped`: stopped after the commit, a version not saved yet is not.
   */
  completeRunWithVersions?(
    label: string,
    names: string[],
    stillWanted?: () => boolean,
    stopped?: () => boolean,
    notes?: NoteChange[]
  ): Promise<{ committed: boolean; versions: Array<{ name: string; ok: boolean; message?: string; id?: string; missing?: string[] }> }>;
  /** The project's saved versions, newest first (#1947). */
  versionsInfo?(): VersionsInfo;
  /** What restoring saved version `id` would change in the project now (#1947). Changes nothing. */
  reviewVersion?(id: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }>;
  /**
   * Restore saved version `id` for the run, which the author confirmed (#1947), as History does: only while the run has
   * changed nothing and the project is at `revision`, where the run started; once it has, the run holds nothing.
   */
  restoreVersionForRun?(
    runId: string,
    id: string,
    revision: number,
    reviewed: { files: string[]; replaced: string[]; others?: string[] },
    stopped?: () => boolean
  ): Promise<RestoreVersionResult>;
  /** `undoLabel` and `redoLabel`: what Undo and Redo would step now, as History names it. */
  historyInfo(): TurnHistory & { undoLabel?: string; redoLabel?: string };
}

/**
 * The author's personal component library (#1970), as the main process lets a request on the project open now reach
 * it: listed for the project as `state` has it, a project component saved, and a saved component inserted at `place`
 * on `revision` as one of run `runId`'s own changes (`signal`: aborted when the run is stopped, which also closes the
 * question about code), asking the author first about any code it brings. A refused insert says why: `gone` (the list
 * is out of date), `stale` (the project moved on) or `rejected` (the place or the package was refused).
 */
export interface AgentLibrary {
  list(state: ProjectState): Promise<SavedComponent[]>;
  save(definitionId: string, stillWanted: () => boolean): Promise<SaveToLibraryResult>;
  insert(
    runId: string,
    id: string,
    digest: string,
    place: SavedInsertPlace,
    revision: number,
    signal: AbortSignal
  ): Promise<SavedInsertResult & { stale?: boolean; rejected?: boolean; ops?: EditOperation[]; results?: unknown[] }>;
}

/**
 * The font library, as the main process lets a request on the project open now add a family to it: one the app ships
 * (#2284), or any on Fontsource (#5569). `add` lands its files and licence as one of run `runId`'s own changes, as the
 * font picker adds them (`signal`: aborted when the run is stopped, which stops a download too). The answer names the
 * family as the project has it, which may be the name the author gave matching files, and what a static family arrived
 * without (`note`). `fontsource` is Fontsource's list of families, fetched once a session, for finding a family by the
 * name the model gives: never sent to the model, and `message` says why it could not be had.
 */
export interface AgentFontLibrary {
  add(
    runId: string,
    ref: LibraryFontRef,
    signal: AbortSignal
  ): Promise<{ ok: boolean; family?: string; stack?: string; message?: string; note?: string; ops?: EditOperation[] }>;
  fontsource(signal: AbortSignal): Promise<{ ok: true; families: FontsourceListing[] } | { ok: false; message: string }>;
}

/**
 * The asset library, as the main process lets a request on the project open now add a picture from the web to it (#3272):
 * `problem` says why an address is never asked for, before the author is asked about it; `add` downloads and imports one
 * as one of run `runId`'s own changes (`signal`: aborted when the run is stopped). `message` is a reason, as "it is …".
 */
export interface AgentImages {
  problem(url: string): string | null;
  add(
    runId: string,
    image: RemoteImageRequest,
    signal: AbortSignal
  ): Promise<{ ok: true; asset: AssetRecord; existing: boolean; ops: EditOperation[] } | { ok: false; message: string }>;
}

/** An adapter ready for a request, and where it sends. */
export interface OpenedAdapter {
  adapter: AgentModelAdapter;
  model: string;
  provider: ProviderId;
  auto?: boolean;
  onDevice?: Recipient['onDevice'];
  /** Local only: the server it sends to (`localServerKey`). */
  localServer?: string;
  /** Opened for the launch's teacher (#4919, teacher.ts): the open model that teaches, and its host. */
  teacher?: TeacherEndpointId;
}

/** Bound to this editor model and one saved key, both rechecked just before a confirmed send. */
export interface DeviceAdviser {
  available(): Promise<boolean>;
  open(signal: AbortSignal): Promise<{ adapter: AgentModelAdapter; provider: 'openai'; model: typeof ASTRA.model } | { error: string }>;
}

export interface OrchestratorDeps {
  /** Starts a timing span (src/main/perf.ts) while timing marks are on; absent otherwise. */
  perfSpan?: (name: string) => () => void;
  session(): RunSession | null;
  /**
   * `signal` ends anything the factory asks a server while preparing, such as reading a local model's window. `repair`
   * says where an error that stops the request before it starts is fixed. `auto`: Settings named no local model, so
   * `model` is the one the server offered first. `want`: the model the conversation chose (#3393), sent to instead of the
   * default model in Settings; without one (a guest's request, a code fix) the default is used.
   */
  adapter(signal?: AbortSignal, want?: Recipient | null): Promise<OpenedAdapter | { error: string; repair?: 'settings' | 'key' }>;
  /**
   * The tiers automatic routing may send a request to now (#3866), each as the recipient `adapter` opens it with. Absent:
   * no routing, and a chat that asks for it sends to its own model.
   */
  routes?(): Promise<RouteOptions>;
  /**
   * The pre-turn tool router (#5501, tool-router.ts): asked once, before a focused run's first step on a native model,
   * which of the groups request_tools offers to open with that step. Absent: the first step's tools are chosen as ever.
   */
  routeToolGroups?: ToolRouter;
  /**
   * The model a request that names none goes to (a collaborator's, or one sent with no model chosen), as Settings name
   * it now (#5169): bound when the request is admitted, so one that waits its turn still goes there, or sends nothing,
   * and is scheduled on the right model. Absent: the default model is read as the request starts.
   */
  defaultRecipient?(): Promise<Recipient | null>;
  /**
   * Teacher mode (#4919, teacher.ts): the recipient every author request in this launch goes to, the open model that
   * teaches, whatever model the conversation or Settings name, never routed or handed on; or an error that refuses every
   * request (teacher mode was asked for and could not start). Absent or null: requests go as ever.
   */
  teacher?(): Recipient | { error: string } | null;
  /**
   * The project's files as it stores them (main/project/documents.ts stateToDocs), by project path: what
   * consult_frontier sends with a question (frontier-consult.ts). Absent: no file can be sent.
   */
  projectFiles?(state: ProjectState): ReadonlyMap<string, string>;
  /** An installed editor model may propose a design question for review. Independent of teaching and routing. */
  deviceAdviser?(device: OpenedAdapter): Promise<DeviceAdviser | null>;
  /**
   * Teacher mode with frontier access (frontier-consult.ts): the designated adviser in
   * this launch's runs, opened for one question (`signal` ends the opening), or why it cannot be. Absent: the launch
   * records no runs with frontier access.
   */
  consultant?(
    signal: AbortSignal
  ): Promise<
    | { adapter: AgentModelAdapter; provider: 'local'; model: string; standIn: TeacherEndpointId }
    | { adapter: AgentModelAdapter; provider: 'openai'; model: typeof ASTRA.model; standIn?: never }
    | { error: string }
  >;
  /**
   * Whether a script drives this launch (the test driver, headless): its composer's model is a stand-in no one reads,
   * so a teacher launch takes a local server named there as the stand-in it is rather than as a promise to an author.
   */
  automated?: boolean;
  /**
   * The share of the context window, in percent, at which an author's request compacts its conversation before its
   * first step goes (#4543), as Settings has it: 'off' or absent, never; null, nothing chosen, which compacts a small
   * window at its default (autoCompactAt, #5306).
   */
  autoCompact?(): Promise<number | 'off' | null>;
  emit(e: AiEvent): void;
  /**
   * The host a request admitted in `session` works on (RunHost, #5167), bound once as it is admitted: null turns the
   * request away. Without it, a run's host is `session` with the tools below.
   */
  host?(session: RunSession): RunHost | null;
  /**
   * The host a variation's request in conversation `conversationId` of `session`'s project works on (#5176): a draft of
   * that conversation's branch head, never the open site, with its own isolated preview, and how to let go of them both
   * once the request has ended. Without it, no request runs on a draft.
   */
  variation?(session: RunSession, conversationId: string): Promise<{ host: RunHost; dispose(): Promise<void> } | { error: string }>;
  /** Without `host`: the run's project compiled. None: no build problems are found. */
  compileAll?(): Promise<Diagnostic[]>;
  /**
   * Without `host`: a page measured. `targets`: measure only these elements of the page and what is inside them;
   * `focus`: list only the findings on these elements (validate_project narrowed to them). None: nothing is measured.
   */
  inspectLayout?(pageId: string, width: number, opts?: InspectLayoutOptions): Promise<unknown>;
  /** Change the editor window's preview controls (set_preview, #1405), ended with `signal`; without it the tool is not offered. */
  controlPreview?(settings: PreviewControlSettings, signal?: AbortSignal): Promise<PreviewControlResult>;
  /** Problems with the project's files on disk (image files missing from the project folder), looked for again, for validate_project. */
  fileDiagnostics?(): Promise<Diagnostic[]>;
  /** Starter contact values deliberately kept by the author in this workspace. */
  keptSampleContacts?(): readonly string[];
  /** What the last website export measured of each page's first visit (#1488), for audit_performance; without it the tool says nothing is measured. */
  performance?(): PerformanceStatus | null;
  /** Show and measure a component in isolated previews (see inspect_component); without it the tool says it cannot run. */
  inspectComponent?(steps: ComponentPreviewStep[], signal?: AbortSignal, scheme?: PaletteScheme): Promise<ComponentPreviewResult[]>;
  /**
   * Load a page of the preview with motion welcome and with reduced motion, and say whether the content of the
   * placements `targets` shows in each once its motion settles (#3512), ended with `signal`. Without it, a run that
   * changes a code component's source makes no such check.
   */
  checkMotion?(at: MotionAt, signal: AbortSignal): Promise<MotionCheckResult>;
  /**
   * Open a public website's page in a hidden window and read its design, with a picture of it when `picture` is set
   * (inspect_website, #3273), ended with `signal`. Without it the tool is never offered.
   */
  inspectWebsite?(url: string, opts: { signal?: AbortSignal; picture: boolean }): Promise<WebsitePageResult>;
  /**
   * Where a library picture would go to be described now (#4267), for a run whose chat goes to `chat` (its provider,
   * model and local server), in words the prompts give the model, or null when no image describer is available: nothing
   * is sent to find out. A picture goes only where the chat itself goes. With describeImage, describe_image is offered.
   */
  describer?(chat: { provider: ProviderId; model: string; localServer?: string | null }): Promise<string | null>;
  /**
   * Describe a library picture of `session`'s project for its alt text with the image describer (#4262), ended with
   * `signal`: a small copy goes to the describer's model, never the chat's. It changes nothing. `disclosed` is where
   * the run told the model a picture goes (from `describer`): a describer that would send it anywhere else now refuses.
   */
  describeImage?(
    session: RunSession,
    request: { assetId: string; pageId?: string; collectionId?: string; entryId?: string },
    signal: AbortSignal,
    disclosed: string
  ): Promise<DescribeImageResult>;
  /**
   * The open project's external sources as the source tools read, test, connect and sync them (#680, #1964), ended
   * with `signal`; a sync lands as a change of run `runId`, and all that changes nothing ends with `reads` (#6943).
   * Without it the tools say they cannot run.
   */
  sources?(signal: AbortSignal, runId: string, reads: AbortSignal): SourceToolHost;
  /**
   * The site's own API endpoints as the endpoint tools read, write and test them (#1974), for run `runId` in `session`
   * (the project it started in), ended with `signal`: null when that project is no longer open. Without it the tools
   * are never offered.
   */
  endpoints?(session: RunSession, runId: string, signal: AbortSignal): EndpointToolHost | null;
  /**
   * The site's Shopify store as the Shopify tools connect, read and install it (#3222), for run `runId` in `session`,
   * ended with `signal`, and what only reads the store with `reads` (#6943): null when that project is no longer open.
   * Without it the tools are never offered.
   */
  shopify?(session: RunSession, runId: string, signal: AbortSignal, reads: AbortSignal): ShopifyToolHost | null;
  /** One run's reads of the web pages its author names (#3270), ended with `signal`; without it the tool is never offered. */
  webPages?(signal: AbortSignal): WebPageHost;
  /**
   * Told whenever a request is admitted, starts or ends (#5169): `busy` while any is admitted, waiting or going. Read
   * `editing` for whether one holds the project.
   */
  onBusyChange(busy: boolean): void;
  /** Whether code components may be created or edited (Developer mode). */
  codeEnabled?(): Promise<boolean>;
  /** Whether the computer is offline now, as the system says (#5178): no model over the network is asked meanwhile. */
  offline?(): boolean;
  /** The personal component library for the project open now (#1970), or null; without it no request reaches the library. */
  library?(): AgentLibrary | null;
  /** The font library for the project open now (#2284, #5569), or null; without it no request adds a family. */
  fontLibrary?(): AgentFontLibrary | null;
  /** The asset library of the project open now (#3272), or null; without it no request imports an image. */
  images?(): AgentImages | null;
  /** Timing spans for the benchmark (scripts/perf, the main process's `perf`); absent or off, they cost nothing. */
  perf?: AgentPerf;
  /** Learning mode's recorder (#1566), asked as each request is admitted: null or absent while it is off. */
  learning?: () => ChatRecorder | null;
  /**
   * The installed Studio Help (#5810), for a question about how to do something in the app: a run looks in it only once
   * its model calls search_builder_help or read_builder_help, so a request that never asks loads nothing. `locale` is the
   * editor's language, read then. Without it, read_builder_help answers the project's own topics alone.
   */
  help?: { library: HelpLibrary; locale: () => EditorLocale };
  /**
   * The startup brief (#5341) `session` keeps for the author's first request, taken: what is answered goes with that
   * request alone, and the project no longer keeps it. Null when it keeps none, or is no longer the open project.
   */
  takeStartupBrief?(session: RunSession): StartupBrief | null;
  /** The open project's client review editions, newest first (#1984); without it and captureReviewEdition, neither review tool is offered. */
  reviewEditions?(): Promise<ReviewEditionManifest[]>;
  /**
   * Capture a client review edition for run `runId` (#1984), once the run's changes are kept and while it still holds
   * the app: the export checks apply, except the one that waits for the AI to finish. `signal` (the run's Stop) stops it.
   */
  captureReviewEdition?(
    runId: string,
    request: { routes: string[]; widths: ReviewWidth[] },
    signal: AbortSignal
  ): Promise<ReviewEditionResult>;
  /**
   * The open project's pinned notes (#2000): read as they are now (null when they cannot be), and a note checked
   * against the project for the host, not kept (a run's notes are kept with its History step). Without it, no note
   * tool is offered.
   */
  notes?: {
    list(): Promise<LiveNote[] | null>;
    make(draft: { pageId: string; target: ElementRef | null; text: string }): LiveNote | string;
  };
}

/**
 * Where a run's steps reach its project and that project's preview (#5167): the session it was admitted in, and the
 * checks, previews and libraries that work on it. Bound once, as the run is admitted, so no step reads whichever project
 * is open by then. The live canvas's host is the open session with the editor's own preview, as before.
 */
export interface RunHost extends Pick<
  OrchestratorDeps,
  | 'controlPreview'
  | 'fileDiagnostics'
  | 'keptSampleContacts'
  | 'performance'
  | 'inspectComponent'
  | 'checkMotion'
  | 'describeImage'
  | 'sources'
  | 'endpoints'
  | 'shopify'
  | 'library'
  | 'fontLibrary'
  | 'images'
  | 'reviewEditions'
  | 'captureReviewEdition'
  | 'notes'
> {
  /** The project the run works on and saves its turn beside. */
  session: RunSession;
  compileAll(): Promise<Diagnostic[]>;
  inspectLayout(pageId: string, width: number, opts?: InspectLayoutOptions): Promise<unknown>;
}

/** The little of the main process's timing marks a run uses: a span, ended once with what was learned meanwhile. */
export interface AgentPerf {
  readonly on: boolean;
  span(
    name: string,
    attrs?: Record<string, string | number | boolean | null>
  ): (more?: Record<string, string | number | boolean | null>) => void;
}

export const NO_SPAN = () => {};

/**
 * A request the host's AI runs for a live-session collaborator (#769), on the host's computer with the host's provider.
 * Only the host's main process makes one. The run is held to what that collaborator could do by hand: it is an edit of
 * the page, selection or whole site it sent, or a question about the page or selection, which changes nothing (#1806),
 * with no code, no external sources and no project brief, and every batch an edit makes is checked as a collaborator's
 * edit would be (shared/live/capabilities.ts, engine/guest-edits.ts). It hears only that guest's earlier requests in
 * the conversation, never the host's own, and its turn and History step name the guest.
 */
export interface RunDelegation {
  /** The guest's name, as the host let it in: shown on its turn and its History step. */
  guestName: string;
  /** The admission the request came under: the conversation it hears is that admission's own turns. */
  grantId: string;
  /**
   * Asked once, synchronously, as the run is about to be installed: null takes it (the run is the guest's from here),
   * and a message refuses the request with nothing added to the conversation.
   */
  accept(runId: string): string | null;
  /** Asked before each of the run's batches lands and as it is saved: a message stops that batch. Null while allowed. */
  check(): string | null;
}

/** A History step's label for a request run for a guest. */
export const guestRunLabel = (label: string, guestName: string) => label.replace(/^AI\b/, `AI for ${guestName}`);

export interface ActiveRun {
  id: string;
  /**
   * What the author told the startup chat about the site (#5341), taken from the project as this request was admitted
   * (the first after it was made): background its request message carries, on every step and attempt of this run alone.
   */
  startupBrief?: StartupBrief;
  /** Its model is reached over the network (#5178), not served on this computer: an offline computer can't reach it. */
  remote?: boolean;
  /** Where its steps reach the project and its preview (RunHost), bound when it was admitted. */
  host: RunHost;
  /**
   * `draft`: an edit of a draft of its conversation's branch head (#5176, a variation), never the project: it holds a
   * variation's slot rather than the canvas (run-scheduler), and its host's session is the draft.
   */
  target?: 'draft';
  /** A draft's run: let go of its draft and the pages prepared of it (OrchestratorDeps.variation), once it has ended. */
  dispose?: () => Promise<void>;
  /**
   * Its turn's text as the editor was last sent it, so text that only grew is sent as the piece it gained (#974): each
   * run's own, so two runs' pieces never follow each other's text (#5167).
   */
  sentText: { id: string; text: string } | null;
  /** Settles once the run has ended: rolled back or kept, its turn's save queued, and the app told. */
  ended: Promise<void>;
  /**
   * Where the run left the conversation's replay once it compacted it (#4543): a later attempt (a routed handoff) starts
   * from there.
   */
  replay?: { summary: EarlierSummary | null; start: number };
  /**
   * The share of the window, in percent, past which its first request compacts the conversation, as Settings has it ('off':
   * never; null: the window's default, autoCompactAt); undefined once weighed.
   */
  compactAt?: number | 'off' | null;
  /** The collaborator the run is for (RunDelegation), or null for the author's own. */
  delegation: RunDelegation | null;
  /** ask: a read-only question, which never holds the project; edit: a request that may change it. */
  mode: ChatMode;
  /** Stop and undo: everything the run does ends, and its changes are rolled back. */
  abort: AbortController;
  /**
   * Stop and keep (#6943): what changes nothing (the model, reads, questions) ends at once, a change in hand lands, and
   * the run then ends as it would at a limit, what it finished checked and kept. `abort` can still follow it.
   */
  keep: AbortController;
  /**
   * A step that may change something has begun, so a Stop and keep may have something to keep. Before that, it ends the
   * run as any other Stop does.
   */
  acted: boolean;
  /** The author asked to stop it and keep what it finished, as its status says until it ends (RunState.keeping). */
  keeping?: boolean;
  status: RunStatus;
  /**
   * How long it had worked when it last paused (#6942), and, while it works, the time that work counts from: waiting its
   * turn or for the author's answer is not work, and nor is stopping. Kept by setStatus.
   */
  workedMs?: number;
  workingSince?: number;
  /** The question waiting for an answer; an answer or Stop takes it, so it is settled exactly once. */
  pendingQuestion: PendingQuestion | null;
  /**
   * The run takes messages the author sends into it (#4540): from when it is admitted until it starts to end. Closed
   * in the same tick as the run decides it is finishing, so a message is never taken that no step will hear; reopened
   * when a step starts after all.
   */
  steerable: boolean;
  /** What the author saved while the question just answered waited (PendingQuestion.edits), for its answer to say. */
  authorEdits: AuthorSave[];
  message: ChatMessage;
  /**
   * The conversation the run was filed in, as its events name it. Emptied when its project closes: a run may still
   * be ending then, and nothing it sends may show in the next opening's thread, not even the same one read again.
   */
  conversationId: string;
  /** The designs put on the site when it was sent (RunSession.checkouts, #5170): it starts only on that design. */
  designs?: number;
  /**
   * Sent while a request in another conversation held the site's design (#5170): its own conversation's design is put
   * on the site as it starts, and what it is about is checked again then, as for one that waited.
   */
  designLater?: boolean;
  /** The model has answered at least once: until then, the turn has not been handled by the model it names. */
  reached: boolean;
  /** The model the composer named for this message; a run that would go to another one sends nothing. */
  recipient: Recipient | null;
  /** The chat routes automatically (#3866): each attempt goes to the tier routing chose, never to `recipient`. */
  routed: boolean;
  /** Where the run's turn is saved when it ends, however it ends: taken when it was admitted (see RunTranscript). */
  transcript: RunTranscript;
  /**
   * Learning mode's record of the run's steps (#1566), filed under the conversation the run was admitted in (which
   * stays its own after the project closes and `conversationId` is emptied), each naming the run and any guest it is
   * for. Null while learning mode is off.
   */
  learn: ((record: ChatRecord) => void) | null;
  /**
   * Teacher mode (#4919, teacher.ts), as learning mode had it when the run was admitted: the student whose contract an
   * attempt on the launch's teacher is held to while it is recorded. Null otherwise.
   */
  teacher: TeacherTarget | null;
  /** Teacher mode: the note for the teacher alone, as learning mode had it when the run was admitted (withTeacherNote). */
  teacherNote?: string | null;
  /** Use the built-in private teacher workflow guide for this batch. */
  teacherRunbook?: boolean;
  /**
   * Teacher mode: the launch records runs with frontier access at this level (frontier-consult.ts),
   * as learning mode had it when the run was admitted.
   */
  teacherFrontier?: FrontierLevel;
  /** Local advice is opt-in for this send alone. All attempts share the count and a refusal closes it. */
  deviceAdvice?: { client: DeviceAdviser; level: FrontierLevel; component: boolean; questions: Set<string>; closed: boolean };
  /** Capturing the client review edition it asked for (#1984), its changes already kept: Stop then stops only the capture. */
  capturing?: boolean;
  /**
   * Started (#5169): it holds what it needs (the project for an edit, this computer's model for a local one) from then
   * until it has ended, whatever its status says. A request not started yet waits its turn, holding nothing.
   */
  dispatched: boolean;
  /** Where its model runs (run-scheduler), read when it was admitted. */
  lane: RunLane;
  /** When it was admitted, counted: the requests waiting go in this order, but for those on this computer's model. */
  seq: number;
  /** The IDs of its conversation's messages, its own turn last: what a local server's cache may keep for the next. */
  prefix: string[];
  /** While waiting: its place in line (RunState.position). */
  position?: number;
  /** It waited for its turn: what it is about is checked again as it starts. */
  waited?: boolean;
  /** An edit limited to an element when it was admitted: whether that was a part of it (see waitedTargetGone). */
  selected?: { part: boolean };
  /** Routed (#3866): the tier it goes to and where it may hand on, chosen when it was admitted. */
  route?: Route | null;
  /** Settles `ended`: once its turn's save is queued, however it ended. */
  finish?: () => void;
}

interface PendingQuestion {
  id: string;
  /** Full outbound data for a pending review only. Never part of the saved ChatMessage. */
  preview?: string;
  resolve: (answer: string) => void;
  /**
   * The author's held edits can be saved while it waits (#1281): a question the model asked. Never the app's own about
   * where forms send, whose grant is for the project as the author is shown it, which a save would move on.
   */
  saveable: boolean;
  /** Saves admitted while it waits that have not finished: its answer goes to the model once they have. */
  saving: Set<Promise<void>>;
  /** The edits saved while it waited. */
  edits: AuthorSave[];
}

/** An edit the author saved while a run waited for their answer (#1281), as Orchestrator.admitSave is told of it. */
export interface AuthorSave {
  /** What it changed, in the author's words, for the model. */
  summary: string;
  operations: EditOperation[];
  /** The project just before and just after it was saved. */
  before: ProjectState;
  after: ProjectState;
}

/**
 * The transcript a request was admitted into: the project opening, session and folder it was sent in, and the
 * conversation object holding its messages. The run saves there and nowhere else, whichever thread is open by then.
 */
export interface RunTranscript {
  opening: object;
  session: RunSession;
  dir: string;
  conv: Conversation;
  deleted: Set<string>;
  names: Map<string, string>;
}
