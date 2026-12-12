/**
 * The main process's side of the sync worker: each sync runs in a utility process of its own, which is ended as soon
 * as it answers, fails, or takes too long, so a source that stalls or a reader that crashes can never hold the editor
 * up. A sync the project no longer wants (it closed, the app is quitting) is ended with `stop()`, or its own signal.
 * What the worker says is put in the app's own words here: a server's reply never reaches the author as it is.
 */
import { redactSecrets } from './redact';
import { isSourceReply } from './reply-preview';
import type { SourceReply } from '@shared/api';
import { copyTable, isSourceTable, type SourceTable } from '@shared/csv-source';
import { copyFeedChoice, isFeedChoice, type FeedChoice } from '@shared/feed-source';
import { SHEET_PRIVATE_REASON } from '@shared/sources';
import {
  isCutText,
  isDroppedLinks,
  MAX_DETAIL,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_BYTES,
  MAX_RECORDS,
  recordProblem,
  SAMPLE_SIZE,
  type CutText,
  type DroppedLinks,
  type NormalizedRecord,
  type SyncFailure,
  type SyncImage,
  type DraftRequest,
  type SyncReply,
  type SyncRequest,
  type WorkerReply,
  type WorkerRequest
} from './protocol';
import {
  draftRichTextProblem,
  isAssetKind,
  isDraftAsset,
  isRevision,
  isSanityDocumentId,
  MAX_DETAIL_TEXT,
  type DraftDetails,
  type DraftDocument,
  type DraftField,
  type DraftFieldError,
  type DraftHistoryRow,
  type DraftListRow
} from '@shared/sanity-drafts';
import { MAX_HISTORY, type DraftFailure, type DraftPayload } from './sanity-drafts';
import { validators, type Validators } from './transport';
import { isSanityAssetRef } from '@shared/sanity-assets';

/**
 * A picture as a reply may give it: its size within a picture's limit and, for a sync with a spool, no bytes (its file
 * holds them), or else its bytes, of that size.
 */
const isSyncImage = (i: unknown, spooled: boolean): i is SyncImage => {
  const img = i as SyncImage;
  if (!img || typeof img.key !== 'string' || typeof img.mime !== 'string' || typeof img.ext !== 'string') return false;
  if (!Number.isSafeInteger(img.size) || img.size < 0 || img.size > MAX_IMAGE_BYTES) return false;
  return spooled ? img.bytes === undefined : img.bytes instanceof Uint8Array && img.bytes.byteLength === img.size;
};

/** A reply's pictures: every place in the list a picture, each named once, and no more bytes than one sync brings. */
/** The validators a reply names, as only ones that read as such (#4558). */
const withValidators = (v: unknown): { validators?: Validators } => {
  const kept = v && typeof v === 'object' && !Array.isArray(v) ? validators(v as Validators) : undefined;
  return kept ? { validators: kept } : {};
};

const areSyncImages = (images: unknown[], spooled: boolean): images is SyncImage[] => {
  const keys = new Set<string>();
  let total = 0;
  // By index, so a list with a hole in it is refused rather than passed over.
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!isSyncImage(img, spooled) || keys.has(img.key)) return false;
    keys.add(img.key);
    total += img.size;
  }
  return total <= MAX_IMAGES_BYTES;
};

/** Why a sync failed: the worker's reasons, and the client's own. */
export type SyncErrorCode = SyncFailure | 'timeout' | 'crashed' | 'stopped' | 'not-started';

export class SyncError extends Error {
  constructor(
    public readonly code: SyncErrorCode,
    message: string,
    /** A failed sample's first few records as the source sent them, when it answered before the failure. */
    public readonly raw?: unknown[],
    /** A failed sample's reply with no list of records where the settings say, shortened (reply-preview.ts). */
    public readonly reply?: SourceReply,
    /** A failed sample's table, when a sheet's records were read from one before the failure (#4556). */
    public readonly table?: SourceTable,
    /** A failed sample's feeds, when a website's page was read before the failure (#4557). */
    public readonly feeds?: FeedChoice
  ) {
    super(message);
  }
}

