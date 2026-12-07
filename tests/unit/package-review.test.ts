import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkPackageImports,
  cleanLogLine,
  exported,
  exportedFiles,
  importResolves,
  PACKAGE_LOG_LIMIT,
  PackageLog,
  packageDiff
} from '../../src/main/runtime/package-review';

const pkg = (sections: Record<string, Record<string, string>>) => JSON.stringify({ name: 'site', ...sections });
const lock = (versions: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {},
      ...Object.fromEntries(Object.entries(versions).map(([n, v]) => [`node_modules/${n}`, { version: v }])),
      'node_modules/zod/node_modules/inner': { version: '9.9.9' }
    }
  });

describe('packageDiff', () => {
  it('names each package added, removed or changed, with what package.json asks for and the lock resolves', () => {
    const before = {
      'package.json': pkg({ dependencies: { zod: '3.22.0', marked: '^9.0.0', '@scope/x': '1.0.0' } }),
      'package-lock.json': lock({ zod: '3.22.0', marked: '9.1.0', '@scope/x': '1.0.0' })
    };
    const after = {
      'package.json': pkg({ dependencies: { zod: '4.1.0', '@scope/x': '1.0.0', dayjs: '1.11.0' } }),
      'package-lock.json': lock({ zod: '4.1.0', '@scope/x': '1.0.0', dayjs: '1.11.0' })
    };
    expect(packageDiff(before, after)).toEqual([
      {
        name: 'dayjs',
        change: 'added',
        section: 'dependencies',
        wantedBefore: null,
        wantedAfter: '1.11.0',
        resolvedBefore: null,
        resolvedAfter: '1.11.0',
        major: false
      },
      {
        name: 'marked',
        change: 'removed',
        section: 'dependencies',
        wantedBefore: '^9.0.0',
        wantedAfter: null,
        resolvedBefore: '9.1.0',
        resolvedAfter: null,
        major: false
      },
      {
        name: 'zod',
        change: 'changed',
        section: 'dependencies',
        wantedBefore: '3.22.0',
        wantedAfter: '4.1.0',
        resolvedBefore: '3.22.0',
        resolvedAfter: '4.1.0',
        major: true
      }
    ]);
  });

  it('shows a range the lock resolves anew, and a move between sections', () => {
    const before = { 'package.json': pkg({ devDependencies: { a: '^1.0.0' } }), 'package-lock.json': lock({ a: '1.0.0' }) };
    const after = { 'package.json': pkg({ dependencies: { a: '^1.0.0' } }), 'package-lock.json': lock({ a: '1.2.0' }) };
    expect(packageDiff(before, after)).toEqual([
      expect.objectContaining({ name: 'a', change: 'changed', section: 'dependencies', fromSection: 'devDependencies', major: false })
    ]);
  });

  it('takes a new minor below 1.0 as a major change, and leaves out what did not change', () => {
    const before = {
      'package.json': pkg({ dependencies: { a: '0.3.0', b: '2.0.0' } }),
      'package-lock.json': lock({ a: '0.3.0', b: '2.0.0' })
    };
    const after = {
      'package.json': pkg({ dependencies: { a: '0.4.0', b: '2.0.0' } }),
      'package-lock.json': lock({ a: '0.4.0', b: '2.0.0' })
    };
    expect(packageDiff(before, after)).toEqual([expect.objectContaining({ name: 'a', major: true })]);
  });

  it('reads files that are missing or not JSON as declaring nothing', () => {
    expect(packageDiff({ 'package.json': null, 'package-lock.json': null }, { 'package.json': '{', 'package-lock.json': 'x' })).toEqual([]);
  });
});

