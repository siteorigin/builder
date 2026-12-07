/**
 * Where a project uses its npm packages (#4633), found offline from the project's own files: the code components'
 * code, every code file of the project's own under src/ (helpers, endpoints, hooks, pages), the stylesheets'
 * `@import` and `@use`, and the commands package.json's scripts run. Each use is a spot: the file, its line and
 * column, and what was written there (`zod/mini`). The scan is bounded in files and bytes: one that stopped short says
 * so (`complete: false`), so a package it found no use of is never called unused.
 */
import { constants as fsConstants, promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { PackageSpot, PackageUsage } from '@shared/api';
import { MAX_CODE_FILE_BYTES } from '@shared/code-workspace';
import type { ComponentDefinition } from '@shared/types';
import { defFile } from '@shared/component-paths';
import { PACKAGE_SECTIONS, packageOf } from '../codecheck';
import { toolsLocation } from '../runtime/project-tools';
import { svelteCompiler } from '../lazy-packages';
import { editorText, listCodeFiles, type AppWrites } from './code-files';

/** The most bytes of the project's own files one scan reads. */
export const MAX_SCAN_BYTES = 16 * 1024 * 1024;

/** Opens a file to read, never through a link at its own name, and never waiting on a pipe. */
const OPEN_FILE = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

/** What a scan reads: the project folder, the paths the app writes, and the code components it holds. */
export interface PackageScanInput {
  dir: string;
  appWrites: AppWrites;
  components: Record<string, ComponentDefinition>;
  /** Bounds, which tests lower. */
  maxFiles?: number;
  maxBytes?: number;
}

/** Every use the scan found, of any package, and whether it read everything it meant to. */
export interface PackageScan {
  spots: PackageSpot[];
  complete: boolean;
}

/** `text` with every comment turned to spaces (line breaks kept), so offsets still count in the text as written. */
export function withoutComments(text: string): string {
  const out = text.split('');
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote || (c === '\n' && quote !== '`')) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') out[i++] = ' ';
      i--;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (; i < stop; i++) if (text[i] !== '\n') out[i] = ' ';
      i--;
    }
  }
  return out.join('');
}

/** A CSS text with its comments turned to spaces; CSS has no line comments, and `//` in a URL is no comment. */
const cssWithoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, (m) => m.replace(/[^\n]/g, ' '));

type SpotKind = PackageSpot['kind'];
/** A module named in code: where its name starts (after the quote), the name, and how it is reached. */
interface Found {
  at: number;
  spec: string;
  kind: SpotKind;
}

/**
 * Every module code names: `import … from '…'`, `import '…'`, `export … from '…'` (`export *` too), `import('…')`
 * and `require('…')` of a fixed name. Read from the code with its comments blanked.
 */
