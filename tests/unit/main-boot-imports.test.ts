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

  it('can describe the sources in a handover without loading the standalone sync program', () => {
    const handover = atLaunch('src/main/handover.ts');
    expect(handover.files).toContain('src/shared/sources.ts');
    expect(handover.files).not.toContain('src/main/sources/standalone.ts');
  });

  it('loads the manifest schema only when a task checks a manifest', () => {
    const hashes = atLaunch('src/main/thread-tasks/pack-files.ts');
    expect(hashes.files).toContain('src/main/packs/verify.ts');
    expect(hashes.packages.has('zod')).toBe(false);
  });

  it('leaves Help search’s index, tokenizer and model to its own thread (#5803)', () => {
    const heavy = [
      'src/main/help/engine.ts',
      'src/main/thread-tasks/help-search.ts',
      'src/shared/help-docs/search.ts',
      'src/shared/help-docs/hybrid.ts',
      'src/shared/help-docs/tokenize.ts',
      'src/shared/help-docs/bundle.ts',
      'src/shared/help-docs/corpus.ts',
      'src/shared/help-docs/article.ts',
      'src/main/help/semantic.ts',
      'src/shared/help-docs/semantic.ts',
      'src/shared/help-search/shimmer/scorer.ts',
      'src/shared/help-search/shimmer/tokenizer.ts'
    ];
    const service = atLaunch('src/main/help/service.ts');
    // The walk reaches the reader and the pool: an empty list would prove nothing.
    expect(service.files).toContain('src/shared/help-docs/reader.ts');
    expect(service.files).toContain('src/main/thread-pool.ts');
    expect(service.files.filter((f) => heavy.includes(f))).toEqual([]);
    expect([...service.packages.keys()].filter((p) => ['js-yaml', 'mdast-util-from-markdown'].includes(p))).toEqual([]);
    expect(atLaunch('src/main/index.ts').files.filter((f) => heavy.includes(f))).toEqual([]);
    // Nor does opening the installed Help to read an article (#5804).
    const resources = atLaunch('src/main/help/resources.ts').files;
    expect(resources).toContain('src/shared/help-docs/package.ts');
    expect(resources.filter((f) => heavy.includes(f))).toEqual([]);
  });

  it('loads the retry helper for a Welcome teacher only when the teacher runs', () => {
    const teacher = atLaunch('src/main/startup-teacher.ts');
    expect(teacher.files).not.toContain('src/agent/orchestrator-shared.ts');
  });

  it('leaves the compilers, transfer clients, Git and hosting link readers until first use', () => {
    const { files, packages } = atLaunch('src/main/index.ts');
    expect(files).not.toContain('src/main/packs/manifest-schema.ts');
    expect(files).not.toContain('src/main/starter-page.ts');
    expect(files).not.toContain('src/agent/orchestrator.ts');
    // Nor any module it is split into (#3724, #5713) but the conversations, which the app reads without a run.
    expect(files.filter((f) => f.startsWith('src/agent/orchestrator-'))).toEqual(['src/agent/orchestrator-conversations.ts']);
    expect(files).not.toContain('src/agent/tools.ts');
    expect(files).not.toContain('src/agent/theme-update.ts');
    expect(files).not.toContain('src/agent/context.ts');
    expect(files).not.toContain('src/agent/component-inspection.ts');
    expect(files).not.toContain('src/agent/preview-check.ts');
    // The walk reaches the app's packages: an empty list would prove nothing.
    expect(packages.has('electron')).toBe(true);
    const lazy = ['svelte', 'acorn', '@sveltejs/acorn-typescript', 'ssh2', 'basic-ftp', 'tldts', 'isomorphic-git', 'smol-toml'];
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
