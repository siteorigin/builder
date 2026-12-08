/**
 * `siteorigin mcp` (#4577): the project CLI's commands as a local stdio MCP server. Its tools come from the command
 * table and answer with the CLI's own envelope; writes plan unless `apply` is true and removals need `yes`; nothing
 * reaches outside the project's folder or reads a secret; project calls run one at a time; and the server lets the
 * call running finish, and starts nothing more, when its client goes or a signal comes.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { stateToDocs } from '../../src/main/project/documents';
import { runCli } from '../../src/main/project-cli/cli';
import { COMMANDS, executeCommand } from '../../src/main/project-cli/commands';
import { okEnvelope, type Envelope } from '../../src/main/project-cli/envelope';
import {
  INVALID_PARAMS,
  INVALID_REQUEST,
  MCP_VERSIONS,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  ProjectMcpServer,
  RESOURCE_NOT_FOUND,
  runMcp,
  toolName
} from '../../src/main/project-cli/mcp';

/** When on, the CLI's claim on its own new lock fails, as on a full disk; claims on another's lock are made as ever. */
const claimFailure = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/main/project/project-lock', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/project/project-lock')>();
  return {
    ...real,
    claimLock: (...args: Parameters<typeof real.claimLock>) =>
      claimFailure.on && args[1] === args[2].holder
        ? Promise.reject(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))
        : real.claimLock(...args)
  };
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

/** A starter project on disk, as the app writes one, at its real path. */
function project(state: ProjectState = createStarterState('business', 'Harbour', false)): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-mcp-')));
  dirs.push(dir);
  for (const [p, t] of stateToDocs(state)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
}

/** Every file under `dir` with its content's hash. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = sha(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

type Message = {
  jsonrpc: '2.0';
  id?: string | number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

const INIT = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } };

/** `runMcp` on in-memory streams: lines in, answers out by id, and the exit code once it ends. */
function serve(argv: string[], execute?: (name: string, args: Record<string, unknown>) => Promise<Envelope>) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const signals = new EventEmitter();
  const answers: Message[] = [];
  const waiting = new Map<string | number, (m: Message) => void>();
  let rest = '';
  let raw = '';
  stdout.setEncoding('utf8');
  stdout.on('data', (chunk: string) => {
    raw += chunk;
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('{')) continue; // Usage, for --help; anything else fails the line checks below.
      const m = JSON.parse(line) as Message;
      answers.push(m);
      if (m.id !== undefined) waiting.get(m.id)?.(m);
    }
  });
  let errors = '';
  stderr.setEncoding('utf8');
  stderr.on('data', (c: string) => (errors += c));
  const exited = runMcp(argv, { stdin, stdout, stderr, signals }, { execute });
  let next = 1;
  const send = (message: unknown) => stdin.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  const request = (method: string, params?: unknown): Promise<Message> => {
    const id = next++;
    const answered = new Promise<Message>((r) => waiting.set(id, r));
    send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    return answered;
  };
  const call = async (name: string, args?: Record<string, unknown>) => {
    const m = await request('tools/call', { name, ...(args === undefined ? {} : { arguments: args }) });
    if (m.error) throw new Error(`tools/call failed: ${m.error.message}`);
    return m.result as { content: { type: string; text: string }[]; structuredContent: Envelope; isError?: true };
  };
  return { stdin, signals, answers, exited, send, request, call, stdout: () => raw, stderr: () => errors };
}

async function connected(dir: string, execute?: (name: string, args: Record<string, unknown>) => Promise<Envelope>) {
  const s = serve(['--project', dir], execute);
  const init = await s.request('initialize', INIT);
  expect(init.result).toMatchObject({ protocolVersion: '2025-11-25' });
  s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return s;
}

const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setTimeout(r, 20));

