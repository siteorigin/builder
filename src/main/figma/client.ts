/**
 * Figma's REST API, as Insert's Import from Figma reads it (#5378): one frame of a file, by its link, with the author's
 * personal access token. Every request goes through safeFetch to api.figma.com alone, over HTTPS, with no redirect
 * followed (the token is never sent anywhere else), within a size and a time. What comes back is the frame's node, for
 * the editor to map with the same importer as a saved export (shared/figma-import.ts), or why there is none, in words
 * an author can act on: nothing Figma sent (its error text, the file's metadata) and never the token is passed on.
 */
import type { FigmaFrameFetch, FigmaFetchProblem } from '@shared/api';
import type { FigmaNode } from '@shared/figma-import';
import { figmaNodesUrl, type FigmaLink } from '@shared/figma-link';
import type { SafeFetch, SafeFetchFailure } from '../safe-fetch';

/** The most a reply may weigh, sent and unpacked: a frame's JSON is several times its saved export's (5 MB). */
export const FIGMA_REPLY_MAX_BYTES = 10 * 1024 * 1024;
/** How long a reply may take in all: a large frame takes Figma several seconds to put together. */
export const FIGMA_TIMEOUT_MS = 30_000;

const TOKEN_REFUSED =
  'Figma refused your access token for this file. Check that the token hasn’t expired and may read file content, and that your Figma account can open the file.';
const FILE_MISSING = 'Figma couldn’t find this file. Check the link, and that your Figma account can open the file.';
const FRAME_MISSING = 'Figma couldn’t find that frame in the file. It may have been deleted. Copy the link to the frame again.';
const BAD_REQUEST = 'Figma couldn’t read the frame in that link. Copy the link to the frame again.';
const TOO_LARGE = 'This frame is too large to import. Copy the link to a smaller frame.';
const UNREACHABLE = 'Figma couldn’t be reached. Check your internet connection and try again.';
const FIGMA_DOWN = 'Figma couldn’t send the frame right now. Try again later.';
const SLOW = 'Figma took too long to send the frame. Try again, or copy the link to a smaller frame.';
const UNREADABLE = 'Figma sent a reply that couldn’t be read. Try again.';
const TOO_DEEP = 'This frame has too many layers inside one another to import. Copy the link to a smaller frame.';
const HOLDS_TOKEN =
  'That frame holds your Figma access token in its text, so it wasn’t imported. Take the token out of the frame in Figma, then try again.';

const fail = (problem: FigmaFetchProblem, message: string): FigmaFrameFetch => ({ ok: false, problem, message });

/** How long to wait, in words, rounded up: "in a minute", "in 20 minutes", "in an hour", "in 3 hours", "in 2 days". */
export function figmaWaitWords(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes === 1) return 'in a minute';
  if (minutes < 60) return `in ${minutes} minutes`;
  if (minutes === 60) return 'in an hour';
  const hours = Math.ceil(seconds / 3600);
  if (hours < 48) return `in ${hours} hours`;
  return `in ${Math.ceil(seconds / 86400)} days`;
}

/** What a failed request means for the author. */
function failure(r: SafeFetchFailure): FigmaFrameFetch {
  if (r.code === 'http-status') {
    const s = r.status ?? 0;
    if (s === 401 || s === 403) return fail('token', TOKEN_REFUSED);
    if (s === 404) return fail('file', FILE_MISSING);
    if (s === 400) return fail('frame', BAD_REQUEST);
    if (s === 413) return fail('large', TOO_LARGE);
    if (s === 429) {
      const when = r.retryAfter && r.retryAfter > 0 ? figmaWaitWords(r.retryAfter) : 'later';
      return fail(
        'busy',
        `Figma is limiting how often your token can read files. Try again ${when}. Figma allows fewer reads to accounts with a View or Collab seat.`
      );
    }
    return fail('network', FIGMA_DOWN);
  }
  if (r.code === 'too-large' || r.code === 'compression-ratio') return fail('large', TOO_LARGE);
  if (r.code === 'timeout') return fail('network', SLOW);
  if (r.code === 'busy') return fail('network', 'Too many downloads are waiting. Try again shortly.');
  if (
    r.code === 'unsupported-content' ||
    r.code === 'invalid-response' ||
    r.code === 'unsupported-encoding' ||
    r.code === 'invalid-compression'
  )
    return fail('reply', UNREADABLE);
  return fail('network', UNREACHABLE);
}

/** How deep a reply is searched for the token: far deeper than the importer takes a frame (MAX_FIGMA_DEPTH). */
const SEARCH_DEPTH = 200;

/** Whether any text or name in `v` holds `token`, or 'deep' when it nests deeper than it is searched. */
function holds(v: unknown, token: string, depth = 0): boolean | 'deep' {
  if (typeof v === 'string') return v.includes(token);
  if (typeof v !== 'object' || v === null) return false;
  if (depth >= SEARCH_DEPTH) return 'deep';
  for (const [k, x] of Array.isArray(v) ? v.entries() : Object.entries(v)) {
    if (typeof k === 'string' && k.includes(token)) return true;
    const found = holds(x, token, depth + 1);
    if (found) return found;
  }
  return false;
}

/**
 * Ask Figma for the frame at `link` with `token`: the frame's node as Figma's API gives it (`GET /v1/files/:key/nodes`),
 * or why not. Never throws.
 */
export async function fetchFigmaFrame(link: FigmaLink, token: string, fetch: SafeFetch, signal?: AbortSignal): Promise<FigmaFrameFetch> {
  const got = await fetch(figmaNodesUrl(link), {
    maxBytes: FIGMA_REPLY_MAX_BYTES,
    timeoutMs: FIGMA_TIMEOUT_MS,
    httpsOnly: true,
    redirects: 'refuse',
    accept: 'application/json',
    headers: { 'X-Figma-Token': token },
    checkType: (type) => (/^application\/json\s*(;|$)/i.test(type) ? null : UNREADABLE),
    expect: ['text'],
    ...(signal ? { signal } : {})
  }).catch(() => null);
  if (!got) return fail('network', UNREACHABLE);
  if (!got.ok) return failure(got);
  let json: unknown;
  try {
    json = JSON.parse(got.bytes!.toString('utf8'));
  } catch {
    return fail('reply', UNREADABLE);
  }
  const nodes = (json as { nodes?: unknown } | null)?.nodes;
  if (typeof nodes !== 'object' || nodes === null || Array.isArray(nodes)) return fail('reply', UNREADABLE);
  const entry = Object.hasOwn(nodes, link.nodeId) ? (nodes as Record<string, unknown>)[link.nodeId] : null;
  if (entry === null || entry === undefined) return fail('frame', FRAME_MISSING);
  const document = (entry as { document?: unknown }).document;
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return fail('reply', UNREADABLE);
  // A token typed into the frame would land in the project with it: never. Nor is a frame passed on unsearched.
  const found = holds(document, token);
  if (found === 'deep') return fail('large', TOO_DEEP);
  if (found) return fail('frame', HOLDS_TOKEN);
  return { ok: true, node: document as FigmaNode };
}
