/**
 * One sync, as the sync worker runs it: read every record of the source with its kind's reader, check each, and fetch
 * the pictures of the records that changed since they were last synced, each written to the spool the main process
 * named as it arrives (or, with none, sent in the reply). The records are all or nothing: a reader that fails part way
 * or a record that cannot be an entry fails the whole sync, so no entry is ever drafted for a record that was only not
 * read. A picture that will not load for a reason of its own is left out and named in the reply (#5636), unless no
 * picture's host answered and one could not be reached: the network is down. Kept apart from the process so it can be
 * tested.
 */
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { SourceReply } from '@shared/api';
import type { SourceMapping } from '@shared/types';
import { missingColumn, type SourceTable } from '@shared/csv-source';
import type { FeedChoice } from '@shared/feed-source';
import type { SafeFetch } from '../safe-fetch';
import { redactSecrets } from './redact';
import { effectiveMapping, graphqlReadProblem, holdsSecretValue } from '@shared/sources';
import { isArticleAddress } from '@shared/source-links';
import { fillSecrets, fillSecretsJson } from '@shared/source-paths';
import { recordHash, slugIsStem } from './hash';
import { AdapterError, PictureError, type AdapterEnv, type SourceAdapter } from './registry';
import { createTransport, NotModified, type Fetch, type Validators } from './transport';
import { mappingFieldsProblem, mapRecord, MappingError, missingTermsDetail, MissingTermsError, shapeConverted } from './mapping';
import { ConverterError, converterProblems, readsItsOwnWay, runConverter } from './converter';
import { replyPreview } from './reply-preview';
import { contentfulRichText, htmlRichText, markdownRichText, portableText, strapiBlocks, type LinkRead } from './richtext';
import {
  DROPPED_LINK_RECORDS,
  imageAddressProblem,
  imageKey,
  isUnreadableImage,
  NOT_WEB_ADDRESS,
  UNREADABLE_ADDRESS,
  loopbackOrigin,
  MAX_DETAIL,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_BYTES,
  MAX_RECORDS,
  MAX_RECORDS_BYTES,
  SAMPLE_SIZE,
  spoolFile,
  recordImages,
  recordProblem,
  namesPathSignedHost,
  withoutSignedUrls,
  withoutTextSignatures,
  type DroppedLinks,
  type StruckText,
  fitRecordText,
  type NormalizedRecord,
  type SourceImage,
  type StoppedOn,
  type SyncFailure,
  type SyncImage,
  type SyncReply,
  type SyncRequest
} from './protocol';

/**
 * A picture's type and bytes, fetched from its address (see fetch-image.ts): with a `sink`, its bytes are handed to it
 * piece by piece as they arrive, and only their count comes back. `own` is the origin of a source on this computer
 * (loopbackOrigin), whose own pictures it reads there.
 */
export type ImageFetcher = (
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  check: (url: string) => string | null,
  sink?: (chunk: Uint8Array) => Promise<void>,
  own?: string
) => Promise<{ mime: string; bytes?: Uint8Array; size?: number }>;

/** A new file of a sync's spool, for the picture at `index` of the reply: never one already there (a link put in its place, say). */
const openSpoolFile = (spool: string, index: number): Promise<FileHandle> => fs.open(join(spool, spoolFile(index)), 'wx', 0o600);

/** Why a picture fetched into a spool is not there: its file could not be made, written or closed. */
const KEEP_FAILED = 'a picture could not be kept while it was fetched';

/** Write all of `chunk` at the end of what `file` holds so far. */
async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  for (let at = 0; at < chunk.byteLength;) at += (await file.write(chunk, at, chunk.byteLength - at)).bytesWritten;
}

export interface RunDeps {
  adapters: Readonly<Record<string, SourceAdapter>>;
  fetchImage: ImageFetcher;
  /**
   * Why a picture's host is not one a sync fetches from (it resolves to this computer), checked by a sample; `own` as
   * the fetcher's.
   */
  checkHost?: (url: string, own?: string) => Promise<string | null>;
  signal?: AbortSignal;
  /** How a source's server is asked: the platform's fetch, or a test's. */
  fetch?: Fetch;
  /** How a kind that signs in with nothing reads the web (a sheet's file, #4556): safe-fetch, or a test's. */
  safeFetch?: SafeFetch;
  env?: AdapterEnv;
}

