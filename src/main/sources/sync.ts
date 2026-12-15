/**
 * Syncing an external source into its collection: the sync worker reads every record (signed in with the secrets the
 * source names, sent to it and nowhere else), the records are reconciled with the collection's entries, their new
 * pictures become library images (checked, with their responsive copies), and the result lands as one change made
 * against the very revision of the project the sync began from, or nothing does. A sync is no step of History: the
 * source is where its entries change, and undoing one would only be put back by the next.
 */
import { MAX_LIST_FIELD_ROWS, type AssetRecord, type ProjectState, type SourceDoc } from '@shared/types';
import type {
  SourceCutText,
  SourceStruckText,
  SourceDroppedLinks,
  SourceMissingPictures,
  SourceReply,
  SourceSampleResult,
  SourceSettingsDraft,
  SourceSyncCache,
  SourceSyncResult
} from '@shared/api';
import { converterProblems, converterProblemText } from './converter';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { validateOperation, type ApplyResult, type EditOperation } from '@shared/ops';
import { createHash, randomBytes } from 'node:crypto';
import { canonical } from './hash';
import { validators } from './transport';
import {
  cutTextText,
  struckTextText,
  droppedLinksText,
  holdsSecretValue,
  missingPicturesText,
  MIN_SECRET_LENGTH,
  projectWriteSecretNames,
  secretEnvName,
  sourceReadSecretNames,
  withdrawalMessage
} from '@shared/sources';
import type { SourceSyncGrant } from '@engine/sources';
import { SyncError, syncFailureMessage, type SyncResult, type SyncRunner } from './client';
import type { SecretStore } from './secrets';
import type { ApprovalStore } from './approvals';
import {
  DROPPED_LINK_RECORDS,
  imageKey,
  isUnreadableImage,
  recordImages,
  SAMPLE_SIZE,
  withoutSignedUrls,
  type FieldKinds,
  type NormalizedRecord,
  type TermNames
} from './protocol';
import { openSpool, type Spool } from './spool';
import { emptyWithdrawal, knownHashes, planIsEmpty, planSourceSync, SyncPlanError, syncOperations, type SyncPlan } from './reconcile';
import { REDACTED, redactSecrets } from './redact';
import { pngTextValues } from '../project/photo-metadata';
import type { SourceTable } from '@shared/csv-source';
import type { FeedChoice } from '@shared/feed-source';

/** The project session as a sync uses it. */
export interface SyncSession {
  readonly state: ProjectState;
  readonly revision: number;
  apply(
    batch: { operations: EditOperation[]; expectedRevision?: number },
    opts: { label: string; source: 'system'; history: false; sourceSync: SourceSyncGrant; stillWanted: () => boolean; runId?: string }
  ): Promise<ApplyResult>;
  /** Run `fn` while the session holds off sweeping files no record names (pictures written before their records). */
  withImport<T>(fn: () => Promise<T>): Promise<T>;
}

export interface SyncDeps {
  session: SyncSession;
  runner: SyncRunner;
  secrets: SecretStore;
  /**
   * The settings the user approved (by saving them here) to sign in with their secrets, and the secrets approved only to
   * edit drafts with (#4651), which no read sends.
   */
  approvals: Pick<ApprovalStore, 'approved'>;
  /** Bring a fetched picture into the library: its record, and whether the library had it already (the same bytes). */
  importImage(
    image: { name: string; mime: string; ext: string; bytes: Buffer },
    known: AssetRecord[],
    createdAt: string
  ): Promise<{ record: AssetRecord; existing: boolean }>;
  /** Where a sync's pictures wait, each in a file, between the worker fetching them and the library taking them (spool.ts). */
  spoolRoot: string;
  /** Whether the project the sync began in is still the one open, and wanted. */
  current(): boolean;
  /**
   * The AI run the sync is made for (#1964), when the author asked it to sync: its change lands as one of the run's,
   * which the run's History step takes back, and nothing lands once the run has ended.
   */
  runId?: string;
  /** What the source's last sync that read it whole left to ask it with (#4558), from its sync status. */
  cache?: SourceSyncCache;
  /** Called as the source is about to be asked (#4558): a sync refused before then never asked it anything. */
  asked?: () => void;
  /** The withdrawal the author allowed (#6231), by its token: a sync that finds no records makes that one and no other. */
  allow?: string;
  /** The record the author just withdrew at the source from here (#4651): its entry alone going is no surprise (#6231). */
  gone?: string;
  signal?: AbortSignal;
  now?: () => Date;
}

export type { SourceSampleResult, SourceSyncResult } from '@shared/api';

/**
 * The links a read's records kept only the words of, by the titles of the first few records that have one: none of
 * them when, put in words together, they would spell one of the user's secrets.
 */
export function droppedLinksOf(
  result: Pick<SyncResult, 'records' | 'droppedLinks'>,
  values: readonly string[]
): { droppedLinks?: SourceDroppedLinks } {
  const d = result.droppedLinks;
  if (!d) return {};
  const named: SourceDroppedLinks = {
    count: d.count,
    records: d.records,
    titles: d.first.map((i) => result.records[i]?.title ?? '').filter(Boolean)
  };
  return { droppedLinks: holdsSecret(droppedLinksText(named), values) ? { ...named, titles: [] } : named };
}

