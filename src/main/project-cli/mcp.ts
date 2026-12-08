/**
 * `siteorigin mcp` (#4577): the project CLI's commands (#4576) as a local MCP server for AI coding tools, launched by the
 * tool and speaking MCP over stdio: one JSON-RPC 2.0 message per line on standard input and output, nothing else on
 * standard output, and lifecycle messages on standard error.
 *
 * One server serves one project, the folder it was started in or named with `--project`, and nothing outside it: no
 * tool takes a path (the CLI's `project` is the server's own, and `apply` takes its operations inline, never from a
 * file), and a resource is one of the URIs the server lists, never a path to look up. Each tool is one command of the
 * command table (`pages.create` as `pages_create`) with that command's arguments, checked strictly, and it answers with
 * the CLI's own envelope. Writes plan unless `apply` is true, and a change that removes something needs `yes` too, as at
 * the terminal: the same `edit`, pipeline, save gate, lock and undo journal.
 *
 * Calls that read or write the project run one at a time, in the order they came, so a read never lands part way
 * through a write. When the client goes (its input ends, it stops reading) or a signal comes, nothing more is started
 * and the call running is let finish (a write is written whole or put back, and its lock let go) before the server
 * exits.
 */
import { promises as fs, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { ProjectState } from '@shared/types';
import { OPERATION_SCHEMAS } from '@shared/ops';
import { takeThemesDir, type CliOptions } from './cli';
import { COMMANDS, executeCommand, type CommandSpec } from './commands';
import { CliError, errorEnvelope, exitOf, type Envelope } from './envelope';
import { readSnapshot, requireProject } from './plan';
import { refusePending } from './transaction';
import { collectionPathOf, isCanonicalPath, MANIFEST_FILE } from '../project/documents';
import { sha } from '../project/fsutil';

/**
 * The MCP revisions this server speaks, newest first: a client asking for another is offered the newest. Not 2025-03-26,
 * the one revision whose receivers must take JSON-RPC batches.
 */
export const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2024-11-05'] as const;

export const SERVER_NAME = 'siteorigin-builder';

/** The largest message accepted, in characters: a batch of operations for a long page fits many times over. */
export const MAX_MESSAGE = 16 * 1024 * 1024;

/** The most project calls waiting their turn at once: more is a client that is not waiting for its answers. */
export const MAX_QUEUED = 64;

/**
 * How long answers still being written may hold up the end, once the call running has finished: a client that keeps its
 * output open without reading it never takes them.
 */
export const DRAIN_MS = 5000;

// JSON-RPC error codes, and MCP's for a resource that is not there.
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const RESOURCE_NOT_FOUND = -32002;

const INSTRUCTIONS = [
  "Reads and edits one SiteOrigin Builder project through the app's own validated edit pipeline, without touching its files by hand.",
  'Read siteorigin://project/summary for the project and its documents, siteorigin://project/documents/<path> for one document, and siteorigin://schema/operations/<type> for the JSON Schema of an operation `apply` takes.',
  'Every write tool only plans the change unless "apply": true is given; a change that removes something needs "yes": true as well. Plan first, read the plan, then apply.',
  "Every tool answers with the CLI's JSON envelope { schemaVersion, command, ok, dryRun, exitCode, result, diagnostics, error }; a refused change says why in error.message and diagnostics.",
  'Code components, library files and theme updates are changed in the SiteOrigin Builder app (schema lists the operations only the app makes).'
].join('\n');

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export type JsonSchema = Record<string, unknown>;

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: false };
}

/** A tool's name for a command: `pages.create` is `pages_create` (some clients turn tool names into function names, which take no dots). */
export const toolName = (command: string): string => command.replace(/\./g, '_');

/**
 * Writes that only add: anything else may change or take away what is there (a new page takes over an old address's
 * redirect).
 */
const ADDITIVE = new Set(['components.create']);

interface ToolEntry {
  spec: CommandSpec;
  /** The command's arguments without `project`, every other key refused. */
  args: z.ZodObject;
  /** Whether the command takes the project folder, which the server gives it. */
  takesProject: boolean;
  tool: McpTool;
}

