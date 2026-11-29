/**
 * The main process's side of the assistant's endpoint tools (#1974, agent/endpoint-tools.ts), for one run in the
 * project it started in: the site's API endpoints under src/routes/api/ listed and read, made and changed through the
 * run (ProjectSession.writeRunFiles, so its History step, a rollback and a crash recovery take them back with its
 * documents), the names of the variables they read declared, and test requests sent to the preview. Every call asks
 * first whether the run may still use them (the same project, Developer mode still on). A variable's value never leaves
 * here, nor does a test answer's text: it is checked here against what the request expects. Nothing here depends on
 * Electron, so it is unit tested directly.
 */
import { endpointAnswers, endpointFileFor, endpointMethods, endpointRoute, isApiEndpointFile, newEndpointProblem, type EndpointFile, type EndpointLanguage } from '@shared/endpoints';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE, envNameProblem, envNamesJson, MAX_ENV_NAMES, readEnvNames } from '@shared/endpoint-env';
import type { EndpointTestCheck, EndpointTestRequest, EndpointTestResult, EndpointToolHost, EndpointWriteResult, JsonKind } from '@agent/endpoint-tools';
import { endpointHash, endpointRefusal, listEndpoints, readEndpoint } from './endpoints';
import { declarationsManaged, readEndpointEnvironment } from './endpoint-env';
import { readRunFile } from './run-files';
import { sendEndpointRequest } from '../runtime/endpoint-request';

/** The session the run holds, as the host writes through it. */
export interface AgentEndpointSession {
  readonly dir: string;
  writeRunFiles(runId: string, changes: Array<{ path: string; expected: string | null; next: string | null }>): Promise<{ ok: true } | { ok: false; message: string; conflict?: string }>;
}

export interface AgentEndpointDeps {
  session: AgentEndpointSession;
  runId: string;
  /** The run's Stop: a test request under way is called off with it. */
  signal: AbortSignal;
  /** Why the run may not use the project's endpoints now (another project, closing, Developer mode off; `write`: read-only too), or null. */
  blocked(write: boolean): Promise<string | null>;
  /** The preview server's loopback origin, `http://127.0.0.1:<port>`, or null while it is not running. */
  preview(): string | null;
  /** Start the preview again: its server reads the declarations only as it starts. */
  restartPreview(): void;
  fetch?: typeof fetch;
}

/** The most top-level keys of a JSON answer whose kinds a test result names. */
const MAX_SHAPE_KEYS = 30;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A JSON value's kind, as a test request's expectations name it. */
function kindOf(v: unknown): JsonKind {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  return t === 'string' || t === 'number' || t === 'boolean' ? t : 'object';
}

/** The value at `path` (`lead.id`, `items[0].name`) in a JSON value, or undefined when there is none. */
function valueAt(root: unknown, path: string): unknown {
  let at: unknown = root;
  for (const part of path.match(/[^.[\]]+|\[\d+\]/g) ?? []) {
    if (at === null || typeof at !== 'object') return undefined;
    const index = /^\[(\d+)\]$/.exec(part);
    if (index) {
      if (!Array.isArray(at)) return undefined;
      at = at[Number(index[1])];
    } else {
      if (Array.isArray(at) || !Object.hasOwn(at, part)) return undefined;
      at = (at as Record<string, unknown>)[part];
    }
  }
  return at;
}

/** A test request's body as the request names its kind. */
const CONTENT_TYPES = { json: 'application/json', form: 'application/x-www-form-urlencoded', text: 'text/plain; charset=utf-8' } as const;

