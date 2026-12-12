/**
 * Recording a connected source's replies for the import corpus (#5607): the app's own sync of a live source (a test
 * account, or a local install such as Ghost's), every request it makes and every reply it gets kept, then written as a
 * set of replies the replay serves (#5606, tests/unit/helpers/import-replay.ts), made safe to commit first (scrub.ts).
 * `record.ts` runs it by hand; no test suite ever runs that, and a test records a stand-in on this computer instead.
 *
 * Each capture is one sync: the first (`baseline`) of a new project, and each after it of the project the baseline
 * made, as the harness syncs them, after the source was changed to show what the capture is for (one record changed
 * for `changed`, a record deleted for `deleted`, and so on). Every request is kept as the sync made it: through the
 * transport (a JSON API, each redirect a request of its own) and through safe-fetch (a feed, a sheet, a picture, its
 * redirects ending at the address it was read from), in the order they were asked.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EntryDoc, ProjectState } from '@shared/types';
import type { SourceSyncResult } from '@shared/api';
import { createSyncRunner } from '../../src/main/sources/client';
import { createFetchImage, SYNC_PICTURES } from '../../src/main/sources/fetch-image';
import type { RunDeps } from '../../src/main/sources/run';
import { readSecretNames, syncSource, type SyncDeps } from '../../src/main/sources/sync';
import type { Fetch } from '../../src/main/sources/transport';
import type { SafeFetch } from '../../src/main/safe-fetch';
import { sniff } from '../../src/main/safe-fetch/body';
import { isTextType, textOf, type Scrubber } from './scrub';
import {
  COLLECTION,
  importImage,
  inProcessWorker,
  plainSession,
  secretStore,
  SOURCE,
  sourceProject,
  type SourceSettings
} from './sync-rig';

/** A request the sync made and what it was answered, as it was, before anything is scrubbed. */
export interface Heard {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  status: number;
  responseHeaders: Record<string, string>;
  bytes: Buffer;
}

/**
 * The headers of a reply a reader reads (transport.ts, the adapters, safe-fetch): the rest (its framing, cookies, a
 * server's own) are left out. A reader that comes to read another adds it here.
 */
const KEPT_RESPONSE_HEADERS = new Set([
  'content-type',
  'location',
  'link',
  'etag',
  'last-modified',
  'retry-after',
  'x-wp-total',
  'x-wp-totalpages',
  'total',
  'per-page'
]);

/** A request header that names the version of an API a request is read as (Accept-Version, Notion-Version): kept, so the set says it. */
const VERSION_HEADER = /version/i;

const lower = (h: Record<string, string> | Headers | undefined): Record<string, string> =>
  Object.fromEntries([...(h instanceof Headers ? h.entries() : Object.entries(h ?? {}))].map(([k, v]) => [k.toLowerCase(), String(v)]));

const bodyText = (b: unknown): string | undefined =>
  b === undefined || b === null
    ? undefined
    : typeof b === 'string'
      ? b
      : b instanceof Uint8Array
        ? Buffer.from(b).toString('utf8')
        : String(b);

const withoutFragment = (u: string) => (u.includes('#') ? u.slice(0, u.indexOf('#')) : u);

/** Statuses a reply has no body with. */
const NO_BODY = new Set([101, 204, 205, 304]);

/**
 * A log of what a sync asks, in the order it asked: each request has its place when it is made, and its reply when it
 * comes. `fetch` and `safeFetch` wrap the network a sync reads through, reading every reply whole and handing the sync
 * the same.
 */
