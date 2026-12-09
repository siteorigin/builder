/**
 * The project CLI as it ships (#4576): `siteorigin.mjs`, built as the app's build builds it, run by plain Node from a
 * folder with nothing installed, with its real exit statuses; and `siteorigin mcp` (#4577) served from it to the
 * official MCP SDK client and to raw lines, ending cleanly when its client closes its input. It sits where a packaged
 * app unpacks it, beside the releases the app ships, and reads installed themes from the app's user data (#5059).
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import type { ProjectState } from '@shared/types';
import { stateToDocs } from '../../src/main/project/documents';
import { buildProjectCli, PROJECT_CLI_BANNER } from '../../scripts/sync-cli';
import { projectOnRelease, TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let root: string;
let script: string;
let userData: string;
/** What the script runs with: nothing of this process's environment but the PATH, and the app's user data. */
let env: Record<string, string>;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-cli-bundle-'));
  // As a packaged app has it: unpacked from the app's archive, with the releases the app ships in its resources.
  script = join(root, 'app.asar.unpacked', 'out', 'main', 'siteorigin.mjs');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, await buildProjectCli({ testKeys: { [TEST_KEY_ID]: TEST_KEYS.publicKey } }));
  cpSync(join(process.cwd(), 'resources', 'packs'), join(root, 'resources', 'packs'), { recursive: true });
  userData = join(root, 'user-data');
  mkdirSync(userData);
  env = { PATH: process.env.PATH ?? '', SITEORIGIN_USER_DATA: userData };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[], input?: string) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', input, env });
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
};

