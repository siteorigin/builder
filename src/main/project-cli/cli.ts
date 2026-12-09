/**
 * `siteorigin`, the project CLI at the terminal (#4576): the arguments read into one command of the table
 * (commands.ts), its envelope printed as JSON (`--json`) or as words, and its exit code returned. The bundled script
 * (entry.ts) and the development one (scripts/siteorigin.ts) both call `runCli`.
 */
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { CliError, errorEnvelope, exitOf, type Envelope, type FileChangeSummary, type WriteResult } from './envelope';
import { COMMANDS, commandNamed, executeCommand, type CommandSpec } from './commands';
import { FETCH_COMMAND, type FetchThemeArgs, type FetchThemeResult } from './fetch-theme';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Standard input, read whole: `apply --file -`. */
  stdin: () => Promise<string>;
}

export interface CliOptions {
  /**
   * Load the theme releases a command on a project checks it with (themes.ts), from the folder named with
   * `--themes-dir` when one is. Without it, the themes already registered are used (tests).
   */
  loadThemes?: (themesDir: string | undefined) => Promise<void>;
  /**
   * `theme fetch` (#5063, fetch-theme.ts): fetch the release the project pins from the theme catalogue into the folder
   * the themes were loaded from. Without it, the command is not offered (tests that don't fetch).
   */
  fetchTheme?: (args: FetchThemeArgs, themesDir: string | undefined) => Promise<Envelope>;
}

/**
 * The commands only the terminal offers: not in the command table, which the MCP server offers its clients too, since
 * they reach beyond the project folder (a download into the themes folder).
 */
const TERMINAL_COMMANDS: CommandSpec[] = [
  {
    name: FETCH_COMMAND,
    summary:
      "Fetch the theme release the project pins from the theme catalog into the themes folder the CLI reads (the app's installed themes, or --themes-dir).",
    access: 'read',
    args: z.object({
      project: z.string().default('.').describe('The project folder (default: the current folder).'),
      newest: z
        .boolean()
        .default(false)
        .describe("Fetch the newest release the catalog offers that the project's pin takes, in place of the exact one.")
    }),
    run: async () => {
      throw new CliError('USAGE', '`theme fetch` runs only at the terminal.');
    }
  }
];

/** The command named `name`: the command table's, or one only the terminal offers. */
const specNamed = (name: string): CommandSpec | undefined => commandNamed(name) ?? TERMINAL_COMMANDS.find((c) => c.name === name);

/**
 * `--themes-dir <folder>` (or `--themes-dir=<folder>`), which any command takes, and the words without it. A word that is
 * `--themes-dir` is never another option's value: those never start with `--` unless given inline.
 */
export function takeThemesDir(argv: readonly string[]): { rest: string[]; themesDir?: string } {
  const rest: string[] = [];
  let themesDir: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    const inline = word.startsWith('--themes-dir=') ? word.slice('--themes-dir='.length) : undefined;
    if (word !== '--themes-dir' && inline === undefined) {
      rest.push(word);
      continue;
    }
    if (themesDir !== undefined) throw new CliError('USAGE', '--themes-dir is given twice.');
    const value = inline ?? argv[++i];
    if (!value || (inline === undefined && value.startsWith('--')))
      throw new CliError('USAGE', '--themes-dir needs a folder (give one that starts with -- as --themes-dir=<folder>).');
    themesDir = value;
  }
  return { rest, ...(themesDir !== undefined ? { themesDir } : {}) };
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** What kind of value a flag takes, from its schema: a switch, words, or JSON. */
function flagKind(schema: z.ZodType): 'boolean' | 'string' | 'json' {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodDefault) s = s.unwrap() as z.ZodType;
  return s instanceof z.ZodBoolean ? 'boolean' : s instanceof z.ZodString ? 'string' : 'json';
}

/** The command the leading words name (`list pages` is `list.pages`), and the words after them. */
function findCommand(words: string[]): { name: string; rest: string[] } | null {
  const [a, b] = words;
  if (a && b && specNamed(`${a}.${b}`)) return { name: `${a}.${b}`, rest: words.slice(2) };
  if (a && specNamed(a)) return { name: a, rest: words.slice(1) };
  return null;
}

interface Parsed {
  name: string;
  args: Record<string, unknown>;
  json: boolean;
}

/**
 * Read `argv` into a command and its arguments. `seen` is told the command as soon as the words name one, so an error in
 * its arguments still says which command it was.
 */