function recordingNetwork(net: { fetch: Fetch; safeFetch: SafeFetch }) {
  /** Each request's place, and what it heard: a fetch whose redirects are kept as one heard two. */
  let heard: Heard[][] = [];
  const take = () => {
    const out = heard.flat();
    heard = [];
    return out;
  };

  const fetch: Fetch = async (url, init) => {
    const at = heard.push([]) - 1;
    const log = heard;
    const res = await net.fetch(url, init);
    const bytes = NO_BODY.has(res.status) ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
    const method = init.method === 'POST' ? 'POST' : 'GET';
    log[at] = [
      {
        method,
        url,
        headers: lower(init.headers as Record<string, string>),
        body: bodyText(init.body),
        status: res.status,
        responseHeaders: lower(res.headers),
        bytes
      }
    ];
    return new Response(NO_BODY.has(res.status) ? null : bytes, { status: res.status, statusText: res.statusText, headers: res.headers });
  };

  const safeFetch: SafeFetch = async (url, options) => {
    const at = heard.push([]) - 1;
    const log = heard;
    const chunks: Buffer[] = [];
    const sink = options.sink;
    /** Each address the fetch went to, the first and every redirect's, as safe-fetch checks it before it asks. */
    const hops: string[] = [];
    const checkHop = options.checkHop;
    const got = await net.safeFetch(url, {
      ...options,
      checkHop: (to, from) => {
        const refused = checkHop ? checkHop(to, from) : null;
        if (refused === null) hops.push(withoutFragment(to.href));
        return refused;
      },
      ...(sink
        ? {
            sink: async (chunk: Uint8Array) => {
              chunks.push(Buffer.from(chunk));
              await sink(chunk);
            }
          }
        : {})
    });
    const method = options.post ? 'POST' : 'GET';
    const first = { method, url, headers: lower(options.headers as Record<string, string>), body: bodyText(options.post?.body) } as const;
    /**
     * The requests to the address that answered `last`: the one asked, then each redirect's, each a redirect to the
     * next. Safe-fetch keeps no redirect's own status, so each is written as a 302: the replay follows any the same way.
     */
    const chain = (last: Omit<Heard, 'method' | 'url' | 'headers' | 'body'>): Heard[] => {
      const urls = hops.length ? [...hops] : [withoutFragment(url)];
      if (got.ok && got.url !== urls.at(-1)) urls.push(got.url);
      return urls.map((u, i) => ({
        ...(i ? { method: 'GET' as const, url: u, headers: {} } : { ...first, url }),
        ...(i < urls.length - 1 ? { status: 302, responseHeaders: { location: urls[i + 1] }, bytes: Buffer.alloc(0) } : last)
      }));
    };
    if (!got.ok) {
      // A reply that came, as it came; a fetch that got none (a name not found, a connection refused) has none to keep.
      if (got.status !== undefined)
        log[at] = chain({
          status: got.status,
          responseHeaders: got.retryAfter !== undefined ? { 'retry-after': String(got.retryAfter) } : {},
          bytes: Buffer.alloc(0)
        });
      return got;
    }
    log[at] = chain({
      status: got.status,
      responseHeaders: { 'content-type': got.contentType, ...(got.etag ? { etag: got.etag } : {}) },
      bytes: sink ? Buffer.concat(chunks) : (got.bytes ?? Buffer.alloc(0))
    });
    return got;
  };

  return { fetch, safeFetch, take };
}

/** One capture of a recording: what its sync asked and was answered, and what it did. */
export interface RecordedCapture {
  name: string;
  heard: Heard[];
  result: SourceSyncResult;
  /** The project after it, with what it landed. */
  state: ProjectState;
}

export interface RecordOptions extends SourceSettings {
  /** Each secret the source's settings name (`{ "$secret": "<name>" }`), by its name: what it signs in with. */
  secrets: Readonly<Record<string, string>>;
  /** The syncs to record, by the capture each is written as (`baseline`, `changed`, a variant's), the baseline first. */
  captures: readonly string[];
  /** The network: the platform's fetch and safe-fetch, or a test's. */
  fetch: Fetch;
  safeFetch: SafeFetch;
  checkHost?: RunDeps['checkHost'];
  /** Called before each capture after the baseline, for the source to be changed to show it. */
  before?(capture: string): Promise<void>;
}

/** Each entry of the collection by the external ID of its record. */
export function entriesOf(state: ProjectState): Map<string, EntryDoc> {
  return new Map(Object.values(state.collections[COLLECTION]?.entries ?? {}).map((e) => [String(e.source?.externalId), e]));
}

