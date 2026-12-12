/**
 * The pre-turn tool router (#5501): a small model, trained on the router examples learning mode exports (#5500), that
 * reads a focused run's request before its first step and names the tool groups it will need, so they come with that
 * step instead of a step later through request_tools. What it answers is only ever a choice from the menu request_tools
 * offers: anything else is ignored, and a router that fails, is slow or answers nothing usable leaves the first step's
 * tools as they would have been. request_tools stays for whatever it missed.
 */
import { untilStopped } from './validation';
import { TOOL_GROUPS, type ToolGroup } from './tool-groups';

/**
 * What the router reads: the same shape as a router example's input (learning-export.ts, RouterExample), so a router
 * trained on those examples is asked exactly as it was taught.
 */
export interface ToolRouterInput {
  /** The author's own words, without the editor context the app wraps them in. */
  message: string;
  /** The <editor_context> the first request would send with them (null when it sends none). */
  editorContext: unknown;
  toolMode: string;
  focused: boolean;
  /** The tool groups already open for the first request, whatever opened them. */
  openGroups: string[];
  /** The first request's tools, by name, in the order they are sent. */
  tools: string[];
  /** The groups request_tools offers, in its order, each with the tools it would bring or change in this view. */
  groups: Array<{ name: string; tools: string[] }>;
}

/**
 * The router, given to the orchestrator (OrchestratorDeps.routeToolGroups): the groups to open with the first step, from
 * `input.groups`. `signal` is aborted when the run is stopped or the router has taken too long.
 */
export type ToolRouter = (input: ToolRouterInput, signal: AbortSignal) => Promise<readonly unknown[]> | readonly unknown[];

/** How long the router may take before the first step goes without it: less than the request_tools step it saves. */
export const TOOL_ROUTER_TIMEOUT_MS = 2000;

/** Why a name the router answered opened nothing. */
export type IgnoredReason = 'unknown' | 'not_offered';

export interface ToolRouterDecision {
  /**
   * `ok`: every name it answered is on the menu (none, too, is a choice). `invalid`: some or all were not, or the answer
   * was not a list. `timeout` and `error`: no answer to use.
   */
  outcome: 'ok' | 'invalid' | 'timeout' | 'error';
  /** The menu's groups it chose, each once, in the order it named them. */
  chosen: ToolGroup[];
  ignored: Array<{ group: string; reason: IgnoredReason }>;
  ms: number;
  error?: string;
}

/** The longest name of an ignored answer kept for the record: a router's answer is never trusted to be short. */
const NAME_CHARS = 64;
/** The most names of an answer read. */
const ANSWER_READ = 1000;
/** The most ignored names kept for the record. */
const IGNORED_KEPT = 20;

/**
 * Ask `router` which of `input.groups` to open, within `timeoutMs`. 'cancelled' when `signal` was aborted meanwhile;
 * otherwise the decision, whatever the router did: it never throws, and an answer that arrives after it gave up is
 * ignored.
 */
export async function askToolRouter(
  router: ToolRouter,
  input: ToolRouterInput,
  signal: AbortSignal,
  timeoutMs: number = TOOL_ROUTER_TIMEOUT_MS
): Promise<ToolRouterDecision | 'cancelled'> {
  if (signal.aborted) return 'cancelled';
  // What it may choose, read before it is asked: a router that changes its input changes nothing it may open.
  const offered = new Set(input.groups.map((g) => g.name));
  const started = Date.now();
  const child = new AbortController();
  let timedOut = false;
  const forward = () => child.abort();
  signal.addEventListener('abort', forward, { once: true });
  const timer = setTimeout(
    () => {
      timedOut = true;
      child.abort();
    },
    Math.max(0, timeoutMs)
  );
  const failed = (outcome: 'timeout' | 'error', error?: string): ToolRouterDecision => ({
    outcome,
    chosen: [],
    ignored: [],
    ms: Date.now() - started,
    ...(error ? { error } : {})
  });
  let answer: unknown;
  try {
    // A router that throws as it is called fails as one that rejects does.
    answer = await untilStopped(
      Promise.resolve().then(() => router(input, child.signal)),
      child.signal
    );
  } catch (e) {
    if (signal.aborted) return 'cancelled';
    if (timedOut) return failed('timeout');
    return failed('error', errorText(e));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', forward);
  }
  if (signal.aborted) return 'cancelled';
  const ms = Date.now() - started;
  // A router that answers synchronously can hold the timer back past its time: the answer is late all the same.
  if (ms > timeoutMs) {
    child.abort();
    return failed('timeout');
  }
  if (!Array.isArray(answer)) return { outcome: 'invalid', chosen: [], ignored: [], ms };
  // Read by index, never through the answer's own iterator, which a router could have made throw.
  let names: unknown[];
  let length = 0;
  try {
    length = Number(answer.length);
    if (!Number.isSafeInteger(length) || length < 0) return { outcome: 'invalid', chosen: [], ignored: [], ms };
    names = Array.from({ length: Math.min(length, ANSWER_READ) }, (_, i) => answer[i]);
  } catch {
    return { outcome: 'invalid', chosen: [], ignored: [], ms };
  }
  const chosen: ToolGroup[] = [];
  const ignored: ToolRouterDecision['ignored'] = [];
  // More names than any menu has is no answer to it: the rest are not read.
  let invalid = length > ANSWER_READ;
  for (const name of names) {
    if (typeof name === 'string' && offered.has(name)) {
      if (!chosen.includes(name as ToolGroup)) chosen.push(name as ToolGroup);
      continue;
    }
    invalid = true;
    if (ignored.length >= IGNORED_KEPT) continue;
    // Named as text, never serialized: a router's answer may hold anything (a BigInt, an object that refers to itself).
    const group = typeof name === 'string' ? name.slice(0, NAME_CHARS) : `(${name === null ? 'null' : typeof name})`;
    if (!ignored.some((i) => i.group === group))
      ignored.push({ group, reason: typeof name === 'string' && isToolGroupName(name) ? 'not_offered' : 'unknown' });
  }
  return { outcome: invalid ? 'invalid' : 'ok', chosen, ignored, ms };
}

/** What a router's failure says, for the record, whatever it threw. */
function errorText(e: unknown): string {
  try {
    const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
    return (typeof text === 'string' && text ? text : 'The router failed.').slice(0, 200);
  } catch {
    return 'The router failed.';
  }
}

/** A group the app has, whether or not this request is offered it. */
const isToolGroupName = (name: string): boolean => (TOOL_GROUPS as readonly string[]).includes(name);