const CODE_PATTERNS: Array<[RegExp, SpotKind]> = [
  // What is between the keyword and `from` is bounded, so code full of the words alone is still read once through.
  [/\b(?:import|export)\b[^;'"`(){}]{0,200}(?:\{[^;'"`(){}]{0,4000}\}[^;'"`(){}]{0,200})?\bfrom\s*(['"])([^'"\n]+)\1/g, 'import'],
  [/(?:^|[^.\w$])import\s*(['"])([^'"\n]+)\1/g, 'import'],
  [/(?:^|[^.\w$])import\s*\(\s*(['"`])([^'"`\n$]+)\1\s*[,)]/g, 'dynamic'],
  [/(?:^|[^.\w$])require\s*\(\s*(['"`])([^'"`\n$]+)\1\s*\)/g, 'require']
];
/** A stylesheet's `@import`, `@use` or `@forward` of a module, quoted or as `url(…)`. */
const CSS_PATTERN = /@(?:import|use|forward)\s+(?:url\(\s*(['"]?)([^'"()\s]+)\1\s*\)|(['"])([^'"\n]+)\3)/g;

function codeSpecs(code: string, base = 0, patterns = CODE_PATTERNS): Found[] {
  const text = withoutComments(code);
  const found: Found[] = [];
  for (const [re, kind] of patterns)
    for (const m of text.matchAll(re)) {
      const spec = m[2];
      found.push({ at: base + m.index! + m[0].lastIndexOf(m[1] + spec) + 1, spec, kind });
    }
  return found;
}

function cssSpecs(css: string, base = 0): Found[] {
  const text = cssWithoutComments(css);
  const found: Found[] = [];
  for (const m of text.matchAll(CSS_PATTERN)) {
    const spec = m[2] ?? m[4];
    found.push({ at: base + m.index! + m[0].indexOf(spec), spec, kind: 'css' });
  }
  return found;
}

/** What markup's expressions (`{import('…')}`) may load: never prose that only reads like an import. */
const MARKUP_PATTERNS = CODE_PATTERNS.filter(([, kind]) => kind !== 'import');

/**
 * The blocks of a Svelte file (`<script>` and `<style>`), each read as its own language where it stands, and the
 * markup's expressions between them: how a file the parser can't read is looked through.
 */
function svelteText(source: string): Found[] {
  const found: Found[] = [];
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  let markup = source.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  for (const m of markup.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    const start = m.index! + m[0].indexOf('>') + 1;
    found.push(...(m[1].toLowerCase() === 'script' ? codeSpecs(m[2], start) : cssSpecs(m[2], start)));
  }
  markup = markup.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, blank);
  for (const m of markup.matchAll(/\{[^{}]*\}/g)) found.push(...codeSpecs(m[0], m.index!, MARKUP_PATTERNS));
  return found;
}

type Node = { type?: unknown; start?: number; [k: string]: unknown };

/** The fixed module name a node gives (`'zod'` or `` `zod` `` with nothing worked out in it), and where its text starts. */
function fixedName(n: unknown): { at: number; spec: string } | null {
  const node = n as Node | null | undefined;
  if (!node || typeof node.start !== 'number') return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return { at: node.start + 1, spec: node.value };
  const quasis = node.quasis as Array<{ value?: { cooked?: string } }> | undefined;
  if (node.type === 'TemplateLiteral' && quasis?.length === 1 && !(node.expressions as unknown[]).length) {
    const spec = quasis[0].value?.cooked;
    return typeof spec === 'string' ? { at: node.start + 1, spec } : null;
  }
  return null;
}

/** Every module the parsed code names, from its tree: imports, re-exports, `import()` and `require()` of a fixed name. */
function treeSpecs(root: unknown, shift: number): Found[] {
  const found: Found[] = [];
  const add = (n: unknown, kind: SpotKind) => {
    const name = fixedName(n);
    if (name) found.push({ at: name.at + shift, spec: name.spec, kind });
  };
  const seen = new Set<unknown>();
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object' || seen.has(n)) return;
    seen.add(n);
    if (Array.isArray(n)) return n.forEach(walk);
    const node = n as Node;
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration')
      add(node.source, 'import');
    else if (node.type === 'ImportExpression') add(node.source, 'dynamic');
    else if (
      node.type === 'CallExpression' &&
      (node.callee as Node | undefined)?.type === 'Identifier' &&
      (node.callee as Node).name === 'require' &&
      (node.arguments as unknown[] | undefined)?.length === 1
    )
      add((node.arguments as unknown[])[0], 'require');
    for (const [k, v] of Object.entries(node)) if (k !== 'parent' && k !== 'metadata' && v && typeof v === 'object') walk(v);
  };
  walk(root);
  return found;
}

/** A Svelte file's modules, from the compiler's tree: its scripts, its markup's expressions, and its styles' imports. */
function svelteSpecs(source: string): Found[] {
  let ast: Node;
  try {
    ast = svelteCompiler().parse(source, { modern: true }) as unknown as Node;
  } catch {
    return svelteText(source);
  }
  const found = treeSpecs([ast.module, ast.instance, ast.fragment], 0);
  const css = (ast.css as { content?: { start?: number; styles?: string } } | null)?.content;
  if (css && typeof css.start === 'number' && typeof css.styles === 'string') found.push(...cssSpecs(css.styles, css.start));
  return found;
}

/**
 * A JavaScript or TypeScript file's modules, from the tree Svelte's own parser makes of it as a TypeScript script (no
 * second parser comes into the app for it); code it can't read (JSX, a draft) is looked through as text.
 */
function scriptSpecs(code: string): Found[] {
  const open = '<script lang="ts">';
  if (!/<\/script/i.test(code))
    try {
      const ast = svelteCompiler().parse(`${open}${code}</script>`, { modern: true }) as unknown as Node;
      return treeSpecs(ast.instance, -open.length);
    } catch {
      // Read as text below.
    }
  return codeSpecs(code);
}

/** The modules a file names, read as its extension says. */
function specsOf(path: string, text: string): Found[] {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  if (ext === '.svelte') return svelteSpecs(text);
  if (ext === '.css') return cssSpecs(text);
  if (['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].includes(ext)) return scriptSpecs(text);
  return [];
}

/** The package a module name reaches, or null for Svelte, the project's own files and anything not a package. */
function packageSpec(spec: string): { name: string; subpath: string | null } | null {
  // Sass's `~` names a package the old way.
  const bare = spec.startsWith('~') ? spec.slice(1) : spec;
  if (bare === 'svelte' || bare.startsWith('svelte/') || /^[a-z][a-z0-9+.-]*:/i.test(bare)) return null;
  const name = packageOf(bare);
  if (!name) return null;
  const rest = bare
    .slice(name.length)
    .replace(/^\//, '')
    .replace(/[?#].*$/, '');
  return { name, subpath: rest || null };
}

/** The line and column (each from 1) of `offset` in `text`. */
function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) {
    line++;
    start = i + 1;
  }
  return { line, column: offset - start + 1 };
}

function spotsIn(path: string, text: string, component?: { id: string; name: string }): PackageSpot[] {
  const spots: PackageSpot[] = [];
  for (const f of specsOf(path, text)) {
    const pkg = packageSpec(f.spec);
    if (!pkg) continue;
    spots.push({
      name: pkg.name,
      subpath: pkg.subpath,
      spec: f.spec,
      kind: f.kind,
      file: path,
      ...(component ? { component } : {}),
      ...lineColumn(text, f.at)
    });
  }
  return spots.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** What reading a file gave: its text (null when it isn't UTF-8 text or couldn't be read) and its size, or that it is too large. */
type Read = { text: string | null; bytes: number } | 'too-large';

/** The text of the file at `abs`, read through one handle and never through a link at its own name. */
async function readText(abs: string, limit: number): Promise<Read> {
  let handle: import('node:fs/promises').FileHandle;
  try {
    handle = await fs.open(abs, OPEN_FILE);
  } catch {
    return { text: null, bytes: 0 };
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) return { text: null, bytes: 0 };
    if (st.size > limit) return 'too-large';
    const buf = Buffer.alloc(Math.min(limit, st.size) + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total === buf.length) {
        if (total > limit) return 'too-large';
        break;
      }
    }
    return { text: editorText(buf.subarray(0, total)), bytes: total };
  } catch {
    return { text: null, bytes: 0 };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Commands a script runs that no package of the project's provides: the shell's own, Node's and the package managers'. */
const SHELL_COMMANDS = new Set(
  'node npm npx pnpm pnpx yarn bun bunx deno corepack echo printf rm cp mv mkdir rmdir cd cat ls touch test true false exit sh bash zsh set export unset sleep env exec git wait kill source if then else fi for do done while chmod ln pwd tee grep sed find xargs'.split(
    ' '
  )
);

/** The first word of each command a script runs (`vite` of `NODE_ENV=x vite build && tsc`), with where it starts. */
export function scriptCommands(script: string): Array<{ at: number; word: string }> {
  const out: Array<{ at: number; word: string }> = [];
  const re =
    /(?:^|&&|\|\||[;|&(])\s*((?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*)((?:(?:npx|pnpx|bunx|npm\s+exec|pnpm\s+exec|pnpm|yarn\s+exec|yarn\s+run|yarn|exec|env|cross-env|dotenv)(?:\s+-{1,2}[^\s]+)*\s+(?:--\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*)*)([^\s;&|()'"=]+)/g;
  for (const m of script.matchAll(re)) {
    const word = m[3];
    if (/^[-./$~]/.test(word)) continue;
    out.push({ at: m.index! + m[0].length - word.length, word });
  }
  return out;
}

/** The commands a package's `bin` installs: its keys, or for one command the package's own name without its scope. */
const binCommands = (name: string, bin: unknown): string[] =>
  typeof bin === 'string' ? [name.split('/').pop()!] : bin && typeof bin === 'object' ? Object.keys(bin) : [];

/**
 * The commands each declared package installs, by command (a command two packages install names both), as the
 * installed package's package.json names them, else as the lock does; and the declared packages neither tells of.
 */
async function binaries(
  dir: string,
  declared: string[],
  lock: string | null
): Promise<{ byCommand: Map<string, Set<string>>; unknown: string[] }> {
  const byCommand = new Map<string, Set<string>>();
  const unknown: string[] = [];
  let locked: Record<string, { bin?: unknown }> = {};
  try {
    const parsed = lock ? (JSON.parse(lock) as { packages?: unknown }).packages : null;
    if (parsed && typeof parsed === 'object') locked = parsed as typeof locked;
  } catch {
    // A lock that can't be read tells of no commands.
  }
  const modules = toolsLocation(dir).modules;
  for (const name of declared) {
    let bin: unknown;
    let known = false;
    const read = await readText(join(modules, ...name.split('/'), 'package.json'), MAX_CODE_FILE_BYTES);
    if (read !== 'too-large' && read.text)
      try {
        bin = (JSON.parse(read.text) as { bin?: unknown }).bin;
        known = true;
      } catch {
        // Read from the lock below.
      }
    const entry = Object.hasOwn(locked, `node_modules/${name}`) ? locked[`node_modules/${name}`] : undefined;
    if (!known && entry && typeof entry === 'object') {
      bin = entry.bin;
      known = true;
    }
    if (!known) unknown.push(name);
    for (const command of binCommands(name, bin)) byCommand.set(command, (byCommand.get(command) ?? new Set()).add(name));
  }
  return { byCommand, unknown };
}

/**
 * The uses of packages in package.json's scripts: a command a declared package installs, or one named as the package
 * (or as its name without the scope). Incomplete when a script runs a command no package is known to install while a
 * declared package's commands are unknown (not installed, and not in the lock): it may be that package's.
 */
async function scriptSpots(dir: string, text: string, lock: string | null): Promise<{ spots: PackageSpot[]; complete: boolean }> {
  let pkg: { scripts?: unknown; [k: string]: unknown };
  try {
    pkg = JSON.parse(text);
  } catch {
    return { spots: [], complete: false };
  }
  if (!pkg || typeof pkg !== 'object' || !pkg.scripts || typeof pkg.scripts !== 'object') return { spots: [], complete: true };
  const declared = new Set<string>();
  for (const section of PACKAGE_SECTIONS) {
    const deps = pkg[section];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) for (const n of Object.keys(deps)) declared.add(n);
  }
  const { byCommand, unknown } = await binaries(dir, [...declared], lock);
  const byName = new Map<string, Set<string>>();
  for (const n of declared) for (const k of new Set([n, n.split('/').pop()!])) byName.set(k, (byName.get(k) ?? new Set()).add(n));
  const spots: PackageSpot[] = [];
  let complete = true;
  // Where each script is written, found in order after "scripts", so a spot points at the command itself.
  let from = Math.max(0, text.indexOf('"scripts"'));
  for (const [script, command] of Object.entries(pkg.scripts as Record<string, unknown>)) {
    if (typeof command !== 'string') continue;
    const key = text.indexOf(JSON.stringify(script), from);
    const value = key < 0 ? -1 : text.indexOf(JSON.stringify(command), key + JSON.stringify(script).length);
    if (value >= 0) from = value + 1;
    for (const { at, word } of scriptCommands(command)) {
      const owners = byCommand.get(word) ?? byName.get(word);
      if (!owners) {
        if (unknown.length && !SHELL_COMMANDS.has(word)) complete = false;
        continue;
      }
      // The command as written in the file: its offset in the value, counted in the value's JSON spelling.
      const offset = value < 0 ? Math.max(0, key) : value + JSON.stringify(command.slice(0, at)).length - 1;
      for (const name of owners)
        spots.push({ name, subpath: null, spec: word, kind: 'script', file: 'package.json', script, ...lineColumn(text, offset) });
    }
  }
  return { spots, complete };
}

/** Lets the main process go on with other work between files of a long scan. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Every use of an npm package the project's own files make, as far as the bounds let the scan read: code components
 * first (as the project holds them), then package.json's scripts, then the project's own code files under src/.
 */
export async function scanPackageUsage(input: PackageScanInput): Promise<PackageScan> {
  const maxFiles = input.maxFiles ?? Infinity;
  const maxBytes = input.maxBytes ?? MAX_SCAN_BYTES;
  const spots: PackageSpot[] = [];
  let complete = true;
  let bytes = 0;
  let files = 0;
  const take = (size: number): boolean => {
    if (files + 1 > maxFiles || bytes + size > maxBytes) {
      complete = false;
      return false;
    }
    files++;
    bytes += size;
    return true;
  };

  // Every code component's code, as the project holds it, at the path its file is written to.
  const components = Object.values(input.components)
    .filter((d) => d.kind === 'code' && typeof d.source === 'string')
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const def of components) {
    const source = def.source!;
    if (!take(Buffer.byteLength(source))) continue;
    spots.push(...spotsIn(defFile(def), source, { id: def.id, name: def.name }));
  }

  const pkg = await readText(join(input.dir, 'package.json'), MAX_CODE_FILE_BYTES);
  if (pkg === 'too-large') complete = false;
  else if (pkg.text !== null && take(pkg.bytes)) {
    const lock = await readText(join(input.dir, 'package-lock.json'), MAX_SCAN_BYTES);
    const scripts = await scriptSpots(input.dir, pkg.text, lock === 'too-large' ? null : lock.text);
    spots.push(...scripts.spots);
    if (!scripts.complete) complete = false;
  }

  const listed = await listCodeFiles(input.dir, input.appWrites);
  if (listed.truncated) complete = false;
  let read = 0;
  for (const f of listed.files) {
    // JSON names no modules.
    if (f.path.toLowerCase().endsWith('.json')) continue;
    if (f.size > MAX_CODE_FILE_BYTES || !take(f.size)) {
      complete = false;
      continue;
    }
    if (++read % 25 === 0) await breathe();
    const got = await readText(join(input.dir, ...f.path.split('/')), MAX_CODE_FILE_BYTES);
    // A file that can't be read, or isn't text, may still use a package: the scan says it didn't see everything.
    if (got === 'too-large' || got.text === null) {
      complete = false;
      continue;
    }
    spots.push(...spotsIn(f.path, got.text));
  }
  return { spots, complete };
}

/** What a scan found of the package `name`. */
export const usageOf = (scan: PackageScan, name: string): PackageUsage => ({
  name,
  spots: scan.spots.filter((s) => s.name === name),
  complete: scan.complete
});