/**
 * Syncs the source once for each capture, recording each sync. A baseline that fails is no recording, and throws.
 * Later captures may fail: a sync that refuses what it read is what a variant may be for.
 */
export async function recordSource(opts: RecordOptions): Promise<RecordedCapture[]> {
  if (opts.captures[0] !== 'baseline') throw new Error('The first capture is the baseline.');
  // Each a file of the set: a plain name, once.
  for (const c of opts.captures)
    if (!/^[a-z0-9][a-z0-9-]*$/.test(c)) throw new Error(`${c} is no capture's name: use lower-case words and dashes.`);
  if (new Set(opts.captures).size !== opts.captures.length) throw new Error('Each capture is named once.');
  const fail = (m: string) => new Error(m);
  const project = sourceProject(opts, fail);
  const named = readSecretNames(project, project.sources![SOURCE]);
  if ('refused' in named) throw new Error(`The source’s settings name their secrets wrongly: ${named.refused}`);
  const missing = named.names.filter((n) => !opts.secrets[n]);
  if (missing.length) throw new Error(`No value was given for ${missing.join(', ')}, which the source’s settings name.`);
  const net = recordingNetwork(opts);
  const worker = inProcessWorker({
    fetch: net.fetch,
    safeFetch: net.safeFetch,
    fetchImage: createFetchImage(net.safeFetch, { expect: SYNC_PICTURES }),
    ...(opts.checkHost ? { checkHost: opts.checkHost } : {})
  });
  const runner = createSyncRunner(worker.spawn);
  const spoolRoot = mkdtempSync(join(tmpdir(), 'record-spool-'));
  const out: RecordedCapture[] = [];
  try {
    let base = project;
    for (const name of opts.captures) {
      if (out.length) await opts.before?.(name);
      const session = plainSession(out.length ? base : project);
      const deps: SyncDeps = {
        session,
        runner,
        secrets: secretStore(opts.secrets),
        approvals: { approved: async () => true },
        spoolRoot,
        current: () => true,
        importImage
      };
      net.take();
      const result = await syncSource(deps, SOURCE);
      await worker.settled();
      const crash = worker.crashes.splice(0)[0];
      if (crash) throw new Error(`Syncing ${name} crashed the sync`, { cause: crash });
      const heard = net.take();
      if (!out.length) {
        if (!result.ok) throw new Error(`The baseline’s sync failed: ${result.message}`);
        base = session.state;
      }
      out.push({ name, heard, result, state: session.state });
    }
  } finally {
    runner.stop();
    await worker.settled();
    rmSync(spoolRoot, { recursive: true, force: true });
  }
  return out;
}

/** What a capture of a set holds, as the replay reads it. */
interface CaptureFile {
  exchanges: Array<{
    request: {
      method: 'GET' | 'POST';
      origin: string;
      path: string;
      query?: Record<string, string | string[]>;
      headers?: Record<string, string>;
      body?: unknown;
    };
    response: { status: number; headers?: Record<string, string>; body?: string };
  }>;
}

/** The extension a body's file is given by its content type. */
function extensionOf(type: string): string {
  const t = type.toLowerCase();
  if (/json/.test(t)) return 'json';
  if (/(?:rss|atom|xml)/.test(t)) return 'xml';
  if (/html/.test(t)) return 'html';
  if (/csv/.test(t)) return 'csv';
  for (const [k, ext] of [
    ['png', 'png'],
    ['jpeg', 'jpg'],
    ['gif', 'gif'],
    ['webp', 'webp'],
    ['avif', 'avif'],
    ['svg', 'svg']
  ])
    if (t.includes(k)) return ext;
  return /^text\//.test(t) ? 'txt' : 'bin';
}

const parseJson = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

/**
 * Whether a body is text, scrubbed as such: by its type, or, sent as something else that is no picture (a sheet as
 * `application/octet-stream`), by its bytes: UTF-8 with no NUL, or UTF-16 by its byte order mark.
 */