describe('starting', () => {
  it('serves only a project folder, and says why not on standard error with the CLI exit codes', async () => {
    const empty = realpathSync(mkdtempSync(join(tmpdir(), 'so-mcp-empty-')));
    dirs.push(empty);
    const notProject = serve(['--project', empty]);
    expect(await notProject.exited).toBe(3);
    expect(notProject.stderr()).toContain('not a SiteOrigin Builder project');
    expect(notProject.answers).toEqual([]);

    const missing = serve(['--project', join(empty, 'nowhere')]);
    expect(await missing.exited).toBe(3);

    for (const argv of [['--json'], ['--project'], ['--project='], ['--project', ''], ['--project', 'a', '--project', 'b'], ['extra']]) {
      const bad = serve(argv);
      expect(await bad.exited).toBe(2);
      expect(bad.stderr()).toMatch(/^error: /);
    }
  });

  it('prints its usage for --help, without a project', async () => {
    const help = serve(['--help']);
    expect(await help.exited).toBe(0);
    expect(help.stdout()).toMatch(/^Usage: siteorigin mcp \[--project <folder>\]/);
  });

  it('is named in the CLI help', async () => {
    let out = '';
    expect(await runCli(['help'], { stdout: (t) => (out += t), stderr: () => undefined, stdin: async () => '' })).toBe(0);
    expect(out).toContain('mcp [--project <folder>]');
  });
});

describe('the protocol', () => {
  it('negotiates a revision, answers ping before initialize and nothing else', async () => {
    const s = serve(['--project', project()]);
    expect((await s.request('ping')).result).toEqual({});
    expect((await s.request('tools/list')).error).toMatchObject({ code: INVALID_REQUEST });
    const init = await s.request('initialize', { ...INIT, protocolVersion: '1999-01-01' });
    expect(init.result).toMatchObject({
      protocolVersion: MCP_VERSIONS[0],
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: 'siteorigin-builder' }
    });
    expect((await s.request('initialize', INIT)).error).toMatchObject({ code: INVALID_REQUEST });
    expect((await s.request('nope')).error).toMatchObject({ code: METHOD_NOT_FOUND });
    expect((await s.request('tools/call', { name: 'frobnicate' })).error).toMatchObject({ code: INVALID_PARAMS });
    expect((await s.request('tools/call', { name: 'doctor', arguments: [] })).error).toMatchObject({ code: INVALID_PARAMS });
    expect((await s.request('resources/templates/list')).result).toEqual({ resourceTemplates: [] });
    s.send('{not json');
    s.send('[{"jsonrpc":"2.0","id":99,"method":"ping"}]');
    s.stdin.end();
    expect(await s.exited).toBe(0);
    expect(s.answers.filter((m) => m.id === undefined).map((m) => m.error?.code)).toEqual([PARSE_ERROR, INVALID_REQUEST]);
  });
});