/** The records whose text was cut to fit an entry (#5577), by the titles of the first few: none named when they would spell a secret. */
export function cutTextOf(result: Pick<SyncResult, 'records' | 'cutText'>, values: readonly string[]): { cutText?: SourceCutText } {
  const c = result.cutText;
  if (!c) return {};
  const named: SourceCutText = { records: c.records, titles: c.first.map((i) => result.records[i]?.title ?? '').filter(Boolean) };
  return { cutText: holdsSecret(cutTextText(named), values) ? { ...named, titles: [] } : named };
}

/** The records whose text had words struck through (#6241), by the titles of the first few: none named when they would spell a secret. */
export function struckTextOf(
  result: Pick<SyncResult, 'records' | 'struckText'>,
  values: readonly string[]
): { struckText?: SourceStruckText } {
  const s = result.struckText;
  if (!s) return {};
  const named: SourceStruckText = { records: s.records, titles: s.first.map((i) => result.records[i]?.title ?? '').filter(Boolean) };
  return { struckText: holdsSecret(struckTextText(named), values) ? { ...named, titles: [] } : named };
}

/**
 * The pictures a sync left out (#5636), by the titles of the first few records, in the order the source gave them, whose
 * entries were written without one: none named when they would spell a secret.
 */
export function missingPicturesOf(
  plan: Pick<SyncPlan, 'missing' | 'incomplete'>,
  records: readonly NormalizedRecord[],
  values: readonly string[]
): { missingPictures?: SourceMissingPictures } {
  if (!plan.missing.size) return {};
  const titles: string[] = [];
  for (const r of records) {
    if (titles.length === DROPPED_LINK_RECORDS) break;
    if (plan.incomplete.has(r.externalId) && r.title) titles.push(r.title);
  }
  const named: SourceMissingPictures = { count: plan.missing.size, records: plan.incomplete.size, titles };
  return { missingPictures: holdsSecret(missingPicturesText(named), values) ? { ...named, titles: [] } : named };
}

const counts = (
  p: SyncPlan,
  revision: number,
  images: number,
  links: {
    droppedLinks?: SourceDroppedLinks;
    cutText?: SourceCutText;
    struckText?: SourceStruckText;
    missingPictures?: SourceMissingPictures;
  } = {}
): Extract<SourceSyncResult, { ok: true }> => ({
  ok: true,
  revision,
  created: p.creates.length,
  updated: p.updates.length + p.republish.length,
  unchanged: p.unchanged,
  unpublished: p.unpublish.length,
  removed: p.remove.length,
  kept: p.kept,
  images,
  ...(p.order ? { reordered: true } : {}),
  ...links
});

/** Every piece of text what a source sent holds, one to a line, the names of its details too (a token echoed as a key). */
function textOf(v: unknown): string {
  const out: string[] = [];
  const walk = (x: unknown) => {
    if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') out.push(String(x));
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object')
      for (const [k, y] of Object.entries(x)) {
        out.push(k);
        walk(y);
      }
  };
  walk(v);
  return out.join('\n');
}

/**
 * A reply with no list of records where the settings say (#3048), as a Test shows it: each of the user's secrets in
 * its text taken out, and any name or path that holds one left out. It is shown only once nothing in it holds a secret
 * in any way holdsSecret reads one.
 */