/**
 * A converter's request (fetchAll's), made at the source's own server with the source's own headers. A source only
 * reads, so a converter asks with GET; a GraphQL source's may also POST a query, one that only reads.
 */
function converterRequest(init: Record<string, unknown>, secrets: Readonly<Record<string, string>>, adapter: string) {
  const fill = (v: unknown, json = false) => {
    if (typeof v !== 'string') throw new ConverterError('a request’s headers, query and body are text');
    const r = json ? fillSecretsJson(v, secrets) : fillSecrets(v, secrets);
    if (r.missing !== null) throw new ConverterError(`no secret called ${r.missing} is named by the source’s settings`);
    return r.text;
  };
  const map = (m: unknown) =>
    m && typeof m === 'object' && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k, fill(v)])) : {};
  const method =
    init.method === undefined ? 'GET' : init.method === 'GET' || (init.method === 'POST' && adapter === 'graphql') ? init.method : null;
  if (!method)
    throw new ConverterError(
      adapter === 'graphql'
        ? 'a converter only reads: it asks with GET, or POSTs a GraphQL query'
        : 'a converter only reads: it asks with GET'
    );
  if (method === 'GET' && init.body !== undefined) throw new ConverterError('a GET request sends nothing');
  let body: string | undefined;
  if (method === 'POST') {
    const sent =
      typeof init.body === 'string'
        ? (() => {
            try {
              return JSON.parse(init.body as string) as unknown;
            } catch {
              return undefined;
            }
          })()
        : init.body;
    const query = (sent as { query?: unknown } | undefined)?.query;
    // Checked as it is sent: a secret filled into a query could change what it asks.
    if (typeof query === 'string' && query.includes('${'))
      throw new ConverterError('its request names a secret in its GraphQL query: send it in a header or a variable instead');
    const problem = graphqlReadProblem(query);
    if (problem) throw new ConverterError(`its request ${problem.replace(/^its /, 'has a ')}`);
    body = fill(JSON.stringify(sent), true);
  }
  return { method, headers: map(init.headers), query: map(init.query), body } as const;
}

/** The pictures the library takes from a sync, by type. */
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif'
};

/** An address as a server reads it, as well as written: decoded, and its query's names and values as a form reads them. */
function addressViews(url: string): string {
  const out = [url];
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  // Each escape on its own too, so one that is no text (%FF) never keeps the others from being read.
  const bytewise = (s: string) => s.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  out.push(decode(url), bytewise(url));
  try {
    const u = new URL(url);
    out.push(u.href, decode(u.pathname), decode(u.hash), bytewise(u.pathname), bytewise(u.hash));
    for (const [k, v] of u.searchParams) out.push(k, v);
  } catch {
    // Not an address: checked as written.
  }
  return out.join('\n');
}

/** The most a record shown as the source sent it may be; a larger one is said, not shown. */
const MAX_SAMPLE_BYTES = 200_000;

/** The deepest a record shown as the source sent it may be nested: the app's own bridge refuses far less than JSON does. */
const MAX_SAMPLE_DEPTH = 100;
const TOO_DEEP = '(Nested too deeply to show here.)';

/** `v` with every branch nested past MAX_SAMPLE_DEPTH said rather than kept: what is near the top stays as it was. */
function clipDepth(v: unknown, depth = 0): unknown {
  if (!v || typeof v !== 'object') return v;
  if (depth >= MAX_SAMPLE_DEPTH) return TOO_DEEP;
  if (Array.isArray(v)) return v.map((x) => clipDepth(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clipDepth(x, depth + 1)]));
}

/**
 * A record as a sample shows it: as the source sent it, or a note of its size when it is too large to show, with any
 * branch nested too deeply to reach the editor said in its place. Its size is checked first, so a wide record is never
 * walked.
 */
