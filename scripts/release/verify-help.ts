/**
 * The layout check of the Studio Help an installer carries (#5816): what is inside a packaged app's `app.asar`, read
 * without starting the app. It is not a runtime test: the packaged smoke (tests/e2e/packaged.mjs) is what starts the app,
 * searches its Help by meaning and reads a section, and only it shows Electron reading the archive. This check catches,
 * on any OS and for any target's archive, a Help that would fail there before anyone launches it:
 *
 * - the archive's Help opens for the archive's own version, as the app opens it: the manifest, the catalogue, the
 *   content and the keyword index, each the size and SHA-256 the manifest names (src/shared/help-docs/package.ts);
 * - its semantic data opens as the search thread opens it: the tokenizer, the query data and the postings, bound to
 *   exactly those sections and parts (src/shared/help-docs/semantic.ts);
 * - every one of those files is packed inside the archive (Electron would quietly read one unpacked beside it), and the
 *   Help folder holds nothing else;
 * - the task thread's entry is there, and so is the chunk it loads Help's search from, with every chunk that imports;
 * - given the folder a build wrote (`--built out/main/help`), the archive carries that very build, so an archive left
 *   from an earlier build of the same version fails too.
 *
 *     npx tsx --tsconfig tsconfig.node.json scripts/release/verify-help.ts <app.asar> [--built out/main/help]
 *                                                                          [--keyword <text>]... [--json]
 *
 * `--keyword` adds the sections the archive's keyword index alone finds for a text (no meaning), which the packaged
 * smoke compares with the app's answer to show it searched by meaning; `--json` prints the result as one JSON line.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';
import { parse, type Node } from 'acorn';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HELP_MANIFEST_FILE, HELP_PART_FILES, openHelpPackage, type HelpManifest } from '@shared/help-docs/package';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_SEMANTIC_FILES, openHelpSemantic } from '@shared/help-docs/semantic';
import type { HelpBundle } from '@shared/help-docs/types';

// @electron/asar is CommonJS; its named exports are read off the default one.
import asar from '@electron/asar';

/** Where the main build writes Help, inside the app's folder (src/main/help/resources.ts helpResourceDir). */
export const ARCHIVE_HELP_DIR = 'out/main/help';
/** The main process's task threads (src/main/thread-worker.ts), whose `help-search` task searches Help. */
export const ARCHIVE_THREAD_WORKER = 'out/main/thread-worker.js';
/** The key the worker's task map has for Help's search (`import.meta.glob('./thread-tasks/*.ts')`). */
const HELP_SEARCH_TASK_KEY = './thread-tasks/help-search.ts';

/** Every file of the Help folder: the manifest, the parts it names and the semantic data. */
export const ARCHIVE_HELP_FILES: readonly string[] = [
  HELP_MANIFEST_FILE,
  ...Object.values(HELP_PART_FILES),
  ...Object.values(HELP_SEMANTIC_FILES)
]
  .map((f) => `${ARCHIVE_HELP_DIR}/${f}`)
  .sort();

export interface PackagedHelpCheck {
  /** Each thing wrong, naming the file in the archive it is about. None means the layout is sound. */
  problems: string[];
  /** The version the archive's package.json gives, when it has one. */
  version: string | null;
  /** The Help files checked, each with its size, when the Help opened. */
  files: Array<{ file: string; bytes: number }>;
  /** The chunks the task thread loads Help's search from, the first being the task's own. */
  searchChunks: string[];
  /** The sections the archive's keyword index alone finds for each text asked about. */
  keyword: Record<string, string[]>;
}

interface ArchiveEntry {
  size?: number;
  unpacked?: boolean;
  link?: string;
  files?: Record<string, ArchiveEntry>;
}

