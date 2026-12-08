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

  it('reports a mis-cased index, .js specifier, query suffix, tight and commented import forms', () => {
    const violations = check([
      { path: 'src/Foo/index.ts' },
      { path: 'src/Bar.ts' },
      { path: 'src/x.css' },
      {
        path: 'src/a.ts',
        content: [
          "import './foo';",
          "import './bar.js';",
          "import './X.css?inline';",
          "import{x}from'./bar';",
          "await import( /* c */ './bar');",
          "import './Bar'; // exact, fine"
        ].join('\n')
      }
    ]);
    expect(violations.map((v) => [v.line, v.rule])).toEqual([1, 2, 3, 4, 5].map((n) => [n, 'import-case']));
  });

  it('reports a stylesheet @import whose casing differs', () => {
    const violations = check([
      { path: 'src/styles/Tokens.css' },
      {
        path: 'src/styles/index.css',
        content: [
          "@import './tokens.css';",
          "@import url('./tokens.css');",
          '@import url(./tokens.css);',
          "@import /* theme */ './tokens.css';",
          "@import './Tokens.css';"
        ].join('\n')
      }
    ]);
    expect(violations.map((v) => [v.file, v.line, v.rule])).toEqual([1, 2, 3, 4].map((n) => ['src/styles/index.css', n, 'import-case']));
  });

  it('resolves in the order a case-insensitive disk does: a mis-cased file wins over an exact index', () => {
    const violations = check([{ path: 'src/Foo.ts' }, { path: 'src/foo/index.ts' }, { path: 'src/a.ts', content: "import './foo';\n" }]);
    expect(violations.map((v) => v.rule)).toEqual(['import-case']);
  });

  it('reads the aliases from tsconfig.base.json, tolerating comments and trailing commas', () => {
    const root = mkdtempSync(join(tmpdir(), 'policy-alias-'));
    roots.push(root);
    mkdirSync(join(root, 'src/shared'), { recursive: true });
    writeFileSync(join(root, 'package-lock.json'), '{}');
    writeFileSync(
      join(root, 'tsconfig.base.json'),
      '{\n  "compilerOptions": { // aliases\n    "paths": { "@shared/*": ["./src/shared/*" /* the shared code */], }, },\n}\n'
    );
    writeFileSync(join(root, 'src/shared/Util.ts'), 'export {};\n');
    writeFileSync(join(root, 'src/a.ts'), "import '@shared/util';\n");
    const files = ['package-lock.json', 'src/shared/Util.ts', 'src/a.ts', 'tsconfig.base.json'].map((path) => ({ path, mode: '100644' }));
    expect(checkPolicy({ root, files }).map((v: Violation) => [v.file, v.line, v.rule])).toEqual([['src/a.ts', 1, 'import-case']]);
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
    // A folder against a file of the same name.
    expect(rules(check([{ path: 'docs/readme.md' }], [{ path: 'Docs' }, { path: 'docs/readme.md' }]))).toEqual(['path-case']);
  });

  it('reports blanket and file-wide type suppressions with their line, in line and block comments', () => {
    const violations = check([
      {
        path: 'src/a.ts',
        content: [
          `// ${TS}nocheck`,
          'export {};',
          `// ${TS}ignore`,
          `/* ${TS}ignore: because */`,
          `/*`,
          ` ${TS}ignore */`,
          `// ${TS}expect-error a reason`,
          `const text = 'ignore';`,
          `// use ${TS}expect-error rather than ${TS}ignore`,
          `const url = 'app://x'; /* ${TS}ignore */`,
          `const accept = 'text/html, */*'; // ${TS}ignore`,
          `// ${TS}ignore-next-line`
        ].join('\n')
      }
    ]);
    expect(violations.map((v) => [v.line, v.rule])).toEqual([
      [1, 'ts-suppression'],
      [3, 'ts-suppression'],
      [4, 'ts-suppression'],
      [6, 'ts-suppression'],
      [10, 'ts-suppression'],
      [11, 'ts-suppression'],
      [12, 'ts-suppression']
    ]);
  });

  it('reports a lint disable with no rule, and accepts one that names its rules', () => {
    for (const name of ['eslint', 'oxlint']) {
      const content = [
        `// ${name}-disable-next-line`, // 1: blanket
        `// ${name}-disable-next-line no-console -- why`, // 2
        `// ${name}-disable-next-line -- why only`, // 3: blanket
        `/* ${name}-disable */`, // 4: blanket
        `/* ${name}-disable no-console */`, // 5
        `// ${name}-disable-line`, // 6: blanket
        '/*', // 7
        `${name}-disable`, // 8: blanket
        '*/',
        `/* ${name}-disable , */`, // 10: blanket
        `/* ${name}-disable`, // 11
        '  no-console, no-debugger */',
        `const s = '// ${name}-disable';`,
        `// ${name}-disable-next-line-extra`,
        `const accept = 'text/html, */*'; // ${name}-disable-next-line`, // 15: blanket after a MIME wildcard
        `/* ${name}-disable no-alert */ /* ${name}-disable */`, // 16: a blanket after a named one
        `/* ${name}-disable *//* c */`, // 17: a blanket against another comment
        'export {};'
      ].join('\n');
      const violations = check([{ path: 'src/a.ts', content }]);
      expect(violations.map((v) => [v.file, v.line, v.rule])).toEqual(
        [1, 3, 4, 6, 8, 10, 15, 16, 17].map((n) => ['src/a.ts', n, 'blanket-disable'])
      );
    }
  });

  it('finds directives on CRLF lines, and a stylesheet import with a comment against @import', () => {
    const lint = check([{ path: 'src/a.ts', content: `// ${'eslint'}-disable-next-line\r\nexport {};\r\n/* ${'oxlint'}-disable */\r\n` }]);
    expect(lint.map((v) => [v.line, v.rule])).toEqual([
      [1, 'blanket-disable'],
      [3, 'blanket-disable']
    ]);
    const css = check([{ path: 'a/Tokens.css' }, { path: 'a/b.css', content: "@import/* theme */ './tokens.css';\n" }]);
    expect(css.map((v) => [v.file, v.line, v.rule])).toEqual([['a/b.css', 1, 'import-case']]);
    // Each comment ends at its own close, so a later import is still read.
    const later = check([
      { path: 'a/Tokens.css' },
      { path: 'a/Third.css' },
      { path: 'a/c.css', content: "@import/* a */ url(./Tokens.css);\n@import './other.css';\n@import /* b */ './third.css';\n" }
    ]);
    expect(later.map((v) => [v.line, v.rule])).toEqual([[3, 'import-case']]);
  });

  it('requires exactly one lockfile, at the root', () => {
    expect(rules(check([{ path: 'yarn.lock', content: '' }]))).toEqual(['lockfile']);
    expect(rules(check([{ path: 'pnpm-lock.yaml', content: '' }]))).toEqual(['lockfile']);
    expect(check([{ path: 'relay/package-lock.json', content: '{}' }]).map((v) => [v.file, v.rule])).toEqual([
      ['relay/package-lock.json', 'lockfile']
    ]);
    expect(rules(check([{ path: 'deno.lock', content: '' }]))).toEqual(['lockfile']);
    expect(rules(check([{ path: 'templates/dev/package-lock.json', content: '{}' }]))).toEqual(['lockfile']);
    expect(check([{ path: 'templates/sveltekit-brochure/files/package-lock.json', content: '{}' }])).toEqual([]);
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
      { path: 'scripts/plain.sh', content: 'echo hi\n' },
      { path: 'scripts/crlf.sh', mode: '100755', content: '#!/usr/bin/env sh\r\nset -eu\r\n' },
      { path: 'scripts/args.sh', mode: '100755', content: '#!/usr/bin/env sh -eu\n' },
      { path: 'scripts/bare.sh', mode: '100755', content: '#!/usr/bin/env -S\n' }
    ]);
    expect(violations.map((v) => [v.file, v.line, v.rule]).sort()).toEqual([
      ['.githooks/pre-commit', 1, 'shebang'],
      ['scripts/args.sh', 1, 'shebang'],
      ['scripts/bad.mjs', 1, 'shebang'],
      ['scripts/bare.sh', 1, 'shebang'],
      ['scripts/crlf.sh', 1, 'shebang'],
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

  it('exits non-zero, with a message, when it cannot run', () => {
    const script = join(__dirname, '..', '..', 'scripts', 'check-policy.mjs');
    const result = spawnSync(process.execPath, [script, '--root', join(tmpdir(), 'policy-no-such-folder')], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('could not run');
  });

  it('passes on this repository', () => {
    const script = join(__dirname, '..', '..', 'scripts', 'check-policy.mjs');
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