/** The tools' host for one run, ended with its signal. */
export function createAgentEndpoints(deps: AgentEndpointDeps): EndpointToolHost {
  const { session, runId, signal } = deps;
  const dir = session.dir;
  /** What the run did, in the card's words, by file or variable: the first word of a file's stays (made, then changed, is made). */
  const done = new Map<string, string>();
  const canceled = { ok: false as const, message: 'Canceled' };

  const apiEndpoints = async (): Promise<EndpointFile[]> => (await listEndpoints(dir)).filter((e) => isApiEndpointFile(e.file));
  const writeFailed = (w: { message: string; conflict?: string }): EndpointWriteResult => ({ ok: false, message: w.message, ...(w.conflict ? { conflict: true } : {}) });

  return {
    async list() {
      const no = await deps.blocked(false);
      if (no) return { ok: false, message: no };
      try {
        const [endpoints, environment] = await Promise.all([apiEndpoints(), readEndpointEnvironment(dir)]);
        return { ok: true, endpoints, environment };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
    },

    async read(file) {
      const no = await deps.blocked(false);
      if (no) return { ok: false, message: no };
      if (!isApiEndpointFile(file)) return { ok: false, message: 'Name an endpoint under src/routes/api/, as list_endpoints gives it.' };
      return readEndpoint(dir, file);
    },

    async create(route, language: EndpointLanguage, text) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      const problem = newEndpointProblem(route);
      if (problem) return { ok: false, message: problem };
      const file = endpointFileFor(route, language);
      const refused = await endpointRefusal(dir, file);
      if (refused) return { ok: false, message: refused };
      try {
        // One the route already has, in either language or in a group of its own, is the same route to SvelteKit.
        const same = (await listEndpoints(dir)).find((e) => e.route === route);
        if (same) return { ok: false, message: `${route} already has an endpoint: ${same.file}. Change it with update_endpoint.` };
        for (const f of [file, endpointFileFor(route, language === 'ts' ? 'js' : 'ts')]) if ((await readRunFile(dir, f)) !== null) return { ok: false, message: `${route} already has an endpoint: ${f}.` };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      if (signal.aborted) return canceled;
      const w = await session.writeRunFiles(runId, [{ path: file, expected: null, next: text }]);
      if (!w.ok) return writeFailed(w);
      done.set(file, `Made the ${route} endpoint (${file})`);
      return { ok: true, hash: endpointHash(text), endpoint: { file, route, language, methods: endpointMethods(text) } };
    },

    async save(file, text, expectedHash) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      if (!isApiEndpointFile(file)) return { ok: false, message: 'Name an endpoint under src/routes/api/, as list_endpoints gives it.' };
      const refused = await endpointRefusal(dir, file);
      if (refused) return { ok: false, message: refused };
      let now: string | null;
      try {
        now = await readRunFile(dir, file);
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      if (now === null) return { ok: false, conflict: true, message: `${file} is not there any more.` };
      if (endpointHash(now) !== expectedHash) return { ok: false, conflict: true, message: `${file} changed since it was read. Read it again.` };
      if (signal.aborted) return canceled;
      const w = await session.writeRunFiles(runId, [{ path: file, expected: now, next: text }]);
      if (!w.ok) return writeFailed(w);
      const route = endpointRoute(file);
      if (!done.has(file)) done.set(file, `Changed the ${route} endpoint (${file})`);
      return { ok: true, hash: endpointHash(text), endpoint: { file, route, language: file.endsWith('.ts') ? 'ts' : 'js', methods: endpointMethods(text) } };
    },

    async declare(names) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      for (const n of names) {
        const problem = envNameProblem(n);
        if (problem) return { ok: false, message: `${n}: ${problem}` };
      }
      let namesText: string | null;
      let declarations: string | null;
      try {
        [namesText, declarations] = await Promise.all([readRunFile(dir, ENV_NAMES_FILE), readRunFile(dir, ENV_DECLARATIONS_FILE)]);
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      const current = readEnvNames(namesText);
      const added = [...new Set(names)].filter((n) => !current.includes(n));
      if (added.length) {
        if (current.length + added.length > MAX_ENV_NAMES) return { ok: false, message: `A project can declare at most ${MAX_ENV_NAMES} variables here.` };
        // The declarations SvelteKit reads are written only while they are the panel's own: the developer's are left.
        const managed = await declarationsManaged(dir, declarations);
        const changes = [{ path: ENV_NAMES_FILE, expected: namesText, next: envNamesJson([...current, ...added]) }, ...(managed && declarations !== ENV_DECLARATIONS ? [{ path: ENV_DECLARATIONS_FILE, expected: declarations, next: ENV_DECLARATIONS }] : [])];
        if (signal.aborted) return canceled;
        const w = await session.writeRunFiles(runId, changes);
        if (!w.ok) return { ok: false, message: w.message };
        deps.restartPreview();
        for (const n of added) done.set(`env:${n}`, `Declared the ${n} variable`);
      }
      try {
        return { ok: true, declared: added, environment: await readEndpointEnvironment(dir) };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
    },

    async test(req: EndpointTestRequest): Promise<EndpointTestResult> {
      const no = await deps.blocked(false);
      if (no) return { ok: false, message: no };
      const pathname = req.path.split(/[?#]/, 1)[0];
      if (!pathname.startsWith('/api/')) return { ok: false, message: 'Test an address under /api/, where the site\'s endpoints are.' };
      let answering: EndpointFile | undefined;
      try {
        const endpoints = await apiEndpoints();
        answering = endpoints.find((e) => endpointAnswers(e.route, pathname));
        if (!answering) return { ok: false, message: `No endpoint of the site answers at ${pathname}.${endpoints.length ? ` Its endpoints: ${endpoints.map((e) => e.route).join(', ')}.` : ' It has none yet.'}` };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      const origin = deps.preview();
      if (!origin) return { ok: false, retry: true, message: 'The preview is not running yet (it starts again after variables are declared). Send the request again in a moment.' };
      // Its own: never the Endpoints panel's request, which the panel calls off by itself.
      const job = new AbortController();
      const stop = () => job.abort();
      signal.addEventListener('abort', stop, { once: true });
      let r: Awaited<ReturnType<typeof sendEndpointRequest>>;
      try {
        if (signal.aborted) return canceled;
        r = await sendEndpointRequest(origin, { method: req.method, path: req.path, ...(req.body ? { headers: [['content-type', CONTENT_TYPES[req.contentType ?? 'json']]], body: req.body } : {}) }, { signal: job.signal, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      } finally {
        signal.removeEventListener('abort', stop);
      }
      if (!r.ok) return { ok: false, message: r.message };
      // Only the media type: whatever else the header holds is the endpoint's own text.
      const type = r.headers.find(([n]) => n.toLowerCase() === 'content-type')?.[1].match(/^\s*([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+)/i)?.[1].toLowerCase() ?? null;
      let parsed: unknown;
      let json = false;
      if (!r.truncated && r.body.trim()) {
        try {
          parsed = JSON.parse(r.body);
          json = true;
        } catch {
          json = false;
        }
      }
      const shape = json && kindOf(parsed) === 'object' ? Object.fromEntries(Object.entries(parsed as Record<string, unknown>).slice(0, MAX_SHAPE_KEYS).map(([k, v]) => [k.slice(0, 60), kindOf(v)])) : undefined;
      const checks: EndpointTestCheck[] = [];
      const want = req.expect;
      if (want?.status !== undefined) checks.push({ check: `status ${want.status}`, passed: r.status === want.status, found: String(r.status) });
      for (const j of want?.json ?? []) {
        const v = json ? valueAt(parsed, j.path) : undefined;
        checks.push({ check: `${j.path} is ${j.type}`, passed: v !== undefined && kindOf(v) === j.type, found: !json ? 'not JSON' : v === undefined ? 'missing' : kindOf(v) });
      }
      for (const text of want?.includes ?? []) checks.push({ check: `contains “${text}”`, passed: r.body.includes(text) });
      return { ok: true, status: r.status, ms: r.ms, contentType: type, bytes: Buffer.byteLength(r.body), truncated: r.truncated, json, ...(shape ? { shape } : {}), checks };
    },

    changes: () => [...done.values()]
  };
}