function redactedReply(reply: SourceReply, values: readonly string[]): { reply?: SourceReply } {
  let dropped = false;
  const scrub = (v: unknown): unknown => {
    if (typeof v === 'string') return redactSecrets(v, values);
    if (typeof v === 'number' || typeof v === 'boolean') return holdsSecret(String(v), values) ? REDACTED : v;
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (holdsSecret(k, values)) {
          dropped = true;
          continue;
        }
        Object.defineProperty(out, k, { value: scrub(x), enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    return v;
  };
  const value = scrub(reply.value);
  // A path read without its dots and brackets, and the reply's text with nothing between its names and values: a secret
  // sent back in halves (one a name, the next its value) is still one.
  const paths = reply.paths.filter((p) => !holdsSecret(p, values) && !holdsSecret(p.replace(/[.[\]]/g, ''), values));
  const text = textOf(value);
  if (holdsSecret(text, values) || holdsSecret(text.replace(/\n/g, ''), values)) return {};
  return { reply: { value, paths, clipped: reply.clipped || dropped } };
}

/** Text as an address or a file name made from it reads: accents taken off, lowercased, and words joined by hyphens. */
const folded = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();
const slugged = (t: string) => folded(t).replace(/[^\p{L}\p{N}]+/gu, '-');

/**
 * Whether `text` holds a secret, as written or as the slug or file name the engine or the library would make of it:
 * a title "Éxample Token" becomes the address example-token.
 */
export function holdsSecret(text: string, values: readonly string[]): boolean {
  const long = values.filter((v) => v.length >= MIN_SECRET_LENGTH);
  return (
    holdsSecretValue(text, long) ||
    holdsSecretValue(folded(text), long.map(folded)) ||
    holdsSecretValue(
      slugged(text),
      long.map(slugged).filter((v) => v.replace(/-/g, '').length >= MIN_SECRET_LENGTH)
    )
  );
}

/**
 * Whether a picture's bytes hold one of `values`: as they are, and in its PNG text chunks, compressed ones included
 * (a PNG whose text cannot all be read counts as one that does). The library keeps a picture's bytes as they are, so
 * none may carry a secret.
 */
export function pictureHoldsSecret(bytes: Buffer, values: readonly string[]): boolean {
  if (values.some((v) => v.length >= MIN_SECRET_LENGTH && bytes.includes(v))) return true;
  const text = pngTextValues(bytes);
  return text === null || holdsSecret(text.join('\n'), values);
}

/** What to call a picture in the library: the name the source gives it, or its file's name. */
export function pictureName(given: string | undefined, url: string): string {
  let file = '';
  try {
    file = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
  } catch {
    // An address that cannot be read names nothing.
  }
  return (given ?? file.replace(/\.[A-Za-z0-9]+$/, '')).replace(/[-_]+/g, ' ').trim().slice(0, 80) || 'Image';
}

/**
 * The kinds of value the collection's custom fields hold, by name: how a mapping reads a record's values. A date that
 * includes a time is `datetime`, so its time is kept (#4228).
 */
export function fieldKinds(state: ProjectState, collectionId: string): FieldKinds {
  const c = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  return Object.fromEntries(
    Object.entries(c?.settings.fields ?? {}).map(([k, f]): [string, FieldKinds[string]] => [
      k,
      f.type === 'list'
        ? {
            type: 'list',
            cells: Object.fromEntries(Object.entries(f.fields ?? {}).map(([cell, cf]) => [cell, cf.type])),
            max: Math.min(f.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS)
          }
        : f.type === 'date' && f.time
          ? 'datetime'
          : f.type
    ])
  );
}

/** The names of the collection's groupings' terms, by term ID, by grouping ID: what a mapping matches a record's terms to. */
export function termNames(state: ProjectState, collectionId: string): TermNames {
  const c = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  return Object.fromEntries(
    Object.entries(c?.settings.taxonomies ?? {}).map(([tax, t]) => [
      tax,
      Object.fromEntries(Object.entries(t.terms ?? {}).map(([id, term]) => [id, term.label]))
    ])
  );
}

/**
 * What a sync's validators are good for (#4558): a digest of the source's whole settings (how it reads, maps and
 * removes records), what the worker is asked (its collection's fields and groupings), the secrets it signs in with, and
 * its collection as it is. A `304` says the source has what it had; this says the project still holds what the sync made of it. A change to
 * any of them (an entry changed or restored, a secret replaced, a field added) reads the source whole again.
 */
function syncBasis(state: ProjectState, source: SourceDoc, secrets: Readonly<Record<string, string>>): string {
  const collection = Object.hasOwn(state.collections ?? {}, source.collectionId) ? state.collections[source.collectionId] : null;
  return createHash('sha256')
    .update(canonical({ source, request: sourceRequest(state, source), secrets, collection }))
    .digest('hex');
}

/** What the worker is asked for a source: its kind, settings, how its records are put in shape, and its collection's fields and groupings. */
export function sourceRequest(state: ProjectState, source: SourceDoc) {
  return {
    adapter: source.adapter,
    config: source.config,
    ...(source.mapping ? { mapping: source.mapping } : {}),
    ...(typeof source.converter?.code === 'string' ? { converter: source.converter.code } : {}),
    fields: fieldKinds(state, source.collectionId),
    taxonomies: termNames(state, source.collectionId)
  };
}

/**
 * Why `records` cannot be written into the project as a sync of `source` would write them, or null: planned, given a
 * library image for every picture they show but those `missing` names (#5636), which are left out as the sync leaves
 * them, and applied to a copy of the project with the sync's own grant, then checked as a saved change is. Nothing is
 * fetched or written: what a picture is never stops a sync here.
 */
export function syncPreflight(
  state: ProjectState,
  source: SourceDoc,
  records: readonly NormalizedRecord[],
  syncedAt: string,
  values: readonly string[] = [],
  missing: ReadonlySet<string> = new Set()
): string | null {
  let plan: SyncPlan;
  try {
    plan = planSourceSync(state, source, records, syncedAt, missing);
  } catch (e) {
    if (e instanceof SyncPlanError) return e.message;
    throw e;
  }
  const copy = structuredClone(state);
  const assetIds = new Map<string, string>();
  // Named so no record could name one itself: a record's own reference to a library image is checked as it is.
  const tag = randomBytes(8).toString('hex');
  let n = 0;
  for (const key of plan.images.keys()) {
    const id = `preflight_${tag}_${++n}`;
    copy.assets.assets[id] = {
      id,
      name: 'Picture',
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
      hash: id,
      kind: 'image',
      createdAt: syncedAt
    };
    assetIds.set(key, id);
  }
  let next: ProjectState;
  try {
    const ops = syncOperations(plan, copy, assetIds);
    // Each checked as the session checks every operation it is given, before the engine.
    for (const op of ops) {
      const checked = validateOperation(op);
      if (!checked.ok) return `a record cannot be written as an entry: ${checked.message}`;
    }
    next = applyOperations(copy, ops, {
      sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
    }).state;
  } catch (e) {
    if (e instanceof SyncPlanError || e instanceof EngineError) return (e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, '');
    throw e;
  }
  const saving = (st: ProjectState) => validateState(st, { sectionLinks: false }).filter(blocksSaving);
  const introduced = introducedDiagnostics(saving(copy), saving(next));
  if (introduced.length) return introduced.map((d) => d.message).join(' ');
  // The entries as they would be written, text runs joined and all: no secret is ever put together from its parts.
  const written = Object.hasOwn(next.collections, plan.collectionId) ? next.collections[plan.collectionId].entries : {};
  if (holdsSecret(textOf(written), values)) return SECRET_IN_RECORDS;
  return null;
}

/** Why a sync wrote nothing when what a source sent holds one of the user's secrets. */
export const SECRET_IN_RECORDS = 'what it sent holds one of your secrets, which is never written into the project';

/** Why a source whose settings name a converter cannot be read without it, or null. */
function converterMissing(source: SourceDoc): string | null {
  return source.converter && typeof source.converter.code !== 'string'
    ? `“${source.name}” is read by its ${source.converter.file}, which is missing. Put it back, or choose where its details are read from instead.`
    : null;
}

/**
 * Test source settings `source` (as they would be saved, in the project `state` with them in it) against what the
 * source has now: every record is read and put in shape, as a sync does, and checked as a sync would write it into
 * its collection. Nothing is written and no picture fetched. The records are shown only once nothing in them is one of
 * the user's secrets.
 */
export async function sampleSource(
  deps: Pick<SyncDeps, 'runner' | 'secrets' | 'signal' | 'now'>,
  state: ProjectState,
  source: SourceDoc,
  opts: { offline?: boolean } = {}
): Promise<SourceSampleResult> {
  return unsignedView(await readSample(deps, state, source, opts));
}

/**
 * What a Test or the assistant is shown of a source, with no picture's signed address in it (#5364): only the file's
 * own address, without its signature (withoutSignedUrls). A sheet's columns and a website's feeds are the author's to
 * choose from as the source names them, and are kept as they are.
 */
function unsignedView<T extends object>(r: T): T {
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'table' || k === 'feeds' ? v : withoutSignedUrls(v)])) as T;
}

