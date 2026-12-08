/**
 * The project CLI as it ships (#4576): `siteorigin.mjs`, built as the app's build builds it, run by plain Node from a
 * folder with nothing installed, with its real exit statuses; and `siteorigin mcp` (#4577) served from it to the
 * official MCP SDK client and to raw lines, ending cleanly when its client closes its input.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { stateToDocs } from '../../src/main/project/documents';
import { buildProjectCli, PROJECT_CLI_BANNER } from '../../scripts/sync-cli';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let root: string;
let script: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-cli-bundle-'));
  script = join(root, 'siteorigin.mjs');
  writeFileSync(script, await buildProjectCli());
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (args: string[], input?: string) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', input, env: { PATH: process.env.PATH ?? '' } });
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
};

function project(name: string) {
  const dir = join(root, name);
  for (const [p, t] of stateToDocs(createStarterState('business', 'Harbour', false))) {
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
      env: { PATH: process.env.PATH ?? '' },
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
    const child = spawn(process.execPath, [script, 'mcp'], { cwd: dir, env: { PATH: process.env.PATH ?? '' } });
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