const REASONS: Record<SyncErrorCode, string> = {
  'adapter-unavailable': 'this kind of source cannot be read by this version of the app',
  auth: 'the source refused its credentials. Check the secrets it names',
  network: 'the source could not be reached',
  invalid: 'the source sent records that cannot be entries',
  'too-large': 'the source holds more than one sync can bring',
  image: 'a picture could not be fetched',
  converter: 'its converter could not put its records in shape',
  failed: 'the source could not be read',
  timeout: 'it took too long, so it was stopped',
  crashed: 'the sync stopped unexpectedly',
  stopped: 'it was stopped',
  'not-started': 'the sync could not start',
  'sheet-private': SHEET_PRIVATE_REASON
};

/** The author's words for a failed sync of `name`, with a detail the worker gave, its secrets already taken out. */
export function syncFailureMessage(name: string, code: SyncErrorCode, detail?: string): string {
  return `“${name}” was not synced: ${REASONS[code] ?? REASONS.failed}${detail ? ` (${detail})` : ''}.`;
}

/** The sync worker as the client uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface SyncHandle {
  postMessage(message: WorkerRequest): void;
  on(event: 'message', listener: (message: WorkerReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'error' | 'spawn', listener: () => void): unknown;
  kill(): boolean;
}

export interface SyncResult {
  records: NormalizedRecord[];
  /** The pictures fetched; with a spool, the file at each one's place in the list holds its bytes (protocol.ts spoolFile). */
  images: SyncImage[];
  /** For a sample: the first few records as the source sent them. */
  raw?: unknown[];
  /** For an inspection: how many records the source has. */
  total?: number;
  /** The links in the records' text that kept only their words, when there were any. */
  droppedLinks?: DroppedLinks;
  /** The records whose text was cut to fit an entry (#5577). */
  cutText?: CutText;
  /** The source answered `304 Not Modified` to the request's validators (#4558): it has what the last sync read. */
  notModified?: true;
  /** The validators the source's one reply came with (#4558), to send on the next sync. */
  validators?: Validators;
  /** For a sample of a sheet: the table its records were read from (#4556). */
  table?: SourceTable;
  /** For a sample of a website: the feeds its page names, and which was read (#4557). */
  feeds?: FeedChoice;
}