function textual(type: string, bytes: Buffer): boolean {
  if (isTextType(type)) return true;
  // A picture by its bytes, whatever it is labelled: a reply labelled one that is text is scrubbed as text.
  if (PICTURES.has(sniff(bytes))) return false;
  if (bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])) || bytes.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) return true;
  const utf8 = bytes.toString('utf8');
  return Buffer.from(utf8, 'utf8').equals(bytes) && !utf8.includes('\u0000');
}

/** What a picture is by its first bytes. */
const PICTURES = new Set(['jpeg', 'png', 'gif', 'webp', 'avif', 'heic']);

/** An origin as an address writes it (a default port left out), as the replay compares it; as given when it is none. */
const originOf = (o: string) => (URL.canParse(o) ? new URL(o).origin : o);

/** Whether a text body is JSON: by its type, or, sent as plain text, by what it holds. */
const looksJson = (type: string, text: string) => /json/i.test(type) || /^\s*[[{]/.test(text);

/**
 * The files of a set of replies for `captures` (each by its path in the set: `<capture>.json`, and its bodies under
 * `bodies/`), with every secret, personal value and address that expires written over by `scrub`. Every reply is read
 * for what to write over before any is written, so a value is the same stand-in in each.
 */
export function replySetFiles(captures: readonly RecordedCapture[], scrub: Scrubber): Map<string, Buffer> {
  const typeOf = (h: Heard) => h.responseHeaders['content-type'] ?? '';
  for (const c of captures)
    for (const h of c.heard) {
      if (!h.bytes.length || !textual(typeOf(h), h.bytes)) continue;
      const { text } = textOf(h.bytes);
      const json = looksJson(typeOf(h), text) ? parseJson(text) : { ok: false as const };
      if (json.ok) scrub.discover(json.value);
      else scrub.discoverText(text);
    }

  const files = new Map<string, Buffer>();
  /** Each body's file by its bytes, so the same reply in two captures is one file. */
  const byContent = new Map<string, string>();
  for (const c of captures) {
    const exchanges: CaptureFile['exchanges'] = [];
    c.heard.forEach((h, i) => {
      const asked = new URL(scrub.url(h.url));
      const pairs = [...asked.searchParams].map(([k, v]): [string, string] => [scrub.text(k), scrub.text(v)]);
      const query: Record<string, string | string[]> = {};
      for (const [k, v] of pairs) {
        const had = query[k];
        query[k] = had === undefined ? v : Array.isArray(had) ? [...had, v] : [had, v];
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(h.headers)) {
        const said = scrub.text(v);
        // The API version it reads as, and a credential, as its placeholder: what decides its reply.
        if (VERSION_HEADER.test(k) || said.includes('${secret:')) headers[k] = said;
      }
      let body: unknown;
      if (h.method === 'POST' && h.body !== undefined) {
        const json = parseJson(h.body);
        body = json.ok ? scrub.json(json.value) : scrub.text(h.body);
      }
      const response: CaptureFile['exchanges'][number]['response'] = { status: h.status };
      const kept: Record<string, string> = {};
      for (const [k, v] of Object.entries(h.responseHeaders)) {
        if (!KEPT_RESPONSE_HEADERS.has(k)) continue;
        // A redirect's address as the request it leads to is written, made whole first: never one left signed by being relative.
        kept[k] = k === 'location' && URL.canParse(v, h.url) ? scrub.text(scrub.url(new URL(v, h.url).href)) : scrub.text(v);
      }
      if (Object.keys(kept).length) response.headers = kept;
      if (h.bytes.length) {
        const type = typeOf(h);
        let bytes = h.bytes;
        const isText = textual(type, h.bytes);
        if (isText) {
          const { text, utf8, encode } = textOf(h.bytes);
          // Written back as JSON only from UTF-8, as a reader reads it: UTF-16 stays UTF-16, whatever it holds.
          const json = utf8 && looksJson(type, text) ? parseJson(text) : { ok: false as const };
          bytes = json.ok ? Buffer.from(`${JSON.stringify(scrub.json(json.value), null, 2)}\n`, 'utf8') : encode(scrub.text(text));
        }
        const key = bytes.toString('base64');
        let file = byContent.get(key);
        if (!file) {
          const ext = extensionOf(type);
          file = `bodies/${c.name}-${i + 1}.${isText && ext === 'bin' ? 'txt' : ext}`;
          byContent.set(key, file);
          files.set(file, bytes);
        }
        response.body = file;
      }
      exchanges.push({
        request: {
          method: h.method,
          origin: originOf(scrub.text(asked.origin)),
          path: scrub.text(asked.pathname),
          ...(pairs.length ? { query } : {}),
          ...(Object.keys(headers).length ? { headers } : {}),
          ...(body !== undefined ? { body } : {})
        },
        response
      });
    });
    files.set(`${c.name}.json`, Buffer.from(`${JSON.stringify({ exchanges }, null, 2)}\n`, 'utf8'));
  }
  return files;
}

/** The records a capture changed from the baseline's project, by how, each by its external ID. */
function changesFrom(base: ProjectState, after: ProjectState) {
  const was = entriesOf(base);
  const now = entriesOf(after);
  const out = { created: [] as string[], updated: [] as string[], unpublished: [] as string[], removed: [] as string[] };
  for (const [id, e] of now) {
    const old = was.get(id);
    if (!old) out.created.push(id);
    else if (JSON.stringify(old) === JSON.stringify(e)) continue;
    else if (old.draft !== true && JSON.stringify({ ...old, draft: true }) === JSON.stringify(e)) out.unpublished.push(id);
    else out.updated.push(id);
  }
  for (const id of was.keys()) if (!now.has(id)) out.removed.push(id);
  return out;
}

/**
 * A draft of the set's manifest entry (tests/import-corpus/manifest.json `replays`): its settings, each address and
 * value scrubbed as its replies are, what its baseline made and the record `changed` changed, and what each variant
 * recorded did. A variant not recorded is left to be said: recorded later, or skipped with the reason the source has no
 * such shape.
 */
export function manifestDraft(
  path: string,
  opts: SourceSettings,
  captures: readonly RecordedCapture[],
  scrub: Scrubber,
  { replayed = false }: { replayed?: boolean } = {}
) {
  const base = captures[0];
  // A replayed capture's IDs are already the set's own: scrubbed again, a replacement could apply twice.
  const id = (x: string) => (replayed ? x : scrub.text(x));
  const ids = (xs: string[]) => xs.map(id).sort();
  const changed = captures.find((c) => c.name === 'changed');
  const changedIds = changed ? changesFrom(base.state, changed.state).updated : [];
  const variants: Record<string, unknown> = {};
  for (const v of ['repeat', 'empty', 'field-type', 'deleted']) {
    const c = captures.find((x) => x.name === v);
    if (!c) {
      variants[v] = { skip: 'Not recorded: record it, or say why the source has no such shape.' };
      continue;
    }
    if (!c.result.ok) {
      variants[v] = {
        replies: `${v}.json`,
        expect: { refused: id(c.result.message), ...(c.result.code ? { code: c.result.code } : {}) }
      };
      continue;
    }
    const d = changesFrom(base.state, c.state);
    const expect = Object.fromEntries(Object.entries(d).flatMap(([k, xs]) => (xs.length ? [[k, ids(xs)]] : [])));
    variants[v] = { replies: `${v}.json`, expect };
  }
  return {
    path,
    adapter: opts.adapter,
    config: scrub.json(opts.config),
    ...(opts.mapping ? { mapping: scrub.json(opts.mapping) } : {}),
    ...(opts.removal ? { removal: opts.removal } : {}),
    ...(opts.fields ? { fields: opts.fields } : {}),
    expect: {
      entries: entriesOf(base.state).size,
      changed: !changed
        ? '(not recorded: record changed.json with one record changed)'
        : changedIds.length === 1
          ? id(changedIds[0])
          : `(changed.json changed ${changedIds.length} records: it must change one)`
    },
    variants
  };
}
