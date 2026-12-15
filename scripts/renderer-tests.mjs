#!/usr/bin/env node
/**
 * The unit tests a change reaches through the renderer code they build or read, which `vitest --changed` cannot see.
 *
 * A browser test builds the editor's React code with Vite from paths it names as strings (`renderer('panels/PagesPanel')`,
 * `resolve('src/renderer/src', path)`), and a stylesheet test reads CSS through `fs`. Vitest's import graph never
 * links those files to the test, so a pull request that changes only the renderer ran none of them, and the tests broke
 * unseen on develop. This lists every such test whose named renderer files reach a changed file through their own
 * imports (relative paths and the `@shared`-style aliases, CSS `@import` included). A test whose files cannot be worked
 * out (a path built at run time) is listed for any change to the renderer.
 *
 * Usage: node scripts/renderer-tests.mjs <base ref> — prints test paths, one a line, relative to the repository root.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => relative(root, p).split('\\').join('/');
const ALIASES = {
  '@shared': 'src/shared',
  '@engine': 'src/engine',
  '@generator': 'src/generator',
  '@pipeline': 'src/pipeline',
  '@catalogue': 'src/catalogue',
  '@agent': 'src/agent',
  '@runtime': 'src/runtime',
  '@renderer': 'src/renderer/src'
};
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '.css', '/index.ts', '/index.tsx', '/index.js'];
const RENDERER = 'src/renderer/';

/** Every file under a directory, recursively, as paths relative to the root. */
function walk(dir, out = []) {
  for (const name of readdirSync(join(root, dir))) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

// Look up the strings a test quotes in the renderer's actual files. Most are prose, and some are too long
// in bytes to even stat as a filename. Keep each folder's files too, for tests reading a whole folder.
function rendererIndex() {
  const files = new Set(walk('src/renderer'));
  const folders = new Map();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir.startsWith(RENDERER); dir = posix.dirname(dir)) {
      if (!folders.has(dir)) folders.set(dir, []);
      folders.get(dir).push(file);
    }
  }
  return { files, folders };
}
const isFile = (p) => statSync(join(root, p), { throwIfNoEntry: false })?.isFile();

/** A module specifier as a file under the root, or undefined for a package or one that is not there. */
function resolveSpecifier(from, spec) {
  let base;
  if (spec.startsWith('.')) base = rel(resolve(join(root, dirname(from)), spec));
  else {
    const alias = Object.keys(ALIASES).find((a) => spec === a || spec.startsWith(`${a}/`));
    if (!alias) return undefined;
    base = ALIASES[alias] + spec.slice(alias.length);
  }
  base = base.replace(/\?.*$/, '');
  return EXTENSIONS.map((e) => base + e).find(isFile);
}

