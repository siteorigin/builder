/**
 * The main process's side of the assistant's endpoint tools (#1974, agent/endpoint-tools.ts), for one run in the
 * project it started in: the site's API endpoints under src/routes/api/ listed and read, made and changed through the
 * run (ProjectSession.writeRunFiles, so its History step, a rollback and a crash recovery take them back with its
 * documents), the names of the variables they read declared, and test requests sent to the preview. Every call asks
 * first whether the run may still use them (the same project, Developer mode still on). A variable's value never leaves
 * here, nor does a test answer's text: it is checked here against what the request expects. Nothing here depends on
 * Electron, so it is unit tested directly.
 */
import { parse as parseModule, Parser } from 'acorn';
import { tsPlugin } from '@sveltejs/acorn-typescript';
import { svelteCompiler } from '../lazy-packages';
import {
  endpointAnswers,
  endpointFileFor,
  endpointLanguage,
  endpointMethods,
  endpointRoute,
  isApiEndpointFile,
  MAX_ENDPOINT_BYTES,
  newEndpointProblem,
  type EndpointFile,
  type EndpointLanguage
} from '@shared/endpoints';
import { variablesRead } from '@shared/endpoint-reads';
import {
  ENV_DECLARATIONS,
  ENV_DECLARATIONS_FILE,
  ENV_NAMES_FILE,
  envNameProblem,
  envNamesJson,
  isPublicEnvName,
  MAX_ENV_NAMES,
  readEnvNames
} from '@shared/endpoint-env';
import type {
  EndpointMediaType,
  EndpointSyntax,
  EndpointTestCheck,
  EndpointTestRequest,
  EndpointTestResult,
  EndpointToolHost,
  EndpointWriteResult,
  JsonKind
} from '@agent/endpoint-tools';
import { endpointHash, endpointInventory, endpointRefusal, listEndpoints, readEndpoint, routeTaken } from './endpoints';
import { declarationsManaged, readEndpointEnvironment } from './endpoint-env';
import { readRunFile } from './run-files';
import { sendEndpointRequest } from '../runtime/endpoint-request';

/** The session the run holds, as the host writes through it. */
export interface AgentEndpointSession {
  readonly dir: string;
  writeRunFiles(
    runId: string,
    changes: Array<{ path: string; expected: string | null; next: string | null }>,
    allowed?: () => boolean,
    refused?: () => Promise<string | null>
  ): Promise<{ ok: true } | { ok: false; message: string; conflict?: string }>;
}

export interface AgentEndpointDeps {
  session: AgentEndpointSession;
  runId: string;
  /** The run's Stop: a test request under way is called off with it. */
  signal: AbortSignal;
  /** Why the run may not use the project's endpoints now (another project, closing, Developer mode off; `write`: read-only too), or null. */
  blocked(write: boolean): Promise<string | null>;
  /** Whether the run may still use them, asked at once as a write is about to land (Developer mode not turned off since). */
  stillAllowed(): boolean;
  /** The preview server's loopback origin, `http://127.0.0.1:<port>`, or null while it is not running. */
  preview(): string | null;
  /** Start the preview again: its server reads the declarations only as it starts. */
  restartPreview(): void;
  fetch?: typeof fetch;
}

/** The opening of the script an endpoint's text is parsed in, for its syntax alone (endpointSyntax). */
const scriptOpen = (language: EndpointLanguage) => `<script module${language === 'ts' ? ' lang="ts"' : ''}>`;

/** TypeScript as acorn reads it, the way the Svelte compiler does, so an endpoint is parsed as the module it is. */
const TSParser = Parser.extend(tsPlugin());

/** A problem the Endpoints editor marks in an endpoint's text as it is typed: line from 1, column from 0. */
export interface EndpointDiagnostic {
  message: string;
  line: number;
  column: number;
  severity: 'error';
}

