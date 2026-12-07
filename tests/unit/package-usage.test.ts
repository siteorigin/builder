/**
 * Where a project uses its npm packages (#4633): the scan reads the code components, every code file of the project's
 * own under src/, stylesheets and package.json's scripts, offline, and says each spot exactly. Bounded, it says when it
 * stopped short, so a package it found no use of is never taken for unused.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComponentDefinition } from '@shared/types';
import { scanPackageUsage, scriptCommands, usageOf, withoutComments } from '../../src/main/project/package-usage';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'package-usage-'));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const component = (id: string, name: string, source: string): ComponentDefinition =>
  ({ id, name, kind: 'code', owner: 'project', source, sourcePath: `src/lib/siteorigin/custom/${name}.svelte` }) as ComponentDefinition;

const PKG = JSON.stringify(
  {
    name: 'site',
    scripts: { build: 'vite build', check: 'NODE_ENV=test cross-env FOO=1 svelte-check && echo done', lint: 'eslint .' },
    dependencies: { zod: '4.1.0', d3: '7.0.0', '@acme/kit': '1.0.0' },
    devDependencies: { vite: '7.0.0', 'svelte-check': '4.0.0', eslint: '9.0.0' }
  },
  null,
  2
);

const none = () => false;

describe('scanPackageUsage (#4633)', () => {
  it('finds each use in components, routes, helpers, hooks, stylesheets and scripts, with its line, column and subpath', async () => {
    const dir = project({
      'package.json': PKG,
      'src/routes/api/orders/+server.ts': `import type { RequestHandler } from './$types';\nimport { z } from 'zod/mini';\n\nexport const GET: RequestHandler = async () => {\n  const d3 = await import('d3');\n  return new Response(String(z) + String(d3));\n};\n`,
      'src/lib/helpers.js': `// import nothing from 'commented-out'\nconst kit = require('@acme/kit/server?raw');\nexport * from 'd3-array';\nconst s = "import x from 'in-a-string'";\n`,
      'src/hooks.server.ts': `export { handle } from '@acme/kit';\n`,
      'src/app.css': `/* @import 'old-theme/a.css'; */\n@import url("@fontsource/inter/400.css");\n@use 'sass-kit/mixins';\n`,
      'src/routes/+page.svelte': `<script lang="ts">\n\timport { onMount } from 'svelte';\n\timport Chart from '#lib/Chart.svelte';\n</script>\n\n<p>We import from 'everywhere'.</p>\n{#await import('zod') then m}{m}{/await}\n\n<style>\n\t@import 'maplibre-gl/dist/maplibre-gl.css';\n</style>\n`
    });
    const schema = `<script>\n\timport { z } from 'zod';\n</script>\n<p>{String(z)}</p>\n`;
    const scan = await scanPackageUsage({
      dir,
      appWrites: none,
      components: { c1: component('c1', 'Schema', schema) }
    });
    expect(scan.complete).toBe(true);
    const at = (name: string) => usageOf(scan, name).spots.map((s) => [s.file, s.line, s.column, s.kind, s.subpath, s.spec]);
    expect(at('zod')).toEqual([
      ['src/lib/siteorigin/custom/Schema.svelte', 2, 21, 'import', null, 'zod'],
      ['src/routes/+page.svelte', 7, 17, 'dynamic', null, 'zod'],
      ['src/routes/api/orders/+server.ts', 2, 20, 'import', 'mini', 'zod/mini']
    ]);
    expect(usageOf(scan, 'zod').spots[0].component).toEqual({ id: 'c1', name: 'Schema' });
    expect(at('d3')).toEqual([['src/routes/api/orders/+server.ts', 5, 28, 'dynamic', null, 'd3']]);
    expect(at('@acme/kit')).toEqual([
      ['src/hooks.server.ts', 1, 25, 'import', null, '@acme/kit'],
      ['src/lib/helpers.js', 2, 22, 'require', 'server', '@acme/kit/server?raw']
    ]);
    expect(at('d3-array')).toEqual([['src/lib/helpers.js', 3, 16, 'import', null, 'd3-array']]);
    expect(at('@fontsource/inter')).toEqual([['src/app.css', 2, 14, 'css', '400.css', '@fontsource/inter/400.css']]);
    expect(at('sass-kit')).toEqual([['src/app.css', 3, 7, 'css', 'mixins', 'sass-kit/mixins']]);
    expect(at('maplibre-gl')).toEqual([
      ['src/routes/+page.svelte', 10, 11, 'css', 'dist/maplibre-gl.css', 'maplibre-gl/dist/maplibre-gl.css']
    ]);
    // Every spot's line and column land on what was written there.
    const texts: Record<string, string> = { 'src/lib/siteorigin/custom/Schema.svelte': schema };
    for (const s of scan.spots) {
      const text = texts[s.file] ?? readFileSync(join(dir, s.file), 'utf8');
      expect(text.split('\n')[s.line - 1].slice(s.column - 1)).toMatch(new RegExp(`^${s.spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
    // Svelte, the project's own files, comments, strings and prose are no uses.
    const names = new Set(scan.spots.map((s) => s.name));
    for (const n of ['svelte', 'commented-out', 'in-a-string', 'everywhere', 'old-theme']) expect(names.has(n)).toBe(false);
    // Each script's commands, at the command in package.json's text.
    const scripts = scan.spots.filter((s) => s.kind === 'script').map((s) => [s.name, s.script, s.spec, s.line]);
    expect(scripts).toEqual([
      ['vite', 'build', 'vite', 4],
      ['svelte-check', 'check', 'svelte-check', 5],
      ['eslint', 'lint', 'eslint', 6]
    ]);
    const vite = scan.spots.find((s) => s.name === 'vite')!;
    expect(PKG.split('\n')[vite.line - 1].slice(vite.column - 1)).toMatch(/^vite build/);
  });

  it('maps a command to the package that installs it, from the installed package or else the lock', async () => {
    const dir = project({
      'package.json': JSON.stringify({
        scripts: { gen: 'site-build --out x', fmt: 'pretty-fmt .' },
        devDependencies: { '@acme/build-kit': '1.0.0', '@acme/fmt': '1.0.0' }
      }),
      'node_modules/@acme/build-kit/package.json': JSON.stringify({ name: '@acme/build-kit', bin: { 'site-build': 'bin.js' } }),
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/@acme/fmt': { version: '1.0.0', bin: { 'pretty-fmt': 'x.js' } } } })
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.complete).toBe(true);
    expect(scan.spots.map((s) => [s.name, s.script])).toEqual([
      ['@acme/build-kit', 'gen'],
      ['@acme/fmt', 'fmt']
    ]);
  });

  it('is unsure of a package whose commands are unknown when a script runs a command no package is known to install', async () => {
    const dir = project({
      'package.json': JSON.stringify({
        scripts: { gen: 'cross-env NODE_ENV=production site-build' },
        devDependencies: { '@acme/build-kit': '1.0.0', 'cross-env': '7.0.0', zod: '4.0.0' }
      }),
      'node_modules/cross-env/package.json': JSON.stringify({ bin: { 'cross-env': 'x.js' } }),
      'node_modules/zod/package.json': JSON.stringify({ name: 'zod' })
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.spots.map((s) => [s.name, s.spec])).toEqual([['cross-env', 'cross-env']]);
    // Only a package whose commands are unknown may be the one: a package known to install none is still told apart.
    expect(usageOf(scan, '@acme/build-kit')).toMatchObject({ spots: [], complete: false });
    expect(usageOf(scan, 'zod')).toMatchObject({ spots: [], complete: true });
    // The shell's own commands never make it so.
    const plain = project({
      'package.json': JSON.stringify({ scripts: { clean: 'rm -rf build && echo ok' }, devDependencies: { mystery: '1.0.0' } })
    });
    expect(usageOf(await scanPackageUsage({ dir: plain, appWrites: none, components: {} }), 'mystery').complete).toBe(true);
    // A package.json that can't be read leaves every package unsure.
    const broken = project({ 'package.json': '{ "scripts": ' });
    expect(usageOf(await scanPackageUsage({ dir: broken, appWrites: none, components: {} }), 'zod').complete).toBe(false);
  });

  it('counts the commands of both the installed package and the lock, but not a linked one’s lock entry', async () => {
    const dir = project({
      'package.json': JSON.stringify({ scripts: { a: 'new-cmd', b: 'linked-cmd' }, devDependencies: { tool: '2.0.0', linked: '1.0.0' } }),
      'node_modules/tool/package.json': JSON.stringify({ bin: { 'old-cmd': 'x.js' } }),
      'package-lock.json': JSON.stringify({
        packages: {
          'node_modules/tool': { bin: { 'new-cmd': 'y.js' } },
          'node_modules/linked': { link: true, resolved: 'packages/linked' }
        }
      })
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(usageOf(scan, 'tool').spots.map((s) => s.script)).toEqual(['a']);
    expect(usageOf(scan, 'linked')).toMatchObject({ spots: [], complete: false });
    // The installed package's own commands count too, and a command only the lock tells of leaves the unknown unsure.
    const both = project({
      'package.json': JSON.stringify({ scripts: { c: 'old-cmd' }, devDependencies: { tool: '2.0.0', other: '1.0.0' } }),
      'node_modules/tool/package.json': JSON.stringify({ bin: { 'old-cmd': 'x.js' } })
    });
    const installed = await scanPackageUsage({ dir: both, appWrites: none, components: {} });
    expect(usageOf(installed, 'tool').spots.map((s) => s.script)).toEqual(['c']);
    expect(usageOf(installed, 'other').complete).toBe(true);
    const lockOnly = project({
      'package.json': JSON.stringify({ scripts: { c: 'new-cmd' }, devDependencies: { tool: '2.0.0', other: '1.0.0' } }),
      'package-lock.json': JSON.stringify({ packages: { 'node_modules/tool': { bin: { 'new-cmd': 'y.js' } } } })
    });
    const locked = await scanPackageUsage({ dir: lockOnly, appWrites: none, components: {} });
    expect(usageOf(locked, 'tool').spots).toHaveLength(1);
    expect(usageOf(locked, 'other').complete).toBe(false);
  });

  it('reads every root config and the project’s own helpers it imports, outside src/ too', async () => {
    const dir = project({
      'postcss.config.js': `module.exports = { plugins: [require('autoprefixer')] };\n`,
      'vite.config.js': `import { plugins } from './build/plugins';\nimport '../outside.js';\n`,
      'build/plugins.ts': `export { default as plugins } from './more.js';\nimport icons from 'unplugin-icons/vite';\n`,
      'build/more.js': `import 'rollup-plugin-x';\n`
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.complete).toBe(true);
    expect(scan.spots.map((s) => [s.file, s.name])).toEqual([
      ['postcss.config.js', 'autoprefixer'],
      ['build/plugins.ts', 'unplugin-icons'],
      ['build/more.js', 'rollup-plugin-x']
    ]);
  });

  it('reads the build configuration’s imports, and places script spots in one pass however long the script', async () => {
    const dir = project({
      'vite.config.ts': `import { sveltekit } from '@sveltejs/kit/vite';\nimport icons from 'unplugin-icons/vite';\n`,
      'package.json': JSON.stringify({
        scripts: { many: Array(25000).fill('"eslint" .').join(' && ') },
        devDependencies: { eslint: '9.0.0' }
      })
    });
    const started = performance.now();
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(usageOf(scan, 'unplugin-icons').spots.map((s) => [s.file, s.line, s.subpath])).toEqual([['vite.config.ts', 2, 'vite']]);
    expect(usageOf(scan, 'eslint').spots).toHaveLength(25000);
  });

  it('reads the files Vite builds that the workspace doesn’t open, and every TypeScript way to name a module', async () => {
    const dir = project({
      'src/lib/Chart.tsx': `import React from 'react'; import { z } from 'zod';\nexport const C = () => <div>{String(z)}</div>;\nexport const P = () => <p>import "prose-only" from the docs</p>;\n`,
      'src/styles/app.scss': `// @use "commented-out";\n@use "sass-kit";\n@import"modern-normalize/modern-normalize.css";\n`,
      'src/lib/legacy.cts': `import d3 = require('d3');\ntype T = import('three').Vector3;\nexport = d3;\n`
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.complete).toBe(true);
    expect(scan.spots.map((s) => [s.file, s.name, s.line])).toEqual([
      ['src/lib/Chart.tsx', 'react', 1],
      ['src/lib/Chart.tsx', 'zod', 1],
      ['src/lib/legacy.cts', 'd3', 1],
      ['src/lib/legacy.cts', 'three', 2],
      ['src/styles/app.scss', 'sass-kit', 2],
      ['src/styles/app.scss', 'modern-normalize', 3]
    ]);
  });

  it('never follows a config’s import out of the project, and reads each helper once, in every spelling that exists', async () => {
    const outside = project({ 'plugins.js': `import 'outside-only';\n` });
    const dir = project({
      'vite.config.js': `import './linked/plugins.js';\nimport './..\\\\outside.js';\nimport './helper';\nimport './ui/Button';\n`,
      'other.config.cjs': `require('./helper');\n`,
      'helper.js': `import 'helper-file';\n`,
      'helper/index.js': `import 'helper-folder';\n`,
      'ui/Button.tsx': `import { clsx } from 'clsx';\n`,
      'other.config.mjs': `import './..helpers/build.js';\n`,
      '..helpers/build.js': `import 'dotted-helper';\n`
    });
    symlinkSync(outside, join(dir, 'linked'), 'dir');
    symlinkSync(dir, join(dir, 'loop'), 'dir');
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.spots.map((s) => [s.file, s.name])).toEqual([
      ['helper.js', 'helper-file'],
      ['helper/index.js', 'helper-folder'],
      ['..helpers/build.js', 'dotted-helper'],
      ['ui/Button.tsx', 'clsx']
    ]);
    // The backslashed path couldn't be placed, so the scan doesn't claim to have read everything.
    expect(scan.complete).toBe(false);
  });

  it('reads Sass’s comments as comments but never an unquoted url’s slashes as one', async () => {
    const dir = project({
      'src/styles/app.scss': `$logo: url(https://example.com/logo.svg); @use "sass-kit";\n/* @use "block-comment"; */\n// a /* in a line comment\n@use "after-comment";\n$x: "a // b"; /*\n*/ @use "after-string";\n`
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.spots.map((s) => [s.name, s.line, s.column])).toEqual([
      ['sass-kit', 1, 49],
      ['after-comment', 4, 7],
      ['after-string', 6, 10]
    ]);
  });

  it('reads what Node loads first as a use, and never a script’s own name as a package', async () => {
    const dir = project({
      'package.json': JSON.stringify({
        scripts: {
          lint: 'echo ok',
          check: 'npm run lint && pnpm lint',
          seed: 'node --import tsx scripts/seed.ts',
          eslint: 'echo ok',
          go: 'pnpm exec eslint .',
          env: 'node -r ./node_modules/dotenv/config.js app.js',
          cli: 'node cli.js -- --import vitest',
          cond: 'node --conditions custom --require tsx app.js',
          fallback: 'node --conditions || eslint .'
        },
        devDependencies: { lint: '1.0.0', tsx: '4.0.0', eslint: '9.0.0', dotenv: '16.0.0', vitest: '3.0.0' }
      }),
      'node_modules/eslint/package.json': JSON.stringify({ bin: { eslint: 'x.js' } }),
      'node_modules/dotenv/package.json': JSON.stringify({ name: 'dotenv' }),
      'node_modules/vitest/package.json': JSON.stringify({ bin: { vitest: 'x.js' } }),
      'node_modules/lint/package.json': JSON.stringify({ bin: { lint: 'x.js' } }),
      'node_modules/tsx/package.json': JSON.stringify({ bin: { tsx: 'x.js' } })
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(usageOf(scan, 'lint')).toMatchObject({ spots: [], complete: true });
    expect(usageOf(scan, 'tsx').spots.map((s) => s.script)).toEqual(['seed', 'cond']);
    // `pnpm exec` runs the command, not the script of that name.
    expect(usageOf(scan, 'eslint').spots.map((s) => s.script)).toEqual(['go', 'fallback']);
    expect(usageOf(scan, 'dotenv').spots.map((s) => [s.script, s.subpath])).toEqual([['env', 'config.js']]);
    // What follows the script Node runs is the script's.
    expect(usageOf(scan, 'vitest').spots).toEqual([]);
  });

  it('says it stopped short when a folder is deeper than it reads, or can’t be read', async () => {
    const deep = `src/${Array.from({ length: 26 }, (_, i) => `d${i}`).join('/')}/x.ts`;
    const dir = project({ [deep]: `import 'zod';\n` });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(usageOf(scan, 'zod')).toMatchObject({ spots: [], complete: false });
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const shut = project({ 'src/lib/private/x.ts': `import 'zod';\n`, 'src/lib/open.ts': '' });
    chmodSync(join(shut, 'src/lib/private'), 0o000);
    try {
      expect(usageOf(await scanPackageUsage({ dir: shut, appWrites: none, components: {} }), 'zod')).toMatchObject({
        spots: [],
        complete: false
      });
    } finally {
      chmodSync(join(shut, 'src/lib/private'), 0o755);
    }
  });

  it('says it stopped short when it reaches its bounds, a file too large, or the listing’s end', async () => {
    const files: Record<string, string> = { 'package.json': '{}' };
    for (let i = 0; i < 5; i++) files[`src/lib/f${i}.ts`] = `import 'zod';\n`;
    const dir = project(files);
    const all = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(all).toMatchObject({ complete: true });
    expect(usageOf(all, 'zod').spots).toHaveLength(5);
    const fewer = await scanPackageUsage({ dir, appWrites: none, components: {}, maxFiles: 3 });
    expect(fewer.complete).toBe(false);
    expect(usageOf(fewer, 'zod')).toMatchObject({ complete: false });
    expect(usageOf(fewer, 'zod').spots).toHaveLength(2);
    expect((await scanPackageUsage({ dir, appWrites: none, components: {}, maxBytes: 20 })).complete).toBe(false);
    // A file the app writes is never read as the project's own.
    const own = await scanPackageUsage({ dir, appWrites: (p) => p === 'src/lib/f0.ts', components: {} });
    expect(usageOf(own, 'zod').spots.map((s) => s.file)).not.toContain('src/lib/f0.ts');
    const big = project({ 'src/lib/big.ts': `import 'zod';\n${'//'.repeat(300 * 1024)}\n` });
    expect((await scanPackageUsage({ dir: big, appWrites: none, components: {} })).complete).toBe(false);
  });

  it('reads code its parser can’t as text, and stays linear on code made of keywords', async () => {
    const dir = project({
      'src/lib/broken.ts': `import { z } from 'zod';\nconst x = ;\nconst y = require("d3");\n`,
      'src/lib/many.ts': `${'import '.repeat(40000)}\n${'export {'.repeat(20000)}\n`
    });
    const started = performance.now();
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(scan.spots.map((s) => [s.name, s.line])).toEqual([
      ['zod', 1],
      ['d3', 3]
    ]);
    // Many uses in one large file are placed without reading the file again for each.
    const many = project({ 'src/lib/many-imports.ts': `import 'zod';\n`.repeat(36000) });
    const at = performance.now();
    const lots = await scanPackageUsage({ dir: many, appWrites: none, components: {} });
    expect(performance.now() - at).toBeLessThan(3000);
    expect(lots.spots).toHaveLength(36000);
    expect(lots.spots[35999]).toMatchObject({ line: 36000, column: 9 });
  });
});

describe('scriptCommands and withoutComments (#4633)', () => {
  it('finds the command each part of a script runs, past variables and runners, and the runners themselves', () => {
    const words = (s: string) => scriptCommands(s).map((c) => (c.pkg ? `pkg:${c.word}` : c.word));
    expect(words('NODE_ENV=x vite build && tsc -p . || npx --yes svelte-kit sync; pnpm exec playwright test | cat')).toEqual([
      'vite',
      'tsc',
      'npx',
      'svelte-kit',
      'pnpm',
      'playwright',
      'cat'
    ]);
    expect(words('./scripts/x.sh && node scripts/y.js')).toEqual(['node']);
    expect(words('cross-env NODE_ENV=production eslint .')).toEqual(['cross-env', 'eslint']);
    expect(words('yarn eslint . && pnpm vitest run && yarn run tsc && npm test && pnpm install')).toEqual([
      'yarn',
      'eslint',
      'pnpm',
      'vitest',
      'yarn',
      'tsc',
      'npm',
      'pnpm'
    ]);
    expect(words('echo "a \\"b\\" c" && eslint .')).toEqual(['echo', 'eslint']);
    expect(words('echo ready\neslint .')).toEqual(['echo', 'eslint']);
    expect(words('pnpm --silent eslint . && pnpm -s exec vitest && yarn --silent tsc')).toEqual([
      'pnpm',
      'eslint',
      'pnpm',
      'vitest',
      'yarn',
      'tsc'
    ]);
    expect(
      words('node --import tsx scripts/a.ts && node -r dotenv/config b.js && node --loader=ts-node/esm c.ts && node -r ./local.js d.js')
    ).toEqual(['node', 'pkg:tsx', 'node', 'pkg:dotenv/config', 'node', 'pkg:ts-node/esm', 'node']);
    expect(words('"eslint" . && ./node_modules/.bin/prettier --check . && node_modules/.bin/tsc')).toEqual(['eslint', 'prettier', 'tsc']);
    expect(words('npx -p typescript tsc && npx --package=@acme/kit kit-cli')).toEqual([
      'npx',
      'pkg:typescript',
      'tsc',
      'npx',
      'pkg:@acme/kit',
      'kit-cli'
    ]);
    // Where each starts, so a spot lands on it.
    const s = 'A=1 "eslint" . && ./node_modules/.bin/prettier . && npx --package=zod z';
    for (const c of scriptCommands(s)) expect(s.slice(c.at)).toMatch(new RegExp(`^${c.word}`));
  });

  it('blanks comments in place and leaves strings that look like them', () => {
    const code = `const u = 'https://x'; // note\n/* a\nb */ const v = "/* no */";`;
    const out = withoutComments(code);
    expect(out).toHaveLength(code.length);
    expect(out).toBe(`const u = 'https://x';        \n    \n     const v = "/* no */";`);
  });
});