/** A Test of `source`, as sampleSource shows it but with every address as the source gave it. */
async function readSample(
  deps: Pick<SyncDeps, 'runner' | 'secrets' | 'signal' | 'now'>,
  state: ProjectState,
  source: SourceDoc,
  opts: { offline?: boolean }
): Promise<SourceSampleResult> {
  const missing = converterMissing(source);
  if (missing) return { ok: false, code: 'converter', message: missing };
  const projectId = state.manifest.projectId;
  const named = readSecretNames(state, source);
  if ('refused' in named)
    return {
      ok: false,
      code: 'secrets',
      message: syncFailureMessage(source.name, 'failed', named.refused).replace('was not synced', 'could not be tested')
    };
  let secrets: Record<string, string>;
  let values: string[];
  try {
    secrets = await deps.secrets.resolve(projectId, named.names, 'read', [...projectWriteSecretNames(state.sources)]);
    values = [...new Set([...Object.values(secrets), ...(await deps.secrets.values(projectId))])];
  } catch (e) {
    return {
      ok: false,
      code: 'secrets',
      message: syncFailureMessage(source.name, 'failed', (e as Error).message.replace(/\.$/, '')).replace(
        'was not synced',
        'could not be tested'
      )
    };
  }
  let result;
  try {
    result = await deps.runner.run(
      source.name,
      { ...sourceRequest(state, source), mode: 'sample', secrets, known: {}, ...(opts.offline ? { offline: true } : {}) },
      { signal: deps.signal, timeoutMs: SAMPLE_TIMEOUT_MS }
    );
  } catch (e) {
    const message = e instanceof SyncError ? redactSecrets(e.message, values) : syncFailureMessage(source.name, 'failed');
    // What the source sent before its records were refused is shown, to write the mapping or converter against, unless
    // any of it is one of the user's secrets.
    let raw = {};
    try {
      if (e instanceof SyncError && e.raw && !holdsSecret(textOf(e.raw), values)) raw = { raw: e.raw };
    } catch {
      // Records too deep to look through are not shown; the reason the Test failed still is.
    }
    // So is the record the mapping refused (#6232), on the same terms.
    let stoppedOn = {};
    try {
      if (e instanceof SyncError && e.stoppedOn && !holdsSecret(textOf([e.stoppedOn.record]), values))
        stoppedOn = { stoppedOn: e.stoppedOn };
    } catch {
      // A record too deep to look through is not shown.
    }
    let reply = {};
    try {
      if (e instanceof SyncError && e.reply) reply = redactedReply(e.reply, values);
    } catch {
      // A reply that cannot be looked through is not shown either.
    }
    return {
      ok: false,
      ...(e instanceof SyncError ? { code: e.code } : {}),
      message: message.replace('was not synced', 'could not be tested'),
      ...raw,
      ...stoppedOn,
      ...reply,
      ...shownTable(e instanceof SyncError ? e.table : undefined, values),
      ...shownFeeds(e instanceof SyncError ? e.feeds : undefined, values)
    };
  }
  if (holdsSecret(textOf(result.records), values) || holdsSecret(textOf(result.raw ?? []), values))
    return {
      ok: false,
      code: 'secret',
      message: `“${source.name}” could not be tested: what it sent holds one of your secrets, which is never shown or written into the project.`
    };
  const now = (deps.now ?? (() => new Date()))().toISOString();
  // A Test fetches no picture, but one with no web address (#5656) or one the source names but gives no file for
  // (#5661) every sync leaves out, and so is it here.
  const kinds = fieldKinds(state, source.collectionId);
  const unreadable = new Set(
    result.records.flatMap((r) =>
      recordImages(r, kinds)
        .filter((img) => isUnreadableImage(img) || img.unavailable)
        .map((img) => imageKey(img))
    )
  );
  const problem = syncPreflight(state, source, result.records, now, values, unreadable);
  if (problem === SECRET_IN_RECORDS)
    return { ok: false, code: 'secret', message: `“${source.name}” could not be tested: ${SECRET_IN_RECORDS}.` };
  if (problem)
    return {
      ok: false,
      code: 'invalid',
      message: `“${source.name}” could not be synced as it is: ${redactSecrets(problem, values)}`,
      ...(result.raw ? { raw: result.raw } : {}),
      ...shownTable(result.table, values),
      ...shownFeeds(result.feeds, values)
    };
  const plan = planSourceSync(state, source, result.records, now, unreadable);
  const c = counts(plan, 0, 0) as Extract<SourceSyncResult, { ok: true }>;
  return {
    ok: true,
    raw: result.raw ?? [],
    records: result.records.slice(0, SAMPLE_SIZE),
    total: result.records.length,
    created: c.created,
    updated: c.updated,
    unchanged: c.unchanged,
    unpublished: c.unpublished,
    removed: c.removed,
    kept: c.kept,
    ...droppedLinksOf(result, values),
    ...cutTextOf(result, values),
    ...struckTextOf(result, values),
    ...shownTable(result.table, values),
    ...shownFeeds(result.feeds, values)
  };
}

