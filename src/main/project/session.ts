import { EventEmitter } from 'node:events';
import type { LiveNote, NoteChange } from '@shared/live/notes';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { type ComponentDefinition, type PartVariable, type ProjectState, SCHEMA_VERSION } from '@shared/types';
import { type BriefWriteGrant, briefWriteRefusal } from '@shared/brief';
import { isTaskOp, notesTickedOff, type TaskWriteGrant, taskWriteRefusal } from '@shared/tasks';
import { authorWriteRefusal, isAuthorOp, isProfileCredit, newAuthorReferencesProblem, type AuthorWriteGrant } from '@shared/authors';
import { isWordpressMigrationOp } from '@shared/wordpress-migration';
import { isShopifyOp, type ShopifyWriteGrant } from '@shared/shopify-setup';
import { shopifyGrantRefusal, unverifiedShopifyBindings } from '@engine/shopify-bindings';
import { collectionGrantRefusal, type CollectionWriteGrant } from '@shared/collection-grant';
import type { SourceConnectGrant, SourceRemoveGrant, SourceWriteGrant } from '@shared/sources';
import { sourceConnectRefusal, sourceRemoveRefusal, sourceWriteRefusal } from '../sources/grant';
import { type ApplyResult, type EditBatch, type EditOperation, type ToolError, validateOperation } from '@shared/ops';
import type {
  AiTurnChanges,
  AiTurnReview,
  CloudCopy,
  ConflictChoice,
  BranchPreviewSource,
  CanvasBranch,
  ConversationCheckout,
  ConversationDesignState,
  FileText,
  MissingAssetFiles,
  PackageUsage,
  RepairFolder,
  RestoreVersionItemResult,
  RestoreReviewed,
  RestoreVersionResult,
  RetrySaveResult,
  UnfinishedSaveFate,
  SavedCopy,
  SaveFailure,
  StorageInfo,
  UnversionedWork,
  VersionDiff,
  VersionItemTarget,
  VersionReview,
  VersionsInfo
} from '@shared/api';
import { axesOf, choicesLost } from '@shared/variants';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { applyOperations, type Clipboard, walkOperations } from '@pipeline/apply';
import { frozen } from '@shared/frozen';
import { adoptedRelease, keptReleases, listThemes, packsGeneration, themePinProblem } from '@catalogue/index';
import { lockPin, lockPins, type ReleasePin } from '../packs/kept-releases';
import { writeAdoptedThemeLock, type ThemeAdoption } from '../packs/missing-theme';
import { EngineError, instancesOf } from '@engine/tree';
import { departedDetails } from '@engine/business-details';
import { madeRequiredBy } from '@engine/required';
import { type SourceSyncGrant, sourceSyncRefusal } from '@engine/sources';
import { type EditorialSyncGrant, editorialSyncRefusal } from '@engine/editorial-sync';
import { formRoutingChanges, type FormRoutingGrant, formRoutingRefusal, type FormRoutingReview } from '@engine/form-routing';
import { admits, FormRoutingGrants, reviewed } from './form-routing-grants';
import { headCodeChange } from '@engine/head-code-review';
import { widgetChange } from '@engine/widgets';
import { commentHostChange } from '@engine/comment-review';
import { searchServiceChange } from '@engine/search-review';
import { consentChange } from '@pipeline/consent-review';
import { filledSlots } from '@engine/definitions';
import { controlLoss } from '@engine/layout-controls';
import { type AdviceValidation, type CoreValidation, type Diagnostic, introducedDiagnostics, refusalText } from '@pipeline/validate';
import { developerModeRefusal } from '@pipeline/developer-mode';
import { CONTENT_MODE_UNLOCK, contentModeOn, contentModeRefusal } from '@pipeline/content-mode';
import { libraryFiles } from './asset-files';
import { changedCodeNote, CODE_MARKERS_FILE, restoreCodeMarkers } from './held-code-markers';
import { DRAFT_ASSETS_DIR, keptDraftAssetsNote, restoreDraftAssets } from './draft-assets';
import { retryFailureMessage, type WriteFailure } from './save-error';
import { designCalled, generateManagedComponent, generateProject, GENERATOR_VERSION } from '@generator/index';
import { CUSTOM_DIR, defFile } from '@shared/component-paths';
import type { ComponentImport } from '@engine/component-package';
import { sendsFormMessages } from '@shared/form-contract';
import { GenerationCache } from '@generator/cache';
import { todayDate } from '@shared/dates';
import { outsideExportDay } from '../export-day';
import type { ThemeUpdates } from '@engine/theme-updates';
import { ValidationCache } from '@engine/validation-cache';
import { type IconInput, SiteIconMaker } from './site-icons';
import { codePartTexts, componentSources, projectTokenVars, type CodeContractNames } from '../codecheck';
import {
  checkSvelteSource,
  codeAxisPropProblems,
  codeContractNames,
  codeManifestProblems,
  compileFiles,
  controlsKey,
  inOrder,
  newControlProblems
} from '../codecheck-offload';
import { cachedCodeNames } from '../code-names-cache';
import type { DocVersions } from './turn-review';
import {
  atomicWrite,
  ensureDir,
  type Looked,
  readIfExists,
  readJson,
  removeDurable,
  safeJoin,
  sha,
  type StagedWrite,
  toJson
} from './fsutil';
import {
  ASSETS_DOC,
  DOC_DIR,
  type DocReader,
  foreignDocument,
  InconsistentProjectError,
  MANIFEST_FILE,
  ProjectFormatError,
  readProject,
  shareUnchanged,
  stateToAuthoredSources,
  stateToDocs
} from './documents';
import {
  CLI_CHANGE_CUT_SHORT,
  CLI_CHANGE_DURING_READ,
  cliChangeCutShort,
  cliJournalMark,
  readHistory as readCliJournal
} from '../project-cli/transaction';
import {
  absentFiles,
  expectedDocuments,
  isRecordedNote,
  cameBack,
  clearedBy,
  copiedNote,
  copyId,
  expectedBeside,
  historyBehind,
  laterAwaited,
  listedBeside,
  strangerTo,
  latestListed,
  isRecordedPath,
  MISSING_AT_OPEN,
  missingNote,
  readSavedDocuments,
  removedWithCli,
  type SavedDocuments,
  SAVED_DOCUMENTS_FILE,
  savedDocumentsOf
} from './saved-documents';
import { perf, perfNow, timed } from '../perf';
import { checkHeld, readFields, sameValue } from '@shared/held';
import { archiveCloudCopy, cloudCopyFiles, comparedDigest, comparedText, copiesOneFile, keptDocument } from './cloud-copies';
import { hashFileAt, lookAt, readFileAt, readTextAt, stampOf, statTrusted } from './stable-read';
import { damagedNote, historyKeptAside, parseRecord, RECORD_PATHS, type RecordName, setAsideDamagedRecords } from './damaged-records';
import { type PendingOutcome, type SavedVersion, VersionStore } from './versions';
import type { VersionsGit } from './versions-git';
import { HashMemo } from './hash-memo';
import { isRunFile } from './run-files';
import { OwnList, type Unlisted, unlistedIn } from './own-list';
import { projectFilesIn } from './authored-files';
import type {
  ActiveRunInfo,
  Attempt,
  CommitOptions,
  Conflict,
  DraftBase,
  DroppedRun,
  GeneratedManifest,
  HistoryEntry,
  HistoryFile,
  Journal,
  PendingNotes,
  PersistOptions,
  ReadOnlyInfo,
  RunMarker,
  SessionEvent
} from './session-types';
import {
  assertKnownRollback,
  BACKUP_OWED,
  browserGlobalDiagnostics,
  BUILD_FILES,
  DiskConflictError,
  foreignJournal,
  GuardRefusal,
  HISTORY_BEHIND,
  HISTORY_UNREADABLE,
  historyRevision,
  LIST_UNREAD,
  LOCAL_DIR,
  LOCK_UNCHECKED,
  missingCodeMessage,
  pendingId,
  readHistoryFile,
  readPresent,
  sameContent,
  textOf,
  UNSETTLED,
  writtenByHand
} from './session-shared';
import * as savedVersions from './session-saved-versions';
import { type GuestHistoryAsk, type GuestHistoryOffers, guestHistoryOffers, stepGuestHistory } from './session-guest-history';
import {
  BEFORE_THEME,
  type CaptureOptions,
  type ExportedVersion,
  ORIGINAL_HANDOVER,
  type SavedVersionsHost,
  STARTING_VERSION
} from './session-saved-versions';
import * as aiRuns from './session-ai-runs';
import { type AiRunsHost, type AiTurnCommitted, SOURCE_DRAFTS } from './session-ai-runs';
import * as externalChanges from './session-external-changes';
import type { EditedSource, ExternalChangesHost, RefusedSource } from './session-external-changes';
import {
  HistoryUnavailableError,
  judgeLock,
  LOCK_HEARTBEAT_MS,
  LOCK_STALE_MS,
  type LockOwner,
  NO_LOCK,
  ProjectLockedError,
  readLock,
  ThemeUnavailableError
} from './project-lock';
import * as projectLocking from './session-lock';
import { otherProjectIn } from './replaced-project';
import * as canonicalConflicts from './session-conflicts';
import type { ConvertOptions, PartialSave } from './session-conflicts';
import * as canonicalWrites from './session-writes';
import { CLEAN_HASHES } from './session-writes';
import * as sessionCommands from './session-commands';
import * as undoHistory from './session-history';
import * as conversationBranches from './session-branches';
import type { BranchesHost, BranchSite, CheckoutAsk, DesignPin, ForkStart, TurnDesign } from './session-branches';
import * as designDiffs from './session-design-diff';
import * as variationAdoption from './session-adopt';
import type { DesignDiffResult, DesignSwatches } from '@shared/design-diff';
import type { AdoptVariationResult, VariationReview, VariationSelection, VariationStamp } from '@shared/variation-adopt';
import { DesignCache, type DesignRoots, type Manifest, usableDesignStates, branchOf } from './design-state';
import type { AssetFile, AssetInventory } from './session-history';
import type { LockHost } from './session-lock';
import { type KeptScan, type ScannedDoc, SETTLE_MS } from './settled-scan';
import type { ConflictsHost } from './session-conflicts';
import type { Pregenerated, WritesHost } from './session-writes';
import { ReopenMemo } from './reopen-record';
import { repairFolders } from './repair';
import type { CommandsHost } from './session-commands';
import type { HistoryHost } from './session-history';
import type { Keeper } from '@engine/validation-cache';
import { entrySlugMayFollow, scheduleClock } from '@shared/collections';

export { statTrusted };

export {
  BEFORE_THEME,
  browserGlobalDiagnostics,
  CLEAN_HASHES,
  DiskConflictError,
  HistoryUnavailableError,
  LOCAL_DIR,
  LOCK_HEARTBEAT_MS,
  LOCK_STALE_MS,
  missingCodeMessage,
  NO_LOCK,
  ORIGINAL_HANDOVER,
  ProjectLockedError,
  sameContent,
  SOURCE_DRAFTS,
  STARTING_VERSION,
  ThemeUnavailableError
};
export type {
  AiTurnCommitted,
  CommitOptions,
  Conflict,
  ConvertOptions,
  ExportedVersion,
  HistoryEntry,
  LockOwner,
  PendingNotes,
  ReadOnlyInfo,
  SessionEvent
};

/** How a project is opened for editing (ProjectSession.open). */
export interface OpenOptions {
  /** Take the lock from the owner with this token (an unlock), or from any owner. */
  force?: boolean | string;
  /** The project the folder must hold, by its ID (#6368): a different one there is refused, its name as `replacedBy`. */
  projectId?: string;
  /**
   * Start the project's preview just before its generated files are published; stopped, and waited for, if it then
   * fails. `prepare` is told first, once anything a crash interrupted is recovered and before the documents are read,
   * so the checks a start makes that change nothing can run while the open reads and validates (#4396). What `start`
   * returns is called as the publication begins, which waits for it: the start's fork, never its checks.
   */
  preview?: {
    prepare?(s: ProjectSession): void;
    start(s: ProjectSession): (() => Promise<void>) | undefined;
    stop(s: ProjectSession): Promise<void>;
  };
  /**
   * Called once the documents are read and sound and the preview started, just before the open's publication, which
   * waits for the promise it returns: the editor shows the project meanwhile (src/main/controller.ts, openTrusted). The
   * open still resolves after the publication and its sweep. A publication that fails once the project is shown leaves
   * it open with its save unfinished (saveUnfinished), as a reload whose files could not be written does, rather than
   * failing the open. Not called for a project whose format is updated on opening: that update is shown when done.
   */
  shown?: (s: ProjectSession) => Promise<void>;
  /**
   * The open's sweep of history blobs and unused assets runs as the next command after it instead of inside it, so
   * neither the editor's first sight of the project nor its preview waits for it.
   */
  sweepLater?: boolean;
  /**
   * A session of this folder that holds its lock already (ProjectSession.lease): the open is that session's, and takes
   * no lock of its own, so the lock is this app's throughout. A lease that has lost its lock meanwhile fails the open as
   * a takeover does.
   */
  lease?: ProjectSession;
  /**
   * With `lease`: the settled texts the warm start's format scan read before taking it (KeptScan, #4400). The open's own
   * scan takes each one whose file still has the stat it was read under instead of reading that file again; every
   * other document, and one changed, added or removed since, is read from the folder as it is now.
   */
  scanned?: Map<string, ScannedDoc> | null;
  /**
   * The update to the installed release of its theme the author asked for (#5350, missing-theme.ts): recorded in the
   * project's theme lock once the open holds the project's lock and has recovered what a crash left, before the
   * documents are read, while the lock records the release the author was shown. Otherwise it opens as it is.
   */
  adoptTheme?: ThemeAdoption;
}
/** Which property each variant axis of a definition arrives in, comparable between two versions of it. */
const axisPropsKey = (def: ComponentDefinition) =>
  JSON.stringify(
    axesOf(def)
      .map(([axis, a]) => [axis, a.prop])
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  );
/** What a code component's code is held to of its manifest (see codeManifestProblems): its axes' props and its properties. */
const manifestKey = (def: ComponentDefinition) => `${axisPropsKey(def)}|${JSON.stringify(def.properties ?? {})}`;

/** Whether an operation changes a collection or one of its entries. */
/** Whether a value names a collection's layout template (or archive layout) as an owner, at most a few levels in (`target.owner`). */
const namesTemplate = (v: unknown, depth = 0): boolean =>
  !!v &&
  typeof v === 'object' &&
  depth < 4 &&
  ((v as { kind?: unknown }).kind === 'template' ||
    (v as { kind?: unknown }).kind === 'archive' ||
    Object.values(v as Record<string, unknown>).some((x) => namesTemplate(x, depth + 1)));
/** Why an edit saved while the AI waits (#1281) waits for the request to end after all, said first. */
const EARLY_SAVE_WAITS = 'Your edit can be saved once the AI request ends.';
/** Why a change that is not an AI request's own is refused in a variation's draft (#5176). */
const DRAFT_REFUSED = 'That change can’t be made in a variation’s draft.';
/** Why a variation's draft never changes what only the author may allow (#1128, #2048, #2269, #3615, #5511), on the site itself. */
const DRAFT_FORM_ROUTING =
  'A variation can’t change where a contact form sends, the site’s head code, where Site search sends searches, how the site asks visitors for consent, which embedded widgets it runs or where its collections load comments from: only the author can allow that, on the site they are working on. Leave it as it is in this variation.';

/**
 * Why the author's held edit (`ops`, made where each field it writes held `base`) cannot be saved while the AI waits
 * for their answer, or null when it can: every field must hold what they saw both in the project (`state`) and in the
 * checkpoint stopping the request restores (`start`). `details.held` says which: changed, gone, or differs.
 */
function heldRefusal(state: ProjectState, start: ProjectState, ops: EditOperation[], base: unknown[]): ToolError | null {
  if (!Array.isArray(base) || base.length !== ops.length || !readFields(state, ops))
    return { code: 'INVALID_ARGUMENT', message: 'Only a typed edit can be saved while the AI waits for your answer.', recoverable: false };
  const now = checkHeld(state, ops, base);
  if (now.kind === 'gone')
    return {
      code: 'CONFLICT',
      message: `The ${now.what} this edit was for no longer exists.`,
      recoverable: true,
      details: { held: 'gone' }
    };
  if (now.kind === 'changed')
    return { code: 'CONFLICT', message: 'This changed while you were typing.', recoverable: true, details: { held: 'changed' } };
  const there = checkHeld(start, ops, base);
  if (there.kind === 'gone')
    return {
      code: 'CONFLICT',
      message: `${EARLY_SAVE_WAITS} The AI made the ${there.what} it is for in this request.`,
      recoverable: true,
      details: { held: 'differs' }
    };
  if (there.kind === 'changed')
    return {
      code: 'CONFLICT',
      message: `${EARLY_SAVE_WAITS} The AI changed this in this request.`,
      recoverable: true,
      details: { held: 'differs' }
    };
  return null;
}

/**
 * Why images the author added as their answer to the AI's question (#1968) cannot be saved while it waits, or null when
 * they can: only new library images, in neither the project nor the run's checkpoint.
 */
function answerImportRefusal(state: ProjectState, start: ProjectState, ops: EditOperation[]): ToolError | null {
  const fresh = (o: EditOperation) =>
    o.type === 'asset.add' &&
    o.asset.kind === 'image' &&
    !Object.hasOwn(state.assets.assets, o.asset.id) &&
    !Object.hasOwn(start.assets.assets, o.asset.id);
  if (!ops.length || !ops.every(fresh))
    return { code: 'INVALID_ARGUMENT', message: 'Only a new image can be added while the AI waits for your answer.', recoverable: false };
  return null;
}

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The step of a stateDelta path that names the order of a list's items: no item's ID makes it (those are `#{id}`). */
const ORDER_STEP = '\u0001order';

/** The items of a list each with an ID of their own, by ID, or null for any other list. */
function itemsById(list: unknown[]): Map<string, unknown> | null {
  const out = new Map<string, unknown>();
  for (const item of list) {
    const id = plainObject(item) ? item.id : undefined;
    if (typeof id !== 'string' || out.has(id)) return null;
    out.set(id, item);
  }
  return out;
}

/**
 * Every value that differs between two states, by its path through them, with its value in each. Parts the two share
 * are skipped unread (an edit copies only what it changes). A list whose items have IDs is compared item by item by ID,
 * with their order as a value of its own (ORDER_STEP), so an edit of one item is told apart from a change to another, or a move;
 * any other two lists of the same length item by item; lists of different lengths are one value. A path is missing on
 * one side when its value is undefined there, so an object made on the way to a field is never told apart from the
 * field itself.
 */
