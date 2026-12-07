/**
 * The main process's outbound fetches stay in one place (#4573): the features that fetch from the web go through
 * safe-fetch's public module alone, with no fetch or HTTP client of their own, and the stand-ins tests make for the
 * network (safe-fetch-harness.ts) are reached from no file the app is built from.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SRC = join(ROOT, 'src');
const SAFE_FETCH = join(SRC, 'main', 'safe-fetch');
const PICTURES = join(SRC, 'main', 'sources', 'fetch-image');

/** Every source file the app is built from. */
const sources = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((f) => /\.(?:ts|tsx|svelte|js|mjs|cjs)$/.test(f))
  .map((f) => join(SRC, f));

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
/** What `file` imports, each relative one resolved to a path without its extension. */
function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(SPECIFIER)].map(([, spec]) =>
    spec.startsWith('.') ? resolve(dirname(file), spec).replace(/\.(?:ts|js)$/, '') : spec
  );
}
const rel = (p: string) => relative(ROOT, p).split(sep).join('/');

/** The features that fetch from the web, each through safeFetch, directly or by the picture fetcher built on it. */
const FETCHERS = [
  'src/main/web-page/fetch.ts',
  'src/main/sources/fetch-image.ts',
  'src/main/url-images.ts',
  'src/main/remote-image.ts',
  'src/main/font-library.ts'
];

describe('outbound fetches from the main process', () => {
  it('reach no test file from the app', () => {
    const bad = sources.flatMap((f) =>
      importsOf(f)
        .filter((i) => i.startsWith(join(ROOT, 'tests')) || /(?:^|\/)tests\/|safe-fetch-harness/.test(i))
        .map((i) => `${rel(f)} imports ${i.startsWith(ROOT) ? rel(i) : i}`)
    );
    expect(bad).toEqual([]);
  });

  it('use safe-fetch only through its public module', () => {
    const inside = (p: string) => p === SAFE_FETCH || p.startsWith(SAFE_FETCH + sep);
    const bad = sources
      .filter((f) => !inside(f))
      .flatMap((f) =>
        importsOf(f)
          .filter((i) => inside(i) && i !== SAFE_FETCH && i !== join(SAFE_FETCH, 'index'))
          .map((i) => `${rel(f)} imports ${rel(i)}`)
      );
    expect(bad).toEqual([]);
    // Within it, only the public module builds the system's fetch.
    const core = join(SAFE_FETCH, 'core');
    expect(sources.filter((f) => importsOf(f).includes(core)).map(rel)).toEqual(['src/main/safe-fetch/index.ts']);
  });

  it('are made by no feature with a fetch or an HTTP client of its own', () => {
    for (const file of FETCHERS) {
      const path = join(ROOT, file);
      const text = readFileSync(path, 'utf8');
      expect(
        importsOf(path).some((i) => i === SAFE_FETCH || i === PICTURES),
        file
      ).toBe(true);
      expect(
        importsOf(path).filter((i) => /^(?:node:)?(?:https?|http2|net|tls|dns(?:\/promises)?)$|^undici/.test(i)),
        file
      ).toEqual([]);
      // Neither the platform's fetch nor one stood in for it.
      expect(text, file).not.toMatch(/(?:^|[^.\w$])fetch\s*\(|globalThis\.fetch/);
    }
  });

  it('keep no hook a test could set in the running app', () => {
    const hooks = sources.filter((f) => /SOURCE_TEST_HOSTS|installSourceTestHosts|sourceTestHosts/.test(readFileSync(f, 'utf8')));
    expect(hooks.map(rel)).toEqual([]);
  });
});