function project(name: string, state: ProjectState = createStarterState('business', 'Harbour', false)) {
  const dir = join(root, name);
  for (const [p, t] of stateToDocs(state)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
}

describe('siteorigin.mjs', () => {
  it('starts with its shebang and imports nothing but Node', () => {
    const text = readFileSync(script, 'utf8');
    expect(text.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(text.startsWith(PROJECT_CLI_BANNER)).toBe(true);
    expect(text).not.toMatch(/from\s*["']electron["']/);
    // No theme of its own (#5059): the app's Foundation release is read from its resources, not carried.
    // (The generator's record of the committed releases' digests is in it, as in the app, but no release's text is.)
    expect(text).not.toContain(getTheme('foundation').description!);
    expect(text).not.toContain(getTheme('foundation').components.find((c) => c.componentId === 'shell.header')!.description!);
    // The Svelte compiler it checks a release's code with is in it, with its licence.
    expect(text).toMatch(/\nsvelte \d+\.\d+\.\d+\n/);
  });

  it("checks and changes a project on a signed theme installed in the app's user data, and names one that is not there", async () => {
    const release = writeSignedRelease(join(userData, 'packs'));
    const dir = project('installed', await projectOnRelease(release.dir));
    const doctor = run(['doctor', '--project', dir, '--json']);
    expect(doctor, doctor.stderr).toMatchObject({ status: 0, json: { ok: true, result: { themeId: 'studio', counts: { error: 0 } } } });
    // `theme fetch` (#5063) finds the pinned release there already: nothing is fetched, and no network is asked.
    const fetched = run(['theme', 'fetch', '--project', dir, '--json']);
    expect(fetched, fetched.stderr).toMatchObject({
      status: 0,
      json: { command: 'theme.fetch', result: { status: 'installed', theme: 'studio', digest: release.digest } }
    });
    // A change with the release's own code, which the loader checked with the compiler the script carries.
    const made = run(['pages', 'create', '--title', 'Services', '--project', dir, '--apply', '--json']);
    expect(made).toMatchObject({ status: 0, json: { result: { status: 'applied' } } });
    // A Foundation project, from the app's own resources, beside it.
    expect(run(['doctor', '--project', project('beside'), '--json'])).toMatchObject({ status: 0 });
    // Served by `mcp` from a folder named for it, with none installed: the server reads that folder as it starts.
    const named = join(root, 'named-themes');
    mkdirSync(named);
    cpSync(release.dir, join(named, 'studio'), { recursive: true });
    rmSync(release.dir, { recursive: true });
    const child = spawn(process.execPath, [script, 'mcp', '--project', dir, '--themes-dir', named], { cwd: root, env });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    const answers = new Map<number, (line: Record<string, unknown>) => void>();
    createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line) as Record<string, unknown> & { id?: number };
      if (msg.id !== undefined) answers.get(msg.id)?.(msg);
    });
    const ask = (id: number, method: string, params: unknown) => {
      const done = new Promise<Record<string, unknown>>((r) => answers.set(id, r));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return done;
    };
    await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } });
    const served = await ask(2, 'tools/call', { name: 'pages_create', arguments: { title: 'Contact us' } });
    expect(served).toMatchObject({ result: { structuredContent: { ok: true, result: { status: 'planned' } } } });
    child.stdin.end();
    expect(await exited).toBe(0);
    const absent = run(['doctor', '--project', dir]);
    expect(absent.status).toBe(3);
    expect(absent.stdout).toContain(
      'This project uses the theme "studio" 1.0.0, so the siteorigin CLI cannot check or change it. It is not installed in SiteOrigin Builder.'
    );
  });

  it('runs every kind of command with its exit status', () => {
    const dir = project('site');
    expect(run(['help']).status).toBe(0);
    expect(run(['frobnicate', '--json'])).toMatchObject({ status: 2, json: { ok: false, error: { code: 'USAGE' } } });
    const schema = run(['schema', '--json']);
    expect(schema.status).toBe(0);
    expect(schema.json).toMatchObject({ schemaVersion: 1, command: 'schema', ok: true });
    expect(run(['doctor', '--project', dir, '--json'])).toMatchObject({ status: 0, json: { command: 'doctor', ok: true } });

    const plan = run(['pages', 'create', '--title', 'Services', '--project', dir, '--json']);
    expect(plan).toMatchObject({ status: 0, json: { dryRun: true, result: { status: 'planned' } } });
    const made = run(
      ['apply', '--file', '-', '--project', dir, '--apply', '--json'],
      JSON.stringify([{ type: 'page.create', title: 'Services' }])
    );
    expect(made).toMatchObject({ status: 0, json: { dryRun: false, result: { status: 'applied' } } });
    // One page a line: its id, title, route and whether it is a draft, between tabs.
    const routes = (out: string) =>
      out
        .trim()
        .split('\n')
        .map((l) => l.split('\t')[2])
        .sort();
    const starter = routes(run(['list', 'pages', '--project', project('starter')]).stdout);
    expect(starter).toEqual(['/', '/about/', '/contact/']);
    expect(routes(run(['list', 'pages', '--project', dir]).stdout)).toEqual([...starter, '/services/'].sort());

    expect(run(['undo', '--project', dir, '--apply', '--json'])).toMatchObject({
      status: 4,
      json: { error: { code: 'CONFIRMATION_REQUIRED' } }
    });
    expect(run(['undo', '--project', dir, '--apply', '--yes']).status).toBe(0);
    const after = run(['list', 'pages', '--project', dir]);
    expect(after.status).toBe(0);
    expect(routes(after.stdout)).toEqual(starter);

    writeFileSync(join(dir, 'siteorigin/site.json'), '{');
    const broken = run(['doctor', '--project', dir]);
    expect(broken.status).toBe(3);
    expect(broken.stderr).toContain('siteorigin/site.json');
  });

  it('serves `mcp` to the official SDK client: the tools, a plan, a resource', async () => {
    const dir = project('mcp-sdk');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [script, 'mcp', '--project', dir],
      cwd: root,
      env,
      stderr: 'pipe'
    });
    const client = new Client({ name: 'project-cli-bundle-test', version: '1.0.0' });
    // Anything on standard output that is not a message the SDK can read lands here.
    const errors: unknown[] = [];
    client.onerror = (e) => errors.push(e);
    await client.connect(transport);
    const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    expect(client.getServerVersion()).toMatchObject({ name: 'siteorigin-builder', version });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain('pages_create');
    // Fetching a theme reaches beyond the project folder: the terminal offers it, the server does not.
    expect(tools.map((t) => t.name)).not.toContain('theme_fetch');
    const plan = await client.callTool({ name: 'pages_create', arguments: { title: 'Services' } });
    expect(plan.structuredContent).toMatchObject({ command: 'pages.create', ok: true, dryRun: true, result: { status: 'planned' } });
    const summary = await client.readResource({ uri: 'siteorigin://project/summary' });
    expect(JSON.parse(String((summary.contents[0] as { text: string }).text))).toMatchObject({ name: 'Harbour' });
    await client.close();
    expect(errors).toEqual([]);
  });

  it('ends `mcp`, started in its project folder, with exit 0 once its client closes its input, with nothing but JSON-RPC on standard output', async () => {
    const dir = project('mcp-raw');
    const help = run(['mcp', '--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('siteorigin mcp [--project <folder>]');
    expect(run(['help']).stdout).toContain('mcp [--project <folder>]');
    expect(run(['mcp', '--project', join(root, 'nowhere')]).status).toBe(3);

    // No --project: the folder it is started in is the project.
    const child = spawn(process.execPath, [script, 'mcp'], { cwd: dir, env });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    const lines: string[] = [];
    const answered = new Map<number, () => void>();
    createInterface({ input: child.stdout }).on('line', (line) => {
      lines.push(line);
      const id = (JSON.parse(line) as { id?: number }).id;
      if (id !== undefined) answered.get(id)?.();
    });
    const ask = (id: number, method: string, params?: unknown) => {
      const done = new Promise<void>((r) => answered.set(id, r));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
      return done;
    };
    await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } });
    await ask(2, 'tools/list');
    await ask(3, 'tools/call', { name: 'pages_create', arguments: { title: 'Services', apply: true } });
    child.stdin.end();
    expect(await exited).toBe(0);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    expect(JSON.parse(lines[0])).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18' } });
    const applied = JSON.parse(lines[2]) as { result: { structuredContent: { ok: boolean; result: { results: { pageId: string }[] } } } };
    expect(applied).toMatchObject({ result: { structuredContent: { ok: true, result: { status: 'applied' } } } });
    expect(existsSync(join(dir, 'siteorigin', 'pages', `${applied.result.structuredContent.result.results[0].pageId}.json`))).toBe(true);
    expect(existsSync(join(dir, '.siteorigin', 'lock.json'))).toBe(false);
  });
});