/** Every entry in `archive`, by its path inside it with `/` between names, directories included. */
function archiveEntries(archive: string): Map<string, ArchiveEntry> {
  const out = new Map<string, ArchiveEntry>();
  const walk = (dir: ArchiveEntry, at: string) => {
    for (const [name, entry] of Object.entries(dir.files ?? {})) {
      const path = at ? `${at}/${name}` : name;
      out.set(path, entry);
      if (entry.files) walk(entry, path);
    }
  };
  walk(asar.getRawHeader(archive).header as ArchiveEntry, '');
  return out;
}

type AnyNode = Node & Record<string, unknown>;

/** Every node of the syntax tree under `node`, itself included. */
function* nodesIn(node: unknown): Generator<AnyNode> {
  if (Array.isArray(node)) for (const n of node) yield* nodesIn(n);
  else if (node && typeof node === 'object' && typeof (node as AnyNode).type === 'string') {
    yield node as AnyNode;
    for (const [key, value] of Object.entries(node)) if (key !== 'type' && value && typeof value === 'object') yield* nodesIn(value);
  }
}

/** The text of a string literal, or of a template literal with nothing put into it, or null. */
function constantString(node: unknown): string | null {
  const n = node as AnyNode | null;
  if (n?.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n?.type === 'TemplateLiteral' && !(n.expressions as unknown[]).length)
    return ((n.quasis as Array<{ value: { cooked: string } }>)[0]?.value.cooked ?? null) as string | null;
  return null;
}

/** A built module's syntax tree; it throws when the code isn't a module. */
const parseModule = (code: string) => parse(code, { ecmaVersion: 'latest', sourceType: 'module' });

/** What each module the code imports is named, statically (`import`, `export … from`) and by `import()` of a constant. */
function importedSpecifiers(tree: Node): string[] {
  const found = new Set<string>();
  for (const n of nodesIn(tree)) {
    const from =
      n.type === 'ImportDeclaration' ||
      n.type === 'ExportAllDeclaration' ||
      n.type === 'ExportNamedDeclaration' ||
      n.type === 'ImportExpression'
        ? constantString(n.source)
        : null;
    if (from) found.add(from);
  }
  return [...found];
}

/**
 * The modules the task map in the worker's tree loads `key` from: for each `"key": () => import(…)` property, what its
 * loader imports, or null when its value is no function the worker can call.
 */
function taskModules(tree: Node, key: string): Array<string[] | null> {
  const tasks: Array<string[] | null> = [];
  for (const n of nodesIn(tree)) {
    if (n.type !== 'Property' || constantString(n.key) !== key) continue;
    const value = n.value as AnyNode;
    if (value.type !== 'ArrowFunctionExpression' && value.type !== 'FunctionExpression') tasks.push(null);
    else tasks.push([...nodesIn(value)].filter((m) => m.type === 'ImportExpression').map((m) => constantString(m.source) ?? '(computed)'));
  }
  return tasks;
}

/**
 * Checks the Help inside the packaged app's `archive` (an `app.asar`). `built` is the Help folder a build wrote, which
 * the archive must carry exactly; `keyword` the texts to search the archive's keyword index for.
 */
