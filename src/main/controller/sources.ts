/**
 * The project's external sources (#680, #1859), moved out of the Controller (#3716): their syncs and the status each
 * leaves, the assistant's source tools, testing and saving their settings, and a collection's record files and CSV.
 */
import { app, dialog } from 'electron';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type {
  CollectionCsvResult,
  RecordFileResult,
  RecordImportRequest,
  RecordImportResult,
  SourceReply,
  SourceStoppedOn,
  SourceSettingsDraft,
  SourceSyncStatus
} from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState, SourceDoc } from '@shared/types';
import { exportedSourcesProblem } from '../export';
import { ProjectSession } from '../project/session';
import { importImageBytes, importPackageImage } from '../project/assets';
import { MAX_RECORD_PICTURE_BYTES, RECORD_PICTURE_DEADLINE_MS, stageRecordPictures } from '../record-pictures';
import { sourceSpoolRoot, sourceStores, sourceSyncRunner } from '../sources/process';
import {
  holdsSecret,
  sampleSource,
  sourceDraftState,
  syncSource,
  type SourceSampleResult,
  type SourceSyncResult,
  type SyncDeps
} from '../sources/sync';
import { writingFingerprint } from '../sources/approvals';
import { DraftRunError } from '../sources/client';
import { changesDocument, draftFailureMessage, uploadFailureMessage } from '../sources/draft-editing';
import { isAssetKind, sanityDraftFields, type DraftField, type SanityDraftRequest, type SanityDraftResult } from '@shared/sanity-drafts';
import type { SanityAssetKind } from '@shared/sanity-assets';
import { HOLDS_SECRET, readUpload, uploadFilters, uploadHoldsSecret } from '../sources/sanity-uploads';
import type { DraftAction } from '../sources/sanity-drafts';
import { redactSecrets } from '../sources/redact';
import { keptSyncResult, SOURCE_SYNC_FILE, withSyncResult, writeSourceSyncStatus } from '../sources/sync-status';
import { SOURCE_SYNC_COOLDOWN_MS, syncCooldownMessage } from '@shared/sources';
import { createAgentSources } from '../sources/agent';
import { editsDrafts, effectiveMapping, sourceFingerprint, writeSecretName } from '@shared/sources';
import type { SourceToolHost } from '@agent/source-tools';
import {
  collectionSheet,
  planRecordImport,
  recordImportTargetProblem,
  recordTargets,
  sheetOmissions,
  type RecordMapping
} from '@pipeline/record-import';
import {
  MAX_RECORD_COLUMNS,
  MAX_RECORD_FILE_BYTES,
  MAX_RECORD_ROWS,
  RecordFileError,
  columnName,
  readRecordTable,
  recordName,
  type RecordFormat
} from '@shared/record-table';
import { readTextFile } from '../text-file';
import { csvText } from '@shared/csv';
import { atomicWrite } from '../project/fsutil';
import { exportBaseName } from '@shared/project-name';
import { perf } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { isInside } from './shared';
import type { LandingRun } from './support';
import type { SourceTable } from '@shared/csv-source';
import type { FeedChoice } from '@shared/feed-source';

/** A sync's result as it is said outside the main process: without what the next sync asks the source with (#4558). */
function shownResult(r: SourceSyncResult): SourceSyncResult {
  if (!r.ok || !r.cache) return r;
  const shown = { ...r };
  delete shown.cache;
  return shown;
}