function toolEntry(spec: CommandSpec): ToolEntry {
  const { project, ...shape } = spec.args.shape as Record<string, z.ZodType>;
  const args = z.strictObject(shape);
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(args, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
  const write = spec.access === 'write';
  const answers = "Answers with the CLI's JSON envelope.";
  const description = write
    ? [
        spec.summary,
        '',
        'Only plans the change, and writes nothing, unless "apply": true is given; a change that removes something needs "yes": true as well.',
        ...(spec.name === 'apply'
          ? ['The operations go in "operations"; siteorigin://schema/operations/<type> is the JSON Schema of each type.']
          : []),
        answers
      ].join('\n')
    : `${spec.summary}\n\nOnly reads. ${answers}`;
  return {
    spec,
    args,
    takesProject: project !== undefined,
    tool: {
      name: toolName(spec.name),
      title: spec.name,
      description,
      inputSchema,
      annotations: {
        title: spec.name,
        readOnlyHint: !write,
        ...(write ? { destructiveHint: !ADDITIVE.has(spec.name), idempotentHint: false } : {}),
        // Only the project: nothing a tool does reaches past its folder.
        openWorldHint: false
      }
    }
  };
}

/** One tool per command of the command table, in its order. */
export const listTools = (): McpTool[] => COMMANDS.map((c) => toolEntry(c).tool);

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export interface McpResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType: string;
  size?: number;
}

export const SCHEMA_URI = 'siteorigin://schema';
export const OPERATION_URI = 'siteorigin://schema/operations/';
export const SUMMARY_URI = 'siteorigin://project/summary';
export const DOCUMENT_URI = 'siteorigin://project/documents/';

const JSON_TYPE = 'application/json';

/** The resources that need no project: the commands and operations as `schema` describes them. */
function schemaResources(): McpResource[] {
  return [
    {
      uri: SCHEMA_URI,
      name: 'schema',
      title: 'Commands and operations',
      description: 'The commands (the tools), the operation types `apply` takes, and the operations only the app makes.',
      mimeType: JSON_TYPE
    },
    ...Object.keys(OPERATION_SCHEMAS)
      .sort()
      .map((type) => ({
        uri: `${OPERATION_URI}${type}`,
        name: `schema/operations/${type}`,
        title: `${type} operation`,
        description: `The JSON Schema of a ${type} operation.`,
        mimeType: JSON_TYPE
      }))
  ];
}

const summaryResource: McpResource = {
  uri: SUMMARY_URI,
  name: 'project/summary',
  title: 'Project summary',
  description: "The project's name, theme and counts, and a summary of each of its documents.",
  mimeType: JSON_TYPE
};

/** One canonical document, summarized: what it is, and the IDs and names that tell it from the others. */
export interface DocumentSummary {
  uri: string;
  path: string;
  kind: string;
  /** The file's size and SHA-256 as read: what an envelope's `beforeSha256` says for it. */
  bytes: number;
  sha256: string;
  description: string;
  [key: string]: unknown;
}

const SINGLE: Record<string, [kind: string, description: string]> = {
  [MANIFEST_FILE]: ['manifest', "The project's manifest: its ID and name."],
  'siteorigin/site.json': ['site', "The site's settings: its name, language, address, navigation and header and footer."],
  'siteorigin/tokens.json': ['tokens', "The site's style tokens: colors, type, spacing."],
  'siteorigin/assets.json': ['assets', "The library: the site's images, documents, fonts, video and audio."],
  'siteorigin/theme-lock.json': ['theme-lock', 'The theme release the project is pinned to.'],
  'siteorigin/brief.json': ['brief', "The site's brief."],
  'siteorigin/tasks.json': ['tasks', "The project's to-do list."],
  'siteorigin/handover.json': ['handover', 'The handover notes for whoever takes the site on.'],
  'siteorigin/published.json': ['published', 'The addresses the site was last exported with.'],
  'siteorigin/authors.json': ['authors', "The site's author profiles."]
};

