#!/usr/bin/env node
/**
 * The repository policy and portability check (`npm run check:policy`): the mistakes a case-insensitive macOS checkout
 * lets through and the Linux and Windows builds then trip on, found before the code leaves the machine.
 *
 * Rules (the id each diagnostic carries):
 * - `import-case`: a relative or `@alias` import (in code or a stylesheet) whose path matches a file only when case is ignored.
 * - `path-case`: two tracked paths, files or folders, that differ only in case (they cannot be checked out together on macOS or Windows).
 * - `ts-suppression`: a `ts-nocheck` or `ts-ignore` directive comment (use `ts-expect-error` with a reason).
 * - `blanket-disable`: an `eslint-disable` or `oxlint-disable` directive comment that names no rule.
 * - `lockfile`: more than the one `package-lock.json` at the repository root, or a lockfile of another package manager.
 * - `shebang`: a script whose first line is not `#!/usr/bin/env <interpreter>`, or an executable script with none.
 *
 * `--root <dir>` checks another git checkout. It needs git and nothing from node_modules. Every diagnostic reads
 * `path:line: [rule] message`; exit status 1 when there is any.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(?:[cm]?[jt]sx?|svelte)$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|svelte|css)$/;
const TS_EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.svelte', '.json', '.css'];
const INDEXES = ['/index.ts', '/index.tsx', '/index.js', '/index.mjs'];
const JS_TO_TS = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] };
// Lockfiles of the package managers other than npm; one anywhere in the tree is a second source of truth.
const FOREIGN_LOCKFILES = /(?:^|\/)(?:yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|deno\.lock|npm-shrinkwrap\.json)$/;
// The scaffold the app writes into a new site carries its own lockfiles; they are payloads, not this repository's.
const LOCKFILE_PAYLOADS = new Set([
  'templates/sveltekit-brochure/files/package-lock.json',
  'templates/sveltekit-brochure/host-tools/package-lock.json'
]);

const IMPORT = new RegExp(
  [
    String.raw`\b(?:import|export)\b[^'"\`;]*?\bfrom\s*['"]([^'"]+)['"]`,
    String.raw`\bimport\s*['"]([^'"]+)['"]`,
    String.raw`\b(?:import|require|vi\.(?:mock|doMock|importActual|importMock))\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)*['"]([^'"]+)['"]`,
    String.raw`@import\s+(?:url\(\s*)?['"]([^'"]+)['"]`
  ].join('|'),
  'g'
);
const TS_DIRECTIVE = /^@ts-(nocheck|ignore)(?![\w-])/;
const DISABLE_DIRECTIVE = /^(eslint|oxlint)-disable(-next-line|-line)?(?![\w-])([\s\S]*)$/;

/** The path aliases the compiler resolves, from tsconfig.base.json, as `{ '@shared': 'src/shared' }`. */
function readAliases(root) {
  let source;
  try {
    source = readFileSync(join(root, 'tsconfig.base.json'), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
  const text = source
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/,(\s*[}\]])/g, '$1');
  const paths = JSON.parse(text).compilerOptions?.paths ?? {};
  const out = {};
  for (const [alias, targets] of Object.entries(paths)) {
    if (alias.endsWith('/*') && targets[0]?.endsWith('/*')) out[alias.slice(0, -2)] = posix.normalize(targets[0].slice(0, -2));
  }
  return out;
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
  const files = [];
  for (const path of [...modes.keys(), ...run('ls-files', '-o', '--exclude-standard', '-z').split('\0')]) {
    if (!path || deleted.has(path)) continue;
    let mode = modes.get(path);
    if (!mode) {
      // Not staged yet: the file's own permission bits stand in for the mode git will record.
      try {
        mode = statSync(join(root, path)).mode & 0o111 ? '100755' : '100644';
      } catch {
        continue;
      }
    }
    files.push({ path, mode });
  }
  return files;
}

/**
 * The comments of a JavaScript, TypeScript, Svelte or CSS source, as `{ text, line, block }` (`text` without its
 * delimiters), skipping everything inside string and template literals. A quote ends at its line, so a stray apostrophe
 * in markup cannot swallow the rest of the file; a `/` after an operand is division, after anything else a regex.
 */
function commentsOf(text, css) {
  const out = [];
  let line = 1;
  let prev = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\n') {
      line++;
      i++;
      prev = '';
    } else if (c === '/' && next === '/' && !css) {
      let end = text.indexOf('\n', i);
      if (end < 0) end = text.length;
      out.push({ text: text.slice(i + 2, end), line, block: false });
      i = end;
    } else if (c === '/' && next === '*') {
      let end = text.indexOf('*/', i + 2);
      end = end < 0 ? text.length : end;
      const body = text.slice(i + 2, end);
      out.push({ text: body, line, block: true });
      line += body.split('\n').length - 1;
      i = Math.min(text.length, end + 2);
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      i = j + 1;
      prev = 'x';
    } else if (c === '`' && !css) {
      let j = i + 1;
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\n') line++;
        j += text[j] === '\\' ? 2 : 1;
      }
      i = j + 1;
      prev = 'x';
    } else if (c === '/' && !css && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== '\n' && (text[j] !== '/' || inClass)) {
        if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        j += text[j] === '\\' ? 2 : 1;
      }
      i = j + 1;
      prev = 'x';
    } else {
      if (!/\s/.test(c)) prev = /[\w$)\]}]/.test(c) ? 'x' : c;
      i++;
    }
  }
  return out;
}

