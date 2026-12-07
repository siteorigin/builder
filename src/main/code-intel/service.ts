/**
 * The TypeScript language service the code intelligence worker runs (#4627), over one project's folder at a time.
 *
 * The project is read, never run: its `tsconfig.json` (or `jsconfig.json`) and what that extends are read as JSON, its
 * files and installed packages' declarations as text, and nothing it installed is loaded. The TypeScript that answers is
 * the one passed in, SiteOrigin Builder's own, with its own standard library: a `plugins` list in the project's options
 * is dropped (only TypeScript's own server loads plugins, and this is not it), and so is `libReplacement`, which would
 * take the standard library from the project's packages instead. Files are read, and folders listed, only inside the
 * project, the folder its packages are installed in, and the standard library's, wherever links lead: each path is
 * compared as the disk resolves it, and a file is read from the very handle that was checked, so a config, an import or
 * a link naming anything else reads as missing. Only plain files are read, so a pipe or device never holds the worker up.
 *
 * The project's graph is made again whenever what it is built from changes: the config and every file it extends,
 * `package.json`, and the installed packages, as npm and the app record them. Those are looked at before each question,
 * so a change made anywhere (the workspace, a package change, another code editor) is seen at the next one, with no
 * watcher to keep.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type * as TS from 'typescript';
import {
  MAX_COMPLETIONS,
  type CodeIntelAnswer,
  type CodeIntelCompletionDetails,
  type CodeIntelCompletions,
  type CodeIntelDiagnostic,
  type CodeIntelHover,
  type CodeIntelQuery,
  type CodeIntelSeverity,
  type CodeIntelSignature
} from '@shared/code-intel';

type Ts = typeof TS;

/** The project a question is about, as the main process names it. */
export interface CodeIntelProject {
  /** The project's folder. */
  dir: string;
  /** The folder its packages are installed in, when that is outside the project (runtime/project-tools.ts). */
  modules?: string;
  /**
   * Moves on whenever the app changes the project's packages (an install, a repair, setting them up from the app's
   * store): the graph is made again for a new one, so packages linked into place without a lockfile changing are seen.
   */
  tools?: number;
}

/** The most diagnostics one answer holds. */
export const MAX_DIAGNOSTICS = 500;

/** How long the list of the project's files is taken as it stands before its folders are read again. */
export const RESCAN_MS = 2000;

/** The largest file read: far past any declaration file a package ships, and short of one that would fill the worker. */
export const MAX_READ_BYTES = 16 * 1024 * 1024;

/**
 * The files the project's graph is built from, besides the config's own chain: a change to any of them (one made,
 * changed or deleted) makes the graph again. npm writes `node_modules/.package-lock.json` on every install, and the app
 * its marker once the packages are set up, so a package added, removed or updated is seen even when the project's own
 * lockfile stays the same.
 */
const GRAPH_FILES = [
  'tsconfig.json',
  'jsconfig.json',
  'package.json',
  'package-lock.json',
  'node_modules/.package-lock.json',
  '.siteorigin/cache/deps.json'
];

/** The most links followed on the way to one file: more is a loop. */
const MAX_LINKS = 40;

/** The project's own script files, for a project with no config: everything under src/ TypeScript reads. */
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** A path with the separators TypeScript uses: only Windows writes them as backslashes, which elsewhere are part of a name. */
const slashes = (p: string) => (sep === '\\' ? p.replace(/\\/g, '/') : p);

/** A path as the disk resolves it (links followed, each name spelled as the disk spells it), or null when it is not there. */
function canonical(p: string): string | null {
  try {
    return slashes(realpathSync.native(p));
  } catch {
    return null;
  }
}

/** Text as TypeScript's own reader decodes it: UTF-8, or UTF-16 when the file says so with its byte order mark. */
function decode(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    // A trailing half of a character is left out, as TypeScript's own reader does.
    const swapped = Buffer.from(buf.subarray(2, buf.length - (buf.length % 2)));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('utf8');
}