/** What `path` holds, in `state`, or null for a path that is no JSON document of it. */
function summarizeDocument(path: string, state: ProjectState): ({ kind: string; description: string } & Record<string, unknown>) | null {
  const single = SINGLE[path];
  if (single) return { kind: single[0], description: single[1] };
  const page = /^siteorigin\/pages\/([^/]+)\.json$/.exec(path);
  if (page && Object.hasOwn(state.pages, page[1])) {
    const p = state.pages[page[1]];
    return { kind: 'page', id: p.id, title: p.title, route: p.route, description: `The page “${p.title}” at ${p.route}.` };
  }
  const component = /^siteorigin\/components\/([^/]+)\/component\.json$/.exec(path);
  if (component && Object.hasOwn(state.components, component[1])) {
    const c = state.components[component[1]];
    return {
      kind: 'component',
      id: c.id,
      name: c.name,
      componentKind: c.kind,
      owner: c.owner,
      description: `The ${c.owner === 'theme' ? "theme's" : 'project'} component “${c.name}”.`
    };
  }
  const inCollection = collectionPathOf(path);
  const collection = inCollection && state.collections && Object.hasOwn(state.collections, inCollection.collectionId);
  if (inCollection && collection) {
    const c = state.collections[inCollection.collectionId];
    if (inCollection.entryId === undefined)
      return {
        kind: 'collection',
        id: inCollection.collectionId,
        name: c.settings.name,
        entries: Object.keys(c.entries).length,
        description: `The settings of the collection “${c.settings.name}”.`
      };
    if (Object.hasOwn(c.entries, inCollection.entryId))
      return {
        kind: 'entry',
        id: inCollection.entryId,
        collectionId: inCollection.collectionId,
        description: `An entry of the collection “${c.settings.name}”.`
      };
  }
  return null;
}

interface Documents {
  state: ProjectState;
  /** The canonical JSON documents the project was read from, by path, with their text as read. */
  docs: Map<string, { text: string; summary: DocumentSummary }>;
  /** Documents of the project not served, because their file is another file under the document's name. */
  withheld: string[];
}

/**
 * Whether `rel` is a file of the project's own under its own name: a plain file with no other name (one hard link), on
 * a way down from the project's folder with no link on it. The reader takes a document through a link that stays in
 * the project, so a document's name can stand for another file of the project (`brief.json` for a JSON file of
 * credentials beside the site's code); its text is then not served. `folders` remembers the folders found plain.
 */
async function ownFile(root: string, rel: string, folders: Set<string>): Promise<boolean> {
  const parts = rel.split('/');
  try {
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      if (folders.has(folder)) continue;
      const st = await fs.lstat(join(root, folder));
      if (!st.isDirectory()) return false;
      folders.add(folder);
    }
    const st = await fs.lstat(join(root, rel));
    return st.isFile() && st.nlink === 1;
  } catch {
    return false;
  }
}

/**
 * The project's canonical JSON documents, as one read found them. Only documents of the project as it reads: a file is
 * one when its path is a canonical document's and the read took it into the project, under its own name (ownFile).
 * Code files (a project component's own source, a source's converter) are never offered, and nor are an external
 * source's settings, whose address can carry the endpoint's own credential (`?code=…`): the summary names each source by
 * its ID. A theme's component document holds the theme's code as the release ships it, and is served as it is.
 */
async function readDocuments(root: string): Promise<Documents> {
  await refusePending(root);
  const { state, raw } = await readSnapshot(root);
  const docs = new Map<string, { text: string; summary: DocumentSummary }>();
  const withheld: string[] = [];
  const folders = new Set<string>();
  for (const path of [...raw.keys()].sort()) {
    if (!isCanonicalPath(path) || !path.endsWith('.json')) continue;
    const what = summarizeDocument(path, state);
    if (!what) continue;
    if (!(await ownFile(root, path, folders))) {
      withheld.push(path);
      continue;
    }
    const text = raw.get(path)!;
    docs.set(path, {
      text,
      summary: { uri: `${DOCUMENT_URI}${path}`, path, ...what, bytes: Buffer.byteLength(text, 'utf8'), sha256: sha(text) }
    });
  }
  return { state, docs, withheld };
}

function projectSummary({ state, docs, withheld }: Documents) {
  const collections = Object.values(state.collections ?? {});
  return {
    projectId: state.manifest.projectId,
    name: state.site.name,
    themeId: state.site.themeId,
    counts: {
      pages: Object.keys(state.pages).length,
      components: Object.keys(state.components).length,
      collections: collections.length,
      entries: collections.reduce((n, c) => n + Object.keys(c.entries).length, 0),
      assets: Object.keys(state.assets.assets).length,
      documents: docs.size
    },
    documents: [...docs.values()].map((d) => d.summary),
    // Named only: their settings are not served (readDocuments).
    sources: Object.keys(state.sources ?? {}).sort(),
    // Documents read through a link or another name, which are not served: the app reads them; this server does not.
    ...(withheld.length ? { withheld } : {})
  };
}