/**
 * What the Endpoints editor marks in an endpoint's text as it is typed (#3050): the syntax error that stops it parsing,
 * or else each variable a static named import from `$app/env/private` or `$app/env/public` reads that `declared` (the
 * names the project declares, when the panel manages its declarations; null when it does not, or they are not known)
 * leaves out of that module, which SvelteKit refuses as it builds the endpoint: one never declared, or one declared in
 * the other module (#3041), a name starting with PUBLIC_ being public and every other private; and, whoever declares
 * them, a default import of either, which has none. The text is parsed as
 * a module of its own, by acorn (with TypeScript for a `.ts` endpoint); nothing is run or resolved.
 */
export function endpointDiagnostics(language: EndpointLanguage, text: string, declared: readonly string[] | null): EndpointDiagnostic[] {
  type Node = {
    type?: string;
    loc?: { start: { line: number; column: number } };
    importKind?: string;
    source?: { value?: unknown };
    specifiers?: Node[];
    imported?: { name?: unknown; value?: unknown };
  };
  let body: Node[];
  try {
    const options = { ecmaVersion: 'latest', sourceType: 'module', locations: true } as const;
    body = ((language === 'ts' ? TSParser : Parser).parse(text, options) as unknown as { body: Node[] }).body;
  } catch (e) {
    const loc = (e as { loc?: { line?: unknown; column?: unknown } }).loc;
    const why = (e instanceof Error ? e.message : String(e)).split('\n')[0].replace(/\s*\(\d+:\d+\)$/, '');
    return [
      {
        message: why || 'This code does not parse',
        line: typeof loc?.line === 'number' ? loc.line : 1,
        column: typeof loc?.column === 'number' ? loc.column : 0,
        severity: 'error'
      }
    ];
  }
  const known = declared && new Set(declared);
  const found: EndpointDiagnostic[] = [];
  for (const n of body) {
    const from = n.source?.value;
    if (n.type !== 'ImportDeclaration' || n.importKind === 'type' || (from !== '$app/env/private' && from !== '$app/env/public')) continue;
    const wantsPublic = from === '$app/env/public';
    for (const s of n.specifiers ?? []) {
      if ((s.type !== 'ImportSpecifier' && s.type !== 'ImportDefaultSpecifier') || s.importKind === 'type' || !s.loc) continue;
      const name = s.type === 'ImportDefaultSpecifier' ? 'default' : String(s.imported?.name ?? s.imported?.value ?? '');
      if (!name) continue;
      const at = { line: s.loc.start.line, column: s.loc.start.column, severity: 'error' as const };
      // Each variable is a named export of its own, whoever declares them: the module has no default one.
      if (name === 'default')
        found.push({
          message: `${from} has no default export: import each variable by its name, as in import { ${wantsPublic ? 'PUBLIC_MAP_KEY' : 'CRM_KEY'} } from '${from}'.`,
          ...at
        });
      else if (!known) continue;
      else if (!known.has(name))
        found.push({
          message: `${name} is not a declared environment variable, so the endpoint can’t read it: add it under Environment variables below, or check its spelling.`,
          ...at
        });
      else if (isPublicEnvName(name) !== wantsPublic)
        found.push({
          message: wantsPublic
            ? `${name} is a private variable, which $app/env/public doesn’t have: import it from $app/env/private.`
            : `${name} is a public variable, which $app/env/private doesn’t have: import it from $app/env/public.`,
          ...at
        });
    }
  }
  return found;
}

/**
 * Whether an endpoint's text parses as a JavaScript or TypeScript module, without running or resolving anything:
 * JavaScript by acorn, TypeScript by the Svelte compiler's parser (acorn, with TypeScript) as a module script. The
 * program parsed also says which variables the code reads.
 */