/** TypeScript's own matcher for a config's `include` and `exclude`, walking folders through the reader it is given. */
type MatchFiles = (
  path: string,
  extensions: readonly string[] | undefined,
  excludes: readonly string[] | undefined,
  includes: readonly string[] | undefined,
  useCaseSensitiveFileNames: boolean,
  currentDirectory: string,
  depth: number | undefined,
  getFileSystemEntries: (path: string) => { files: readonly string[]; directories: readonly string[] },
  realpath: (path: string) => string
) => string[];

/** A file's identity for the graph: changed, made, replaced or deleted, it reads otherwise. */
function stamp(file: string): string {
  try {
    const st = statSync(file, { bigint: true });
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return '-';
  }
}

/** The file last asked about, and the editor's text of it when the question carried one. */
interface Asked {
  /** The file's name as the language service knows it. */
  name: string;
  text?: string;
  version: number;
}

interface Graph {
  key: string;
  options: TS.CompilerOptions;
  /** The project's own files, as its config lists them. */
  roots: string[];
  /** When `roots` was last read from the disk. */
  scannedAt: number;
  /** How the files the graph is built from stand now, and how they stood when it was built. */
  restamp: () => string;
  stamps: string;
  /** Lists the project's files again, as `roots` was listed. */
  rescan: () => string[];
  service: TS.LanguageService;
}

export interface CodeIntelService {
  /** Answer `query` about a file of `project`. Throws when the language service fails. */
  answer(project: CodeIntelProject, query: CodeIntelQuery): CodeIntelAnswer;
  /** Forget the project's graph: the next question builds it again. */
  invalidate(): void;
}

/**
 * The service, answering with `ts`. `libDir` is where TypeScript's standard library is, when it is not beside `ts`
 * itself (a packaged app keeps it among its resources, since the package's own copy is left out of the archive).
 */