async function parse(argv: readonly string[], io: CliIo, seen: { name: string | null }): Promise<Parsed | { help: true; json: boolean }> {
  const json = argv.includes('--json');
  const words = argv.filter((a) => a !== '--json');
  if (!words.length || words[0] === 'help' || words.includes('--help') || words.includes('-h')) return { help: true, json };
  const found = findCommand(words);
  if (!found) throw new CliError('USAGE', `Unknown command "${words.slice(0, 2).join(' ')}". Run \`siteorigin help\` for the commands.`);
  seen.name = found.name;
  const spec = specNamed(found.name)!;
  const shape = spec.args.shape as Record<string, z.ZodType>;
  // Only the schema's own options: an inherited name (`--__proto__`, `--constructor`) is no option, and arguments are
  // kept where nothing can be inherited, so no switch is ever read from anywhere but the words given.
  const option = (key: string) => (Object.hasOwn(shape, key) ? shape[key] : undefined);
  const args: Record<string, unknown> = Object.create(null);
  const positionals: string[] = [];
  let file: string | undefined;
  let source: string | undefined;
  /** A flag's value: given inline (`--name=x`, which may start with `--`), or the next word unless that is an option. */
  const valueOf = (flag: string, inline: string | undefined, i: number): string => {
    const value = inline ?? found.rest[i];
    if (value === undefined || (inline === undefined && value.startsWith('--')))
      throw new CliError('USAGE', `--${flag} needs a value (give one that starts with -- as --${flag}=<value>).`);
    return value;
  };
  for (let i = 0; i < found.rest.length; i++) {
    const word = found.rest[i];
    if (!word.startsWith('--') || word === '-') {
      positionals.push(word);
      continue;
    }
    const [flag, inline] = word.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    const unnegated = flag.startsWith('no-') ? option(camel(flag.slice(3))) : undefined;
    const negated = !!unnegated && flagKind(unnegated) === 'boolean';
    const key = camel(negated ? flag.slice(3) : flag);
    if (spec.name === 'apply' && (key === 'file' || key === 'ops' || key === 'operations')) {
      // One source of operations: two would leave which one is used to the order they were typed in.
      if (source !== undefined) throw new CliError('USAGE', `Give the operations once: --${source} or --${flag}, not both.`);
      source = flag;
      const value = valueOf(flag, inline, inline === undefined ? ++i : i);
      if (key === 'file') file = value;
      else args.operations = readJson(value, `--${flag}`);
      continue;
    }
    const schema = option(key);
    if (!schema) throw new CliError('USAGE', `Unknown option --${flag} for \`${found.name.replace('.', ' ')}\`.`);
    if (Object.hasOwn(args, key)) throw new CliError('USAGE', `--${flag} is given twice.`);
    const kind = flagKind(schema);
    if (kind === 'boolean') {
      // A switch takes no value, or exactly true or false: anything else (an empty variable, `--apply=0`) is a mistake,
      // never a yes.
      if (inline !== undefined && (negated || (inline !== 'true' && inline !== 'false')))
        throw new CliError('USAGE', `--${flag} takes no value${negated ? '' : ', or true or false'}.`);
      args[key] = inline === undefined ? !negated : inline === 'true';
      continue;
    }
    const value = valueOf(flag, inline, inline === undefined ? ++i : i);
    args[key] = kind === 'json' ? readJson(value, `--${flag}`) : value;
  }
  const names = spec.positionals ?? [];
  if (positionals.length > names.length)
    throw new CliError(
      'USAGE',
      `Too many arguments for \`${found.name.replace('.', ' ')}\`: ${positionals.slice(names.length).join(' ')}.`
    );
  positionals.forEach((p, i) => {
    // Given by position and by name, one would silently win: which, the caller can't tell.
    if (Object.hasOwn(args, names[i]))
      throw new CliError('USAGE', `${p} and --${kebab(names[i])} both give the ${kebab(names[i])}: give it once.`);
    args[names[i]] = p;
  });
  if (spec.name === 'apply' && file !== undefined) {
    let text: string;
    try {
      text = file === '-' ? await io.stdin() : await fs.readFile(file, 'utf8');
    } catch (e) {
      throw new CliError('USAGE', `Could not read ${file}: ${(e as Error).message}`);
    }
    args.operations = readJson(text, file === '-' ? 'standard input' : file);
  }
  if (spec.name === 'apply' && args.operations === undefined)
    throw new CliError('USAGE', 'Give the operations with --file <path> (- for standard input) or --ops <json>.');
  return { name: found.name, args, json };
}

function readJson(text: string, from: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError('INVALID_OPERATION', `${from} is not valid JSON.`);
  }
}

function usage(): string {
  const lines = ['Usage: siteorigin <command> [arguments] [--project <folder>] [--themes-dir <folder>] [--json]', ''];
  for (const c of [...COMMANDS, ...TERMINAL_COMMANDS]) {
    const shape = c.args.shape as Record<string, z.ZodType>;
    const pos = (c.positionals ?? []).map((p) => `<${p}>`);
    const flags = Object.keys(shape)
      .filter((k) => !(c.positionals ?? []).includes(k) && k !== 'project' && k !== 'operations')
      .map((k) => `--${kebab(k)}${flagKind(shape[k]) === 'boolean' ? '' : ' <value>'}`);
    if (c.name === 'apply') flags.unshift('--file <path|->');
    lines.push(`  ${[c.name.replace('.', ' '), ...pos, ...flags].join(' ')}`, `      ${c.summary}`);
  }
  lines.push(
    '  mcp [--project <folder>] [--themes-dir <folder>]',
    '      Serve these commands to an AI coding tool as a local MCP server, on standard input and output (`siteorigin mcp --help`).',
    '',
    'Write commands only plan the change unless --apply is given; a change that removes something needs --yes too.',
    "A project's theme is read from the themes installed in SiteOrigin Builder, or from --themes-dir, a folder that holds theme releases.",
    'Exit codes: 0 done, 1 failed, 2 usage, 3 invalid project, 4 refused, 5 conflict, 6 locked, 7 interrupted change, 8 offline.'
  );
  return lines.join('\n');
}

