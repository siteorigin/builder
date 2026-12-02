/**
 * A reply a REST or GraphQL source sent with no list of records where its settings say (#3048), as a failed Test shows
 * it: small enough to read whatever the server sent (a wrapper around a list of 500 records), with the paths of the
 * lists in it, so where the records are can be told without asking the API somewhere else. Secrets are taken out of
 * it in the main process (sync.ts), against every secret the project has.
 */
import type { SourceReply } from '@shared/api';
import { pathSteps, readPath } from '@shared/source-paths';

/** How many items of each list the preview keeps. */
export const REPLY_LIST_ITEMS = 3;
/** About the most text the preview holds, its names included. */
export const MAX_REPLY_BYTES = 16_000;
/** The deepest the preview goes. */
export const MAX_REPLY_DEPTH = 8;
/** The most paths to lists it names. */
export const MAX_REPLY_PATHS = 6;
/**
 * The longest text and name kept. Longer ones are left out whole, never cut: a cut can leave part of a secret that
 * could no longer be told for one and taken out.
 */
const MAX_TEXT = 500;
const MAX_KEY = 100;
/** The most places the search for lists looks, however wide the reply. */
const MAX_VISITS = 5_000;

const TOO_DEEP = '(Nested too deeply to show here.)';

const isRecord = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);

/** `v` kept as `key` of `out`, as an own property whatever its name (`__proto__` included). */
function put(out: Record<string, unknown>, key: string, v: unknown) {
  Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
}

/** The reply, shortened to read: a few items of each list, no long text or name, and no more than MAX_REPLY_BYTES. */
function shortened(body: unknown): { value: unknown; clipped: boolean } {
  let budget = MAX_REPLY_BYTES;
  let clipped = false;
  const view = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      budget -= String(v).length;
      return v;
    }
    if (typeof v === 'string') {
      if (v.length > MAX_TEXT) {
        clipped = true;
        budget -= 40;
        return `(Text of ${v.length} characters, not shown here.)`;
      }
      budget -= v.length + 2;
      return v;
    }
    if (!v || typeof v !== 'object') return null;
    if (depth >= MAX_REPLY_DEPTH) {
      clipped = true;
      budget -= TOO_DEEP.length;
      return TOO_DEEP;
    }
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const x of v.slice(0, REPLY_LIST_ITEMS)) {
        if (budget <= 0) break;
        out.push(view(x, depth + 1));
      }
      if (v.length > out.length) {
        clipped = true;
        out.push(`(${v.length - out.length} more not shown here.)`);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (budget <= 0 || k.length > MAX_KEY) {
        clipped = true;
        continue;
      }
      budget -= k.length + 3;
      put(out, k, view(x, depth + 1));
    }
    return out;
  };
  const value = view(body, 0);
  return { value, clipped };
}

/**
 * The paths of the lists of records in `body` (lists that hold objects), nearest the top first, each one the settings
 * can be given and that reads that list back. A reply that is itself the list gives the empty path.
 */
export function listPaths(body: unknown): string[] {
  if (Array.isArray(body)) return [''];
  const out: string[] = [];
  const todo: [unknown, string][] = [[body, '']];
  let visits = 0;
  // Breadth first, so the lists nearest the top are named, and a wide reply is looked through only so far.
  for (let i = 0; i < todo.length && out.length < MAX_REPLY_PATHS && visits++ < MAX_VISITS; i++) {
    const [v, at] = todo[i];
    if (Array.isArray(v)) {
      if (v.slice(0, REPLY_LIST_ITEMS).some(isRecord) && readPath(body, at) === v) out.push(at);
      // A list's first item stands for the rest: a list inside it is named as the first one's.
      if (v.length && todo.length < MAX_VISITS) todo.push([v[0], `${at}[0]`]);
      continue;
    }
    if (!isRecord(v)) continue;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (!x || typeof x !== 'object' || todo.length >= MAX_VISITS) continue;
      const path = at ? `${at}.${k}` : k;
      // Only a name a path can say as it is: a dot or a bracket in it would read as steps.
      const steps = pathSteps(k);
      if (!steps || steps.length !== 1) continue;
      if (pathSteps(path) === null) continue;
      todo.push([x, path]);
    }
  }
  return out;
}

/** What a failed Test shows of a reply with no list of records where the settings say. */
export function replyPreview(body: unknown): SourceReply {
  const { value, clipped } = shortened(body);
  return { value, paths: listPaths(body), clipped };
}

/**
 * Whether a worker's `reply` is one replyPreview makes: the worker reads someone else's server, so its word is checked
 * again before anything is shown.
 */
export function isSourceReply(v: unknown): v is SourceReply {
  if (!isRecord(v)) return false;
  const r = v as Partial<SourceReply>;
  if (typeof r.clipped !== 'boolean' || !Array.isArray(r.paths) || r.paths.length > MAX_REPLY_PATHS) return false;
  if (!r.paths.every((p) => typeof p === 'string' && (p === '' || pathSteps(p) !== null))) return false;
  try {
    // Room for what JSON escapes past the preview's own budget, and no more.
    return JSON.stringify(r.value ?? null).length <= MAX_REPLY_BYTES * 4;
  } catch {
    return false;
  }
}