export function createCodeIntelService(ts: Ts, opts: { libDir?: string; now?: () => number; onBuild?: () => void } = {}): CodeIntelService {
  const now = opts.now ?? Date.now;
  const caseSensitive = ts.sys.useCaseSensitiveFileNames;
  // TypeScript's own `readDirectory` walks wherever a link leads before anything could look: its matcher is given a
  // reader that never leaves the folders allowed. It is not part of TypeScript's declared API, so a TypeScript without it
  // fails here, where the tests see it, rather than answering from a project it could not list.
  const internal = (ts as unknown as { matchFiles?: MatchFiles }).matchFiles;
  if (typeof internal !== 'function') throw new Error('This TypeScript cannot list a project’s files within its folder.');
  const matchFiles: MatchFiles = internal;
  const registry = ts.createDocumentRegistry(caseSensitive);
  const libDir = slashes(opts.libDir ?? dirname(ts.getDefaultLibFilePath({})));
  const libFile = (o: TS.CompilerOptions) => `${libDir}/${ts.getDefaultLibFileName(o)}`;
  let graph: Graph | null = null;
  let asked: Asked | null = null;
  let askedVersion = 0;
  /** Counts the questions: what the disk said about the folders on the way to a file holds for one question. */
  let questions = 0;

  function build(project: CodeIntelProject, key: string): Graph {
    // The folders files may be read from, as the disk resolves them: a project opened through a link, and packages
    // reached through the project's view of them, are read where they really are, and every path is compared the same
    // way, so neither a link nor another spelling of a name leads outside.
    const given = [project.dir, project.modules, libDir].filter((p): p is string => !!p);
    const roots = given.map(canonical).filter((p): p is string => !!p);
    // Before the disk is asked anything about a path, its name has to be in one of the folders, as given or as the disk
    // resolves them: a path elsewhere (a network share, an automounted folder, a device) is never even looked at, since
    // looking can be enough to reach it. Names are compared as loosely as the system compares them; the disk decides.
    const fold = (p: string) => {
      if (caseSensitive) return p;
      // A name that folding lengthens or shortens is compared as it is: measured folded, it would be cut in the wrong place.
      const low = p.toLowerCase();
      return low.length === p.length ? low : p;
    };
    const within = (f: string, r: string) => f === r || f.startsWith(r.endsWith('/') ? r : `${r}/`);
    // Each folder as it may be named (as given, or as the disk resolves it), and where a walk into it starts: the disk's
    // own spelling, so a link climbing out of a folder opened through a link climbs where the disk would.
    // A drive's own root keeps its slash: without it, it would name the drive's current folder.
    const trim = (c: string) => (/^([A-Za-z]:)?\/$/.test(c) ? c : c.replace(/\/$/, ''));
    const starts = given.flatMap((g): Array<[string, string]> => {
      const c = canonical(g);
      return c
        ? [
            [fold(trim(slashes(resolve(g)))), trim(c)],
            [fold(trim(c)), trim(c)]
          ]
        : [];
    });
    // Only the folder's part of a path is folded: a name further on that folding lengthens cannot move where it is cut.
    const startOf = (path: string) => starts.find(([n]) => within(fold(path.slice(0, n.length)) + path.slice(n.length), n));
    /** Whether `p` is named as inside the folders above: the disk has not been asked. */
    const namedInside = (p: string) => !!startOf(slashes(resolve(p)));
    /** Whether `path` is in one of the folders or on the way to one: only then may the disk be asked about it. */
    const onTheWay = (path: string) => {
      if (startOf(path)) return true;
      const f = fold(path);
      return starts.some(([n]) => n.startsWith(f.endsWith('/') ? f : `${f}/`));
    };
    // What the disk said about each name on the way to files, this question: plain ('') or a link, to where.
    const looked = new Map<string, string>();
    let lookedAt = -1;
    /**
     * `p` resolved one name at a time, as the disk would, but asking it only about names in the folders or on the way
     * to them: where each link leads is read from the link and checked by name before it is followed, so a link in
     * the project to a network share or an automounted folder is never followed there. Null when one leads elsewhere,
     * or the links go round.
     */
    const followed = (p: string): string | null => {
      if (lookedAt !== questions) {
        looked.clear();
        lookedAt = questions;
      }
      const path = slashes(resolve(p));
      const start = startOf(path);
      if (!start) return null;
      let at = start[1];
      const pending = path.slice(start[0].length).split('/').reverse();
      let hops = 0;
      while (pending.length) {
        const name = pending.pop()!;
        if (!name || name === '.') continue;
        if (name === '..') {
          at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : at;
          continue;
        }
        const next = at.endsWith('/') ? `${at}${name}` : `${at}/${name}`;
        if (!onTheWay(next)) return null;
        let to = looked.get(next);
        if (to === undefined) {
          try {
            to = lstatSync(next).isSymbolicLink() ? slashes(readlinkSync(next)).replace(/^\/(\/\?|\?\?)\/(?=[A-Za-z]:)/, '') || '.' : '';
          } catch {
            // Not there: nothing past it is there either, and a `..` past it leads nowhere the disk would go.
            const rest = [next, ...pending.slice().reverse()].filter((n) => n && n !== '.');
            return rest.includes('..') || !startOf(rest.join('/')) ? null : rest.join('/');
          }
          looked.set(next, to);
        }
        if (to === '') {
          at = next;
          continue;
        }
        if (++hops > MAX_LINKS) return null;
        if (isAbsolute(to)) {
          // A full name: followed only into one of the folders, from where the disk has it.
          const target = slashes(resolve(to));
          const into = startOf(target);
          if (!into) return null;
          at = into[1];
          pending.push(...target.slice(into[0].length).split('/').reverse());
        } else pending.push(...to.split('/').reverse());
      }
      // Only a place inside the folders: a link that ends at one of their parents leads to no file.
      return startOf(at) ? at : null;
    };
    /** `p` as the disk resolves it, when that is inside the folders above, every link on the way included. */
    const inside = (p: string): string | null => {
      const path = followed(p);
      const real = path === null ? null : canonical(path);
      return real !== null && roots.some((r) => within(real, r)) ? real : null;
    };
    const kind = (p: string): 'file' | 'dir' | null => {
      const real = inside(p);
      if (!real) return null;
      try {
        const st = statSync(real);
        return st.isFile() ? (st.size <= MAX_READ_BYTES ? 'file' : null) : st.isDirectory() ? 'dir' : null;
      } catch {
        return null;
      }
    };
    /** A plain file's text, read from the handle that was checked: what is read is what was found inside. */
    const readFile = (p: string): string | undefined => {
      const where = inside(p);
      if (!where) return undefined;
      let fd: number | undefined;
      try {
        fd = openSync(where, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
        const st = fstatSync(fd);
        if (!st.isFile() || st.size > MAX_READ_BYTES) return undefined;
        const real = inside(p);
        const at = real ? statSync(real) : null;
        if (!at || at.dev !== st.dev || at.ino !== st.ino) return undefined;
        const buf = Buffer.alloc(st.size);
        let n = 0;
        while (n < buf.length) {
          const read = readSync(fd, buf, n, buf.length - n, n);
          if (!read) break;
          n += read;
        }
        return decode(buf.subarray(0, n));
      } catch {
        return undefined;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    };
    /** What a folder inside holds, leaving out whatever a link there leads outside to. */
    const entries = (p: string) => {
      const files: string[] = [];
      const directories: string[] = [];
      const where = inside(p);
      if (!where) return { files, directories };
      let found: import('node:fs').Dirent[];
      try {
        found = readdirSync(where, { withFileTypes: true });
      } catch {
        return { files, directories };
      }
      for (const e of found) {
        const k = e.isSymbolicLink() ? kind(join(p, e.name)) : e.isFile() ? 'file' : e.isDirectory() ? 'dir' : null;
        if (k === 'file') files.push(e.name);
        else if (k === 'dir') directories.push(e.name);
      }
      return { files: files.sort(), directories: directories.sort() };
    };
    const fsHost = {
      useCaseSensitiveFileNames: caseSensitive,
      fileExists: (p: string) => kind(p) === 'file',
      readFile,
      directoryExists: (p: string) => kind(p) === 'dir',
      getDirectories: (p: string) => entries(p).directories,
      readDirectory: (p: string, ext?: readonly string[], exclude?: readonly string[], include?: readonly string[], depth?: number) =>
        matchFiles(p, ext, exclude, include, caseSensitive, slashes(project.dir), depth, entries, (q) => inside(q) ?? q),
      realpath: (p: string) => inside(p) ?? p
    };

    const dir = slashes(project.dir);
    const config = ['tsconfig.json', 'jsconfig.json'].map((n) => `${dir}/${n}`).find((f) => fsHost.fileExists(f));
    let options: TS.CompilerOptions;
    let listed: string[];
    let rescan: () => string[];
    const extended: string[] = [];
    if (config) {
      const parse = () => {
        const source = ts.readJsonConfigFile(config, fsHost.readFile);
        // A jsconfig.json is about JavaScript by being one, as TypeScript's own server takes it.
        const base: TS.CompilerOptions = config.endsWith('/jsconfig.json') ? { allowJs: true, maxNodeModuleJsDepth: 2 } : {};
        return { source, parsed: ts.parseJsonSourceFileConfigFileContent(source, fsHost, dir, base, config) };
      };
      const { source, parsed } = parse();
      options = { ...parsed.options };
      listed = parsed.fileNames.map(slashes);
      rescan = () => parse().parsed.fileNames.map(slashes);
      // TypeScript lists a config it was refused (one named outside) among those extended: it is never looked at.
      const chain = [config, ...(source.extendedSourceFiles ?? []).map(slashes).filter(namedInside)];
      extended.push(...chain.slice(1));
      // A config that one in the chain extends but that is not there yet (SvelteKit writes its own when it first runs) is
      // looked at too, so the graph is made again once it is. One in a package is seen through the packages' records.
      // Each is named as TypeScript names it, a backslash being a separator there on every system, and only one named
      // inside the folders (the only kind that could be read) is looked at.
      for (const file of chain) {
        const raw = (ts.parseConfigFileTextToJson(file, readFile(file) ?? '').config ?? {}) as { extends?: unknown };
        for (const e of [raw.extends].flat()) {
          const target = typeof e === 'string' ? e.replace(/\\/g, '/') : '';
          if (target.startsWith('.') || isAbsolute(target)) {
            const at = slashes(resolve(dirname(file), target));
            extended.push(...[at, `${at}.json`].filter(namedInside));
          }
        }
      }
      // Options a config leaves to TypeScript's defaults, or to a file it extends that could not be read, are a module
      // project's: what SvelteKit's own config sets.
      if (options.module === undefined && options.moduleResolution === undefined) {
        options.module = ts.ModuleKind.ESNext;
        options.moduleResolution = ts.ModuleResolutionKind.Bundler;
      }
      options.target ??= ts.ScriptTarget.ES2022;
    } else {
      options = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowJs: true,
        checkJs: false,
        skipLibCheck: true,
        resolveJsonModule: true
      };
      rescan = () => fsHost.readDirectory(`${dir}/src`, SCRIPT_EXTENSIONS, ['**/node_modules', '**/.*']).map(slashes);
      listed = rescan();
    }
    // JavaScript files are answered for even in a project whose options leave them out, as an editor would; they are
    // checked only as the project says (checkJs). Nothing is ever written.
    options.allowJs = true;
    options.noEmit = true;
    options.libReplacement = false;
    delete options.plugins;

    const stampFiles = [
      ...GRAPH_FILES.map((f) => `${dir}/${f}`),
      ...(project.modules ? [`${slashes(project.modules)}/.package-lock.json`] : []),
      ...extended
    ];
    const host: TS.LanguageServiceHost = {
      getCompilationSettings: () => options,
      // The file asked about is always part of the graph, whether or not the config lists it.
      getScriptFileNames: () => {
        const names = graph?.roots ?? listed;
        return asked && !names.includes(asked.name) ? [...names, asked.name] : names;
      },
      getScriptVersion: (name) => {
        if (asked?.name === name && asked.text !== undefined) return `o${asked.version}`;
        // The standard library is the app's own and never changes while it runs.
        if (name.startsWith(`${libDir}/`)) return 'lib';
        // Where its links lead now: one pointed at another file reads as changed.
        const path = followed(name);
        return path === null ? '-' : stamp(path);
      },
      getScriptSnapshot: (name) => {
        if (asked?.name === name && asked.text !== undefined) return ts.ScriptSnapshot.fromString(asked.text);
        const text = fsHost.readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getCurrentDirectory: () => dir,
      getDefaultLibFileName: libFile,
      ...fsHost,
      useCaseSensitiveFileNames: () => caseSensitive
    };
    // Each looked at where its links lead, and only inside: one leading elsewhere reads as missing.
    const restamp = () =>
      stampFiles
        .map((f) => {
          const path = followed(f);
          return path === null ? '-' : stamp(path);
        })
        .join('|');
    return {
      key,
      options,
      roots: listed,
      scannedAt: now(),
      restamp,
      stamps: restamp(),
      rescan,
      service: ts.createLanguageService(host, registry)
    };
  }

  /** The graph for `project`, made again when the project or what it is built from has changed. */
  function graphFor(project: CodeIntelProject): Graph {
    const key = `${project.dir}\0${project.modules ?? ''}\0${project.tools ?? ''}`;
    if (graph && (graph.key !== key || graph.restamp() !== graph.stamps)) drop();
    if (!graph) {
      // Building takes a while: whoever is waiting is told first.
      opts.onBuild?.();
      graph = build(project, key);
    } else if (now() - graph.scannedAt >= RESCAN_MS) {
      // A file made or removed since: the list is read again, and the language service sees the new list. In a large
      // project that is a while too.
      opts.onBuild?.();
      graph.roots = graph.rescan();
      graph.scannedAt = now();
    }
    return graph;
  }

  function drop() {
    graph?.service.dispose();
    graph = null;
    asked = null;
  }

  return {
    answer(project, query) {
      questions++;
      const g = graphFor(project);
      // What the stamps found is looked at afresh for the answer: a link moved meanwhile is followed where it leads now.
      questions++;
      const ls = g.service;
      const name = `${slashes(project.dir)}/${query.file}`;
      // Only the file asked about is taken as the editor holds it: every other file is read as it is saved.
      if (asked?.name !== name || asked.text !== query.text) asked = { name, text: query.text, version: ++askedVersion };
      switch (query.kind) {
        case 'completions':
          return { kind: 'completions', completions: completions(ls, name, query.offset ?? 0, query.text) };
        case 'completionDetails':
          return { kind: 'completionDetails', details: completionDetails(ts, ls, name, query.offset ?? 0, query.entry) };
        case 'hover':
          return { kind: 'hover', hover: hover(ts, ls, name, query.offset ?? 0) };
        case 'signature':
          return { kind: 'signature', signature: signature(ts, ls, name, query.offset ?? 0) };
        case 'diagnostics':
          return { kind: 'diagnostics', diagnostics: diagnostics(ts, ls, name) };
      }
    },
    invalidate: drop
  };
}

/**
 * Entries are only ever one edit of the text: nothing that imports a module or writes a snippet, which would need an
 * action of its own to apply. Asked again with the same preferences for an entry's details, so the two agree.
 */
const COMPLETION_PREFERENCES: TS.GetCompletionsAtPositionOptions = {
  includeCompletionsWithInsertText: true,
  includeCompletionsForModuleExports: false,
  includeCompletionsWithSnippetText: false,
  includeCompletionsWithClassMemberSnippets: false,
  includeCompletionsWithObjectLiteralMethodSnippets: false
};

/**
 * The one action an entry may carry and still be offered: the comma TypeScript would add after the property before it.
 * The name goes in without it, and TypeScript's check points at the missing comma.
 */
const COMMA_SOURCE = 'ObjectLiteralMemberWithComma/';

function completions(ls: TS.LanguageService, name: string, offset: number, text: string | undefined): CodeIntelCompletions | null {
  const info = ls.getCompletionsAtPosition(name, offset, COMPLETION_PREFERENCES);
  if (!info) return null;
  const sorted = info.entries
    .filter((e) => !e.hasAction || e.source === COMMA_SOURCE)
    .sort((a, b) => (a.sortText < b.sortText ? -1 : a.sortText > b.sortText ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // Too many to send them all (the globals of a browser project): the ones that start with what is typed go first, so
  // narrowing down never loses one past the cut. Each group keeps TypeScript's order.
  let kept = sorted;
  if (sorted.length > MAX_COMPLETIONS && info.optionalReplacementSpan) {
    // The editor's text when it sent one; only a question about the saved file reads it from the program.
    const source = text ?? ls.getProgram()?.getSourceFile(name)?.text ?? '';
    const typed = source.slice(info.optionalReplacementSpan.start, offset).toLowerCase();
    if (typed) {
      const starts = (e: TS.CompletionEntry) => e.name.toLowerCase().startsWith(typed);
      kept = [...sorted.filter(starts), ...sorted.filter((e) => !starts(e))];
    }
  }
  const entries = kept.slice(0, MAX_COMPLETIONS).map((e) => ({
    name: e.name,
    kind: e.kind,
    sortText: e.sortText,
    ...(e.insertText !== undefined && e.insertText !== e.name ? { insertText: e.insertText } : {}),
    ...(e.replacementSpan ? { replacement: { start: e.replacementSpan.start, length: e.replacementSpan.length } } : {}),
    ...(e.kindModifiers ? { kindModifiers: e.kindModifiers } : {}),
    ...(e.source ? { source: e.source } : {})
  }));
  return sorted.length > MAX_COMPLETIONS ? { entries, truncated: true } : { entries };
}

/** The signature or type of one entry a completions answer gave, and its documentation. */
function completionDetails(
  ts: Ts,
  ls: TS.LanguageService,
  name: string,
  offset: number,
  entry: CodeIntelQuery['entry']
): CodeIntelCompletionDetails | null {
  if (!entry) return null;
  let details: TS.CompletionEntryDetails | undefined;
  try {
    // Formatting settings, though nothing is written with them: TypeScript builds an entry's action (the comma before a
    // property) as it gives the details, and cannot without them.
    const format = ts.getDefaultFormatCodeSettings();
    details = ls.getCompletionEntryDetails(name, offset, entry.name, format, entry.source, COMPLETION_PREFERENCES, undefined);
  } catch {
    // An entry from a list the text has moved on from: some of TypeScript's sources (`SwitchCases/`) take the place
    // asked about to be the one they were offered at, and throw when it is not. Nothing to show, and nothing broken.
    return null;
  }
  if (!details) return null;
  const documentation = docs(ts, details.documentation, details.tags);
  return { display: ts.displayPartsToString(details.displayParts), ...(documentation ? { documentation } : {}) };
}

/** A documentation comment and its tags, as text. */
function docs(ts: Ts, documentation: TS.SymbolDisplayPart[] | undefined, tags?: TS.JSDocTagInfo[]): string | undefined {
  const parts = [ts.displayPartsToString(documentation)];
  for (const t of tags ?? []) parts.push(`@${t.name}${t.text?.length ? ` ${ts.displayPartsToString(t.text)}` : ''}`);
  const text = parts.filter(Boolean).join('\n\n');
  return text || undefined;
}

function hover(ts: Ts, ls: TS.LanguageService, name: string, offset: number): CodeIntelHover | null {
  const info = ls.getQuickInfoAtPosition(name, offset);
  if (!info) return null;
  const documentation = docs(ts, info.documentation, info.tags);
  return {
    display: ts.displayPartsToString(info.displayParts),
    ...(documentation ? { documentation } : {}),
    span: { start: info.textSpan.start, length: info.textSpan.length },
    kind: info.kind
  };
}

function signature(ts: Ts, ls: TS.LanguageService, name: string, offset: number): CodeIntelSignature | null {
  const help = ls.getSignatureHelpItems(name, offset, undefined);
  if (!help) return null;
  return {
    items: help.items.map((item) => {
      // Each parameter's place in the line is counted as the line is put together, so a generic prefix with brackets
      // of its own, or two parameters written alike, never puts the highlight on the wrong one.
      const separator = ts.displayPartsToString(item.separatorDisplayParts);
      let label = ts.displayPartsToString(item.prefixDisplayParts);
      const parameters = item.parameters.map((p, i) => {
        if (i > 0) label += separator;
        const text = ts.displayPartsToString(p.displayParts);
        const labelSpan = { start: label.length, length: text.length };
        label += text;
        const documentation = docs(ts, p.documentation);
        return { label: text, labelSpan, ...(documentation ? { documentation } : {}) };
      });
      label += ts.displayPartsToString(item.suffixDisplayParts);
      const documentation = docs(ts, item.documentation, item.tags);
      return { label, ...(documentation ? { documentation } : {}), isVariadic: item.isVariadic, parameters };
    }),
    selectedItem: help.selectedItemIndex,
    argumentIndex: help.argumentIndex,
    span: { start: help.applicableSpan.start, length: help.applicableSpan.length }
  };
}

const SEVERITY: Record<number, CodeIntelSeverity> = { 0: 'warning', 1: 'error', 2: 'suggestion', 3: 'message' };

function diagnostics(ts: Ts, ls: TS.LanguageService, name: string): CodeIntelDiagnostic[] {
  const found = [...ls.getSyntacticDiagnostics(name), ...ls.getSemanticDiagnostics(name)];
  return found.slice(0, MAX_DIAGNOSTICS).map((d) => ({
    span: d.start === undefined ? null : { start: d.start, length: d.length ?? 0 },
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    severity: SEVERITY[d.category] ?? 'error',
    code: d.code
  }));
}