// ---------------------------------------------------------------------------
// Reading lines
// ---------------------------------------------------------------------------

/**
 * Split a stream into lines, holding at most `max` characters of any one: a longer line is dropped through its
 * newline, unread, and reported once. Ends (once) when the stream ends, closes or fails.
 */
export function readLines(
  input: NodeJS.ReadableStream,
  max: number,
  on: { line(line: string): void; oversized(): void; end(reason: 'end' | 'error'): void }
): void {
  let buffer = '';
  let dropping = false;
  let ended = false;
  const finish = (reason: 'end' | 'error') => {
    if (ended) return;
    ended = true;
    on.end(reason);
  };
  const emit = (line: string) => on.line(line.endsWith('\r') ? line.slice(0, -1) : line);
  input.setEncoding('utf8');
  input.on('data', (chunk: string) => {
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf('\n', start);
      const piece = chunk.slice(start, nl === -1 ? undefined : nl);
      if (dropping) {
        if (nl !== -1) dropping = false;
      } else if (buffer.length + piece.length > max) {
        buffer = '';
        dropping = nl === -1;
        on.oversized();
      } else if (nl === -1) buffer += piece;
      else {
        emit(buffer + piece);
        buffer = '';
      }
      if (nl === -1) break;
      start = nl + 1;
    }
  });
  input.on('end', () => {
    if (buffer && !dropping) emit(buffer);
    buffer = '';
    finish('end');
  });
  input.on('close', () => finish('end'));
  input.on('error', () => finish('error'));
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

export interface ServerOptions {
  /** The project's folder, as a real path: every call is about it, and nothing else. */
  root: string;
  /** Write one message line to the client; settles once it has been handed on (or could not be). */
  write: (line: string) => Promise<void>;
  /** A lifecycle message, for standard error. */
  log?: (message: string) => void;
  version?: string;
  /** Run one command of the table: `executeCommand`, unless a test puts something in its place. */
  execute?: (name: string, args: Record<string, unknown>) => Promise<Envelope>;
  /** DRAIN_MS, unless a test shortens it. */
  drainMs?: number;
}

type Id = string | number;
type Message = { jsonrpc: '2.0'; id?: Id; result?: unknown; error?: { code: number; message: string; data?: unknown } };

export interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent: Envelope;
  isError?: true;
}

/** An envelope as a tool's result: the envelope itself, and the same JSON as text; an error when it is not ok. */
export const toolResult = (env: Envelope): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(env) }],
  structuredContent: env,
  ...(env.ok ? {} : { isError: true as const })
});

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A string, or an integer JSON.parse keeps exactly (a larger one could stand for two ids). */
const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isSafeInteger(v));
const idKey = (id: Id) => `${typeof id}:${id}`;
const ok = (id: Id, result: unknown): Message => ({ jsonrpc: '2.0', id, result });
/** An error answer; one to a message whose id could not be read carries none. */
const fail = (id: Id | null, code: number, message: string, data?: unknown): Message => ({
  jsonrpc: '2.0',
  ...(id === null ? {} : { id }),
  error: { code, message, ...(data === undefined ? {} : { data }) }
});
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An answer to send, and the request id it holds while it is worked out and written. */
interface Answer {
  message: Message | null;
  key?: string;
}

/** A call waiting its turn, or running: cancelled, it is not started, or its answer is not sent. */
interface Call {
  cancelled: boolean;
}

export class ProjectMcpServer {
  private readonly opts: ServerOptions;
  private readonly tools = new Map(COMMANDS.map((c) => [toolName(c.name), toolEntry(c)]));
  private readonly execute: (name: string, args: Record<string, unknown>) => Promise<Envelope>;
  private initialized = false;
  private ending: Promise<void> | null = null;
  /** The project calls, one after the other: the last one in line settles when everything before it has. */
  private line: Promise<unknown> = Promise.resolve();
  private queued = 0;
  /** The project call running now, if any: what the end waits for. */
  private running: Promise<unknown> | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  /** Calls not yet answered, by request id. */
  private readonly calls = new Map<string, Call>();
  /** Request ids whose answers are still being worked out or written: one reused meanwhile would be ambiguous. */
  private readonly live = new Set<string>();