/** The feeds a website's page names, as a Test shows them (#4557): unless any of it is one of the user's secrets. */
export function shownFeeds(feeds: FeedChoice | undefined, values: readonly string[]): { feeds?: FeedChoice } {
  if (!feeds) return {};
  // Each address as written and as its escapes read, so a secret spelled %-encoded in a path is still found.
  const urls = [feeds.page, ...feeds.feeds.map((f) => f.url)];
  // Each run of escapes read as UTF-8 that forgives a byte it can't read, so one such byte leaves the rest read.
  const decoded = urls.map((u) =>
    u.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) =>
      new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.from(run.replace(/%/g, ''), 'hex'))
    )
  );
  return holdsSecret(textOf([feeds, decoded]), values) ? {} : { feeds };
}

/** A sheet's table as a Test shows it (#4556): unless one of its columns' names is one of the user's secrets. */
function shownTable(table: SourceTable | undefined, values: readonly string[]): { table?: SourceTable } {
  return table && !holdsSecret(textOf(table.columns.map((c) => [c.label, c.path])), values) ? { table } : {};
}

/**
 * Whether `source`'s settings may sign in with the user's secrets: they name none, or the user approved them as they
 * are, by saving them here. Settings changed outside the app (a collaborator's commit pointing them elsewhere) are not.
 */
export async function signInApproved(approvals: Pick<ApprovalStore, 'approved'>, projectId: string, source: SourceDoc): Promise<boolean> {
  if (!sourceReadSecretNames(source).length) return true;
  try {
    return await approvals.approved(projectId, source);
  } catch {
    return false;
  }
}

/**
 * The secrets a read of `source` sends, by name (#4651): never the one a Sanity source of the project edits its drafts
 * with, which only draft editing sends, whichever source's settings name it. A read that would send one is refused.
 */
export function readSecretNames(state: Pick<ProjectState, 'sources'>, source: SourceDoc): { names: string[] } | { refused: string } {
  const names = sourceReadSecretNames(source);
  const write = projectWriteSecretNames(state.sources);
  // By name, and as the environment names it where the sources are synced without the app (a different spelling there is the same variable).
  const vars = new Set([...write].map(secretEnvName));
  const named = names.find((n) => write.has(n) || vars.has(secretEnvName(n)));
  return named === undefined
    ? { names }
    : {
        refused: `it reads with ${named}, a secret Sanity drafts are edited with, which only editing a draft sends. Give it a secret of its own to read with`
      };
}

/** Why a source whose settings were changed outside the app does not sign in with the user's secrets. */
export const unapprovedMessage = (source: SourceDoc) =>
  `“${source.name}” was changed outside SiteOrigin Studio since it was last saved here, so it does not sign in with your secrets. Open its settings, test them and save them again.`;

/** What a source has, as its kind of source reads it, before any mapping or converter puts it in shape. */
export type SourceInspection = { ok: true; raw: unknown[]; total: number } | { ok: false; code?: string; message: string };

/**
 * The first few records source `sourceId` of the project `state` has, exactly as its kind of source reads them (links
 * resolved, the list found in the reply), and how many it has (#680): what the assistant reads to write its mapping or
 * converter, which are not run. Its saved settings are read as they are, signed in only when the user approved them.
 * Nothing is written and no picture fetched, and nothing comes back that holds one of the user's secrets.
 */
