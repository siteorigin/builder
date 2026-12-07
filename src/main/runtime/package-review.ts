/**
 * What a change to a project's packages is shown as before it lands, and while it runs (#4634): the versions its
 * package.json asks for and its lock resolves, before and after, of every package the project declares; and npm's
 * output as it comes, cleaned of anything secret a web address may carry and kept to a bounded size.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { PackageDiffEntry } from '@shared/api';
import { importSpecifiers, PACKAGE_SECTIONS, packageOf, withoutQuery } from '../codecheck';

type Section = (typeof PACKAGE_SECTIONS)[number];

/** A package.json's declared packages, by name: the section and the version or range asked for. */
function declared(packageJson: string | null): Map<string, { section: Section; wanted: string }> {
  const out = new Map<string, { section: Section; wanted: string }>();
  let pkg: unknown;
  try {
    pkg = packageJson ? JSON.parse(packageJson) : null;
  } catch {
    return out;
  }
  if (!pkg || typeof pkg !== 'object') return out;
  // npm's own order of where it counts a package named in several sections.
  for (const section of ['peerDependencies', 'dependencies', 'optionalDependencies', 'devDependencies'] as const) {
    const deps = (pkg as Record<string, unknown>)[section];
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue;
    for (const [name, wanted] of Object.entries(deps as Record<string, unknown>))
      if (typeof wanted === 'string') out.set(name, { section, wanted });
  }
  return out;
}

/** The version the lock resolves each top-level package to, by name. */
export function lockedVersions(lock: string | null): Map<string, string> {
  const out = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = lock ? JSON.parse(lock) : null;
  } catch {
    return out;
  }
  const packages = (parsed as { packages?: unknown } | null)?.packages;
  if (packages && typeof packages === 'object')
    for (const [path, entry] of Object.entries(packages as Record<string, unknown>)) {
      const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path);
      const version = (entry as { version?: unknown } | null)?.version;
      if (m && typeof version === 'string') out.set(m[1], version);
    }
  // A lock of npm's older format names them under `dependencies`.
  const deps = (parsed as { dependencies?: unknown } | null)?.dependencies;
  if (deps && typeof deps === 'object')
    for (const [name, entry] of Object.entries(deps as Record<string, unknown>)) {
      const version = (entry as { version?: unknown } | null)?.version;
      if (!out.has(name) && typeof version === 'string') out.set(name, version);
    }
  return out;
}

/**
 * The line of releases `v` is on, which a breaking change leaves: its major version, and below 1.0 its minor one too
 * (below 0.1, its patch), as npm's carets read them. Null for a version that isn't one.
 */
export const releaseLine = (v: string | null): string | null => {
  const m = v ? /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim()) : null;
  if (!m) return null;
  const [major, minor, patch] = m.slice(1).map(Number);
  return major ? `${major}` : minor ? `0.${minor}` : `0.0.${patch}`;
};

/**
 * Every package the project declares whose entry differs between `before` and `after` (each a package.json and its
 * lock): added, removed, or changed in what is asked for, where it is kept, or what the lock resolves it to. Sorted by
 * name. `major` marks a change across a major version (a minor one below 1.0), which may break the code using it.
 */