describe('tools', () => {
  it('are the command table, each with its arguments, no project, and nothing else', async () => {
    const s = await connected(project());
    const { tools } = (await s.request('tools/list')).result as {
      tools: { name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[];
    };
    expect(tools.map((t) => t.name)).toEqual(COMMANDS.map((c) => toolName(c.name)));
    expect(new Set(tools.map((t) => t.name)).size).toBe(COMMANDS.length);
    const ajv = new Ajv2020({ strict: false });
    for (const [i, tool] of tools.entries()) {
      const spec = COMMANDS[i];
      const properties = tool.inputSchema.properties as Record<string, { default?: unknown }>;
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(Object.keys(properties).sort()).toEqual(
        Object.keys(spec.args.shape)
          .filter((k) => k !== 'project')
          .sort()
      );
      expect(ajv.validateSchema(tool.inputSchema)).toBe(true);
      expect(tool.annotations).toMatchObject({ readOnlyHint: spec.access === 'read', openWorldHint: false });
      if (spec.access === 'write') {
        expect(properties.apply).toMatchObject({ default: false });
        expect(properties.yes).toMatchObject({ default: false });
      }
    }
    expect(tools.find((t) => t.name === 'pages_delete')!.annotations).toMatchObject({ destructiveHint: true });
    // A new page takes over an old address's redirect: only a new component is purely additive.
    expect(tools.find((t) => t.name === 'pages_create')!.annotations).toMatchObject({ destructiveHint: true });
    expect(tools.find((t) => t.name === 'components_create')!.annotations).toMatchObject({ destructiveHint: false });
  });

  it("answer with the CLI's own envelope", async () => {
    const dir = project();
    const s = await connected(dir);
    for (const [name, words] of [
      ['doctor', ['doctor', '--project', dir]],
      ['list_pages', ['list', 'pages', '--project', dir]],
      ['schema', ['schema']]
    ] as const) {
      let out = '';
      const exit = await runCli([...words, '--json'], {
        stdout: (t) => (out += t),
        stderr: () => undefined,
        stdin: async () => ''
      });
      expect(exit).toBe(0);
      const result = await s.call(name);
      expect(result.structuredContent).toEqual(JSON.parse(out));
      expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
      expect(result.isError).toBeUndefined();
    }
  });

  it('only plan a write unless apply is true, and write it with apply', async () => {
    const dir = project();
    const s = await connected(dir);
    const before = tree(dir);

    const plan = await s.call('pages_create', { title: 'Services' });
    expect(plan.structuredContent).toMatchObject({ command: 'pages.create', ok: true, dryRun: true, result: { status: 'planned' } });
    expect(tree(dir)).toEqual(before);

    // A switch is exactly true: anything else is refused, never taken for a yes; and so is any argument a tool does not take.
    for (const args of [{ apply: 'true' }, { apply: 1 }, { apply: null }, { apply: true, yes: 'true' }, { apply: true, frobnicate: 1 }]) {
      const refused = await s.call('pages_create', { title: 'Services', ...args });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ ok: false, exitCode: 2, error: { code: 'USAGE' } });
    }
    expect(tree(dir)).toEqual(before);

    const made = await s.call('pages_create', { title: 'Services', apply: true });
    expect(made.structuredContent).toMatchObject({ ok: true, dryRun: false, result: { status: 'applied' } });
    const pages = (await s.call('list_pages')).structuredContent.result as { items: { route: string }[] };
    expect(pages.items.map((p) => p.route)).toContain('/services/');

    const ops = await s.call('apply', { operations: [{ type: 'page.create', title: 'Team' }] });
    expect(ops.structuredContent).toMatchObject({ command: 'apply', dryRun: true, result: { status: 'planned' } });
  });

  it('need yes as well as apply to remove something', async () => {
    const dir = project();
    const s = await connected(dir);
    const made = await s.call('pages_create', { title: 'Services', apply: true });
    const { pageId } = (made.structuredContent.result as { results: { pageId: string }[] }).results[0];
    const before = tree(dir);

    const plan = await s.call('pages_delete', { pageId });
    expect(plan.structuredContent).toMatchObject({ dryRun: true, result: { status: 'planned', requiresYes: true } });
    const refused = await s.call('pages_delete', { pageId, apply: true });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ ok: false, dryRun: false, exitCode: 4, error: { code: 'CONFIRMATION_REQUIRED' } });
    // A removal inside a batch of operations is held to the same.
    const batch = await s.call('apply', { operations: [{ type: 'page.remove', pageId }], apply: true });
    expect(batch.structuredContent).toMatchObject({ error: { code: 'CONFIRMATION_REQUIRED' } });
    expect(tree(dir)).toEqual(before);

    const removed = await s.call('pages_delete', { pageId, apply: true, yes: true });
    expect(removed.structuredContent).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(existsIn(dir, `siteorigin/pages/${pageId}.json`)).toBe(false);
  });

  it('take no project and no file: the server serves the one project it was started with', async () => {
    const dir = project();
    const other = project();
    const s = await connected(dir);
    const before = tree(other);
    const elsewhere = await s.call('pages_create', { title: 'Elsewhere', project: other, apply: true });
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.structuredContent).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    expect(elsewhere.structuredContent.error!.message).toContain('no tool takes "project"');
    const read = await s.call('list_pages', { project: '/' });
    expect(read.structuredContent).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    const file = await s.call('apply', { file: '/etc/passwd' });
    expect(file.structuredContent).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    const both = await s.call('apply', { operations: [{ type: 'page.create', title: 'X' }], file: join(other, 'ops.json'), apply: true });
    expect(both.structuredContent).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    expect(file.structuredContent.error!.message).toContain('file');
    expect(tree(other)).toEqual(before);
  });

  it('never read a lock file that is a link out of the project', async () => {
    const dir = project();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'so-mcp-outside-')));
    dirs.push(outside);
    const marker = 'outside-marker.invalid';
    writeFileSync(
      join(outside, 'lock.json'),
      JSON.stringify({ pid: 1, host: marker, instance: 'x', token: 'y', started: new Date().toISOString() })
    );
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    symlinkSync(join(outside, 'lock.json'), join(dir, '.siteorigin', 'lock.json'));
    const before = tree(outside);
    const s = await connected(dir);
    const write = await s.call('site_update', { name: 'Changed', apply: true });
    expect(write.isError).toBe(true);
    expect(write.structuredContent).toMatchObject({
      ok: false,
      exitCode: 3,
      error: { code: 'INVALID_PROJECT', paths: ['.siteorigin/lock.json'] }
    });
    expect(JSON.stringify(s.answers)).not.toContain(marker);
    expect(tree(outside)).toEqual(before);
    // Reads do not look at the lock: they still work.
    expect((await s.call('list_pages')).structuredContent.ok).toBe(true);
  });

  it('let go of the lock they made when their claim on it cannot be made, so the next write is not locked out', async () => {
    const dir = project();
    const s = await connected(dir);
    claimFailure.on = true;
    try {
      const failed = await s.call('site_update', { name: 'Changed', apply: true });
      expect(failed.isError).toBe(true);
      expect(failed.structuredContent).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
      expect(failed.structuredContent.error!.message).toContain('ENOSPC');
      expect(existsIn(dir, '.siteorigin/lock.json')).toBe(false);
    } finally {
      claimFailure.on = false;
    }
    expect((await s.call('site_update', { name: 'Changed', apply: true })).structuredContent).toMatchObject({
      ok: true,
      result: { status: 'applied' }
    });
  });
});

