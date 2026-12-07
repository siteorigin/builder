/**
 * Where a project uses its npm packages (#4633), found offline from the project's own files: the code components'
 * code, every code file of the project's own under src/ (helpers, endpoints, hooks, pages), the stylesheets'
 * `@import` and `@use`, and the commands package.json's scripts run. Each use is a spot: the file, its line and
 * column, and what was written there (`zod/mini`). The scan is bounded in files and bytes: one that stopped short says
 * so (`complete: false`), so a package it found no use of is never called unused.
 */
import { constants as fsConstants, promises as fs } from 'node:fs';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import type { PackageSpot, PackageUsage } from '@shared/api';
import { MAX_CODE_FILE_BYTES } from '@shared/code-workspace';
import type { ComponentDefinition } from '@shared/types';
import { defFile } from '@shared/component-paths';
import { PACKAGE_SECTIONS, packageOf } from '../codecheck';
import { toolsLocation } from '../runtime/project-tools';
import { svelteCompiler } from '../lazy-packages';
import { editorText, listCodeFiles, type AppWrites } from './code-files';

/**
 * Files Vite builds that the workspace doesn't open (JSX, Sass, Less): the scan reads them too, so a package one uses
 * still counts.
 */
const SCANNED_ONLY = /\.(?:jsx|tsx|scss|sass|less)$/i;

/**
 * The project's own build configuration at its root (`vite.config.ts`, `svelte.config.js`, `postcss.config.js`, …),
 * which runs as code when the site is built: the packages it imports count, and those of the project's files it imports.
 */
const ROOT_CONFIG = /^[^/\\]+\.config\.(?:[cm]?[jt]s)$/;
/** How a module a config imports by a relative path may be spelled on disk, in the order Node and Vite try them. */
const LOCAL_ENDINGS = ['', '.js', '.ts', '.mjs', '.mts', '.cjs', '.cts', '.jsx', '.tsx', '/index.js', '/index.ts', '/index.mjs'];
/** The most of the project's own files outside src/ the configs lead the scan to. */
const MAX_CONFIG_FILES = 200;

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

/**
 * Every use the scan found, of any package, and whether it read everything it meant to; `uncertain` names packages a
 * script may use in a way the scan can't tell (`*` for any package).
 */
