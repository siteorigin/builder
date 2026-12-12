/**
 * A replay of a source's recorded replies (#5606): a server on loopback that answers each request a sync makes with the
 * reply recorded for it, so a connected source's sync runs through its own adapter, paging and checks with no live
 * service. A set of replies is a folder under `tests/import-corpus/<adapter>/<set>/`: a capture file each (an
 * `exchanges` list, see ReplyCapture) and the bodies they answer with, as files beside them. Saving real replies from a
 * live account (#5607) writes this format.
 *
 * A request is matched by its method, path, query and, for a POST, its JSON body: the query's parameters in any order
 * (a repeated one's values in the order sent), and the body's keys in any order. An exchange may also name the origin
 * it was sent to and headers that decide its reply (a pinned API version): a request must then match those too. The
 * same request asked more than once is answered by its exchanges in the order the capture lists them, then by the last
 * again. A request no exchange matches is answered 404 and kept in `unmatched`, so a capture that misses a request the
 * sync makes is told apart from a sync that refuses what it read.
 *
 * A secret is never in a capture: wherever a request or a reply holds one (a query, a header, a body, a redirect's
 * address), the capture writes `${secret:<name>}`. The replay fills in the stand-in value the source signs in with, and
 * matches a request against that, as sent: a request carrying the placeholder itself, or another value, matches nothing.
 *
 * Every address goes to the replay: a source read through the transport (a JSON API) by the `fetch` given to the sync,
 * whatever server its settings or AdapterEnv name, and one read through safe-fetch (a feed, a picture) by a test network
 * whose every connection reaches it. Nothing reaches the real network.
 */
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve, sep } from 'node:path';
import type { SafeFetch } from '../../../src/main/safe-fetch/types';
import type { Fetch } from '../../../src/main/sources/transport';
import { ASKED, testNetwork } from '../safe-fetch-harness';

/** A request a sync made, as a capture records it, each secret in it written `${secret:<name>}`. */
export interface ReplayRequest {
  method: 'GET' | 'POST';
  /** The origin it was sent to, for a source read from more than one (a redirect to another host); any, without. */
  origin?: string;
  /** Its path as sent, percent-encoding and all. */
  path: string;
  /** Its query's parameters, a repeated one as a list in the order sent. */
  query?: Record<string, string | string[]>;
  /** Headers that decide its reply (Notion-Version, Accept-Version), which a request must send as given. */
  headers?: Record<string, string>;
  /** What a POST sent, as JSON. */
  body?: unknown;
}

/** What a request was answered with, each secret in it written `${secret:<name>}`. */
export interface ReplayResponse {
  status: number;
  /** Its headers as a reader reads them (`content-type`, `x-wp-totalpages`, `location`). Its framing and compression are left out. */
  headers?: Record<string, string>;
  /** The file in the set holding its body, as a reader is given it (never compressed); none for an empty one. */
  body?: string;
}

export interface ReplayExchange {
  request: ReplayRequest;
  response: ReplayResponse;
}

/** One sync's replies, in the order it asked for them. */
export interface ReplyCapture {
  exchanges: ReplayExchange[];
}

/**
 * The failures a replay adds to any capture's exchange, whatever the source: a rate limit, a server error, a reply that
 * never comes, and a body cut off part way. Each is given once, the first time the exchange is asked for, so a sync that
 * asks again can recover.
 */
export const REPLAY_FAULTS = ['429', '500', 'timeout', 'cut-off'] as const;
export type ReplayFault = (typeof REPLAY_FAULTS)[number];

/**
 * A request the replay was sent: the address asked (each secret in it written as its placeholder), what it accepts (a
 * picture's fetch asks for `image/…` at every hop), the exchange it matched (by its place in the capture), and the
 * fault it was given.
 */
export interface ReplayAsk {
  method: string;
  url: string;
  accept: string;
  matched: number | null;
  fault?: ReplayFault;
}

interface Loaded {
  exchanges: ReplayExchange[];
  keys: string[];
}

/** Headers that frame a reply as it is sent, which the replay makes for the bytes it sends. */
const FRAMING = new Set(['content-length', 'transfer-encoding', 'content-encoding', 'connection', 'keep-alive']);

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  );

/** A query's parameters by name, sorted by name only and stably, so a repeated parameter keeps its values' order. */
const queryKey = (pairs: Array<[string, string]>): string => JSON.stringify([...pairs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const recordedPairs = (q: ReplayRequest['query']): Array<[string, string]> =>
  Object.entries(q ?? {}).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x): [string, string] => [k, x]) : [[k, v]]));

