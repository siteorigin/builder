/**
 * Editing a Sanity source's documents (#4651), as the sync worker does it: signed in with the source's `writeToken`
 * alone, at the Sanity project's own API and nowhere else (the transport's one origin), never its cache. Each change is
 * one transaction, guarded by the revisions the author was shown (`base`): the pair is read first and a revision that
 * moved stops it there, and Sanity itself refuses the transaction if one moves while it is sent (409). Edits only ever
 * write the draft (`drafts.<id>`); the published document changes only by Sanity's own Publish and Unpublish. An
 * upload (#4653) only adds an asset to the dataset: a Save then names it in the draft.
 *
 * What comes back is the main process's to check (client.ts): details by key, revisions, rows. Nothing the server says
 * in words is passed on.
 */
import type { SourceConfig } from '@shared/types';
import { readPath } from '@shared/source-paths';
import {
  draftIdOf,
  isRevision,
  isSanityDocumentId,
  MAX_DETAIL_TEXT,
  publishProblems,
  type DraftDetails,
  type DraftDocument,
  type DraftField,
  type DraftFieldError,
  type DraftHistoryRow,
  type DraftListRow,
  type DraftRevisions,
  type DraftValue,
  type DraftRichText,
  isDocumentPath,
  draftValueProblem,
  draftRichTextProblem,
  isAssetKind,
  type DraftAsset
} from '@shared/sanity-drafts';
import { isSanityAssetRef, type SanityAssetKind } from '@shared/sanity-assets';
import { AdapterError, type AdapterEnv } from './registry';
import { MAX_RECORDS, type DraftReply, type DraftRequest } from './protocol';
import { createTransport, type Fetch, type Transport } from './transport';
import { readPortableText, TextRefused, writePortableText } from './portable-text';

/** The API version every request is made at: one whose perspectives, document reads and actions are those used here. */
export const SANITY_DRAFT_API = 'v2025-02-19';

/** The field a guard-only patch unsets: no document has it, so the patch changes nothing but checks the revision. */
export const REVISION_LOCK = '_revision_lock_pseudo_field_';

/** The most rows of a document's history shown. */
export const MAX_HISTORY = 50;

/** A change to a document, as the editor asks for it. */
export type DraftAction =
  | { kind: 'list' }
  | { kind: 'read'; id: string }
  | { kind: 'save'; id: string; base: DraftRevisions; values: Record<string, DraftValue> }
  | { kind: 'publish'; id: string; base: DraftRevisions }
  | { kind: 'discard'; id: string; base: DraftRevisions }
  | { kind: 'unpublish'; id: string; base: DraftRevisions }
  | { kind: 'history'; id: string }
  | { kind: 'revision'; id: string; variant: 'published' | 'draft'; revision: string }
  /**
   * A file the main process read and checked, uploaded to the dataset's assets as a picture or a file (#4653): `name`
   * is the file's own name, `type` the media type it was found to be.
   */
  | { kind: 'upload'; id: string; asset: SanityAssetKind; name: string; type: string; bytes: Uint8Array };

/** What a draft action brings back. */
export type DraftPayload =
  | { kind: 'list'; rows: DraftListRow[]; total: number }
  | { kind: 'read'; document: DraftDocument }
  | { kind: 'committed'; document: DraftDocument | null; gone?: true }
  | { kind: 'history'; rows: DraftHistoryRow[] }
  | { kind: 'revision'; details: DraftDetails | null; locked: string[] }
  | { kind: 'uploaded'; ref: string };

/**
 * Why a draft action failed: the sync's own reasons, `conflict` (a guard moved: read the document again), `missing`
 * (no such document, or none its token may read), `incomplete` (Publish refused, or a document's text Save could not write as it was written, by detail), and `unknown` (a change was
 * sent and no answer came: it may have been made).
 */
export type DraftFailure = 'auth' | 'network' | 'invalid' | 'too-large' | 'failed' | 'conflict' | 'missing' | 'incomplete' | 'unknown';

export class DraftError extends Error {
  constructor(
    public readonly code: DraftFailure,
    public readonly errors?: DraftFieldError[]
  ) {
    super(code);
  }
}