export function endpointSyntax(language: EndpointLanguage, text: string): EndpointSyntax {
  try {
    // JavaScript is read as it is, a module of its own.
    if (language === 'js')
      return { ok: true, reads: variablesRead(parseModule(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true })) };
    // TypeScript is read as a component's module script, which a closing tag anywhere in it would end early: written
    // as <\/script, which means the same in a string or a pattern, it cannot.
    const close = /<\/script/i.exec(text);
    if (close) {
      const line = text.slice(0, close.index).split('\n').length;
      return { ok: false, message: `Line ${line}: write </script as <\\/script, which means the same in a string or a pattern.`, line };
    }
    const script = svelteCompiler().parse(`${scriptOpen(language)}${text}</script>`, { modern: true }).module;
    return { ok: true, reads: variablesRead(script?.content) };
  } catch (e) {
    // Acorn's own position: line from 1, column from 0.
    const loc = (e as { loc?: { line?: unknown; column?: unknown } }).loc;
    if (language === 'js' && typeof loc?.line === 'number' && typeof loc.column === 'number') {
      const why = (e instanceof Error ? e.message : String(e)).replace(/\s*\(\d+:\d+\)$/, '');
      return { ok: false, message: `Line ${loc.line}, column ${loc.column + 1}: ${why}.`, line: loc.line, column: loc.column + 1 };
    }
    const start = (e as { start?: { line?: unknown; column?: unknown } }).start;
    const line = typeof start?.line === 'number' ? start.line : undefined;
    const column = typeof start?.column === 'number' ? start.column - (line === 1 ? scriptOpen(language).length : 0) : undefined;
    const why = (e instanceof Error ? e.message : String(e))
      .split('\n')[0]
      .replace(/^[a-z_]+:\s*/i, '')
      .replace(/\s*https:\/\/svelte\.dev\S*$/, '');
    return {
      ok: false,
      message: `${line !== undefined ? `Line ${line}${column !== undefined ? `, column ${column + 1}` : ''}: ` : ''}${why || 'it does not parse'}.`,
      ...(line !== undefined ? { line } : {}),
      ...(column !== undefined ? { column: column + 1 } : {})
    };
  }
}

/**
 * Whether an endpoint is always prerendered: it exports `const prerender = true` at the top level, which is the only way
 * a +server file is (layouts' options do not reach it). Missing, false, 'auto', anything computed or re-exported, and
 * text that does not parse all say no, so a static website's export is warned of it (#2141).
 */
export function endpointPrerenders(language: EndpointLanguage, text: string): boolean {
  let body: unknown[];
  try {
    if (language === 'js') body = parseModule(text, { ecmaVersion: 'latest', sourceType: 'module' }).body;
    else {
      if (/<\/script/i.test(text)) return false;
      body =
        (
          svelteCompiler().parse(`${scriptOpen(language)}${text}</script>`, { modern: true }).module?.content as
            { body?: unknown[] } | undefined
        )?.body ?? [];
    }
  } catch {
    return false;
  }
  type Node = {
    type?: string;
    declaration?: Node | null;
    declarations?: Node[];
    kind?: string;
    id?: Node;
    name?: string;
    init?: Node | null;
    value?: unknown;
    expression?: Node;
  };
  // `true as const` and `true satisfies boolean` are true too.
  const literal = (n: Node | null | undefined): unknown =>
    n?.type === 'TSAsExpression' || n?.type === 'TSSatisfiesExpression'
      ? literal(n.expression)
      : n?.type === 'Literal'
        ? n.value
        : undefined;
  return (body as Node[]).some(
    (n) =>
      n.type === 'ExportNamedDeclaration' &&
      n.declaration?.type === 'VariableDeclaration' &&
      n.declaration.kind === 'const' &&
      !!n.declaration.declarations?.some((d) => d.id?.type === 'Identifier' && d.id.name === 'prerender' && literal(d.init) === true)
  );
}

/**
 * The routes of the project's own endpoints that a static website cannot build (#2141): every one not always
 * prerendered (endpointPrerenders), one that cannot be read counted with them. `complete` is false when the list may
 * be missing some (endpointInventory).
 */
export async function staticExportEndpoints(dir: string): Promise<{ routes: string[]; complete: boolean }> {
  const { endpoints, complete } = await endpointInventory(dir);
  const routes: string[] = [];
  for (const ep of endpoints) {
    const r = await readEndpoint(dir, ep.file);
    if (!r.ok || !endpointPrerenders(ep.language, r.text)) routes.push(ep.route);
  }
  return { routes: [...new Set(routes)], complete };
}