export async function inspectSource(
  deps: Pick<SyncDeps, 'runner' | 'secrets' | 'approvals' | 'signal'>,
  state: ProjectState,
  source: SourceDoc
): Promise<SourceInspection> {
  return unsignedView(await readInspection(deps, state, source));
}

/** An inspection of `source`, as inspectSource shows it but with every address as the source gave it. */
async function readInspection(
  deps: Pick<SyncDeps, 'runner' | 'secrets' | 'approvals' | 'signal'>,
  state: ProjectState,
  source: SourceDoc
): Promise<SourceInspection> {
  const projectId = state.manifest.projectId;
  const refused = (message: string) => message.replace('was not synced', 'could not be read');
  if (!(await signInApproved(deps.approvals, projectId, source)))
    return { ok: false, code: 'unapproved', message: unapprovedMessage(source) };
  const named = readSecretNames(state, source);
  if ('refused' in named) return { ok: false, code: 'secrets', message: refused(syncFailureMessage(source.name, 'failed', named.refused)) };
  let secrets: Record<string, string>;
  let values: string[];
  try {
    secrets = await deps.secrets.resolve(projectId, named.names, 'read', [...projectWriteSecretNames(state.sources)]);
    values = [...new Set([...Object.values(secrets), ...(await deps.secrets.values(projectId))])];
  } catch (e) {
    return {
      ok: false,
      code: 'secrets',
      message: refused(syncFailureMessage(source.name, 'failed', (e as Error).message.replace(/\.$/, '')))
    };
  }
  let result;
  try {
    result = await deps.runner.run(
      source.name,
      {
        adapter: source.adapter,
        config: source.config,
        fields: fieldKinds(state, source.collectionId),
        mode: 'inspect',
        secrets,
        known: {}
      },
      { signal: deps.signal, timeoutMs: SAMPLE_TIMEOUT_MS }
    );
  } catch (e) {
    return {
      ok: false,
      ...(e instanceof SyncError ? { code: e.code } : {}),
      message: refused(e instanceof SyncError ? redactSecrets(e.message, values) : syncFailureMessage(source.name, 'failed'))
    };
  }
  // Only what is shown goes anywhere, and none of it may hold a secret (a server echoing its token).
  if (holdsSecret(textOf(result.raw ?? []), values))
    return {
      ok: false,
      code: 'secret',
      message: `“${source.name}” could not be read: what it sent holds one of your secrets, which is never shown.`
    };
  return { ok: true, raw: result.raw ?? [], total: result.total ?? 0 };
}

/**
 * The project `state` with source settings `draft` saved in it, as `source.upsert` saves them, or why they cannot be:
 * the engine's own reasons, a converter that may not run (each problem by its line), or one of the user's saved
 * secrets written into them. For a Test (`doing`), the settings are said to be what could not be tested, not saved.
 */
export async function sourceDraftState(
  state: ProjectState,
  draft: SourceSettingsDraft,
  secrets: Pick<SecretStore, 'values'>,
  doing: 'save' | 'test' = 'save'
): Promise<{ state: ProjectState; source: SourceDoc } | { message: string }> {
  const op = { ...draft, type: 'source.upsert' } as EditOperation;
  const checked = validateOperation(op);
  if (!checked.ok) return { message: `The source ${doing === 'test' ? 'could not be tested' : 'cannot be saved'}: ${checked.message}` };
  let values: string[];
  try {
    values = await secrets.values(state.manifest.projectId);
  } catch (e) {
    return { message: `${(e as Error).message} The source’s settings cannot be checked for them.` };
  }
  // A source's settings never hold one of the user's saved secrets themselves (a token pasted into its name).
  if (holdsSecretValue(JSON.stringify(draft), values))
    return { message: 'A source’s settings may not hold one of your secrets. Name it with ${secret:NAME} or a credential instead.' };
  if (typeof draft.converter === 'string') {
    const problems = converterProblems(draft.converter);
    if (problems.length) return { message: `Its converter cannot be run:\n${converterProblemText(problems)}` };
  }
  try {
    const next = applyOperations(state, [op]).state;
    return { state: next, source: next.sources![draft.sourceId] };
  } catch (e) {
    const problem = e instanceof EngineError ? (e.details as { sourceProblem?: unknown } | undefined)?.sourceProblem : undefined;
    if (doing === 'test' && typeof problem === 'string') return { message: `The source could not be tested: ${problem}` };
    return { message: (e as Error).message };
  }
}

/** How long a Test may take: less than a sync, as someone is waiting on it. */
export const SAMPLE_TIMEOUT_MS = 90_000;