  constructor(opts: ServerOptions) {
    this.opts = opts;
    this.execute = opts.execute ?? executeCommand;
  }

  private log(message: string) {
    this.opts.log?.(`siteorigin mcp: ${message}`);
  }

  /** Take one line from the client. */
  handle(line: string): void {
    if (this.ending || !line.trim()) return;
    this.track(this.receive(line));
  }

  /** A line longer than MAX_MESSAGE arrived and was dropped unread (readLines). */
  oversized(): void {
    if (this.ending) return;
    this.track(
      Promise.resolve({ message: fail(null, INVALID_REQUEST, `A message may be at most ${MAX_MESSAGE} characters; that one was dropped.`) })
    );
  }

  private track(answer: Promise<Answer>) {
    const work = answer.then(
      async ({ message, key }) => {
        try {
          if (message) await this.opts.write(JSON.stringify(message));
        } catch (e) {
          this.log(`an answer could not be written: ${messageOf(e)}`);
        } finally {
          // The id is free again only once its answer has been written.
          if (key) this.live.delete(key);
        }
      },
      (e: unknown) => this.log(`a message could not be answered: ${messageOf(e)}`)
    );
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  private async receive(line: string): Promise<Answer> {
    const answer = (message: Message | null): Answer => ({ message });
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return answer(fail(null, PARSE_ERROR, 'The line is not JSON.'));
    }
    if (Array.isArray(msg)) return answer(fail(null, INVALID_REQUEST, 'Batches are not supported: send one message per line.'));
    if (!isRecord(msg)) return answer(fail(null, INVALID_REQUEST, 'A message is a JSON-RPC 2.0 object ("jsonrpc": "2.0").'));
    // An id still in use is dropped before anything could be answered under it: every answer would carry the same id as
    // the first request's.
    if (isId(msg.id) && this.live.has(idKey(msg.id))) {
      this.log(`request id ${JSON.stringify(msg.id)} is still in use; the message reusing it was dropped`);
      return answer(null);
    }
    const readable = isId(msg.id) ? msg.id : null;
    if (msg.jsonrpc !== '2.0') return answer(fail(readable, INVALID_REQUEST, 'A message is a JSON-RPC 2.0 object ("jsonrpc": "2.0").'));
    if (typeof msg.method !== 'string') {
      // An answer to a request: this server sends none, so there is nothing to match it to.
      if ('result' in msg || 'error' in msg) return answer(null);
      return answer(fail(readable, INVALID_REQUEST, 'A request or notification has a "method".'));
    }
    if (!('id' in msg)) {
      this.notification(msg.method, msg.params);
      return answer(null);
    }
    if (!isId(msg.id)) return answer(fail(null, INVALID_REQUEST, 'A request\'s "id" is a string or an integer.'));
    const key = idKey(msg.id);
    this.live.add(key);
    if (msg.params !== undefined && !isRecord(msg.params)) return { message: fail(msg.id, INVALID_PARAMS, '"params" is an object.'), key };
    return { message: await this.request(msg.id, msg.method, msg.params ?? {}), key };
  }

  private notification(method: string, params: unknown) {
    if (method !== 'notifications/cancelled') return;
    const id = isRecord(params) ? params.requestId : undefined;
    const call = isId(id) ? this.calls.get(idKey(id)) : undefined;
    if (!call) return;
    // Waiting, it is never started. Running, it runs on to its end (a write is written whole or put back), and the
    // client gets no answer to it.
    call.cancelled = true;
    this.log(`request ${JSON.stringify(id)} was canceled by the client; it is not answered`);
  }

  private async request(id: Id, method: string, params: Record<string, unknown>): Promise<Message | null> {
    if (method === 'ping') return ok(id, {});
    if (method === 'initialize') return this.initialize(id, params);
    if (!this.initialized) return fail(id, INVALID_REQUEST, 'Send "initialize" first.');
    switch (method) {
      case 'tools/list':
        return ok(id, { tools: [...this.tools.values()].map((t) => t.tool) });
      case 'tools/call':
        return this.callTool(id, params);
      case 'resources/list':
        return this.inTurn(id, async () => ok(id, { resources: await this.listResources() }));
      case 'resources/templates/list':
        return ok(id, { resourceTemplates: [] });
      case 'resources/read':
        return this.readResource(id, params);
      default:
        return fail(id, METHOD_NOT_FOUND, `There is no method "${method.slice(0, 100)}".`);
    }
  }