export interface SyncRunner {
  /**
   * Every record of a source, and the pictures of those that changed. Rejects with a SyncError whose message names
   * `name`, the source, and holds none of `request.secrets`.
   */
  run(name: string, request: Omit<SyncRequest, 'id'>, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<SyncResult>;
  /**
   * One action on a Sanity source's documents (#4651), in a worker of its own as a sync is: what it brings back, checked
   * against what was asked, or a DraftRunError with a fixed reason.
   */
  runDraft(request: Omit<DraftRequest, 'id'>, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<DraftPayload>;
  /** End every sync in progress; each rejects. */
  stop(): void;
}

/** Why a draft action failed, with Publish's refusals by detail; `timeout`, `crashed`, `stopped` and `not-started` as a sync's. */
export class DraftRunError extends Error {
  constructor(
    public readonly code: DraftFailure | 'timeout' | 'crashed' | 'stopped' | 'not-started',
    public readonly errors?: DraftFieldError[]
  ) {
    super(code);
  }
}

const DRAFT_FAILURES: ReadonlySet<string> = new Set([
  'auth',
  'network',
  'invalid',
  'too-large',
  'failed',
  'conflict',
  'missing',
  'incomplete',
  'unknown'
]);

/** A version's details as a reply gives them: each a detail asked for, holding what that detail holds. Null when not. */
function checkedDetails(v: unknown, fields: readonly DraftField[]): DraftDetails | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: DraftDetails = {};
  for (const [k, x] of Object.entries(v)) {
    const f = fields.find((d) => d.key === k);
    // What the detail's kind holds, of a bounded size: a value the collection would refuse (an option it no longer
    // has, a day that is no day) is still shown, to be put right, and Save and Publish hold it to the collection.
    const fits =
      f?.kind === 'number'
        ? typeof x === 'number' && Number.isFinite(x)
        : f?.kind === 'boolean'
          ? typeof x === 'boolean'
          : f?.kind === 'richtext'
            ? draftRichTextProblem(x) === null
            : f && isAssetKind(f.kind)
              ? isDraftAsset(x) && isSanityAssetRef(x.ref, f.kind)
              : !!f && typeof x === 'string' && x.length <= MAX_DETAIL_TEXT;
    if (!fits) return null;
    out[k] = x as DraftDetails[string];
  }
  return out;
}

/** Keys of details, each one asked for, once each. */
const checkedKeys = (v: unknown, fields: readonly DraftField[]): string[] | null =>
  Array.isArray(v) && new Set(v).size === v.length && v.every((k) => typeof k === 'string' && fields.some((f) => f.key === k))
    ? [...(v as string[])]
    : null;

/** A document as a reply gives it, or null when it is not one of the document asked for. */
function checkedDocument(v: unknown, id: string, fields: readonly DraftField[]): DraftDocument | null {
  const d = v as Partial<DraftDocument> | null;
  if (!d || typeof d !== 'object' || d.id !== id || !d.revisions || typeof d.revisions !== 'object') return null;
  const { published, draft } = d.revisions;
  if ((published !== null && !isRevision(published)) || (draft !== null && !isRevision(draft)) || (published === null && draft === null))
    return null;
  const versions = { published: d.published ?? null, draft: d.draft ?? null };
  const shown: Pick<DraftDocument, 'published' | 'draft'> = { published: null, draft: null };
  for (const which of ['published', 'draft'] as const) {
    // A version is there exactly when it has a revision.
    if ((versions[which] === null) !== (d.revisions[which] === null)) return null;
    if (versions[which] !== null) {
      const details = checkedDetails(versions[which], fields);
      if (!details) return null;
      shown[which] = details;
    }
  }
  if (!Array.isArray(d.locked) || new Set(d.locked).size !== d.locked.length || !d.locked.every((k) => fields.some((f) => f.key === k)))
    return null;
  return { id, revisions: { published, draft }, ...shown, locked: [...d.locked] };
}

/** What a draft action brought back, checked against what was asked: null when it is not that. */
function checkedPayload(p: unknown, request: Omit<DraftRequest, 'id'>): DraftPayload | null {
  const v = p as { kind?: unknown } | null;
  if (!v || typeof v !== 'object') return null;
  const a = request.action;
  const fields = request.fields;
  switch (a.kind) {
    case 'list': {
      const { rows, total } = v as { rows?: unknown; total?: unknown };
      if (v.kind !== 'list' || !Array.isArray(rows) || rows.length > MAX_RECORDS || total !== rows.length) return null;
      const seen = new Set<string>();
      const out: DraftListRow[] = [];
      for (const r of rows as Partial<DraftListRow>[]) {
        if (
          !r ||
          !isSanityDocumentId(r.id) ||
          seen.has(r.id) ||
          typeof r.title !== 'string' ||
          r.title.length > 200 ||
          typeof r.published !== 'boolean' ||
          typeof r.draft !== 'boolean'
        )
          return null;
        seen.add(r.id);
        out.push({ id: r.id, title: r.title, published: r.published, draft: r.draft });
      }
      return { kind: 'list', rows: out, total: out.length };
    }
    case 'read': {
      const document = v.kind === 'read' ? checkedDocument((v as { document?: unknown }).document, a.id, fields) : null;
      return document ? { kind: 'read', document } : null;
    }
    case 'history': {
      const rows = (v as { rows?: unknown }).rows;
      if (v.kind !== 'history' || !Array.isArray(rows) || rows.length > MAX_HISTORY) return null;
      const out: DraftHistoryRow[] = [];
      for (const r of rows as Partial<DraftHistoryRow>[]) {
        if (!r || !isRevision(r.revision) || typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at))) return null;
        if (r.variant !== 'published' && r.variant !== 'draft') return null;
        out.push({ revision: r.revision, at: r.at, variant: r.variant });
      }
      return { kind: 'history', rows: out };
    }
    case 'upload': {
      const ref = (v as { ref?: unknown }).ref;
      return v.kind === 'uploaded' && isSanityAssetRef(ref, a.asset) ? { kind: 'uploaded', ref } : null;
    }
    case 'revision': {
      const { details, locked } = v as { details?: unknown; locked?: unknown };
      const keys = checkedKeys(locked, fields);
      if (v.kind !== 'revision' || !keys) return null;
      if (details === null) return { kind: 'revision', details: null, locked: keys };
      const checked = checkedDetails(details, fields);
      return checked ? { kind: 'revision', details: checked, locked: keys } : null;
    }
    default: {
      const { document, gone } = v as { document?: unknown; gone?: unknown };
      if (v.kind !== 'committed' || (gone !== undefined && (gone !== true || document !== null))) return null;
      // Gone only by a discard: no other change takes a document's last version away.
      if (gone === true) return a.kind === 'discard' ? { kind: 'committed', document: null, gone: true } : null;
      if (document === null) return { kind: 'committed', document: null };
      // The change is made whatever its reread holds: one that cannot be shown is a document not read again.
      return { kind: 'committed', document: checkedDocument(document, a.id, fields) };
    }
  }
}