function stateDelta(a: unknown, b: unknown, at = '', out = new Map<string, [unknown, unknown]>()): Map<string, [unknown, unknown]> {
  if (a === b) return out;
  if (Array.isArray(a) && Array.isArray(b)) {
    const x = itemsById(a);
    const y = itemsById(b);
    if (x && y) {
      for (const id of new Set([...x.keys(), ...y.keys()])) stateDelta(x.get(id), y.get(id), `${at}\u0000#${id}`, out);
      const order = (m: Map<string, unknown>) => [...m.keys()];
      if (!sameValue(order(x), order(y))) out.set(`${at}\u0000${ORDER_STEP}`, [order(x), order(y)]);
      return out;
    }
    if (a.length === b.length) {
      a.forEach((v, i) => stateDelta(v, b[i], `${at}\u0000${i}`, out));
      return out;
    }
  }
  if ((plainObject(a) || a === undefined) && (plainObject(b) || b === undefined) && (plainObject(a) || plainObject(b))) {
    const x: Record<string, unknown> = plainObject(a) ? a : {};
    const y: Record<string, unknown> = plainObject(b) ? b : {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
      stateDelta(Object.hasOwn(x, k) ? x[k] : undefined, Object.hasOwn(y, k) ? y[k] : undefined, `${at}\u0000${k}`, out);
    return out;
  }
  if (!sameValue(a, b)) out.set(at, [a, b]);
  return out;
}

/** The value at a path stateDelta names, or undefined where there is none. */
function valueAt(root: unknown, at: string): unknown {
  let v = root;
  for (const step of at.split('\u0000').slice(1)) {
    if (Array.isArray(v)) {
      if (step === ORDER_STEP) return itemsById(v) ? [...itemsById(v)!.keys()] : undefined;
      v = step.startsWith('#') ? itemsById(v)?.get(step.slice(1)) : v[Number(step)];
    } else v = plainObject(v) && Object.hasOwn(v, step) ? v[step] : undefined;
    if (v === undefined) return undefined;
  }
  return v;
}

/** An edit of a collection, of its entries, or of its layout template. */
const isCollectionOperation = (o: EditOperation) => o.type.startsWith('collection.') || o.type.startsWith('entry.') || namesTemplate(o);

/**
 * A change checked against files it does not write: a collection removal guards the links other entries and pages
 * hold, a new address must be free of every page's and entry's, and a component rebuild must suit every placement. One
 * changed outside the app since it was read makes that check stale, so the change waits for it (see `wholeProject`).
 */
/**
 * Whether a new title may move the entry's address (entrySlugMayFollow): whatever its title now, since an earlier
 * operation of the batch may give it back the one its slug was made from.
 */
function titleMovesEntry(state: ProjectState, collectionId: string, entryId: string): boolean {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const e = c && Object.hasOwn(c.entries, entryId) ? c.entries[entryId] : undefined;
  // Nor whether its collection is synced: the batch may detach it first.
  return !!c && !!e && entrySlugMayFollow(state, { ...c, settings: { ...c.settings, sourceId: undefined } }, e);
}

function readsWholeProject(o: EditOperation, state: ProjectState): boolean {
  switch (o.type) {
    // A page's new address must be free of every entry's too, once the project has any.
    case 'page.create':
    case 'page.setHome':
      return Object.keys(state.collections).length > 0;
    // A version in another language (#4164) is checked against every page's address and language, and Home's versions.
    case 'page.duplicate':
      return o.translation !== undefined || Object.keys(state.collections).length > 0;
    // Pointing a page's links elsewhere as it becomes a draft (#6928) reaches every file that holds one, as a removal does.
    case 'page.update':
      return (
        (o.route !== undefined && Object.keys(state.collections).length > 0) || o.linksTo !== undefined || o.dropMenuItems !== undefined
      );
    case 'collection.create':
    case 'collection.remove':
    case 'entry.create':
    case 'entry.remove':
      return true;
    // A page's removal points every link to it elsewhere, or is refused by one, in files it may not otherwise write.
    case 'page.remove':
      return true;
    // A source's settings are checked against every collection and source, which one added outside the app changes.
    case 'source.upsert':
    case 'source.remove':
      return true;
    // A redirect's old address must be free of every page's and entry's, and where it goes must be there.
    case 'redirect.add':
    case 'redirect.update':
      return true;
    // A document's removal is refused by a link or redirect to it, and its replacement moves them, in files anywhere (#6465).
    case 'asset.remove':
    case 'asset.replace':
      return state.assets.assets[o.assetId]?.kind === 'document';
    // A term's change rewrites, or is refused by, the lists of entries anywhere that choose it.
    case 'collection.createTerm':
    case 'collection.renameTerm':
    case 'collection.removeTerm':
      return true;
    // So is turning pages on (their addresses), entry text off (every entry's text), a field that names entries of
    // another collection, or a grouping removed with the terms lists anywhere choose.
    // Or a default author for new posts, who must be in the author directory, in a file of its own (#4327).
    case 'collection.update':
      return (
        o.route !== undefined ||
        o.pages !== undefined ||
        o.hasBody !== undefined ||
        o.fields !== undefined ||
        o.taxonomies !== undefined ||
        typeof o.defaultAuthorId === 'string'
      );
    // An author's removal is refused while any entry or collection names them, each in its own file (#4327).
    case 'author.remove':
      return true;
    // A rebuild is checked against every placement of the component, in files it may leave as they are.
    case 'component.upsert':
      return o.definitionId !== undefined;
    // So is what a wrap, an ungroup or a removal that keeps content moves: it must still nest where it renders, in designs
    // and placements in other files.
    case 'node.wrap':
    case 'node.unwrap':
    case 'node.removeKeepContent':
      return true;
    // A changed anchor takes the links and redirects to it along, or is refused by one, in files it may not otherwise
    // write (#6023).
    case 'node.setContent':
      return o.field === 'anchor';
    // So is a swap: it is planned against the old and new designs (and, inside a design, every placement of it), which
    // live in files it may leave as they are.
    case 'instance.swapComponent':
      return true;
    // A component's removal, or a slot's, is refused while any placement holds it or holds content there: a placement
    // added in another file it does not write would be left naming what has gone.
    case 'component.remove':
    case 'component.removeSlot':
    // So are a layout control's, and bounds a placement's value no longer fits.
    case 'component.setPartVariable':
    case 'component.removePartVariable':
    // So is a container turned into a slot: what it held moves into placements in other files, and must nest there.
    case 'component.containerToSlot':
      return true;
    // A new address must be free of every page's and entry's, given or one a new title moves it to (#6936). A reference
    // names entries of another collection, in their own files; a credit, an author of the directory (#4327).
    case 'entry.update':
      return (
        o.slug !== undefined ||
        (o.title !== undefined && titleMovesEntry(state, o.collectionId, o.entryId)) ||
        (o.values !== undefined &&
          Object.keys(o.values).some((k) => state.collections[o.collectionId]?.settings.fields?.[k]?.type === 'reference')) ||
        !!o.authors?.some(isProfileCredit)
      );
    default:
      return false;
  }
}

/**
 * One open, writable project. Owns canonical state, the revision counter, history,
 * the publication journal and generated output. All writes pass through `apply` or `commitState`.
 */

/**
 * Whether a read of the project stopped for what its documents hold, not because the folder could not be read: a file
 * or listing that failed with a fault of its own (an errno code), as readProject throws it or keeps it as the cause.
 */
function inconsistent(e: unknown): boolean {
  const fault = (x: unknown) => typeof (x as NodeJS.ErrnoException | null)?.code === 'string';
  return !fault(e) && !fault((e as { cause?: unknown } | null)?.cause);
}

/**
 * Why designs a package brought (or a batch built whole) don't compile as the app generates them (`files`), for the
 * server and the browser, or null when they all do. `what` says what can't happen, such as "can't be imported".
 */
async function compileDesigns(defs: ComponentDefinition[], files: Map<string, string>, what = "can't be imported"): Promise<string | null> {
  if (!defs.length) return null;
  // Compiled together in the compile workers (#4280), and read in order: the first that fails is the one said.
  const generated = defs.flatMap((def) => {
    const source = files.get(defFile(def));
    return source === undefined ? [] : [[defFile(def), source] as [string, string]];
  });
  const outcomes = new Map((await compileFiles(generated)).map((outcome, i) => [generated[i][0], outcome]));
  for (const def of defs) {
    if (files.get(defFile(def)) === undefined) return `“${def.name}” ${what}: its design could not be generated.`;
    const failure = outcomes.get(defFile(def))?.();
    if (failure) return `“${def.name}” ${what}: its design doesn't compile (${failure.message.split('\n')[0]}).`;
  }
  return null;
}

export class ProjectSession extends EventEmitter {
  private current!: ProjectState;
  /**
   * The project as it stands, frozen through and through: a change is a new state, which shares the documents it did
   * not change with the one before (src/engine/draft.ts), so no one holding a state can change another, and a
   * document's text is kept while it is the same object (documents.ts). Only `starting` holds one open, until
   * `writeNew`.
   */
  get state(): ProjectState {
    return this.current;
  }
  set state(next: ProjectState) {
    const was = this.current ? lockPin(this.current) : null;
    this.current = frozen(next);
    // A release the project moved off (a newer release of its theme taken, #5353) is one its History can take it back to.
    const now = lockPin(next);
    if (
      was &&
      !(now?.id === was.id && now.digest === was.digest) &&
      !this.releasesLeft.some((p) => p.id === was.id && p.digest === was.digest)
    )
      this.releasesLeft.push(was);
  }
  /**
   * The theme releases this session's project was on before it moved to another (#5353), by digest: Undo can take it
   * back to them while the session is open, so they are kept as the release it is on is (themeReleasesInUse).
   */
  private releasesLeft: ReleasePin[] = [];
  revision = 0;
  private docs = new Map<string, string>();
  private history: HistoryFile = emptyHistory();
  /**
   * The conversation whose branch a save belongs to (#5168), as of the save's turn (session-branches.ts ownBranch).
   * Whoever it passes to, the editor is told (canvasMoved, and design-owner for #5406).
   */
  private get branchOwner(): string | null {
    return this.owner;
  }
  private set branchOwner(id: string | null) {
    // Until now the editor was told History's holder (designOwner): a change is told from that.
    if (!this.ownerSettled && !this.ownerTelling) this.toldOwner = this.ownerKey();
    const moved = id !== this.owner;
    this.owner = id;
    this.ownerSettled = true;
    this.arriving = null;
    this.landingUnknown = null;
    this.ownerMoved();
    if (moved) this.canvasMoved();
  }
  /**
   * Whose design the site holds has been decided in this opening (settleBranch, a checkout): until it is, the editor is
   * told the conversation History says held the site when it was last saved (#5406), so a branch's design reopened is
   * never taken for the main one meanwhile.
   */
  private ownerSettled = false;
  private owner: string | null = null;
  /** The conversation the editor has open now, which branchOwner becomes in its turn. */
  private branchWanted: string | null = null;
  /** Whose design the site held was not known as the project opened (session-branches.ts settleBranch). */
  private get ownerUnknown(): boolean {
    return this.unknownOwner;
  }
  private set ownerUnknown(unknown: boolean) {
    const moved = unknown !== this.unknownOwner;
    this.unknownOwner = unknown;
    this.ownerMoved();
    if (moved) this.canvasMoved();
  }
  private unknownOwner = false;
  /**
   * How many times another design has been put on the site in this opening (#5406), counted as its documents become the
   * project's (a switch, Undo or Redo across one, Retry finishing one): the editor sends the count it showed with an
   * export or a publish, which stops if another landed before its capture (design-asked.ts).
   */
  designPuts = 0;
  /** Whether the site holds a design no conversation is known to have (ownerUnknown), as the editor is told it. */
  get designUnknown(): boolean {
    if (this.arriving) return false;
    if (this.landingUnknown !== null) return this.landingUnknown;
    return this.ownerSettled && this.unknownOwner;
  }
  /**
   * The conversation whose design the site holds, as the editor is told it (#5406): null while that is not known. Its
   * changes are told with `design-owner`, once a turn, so the fields set together in one step are told as one.
   */
  get designOwner(): string | null {
    if (this.arriving) return this.arriving;
    if (this.landingUnknown !== null) return null;
    // Until the reopened project settles it: History's holder, while History still keeps its branch (a conversation
    // deleted since holds nothing).
    if (!this.ownerSettled) {
      const holder = this.history.holder ?? null;
      return holder && branchOf(this.history, holder) ? holder : null;
    }
    return this.unknownOwner ? null : this.owner;
  }
  /**
   * The conversation a switch's save hands the site to, from the moment its documents are announced until the site is
   * handed over (branchOwner), so no snapshot shows its design as another's.
   */
  private get arrivingOwner(): string | null {
    return this.arriving;
  }
  private set arrivingOwner(id: string | null) {
    this.arriving = id;
    this.ownerMoved();
  }
  private arriving: string | null = null;
  /**
   * From the moment the documents of a change handing the site to no conversation are the project's until it is done
   * (an Undo or Redo across a switch): whether no conversation is known to have its design; null otherwise.
   */
  private get arrivingUnknown(): boolean | null {
    return this.landingUnknown;
  }
  private set arrivingUnknown(unknown: boolean | null) {
    this.landingUnknown = unknown;
    this.ownerMoved();
  }
  private landingUnknown: boolean | null = null;
  private toldOwner = JSON.stringify([null, false]);
  private ownerTelling = false;
  /** What the editor is told of whose design the site holds, compared to tell it once it changes. */
  private ownerKey(): string {
    return JSON.stringify([this.designOwner, this.designUnknown]);
  }
  private ownerMoved() {
    if (this.ownerTelling) return;
    this.ownerTelling = true;
    queueMicrotask(() => {
      this.ownerTelling = false;
      if (this.ownerKey() === this.toldOwner) return;
      this.toldOwner = this.ownerKey();
      this.emit('design-owner', this.designOwner);
    });
  }
  /** A `canvas` event is queued (canvasMoved): the moves made before it is sent go with it. */
  private canvasTold = false;
  /**
   * Whose design the site holds changed (canvasBranch, #5398): the editor is told once for the moves made together,
   * after them, so it never hears an owner without whether the site is its design.
   */
  private canvasMoved() {
    if (this.canvasTold) return;
    this.canvasTold = true;
    queueMicrotask(() => {
      this.canvasTold = false;
      this.emit('canvas');
    });
  }
  /** The conversation that last took the site, and from whom (session-branches.ts giveBack). */
  private tookFrom: { id: string; from: string | null; unknown: boolean; checkouts: number } | null = null;
  private stoppedSwitch: conversationBranches.StoppedSwitch | null = null;
  /**
   * How many times another conversation's design has been put on the site (#5170, session-branches.ts checkoutBranch):
   * a save asked for before the latest of them lands on that design, never as the conversation it was asked in.
   */
  checkouts = 0;
  /** Design states' hashes, stored blobs and manifests held between saves (design-state.ts). */
  private readonly designCache = new DesignCache();
  /** Forks started and not yet recorded or given up, and states live previews show: kept from any sweep meanwhile. */
  private readonly designPins = new Set<DesignPin>();
  private generated: GeneratedManifest = { generator: GENERATOR_VERSION, files: {} };
  /** The files the app writes for each state an import check has asked about (writtenFiles). */
  private written = new WeakMap<ProjectState, Set<string> | null>();
  /**
   * The generated manifest as opening read it, with the stat of its file when that can stand for its text
   * (statTrusted); null once anything has written it since. A publication that would write it unchanged leaves it.
   */
  private manifestRead: { text: string; stamp: string } | null = null;
  /** Generated files kept between generations, each given back while what it was made from is unchanged. */
  private generation = Object.assign(new GenerationCache(), { timing: perf.on });
  /**
   * Generated files as last read from disk, by absolute path: the file's stat then and the hash of its bytes. A file
   * whose stat has not changed since is not read again.
   */
  private seenOnDisk = new Map<string, { stamp: string; hash: string; written?: true }>();
  /** What the project's files held when a saved version last read them (hash-memo.ts): a file left alone is not read again. */
  private readonly versionHashes = new HashMemo(() => this.settleMs);
  /** Generated files whose variant changed alone but which could not be touched for the preview: tried again. */
  private untouched = new Set<string>();
  /**
   * How many of those there are now: a preview server that may have read their old variants is not told they changed
   * (one started while the project opened is then not taken over, EarlyPreviews.prepareRuntime).
   */
  get untouchedCount(): number {
    return this.untouched.size;
  }
  /**
   * The record of which generated files are the app's own (CLEAN_HASHES) as this session's publication last wrote it,
   * null before the first. A preview server that read another serves a page it compiled then as it was.
   */
  cleanRecord: string | null = null;
  /**
   * The hash of each generated file's latest content, by absolute path, so unchanged content is not hashed again. An
   * opening that took the record of the last publication (reopen-record.ts) knows the hashes alone, not the content.
   */
  private contentHashes = new Map<string, { content?: string | Buffer; hash: string }>();
  /** What this session keeps between the records of its publications, for the next opening (reopen-record.ts). */
  private readonly reopen = new ReopenMemo();
  /**
   * Set by whatever runs the preview. Asked before the first file of a publication the preview watches is replaced,
   * it resolves once the preview holds its hot updates, with the call that hands it the files the publication changed,
   * so the page takes them as one update.
   */
  previewHold: (() => Promise<(files: string[]) => void>) | null = null;
  /** The files the publication under way has changed on disk, project-relative, while the preview holds for it. */
  private landing: Set<string> | null = null;
  /**
   * The website's PNG icons, made from the favicon or the monogram, kept while nothing they are made from changes. A
   * set a save stopped waiting for is published on its own once it is ready, while this app holds the project's lock
   * (a new project's session has none until the app takes it; the set is then published as the project opens).
   */
  private siteIcons = new SiteIconMaker(
    () => {
      if (this.lockState === 'held') void this.refreshSiteIcons().catch(() => null);
    },
    () => this.settleMs
  );
  /** The icons the last finished publication carried (what they were made from, and which drawing made them). */
  private iconsPublished: { key: string; id: number | null } | null = null;
  /** What the icons the last publication asked for are made from. */
  private iconsAsked: string | null = null;
  /** Whether this session has looked for the last publication's record of its icons (once, as it opens). */
  private iconsRecalled = false;
  /** The record of the icons as this session last read or wrote it, so an unchanged one is not written again. */
  private iconsRecord: string | null = null;
  /** How long a file must have been left alone before its stat alone is trusted to show a later change (SETTLE_MS). */
  settleMs = SETTLE_MS;
  /** Checks worked out from a state, kept for as long as it is the session's: the state is replaced, never changed. */
  private derived = new WeakMap<
    ProjectState,
    {
      packs: number;
      day: string;
      core?: CoreValidation;
      advice?: AdviceValidation;
      diagnostics?: Diagnostic[];
      saving?: Diagnostic[];
      usages?: Record<string, number>;
      updates?: ThemeUpdates;
    }
  >();
  /** The parts of validation one state can share with the next: each document checked again only when it changes. */
  private validation = new ValidationCache();
  conflicts: Conflict[] = [];
  /**
   * The route modules of pages served as plain HTML (generator/static-pages.ts) that the last publication left out, as
   * the project's own route files or generated code edited outside the app decide how those pages run: they load their
   * scripts, whatever the documents say.
   */
  keptPageModules: string[] = [];
  /**
   * The day the website's files on disk list dated entries on (#4227): that of the generation the last publication of
   * them wrote, set once every file and the manifest are in place. Undefined until then. Generating files only in
   * memory (a check of the code) leaves it as it is.
   */
  filesDay: string | undefined;
  /**
   * The moment the website's files on disk publish scheduled entries as of (#5504), set with `filesDay`: once another
   * of the project's scheduled entries has come since, they are made again (followToday).
   */
  filesAt: number | undefined;
  /** A publication found a generated file someone else's only as it was about to replace it (checkGeneratedFiles). */
  private lateConflict = false;
  /** While the open's publication runs after the project is shown: the conflicts as they were before it (shownConflicts). */
  private conflictsBeforeOpen: Conflict[] | null = null;
  /**
   * The conflicts the editor is shown: while the open's publication checks the generated files, the list from before
   * it, never a list it is part way through; its own once it is done.
   */
  get shownConflicts(): Conflict[] {
    return this.conflictsBeforeOpen ?? this.conflicts;
  }
  /**
   * For each canonical document in conflict, the version SiteOrigin Studio holds (null = the document should not
   * exist). The in-memory state uses these versions; the external version stays on disk until the user chooses.
   */
  private pending = new Map<string, string | null>();
  /**
   * Code components whose file was edited outside the app into code with errors, by definition id: the file, and the
   * refusal as the editor shows it. The project keeps the version that last loaded; the file keeps the edit. Worked out
   * again by every read that gets as far as the code (#1533), and held only in memory.
   */
  private refusedSources = new Map<string, RefusedSource>();
  /**
   * Project code components' files that were not there when the project was last read, and that the app has not
   * written since (#1540): their components read as empty code, and are named as missing their file.
   */
  private absentSources = new Set<string>();
  /**
   * For each canonical document in conflict that an AI request's rollback left, the version that request tried to save:
   * the stored blob that holds it (null = it removed the file), and its text once read. The reference is kept even
   * while the text cannot be read, so it is never forgotten or collected. Shown when comparing, and kept under Saved
   * copies once the conflict is settled; never offered as a choice. A conflict marked `aiRun` without one here had no
   * usable reference.
   */
  private attempts = new Map<string, Attempt>();
  /** Holds read back from conflicts.json when the project opened. */
  private loadedHolds = new Set<string>();
  recoveryNotes: string[] = [];
  /**
   * Opening finished a save a crash cut short (its journal): files changed that no save was told of, so the opening owes
   * an automatic backup as a save would (#6355).
   */
  finishedSaveOnOpen = false;

  /**
   * The backup a save finished for a crash owes is on this computer's record (#6494): the note that it is owed
   * (BACKUP_OWED), which outlives an opening the app stopped during, goes.
   */
  async backupOwedRecorded(): Promise<void> {
    const note = this.backupOwedNote;
    // Only the note this opening read: one written since (a Retry, another app's opening) owes a backup of its own.
    if (note === null || (await readIfExists(this.local(BACKUP_OWED))) !== note) return;
    await removeDurable(this.local(BACKUP_OWED));
    this.backupOwedNote = null;
  }

  /** The note BACKUP_OWED held as the project opened, or null. */
  private backupOwedNote: string | null = null;
  /** What opening the project has to tell beside its recovery notes, the project on disk being as the app holds it (#3836). */
  openNotes: string[] = [];
  /** Copies of the versions the author chose against when settling conflicts, newest first (see SavedCopy). */
  savedCopies: SavedCopy[] = [];
  /** The folders repairs kept the project's files in (#6383), as the project opened, listed in Project health. */
  repairFolders: RepairFolder[] = [];
  /** The cloud drives' conflict copies the last read of the folder found (#3836), listed in Project health. */
  cloudCopies: CloudCopy[] = [];
  /** Saved copies taken off the list in this opening of the project, by ID, so Undo can put one back as it was. */
  private dismissedCopies = new Map<string, SavedCopy>();
  /** Set when the project is open for inspection only: nothing is ever written. */
  readOnly: ReadOnlyInfo | null = null;
  /** History retention: the oldest groups are pruned past this many bytes of history blobs (spec 18.4). */
  historyByteLimit = 512 * 1024 * 1024;
  /** The revision History's file was written at as this session last read or wrote it (HistoryFile.revision, #6532), or null for none. */
  private listedRevision: number | null = null;
  /**
   * What the project held as it opened with no list, or beside a damaged one kept aside (#6424): any of it may be a step's
   * of that list, so none is collected or freed while the project stays open, nor any other imported file collected.
   */
  private unlisted: Unlisted | null = null;
  /** History's list, in a session that opened without one (#6424): a list that comes back is never written over. */
  private ownList: OwnList | null = null;
  private gcCountdown = 0;
  private heartbeat: NodeJS.Timeout | null = null;
  /** The folder was found gone, or holding a different project (#6368): this session never writes or reads it again. */
  private folderGone = false;
  /** Run currently holding the writer lock. */
  /** `hashes`: the SHA-256 of each document's text as the run's markers last hashed it, by path. */
  activeRun: ActiveRunInfo | null = null;
  private writing: Promise<unknown> = Promise.resolve();
  private idempotency = new Map<string, { fingerprint: string; result: ApplyResult }>();
  /** What the user allowed of AI batches that change where a contact form sends, and what they may yet be asked (#1129). */
  private routingGrants = new FormRoutingGrants();
  /**
   * Whether the project as the app holds it is the project as its files are on disk: no document held in a conflict
   * with its file, nothing an interrupted write or restore left to tell of. A picture
   * of its page taken now says what files it was made from, and one kept from its last opening may stand for it (#1766).
   */
  get heldAsOnDisk(): boolean {
    return this.pending.size === 0 && this.recoveryNotes.length === 0;
  }
  /** The project's documents as the app holds them, by project path, each as the app writes its file (#1766). */
  get heldDocs(): ReadonlyMap<string, string> {
    return this.docs;
  }
  /** What the editor copied most recently, newest last. Held only while this project is open; never saved. A
   *  few are kept so a paste pressed before a later copy finished still finds the copy it followed. */
  private clipboards: Clipboard[] = [];
  /** A save failed after its journal was written: only Retry (retrySave) or reopening the project can finish it, so nothing else is written. */
  private settledLost = false;
  private get unsettled(): boolean {
    return this.settledLost;
  }
  private set unsettled(on: boolean) {
    const news = on && !this.settledLost;
    this.settledLost = on;
    // The editor shows it at once, whatever the command that found it goes on to do.
    if (news) this.emit('save-failed');
  }
  /** The last save that failed with nothing of it written, until a later save succeeds. */
  private failedSave: { label: string; message: string } | null = null;
  /** Saves set aside part way by recovery (#6425), until the author has checked the files they may have left out of step. */
  private partialSave: PartialSave | null = null;
  /** What became of each save that failed, by the error it threw: told apart as it failed, so a later one never says
   *  another's fate (see writeFailure). */
  private writeFailures = new WeakMap<object, WriteFailure>();
  /** The save being written put its own journal in place (its rename succeeded): only that journal is one reopening
   *  finishes for it, never a file that was there already. */
  private journalInPlace = false;
  /** Named versions of the site, kept apart from history until the author deletes them (issue 260). */
  private versions: VersionStore;

  constructor(public readonly dir: string) {
    super();
    this.versions = new VersionStore(this.local('versions'), dir, () => this.settleMs);
    this.versions.changed = () => this.emit('history');
  }

  local(...parts: string[]): string {
    return join(this.dir, LOCAL_DIR, ...parts);
  }

  /**
   * The session as the modules it delegates to see it (session-lock.ts, session-conflicts.ts, session-writes.ts,
   * session-commands.ts, session-history.ts, session-saved-versions.ts, session-ai-runs.ts and
   * session-external-changes.ts): itself, so they read and write its members as they stand and call its methods through
   * it, a spy included. SessionSees, after the class, checks that it has each member they name.
   */
  private get host(): SessionHost {
    return this as unknown as SessionHost;
  }

  // -------------------------------------------------------------------------
  // Open / create (the lock: session-lock.ts and project-lock.ts)
  // -------------------------------------------------------------------------

  static create(dir: string, state: ProjectState): Promise<ProjectSession> {
    return ProjectSession.starting(dir, state).writeNew();
  }

  /**
   * The session of a project being made in `dir`, none of its files written yet (`writeNew` writes them): its website's
   * icons start drawing at once, so the first publication finds them drawn while the caller puts the project's other
   * files in place. The caller may still add to `state` (the sample photos' records) until then.
   */
  static starting(dir: string, state: ProjectState): ProjectSession {
    const s = new ProjectSession(dir);
    s.current = state;
    void s.siteIcons.prepare(dir, state).catch(() => undefined);
    return s;
  }

  /** Write a project made by `starting`: its documents, its first publication and its local state. */
  writeNew(): Promise<ProjectSession> {
    return timed('session.create', () => this.writeNewTimed())();
  }

  private async writeNewTimed(): Promise<ProjectSession> {
    // What the caller added while the project was being made is in it now: from here on it is the session's own,
    // frozen as any other (a copy, so the caller's object stays its own).
    this.state = structuredClone(this.current);
    // A drawing started early that failed (the worker stopped meanwhile) is tried once more by the publication, as it
    // would have been had it been the first to ask.
    this.siteIcons.retry((await this.siteIcons.input(this.dir, this.state)).key);
    await this.ensureLocalDirs();
    // Record the empty History before the manifest makes the project openable. Otherwise reopening before the first
    // edit looks like a missing list, and Free up space has to keep even images imported and removed after reopening.
    await this.installHistory(this.history);
    const writing = perf.span('session.create.writeDocs');
    await this.writeAllDocs();
    writing();
    await this.publishGenerated(true);
    const saving = perf.span('session.create.localState');
    await this.saveLocalState();
    saving();
    return this;
  }

  /**
   * Open a project for editing. `preview.prepare` is called once its lock is held and anything a crash interrupted is
   * recovered, and `preview.start` once its documents are read and found sound, just before its generated files are
   * published: what runs the preview may check it meanwhile and start it then, while the publication goes on
   * (src/main/controller/early-previews.ts, checkRuntime and prepareRuntime). An opening that fails after `prepare`
   * waits for `preview.stop` before it lets the lock go.
   */
  static open(dir: string, instanceId: string, opts: OpenOptions = {}): Promise<ProjectSession> {
    return timed(
      'session.open',
      () => ProjectSession.openTimed(dir, instanceId, opts),
      (s) => ({ ok: !!s })
    )();
  }

  private static async openTimed(dir: string, instanceId: string, opts: OpenOptions): Promise<ProjectSession> {
    const lease = opts.lease?.dir === dir ? opts.lease : undefined;
    const s = lease ?? new ProjectSession(dir);
    const checking = perf.span('session.open.formatCheck');
    // A project from a newer version is never written to, not even its local folders. The scan of a warm start whose
    // lease this is stands for the files it read that are unchanged since (#4400).
    await assertKnownFormat(dir, s.scanReader(lease ? opts.scanned : null)).catch(async (e: unknown) => {
      // Nothing it read is held while the lease and its preview go.
      opts.scanned?.clear();
      s.scanned = null;
      // One found newer since it was leased lets the lease go, once its preview has.
      if (lease) {
        await opts.preview?.stop(s).catch(() => undefined);
        await s.releaseLock();
      }
      throw e;
    });
    // What the scan did not take (a document removed since) is let go: the scan's own texts are the open's now.
    opts.scanned?.clear();
    checking();
    const locking = perf.span('session.open.lock');
    // The lock comes first: recovery must never touch a project another window is editing, and a project
    // that turns out to be locked is opened read-only with nothing written.
    if (!lease) {
      await ensureDir(s.local());
      const lockErr = await s.acquireLock(instanceId, opts.force);
      locking();
      if (lockErr) throw lockErr;
    } else locking();
    try {
      // The fence's claim, the ownership check and the local folders made and flushed.
      const preparing = perf.span('session.open.prepare');
      // Recovery writes too, so it runs fenced like any command.
      await s.serialize(async () => {
        if (!(await s.stillOwner())) {
          const now = await readLock(s.local('lock.json')).catch(() => null);
          throw new ProjectLockedError(
            'The project was taken over while it was opening. Try again.',
            now ? judgeLock(s.local('lock.json'), now, instanceId, false).owner : { host: 'another computer', token: NO_LOCK }
          );
        }
        // A reopening of one project opens no other found in its folder (#6368), before anything is recovered or written.
        const other = opts.projectId ? await otherProjectIn(dir, opts.projectId) : null;
        if (other) throw Object.assign(new Error('A different project is in the folder.'), { replacedBy: other.name });
        await s.ensureLocalDirs();
        preparing();
        await s.openLocked(opts.preview, opts.shown, opts.sweepLater, opts.adoptTheme);
      });
      // Queued now, so it runs ahead of every command asked for once the open is done.
      if (opts.sweepLater) void s.collectGarbage().catch(() => undefined);
    } catch (e) {
      // A preview started for this opening has gone before the lock does.
      await opts.preview?.stop(s).catch(() => undefined);
      await s.releaseLock();
      throw e;
    }
    return s;
  }

  /**
   * Take `dir`'s lock for a project not opened yet, so its preview can start before the author opens it (#1767): only
   * when no lock is there at all, so no other app's (or a stale one) is ever judged or retired for it, and only in a
   * project whose local folder is there already, so nothing is made for it. Null when that cannot be had. The session
   * holds nothing else: an open given it (OpenOptions.lease) carries on with it, and otherwise releaseLock lets it go.
   */
  static async lease(dir: string, instanceId: string): Promise<ProjectSession | null> {
    const s = new ProjectSession(dir);
    if (!(await s.leaseLock(instanceId).catch(() => false))) return null;
    return s;
  }
  /**
   * Run `fn` holding `dir`'s lock, for a project that is not open (#3837: restoring one that won't open from a saved
   * version), as one command under the lock's claim, then let the lock go. A lock another live app holds is never
   * taken: its error comes back instead and `fn` never runs.
   */
  static async whileLocked<T>(
    dir: string,
    instanceId: string,
    fn: () => Promise<T>
  ): Promise<{ locked: ProjectLockedError } | { done: T }> {
    const s = new ProjectSession(dir);
    const locked = await s.acquireLock(instanceId, false, true);
    if (locked) return { locked };
    try {
      return {
        done: await s.serialize(async () => {
          // Taken over between acquiring it and the claim: nothing is written.
          if (!(await s.stillOwner()))
            throw new ProjectLockedError('Another app took this project over, so nothing was changed.', {
              host: 'another app',
              token: NO_LOCK
            });
          return fn();
        })
      };
    } catch (e) {
      if (e instanceof ProjectLockedError) return { locked: e };
      throw e;
    } finally {
      await s.releaseLock().catch(() => undefined);
    }
  }

  private leaseLock(instanceId: string): Promise<boolean> {
    return projectLocking.leaseLock(this.host, instanceId);
  }

  /**
   * Why opening `dir` could not use a preview started before it was opened, or null when it could (#1767): a project
   * from a newer version (opened read-only, and never written to), one whose opening changes its files before its
   * preview would start (an interrupted save or assistant run to finish, library files an export held out for drafts
   * to put back), or one whose open starts no preview (a document the open needs that cannot be read, a theme it
   * cannot use). Only reads. `keep` keeps the texts its format scan read from settled files, for the open that may take
   * the warm start over (OpenOptions.scanned, #4400).
   */
  static async previewBeforeOpen(dir: string, keep?: KeptScan): Promise<string | null> {
    const there = (path: string) =>
      fs.lstat(path).then(
        () => true,
        () => false
      );
    if (await there(join(dir, LOCAL_DIR, 'journal.json'))) return 'an interrupted save is to be finished';
    if (await there(join(dir, LOCAL_DIR, 'sessions', 'active-run.json'))) return 'an interrupted assistant run is to be finished';
    if (await cliChangeCutShort(dir)) return 'a change made with the siteorigin CLI is to be put back';
    if (await there(join(dir, DRAFT_ASSETS_DIR))) return 'library files kept aside for drafts are to be put back';
    if (await there(join(dir, CODE_MARKERS_FILE))) return 'the editor’s markers are to be put back in the project’s own code';
    // Only a document that is a file of its own: never read through a link (a pipe at its end would hold this forever).
    const doc = async (rel: string): Promise<unknown> => {
      const path = join(dir, rel);
      if (
        !(await fs.lstat(path).then(
          (st) => st.isFile(),
          () => false
        ))
      )
        return undefined;
      return fs.readFile(path, 'utf8').then(
        (t) => JSON.parse(t) as unknown,
        () => undefined
      );
    };
    const [manifest, site, tokens, assets] = await Promise.all(
      [MANIFEST_FILE, `${DOC_DIR}/site.json`, `${DOC_DIR}/tokens.json`, `${DOC_DIR}/assets.json`].map(doc)
    );
    const themeId = (site as { themeId?: unknown } | undefined)?.themeId;
    if (![manifest, site, tokens, assets].every((d) => d && typeof d === 'object') || typeof themeId !== 'string')
      return 'a document its open needs cannot be read';
    // As the read takes it: a theme lock that is not there is the theme's own release, one that cannot be read fails.
    const lock = (await there(join(dir, DOC_DIR, 'theme-lock.json'))) ? await doc(`${DOC_DIR}/theme-lock.json`) : null;
    if (lock === undefined) return 'a document its open needs cannot be read';
    if (themePinProblem({ site: { themeId }, themeLock: (lock ?? undefined) as Parameters<typeof themePinProblem>[0]['themeLock'] }))
      return 'its theme is not available here';
    try {
      await assertKnownFormat(dir, keep?.reader());
    } catch (e) {
      keep?.drop();
      return e instanceof ProjectFormatError ? 'it is in another project format' : 'its documents could not be read';
    }
    return null;
  }
  lockReadsMine(): Promise<boolean> {
    return projectLocking.lockReadsMine(this.host);
  }

  /**
   * Open a project for inspection only (another app holds its lock, its theme is not here, or its History can't be gone on
   * from). No lock is taken,
   * nothing is recovered or generated, and every command that would write is refused.
   */
  static async openReadOnly(dir: string, info: ReadOnlyInfo): Promise<ProjectSession> {
    const s = new ProjectSession(dir);
    s.readOnly = info;
    // A CLI change part way (cut short, or written while the CLI holds the lock) would read as the project's own, and so
    // would one that ran while the documents were read.
    if (await cliChangeCutShort(dir)) throw new ProjectFormatError(CLI_CHANGE_CUT_SHORT);
    const mark = await cliJournalMark(dir);
    const read = await readProject(dir);
    if (mark === null || (await cliJournalMark(dir)) !== mark) throw new ProjectFormatError(CLI_CHANGE_DURING_READ);
    s.state = read.state;
    s.cloudCopies = read.cloudCopies;
    if (read.cloudCopies.length) s.openNotes.push(cloudCopiesNote(read.cloudCopies.length));
    s.noteAbsentSources(read.state, read.raw);
    s.docs = stateToDocs(s.state);
    // A damaged record is read as none and left where it is, said as opening for editing would set it aside (#6421).
    const record = async (name: RecordName, text: Promise<string | null>) => {
      const parsed = parseRecord(name, dir, await text.catch(() => null));
      if (parsed !== 'damaged') return parsed;
      s.openNotes.push(damagedNote(name));
      return null;
    };
    const historyFile = (await record('history', readIfExists(s.local('history', 'history.json')))) as HistoryFile | null;
    s.history = usableHistory(historyFile);
    await s.versions.load().catch(() => undefined);
    await s.loadSavedCopies();
    s.repairFolders = await repairFolders(dir);
    await s.loadPartialSave();
    const local = await record('state', readIfExists(s.local('state.json')));
    // The later of the two records: a save that records History records its revision there instead (HistoryFile.revision).
    // One recorded that isn't a whole number is none, as a reload takes it: the editor sends it back with each edit.
    const recorded: unknown = local ? local.revision : s.revision;
    s.revision = Math.max(
      Number.isSafeInteger(recorded) && (recorded as number) >= 0 ? (recorded as number) : 0,
      historyRevision(historyFile)
    );
    return s;
  }

  /**
   * Documents the format scan read, by project-relative path, each with the stat of the file it was read from. Kept
   * only for the open that follows the scan, which uses a text instead of reading its file again while the file's
   * stat is still that one (stillScanned).
   */
  private scanned: Map<string, ScannedDoc> | null = null;
  private scanReader(held?: Map<string, ScannedDoc> | null): DocReader {
    return projectLocking.scanReader(this.host, held);
  }
  private stillScanned(): Promise<Map<string, string>> {
    return projectLocking.stillScanned(this.host);
  }

  private async openLocked(
    preview?: OpenOptions['preview'],
    shown?: (s: ProjectSession) => Promise<void>,
    sweepLater = false,
    adoptTheme?: ThemeAdoption
  ) {
    // oxlint-disable-next-line typescript/no-this-alias -- the long open sequence reads the session as `s` throughout
    const s = this;
    const dir = this.dir;
    const recovering = perf.span('session.open.recover');
    await s.loadSavedCopies();
    s.repairFolders = await repairFolders(dir);
    await s.loadConflicts();
    // Before recovery, which adds to it: a save set aside part way at an earlier opening is told of until checked (#6425).
    await s.loadPartialSave();
    // A change the project CLI (#4576) left part way is the CLI's to put back: opened, its files would read as an edit.
    if (await cliChangeCutShort(dir)) throw new ProjectFormatError(CLI_CHANGE_CUT_SHORT);
    // Both recoveries run before the documents are first read: a file a crash left broken may be one they restore.
    const journaled = await s.recoverJournal();
    if (journaled === 'finished') s.finishedSaveOnOpen = true;
    // Or one finished at an opening the app stopped during before the backup it owes was on record (#6494).
    else if (existsSync(s.local(BACKUP_OWED))) s.finishedSaveOnOpen = true;
    s.backupOwedNote = await readIfExists(s.local(BACKUP_OWED));
    // An AI request it could not roll back yet is never taken for finished: the save is unfinished, so nothing more is
    // written (no Undo, backup or sweep) until Retry or a later open rolls it back (#6442). A save left unfinished as its
    // run's record could not be read whole leaves the run as it is too: the save may be the one that finishes it (#6529).
    if (journaled === 'unfinished' || (await s.recoverInterruptedRun()) === 'unfinished') s.unsettled = true;
    recovering();
    // The update the author asked for, recorded before anything reads the lock: a lock changed since it was shown is
    // left as it is, and the project opens read-only again, saying why.
    if (adoptTheme) {
      const refused = await writeAdoptedThemeLock(dir, adoptTheme);
      if (refused) throw new ThemeUnavailableError(refused);
    }
    // Whatever recovery restored (the configuration among it) is in place: the preview's checks that change nothing
    // run from here while the documents are read, so its start below waits on little (#4396).
    preview?.prepare?.(s);
    // A record of the project's own that is damaged is no reason to keep the site shut (#6421): kept aside, it is none.
    s.openNotes.push(...(await setAsideDamagedRecords(dir)));
    // The documents as last saved. A record there but unreadable just now (#6469) is left as it is for the next opening.
    const saved = await readPresent(s.local(SAVED_DOCUMENTS_FILE)).catch(() => false as const);
    s.recordUnread = saved === false;
    s.recordText = saved || null;
    const record = saved === false ? null : readSavedDocuments(saved);
    // A History there but unreadable just now is never taken for none (#6424), nor one still damaged that could not be set
    // aside, nor one that is an earlier list than the documents were last recorded after (#6532), read before a sync
    // caught up. The project opens read-only instead: no step is made that the list doesn't know of, nothing only its
    // steps name is collected, and neither it nor the record that tells an earlier one is written over.
    const listed = await readHistoryFile(s.local('history', 'history.json'));
    const history = parseRecord('history', dir, listed || null);
    if (listed === false || history === 'damaged') throw new HistoryUnavailableError(HISTORY_UNREADABLE);
    const historyFile = history as unknown as HistoryFile | null;
    if (historyFile && historyBehind(record, historyRevision(historyFile))) throw new HistoryUnavailableError(HISTORY_BEHIND);
    // The list an earlier session was waiting for, in place of the later one it wrote: that one may come back in turn (read
    // before a sync put it back, say), so it is watched for, and what it names kept, as with no list.
    const early = !!historyFile && laterAwaited(record, historyRevision(historyFile));
    if (early) {
      const later = latestListed(record);
      s.ownList = new OwnList(s.local('history', 'history.json'), later, later);
      s.ownList.writing(listed!);
    } else if (listed === null) {
      // The latest one known is waited for, which the record never forgets: with a second lost since, the first is an
      // earlier one like any other.
      const later = latestListed(record);
      s.ownList = new OwnList(s.local('history', 'history.json'), record?.listed ?? null, later < 0 ? null : later);
    }
    if (s.ownList || (await historyKeptAside(dir)))
      s.unlisted = await unlistedIn(s.local('history', 'blobs'), join(dir, 'static', 'assets'));
    // A document saved before that is gone from the folder now is held as last saved before the documents are read, so
    // it is read as the project's and its absence never passes for a change (#6376).
    // The one awaited knows nothing of what was saved without it, nor does one that came where none was known of: one with
    // none of the session's steps, or (with nothing saved since the record, as state.json tells) no list recorded, or
    // another than the session's own.
    const at = historyFile && historyRevision(historyFile);
    const list = usableHistory(historyFile);
    const other = !!record && (record.listed === null || (!!record.removed && !listedBeside(record, list, at)));
    const came = other && (strangerTo(record, list) || (await s.recordedRevision()) <= record.revision);
    const unknowing = at === null || early || came || at === record?.awaited;
    const missing = await s.holdMissingDocuments(historyFile, record, unknowing);
    const reading = perf.span('session.open.read');
    // Missing as this open or an earlier one found: any may since have become inconsistent with the folder.
    const held = s.conflicts.filter((c) => c.reason === MISSING_AT_OPEN).map((c) => c.path);
    // A read that a fault in the folder stopped (a listing or a file that could not be read) says nothing of the held
    // documents: the opening stops, and they stay held for the next (#6469). One that a passing fault may have misled (a
    // file read as missing) is made again before they are let go.
    const withHeld = async () =>
      readProject(dir, { overlay: s.pending, known: await s.stillScanned() }).then(
        (r) => (held.length && s.fatalProblems(r.state).length ? null : r),
        (e: unknown) => {
          if (!held.length || !inconsistent(e)) throw e;
          return null;
        }
      );
    let read = (await withHeld()) ?? (held.length ? await withHeld() : null);
    // Held, they leave the project unreadable or inconsistent (an entry moved to another collection, its ID there now; a
    // page the page order no longer lists): let go, so the folder opens as it is, as it did before any was held. The
    // project's notes (its brief, to-do list, welcome note and author directory, #6483) are held still unless they too
    // leave it so: a page gone with its place in the page order takes no to-do list with it. Only once the folder has
    // been read without them are they let go, so a fault in that read leaves them held too (#6469).
    if (!read) {
      const notes = held.filter(isRecordedNote);
      const without = (kept: string[]) => {
        const overlay = new Map(s.pending);
        for (const path of held) if (!kept.includes(path)) overlay.delete(path);
        return overlay;
      };
      read = notes.length ? await readProject(dir, { overlay: without(notes) }).catch(() => null) : null;
      if (read && s.fatalProblems(read.state).length) read = null;
      const kept = read ? notes : [];
      if (!read) read = await readProject(dir, { overlay: without([]) });
      for (const path of held) if (!kept.includes(path)) s.releaseConflict(path);
      await s.saveConflicts();
      // Said of only those this opening found missing: one held by an earlier opening was said then.
      const keptNotes = kept.filter((path) => missing.held.includes(path) && s.pending.has(path));
      const named = keptNotes.map((path) => ({ path, text: s.pending.get(path)! }));
      missing.note = named.length || s.lostDocs.size ? missingNote(named, s.lostDocs.size) : null;
    }
    if (missing.note) s.recoveryNotes.push(missing.note);
    s.state = read.state;
    s.cloudCopies = read.cloudCopies;
    if (read.cloudCopies.length) s.openNotes.push(cloudCopiesNote(read.cloudCopies.length));
    s.noteAbsentSources(read.state, read.raw);
    s.docs = stateToDocs(s.state);
    if (listed === null && latestListed(record) < 0) s.unlistedDocs = new Set(record?.removed ?? []);
    s.noteFound(s.docs.keys());
    reading({ docs: s.docs.size });
    const loading = perf.span('session.open.localState');
    s.history = usableHistory(historyFile);
    s.listedRevision = historyFile && historyRevision(historyFile);
    // Before the first sweep, which collects what no saved version names.
    await s.versions.load();
    await s.recoverRestore();
    const cameNote = await s.copyCameBack(record);
    if (cameNote) s.recoveryNotes.push(cameNote);
    const manifestAt = Date.now();
    const manifest = await readTextAt(join(dir, 'siteorigin', 'generated-manifest.json'));
    if (manifest) perf.count('files.read');
    const generated = parseRecord('manifest', dir, manifest?.text);
    if (generated && generated !== 'damaged') {
      s.generated = generated as unknown as GeneratedManifest;
      if (manifest?.st && statTrusted(manifest.st, manifestAt, s.settleMs))
        s.manifestRead = { text: manifest.text, stamp: stampOf(manifest.st) };
    }
    const local = parseRecord('state', dir, await readIfExists(s.local('state.json')));
    // The later of the two records: a save that records History records its revision there instead (HistoryFile.revision).
    // One recorded that isn't a whole number is none, as a reload takes it: the editor sends it back with each edit. Nor
    // before the one the documents were last recorded at, so with no list here its revisions are never used again (#6424).
    const recorded: unknown = local && local !== 'damaged' ? local.revision : s.revision;
    s.revision = Math.max(
      Number.isSafeInteger(recorded) && (recorded as number) >= 0 ? (recorded as number) : 0,
      historyRevision(historyFile),
      record?.revision ?? 0,
      record?.listed ?? 0
    );
    // A branch a crash left without its conversation keeps nothing from the first sweep (#5168). After the revision is
    // known: letting it go rewrites History, which records the revision.
    await s.reconcileBranches();
    loading();
    // Validate the final state (after any rollback) before generating anything from it.
    const validating = perf.span('session.open.validate');
    // The save gate's checks alone (#4397): Project health's advice is worked out after the editor has the project.
    s.assertConsistent();
    validating();
    // A hold for a code component's file that a removal finished (a crash before the hold was let go) is let go now,
    // and one whose file went while the project was closed says so: only once the project read is sound.
    if (await s.reconcileHolds(s.state)) await s.saveConflicts();
    // Generating from another copy of the site's theme would restyle it before anyone edited anything.
    const pin = themePinProblem(s.state);
    if (pin) throw new ThemeUnavailableError(pin);
    // The library files an editable export kept aside for drafts (#1450) go back where the project uses them, before
    // anything looks for them: the preview, the publication, Project health's look at the library, the saved versions.
    const kept = keptDraftAssetsNote(await restoreDraftAssets(dir, s.state.assets.assets));
    if (kept) s.recoveryNotes.push(kept);
    // So do the editor's markers it took out of the project's own code components (#6503), before the preview reads them.
    if (!s.unsettled) {
      const code = await restoreCodeMarkers(dir, s.state, new Set(s.pending.keys()));
      if (code.state !== s.state) {
        s.state = code.state;
        s.docs = stateToDocs(s.state);
      }
      const changed = changedCodeNote(code.changed);
      if (changed) s.recoveryNotes.push(changed);
    }
    const forked = preview?.start(s);
    if (!shown) {
      // Looked at again after any wait for the preview's server: another app that took the project over meanwhile (it
      // is read-only here now) gets nothing written by this one. A look that could not tell writes, as it always did.
      if (forked) await forked();
      if (!forked || (await s.stillOwner()) || !s.readOnly) await s.publishGenerated(false, undefined, true);
    } else await s.publishShown(shown, forked);
    if (sweepLater) return;
    const sweeping = perf.span('session.open.sweep');
    await s.sweep();
    sweeping();
  }

  /** Refuse a project whose documents each read but don't fit together, so it is never edited, nor its site generated. */
  assertConsistent(): void {
    const fatal = this.fatalProblems(this.state);
    if (fatal.length)
      throw new InconsistentProjectError(
        `This project's documents are inconsistent, so it was not opened to protect your site: ${fatal
          .slice(0, 4)
          .map((d) => d.message)
          .join(' ')}`
      );
  }

  /** The revision state.json records: in a session that opened without History's file, that of its last save. */
  private async recordedRevision(): Promise<number> {
    const local = parseRecord('state', this.dir, await readIfExists(this.local('state.json')));
    return local && local !== 'damaged' && Number.isSafeInteger(local.revision) ? (local.revision as number) : 0;
  }

  /**
   * Hold each document the project last saved that is missing from its folder now (#6376, saved-documents.ts) as a
   * conflict with the version saved, and say so as the project opens: one removed in SiteOrigin Studio, or with the
   * siteorigin command-line tool, never is. `historyFile` is History's file as opening read it, and `record` what the
   * project last saved, each null for none. With `unknowing`, that History knows nothing of the steps the record was
   * written after (there is none, or it is one that was lost and is back): expectedBeside says what was saved. Nothing is held
   * when something was saved since: what that removed, nothing tells.
   */
  private async holdMissingDocuments(
    historyFile: HistoryFile | null,
    record: SavedDocuments | null,
    unknowing: boolean
  ): Promise<{ held: string[]; note: string | null }> {
    const none = { held: [], note: null };
    if (this.readOnly) return none;
    // With a record there but unreadable just now (#6469), what History has is held, as with no record.
    const history = historyFile && usableHistory(historyFile);
    const beside = async (r: SavedDocuments) =>
      (history && strangerTo(r, history)) || (await this.recordedRevision()) <= r.revision
        ? expectedBeside(r, history)
        : new Map<string, string>();
    const expected = record && unknowing ? await beside(record) : expectedDocuments(record, usableHistory(historyFile));
    for (const path of removedWithCli(await readCliJournal(this.dir).catch(() => null), record?.cli ?? null)) expected.delete(path);
    // Held already (conflicts.json): what Project health shows of it stands.
    for (const path of this.pending.keys()) expected.delete(path);
    if (!expected.size) return none;
    const held: Array<{ path: string; text: string }> = [];
    for (const path of await absentFiles(this.dir, [...expected.keys()])) {
      const text = await this.getBlob(expected.get(path)!).catch(() => null);
      // With no copy left to hold, it stays recorded and counted as missing until its file is back (missingHeld).
      if (text === null) this.lostDocs.set(path, expected.get(path)!);
      else {
        this.holdConflict(path, text, MISSING_AT_OPEN);
        held.push({ path, text });
      }
    }
    if (held.length) await this.saveConflicts();
    const note = held.length || this.lostDocs.size ? missingNote(held, this.lostDocs.size) : null;
    return { held: held.map((h) => h.path), note };
  }
  /**
   * Keep a saved copy of each document that only a record which came back names (SavedDocuments.came) and the project has
   * not, and say so. Never a conflict: what else a sync has yet to bring (History, a later record, the file itself) may
   * still tell of the document, and an offer made before it would stand in its way. One whose text is not there yet, or
   * can't be copied just now, stays recorded for a later opening.
   */
  private async copyCameBack(record: SavedDocuments | null): Promise<string | null> {
    if (this.readOnly || !record || !Object.keys(record.came).length) return null;
    const journal = await readCliJournal(this.dir).catch(() => null);
    const came = cameBack(record.came, this.history, journal);
    for (const path of this.docs.keys()) came.delete(path);
    // In a folder that can't be listed just now, nothing tells which are missing: all stay recorded.
    const missing = await absentFiles(this.dir, [...came.keys()]).catch(() => null);
    if (!missing) for (const [path, hash] of came) this.cameDocs.set(path, hash);
    let copied: Array<{ path: string; text: string }> = [];
    for (const path of missing ?? []) {
      const hash = came.get(path)!;
      // Kept before the record said so.
      if (this.savedCopies.some((c) => c.id === copyId(path, hash))) continue;
      const text = await this.getBlob(hash).catch(() => null);
      if (text === null) this.cameDocs.set(path, hash);
      else copied.push({ path, text });
    }
    try {
      await this.saveCopies(copied);
    } catch {
      for (const { path } of copied) this.cameDocs.set(path, came.get(path)!);
      copied = [];
    }
    return copiedNote(copied, [...this.cameDocs.keys()].filter((path) => !this.lostDocs.has(path)).length);
  }
  /** Documents missing as the project opened whose version saved is gone from History's store, by path, with its hash. */
  private lostDocs = new Map<string, string>();
  /** Those only a record that came back names, with no copy kept yet (SavedDocuments.came), by path, with their text's hash. */
  private cameDocs = new Map<string, string>();
  /** The record of saved documents as this session read or last wrote it: any other there came back. */
  private recordText: string | null = null;
  /** The record could not be read as the project opened: it is not written over while this session lasts. */
  private recordUnread = false;

  /**
   * Record the site's documents as saved (saved-documents.ts), each one's text stored first, as History's are. Not while
   * an AI request is at work (its documents may yet be put back), a save is unfinished, or the project is another app's.
   * Once a list came back (#6424) they are recorded as they were then, as the session closes: the next opening reads that
   * list, which knows nothing of what this session saved or removed.
   */
  private async keepSavedDocuments(): Promise<void> {
    if (this.recordUnread || this.unsettled) return;
    // Asked first: it may find the list back only now.
    const mine = await this.stillOwner();
    const back = !!this.ownList?.returned;
    if (back ? !(await this.lockStillMine()) : !mine || this.activeRun) return;
    const docs = (back && (this.docsAtReturn ?? this.activeRun?.before)) || this.docs;
    if (await this.checkFolder()) return;
    const hashes = this.designCache.leaves(docs);
    const stored = this.designCache.stored;
    const unknown = [...hashes].filter(([path, hash]) => isRecordedPath(path) && !stored.has(hash));
    if (unknown.length) {
      const there = new Set(await fs.readdir(this.local('history', 'blobs')).catch(() => [] as string[]));
      const blobs = new Map<string, string>();
      for (const [path, hash] of unknown) if (!there.has(`${hash}.json`)) blobs.set(hash, docs.get(path)!);
      await this.storeBlobs(blobs);
      for (const [, hash] of unknown) stored.add(hash);
    }
    // One missing with no copy to hold stays recorded while it is missing, so it is never taken for removed.
    const lost = [...this.lostDocs].filter(([path]) => !existsSync(join(this.dir, path)) && !hashes.has(path));
    this.lostDocs = new Map(lost);
    const cli = (await readCliJournal(this.dir).catch(() => null))?.lastTransactionId ?? null;
    // A record that came back, as the list may, is written over: what it names is kept in this one.
    if (this.ownList) {
      const there = await readPresent(this.local(SAVED_DOCUMENTS_FILE)).catch(() => null);
      const came = there === this.recordText ? null : readSavedDocuments(there);
      for (const [path, hash] of Object.entries({ ...came?.came, ...came?.docs })) this.cameDocs.set(path, hash);
    }
    const removedHere = clearedBy(this.history);
    for (const path of this.cameDocs.keys())
      if (hashes.has(path) || removedHere.has(path) || existsSync(join(this.dir, path))) this.cameDocs.delete(path);
    // What it removed: of those it found, and of any a step made and another cleared (one undone takes nothing away).
    const applied = this.unlistedDocs ? this.history.entries.slice(0, this.history.cursor) : [];
    const cleared = applied.flatMap((e) => Object.entries(e?.docs ?? {}).flatMap(([path, d]) => (d?.after === null ? [path] : [])));
    const gone = new Set([...(this.unlistedDocs ?? []), ...cleared.filter(isRecordedPath)].filter((path) => !docs.has(path)));
    // While the session is the one that opened without a list, the list that may come back (#6424) is the one recorded:
    // recorded as behind this session's own, it would open read-only once back.
    const awaited = this.ownList?.awaits(this.listedRevision) ?? null;
    const record = savedDocumentsOf(
      new Map([...hashes, ...lost]),
      this.history,
      // state.json may come back with the list, before it or after: its later revision is no save made since this record.
      this.ownList ? Math.max(this.revision, await this.recordedRevision(), back ? (awaited ?? 0) : 0) : this.revision,
      this.listedRevision ?? this.ownList?.known ?? null,
      awaited,
      this.unlistedDocs && [...gone].sort(),
      Object.fromEntries(this.cameDocs),
      cli
    );
    const text = JSON.stringify(record);
    await atomicWrite(this.local(SAVED_DOCUMENTS_FILE), text);
    this.recordText = text;
  }

  /**
   * The documents the project holds with SiteOrigin Studio's version whose files are not in its folder, by path: a
   * backup, made from the folder, leaves each out (#6376), and the last one made with it is kept (#6475).
   */
  missingHeld(): string[] {
    const paths: string[] = [];
    for (const [path, builder] of this.pending) if (builder !== null && !existsSync(join(this.dir, path))) paths.push(path);
    for (const path of new Set([...this.lostDocs.keys(), ...this.cameDocs.keys()]))
      if (!this.pending.has(path) && !existsSync(join(this.dir, path))) paths.push(path);
    return paths.sort();
  }

  /**
   * What became of a restore of a saved version a save stopped part way (#1155): its version finished and listed, or told
   * of, as opening finds it, and as Retry of the save finds it once that is finished (retrySave).
   */
  private async recoverRestore() {
    // The version of a restore the app stopped recording is finished first (#1155): listed, or told of.
    const recorded = await this.versions.recordPending().catch((): PendingOutcome => ({ state: 'unreadable' }));
    if (recorded.state === 'pending')
      this.recoveryNotes.push(
        `Restoring “${recorded.version}” finished, but the site as it left it is not in Saved versions yet. ${recorded.reason} It is added the next time the project opens or a version is saved. Your work from before is saved as “${recorded.backup}”.`
      );
    else if (recorded.state === 'moved')
      this.recoveryNotes.push(
        `Restoring “${recorded.version}” finished, but the project’s version history was changed by something else before the site as it left it was added, so both were left as they are. Your work from before is saved as “${recorded.backup}”.`
      );
    else if (recorded.state === 'unreadable')
      this.recoveryNotes.push('The version of a restore that was still being saved could not be read, so it was left as it is.');
    const interrupted = await this.versions.takeRestoring().catch(() => null);
    // A restore whose version was noted is told of by what became of that version, above.
    const owed = recorded.state === 'unreadable' ? undefined : recorded.op;
    // Or listed already: only the note of the restore was left behind.
    if (!interrupted || (interrupted.op && (interrupted.op === owed || this.versions.versions.some((v) => v.id === interrupted.op)))) {
      // Told of above, or nothing to tell.
    } else if (interrupted.settled)
      this.recoveryNotes.push(
        `Restoring “${interrupted.version}” finished, but the site as it left it could not be saved as a version of its own. Your work from before is saved as “${interrupted.backup}” in History, under Saved versions.`
      );
    else
      this.recoveryNotes.push(
        `Restoring “${interrupted.version}” was interrupted, so some of it may be missing. Your work from before is saved as “${interrupted.backup}” in History, under Saved versions.`
      );
  }

  /**
   * The open's publication once the editor has been given the project to show (OpenOptions.shown), still under the
   * open's claim and ahead of every later command: generating and checking the website's files waits until then, so the
   * documents reach the editor first. Shown, the open stands whatever happens here: a publication that fails leaves the
   * save unfinished, so nothing more is written until the project is reopened (publishInstalled).
   */
  private async publishShown(shown: (s: ProjectSession) => Promise<void>, forked?: () => Promise<void>) {
    this.conflictsBeforeOpen = [...this.conflicts];
    try {
      await shown(this).catch(() => undefined);
      // The preview's server is forked first (OpenOptions.preview): generating the files holds the main process.
      await forked?.();
      // Looked at again once the editor has the project: a takeover meanwhile gets nothing written by this app.
      if (!(await this.stillOwner())) return;
      await this.publishGenerated(false, undefined, true);
    } catch {
      if (!this.readOnly) this.unsettled = true;
    } finally {
      this.conflictsBeforeOpen = null;
    }
  }
  private ensureLocalDirs(): Promise<void> {
    return projectLocking.ensureLocalDirs(this.host);
  }

  /** The instance and per-acquisition token of the lock this session holds. */
  private lockOwner: string | null = null;
  private lockToken: string | null = null;
  /** none: never took a lock (project creation, tests); held; released: closed or taken over, so never writes again. */
  private lockState: 'none' | 'held' | 'released' = 'none';
  /** While a serialized command runs: whether it holds the claim on this lock's generation (no: another app does). */
  private fence: { claimed: boolean } | null = null;
  /** A serialized command is acquiring its claim. Resolves when the claim is known or the attempt failed. */
  private enteringFence: Promise<void> | null = null;
  /** In this app, one user of this generation's claim at a time: commands, checks made from outside them, heartbeats. */
  private claimMutex: Promise<void> = Promise.resolve();
  /** The last time written by the heartbeat; each beat writes a later one, whatever this computer's clock does. */
  private lastBeat = 0;
  acquireLock(instanceId: string, force: boolean | string = false, strict = false): Promise<ProjectLockedError | null> {
    return projectLocking.acquireLock(this.host, instanceId, force, strict);
  }
  stillOwner(): Promise<boolean> {
    return projectLocking.stillOwner(this.host);
  }
  private withOwnClaim<T>(fn: (claimed: boolean) => Promise<T>): Promise<T> {
    return projectLocking.withOwnClaim(this.host, fn);
  }
  private fenced<T>(fn: () => Promise<T>): Promise<T> {
    return projectLocking.fenced(this.host, fn);
  }
  checkFolder(): Promise<boolean> {
    return projectLocking.checkFolder(this.host);
  }
  private listStillOwn(): Promise<boolean> {
    return projectLocking.listStillOwn(this.host);
  }
  /** In a session that opened with no list any was known of: the recorded documents it, or one such before it, found. */
  private unlistedDocs: Set<string> | null = null;
  private noteFound(paths: Iterable<string>): void {
    for (const path of paths) if (isRecordedPath(path)) this.unlistedDocs?.add(path);
  }
  /**
   * The documents as this session last saved them, kept once it is read-only and they are no longer `docs` (#6424), or
   * null: what an AI request at work had changed is put back by the next opening, and one gone from the folder is missing.
   */
  private docsAtReturn: ReadonlyMap<string, string> | null = null;
  private keepAtReturn(): void {
    if (!this.ownList?.returned) return;
    this.docsAtReturn = new Map(this.activeRun?.before ?? this.docs);
  }
  private lockStillMine(): Promise<boolean> {
    return projectLocking.lockStillMine(this.host);
  }
  private noteReplaced(other: string, claimed?: boolean): Promise<void> {
    return projectLocking.noteReplaced(this.host, other, claimed);
  }
  private startHeartbeat(): void {
    return projectLocking.startHeartbeat(this.host);
  }
  refreshLock(): Promise<'mine' | 'lost' | 'unknown'> {
    return projectLocking.refreshLock(this.host);
  }
  /** `claimed` defaults to whether the command under way holds the claim, worked out where the check runs (session-lock.ts). */
  private checkLock(claimed?: boolean, beat = true): Promise<'mine' | 'lost' | 'unknown'> {
    return projectLocking.checkLock(this.host, claimed, beat);
  }
  private stopHeartbeat(): void {
    return projectLocking.stopHeartbeat(this.host);
  }
  releaseLock(): Promise<void> {
    return projectLocking.releaseLock(this.host);
  }

  // -------------------------------------------------------------------------
  // Blobs and journal: session-conflicts.ts
  // -------------------------------------------------------------------------

  private putBlob(content: string): Promise<string> {
    return canonicalConflicts.putBlob(this.host, content);
  }
  private blobWrites(blobs: Map<string, string>): Array<{ path: string; data: string }> {
    return canonicalConflicts.blobWrites(this.host, blobs);
  }
  private storeBlobs(blobs: Map<string, string>): Promise<void> {
    return canonicalConflicts.storeBlobs(this.host, blobs);
  }
  private getBlob(h: string): Promise<string> {
    return canonicalConflicts.getBlob(this.host, h);
  }
  private sourcePathOf(blob: string | null | undefined): Promise<string | null> {
    return canonicalConflicts.sourcePathOf(this.host, blob);
  }
  private diskContent(path: string): Promise<string | null> {
    return canonicalConflicts.diskContent(this.host, path);
  }
  private diskPresent(path: string): Promise<string | null> {
    return canonicalConflicts.diskPresent(this.host, path);
  }
  private removeCanonical(path: string): Promise<void> {
    return canonicalConflicts.removeCanonical(this.host, path);
  }

  // -------------------------------------------------------------------------
  // Canonical conflicts: session-conflicts.ts
  // -------------------------------------------------------------------------

  private holdConflict(
    path: string,
    builder: string | null,
    reason: string,
    run?: { attempted: Attempt | undefined },
    deletedCode?: { definitionId: string }
  ): void {
    return canonicalConflicts.holdConflict(this.host, path, builder, reason, run, deletedCode);
  }
  private releaseConflict(path: string): void {
    return canonicalConflicts.releaseConflict(this.host, path);
  }
  private saveConflicts(): Promise<undefined> {
    return canonicalConflicts.saveConflicts(this.host);
  }
  /** `read` is the record's text when the caller has read it; `strict` reads as a Retry does (session-conflicts.ts). */
  private loadConflicts(read?: string | null, strict = false): Promise<void> {
    return canonicalConflicts.loadConflicts(this.host, read, strict);
  }
  resolveConflict(
    path: string,
    choice: ConflictChoice,
    opts: ConvertOptions = {}
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; changed?: true }> {
    return canonicalConflicts.resolveConflict(this.host, path, choice, opts);
  }
  private convertEditedLocked(conflict: Conflict, opts: ConvertOptions): Promise<{ ok: boolean; message?: string; definitionId?: string }> {
    return canonicalConflicts.convertEditedLocked(this.host, conflict, opts);
  }
  private removeDeletedCodeLocked(conflict: Conflict): Promise<{ ok: boolean; message?: string }> {
    return canonicalConflicts.removeDeletedCodeLocked(this.host, conflict);
  }

  // -------------------------------------------------------------------------
  // Comparing conflict versions, and saved copies: session-conflicts.ts
  // -------------------------------------------------------------------------

  compareConflict(path: string): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
    return canonicalConflicts.compareConflict(this.host, path);
  }

  /**
   * Take the cloud drives' conflict copies a read of the folder found (#3836) as the ones to list: whether the list
   * changed, for the caller to say so.
   */
  noteCloudCopies(copies: CloudCopy[]): boolean {
    const key = (list: CloudCopy[]) => list.map((c) => `${c.kind}\0${c.path}\0${c.original}\0${c.originalMissing ? 1 : 0}`).join('\n');
    const changed = key(copies) !== key(this.cloudCopies);
    this.cloudCopies = copies;
    return changed;
  }

  /** The copies listed again from the folder as it is now, said when that changed; why not, when it cannot be read. */
  private async relistCloudCopies(): Promise<string | null> {
    try {
      if (this.noteCloudCopies((await readProject(this.dir, { overlay: this.pending })).cloudCopies)) this.emit('history');
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /**
   * A cloud drive's conflict copy beside its original, as text to compare (#3836): the original as the project holds it,
   * and the copy as it is on disk now. A copied folder is compared document by document, each under its name.
   */
  async compareCloudCopy(path: string): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }> {
    const copy = this.cloudCopies.find((c) => c.path === path);
    if (!copy) return { ok: false, message: 'That copy is no longer listed.' };
    const read = await this.readCloudCopy(copy);
    if (!read) return { ok: false, message: `${path} could not be read. Check that it is still there, then try again.` };
    const original = this.originalText(copy);
    // One gone since the copy was made is shown as missing, never as an empty file.
    // `token` names the two as compared, shown or not (too large to show, say): a choice made against it refuses either changed.
    return {
      ok: true,
      original: original === null ? { state: 'missing' } : textOf(original),
      copy: textOf(read.text),
      token: comparedDigest(original, read.text)
    };
  }

  /** The documents the project holds where `copy` stands, by path: its original's one, or each in the original folder. */
  private originalOf(copy: CloudCopy): Map<string, string> {
    if (copiesOneFile(copy)) return new Map(this.docs.has(copy.original) ? [[copy.original, this.docs.get(copy.original)!]] : []);
    return new Map([...this.docs].filter(([p]) => p.startsWith(`${copy.original}/`)));
  }

  /** The original of `copy` as it is compared, or null when the project holds none. */
  private originalText(copy: CloudCopy): string | null {
    const original = this.originalOf(copy);
    return original.size ? comparedText(copy, original) : null;
  }

  /** The documents `copy` holds now, by the project document each stands for, with the text they compare as; null when one cannot be read. */
  private async readCloudCopy(copy: CloudCopy): Promise<{ docs: Map<string, string>; text: string } | null> {
    const files = await cloudCopyFiles(this.dir, copy).catch(() => null);
    if (!files?.size) return null;
    const docs = new Map<string, string>();
    for (const [original, file] of files) {
      const read = await readFileAt(safeJoin(this.dir, file));
      if (typeof read === 'string') return null;
      docs.set(original, read.bytes.toString('utf8'));
    }
    return { docs, text: comparedText(copy, docs) };
  }

  /**
   * Settle a cloud drive's conflict copy (#3836). "original" keeps the project as it is; "copy" makes the copy's
   * documents the original's (a page whose original has gone goes back in the page order too), checked as any document
   * changed outside the app is, as one step of History that Undo takes back, with the original's documents kept under
   * Saved copies first (`saved`). Only the copy is taken: the rest of the project is the one the app holds, so an edit
   * made outside the app meanwhile makes it wait. Either way the copy then goes, whole, to the project's recovery folder
   * (`movedTo`). `expect`: the `token` of the comparison the author chose against; either side changed since is refused.
   */
  resolveCloudCopy(
    path: string,
    choice: 'original' | 'copy',
    expect?: string
  ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }> {
    return this.serialize(() =>
      this.publishing(async () => {
        if (!(await this.stillOwner())) return { ok: false, message: this.readOnly?.reason ?? LOCK_UNCHECKED };
        if (this.activeRun) return { ok: false, message: 'Stop the AI before settling a cloud copy.' };
        if (this.unsettled) return { ok: false, message: UNSETTLED };
        // Looked at again first: a copy listed may have been settled, replaced, or become a document of its own since.
        const unread = await this.relistCloudCopies();
        if (unread !== null)
          return { ok: false, message: `The project’s files could not be read to check the copy, so nothing was changed: ${unread}` };
        const copy = this.cloudCopies.find((c) => c.path === path);
        if (!copy) return { ok: false, message: 'That copy is no longer listed.' };
        const read = await this.readCloudCopy(copy);
        if (!read)
          return {
            ok: false,
            message: `${path} could not be read whole, so nothing was changed. Check that it is still there, then try again.`
          };
        const compared = comparedDigest(this.originalText(copy), read.text);
        if (expect !== undefined && compared !== expect)
          return {
            ok: false,
            message: `The copy or its original changed since you compared them, so nothing was changed. Compare again, then choose.`
          };
        let saved = 0;
        if (choice === 'copy') {
          if (contentModeOn(this.state) && copy.kind === 'component')
            return { ok: false, message: `Keeping a copy of a component changes the site’s design. ${CONTENT_MODE_UNLOCK}` };
          const original = this.originalOf(copy);
          const only = new Map([...this.docs, ...stateToAuthoredSources(this.state)]);
          for (const p of original.keys()) if (!read.docs.has(p)) only.delete(p);
          for (const [p, text] of read.docs) only.set(p, text);
          if (copy.kind === 'document') {
            const kept = await keptDocument(this.dir, this.state, copy.original, read.text);
            if (kept.problem !== undefined) return { ok: false, message: `The copy was not kept: ${kept.problem}` };
            for (const [p, text] of kept.docs) only.set(p, text);
          }
          // A page put back whose original was removed goes back where a new page goes: at the end of the page order.
          const pageId =
            copy.kind === 'page' && copy.originalMissing ? copy.original.slice(`${DOC_DIR}/pages/`.length, -'.json'.length) : null;
          if (pageId !== null && !this.state.site.pageOrder.includes(pageId))
            only.set(`${DOC_DIR}/site.json`, toJson({ ...this.state.site, pageOrder: [...this.state.site.pageOrder, pageId] }));
          let next: ProjectState;
          try {
            next = (await readProject(this.dir, { only })).state;
          } catch (e) {
            return { ok: false, message: `The copy could not be used, so nothing was changed: ${(e as Error).message}` };
          }
          const errors = this.introducedProblems(next);
          if (errors.length)
            return {
              ok: false,
              message: `Keeping the copy would leave the site inconsistent, so nothing was changed: ${errors
                .slice(0, 3)
                .map((d) => d.message)
                .join(' ')}`
            };
          const pin = themePinProblem(next);
          if (pin) return { ok: false, message: `The copy was not kept: ${pin}` };
          const uncredited = copy.kind === 'document' ? newAuthorReferencesProblem(this.state, next) : null;
          if (uncredited) return { ok: false, message: `The copy was not kept: ${uncredited}` };
          // An older copy of a component can lack an option placements chose since: they would quietly show its default.
          const lost = choicesLost(this.state, next);
          if (lost.length)
            return {
              ok: false,
              message: `The copy was not kept: ${lost[0]} Choose another option on those placements first, or keep the original.`
            };
          // Code a copy brings is checked as edited code read from disk is: with problems, it is not loaded.
          const code = (await this.editedSources(next)).find((e) => e.problem);
          if (code) return { ok: false, message: `The copy was not kept: ${code.message}` };
          for (const [p, text] of original) {
            if (read.docs.get(p) === text) continue;
            await this.saveCopy(p, 'canonical', 'builder', text);
            saved++;
          }
          const before = this.state;
          try {
            await this.persist(next, {
              label: 'Keep cloud copy',
              source: 'user',
              wholeProject: true,
              // A single document kept in Content mode passed its check (keptDocument), so Undo takes it back there too.
              ...(copy.kind === 'document' && contentModeOn(this.state) ? { contentMode: true } : {})
            });
          } catch (e) {
            const why = (e as Error).message;
            if (this.state !== before || this.unsettled)
              return { ok: false, message: `The copy could not be kept: ${why} Close and reopen the project to finish it.` };
            return {
              ok: false,
              message:
                e instanceof DiskConflictError
                  ? `${why} Nothing was changed.`
                  : `The copy could not be saved, so nothing was changed: ${why}`
            };
          }
        }
        // The copy moved is the one chosen: one replaced meanwhile stays where it is.
        const still = await this.readCloudCopy(copy);
        if (!still || still.text !== read.text) {
          if (choice === 'copy')
            return {
              ok: true,
              saved,
              message: `The copy was kept${saved ? ', and the version it replaced is under Saved copies' : ''}, but ${path} changed meanwhile, so it was left where it is.`
            };
          return { ok: false, message: `${path} changed meanwhile, so nothing was changed. Compare again, then choose.` };
        }
        let movedTo: string;
        try {
          movedTo = await archiveCloudCopy(this.dir, copy);
        } catch (e) {
          if (choice === 'copy')
            return {
              ok: true,
              saved,
              message: `The copy was kept${saved ? ', and the version it replaced is under Saved copies' : ''}, but ${path} could not be moved out of the project: ${(e as Error).message} Move it yourself.`
            };
          return { ok: false, message: `${path} could not be moved out of the project, so it is still there: ${(e as Error).message}` };
        }
        // Listed again from the folder: another copy of the same original may have one now, or none.
        this.cloudCopies = this.cloudCopies.filter((c) => c !== copy);
        await this.relistCloudCopies();
        this.emit('history');
        return { ok: true, movedTo, saved };
      })
    );
  }

  readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
    return canonicalConflicts.readSavedCopy(this.host, id);
  }
  dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    return canonicalConflicts.dismissSavedCopy(this.host, id);
  }
  restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    return canonicalConflicts.restoreSavedCopy(this.host, id);
  }
  private attemptContent(path: string): Promise<string | null | undefined> {
    return canonicalConflicts.attemptContent(this.host, path);
  }
  private saveAttempt(path: string): Promise<void> {
    return canonicalConflicts.saveAttempt(this.host, path);
  }
  private saveCopy(path: string, kind: Conflict['kind'], side: SavedCopy['side'], bytes: string | Buffer | null): Promise<void> {
    return canonicalConflicts.saveCopy(this.host, path, kind, side, bytes);
  }
  private saveCopies(docs: ReadonlyArray<{ path: string; text: string }>): Promise<void> {
    return canonicalConflicts.saveCopies(this.host, docs);
  }
  private loadSavedCopies(opts: { forWrite?: boolean } = {}): Promise<SavedCopy[]> {
    return canonicalConflicts.loadSavedCopies(this.host, opts);
  }
  private loadPartialSave(): Promise<PartialSave | null> {
    return canonicalConflicts.loadPartialSave(this.host);
  }
  private generatedContent(path: string): Promise<string | Buffer | undefined> {
    return canonicalConflicts.generatedContent(this.host, path);
  }
  refreshSiteIcons(): Promise<{ key: string; published: boolean; drawing: boolean } | null> {
    return canonicalConflicts.refreshSiteIcons(this.host);
  }
  checkGeneratedFiles(paths?: Iterable<string>): Promise<'busy' | 'checked'> {
    return canonicalConflicts.checkGeneratedFiles(this.host, paths);
  }
  prepareSiteIcons(): Promise<void> {
    return canonicalConflicts.prepareSiteIcons(this.host);
  }
  /** `dir` defaults to the project's folder (session-conflicts.ts). */
  siteIconSource(dir?: string): Promise<string> {
    return canonicalConflicts.siteIconSource(this.host, dir);
  }

  /** What the icons the last finished publication carried are made from, or null before any could be made. */
  get siteIconsPublished(): string | null {
    return this.iconsPublished?.key ?? null;
  }
  siteIconsDrawing(key: string): boolean {
    return canonicalConflicts.siteIconsDrawing(this.host, key);
  }
  siteIconsUnmakeable(key: string): boolean {
    return canonicalConflicts.siteIconsUnmakeable(this.host, key);
  }
  private diskConflict(e: DiskConflictError): NonNullable<ApplyResult['error']> {
    return canonicalConflicts.diskConflict(this.host, e);
  }
  private diffDocs(prev: Map<string, string>, next: Map<string, string>): Promise<HistoryEntry['docs']> {
    return canonicalConflicts.diffDocs(this.host, prev, next);
  }
  private sameAsVersion(path: string, disk: string | null, blob: string | null): Promise<boolean> {
    return canonicalConflicts.sameAsVersion(this.host, path, disk, blob);
  }
  /** A Retry passes `replayed`, which collects the files the replay leaves as the save meant (session-conflicts.ts). */
  private recoverJournal(replayed: Set<string> | null = null): Promise<'none' | 'set-aside' | 'finished' | 'unfinished'> {
    return canonicalConflicts.recoverJournal(this.host, replayed);
  }
  private markerFit(m: unknown, markerText: string): Promise<'fits' | 'other' | 'unfit'> {
    return canonicalConflicts.markerFit(this.host, m, markerText);
  }
  private recoverInterruptedRun(strict = false, putBack?: Set<string>): Promise<'unfinished' | undefined> {
    return canonicalConflicts.recoverInterruptedRun(this.host, strict, putBack);
  }
  private syncFoldersOf(paths: string[]): Promise<void> {
    return canonicalConflicts.syncFoldersOf(this.host, paths);
  }

  // -------------------------------------------------------------------------
  // Writing and publishing: session-writes.ts
  // -------------------------------------------------------------------------

  private writeAllDocs(): Promise<void> {
    return canonicalWrites.writeAllDocs(this.host);
  }
  private persist(next: ProjectState, opts: PersistOptions): Promise<SessionEvent> {
    return canonicalWrites.persist(this.host, next, opts);
  }
  private writeState(next: ProjectState, opts: PersistOptions): Promise<SessionEvent> {
    return canonicalWrites.writeState(this.host, next, opts);
  }
  private placeJournal(j: Omit<Journal, 'schemaVersion'>, beforeReplace: () => Promise<boolean>): Promise<void> {
    return canonicalWrites.placeJournal(this.host, j, beforeReplace);
  }
  private finishSave(
    documents: StagedWrite[],
    files: Array<{ path: string; data: string; still?: () => Promise<boolean> }>
  ): Promise<void> {
    return canonicalWrites.finishSave(this.host, documents, files);
  }
  private writeJournal(j: Omit<Journal, 'schemaVersion'>, beforeReplace?: () => Promise<boolean>): Promise<boolean> {
    return canonicalWrites.writeJournal(this.host, j, beforeReplace);
  }
  declaredPackages(): Promise<Set<string>> {
    return canonicalWrites.declaredPackages(this.host);
  }
  packageUsage(name: string): Promise<PackageUsage> {
    return canonicalWrites.packageUsage(this.host, name);
  }
  projectModules(state: ProjectState, files?: Map<string, string>, writes: ProjectState = state): (path: string) => boolean {
    return canonicalWrites.projectModules(this.host, state, files, writes);
  }
  appWrites(): (path: string) => boolean {
    return canonicalWrites.appWrites(this.host);
  }
  ownServerHook(): string | undefined {
    return canonicalWrites.ownServerHook(this.host);
  }
  private writtenFiles(state: ProjectState): Set<string> | null {
    return canonicalWrites.writtenFiles(this.host, state);
  }
  draftModules(source: string, definitionId?: string): (path: string) => boolean {
    return canonicalWrites.draftModules(this.host, source, definitionId);
  }
  private generate(state: ProjectState, instrument: boolean, today?: string, at?: number): Map<string, string> {
    return canonicalWrites.generate(this.host, state, instrument, today, at);
  }
  websiteFiles(): Map<string, string> {
    return canonicalWrites.websiteFiles(this.host);
  }
  private generateTimed(state: ProjectState, instrument: boolean, today?: string, at?: number): Map<string, string> {
    return canonicalWrites.generateTimed(this.host, state, instrument, today, at);
  }
  private seenHash(abs: string, looked?: Looked): Promise<string | undefined> {
    return canonicalWrites.seenHash(this.host, abs, looked);
  }
  private readHash(abs: string, keep?: (bytes: Buffer) => void): Promise<{ hash: string | null; stamp: string | null }> {
    return canonicalWrites.readHash(this.host, abs, keep);
  }
  private publishing<T>(fn: () => Promise<T>): Promise<T> {
    return canonicalWrites.publishing(this.host, fn);
  }
  private publishGenerated(initial: boolean, pre?: Pregenerated, reopen?: boolean): Promise<string[]> {
    return canonicalWrites.publishGenerated(this.host, initial, pre, reopen);
  }
  private publishGeneratedNow(initial: boolean, pre?: Pregenerated): Promise<string[]> {
    return canonicalWrites.publishGeneratedNow(this.host, initial, pre);
  }
  private recallSiteIcons(): Promise<IconInput | undefined> {
    return canonicalWrites.recallSiteIcons(this.host);
  }
  private recordSiteIcons(
    icons: { key: string; files: Map<string, Buffer> | null; standIn: boolean },
    hashes: Map<string, { hash: string }>
  ): Promise<void> {
    return canonicalWrites.recordSiteIcons(this.host, icons, hashes);
  }
  private writeManifest(files: Record<string, string>, pending?: Record<string, string>): Promise<void> {
    return canonicalWrites.writeManifest(this.host, files, pending);
  }
  restoreGeneratedFile(path: string): Promise<void> {
    return canonicalWrites.restoreGeneratedFile(this.host, path);
  }

  /**
   * Why a change to the documents would be refused now, ownership apart (which whileOwner sees to): a document in
   * conflict, or a save that did not finish. Null when none is.
   */
  get documentsBlocked(): string | null {
    if (this.pending.size) return 'Resolve the file conflicts in Project health before making more changes.';
    return this.unsettled ? UNSETTLED : null;
  }
  private writeBlocked(): Promise<ApplyResult | null> {
    return canonicalWrites.writeBlocked(this.host);
  }
  private restoreGeneratedLocked(path: string): Promise<void> {
    return canonicalWrites.restoreGeneratedLocked(this.host, path);
  }
  private publishInstalled(): Promise<string[]> {
    return canonicalWrites.publishInstalled(this.host);
  }
  private retireGeneratedLocked(path: string): Promise<void> {
    return canonicalWrites.retireGeneratedLocked(this.host, path);
  }
  codeFilesChangedLocked(paths: string[], write: () => Promise<void>, landed: () => boolean): Promise<string | null> {
    return canonicalWrites.codeFilesChangedLocked(this.host, paths, write, landed);
  }
  private saveLocalState(): Promise<void> {
    return canonicalWrites.saveLocalState(this.host);
  }
  private writeRevision(revision: number): Promise<void> {
    return canonicalWrites.writeRevision(this.host, revision);
  }

  // -------------------------------------------------------------------------
  // Commands (the edit pipeline stays here): session-commands.ts
  // -------------------------------------------------------------------------

  /** A save did not finish (see persist): nothing more is written until Retry (retrySave) or a reopen finishes it. */
  get saveUnfinished(): boolean {
    return this.unsettled;
  }
  writeFailure(e: unknown): WriteFailure | null {
    return sessionCommands.writeFailure(this.host, e);
  }
  private journalOf(revision: number): boolean {
    return sessionCommands.journalOf(this.host, revision);
  }

  /**
   * A save that failed, for the editor's save indicator: an unfinished one until Retry or a reopen finishes it (saying
   * why the last Retry failed, if one did), a failed one until a later save succeeds.
   */
  get saveFailure(): SaveFailure | null {
    if (this.unsettled)
      return {
        kind: 'unfinished',
        ...(this.failedSave ? { label: this.failedSave.label } : {}),
        message: UNSETTLED,
        ...(this.retryFailed ? { retryError: this.retryFailed } : {})
      };
    if (this.failedSave) return { kind: 'failed', ...this.failedSave };
    return this.partialSave ? { kind: 'partial', message: partialSaveMessage(this.partialSave) } : null;
  }

  /**
   * The author has checked the files a save set aside part way may have left out of step (#6425; SaveFailure
   * `partial`): it is no longer told of, and backups and exports go on.
   */
  settlePartialSave(): Promise<{ ok: boolean; message?: string }> {
    return canonicalConflicts.settlePartialSave(this.host);
  }

  /** Why the last Retry of the save that did not finish failed, until one finishes it (#3840). */
  private retryFailed: string | null = null;
  /** What a Retry that failed after finishing part of the save found to tell, told with the Retry that finishes it. */
  private retryNotes: string[] = [];
  /** A Retry that failed later on had finished the journal of the save that did not finish (RetrySaveResult.finished). */
  private retryFinished = false;
  /** The documents and files a Retry that failed later on changed, announced with the Retry that finishes the save. */
  private retryChanged = { docs: new Set<string>(), files: new Set<string>() };

  /**
   * Finish a save that did not finish without closing the project (#3840), as reopening it would: its journal is
   * finished (and an AI request it stopped is undone), the project is read again from its files, with the History, undo
   * position and revision they hold, and the website's files are written again from it. Saving goes on once it
   * succeeds, at a revision past any the editor was shown. One that fails leaves the save for another Retry, or a
   * reopen, to finish, with nothing more saved meanwhile, and says why, in its result and in the save indicator
   * (saveFailure).
   */
  retrySave(): Promise<RetrySaveResult> {
    // Even when the project's claim cannot be taken to start it: said in the same words.
    return this.serialize((): Promise<RetrySaveResult> => this.retrySaveLocked()).catch((e: unknown) => ({
      ok: false,
      message: retryFailureMessage(e, this.dir)
    }));
  }

  /**
   * What becomes of the save that stopped with the journal of `revision` on disk if the author leaves without it, and with
   * `discard`, its journal let go of when nothing of it reached the files (#6489; unfinishedSaveFate). Saving stays
   * stopped until Retry or a reopen, as it is for a save whose journal never took its place: the project is closing.
   */
  unfinishedSave(revision: number, discard: boolean): Promise<UnfinishedSaveFate> {
    return this.serialize(async (): Promise<UnfinishedSaveFate> => {
      // A request still running decides what becomes of its changes, which a journal saved into its checkpoint holds.
      if (this.activeRun) return { ok: true, fate: this.journalOf(revision) ? 'kept' : 'none' };
      if (discard && !(await this.stillOwner())) return { ok: false, message: this.readOnly?.reason ?? LOCK_UNCHECKED };
      const fate = await this.unfinishedSaveFate(revision, discard);
      if (fate === 'discarded') {
        // The save indicator names the change reopening finishes, and this one it no longer does.
        this.failedSave = null;
        this.journalInPlace = false;
      }
      return { ok: true, fate };
    }).catch((e: unknown) => ({
      ok: false,
      message: `The save that did not finish could not be checked${e instanceof Error && e.message ? `: ${e.message}` : '.'}`
    }));
  }

  private unfinishedSaveFate(revision: number, discard: boolean): Promise<'none' | 'kept' | 'discardable' | 'discarded'> {
    return canonicalConflicts.unfinishedSaveFate(this.host, revision, discard);
  }

  private async retrySaveLocked(): Promise<RetrySaveResult> {
    if (!this.unsettled) return { ok: true, finished: false, notes: [] };
    if (!(await this.stillOwner())) return { ok: false, message: this.readOnly?.reason ?? LOCK_UNCHECKED };
    // A request still running ends first: its rollback, which sees the save unfinished, leaves its marker for this.
    if (this.activeRun) return { ok: false, message: 'The AI is still working. Wait for it to finish, or stop it, then choose Retry.' };
    const noted = this.recoveryNotes.length;
    const changed = this.retryChanged;
    try {
      const published = await this.publishing(async () => {
        await this.reloadHolds();
        // Every file the replay leaves as the save meant, written now or already: the preview and its server are told
        // of them, as the save that stopped never told them.
        const replayed = new Set<string>();
        try {
          if ((await this.recoverJournal(replayed)) === 'finished') this.retryFinished = true;
          // And the project files the rollback of an AI request puts back (#6442), as a reopen's preview takes them.
          await this.recoverInterruptedRun(true, replayed);
        } finally {
          // Also those of a replay that stopped part way: what it wrote is on disk, and the preview shows it.
          for (const f of replayed) {
            changed.files.add(f);
            this.landing?.add(f);
          }
        }
        // As opening reads it: files still in conflict as SiteOrigin Studio's version, found sound before anything is
        // generated from it. Its History, revision and generated manifest are read as they are, or not at all: one
        // that cannot be read now is never taken for none.
        const read = await readProject(this.dir, { overlay: this.pending });
        const fatal = this.fatalProblems(read.state);
        if (fatal.length)
          throw new Error(
            `The project’s documents are inconsistent: ${fatal
              .slice(0, 4)
              .map((d) => d.message)
              .join(' ')}`
          );
        const pin = themePinProblem(read.state);
        if (pin) throw new Error(pin);
        // Read before anything is written: a damaged record is set aside only by a reopening, which says so (#6421).
        const record = async (name: RecordName, text: string | null) => {
          const parsed = parseRecord(name, this.dir, text);
          if (parsed === 'damaged')
            throw new Error(`${RECORD_PATHS[name]} is damaged. Close the project and open it again to set it aside.`);
          return parsed;
        };
        const listText = await readPresent(this.local('history', 'history.json'));
        const historyFile = (await record('history', listText)) as HistoryFile | null;
        // As opening tells them apart (#6424, #6532): one emptied, gone since it was last read or earlier than the one
        // last saved leaves the save unfinished, as one that can't be read does.
        if (listText === null ? this.listedRevision !== null : !historyFile) throw new Error(LIST_UNREAD);
        const savedText = await readPresent(this.local(SAVED_DOCUMENTS_FILE)).catch(() => null);
        const listed = historyFile && historyRevision(historyFile);
        if (listed !== null && (listed < (this.listedRevision ?? 0) || historyBehind(readSavedDocuments(savedText), listed)))
          throw new Error(LIST_EARLIER);
        if (!(await this.listStillOwn())) throw new Error(this.readOnly?.reason ?? LIST_UNREAD);
        const history = usableHistory(historyFile);
        const local = await record('state', await readPresent(this.local('state.json')));
        const generated = await record('manifest', await readPresent(join(this.dir, 'siteorigin', 'generated-manifest.json')));
        const recorded: unknown = local ? local.revision : 0;
        // The later of the two records, as opening takes it: a save that records History records its revision there
        // instead (HistoryFile.revision).
        const onDisk = Math.max(
          Number.isSafeInteger(recorded) && (recorded as number) >= 0 ? (recorded as number) : 0,
          historyRevision(historyFile)
        );
        const nextDocs = stateToDocs(frozen(read.state));
        for (const p of new Set([...this.docs.keys(), ...nextDocs.keys()])) if (this.docs.get(p) !== nextDocs.get(p)) changed.docs.add(p);
        // Past every revision the editor (or a guest) was shown, whatever it showed at it: recorded, so a reopen reads
        // the same revision.
        const revision = Math.max(onDisk, this.revision + 1);
        await this.writeRevision(revision);
        this.state = shareUnchanged(this.state, this.docs, read.state, nextDocs);
        this.docs = nextDocs;
        this.history = history;
        this.listedRevision = listed;
        this.revision = revision;
        // What the files the website's are generated into say is this app's, as a reopen reads it: a claim made only
        // in memory by the save that stopped is not one.
        this.generated = (generated as GeneratedManifest | null) ?? { generator: GENERATOR_VERSION, files: {} };
        this.manifestRead = null;
        this.noteAbsentSources(read.state, read.raw);
        for (const p of changed.docs) this.landing?.add(p);
        if (await this.reconcileHolds(this.state)) await this.saveConflicts();
        const files = await this.publishGenerated(false);
        // Every file the preview takes from this Retry (the project files the journal moved among them).
        for (const f of [...files, ...(this.landing ?? [])]) changed.files.add(f);
        return files;
      });
      for (const f of published) changed.files.add(f);
      // What became of a restore the save belonged to, told once the save is finished: one that fails before this
      // leaves it for the next Retry, or a reopen, to tell.
      await this.recoverRestore();
    } catch (e) {
      this.retryNotes.push(...this.recoveryNotes.splice(noted));
      this.retryFailed = retryFailureMessage(e, this.dir);
      // The save indicator says why at once, though the save was unfinished already.
      this.emit('save-failed');
      return { ok: false, message: this.retryFailed };
    }
    const notes = [...this.retryNotes, ...this.recoveryNotes.splice(noted)];
    const finished = this.retryFinished;
    this.retryNotes = [];
    this.retryFinished = false;
    this.retryChanged = { docs: new Set(), files: new Set() };
    this.retryFailed = null;
    this.failedSave = null;
    this.journalInPlace = false;
    // A switch it stopped in leaves the site to the conversation whose design it now holds (#5170).
    this.settleStoppedSwitch();
    this.unsettled = false;
    const changedDocs = [...changed.docs];
    this.emit('changed', {
      revision: this.revision,
      changedDocs,
      changedFiles: [...new Set([...changedDocs, ...changed.files])],
      label: 'Finish interrupted save',
      source: 'system'
    } satisfies SessionEvent);
    // History notes a finished step moves (#2000) follow it, and the preview's server starts again for the variables
    // a finished Undo of an AI step put back, as both do once a reopen finishes it.
    if (this.notesPending().length) this.emit('notes');
    const runFiles = [...changed.files].filter(isRunFile);
    if (runFiles.length) this.emit('run-files', runFiles);
    return { ok: true, finished, notes };
  }

  /**
   * The project's holds as a reopen reads them back (loadConflicts), before Retry finishes a save: those on record, less
   * any whose file has since been put back to SiteOrigin Studio's version. A hold made only in memory (by a Retry that
   * then failed before recording it) is decided again by the replay, as a reopen decides it, one on record that a failed
   * Retry let go of in memory alone is held again, and a file whose hold was settled since is the journal's to write
   * again. A record that cannot be read just now fails the Retry, with the holds as they were.
   */
  private async reloadHolds() {
    const text = await readPresent(this.local('conflicts.json'));
    const was = { pending: this.pending, attempts: this.attempts, conflicts: this.conflicts, loadedHolds: this.loadedHolds };
    this.pending = new Map();
    this.attempts = new Map([...was.attempts].filter(([path]) => !was.pending.has(path)));
    this.conflicts = was.conflicts.filter((c) => !was.pending.has(c.path));
    this.loadedHolds = new Set();
    try {
      await this.loadConflicts(text, true);
    } catch (e) {
      // Left as they were: the next Retry, or a reopen, reads them back again.
      Object.assign(this, was);
      throw e;
    }
  }

  /** Run `fn` while holding the writer lock, so no edit or regeneration lands while it reads the project. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.serialize(fn, false);
  }

  /**
   * Run `fn` only if this app still owns the project, holding the lock generation's claim throughout, so no takeover
   * can land between the check and `fn`. Says whether it ran.
   */
  whileOwner(fn: () => Promise<unknown>): Promise<boolean> {
    return this.serialize(async () => {
      if (this.lockState !== 'held' || !(await this.stillOwner())) return false;
      await fn();
      return true;
    });
  }

  /**
   * The themes were loaded again with a development release rebuilt (#3781): the website's files are made again from the
   * theme as it is now (its CSS and fonts among them) and the editor is sent the project, with its theme updates worked
   * out afresh. Nothing of the project's own changes. False when nothing can be written now (open read-only, another
   * app holds it, a conflict or an unfinished save): the files follow at the next change that can be saved.
   */
  themesReloaded(): Promise<boolean> {
    return this.serialize(async () => {
      if (await this.writeBlocked()) return false;
      const changedFiles = await this.publishGenerated(false);
      this.emit('changed', {
        revision: this.revision,
        changedDocs: [],
        changedFiles,
        label: 'Reload themes',
        source: 'system'
      } satisfies SessionEvent);
      return true;
    });
  }

  /**
   * The website's files made again when the day they were last made on has passed (#4227), as an export or publication
   * made now needs them: an index listing only entries dated today or later (or only those before), and its pages, term
   * archives and sitemap, follow today's date. So too once a scheduled entry's time has come since (#5504): its page,
   * the lists and feeds that show it. Nothing of the project changes. False when they were made today with the same
   * scheduled entries on the website, or when nothing can be written now (open read-only, another app holds it, a
   * conflict or an unfinished save): the files stay as they are until the next change that can be saved.
   */
  followToday(): Promise<boolean> {
    const stale = () =>
      this.filesDay !== undefined &&
      (this.filesDay !== todayDate() ||
        (this.filesAt !== undefined && scheduleClock(this.state, this.filesAt) !== scheduleClock(this.state)));
    if (!stale()) return Promise.resolve(false);
    return this.serialize(async () => {
      if (!stale() || (await this.writeBlocked())) return false;
      const changedFiles = await this.publishGenerated(false);
      if (changedFiles.length)
        this.emit('changed', {
          revision: this.revision,
          changedDocs: [],
          changedFiles,
          label: 'Follow today’s date',
          source: 'system'
        } satisfies SessionEvent);
      return true;
    });
  }

  /**
   * The themes the project needs while it is open: its own, and the one an AI run's checkpoint has, which stopping the run
   * puts back (#3781: a reload of development themes keeps both).
   */
  themeIdsInUse(): string[] {
    const ids = new Set([this.state.site.themeId]);
    if (this.activeRun) ids.add(this.activeRun.beforeState.site.themeId);
    return [...ids];
  }

  /**
   * The themes an install may not replace: those in use (themeIdsInUse), but for the project's own theme when it is open
   * read-only for want of it (#4993). Its pin can't be met by the themes registered, so nothing it saves comes from them,
   * and installing the release it needs is how it is repaired. An AI run's checkpoint keeps its theme either way.
   */
  themeIdsInstallsKeep(): string[] {
    const ids = new Set<string>();
    if (!this.readOnly || !themePinProblem(this.state)) ids.add(this.state.site.themeId);
    if (this.activeRun) ids.add(this.activeRun.beforeState.site.themeId);
    return [...ids];
  }

  /**
   * The digest of the release of `id` the project adopted, when an install may replace the theme's installed release
   * under it (#5350): its theme lock records the release by digest, that release is on this computer, loaded or kept,
   * and no AI run's checkpoint holds the theme. The install keeps the release it replaces, so the project keeps its own;
   * main checks that it will (a release SiteOrigin withdrew is not kept). Null otherwise.
   */
  adoptedReleaseFor(id: string): string | null {
    if (this.state.site.themeId !== id || this.activeRun?.beforeState.site.themeId === id) return null;
    const pin = lockPin(this.state);
    return pin && adoptedRelease(this.state)?.digest === pin.digest ? pin.digest : null;
  }

  /**
   * The releases the open project and an AI run's checkpoint record by digest (#5350): its theme's, and those its theme
   * definitions came from, a theme's it mixes sections in from included (lockPins, #5352), and the releases of its theme
   * it moved off while open, which Undo can take it back to (#5353). Kept whatever else holds.
   */
  themeReleasesInUse(): ReleasePin[] {
    const pins = [...lockPins(this.state), ...(this.activeRun ? lockPins(this.activeRun.beforeState) : []), ...this.releasesLeft];
    return pins.filter((p, i) => pins.findIndex((q) => q.id === p.id && q.digest === p.digest) === i);
  }

  /**
   * The releases of its theme the project moved off while open (#5353), whichever way (an update, an Undo, a branch
   * checked out): its History or a branch may take it back to each. The recent list adds them to those it records for
   * the project, so each is kept for it once it is closed too.
   */
  releasesMovedOff(): ReleasePin[] {
    return [...this.releasesLeft];
  }

  recordPublished(live: ProjectState, day?: string): Promise<string | null> {
    return sessionCommands.recordPublished(this.host, live, day);
  }
  setEditingMode(mode: 'full' | 'content'): Promise<ApplyResult> {
    return sessionCommands.setEditingMode(this.host, mode);
  }
  setPublishPostsLive(on: boolean): Promise<ApplyResult> {
    return sessionCommands.setPublishPostsLive(this.host, on);
  }
  setProjectName(name: string): Promise<ApplyResult> {
    return sessionCommands.setProjectName(this.host, name);
  }

  /** Commands run one at a time, each (unless it only reads) holding the lock generation's claim throughout. */
  private serialize<T>(fn: () => Promise<T>, writes = true): Promise<T> {
    // A write is the project's own, which follows today even when an export queued it (#4227); an export's exclusive
    // read of the project is its own, on the export's day (main/export-day.ts).
    const run = writes ? () => outsideExportDay(() => this.fenced(fn)) : fn;
    const p = this.writing.then(run, run);
    this.writing = p.catch(() => undefined);
    return p;
  }
  copy(
    pageId: string,
    nodeId: string | readonly string[],
    expectedRevision: number
  ): Promise<{ ok: boolean; clipboardId?: string; message?: string }> {
    return sessionCommands.copy(this.host, pageId, nodeId, expectedRevision);
  }

  /**
   * Validate and apply an edit batch. `runId` identifies the AI run that holds the writer lock;
   * manual edits are rejected while a run is active.
   */
  /**
   * `codeAllowed: false` refuses code, and copies that would make new code, as the project is when the batch applies.
   * `componentImport` is the checked package a `component.import` in the batch lands; only the main process's import has
   * one, for the editor or for the AI run that inserts a saved component.
   * `collectionWrite` is what the assistant's post tool may write in this one batch (see shared/collection-grant), and
   * `sourceWrite` the one source mapping or converter its source tool tested (see sources/grant.ts), and `briefWrite`
   * the one brief field its brief tool composed (see shared/brief), and `taskWrite` the to-do list changes its task tool
   * composed (see shared/tasks).
   * `formRouting` is the grant `grantFormRouting` gave when the user allowed an AI batch that changes where a contact
   * form sends: used up by this call, whatever it does.
   * `guard` (CommitOptions) is also asked as the batch's turn comes, with no state, so a grant already gone costs nothing.
   */
  apply(
    batch: EditBatch,
    opts: CommitOptions & {
      runId?: string;
      idempotencyKey?: string;
      codeAllowed?: boolean;
      componentImport?: ComponentImport;
      collectionWrite?: CollectionWriteGrant;
      sourceWrite?: SourceWriteGrant;
      sourceConnect?: SourceConnectGrant;
      sourceRemove?: SourceRemoveGrant;
      briefWrite?: BriefWriteGrant;
      taskWrite?: TaskWriteGrant;
      sourceSync?: SourceSyncGrant;
      formRouting?: FormRoutingGrant;
      /** The one change an assistant's Shopify tool composed (#3222), once the store was tested or read. */
      shopifyWrite?: ShopifyWriteGrant;
      /** The changes to the author directory an assistant's tool composed (#4332). */
      authorWrite?: AuthorWriteGrant;
      /**
       * A contributor's proposal the host decided to land (#4336): only the main process's editorial service gives it,
       * and the batch writes the one entry it names and the pictures promoted for it (see editorialSyncRefusal).
       */
      editorialSync?: EditorialSyncGrant;
      stillWanted?: () => boolean;
      /**
       * The font library's own import of a family it ships, for an AI run that chose it (#2284): only the main process's
       * importer sets it, so the files and the licence they record are the library's, never the assistant's word.
       */
      fontLibrary?: boolean;
      /**
       * The author's held edit, saved while AI run `runId` waits for their answer (#1281), with what each field it writes
       * held when they made it (`base`): it lands only while every one still holds that both in the project and in the
       * run's checkpoint, which it is saved into too. `imports` instead: images the author added as their answer (#1968),
       * new to both, saved into both the same way.
       */
      asking?: { runId: string; base: unknown[] } | { runId: string; imports: true };
      /**
       * A live session guest's change, made by them or by the AI for them (the host's word): an entry it adds takes no
       * author it was not given, not even its collection's default (#4327), as crediting an author is the host's.
       */
      guest?: boolean;
      /**
       * The change is folded into History rather than recorded as a step (PersistOptions.amendHistory): alt text written
       * automatically for a picture an import added (#4269), which Undo of the import takes with it. Only with `history: false`.
       */
      amendHistory?: boolean;
      /**
       * Only ask whether the batch would land (#4992): it is checked in its turn as it would be saved, every refusal
       * answered as it would be, and answered ok just before anything is saved, its Saved version included. Nothing of
       * the project changes. Site styles' theme picker asks it of a switch before offering one. Only for the editor's own
       * batch: no grant, run, idempotency key or held edit goes with it.
       */
      checkOnly?: boolean;
      /**
       * A variation's draft (#5176, DraftBase): the batch is checked against the draft as if it were the project, every
       * refusal answered as it would be, and the state it would leave is handed back in `draft.landed` instead of saved.
       * Nothing of the project changes, and the AI request holding the project, if any, is not asked about it.
       */
      draft?: DraftBase;
    }
  ): Promise<ApplyResult> {
    // A variation's draft (#5176): every check below reads the draft as the project, and nothing is saved.
    const draft = opts.draft ?? null;
    const base = (): ProjectState => draft?.state ?? this.state;
    const rev = (): number => draft?.revision ?? this.revision;
    // A form routing grant is good for one call at most, whichever way it goes, even one that never gets its turn. A
    // draft's batch never takes one: it is refused, and the grant stays for the site's own batch.
    const routingGrant = opts.formRouting && !draft ? this.routingGrants.take(opts.formRouting) : null;
    // A batch the engine can't read is refused at once (#4566): it never waits its turn, or takes the project's files
    // from another instance that holds them. Operations that cannot be written as JSON (a cycle, a BigInt) could never
    // be saved, and are refused before anything reads them.
    const checking = perf.on ? perfNow() : 0;
    let fingerprint: string;
    try {
      fingerprint = sha(JSON.stringify(batch.operations));
    } catch {
      return Promise.resolve({
        ok: false,
        revision: rev(),
        error: { code: 'INVALID_ARGUMENT', message: 'That change could not be read, so nothing was saved.', recoverable: false }
      });
    }
    const decoding = perf.span('session.validateOperations', { operations: batch.operations.length });
    const read = readOperations(batch.operations);
    decoding();
    if (!read.ok) return Promise.resolve({ ok: false, revision: rev(), error: read.error });
    const ops = read.ops;
    // Reading it is the edit's own work too, though done before it waits (edits.queueWait).
    const checkMs = perf.on ? perfNow() - checking : 0;
    // A draft's batch (#5176) reads nothing of the project as it is and lands in the draft alone: it never waits its turn
    // behind the project's own edits, or holds them up (its draft takes one batch at a time itself).
    const inTurn = (work: () => Promise<ApplyResult>, writes: boolean) => (draft ? work() : this.serialize(work, writes));
    // An edit's own work, once it is its turn (src/shared/perf.ts): the wait for that is the rest of controller.apply.
    return inTurn(
      timed(
        'session.apply',
        async (): Promise<ApplyResult> => {
          const refused = opts.guard?.(null);
          if (refused) return { ok: false, revision: rev(), error: refused };
          // A draft takes an AI request's own changes alone: nothing the editor, a guest, a sync or a review lands.
          if (
            draft &&
            (opts.source !== 'ai' ||
              opts.asking ||
              opts.steps ||
              opts.checkOnly ||
              opts.sourceSync ||
              opts.editorialSync ||
              opts.componentImport ||
              opts.formRouting ||
              opts.guest ||
              opts.guestName ||
              opts.amendHistory)
          )
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: DRAFT_REFUSED, recoverable: false }
            };
          if (!draft && opts.idempotencyKey && this.idempotency.has(opts.idempotencyKey)) {
            const prior = this.idempotency.get(opts.idempotencyKey)!;
            if (prior.fingerprint === fingerprint) return prior.result;
            return {
              ok: false,
              revision: rev(),
              error: { code: 'INVALID_ARGUMENT', message: 'That tool call ID was already used for a different request.', recoverable: true }
            };
          }
          if (!draft && opts.runId && this.activeRun?.id !== opts.runId)
            return {
              ok: false,
              revision: rev(),
              error: { code: 'CANCELLED', message: 'That AI request is no longer running.', recoverable: false }
            };
          const asking = opts.asking && !opts.runId && opts.source !== 'ai' ? opts.asking : null;
          if (opts.asking && (!asking || this.activeRun?.id !== asking.runId))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'CANCELLED', message: 'The AI request is no longer waiting for your answer.', recoverable: true }
            };
          if (!draft && this.activeRun && opts.runId !== this.activeRun.id && !asking)
            return {
              ok: false,
              revision: rev(),
              error: { code: 'BUSY', message: 'The AI is making changes. Stop it before editing.', recoverable: true }
            };
          if (batch.expectedRevision !== undefined && batch.expectedRevision !== rev())
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'STALE_REVISION',
                message: `Expected revision ${batch.expectedRevision} but the project is at ${rev()}. Read the latest state and try again.`,
                recoverable: true
              }
            };
          // A draft writes nothing of the project's, so nothing the project's files are waiting on holds it up.
          const blocked = draft ? null : await this.writeBlocked();
          if (blocked) return blocked;
          // Content mode (#2403) lets through only the site's content, from every way into the project. A sync writes its
          // collection's entries alone (sourceSyncRefusal), which is content.
          // A draft's documents are its design's, but Content mode is this working copy's as it is now (#5176): turned on or
          // off while a variation is tried, it holds from the next batch.
          const protectedDesign = opts.sourceSync ? null : contentModeRefusal(draft ? withEditingMode(base(), this.state) : base(), ops);
          if (protectedDesign)
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: protectedDesign.message, recoverable: true }
            };
          // A batch saved as steps is the editor's own, with a key for each of its operations, made at the revision it was
          // checked at. Only entries' fields are saved so: each step must be one the project would take alone, and a step of
          // other code could be one no check sees (code put back by the step after it is never compiled).
          const steps = opts.steps;
          if (
            steps &&
            (!Array.isArray(steps) ||
              !steps.length ||
              steps.length !== ops.length ||
              !Array.from(steps, (k) => typeof k === 'string' && k.length > 0).every(Boolean) ||
              ops.some((o) => o.type !== 'entry.update') ||
              batch.expectedRevision === undefined ||
              opts.runId ||
              opts.asking ||
              opts.source === 'ai' ||
              opts.history === false)
          )
            return {
              ok: false,
              revision: rev(),
              error: { code: 'INVALID_ARGUMENT', message: 'That change could not be saved as separate steps.', recoverable: false }
            };
          // Saved while the AI waits: only a typed edit of fields that hold, in the project and in the run's checkpoint, what
          // the author saw. One the run changed, or on something the run made, waits for the request to end.
          if (asking) {
            const refusal =
              'imports' in asking
                ? answerImportRefusal(base(), this.activeRun!.beforeState, ops)
                : heldRefusal(base(), this.activeRun!.beforeState, ops, asking.base);
            if (refusal) return { ok: false, revision: rev(), error: refusal };
          }
          // Checked here, in turn with every other edit and with the editor's clipboard, so what it copies is what lands.
          const importing = ops.some((o) => o.type === 'component.import');
          // A package is read and checked in the main process (the editor's import, or a saved component an AI run inserts,
          // #1970), which is the only way one reaches a project: a batch of the model's own never carries the checked package.
          if (importing && (opts.source === 'ai' || opts.runId) && !opts.componentImport)
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only the editor can import a component package. Ask the user to import it from the component library.',
                recoverable: true
              }
            };
          // An import is a change of its own (its images and the package), checked against the project as it stands.
          if (
            importing &&
            (ops.filter((o) => o.type === 'component.import').length !== 1 ||
              ops.some((o) => o.type !== 'asset.add' && o.type !== 'component.import'))
          )
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'INVALID_ARGUMENT',
                message: 'A component package is imported as a change of its own, with only its images.',
                recoverable: true
              }
            };
          // The parts and slots each code source in the batch shows, read from its syntax tree before the batch is applied,
          // so its own later operations can fill a slot or style a part the code just gained.
          const names = new Map<string, CodeContractNames | null>();
          /** The code sources whose names the batch reads, as the themes loaded now have them. */
          const reading = () => {
            const sources = new Set<string>();
            for (const op of ops)
              if ((op.type === 'component.createCode' || op.type === 'component.updateSource') && typeof op.source === 'string')
                sources.add(op.source);
            // A theme switch asks which slots each code component of both themes shows, so content a placement holds in a
            // slot the new code never renders is reported before it is lost. The current theme's own versions are read too:
            // an earlier operation of the batch may install or refresh one.
            if (ops.some((o) => o.type === 'theme.apply')) {
              const targets = new Set([base().site.themeId, ...ops.flatMap((o) => (o.type === 'theme.apply' ? [o.themeId] : []))]);
              const switching = [
                ...Object.values(base().components).filter((d) => d.owner === 'theme'),
                ...listThemes()
                  .filter((t) => targets.has(t.id))
                  .flatMap((t) => t.components)
              ];
              for (const d of switching)
                if (d.kind === 'code' && Object.keys(d.slots ?? {}).length && typeof d.source === 'string') sources.add(d.source);
            }
            return [...sources].filter((source) => !names.has(source));
          };
          // Read together, so the compile workers share them (#4280); again for a theme updated while they were read, so the
          // switch applies the themes it read.
          for (let pass = 0, generation = -1; generation !== packsGeneration() && pass < 3; pass++) {
            generation = packsGeneration();
            const read = reading();
            (await Promise.all(read.map((source) => codeContractNames(source)))).forEach((n, i) => names.set(read[i], n));
          }
          // A sync of an external source writes its collection's entries, and nothing else: only the main process's sync
          // gives the grant, never an AI run's own batch. The main process syncs for a run (#1964) as the system, under its ID.
          if (opts.sourceSync && opts.source === 'ai')
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: 'Only a sync can write a synced collection.', recoverable: false }
            };
          const syncRefusal = opts.sourceSync ? sourceSyncRefusal(ops, opts.sourceSync) : null;
          // A sync or an editorial decision its project stopped wanting while this waited its turn (it is closing) lands nothing.
          if ((opts.sourceSync || opts.editorialSync) && opts.stillWanted && !opts.stillWanted())
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'CANCELLED',
                message: opts.sourceSync ? 'The sync was stopped.' : 'The decision was stopped.',
                recoverable: false
              }
            };
          if (syncRefusal)
            return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: syncRefusal, recoverable: false } };
          // A contributor's proposal lands only as the host's own decision, from the main process: never an AI run's batch,
          // a guest's, a sync's or steps of an edit, and only the entry and pictures it was granted.
          if (opts.editorialSync) {
            const editorial =
              opts.source !== 'user' ||
              opts.runId ||
              opts.asking ||
              opts.sourceSync ||
              opts.guest ||
              opts.guestName ||
              opts.guard ||
              opts.steps
                ? 'Only the host’s decision lands a contributor’s proposal.'
                : editorialSyncRefusal(base(), ops, opts.editorialSync);
            if (editorial) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: editorial, recoverable: false } };
          }
          const context = {
            clipboards: this.clipboards,
            // A theme update reads its code versions as its offer did, from what is kept of them (code-names-cache).
            codeNames: (source: string) => names.get(source) ?? cachedCodeNames(source),
            ...(opts.componentImport ? { componentImport: opts.componentImport } : {}),
            ...(opts.sourceSync ? { sourceSync: opts.sourceSync } : {}),
            ...(perf.on ? { span: (name: string) => perf.span(name) } : {}),
            // Who made it, from how it reached the session: the components it creates record it (#3461).
            author: opts.source === 'ai' || opts.runId ? ('ai' as const) : ('user' as const),
            ...(opts.guest || opts.guestName ? { guest: true } : {}),
            // A contributor's new title leaves the address to the host, as a guest's does (#6936).
            ...(opts.editorialSync ? { editorial: true } : {})
          };
          const code = opts.codeAllowed === false ? developerModeRefusal(base(), ops, context) : null;
          if (code)
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: `${code} Turn on Developer mode in Settings to work with code.`, recoverable: true }
            };
          // Paste places what the editor copied; an AI run never sends it.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'node.paste'))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'INVALID_ARGUMENT', message: 'node.paste is only for the editor. Use node.copy.', recoverable: true }
            };
          // A lock is the author's (#2404): only the editor locks or unlocks a section, never an AI run.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'node.setLocked'))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: 'Only the author can lock or unlock a section, in the editor.', recoverable: true }
            };
          // The project brief is the author's own (#518): the assistant reads it as background (#519), and changes it only
          // as its brief tool composed, when the author asked (#1407).
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'brief.update')) {
            const refused = opts.briefWrite
              ? briefWriteRefusal(ops, opts.briefWrite, base().brief)
              : 'The project brief can only be changed in the editor, or with update_project_brief when the author asks for it.';
            if (refused) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          }
          // The site's author directory (#4325): a run changes it only as its author tool or replace_site_text composed (#4332).
          if ((opts.source === 'ai' || opts.runId) && ops.some(isAuthorOp)) {
            const refused = authorWriteRefusal(ops, opts.authorWrite);
            if (refused) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          }
          // Project health's rules (#4553) are the team's choice of what to be told about: changed in the editor alone.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'health.setRule'))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: 'Project health checks can only be changed in the editor.', recoverable: true }
            };
          // What a WordPress import found (#5770) is recorded by the import itself, and put away in the editor alone.
          if ((opts.source === 'ai' || opts.runId) && ops.some(isWordpressMigrationOp))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'The WordPress migration record can only be changed by an import or in the editor.',
                recoverable: true
              }
            };
          // The handover note is the author's word to whoever the project goes to (#2406): written in the editor alone.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'handover.update'))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: 'The handover note can only be changed in the editor.', recoverable: true }
            };
          // The project's to-do list is the author's (#1927): the assistant changes it only as its task tool composed, when
          // the author asked (#1928).
          if ((opts.source === 'ai' || opts.runId) && ops.some(isTaskOp)) {
            const refused = opts.taskWrite
              ? taskWriteRefusal(ops, opts.taskWrite)
              : 'The project’s to-do list can only be changed in the editor, or with update_project_tasks when the author asks for it.';
            if (refused) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          }
          // So are external sources' settings (#676), which name the secrets the user signs in with, apart from the one
          // mapping or converter the assistant's source tool tested (#680), as it tested it.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'source.upsert' || o.type === 'source.remove')) {
            const refused = opts.sourceConnect
              ? sourceConnectRefusal(ops, opts.sourceConnect, base().sources)
              : opts.sourceRemove
                ? sourceRemoveRefusal(ops, opts.sourceRemove, base().sources)
                : opts.sourceWrite
                  ? sourceWriteRefusal(ops, opts.sourceWrite, base().sources)
                  : 'External sources can only be changed in the editor.';
            if (refused) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          }
          // So is the site's Shopify connection (#3218), saved only once Site settings > Shopify has tested the store, apart
          // from the one change an assistant's Shopify tool composed once it tested the demo store or read the product (#3222).
          if ((opts.source === 'ai' || opts.runId) && (ops.some(isShopifyOp) || opts.shopifyWrite)) {
            const refused = opts.shopifyWrite
              ? shopifyGrantRefusal(base(), ops, opts.shopifyWrite)
              : 'The site’s Shopify connection can only be changed in Site settings > Shopify.';
            if (refused) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: refused, recoverable: true } };
          }
          // A product or collection an assistant's batch names is one its bind tool read from the store, or one the project
          // has already (#3222): never one the model made up.
          if (opts.source === 'ai' || opts.runId) {
            const made = unverifiedShopifyBindings(base(), ops, opts.shopifyWrite?.kind === 'bind' ? opts.shopifyWrite.binding : undefined);
            if (made.length)
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'SCOPE_MISMATCH',
                  message: `The ${made[0].kind} “${made[0].handle.slice(0, 80)}” was not read from the connected Shopify store. Choose it with bind_shopify_${made[0].kind === 'product' ? 'product' : 'collection'}, which looks it up first, or copy one a placement on this site already shows.`,
                  recoverable: true
                }
              };
          }
          // The assistant reaches a collection only through its collection and entry tools, and a layout only from a request
          // sent while it is open or through a whole-site run's layout tool: each grants exactly that batch (see
          // shared/collection-grant). Any other collection change
          // is the editor's.
          const ai = opts.source === 'ai' || !!opts.runId;
          const granted = ai && opts.collectionWrite ? collectionGrantRefusal(ops, opts.collectionWrite, base().collections) : null;
          if (granted) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: granted, recoverable: true } };
          if (ai && !opts.collectionWrite && !opts.sourceSync && ops.some(isCollectionOperation))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message:
                  'Collections, their entries and their layouts can only be changed in the editor, apart from what define_collection, upsert_collection_entry, reorder_collection_entries, update_collection_term, update_archive_seo and edit_collection_layout write and a layout edited from a request sent while it is open.',
                recoverable: true
              }
            };
          // A fork of every placement moves a collection layout's too, which is the editor's in the same way: the placements
          // the request covers are listed instead. So does new code's whole property schema, which renames or drops the values
          // a layout's placement holds: the code alone may change. Each is checked against the project as the batch leaves it
          // then (a theme switch before it rebinds a layout's placements to the new theme's component).
          // Nor are the values a layout's placement sets for a layout control (#6333) a run's to clear.
          const clearsControl = (
            o: EditOperation
          ): o is Extract<EditOperation, { type: 'component.setPartVariable' | 'component.removePartVariable' }> =>
            (o.type === 'component.setPartVariable' || o.type === 'component.removePartVariable') && o.clearValues === true;
          const reachesLayouts = (o: EditOperation): o is Extract<EditOperation, { type: 'component.fork' | 'component.updateSource' }> =>
            (o.type === 'component.fork' && !o.placements) || (o.type === 'component.updateSource' && o.properties !== undefined);
          const inLayouts =
            ai && !opts.collectionWrite && ops.some((o) => reachesLayouts(o) || clearsControl(o))
              ? walkOperations(
                  base(),
                  ops,
                  (draft, o) => {
                    if (clearsControl(o)) {
                      const def = draft.components[o.definitionId];
                      const next = o.type === 'component.setPartVariable' ? (o.declaration as PartVariable) : undefined;
                      return def && controlLoss(draft, def, o.variable, next).layouts
                        ? `“${def.name}” is placed in a collection layout that sets this control, whose values only the editor changes: ask the user to change it in the component's Layout tab.`
                        : null;
                    }
                    if (
                      !reachesLayouts(o) ||
                      !instancesOf(draft, o.definitionId).some((u) => u.owner.kind === 'template' || u.owner.kind === 'archive')
                    )
                      return null;
                    const name = `“${draft.components[o.definitionId]?.name ?? o.definitionId}”`;
                    return o.type === 'component.fork'
                      ? `${name} is also placed in a collection layout, which only the editor changes. List the placements the copy is for in placements.`
                      : `${name} is placed in a collection layout, whose values only the editor changes: change its code alone, or ask the user to change its properties in the editor.`;
                  },
                  context
                )
              : null;
          if (inLayouts) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: inLayouts, recoverable: true } };
          // A library image's file is only ever one the importer checked and wrote.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.relink'))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only the editor can give an image a new file. Ask the user to locate it in Assets.',
                recoverable: true
              }
            };
          // Alt text written automatically (#4269) is the main process's own, for a picture still waiting for it.
          if (opts.source !== 'system' && ops.some((o) => o.type === 'asset.fillAlt' && o.pending))
            return {
              ok: false,
              revision: rev(),
              error: { code: 'SCOPE_MISMATCH', message: 'Only SiteOrigin Studio writes alt text automatically.', recoverable: true }
            };
          // Alt text a bulk run wrote is the author's to accept, in its review (#4266).
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.fillAlt'))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message:
                  'Only the editor can apply alt text written in Assets. Give the image its suggested alt text with asset.update instead.',
                recoverable: true
              }
            };
          // So is the picture a conversion makes (#4635).
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.convert'))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only the editor can convert an image. Ask the user to do it in Assets, with Convert format.',
                recoverable: true
              }
            };
          // So is the picture a crop or turn makes (#1932), and the one it goes back to.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.edit'))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only the editor can crop or turn an image. Ask the user to do it in Assets, with Crop and rotate.',
                recoverable: true
              }
            };
          // Removing a file of a font the site uses changes how its text is drawn: the author decides, having seen what changes.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.remove' && o.fontUses !== undefined))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message:
                  'Only the editor can remove a file of a font the site uses. Change the styles that use the font first, or ask the user to remove the file in Assets, where they see what changes.',
                recoverable: true
              }
            };
          // A font's licence and origin are the font library's record of where its file came from, never the assistant's word.
          if (
            (opts.source === 'ai' || opts.runId) &&
            !opts.fontLibrary &&
            ops.some(
              (o) =>
                (o.type === 'asset.update' && o.fontSource !== undefined) || (o.type === 'asset.add' && o.asset.fontSource !== undefined)
            )
          )
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message:
                  'Only the font library can record where a font file came from. Ask the user to add the font from the font library.',
                recoverable: true
              }
            };
          // A theme's sample licence (#5061) is the app's record of a picture it took from a SiteOrigin theme, never the
          // assistant's word: the export's public-domain notice rests on it.
          if ((opts.source === 'ai' || opts.runId) && ops.some((o) => o.type === 'asset.add' && o.asset.sampleLicense !== undefined))
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only a theme’s own sample pictures carry its sample license. Add the picture without one.',
                recoverable: true
              }
            };
          // A stock photo's credit (#5205) is the stock photo search's record of the photo it downloaded, never the assistant's
          // word or a live session guest's, who has no stock photo search.
          if (
            (opts.source === 'ai' || opts.runId || opts.guest) &&
            ops.some((o) => o.type === 'asset.add' && o.asset.stockSource !== undefined)
          )
            return {
              ok: false,
              revision: this.revision,
              error: {
                code: 'SCOPE_MISMATCH',
                message: 'Only the stock photo search can record where a stock photo came from. Add the picture without it.',
                recoverable: true
              }
            };
          let next: ProjectState;
          let results;
          const applying = perf.span('session.applyOperations');
          // A batch the user allowed lands as it was when they were shown it (#1129): made again, it would have new IDs, and
          // an item's ID is something a form's code may send by.
          const run = this.activeRun?.id ?? null;
          const allowed = ai ? reviewed(routingGrant, base(), rev(), run, fingerprint) : null;
          // Saved as steps: each operation is made on the project as the one before it left it, and that is its step.
          let stepStates: ProjectState[] | undefined;
          try {
            if (steps && steps.length > 1) {
              const made: ProjectState[] = [];
              const each: Array<Record<string, unknown>> = [];
              for (const op of ops) {
                const r = applyOperations(made.at(-1) ?? base(), [op], context);
                made.push(r.state);
                each.push(...r.results);
              }
              stepStates = made;
              ({ state: next, results } = { state: made.at(-1)!, results: each });
            } else
              ({ state: next, results } = allowed
                ? { state: allowed.state, results: allowed.results }
                : applyOperations(base(), ops, context));
          } catch (e) {
            applying({ ok: false });
            if (e instanceof EngineError)
              return {
                ok: false,
                revision: rev(),
                error: { code: e.code, message: e.message, recoverable: true, details: e.details }
              };
            return {
              ok: false,
              revision: rev(),
              error: { code: 'VALIDATION_FAILED', message: (e as Error).message, recoverable: true }
            };
          }
          applying({ ok: true });
          if (perf.on) perf.count('apply.docsCopied', docsCopied(base(), next));
          const pin = themePinProblem(next);
          if (pin) return { ok: false, revision: rev(), error: { code: 'CONFLICT', message: pin, recoverable: false } };
          // Any authored code that is new or changed must pass the safety checks before it can be saved. Imports
          // are followed into the components as they will be once this batch is saved, whichever order it made them in.
          const resolve = componentSources(next.components);
          // A package's code was written by someone else, for another project. Brought in by the editor with Developer mode on,
          // once the author has said to let its code in (#2233), it is held to the rules a developer's own code is; any other
          // way (an AI run's insert) to the assistant's policy. Either way it may import only what the package brought (its
          // components as saved, or as the app generates them here, and its helper files) and the runtime the site has.
          const brought = importing ? this.importedComponents(next, ops, results) : null;
          const strictCode = opts.source === 'ai' || (importing && (opts.codeAllowed !== true || !!opts.runId));
          const helpers = new Set(importing ? (opts.componentImport?.pkg.files ?? []).map((f) => f.path) : []);
          // Helper files are a developer's own code, which the assistant's policy never reads: only the editor brings them.
          if (strictCode && helpers.size)
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'SCOPE_MISMATCH',
                message:
                  'This component package brings code files of the project’s own, which only the author can bring in from the editor with Developer mode on.',
                recoverable: true
              }
            };
          // What the assistant's code was warned of about its motion (#3512): told with its result, never refused.
          const codeWarnings: NonNullable<ApplyResult['codeWarnings']> = [];
          let built: Map<string, string> | null = null;
          if (brought) {
            try {
              built = generateProject(next, { instrument: false });
            } catch (e) {
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'VALIDATION_FAILED',
                  message: `The package's components are damaged: ${(e as Error).message}`,
                  recoverable: true
                }
              };
            }
          }
          // A form decides in its code where visitors' messages go, so a package's code may never place one.
          const guarded = new Set(results.flatMap((r) => (Array.isArray(r?.guarded) ? (r.guarded as string[]) : [])));
          const files = brought ? new Set(brought.filter((d) => !sendsFormMessages(d) && !guarded.has(d.id)).map(defFile)) : null;
          let modules: ((path: string) => boolean) | undefined;
          // The npm packages the project declares, read once for the batch and only when some code is checked.
          let packages: Promise<Set<string>> | undefined;
          const declared = () => (packages ??= this.declaredPackages());
          // The CSS variables the site's theme and tokens define, worked out once for the batch's checks.
          let tokens: Set<string> | undefined;
          type CodeVerdict = { refused: ApplyResult | null; warnings: NonNullable<ApplyResult['codeWarnings']> };
          const passed: CodeVerdict = { refused: null, warnings: [] };
          const refuse = (refused: ApplyResult): CodeVerdict => ({ refused, warnings: [] });
          /** Whether a code component's code may land as it is in `next`: refused, or what the assistant is warned of in it. */
          const codeVerdict = async (def: ComponentDefinition): Promise<CodeVerdict> => {
            const was = base().components[def.id];
            // What its code is held to of its manifest (a design's edited file takes what the design's file took: see
            // the generator's designCalled), checked alone against code that passed its other checks: unchanged code (a
            // theme refresh among them), or code the app ships.
            const manifest = designCalled(next, def) ? { ...def, designFile: true } : def;
            const axesOnly = async (): Promise<CodeVerdict> => {
              const [axes, held] = await Promise.all([
                codeAxisPropProblems(def.source!, def.variantAxes),
                codeManifestProblems(def.source!, manifest, strictCode)
              ]);
              const errors = [...(axes ?? []), ...(held ?? [])].filter((p) => p.severity === 'error');
              return errors.length
                ? refuse({
                    ok: false,
                    revision: rev(),
                    error: {
                      code: 'VALIDATION_FAILED',
                      message: `The code for "${def.name}" has problems: ${errors.map((e) => (e.line ? `line ${e.line}: ` : '') + e.message).join(' ')}`,
                      recoverable: true,
                      details: errors
                    }
                  })
                : passed;
            };
            if (was?.source === def.source) {
              // The assistant's change to the properties of a project's own code is held to the contract of the unchanged
              // code too: renaming or removing one can leave text the code marks for typing over naming a property or field it
              // no longer has. Only what the new properties bring counts (the code passed its checks when it was saved): it is
              // checked against the contract as it lands with the old properties and with the new, so an error that is there
              // either way refuses nothing. What the code takes from $props() is held to the new ones by the manifest check.
              if (ai && def.owner === 'project' && JSON.stringify(was.properties) !== JSON.stringify(def.properties)) {
                const source = def.source!;
                const contracted = async (properties: ComponentDefinition['properties']) =>
                  (
                    await checkSvelteSource(source, {
                      filename: def.sourcePath,
                      resolve,
                      packages: await declared(),
                      contract: {
                        slots: def.slots,
                        parts: def.parts,
                        filled: filledSlots(next, def),
                        variantAxes: def.variantAxes,
                        properties
                      }
                    })
                  ).filter((p) => p.severity === 'error');
                const [before, after] = await Promise.all([contracted(was.properties), contracted(def.properties)]);
                const had = new Set(before.map((p) => p.message));
                const fresh = after.filter((p) => !had.has(p.message));
                if (fresh.length)
                  return refuse({
                    ok: false,
                    revision: rev(),
                    error: {
                      code: 'VALIDATION_FAILED',
                      message: `The code for "${def.name}" does not fit its new properties: ${fresh.map((e) => (e.line ? `line ${e.line}: ` : '') + e.message).join(' ')}`,
                      recoverable: true,
                      details: fresh
                    }
                  });
              }
              // A layout control declared or changed (#6333) is held to the unchanged code: its stylesheet sets and reads the
              // variable, and the code shows every part it names. Only what this change brings refuses it.
              if (def.owner === 'project' && controlsKey(was) !== controlsKey(def)) {
                const fresh = await newControlProblems(was, def);
                if (fresh.length)
                  return refuse({
                    ok: false,
                    revision: rev(),
                    error: {
                      code: 'VALIDATION_FAILED',
                      message: `The code for "${def.name}" isn't ready for that layout control: ${fresh.join(' ')}`,
                      recoverable: true
                    }
                  });
              }
              // Unchanged code passed its checks when it was saved: only a change of what it is held to of its manifest is.
              if (manifestKey(was) === manifestKey(def)) return passed;
              return axesOnly();
            }
            // Placing a theme's own component (the contact form, say) authors no code when it is code the app ships,
            // whichever pack reuses it; nor does a package bringing that code to a site whose theme lacks it, unchanged
            // with the settings it takes (a form's destinations are emptied as it lands). Under a mapping of its axes other
            // than the one it ships with, those are checked.
            const shipped = (c: ComponentDefinition) =>
              c.kind === 'code' &&
              c.source === def.source &&
              (def.owner === 'theme' || (importing && JSON.stringify(c.properties) === JSON.stringify(def.properties)));
            // The app's own code is a first-party release's (#4981): committed with the app, or installed with SiteOrigin's
            // signature from a file or the catalogue (#5866), the one loaded or an earlier one kept for a project that
            // adopted it. A development release's code (#3781) is the theme author's, trusted for this launch as the app's
            // own when a theme places it, never as what a package brings.
            const shippedAs =
              (def.owner === 'theme' || importing) &&
              [...listThemes(), ...keptReleases()].flatMap((t) =>
                (t.source !== 'user' || t.firstParty === true) && (t.source !== 'dev' || def.owner === 'theme')
                  ? t.components.filter(shipped)
                  : []
              );
            if (shippedAs && shippedAs.length) return shippedAs.some((c) => manifestKey(c) === manifestKey(def)) ? passed : axesOnly();
            // Code the AI writes is held to a stricter policy than code a developer writes, and so is an installed pack's
            // own code, which nobody here wrote or reviewed, and a package's brought in any other way than the editor's (above).
            const installed =
              def.owner === 'theme' && listThemes().some((t) => t.source === 'user' && t.components.some((c) => c.id === def.id));
            const problems = await checkSvelteSource(def.source!, {
              strict: strictCode || installed,
              // The assistant's own code may call the site's endpoints under /api/ (#2830); a pack's or a package's never.
              siteApi: opts.source === 'ai' && !installed && !(files && built),
              filename: def.sourcePath,
              tokens: (tokens ??= projectTokenVars(next)),
              // A theme's component may sit on a site of any theme, so it reads what lies outside the core with a fallback.
              portable: def.owner === 'theme',
              packages: await declared(),
              // A project's own code is held to its contract: the slots it declares must render safely when left empty.
              ...(def.owner === 'project'
                ? {
                    contract: {
                      slots: def.slots,
                      parts: def.parts,
                      handles: def.handles,
                      filled: filledSlots(next, def),
                      variantAxes: def.variantAxes,
                      properties: def.properties
                    }
                  }
                : {}),
              // Its code takes what its properties hold, and nothing they do not.
              manifest,
              resolve: files ? (p: string) => (files.has(p) ? resolve(p) : undefined) : resolve,
              // Every file it imports is there once the change lands: compiling it alone never notices one missing.
              ...(files && built
                ? {
                    author: 'Code in a component package',
                    generated: (p: string) => files.has(p),
                    modules: (p: string) => files.has(p) || helpers.has(p) || (p.startsWith('src/lib/siteorigin/runtime/') && built!.has(p))
                  }
                : { modules: (modules ??= this.projectModules(next)) })
            });
            const errors = problems.filter((p) => p.severity === 'error');
            const warnings: CodeVerdict['warnings'] = [];
            if (opts.source === 'ai' && !installed)
              for (const p of problems)
                if (p.code) warnings.push({ definitionId: def.id, code: p.code, message: p.message, ...(p.line ? { line: p.line } : {}) });
            // A theme's or a package's code is held to its axes' props alone (its slots and parts are the theme's to check).
            if (!errors.length && def.owner !== 'project')
              errors.push(...((await codeAxisPropProblems(def.source!, def.variantAxes)) ?? []).filter((p) => p.severity === 'error'));
            if (errors.length)
              return refuse({
                ok: false,
                revision: rev(),
                error: {
                  code: 'VALIDATION_FAILED',
                  message: `The code for "${def.name}" has problems: ${errors.map((e) => (e.line ? `line ${e.line}: ` : '') + e.message).join(' ')}`,
                  recoverable: true,
                  details: errors
                }
              });
            return { refused: null, warnings };
          };
          // Every component's code checked at once in the compile workers (#4280), and read in turn: the first refused, as
          // it would be checked one at a time, refuses the batch.
          const authored = Object.values(next.components).filter((def) => def.kind === 'code' && def.source !== undefined);
          for (const verdict of inOrder(authored, codeVerdict)) {
            const { refused, warnings } = await verdict();
            if (refused) return refused;
            codeWarnings.push(...warnings);
          }
          // A package's designs are generated here for the first time: each must compile, for the server and the browser.
          if (brought && built) {
            const problem = await compileDesigns(
              brought.filter(
                (d) =>
                  d.kind === 'managed' &&
                  d.owner === 'project' &&
                  (!Object.hasOwn(base().components, d.id) || d.id === opts.componentImport?.replace)
              ),
              built
            );
            if (problem) return { ok: false, revision: rev(), error: { code: 'VALIDATION_FAILED', message: problem, recoverable: true } };
          }
          // A design built whole is generated here before it is saved: it must compile, for the server and the browser.
          const upserted = [
            ...new Set(
              ops.flatMap((o, i) =>
                o.type === 'component.upsert' && typeof results[i]?.definitionId === 'string' ? [results[i].definitionId as string] : []
              )
            )
          ];
          if (upserted.length) {
            const defs = upserted.flatMap((id) => (Object.hasOwn(next.components, id) ? [next.components[id]] : []));
            let problem: string | null;
            try {
              problem = await compileDesigns(
                defs,
                new Map(defs.map((d) => [defFile(d), generateManagedComponent(next, d, { instrument: false })])),
                "can't be saved"
              );
            } catch (e) {
              problem = `The design can't be generated: ${(e as Error).message}`;
            }
            if (problem) return { ok: false, revision: rev(), error: { code: 'VALIDATION_FAILED', message: problem, recoverable: true } };
          }
          // An import is checked place by place: a problem in what it brings is new even if another component has the same.
          let introduced: Diagnostic[];
          // The project as the step whose problems are said leaves it.
          let refusedAt = next;
          const validating = perf.span('session.validateState');
          try {
            introduced = importing
              ? draft
                ? introducedDiagnostics(this.savingProblems(base()), this.savingProblems(next), { byNode: true })
                : this.introducedProblems(next)
              : introducedDiagnostics(this.savingProblems(base()), this.savingProblems(next));
            // A property made required reports each placement already missing it, rather than refusing the change.
            const asked: ReadonlyArray<{ type: string; definitionId?: unknown }> = ops;
            introduced = introduced.filter((d) => !madeRequiredBy(base(), next, asked, d));
            // Each step is one Undo can go back to: none may leave a problem the step before it did not have.
            for (let i = 0; stepStates && !introduced.length && i < stepStates.length; i++) {
              introduced = introducedDiagnostics(this.savingProblems(i ? stepStates[i - 1] : base()), this.savingProblems(stepStates[i]));
              refusedAt = stepStates[i];
            }
          } catch (e) {
            if (!importing) throw e;
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'VALIDATION_FAILED',
                message: `The package's components are damaged: ${(e as Error).message}`,
                recoverable: true
              }
            };
          }
          validating({ introduced: introduced.length });
          if (introduced.length)
            return {
              ok: false,
              revision: rev(),
              error: {
                code: 'VALIDATION_FAILED',
                message: refusalText(refusedAt, introduced),
                recoverable: true,
                details: introduced
              }
            };
          // Where a contact form sends visitors' messages is the user's to change (#1128), however a batch of the assistant's
          // gets there: it lands only with the user's say for exactly the changes it makes, given when the app asked them
          // (agent/orchestrator.ts), at the revision it was asked at (#1129). Asked last, so the user is never asked about a
          // batch that could not land anyway. So is the site's head code, which runs in every visitor's browser (#2048),
          // where Site search sends visitors' searches (#2269), and the site no longer asking visitors for consent while
          // something would still have waited for it (#3615), and an embedded widget added, whose scripts run in every
          // visitor's browser (#5511), and a collection's comments coming to load from an address of the author's own (#5768):
          // the same review asks about all of them, so one answer allows the whole batch.
          if (ai) {
            const routing = formRoutingChanges(base(), next);
            const site = {
              headCode: headCodeChange(base(), next),
              search: searchServiceChange(base(), next),
              consent: consentChange(base(), next),
              widgets: widgetChange(base(), next),
              comments: commentHostChange(base(), next)
            };
            if (!admits(routingGrant, rev(), run, fingerprint, routing, site)) {
              // A draft is never reviewed: the author allows such a change only on the site they are looking at.
              if (draft)
                return {
                  ok: false,
                  revision: rev(),
                  error: { code: 'SCOPE_MISMATCH', message: DRAFT_FORM_ROUTING, recoverable: true }
                };
              const review: FormRoutingReview = this.routingGrants.review(rev(), run, fingerprint, routing, site, {
                base: base(),
                state: next,
                results
              });
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'SCOPE_MISMATCH',
                  message: formRoutingRefusal(routing, site),
                  recoverable: true,
                  details: { formRouting: review }
                }
              };
            }
          }
          // Asked only whether it would land: it would, and nothing is saved, unless the Saved version a switch makes first
          // couldn't be (below). That holds the switch back without saying anything of the theme (not recoverable).
          if (opts.checkOnly) {
            const blocked = next.site.themeId !== base().site.themeId && !opts.runId ? this.versions.problem : null;
            return blocked
              ? {
                  ok: false,
                  revision: rev(),
                  error: {
                    code: 'VALIDATION_FAILED',
                    message: `The site can’t be saved to Saved versions first, so its theme can’t be changed. ${blocked}`,
                    recoverable: false
                  }
                }
              : { ok: true, revision: rev() };
          }
          // A draft's batch lands in the draft: handed back, never saved, once the request's own guard (asked of the project
          // as the batch would leave it) has no objection.
          if (draft) {
            const objection = opts.guard?.(next);
            if (objection) return { ok: false, revision: rev(), error: objection };
            // Content mode turned on while the batch was checked (a draft's batch never waits for the project's turn)
            // holds for it too: asked again as it lands.
            const late = opts.sourceSync ? null : contentModeRefusal(withEditingMode(base(), this.state), ops);
            if (late) return { ok: false, revision: rev(), error: { code: 'SCOPE_MISMATCH', message: late.message, recoverable: true } };
            draft.landed = { state: next, results };
            return { ok: true, revision: rev() + 1, results, ...(codeWarnings.length ? { codeWarnings } : {}) };
          }
          // A theme switch restyles the whole site: the site as it is first goes to Saved versions (#1156), or one there
          // already holding exactly that stands for it. If it can't be saved, the theme stays as it is. An AI request's own
          // switch is not saved so: its documents are provisional, and stopping it, or Undo, takes the whole request back.
          if (next.site.themeId !== base().site.themeId && !opts.runId) {
            try {
              const blocked = this.versions.problem;
              if (blocked) throw new Error(blocked);
              await this.listAuto(await this.captureAuto(BEFORE_THEME));
            } catch (e) {
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'VALIDATION_FAILED',
                  message: `The site could not be saved first, so the theme was not changed. ${(e as Error).message}`,
                  recoverable: true
                }
              };
            }
          }
          // The same edit made to the run's checkpoint, which stopping the run or a crash restores: it must land there as it
          // lands in the project, and leave the checkpoint as valid as it was.
          let rebaseRun: ProjectState | undefined;
          if (asking) {
            const start = this.activeRun!.beforeState;
            let made: ProjectState;
            try {
              made = applyOperations(start, ops, context).state;
            } catch (e) {
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'CONFLICT',
                  message: `${EARLY_SAVE_WAITS} ${(e as Error).message}`,
                  recoverable: true,
                  details: { held: 'differs' }
                }
              };
            }
            // Everything the edit changes, as it lands in either: the fields it names and what the engine changes with them (a
            // header that follows the site's name, the pages inside a moved one). Each must end up the same in both, or the
            // request touched something the edit changes, and stopping it would take part of the edit back.
            const touched = new Set([...stateDelta(base(), next).keys(), ...stateDelta(start, made).keys()]);
            const differs = [...touched].some((at) => !sameValue(valueAt(next, at), valueAt(made, at)));
            const problem = themePinProblem(made) ?? (differs ? 'The AI changed something this edit changes too, in this request.' : null);
            const introducedThere = problem ? [] : introducedDiagnostics(this.savingProblems(start), this.savingProblems(made));
            if (problem || introducedThere.length)
              return {
                ok: false,
                revision: rev(),
                error: {
                  code: 'CONFLICT',
                  message: `${EARLY_SAVE_WAITS} ${problem ?? introducedThere.map((d) => d.message).join(' ')}`,
                  recoverable: true,
                  details: { held: 'differs' }
                }
              };
            rebaseRun = made;
          }
          // A task made from a pinned note, ticked off in the editor, resolves its note (#4040): a change of this step's own,
          // so undoing the tick opens the note again. An AI run's ticks resolve theirs as its turn is kept (commitRun).
          const resolving = opts.history === false || opts.runId ? [] : this.tickResolutions(base(), next);
          const notesPending = resolving.length ? [{ id: pendingId(), changes: resolving, direction: 'forward' as const }] : [];
          // Contact details this edit of the author's stopped a place from showing (#6839), read before it is saved.
          const departed = ai || opts.sourceSync ? [] : departedDetails(base(), next, ops);
          let ev: SessionEvent;
          const persisting = perf.span('session.persist');
          try {
            // A sync is planned from the whole collection, its source's settings and every link to its entries. An edit saved
            // while the AI waits is a step of its own, never joined to one before the request.
            ev = await this.persist(next, {
              ...opts,
              ...(rebaseRun ? { rebaseRun, coalesceKey: undefined } : {}),
              // A step that resolves a note is one of its own, never joined to the one before it, which would drop the note.
              ...(resolving.length ? { notes: resolving, notesPending, coalesceKey: undefined } : {}),
              // One step is saved as any edit is; several each get theirs (CommitOptions.steps).
              ...(stepStates ? { stepStates, coalesceKey: undefined } : steps ? { steps: undefined, coalesceKey: steps[0] } : {}),
              // An import that updates a component in place is checked against every placement of it, as a rebuild is (#2204).
              wholeProject:
                !!opts.sourceSync ||
                !!opts.componentImport?.replace ||
                ops.some((o) => o.type === 'theme.refresh' || o.type === 'theme.apply' || readsWholeProject(o, base())),
              // Checked above, or a sync's entries alone.
              contentMode: contentModeOn(base()),
              // An editorial decision its project (or the trust it rests on, #4341) stopped wanting while it was saved is
              // asked again as its journal is about to take its place: the last moment it can be turned away whole.
              ...(opts.editorialSync && opts.stillWanted
                ? {
                    guard: (state: ProjectState | null) =>
                      !state || opts.stillWanted!()
                        ? null
                        : { code: 'CANCELLED' as const, message: 'The decision was stopped.', recoverable: false }
                  }
                : {})
            });
          } catch (e) {
            if (e instanceof DiskConflictError) return { ok: false, revision: rev(), error: this.diskConflict(e) };
            if (e instanceof GuardRefusal) return { ok: false, revision: rev(), error: e.refusal };
            throw e;
          } finally {
            persisting();
          }
          // Nothing filed before this save can be granted or used now.
          this.routingGrants.forget(rev());
          this.emitNotes(notesPending);
          // A sync the main process made for the run: its step may rewrite that collection's entries (HistoryEntry.synced).
          if (opts.sourceSync && opts.runId && this.activeRun?.id === opts.runId)
            (this.activeRun.synced ??= new Set()).add(opts.sourceSync.collectionId);
          const result: ApplyResult = {
            ok: true,
            revision: rev(),
            results,
            changed: ev.changedDocs,
            entryId: ev.entryId,
            ...(codeWarnings.length ? { codeWarnings } : {}),
            ...(departed.length ? { departed } : {})
          };
          if (opts.idempotencyKey) this.idempotency.set(opts.idempotencyKey, { fingerprint, result });
          return result;
        },
        (r) => ({ ok: r?.ok ?? false, revision: rev(), checkMs })
      ),
      // A check writes nothing: it waits its turn, so it reads the project as the edits before it leave it, but takes no
      // write fence. Its ownership read holds the lock's claim only for that read, as a preview or an export does.
      !opts.checkOnly
    );
  }
  grantFormRouting(reviewId: string): FormRoutingGrant | null {
    return sessionCommands.grantFormRouting(this.host, reviewId);
  }
  private importedComponents(next: ProjectState, ops: EditOperation[], results: Array<Record<string, unknown>>): ComponentDefinition[] {
    return sessionCommands.importedComponents(this.host, next, ops, results);
  }

  /** Library images whose files are missing from the project folder, as `refreshAssetFiles` last found them. */
  missingAssets: MissingAssetFiles[] = [];
  private assetCheck = 0;
  /** The newest check of the library's image files, which an older one still going waits for. */
  private assetLook: Promise<boolean> = Promise.resolve(false);
  refreshAssetFiles(): Promise<boolean> {
    return sessionCommands.refreshAssetFiles(this.host);
  }

  /** The sample content the author kept as it is, and the Component showcase's own placements (see withoutKeptSamples). */
  private keptSamples: { kept: ReadonlySet<string>; fixtures: ReadonlySet<string> } = { kept: new Set(), fixtures: new Set() };
  keepSamples(kept: readonly string[] | undefined, fixtures: readonly string[] | undefined): void {
    return sessionCommands.keepSamples(this.host, kept, fixtures);
  }
  diagnostics(): Diagnostic[] {
    return sessionCommands.diagnostics(this.host);
  }
  documentDiagnostics(state: ProjectState): Diagnostic[] {
    return sessionCommands.documentDiagnostics(this.host, state);
  }
  adviceReady(): AdviceValidation | undefined {
    return sessionCommands.adviceReady(this.host);
  }
  diagnosticsWith(advice: AdviceValidation): Diagnostic[] {
    return sessionCommands.diagnosticsWith(this.host, advice);
  }

  /** What the author keeps of sample content now: a new object whenever that changes. */
  get samplesKept(): object {
    return this.keptSamples;
  }
  /** The sample content kept as it is now, by key: a new set whenever that changes, never changed in place. */
  get keptSampleKeys(): ReadonlySet<string> {
    return this.keptSamples.kept;
  }
  reviewedSamples(state: ProjectState, kept: ReadonlySet<string>): string[] {
    return sessionCommands.reviewedSamples(this.host, state, kept);
  }
  missingCode(): Diagnostic[] {
    return sessionCommands.missingCode(this.host);
  }
  assetUsages(): Record<string, number> {
    return sessionCommands.assetUsages(this.host);
  }
  private usageParts(state: ProjectState): Keeper | undefined {
    return sessionCommands.usageParts(this.host, state);
  }
  themeUpdates(): ThemeUpdates {
    return sessionCommands.themeUpdates(this.host);
  }
  private problemsOf(state: ProjectState): Diagnostic[] {
    return sessionCommands.problemsOf(this.host, state);
  }
  private savingProblems(state: ProjectState): Diagnostic[] {
    return sessionCommands.savingProblems(this.host, state);
  }
  private coreOf(state: ProjectState): CoreValidation {
    return sessionCommands.coreOf(this.host, state);
  }
  private fatalProblems(state: ProjectState): Diagnostic[] {
    return sessionCommands.fatalProblems(this.host, state);
  }
  private introducedProblems(next: ProjectState): Diagnostic[] {
    return sessionCommands.introducedProblems(this.host, next);
  }

  /**
   * A check of `state`, worked out once. Only states the session holds or is about to hold come here, and those are
   * never changed after they are made; a check that throws is not kept.
   */
  private memo<K extends 'advice' | 'diagnostics' | 'saving' | 'usages' | 'updates'>(
    state: ProjectState,
    key: K,
    compute: (state: ProjectState) => NonNullable<ReturnType<ProjectSession['checksOf']>[K]>
  ) {
    const checks = this.checksOf(state);
    if (checks[key] !== undefined) return checks[key];
    // Timed only when it is worked out (scripts/perf: the edit scenario's checks).
    const timing = perf.span('session.check', { check: key });
    const value = compute(state);
    timing();
    return (checks[key] = value);
  }
  private carryChecks(from: ProjectState, to: ProjectState, changed: readonly string[]): void {
    return sessionCommands.carryChecks(this.host, from, to, changed);
  }
  private checksOf(state: ProjectState): {
    core?: CoreValidation;
    advice?: AdviceValidation;
    diagnostics?: Diagnostic[];
    saving?: Diagnostic[];
    usages?: Record<string, number>;
    updates?: ThemeUpdates;
  } {
    return sessionCommands.checksOf(this.host, state);
  }

  // -------------------------------------------------------------------------
  // History: session-history.ts
  // -------------------------------------------------------------------------

  private planHistory(
    docs: HistoryEntry['docs'] | Array<{ docs: HistoryEntry['docs']; coalesceKey: string }>,
    opts: CommitOptions & {
      runId?: string;
      restore?: boolean;
      synced?: string[];
      notes?: NoteChange[];
      notesBack?: true;
      notesPending?: PendingNotes[];
      components?: HistoryEntry['components'];
    },
    revision: number,
    files?: HistoryEntry['files']
  ): { history: HistoryFile; pruned: boolean; entryId: string } {
    return undoHistory.planHistory(this.host, docs, opts, revision, files);
  }
  private recordStep(
    h: HistoryFile,
    docs: HistoryEntry['docs'],
    opts: CommitOptions & {
      runId?: string;
      restore?: boolean;
      synced?: string[];
      notes?: NoteChange[];
      notesBack?: true;
      components?: HistoryEntry['components'];
    },
    revision: number,
    files?: HistoryEntry['files']
  ): string {
    return undoHistory.recordStep(this.host, h, docs, opts, revision, files);
  }
  private installHistory(history: HistoryFile): Promise<void> {
    return undoHistory.installHistory(this.host, history);
  }
  private recordHistory(docs: HistoryEntry['docs'], opts: CommitOptions & { runId?: string }): Promise<void> {
    return undoHistory.recordHistory(this.host, docs, opts);
  }

  /** Asset imports in progress: their files are written before their asset records, so no asset sweep runs meanwhile. */
  private importing = 0;
  /** Set while a sweep or a reclaim decides which files in static/assets/ to delete: imports wait for it. */
  private assetGate: Promise<void> | null = null;
  withImport<T>(fn: () => Promise<T>): Promise<T> {
    return undoHistory.withImport(this.host, fn);
  }
  private gateAssets<T>(fn: () => Promise<T>): Promise<T | null> {
    return undoHistory.gateAssets(this.host, fn);
  }
  fillCopies(
    fills: ReadonlyArray<{ assetId: string; file: string; hash: string; variants: ReadonlyArray<{ width: number; file: string }> }>
  ): Promise<{ ok: boolean; filled: string[]; busy?: boolean }> {
    return undoHistory.fillCopies(this.host, fills);
  }
  collectGarbage(): Promise<void> {
    return undoHistory.collectGarbage(this.host);
  }

  /** How long after a save makes a sweep due it runs (sweepSoon). */
  sweepDelayMs = 1000;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweepSoon(): void {
    return undoHistory.sweepSoon(this.host);
  }
  private sweep(): Promise<void> {
    return undoHistory.sweep(this.host);
  }
  private blobSizes(): Promise<Map<string, number>> {
    return undoHistory.blobSizes(this.host);
  }
  private pinnedBlobs(): Set<string> {
    return undoHistory.pinnedBlobs(this.host);
  }
  /** `files` defaults to the journal, the active run's marker and the conflict list (session-history.ts). */
  private blobsNamedOnDisk(files?: string[]): Promise<Set<string>> {
    return undoHistory.blobsNamedOnDisk(this.host, files);
  }

  // -------------------------------------------------------------------------
  // Conversation branches' design states (session-branches.ts, #5168)
  // -------------------------------------------------------------------------

  private committedDocs(): Map<string, string> {
    return conversationBranches.committedDocs(this.host);
  }
  private designStateOf(docs: ReadonlyMap<string, string>): Promise<string> {
    return conversationBranches.designStateOf(this.host, docs);
  }
  private designManifest(ref: string): Promise<Manifest | null> {
    return conversationBranches.designManifest(this.host, ref);
  }
  private designStateSite(ref: string): Promise<conversationBranches.DesignStateSite> {
    return conversationBranches.designStateSite(this.host, ref);
  }
  private loadProblem(next: ProjectState): Promise<string | null> {
    return conversationBranches.loadProblem(this.host, next);
  }
  private designRoots(): Promise<DesignRoots> {
    return conversationBranches.designRoots(this.host);
  }
  /** The conversation the editor has open is `id`: saves queued from now belong to its branch, if it is one. */
  ownBranch(id: string | null): Promise<void> {
    return conversationBranches.ownBranch(this.host, id);
  }
  /** The conversation open now, for a command that saves only once something else is done (CommitOptions.branch). */
  branchNow(): string | null {
    return conversationBranches.branchNow(this.host);
  }
  /**
   * Whose design the site holds (#5398): the conversation whose branch saves go to, which is not the one the editor has
   * open when opening it could not put its design there, and whether the site is known to be its design. Null while
   * no conversation holds it (a switch a save stopped in).
   */
  canvasBranch(): CanvasBranch | null {
    return this.branchOwner === null ? null : { conversationId: this.branchOwner, known: !this.ownerUnknown };
  }
  /** Conversation `id` is opened: the site takes the design its own changes left it with, when it can (#5170). */
  checkoutBranch(id: string, ask: CheckoutAsk): Promise<ConversationCheckout | null> {
    return conversationBranches.checkoutBranch(this.host, id, ask);
  }
  /** The project opens with conversation `id` shown: saves go to the branch whose design the site holds (#5170). */
  settleBranch(id: string): Promise<{ owner: string; exact: boolean }> {
    return conversationBranches.settleBranch(this.host, id);
  }
  /** Conversation `id` took the site for a request that was not sent: it goes back where it came from (#5170). */
  giveBack(id: string): Promise<void> {
    return conversationBranches.giveBack(this.host, id);
  }
  private advanceBranch(
    h: HistoryFile,
    owner: string | null | undefined,
    docs: ReadonlyMap<string, string>,
    live?: boolean
  ): Promise<HistoryFile | null> {
    return conversationBranches.advanceBranch(this.host, h, owner, docs, live);
  }
  private followBranch(
    h: HistoryFile,
    id: string,
    before: ReadonlyMap<string, string>,
    after: ReadonlyMap<string, string>
  ): Promise<HistoryFile | null> {
    return conversationBranches.followBranch(this.host, h, id, before, after);
  }
  private headIsDesign(id: string, docs: ReadonlyMap<string, string>): Promise<boolean> {
    return conversationBranches.headIsDesign(this.host, id, docs);
  }
  private stopMidSwitch(
    to: string | null,
    docs: ReadonlyMap<string, string>,
    before: ReadonlyMap<string, string>,
    toUnknown?: boolean
  ): void {
    return conversationBranches.stopMidSwitch(this.host, to, docs, before, toUnknown);
  }
  private settleStoppedSwitch(): void {
    return conversationBranches.settleStoppedSwitch(this.host);
  }
  private conversationKept(id: string): Promise<boolean> {
    return conversationBranches.conversationKept(this.host, id);
  }
  private runDesignState(
    h: HistoryFile,
    runId: string,
    conversationId: string | null,
    docs: ReadonlyMap<string, string>
  ): Promise<HistoryFile> {
    return conversationBranches.runDesignState(this.host, h, runId, conversationId, docs);
  }
  /** Record the design state chat turn `runId` of `conversationId` left, unless its run's commit did. */
  noteTurnState(runId: string, conversationId?: string): Promise<void> {
    return conversationBranches.noteTurnState(this.host, runId, conversationId);
  }
  private turnDesign(runId: string): Promise<TurnDesign> {
    return conversationBranches.turnDesign(this.host, runId);
  }
  /** The design state chat turn `runId` left, or why it can't be had (aged out, or unreadable). */
  turnDesignState(runId: string): Promise<TurnDesign> {
    return conversationBranches.turnDesignState(this.host, runId);
  }
  /** A fork of conversation `parentId` is asked for: the design it starts from, held until it is recorded or given up. */
  forkStart(parentId: string): Promise<ForkStart> {
    return conversationBranches.forkStart(this.host, parentId);
  }
  /** Record fork `childId` of `parentId`, started as `start`, at its parent's latest reply (`turn` null) or reply run `turn.runId`. */
  forkRecord(
    start: ForkStart,
    parentId: string,
    childId: string,
    turn: { runId?: string } | null,
    parentRunId: string | null,
    requireDesign = false
  ): Promise<ConversationDesignState> {
    return conversationBranches.forkRecord(this.host, start, parentId, childId, turn, parentRunId, requireDesign);
  }
  /** Which of chat turns `runIds` still have their design kept, for a fork to start from (#5173). */
  keptTurnDesigns(runIds: readonly string[]): Promise<Set<string>> {
    return conversationBranches.keptTurnDesigns(this.host, runIds);
  }
  /** A fork started as `start` that is not made after all: what it held, and the branches it made, are let go. */
  forkAbandon(start: ForkStart, parentId: string, childId: string | null): Promise<void> {
    return conversationBranches.forkAbandon(this.host, start, parentId, childId);
  }
  /** Conversations `ids` were deleted (all, for null): their branches go. */
  dropBranches(ids: string[] | null): Promise<void> {
    return conversationBranches.dropBranches(this.host, ids);
  }
  /** Of conversations `ids` (all, for null), those whose own design deleting them would lose: off the site, kept by no other branch (#5429). */
  designsLost(ids: string[] | null): Promise<string[]> {
    return conversationBranches.designsLost(this.host, ids);
  }
  /** The design variations of `parentId` start from, as its reply `runId` saying so is added (#5176): held until let go of. */
  variationSeed(parentId: string, runId: string): Promise<ForkStart> {
    return conversationBranches.variationSeed(this.host, parentId, runId);
  }
  /** The design a reply's design directions branch from (#5179): held until every branch is forked and it is let go of. */
  directionSeed(parentId: string, reply: { runId?: string; latest: boolean; sibling?: string }): Promise<ForkStart> {
    return conversationBranches.directionSeed(this.host, parentId, reply);
  }
  /** Whether a reply in conversation `id` could branch design directions now (#5179). */
  directionsReady(id: string): boolean {
    return conversationBranches.directionsReady(this.host, id);
  }
  /** The head of conversation `id`'s branch, or null when it has no design of its own (#5168). */
  branchHead(id: string): string | null {
    return conversationBranches.branchHead(this.host, id);
  }
  /** A variation's draft: the site conversation `id`'s head holds, pinned until let go of (#5176). */
  draftSeed(id: string): Promise<BranchSite> {
    return conversationBranches.draftSeed(this.host, id);
  }
  /** Keep variation run `runId`'s draft as conversation `id`'s head, while it is still `startRef` and off the site (#5176). */
  commitDraft(
    id: string,
    startRef: string,
    runId: string,
    docs: ReadonlyMap<string, string> | null,
    stillWanted?: () => boolean
  ): Promise<conversationBranches.DraftCommit> {
    return conversationBranches.commitDraft(this.host, id, startRef, runId, docs, stillWanted);
  }
  private reconcileBranches(): Promise<void> {
    return conversationBranches.reconcileBranches(this.host);
  }
  /** The structural design diff of design state `base` to `head` (#5171), kept by the pair, or why it can't be made. */
  compareDesignStates(base: string, head: string): Promise<DesignDiffResult> {
    return designDiffs.compareDesignStates(this.host, base, head);
  }
  /** What conversation `id`'s row shows of its branch's design at a glance (#5171): null when it can't be compared. */
  branchDesignSwatches(id: string): Promise<DesignSwatches | null> {
    return designDiffs.branchDesignSwatches(this.host, id);
  }
  /** The site a branch's design state holds (#5172), for a live preview of it, or why it can't be shown. */
  branchSite(source: BranchPreviewSource): Promise<BranchSite> {
    return conversationBranches.branchSite(this.host, source);
  }
  /** A preview no longer shows the design state `pin` holds (branchSite). */
  unpinDesign(pin: DesignPin, sweep = true): void {
    return conversationBranches.unpinDesign(this.host, pin, sweep);
  }

  /** The comparison of conversation `id`'s branch, head with base (#5174), or null when it has no design state of its own. */
  branchDesignDiff(id: string): Promise<DesignDiffResult | null> {
    return designDiffs.branchDesignDiff(this.host, id);
  }
  /**
   * What applying conversation `conversationId`'s design to the site on the canvas would change (#5177), while
   * conversation `into` is open in the chat, stamped for adoptVariation.
   */
  reviewVariation(conversationId: string, into: string): Promise<VariationReview> {
    return variationAdoption.reviewVariation(this.host, conversationId, into);
  }
  /** Whether a reviewed variation's pick can be applied now, and what would come with it, writing nothing (#5177). */
  checkVariation(stamp: VariationStamp, selection: VariationSelection, title: string): Promise<AdoptVariationResult> {
    return variationAdoption.checkVariation(this.host, stamp, selection, title);
  }
  /** Apply a reviewed variation's whole design, or what was picked of it, as one History step (#5177). */
  adoptVariation(stamp: VariationStamp, selection: VariationSelection, title: string): Promise<AdoptVariationResult> {
    return variationAdoption.adoptVariation(this.host, stamp, selection, title);
  }
  /** The design state conversation `id`'s branch is at now (#5178), or null when it has none of its own. */
  branchDesignHead(id: string): Promise<string | null> {
    return designDiffs.branchDesignHead(this.host, id);
  }
  /** The documents design state `ref` holds (#5178), for inspect_variation, or why they can't be read. */
  designStateDocs(ref: string): ReturnType<typeof designDiffs.designStateDocs> {
    return designDiffs.designStateDocs(this.host, ref);
  }
  private collectGarbageNow(): Promise<void> {
    return undoHistory.collectGarbageNow(this.host);
  }
  private collectAssets(): Promise<void> {
    return undoHistory.collectAssets(this.host);
  }
  private sameAssetFile(dir: string, f: AssetFile): Promise<boolean> {
    return undoHistory.sameAssetFile(this.host, dir, f);
  }
  private wroteWhole(dir: string, f: AssetFile): Promise<boolean> {
    return undoHistory.wroteWhole(this.host, dir, f);
  }
  /** wroteWhole's answers, by file name, with the stat of the file each is about. */
  private wholeFiles = new Map<string, { stamp: string; own: boolean }>();

  /** What each stored version names, by hash and token. Versions never change, so the answers are kept. */
  private mentions = new Map<string, Map<string, boolean>>();
  /** What each project file names, by path and token, for as long as the file stays as it was. */
  private fileMentions = new Map<string, { stamp: string; known: Map<string, boolean> }>();
  private mentionCount = 0;
  private noteMentions(n: number): void {
    return undoHistory.noteMentions(this.host, n);
  }
  private namedIn(hash: string, tokens: string[], path: string | null = null): Promise<string[]> {
    return undoHistory.namedIn(this.host, hash, tokens, path);
  }
  private namedInFile(rel: string, tokens: string[]): Promise<string[] | null> {
    return undoHistory.namedInFile(this.host, rel, tokens);
  }
  private namedNow(tokens: string[]): Promise<Set<string>> {
    return undoHistory.namedNow(this.host, tokens);
  }
  private assetInventory(h: HistoryFile, mode: 'storage' | 'sweep'): Promise<AssetInventory | null> {
    return undoHistory.assetInventory(this.host, h, mode);
  }
  private reclaimBlocked(): string | undefined {
    return undoHistory.reclaimBlocked(this.host);
  }
  private storagePlan(h: HistoryFile): Promise<{
    info: StorageInfo;
    drop: { dir: string; from: number; to: number; files: AssetFile[]; blobs: Map<string, number>; turns: string[] } | null;
  }> {
    return undoHistory.storagePlan(this.host, h);
  }
  storageInfo(): Promise<StorageInfo> {
    return undoHistory.storageInfo(this.host);
  }
  /**
   * Measure what the saved versions take, once per opening and off its path (#4398): whether the sizes are whole. A
   * close stops it at once, whoever asked for it.
   */
  /** Whether what the saved versions take is known: a new project's from the start, an opened one's once measured. */
  get versionSizesKnown(): boolean {
    return this.versions.sizesKnown;
  }
  measureVersionSizes(): Promise<boolean> {
    const leaving = this.leavingAbort.signal;
    return this.versions.measureSizes(() => leaving.aborted).catch(() => false);
  }
  reclaimStorage(key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    return undoHistory.reclaimStorage(this.host, key);
  }
  /** What `shownHistory` last gave, and the History and AI run it gave it of. */
  private historyShown: { history: HistoryFile; busy: boolean; info: ReturnType<ProjectSession['historyInfo']> } | null = null;

  /**
   * History as the editor is shown it (`historyInfo`), frozen, and the same object until History is replaced or an AI
   * run starts or ends (History is never changed in place: each change installs a new one), so a snapshot that changed
   * nothing of it never turns it into text again (#4291).
   */
  shownHistory(): ReturnType<ProjectSession['historyInfo']> {
    const busy = !!this.activeRun;
    const shown = this.historyShown;
    if (shown && shown.history === this.history && shown.busy === busy) return shown.info;
    const made = this.historyInfo();
    // An AI run starting or ending changes Undo and Redo, never the steps: the same History keeps its frozen steps.
    if (shown && shown.history === this.history) made.entries = shown.info.entries;
    const info = frozen(made);
    this.historyShown = { history: this.history, busy, info };
    return info;
  }

  historyInfo(): {
    droppedRuns?: { [x: string]: DroppedRun } | undefined;
    turnStates?: string | undefined;
    canUndo: boolean;
    canRedo: boolean;
    undoLabel: string;
    redoLabel: string;
    entries: {
      components?: number | undefined;
      branch?: string | undefined;
      guestName?: string | undefined;
      preview?: string | undefined;
      revertsRunId?: string | undefined;
      revertsItems?: { runId: string; keys: string[] } | undefined;
      kept?: string[] | undefined;
      id: string;
      label: string;
      source: 'system' | 'user' | 'ai';
      time: string;
      revision: number;
      applied: boolean;
      runId: string | undefined;
    }[];
  } {
    return undoHistory.historyInfo(this.host);
  }

  // -------------------------------------------------------------------------
  // Saved versions (issue 260) and time travel: session-saved-versions.ts
  // -------------------------------------------------------------------------

  /** What `versionsInfo` last said, and the list, problem and sizes it said it of. */
  private versionsShown: {
    store: VersionStore;
    versions: readonly SavedVersion[];
    problem: string | null;
    sizes: number;
    info: VersionsInfo;
  } | null = null;

  versionsInfo(): VersionsInfo {
    return savedVersions.versionsInfo(this.host);
  }
  /** Work no saved version holds yet (#4621), for the toolbar's reminder to save one. */
  unversionedWork(matching: readonly string[] | undefined): UnversionedWork | null {
    return savedVersions.unversionedWork(this.host, matching);
  }
  private versionsBlocked(): Promise<string | null> {
    return savedVersions.versionsBlocked(this.host);
  }
  private versionMediaPaths(docs: Map<string, string>): Promise<string[]> {
    return savedVersions.versionMediaPaths(this.host, docs);
  }
  private captureVersion(name: string, opts: CaptureOptions = {}): Promise<SavedVersion> {
    return savedVersions.captureVersion(this.host, name, opts);
  }
  private captureGitVersion(git: VersionsGit, name: string, opts: CaptureOptions): Promise<SavedVersion> {
    return savedVersions.captureGitVersion(this.host, git, name, opts);
  }
  saveVersion(
    name: string,
    designSeen?: number
  ): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
    return savedVersions.saveVersion(this.host, name, designSeen);
  }
  saveVersionForRun(
    runId: string,
    name: string,
    stopped?: () => boolean
  ): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
    return savedVersions.saveVersionForRun(this.host, runId, name, stopped);
  }
  private storeVersion(
    name: string,
    why: string | null,
    stopped?: () => boolean
  ): Promise<{ ok: boolean; message?: string; id?: string; name?: string; missing?: string[] }> {
    return savedVersions.storeVersion(this.host, name, why, stopped);
  }
  private captureAuto(name: string, opts: Omit<CaptureOptions, 'auto' | 'plain'> = {}): Promise<SavedVersion> {
    return savedVersions.captureAuto(this.host, name, opts);
  }
  private listAuto(v: SavedVersion, name?: string, stop?: () => boolean): Promise<SavedVersion> {
    return savedVersions.listAuto(this.host, v, name, stop);
  }

  /** Set by close: a starting version not begun by then is never saved, and one being saved stops. */
  private leaving = false;
  private leavingAbort = new AbortController();

  private handoverContents(): Promise<Array<[string, string]>> {
    return savedVersions.handoverContents(this.host);
  }
  recordStartingVersion(): Promise<boolean> {
    return savedVersions.recordStartingVersion(this.host);
  }
  captureExported(name: string): Promise<ExportedVersion | { changed: string }> {
    return savedVersions.captureExported(this.host, name);
  }

  /**
   * A digest of the website's files written by hand (#2649): what a publish carries that no document says, such as an
   * endpoint's code or a public file of the author's own. Generated files, the library's and the editor's own are left
   * out. `known` keeps each file's hash by its stamp, so a file left alone is not read again. Null when the files could
   * not be read as they are.
   */
  async authoredDigest(known: Map<string, { stamp: string; hash: string }>): Promise<string | null> {
    try {
      const generated = new Set([...Object.keys(this.generated.files), ...Object.keys(this.generated.pending ?? {})]);
      const library = new Set(libraryFiles(this.docs.get(ASSETS_DOC)));
      const parts: string[] = [];
      // Only where a file can be written by hand, and only those that are looked at below: the rest are not looked at.
      const listed = await projectFilesIn(
        this.dir,
        BUILD_FILES,
        (path) => !generated.has(path) && !library.has(path) && writtenByHand(path),
        (dir) => dir === CUSTOM_DIR
      );
      // Every file the listing came across, and of those the ones written by hand, looked at below.
      perf.count('publishing.filesListed', listed.seen);
      for (const path of listed.paths) {
        const abs = join(this.dir, path);
        const started = Date.now();
        const st = await lookAt(abs);
        if (st === 'missing') continue;
        if (st === 'failed') return null;
        const kept = known.get(abs);
        let hash = kept && kept.stamp === stampOf(st) ? kept.hash : null;
        if (!hash) {
          const read = await hashFileAt(abs, (bytes) => {
            perf.count('publishing.filesHashed');
            perf.count('publishing.bytesHashed', bytes);
          });
          if (typeof read === 'string') return null;
          hash = read.hash;
          // Kept only for a file left alone long enough that its stat can stand for its bytes later.
          if (statTrusted(st, started, this.settleMs) && read.stamp === stampOf(st)) known.set(abs, { stamp: read.stamp, hash });
          else known.delete(abs);
        }
        parts.push(`${path}:${hash}`);
      }
      return sha(parts.sort().join('\n'));
    } catch {
      return null;
    }
  }

  listPublished(v: SavedVersion): Promise<SavedVersion> {
    return savedVersions.listPublished(this.host, v);
  }
  listExported(v: SavedVersion): Promise<SavedVersion> {
    return savedVersions.listExported(this.host, v);
  }
  private restorePlan(v: SavedVersion): Promise<
    | { ok: false; message: string }
    | {
        ok: true;
        state: ProjectState;
        docs: Map<string, string>;
        files: Array<{ path: string; hash: string; replaces: boolean }>;
        left: string[];
        others: string[];
      }
  > {
    return savedVersions.restorePlan(this.host, v);
  }
  private otherFiles(v: SavedVersion, docs: Map<string, string>, retires: boolean): Promise<string[]> {
    return savedVersions.otherFiles(this.host, v, docs, retires);
  }
  reviewVersion(id: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }> {
    return savedVersions.reviewVersion(this.host, id);
  }
  /** File `path` of saved version `id`'s review now and as the version holds it, for its diff (#4620). Changes nothing. */
  versionDiff(id: string, path: string): Promise<VersionDiff> {
    return savedVersions.versionDiff(this.host, id, path);
  }
  /** Drop the saved version diff reads not yet under way: their review is no longer shown (#4620). */
  cancelVersionDiffs(): void {
    return savedVersions.cancelVersionDiffs(this.host);
  }
  /** Saved version `id`'s site as it was saved, for its view (#4062). Changes nothing. */
  savedVersionSite(id: string): ReturnType<typeof savedVersions.savedVersionSite> {
    return savedVersions.savedVersionSite(this.host, id);
  }
  /** The saved bytes of media `paths` of saved version `id`, for its view (#4062). Changes nothing. */
  savedVersionMedia(id: string, paths: readonly string[]): Promise<Map<string, Buffer> | null> {
    return savedVersions.savedVersionMedia(this.host, id, paths);
  }
  /**
   * What which saved versions match is worked out from (#4216): the documents and the list, each replaced whole when it
   * changes, and the list's problem.
   */
  versionMatchInputs(): { docs: object; versions: readonly object[]; problem: string | null } {
    return { docs: this.docs, versions: this.versions.versions, problem: this.versions.problem };
  }
  /** The saved versions the site matches as it is now (#4216), by ID; null once `stop` says it is no longer wanted. */
  matchingVersions(hashes: Map<string, { text: string; hash: string }>, stop: () => boolean): Promise<string[] | null> {
    return savedVersions.matchingVersions(this.host, hashes, stop);
  }
  restoreVersion(id: string, expectedRevision: number, reviewed?: RestoreReviewed): Promise<RestoreVersionResult> {
    return savedVersions.restoreVersion(this.host, id, expectedRevision, reviewed);
  }
  restoreVersionForRun(
    runId: string,
    id: string,
    expectedRevision: number,
    reviewed: { files: string[]; replaced: string[]; others?: string[] },
    stopped?: () => boolean
  ): Promise<RestoreVersionResult> {
    return savedVersions.restoreVersionForRun(this.host, runId, id, expectedRevision, reviewed, stopped);
  }
  /** Put back one page, collection entry or media file of saved version `id`, as reviewed at `expectedRevision` (#4619). */
  restoreVersionItem(id: string, expectedRevision: number, target: VersionItemTarget): Promise<RestoreVersionItemResult> {
    return savedVersions.restoreVersionItem(this.host, id, expectedRevision, target);
  }
  private restoreNow(
    id: string,
    expectedRevision: number,
    reviewed?: { files: string[]; replaced: string[]; others?: string[] },
    stopped?: () => boolean,
    forRun = false,
    branch?: string | null
  ): Promise<RestoreVersionResult> {
    return savedVersions.restoreNow(this.host, id, expectedRevision, reviewed, stopped, forRun, branch);
  }
  private putFilesBack(written: Array<{ path: string; hash: string; prior: string | null }>, aside: string): Promise<boolean> {
    return savedVersions.putFilesBack(this.host, written, aside);
  }
  private recordRestore(v: SavedVersion, backup: { name: string }, op: string, files: string[]): Promise<string | undefined> {
    return savedVersions.recordRestore(this.host, v, backup, op, files);
  }
  private pendingVersionBlocks(): Promise<string | null> {
    return savedVersions.pendingVersionBlocks(this.host);
  }
  renameVersion(id: string, name: string): Promise<{ ok: boolean; message?: string }> {
    return savedVersions.renameVersion(this.host, id, name);
  }
  pinVersion(id: string, pinned: boolean): Promise<{ ok: boolean; message?: string }> {
    return savedVersions.pinVersion(this.host, id, pinned);
  }
  deleteVersion(id: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    return savedVersions.deleteVersion(this.host, id);
  }
  unloadedNotes(paths: readonly string[]): Promise<string | null> {
    return savedVersions.unloadedNotes(this.host, paths);
  }
  private unloadedEdit(skip: Set<string>): Promise<string | null> {
    return savedVersions.unloadedEdit(this.host, skip);
  }
  private sameInHistory(path: string, cur: string | undefined, hash: string | null): Promise<boolean> {
    return savedVersions.sameInHistory(this.host, path, cur, hash);
  }
  private inHistoryNow(path: string, text: string): string {
    return savedVersions.inHistoryNow(this.host, path, text);
  }
  private travel(to: number, checkpointRun?: string, reach?: savedVersions.TravelReach): Promise<ApplyResult> {
    return savedVersions.travel(this.host, to, checkpointRun, reach);
  }
  undo(
    confirmedGuest?: { entryId: string; revision: number },
    undone?: (entry: { label: string; guestName: string; guestGrant?: string }) => void,
    expected?: savedVersions.StepExpectation
  ): Promise<ApplyResult> {
    return savedVersions.undo(this.host, confirmedGuest, undone, expected);
  }
  redo(expected?: savedVersions.StepExpectation): Promise<ApplyResult> {
    return savedVersions.redo(this.host, expected);
  }
  stepTo(entryId: string, direction: 'undo' | 'redo', expected: { revision?: number; count?: number } = {}): Promise<ApplyResult> {
    return savedVersions.stepTo(this.host, entryId, direction, expected);
  }
  undoGroup(runId: string): Promise<ApplyResult> {
    return savedVersions.undoGroup(this.host, runId);
  }
  stepHistoryForRun(runId: string, direction: 'undo' | 'redo', steps = 1): Promise<ApplyResult> {
    return savedVersions.stepHistoryForRun(this.host, runId, direction, steps);
  }
  undoEntry(entryId: string): Promise<ApplyResult> {
    return savedVersions.undoEntry(this.host, entryId);
  }
  /** What a live-session guest's own Undo and Redo would take now (#4648, session-guest-history.ts). */
  guestHistory(grant: string): GuestHistoryOffers {
    return guestHistoryOffers(this.history, grant);
  }
  /** A live-session guest's own Undo or Redo of an edit of theirs (#4648, session-guest-history.ts). */
  stepGuestHistory(ask: GuestHistoryAsk): Promise<ApplyResult> {
    return stepGuestHistory(this.host, ask);
  }
  private restoreOnItsOwn(entry: HistoryEntry, at: number): Promise<ApplyResult> {
    return savedVersions.restoreOnItsOwn(this.host, entry, at);
  }
  aiTurnComponents(entryId: string): { entryId: string; runId: string; components: Array<{ id: string; name: string }> } | null {
    return savedVersions.aiTurnComponents(this.host, entryId);
  }
  reviewAiEntry(entryId: string, keys?: readonly string[]): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }> {
    return savedVersions.reviewAiEntry(this.host, entryId, keys);
  }
  revertAiEntry(entryId: string, expected: { revision?: number; history?: string } = {}, keys?: readonly string[]): Promise<ApplyResult> {
    return savedVersions.revertAiEntry(this.host, entryId, expected, keys);
  }
  aiTurnChanges(entryId: string): Promise<AiTurnChanges> {
    return savedVersions.aiTurnChanges(this.host, entryId);
  }
  keepAiItems(entryId: string, keys: readonly string[] | null, history?: string): Promise<{ ok: boolean; message?: string }> {
    return savedVersions.keepAiItems(this.host, entryId, keys, history);
  }
  private stepVersions(entry: HistoryEntry): Promise<DocVersions[] | null> {
    return savedVersions.stepVersions(this.host, entry);
  }
  private docName(path: string): string {
    return savedVersions.docName(this.host, path);
  }
  private aiTurnReview(entryId: string, keys?: readonly string[]): Promise<{ error: string } | savedVersions.AiTurnReviewed> {
    return savedVersions.aiTurnReview(this.host, entryId, keys);
  }

  // -------------------------------------------------------------------------
  // AI runs: session-ai-runs.ts
  // -------------------------------------------------------------------------

  /** `conversationId`: the conversation the request was made in (#5168), whose branch its committed changes move. */
  beginRun(runId: string, conversationId: string | null = null, designs?: number): Promise<string | null> {
    return aiRuns.beginRun(this.host, runId, conversationId, designs);
  }
  private runCheckpoint(runId: string, conversationId: string | null): ActiveRunInfo {
    return aiRuns.runCheckpoint(this.host, runId, conversationId);
  }
  private writeRunMarker(docs: Map<string, string> = this.docs) {
    return aiRuns.writeRunMarker(this.host, docs);
  }
  private runMarker(
    before: Map<string, string>,
    docs: Map<string, string>
  ): Promise<{ marker: RunMarker; written: ActiveRunInfo['written'] }> {
    return aiRuns.runMarker(this.host, before, docs);
  }
  private docHash(path: string, text: string): string {
    return aiRuns.docHash(this.host, path, text);
  }

  /** The text each part of a code component's code shows, by part, for an AI run limited to one part (#1416). */
  codePartTexts(source: string): ReturnType<typeof codePartTexts> {
    return codePartTexts(source);
  }

  /**
   * The pinned notes the project's owner keeps (controller/notes.ts), as last read: null until they are. Ticking a
   * task off resolves only a note that is open (tickResolutions).
   */
  notesKnown: () => readonly LiveNote[] | null = () => null;

  /**
   * The note changes a change from `before` to `after` makes by ticking off tasks made from notes (#4040): each such
   * note resolved, if it is open and still says what it did when the task was made from it (#5749). A note already
   * resolved, rewritten since or gone is left out, so undoing the tick never opens one the author resolved themselves,
   * and a rewritten note's new request stays open. Notes not read yet, or with History's moves of them still to be made,
   * are each resolved by a change that names the note's words: made only while the note still says them, and otherwise
   * a change that leaves the note as it is.
   */
  tickResolutions(before: ProjectState, after: ProjectState): Array<Extract<NoteChange, { kind: 'resolve' }>> {
    const ticked = notesTickedOff(before, after);
    if (!ticked.length) return [];
    // While History's note moves are still being made, the notes as last read are not yet what they will be.
    const known = this.notesPending().length ? null : this.notesKnown();
    return ticked
      .filter(({ id, text }) => !known || known.some((n) => n.id === id && !n.resolved && n.text === text))
      .map(({ id, text }) => ({ kind: 'resolve' as const, id, resolved: true, text }));
  }

  private emitNotes(pending: PendingNotes[]): void {
    return aiRuns.emitNotes(this.host, pending);
  }
  notesPending(): PendingNotes[] {
    return aiRuns.notesPending(this.host);
  }
  notesPendingUnreadable(): string[] {
    return aiRuns.notesPendingUnreadable(this.host);
  }
  notesApplied(ids: readonly string[]): Promise<void> {
    return aiRuns.notesApplied(this.host, ids);
  }
  runStartState(): ProjectState | null {
    return aiRuns.runStartState(this.host);
  }
  runChanged(): boolean {
    return aiRuns.runChanged(this.host);
  }
  writeRunFiles(
    runId: string,
    changes: Array<{ path: string; expected: string | null; next: string | null }>,
    allowed: () => boolean = () => true,
    refused?: () => Promise<string | null>
  ): Promise<{ ok: true } | { ok: false; message: string; conflict?: string; written?: string[] }> {
    return aiRuns.writeRunFiles(this.host, runId, changes, allowed, refused);
  }
  completeRun(
    label: string,
    guest?: { name: string; grant: string },
    stillWanted?: () => boolean,
    notes: NoteChange[] = []
  ): Promise<boolean> {
    return aiRuns.completeRun(this.host, label, guest, stillWanted, notes);
  }
  completeRunWithVersions(
    label: string,
    names: string[],
    stillWanted?: () => boolean,
    stopped?: () => boolean,
    notes: NoteChange[] = []
  ): Promise<{ committed: boolean; versions: Array<{ name: string; ok: boolean; message?: string; id?: string; missing?: string[] }> }> {
    return aiRuns.completeRunWithVersions(this.host, label, names, stillWanted, stopped, notes);
  }
  private commitRun(
    label: string,
    guest?: { name: string; grant: string },
    stillWanted?: () => boolean,
    notes: NoteChange[] = []
  ): Promise<boolean> {
    return aiRuns.commitRun(this.host, label, guest, stillWanted, notes);
  }
  abortRun(restart?: string): Promise<{ restored: boolean; conflict?: string; kept?: string[]; restarted?: true }> {
    return aiRuns.abortRun(this.host, restart);
  }
  private otherAtRoute(path: string, leaving: ReadonlySet<string>): Promise<string | null> {
    return aiRuns.otherAtRoute(this.host, path, leaving);
  }
  private routeTaken(path: string, leaving: ReadonlySet<string> = new Set()): Promise<string | null> {
    return aiRuns.routeTaken(this.host, path, leaving);
  }
  private restoreRunFiles(files: ActiveRunInfo['files']): Promise<string[]> {
    return aiRuns.restoreRunFiles(this.host, files);
  }
  keepSourceDraft(runId: string, definitionId: string, source: string, kind: 'rejected' | 'applied'): Promise<string | null> {
    return aiRuns.keepSourceDraft(this.host, runId, definitionId, source, kind);
  }
  discardAppliedDrafts(runId: string, paths: string[]): Promise<void> {
    return aiRuns.discardAppliedDrafts(this.host, runId, paths);
  }
  private revertAroundConflicts(run: NonNullable<ProjectSession['activeRun']>, touched: string[], changedOutside: string[]) {
    return aiRuns.revertAroundConflicts(this.host, run, touched, changedOutside);
  }

  // -------------------------------------------------------------------------
  // External changes: session-external-changes.ts
  // -------------------------------------------------------------------------

  reloadFromDisk(): Promise<{ ok: boolean; message?: string }> {
    return externalChanges.reloadFromDisk(this.host);
  }
  reloadChanged(paths: Iterable<string>): Promise<{ ok: boolean; message?: string }> {
    return externalChanges.reloadChanged(this.host, paths);
  }
  private ownSave(paths: string[]): Promise<boolean> {
    return externalChanges.ownSave(this.host, paths);
  }
  private readBack(): Promise<{ ok: boolean; message?: string }> {
    return externalChanges.readBack(this.host);
  }
  private editedSources(next: ProjectState): Promise<EditedSource[]> {
    return externalChanges.editedSources(this.host, next);
  }
  private refuseSources(sources: EditedSource[], why: string, result: { ok: false; message: string }) {
    return externalChanges.refuseSources(this.host, sources, why, result);
  }
  private setRefusedSources(standing: Map<string, RefusedSource>, opts: { quiet?: boolean } = {}) {
    return externalChanges.setRefusedSources(this.host, standing, opts);
  }
  refusedSourceDiagnostics(): Diagnostic[] {
    return externalChanges.refusedSourceDiagnostics(this.host);
  }
  private holdDeletedCode(next: ProjectState, raw: Map<string, string>): Promise<boolean> {
    return externalChanges.holdDeletedCode(this.host, next, raw);
  }
  private reconcileHolds(state: ProjectState): Promise<boolean> {
    return externalChanges.reconcileHolds(this.host, state);
  }
  private codeOwnerOf(path: string): string | undefined {
    return externalChanges.codeOwnerOf(this.host, path);
  }
  private noteAbsentSources(state: ProjectState, raw: Map<string, string>) {
    return externalChanges.noteAbsentSources(this.host, state, raw);
  }
  private reloadReadOnly(): Promise<{ ok: boolean; message?: string }> {
    return externalChanges.reloadReadOnly(this.host);
  }

  async close() {
    // A starting version still being saved stops at its next file, and its Git write at once: closing never waits for a
    // whole library.
    this.leaving = true;
    this.leavingAbort.abort();
    // A sweep not yet run is left to the next open, which sweeps first.
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    // The documents as they are left, recorded last of all (#6376) while the lock is this app's: best effort, so closing
    // never waits on a failure.
    if (this.lockState === 'held') void this.serialize(() => this.keepSavedDocuments()).catch(() => undefined);
    await this.writing.catch(() => undefined);
    await this.releaseLock();
    this.removeAllListeners();
    this.generation.clear();
    this.seenOnDisk.clear();
    this.contentHashes.clear();
    this.designCache.clear();
    this.siteIcons.clear();
  }
}