export function packageDiff(
  before: { 'package.json': string | null; 'package-lock.json': string | null },
  after: { 'package.json': string | null; 'package-lock.json': string | null }
): PackageDiffEntry[] {
  const [was, now] = [declared(before['package.json']), declared(after['package.json'])];
  const [wasLocked, nowLocked] = [lockedVersions(before['package-lock.json']), lockedVersions(after['package-lock.json'])];
  const out: PackageDiffEntry[] = [];
  for (const name of new Set([...was.keys(), ...now.keys()])) {
    const a = was.get(name) ?? null;
    const b = now.get(name) ?? null;
    const from = a ? (wasLocked.get(name) ?? null) : null;
    const to = b ? (nowLocked.get(name) ?? null) : null;
    if (a && b && a.wanted === b.wanted && a.section === b.section && from === to) continue;
    const ma = releaseLine(from);
    const mb = releaseLine(to);
    out.push({
      name,
      change: !a ? 'added' : !b ? 'removed' : 'changed',
      section: (b ?? a)!.section,
      ...(a && b && a.section !== b.section ? { fromSection: a.section } : {}),
      wantedBefore: a?.wanted ?? null,
      wantedAfter: b?.wanted ?? null,
      resolvedBefore: from,
      resolvedAfter: to,
      major: ma !== null && mb !== null && ma !== mb
    });
  }
  return out.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

/** The most of npm's output a change keeps, in bytes of UTF-8 (64 KiB): older lines go first. */
export const PACKAGE_LOG_LIMIT = 64 * 1024;

/** Terminal colours and cursor moves npm may write, which say nothing as text. */
const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

/**
 * `line` of npm's output as it may be shown: every web address in it without its query or fragment (a registry's
 * token, a signed download's signature) or a user name and password, and any `_authToken=` or `_auth=` setting's value.
 */
export function cleanLogLine(line: string): string {
  return (
    line
      .replace(ESCAPES, '')
      // A scheme's address: everything after `?` or `#` up to the next space or quote goes, and so does `user:pass@`.
      .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s"<>`]*)/gi, (match: string, scheme: string, rest: string, at0: number, whole: string) => {
        // Another address run into this one's path (`'https://a/x','https://b/y'`) is cleaned as its own. One in a
        // query or fragment goes with it.
        const query = rest.search(/[?#]/);
        const next = /[a-z][a-z0-9+.-]*:\/\//i.exec(query === -1 ? rest : rest.slice(0, query));
        if (next) return cleanLogLine(`${scheme}${rest.slice(0, next.index)}`) + cleanLogLine(rest.slice(next.index));
        // Cut short where npm clipped the line: what is left may be a user name and password with no `@` to tell it by.
        if (at0 + match.length === whole.length && whole.endsWith('…')) return `${scheme}…`;
        const cut = rest.search(/[?#]/);
        const address = cut === -1 ? rest : rest.slice(0, cut);
        const end = address.indexOf('/') === -1 ? address.length : address.indexOf('/');
        const at = address.lastIndexOf('@', end);
        const host = at === -1 ? address : `…@${address.slice(at + 1)}`;
        return `${scheme}${host}${cut !== -1 && rest[cut] === '?' ? '?…' : ''}`;
      })
      .replace(/(_auth(?:Token)?\s*=\s*)\S+/gi, '$1…')
      .replace(/(\bauthorization:\s*(?:bearer|basic)\s+)\S+/gi, '$1…')
  );
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** npm's output for one change, cleaned, its newest PACKAGE_LOG_LIMIT bytes kept, newlines counted. */
export class PackageLog {
  private lines: string[] = [];
  private size = 0;
  /** Whether older lines were let go to keep it within the limit. */
  trimmed = false;

  /** Add `line` (one of npm's), cleaned before anything is kept; says the cleaned line, or null when it was blank. */
  add(line: string): string | null {
    let clean = cleanLogLine(line.replace(/\r/g, ''));
    if (!clean.trim()) return null;
    // A line longer than the whole log keeps its end, cut where a character begins.
    if (bytes(clean) > PACKAGE_LOG_LIMIT - 1) {
      const buf = Buffer.from(clean, 'utf8');
      let from = buf.length - (PACKAGE_LOG_LIMIT - 1);
      while (from < buf.length && (buf[from] & 0xc0) === 0x80) from++;
      clean = buf.subarray(from).toString('utf8');
      this.trimmed = true;
    }
    this.lines.push(clean);
    this.size += bytes(clean) + 1;
    while (this.size > PACKAGE_LOG_LIMIT + 1 && this.lines.length) {
      this.size -= bytes(this.lines.shift()!) + 1;
      this.trimmed = true;
    }
    return clean;
  }

  /** The lines kept, joined: at most PACKAGE_LOG_LIMIT bytes. */
  text(): string {
    return this.lines.join('\n');
  }
}

/**
 * The conditions a package's `exports` are read under, for each way the website's build resolves an import (Vite, for
 * the browser and the server, in the preview and in the production build).
 */
const ENVIRONMENTS: ReadonlyArray<ReadonlySet<string>> = ['browser', 'node'].flatMap((place) =>
  ['development', 'production'].map((mode) => new Set(['svelte', place, mode, 'import', 'module', 'default']))
);

/**
 * The file an `exports` target names under `conditions`, as Node.js reads it: the first condition in the target's own
 * order that applies decides, and a null there withholds it. Undefined when none applies.
 */
function exportTarget(target: unknown, conditions: ReadonlySet<string>): string | null | undefined {
  if (target === null) return null;
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) {
    for (const t of target) {
      const r = exportTarget(t, conditions);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  if (target && typeof target === 'object')
    for (const [condition, t] of Object.entries(target as Record<string, unknown>)) {
      if (!conditions.has(condition)) continue;
      const r = exportTarget(t, conditions);
      if (r !== undefined) return r;
    }
  return undefined;
}

/** The files a target names, one for each environment that finds one; null when one withholds it and none finds a file. */
function targets(target: unknown): string[] | null | undefined {
  const files = new Set<string>();
  let withheld = false;
  for (const conditions of ENVIRONMENTS) {
    const r = exportTarget(target, conditions);
    if (typeof r === 'string') files.add(r);
    else if (r === null) withheld = true;
  }
  return files.size ? [...files] : withheld ? null : undefined;
}

/**
 * The files a package's `exports` give for `key` (`.` or `./sub`) in any of the build's environments, patterns with `*`
 * included; null when withheld, undefined when they don't export it.
 */
export function exportedFiles(exports: unknown, key: string): string[] | null | undefined {
  const map =
    exports && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).some((k) => k.startsWith('.'))
      ? (exports as Record<string, unknown>)
      : { '.': exports };
  if (Object.hasOwn(map, key)) return targets(map[key]);
  // The pattern with the longest part before its `*` wins, as Node.js reads them.
  let best: { prefix: string; target: unknown; star: string } | null = null;
  for (const [k, target] of Object.entries(map)) {
    const star = k.indexOf('*');
    if (star === -1) continue;
    const [prefix, suffix] = [k.slice(0, star), k.slice(star + 1)];
    if (key.length < k.length - 1 || !key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    if (!best || prefix.length > best.prefix.length) best = { prefix, target, star: key.slice(prefix.length, key.length - suffix.length) };
  }
  if (!best) return undefined;
  const t = targets(best.target);
  return Array.isArray(t) ? t.map((f) => f.replaceAll('*', best.star)) : t;
}

/** The first file `exportedFiles` gives for `key`, null when withheld, undefined when not exported. */
export function exported(exports: unknown, key: string): string | null | undefined {
  const files = exportedFiles(exports, key);
  return Array.isArray(files) ? files[0] : files;
}

/** Whether `path` is a file: a folder an export names, or a path names, finds nothing to import. */
const isFile = (path: string) =>
  fs.stat(path).then(
    (st) => st.isFile(),
    () => false
  );
/** What a file named without its extension may be, as the website's build looks for it. */
const ENDINGS = ['', '.js', '.mjs', '.cjs', '.json', '.svelte', '.css', '/index.js', '/index.mjs', '/package.json'];

/**
 * Whether the package import `spec` (`zod`, `zod/v4`, `@scope/pkg/style.css`) finds a file in the tools' `modules`
 * folder: one the package's `exports` give under the website build's conditions, or, for a package with none, the
 * file its path names.
 */
export async function importResolves(modules: string, spec: string): Promise<boolean> {
  const name = packageOf(spec);
  if (!name) return true;
  const dir = join(modules, name);
  let manifest: { exports?: unknown };
  try {
    manifest = JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf8')) as { exports?: unknown };
  } catch {
    return false;
  }
  const sub = spec.slice(name.length);
  if (manifest && manifest.exports !== undefined && manifest.exports !== null) {
    // Found where any of the build's environments finds a file.
    const files = exportedFiles(manifest.exports, `.${sub}`);
    if (!Array.isArray(files)) return false;
    for (const file of files) if (await isFile(join(dir, file))) return true;
    return false;
  }
  // The package's own entry is taken as its build finds it (main, or index.js); a path in it must be there.
  if (!sub) return true;
  for (const ending of ENDINGS) if (await isFile(join(dir, `${sub}${ending}`))) return true;
  return false;
}

/** How long the check after a package change may take (#4634), at most. */
export const VERIFY_LIMIT_MS = 20_000;

/** What the check after a package change found (#4634): each import that finds no file, said for the author. */
export interface ImportCheck {
  problems: string[];
  /** Ran past `deadline` before every import was checked. */
  timedOut: boolean;
}

/**
 * Check every import of a package in `packages` (the ones a change touches) that the code components `sources` make,
 * as the website's build would resolve it from the tools' `modules` folder (#4634), until `deadline` (a time from
 * Date.now()) or `signal`. Each import that finds no file is named with its component.
 */
export async function checkPackageImports(
  modules: string,
  sources: ReadonlyArray<{ name: string; source: string }>,
  packages: ReadonlySet<string>,
  opts: { deadline: number; signal?: AbortSignal }
): Promise<ImportCheck> {
  const problems: string[] = [];
  for (const { name, source } of sources) {
    if (opts.signal?.aborted || Date.now() > opts.deadline) return { problems, timedOut: !opts.signal?.aborted };
    const specs = new Set((await importSpecifiers(source)).map(withoutQuery));
    for (const spec of specs) {
      const pkg = packageOf(spec);
      if (!pkg || !packages.has(pkg)) continue;
      if (opts.signal?.aborted || Date.now() > opts.deadline) return { problems, timedOut: !opts.signal?.aborted };
      if (!(await importResolves(modules, spec)))
        problems.push(`“${name}” imports “${spec}”, which the project’s packages don’t have now.`);
    }
  }
  return { problems, timedOut: false };
}