  private initialize(id: Id, params: Record<string, unknown>): Message {
    if (this.initialized) return fail(id, INVALID_REQUEST, 'This connection is already initialized.');
    const asked = params.protocolVersion;
    if (typeof asked !== 'string' || !asked)
      return fail(id, INVALID_PARAMS, '"protocolVersion" is the MCP revision the client speaks, such as "2025-11-25".');
    if (!isRecord(params.capabilities)) return fail(id, INVALID_PARAMS, '"capabilities" is an object: what the client supports.');
    const info = params.clientInfo;
    if (!isRecord(info) || typeof info.name !== 'string' || !info.name || typeof info.version !== 'string')
      return fail(id, INVALID_PARAMS, '"clientInfo" is { "name", "version" }: the client\'s own.');
    this.initialized = true;
    const version = (MCP_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_VERSIONS[0];
    this.log(`${info.name.slice(0, 100)} connected (MCP ${version}) to ${this.opts.root}`);
    return ok(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, title: 'SiteOrigin Builder project', version: this.opts.version ?? '0.0.0' },
      instructions: INSTRUCTIONS
    });
  }

  /**
   * Run `fn` when the project calls before it have finished, as request `id`: never once the server is ending or the
   * client has cancelled it, and with no answer for one cancelled while it ran.
   */
  private inTurn(id: Id, fn: () => Promise<Message>): Promise<Message | null> {
    if (this.queued >= MAX_QUEUED)
      return Promise.resolve(fail(id, INTERNAL_ERROR, 'Too many requests are waiting: wait for their answers.'));
    const call: Call = { cancelled: false };
    const key = idKey(id);
    this.calls.set(key, call);
    this.queued++;
    const turn = this.line.then(async () => {
      this.queued--;
      if (this.ending || call.cancelled) return null;
      const run = fn();
      this.running = run;
      try {
        return await run;
      } finally {
        this.running = null;
      }
    });
    // The next in line waits for this one however it ends.
    this.line = turn.catch(() => undefined);
    return turn
      .then(
        (message) => (call.cancelled ? null : message),
        (e: unknown) => (call.cancelled ? null : fail(id, INTERNAL_ERROR, messageOf(e)))
      )
      .finally(() => this.calls.delete(key));
  }

  private callTool(id: Id, params: Record<string, unknown>): Promise<Message | null> | Message {
    const name = params.name;
    if (typeof name !== 'string' || !name) return fail(id, INVALID_PARAMS, '"name" is the tool to call.');
    const entry = this.tools.get(name);
    if (!entry) return fail(id, INVALID_PARAMS, `There is no tool "${name.slice(0, 100)}": tools/list lists them.`);
    // Left out, a tool has no arguments; anything but an object is not arguments (null is not "none").
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!isRecord(args)) return fail(id, INVALID_PARAMS, '"arguments" is an object.');
    return this.inTurn(id, async () => ok(id, toolResult(await this.runTool(entry, args))));
  }

  /** One tool call, as the CLI's envelope: what the command answered, or why it could not run. */
  private async runTool({ spec, args: schema, takesProject }: ToolEntry, args: Record<string, unknown>): Promise<Envelope> {
    // Planned only unless apply is exactly true, as the command itself reads it.
    const dryRun = spec.access === 'write' && args.apply !== true;
    try {
      if (Object.hasOwn(args, 'project'))
        throw new CliError(
          'USAGE',
          `This server serves one project, ${this.opts.root}, so no tool takes "project": start another server (siteorigin mcp --project <folder>) for another.`
        );
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        throw new CliError('USAGE', parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
      return await this.execute(spec.name, takesProject ? { ...parsed.data, project: this.opts.root } : parsed.data);
    } catch (e) {
      const err = e instanceof CliError ? e : new CliError('INTERNAL', `The command failed: ${messageOf(e)}`);
      return errorEnvelope(spec.name, err, dryRun);
    }
  }

  private async listResources(): Promise<McpResource[]> {
    const fixed = [summaryResource, ...schemaResources()];
    let documents: Documents;
    try {
      documents = await readDocuments(this.opts.root);
    } catch (e) {
      // A project that cannot be read now still has its schemas; reading its summary says why it cannot be read.
      this.log(`the project's documents could not be listed: ${messageOf(e)}`);
      return fixed;
    }
    return [
      ...fixed,
      ...[...documents.docs.values()].map(({ summary }) => ({
        uri: summary.uri,
        name: summary.path,
        title: summary.path,
        description: summary.description,
        mimeType: JSON_TYPE,
        size: summary.bytes
      }))
    ];
  }

  private readResource(id: Id, params: Record<string, unknown>): Promise<Message | null> | Message {
    const uri = params.uri;
    if (typeof uri !== 'string' || !uri) return fail(id, INVALID_PARAMS, '"uri" is the resource to read.');
    const contents = (text: string) => ok(id, { contents: [{ uri, mimeType: JSON_TYPE, text }] });
    const missing = () => fail(id, RESOURCE_NOT_FOUND, `There is no resource "${uri.slice(0, 200)}": resources/list lists them.`, { uri });
    if (uri === SCHEMA_URI || (uri.startsWith(OPERATION_URI) && Object.hasOwn(OPERATION_SCHEMAS, uri.slice(OPERATION_URI.length)))) {
      const operation = uri === SCHEMA_URI ? undefined : uri.slice(OPERATION_URI.length);
      return this.schemaContents(operation).then(contents, (e: unknown) => fail(id, INTERNAL_ERROR, messageOf(e)));
    }
    if (uri !== SUMMARY_URI && !uri.startsWith(DOCUMENT_URI)) return missing();
    return this.inTurn(id, async () => {
      let documents: Documents;
      try {
        documents = await readDocuments(this.opts.root);
      } catch (e) {
        const err = e instanceof CliError ? e : new CliError('INTERNAL', messageOf(e));
        return fail(id, INTERNAL_ERROR, err.message, { code: err.code, exitCode: exitOf(err.code), paths: err.extra.paths ?? [] });
      }
      if (uri === SUMMARY_URI) return contents(JSON.stringify(projectSummary(documents), null, 2));
      // Looked up by the whole URI, as listed: a URI is never a path to follow.
      const doc = documents.docs.get(uri.slice(DOCUMENT_URI.length));
      return doc && doc.summary.uri === uri ? contents(doc.text) : missing();
    });
  }

  private async schemaContents(operation: string | undefined): Promise<string> {
    const env = await executeCommand('schema', operation === undefined ? {} : { operation });
    return JSON.stringify(env.result, null, 2);
  }

  /**
   * End: take nothing more, start nothing that is waiting, and let the project call running finish (a write is written
   * whole or put back, its lock let go), then let the answers being written go out for a moment. Every call gets the
   * same promise.
   */
  end(reason: string): Promise<void> {
    this.ending ??= (async () => {
      this.log(`${reason}${this.running ? '; finishing the call that is running' : ''}`);
      // However long it takes: a write is never cut short.
      await this.running?.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...this.inFlight]),
        new Promise((r) => (timer = setTimeout(r, this.opts.drainMs ?? DRAIN_MS)))
      ]);
      clearTimeout(timer);
    })();
    return this.ending;
  }
}