/** What the modules ProjectSession delegates to need of it (ProjectSession.host). */
type SessionHost = SavedVersionsHost &
  AiRunsHost &
  ExternalChangesHost &
  LockHost &
  ConflictsHost &
  WritesHost &
  CommandsHost &
  HistoryHost &
  BranchesHost;
/**
 * The members of ProjectSession those modules use, each by its literal name, which is how TypeScript reads a private
 * member's type: SessionHostCheck fails to compile unless the session has every member their host interfaces name, with
 * a type the interface accepts. A member one of them starts to use is added here.
 */
type SessionSees = {
  absentSources: ProjectSession['absentSources'];
  activeRun: ProjectSession['activeRun'];
  appWrites: ProjectSession['appWrites'];
  cloudCopies: ProjectSession['cloudCopies'];
  aiTurnReview: ProjectSession['aiTurnReview'];
  assetCheck: ProjectSession['assetCheck'];
  assetGate: ProjectSession['assetGate'];
  assetInventory: ProjectSession['assetInventory'];
  assetLook: ProjectSession['assetLook'];
  attemptContent: ProjectSession['attemptContent'];
  attempts: ProjectSession['attempts'];
  blobSizes: ProjectSession['blobSizes'];
  blobsNamedOnDisk: ProjectSession['blobsNamedOnDisk'];
  blobWrites: ProjectSession['blobWrites'];
  captureAuto: ProjectSession['captureAuto'];
  captureGitVersion: ProjectSession['captureGitVersion'];
  captureVersion: ProjectSession['captureVersion'];
  carryChecks: ProjectSession['carryChecks'];
  checkFolder: ProjectSession['checkFolder'];
  checkLock: ProjectSession['checkLock'];
  checksOf: ProjectSession['checksOf'];
  claimMutex: ProjectSession['claimMutex'];
  cleanRecord: ProjectSession['cleanRecord'];
  clipboards: ProjectSession['clipboards'];
  codeOwnerOf: ProjectSession['codeOwnerOf'];
  collectAssets: ProjectSession['collectAssets'];
  collectGarbage: ProjectSession['collectGarbage'];
  collectGarbageNow: ProjectSession['collectGarbageNow'];
  commitRun: ProjectSession['commitRun'];
  conflicts: ProjectSession['conflicts'];
  contentHashes: ProjectSession['contentHashes'];
  convertEditedLocked: ProjectSession['convertEditedLocked'];
  coreOf: ProjectSession['coreOf'];
  declaredPackages: ProjectSession['declaredPackages'];
  derived: ProjectSession['derived'];
  diffDocs: ProjectSession['diffDocs'];
  dir: ProjectSession['dir'];
  diskConflict: ProjectSession['diskConflict'];
  diskContent: ProjectSession['diskContent'];
  diskPresent: ProjectSession['diskPresent'];
  dismissedCopies: ProjectSession['dismissedCopies'];
  docHash: ProjectSession['docHash'];
  docName: ProjectSession['docName'];
  docs: ProjectSession['docs'];
  documentDiagnostics: ProjectSession['documentDiagnostics'];
  editedSources: ProjectSession['editedSources'];
  emit: ProjectSession['emit'];
  emitNotes: ProjectSession['emitNotes'];
  tickResolutions: ProjectSession['tickResolutions'];
  failedSave: ProjectSession['failedSave'];
  enteringFence: ProjectSession['enteringFence'];
  fence: ProjectSession['fence'];
  fenced: ProjectSession['fenced'];
  fileMentions: ProjectSession['fileMentions'];
  finishSave: ProjectSession['finishSave'];
  folderGone: ProjectSession['folderGone'];
  noteReplaced: ProjectSession['noteReplaced'];
  gateAssets: ProjectSession['gateAssets'];
  gcCountdown: ProjectSession['gcCountdown'];
  generate: ProjectSession['generate'];
  generated: ProjectSession['generated'];
  generatedContent: ProjectSession['generatedContent'];
  generateTimed: ProjectSession['generateTimed'];
  generation: ProjectSession['generation'];
  filesDay: ProjectSession['filesDay'];
  filesAt: ProjectSession['filesAt'];
  getBlob: ProjectSession['getBlob'];
  handoverContents: ProjectSession['handoverContents'];
  heartbeat: ProjectSession['heartbeat'];
  history: ProjectSession['history'];
  historyByteLimit: ProjectSession['historyByteLimit'];
  listedRevision: ProjectSession['listedRevision'];
  listStillOwn: ProjectSession['listStillOwn'];
  lockStillMine: ProjectSession['lockStillMine'];
  keepAtReturn: ProjectSession['keepAtReturn'];
  noteFound: ProjectSession['noteFound'];
  docsAtReturn: ProjectSession['docsAtReturn'];
  holdConflict: ProjectSession['holdConflict'];
  holdDeletedCode: ProjectSession['holdDeletedCode'];
  iconsAsked: ProjectSession['iconsAsked'];
  iconsPublished: ProjectSession['iconsPublished'];
  iconsRecalled: ProjectSession['iconsRecalled'];
  iconsRecord: ProjectSession['iconsRecord'];
  importing: ProjectSession['importing'];
  inHistoryNow: ProjectSession['inHistoryNow'];
  installHistory: ProjectSession['installHistory'];
  introducedProblems: ProjectSession['introducedProblems'];
  journalInPlace: ProjectSession['journalInPlace'];
  keepSavedDocuments: ProjectSession['keepSavedDocuments'];
  journalOf: ProjectSession['journalOf'];
  keptPageModules: ProjectSession['keptPageModules'];
  keptSamples: ProjectSession['keptSamples'];
  landing: ProjectSession['landing'];
  lastBeat: ProjectSession['lastBeat'];
  lateConflict: ProjectSession['lateConflict'];
  leaving: ProjectSession['leaving'];
  leavingAbort: ProjectSession['leavingAbort'];
  listAuto: ProjectSession['listAuto'];
  loadedHolds: ProjectSession['loadedHolds'];
  loadSavedCopies: ProjectSession['loadSavedCopies'];
  local: ProjectSession['local'];
  lockOwner: ProjectSession['lockOwner'];
  lockState: ProjectSession['lockState'];
  lockToken: ProjectSession['lockToken'];
  manifestRead: ProjectSession['manifestRead'];
  measureVersionSizes: ProjectSession['measureVersionSizes'];
  markerFit: ProjectSession['markerFit'];
  memo: ProjectSession['memo'];
  mentionCount: ProjectSession['mentionCount'];
  mentions: ProjectSession['mentions'];
  missingAssets: ProjectSession['missingAssets'];
  missingCode: ProjectSession['missingCode'];
  namedIn: ProjectSession['namedIn'];
  namedInFile: ProjectSession['namedInFile'];
  namedNow: ProjectSession['namedNow'];
  noteAbsentSources: ProjectSession['noteAbsentSources'];
  noteCloudCopies: ProjectSession['noteCloudCopies'];
  noteMentions: ProjectSession['noteMentions'];
  notesPending: ProjectSession['notesPending'];
  otherAtRoute: ProjectSession['otherAtRoute'];
  partialSave: ProjectSession['partialSave'];
  otherFiles: ProjectSession['otherFiles'];
  ownSave: ProjectSession['ownSave'];
  ownServerHook: ProjectSession['ownServerHook'];
  pending: ProjectSession['pending'];
  pendingVersionBlocks: ProjectSession['pendingVersionBlocks'];
  persist: ProjectSession['persist'];
  pinnedBlobs: ProjectSession['pinnedBlobs'];
  placeJournal: ProjectSession['placeJournal'];
  planHistory: ProjectSession['planHistory'];
  previewHold: ProjectSession['previewHold'];
  problemsOf: ProjectSession['problemsOf'];
  projectModules: ProjectSession['projectModules'];
  publishGenerated: ProjectSession['publishGenerated'];
  publishGeneratedNow: ProjectSession['publishGeneratedNow'];
  publishing: ProjectSession['publishing'];
  publishInstalled: ProjectSession['publishInstalled'];
  putBlob: ProjectSession['putBlob'];
  putFilesBack: ProjectSession['putFilesBack'];
  readBack: ProjectSession['readBack'];
  readHash: ProjectSession['readHash'];
  reopen: ProjectSession['reopen'];
  readOnly: ProjectSession['readOnly'];
  recallSiteIcons: ProjectSession['recallSiteIcons'];
  reclaimBlocked: ProjectSession['reclaimBlocked'];
  reconcileHolds: ProjectSession['reconcileHolds'];
  recordHistory: ProjectSession['recordHistory'];
  recordRestore: ProjectSession['recordRestore'];
  recordSiteIcons: ProjectSession['recordSiteIcons'];
  recordStep: ProjectSession['recordStep'];
  recoveryNotes: ProjectSession['recoveryNotes'];
  refreshAssetFiles: ProjectSession['refreshAssetFiles'];
  refreshLock: ProjectSession['refreshLock'];
  refusedSources: ProjectSession['refusedSources'];
  refuseSources: ProjectSession['refuseSources'];
  releaseConflict: ProjectSession['releaseConflict'];
  reloadReadOnly: ProjectSession['reloadReadOnly'];
  removeCanonical: ProjectSession['removeCanonical'];
  removeDeletedCodeLocked: ProjectSession['removeDeletedCodeLocked'];
  restoreGeneratedLocked: ProjectSession['restoreGeneratedLocked'];
  restoreNow: ProjectSession['restoreNow'];
  restoreOnItsOwn: ProjectSession['restoreOnItsOwn'];
  restorePlan: ProjectSession['restorePlan'];
  restoreRunFiles: ProjectSession['restoreRunFiles'];
  retireGeneratedLocked: ProjectSession['retireGeneratedLocked'];
  revertAroundConflicts: ProjectSession['revertAroundConflicts'];
  revision: ProjectSession['revision'];
  routeTaken: ProjectSession['routeTaken'];
  routingGrants: ProjectSession['routingGrants'];
  runChanged: ProjectSession['runChanged'];
  runCheckpoint: ProjectSession['runCheckpoint'];
  runMarker: ProjectSession['runMarker'];
  sameAssetFile: ProjectSession['sameAssetFile'];
  sameAsVersion: ProjectSession['sameAsVersion'];
  sameInHistory: ProjectSession['sameInHistory'];
  saveAttempt: ProjectSession['saveAttempt'];
  saveConflicts: ProjectSession['saveConflicts'];
  saveCopy: ProjectSession['saveCopy'];
  saveCopies: ProjectSession['saveCopies'];
  savedCopies: ProjectSession['savedCopies'];
  saveLocalState: ProjectSession['saveLocalState'];
  savingProblems: ProjectSession['savingProblems'];
  scanned: ProjectSession['scanned'];
  seenHash: ProjectSession['seenHash'];
  seenOnDisk: ProjectSession['seenOnDisk'];
  serialize: ProjectSession['serialize'];
  setRefusedSources: ProjectSession['setRefusedSources'];
  settleMs: ProjectSession['settleMs'];
  siteIcons: ProjectSession['siteIcons'];
  siteIconSource: ProjectSession['siteIconSource'];
  sourcePathOf: ProjectSession['sourcePathOf'];
  startHeartbeat: ProjectSession['startHeartbeat'];
  state: ProjectSession['state'];
  stepVersions: ProjectSession['stepVersions'];
  stillOwner: ProjectSession['stillOwner'];
  stopHeartbeat: ProjectSession['stopHeartbeat'];
  storagePlan: ProjectSession['storagePlan'];
  storeBlobs: ProjectSession['storeBlobs'];
  unlisted: ProjectSession['unlisted'];
  ownList: ProjectSession['ownList'];
  storeVersion: ProjectSession['storeVersion'];
  sweep: ProjectSession['sweep'];
  sweepDelayMs: ProjectSession['sweepDelayMs'];
  sweepSoon: ProjectSession['sweepSoon'];
  sweepTimer: ProjectSession['sweepTimer'];
  syncFoldersOf: ProjectSession['syncFoldersOf'];
  travel: ProjectSession['travel'];
  unloadedEdit: ProjectSession['unloadedEdit'];
  unsettled: ProjectSession['unsettled'];
  untouched: ProjectSession['untouched'];
  usageParts: ProjectSession['usageParts'];
  validation: ProjectSession['validation'];
  versionHashes: ProjectSession['versionHashes'];
  versionMediaPaths: ProjectSession['versionMediaPaths'];
  versions: ProjectSession['versions'];
  versionsBlocked: ProjectSession['versionsBlocked'];
  versionsShown: ProjectSession['versionsShown'];
  wholeFiles: ProjectSession['wholeFiles'];
  withOwnClaim: ProjectSession['withOwnClaim'];
  writeBlocked: ProjectSession['writeBlocked'];
  writeFailure: ProjectSession['writeFailure'];
  writeFailures: ProjectSession['writeFailures'];
  writeJournal: ProjectSession['writeJournal'];
  writeManifest: ProjectSession['writeManifest'];
  writeRevision: ProjectSession['writeRevision'];
  writeRunMarker: ProjectSession['writeRunMarker'];
  writeState: ProjectSession['writeState'];
  branchOwner: ProjectSession['branchOwner'];
  arrivingOwner: ProjectSession['arrivingOwner'];
  arrivingUnknown: ProjectSession['arrivingUnknown'];
  designPuts: ProjectSession['designPuts'];
  designOwner: ProjectSession['designOwner'];
  branchWanted: ProjectSession['branchWanted'];
  ownerUnknown: ProjectSession['ownerUnknown'];
  tookFrom: ProjectSession['tookFrom'];
  stoppedSwitch: ProjectSession['stoppedSwitch'];
  stopMidSwitch: ProjectSession['stopMidSwitch'];
  conversationKept: ProjectSession['conversationKept'];
  checkouts: ProjectSession['checkouts'];
  designCache: ProjectSession['designCache'];
  designPins: ProjectSession['designPins'];
  committedDocs: ProjectSession['committedDocs'];
  designStateOf: ProjectSession['designStateOf'];
  designManifest: ProjectSession['designManifest'];
  designStateSite: ProjectSession['designStateSite'];
  loadProblem: ProjectSession['loadProblem'];
  designRoots: ProjectSession['designRoots'];
  advanceBranch: ProjectSession['advanceBranch'];
  followBranch: ProjectSession['followBranch'];
  headIsDesign: ProjectSession['headIsDesign'];
  runDesignState: ProjectSession['runDesignState'];
  turnDesign: ProjectSession['turnDesign'];
  written: ProjectSession['written'];
  writtenFiles: ProjectSession['writtenFiles'];
  wroteWhole: ProjectSession['wroteWhole'];
};
type Satisfies<T extends SessionHost> = T;
type _SessionHostCheck = Satisfies<SessionSees>;