/** Check a tree. `files` is the list of `{ path, mode }` to check; contents are read from `root`. Returns `[{ file, line, rule, message }]`. */
export function checkPolicy({ root, files = listFiles(root), aliases = readAliases(root) }) {
  const violations = [];
  const add = (file, line, rule, message) => violations.push({ file, line, rule, message });

  const exact = new Set(files.map((f) => f.path));
  const folded = new Map(); // lower-cased file path -> its spellings
  const spellings = new Map(); // lower-cased path of a file or any folder above one -> its spellings
  const spell = (path) => {
    const key = path.toLowerCase();
    (spellings.get(key) ?? spellings.set(key, new Set()).get(key)).add(path);
  };
  for (const { path } of files) {
    const key = path.toLowerCase();
    (folded.get(key) ?? folded.set(key, []).get(key)).push(path);
    for (let p = path; p !== '.'; p = posix.dirname(p)) spell(p);
  }

  // path-case: a file or a folder that another path differs from only in case.
  for (const names of spellings.values()) {
    if (names.size > 1) {
      const list = [...names].sort();
      add(list[0], 1, 'path-case', `tracked paths differ only in case: ${list.join(', ')}`);
    }
  }

  // lockfile: npm's one, at the root.
  if (!exact.has('package-lock.json')) add('package-lock.json', 1, 'lockfile', 'the repository root has no package-lock.json');
  for (const { path } of files) {
    if (FOREIGN_LOCKFILES.test(path))
      add(path, 1, 'lockfile', "a lockfile of another package manager; npm's package-lock.json at the root is the only one");
    else if (path.endsWith('/package-lock.json') && !LOCKFILE_PAYLOADS.has(path)) {
      add(path, 1, 'lockfile', 'a second package-lock.json; the one at the repository root is the only lockfile');
    }
  }

  /** The file an import path names on a case-insensitive disk when it is not the one a case-sensitive disk finds. */
  function mismatch(base) {
    const candidates = [...TS_EXTENSIONS.map((e) => base + e), ...INDEXES.map((e) => base + e)];
    for (const [from, to] of Object.entries(JS_TO_TS)) {
      if (base.endsWith(from)) candidates.push(...to.map((t) => base.slice(0, -from.length) + t));
    }
    // The first candidate a case-insensitive disk would load wins there; Linux must load that same file.
    for (const c of candidates) {
      const hit = folded.get(c.toLowerCase());
      if (hit) return exact.has(c) ? undefined : hit[0];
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
      if (buffer.subarray(0, 512).includes(0)) continue;
      text = buffer.toString('utf8');
    } catch {
      continue;
    }

    // shebang: an interpreter by name through env, with no stray carriage return or arguments.
    const first = text.split('\n', 1)[0];
    if (first.startsWith('#!')) {
      if (!/^#!\/usr\/bin\/env (?:[^\s-]\S*|-S \S+(?: .*)?)$/.test(first)) {
        add(
          path,
          1,
          'shebang',
          `shebang \`${first.replace(/\r$/, '\\r')}\` is not portable; use \`#!/usr/bin/env <interpreter>\` (LF line endings, \`env -S\` for arguments)`
        );
      }
    } else if (executable) {
      add(path, 1, 'shebang', 'an executable script without a `#!/usr/bin/env <interpreter>` first line');
    }
    if (!source) continue;

    // ts-suppression and blanket-disable: directive comments only, not strings or prose.
    if (CODE.test(path) && (text.includes('@ts-') || text.includes('-disable'))) {
      for (const comment of commentsOf(text, false)) {
        const rows = comment.text.split('\n');
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r].replace(/^[\s*/]+/, '');
          const at = comment.line + r;
          const ts = TS_DIRECTIVE.exec(row);
          if (ts)
            add(path, at, 'ts-suppression', `\`@ts-${ts[1]}\` hides type errors; fix the type or use \`@ts-expect-error\` with a reason`);
          if (comment.block && r > 0 && !/^\s*\*?\s*(eslint|oxlint)-disable/.test(rows[r])) continue;
          const disable = DISABLE_DIRECTIVE.exec(comment.block ? [row, ...rows.slice(r + 1)].join('\n') : row);
          if (disable) {
            const rules = disable[3].split(/(?:^|\s)--(?:\s|$)/)[0].replace(/[\s,*/]+/g, '');
            if (!rules)
              add(path, at, 'blanket-disable', `\`${disable[1]}-disable${disable[2] ?? ''}\` names no rule; name the rule it silences`);
          }
        }
      }
    }

    // import-case: every relative and aliased import resolves to the file's exact casing.
    if (!/from|import|require|mock/.test(text)) continue;
    const code = CODE.test(path) || path.endsWith('.css');
    if (!code) continue;
    for (const m of text.matchAll(IMPORT)) {
      const raw = (m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/[?#].*$/, '');
      let base;
      if (raw.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(path), raw));
      else {
        const alias = Object.keys(aliases).find((a) => raw === a || raw.startsWith(`${a}/`));
        if (!alias) continue;
        base = posix.normalize(aliases[alias] + raw.slice(alias.length));
      }
      const found = mismatch(base);
      if (found)
        add(
          path,
          text.slice(0, m.index).split('\n').length,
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

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(self)) {
  const flag = process.argv.indexOf('--root');
  const root = flag > 0 ? resolve(process.argv[flag + 1] ?? '.') : resolve(dirname(self), '..');
  const started = Date.now();
  let violations;
  try {
    violations = checkPolicy({ root });
  } catch (error) {
    console.error(`check:policy could not run in ${root}: ${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
  for (const v of violations) console.error(formatViolation(v));
  if (violations.length) {
    console.error(`\n${violations.length} policy violation${violations.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
  console.log(`Policy check passed (${Date.now() - started} ms).`);
}