// ---------------------------------------------------------------------------
// Running it
// ---------------------------------------------------------------------------

export interface McpIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  /** Where SIGINT, SIGTERM and SIGHUP arrive: the process. */
  signals: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
}

export const MCP_USAGE = [
  'Usage: siteorigin mcp [--project <folder>] [--themes-dir <folder>]',
  '',
  "Serves the project's commands to an AI coding tool as a local MCP server: one JSON-RPC message a line on standard",
  'input and output. The project is the folder named, or the current folder. Write tools only plan a change unless',
  'they are given "apply": true, and one that removes something needs "yes": true as well.',
  "The project's theme is read from the themes installed in SiteOrigin Builder as the server starts, or from",
  '--themes-dir, a folder that holds theme releases.',
  '',
  'A tool runs it as a command, such as: node /path/to/siteorigin.mjs mcp --project /path/to/project'
].join('\n');

const SIGNAL_EXIT: Record<string, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

/** `--project <folder>` (or `--project=<folder>`) and `--themes-dir <folder>`, and nothing else, or why not. */
function parseArgs(argv: readonly string[]): { project: string; themesDir?: string } | { help: true } | { error: string } {
  let words: string[];
  let themesDir: string | undefined;
  try {
    ({ rest: words, themesDir } = takeThemesDir(argv));
  } catch (e) {
    return { error: messageOf(e) };
  }
  let project: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '--help' || word === '-h' || word === 'help') return { help: true };
    const [flag, inline] = word.split(/=(.*)/s, 2);
    if (flag !== '--project')
      return { error: `Unknown argument ${word} for \`mcp\`: it takes --project <folder> and --themes-dir <folder>.` };
    if (project !== undefined) return { error: '--project is given twice.' };
    const value = inline ?? words[++i];
    // An empty value (a setting left blank) names no folder, never the current one.
    if (!value || (inline === undefined && value.startsWith('--')))
      return { error: '--project needs a folder (give one that starts with -- as --project=<folder>).' };
    project = value;
  }
  return { project: project ?? '.', ...(themesDir !== undefined ? { themesDir } : {}) };
}