/** Refuse a project of another format, before anything of it is recovered or written. */
async function assertKnownFormat(dir: string, read?: DocReader) {
  // Every document file is scanned on its own: the full read stops at the first broken document, which may sort before
  // one of another format, and it keys documents by id, which a crafted id can hide. The scan looks at every document
  // the read takes, so the read finds no other format that the scan let through.
  // Anything else wrong with the documents is reported by the normal open, after recovery has had its chance.
  const other = await foreignDocument(dir, read);
  if (other) throw new ProjectFormatError(`${formatRefusal(other.path, other.version)} Nothing was changed.`);
  await assertKnownRollback(dir);
  const journal = await readIfExists(join(dir, LOCAL_DIR, 'journal.json'));
  let version: unknown;
  try {
    version = journal ? JSON.parse(journal).schemaVersion : undefined;
  } catch {
    return; // recovery sets an unreadable journal aside
  }
  if (isOtherFormat(version)) throw foreignJournal(version);
}

/** What a save set aside part way left (#6425), in the save indicator's words (SaveFailure `partial`). */
function partialSaveMessage(p: PartialSave): string {
  if (p.paths?.length) return `The interrupted save may already have changed ${p.paths.join(', ')}.`;
  const kept = p.asides.length ? ` What could be kept of it is in ${p.asides.join(', ')}.` : '';
  return `Which files the interrupted save changed is not known.${kept}`;
}

