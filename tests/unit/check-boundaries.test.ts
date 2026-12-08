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

const edges = (violations: Violation[]) => violations.map((v) => [v.file, v.line, /edge (\S+ -> \S+):/.exec(v.message)?.[1]]);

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
        content: "import { tree } from '@engine/tree';\nimport { p } from '@pipeline/apply';\nexport const x = 1;\n"
      },
      {
        path: 'src/renderer/src/App.tsx',
        content:
          "import React from 'react';\nimport { a } from '@shared/a';\nimport { t } from '@engine/tree';\nimport './app.css?inline';\n"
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
      ['src/shared/a.ts', 9, 'src/shared -> src/main']
    ]);
    expect(formatViolation(violations[0])).toBe(
      "src/shared/a.ts:1: [import-boundary] forbidden import edge src/shared -> src/engine: '@engine/tree' resolves to src/engine/tree"
    );
  });

  it('reports src/engine and src/generator importing src/main or Electron', () => {
    const violations = check([
      { path: 'src/engine/a.ts', content: "import { x } from '../main/x';\nimport { app } from 'electron/main';\n" },
      { path: 'src/generator/b.ts', content: "import { app } from 'electron';\nexport { y } from '../main/project/y';\n" }
    ]);
    expect(edges(violations)).toEqual([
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
        content: "<p>import x from 'electron'</p>\n<script>\n  import { x } from '../main/x';\n</script>\n"
      }
    ]);
    expect(edges(violations)).toEqual([['src/generator/Card.svelte', 3, 'src/generator -> src/main']]);
  });

  it('lets an allowed src/shared edge through, but not a new one from the same file', () => {
    const files = [{ path: 'src/shared/a.ts', content: "import { tree } from '@engine/tree';\nimport { s } from '@engine/schema';\n" }];
    expect(edges(check(files, ['src/shared/a.ts -> src/engine/tree']))).toEqual([['src/shared/a.ts', 2, 'src/shared -> src/engine']]);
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
      "src/renderer/src/App.ts:1: [import-boundary] forbidden import edge src/renderer -> src/main: '../../main/api' resolves to src/main/api"
    );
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