describe('cleanLogLine', () => {
  it('takes queries, fragments and credentials out of web addresses', () => {
    expect(cleanLogLine('GET https://user:pa55@registry.example.com/zod/-/zod-4.1.0.tgz?token=abc123&sig=x 200')).toBe(
      'GET https://…@registry.example.com/zod/-/zod-4.1.0.tgz?… 200'
    );
    expect(cleanLogLine('fetch http://registry.npmjs.org/zod#frag done')).toBe('fetch http://registry.npmjs.org/zod done');
    expect(cleanLogLine('see https://example.com/a@b/c')).toBe('see https://example.com/a@b/c');
    expect(cleanLogLine('//registry.example.com/:_authToken=secret-value')).toBe('//registry.example.com/:_authToken=…');
    expect(cleanLogLine('Authorization: Bearer abc.def')).toBe('Authorization: Bearer …');
  });

  it('takes out a username alone, terminal colours, and what is left of an address npm clipped', () => {
    expect(cleanLogLine('\u001b[31mfetch https://token@registry.example.com/x\u001b[0m')).toBe('fetch https://…@registry.example.com/x');
    expect(cleanLogLine('GET https://me:a-very-long-password-npm-cut-off…')).toBe('GET https://…');
  });

  it('cleans addresses run together, each as its own', () => {
    expect(cleanLogLine("tried 'https://a.example/x','https://u:pw@b.example/y?t=1'")).toBe(
      "tried 'https://a.example/x','https://…@b.example/y?…"
    );
    expect(cleanLogLine("tried 'https://a.example/x','http://u:pw@b.example/y'")).toBe(
      "tried 'https://a.example/x','http://…@b.example/y'"
    );
    expect(cleanLogLine('git+ssh://git:token@host.example/repo')).toBe('git+ssh://…@host.example/repo');
    // An address inside another's query goes with the query.
    expect(cleanLogLine('GET https://r.example/cb?next=demo://example/secret done')).toBe('GET https://r.example/cb?… done');
  });

  it('takes out what follows an apostrophe inside an address', () => {
    expect(cleanLogLine("GET https://registry.example/pkg#opaque'secret done")).toBe('GET https://registry.example/pkg done');
    expect(cleanLogLine("GET https://o'brien:pw@registry.example/pkg")).toBe('GET https://…@registry.example/pkg');
  });

  it('leaves a line with no address as it is', () => {
    expect(cleanLogLine('added 12 packages in 3s')).toBe('added 12 packages in 3s');
  });
});

describe('PackageLog', () => {
  it('keeps the newest lines within the limit, cleaned', () => {
    const log = new PackageLog();
    expect(log.add('   ')).toBeNull();
    expect(log.add('https://x.test/a?secret=1')).toBe('https://x.test/a?…');
    const long = 'y'.repeat(1000);
    for (let i = 0; i < 100; i++) log.add(`${i} ${long}`);
    expect(Buffer.byteLength(log.text())).toBeLessThanOrEqual(PACKAGE_LOG_LIMIT);
    expect(log.trimmed).toBe(true);
    expect(log.text().endsWith(`99 ${long}`)).toBe(true);
    expect(log.text()).not.toContain('secret');
  });
});

describe('PackageLog, in bytes', () => {
  it('counts what it keeps in UTF-8 bytes, so lines of wide characters stay within 64 KiB', () => {
    const log = new PackageLog();
    for (let i = 0; i < 40; i++) log.add(`${i} ${'é'.repeat(1000)}`);
    expect(Buffer.byteLength(log.text())).toBeLessThanOrEqual(PACKAGE_LOG_LIMIT);
    expect(log.text().length).toBeLessThan(PACKAGE_LOG_LIMIT);
    // One line longer than the whole log keeps its end, whole characters only.
    const one = new PackageLog();
    one.add(`start ${'€'.repeat(30_000)} end`);
    expect(Buffer.byteLength(one.text())).toBeLessThanOrEqual(PACKAGE_LOG_LIMIT);
    expect(one.text().endsWith(' end')).toBe(true);
    expect(one.text()).not.toContain('\ufffd');
  });
});