function emptyHistory(): HistoryFile {
  return { schemaVersion: SCHEMA_VERSION, entries: [], cursor: 0 };
}

/** Why Retry left a save unfinished, with History's file an earlier list than the one last saved (#6532). */
const LIST_EARLIER = 'History is an earlier copy than the one last saved, perhaps while a sync catches up.';

/** Undo steps hold whole documents, so they are only usable in the format they were written in. */
function usableHistory(file: HistoryFile | null): HistoryFile {
  if (!file || file.schemaVersion !== SCHEMA_VERSION) return emptyHistory();
  // The revision it was written at is the project's (historyRevision), not History's.
  const { revision: _revision, ...history } = file;
  return usableDesignStates(history);
}

/** What opening a project says of the cloud drives' conflict copies it found beside its documents (#3836). */
/**
 * A batch's operations as the engine reads them, or why it refuses one: the same for every way into the project, and
 * asked of a batch before anything waits on it (#4566) as well as when it is applied.
 */
export function readOperations(operations: readonly unknown[]): { ok: true; ops: EditOperation[] } | { ok: false; error: ToolError } {
  const ops: EditOperation[] = [];
  for (const raw of operations) {
    const v = validateOperation(raw);
    // A source's settings may hold the very credential they should only name: the problem is said in fixed words.
    const settings = (raw as { type?: unknown })?.type === 'source.upsert';
    if (!v.ok)
      return {
        ok: false,
        error: {
          code: 'INVALID_ARGUMENT',
          message: settings
            ? 'A source’s settings are not valid: name each credential it signs in with as { "$secret": "<name>" }, never its value.'
            : v.message,
          recoverable: true
        }
      };
    ops.push(v.op);
  }
  return { ok: true, ops };
}