export interface PackageScan {
  spots: PackageSpot[];
  complete: boolean;
  uncertain: string[];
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
const CSS_PATTERN = /@(?:import|use|forward)(?:\s+|(?=['"])|\s*(?=url\())(?:url\(\s*(['"]?)([^'"()\s]+)\1\s*\)|(['"])([^'"\n]+)\3)/g;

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

/**
 * What JSX may load, looked through as text: an import or re-export only as a statement at a line's start, so text
 * between tags that reads like one (`<p>import "zod"</p>`) is none.
 */
const JSX_PATTERNS: Array<[RegExp, SpotKind]> = [
  [
    /(?:^|;)[ \t]*(?:import|export)\b[^;'"`(){}]{0,200}(?:\{[^;'"`(){}]{0,4000}\}[^;'"`(){}]{0,200})?\bfrom\s*(['"])([^'"\n]+)\1/gm,
    'import'
  ],
  [/(?:^|;)[ \t]*import\s*(['"])([^'"\n]+)\1/gm, 'import'],
  ...CODE_PATTERNS.filter(([, kind]) => kind !== 'import')
];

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
    // `import z = require('zod')` and a type's `import('zod').Type`.
    else if (node.type === 'TSExternalModuleReference') add(node.expression, 'require');
    else if (node.type === 'TSImportType') {
      const arg = node.argument as Node | undefined;
      add(arg?.type === 'TSLiteralType' ? arg.literal : arg, 'import');
    } else if (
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

/**
 * Sass or Less with its comments blanked, offsets kept: `/* … *\/`, and `//` to the line's end where it starts a line or
 * follows a space or a rule's punctuation, never the `//` of an unquoted `url(https://…)`.
 */
function sassWithoutComments(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  // One pass, so whichever starts first wins: a `/*` inside a line comment opens nothing, and a string is kept whole.
  return text.replace(
    /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\/\*[\s\S]*?(?:\*\/|(?![\s\S])))|(^|[\s;{}])(\/\/[^\n]*)/gm,
    (all, str?: string, block?: string, before?: string, line?: string) =>
      str ? str : block ? blank(block) : line ? (before ?? '') + blank(line) : all
  );
}

/** The modules a file names, read as its extension says. */
function specsOf(path: string, text: string): Found[] {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  if (ext === '.svelte') return svelteSpecs(text);
  if (ext === '.css') return cssSpecs(text);
  // Sass and Less have line comments too: blanked as code's are, strings kept.
  if (ext === '.scss' || ext === '.sass' || ext === '.less') return cssSpecs(sassWithoutComments(text));
  if (['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'].includes(ext)) return scriptSpecs(text);
  // JSX, which the parser doesn't read, is looked through as text.
  if (ext === '.jsx' || ext === '.tsx') return codeSpecs(text, 0, JSX_PATTERNS);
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

/** Where each line of `text` starts, for lineColumn. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** The line and column (each from 1) of `offset`, found among the lines' starts, however many spots a file has. */
function lineColumn(starts: number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}

function spotsIn(path: string, text: string, component?: { id: string; name: string }): PackageSpot[] {
  const spots: PackageSpot[] = [];
  const starts = lineStarts(text);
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
      ...lineColumn(starts, f.at)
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

/** Commands that run another command named after them (`npx tsc`, `cross-env A=1 vite`), with its own options first. */
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'cross-env', 'cross-env-shell', 'dotenv', 'env', 'exec', 'nohup', 'time']);
/** Package managers whose next word makes them a runner (`npm exec tsc`, `pnpm dlx x`). */
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const MANAGER_RUNS = new Set(['exec', 'x', 'dlx', 'run', 'run-script']);
/** What a package manager does itself: any other word after `yarn`, `pnpm` or `bun` is a script or a command it runs. */
const MANAGER_OWN = new Set(
  'install i ci add remove rm uninstall un update up upgrade outdated audit test t start stop restart publish pack init create link unlink why list ls config set get version cache rebuild prune dedupe info view help login logout whoami workspace workspaces import store patch env setup global bin root'.split(
    ' '
  )
);
/** A shell variable set for one command (`NODE_ENV=production vite build`). */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A script's words, unquoted, each with where its text starts, and the operators between commands as words of their own. */
function scriptWords(script: string): Array<{ at: number; word: string; op?: true }> {
  const words: Array<{ at: number; word: string; op?: true }> = [];
  let i = 0;
  while (i < script.length) {
    const c = script[i];
    // A line break ends a command, as `;` does.
    if (c === '\n') {
      words.push({ at: i, word: '\n', op: true });
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const op = /^(?:&&|\|\||[;|&()])/.exec(script.slice(i, i + 2));
    if (op) {
      words.push({ at: i, word: op[0], op: true });
      i += op[0].length;
      continue;
    }
    let word = '';
    let at = -1;
    while (i < script.length && !/[\s;&|()]/.test(script[i])) {
      const q = script[i];
      if (q === "'") {
        const end = script.indexOf(q, i + 1);
        const stop = end < 0 ? script.length : end;
        if (at < 0) at = i + 1;
        word += script.slice(i + 1, stop);
        i = stop + 1;
      } else if (q === '"') {
        // A double-quoted word ends at its closing quote; one escaped with a backslash is part of it.
        if (at < 0) at = i + 1;
        i++;
        while (i < script.length && script[i] !== '"')
          ((word += script[i] === '\\' && i + 1 < script.length ? script[++i] : script[i]), i++);
        i++;
      } else {
        if (at < 0) at = i;
        word += q === '\\' && i + 1 < script.length ? script[++i] : q;
        i++;
      }
    }
    if (at >= 0) words.push({ at, word });
  }
  return words;
}

/** Node's options that load a module before the script: `node --import tsx x.ts`, `node -r dotenv/config x.js`. */
const NODE_LOADS = new Set(['--import', '-r', '--require', '--loader', '--experimental-loader']);
/** Node's options whose value is the next word, which is never the script. */
const NODE_VALUED = new Set([
  '--conditions',
  '-C',
  '--env-file',
  '--env-file-if-exists',
  '--input-type',
  '--experimental-default-type',
  '--title',
  '--watch-path',
  '--redirect-warnings',
  '--inspect-port',
  '--disable-warning',
  '--stack-trace-limit'
]);

/** A command a script runs, or a package it names (`pkg`); `script` when a package manager runs it, which may be a script's name. */
export type ScriptCommand = { at: number; word: string; pkg?: true; script?: true };

/**
 * The commands a script runs, each with where it starts: the first word of each command (`vite` of `NODE_ENV=x vite
 * build && tsc`), a runner's command and the runner itself (`cross-env` and `vite` of `cross-env A=1 vite`), a command
 * run from the project's own `node_modules/.bin`, and a package a runner or Node is told to load (`npx -p typescript
 * tsc`, `node --import tsx x.ts`), which is marked `pkg`.
 */
export function scriptCommands(script: string): ScriptCommand[] {
  const out: ScriptCommand[] = [];
  const words = scriptWords(script);
  // `command`: the next word runs; `runner`: options of a runner, then the word that runs; `manager`: what follows a
  // package manager; `args`: the rest of a command.
  let mode: 'command' | 'runner' | 'manager' | 'args' = 'command';
  let manager: string | null = null;
  let current: string | null = null;
  for (let i = 0; i < words.length; i++) {
    const { at, op } = words[i];
    let word = words[i].word;
    if (op) {
      mode = 'command';
      manager = current = null;
      continue;
    }
    if (mode === 'args') {
      // What Node loads first is a package the script uses.
      if (current === 'node') {
        const eq = /^(--import|--require|--loader|--experimental-loader)=(.+)$/.exec(word);
        const load = eq ? { at: at + eq[1].length + 1, word: eq[2] } : NODE_LOADS.has(word) ? words[i + 1] : undefined;
        if (load && !load.op) {
          if (!eq) i++;
          // A package by its name, or by its installed path (`-r ./node_modules/dotenv/config.js`).
          const installed = /^(?:\.\/)?node_modules\//.exec(load.word);
          if (installed) out.push({ at: load.at + installed[0].length, word: load.word.slice(installed[0].length), pkg: true });
          else if (!/^[./]/.test(load.word)) out.push({ at: load.at, word: load.word, pkg: true });
        } else if (NODE_VALUED.has(word) && words[i + 1] && !words[i + 1].op) i++;
        // Node's options end at the script it runs, or at `--`: the rest are the script's.
        else if (!word.startsWith('-') || word === '--') current = null;
      }
      continue;
    }
    if (mode === 'manager') {
      // Its own options first (`pnpm --silent eslint`).
      if (word.startsWith('-')) continue;
      if (MANAGER_RUNS.has(word)) {
        const runsScript = word === 'run' || word === 'run-script';
        mode = manager === 'npm' && runsScript ? 'args' : 'runner';
        // `pnpm exec eslint` runs the eslint command even beside a script named eslint.
        if (!runsScript) manager = null;
      }
      // `yarn eslint .` and `pnpm eslint .` run eslint, or the script of that name; `npm eslint` is no command.
      else if (manager !== 'npm' && !MANAGER_OWN.has(word)) {
        out.push({ at, word, script: true });
        current = word;
        mode = 'args';
      } else mode = 'args';
      continue;
    }
    if (ASSIGNMENT.test(word)) continue;
    if (mode === 'runner' && word.startsWith('-')) {
      const pkg = /^--package=(.+)$/.exec(word)?.[1] ?? (word === '-p' || word === '--package' ? words[++i]?.word : undefined);
      if (pkg) out.push({ at: /^--package=/.test(word) ? at + 10 : words[i].at, word: pkg, pkg: true });
      continue;
    }
    const bin = /^(?:\.\/)?node_modules\/\.bin\//.exec(word);
    const start = bin ? at + bin[0].length : at;
    if (bin) word = word.slice(bin[0].length);
    if (!word || /^[-./$~]/.test(word)) {
      mode = 'args';
      continue;
    }
    // What a package manager runs may be one of the project's scripts, by its name.
    out.push(manager ? { at: start, word, script: true } : { at: start, word });
    current = word;
    if (RUNNERS.has(word)) mode = 'runner';
    else if (MANAGERS.has(word)) {
      mode = 'manager';
      manager = word;
    } else mode = 'args';
  }
  return out;
}

/** The commands a package's `bin` installs: its keys, or for one command the package's own name without its scope. */
const binCommands = (name: string, bin: unknown): string[] =>
  typeof bin === 'string' ? [name.split('/').pop()!] : bin && typeof bin === 'object' ? Object.keys(bin) : [];

/**
 * The commands each declared package installs, by command (a command two packages install names both), as the
 * installed package's package.json and the lock name them, both counted; and the declared packages neither tells of.
 */
async function binaries(
  dir: string,
  declared: string[],
  lock: string | null
): Promise<{ byCommand: Map<string, Set<string>>; fromInstall: Map<string, Set<string>>; unknown: string[] }> {
  const byCommand = new Map<string, Set<string>>();
  // The commands each package's installed package.json names, by package: what the project runs now.
  const fromInstall = new Map<string, Set<string>>();
  const unknown: string[] = [];
  let locked: Record<string, { bin?: unknown; link?: unknown }> = {};
  try {
    const parsed = lock ? (JSON.parse(lock) as { packages?: unknown }).packages : null;
    if (parsed && typeof parsed === 'object') locked = parsed as typeof locked;
  } catch {
    // A lock that can't be read tells of no commands.
  }
  const modules = toolsLocation(dir).modules;
  for (const name of declared) {
    // A name that is no package's is never made into a path.
    if (packageOf(name) !== name) {
      unknown.push(name);
      continue;
    }
    const bins: unknown[] = [];
    const read = await readText(join(modules, ...name.split('/'), 'package.json'), MAX_CODE_FILE_BYTES);
    if (read !== 'too-large' && read.text)
      try {
        const bin = (JSON.parse(read.text) as { bin?: unknown }).bin;
        bins.push(bin);
        fromInstall.set(name, new Set(binCommands(name, bin)));
      } catch {
        // Told of by the lock, if at all.
      }
    const entry = Object.hasOwn(locked, `node_modules/${name}`) ? locked[`node_modules/${name}`] : undefined;
    // A linked package's commands are in its own folder's entry, which isn't looked for: the lock doesn't tell them.
    if (entry && typeof entry === 'object' && !entry.link) bins.push(entry.bin);
    if (!bins.length) unknown.push(name);
    for (const bin of bins)
      for (const command of binCommands(name, bin)) byCommand.set(command, (byCommand.get(command) ?? new Set()).add(name));
  }
  return { byCommand, fromInstall, unknown };
}

/**
 * The uses of packages in package.json's scripts: a command a declared package installs, one named as the package (or
 * as its name without the scope), or a package a runner is told to use. A command no package is known to install may
 * be one a declared package whose commands are unknown (not installed, not in the lock) installs: those packages are
 * `uncertain`, and a scan never calls one unused.
 */
async function scriptSpots(dir: string, text: string, lock: string | null): Promise<{ spots: PackageSpot[]; uncertain: string[] }> {
  let pkg: { scripts?: unknown; [k: string]: unknown };
  try {
    pkg = JSON.parse(text);
  } catch {
    return { spots: [], uncertain: ['*'] };
  }
  if (!pkg || typeof pkg !== 'object' || !pkg.scripts || typeof pkg.scripts !== 'object') return { spots: [], uncertain: [] };
  const declared = new Set<string>();
  for (const section of PACKAGE_SECTIONS) {
    const deps = pkg[section];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) for (const n of Object.keys(deps)) declared.add(n);
  }
  const { byCommand, fromInstall, unknown } = await binaries(dir, [...declared], lock);
  const byName = new Map<string, Set<string>>();
  for (const n of declared) for (const k of new Set([n, n.split('/').pop()!])) byName.set(k, (byName.get(k) ?? new Set()).add(n));
  const spots: PackageSpot[] = [];
  const uncertain = new Set<string>();
  const starts = lineStarts(text);
  // Where each script is written, found in order after "scripts", so a spot points at the command itself.
  let from = Math.max(0, text.indexOf('"scripts"'));
  for (const [script, command] of Object.entries(pkg.scripts as Record<string, unknown>)) {
    if (typeof command !== 'string') continue;
    const key = text.indexOf(JSON.stringify(script), from);
    const value = key < 0 ? -1 : text.indexOf(JSON.stringify(command), key + JSON.stringify(script).length);
    if (value >= 0) from = value + 1;
    let spelled: number[] | undefined;
    for (const { at, word, pkg: named, script: maybeScript } of scriptCommands(command)) {
      // `npm run lint`'s `lint` is the script of that name, read where it is written.
      if (maybeScript && Object.hasOwn(pkg.scripts as object, word)) continue;
      const loaded = named ? packageOf(word) : null;
      const installed = named ? undefined : byCommand.get(word);
      const owners = installed ?? (named ? (loaded && declared.has(loaded) ? new Set([loaded]) : undefined) : byName.get(word));
      // Known to no installed package's commands (the lock's alone may be out of date): any package whose commands
      // are unknown may install it.
      if (!named && !SHELL_COMMANDS.has(word) && ![...(installed ?? [])].some((n) => fromInstall.get(n)?.has(word)))
        for (const n of unknown) uncertain.add(n);
      if (!owners) continue;
      // The command as written in the file: its offset in the value, counted in the value's JSON spelling.
      const offset = value < 0 ? Math.max(0, key) : value + 1 + (spelled ??= jsonOffsets(command))[at];
      for (const name of owners)
        spots.push({
          name,
          subpath: named ? (packageSpec(word)?.subpath ?? null) : null,
          spec: word,
          kind: 'script',
          file: 'package.json',
          script,
          ...lineColumn(starts, offset)
        });
    }
  }
  return { spots, uncertain: [...uncertain] };
}

/** Where each character of `text` falls in its JSON spelling (inside the quotes), counted once through. */
function jsonOffsets(text: string): number[] {
  const at = [0];
  for (let i = 0; i < text.length; i++) at.push(at[i] + JSON.stringify(text[i]).length - 2);
  return at;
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
  let uncertain: string[] = [];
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
    uncertain = scripts.uncertain;
  }

  // The root's configs, then the project's own files outside src/ they import, and theirs, each read once.
  let rootNames: string[] = [];
  try {
    rootNames = (await fs.readdir(input.dir)).filter((n) => ROOT_CONFIG.test(n)).sort();
  } catch {
    complete = false;
  }
  // Each is placed by where it really is, so a folder linked out of the project or back into it is never followed.
  const root = await fs.realpath(input.dir).catch(() => null);
  const inside = async (path: string): Promise<string | null> => {
    if (!root) return null;
    const real = await fs.realpath(join(input.dir, ...path.split('/'))).catch(() => null);
    if (!real) return null;
    const rel = relative(root, real);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    const own = rel.split(sep).join('/');
    return own.split('/').includes('node_modules') ? null : own;
  };
  const queue: string[] = [];
  const seen = new Set<string>();
  if (rootNames.length > MAX_CONFIG_FILES) complete = false;
  for (const name of rootNames.slice(0, MAX_CONFIG_FILES)) {
    const own = await inside(name);
    if (own && !seen.has(own)) (seen.add(own), queue.push(own));
  }
  while (queue.length) {
    const file = queue.shift()!;
    const st = await fs.stat(join(input.dir, ...file.split('/'))).catch(() => null);
    if (!st?.isFile()) continue;
    if (st.size > MAX_CODE_FILE_BYTES) {
      complete = false;
      continue;
    }
    if (!take(st.size)) continue;
    const got = await readText(join(input.dir, ...file.split('/')), MAX_CODE_FILE_BYTES);
    if (got === 'too-large') complete = false;
    if (got === 'too-large' || got.text === null) continue;
    spots.push(...spotsIn(file, got.text));
    for (const { spec } of specsOf(file, got.text)) {
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      // A backslash may be a separator where it runs: not a path this walk can place.
      if (spec.includes('\\')) {
        complete = false;
        continue;
      }
      const base = posix.normalize(posix.join(posix.dirname(file), spec.replace(/[?#].*$/, '')));
      // Under src/ it is read with the rest; outside the project, never.
      if (base.startsWith('../') || base === '..' || base.startsWith('src/')) continue;
      for (const ending of LOCAL_ENDINGS) {
        const candidate = `${base}${ending}`;
        if (!/\.[cm]?[jt]sx?$/.test(candidate)) continue;
        const st = await fs.stat(join(input.dir, ...candidate.split('/'))).catch(() => null);
        if (!st?.isFile()) continue;
        // Node and Vite try spellings in different orders, so every one that exists is read, each once.
        const own = await inside(candidate);
        if (own && !own.startsWith('src/') && !seen.has(own)) {
          if (seen.size >= MAX_CONFIG_FILES) complete = false;
          else (seen.add(own), queue.push(own));
        }
      }
    }
  }

  const listed = await listCodeFiles(input.dir, input.appWrites, { extra: SCANNED_ONLY });
  if (listed.truncated || listed.partial) complete = false;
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
  return { spots, complete, uncertain };
}

/** What a scan found of the package `name`. */
export const usageOf = (scan: PackageScan, name: string): PackageUsage => ({
  name,
  spots: scan.spots.filter((s) => s.name === name),
  complete: scan.complete && !scan.uncertain.includes(name) && !scan.uncertain.includes('*')
});
