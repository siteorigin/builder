/**
 * `npm run check:policy` (scripts/check-policy.mjs): each rule names the file, line and rule of what it finds, and the
 * repository itself passes. Fixtures are written to a temp folder and listed by hand, so a case-insensitive disk can
 * still hold two names that differ only in case. Directive text is built from pieces so this file passes its own scan.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error A plain script, without types.
import { checkPolicy, formatViolation } from '../../scripts/check-policy.mjs';

type File = { path: string; mode?: string; content?: string };
type Violation = { file: string; line: number; rule: string; message: string };

const TS = '@ts-';
const roots: string[] = [];
const ALIASES = { '@shared': 'src/shared' };

/** Write the files to a temp folder and check them; a file's content defaults to an empty module. */
function check(files: File[], tracked: File[] = files): Violation[] {
  const root = mkdtempSync(join(tmpdir(), 'policy-'));
  roots.push(root);
  for (const f of files) {
    mkdirSync(dirname(join(root, f.path)), { recursive: true });
    writeFileSync(join(root, f.path), f.content ?? 'export {};\n');
  }
  const list = [{ path: 'package-lock.json', mode: '100644' }, ...tracked.map((f) => ({ path: f.path, mode: f.mode ?? '100644' }))];
  if (!tracked.some((f) => f.path === 'package-lock.json')) writeFileSync(join(root, 'package-lock.json'), '{}');
  return checkPolicy({
    root,
    files: tracked.some((f) => f.path === 'package-lock.json') ? tracked.map((f) => ({ path: f.path, mode: f.mode ?? '100644' })) : list,
    aliases: ALIASES
  });
}

const rules = (violations: Violation[]) => violations.map((v) => v.rule);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('repository policy check', () => {
  it('passes on a clean tree', () => {
    const files = [
      { path: 'src/shared/util.ts' },
      {
        path: 'src/main.ts',
        content: "import { a } from './shared/util';\nimport '@shared/util';\nimport fs from 'node:fs';\nexport const b = a;\n"
      }
    ];
    expect(check(files)).toEqual([]);
  });

  it('reports an import whose casing differs from the file on disk, with its file and line', () => {
    const violations = check([
      { path: 'src/shared/Util.ts' },
      { path: 'src/main.ts', content: "export {};\nimport { a } from './shared/util';\nimport '@shared/util';\nimport('./Shared/Util');\n" }
    ]);
    expect(violations.map((v) => [v.file, v.line, v.rule])).toEqual([
      ['src/main.ts', 2, 'import-case'],
      ['src/main.ts', 3, 'import-case'],
      ['src/main.ts', 4, 'import-case']
    ]);
    expect(formatViolation(violations[0])).toMatch(/^src\/main\.ts:2: \[import-case\] /);
  });

  it('accepts exact casing, an index file, a .js specifier for a .ts file, and a query suffix', () => {
    const files = [
      { path: 'src/Foo/index.ts' },
      { path: 'src/Bar.ts' },
      { path: 'src/x.css' },
      { path: 'src/a.ts', content: "import './Foo';\nimport './Bar.js';\nimport './x.css?inline';\n" }
    ];
    expect(check(files)).toEqual([]);
  });

  it('reports two tracked paths that differ only in case', () => {
    const violations = check(
      [{ path: 'src/a/Readme.md' }, { path: 'src/a/README.md' }],
      [{ path: 'src/a/Readme.md' }, { path: 'src/a/README.md' }]
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ rule: 'path-case', line: 1 });
    expect(violations[0].message).toContain('src/a/README.md');
  });

  it('reports folders that differ only in case', () => {
    const files = [{ path: 'src/Docs/a.md' }, { path: 'src/docs/b.md' }];
    expect(rules(check(files))).toEqual(['path-case']);
  });

  it('reports blanket and file-wide type suppressions with their line', () => {
    const violations = check([
      {
        path: 'src/a.ts',
        content:
          [`// ${TS}nocheck`, 'export {};', `// ${TS}ignore`, `/* ${TS}ignore: because */`, `// ${TS}expect-error a reason`].join('\n') +
          '\n'
      }
    ]);
    expect(violations.map((v) => [v.line, v.rule])).toEqual([
      [1, 'ts-suppression'],
      [3, 'ts-suppression'],
      [4, 'ts-suppression']
    ]);
  });

  it('reports a lint disable with no rule, and accepts one that names its rules', () => {
    const lint = (name: string) => [
      '// ' + name + '-disable-next-line',
      '// ' + name + '-disable-next-line no-console -- why',
      '// ' + name + '-disable-next-line -- why only',
      '/* ' + name + '-disable */',
      '/* ' + name + '-disable no-console */',
      '// ' + name + '-disable-line'
    ];
    for (const name of ['eslint', 'oxlint']) {
      const violations = check([{ path: 'src/a.ts', content: lint(name).join('\nexport {};\n') + '\n' }]);
      expect(violations.filter((v) => v.rule === 'blanket-disable')).toHaveLength(4);
      expect(violations.every((v) => v.rule === 'blanket-disable' && v.file === 'src/a.ts' && v.line > 0)).toBe(true);
    }
  });

  it('requires exactly one lockfile, at the root', () => {
    expect(rules(check([{ path: 'yarn.lock', content: '' }]))).toEqual(['lockfile']);
    expect(rules(check([{ path: 'pnpm-lock.yaml', content: '' }]))).toEqual(['lockfile']);
    expect(check([{ path: 'relay/package-lock.json', content: '{}' }]).map((v) => [v.file, v.rule])).toEqual([
      ['relay/package-lock.json', 'lockfile']
    ]);
    expect(check([{ path: 'templates/site/package-lock.json', content: '{}' }])).toEqual([]);
    // The root lockfile itself missing.
    const root = mkdtempSync(join(tmpdir(), 'policy-'));
    roots.push(root);
    expect(checkPolicy({ root, files: [], aliases: {} })).toMatchObject([{ file: 'package-lock.json', rule: 'lockfile' }]);
  });

  it('requires a portable env shebang on scripts and on every executable file', () => {
    const violations = check([
      { path: 'scripts/ok.mjs', mode: '100755', content: '#!/usr/bin/env node\nexport {};\n' },
      { path: 'scripts/ok-s.sh', mode: '100755', content: '#!/usr/bin/env -S node --no-warnings\n' },
      { path: 'scripts/bad.mjs', content: '#!/usr/local/bin/node\nexport {};\n' },
      { path: '.githooks/pre-commit', mode: '100755', content: '#!/bin/sh\nset -eu\n' },
      { path: 'scripts/none.sh', mode: '100755', content: 'echo hi\n' },
      { path: 'scripts/plain.sh', content: 'echo hi\n' }
    ]);
    expect(violations.map((v) => [v.file, v.line, v.rule]).sort()).toEqual([
      ['.githooks/pre-commit', 1, 'shebang'],
      ['scripts/bad.mjs', 1, 'shebang'],
      ['scripts/none.sh', 1, 'shebang']
    ]);
  });

  it('exits non-zero from the command line, naming file, line and rule', () => {
    const script = join(__dirname, '..', '..', 'scripts', 'check-policy.mjs');
    const root = mkdtempSync(join(tmpdir(), 'policy-cli-'));
    roots.push(root);
    writeFileSync(join(root, 'package-lock.json'), '{}');
    writeFileSync(join(root, 'a.ts'), `export {};\n// ${TS}ignore\n`);
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '-A'], { cwd: root });
    const result = spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('a.ts:2: [ts-suppression]');
  });

  it('passes on this repository', () => {
    const script = join(__dirname, '..', '..', 'scripts', 'check-policy.mjs');
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
