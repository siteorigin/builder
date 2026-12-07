/**
 * The TypeScript language service the code intelligence worker runs (#4627), over one project's folder at a time.
 *
 * The project is read, never run: its `tsconfig.json` (or `jsconfig.json`) and what that extends are read as JSON, its
 * files and installed packages' declarations as text, and nothing it installed is loaded. The TypeScript that answers is
 * the one passed in, SiteOrigin Builder's own, with its own standard library: a `plugins` list in the project's options
 * is dropped (only TypeScript's own server loads plugins, and this is not it), and so is `libReplacement`, which would
 * take the standard library from the project's packages instead. Files are read only inside the project, the folder its
 * packages are installed in, and the standard library's, and only plain files: a config naming anything else reads as
 * missing, and a pipe or device never holds the worker up.
 *
 * The project's graph is made again whenever what it is built from changes: the config and every file it extends,
 * `package.json`, and the installed packages, as npm and the app record them. Those are looked at before each question,
 * so a change made anywhere (the workspace, a package change, another code editor) is seen at the next one, with no
 * watcher to keep.
 */
import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type * as TS from 'typescript';
import {
  MAX_COMPLETIONS,
  type CodeIntelAnswer,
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

/** The project's own script files, for a project with no config: everything under src/ TypeScript reads. */
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const slashes = (p: string) => p.replace(/\\/g, '/');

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
  /** Every file the graph is built from, and how each stood when it was built. */
  stampFiles: string[];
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
export function createCodeIntelService(ts: Ts, opts: { libDir?: string; now?: () => number } = {}): CodeIntelService {
  const now = opts.now ?? Date.now;
  const caseSensitive = ts.sys.useCaseSensitiveFileNames;
  const fold = (p: string) => (caseSensitive ? p : p.toLowerCase());
  const registry = ts.createDocumentRegistry(caseSensitive);
  const libDir = slashes(opts.libDir ?? dirname(ts.getDefaultLibFilePath({})));
  const libFile = (o: TS.CompilerOptions) => `${libDir}/${ts.getDefaultLibFileName(o)}`;
  let graph: Graph | null = null;
  let asked: Asked | null = null;
  let askedVersion = 0;

  const graphStamps = (files: string[]) => files.map(stamp).join('|');

  function build(project: CodeIntelProject, key: string): Graph {
    // The folders files may be read from, each as given and as the disk resolves it: a project opened through a link,
    // and packages reached through the project's view of them, are both read where they really are.
    const real = (p: string) => {
      try {
        return slashes(realpathSync.native(p));
      } catch {
        return slashes(resolve(p));
      }
    };
    const roots = [project.dir, project.modules, libDir]
      .filter((p): p is string => !!p)
      .flatMap((p) => [slashes(resolve(p)), real(p)])
      .map(fold);
    const inside = (p: string) => {
      const f = fold(slashes(resolve(p)));
      return roots.some((r) => f === r || f.startsWith(r.endsWith('/') ? r : `${r}/`));
    };
    /** A plain file inside the folders above, wherever links lead, and not too large to read. */
    const readable = (p: string) => {
      if (!inside(p)) return false;
      try {
        const st = statSync(p);
        return st.isFile() && st.size <= MAX_READ_BYTES && inside(realpathSync.native(p));
      } catch {
        return false;
      }
    };
    const fsHost = {
      useCaseSensitiveFileNames: caseSensitive,
      fileExists: (p: string) => readable(p),
      readFile: (p: string) => (readable(p) ? ts.sys.readFile(p) : undefined),
      directoryExists: (p: string) => inside(p) && ts.sys.directoryExists(p),
      getDirectories: (p: string) => (inside(p) ? ts.sys.getDirectories(p) : []),
      readDirectory: (p: string, ext?: readonly string[], exclude?: readonly string[], include?: readonly string[], depth?: number) =>
        inside(p) ? ts.sys.readDirectory(p, ext, exclude, include, depth).filter(readable) : [],
      realpath: (p: string) => (inside(p) && ts.sys.realpath ? ts.sys.realpath(p) : p)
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
      extended.push(...(source.extendedSourceFiles ?? []).map(slashes));
      // A config the root one extends that is not there yet (SvelteKit writes its own when it first runs) is looked at
      // too, so the graph is made again once it is. One in a package is seen through the packages' records above.
      const raw = (ts.parseConfigFileTextToJson(config, fsHost.readFile(config) ?? '').config ?? {}) as { extends?: unknown };
      for (const e of [raw.extends].flat())
        if (typeof e === 'string' && (e.startsWith('.') || isAbsolute(e))) {
          const at = slashes(resolve(dir, e));
          extended.push(at, `${at}.json`);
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
        return name.startsWith(`${libDir}/`) ? 'lib' : stamp(name);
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
    return {
      key,
      options,
      roots: listed,
      scannedAt: now(),
      stampFiles,
      stamps: graphStamps(stampFiles),
      rescan,
      service: ts.createLanguageService(host, registry)
    };
  }

  /** The graph for `project`, made again when the project or what it is built from has changed. */
  function graphFor(project: CodeIntelProject): Graph {
    const key = `${project.dir}\0${project.modules ?? ''}`;
    if (graph && (graph.key !== key || graphStamps(graph.stampFiles) !== graph.stamps)) drop();
    if (!graph) graph = build(project, key);
    else if (now() - graph.scannedAt >= RESCAN_MS) {
      // A file made or removed since: the list is read again, and the language service sees the new list.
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
      const ls = graphFor(project).service;
      const name = `${slashes(project.dir)}/${query.file}`;
      // Only the file asked about is taken as the editor holds it: every other file is read as it is saved.
      if (asked?.name !== name || asked.text !== query.text) asked = { name, text: query.text, version: ++askedVersion };
      switch (query.kind) {
        case 'completions':
          return { kind: 'completions', completions: completions(ls, name, query.offset ?? 0) };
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

function completions(ls: TS.LanguageService, name: string, offset: number): CodeIntelCompletions | null {
  const info = ls.getCompletionsAtPosition(name, offset, { includeCompletionsWithInsertText: true });
  if (!info) return null;
  const sorted = [...info.entries].sort((a, b) =>
    a.sortText < b.sortText ? -1 : a.sortText > b.sortText ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  );
  const entries = sorted.slice(0, MAX_COMPLETIONS).map((e) => ({
    name: e.name,
    kind: e.kind,
    sortText: e.sortText,
    ...(e.insertText !== undefined && e.insertText !== e.name ? { insertText: e.insertText } : {}),
    ...(e.replacementSpan ? { replacement: { start: e.replacementSpan.start, length: e.replacementSpan.length } } : {}),
    ...(e.kindModifiers ? { kindModifiers: e.kindModifiers } : {})
  }));
  return sorted.length > MAX_COMPLETIONS ? { entries, truncated: true } : { entries };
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
      const parameters = item.parameters.map((p) => {
        const documentation = docs(ts, p.documentation);
        return { label: ts.displayPartsToString(p.displayParts), ...(documentation ? { documentation } : {}) };
      });
      const documentation = docs(ts, item.documentation, item.tags);
      return {
        label:
          ts.displayPartsToString(item.prefixDisplayParts) +
          parameters.map((p) => p.label).join(ts.displayPartsToString(item.separatorDisplayParts)) +
          ts.displayPartsToString(item.suffixDisplayParts),
        ...(documentation ? { documentation } : {}),
        parameters
      };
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