/** Publish's refusals as a reply gives them: each a detail asked about, in words of a fixed length. */
function checkedErrors(v: unknown, fields: readonly DraftField[]): DraftFieldError[] | null {
  if (!Array.isArray(v) || !v.length || v.length > fields.length) return null;
  const out: DraftFieldError[] = [];
  for (const e of v as Partial<DraftFieldError>[]) {
    if (!e || typeof e.key !== 'string' || !fields.some((f) => f.key === e.key) || typeof e.message !== 'string' || e.message.length > 300)
      return null;
    out.push({ key: e.key, message: e.message });
  }
  return out;
}

export function createSyncRunner(spawn: () => SyncHandle, opts: { timeoutMs?: number } = {}): SyncRunner {
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const live = new Map<SyncHandle, (code: SyncErrorCode) => void>();
  let ids = 0;
  const end = (w: SyncHandle) => {
    live.delete(w);
    try {
      // A process that has not started yet cannot be ended; end it as soon as it starts.
      if (!w.kill()) w.on('spawn', () => w.kill());
    } catch {
      // Already gone.
    }
  };
  return {
    run(name, request, { signal, timeoutMs: own } = {}) {
      return new Promise<SyncResult>((resolve, reject) => {
        const secrets = Object.values(request.secrets ?? {});
        // Always rejects: a detail that cannot be put in words is left out, never left to stop the sync from settling.
        const refuse = (
          code: SyncErrorCode,
          detail?: string,
          raw?: unknown[],
          reply?: SourceReply,
          table?: SourceTable,
          feeds?: FeedChoice
        ) => {
          let message: string;
          try {
            message = syncFailureMessage(
              name,
              code,
              typeof detail === 'string' && detail ? redactSecrets(detail, secrets).slice(0, MAX_DETAIL) : undefined
            );
          } catch {
            message = syncFailureMessage(name, code);
          }
          reject(new SyncError(code, message, raw, reply, table, feeds));
        };
        if (signal?.aborted) return refuse('stopped');
        const id = ++ids;
        let w: SyncHandle;
        try {
          w = spawn();
        } catch {
          return refuse('not-started');
        }
        let done = false;
        const onAbort = () => fail('stopped');
        // One way out, whatever ends the sync: the timer, the listeners and the process all go with it, at once.
        const finish = (settle: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          end(w);
          settle();
        };
        const fail = (
          code: SyncErrorCode,
          detail?: string,
          raw?: unknown[],
          reply?: SourceReply,
          table?: SourceTable,
          feeds?: FeedChoice
        ) => finish(() => refuse(code, detail, raw, reply, table, feeds));
        const timer = setTimeout(() => fail('timeout'), own ?? timeoutMs);
        live.set(w, fail);
        signal?.addEventListener('abort', onAbort, { once: true });
        w.on('message', (reply) => {
          if (!reply || reply.id !== id) return;
          const m = reply as SyncReply;
          if (m.ok === true && Array.isArray(m.records) && Array.isArray(m.images)) {
            // Checked again here: a reply is the worker's word, and the worker reads someone else's server.
            const inspected = request.mode === 'inspect';
            if (
              m.records.length > MAX_RECORDS ||
              !m.records.every((r) => recordProblem(r, request.fields ?? {}) === null) ||
              !areSyncImages(m.images, request.spool !== undefined) ||
              (m.raw !== undefined && (!Array.isArray(m.raw) || m.raw.length > SAMPLE_SIZE)) ||
              // An inspection is only ever the records as sent and how many there are: never one that reads as a sync of none.
              (inspected &&
                (m.records.length ||
                  m.images.length ||
                  !Array.isArray(m.raw) ||
                  !Number.isSafeInteger(m.total) ||
                  (m.total as number) < m.raw.length)) ||
              (!inspected && m.total !== undefined) ||
              // Only records read into entries have links that were dropped.
              (m.droppedLinks !== undefined &&
                (inspected || !isDroppedLinks(m.droppedLinks, m.records.length, typeof request.converter === 'string'))) ||
              (m.cutText !== undefined && (inspected || !isCutText(m.cutText, m.records.length))) ||
              // Not modified only answers a sync sent validators, and brings nothing.
              (m.notModified !== undefined &&
                (m.notModified !== true || !request.conditional || m.records.length || m.images.length || m.validators !== undefined)) ||
              // Only a sample shows the table it read.
              (m.table !== undefined && (request.mode !== 'sample' || !isSourceTable(m.table, MAX_RECORDS))) ||
              // Only a sample shows the feeds a website names.
              (m.feeds !== undefined && (request.mode !== 'sample' || !isFeedChoice(m.feeds)))
            )
              fail('invalid');
            else
              finish(() =>
                resolve({
                  records: m.records,
                  images: m.images,
                  ...(m.raw ? { raw: m.raw } : {}),
                  ...(inspected ? { total: m.total } : {}),
                  ...(m.droppedLinks
                    ? { droppedLinks: { count: m.droppedLinks.count, records: m.droppedLinks.records, first: [...m.droppedLinks.first] } }
                    : {}),
                  ...(m.cutText ? { cutText: { records: m.cutText.records, first: [...m.cutText.first] } } : {}),
                  ...(m.notModified ? { notModified: true as const } : {}),
                  ...withValidators(inspected || request.mode === 'sample' ? undefined : m.validators),
                  ...(m.table ? { table: copyTable(m.table) } : {}),
                  ...(m.feeds ? { feeds: copyFeedChoice(m.feeds) } : {})
                })
              );
          } else if (m.ok === false && typeof m.code === 'string' && Object.hasOwn(REASONS, m.code))
            // Only a sample shows the records as sent, and never more of them than a passing one would.
            fail(
              m.code,
              m.detail,
              request.mode === 'sample' && Array.isArray(m.raw) && m.raw.length <= SAMPLE_SIZE ? m.raw : undefined,
              request.mode === 'sample' && isSourceReply(m.reply) ? m.reply : undefined,
              request.mode === 'sample' && isSourceTable(m.table, MAX_RECORDS) ? copyTable(m.table) : undefined,
              request.mode === 'sample' && isFeedChoice(m.feeds) ? copyFeedChoice(m.feeds) : undefined
            );
          else fail('failed');
        });
        w.on('exit', () => fail('crashed'));
        w.on('error', () => fail('crashed'));
        try {
          w.postMessage({ ...request, id });
        } catch {
          fail('not-started');
        }
      });
    },
    runDraft(request, { signal, timeoutMs: own } = {}) {
      return new Promise<DraftPayload>((resolve, reject) => {
        if (signal?.aborted) return reject(new DraftRunError('stopped'));
        const id = ++ids;
        let w: SyncHandle;
        try {
          w = spawn();
        } catch {
          return reject(new DraftRunError('not-started'));
        }
        let done = false;
        const onAbort = () => fail('stopped');
        const finish = (settle: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          end(w);
          settle();
        };
        const fail = (code: DraftRunError['code'], errors?: DraftFieldError[]) => finish(() => reject(new DraftRunError(code, errors)));
        const timer = setTimeout(() => fail('timeout'), own ?? timeoutMs);
        // Ended with every sync (the project closed, the app is quitting); a change already sent may still have been made.
        live.set(w, (code) =>
          fail(code === 'stopped' || code === 'timeout' || code === 'crashed' || code === 'not-started' ? code : 'failed')
        );
        signal?.addEventListener('abort', onAbort, { once: true });
        w.on('message', (m) => {
          if (!m || m.id !== id) return;
          const r = m as { ok?: unknown; draft?: unknown; code?: unknown; errors?: unknown };
          if (r.ok === true) {
            const payload = checkedPayload(r.draft, request);
            if (payload) finish(() => resolve(payload));
            else fail('invalid');
          } else if (r.ok === false && typeof r.code === 'string' && DRAFT_FAILURES.has(r.code)) {
            if (r.code === 'incomplete') {
              // Only Publish, and a Save of a document's text, is refused detail by detail.
              const errors =
                request.action.kind === 'publish' || request.action.kind === 'save' ? checkedErrors(r.errors, request.fields) : null;
              if (errors) fail('incomplete', errors);
              else fail('invalid');
            } else fail(r.code as DraftFailure);
          } else fail('failed');
        });
        w.on('exit', () => fail('crashed'));
        w.on('error', () => fail('crashed'));
        try {
          w.postMessage({ ...request, id });
        } catch {
          fail('not-started');
        }
      });
    },
    stop() {
      for (const fail of [...live.values()]) fail('stopped');
    }
  };
}
