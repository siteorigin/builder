#!/usr/bin/env node
/**
 * The repository policy and portability check (`npm run check:policy`): the mistakes a case-insensitive macOS checkout
 * lets through and the Linux and Windows builds then trip on, found before the code leaves the machine.
 *
 * Rules (the id each diagnostic carries):
 * - `import-case`: a relative or `@alias` import whose path matches a file only when case is ignored.
 * - `path-case`: two tracked paths that differ only in case (one cannot be checked out beside the other on macOS or Windows).
 * - `ts-suppression`: `@ts-nocheck` or `@ts-ignore` (use `@ts-expect-error` with a reason on one line).
 * - `blanket-disable`: an `eslint-disable` or `oxlint-disable` directive that names no rule.
 * - `lockfile`: more than the one `package-lock.json` at the repository root, or a lockfile of another package manager.
 * - `shebang`: a script whose first line is not `#!/usr/bin/env <interpreter>`, or an executable script with none.
 *
 * `--root <dir>` checks another git checkout. It needs git and nothing from node_modules. Every diagnostic reads `path:line: [rule] message`; exit status 1 when
 * there is any.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = /\.(?:[cm]?[jt]sx?|svelte)$/;
const TS_EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.json', '.css'];
const INDEXES = ['/index.ts', '/index.tsx', '/index.js', '/index.mjs'];
const JS_TO_TS = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] };
// Lockfiles of the package managers other than npm; one anywhere in the tree is a second source of truth.
const FOREIGN_LOCKFILES = /(?:^|\/)(?:yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|npm-shrinkwrap\.json)$/;
// A scaffold the app writes into a new site carries its own lockfile; it is a payload, not this repository's.
const LOCKFILE_PAYLOADS = ['templates/'];

const IMPORT = new RegExp(
  [
    String.raw`(?:import|export)\s[^'"\`;]*?from\s*['"]([^'"]+)['"]`,
    String.raw`import\s*['"]([^'"]+)['"]`,
    String.raw`(?:import|require|vi\.(?:mock|doMock|importActual|importMock))\(\s*['"]([^'"]+)['"]`
  ].join('|'),
  'g'
);
const SUPPRESSION = /(?:\/\/|\/\*|^\s*\*)\s*@ts-(nocheck|ignore)\b/;
const DISABLE = /(?:\/\/|\/\*)\s*(eslint|oxlint)-disable(-next-line|-line)?(?![\w-])([^\n]*)/;

/** The path aliases the compiler resolves, from tsconfig.base.json, as `{ '@shared': 'src/shared' }`. */
function readAliases(root) {
  try {
    const text = readFileSync(join(root, 'tsconfig.base.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const paths = JSON.parse(text).compilerOptions?.paths ?? {};
    const out = {};
    for (const [alias, targets] of Object.entries(paths)) {
      if (alias.endsWith('/*') && targets[0]?.endsWith('/*')) out[alias.slice(0, -2)] = posix.normalize(targets[0].slice(0, -2));
    }
    return out;
  } catch {
    return {};
  }
}

/** The tracked and not-ignored files that exist, with their git mode: `[{ path, mode }]`. */
export function listFiles(root) {
  const run = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const modes = new Map();
  for (const line of run('ls-files', '-s', '-z').split('\0')) {
    const m = /^(\d+) \S+ \d\t(.*)$/s.exec(line);
    if (m) modes.set(m[2], m[1]);
  }
  const deleted = new Set(run('ls-files', '-d', '-z').split('\0'));
  const others = run('ls-files', '-o', '--exclude-standard', '-z').split('\0');
  const files = [];
  for (const path of [...modes.keys(), ...others]) {
    if (path && !deleted.has(path)) files.push({ path, mode: modes.get(path) ?? '100644' });
  }
  return files;
}

function isBinary(buffer) {
  return buffer.subarray(0, 512).includes(0);
}

/** The first `bytes` of a file, or undefined when it cannot be read. */
function head(file, bytes) {
  try {
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(bytes);
      return buffer.subarray(0, readSync(fd, buffer, 0, bytes, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * Check a tree. `files` is the list of `{ path, mode }` to check (the working tree's git listing by default); contents
 * are read from `root`. Returns `[{ file, line, rule, message }]`.
 */
export function checkPolicy({ root, files = listFiles(root), aliases = readAliases(root) }) {
  const violations = [];
  const add = (file, line, rule, message) => violations.push({ file, line, rule, message });

  const exact = new Set(files.map((f) => f.path));
  const folded = new Map();
  const foldedDirs = new Map();
  for (const { path } of files) {
    const key = path.toLowerCase();
    (folded.get(key) ?? folded.set(key, []).get(key)).push(path);
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      const dirKey = dir.toLowerCase();
      const names = foldedDirs.get(dirKey) ?? foldedDirs.set(dirKey, new Set()).get(dirKey);
      names.add(dir);
    }
  }

  // path-case: tracked paths that differ only in case, files and the folders above them alike.
  for (const [, paths] of folded) {
    if (paths.length > 1) add(paths[0], 1, 'path-case', `tracked paths differ only in case: ${paths.join(', ')}`);
  }
  for (const [, names] of foldedDirs) {
    if (names.size > 1) {
      const list = [...names].sort();
      add(list[0], 1, 'path-case', `tracked folders differ only in case: ${list.join(', ')}`);
    }
  }

  // lockfile: npm's one, at the root.
  if (!exact.has('package-lock.json')) add('package-lock.json', 1, 'lockfile', 'the repository root has no package-lock.json');
  for (const { path } of files) {
    if (FOREIGN_LOCKFILES.test(path))
      add(path, 1, 'lockfile', "a lockfile of another package manager; npm's package-lock.json at the root is the only one");
    else if (path.endsWith('/package-lock.json') && !LOCKFILE_PAYLOADS.some((p) => path.startsWith(p))) {
      add(path, 1, 'lockfile', 'a second package-lock.json; the one at the repository root is the only lockfile');
    }
  }

  /** An import path as a file, an exact match, or the differently-cased file it only matches on a case-insensitive disk. */
  function resolveCase(base) {
    const withExtensions = (stem) => {
      const out = [...TS_EXTENSIONS.map((e) => stem + e), ...INDEXES.map((e) => stem + e)];
      for (const [from, to] of Object.entries(JS_TO_TS)) {
        if (stem.endsWith(from)) out.push(...to.map((t) => stem.slice(0, -from.length) + t));
      }
      return out;
    };
    const candidates = withExtensions(base);
    if (candidates.some((c) => exact.has(c))) return undefined;
    for (const c of candidates) {
      const hit = folded.get(c.toLowerCase());
      if (hit) return hit[0];
    }
    return undefined;
  }

  for (const { path, mode } of files) {
    const executable = mode === '100755';
    const source = SOURCE.test(path);
    if (!source && !executable) continue;
    let text;
    try {
      const buffer = readFileSync(join(root, path));
      if (isBinary(buffer)) continue;
      text = buffer.toString('utf8');
    } catch {
      continue;
    }

    // shebang
    const first = text.split('\n', 1)[0].replace(/\r$/, '');
    if (first.startsWith('#!')) {
      if (!/^#!\/usr\/bin\/env\s+(?:-S\s+)?\S/.test(first))
        add(path, 1, 'shebang', `shebang \`${first}\` is not portable; use \`#!/usr/bin/env <interpreter>\``);
    } else if (executable) {
      add(path, 1, 'shebang', 'an executable script without a `#!/usr/bin/env <interpreter>` first line');
    }
    if (!source) continue;

    const lineAt = (index) => text.slice(0, index).split('\n').length;

    // ts-suppression and blanket-disable, line by line (a directive is always in a comment).
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.includes('@ts-') && !line.includes('-disable')) continue;
      const ts = SUPPRESSION.exec(line);
      if (ts)
        add(path, i + 1, 'ts-suppression', `\`@ts-${ts[1]}\` hides type errors; fix the type or use \`@ts-expect-error\` with a reason`);
      const disable = DISABLE.exec(line);
      if (disable) {
        const rules = disable[3]
          .replace(/\*\/.*$/, '')
          .split(/\s--\s|\s--$/)[0]
          .trim();
        if (!rules)
          add(path, i + 1, 'blanket-disable', `\`${disable[1]}-disable${disable[2] ?? ''}\` names no rule; name the rule it silences`);
      }
    }

    // import-case: every relative and aliased import resolves to the file's exact casing.
    if (!text.includes('from') && !text.includes('import') && !text.includes('require') && !text.includes('mock')) continue;
    for (const m of text.matchAll(IMPORT)) {
      const raw = (m[1] ?? m[2] ?? m[3]).replace(/[?#].*$/, '');
      let base;
      if (raw.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(path), raw));
      else {
        const alias = Object.keys(aliases).find((a) => raw === a || raw.startsWith(`${a}/`));
        if (!alias) continue;
        base = posix.normalize(aliases[alias] + raw.slice(alias.length));
      }
      const found = resolveCase(base);
      if (found)
        add(
          path,
          lineAt(m.index),
          'import-case',
          `import '${raw}' matches \`${found}\` only when case is ignored; Linux cannot resolve it`
        );
    }
  }
  return violations;
}

export function formatViolation(v) {
  return `${v.file}:${v.line}: [${v.rule}] ${v.message}`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv.indexOf('--root');
  const root = flag > 0 ? resolve(process.argv[flag + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const started = Date.now();
  const violations = checkPolicy({ root });
  for (const v of violations) console.error(formatViolation(v));
  if (violations.length) {
    console.error(`\n${violations.length} policy violation${violations.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
  console.log(`Policy check passed (${Date.now() - started} ms).`);
}