function sampleView(item: unknown): unknown {
  const text = JSON.stringify(item ?? null);
  const bytes = Buffer.byteLength(text);
  return bytes <= MAX_SAMPLE_BYTES
    ? clipDepth(JSON.parse(text) as unknown)
    : `(This record is ${Math.round(bytes / 1000)} KB, too large to show here.)`;
}

/** Every text in `records`, each as an address read from it would be (helpers.image): trimmed, and "//" given https:. */
function textsOf(records: unknown): Set<string> {
  const out = new Set<string>();
  // As deep as the records go, without the stack: a reply nested past any depth still names what it names.
  const todo: unknown[] = [records];
  while (todo.length) {
    const v = todo.pop();
    if (typeof v === 'string') {
      const t = v.trim();
      out.add(t);
      if (t.startsWith('//')) out.add(`https:${t}`);
    } else if (v && typeof v === 'object') for (const x of Array.isArray(v) ? v : Object.values(v)) todo.push(x);
  }
  return out;
}

/** A row of a sheet's cells without its blank ones: a cell left empty is a value not given (#4556). */
function withoutBlankCells(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.entries(item).filter(([, v]) => !(typeof v === 'string' && !v.trim())));
}

export async function runSync(req: SyncRequest, deps: RunDeps): Promise<SyncReply> {
  const secrets = Object.values(req.secrets ?? {});
  /**
   * The records the source sent, once a sample has read them: a sample that fails after the source answered still
   * shows the first few as they were sent, so the mapping or converter that refused them can be written against them.
   */
  let fetched: unknown[] | undefined;
  /**
   * Where among them the record is that a mapping refused, when the failure names one (#6232): shown with the first few,
   * so a record past them is seen as well as named. Only a mapping's: a converter's records are not those sent.
   */
  let stoppedAt: number | undefined;
  const fetchedView = (): { raw?: unknown[]; stoppedOn?: StoppedOn } => {
    if (req.mode !== 'sample' || !fetched) return {};
    const out: { raw?: unknown[]; stoppedOn?: StoppedOn } = {};
    // Each on its own: a record among the first few that cannot be shown never costs the one refused its place.
    try {
      out.raw = fetched.slice(0, SAMPLE_SIZE).map(sampleView);
    } catch {
      // Not shown.
    }
    if (stoppedAt !== undefined && stoppedAt < fetched.length)
      try {
        out.stoppedOn = { index: stoppedAt, record: sampleView(fetched[stoppedAt]) };
      } catch {
        // Not shown.
      }
    return out;
  };
  /** The table a sheet's records were read from (#4556), which a sample shows, whether or not they make entries. */
  let table: SourceTable | undefined;
  /** The feeds a website's page names (#4557), which a sample shows so another can be chosen. */
  let feedChoice: FeedChoice | undefined;
  const tableView = (): { table?: SourceTable; feeds?: FeedChoice } =>
    req.mode === 'sample' ? { ...(table ? { table } : {}), ...(feedChoice ? { feeds: feedChoice } : {}) } : {};
  const failed = (code: SyncFailure, detail?: string, more: { reply?: SourceReply } = {}): SyncReply => ({
    id: req.id,
    ok: false,
    code,
    // Taken out before it is cut short, so no part of a secret is left at the cut.
    // A picture's signed address too (#5364), whole, before a cut could leave half of it.
    ...(detail ? { detail: redactSecrets(withoutSignedUrls(detail), secrets).slice(0, MAX_DETAIL) } : {}),
    ...fetchedView(),
    ...tableView(),
    ...more
  });
  /**
   * A REST or GraphQL reply with no list of records where the settings say, shortened, for a sample to show (#3048):
   * where the records are is then told from the reply itself. Its secrets are taken out in the main process.
   */
  const replyView = (e: AdapterError): { reply?: SourceReply } => {
    if (req.mode !== 'sample' || fetched || e.reply === undefined || (req.adapter !== 'rest' && req.adapter !== 'graphql')) return {};
    try {
      return { reply: replyPreview(e.reply) };
    } catch {
      return {};
    }
  };
  // Only a read: a request of another kind (a draft's change, #4651) is never taken for a sync.
  if (req.mode !== undefined && req.mode !== 'sync' && req.mode !== 'sample' && req.mode !== 'inspect') return failed('failed');
  const signal = deps.signal ?? new AbortController().signal;
  const adapter = Object.hasOwn(deps.adapters, req.adapter) ? deps.adapters[req.adapter] : undefined;
  if (!adapter) return failed('adapter-unavailable');
  const given = Object.freeze({ ...req.secrets });
  const fields = req.fields ?? {};
  let records: NormalizedRecord[];
  let raw: unknown[] | undefined;
  /**
   * The records the source sent, when only their own pictures' addresses may be fetched (imagesFromRecords): an address
   * must be one of their texts whole, as helpers.image reads it (textsOf, made once a picture is wanted).
   */
  let sent: unknown[] | null = null;
  let texts: Set<string> | null = null;
  /** The source's origin when its settings put it on this computer: its own pictures are read there (#3059). */
  let own: string | undefined;
  // The links in records' text that keep only their words, said beside the records (never in them: a record is what
  // its entry is, and what it is hashed by).
  const dropped: DroppedLinks = { count: 0, records: 0, first: [] };
  // The records whose text had a passage struck through (#6241), said beside them as dropped links are.
  const struck: StruckText = { records: 0, first: [] };
  /**
   * Whether this sync is one a `304` can answer (#4558): a kind read with one GET request, by its mapping (a converter
   * may ask more of the source), and the validators it was sent with. `replied`: its reply's, to send on the next.
   */
  const conditional =
    (req.mode ?? 'sync') === 'sync' && typeof req.converter !== 'string' && !adapter.read && !!adapter.conditional?.(req.config);
  let replied: Validators | undefined;
  try {
    // A reader that puts its records in shape itself has no records as sent to show.
    if (adapter.read && req.mode === 'inspect') return failed('adapter-unavailable');
    if (adapter.read) records = await adapter.read(req.config, given, signal);
    else {
      if (!adapter.items || !adapter.origin) return failed('adapter-unavailable');
      const origin = adapter.origin(req.config, deps.env ?? {});
      own = loopbackOrigin(origin) ?? undefined;
      const transport = createTransport(origin, signal, deps.fetch, conditional ? req.conditional : undefined);
      const headers = () => adapter.headers?.(req.config, given) ?? {};
      const context = () => ({
        config: req.config,
        secrets: given,
        signal,
        transport,
        env: deps.env ?? {},
        ...(deps.safeFetch ? { safeFetch: deps.safeFetch } : {}),
        table: (t: SourceTable) => void (table = t),
        feeds: (c: FeedChoice) => void (feedChoice = c)
      });
      // What a converter is given never holds a secret the source was sent (a server echoing its token): a converter
      // could change it past knowing, then write it out.
      const echoed = (v: unknown) => holdsSecretValue(JSON.stringify(v ?? null), secrets);
      const ECHO = 'the source sent back one of the secrets it was sent, which a converter is never given';
      // Given the mapping it is read for, a kind reads what that mapping asks of it (a Notion page's text, #5368).
      const items = async (mapping?: SourceMapping) => {
        const read = await adapter.items!({ ...context(), ...(mapping ? { mapping } : {}) });
        if (typeof req.converter === 'string' && echoed(read)) throw new AdapterError('invalid', ECHO);
        return read;
      };
      // The records as the kind of source reads them, put in no shape: its mapping and converter are what is being
      // written, so neither may stand between the source and what the assistant reads.
      if (req.mode === 'inspect') {
        const read = await adapter.items(context());
        if (!Array.isArray(read)) return failed('invalid', 'the reader gave no list of records');
        if (read.length > MAX_RECORDS) return failed('too-large', `it has more than ${MAX_RECORDS} records`);
        try {
          return { id: req.id, ok: true, records: [], images: [], raw: read.slice(0, SAMPLE_SIZE).map(sampleView), total: read.length };
        } catch {
          return failed('invalid', 'a record cannot be read');
        }
      }
      let read: unknown[];
      let shaped: unknown;
      if (typeof req.converter === 'string') {
        // A kind that reads its own records gives a converter every row it read: one that reads some of its own instead
        // (fetchAll) could give none, and every entry would read as removed.
        // One that can't be read is said as such when it is run.
        if (adapter.ownFetch && !converterProblems(req.converter).length && readsItsOwnWay(req.converter))
          return failed('converter', 'a converter of this kind of source converts the records it is given: take out its fetchAll');
        // What a converter reads as text is no record's own page, so its relative links have nowhere to be read from.
        // A field's text loses the places in it as the record is put in shape.
        const links: LinkRead = { dropped: 0, places: true };
        const out = await runConverter(
          req.converter,
          {
            richText: (kind, text) =>
              kind === 'contentful'
                ? contentfulRichText(JSON.parse(text), links)
                : kind === 'portabletext'
                  ? portableText(JSON.parse(text), links)
                  : kind === 'strapi-blocks'
                    ? strapiBlocks(JSON.parse(text), links)
                    : kind === 'html'
                      ? htmlRichText(text, links)
                      : markdownRichText(text, links),
            fetchJson: async (url, init) => {
              // A kind that reads its records itself has no server a converter may ask.
              if (adapter.ownFetch)
                throw new ConverterError('a converter of this kind of source converts the records it is given and asks for no more');
              const r = converterRequest(init as Record<string, unknown>, given, req.adapter);
              let u: URL;
              try {
                u = new URL(String(url), transport.origin);
              } catch {
                throw new ConverterError('a request’s address cannot be read');
              }
              for (const [k, v] of Object.entries(r.query)) u.searchParams.set(k, v);
              // A GraphQL query is posted to the source's own address for queries, and nowhere else on its server.
              if (
                r.method === 'POST' &&
                `${u.origin}${u.pathname}` !==
                  (() => {
                    const c = new URL(req.config.url ?? '');
                    return `${c.origin}${c.pathname}`;
                  })()
              )
                throw new ConverterError('a converter posts a GraphQL query only to the source’s own address');
              let reply: unknown;
              try {
                reply = (
                  await transport.json(u.href, {
                    method: r.method,
                    headers: { ...headers(), ...r.headers },
                    ...(r.body !== undefined ? { body: r.body } : {})
                  })
                ).body;
              } catch (e) {
                throw new ConverterError(
                  e instanceof AdapterError ? (e.detail ?? 'the source could not be asked') : 'the source could not be asked'
                );
              }
              if (echoed(reply)) throw new ConverterError(ECHO);
              return reply;
            }
          },
          items,
          { onInput: (input) => void (Array.isArray(input) && (fetched = input)) }
        );
        read = out.items;
        if (!Array.isArray(out.records)) return failed('converter', 'its convert gave no list of records');
        shaped = out.records.map((r) => shapeConverted(r, fields));
        dropped.count = links.dropped;
      } else {
        const mapping = effectiveMapping(req.adapter, req.mapping);
        // Said before anything is read, so a source with no records yet never makes a mapping look right.
        const wrong = mappingFieldsProblem(mapping, fields, req.taxonomies ?? {});
        if (wrong) return failed('invalid', wrong);
        read = await items(mapping);
        // A sheet's mapping reads its columns by name: one it doesn't have is said before any row is read without it.
        const absent = table ? missingColumn(table, req.mapping, mapping) : null;
        if (absent !== null) {
          if (Array.isArray(read)) fetched = read;
          return failed('invalid', `the sheet has no column ${absent.slice(0, 80)}, which its mapping reads`);
        }
        if (conditional) replied = transport.validators();
        if (Array.isArray(read)) fetched = read;
        try {
          shaped = read.map((item, i) => {
            // A page address that holds a secret the source was sent (a server echoing its token into its links), in
            // any way it can be spelled, is never read from: its query would ride along into the entry's links.
            stoppedAt = i;
            const page = adapter.pageOf?.(item);
            const links: LinkRead = { base: page && !holdsSecretValue(addressViews(page), secrets) ? page : undefined, dropped: 0 };
            const r = mapRecord(
              adapter.blankCells ? withoutBlankCells(item) : item,
              mapping,
              fields,
              i,
              links,
              req.taxonomies ?? {},
              adapter.omitsFalse === true,
              req.mapping ?? {}
            );
            // Where links to it go, for the day its collection is detached (#6187).
            if (isArticleAddress(links.base)) r.address = links.base;
            if (links.dropped) {
              dropped.count += links.dropped;
              if (dropped.records++ < DROPPED_LINK_RECORDS) dropped.first.push(i);
            }
            if (links.struck && struck.records++ < DROPPED_LINK_RECORDS) struck.first.push(i);
            return r;
          });
          stoppedAt = undefined;
        } catch (e) {
          // Only a mapping's own refusal of the record it was reading names that record: terms a grouping lacks are said
          // for every record that names one.
          if (!(e instanceof MappingError) || e instanceof MissingTermsError) stoppedAt = undefined;
          // Every term the records name that a grouping lacks is said at once, so they are all added in one go.
          // Made to fit as it will be said, with the secrets in it taken out (each time they are, here and again by the
          // app, each pass cut to the limit), so it is never cut.
          const measure = (t: string) => {
            const once = redactSecrets(t, secrets);
            return Math.max(once.length, redactSecrets(once, secrets).length);
          };
          if (e instanceof MissingTermsError)
            return failed('invalid', missingTermsDetail(read, mapping, req.taxonomies ?? {}, { measure }));
          throw e;
        }
      }
      records = shaped as NormalizedRecord[];
      if (req.mode === 'sample') raw = read.slice(0, SAMPLE_SIZE);
      if (req.imagesFromRecords && typeof req.converter === 'string') sent = read;
    }
  } catch (e) {
    // The source has what the last sync read: nothing to put in shape, and no picture to fetch.
    if (e instanceof NotModified && conditional && req.conditional)
      return { id: req.id, ok: true, records: [], images: [], notModified: true };
    // What a reader throws is never passed on as it is: it may hold what the server echoed back.
    if (e instanceof ConverterError) return failed('converter', e.message);
    if (e instanceof MappingError) return failed('invalid', e.message);
    return e instanceof AdapterError ? failed(e.code, e.detail, replyView(e)) : failed('failed');
  }
  if (!Array.isArray(records)) return failed('invalid', 'the reader gave no list of records');
  if (records.length > MAX_RECORDS) return failed('too-large', `it has more than ${MAX_RECORDS} records`);
  // An address Airtable signs anew on every read is no record's ID (#5365): its stand-in would be every such record's.
  const signedId = records.findIndex((r) => typeof r?.externalId === 'string' && namesPathSignedHost(r.externalId));
  // A mapping's records are those sent, one for one: the record refused is the one the source sent at that place.
  const mapped = typeof req.converter !== 'string';
  if (signedId >= 0) {
    if (mapped) stoppedAt = signedId;
    return failed(
      'invalid',
      `record ${signedId + 1}’s ID names Airtable’s attachment host, whose addresses Airtable signs anew on every read: read its ID from where the record keeps it, such as id`
    );
  }
  try {
    // No signed address in what an entry says (#5364), its ID included: only its pictures are fetched from one, and
    // keep it. Checked as it is then, so two records whose IDs differed only in a signature are two with one ID.
    records = records.map(withoutTextSignatures);
  } catch {
    return failed('invalid', 'a record cannot be read');
  }
  const ids = new Set<string>();
  for (const [i, r] of records.entries()) {
    const problem = recordProblem(r, fields);
    if (problem) {
      if (mapped) stoppedAt = i;
      return failed('invalid', records.length > 1 ? `${problem} (record ${i + 1})` : problem);
    }
    if (ids.has(r.externalId)) return failed('invalid', 'two records have the same ID');
    ids.add(r.externalId);
  }
  // A record's text longer than an entry holds is cut here, before anything is hashed or fetched for it (#5577).
  const fit = fitRecordText(records);
  records = fit.records;
  const cutText = fit.cut;
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(records));
  } catch {
    return failed('invalid', 'a record cannot be read');
  }
  if (size > MAX_RECORDS_BYTES) return failed('too-large', 'its records are too large to sync');
  // Never an address that carries a secret (an image host is not the source, and need not see it), nor one on this
  // computer or the local network but a source on this computer's own origin.
  const checkAddress = (url: string) =>
    holdsSecretValue(addressViews(url), secrets) ? 'a picture’s address holds a secret' : imageAddressProblem(url, own);
  /**
   * Why a picture is refused, or null. One known as having no web address (#5656) is never fetched: that its address
   * is none, or none on the web, is why it is left out, while every other refusal (a secret, this computer, a sign-in)
   * stands, whoever named it so.
   */
  const refusal = (img: SourceImage) => {
    const problem = checkAddress(img.url);
    return isUnreadableImage(img) && (problem === UNREADABLE_ADDRESS || problem === NOT_WEB_ADDRESS) ? null : problem;
  };
  // A sample fetches no picture: it shows what a sync would write, and writes nothing. Each picture's address is
  // checked as a sync checks it, so settings whose sync could only fail are said at once.
  if (req.mode === 'sample') {
    const seen = new Set<string>();
    for (const r of records)
      for (const img of recordImages(r, fields)) {
        // One the source names but gives no file for (#5661) has no address to check: a sync leaves it out.
        if (img.unavailable) continue;
        // By identity: an address known as no web address in one place may be a picture to fetch in another.
        if (seen.has(imageKey(img))) continue;
        seen.add(imageKey(img));
        const refused =
          refusal(img) ?? (deps.checkHost && !req.offline && !isUnreadableImage(img) ? await deps.checkHost(img.url, own) : null);
        if (refused) return failed('image', refused);
      }
    try {
      return {
        id: req.id,
        ok: true,
        records,
        images: [],
        raw: (raw ?? []).map(sampleView),
        ...(dropped.count ? { droppedLinks: dropped } : {}),
        ...(cutText ? { cutText } : {}),
        ...(struck.records ? { struckText: struck } : {}),
        ...tableView()
      };
    } catch {
      return failed('invalid', 'a record cannot be read');
    }
  }
  // Only the pictures of records that changed: an unchanged record's are in the library already.
  const wanted = new Map<string, SourceImage>();
  const stem = slugIsStem(req.adapter, req.converter, req.mapping?.slug);
  for (const r of records) {
    if (Object.hasOwn(req.known ?? {}, r.externalId) && req.known[r.externalId] === recordHash(r, stem)) continue;
    for (const img of recordImages(r, fields)) if (!wanted.has(imageKey(img))) wanted.set(imageKey(img), img);
  }
  // With a spool, each picture is written to its file as it arrives and is never held: only its size is sent.
  const spool = req.spool;
  const images: SyncImage[] = [];
  // The pictures left out for a reason of their own (#5636), by identity; the first whose host was not reached, and
  // whether any picture's host answered at all.
  const missing: string[] = [];
  let unreached: AdapterError | undefined;
  let answered = false;
  let total = 0;
  for (const [key, img] of wanted) {
    // A picture the source names but gives no file for (#5661, a Contentful asset not published) is left out as one
    // that will not load is, never fetched: it has no address, and says nothing of whether any host answers.
    if (img.unavailable) {
      missing.push(key);
      continue;
    }
    const refused = refusal(img);
    if (refused) return failed('image', refused);
    if (sent !== null && !(texts ??= textsOf(sent)).has(img.url))
      return failed(
        'image',
        'a picture’s address that no record holds, which its converter made: an AI request syncs only pictures the records name, and Sync now in Content syncs the rest'
      );
    // A broken picture at the source, with no web address to fetch it from (#5656): left out, saying nothing of the
    // network.
    if (isUnreadableImage(img)) {
      missing.push(key);
      continue;
    }
    const max = Math.min(MAX_IMAGE_BYTES, MAX_IMAGES_BYTES - total);
    // The pictures before it, kept or left out, brought all one sync brings.
    if (max <= 0) return failed('too-large', 'its pictures are too large to sync');
    // A picture's own failure leaves it out, as one too large alone does; one too large for the room the pictures
    // before it left, a file that could not be kept, or anything else is the whole sync's.
    const itsOwn = (e: unknown): e is AdapterError =>
      e instanceof PictureError || (e instanceof AdapterError && e.code === 'too-large' && max === MAX_IMAGE_BYTES);
    let got: Awaited<ReturnType<ImageFetcher>> | undefined;
    let file: FileHandle | undefined;
    let open = false;
    let over = false;
    let written = 0;
    const keep = async (chunk: Uint8Array) => {
      // A piece that arrives once the picture was given up on is never written: its place may be the next one's.
      if (over || !file) throw new AdapterError('failed', KEEP_FAILED);
      written += chunk.byteLength;
      if (written > max) throw new AdapterError('too-large', 'its pictures are too large to sync');
      await writeAll(file, chunk).catch(() => {
        throw new AdapterError('failed', KEEP_FAILED);
      });
    };
    /** Leave the picture out: the file this sync made for it goes, so the next is kept in its place. */
    const leaveOut = async (): Promise<boolean> => {
      try {
        if (file) await fs.unlink(join(spool!, spoolFile(images.length)));
      } catch {
        return false;
      }
      missing.push(key);
      return true;
    };
    let lost: { e: unknown } | undefined;
    try {
      if (spool !== undefined) {
        file = await openSpoolFile(spool, images.length).catch(() => {
          throw new AdapterError('failed', KEEP_FAILED);
        });
        open = true;
      }
      got = await deps.fetchImage(img.url, max, signal, checkAddress, file ? keep : undefined, own);
      // A fetcher that answers with the bytes all at once has them written as one piece.
      if (file && got.bytes) await keep(got.bytes);
      // Closed before it is said to be there: a write the system reports only on closing fails the sync too.
      if (file) {
        open = false;
        await file.close().catch(() => {
          throw new AdapterError('failed', KEEP_FAILED);
        });
      }
    } catch (e) {
      lost = { e };
    } finally {
      over = true;
      // Once any write still under way is done: a handle's close waits for it.
      if (open) await file?.close().catch(() => undefined);
    }
    if (lost) {
      const { e } = lost;
      if (signal.aborted || !itsOwn(e))
        return failed(e instanceof AdapterError ? e.code : 'image', e instanceof AdapterError ? e.detail : undefined);
      if (!(await leaveOut())) return failed('failed', KEEP_FAILED);
      // What came across of it before it was given up on counts against what one sync brings, as a kept one does.
      total += written;
      if (e instanceof PictureError && e.network) unreached ??= e;
      else answered = true;
      continue;
    }
    const size = spool !== undefined ? written : got!.bytes?.byteLength;
    if (size === undefined) return failed('image');
    const mime = got!.mime.split(';')[0].trim().toLowerCase();
    const ext = Object.hasOwn(IMAGE_EXTENSIONS, mime) ? IMAGE_EXTENSIONS[mime] : undefined;
    total += size;
    answered = true;
    // A file that is no picture a sync takes (an SVG, a HEIC) is that picture's, left out as one that will not load.
    if (!ext) {
      if (!(await leaveOut())) return failed('failed', KEEP_FAILED);
      continue;
    }
    if (size > MAX_IMAGE_BYTES || total > MAX_IMAGES_BYTES) return failed('too-large', 'its pictures are too large to sync');
    images.push(spool !== undefined ? { key, mime, ext, size } : { key, mime, ext, size, bytes: got!.bytes });
  }
  // No picture's host answered, and one could not be reached: the network is down, and the sync fails as it did. One
  // that answered, if only to say a picture is not there, says it is up.
  if (!answered && unreached) return failed(unreached.code, unreached.detail);
  return {
    id: req.id,
    ok: true,
    records,
    images,
    ...(dropped.count ? { droppedLinks: dropped } : {}),
    ...(cutText ? { cutText } : {}),
    ...(struck.records ? { struckText: struck } : {}),
    ...(missing.length ? { missingImages: missing } : {}),
    ...(replied ? { validators: replied } : {})
  };
}
