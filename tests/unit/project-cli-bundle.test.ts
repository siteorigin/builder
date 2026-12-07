/**
 * The project CLI as it ships (#4576): `siteorigin.mjs`, built as the app's build builds it, run by plain Node from a
 * folder with nothing installed, with its real exit statuses.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
});