const fileLine = (f: FileChangeSummary) => `  ${f.change.padEnd(6)} ${f.path}`;

/** The envelope as words, for a person at the terminal. */
function words(env: Envelope): string {
  const out: string[] = [];
  const r = env.result as Record<string, unknown> | null;
  if (r && 'items' in r && Array.isArray(r.items))
    for (const item of r.items as Record<string, unknown>[]) out.push(Object.values(item).map(String).join('\t'));
  else if (r && 'files' in r && 'status' in r) {
    const w = r as unknown as WriteResult;
    const what = w.action === 'recover' ? 'Putting back the interrupted change' : w.action === 'undo' ? 'Undo' : 'Change';
    if (w.status === 'nothingToUndo') out.push('Nothing to undo.');
    else if (w.status === 'unchanged') out.push('The change leaves every file as it is: nothing to write.');
    else {
      out.push(
        `${what} ${w.status === 'applied' ? 'written' : 'planned (dry run)'}: ${w.files.length} file${w.files.length === 1 ? '' : 's'}.`
      );
      out.push(...w.files.map(fileLine));
      if (w.leftAsIs?.length)
        out.push(
          `Left as they are, changed since by something else: ${w.leftAsIs.join(', ')}. Writing ends in a conflict that names them.`
        );
      if (w.status === 'planned')
        out.push(w.requiresYes ? 'It removes something: run again with --apply --yes to write it.' : 'Run again with --apply to write it.');
    }
  } else if (env.command === FETCH_COMMAND && r) {
    const f = r as unknown as FetchThemeResult;
    const where = f.folder ? ` in ${f.folder}` : '';
    out.push(
      f.status === 'fetched'
        ? `Fetched "${f.theme}" ${f.version}${f.archived ? ' (an archived release)' : ''}${where}.`
        : `"${f.theme}" ${f.version} is installed${where}, and the project can use it: nothing to fetch.`
    );
  } else if (env.command === 'doctor' && r) {
    const c = r.counts as Record<string, number>;
    out.push(`${String(r.name)}: ${c.error} error${c.error === 1 ? '' : 's'}, ${c.warning} warning${c.warning === 1 ? '' : 's'}.`);
  } else if (r) out.push(JSON.stringify(r, null, 2));
  for (const d of env.diagnostics) out.push(`${d.severity}: ${d.message}`);
  return out.join('\n');
}

/** Run the CLI with `argv` (the words after the script's name); returns the exit code. */
export async function runCli(argv: readonly string[], io: CliIo, opts: CliOptions = {}): Promise<number> {
  let json = argv.includes('--json');
  let name: string | null = null;
  let dryRun = false;
  let env: Envelope;
  try {
    const seen = { name: null as string | null };
    const { rest, themesDir } = takeThemesDir(argv);
    const parsed = await parse(rest, io, seen).catch((e: unknown) => {
      name = seen.name;
      throw e;
    });
    if ('help' in parsed) {
      io.stdout(`${usage()}\n`);
      return 0;
    }
    json = parsed.json;
    name = parsed.name;
    const spec = specNamed(name)!;
    dryRun = spec.access === 'write' && parsed.args.apply !== true;
    // Only a command on a project reads the themes: help and the schema need none.
    if (Object.hasOwn(spec.args.shape, 'project')) await opts.loadThemes?.(themesDir);
    if (name === FETCH_COMMAND) {
      if (!opts.fetchTheme) throw new CliError('USAGE', '`theme fetch` is not available here.');
      const args = spec.args.safeParse(parsed.args);
      if (!args.success)
        throw new CliError('USAGE', args.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
      env = await opts.fetchTheme(args.data as unknown as FetchThemeArgs, themesDir);
    } else env = await executeCommand(parsed.name, parsed.args);
  } catch (e) {
    const err = e instanceof CliError ? e : new CliError('INTERNAL', `The command failed: ${(e as Error)?.message ?? String(e)}`);
    env = errorEnvelope(name, err, dryRun);
    if (!json) {
      io.stderr(`error: ${err.message}\n`);
      const extra = words({ ...env, error: null });
      if (extra) io.stderr(`${extra}\n`);
      return exitOf(err.code);
    }
  }
  if (json) io.stdout(`${JSON.stringify(env, null, 2)}\n`);
  else {
    const text = words(env);
    if (text) io.stdout(`${text}\n`);
  }
  return env.exitCode;
}
