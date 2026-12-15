/**
 * `npm run check:boundaries` (scripts/check-boundaries.mjs), part of `npm run check:code` (#4568): src/shared imports only
 * within itself, src/engine and src/generator import no Electron or src/main, and src/renderer imports no src/main, Node
 * built-ins or Electron. Fixtures are written to a temp folder and listed by hand.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error A plain script, without types.
import { checkBoundaries, formatViolation } from '../../scripts/check-boundaries.mjs';

type File = { path: string; content: string };
type Violation = { file: string; line: number; rule: string; message: string };

const roots: string[] = [];
const ALIASES = {
  '@shared': 'src/shared',
  '@engine': 'src/engine',
  '@generator': 'src/generator',
  '@pipeline': 'src/pipeline',
  '@renderer': 'src/renderer/src'
};
const SCRIPT = join(__dirname, '..', '..', 'scripts', 'check-boundaries.mjs');

function check(files: File[], allowed: string[] = []): Violation[] {
  const root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  roots.push(root);
  for (const f of files) {
    mkdirSync(dirname(join(root, f.path)), { recursive: true });
    writeFileSync(join(root, f.path), f.content);
  }
  return checkBoundaries({ root, files: files.map((f) => ({ path: f.path })), aliases: ALIASES, allowed });
}

const edges = (violations: Violation[]) => violations.map((v) => [v.file, v.line, /edge (\S+ -> [^\s,:]+)/.exec(v.message)?.[1]]);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('import boundaries', () => {
  it('allows each layer the imports its boundary permits', () => {
    const violations = check([
      {
        path: 'src/shared/a.ts',
        content: "import { b } from './b';\nimport { c } from '@shared/nested/c';\nimport { z } from 'zod';\nexport const a = [b, c, z];\n"
      },
      { path: 'src/shared/b.ts', content: 'export const b = 1;\n' },
      { path: 'src/shared/nested/c.ts', content: "import type { B } from '../b';\nexport const c = 1;\n" },
      {
        path: 'src/engine/tree.ts',
        content:
          "import { a } from '@shared/a';\nimport fs from 'node:fs';\nimport { join } from 'path';\nimport { x } from '../generator/x';\n"
      },
      {
        path: 'src/generator/x.ts',
        content:
          "import { tree } from '@engine/tree';\nimport { p } from '@pipeline/apply';\nimport { readFile } from 'node:fs/promises';\nexport const x = 1;\n"
      },
      {
        path: 'src/renderer/src/App.tsx',
        content:
          "import React from 'react';\nimport { a } from '@shared/a';\nimport type { T } from '@engine/tree';\nimport './app.css?inline';\n"
      },
      // src/main is outside the rule: it may import anything.
      { path: 'src/main/index.ts', content: "import { app } from 'electron';\nimport fs from 'node:fs';\nimport '../renderer/src/App';\n" }
    ]);
    expect(violations).toEqual([]);
  });

  it('reports src/shared importing another layer, a Node built-in or Electron, naming the edge', () => {
    const violations = check([
      {
        path: 'src/shared/a.ts',
        content: [
          "import { tree } from '@engine/tree';",
          "import type { Check } from '../generator/checks';",
          "export * from '@pipeline/apply';",
          "import fs from 'node:fs';",
          "import { ipcRenderer } from 'electron';",
          "const later = () => import('../main/later');",
          "import os = require('os');",
          "export * as http from '_http_agent';",
          "type Win = import('../main/window').Win;",
          "const r = require('../main/r');",
          ''
        ].join('\n')
      }
    ]);
    expect(edges(violations)).toEqual([
      ['src/shared/a.ts', 1, 'src/shared -> src/engine'],
      ['src/shared/a.ts', 2, 'src/shared -> src/generator'],
      ['src/shared/a.ts', 3, 'src/shared -> src/pipeline'],
      ['src/shared/a.ts', 4, 'src/shared -> node'],
      ['src/shared/a.ts', 5, 'src/shared -> electron'],
      ['src/shared/a.ts', 6, 'src/shared -> src/main'],
      ['src/shared/a.ts', 7, 'src/shared -> node'],
      ['src/shared/a.ts', 8, 'src/shared -> node'],
      ['src/shared/a.ts', 9, 'src/shared -> src/main'],
      ['src/shared/a.ts', 10, 'src/shared -> src/main']
    ]);
    expect(formatViolation(violations[0])).toBe(
      "src/shared/a.ts:1: [import-boundary] forbidden import edge src/shared -> src/engine: '@engine/tree' resolves to src/engine/tree"
    );
  });

  it('reports src/engine and src/generator importing src/main or Electron', () => {
    const violations = check([
      {
        path: 'src/engine/load.ts',
        content:
          "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nexport const e = load('electron');\nexport const m = createRequire(import.meta.url)('../main/m');\n"
      },
      {
        path: 'src/engine/hoisted.ts',
        content: [
          "import module from 'node:module';",
          "export const later = () => grab('electron');",
          'const grab = module.createRequire(import.meta.url);',
          "export const fromMain = createRequire(new URL('../main/', import.meta.url))('./index.ts');",
          "export const unknown = createRequire(process.cwd())('./anything');",
          // The same name bound in two scopes, to two bases: a call is read against each.
          "export function first() { const req = createRequire(import.meta.url); return req('../main/first'); }",
          "export function second() { const req = createRequire(new URL('../main/', import.meta.url)); return req('./second'); }",
          "export function third() { const other = createRequire(process.cwd()); return other('./third'); }",
          ''
        ].join('\n')
      },
      { path: 'src/engine/a.ts', content: "import { x } from '../main/x';\nimport { app } from 'electron/main';\n" },
      { path: 'src/generator/b.ts', content: "import { app } from 'electron';\nexport { y } from '../main/project/y';\n" }
    ]);
    expect(edges(violations)).toEqual([
      ['src/engine/load.ts', 3, 'src/engine -> electron'],
      ['src/engine/load.ts', 4, 'src/engine -> src/main'],
      ['src/engine/hoisted.ts', 2, 'src/engine -> electron'],
      ['src/engine/hoisted.ts', 4, 'src/engine -> src/main'],
      ['src/engine/hoisted.ts', 6, 'src/engine -> src/main'],
      ['src/engine/hoisted.ts', 7, 'src/engine -> src/main'],
      ['src/engine/a.ts', 1, 'src/engine -> src/main'],
      ['src/engine/a.ts', 2, 'src/engine -> electron'],
      ['src/generator/b.ts', 1, 'src/generator -> electron'],
      ['src/generator/b.ts', 2, 'src/generator -> src/main']
    ]);
  });

  it('reports src/renderer importing src/main, a Node built-in or Electron', () => {
    const violations = check([
      {
        path: 'src/renderer/src/News.tsx',
        content: "export const News = () => <p>What's new?</p>;\nexport const load = () => import('../../main/news');\n"
      },
      {
        path: 'src/renderer/src/lib/a.ts',
        content:
          "import type { Api } from '../../../main/api';\nimport { readFile } from 'fs/promises';\nimport { b } from 'node:buffer';\nimport 'electron';\n"
      }
    ]);
    expect(edges(violations)).toEqual([
      ['src/renderer/src/News.tsx', 2, 'src/renderer -> src/main'],
      ['src/renderer/src/lib/a.ts', 1, 'src/renderer -> src/main'],
      ['src/renderer/src/lib/a.ts', 2, 'src/renderer -> node'],
      ['src/renderer/src/lib/a.ts', 3, 'src/renderer -> node'],
      ['src/renderer/src/lib/a.ts', 4, 'src/renderer -> electron']
    ]);
  });

  it('ignores imports written inside strings and comments, and reads a Svelte file by its script blocks', () => {
    const violations = check([
      {
        path: 'src/shared/emit.ts',
        content:
          "// import fs from 'node:fs';\nexport const code = `import { app } from 'electron';\\nimport x from '../main/x';`;\nexport const line = \"import y from '@engine/tree';\";\nexport const re = /import x from 'electron'/;\n"
      },
      {
        path: 'src/generator/Card.svelte',
        content: [
          '<script module>',
          "  import { a } from '../main/a';",
          "  import { createRequire } from 'node:module';",
          '  const load = createRequire(import.meta.url);',
          '</script>',
          "<!-- <script>import { b } from 'electron';</script> -->",
          '<script lang="ts" data-label=">/*">',
          "  import { c } from 'electron';",
          "  const lazy = load('../main/lazy');",
          '</script>',
          "<p>import x from 'electron'</p>",
          ''
        ].join('\n')
      }
    ]);
    expect(edges(violations)).toEqual([
      ['src/generator/Card.svelte', 2, 'src/generator -> src/main'],
      ['src/generator/Card.svelte', 8, 'src/generator -> electron'],
      ['src/generator/Card.svelte', 9, 'src/generator -> src/main']
    ]);
  });

  it('lets an allowed src/shared edge through, but not a new one from the same file', () => {
    const files = [{ path: 'src/shared/a.ts', content: "import { tree } from '@engine/tree';\nimport { s } from '@engine/schema';\n" }];
    expect(edges(check(files, ['src/shared/a.ts -> src/engine/tree']))).toEqual([['src/shared/a.ts', 2, 'src/shared -> src/engine']]);
  });

  it('matches an allowed edge however the import spells the same file', () => {
    const files = [
      { path: 'src/engine/tree.ts', content: 'export const tree = 1;\n' },
      {
        path: 'src/shared/a.ts',
        content: "import { tree } from '@engine/tree';\nimport { t } from '../engine/tree.js';\nimport '../engine/tree.ts?x';\n"
      }
    ];
    expect(check(files, ['src/shared/a.ts -> src/engine/tree.ts'])).toEqual([]);
  });

  it('reports an allowed edge that no longer occurs, so the list only shrinks', () => {
    const violations = check([{ path: 'src/shared/a.ts', content: 'export const a = 1;\n' }], ['src/shared/a.ts -> src/engine/tree']);
    expect(violations.map((v) => [v.file, v.rule])).toEqual([['src/shared/a.ts', 'import-boundary']]);
    expect(violations[0].message).toContain('that import no longer exists; remove it from the list');
  });

  it('reports an allowed edge whose importer is gone', () => {
    const violations = check([{ path: 'src/shared/b.ts', content: 'export const b = 1;\n' }], ['src/shared/renamed.ts -> src/engine/tree']);
    expect(violations.map((v) => v.file)).toEqual(['src/shared/renamed.ts']);
  });

  it('reports what src/renderer loads at run time through another folder, with the chain that reaches it', () => {
    const violations = check([
      {
        path: 'src/renderer/src/App.tsx',
        content: [
          "import { tree } from '@engine/tree';",
          "import type { Kit } from '../../agent/kit';",
          "import sql from '@engine/sql?raw';",
          "import jobUrl from '@engine/job?worker&url';",
          "import Inline from '@engine/inline-job?worker&inline';",
          "const scripts = import.meta.glob('../../engine/s-*.ts', { query: '?inline' });",
          "const shared = new SharedWorker(new URL('../../engine/shared-job.ts', import.meta.url) as URL);",
          "const types = import.meta.glob('../../engine/*.d.ts', { eager: true });",
          "import { pick } from '../../engine/pick';",
          "const queries = import.meta.glob('../../engine/q-*.ts', { query: '?raw', import: 'default' });",
          "import { adapt } from '../../../lib/adapter.js';",
          "import { dir } from '@engine/dir';",
          "import { group } from '../../pipeline/(group)/adapter';",
          "import { w } from '@engine/starter';",
          'const jobs = (name: string) => import(`../../engine/jobs/${name}.ts?worker&url`);',
          ''
        ].join('\n')
      },
      { path: 'src/engine/tree.ts', content: "import { walk } from './walk';\nexport const tree = walk;\n" },
      // A cycle back to tree.ts is walked once.
      {
        path: 'src/engine/walk.ts',
        content:
          "import { readFileSync } from 'node:fs';\nimport { x } from '../pipeline/x';\nimport { tree } from './tree';\nexport const walk = 1;\n"
      },
      { path: 'src/pipeline/x.ts', content: "import type { Win } from '../main/win';\nexport { y } from '../main/y';\n" },
      // Bundled as a worker: its code runs in the editor.
      { path: 'src/engine/job.ts', content: "import { parentPort } from 'node:worker_threads';\n" },
      // A module outside src/ is walked too.
      { path: 'lib/adapter.ts', content: "import { spawn } from 'node:child_process';\nexport const adapt = 1;\n" },
      // The importer's own folder is a path, not glob syntax.
      {
        path: 'src/pipeline/(group)/adapter.ts',
        content: "const all = import.meta.glob('./*.ts', { eager: true });\nexport const group = 1;\n"
      },
      { path: 'src/pipeline/(group)/server.ts', content: "import fs from 'node:fs';\n" },
      // A worker started from an address without `./`, beside the module that starts it.
      {
        path: 'src/engine/starter.ts',
        content:
          "export const w = new Worker(new URL('bare-job.ts', import.meta.url), { type: 'module' });\nexport const a = new Worker(new URL('@engine/alias-job.ts', import.meta.url));\n"
      },
      { path: 'src/engine/alias-job.ts', content: "import os from 'node:os';\n" },
      { path: 'src/engine/jobs/one.ts', content: "import os from 'node:os';\n" },
      { path: 'src/engine/bare-job.ts', content: "import os from 'node:os';\n" },
      { path: 'src/engine/inline-job.ts', content: "import os from 'node:os';\n" },
      { path: 'src/engine/s-one.ts', content: "import os from 'node:os';\n" },
      { path: 'src/engine/shared-job.ts', content: "import os from 'node:os';\n" },
      // Named by a glob, a declaration file is loaded like any other.
      { path: 'src/engine/build.d.ts', content: "import os from 'node:os';\n" },
      // Vite takes pick.js before pick.cts.
      { path: 'src/engine/pick.cts', content: 'export const pick = 1;\n' },
      { path: 'src/engine/pick.js', content: "import os from 'node:os';\nexport const pick = 1;\n" },
      { path: 'src/engine/dir/index.mts', content: "import os from 'node:os';\nexport const dir = 1;\n" },
      // Loaded only as a type or as text: never run in the editor.
      { path: 'src/agent/kit.ts', content: "import { app } from 'electron';\n" },
      { path: 'src/engine/sql.ts', content: "import fs from 'node:fs';\n" },
      { path: 'src/engine/q-one.ts', content: "import fs from 'node:fs';\n" },
      // Not reached from the editor.
      { path: 'src/engine/server.ts', content: "import fs from 'node:fs';\n" },
      { path: 'src/main/y.ts', content: "import fs from 'node:fs';\nexport const y = 1;\n" }
    ]);
    expect(edges(violations).sort()).toEqual(
      [
        ['src/engine/walk.ts', 1, 'src/renderer -> node'],
        ['src/pipeline/x.ts', 2, 'src/renderer -> src/main'],
        ['src/engine/job.ts', 1, 'src/renderer -> node'],
        ['lib/adapter.ts', 1, 'src/renderer -> node'],
        ['src/engine/dir/index.mts', 1, 'src/renderer -> node'],
        ['src/engine/inline-job.ts', 1, 'src/renderer -> node'],
        ['src/engine/s-one.ts', 1, 'src/renderer -> node'],
        ['src/engine/shared-job.ts', 1, 'src/renderer -> node'],
        ['src/engine/build.d.ts', 1, 'src/renderer -> node'],
        ['src/engine/pick.js', 1, 'src/renderer -> node'],
        ['src/pipeline/(group)/server.ts', 1, 'src/renderer -> node'],
        ['src/engine/bare-job.ts', 1, 'src/renderer -> node'],
        ['src/engine/alias-job.ts', 1, 'src/renderer -> node'],
        ['src/engine/jobs/one.ts', 1, 'src/renderer -> node']
      ].sort()
    );
    expect(violations.find((v) => v.file === 'src/engine/walk.ts')?.message).toContain(
      "forbidden import edge src/renderer -> node, reached at run time through src/renderer/src/App.tsx -> src/engine/tree.ts -> src/engine/walk.ts: 'node:fs' is a Node built-in"
    );
  });

  it('reports the files an import.meta.glob names, exclusions or not, and the module a worker starts from', () => {
    const violations = check([
      { path: 'src/main/index.ts', content: 'export {};\n' },
      { path: 'src/main/runtime/tools-worker.ts', content: 'export {};\n' },
      { path: 'src/renderer/src/index.ts', content: 'export {};\n' },
      {
        path: 'src/renderer/src/lib/load.ts',
        content: [
          // Exclusions are not applied: naming a forbidden module at all is reported.
          "const all = import.meta.glob(['../../../*/index.ts', '!../../../main/*'], { eager: true });",
          "const own = import.meta.glob('../*.ts');",
          "const pages = import.meta.glob('../../../ma?n/*.{tsx,ts}');",
          "const worker = new Worker((new URL('../../../main/job.ts', import.meta.url)), { type: 'module' });",
          "const file = new URL('../../../main/page.ts', import.meta.url);",
          "const nested = import.meta.glob('../../../{ren*,ma?n/{ind*,x}}.ts');",
          // Without case, a folder and a name match whatever their case.
          "const loose = import.meta.glob('../../../MAIN/INDEX*.ts', { 'caseSensitive': false });",
          "const exact = import.meta.glob(['../../../MAIN/INDEX.ts', '../../../engine/tree.ts'], { caseSensitive: false });",
          "const cased = import.meta.glob('../../../main/INDEX*.ts');",
          "const workers = import.meta.glob('../../../main/**-worker.ts');",
          "const deep = import.meta.glob('../../../main/**/*-worker.ts');",
          "const flat = import.meta.glob('../../../main/**/index.ts');",
          "const root = import.meta.glob('/src/*/index.ts');",
          "const asserted = import.meta.glob(['../../../main/index.ts' as const], { eager: true });",
          'const page = (name: string) => import(`../../../main/runtime/${name}-worker.ts`);',
          "const rooted = import.meta.glob('/**/runtime/*-worker.ts');",
          'const queried = (name: string) => import(`../../../main/runtime/${name}-worker.ts?worker&url`);',
          ''
        ].join('\n')
      }
    ]);
    expect(edges(violations)).toEqual(
      [1, 3, 4, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17].map((line) => ['src/renderer/src/lib/load.ts', line, 'src/renderer -> src/main'])
    );
    expect(violations[0].message).toContain('resolves to src/main/index.ts');
    expect(violations[2].message).toContain('resolves to src/main/job.ts');
    expect(violations.find((v) => v.line === 11)?.message).toContain('resolves to src/main/runtime/tools-worker.ts');
  });

  it('exits non-zero, naming the forbidden edge, on a tree that breaks a boundary', () => {
    const root = mkdtempSync(join(tmpdir(), 'boundaries-cli-'));
    roots.push(root);
    const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    mkdirSync(join(root, 'src/renderer/src'), { recursive: true });
    mkdirSync(join(root, 'src/main'), { recursive: true });
    writeFileSync(join(root, 'src/main/api.ts'), 'export const api = 1;\n');
    writeFileSync(join(root, 'src/renderer/src/App.ts'), "import { api } from '../../main/api';\nexport const app = api;\n");
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/renderer/src/App.ts:1: [import-boundary] forbidden import edge src/renderer -> src/main: '../../main/api' resolves to src/main/api.ts"
    );
    // The allowances name files this tree does not have, so each is reported for removal.
    expect(result.stderr).toMatch(/is listed in ALLOWED .* no longer exists/);
  });

  it('exits non-zero when the only failure is an allowance that no longer applies', () => {
    const root = mkdtempSync(join(tmpdir(), 'boundaries-cli-'));
    roots.push(root);
    spawnSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'src/shared/api'), { recursive: true });
    writeFileSync(join(root, 'src/shared/api/outside.ts'), 'export const api = 1;\n');
    const result = spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('forbidden import edge');
    expect(result.stderr).toContain('`src/shared/api/outside.ts -> src/catalogue/font-library.ts` is listed in ALLOWED');
  });

  it('runs as part of npm run check:code', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'));
    expect(pkg.scripts['check:boundaries']).toBe('node scripts/check-boundaries.mjs');
    expect(pkg.scripts['check:code'].split(' && ')).toContain('npm run check:boundaries');
  });

  it('passes on this repository', () => {
    const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