const existsIn = (dir: string, rel: string) => {
  try {
    readFileSync(join(dir, rel));
    return true;
  } catch {
    return false;
  }
};

describe('resources', () => {
  it('are the schemas, the summary and each JSON document, and read as listed', async () => {
    const dir = project();
    const s = await connected(dir);
    const { resources } = (await s.request('resources/list')).result as { resources: { uri: string; mimeType: string }[] };
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain('siteorigin://schema');
    expect(uris).toContain('siteorigin://schema/operations/page.create');
    expect(uris).toContain('siteorigin://project/summary');
    expect(uris).toContain('siteorigin://project/documents/siteorigin/site.json');
    expect(uris).toContain('siteorigin://project/documents/siteorigin.project.json');
    expect(resources.every((r) => r.mimeType === 'application/json')).toBe(true);
    const documents = uris.filter((u) => u.startsWith('siteorigin://project/documents/'));
    expect(documents.every((u) => u.endsWith('.json'))).toBe(true);

    const read = async (uri: string) =>
      (await s.request('resources/read', { uri })).result as { contents: { uri: string; text: string }[] };
    const site = await read('siteorigin://project/documents/siteorigin/site.json');
    expect(site.contents[0]).toMatchObject({ uri: 'siteorigin://project/documents/siteorigin/site.json', mimeType: 'application/json' });
    expect(site.contents[0].text).toBe(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8'));

    const summary = JSON.parse((await read('siteorigin://project/summary')).contents[0].text) as {
      name: string;
      counts: { pages: number; documents: number };
      documents: { uri: string; path: string; kind: string; sha256: string; route?: string }[];
    };
    expect(summary.name).toBe('Harbour');
    expect(summary.counts.documents).toBe(documents.length);
    expect(summary.documents.map((d) => d.uri)).toEqual(documents);
    const home = summary.documents.find((d) => d.kind === 'page' && d.route === '/')!;
    expect(home.sha256).toBe(sha(readFileSync(join(dir, home.path))));

    const op = JSON.parse((await read('siteorigin://schema/operations/page.create')).contents[0].text) as { operation: string };
    expect(op.operation).toBe('page.create');
    const schema = JSON.parse((await read('siteorigin://schema')).contents[0].text) as { operations: string[] };
    expect(schema.operations).toContain('page.create');
  });

  it('are not served from a document that is another file of the project under its name', async () => {
    const dir = project();
    const s0 = await connected(dir);
    const pages = (await s0.call('list_pages')).structuredContent.result as { items: { id: string; route: string }[] };
    const [home, about] = ['/', '/about/'].map((r) => pages.items.find((p) => p.route === r)!.id);
    // Valid page documents that also hold what is not the site's: one beside the site's code, linked under the Home
    // page's name; and the About page's file given a second name there.
    mkdirSync(join(dir, 'server'));
    const homePath = `siteorigin/pages/${home}.json`;
    const aboutPath = `siteorigin/pages/${about}.json`;
    const doc = JSON.parse(readFileSync(join(dir, homePath), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, 'server', 'keys.json'), JSON.stringify({ ...doc, apiKey: 'sk-test-alias' }, null, 2));
    rmSync(join(dir, homePath));
    symlinkSync(join('..', '..', 'server', 'keys.json'), join(dir, homePath));
    linkSync(join(dir, aboutPath), join(dir, 'server', 'about-copy.json'));
    const s = await connected(dir);
    const { resources } = (await s.request('resources/list')).result as { resources: { uri: string }[] };
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain('siteorigin://project/documents/siteorigin/site.json');
    expect(uris).not.toContain(`siteorigin://project/documents/${homePath}`);
    expect(uris).not.toContain(`siteorigin://project/documents/${aboutPath}`);
    for (const path of [homePath, aboutPath])
      expect((await s.request('resources/read', { uri: `siteorigin://project/documents/${path}` })).error).toMatchObject({
        code: RESOURCE_NOT_FOUND
      });
    const summary = (await s.request('resources/read', { uri: 'siteorigin://project/summary' })).result as { contents: { text: string }[] };
    expect(JSON.parse(summary.contents[0].text)).toMatchObject({ withheld: [aboutPath, homePath].sort() });
    expect(JSON.stringify(s.answers)).not.toContain('sk-test-alias');
  });

  it('are not served from under a folder that is a link, even one that stays in the project', async () => {
    const dir = project();
    mkdirSync(join(dir, 'server'));
    renameSync(join(dir, 'siteorigin', 'pages'), join(dir, 'server', 'pages'));
    symlinkSync(join('..', 'server', 'pages'), join(dir, 'siteorigin', 'pages'));
    const s = await connected(dir);
    const { resources } = (await s.request('resources/list')).result as { resources: { uri: string }[] };
    expect(resources.some((r) => r.uri.includes('/siteorigin/pages/'))).toBe(false);
    expect(resources.some((r) => r.uri.endsWith('/siteorigin/site.json'))).toBe(true);
    const summary = (await s.request('resources/read', { uri: 'siteorigin://project/summary' })).result as { contents: { text: string }[] };
    const { withheld, counts } = JSON.parse(summary.contents[0].text) as { withheld: string[]; counts: { pages: number } };
    expect(withheld).toHaveLength(counts.pages);
    expect(withheld.every((p) => p.startsWith('siteorigin/pages/'))).toBe(true);
  });

  it('are never a path: nothing outside the listed documents is read, secrets and code included', async () => {
    const dir = project();
    writeFileSync(join(dir, '.env'), 'API_KEY=sk-test-secret\n');
    writeFileSync(join(dir, 'siteorigin', 'notes.json'), '{"secret":"sk-test-secret"}');
    const s = await connected(dir);
    for (const uri of [
      'siteorigin://project/documents/.env',
      'siteorigin://project/documents/siteorigin/notes.json',
      'siteorigin://project/documents/../.env',
      'siteorigin://project/documents/siteorigin/../.env',
      'siteorigin://project/documents/siteorigin%2Fsite.json',
      'siteorigin://project/documents/%2e%2e/.env',
      'siteorigin://project/documents//etc/passwd',
      `siteorigin://project/documents/${dir}/siteorigin/site.json`,
      'siteorigin://project/documents/siteorigin/site.json?x=1',
      'siteorigin://project/documents/siteorigin/./site.json',
      'siteorigin://project/documents/SITEORIGIN/site.json',
      'siteorigin://project/documents/siteorigin/site.json ',
      'SITEORIGIN://project/documents/siteorigin/site.json',
      'siteorigin://schema/operations/page.create ',
      'siteorigin://schema/operations/PAGE.CREATE',
      'siteorigin://project/documents/',
      'siteorigin://schema/operations/__proto__',
      `file://${join(dir, '.env')}`,
      join(dir, '.env')
    ]) {
      const answer = await s.request('resources/read', { uri });
      expect(answer.error, uri).toMatchObject({ code: RESOURCE_NOT_FOUND });
    }
    expect(JSON.stringify(s.answers)).not.toContain('sk-test-secret');
  });

  it('do not serve code or the settings of an external source, and refuse a document linked out of the project', async () => {
    // A source whose address carries the endpoint's own credential, which the source's checks let through.
    const { state } = applyOperations(createStarterState('business', 'Harbour', false), [
      { type: 'collection.create', collectionId: 'team', name: 'Team' },
      {
        type: 'source.upsert',
        sourceId: 'crew',
        name: 'Crew API',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: 'https://example.test/api/crew?code=fixture-secret', itemsPath: 'data' },
        mapping: { externalId: 'id', title: 'name' }
      }
    ] as EditOperation[]);
    const dir = project(state);
    expect(readFileSync(join(dir, 'siteorigin/sources/crew/source.json'), 'utf8')).toContain('fixture-secret');
    const s = await connected(dir);
    const { resources } = (await s.request('resources/list')).result as { resources: { uri: string }[] };
    expect(resources.some((r) => r.uri.includes('/sources/'))).toBe(false);
    expect(resources.some((r) => /\.(svelte|mjs)$/.test(r.uri))).toBe(false);
    expect(resources.some((r) => r.uri.endsWith('/collections/team/collection.json'))).toBe(true);
    const sourceDoc = await s.request('resources/read', { uri: 'siteorigin://project/documents/siteorigin/sources/crew/source.json' });
    expect(sourceDoc.error).toMatchObject({ code: RESOURCE_NOT_FOUND });
    const summary = (await s.request('resources/read', { uri: 'siteorigin://project/summary' })).result as { contents: { text: string }[] };
    expect(JSON.parse(summary.contents[0].text)).toMatchObject({ sources: ['crew'] });
    expect(JSON.stringify(s.answers)).not.toContain('fixture-secret');

    // site.json linked to a file outside the project: the read refuses it, and nothing of the file is shown.
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'so-mcp-outside-')));
    dirs.push(outside);
    writeFileSync(join(outside, 'site.json'), readFileSync(join(dir, 'siteorigin/site.json'), 'utf8').replace('Harbour', 'Outside-Marker'));
    rmSync(join(dir, 'siteorigin/site.json'));
    symlinkSync(join(outside, 'site.json'), join(dir, 'siteorigin/site.json'));
    const linked = await s.request('resources/read', { uri: 'siteorigin://project/documents/siteorigin/site.json' });
    expect(linked.error).toBeDefined();
    const doctor = await s.call('doctor');
    expect(doctor.isError).toBe(true);
    expect(JSON.stringify(s.answers)).not.toContain('Outside-Marker');
  });
});