/** Sync source `sourceId` of the open project. Resolves with what changed, or why nothing did. */
export async function syncSource(deps: SyncDeps, sourceId: string): Promise<SourceSyncResult> {
  const { session } = deps;
  const closed: SourceSyncResult = { ok: false, code: 'closed', message: 'The project was closed before the source was synced.' };
  const state = session.state;
  const revision = session.revision;
  const source = Object.hasOwn(state.sources ?? {}, sourceId) ? state.sources![sourceId] : undefined;
  if (!source) return { ok: false, message: 'That source is no longer in the project.' };
  const stale: SourceSyncResult = {
    ok: false,
    code: 'stale',
    message: `The project changed while “${source.name}” was being synced, so nothing was changed. Sync it again.`
  };
  // Checked before anything is read, so a sync that could never land never signs in anywhere.
  try {
    planSourceSync(state, source, [], new Date(0).toISOString());
  } catch (e) {
    if (e instanceof SyncPlanError) return { ok: false, message: e.message };
    throw e;
  }
  // Never read another way than its settings say: without its converter, its records would be other entries.
  const missing = converterMissing(source);
  if (missing) return { ok: false, code: 'converter', message: missing };
  const projectId = state.manifest.projectId;
  // Settings changed outside the app (its address, say) never take the user's secrets anywhere until saved here.
  if (!(await signInApproved(deps.approvals, projectId, source)))
    return { ok: false, code: 'unapproved', message: unapprovedMessage(source) };
  const named = readSecretNames(state, source);
  if ('refused' in named) return { ok: false, code: 'secrets', message: syncFailureMessage(source.name, 'failed', named.refused) };
  let secrets: Record<string, string>;
  let values: string[];
  try {
    secrets = await deps.secrets.resolve(projectId, named.names, 'read', [...projectWriteSecretNames(state.sources)]);
    // Those sent, whatever the store holds by the time it is read again (a secret changed meanwhile), and every other.
    values = [...new Set([...Object.values(secrets), ...(await deps.secrets.values(projectId))])];
  } catch (e) {
    return { ok: false, code: 'secrets', message: syncFailureMessage(source.name, 'failed', (e as Error).message.replace(/\.$/, '')) };
  }
  // The pictures wait in a folder of their own, one file each, never all in memory; it goes when the sync ends.
  let spool: Spool;
  try {
    spool = await openSpool(deps.spoolRoot);
  } catch {
    return { ok: false, message: syncFailureMessage(source.name, 'failed', 'its pictures have nowhere to wait while they are fetched') };
  }
  try {
    return await syncWithSpool(deps, { source, state, revision, secrets, values, closed, stale }, spool);
  } finally {
    await spool.release();
  }
}