// Static and dynamic imports, re-exports, an asset's `new URL(path, import.meta.url)`, and CSS `@import`, quoted or not.
const IMPORT =
  /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|@import\s+(?:url\()?\s*['"]([^'"]+)['"]|new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url|@import\s+url\(\s*([^'")\s]+)\s*\)/g;
const specOf = (m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];

const graph = new Map();
/** The files a source file imports. */
function importsOf(file) {
  if (graph.has(file)) return graph.get(file);
  const out = [];
  graph.set(file, out);
  if (!/\.(tsx?|m?js|css)$/.test(file)) return out;
  const text = readFileSync(join(root, file), 'utf8');
  for (const m of text.matchAll(IMPORT)) {
    // An asset's `new URL(path, import.meta.url)` and a CSS `url(path)` read a bare path from the file's own folder.
    const bare = (m[5] ?? m[6]) !== undefined && !/^(\.|\/|@|[a-z]+:)/.test(specOf(m));
    const target = resolveSpecifier(file, bare ? `./${specOf(m)}` : specOf(m));
    if (target) out.push(target);
  }
  return out;
}

/** Every file reachable from `entries` through imports. */
function closure(entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    queue.push(...importsOf(f));
  }
  return seen;
}

/** A test's source with every helper it imports from the tests folder. */
function testSources(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const text = readFileSync(join(root, file), 'utf8');
  const helpers = [...text.matchAll(IMPORT)]
    .map(specOf)
    .filter((s) => s.startsWith('.'))
    .map((s) => resolveSpecifier(file, s))
    .filter((p) => p && p.startsWith('tests/'));
  return [text, ...helpers.flatMap((h) => testSources(h, seen))];
}

/**
 * The renderer files a test names, and whether it also builds a renderer path at run time (a template such as
 * `styles/${name}.css`, or a folder it joins a variable to without naming any file): whatever that path is and
 * imports cannot be followed, so such a test is taken to reach the whole renderer as well.
 */
function namedRendererFiles(sources, index) {
  const files = new Set();
  let dynamic = false;
  for (const text of sources) {
    // Quoted strings anywhere, those inside a template literal (an entry module written as one) included, and the
    // template literals themselves.
    const quoted = [...text.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2]);
    const templates = [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
    for (const t of templates) {
      const at = t.indexOf(RENDERER);
      if (at >= 0 && t.indexOf('${', at) > at) dynamic = true;
    }
    for (const raw of [...quoted, ...templates.filter((t) => !t.includes('${'))]) {
      const s = (raw.startsWith('@renderer/') ? `${RENDERER}src/${raw.slice('@renderer/'.length)}` : raw).replace(/\?.*$/, '');
      if (!s || s.length > 200) continue;
      // A path written from the root, relative to the test (`../../src/renderer/...`), under `src` (`src('renderer/
      // src/panels/Chat')`), or handed to a folder of the renderer's sources or styles.
      const at = s.indexOf(RENDERER);
      const own = at >= 0 ? s.slice(at) : s;
      for (const candidate of [own, `src/${s}`, `${RENDERER}src/${s}`, `${RENDERER}src/styles/${s}`]) {
        const path = posix.normalize(candidate).replace(/\/$/, '');
        if (!path.startsWith(RENDERER)) continue;
        const file = EXTENSIONS.map((e) => path + e).find((p) => index.files.has(p));
        if (file) files.add(file);
        // A folder it reads file by file (every stylesheet in it, say): all of them.
        else if (path.split('/').length > 3) for (const f of index.folders.get(path) ?? []) files.add(f);
      }
    }
    // A folder named with a variable in a join or resolve call (`resolve('src/renderer/src', path)`) builds its path at
    // run time; the strings handed to it are found above when the test names them.
    if (/resolve\(\s*['"]src\/renderer\/src(?:\/styles)?['"]\s*,\s*[A-Za-z_$][\w$]*\s*\)/.test(text) && files.size === 0) dynamic = true;
  }
  return { files, dynamic };
}

let scanned;
/**
 * Every test that builds or reads the renderer, with the files its named renderer files reach and whether it also
 * builds a renderer path at run time. Worked out once a process: it reads every test and follows their imports.
 */
function rendererTestScan() {
  if (scanned) return scanned;
  const index = rendererIndex();
  scanned = [];
  for (const test of walk('tests/unit')
    .filter((f) => f.endsWith('.test.ts'))
    .sort()) {
    const sources = testSources(test);
    if (
      !sources.some((s) => s.includes('src/renderer') || s.includes('renderer/src') || s.includes("renderer('") || s.includes('@renderer/'))
    )
      continue;
    const { files, dynamic } = namedRendererFiles(sources, index);
    scanned.push({ test, reaches: closure(files), runTime: dynamic || files.size === 0 });
  }
  return scanned;
}

/** The tests the changed files (paths relative to the root) reach through the renderer files the tests name. */
export function rendererTests(changedFiles) {
  const changed = changedFiles.filter((f) => f.startsWith('src/'));
  if (!changed.length) return [];
  const changedRenderer = changed.some((f) => f.startsWith(RENDERER));
  // A renderer file deleted or renamed away is in no graph of the tree as it is now: every renderer test may read it.
  const removed = changed.some((f) => f.startsWith(RENDERER) && !isFile(f));
  // The named files are followed whatever else the test builds; what it builds at run time is not.
  return rendererTestScan()
    .filter(({ reaches, runTime }) => removed || (runTime && changedRenderer) || changed.some((f) => reaches.has(f)))
    .map(({ test }) => test);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  if (!base) {
    console.error('Usage: node scripts/renderer-tests.mjs <base ref>');
    process.exit(2);
  }
  // A rename as the deletion of the old path and the addition of the new one, so both are seen.
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  process.stdout.write(
    rendererTests(changed)
      .map((t) => `${t}\n`)
      .join('')
  );
}