describe('calls in turn, and the end', () => {
  /** A server whose commands are `run`, answers collected in order. */
  function fake(run: (name: string, args: Record<string, unknown>) => Promise<Envelope>, write?: (line: string) => Promise<void>) {
    const lines: Message[] = [];
    const server = new ProjectMcpServer({
      root: '/project',
      write: write ?? (async (l) => void lines.push(JSON.parse(l) as Message)),
      execute: run,
      drainMs: 50
    });
    const send = (m: unknown) => server.handle(JSON.stringify(m));
    send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: INIT });
    const call = (id: number, name: string, args: Record<string, unknown> = {}) =>
      send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return { server, lines, send, call };
  }

  it('runs project calls one at a time, in order, with the server folder as the project', async () => {
    const gate = deferred();
    const ran: string[] = [];
    const projects: unknown[] = [];
    const f = fake(async (name, args) => {
      ran.push(`${name}:start`);
      projects.push(args.project);
      // Each yields, so two that ran at once would interleave.
      if (name === 'site.update') await gate.promise;
      else await new Promise((r) => setTimeout(r, 5));
      ran.push(`${name}:end`);
      return okEnvelope(name, { name });
    });
    f.call(1, 'site_update', { name: 'x', apply: true });
    f.call(2, 'list_pages');
    f.call(3, 'schema');
    f.send({ jsonrpc: '2.0', id: 4, method: 'ping' });
    await tick();
    expect(ran).toEqual(['site.update:start']);
    // ping is answered while the write runs; the calls behind it wait.
    expect(f.lines.map((l) => l.id)).toEqual([0, 4]);
    gate.resolve();
    await vi.waitFor(() => expect(f.lines).toHaveLength(5));
    expect(ran).toEqual(['site.update:start', 'site.update:end', 'list.pages:start', 'list.pages:end', 'schema:start', 'schema:end']);
    expect(f.lines.map((l) => l.id)).toEqual([0, 4, 1, 2, 3]);
    expect(f.lines.slice(2).map((l) => (l.result as { structuredContent: Envelope }).structuredContent.command)).toEqual([
      'site.update',
      'list.pages',
      'schema'
    ]);
    // Every project command is about the server's folder; schema takes none.
    expect(projects).toEqual(['/project', '/project', undefined]);
  });

  it('lets the running write finish when the client goes, and starts nothing that was waiting', async () => {
    const gate = deferred();
    const ran: string[] = [];
    const f = fake(async (name) => {
      ran.push(name);
      await gate.promise;
      return okEnvelope(name, { status: 'applied' });
    });
    f.call(1, 'site_update', { name: 'x', apply: true });
    f.call(2, 'pages_create', { title: 'Later', apply: true });
    await tick();
    let ended = false;
    const end = f.server.end('the client closed its input').then(() => (ended = true));
    await tick();
    expect(ended).toBe(false);
    gate.resolve();
    await end;
    expect(ran).toEqual(['site.update']);
    // The running call's answer still goes out; the one never started gets none.
    expect(f.lines.map((l) => l.id)).toEqual([0, 1]);
    expect((f.lines[1].result as { structuredContent: Envelope }).structuredContent.result).toEqual({ status: 'applied' });
  });

  it('ends once the running write is done even when the client stops taking answers, and survives a failed write', async () => {
    const gate = deferred();
    const done: string[] = [];
    // A client that keeps its output open and never reads it: no answer is ever taken.
    const f = fake(
      async (name) => {
        await gate.promise;
        done.push(name);
        return okEnvelope(name, null);
      },
      () => new Promise<void>(() => undefined)
    );
    f.call(1, 'site_update', { name: 'x', apply: true });
    await tick();
    let ended = false;
    const end = f.server.end('the client closed its input').then(() => (ended = true));
    // Well past the drain's 50 ms: the drain only starts once the write is done.
    await new Promise((r) => setTimeout(r, 150));
    expect(ended).toBe(false);
    gate.resolve();
    await end;
    expect(done).toEqual(['site.update']);

    // A transport that fails to write: logged, never an unhandled rejection.
    const rejected = fake(
      async (name) => okEnvelope(name, null),
      () => Promise.reject(new Error('EPIPE'))
    );
    rejected.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    await rejected.server.end('done');
  });

  it('never starts a cancelled call, and does not answer one cancelled while it runs', async () => {
    const gate = deferred();
    const ran: string[] = [];
    const f = fake(async (name) => {
      ran.push(name);
      await gate.promise;
      return okEnvelope(name, null);
    });
    f.call(1, 'site_update', { name: 'x', apply: true });
    f.call(2, 'pages_create', { title: 'Later', apply: true });
    await tick();
    f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
    f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    gate.resolve();
    await tick();
    expect(ran).toEqual(['site.update']);
    expect(f.lines.map((l) => l.id)).toEqual([0]);
  });

  /** A server on a real project whose commands wait at a gate before running for real. */
  async function gated(dir: string) {
    const started = deferred();
    const gate = deferred();
    const s = await connected(dir, async (name, args) => {
      started.resolve();
      await gate.promise;
      return executeCommand(name, args);
    });
    return { s, started: started.promise, release: gate.resolve };
  }

  it('on a signal, finishes the running write before it exits with the signal in its code', async () => {
    const dir = project();
    const { s, started, release } = await gated(dir);
    const writing = s.call('pages_create', { title: 'Services', apply: true });
    await started;
    s.signals.emit('SIGTERM');
    await tick();
    // Still running: the signal waits for it.
    expect(await Promise.race([s.exited.then(() => 'exited'), tick().then(() => 'waiting')])).toBe('waiting');
    // Nothing more is taken meanwhile.
    s.send({ jsonrpc: '2.0', id: 'late', method: 'ping' });
    release();
    expect(await s.exited).toBe(143);
    expect((await writing).structuredContent).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock'))).toEqual([]);
    expect(s.answers.some((m) => m.id === 'late')).toBe(false);
  });

  it('exits 0 once its client closes its input, and lets go of the signals', async () => {
    const s = await connected(project());
    await s.request('tools/list');
    s.stdin.end();
    expect(await s.exited).toBe(0);
    expect(s.stderr()).toContain('the client closed its input');
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) expect(s.signals.listenerCount(signal)).toBe(0);
  });

  it('still holds a signal that comes while it finishes after its input closed, and says it in the exit code', async () => {
    const dir = project();
    const { s, started, release } = await gated(dir);
    const writing = s.call('pages_create', { title: 'Services', apply: true });
    await started;
    s.stdin.end();
    // The end has begun from the input closing, with the write still running, before the signal comes.
    await vi.waitFor(() => expect(s.stderr()).toContain('the client closed its input'));
    s.signals.emit('SIGINT');
    expect(await Promise.race([s.exited.then(() => 'exited'), tick().then(() => 'waiting')])).toBe('waiting');
    release();
    expect(await s.exited).toBe(130);
    expect((await writing).structuredContent).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock'))).toEqual([]);
  });
});