/** syncSource's work once its secrets are known, its pictures fetched into `spool`. */
async function syncWithSpool(
  deps: SyncDeps,
  sync: {
    source: SourceDoc;
    state: ProjectState;
    revision: number;
    secrets: Record<string, string>;
    values: string[];
    closed: SourceSyncResult;
    stale: SourceSyncResult;
  },
  spool: Spool
): Promise<SourceSyncResult> {
  const { session } = deps;
  const { source, state, revision, secrets, values, closed, stale } = sync;
  // Asked whether anything changed only while the project holds what the last sync made of the source.
  const basis = syncBasis(state, source, secrets);
  const cache = deps.cache?.basis === basis ? deps.cache : undefined;
  // Read whole to confirm a withdrawal (#6231): “not modified” would not say whether the records are back.
  const conditional = cache && !deps.allow ? validators(cache) : undefined;
  let result;
  try {
    // An AI run's sync (#1964) fetches only pictures the records name, never an address a converter made up.
    const own = deps.runId && source.converter ? { imagesFromRecords: true } : {};
    deps.asked?.();
    result = await deps.runner.run(
      source.name,
      {
        ...sourceRequest(state, source),
        ...own,
        secrets,
        known: knownHashes(state, source),
        spool: spool.dir,
        ...(conditional ? { conditional } : {})
      },
      { signal: deps.signal }
    );
  } catch (e) {
    if (e instanceof SyncError) return { ok: false, code: e.code, message: redactSecrets(e.message, values) };
    return { ok: false, message: syncFailureMessage(source.name, 'failed') };
  }
  if (!deps.current()) return closed;
  if (session.revision !== revision) return stale;
  // Not modified since the last sync (#4558): its entries are as it left them, so nothing is read or written.
  if (result.notModified) {
    if (!cache || !conditional) return { ok: false, code: 'invalid', message: syncFailureMessage(source.name, 'invalid') };
    // The project as it is now, not only its revision: a reload from disk holds its new state before its revision moves.
    if (syncBasis(session.state, source, secrets) !== basis) return stale;
    return {
      ok: true,
      revision,
      created: 0,
      updated: 0,
      unchanged: cache.records,
      unpublished: 0,
      removed: 0,
      kept: 0,
      images: 0,
      notModified: true,
      cache
    };
  }
  /**
   * What the next sync asks with, for the project as `at` holds it: none when the reply had no validators to keep, or
   * when a picture was left out (#5636), so the next sync reads the source whole and tries it again.
   */
  const records = result.records.length;
  const replied = result.validators;
  const missing = new Set(result.missingImages ?? []);
  const nextCache = (at: ProjectState): { cache?: SourceSyncCache } =>
    replied && !missing.size && !holdsSecret(`${replied.etag ?? ''}\n${replied.lastModified ?? ''}`, values)
      ? { cache: { ...replied, basis: syncBasis(at, source, secrets), records } }
      : {};
  // A source that sends back one of the user's secrets (a server echoing its token into a record) never has it written
  // into the project.
  const leaked: SourceSyncResult = {
    ok: false,
    code: 'secret',
    message: `“${source.name}” was not synced: what it sent holds one of your secrets, which is never written into the project.`
  };
  if (holdsSecret(textOf(result.records), values)) return leaked;
  // Put in words before anything is written, so a sync that lands always says it.
  const links = { ...droppedLinksOf(result, values), ...cutTextOf(result, values), ...struckTextOf(result, values) };
  const now = (deps.now ?? (() => new Date()))();
  let plan: SyncPlan;
  try {
    plan = planSourceSync(state, source, result.records, now.toISOString(), missing);
  } catch (e) {
    if (e instanceof SyncPlanError) return { ok: false, message: e.message };
    throw e;
  }
  // The records written without a picture they show (#5636): said on every sync until it comes.
  const said = { ...links, ...missingPicturesOf(plan, result.records, values) };
  // Said on every sync until the source's text is put right, or the picture comes, whether or not it changed anything.
  if (planIsEmpty(plan)) return { ...counts(plan, revision, 0, said), ...nextCache(state) };
  // Checked as written before any picture is brought into the library: a record its collection cannot hold stops the
  // sync with nothing imported.
  const refused = syncPreflight(state, source, result.records, now.toISOString(), values, missing);
  if (refused === SECRET_IN_RECORDS) return leaked;
  if (refused) return { ok: false, code: 'invalid', message: `“${source.name}” was not synced: ${redactSecrets(refused, values)}` };
  // No record at all, where there were some (#6231): a changed filter or a fault at the source reads the same as
  // records withdrawn on purpose, so its entries stay until the author allows exactly this.
  const withdrawal = emptyWithdrawal(plan, state, source, result.records, deps.gone);
  if (withdrawal && withdrawal.token !== deps.allow)
    return {
      ok: false,
      code: 'no-records',
      message: withdrawalMessage(source.name, withdrawal, state.collections[plan.collectionId].settings.name),
      withdrawal
    };
  const grant: SourceSyncGrant = { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance };
  const label = `Sync “${source.name}”`;
  // Each picture by its identity, with its place in the spool.
  const fetched = new Map(result.images.map((img, index) => [img.key, { img, index }]));
  // Every picture the sync brings is there whole before the first is imported: one the worker never fetched (nor said
  // it left out), or whose file is missing or not the size it was fetched at, stops the sync with nothing imported.
  for (const key of plan.images.keys()) {
    const at = fetched.get(key);
    if (!at || !(await spool.holds(at.index, at.img.size)))
      return { ok: false, code: 'image', message: syncFailureMessage(source.name, 'image') };
  }
  return session.withImport(async (): Promise<SourceSyncResult> => {
    const known = Object.values(session.state.assets.assets);
    const createdAt = now.toISOString();
    const assetIds = new Map<string, string>();
    const added: AssetRecord[] = [];
    for (const [key, wanted] of plan.images) {
      if (!deps.current()) return closed;
      if (session.revision !== revision) return stale;
      const at = fetched.get(key);
      if (!at) return { ok: false, code: 'image', message: syncFailureMessage(source.name, 'image') };
      const name = pictureName(wanted.name, wanted.url);
      // Read from its file only now, one picture at a time: the bytes the worker fetched, of the size it said.
      let bytes: Buffer;
      try {
        bytes = await spool.read(at.index, at.img.size);
      } catch {
        return { ok: false, code: 'image', message: syncFailureMessage(source.name, 'image') };
      }
      if (!deps.current()) return closed;
      if (session.revision !== revision) return stale;
      // Nor in what a picture brings: its name, as an address may carry it, or its bytes (a text chunk), which the
      // library keeps as they are.
      if (holdsSecret(name, values) || pictureHoldsSecret(bytes, values)) return leaked;
      try {
        const { record, existing } = await deps.importImage({ name, mime: at.img.mime, ext: at.img.ext, bytes }, known, createdAt);
        // The file name the library made of it ("Arts & Crafts" is arts-and-crafts): never one that holds a secret.
        if (holdsSecret(record.file, values)) return leaked;
        if (!existing) {
          added.push(record);
          known.push(record);
        }
        assetIds.set(key, record.id);
      } catch (e) {
        return {
          ok: false,
          code: 'image',
          message: syncFailureMessage(source.name, 'image', redactSecrets((e as Error).message, values).replace(/\.$/, ''))
        };
      }
    }
    if (!deps.current()) return closed;
    let operations: EditOperation[];
    try {
      operations = [...added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation), ...syncOperations(plan, state, assetIds)];
    } catch (e) {
      if (e instanceof SyncPlanError) return { ok: false, message: e.message };
      throw e;
    }
    const r = await session.apply(
      { operations, expectedRevision: revision },
      {
        label,
        source: 'system',
        history: false,
        sourceSync: grant,
        stillWanted: deps.current,
        ...(deps.runId ? { runId: deps.runId } : {})
      }
    );
    if (!r.ok) {
      if (r.error?.code === 'STALE_REVISION') return stale;
      return {
        ok: false,
        code: r.error?.code,
        message: `“${source.name}” was not synced: ${redactSecrets((r.error?.message ?? 'its records could not be written.').replace(/^Operation \d+ \([\w.]+\): /, ''), values)}`
      };
    }
    // The project as this sync left it, while nothing has changed it since.
    const left = session.revision === r.revision ? nextCache(session.state) : {};
    return { ...counts(plan, r.revision, added.length, said), ...left };
  });
}