/**
 * Run `siteorigin mcp` until the client goes or a signal comes; settles with the exit code: 0 when the client closed
 * its input, 128 and the signal's number after a signal, the CLI's own codes for a server that could not start.
 */
export async function runMcp(
  argv: readonly string[],
  io: McpIo,
  { loadThemes, ...opts }: Pick<ServerOptions, 'version' | 'execute'> & CliOptions = {}
): Promise<number> {
  const say = (text: string) => void io.stderr.write(`${text}\n`);
  const args = parseArgs(argv);
  if ('help' in args) {
    io.stdout.write(`${MCP_USAGE}\n`);
    return 0;
  }
  if ('error' in args) {
    say(`error: ${args.error}`);
    return exitOf('USAGE');
  }
  let root: string;
  try {
    root = realpathSync(resolve(args.project));
    requireProject(root);
  } catch (e) {
    const err =
      e instanceof CliError
        ? e
        : new CliError('INVALID_PROJECT', `${resolve(args.project)} is not a SiteOrigin Builder project: ${messageOf(e)}`);
    say(`error: ${err.message}`);
    return exitOf(err.code);
  }
  try {
    // Read once, as the server starts: a theme installed while it runs is read by the next server.
    await loadThemes?.(args.themesDir);
  } catch (e) {
    const err = e instanceof CliError ? e : new CliError('INTERNAL', `The themes could not be read: ${messageOf(e)}`);
    say(`error: ${err.message}`);
    return exitOf(err.code);
  }

  let gone = false;
  // A client that stopped reading standard error does not end the session: lifecycle messages are dropped from then on.
  let quiet = false;
  io.stderr.on('error', () => (quiet = true));
  const server = new ProjectMcpServer({
    ...opts,
    root,
    write: (line) =>
      new Promise<void>((done) => {
        if (gone) return done();
        try {
          io.stdout.write(`${line}\n`, () => done());
        } catch {
          done();
        }
      }),
    log: (message) => {
      if (!quiet) io.stderr.write(`${message}\n`);
    }
  });

  return new Promise<number>((settled) => {
    let code = 0;
    let finishing = false;
    const settle = () => {
      for (const [signal, handler] of handlers) io.signals.off(signal, handler);
      settled(code);
    };
    const finish = (reason: string, exit = 0) => {
      if (finishing) return;
      finishing = true;
      code = exit;
      void server.end(reason).then(() => {
        if (gone) return settle();
        // Settled once standard output has taken the last answer, and soon regardless.
        const timer = setTimeout(settle, 2000);
        io.stdout.write('', () => {
          clearTimeout(timer);
          settle();
        });
      });
    };
    // Held until the end: a signal while the call running finishes does not cut it short either, and is said in the
    // exit code.
    const handlers = Object.keys(SIGNAL_EXIT).map(
      (signal) =>
        [
          signal,
          () => {
            if (finishing) code = SIGNAL_EXIT[signal];
            finish(`got ${signal}`, SIGNAL_EXIT[signal]);
          }
        ] as const
    );
    for (const [signal, handler] of handlers) io.signals.on(signal, handler);
    io.stdout.on('error', () => {
      gone = true;
      finish('the client stopped reading');
    });
    readLines(io.stdin, MAX_MESSAGE, {
      line: (line) => server.handle(line),
      oversized: () => server.oversized(),
      end: (reason) => finish(reason === 'error' ? "the client's input failed" : 'the client closed its input', reason === 'error' ? 1 : 0)
    });
  });
}