/** The project's external sources and their syncs. */
export class SourceCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** How the open project's sources' syncs last went (#1859), as its `.siteorigin/source-sync.json` keeps them. */
  sourceSyncStatus: Record<string, SourceSyncStatus> = {};

  /**
   * What an AI run's own syncs and source changes did to its sources' sync status (#1964), in the order they did it,
   * kept until the run ends: all of it when its History step was kept, as Sync now and Save keep theirs. Otherwise the
   * run was rolled back, or changed nothing: what changed the project (`landed`) is let go, so a sync whose entries a
   * Stop took back never says it brought them in, and so is any sync that found the project up to date after one did;
   * a failure, and an up-to-date sync before anything landed, still say how the source is.
   */
  private stagedRunStatus: Array<{ runId: string; session: ProjectSession; landed: boolean; failed: boolean; keep: () => Promise<void> }> =
    [];

  /** Keep what the run that just ended staged (stagedRunStatus), in the order it was staged, decided once for each run. */
  async settleRunStatuses() {
    const staged = this.stagedRunStatus.splice(0);
    const kept = new Map<string, boolean>();
    for (const item of staged)
      if (!kept.has(item.runId))
        kept.set(
          item.runId,
          item.session.historyInfo().entries.some((e) => e.runId === item.runId && e.applied)
        );
    const changed = new Set<string>();
    const keep: Array<() => Promise<void>> = [];
    for (const item of staged) {
      if (kept.get(item.runId)) keep.push(item.keep);
      else if (item.landed) changed.add(item.runId);
      else if (item.failed || !changed.has(item.runId)) keep.push(item.keep);
    }
    for (const k of keep) await k().catch(() => undefined);
  }

  /**
   * Keep how a sync of source `sourceId` ended (#1859), in the project's local state and the next snapshot, while the
   * source is still the one it synced (`binding`: its settings as the sync began, never a replacement saved meanwhile).
   * A sync that landed is kept even when the project began closing since, while this app still holds the folder; a
   * failure only while the sync is still wanted (`current`), as the closing or a stop may be what ended it. A status
   * that cannot be written is still shown in this opening.
   */
  private async keepSyncStatus(
    s: ProjectSession,
    sourceId: string,
    binding: SourceDoc | undefined,
    r: SourceSyncResult,
    current: () => boolean
  ): Promise<void> {
    if (!binding || !keptSyncResult(r) || (!r.ok && !current()) || s.readOnly || s.state.sources?.[sourceId] !== binding) return;
    const statuses = this.context.session === s ? this.sourceSyncStatus : this.closedSyncStatus(s);
    if (!statuses) return;
    const next = withSyncResult(statuses, new Set(Object.keys(s.state.sources ?? {})), sourceId, r, new Date().toISOString());
    if (this.context.session === s) this.sourceSyncStatus = next;
    await this.writeSyncStatus(s, next);
    if (this.context.session === s && !this.peers.lifecycle.closing) this.peers.snapshots.sendSnapshot();
  }

  /** The statuses of a project that has closed since its sync began: those it had, kept until the next opening. */
  private closedSyncStatus(s: ProjectSession): Record<string, SourceSyncStatus> | null {
    return this.syncStatusOf?.session.deref() === s ? this.syncStatusOf.statuses : null;
  }

  /**
   * The project and statuses the editor last showed, so a sync that ends as its project closes still has them. The
   * project is held weakly: once closed, only its own syncs still running keep it (#1039).
   */
  syncStatusOf: { session: WeakRef<ProjectSession>; statuses: Record<string, SourceSyncStatus> } | null = null;

  /** Statuses are written one at a time, in the order they were made, so the file always ends as the last one left it. */
  private syncStatusWrites: Promise<unknown> = Promise.resolve();

  /** Write `statuses` as project `s`'s, after any write before it, while this app still owns the project. */
  private writeSyncStatus(s: ProjectSession, statuses: Record<string, SourceSyncStatus>): Promise<void> {
    if (this.context.session === s) this.syncStatusOf = { session: new WeakRef(s), statuses };
    // An opening whose file could not be read writes none over it: it may hold other sources' statuses.
    if (this.syncStatusUnread.has(s)) return Promise.resolve();
    const write = this.syncStatusWrites.then(() =>
      s.whileOwner(() => writeSourceSyncStatus(s.local(SOURCE_SYNC_FILE), statuses)).catch(() => false)
    );
    this.syncStatusWrites = write;
    return write.then(() => undefined);
  }

  /** Openings whose sync status file was there but could not be read. */
  syncStatusUnread = new WeakSet<ProjectSession>();

  /**
   * Source `sourceId`'s status once its settings are saved (`was`: as they were before, null for a new connection). The
   * same settings saved again keep it whole, a failure too. Changed settings of a collection that holds the source's
   * entries keep when those entries last came in and a failure since, as they are still that sync's until another
   * succeeds (#4558), but never what the next sync asked the old settings with. A new connection starts with no syncs,
   * whatever the source synced under that ID before. Made in the same turn as the save, so no sync of the new settings
   * can end before it.
   */
  private syncStatusAfterSave(s: ProjectSession, sourceId: string, was: SourceDoc | null): Promise<void> {
    // Also for a project that began closing as the save landed, while this app still holds its folder.
    const statuses = this.context.session === s ? this.sourceSyncStatus : this.closedSyncStatus(s);
    if (!statuses || !Object.hasOwn(statuses, sourceId)) return Promise.resolve();
    const saved = s.state.sources?.[sourceId];
    if (!!was && !!saved && sourceFingerprint(was) === sourceFingerprint(saved)) return Promise.resolve();
    const next = { ...statuses };
    const collections = s.state.collections ?? {};
    const attached =
      !!was && !!saved && Object.hasOwn(collections, saved.collectionId) && collections[saved.collectionId].settings.sourceId === sourceId;
    if (attached) {
      const kept = { ...statuses[sourceId] };
      delete kept.cache;
      next[sourceId] = kept;
    } else delete next[sourceId];
    if (this.context.session === s) this.sourceSyncStatus = next;
    const written = this.writeSyncStatus(s, next);
    if (this.context.session === s && !this.peers.lifecycle.closing) this.peers.snapshots.sendSnapshot();
    return written;
  }

  /**
   * Read the spreadsheet (.csv) or JSON file of records at `file` (`format` says which: by its name without) to import
   * into collection `collectionId` of the project open as `opening`, as a table, writing nothing (#1917). The editor
   * maps its columns, reviews the import and commits it as one change.
   */
  async readRecordFile(opening: string, collectionId: string, file: string, format?: RecordFormat): Promise<RecordFileResult> {
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the file could be read.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // A collection the file can't go into says so before anything is read.
    const target = recordImportTargetProblem(s.state, collectionId);
    if (target) return { ok: false, message: target };
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    const name = basename(file);
    const read = await readTextFile(file, MAX_RECORD_FILE_BYTES);
    if (!read.ok) {
      if (read.problem === 'unreadable') return { ok: false, message: `${name} can’t be read: ${read.why}.` };
      if (read.problem === 'large')
        return {
          ok: false,
          message: `${name} is larger than ${MAX_RECORD_FILE_BYTES / 1024 / 1024} MB, the most a collection imports at a time. Split it into smaller files.`
        };
      return { ok: false, message: `${name} isn’t saved as UTF-8 text. In the spreadsheet, save it as “CSV UTF-8”, then import again.` };
    }
    const text = read.text;
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    try {
      return { ok: true, table: readRecordTable(name, text, format) };
    } catch (e) {
      return { ok: false, message: e instanceof RecordFileError ? e.message : `${name} can’t be read: ${(e as Error).message}` };
    }
  }

  /**
   * Save collection `collectionId` of the project open as `opening` as a spreadsheet (.csv) outside the project (the
   * chooser, unless `dest` is given): a row for each entry, with its slug, title, excerpt and every field a file can
   * fill, which imports back as it is (#1917).
   */
  async exportCollectionCsv(opening: string, collectionId: string, dest?: string): Promise<CollectionCsvResult> {
    const s = this.context.session;
    const closed = { ok: false, message: 'The project was closed before the collection was exported.' };
    const gone = { ok: false, message: 'That collection is no longer in the project.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    if (!Object.hasOwn(s.state.collections, collectionId)) return gone;
    let file = dest;
    if (!file) {
      const name = s.state.collections[collectionId].settings.name;
      const r = await dialog.showSaveDialog(this.context.getWindow()!, {
        title: `Export ${name} as a spreadsheet`,
        defaultPath: join(app.getPath('documents'), `${exportBaseName(name, collectionId)}.csv`),
        filters: [{ name: 'Spreadsheet (CSV)', extensions: ['csv'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
    }
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    // A file written into the project would be one of its own, outside its history.
    if (isInside(s.dir, file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    // The collection as it is once the chooser closed.
    const sheet = collectionSheet(s.state, collectionId);
    if (!sheet.length) return gone;
    // Counted from the same state the rows were, before anything waits.
    const leftOut = sheetOmissions(s.state, collectionId);
    try {
      await atomicWrite(file, csvText(sheet));
    } catch (e) {
      return { ok: false, message: `The collection was not exported: ${(e as Error).message}` };
    }
    return { ok: true, path: file, entries: sheet.length - 1, ...(leftOut.length ? { leftOut } : {}) };
  }

  /** Imports downloading their pictures (#5394), by the editor's name for each: Cancel ends one. */
  private recordImports = new Map<string, AbortController>();

  /**
   * Import records whose pictures are given by their web addresses into a collection (#5394), as the review planned the
   * import at revision `expectedRevision`: planned again here, its pictures downloaded (all of them before anything is
   * written, so one that can't be stops the import with every such picture named by record and column), added to the
   * library, and landed as one change with the records, which one Undo takes back. Nothing lands if the project changed
   * since the review, or the import is called off.
   */
  async importRecords(request: RecordImportRequest): Promise<RecordImportResult> {
    const { opening, requestId, collectionId, table, existing, newStatus, matchItems, expectedRevision, label } = request;
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the records were imported.' };
    const stale = {
      ok: false as const,
      message: 'The project changed while the import was being reviewed, so nothing was imported. Review it again.'
    };
    const now = () =>
      this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
        ? closed
        : s!.readOnly
          ? { ok: false as const, message: s!.readOnly.reason }
          : this.context.aiBusy()
            ? { ok: false as const, message: 'The AI is making changes. Stop it before importing.' }
            : s!.revision !== expectedRevision
              ? stale
              : null;
    if (!s || this.recordImports.has(requestId)) return closed;
    const before = now();
    if (before) return before;
    // The table as the file reader makes one, and a choice for each column of it: anything else is no review's.
    const c = Object.hasOwn(s.state.collections, collectionId) ? s.state.collections[collectionId] : undefined;
    const targets = new Set<string>(c ? recordTargets(c) : []);
    const chosen = request.mapping.filter((t): t is string => t !== null);
    if (
      !c ||
      table.columns.length > MAX_RECORD_COLUMNS ||
      table.rows.length > MAX_RECORD_ROWS ||
      request.mapping.length !== table.columns.length ||
      table.rows.some((r) => r.length > table.columns.length) ||
      (table.rowNumbers !== undefined && table.rowNumbers.length !== table.rows.length) ||
      chosen.some((t) => !targets.has(t)) ||
      new Set(chosen).size !== chosen.length ||
      // No more than a file the reader takes could hold, its cells written out (quotes and escapes at most doubling it).
      JSON.stringify(table.rows).length > 3 * MAX_RECORD_FILE_BYTES
    )
      return { ok: false, message: 'The import can’t be read as the review gave it, so nothing was imported. Review it again.' };
    const plan = planRecordImport(s.state, collectionId, table, request.mapping as RecordMapping, existing, {
      newStatus,
      matchItems
    });
    if (plan.problems.length)
      return { ok: false, problems: plan.problems.map((message) => ({ message, column: plan.problemColumn[message] })) };
    const urls = [...new Set(plan.records.flatMap((r) => r.pictures ?? []).map((p) => p.url))];
    const abort = new AbortController();
    this.recordImports.set(requestId, abort);
    this.sourceSyncs.add(abort);
    const canceled = { ok: false as const };
    let dir: string | undefined;
    try {
      dir = await fs.mkdtemp(join(tmpdir(), 'siteorigin-record-pictures-'));
      const got = await stageRecordPictures(urls, dir, abort.signal, {
        ...(this.peers.library.remoteImageFetch ? { fetchImage: this.peers.library.remoteImageFetch } : {})
      });
      if (got.stopped === 'canceled') return now() ?? canceled;
      if (got.stopped === 'too-large')
        return {
          ok: false,
          message: `The pictures add up to more than ${MAX_RECORD_PICTURE_BYTES / 1024 ** 3} GB, the most one import downloads, so nothing was imported. Split the file into smaller ones.`
        };
      if (got.stopped === 'too-long')
        return {
          ok: false,
          message: `The pictures took longer than ${RECORD_PICTURE_DEADLINE_MS / 60_000} minutes to download, so nothing was imported. Try again, or split the file into smaller ones.`
        };
      if (got.failed.size) {
        // Each record a picture failed for, in the file's order, named as the review names a cell's problem.
        const problems = plan.records.flatMap((r) =>
          (r.pictures ?? []).flatMap((p) => {
            const why = got.failed.get(p.url);
            return why ? [{ message: `${recordName(table, r.row)}, ${columnName(table, p.column)}: ${why}.`, column: p.column }] : [];
          })
        );
        return { ok: false, problems };
      }
      const staged = got.staged;
      // Written before their records exist, as any import's files are: the session holds off sweeping meanwhile.
      return await this.peers.assets.serialImport(() =>
        s.withImport(async (): Promise<RecordImportResult> => {
          const held = now();
          if (held || abort.signal.aborted) return held ?? canceled;
          const wanted = () => {
            if (now() || abort.signal.aborted) throw new Error('Canceled');
          };
          const known = Object.values(s.state.assets.assets);
          const altRoute = this.peers.assets.altRoute();
          const added: AssetRecord[] = [];
          const assetOf = new Map<string, string>();
          for (const url of urls) {
            const file = staged.get(url)!;
            let made: Awaited<ReturnType<typeof importImageBytes>>;
            try {
              made = await importImageBytes(
                s.dir,
                file.name,
                await fs.readFile(file.path),
                known,
                this.peers.assets.writeFence(s, wanted),
                wanted
              );
            } catch (e) {
              const stop = now();
              if (stop || abort.signal.aborted) return stop ?? canceled;
              // Its reason alone, for each record giving it: the importer's begin "{its name} was not imported because …".
              const why = (e as Error).message.replace(/^.*? was not imported(?::| because)\s*/, '').replace(/\.$/, '');
              return {
                ok: false,
                problems: plan.records.flatMap((r) =>
                  (r.pictures ?? [])
                    .filter((p) => p.url === url)
                    .map((p) => ({ message: `${recordName(table, r.row)}, ${columnName(table, p.column)}: ${why}.`, column: p.column }))
                )
              };
            }
            if (made.restored) await this.peers.external.checkAssetFiles(s);
            // Two addresses with the same picture are one image in the library, as two files of it are.
            if (!made.existing) {
              added.push(this.peers.assets.awaitingAlt(made.record, altRoute));
              known.push(made.record);
            }
            assetOf.set(url, made.record.id);
          }
          const counts = { creates: 0, published: 0, updates: 0 };
          const entries = s.state.collections[collectionId]?.entries ?? {};
          const ops = plan.records.flatMap(({ op, pictures, move }) => {
            const out = { ...op } as Record<string, unknown>;
            // An entry's move to its Webflow item's new slug: its record's own operation is the one counted.
            if (move) return [op];
            if (pictures?.length) {
              const values = { ...((out.values as Record<string, unknown> | undefined) ?? {}) };
              const entry = op.type === 'entry.update' ? entries[op.entryId] : undefined;
              for (const p of pictures) {
                const assetId = assetOf.get(p.url)!;
                const stored = entry?.values?.[p.field] as { assetId?: unknown } | undefined;
                // The picture the entry already shows keeps its description.
                if (stored?.assetId !== assetId) values[p.field] = assetId;
              }
              if (Object.keys(values).length) out.values = values;
              // An entry whose pictures are all its own already is left as it is.
              if (op.type === 'entry.update' && Object.keys(out).length === 3) return [];
              // One a new picture changes is named by its slug, as a record's other changes name it (planRecordImport).
              if (op.type === 'entry.update' && out.slug === undefined && entry) out.slug = entry.slug;
            }
            if (op.type === 'entry.create') {
              counts.creates++;
              if (op.draft === false) counts.published++;
            } else if (op.type === 'entry.update') counts.updates++;
            return [out as EditOperation];
          });
          const operations: EditOperation[] = [...added.map((asset) => ({ type: 'asset.add' as const, asset })), ...ops];
          if (abort.signal.aborted) return canceled;
          // Every record already as the file has it, pictures and all: nothing to save.
          if (!operations.length) return { ok: true, revision: s.revision, workspaceKey: opening, ...counts, pictures: 0 };
          // Called off until the last moment the change can be turned away whole (CommitOptions.guard): after that, it
          // lands, and the editor says so.
          const guard = () =>
            abort.signal.aborted ? { code: 'CANCELLED' as const, message: 'The import was called off.', recoverable: true } : null;
          const r = await this.peers.editing.apply({ operations, expectedRevision }, { opening, label, guard });
          // Turned away by the guard: said by no one, as the review is closed. Any other refusal is said, even after
          // Cancel, since the change may have gone further than the guard could stop.
          if (!r.ok)
            return abort.signal.aborted && r.error?.code === 'CANCELLED'
              ? canceled
              : { ok: false, message: r.error?.message ?? 'The records could not be imported.' };
          // Their words are written once they have landed (#4269), as any imported picture's are.
          this.peers.assets.admitAlt(s, added, altRoute);
          return { ...r, ok: true, workspaceKey: opening, ...counts, pictures: added.length };
        })
      );
    } finally {
      this.recordImports.delete(requestId);
      this.sourceSyncs.delete(abort);
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Call off import `requestId` (importRecords) while its pictures download. */
  cancelRecordImport(requestId: string): void {
    this.recordImports.get(requestId)?.abort();
  }

  /** The source syncs in progress: each is ended when its project closes. */
  sourceSyncs = new Set<AbortController>();

  /** The draft read in progress (#4651): a newer one ends it, so a dialog opened again never leaves one running. */
  private draftRead: AbortController | null = null;

  /**
   * How the author chooses the file to upload to a Sanity picture or file detail (#4653): its path, or null when the
   * chooser was closed. Tests give their own.
   */
  chooseSanityUpload: (asset: SanityAssetKind) => Promise<string | null> = async (asset) => {
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: asset === 'image' ? 'Upload a picture to Sanity' : 'Upload a recording to Sanity',
      properties: ['openFile'],
      filters: uploadFilters(asset)
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  };

  /** The uploads under way (#4653), by opening, source, document and detail: one at a time for each. */
  private uploads = new Set<string>();

  /**
   * The documents a source's draft list last named (#4651), by the opening, the source and the settings approved to
   * edit it: with its entries' own, the ones it may act on. Another project, or the same source pointed elsewhere, starts
   * with none.
   */
  private draftListed = new Map<string, Set<string>>();

  /**
   * One action on the documents of Sanity source `sourceId` of the project open as `opening` (#4651): read them, or
   * change one in Sanity, signed in with the secret its settings name to edit drafts and nothing else, only while those
   * settings are the ones the author approved to edit (by saving them here). A document is only ever one its list named,
   * or one of its collection's entries once a sync of these settings made them. Publish and Unpublish then sync the
   * collection, so the website follows. Nothing that holds one of the user's secrets is ever answered.
   */
  async sanityDraft(sourceId: string, request: SanityDraftRequest, opening: string): Promise<SanityDraftResult> {
    const s = this.context.session;
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
      return { ok: false, code: 'closed', message: 'The project was closed.' };
    // A read takes the place of the one before it as it is asked, before anything is awaited, so an older one that is
    // slower to start never ends a newer one.
    const abort = new AbortController();
    this.sourceSyncs.add(abort);
    // An upload (#4653) is never a read a newer one ends: it may already be sending the author's file.
    if (!changesDocument(request) && request.kind !== 'upload') {
      this.draftRead?.abort();
      this.draftRead = abort;
    }
    try {
      return await this.runSanityDraft(s, sourceId, request, opening, abort.signal);
    } finally {
      this.sourceSyncs.delete(abort);
      if (this.draftRead === abort) this.draftRead = null;
    }
  }

  private async runSanityDraft(
    s: ProjectSession,
    sourceId: string,
    request: SanityDraftRequest,
    opening: string,
    signal: AbortSignal
  ): Promise<SanityDraftResult> {
    const writes = changesDocument(request);
    const syncs = request.kind === 'publish' || request.kind === 'unpublish';
    if ((writes || request.kind === 'upload') && s.readOnly) return { ok: false, code: 'read-only', message: s.readOnly.reason };
    // Publishing changes what the collection syncs, which waits for the assistant: so does the change itself.
    if (syncs && this.context.aiBusy())
      return { ok: false, code: 'busy', message: 'The AI is making changes. Stop it before publishing or unpublishing.' };
    const source = Object.hasOwn(s.state.sources ?? {}, sourceId) ? s.state.sources![sourceId] : undefined;
    const collection =
      source && Object.hasOwn(s.state.collections, source.collectionId) ? s.state.collections[source.collectionId] : undefined;
    // A collection is bound to its source by its first sync: until then, its source is the one that names it.
    const bound = collection?.settings.sourceId;
    if (!source || !collection || !editsDrafts(source) || (bound !== undefined && bound !== sourceId))
      return { ok: false, code: 'unavailable', message: 'That source’s drafts are not edited here. Turn it on in its Source settings.' };
    const secret = writeSecretName(source);
    const projectId = s.state.manifest.projectId;
    const stores = sourceStores(s);
    const binding = source;
    /** Why it ended early: the project closed, the source's settings changed, or a newer read took its place. */
    const ended = (): SanityDraftResult =>
      this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing
        ? { ok: false, code: 'closed', message: 'The project was closed.' }
        : s.state.sources?.[sourceId] !== binding
          ? {
              ok: false,
              code: 'changed',
              message: writes
                ? 'The source’s settings changed while this was sent to Sanity, so what it did is not shown here. Open its drafts again to see the document.'
                : 'The source’s settings changed meanwhile. Open its drafts again.'
            }
          : { ok: false, code: 'stopped', message: 'A newer request took its place.' };
    const current = () =>
      !signal.aborted &&
      this.context.session === s &&
      opening === this.peers.lifecycle.workspaceKey &&
      !this.peers.lifecycle.closing &&
      s.state.sources?.[sourceId] === binding;
    /** The secrets kept as it was asked, and the one it signs in with: with those kept when it answers, what no answer may hold. */
    let guarded: string[] = [];
    const leaked: SanityDraftResult = {
      ok: false,
      code: 'secret',
      message: 'What came back holds one of your secrets, which is never shown.'
    };
    /**
     * What is answered: nothing that holds one of the user's secrets (a document holding its own token, a label naming
     * one), as they were when it was asked or are as it answers, and nothing for a request that ended meanwhile. A change
     * made is still said, as `withheld`, without what could not be shown.
     */
    const clean = async (r: SanityDraftResult, withheld?: SanityDraftResult): Promise<SanityDraftResult> => {
      const kept = await stores.secrets.values(projectId).catch(() => null);
      // Ended meanwhile: nothing it read is shown. A change sent is still said, without the document, while the
      // project is still the one it was sent from.
      const ending = !current();
      if (
        ending &&
        !(
          withheld &&
          writes &&
          this.context.session === s &&
          opening === this.peers.lifecycle.workspaceKey &&
          !this.peers.lifecycle.closing
        )
      )
        return ended();
      if (kept === null)
        return withheld
          ? bare(withheld)
          : { ok: false, code: 'secrets', message: 'Your saved secrets could not be read to check what came back, so it is not shown.' };
      const all = [...new Set([...guarded, ...kept])];
      if (!ending && !holdsSecret(JSON.stringify(r), all)) return r;
      if (!withheld) return leaked;
      return holdsSecret(JSON.stringify(withheld), all) ? bare(withheld) : withheld;
    };
    /**
     * A change made, said with nothing in it but fixed words: when what else came back (the collection sync's message)
     * cannot be checked or holds a secret, the change is still reported as made.
     */
    const bare = (withheld: SanityDraftResult): SanityDraftResult => {
      const synced =
        'synced' in withheld && withheld.synced
          ? withheld.synced.ok
            ? { ok: true as const }
            : { ok: false as const, message: 'The collection could not be synced. Sync it from its menu.' }
          : undefined;
      if (withheld.ok)
        return withheld.kind === 'committed'
          ? {
              ok: true,
              kind: 'committed',
              action: withheld.action,
              document: null,
              ...(withheld.gone ? { gone: true as const } : {}),
              ...(synced ? { synced } : {})
            }
          : leaked;
      // Only a change refused or whose answer was lost is withheld: said without claiming the document was read again.
      return {
        ok: false,
        code: withheld.code,
        message:
          withheld.code === 'conflict'
            ? 'This document changed in Sanity since it was opened here, so nothing was changed. Read it again before saving again.'
            : 'Sanity’s answer could not be shown, so whether the change was made is not known here. Read the document again before trying again.',
        document: null,
        ...(synced ? { synced } : {})
      };
    };
    // Settings changed outside the app (where it points, which detail is read from where) never edit anything.
    if (!secret || !(await stores.approvals.approved(projectId, source, { write: true }).catch(() => false)))
      return clean({
        ok: false,
        code: 'unapproved',
        message: `“${source.name}” was changed since its drafts were allowed to be edited here. Open its Source settings, test them and save them again.`
      });
    if (!current()) return ended();
    const { fields, skipped, traced, unchecked } = sanityDraftFields(source, collection.settings);
    // Records not known to be their documents name no document to act on: a query's own `_id` could be another's.
    if (!traced) return clean({ ok: false, code: 'untraceable', message: skipped[0]?.why ?? 'Its documents cannot be edited here.' });
    if (request.kind === 'publish' && unchecked.length)
      return clean({
        ok: false,
        code: 'incomplete',
        message: `It cannot be published here: ${unchecked.join(', ')} ${unchecked.length === 1 ? 'is' : 'are'} needed to publish and not edited here, so nothing can check ${unchecked.length === 1 ? 'it' : 'them'}. Publish it from Sanity Studio.`
      });
    let secrets: Record<string, string>;
    try {
      secrets = await stores.secrets.resolve(projectId, [secret], 'write');
      // As they are before anything is asked: a reply checked only against those kept when it answers would miss one
      // replaced meanwhile.
      guarded = [...new Set([...Object.values(secrets), ...(await stores.secrets.values(projectId))])];
    } catch (e) {
      return clean({ ok: false, code: 'secrets', message: (e as Error).message });
    }
    const ask = (action: DraftAction) =>
      sourceSyncRunner.runDraft(
        {
          mode: 'draft',
          config: source.config,
          secrets,
          fields,
          titlePath: effectiveMapping('sanity', source.mapping).title ?? 'title',
          action
        },
        { signal, timeoutMs: action.kind === 'upload' ? 300_000 : changesDocument(action) ? 120_000 : 60_000 }
      );
    /** The document as it is now, read after a change was refused or its answer lost; null when it cannot be read. */
    const reread = async (id: string) => {
      try {
        const r = await ask({ kind: 'read', id });
        return r.kind === 'read' ? r.document : null;
      } catch {
        return null;
      }
    };
    /**
     * The collection synced after Publish or Unpublish (or one that may have been made), so the website follows: only
     * while the source is still the one the change was made with. `down`: the document is known to be unpublished.
     */
    const follow = async (down: boolean): Promise<{ ok: true } | { ok: false; message: string } | undefined> => {
      if (!current()) return undefined;
      // A sync that throws is still only the sync's failure: the change was made either way.
      // The one document the author just took down is expected to go (#6231); every other entry is not.
      const gone = down && request.kind === 'unpublish' ? { gone: request.id } : {};
      const r = await this.syncBound(sourceId, opening, { binding, ...gone }).catch(() => null);
      if (!r) return { ok: false, message: 'The collection could not be synced. Sync it from its menu.' };
      return r.ok ? { ok: true } : { ok: false, message: redactSecrets(r.message, guarded) };
    };
    const listed = `${opening}\n${sourceId}\n${writingFingerprint(source)}`;
    /** The documents a list named, for this opening and these settings: the only ones acted on. */
    const remember = (ids: readonly string[]) => {
      for (const k of [...this.draftListed.keys()]) if (!k.startsWith(`${opening}\n`)) this.draftListed.delete(k);
      this.draftListed.set(listed, new Set(ids));
    };
    if (request.kind !== 'list' && !this.draftListed.get(listed)?.has(request.id)) {
      // Opened from one of its entries: acted on only once the source's query gives it now, as its list would. An entry
      // an earlier sync made, of these settings or others, may share its ID with an unrelated document here. Only the
      // document asked about is taken from that answer.
      const entry = Object.values(collection.entries).some((e) => e.source?.sourceId === sourceId && e.source.externalId === request.id);
      if (entry) {
        if (!current()) return ended();
        let l: Awaited<ReturnType<typeof ask>>;
        try {
          l = await ask({ kind: 'list' });
        } catch (e) {
          if (!current()) return ended();
          // Not known either way: said as the list's own failure, never as a document it does not give, nor one gone.
          const failed = e instanceof DraftRunError ? e.code : 'failed';
          const code = failed === 'missing' || failed === 'crashed' ? 'failed' : failed;
          return clean({ ok: false, code, message: draftFailureMessage(source.name, code, secret) });
        }
        if (!current()) return ended();
        if (l.kind === 'list' && l.rows.some((r) => r.id === request.id)) remember([...(this.draftListed.get(listed) ?? []), request.id]);
      }
      if (!this.draftListed.get(listed)?.has(request.id))
        return clean({
          ok: false,
          code: 'unknown-document',
          message: 'That document is not one this source reads. Open it from its list again.'
        });
    }
    if (request.kind === 'upload')
      return this.uploadSanityAsset(request, `${opening}\n${sourceId}\n${request.id}\n${request.key}`, {
        fields,
        guarded,
        ask,
        clean,
        current,
        ended,
        name: source.name,
        secret,
        readOnly: () => s.readOnly?.reason ?? null,
        secretsNow: () => stores.secrets.values(projectId).catch(() => null)
      });
    try {
      if (!current()) return ended();
      const payload = await ask(request);
      // A change Sanity confirmed is still said (clean withholds what it may not show); anything else ends here.
      if (!current() && !(writes && payload.kind === 'committed')) return ended();
      switch (payload.kind) {
        case 'list': {
          const r = await clean({ ok: true, kind: 'list', rows: payload.rows, total: payload.total, fields, skipped });
          // Named by a list shown: only then.
          if (r.ok) remember(payload.rows.map((x) => x.id));
          return r;
        }
        case 'read':
          return clean({ ok: true, kind: 'read', document: payload.document, fields, skipped });
        case 'history':
          return clean({ ok: true, kind: 'history', rows: payload.rows });
        case 'revision': {
          const asked = request as Extract<SanityDraftRequest, { kind: 'revision' }>;
          return clean({
            ok: true,
            kind: 'revision',
            variant: asked.variant,
            revision: asked.revision,
            details: payload.details,
            locked: payload.locked
          });
        }
        case 'committed': {
          const action = request.kind as 'save' | 'publish' | 'discard' | 'unpublish';
          const done = {
            ok: true as const,
            kind: 'committed' as const,
            action,
            document: payload.document,
            ...(payload.gone ? { gone: true as const } : {})
          };
          if (!syncs) return clean(done, { ...done, document: null });
          // Published or unpublished in Sanity: the collection follows it now, whether or not the dialog is still open.
          const synced = await follow(true);
          const out = synced ? { ...done, synced } : done;
          return clean(out, { ...out, document: null });
        }
        case 'uploaded':
          // Never the answer to a draft request: it is read as an invalid reply, below.
          break;
      }
      return clean({ ok: false, code: 'invalid', message: draftFailureMessage(source.name, 'invalid', secret) });
    } catch (e) {
      // A change sent stays one: only a read ended by a newer one, or anything once the project or source moved on, ends early.
      if ((signal.aborted && !writes) || !current()) return ended();
      const code = e instanceof DraftRunError ? e.code : 'failed';
      const message =
        code === 'incomplete' && request.kind === 'save'
          ? 'It was not saved: put right the details marked.'
          : draftFailureMessage(source.name, code, secret);
      if (code === 'incomplete' && e instanceof DraftRunError)
        return clean({ ok: false, code, message, ...(e.errors ? { errors: e.errors } : {}) });
      // A change refused because the document moved, or whose answer was lost: what it is now is shown, and after a
      // Publish or Unpublish that may have been made, the collection follows whatever Sanity now holds.
      const lost = code === 'unknown' || code === 'timeout' || code === 'crashed';
      if (writes && (code === 'conflict' || lost) && 'id' in request) {
        const document = await reread(request.id);
        const synced = syncs && lost ? await follow(document?.published === null) : undefined;
        const out = { ok: false as const, code, message, ...(synced ? { synced } : {}) };
        return clean({ ...out, document }, { ...out, document: null });
      }
      return clean({ ok: false, code, message });
    }
  }

  /**
   * Upload a local file the author chooses to a Sanity source's assets, for picture or file detail `request.key` of a
   * document it may edit (#4653): read and checked here (its kind by name and bytes, its size, none of the user's
   * secrets in its name or bytes), then sent by the sync worker to the project's API alone, signed in with the editing
   * secret. Nothing in the document changes: the asset is answered, for a Save to name it.
   */
  private async uploadSanityAsset(
    request: Extract<SanityDraftRequest, { kind: 'upload' }>,
    slot: string,
    at: {
      fields: ReturnType<typeof sanityDraftFields>['fields'];
      guarded: readonly string[];
      ask: (action: DraftAction) => ReturnType<typeof sourceSyncRunner.runDraft>;
      clean: (r: SanityDraftResult) => Promise<SanityDraftResult>;
      current: () => boolean;
      ended: () => SanityDraftResult;
      name: string;
      secret: string;
      readOnly: () => string | null;
      secretsNow: () => Promise<string[] | null>;
    }
  ): Promise<SanityDraftResult> {
    const field = at.fields.find((f) => f.key === request.key);
    if (!field || !isAssetKind(field.kind))
      return at.clean({ ok: false, code: 'invalid', message: 'That detail does not take a file uploaded here.' });
    // One upload at a time for a detail, whichever dialog asked: a second is refused while the first is under way.
    if (this.uploads.has(slot))
      return { ok: false, code: 'busy', message: 'A file is already being uploaded for it. Wait for it to finish.' };
    this.uploads.add(slot);
    try {
      return await this.uploadChosen(request, { ...field, kind: field.kind }, at);
    } finally {
      this.uploads.delete(slot);
    }
  }

  /** An upload's own steps, once it holds its detail's slot: the chooser, the checks, and the worker's upload. */
  private async uploadChosen(
    request: Extract<SanityDraftRequest, { kind: 'upload' }>,
    field: DraftField & { kind: SanityAssetKind },
    at: Parameters<SourceCoordinator['uploadSanityAsset']>[2]
  ): Promise<SanityDraftResult> {
    let path: string | null;
    try {
      path = await this.chooseSanityUpload(field.kind);
    } catch {
      return { ok: false, code: 'failed', message: 'The file chooser could not be opened. Try again.' };
    }
    if (!path) return { ok: false, code: 'canceled', message: 'Canceled.' };
    // The chooser waits on the author: the project, the source and what may be changed are checked again after it.
    if (!at.current()) return at.ended();
    const readOnly = at.readOnly();
    if (readOnly !== null) return { ok: false, code: 'read-only', message: readOnly };
    const kept = await at.secretsNow();
    if (kept === null)
      return { ok: false, code: 'secrets', message: 'Your saved secrets could not be read to check the file, so it was not uploaded.' };
    const read = await readUpload(path, field.kind, [...new Set([...at.guarded, ...kept])]);
    if (!at.current()) return at.ended();
    if (!read.ok) return at.clean({ ok: false, code: 'refused', message: read.message });
    const { upload } = read;
    // A secret saved, or read-only, may have come while the file was read: the bytes are checked once more against the
    // secrets as they are now, and nothing is sent from a project that may not change, checked last before it is sent.
    const latest = await at.secretsNow();
    if (!at.current()) return at.ended();
    if (latest === null)
      return { ok: false, code: 'secrets', message: 'Your saved secrets could not be read to check the file, so it was not uploaded.' };
    if (uploadHoldsSecret(upload, latest)) return at.clean({ ok: false, code: 'refused', message: HOLDS_SECRET });
    const lockedNow = at.readOnly();
    if (lockedNow !== null) return { ok: false, code: 'read-only', message: lockedNow };
    try {
      const r = await at.ask({
        kind: 'upload',
        id: request.id,
        asset: upload.asset,
        name: upload.name,
        type: upload.type,
        bytes: upload.bytes
      });
      if (!at.current()) return at.ended();
      if (r.kind !== 'uploaded')
        return at.clean({ ok: false, code: 'invalid', message: uploadFailureMessage(at.name, 'invalid', at.secret) });
      return at.clean({ ok: true, kind: 'uploaded', key: field.key, ref: r.ref, name: upload.name });
    } catch (e) {
      if (!at.current()) return at.ended();
      const code = e instanceof DraftRunError ? e.code : 'failed';
      return at.clean({ ok: false, code, message: uploadFailureMessage(at.name, code, at.secret) });
    }
  }

  /**
   * Sync external source `sourceId` of the open project into its collection (#676): its records are read in the sync
   * worker, signed in with the secrets the source names, and land as one change against the revision the sync began
   * from, or nothing does.
   */
  async syncSource(sourceId: string, opening: string, run?: LandingRun, allow?: string): Promise<SourceSyncResult> {
    // An AI run's sync is the run's to make, as often as it asks.
    if (run) return shownResult(await this.syncBound(sourceId, opening, { run, allow }));
    // The editor's (#4558): one at a time for a source, and not again until a cooldown since the last one that asked the
    // source has passed, so a run of clicks never hammers it.
    const key = `${opening}\n${sourceId}`;
    const now = Date.now();
    for (const [k, until] of this.syncCooldowns) if (until <= now) this.syncCooldowns.delete(k);
    const until = this.syncCooldowns.get(key);
    const name = this.context.session?.state.sources?.[sourceId]?.name ?? 'The source';
    if (this.syncsAsked.has(key)) return { ok: false, code: 'cooldown', message: `“${name}” is syncing now.` };
    // The author's answer to the sync just held (#6231) is that sync going on: it waits for no cooldown, once.
    const answered = allow !== undefined && this.heldSync?.key === key && this.heldSync.token === allow;
    if (until !== undefined && !answered)
      return { ok: false, code: 'cooldown', cooldownUntil: until, message: syncCooldownMessage(name, (until - now) / 1000) };
    this.syncsAsked.add(key);
    this.heldSync = null;
    const asked = { source: false };
    let r: SourceSyncResult;
    try {
      r = await this.syncBound(sourceId, opening, { asked: () => (asked.source = true), ...(answered ? { allow } : {}) });
      if (!r.ok && r.withdrawal) this.heldSync = { key, token: r.withdrawal.token };
    } finally {
      // Counted from when the sync ended, however it ended (a thrown error too), once it asked the source.
      this.syncsAsked.delete(key);
      if (asked.source) this.syncCooldowns.set(key, Date.now() + this.syncCooldownMs);
    }
    const next = asked.source ? this.syncCooldowns.get(key) : undefined;
    return next === undefined ? shownResult(r) : { ...shownResult(r), cooldownUntil: next };
  }

  /** How long a sync from the editor that asked its source holds the next one back (#4558); tests make it shorter. */
  syncCooldownMs = SOURCE_SYNC_COOLDOWN_MS;

  /** When each source may next be synced from the editor (#4558), by its opening and ID, in milliseconds since the epoch. */
  private syncCooldowns = new Map<string, number>();

  /** The editor's last sync, held for the author to allow what it would withdraw (#6231), by opening and source. */
  private heldSync: { key: string; token: string } | null = null;

  /** The editor's syncs under way, by opening and source (#4558): a second click while one is waiting is refused, never queued. */
  private syncsAsked = new Set<string>();

  /**
   * Sync source `sourceId` as syncSource does, only while it is still `binding` when its turn comes and as it lands:
   * after a Sanity draft was published or unpublished with those settings (#4651), never settings saved since. `allow`,
   * `gone` and `asked` are the sync's own (SyncDeps).
   */
  private async syncBound(
    sourceId: string,
    opening: string,
    { binding, run, ...rest }: { binding?: SourceDoc; run?: LandingRun } & Pick<SyncDeps, 'allow' | 'gone' | 'asked'>
  ): Promise<SourceSyncResult> {
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the source was synced.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    // The editor's Sync now waits for the assistant; an AI run's sync (#1964) is that run's, while it still holds the project.
    if (run ? run.signal.aborted || this.context.aiRunId() !== run.id : this.context.aiBusy())
      return { ok: false, message: run ? 'Canceled' : 'The AI is making changes. Stop it before syncing a source.' };
    const abort = new AbortController();
    this.sourceSyncs.add(abort);
    const stop = () => abort.abort();
    if (run) run.signal.addEventListener('abort', stop, { once: true });
    const current = () =>
      !abort.signal.aborted &&
      this.context.session === s &&
      opening === this.peers.lifecycle.workspaceKey &&
      !this.peers.lifecycle.closing &&
      (!run || this.context.aiRunId() === run.id) &&
      (binding === undefined || s.state.sources?.[sourceId] === binding);
    const timing = perf.span('source.sync');
    let result: SourceSyncResult = closed;
    try {
      return (result = await this.peers.assets.serialImport(async () => {
        if (!current())
          return binding !== undefined && this.context.session === s && s.state.sources?.[sourceId] !== binding
            ? { ok: false, message: 'The source’s settings changed before the collection was synced. Sync it again.' }
            : closed;
        // The source as this sync reads it: its status is kept only while that is still the source.
        const read = Object.hasOwn(s.state.sources ?? {}, sourceId) ? s.state.sources![sourceId] : undefined;
        const at = s.revision;
        const statuses = this.context.session === s ? this.sourceSyncStatus : this.closedSyncStatus(s);
        const cache = statuses && Object.hasOwn(statuses, sourceId) ? statuses[sourceId].cache : undefined;
        const r = await syncSource(
          {
            session: s,
            runner: sourceSyncRunner,
            ...sourceStores(s),
            current,
            signal: abort.signal,
            importImage: (img, known, createdAt) => importPackageImage(s.dir, img, known, this.peers.assets.writeFence(s), createdAt),
            spoolRoot: sourceSpoolRoot(),
            ...(run ? { runId: run.id } : {}),
            ...(cache ? { cache } : {}),
            ...rest
          },
          sourceId
        );
        // A run's sync is kept with the run, in order with its other changes to its sources (settleRunStatuses); the
        // editor's is kept now, before the next import's turn, so two syncs one after another are kept in the order they ended.
        if (run) {
          // The source as it is when the run ends, if its settings are still those this sync read (a save of the same
          // settings since makes a new copy of them).
          const readFp = read ? sourceFingerprint(read) : null;
          const still = () => {
            const now = s.state.sources?.[sourceId];
            return now && readFp !== null && sourceFingerprint(now) === readFp ? now : read;
          };
          this.stagedRunStatus.push({
            runId: run.id,
            session: s,
            landed: r.ok && r.revision !== at,
            failed: !r.ok,
            keep: () => this.keepSyncStatus(s, sourceId, still(), r, () => this.context.session === s && !this.peers.lifecycle.closing)
          });
        } else await this.keepSyncStatus(s, sourceId, read, r, current);
        return r;
      }));
    } finally {
      run?.signal.removeEventListener('abort', stop);
      this.sourceSyncs.delete(abort);
      timing({ ok: result.ok, images: result.ok ? result.images : 0 });
    }
  }

  /**
   * Why the project's external sources' settings cannot go into a copy of it, or null: the folder holds them otherwise
   * than the project does, or they hold one of the user's saved secrets. Secrets that cannot be read stop a copy of a
   * project that has sources, since nothing then says they are not there.
   */
  async sourcesCopyProblem(s: ProjectSession): Promise<string | null> {
    const has = Object.keys(s.state.sources ?? {}).length > 0;
    let values: string[] = [];
    try {
      values = await sourceStores(s).secrets.values(s.state.manifest.projectId);
    } catch (e) {
      if (has) return `${(e as Error).message} The project's external sources cannot be checked for them.`;
    }
    return exportedSourcesProblem(s.dir, s.state, values);
  }

  /**
   * The open project with source settings `draft` saved in it, as `source.upsert` saves them, or why they cannot be:
   * the engine's own reasons, a converter that may not run (each problem by its line), or one of the user's saved
   * secrets written into them, said as a Test refused (a save tests them first).
   */
  private sourceDraft(
    s: ProjectSession,
    draft: SourceSettingsDraft
  ): Promise<{ state: ProjectState; source: SourceDoc } | { message: string }> {
    return sourceDraftState(s.state, draft, sourceStores(s).secrets, 'test');
  }

  /**
   * Test source settings `draft` against what the source has now (#678): every record read and put in shape in the
   * sync worker, and checked as a sync would write it, with nothing written. The first few come back, as the source
   * sent them and as entries.
   */
  async testSource(draft: SourceSettingsDraft, opening: string): Promise<SourceSampleResult> {
    const s = this.context.session;
    const closed = { ok: false as const, message: 'The project was closed before the source was tested.' };
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing) return closed;
    // Ended with the project from the start, so no source is asked anything once it has closed.
    const abort = new AbortController();
    this.sourceSyncs.add(abort);
    try {
      const made = await this.sourceDraft(s, draft);
      if ('message' in made) return { ok: false, message: made.message };
      if (
        abort.signal.aborted ||
        this.context.session !== s ||
        opening !== this.peers.lifecycle.workspaceKey ||
        this.peers.lifecycle.closing
      )
        return closed;
      const r = await sampleSource({ runner: sourceSyncRunner, ...sourceStores(s), signal: abort.signal }, made.state, made.source);
      if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey)
        return { ok: false, message: 'The project was closed before the source was tested.' };
      return r;
    } finally {
      this.sourceSyncs.delete(abort);
    }
  }

  /**
   * Save source settings `draft`, once a Test of them now passes: a source is never saved that its next sync would
   * refuse, so a bad converter or mapping never claims its collection. Saved against the project as it was tested.
   */
  async saveSource(
    draft: SourceSettingsDraft,
    opening: string,
    base: string | null = null
  ): Promise<
    | { ok: true; revision: number; warning?: string }
    | {
        ok: false;
        message: string;
        raw?: unknown[];
        reply?: SourceReply;
        table?: SourceTable;
        feeds?: FeedChoice;
        stoppedOn?: SourceStoppedOn;
      }
  > {
    const s = this.context.session;
    if (!s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
      return { ok: false, message: 'The project was closed before the source was saved.' };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing a source.' };
    // Saved over the source's settings as the dialog was opened on them, never over a later change (its converter.mjs
    // edited outside the app, say).
    const now = Object.hasOwn(s.state.sources ?? {}, draft.sourceId) ? s.state.sources![draft.sourceId] : null;
    if (sourceFingerprint(now) !== (base ?? sourceFingerprint(null)))
      return { ok: false, message: 'The source’s settings changed since they were opened here. Close this and open them again.' };
    const revision = s.revision;
    // Saved to edit its drafts (#4651): the secret it edits with is never one the site's code reads.
    const asked = draft as unknown as Pick<SourceDoc, 'adapter' | 'config'>;
    const write = editsDrafts(asked) ? writeSecretName(asked) : null;
    if (write !== null) {
      const kept = (
        await sourceStores(s)
          .secrets.entries(s.state.manifest.projectId)
          .catch(() => [])
      ).find((e) => e.name === write);
      if (kept?.env !== undefined)
        return {
          ok: false,
          message: `The secret "${write}" takes its value from the endpoint variable ${kept.env}, which the site’s code reads. Give it a value of its own to edit Sanity drafts with.`
        };
    }
    const tested = await this.testSource(draft, opening);
    if (!tested.ok) return tested;
    if (this.context.session !== s || opening !== this.peers.lifecycle.workspaceKey || this.peers.lifecycle.closing)
      return { ok: false, message: 'The project was closed before the source was saved.' };
    if (this.context.aiBusy()) return { ok: false, message: 'The AI is making changes. Stop it before changing a source.' };
    const r = await s.apply(
      { operations: [{ ...draft, type: 'source.upsert' } as EditOperation], expectedRevision: revision },
      { label: `Save “${draft.name.trim()}”`, source: 'user' }
    );
    if (!r.ok)
      return {
        ok: false,
        message:
          r.error?.code === 'STALE_REVISION'
            ? 'The project changed while the source was being tested. Save it again.'
            : (r.error?.message ?? 'The source could not be saved.')
      };
    const kept = this.syncStatusAfterSave(s, draft.sourceId, now);
    // Tested and saved here: these settings may sign in with the user's secrets, and, when its drafts are edited here
    // (#4651), edit them with the secret they name for it.
    const saved = s.state.sources?.[draft.sourceId];
    let warning: string | undefined;
    if (saved) {
      const stores = sourceStores(s);
      // Its editing secret is marked as one, so it never reads, from now on: only by a save, never by a Test.
      const editing = editsDrafts(saved) ? writeSecretName(saved) : null;
      const problems: string[] = [];
      const marked =
        editing !== null &&
        (await stores.secrets.markWrite(s.state.manifest.projectId, editing).then(
          () => true,
          (e: Error) => (problems.push(`its drafts cannot be edited here yet (${e.message})`), false)
        ));
      const approved = await stores.approvals.approve(s.state.manifest.projectId, saved, { write: marked }).then(
        () => true,
        () => false
      );
      if (!approved) problems.push('its settings could not be recorded as approved on this computer');
      if (problems.length) warning = `${problems.join(', and ')}.`;
    }
    await kept;
    return { ok: true, revision: r.revision, ...(warning ? { warning } : {}) };
  }

  /** The assistant's side of the open project's external sources (#680), each run's ended with its signal and the project. */
  private agentSourceHost = createAgentSources({
    project: () => (this.context.session && !this.peers.lifecycle.closing ? this.context.session : null),
    runner: sourceSyncRunner,
    stores: sourceStores,
    track: (abort) => {
      this.sourceSyncs.add(abort);
      return () => this.sourceSyncs.delete(abort);
    },
    // As Save does, with the run (settleRunStatuses): settings it changed say nothing of how earlier ones synced.
    landed: (project, sourceId, was, runId) => {
      const s = this.context.session;
      if (s !== project) return;
      // The same settings saved again change nothing a rollback could take back.
      const same = !!was && sourceFingerprint(was) === sourceFingerprint(s.state.sources?.[sourceId] ?? null);
      if (runId)
        this.stagedRunStatus.push({
          runId,
          session: s,
          landed: !same,
          failed: false,
          keep: () => this.syncStatusAfterSave(s, sourceId, was)
        });
      else void this.syncStatusAfterSave(s, sourceId, was);
    },
    // Only in the opening the run's project is open as: a project switched meanwhile is synced by no one's run.
    sync: (project, sourceId, runId, signal, allow) =>
      this.context.session === project && this.peers.lifecycle.workspaceKey
        ? this.syncSource(sourceId, this.peers.lifecycle.workspaceKey, { id: runId, signal }, allow)
        : Promise.resolve({ ok: false, message: 'The project was closed before the source was synced.' })
  });

  /**
   * The source tools' host for one run (#680), ended with `signal`, and what changes nothing with `reads`; a sync it
   * makes lands as a change of run `runId` (#1964).
   */
  agentSources(signal: AbortSignal, runId?: string, reads?: AbortSignal): SourceToolHost {
    return this.agentSourceHost(signal, runId, reads);
  }
}
