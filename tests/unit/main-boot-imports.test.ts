/**
 * What the main process evaluates before it can make the window: the boot entry turns on Node's compile cache before the
 * app's own modules load (boot.ts), and the app's static imports leave out the packages only some of its work needs,
 * which load on first use (lazy-packages.ts). The Svelte compiler alone was about 75 ms of every launch.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acorn, acornTsParser, basicFtp, ssh2, svelteCompiler, tldts } from '../../src/main/lazy-packages';
import { atLaunch } from './static-imports';

describe('what the main process evaluates before its window', () => {
  it('starts from the boot entry, which loads only the compile cache’s folder name and the early link listener before turning it on', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).main).toBe('./out/main/boot.mjs');
    // The listener for macOS's siteorigin:// links (#4578), which may arrive before the app's modules have loaded.
    expect(atLaunch('src/main/boot.ts').files.sort()).toEqual(['src/main/boot.ts', 'src/main/code-cache.ts', 'src/main/early-links.ts']);
    const boot = readFileSync('src/main/boot.ts', 'utf8');
    // The cache is on before the app's modules are loaded, and the app is awaited, so Electron's ready waits for it.
    const on = boot.indexOf('enableCompileCache(');
    const app = boot.search(/^await import\('\.\/index'\);$/m);
    expect(on).toBeGreaterThan(0);
    expect(app).toBeGreaterThan(on);
  });

  it('never the Svelte compiler, Acorn, ssh2, basic-ftp or tldts', () => {
    const { packages } = atLaunch('src/main/index.ts');
    // The walk reaches the app's packages: an empty list would prove nothing.
    expect(packages.has('electron')).toBe(true);
    const lazy = ['svelte', 'acorn', '@sveltejs/acorn-typescript', 'ssh2', 'basic-ftp', 'tldts'];
    expect([...packages.keys()].filter((p) => lazy.includes(p))).toEqual([]);
  });
});

describe('the packages loaded on first use', () => {
  it('are each loaded once, and the Svelte compiler parses as its ES module build does', async () => {
    for (const load of [svelteCompiler, acorn, acornTsParser, ssh2, basicFtp, tldts]) expect(load()).toBe(load());
    expect(typeof ssh2().Client).toBe('function');
    expect(typeof basicFtp().Client).toBe('function');
    expect(tldts().getDomain('www.example.co.uk')).toBe('example.co.uk');
    // Acorn with TypeScript reads what plain Acorn refuses, the same tree as the ES module plugin makes.
    const ts = 'export const n: number = 1 satisfies number;';
    expect(() => acorn().parse(ts, { ecmaVersion: 'latest', sourceType: 'module' })).toThrow();
    const { tsPlugin } = await import('@sveltejs/acorn-typescript');
    const { Parser } = await import('acorn');
    expect(JSON.parse(JSON.stringify(acornTsParser().parse(ts, { ecmaVersion: 'latest', sourceType: 'module' })))).toEqual(
      JSON.parse(JSON.stringify(Parser.extend(tsPlugin()).parse(ts, { ecmaVersion: 'latest', sourceType: 'module' })))
    );
    const source = '<script>let { title } = $props();</script>\n<h1 class="a">{title}</h1>\n<style>h1 { color: red; }</style>\n';
    const esm = await import('svelte/compiler');
    expect(svelteCompiler().VERSION).toBe(esm.VERSION);
    expect(JSON.parse(JSON.stringify(svelteCompiler().parse(source, { modern: true })))).toEqual(
      JSON.parse(JSON.stringify(esm.parse(source, { modern: true })))
    );
    expect(svelteCompiler().compile(source, { generate: 'server' }).js.code).toBe(esm.compile(source, { generate: 'server' }).js.code);
  });
});