export async function checkPackagedHelp(
  archive: string,
  { built, keyword = [] }: { built?: string; keyword?: readonly string[] } = {}
): Promise<PackagedHelpCheck> {
  const result: PackagedHelpCheck = { problems: [], version: null, files: [], searchChunks: [], keyword: {} };
  const problem = (text: string) => result.problems.push(text);
  if (!statSync(archive, { throwIfNoEntry: false })?.isFile()) {
    problem(`${archive} is not there: build the app first`);
    return result;
  }
  asar.uncache(archive);
  let entries: Map<string, ArchiveEntry>;
  try {
    entries = archiveEntries(archive);
  } catch (err) {
    problem(`${archive} can't be read as an archive (${err instanceof Error ? err.message : String(err)})`);
    return result;
  }

  // @electron/asar finds a path inside the archive by this system's separator.
  const extract = (path: string): Buffer => asar.extractFile(archive, path.split('/').join(sep));
  /** Why `path` can't be read from inside the archive, or null when it can. */
  const unreadable = (path: string): string | null => {
    const entry = entries.get(path);
    if (!entry) return `${path} is missing from the archive`;
    if (entry.files) return `${path} is a folder in the archive, not a file`;
    if ('link' in entry) return `${path} is a link in the archive, not a file`;
    if (entry.unpacked) return `${path} is unpacked beside the archive, not packed inside it`;
    return null;
  };
  const read = (path: string): Buffer | null => {
    const why = unreadable(path);
    if (why) {
      problem(why);
      return null;
    }
    return extract(path);
  };

  const pkg = read('package.json');
  if (pkg) {
    let version: unknown;
    let parsed = true;
    try {
      const json: unknown = JSON.parse(pkg.toString('utf8'));
      version = json && typeof json === 'object' ? (json as { version?: unknown }).version : undefined;
    } catch (err) {
      parsed = false;
      problem(`package.json in the archive is not valid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    if (typeof version === 'string' && version.trim()) result.version = version;
    else if (parsed) problem('package.json in the archive has no version');
  }

  // Each Help file is named by its place in the archive, and once: a file that is missing or unpacked is not named
  // again as one the manifest lists. A problem about the data as a whole is named by the Help folder.
  const helpFiles = new Set(ARCHIVE_HELP_FILES.map((f) => f.slice(ARCHIVE_HELP_DIR.length + 1)));
  const absent = new Set<string>();
  const inHelp = (file: string) => `${ARCHIVE_HELP_DIR}/${file}`;
  const say = (text: string) => {
    const file = text.split(' ')[0];
    if (!helpFiles.has(file)) problem(`${ARCHIVE_HELP_DIR}: ${text}`);
    else if (!absent.has(file)) problem(`${inHelp(file)}${text.slice(file.length)}`);
  };
  const readHelp = (file: string): Buffer | null => {
    const why = unreadable(inHelp(file));
    if (!why) return extract(inHelp(file));
    if (!absent.has(file)) problem(why);
    absent.add(file);
    return null;
  };
  let opened: { manifest: HelpManifest; bundle: HelpBundle } | null = null;
  if (result.version) {
    const help = await openHelpPackage(async (file) => readHelp(file)?.toString('utf8') ?? null, result.version);
    if (help.status === 'ok') opened = help.value;
    else help.problems.forEach(say);
  }
  if (opened) {
    const semantic = await openHelpSemantic(opened.manifest, opened.bundle.catalogue, async (file) => {
      const bytes = readHelp(file);
      return bytes ? new Uint8Array(bytes) : null;
    });
    if (semantic.status === 'ok') semantic.value.release();
    else semantic.problems.forEach(say);
    for (const text of keyword) result.keyword[text] = searchHelp(opened.bundle, { text, locale: 'en' }).map((h) => h.ref);
  }

  // Nothing else in the Help folder, and the folder itself packed.
  const helpDir = entries.get(ARCHIVE_HELP_DIR);
  if (!helpDir?.files) problem(`${ARCHIVE_HELP_DIR} is missing from the archive`);
  else {
    if (helpDir.unpacked) problem(`${ARCHIVE_HELP_DIR} is unpacked beside the archive, not packed inside it`);
    const expected = new Set(ARCHIVE_HELP_FILES);
    const folders = new Set(ARCHIVE_HELP_FILES.map((f) => posix.dirname(f)));
    for (const [path, entry] of entries)
      if (path.startsWith(`${ARCHIVE_HELP_DIR}/`) && !(entry.files ? folders.has(path) : expected.has(path)))
        problem(`${path} is in the archive's Help, which its manifest does not name`);
  }
  if (opened && !result.problems.length) result.files = ARCHIVE_HELP_FILES.map((file) => ({ file, bytes: entries.get(file)?.size ?? 0 }));

  // The task thread, the chunk its task map loads `help-search` from, and every chunk that one imports, all packed.
  const worker = read(ARCHIVE_THREAD_WORKER);
  /** The one module the worker loads Help's search from, inside the app; null when there isn't exactly that. */
  let taskModule: string | null = null;
  if (worker)
    try {
      const tasks = taskModules(parseModule(worker.toString('utf8')), HELP_SEARCH_TASK_KEY);
      const only = tasks.length === 1 && tasks[0]?.length === 1 ? tasks[0][0] : null;
      // A bare name is a package to the module loader, never a file beside the worker.
      if (only && /^\.{1,2}\//.test(only)) taskModule = only;
      else
        problem(
          tasks.length
            ? `${ARCHIVE_THREAD_WORKER} loads its help-search task in a way this check can't follow: ${JSON.stringify(tasks)}`
            : `${ARCHIVE_THREAD_WORKER} has no help-search task to load`
        );
    } catch (err) {
      problem(`${ARCHIVE_THREAD_WORKER} can't be parsed (${err instanceof Error ? err.message : String(err)})`);
    }
  if (taskModule) {
    const queue = [posix.join(posix.dirname(ARCHIVE_THREAD_WORKER), taskModule)];
    const seen = new Set<string>();
    while (queue.length) {
      const chunk = queue.shift()!;
      if (seen.has(chunk)) continue;
      seen.add(chunk);
      result.searchChunks.push(chunk);
      const why = unreadable(chunk);
      if (why) {
        problem(`${why}: ${ARCHIVE_THREAD_WORKER} loads it to search Help`);
        continue;
      }
      let imports: string[];
      try {
        imports = importedSpecifiers(parseModule(extract(chunk).toString('utf8')));
      } catch (err) {
        problem(`${chunk} can't be parsed (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      for (const spec of imports) if (/^\.{1,2}\//.test(spec)) queue.push(posix.join(posix.dirname(chunk), spec));
    }
  }

  // The very Help this checkout's build wrote.
  if (built) {
    const builtManifest = join(built, HELP_MANIFEST_FILE);
    if (!existsSync(builtManifest)) problem(`${builtManifest} is not there: build the app first`);
    else if (entries.has(inHelp(HELP_MANIFEST_FILE)) && !unreadable(inHelp(HELP_MANIFEST_FILE))) {
      const packed = extract(inHelp(HELP_MANIFEST_FILE)).toString('utf8');
      if (packed !== readFileSync(builtManifest, 'utf8'))
        problem(`${inHelp(HELP_MANIFEST_FILE)} is not the one built at ${builtManifest}: the archive carries another build's Help`);
    }
  }
  return result;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      built: { type: 'string' },
      keyword: { type: 'string', multiple: true, default: [] },
      json: { type: 'boolean', default: false }
    },
    allowPositionals: true,
    strict: true
  });
  if (!positionals.length) {
    console.error('Usage: verify-help.ts <app.asar>... [--built out/main/help] [--keyword <text>]... [--json]');
    return 2;
  }
  let failed = false;
  for (const archive of positionals) {
    const checked = await checkPackagedHelp(archive, { built: values.built, keyword: values.keyword });
    failed ||= checked.problems.length > 0;
    if (values.json) {
      console.log(JSON.stringify({ archive, ...checked }));
      continue;
    }
    console.log(`Help layout check of ${archive} (the archive's contents only; the packaged smoke is the runtime test)`);
    if (checked.problems.length) {
      const mark = process.env.GITHUB_ACTIONS ? '::error::' : '  ';
      for (const p of checked.problems) console.error(`${mark}${p}`);
      continue;
    }
    console.log(
      `  Studio ${checked.version}: ${checked.files.map((f) => `${f.file.slice(ARCHIVE_HELP_DIR.length + 1)} ${f.bytes} B`).join(', ')}`
    );
    console.log(`  Help's search loads from ${checked.searchChunks.join(', ')}`);
  }
  return failed ? 1 : 0;
}

/** Whether this module is the script Node was asked to run, by its real path, links and all. */
const isMain = (() => {
  try {
    return !!process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
})();
if (isMain) process.exitCode = await main(process.argv.slice(2));