describe('exported', () => {
  it('reads a package’s exports as the website build does, patterns and conditions included', () => {
    const exports = {
      '.': { types: './index.d.ts', import: './index.mjs', require: './index.cjs' },
      './v4': { svelte: './v4.svelte.js', default: './v4.js' },
      './locales/*': './locales/*.js',
      './locales/private/*': null,
      './package.json': './package.json'
    };
    expect(exported(exports, '.')).toBe('./index.mjs');
    expect(exported(exports, './v4')).toBe('./v4.svelte.js');
    expect(exported(exports, './locales/en')).toBe('./locales/en.js');
    expect(exported(exports, './locales/private/x')).toBeNull();
    expect(exported(exports, './v5')).toBeUndefined();
    expect(exported('./main.js', '.')).toBe('./main.js');
    // An ESM-only release withholds `require`: the build imports it, so it is found.
    expect(exported({ '.': { require: null, import: './index.js' } }, '.')).toBe('./index.js');
    expect(exported({ '.': { import: null, require: './index.cjs' } }, '.')).toBeNull();
    // A condition that applies and withholds it decides, as Node.js reads it, whatever comes after.
    expect(exported({ '.': { import: null, default: './fallback.js' } }, '.')).toBeNull();
    // Found for the server alone is found.
    expect(exported({ '.': { browser: null, node: './server.js' } }, '.')).toBe('./server.js');
    // Found in the preview alone is found, and each environment's file is given.
    expect(exported({ '.': { production: null, development: './dev.js' } }, '.')).toBe('./dev.js');
    expect(exportedFiles({ '.': { browser: './client.js', node: './server.js' } }, '.')).toEqual(['./client.js', './server.js']);
    expect(exportedFiles({ '.': { browser: null, default: './x.js' } }, '.')).toEqual(['./x.js']);
    // The longest pattern wins wherever it is written.
    expect(exported({ './a/b/*': './specific/*.js', './a/*': './general/*.js' }, './a/b/x')).toBe('./specific/x.js');
    expect(exported({ import: './a.mjs' }, '.')).toBe('./a.mjs');
  });
});

describe('checking imports against the packages set up', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const modules = (files: Record<string, string>) => {
    const d = mkdtempSync(join(tmpdir(), 'so-imports-'));
    dirs.push(d);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(d, path)), { recursive: true });
      writeFileSync(join(d, path), text);
    }
    return d;
  };

  it('finds a path a package exports, or one it has when it exports nothing', async () => {
    const m = modules({
      'zod/package.json': JSON.stringify({ exports: { '.': './index.js', './v4': './v4/index.js' } }),
      'zod/index.js': '',
      'zod/v4/index.js': '',
      '@scope/plain/package.json': JSON.stringify({ main: 'main.js' }),
      '@scope/plain/main.js': '',
      'gone/package.json': JSON.stringify({ exports: { '.': './missing.js' } }),
      'split/package.json': JSON.stringify({ exports: { '.': { browser: './missing.js', node: './server.js' } } }),
      'split/server.js': '',
      'folder/package.json': JSON.stringify({ exports: { '.': { browser: './missing.js', node: './dist/assets' } } }),
      'folder/dist/assets/a.js': '',
      'neither/package.json': JSON.stringify({ exports: { '.': { browser: './client.js', node: './server.js' } } }),
      '@scope/plain/dist/style.css': ''
    });
    expect(await importResolves(m, 'zod')).toBe(true);
    expect(await importResolves(m, 'zod/v4')).toBe(true);
    expect(await importResolves(m, 'zod/v3')).toBe(false);
    expect(await importResolves(m, '@scope/plain')).toBe(true);
    expect(await importResolves(m, '@scope/plain/dist/style.css')).toBe(true);
    expect(await importResolves(m, '@scope/plain/dist/missing')).toBe(false);
    expect(await importResolves(m, 'absent')).toBe(false);
    // Exported, but the file it names isn't there.
    expect(await importResolves(m, 'gone')).toBe(false);
    // The browser's file is missing, the server's is there: the import still finds a file.
    expect(await importResolves(m, 'split')).toBe(true);
    // A folder is no file to import, and neither environment's missing file is found.
    expect(await importResolves(m, 'folder')).toBe(false);
    expect(await importResolves(m, 'neither')).toBe(false);
    expect(await importResolves(m, '@scope/plain/dist')).toBe(false);
  });

  it('names each import of a changed package that finds nothing, and checks no other package', async () => {
    const m = modules({ 'zod/package.json': JSON.stringify({ exports: { '.': './index.js' } }), 'zod/index.js': '' });
    const sources = [
      { name: 'Schema', source: `<script>\n\timport { z } from 'zod/v4';\n\timport x from 'other/gone';\n</script>\n` },
      { name: 'Plain', source: `<script>\n\timport { z } from 'zod';\n</script>\n` }
    ];
    expect(await checkPackageImports(m, sources, new Set(['zod']), { deadline: Date.now() + 10_000 })).toEqual({
      problems: ['“Schema” imports “zod/v4”, which the project’s packages don’t have now.'],
      timedOut: false
    });
    expect(await checkPackageImports(m, sources, new Set(['zod']), { deadline: Date.now() - 1 })).toEqual({ problems: [], timedOut: true });
  });
});