/** What a request is matched by, its origin and headers aside. */
const requestKey = (method: string, path: string, query: string, body: unknown) =>
  `${method} ${path} ${query} ${body === undefined ? '' : canonical(body)}`;

/** The body a request sent, as JSON where it is JSON, else as its text; none when it sent nothing. */
function sentBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Where what `bytes` say ends: past their last byte that isn't white space. */
function contentEnd(bytes: Buffer): number {
  let end = bytes.length;
  while (end > 0 && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[end - 1])) end--;
  return end;
}

export interface Replay {
  /** The transport's fetch: every address it is asked goes to the replay, its whole address kept for matching. */
  fetch: Fetch;
  /** Safe-fetch on a test network whose every connection reaches the replay. */
  safeFetch: SafeFetch;
  /** Answer from capture `name` (a file of the set) from now on, adding `fault` to its exchange at `at`. */
  play(name: string, fault?: { kind: ReplayFault; at: number }): void;
  /** Every request since the last play. */
  readonly asked: readonly ReplayAsk[];
  /** The requests since the last play that no exchange of the capture matched. */
  readonly unmatched: readonly string[];
  /** Whether the fault of the last play was given. */
  readonly injected: boolean;
  /** End every reply held back for a timeout: a read waiting on one fails. */
  release(): void;
  /** The exchanges of capture `name`, as the set has them. */
  capture(name: string): ReplayExchange[];
  close(): Promise<void>;
}

/**
 * A replay of the set in folder `dir`, the source signing in with `secrets` (each stand-in value by its name). A capture
 * is read when it is first played: one whose file can't be read, or that names a body outside the set, fails then.
 */