export interface DraftContext {
  config: SourceConfig;
  /** The secret the source edits drafts with, its value. */
  token: string;
  fields: readonly DraftField[];
  /** Where a record the query gives has its title, for the list. */
  titlePath: string;
  transport: Transport;
  /**
   * A transport to read a document again with once a change was made, with a short deadline of its own: what Sanity
   * confirmed is answered before the request's own deadline ends the worker. The request's transport when not given.
   */
  settle?: () => Transport;
  env: AdapterEnv;
}

/** How long reading a document again after a change it made may take, before it is shown as not read. */
const SETTLE_MS = 15_000;

/** The Sanity project's API, never its cache: a document just changed is read as it is now. */
export const sanityDraftOrigin = (config: SourceConfig, env: AdapterEnv) =>
  env.endpoints?.sanity ?? `https://${config.projectId}.api.sanity.io`;

/** `path` under the API, with its query. */
function address(ctx: DraftContext, path: string, query: Record<string, string> = {}): string {
  const u = new URL(sanityDraftOrigin(ctx.config, ctx.env));
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${SANITY_DRAFT_API}/${path}`;
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return u.href;
}

const dataset = (ctx: DraftContext) => encodeURIComponent(ctx.config.dataset ?? '');
const auth = (ctx: DraftContext) => ({ authorization: `Bearer ${ctx.token}` });

/** A transport failure as a draft action's: a 409 is a guard that moved, a 404 a document that is not there. */
function asDraftError(e: unknown, sent: boolean): DraftError {
  if (e instanceof DraftError) return e;
  const status = (e as { status?: unknown }).status;
  if (status === 409) return new DraftError('conflict');
  if (status === 404) return new DraftError('missing');
  if (e instanceof AdapterError) {
    // A change whose answer never came may still have been made.
    if (sent && e.code === 'network') return new DraftError('unknown');
    if (e.code === 'auth' || e.code === 'network' || e.code === 'invalid' || e.code === 'too-large') return new DraftError(e.code);
  }
  return new DraftError('failed');
}

/**
 * A read's failure, where a document not there is an empty answer, never a 404: a 404 there is the dataset or the
 * project, a failure of the source and never a document gone.
 */
function asReadError(e: unknown): DraftError {
  const d = asDraftError(e, false);
  return d.code === 'missing' ? new DraftError('failed') : d;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A document of the pair as read: its ID and revision are the ones asked for, or it is none. */
function documentOf(v: unknown, id: string): Record<string, unknown> | null {
  if (!isRecord(v) || v._id !== id) return null;
  if (!isRevision(v._rev)) throw new DraftError('invalid');
  return v;
}

/** A document's published copy and its draft, as they are now: each null when it is not there. */
async function readPair(
  ctx: DraftContext,
  id: string
): Promise<{ published: Record<string, unknown> | null; draft: Record<string, unknown> | null }> {
  const ids = [id, draftIdOf(id)];
  let body: unknown;
  try {
    body = (
      await ctx.transport.json(address(ctx, `data/doc/${dataset(ctx)}/${ids.map(encodeURIComponent).join(',')}`), { headers: auth(ctx) })
    ).body;
  } catch (e) {
    throw asReadError(e);
  }
  const docs = readPath(body, 'documents');
  if (!Array.isArray(docs)) throw new DraftError('invalid');
  // One the token may not read is never taken for one that is not there: its draft could be written over.
  const omitted = readPath(body, 'omitted');
  if (Array.isArray(omitted) && omitted.some((o) => isRecord(o) && o.reason === 'permission')) throw new DraftError('auth');
  const find = (want: string) => {
    const found = docs.filter((d) => isRecord(d) && d._id === want);
    if (found.length > 1) throw new DraftError('invalid');
    return found.length ? documentOf(found[0], want) : null;
  };
  return { published: find(id), draft: find(draftIdOf(id)) };
}

/** The value at a plain path, or what stands in its way: `absent` (it or a parent is not there), `blocked` (a parent is not an object). */
function at(doc: Record<string, unknown>, path: string): { value: unknown } | 'absent' | 'blocked' {
  let v: unknown = doc;
  for (const step of path.split('.')) {
    if (v === undefined || v === null) return 'absent';
    if (!isRecord(v)) return 'blocked';
    if (!Object.hasOwn(v, step)) return 'absent';
    v = v[step];
  }
  return v === undefined || v === null ? 'absent' : { value: v };
}

/** A value as a detail of `kind` holds it, or undefined when it holds something else. */
function detailValue(field: DraftField, v: unknown): DraftValue | undefined {
  switch (field.kind) {
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    case 'boolean':
      return typeof v === 'boolean' ? v : undefined;
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined;
    case 'richtext':
      // Portable Text within its bounds, its words read and every other block kept; anything else is shown, not edited.
      return readPortableText(v) ?? undefined;
    default:
      return typeof v === 'string' && v.length <= MAX_DETAIL_TEXT ? v : undefined;
  }
}

/**
 * A picture's or a file's object as a detail holds it: its asset, by ID; null for an object that names none yet (a
 * picture's description alone); `locked` for anything else (an address where an object is expected, an asset of
 * another kind, one Sanity Studio is still uploading).
 */
function assetValue(kind: SanityAssetKind, v: unknown): DraftAsset | null | 'locked' {
  if (!isRecord(v) || Object.hasOwn(v, '_upload')) return 'locked';
  if (v.asset === undefined || v.asset === null) return null;
  const ref = isRecord(v.asset) ? v.asset._ref : undefined;
  return isSanityAssetRef(ref, kind) ? { ref } : 'locked';
}

/** A version's details by key, and the keys it holds in a shape this cannot edit. */
function detailsOf(doc: Record<string, unknown>, fields: readonly DraftField[]): { details: DraftDetails; locked: string[] } {
  const details: DraftDetails = {};
  const locked: string[] = [];
  for (const f of fields) {
    const found = at(doc, f.path);
    // A text is started here only where the source says its text is Portable Text: nothing else says what the field holds.
    const unknown = (v: unknown) => f.kind === 'richtext' && !f.startable && (v === null || (Array.isArray(v) && !v.length));
    if (found === 'absent') {
      if (unknown(null)) locked.push(f.key);
      continue;
    }
    if (found === 'blocked' || unknown(found.value)) {
      locked.push(f.key);
      continue;
    }
    if (isAssetKind(f.kind)) {
      const v = assetValue(f.kind, found.value);
      if (v === 'locked') locked.push(f.key);
      else if (v) details[f.key] = v;
      continue;
    }
    const v = detailValue(f, found.value);
    if (v === undefined) locked.push(f.key);
    else details[f.key] = v;
  }
  return { details, locked };
}

/** The pair as the editor shows it. */
function shown(ctx: DraftContext, id: string, pair: Awaited<ReturnType<typeof readPair>>): DraftDocument {
  const published = pair.published ? detailsOf(pair.published, ctx.fields) : null;
  const draft = pair.draft ? detailsOf(pair.draft, ctx.fields) : null;
  return {
    id,
    revisions: { published: (pair.published?._rev as string | undefined) ?? null, draft: (pair.draft?._rev as string | undefined) ?? null },
    published: published?.details ?? null,
    draft: draft?.details ?? null,
    // What an edit is made to: a detail the other version holds in another shape does not stop it.
    locked: (draft ?? published)?.locked ?? []
  };
}

/** The pair as it is now, refused as a conflict unless it is exactly what the author was shown. */
async function guardedPair(ctx: DraftContext, id: string, base: DraftRevisions) {
  const pair = await readPair(ctx, id);
  if ((pair.published?._rev ?? null) !== base.published || (pair.draft?._rev ?? null) !== base.draft) throw new DraftError('conflict');
  return pair;
}

/**
 * The patch that makes `doc`'s details hold `values` (by key), from what it holds now: only what changed is set or
 * unset, and a detail under an object the document does not have yet is set with that object (a slug's with its type).
 * Null when nothing changes.
 */
export function detailsPatch(
  doc: Record<string, unknown>,
  fields: readonly DraftField[],
  values: Readonly<Record<string, DraftValue>>
): { set?: Record<string, unknown>; unset?: string[] } | null {
  const now = detailsOf(doc, fields);
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  /** `value` set at `f`'s path: the first step of the path the document lacks is set whole, with what is under it. */
  const setAt = (f: DraftField, value: unknown) => {
    const steps = f.path.split('.');
    let k = 0;
    let v: unknown = doc;
    for (; k < steps.length - 1; k++) {
      v = isRecord(v) ? v[steps[k]] : undefined;
      if (v === undefined || v === null) break;
    }
    if (k === steps.length - 1) {
      set[f.path] = value;
      return;
    }
    const key0 = steps.slice(0, k + 1).join('.');
    let made: unknown = value;
    for (let i = steps.length - 1; i > k; i--) {
      const o: Record<string, unknown> = { [steps[i]]: made };
      // A Sanity slug is an object of its own type.
      if (i === steps.length - 1 && f.kind === 'slug' && steps[i] === 'current') o._type = 'slug';
      made = o;
    }
    const merge = (a: unknown, b: unknown): unknown =>
      isRecord(a) && isRecord(b)
        ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((x) => [x, merge(a[x], b[x])]))
        : (b ?? a);
    set[key0] = Object.hasOwn(set, key0) ? merge(set[key0], made) : made;
  };
  for (const [key, given] of Object.entries(values)) {
    const f = fields.find((x) => x.key === key);
    if (!f) throw new DraftError('invalid');
    if (isAssetKind(f.kind)) {
      // Shown, never edited, while it holds what is not edited here.
      if (now.locked.includes(key)) {
        if (given !== null) throw new DraftError('invalid');
        continue;
      }
      if (given !== null && draftValueProblem(f, given)) throw new DraftError('invalid');
      const ref = given === null ? null : (given as DraftAsset).ref;
      const was = Object.hasOwn(now.details, key) ? (now.details[key] as DraftAsset).ref : null;
      if (ref === was) continue;
      // Taken out: its asset goes, with a picture's crop and hotspot drawn on it; whatever else the object holds (a
      // description, a caption, details of the author's own) stays.
      if (ref === null) {
        const found = at(doc, f.path);
        const held = found !== 'absent' && found !== 'blocked' && isRecord(found.value) ? found.value : {};
        for (const k of f.kind === 'image' ? ['asset', 'crop', 'hotspot'] : ['asset'])
          if (Object.hasOwn(held, k)) unset.push(`${f.path}.${k}`);
        continue;
      }
      const reference = { _type: 'reference', _ref: ref };
      const found = at(doc, f.path);
      if (found !== 'absent' && found !== 'blocked' && isRecord(found.value)) {
        // Replaced: only its asset changes, its other details (a description, a caption) kept, and a picture's crop
        // and hotspot, drawn on the picture it held, go with it.
        set[`${f.path}.asset`] = reference;
        if (f.kind === 'image') for (const k of ['crop', 'hotspot']) if (Object.hasOwn(found.value, k)) unset.push(`${f.path}.${k}`);
      } else setAt(f, { _type: f.kind, asset: reference });
      continue;
    }
    if (f.kind === 'richtext') {
      // Shown, never edited, while it holds what is not edited here.
      if (now.locked.includes(key)) throw new DraftError('invalid');
      if (given === null || draftRichTextProblem(given)) throw new DraftError('invalid');
      const found = at(doc, f.path);
      const orig = found === 'absent' ? undefined : (found as { value: unknown }).value;
      // Written against the text as it is now, the blocks it does not edit kept as they are.
      let written: ReturnType<typeof writePortableText>;
      try {
        written = writePortableText(orig, given as DraftRichText);
      } catch (e) {
        // Said beside the text, as Publish says what it needs: the author's words stay in the form to change.
        if (e instanceof TextRefused) throw new DraftError('incomplete', [{ key, message: e.message }]);
        throw e;
      }
      if (!written) throw new DraftError('invalid');
      if (orig === undefined ? !written.length : JSON.stringify(written) === JSON.stringify(orig)) continue;
      if (!written.length) unset.push(f.path);
      else setAt(f, written);
      continue;
    }
    // Blank text is no text: the detail is cleared, as an empty box in Sanity Studio leaves it.
    const value = typeof given === 'string' && !given.trim() ? null : typeof given === 'string' && f.kind === 'slug' ? given.trim() : given;
    if (value !== null && draftValueProblem(f, value)) throw new DraftError('invalid');
    const was = Object.hasOwn(now.details, key) ? now.details[key] : null;
    if (now.locked.includes(key)) {
      // Shown, never edited: a value other than none for it is refused.
      if (value !== null) throw new DraftError('invalid');
      continue;
    }
    if (value === was) continue;
    if (value === null) {
      unset.push(f.path);
      continue;
    }
    setAt(f, value);
  }
  if (!Object.keys(set).length && !unset.length) return null;
  return { ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
}

/** Send `body` to the API's `endpoint` (`mutate` or `actions`): one transaction, made visible before it answers. */
async function send(ctx: DraftContext, endpoint: 'mutate' | 'actions', body: Record<string, unknown>): Promise<void> {
  const url = address(ctx, `data/${endpoint}/${dataset(ctx)}`, endpoint === 'mutate' ? { returnIds: 'true', visibility: 'sync' } : {});
  let reply: unknown;
  try {
    reply = (
      await ctx.transport.json(url, {
        method: 'POST',
        headers: auth(ctx),
        body: JSON.stringify(endpoint === 'actions' ? { ...body, visibility: 'sync' } : body)
      })
    ).body;
  } catch (e) {
    throw asDraftError(e, true);
  }
  // A reply that names no transaction is no change made, as far as can be told: the document is read again either way.
  if (typeof readPath(reply, 'transactionId') !== 'string') throw new DraftError('unknown');
}

/**
 * A draft as its published copy: its details and references as they are, with Sanity's own bookkeeping left out, and
 * each reference made to be strengthened on publishing made strong, as Sanity Studio publishes it.
 */
export function publishedCopy(draft: Record<string, unknown>, id: string): Record<string, unknown> {
  const strengthen = (v: unknown, depth: number): unknown => {
    if (depth > 64) throw new DraftError('invalid');
    if (Array.isArray(v)) return v.map((x) => strengthen(x, depth + 1));
    if (!isRecord(v)) return v;
    const out: Record<string, unknown> = {};
    const strong = isRecord(v._strengthenOnPublish) && v._strengthenOnPublish.weak !== true;
    for (const [k, x] of Object.entries(v)) {
      if (k === '_strengthenOnPublish') continue;
      if (k === '_weak' && strong) continue;
      out[k] = strengthen(x, depth + 1);
    }
    if (isRecord(v._strengthenOnPublish) && v._strengthenOnPublish.weak === true) out._weak = true;
    return out;
  };
  const rest = { ...draft };
  for (const k of ['_id', '_rev', '_updatedAt', '_originalId', '_system']) delete rest[k];
  return { ...(strengthen(rest, 0) as Record<string, unknown>), _id: id };
}

/** The documents the source's query gives, by ID: as their drafts would read, and as published. */
async function list(ctx: DraftContext): Promise<{ rows: DraftListRow[]; total: number }> {
  const read = async (perspective: 'drafts' | 'published') => {
    try {
      const r = await ctx.transport.json(address(ctx, `data/query/${dataset(ctx)}`, { query: ctx.config.groq ?? '', perspective }), {
        headers: auth(ctx)
      });
      const result = readPath(r.body, 'result');
      if (!Array.isArray(result)) throw new DraftError('invalid');
      return result;
    } catch (e) {
      throw asReadError(e);
    }
  };
  const rows = new Map<string, DraftListRow>();
  for (const perspective of ['drafts', 'published'] as const)
    for (const record of await read(perspective)) {
      const raw = readPath(record, '_id');
      if (typeof raw !== 'string' || raw.startsWith('versions.')) continue;
      const id = raw.startsWith('drafts.') ? raw.slice('drafts.'.length) : raw;
      if (!isSanityDocumentId(id) || rows.has(id)) continue;
      const title = readPath(record, ctx.titlePath);
      // A title too long to show is left out, never cut: a cut one could show most of a secret the whole would be refused for.
      rows.set(id, { id, title: typeof title === 'string' && title.length <= 200 ? title : '', published: false, draft: false });
      if (rows.size > MAX_RECORDS) throw new DraftError('too-large');
    }
  // Which versions each has, read as they are stored: a query's own projection may leave their IDs out.
  const ids = [...rows.keys()].flatMap((id) => [id, draftIdOf(id)]);
  if (ids.length) {
    let found: unknown;
    try {
      found = readPath(
        (
          await ctx.transport.json(address(ctx, `data/query/${dataset(ctx)}`, { perspective: 'raw' }), {
            method: 'POST',
            headers: auth(ctx),
            body: JSON.stringify({ query: '*[_id in $ids]{_id}', params: { ids } })
          })
        ).body,
        'result'
      );
    } catch (e) {
      throw asReadError(e);
    }
    if (!Array.isArray(found)) throw new DraftError('invalid');
    for (const d of found) {
      const raw = readPath(d, '_id');
      if (typeof raw !== 'string') continue;
      const row = rows.get(raw.startsWith('drafts.') ? raw.slice('drafts.'.length) : raw);
      if (row) row[raw.startsWith('drafts.') ? 'draft' : 'published'] = true;
    }
  }
  return { rows: [...rows.values()], total: rows.size };
}

/** A document's recent changes, newest first: each revision a change made to its published copy or its draft. */
async function history(ctx: DraftContext, id: string): Promise<DraftHistoryRow[]> {
  const draft = draftIdOf(id);
  let lines: unknown[];
  try {
    lines = await ctx.transport.ndjson(
      address(ctx, `data/history/${dataset(ctx)}/transactions/${[id, draft].map(encodeURIComponent).join(',')}`, {
        excludeContent: 'true',
        includeIdentifiedDocumentsOnly: 'true',
        reverse: 'true',
        limit: String(MAX_HISTORY)
      }),
      { headers: auth(ctx), maxLines: MAX_HISTORY }
    );
  } catch (e) {
    throw asDraftError(e, false);
  }
  const rows: DraftHistoryRow[] = [];
  for (const line of lines) {
    const revision = readPath(line, 'id');
    const at = readPath(line, 'timestamp');
    const docs = readPath(line, 'documentIDs');
    if (!isRevision(revision) || typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || !Array.isArray(docs))
      throw new DraftError('invalid');
    for (const doc of docs)
      if (doc === id || doc === draft)
        rows.push({ revision, at: new Date(Date.parse(at)).toISOString(), variant: doc === id ? 'published' : 'draft' });
  }
  return rows.slice(0, MAX_HISTORY);
}

/** A version's details as they were at `revision`, or null when it was not there then (that change removed it). */
async function revisionDetails(
  ctx: DraftContext,
  id: string,
  variant: 'published' | 'draft',
  revision: string
): Promise<{ details: DraftDetails | null; locked: string[] }> {
  const want = variant === 'draft' ? draftIdOf(id) : id;
  let body: unknown;
  try {
    body = (
      await ctx.transport.json(address(ctx, `data/history/${dataset(ctx)}/documents/${encodeURIComponent(want)}`, { revision }), {
        headers: auth(ctx)
      })
    ).body;
  } catch (e) {
    const d = asDraftError(e, false);
    if (d.code === 'missing') return { details: null, locked: [] };
    throw d;
  }
  const docs = readPath(body, 'documents');
  if (!Array.isArray(docs)) throw new DraftError('invalid');
  const doc = docs.find((d) => isRecord(d) && d._id === want);
  if (!doc) return { details: null, locked: [] };
  if ((doc as Record<string, unknown>)._rev !== revision) throw new DraftError('invalid');
  return detailsOf(doc as Record<string, unknown>, ctx.fields);
}

/**
 * Upload a file to the dataset's assets, as a picture or a file (#4653): its bytes as they are, under its own name. The
 * asset Sanity made (or already had, for the same bytes) is named by its ID, which must be one of the kind asked for.
 */
async function upload(ctx: DraftContext, action: Extract<DraftAction, { kind: 'upload' }>): Promise<string> {
  if (
    !(action.bytes instanceof Uint8Array) ||
    !action.bytes.byteLength ||
    typeof action.name !== 'string' ||
    !/^[\w.+-]+\/[\w.+-]+$/.test(action.type)
  )
    throw new DraftError('invalid');
  let reply: unknown;
  try {
    reply = (
      await ctx.transport.json(
        address(ctx, `assets/${action.asset === 'image' ? 'images' : 'files'}/${dataset(ctx)}`, { filename: action.name }),
        {
          method: 'POST',
          headers: { ...auth(ctx), 'content-type': action.type },
          body: action.bytes
        }
      )
    ).body;
  } catch (e) {
    // Nothing is changed by an upload whose answer was lost: at most an asset no document names yet.
    throw asDraftError(e, false);
  }
  const ref = readPath(reply, 'document._id');
  if (!isSanityAssetRef(ref, action.asset)) throw new DraftError('invalid');
  return ref;
}

/** Run one draft action. */
export async function runDraft(action: DraftAction, ctx: DraftContext): Promise<DraftPayload> {
  for (const f of ctx.fields) if (!isDocumentPath(f.path)) throw new DraftError('invalid');
  if (action.kind === 'list') return { kind: 'list', ...(await list(ctx)) };
  if (!isSanityDocumentId(action.id)) throw new DraftError('invalid');
  const id = action.id;
  const draft = draftIdOf(id);
  const reread = async (): Promise<DraftPayload> => {
    // What was sent is done: the document is read again to show it, and a read that fails shows it as unknown.
    try {
      const pair = await readPair(ctx.settle ? { ...ctx, transport: ctx.settle() } : ctx, id);
      // Its only version discarded: the document is gone, which is no failure to read it. After any other change, a
      // document with no version is one changed again meanwhile, shown as not read.
      if (!pair.published && !pair.draft)
        return action.kind === 'discard' ? { kind: 'committed', document: null, gone: true } : { kind: 'committed', document: null };
      return { kind: 'committed', document: shown(ctx, id, pair) };
    } catch {
      return { kind: 'committed', document: null };
    }
  };
  switch (action.kind) {
    case 'read': {
      const pair = await readPair(ctx, id);
      if (!pair.published && !pair.draft) throw new DraftError('missing');
      return { kind: 'read', document: shown(ctx, id, pair) };
    }
    case 'history':
      return { kind: 'history', rows: await history(ctx, id) };
    case 'revision':
      if (!isRevision(action.revision)) throw new DraftError('invalid');
      return { kind: 'revision', ...(await revisionDetails(ctx, id, action.variant, action.revision)) };
    case 'upload':
      return { kind: 'uploaded', ref: await upload(ctx, action) };
    case 'save': {
      const pair = await guardedPair(ctx, id, action.base);
      if (pair.draft) {
        const patch = detailsPatch(pair.draft, ctx.fields, action.values);
        if (!patch) return { kind: 'committed', document: shown(ctx, id, pair) };
        await send(ctx, 'mutate', { mutations: [{ patch: { id: draft, ifRevisionID: pair.draft._rev, ...patch } }] });
        return reread();
      }
      if (!pair.published) throw new DraftError('missing');
      const patch = detailsPatch(pair.published, ctx.fields, action.values);
      if (!patch) return { kind: 'committed', document: shown(ctx, id, pair) };
      // The draft is made on Sanity from the published copy as the author was shown it, or not at all: one made
      // meanwhile (in Sanity Studio), or a published copy changed since, refuses the whole transaction.
      await send(ctx, 'actions', {
        actions: [
          {
            actionType: 'sanity.action.document.version.create',
            publishedId: id,
            baseId: id,
            versionId: draft,
            ifBaseRevisionId: pair.published._rev
          },
          { actionType: 'sanity.action.document.edit', publishedId: id, versionId: draft, patch }
        ]
      });
      return reread();
    }
    case 'publish': {
      const pair = await guardedPair(ctx, id, action.base);
      if (!pair.draft) throw new DraftError('missing');
      const { details, locked } = detailsOf(pair.draft, ctx.fields);
      const errors = publishProblems(ctx.fields, details);
      for (const key of locked) {
        const f = ctx.fields.find((x) => x.key === key)!;
        if (f.required && !errors.some((e) => e.key === key))
          errors.push({ key, message: `${f.label} holds what SiteOrigin Builder cannot check here. Publish it from Sanity Studio.` });
      }
      if (errors.length) throw new DraftError('incomplete', errors);
      if (pair.published)
        await send(ctx, 'actions', {
          actions: [
            {
              actionType: 'sanity.action.document.publish',
              publishedId: id,
              versionId: draft,
              ifVersionRevisionId: pair.draft._rev,
              ifPublishedRevisionId: pair.published._rev
            }
          ]
        });
      // Never published: made from the draft as it was read, only while there is still no published copy (`create`
      // refuses one), and the draft goes only if it is still the one read.
      else
        await send(ctx, 'mutate', {
          mutations: [{ create: publishedCopy(pair.draft, id) }, { delete: { id: draft, ifRevisionID: pair.draft._rev } }]
        });
      return reread();
    }
    case 'discard': {
      const pair = await guardedPair(ctx, id, action.base);
      if (!pair.draft) throw new DraftError('missing');
      // Discarding changes to a published document never deletes the document: only while its published copy is
      // still the one read (unpublished meanwhile, the draft would be its last copy) is the draft deleted. The guard
      // changes nothing, as Sanity Studio guards a published copy when it publishes.
      await send(ctx, 'mutate', {
        mutations: [
          ...(pair.published ? [{ patch: { id, ifRevisionID: pair.published._rev, unset: [REVISION_LOCK] } }] : []),
          { delete: { id: draft, ifRevisionID: pair.draft._rev } }
        ]
      });
      return reread();
    }
    case 'unpublish': {
      const pair = await guardedPair(ctx, id, action.base);
      if (!pair.published) throw new DraftError('missing');
      if (pair.draft)
        // The draft stays as it is, the only copy left: only while it is still the one read is the published copy taken away.
        await send(ctx, 'mutate', {
          mutations: [
            { patch: { id: draft, ifRevisionID: pair.draft._rev, unset: [REVISION_LOCK] } },
            { delete: { id, ifRevisionID: pair.published._rev } }
          ]
        });
      else
        await send(ctx, 'actions', {
          actions: [
            {
              actionType: 'sanity.action.document.version.create',
              publishedId: id,
              baseId: id,
              versionId: draft,
              ifBaseRevisionId: pair.published._rev
            },
            { actionType: 'sanity.action.document.unpublish', publishedId: id, versionId: draft }
          ]
        });
      return reread();
    }
  }
}

/**
 * One draft request, as the worker answers it: signed in with its one secret, at the project's API alone. Whatever
 * fails, the answer is a fixed reason; nothing the server said is in it.
 */
export async function runDraftRequest(
  req: DraftRequest,
  deps: { fetch?: Fetch; env?: AdapterEnv; signal?: AbortSignal; rereadMs?: number } = {}
): Promise<DraftReply> {
  const fail = (e: unknown): DraftReply => {
    const d = asDraftError(e, false);
    return { id: req.id, ok: false, code: d.code, ...(d.errors ? { errors: d.errors } : {}) };
  };
  try {
    const tokens = Object.values(req.secrets ?? {});
    if (tokens.length !== 1 || typeof tokens[0] !== 'string' || !Array.isArray(req.fields) || typeof req.titlePath !== 'string')
      return { id: req.id, ok: false, code: 'invalid' };
    const env = deps.env ?? {};
    const origin = new URL(sanityDraftOrigin(req.config, env)).origin;
    const signal = deps.signal ?? new AbortController().signal;
    const transport = createTransport(origin, signal, deps.fetch);
    const draft = await runDraft(req.action, {
      config: req.config,
      token: tokens[0],
      fields: req.fields,
      titlePath: req.titlePath,
      transport,
      settle: () => createTransport(origin, AbortSignal.any([signal, AbortSignal.timeout(deps.rereadMs ?? SETTLE_MS)]), deps.fetch),
      env
    });
    return { id: req.id, ok: true, draft };
  } catch (e) {
    return fail(e);
  }
}
