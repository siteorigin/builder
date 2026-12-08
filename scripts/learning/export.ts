/**
 * The files side of the hosted teacher export (#4922, src/agent/learning-export.ts): reads learning recordings
 * (files, or folders of `.jsonl` files) and writes the examples and the report to a new folder of their own.
 *
 * The recordings are only ever read: the output folder must be empty or new, and may not be one of them, the folder
 * they are in, or inside it, so the app writing its next recording there never sees an export, and the next export never
 * reads one.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { exportHostedTeacher, formatExportReport, type ExportReport } from '@agent/learning-export';

export const EXPORT_FILES = { examples: 'examples.jsonl', report: 'summary.json', summary: 'summary.txt' } as const;

export interface ExportArgs {
  out: string;
  inputs: string[];
}

export const USAGE = 'Usage: npm run learning:export -- --out <new folder> <recording.jsonl or folder>...';

/** The command line as `--out <folder>` (or `--out=<folder>`) and the recordings, or what is wrong with it. */
export function parseExportArgs(argv: readonly string[]): ExportArgs | { error: string } {
  let out: string | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out = argv[++i];
    else if (a.startsWith('--out=')) out = a.slice('--out='.length);
    else if (a.startsWith('--')) return { error: `Unknown option ${a}. ${USAGE}` };
    else inputs.push(a);
  }
  if (!out) return { error: `Name a folder for the export with --out. ${USAGE}` };
  if (!inputs.length) return { error: `Name at least one recording or folder of recordings. ${USAGE}` };
  return { out, inputs };
}

/** A path with its symbolic links resolved, as far as it exists: a folder not made yet resolves through its parent. */
function real(path: string): string {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(real(parent), basename(abs));
}

const within = (folder: string, path: string) => {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/**
 * Exports the recordings to `out`. Throws (with a message for the person running it) when a recording cannot be read
 * or the output folder is not one the export may write to; records the exporter cannot use are reported, not thrown.
 */
export async function runLearningExport(args: ExportArgs): Promise<{ report: ExportReport; files: string[]; out: string }> {
  const files: string[] = [];
  const folders: string[] = [];
  for (const input of args.inputs) {
    const abs = resolve(input);
    if (!existsSync(abs)) throw new Error(`${input} does not exist.`);
    if (statSync(abs).isDirectory()) {
      folders.push(real(abs));
      for (const name of readdirSync(abs).sort())
        if (name.endsWith('.jsonl') && statSync(join(abs, name)).isFile()) files.push(real(join(abs, name)));
    } else files.push(real(abs));
  }
  const unique = [...new Set(files)];
  if (!unique.length) throw new Error('No .jsonl recordings were found in what was named.');

  const out = real(args.out);
  for (const folder of [...folders, ...unique.map(dirname)])
    if (within(folder, out))
      throw new Error(`The export can't go in ${out}: it is in the recordings' folder ${folder}. Name a folder of its own.`);
  for (const file of unique) if (within(out, file)) throw new Error(`The export can't go in ${out}: it holds the recording ${file}.`);
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length))
    throw new Error(`${out} already exists and is not an empty folder. Name a new one, so no earlier export is overwritten.`);

  const { examples, report } = exportHostedTeacher(unique.map((file) => ({ file, jsonl: readFileSync(file, 'utf8') })));
  await mkdir(out, { recursive: true });
  // `wx`: never overwrite, should something else have written there meanwhile.
  await writeFile(join(out, EXPORT_FILES.examples), examples.map((e) => JSON.stringify(e) + '\n').join(''), { flag: 'wx' });
  await writeFile(join(out, EXPORT_FILES.report), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  await writeFile(join(out, EXPORT_FILES.summary), formatExportReport(report), { flag: 'wx' });
  return { report, files: unique, out };
}