/** What kind of answer a media type names, from a fixed list: never the endpoint's own words. */
function mediaType(header: string | undefined): EndpointMediaType | null {
  if (header === undefined) return null;
  const t = header.split(';', 1)[0].trim().toLowerCase();
  if (t === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(t)) return 'json';
  if (t === 'text/html') return 'html';
  if (t === 'text/plain') return 'text';
  if (t === 'application/xml' || t === 'text/xml' || /\+xml$/.test(t)) return 'xml';
  if (t === 'application/x-www-form-urlencoded' || t === 'multipart/form-data') return 'form';
  if (t === 'text/event-stream') return 'event-stream';
  if (/^(?:image|audio|video|font)\//.test(t) || t === 'application/octet-stream' || t === 'application/pdf') return 'binary';
  return 'other';
}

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
  /** Whether each file the run touched was there before the run touched it, so the card says what it did overall. */
  const existed = new Map<string, boolean>();
  const canceled = { ok: false as const, message: 'Canceled' };

  const apiEndpoints = async (): Promise<EndpointFile[]> => (await listEndpoints(dir)).filter((e) => isApiEndpointFile(e.file));
  const writeFailed = (w: { message: string; conflict?: string }): EndpointWriteResult => ({
    ok: false,
    message: w.message,
    ...(w.conflict ? { conflict: true } : {})
  });

  return {
    async list() {
      const no = await deps.blocked(false);
      if (no) return { ok: false, message: no };
      try {
        const [endpoints, environment, declarations] = await Promise.all([
          apiEndpoints(),
          readEndpointEnvironment(dir),
          readRunFile(dir, ENV_DECLARATIONS_FILE).catch(() => null)
        ]);
        // An edited copy of the panel's declarations is the developer's, as declare treats it.
        return {
          ok: true,
          endpoints,
          environment:
            environment.declarations === 'managed' && declarations !== null && declarations !== ENV_DECLARATIONS
              ? { ...environment, declarations: 'own' }
              : environment
        };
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

    check: endpointSyntax,

    async create(route, language: EndpointLanguage, text) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      const problem = newEndpointProblem(route);
      if (problem) return { ok: false, message: problem };
      if (Buffer.byteLength(text) > MAX_ENDPOINT_BYTES)
        return { ok: false, message: `An endpoint can be at most ${MAX_ENDPOINT_BYTES / 1024} KB.` };
      const syntax = endpointSyntax(language, text);
      if (!syntax.ok) return { ok: false, message: `The code does not parse, so nothing was saved. ${syntax.message}` };
      const file = endpointFileFor(route, language);
      const refused = await endpointRefusal(dir, file);
      if (refused) return { ok: false, message: refused };
      if (signal.aborted) return canceled;
      // Checked where nothing else writes meanwhile, so an endpoint the panel makes at the same route as this one, or one
      // SvelteKit cannot tell from it, is never made beside it.
      const taken = async () => {
        const no = await routeTaken(dir, route);
        return no?.startsWith(`${route} already has an endpoint`) ? `${no} Change it with update_endpoint.` : no;
      };
      const w = await session.writeRunFiles(runId, [{ path: file, expected: null, next: text }], deps.stillAllowed, taken);
      if (!w.ok) return writeFailed(w);
      if (!existed.has(file)) existed.set(file, false);
      // One the run deleted and made again was there all along: changed, if anything.
      done.set(file, existed.get(file) ? `Changed the ${route} endpoint (${file})` : `Made the ${route} endpoint (${file})`);
      return { ok: true, hash: endpointHash(text), endpoint: { file, route, language, methods: endpointMethods(text) } };
    },

    async save(file, text, expectedHash) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      if (!isApiEndpointFile(file)) return { ok: false, message: 'Name an endpoint under src/routes/api/, as list_endpoints gives it.' };
      const refused = await endpointRefusal(dir, file);
      if (refused) return { ok: false, message: refused };
      if (Buffer.byteLength(text) > MAX_ENDPOINT_BYTES)
        return { ok: false, message: `An endpoint can be at most ${MAX_ENDPOINT_BYTES / 1024} KB.` };
      const syntax = endpointSyntax(endpointLanguage(file), text);
      if (!syntax.ok) return { ok: false, message: `The code does not parse, so nothing was saved. ${syntax.message}` };
      let now: string | null;
      try {
        // Named as the project spells it, as list_endpoints gives it: another spelling of the same file is not it.
        if (!(await apiEndpoints()).some((e) => e.file === file))
          return { ok: false, message: `${file} is not one of the site's endpoints: name it as list_endpoints gives it.` };
        now = await readRunFile(dir, file);
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      if (now === null) return { ok: false, conflict: true, message: `${file} is not there any more.` };
      if (endpointHash(now) !== expectedHash)
        return { ok: false, conflict: true, message: `${file} changed since it was read. Read it again.` };
      if (signal.aborted) return canceled;
      const w = await session.writeRunFiles(runId, [{ path: file, expected: now, next: text }], deps.stillAllowed);
      if (!w.ok) return writeFailed(w);
      const route = endpointRoute(file);
      if (!existed.has(file)) existed.set(file, true);
      if (!done.has(file)) done.set(file, `Changed the ${route} endpoint (${file})`);
      return {
        ok: true,
        hash: endpointHash(text),
        endpoint: { file, route, language: endpointLanguage(file), methods: endpointMethods(text) }
      };
    },

    async remove(file, expectedHash) {
      const no = await deps.blocked(true);
      if (no) return { ok: false, message: no };
      if (!isApiEndpointFile(file)) return { ok: false, message: 'Name an endpoint under src/routes/api/, as list_endpoints gives it.' };
      const refused = await endpointRefusal(dir, file);
      if (refused) return { ok: false, message: refused };
      let now: string | null;
      try {
        // Named as the project spells it, as list_endpoints gives it: another spelling of the same file is not it.
        if (!(await apiEndpoints()).some((e) => e.file === file))
          return { ok: false, message: `${file} is not one of the site's endpoints: name it as list_endpoints gives it.` };
        now = await readRunFile(dir, file);
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      if (now === null) return { ok: false, conflict: true, message: `${file} is not there any more.` };
      if (endpointHash(now) !== expectedHash)
        return { ok: false, conflict: true, message: `${file} changed since it was read. Read it again.` };
      if (signal.aborted) return canceled;
      const w = await session.writeRunFiles(runId, [{ path: file, expected: now, next: null }], deps.stillAllowed);
      if (!w.ok) return { ok: false, message: w.message, ...(w.conflict ? { conflict: true as const } : {}) };
      const route = endpointRoute(file);
      if (!existed.has(file)) existed.set(file, true);
      // One this run made and then deleted leaves the site as it was: the card names neither.
      if (existed.get(file)) done.set(file, `Deleted the ${route} endpoint (${file})`);
      else done.delete(file);
      return { ok: true, file, route };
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
      // The declarations SvelteKit reads are written only while they are none, or exactly the panel's own: any other,
      // a copy of the panel's the developer has edited included, is theirs, and left as it is.
      const managed = (declarations === null || declarations === ENV_DECLARATIONS) && (await declarationsManaged(dir, declarations));
      if (added.length) {
        if (current.length + added.length > MAX_ENV_NAMES)
          return { ok: false, message: `A project can declare at most ${MAX_ENV_NAMES} variables here.` };
        const changes = [
          { path: ENV_NAMES_FILE, expected: namesText, next: envNamesJson([...current, ...added]) },
          ...(managed && declarations !== ENV_DECLARATIONS
            ? [{ path: ENV_DECLARATIONS_FILE, expected: declarations, next: ENV_DECLARATIONS }]
            : [])
        ];
        if (signal.aborted) return canceled;
        const w = await session.writeRunFiles(runId, changes, deps.stillAllowed);
        if (!w.ok) return { ok: false, message: w.message };
        deps.restartPreview();
        for (const n of added) done.set(`env:${n}`, `Declared the ${n} variable`);
      }
      try {
        const environment = await readEndpointEnvironment(dir);
        return { ok: true, declared: added, environment: managed ? environment : { ...environment, declarations: 'own' } };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
    },

    async test(req: EndpointTestRequest): Promise<EndpointTestResult> {
      const no = await deps.blocked(false);
      if (no) return { ok: false, message: no };
      const pathname = req.path.split(/[?#]/, 1)[0];
      if (!pathname.startsWith('/api/')) return { ok: false, message: "Test an address under /api/, where the site's endpoints are." };
      // Spelled plainly, as SvelteKit matches it: an escaped character could reach another route than the one checked.
      if (!/^\/api(?:\/[A-Za-z0-9._~!$&'()*+,;=:@-]+)+\/?$/.test(pathname))
        return {
          ok: false,
          message: 'Write the address plainly, in letters, numbers and - . _ ~, with no %-escapes; put anything else in the query.'
        };
      try {
        // Every endpoint of the project's that could answer, wherever it is: SvelteKit picks one, which must be among
        // the site's API endpoints this request may test (a route in a group above /api/ is not).
        const { endpoints: all, complete } = await endpointInventory(dir);
        // A list cut short (too many, too deep, a folder that could not be read) may leave out the one that would answer.
        if (!complete)
          return {
            ok: false,
            message:
              'Not every endpoint of the project could be listed, so which one would answer cannot be known, and no test request is sent. The author can test it in Site settings > Deployment and API endpoints > API endpoints.'
          };
        const answering = all.filter((e) => endpointAnswers(e.route, pathname));
        const api = all.filter((e) => isApiEndpointFile(e.file));
        if (!answering.length)
          return {
            ok: false,
            message: `No endpoint of the site answers at ${pathname}.${api.length ? ` Its endpoints: ${api.map((e) => e.route).join(', ')}.` : ' It has none yet.'}`
          };
        const outside = answering.find((e) => !isApiEndpointFile(e.file));
        if (outside)
          return {
            ok: false,
            message: `${outside.file} could answer at ${pathname}, and it is not one of the endpoints under src/routes/api/ this request may test.`
          };
      } catch (e) {
        return { ok: false, message: message(e) };
      }
      const origin = deps.preview();
      if (!origin)
        return {
          ok: false,
          retry: true,
          message: 'The preview is not running yet (it starts again after variables are declared). Send the request again in a moment.'
        };
      // Its own: never the Endpoints panel's request, which the panel calls off by itself.
      const job = new AbortController();
      const stop = () => job.abort();
      signal.addEventListener('abort', stop, { once: true });
      let r: Awaited<ReturnType<typeof sendEndpointRequest>>;
      try {
        if (signal.aborted) return canceled;
        r = await sendEndpointRequest(
          origin,
          {
            method: req.method,
            path: req.path,
            ...(req.body ? { headers: [['content-type', CONTENT_TYPES[req.contentType ?? 'json']]], body: req.body } : {})
          },
          { signal: job.signal, ...(deps.fetch ? { fetch: deps.fetch } : {}) }
        );
      } finally {
        signal.removeEventListener('abort', stop);
      }
      if (!r.ok) return { ok: false, message: r.message };
      // A kind from a fixed list: the header itself is the endpoint's own text.
      const type = mediaType(r.headers.find(([n]) => n.toLowerCase() === 'content-type')?.[1]);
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
      // Of a JSON answer, its kind and how many keys or items it has: never a key's name, which can be data too (an
      // address, a token). The keys the request expects are checked by name, below.
      const root = json ? kindOf(parsed) : undefined;
      const size = root === 'object' ? Object.keys(parsed as object).length : root === 'array' ? (parsed as unknown[]).length : undefined;
      const checks: EndpointTestCheck[] = [];
      const want = req.expect;
      if (want?.status !== undefined)
        checks.push({ check: `status ${want.status}`, passed: r.status === want.status, found: String(r.status) });
      for (const j of want?.json ?? []) {
        const v = json ? valueAt(parsed, j.path) : undefined;
        checks.push({
          check: `${j.path} is ${j.type}`,
          passed: v !== undefined && kindOf(v) === j.type,
          found: !json ? 'not JSON' : v === undefined ? 'missing' : kindOf(v)
        });
      }
      for (const text of want?.includes ?? []) checks.push({ check: `contains “${text}”`, passed: r.body.includes(text) });
      return {
        ok: true,
        status: r.status,
        ms: r.ms,
        contentType: type,
        bytes: Buffer.byteLength(r.body),
        truncated: r.truncated,
        json,
        ...(root ? { root } : {}),
        ...(size !== undefined ? { size } : {}),
        checks
      };
    },

    changes: () => [...done.values()]
  };
}
