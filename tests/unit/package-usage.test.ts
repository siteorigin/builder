/**
 * Where a project uses its npm packages (#4633): the scan reads the code components, every code file of the project's
 * own under src/, stylesheets and package.json's scripts, offline, and says each spot exactly. Bounded, it says when it
 * stopped short, so a package it found no use of is never taken for unused.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  it('is incomplete when a script runs a command a package whose commands are unknown may install', async () => {
    const dir = project({
      'package.json': JSON.stringify({
        scripts: { gen: 'cross-env NODE_ENV=production site-build' },
        devDependencies: { '@acme/build-kit': '1.0.0' }
      })
    });
    const scan = await scanPackageUsage({ dir, appWrites: none, components: {} });
    expect(scan.spots).toEqual([]);
    expect(scan.complete).toBe(false);
    // The shell's own commands never make it so.
    const plain = project({
      'package.json': JSON.stringify({ scripts: { clean: 'rm -rf build && echo ok' }, devDependencies: { mystery: '1.0.0' } })
    });
    expect((await scanPackageUsage({ dir: plain, appWrites: none, components: {} })).complete).toBe(true);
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
  });
});

describe('scriptCommands and withoutComments (#4633)', () => {
  it('finds the command each part of a script runs, past variables and runners', () => {
    expect(
      scriptCommands('NODE_ENV=x vite build && tsc -p . || npx --yes svelte-kit sync; pnpm exec playwright test | cat').map((c) => c.word)
    ).toEqual(['vite', 'tsc', 'svelte-kit', 'playwright', 'cat']);
    expect(scriptCommands('./scripts/x.sh && node scripts/y.js').map((c) => c.word)).toEqual(['node']);
  });

  it('blanks comments in place and leaves strings that look like them', () => {
    const code = `const u = 'https://x'; // note\n/* a\nb */ const v = "/* no */";`;
    const out = withoutComments(code);
    expect(out).toHaveLength(code.length);
    expect(out).toBe(`const u = 'https://x';        \n    \n     const v = "/* no */";`);
  });
});