/**
 * Why the session would refuse a batch of `operations` whatever the project holds (they can't be written as JSON, or
 * one isn't an operation), or null: for a way into the project that has work to do before it applies the batch, such as
 * holding an AI request's answer for it or writing the pictures it shows (#4566).
 */
export function operationsRefusal(operations: readonly unknown[]): ToolError | null {
  try {
    JSON.stringify(operations);
  } catch {
    return { code: 'INVALID_ARGUMENT', message: 'That change could not be read, so nothing was saved.', recoverable: false };
  }
  const read = readOperations(operations);
  return read.ok ? null : read.error;
}

export function cloudCopiesNote(count: number): string {
  return `A cloud drive kept ${count === 1 ? 'a second copy of a file' : `second copies of ${count} files`} in this project. It opened with the originals, and the ${count === 1 ? 'copy is' : 'copies are'} still there: compare and choose in Project health.`;
}

/** Whether two document maps hold the same documents with the same text, `except` one path. */
/**
 * How many of `next`'s canonical documents are not the very objects `prev` holds: the documents a change copied (or
 * made). Only for the timing marks (src/shared/perf.ts).
 */
function docsCopied(prev: ProjectState, next: ProjectState): number {
  let n = 0;
  const one = (a: unknown, b: unknown) => {
    if (b !== undefined && a !== b) n++;
  };
  const each = <T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined, fn: (x: T | undefined, y: T) => void) => {
    for (const k of Object.keys(b ?? {})) fn(a && Object.hasOwn(a, k) ? a[k] : undefined, b![k]);
  };
  for (const k of ['manifest', 'site', 'tokens', 'assets', 'themeLock', 'brief', 'tasks', 'published', 'authors'] as const)
    one(prev[k], next[k]);
  each(prev.pages, next.pages, one);
  each(prev.components, next.components, one);
  each(prev.sources, next.sources, one);
  each(prev.collections, next.collections, (a, b) => {
    one(a?.settings, b.settings);
    each(a?.entries, b.entries, one);
  });
  return n;
}

export { readJson };

/** Project `state` with the editing mode `site` is in now (#5176): Content mode is a working copy's, never a design's. */
function withEditingMode(state: ProjectState, site: ProjectState): ProjectState {
  if (state.manifest.editingMode === site.manifest.editingMode) return state;
  const manifest = { ...state.manifest };
  delete manifest.editingMode;
  if (site.manifest.editingMode) manifest.editingMode = site.manifest.editingMode;
  return { ...state, manifest };
}