export async function replayServer(dir: string, secrets: Readonly<Record<string, string>> = {}): Promise<Replay> {
  const root = resolve(dir);
  // Longest first, so a secret that holds another is written as itself.
  const named = Object.entries(secrets)
    .filter(([, v]) => v)
    .sort(([, a], [, b]) => b.length - a.length);
  /** `text` with each secret's value written as its placeholder, for what a failure says. */
  const hide = (text: string) => named.reduce((t, [name, v]) => t.replaceAll(v, () => `\${secret:${name}}`), text);
  /** `text` with each placeholder filled in with its secret's value. */
  const show = (text: string) => named.reduce((t, [name, v]) => t.replaceAll(`\${secret:${name}}`, () => v), text);
  /** A recorded JSON body with each placeholder in its strings filled in. */
  const shown = (v: unknown): unknown =>
    typeof v === 'string'
      ? show(v)
      : Array.isArray(v)
        ? v.map(shown)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [show(k), shown(x)]))
          : v;

  const loaded = new Map<string, Loaded>();
  const bodies = new Map<string, Buffer>();
  const body = (file: string): Buffer => {
    const known = bodies.get(file);
    if (known) return known;
    const path = resolve(root, file);
    if (!path.startsWith(root + sep)) throw new Error(`A capture in ${dir} names ${file}, outside its set.`);
    let bytes = readFileSync(path);
    // As a byte-for-byte text (latin1), so a picture's bytes are untouched and only the placeholders are filled in.
    if (bytes.includes('${secret:')) bytes = Buffer.from(show(bytes.toString('latin1')), 'latin1');
    bodies.set(file, bytes);
    return bytes;
  };
  const load = (name: string): Loaded => {
    const known = loaded.get(name);
    if (known) return known;
    const capture = JSON.parse(readFileSync(join(root, name), 'utf8')) as ReplyCapture;
    if (!Array.isArray(capture.exchanges) || !capture.exchanges.length) throw new Error(`${name} in ${dir} has no exchanges.`);
    for (const x of capture.exchanges) if (x.response.body !== undefined) body(x.response.body);
    // As the request is sent: each placeholder filled in.
    const keys = capture.exchanges.map((x) =>
      requestKey(
        x.request.method,
        show(x.request.path),
        queryKey(recordedPairs(x.request.query).map(([k, v]): [string, string] => [show(k), show(v)])),
        shown(x.request.body)
      )
    );
    const out = { exchanges: capture.exchanges, keys };
    loaded.set(name, out);
    return out;
  };

  let playing: Loaded | null = null;
  let fault: { kind: ReplayFault; at: number } | undefined;
  let injected = false;
  let asked: ReplayAsk[] = [];
  let unmatched: string[] = [];
  /** The exchanges that have answered since the last play: the same request asked again takes the next. */
  let used = new Set<number>();
  /** Replies held back for a timeout, ended when the next capture is played or the replay closes. */
  const held = new Set<ServerResponse>();
  const release = () => {
    for (const res of held) res.destroy();
    held.clear();
  };

  /** The exchange that answers this request: the first of those it matches not yet used, else the last of them. */
  const pick = (req: IncomingMessage, url: URL, key: string): number => {
    if (!playing) return -1;
    const { keys, exchanges } = playing;
    const fits = keys.flatMap((k, i) => {
      if (k !== key) return [];
      const r = exchanges[i].request;
      if (r.origin !== undefined && r.origin !== url.origin) return [];
      for (const [h, want] of Object.entries(r.headers ?? {})) {
        const got = req.headers[h.toLowerCase()];
        if (got === undefined || (Array.isArray(got) ? got.join(', ') : got) !== show(want)) return [];
      }
      return [i];
    });
    return fits.find((i) => !used.has(i)) ?? fits.at(-1) ?? -1;
  };

  const answer = (req: IncomingMessage, res: ServerResponse, sent: string) => {
    const url = new URL(String(req.headers[ASKED] ?? `http://replay.invalid${req.url ?? '/'}`));
    const method = req.method ?? 'GET';
    const key = requestKey(method, url.pathname, queryKey([...url.searchParams]), method === 'POST' ? sentBody(sent) : undefined);
    const at = pick(req, url, key);
    const said = hide(url.href);
    const ask: ReplayAsk = { method, url: said, accept: String(req.headers.accept ?? ''), matched: at >= 0 ? at : null };
    asked.push(ask);
    if (!playing || at < 0) {
      unmatched.push(`${method} ${said}${method === 'POST' ? ` ${hide(sent)}` : ''}`);
      res.writeHead(404, { 'content-type': 'text/plain' });
      return void res.end('No recorded reply for this request.');
    }
    const x = playing.exchanges[at];
    const bytes = x.response.body === undefined ? Buffer.alloc(0) : body(x.response.body);
    const headers = Object.fromEntries(
      Object.entries(x.response.headers ?? {})
        .filter(([h]) => !FRAMING.has(h.toLowerCase()))
        .map(([h, v]) => [h, show(v)])
    );
    if (fault && !injected && fault.at === at) {
      // Not used: the same request asked again is answered as recorded.
      injected = true;
      ask.fault = fault.kind;
      switch (fault.kind) {
        case '429':
          res.writeHead(429, { 'content-type': 'text/plain', 'retry-after': '1' });
          return void res.end('Too many requests.');
        case '500':
          res.writeHead(500, { 'content-type': 'text/plain' });
          return void res.end('Internal server error.');
        case 'timeout':
          held.add(res);
          res.on('close', () => held.delete(res));
          return;
        case 'cut-off': {
          // Cut inside what it says, as a reply cut off part way is: a whole reply of the bytes that arrived.
          const cut = bytes.subarray(0, Math.floor(contentEnd(bytes) / 2));
          res.writeHead(x.response.status, { ...headers, 'content-length': String(cut.length) });
          return void res.end(cut);
        }
      }
    }
    used.add(at);
    res.writeHead(x.response.status, { ...headers, 'content-length': String(bytes.length) });
    res.end(bytes);
  };

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => answer(req, res, Buffer.concat(chunks).toString('utf8')));
  });
  await new Promise<void>((r, j) => server.once('error', j).listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;

  const fetch: Fetch = (url, init) => {
    // As an address serializes it, so a path written in any script reaches the server as it would be sent.
    const u = new URL(url);
    return globalThis.fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, {
      ...init,
      headers: { ...init.headers, [ASKED]: u.href },
      body: init.body as NonNullable<Parameters<typeof globalThis.fetch>[1]>['body']
    });
  };

  return {
    fetch,
    safeFetch: testNetwork({ port }).fetch,
    play(name, f) {
      release();
      const next = load(name);
      if (f) {
        const x = next.exchanges[f.at];
        if (!x) throw new Error(`${name} has no exchange ${f.at} to add a fault to.`);
        if (f.kind === 'cut-off' && !contentEnd(x.response.body === undefined ? Buffer.alloc(0) : body(x.response.body)))
          throw new Error(`${name}’s exchange ${f.at} has no body to cut off.`);
      }
      playing = next;
      fault = f;
      injected = false;
      asked = [];
      unmatched = [];
      used = new Set();
    },
    get asked() {
      return asked;
    },
    get unmatched() {
      return unmatched;
    },
    get injected() {
      return injected;
    },
    release,
    capture: (name) => load(name).exchanges,
    close: () =>
      new Promise<void>((r) => {
        release();
        server.closeAllConnections();
        server.close(() => r());
      })
  };
}
