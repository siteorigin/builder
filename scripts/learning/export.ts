/**
 * The files side of the teacher export (#4922, src/agent/learning-export.ts): reads learning recordings
 * (files, or folders of `.jsonl` files) and writes the examples and the report to a new folder of their own.
 *
 * The recordings are only ever read: the output folder must be empty or new, and may not be one of them, the folder
 * they are in, or inside it, so the app writing its next recording there never sees an export, and the next export never
 * reads one.
 */
import { createReadStream, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { chmod, mkdir, open, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { exportTeacher, formatExportReport, type ExportReport } from '@agent/learning-export';
import { isTeacherTarget, TEACHER_TARGETS, type TeacherTarget } from '@agent/teacher';

export const EXPORT_FILES = {
  examples: 'examples.jsonl',
  router: 'router-examples.jsonl',
  trajectories: 'trajectories.jsonl',
  report: 'summary.json',
  summary: 'summary.txt'
} as const;

export interface ExportArgs {
  target?: TeacherTarget;
  out: string;
  inputs: string[];
}

export const USAGE = `Usage: npm run learning:export -- [--target ${TEACHER_TARGETS.join('|')}] --out <new folder> <recording.jsonl or folder>...`;

/** The command line as `--out <folder>` (or `--out=<folder>`) and the recordings, or what is wrong with it. */
export function parseExportArgs(argv: readonly string[]): ExportArgs | { error: string } {
  let out: string | undefined;
  let target: TeacherTarget | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' || a.startsWith('--target=')) {
      const value = a === '--target' ? argv[++i] : a.slice('--target='.length);
      if (target || !isTeacherTarget(value)) return { error: `Choose one --target from ${TEACHER_TARGETS.join(', ')}. ${USAGE}` };
      target = value;
    } else if (a === '--out') {
      out = argv[++i];
      if (out?.startsWith('--')) return { error: `--out needs a folder, not ${out}. ${USAGE}` };
    } else if (a.startsWith('--out=')) out = a.slice('--out='.length);
    else if (a.startsWith('--')) return { error: `Unknown option ${a}. ${USAGE}` };
    else inputs.push(a);
  }
  if (!out) return { error: `Name a folder for the export with --out. ${USAGE}` };
  if (!inputs.length) return { error: `Name at least one recording or folder of recordings. ${USAGE}` };
  return { out, inputs, ...(target ? { target } : {}) };
}

/**
 * A path with its symbolic links resolved, as far as it exists: a folder not made yet resolves through its parent.
 * `native` also gives the case the file system holds, so `/Data/Rec` and `/data/rec` on macOS are one folder.
 */
function real(path: string): string {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync.native(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(real(parent), basename(abs));
}

const within = (folder: string, path: string) => {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/**
 * A file's lines, read a piece at a time: a recording only ever grows, and may be more than one string, or one read,
 * can hold. The text after the last newline is a line of its own (one cut off part way).
 */
export async function readLines(file: string): Promise<string[]> {
  const lines: string[] = [];
  const reader = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of reader) lines.push(line);
  return lines;
}

/**
 * Exports the recordings to `out`. Throws (with a message for the person running it) when a recording cannot be read
 * or the output folder is not one the export may write to; records the exporter cannot use are reported, not thrown.
 */
export async function runLearningExport(args: ExportArgs): Promise<{ report: ExportReport; files: string[]; out: string }> {
  const files: string[] = [];
  const folders: string[] = [];
  /** A recording, and the folders that hold it: the one it was named in, and the one its link leads to. */
  const add = (named: string) => {
    files.push(real(named));
    folders.push(real(dirname(named)));
  };
  for (const input of args.inputs) {
    const abs = resolve(input);
    if (!existsSync(abs)) throw new Error(`${input} does not exist.`);
    if (statSync(abs).isDirectory()) {
      folders.push(real(abs));
      // Only the folder's own files, never its folders: a link to a missing file is passed over.
      for (const name of readdirSync(abs).sort())
        if (name.endsWith('.jsonl') && existsSync(join(abs, name)) && statSync(join(abs, name)).isFile()) add(join(abs, name));
    } else if (statSync(abs).isFile()) add(abs);
    else throw new Error(`${input} is not a file or a folder.`);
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

  const inputs = [];
  for (const file of unique) inputs.push({ file, jsonl: await readLines(file) });
  const { examples, routerExamples, trajectories, report } = exportTeacher(inputs, args.target);
  // Made here, not found: a folder (or a link) that appeared since the check above is refused. Private, as the
  // recordings are (src/main/learning.ts): the examples hold whole chats.
  if (!existsSync(out)) {
    await mkdir(dirname(out), { recursive: true });
    await mkdir(out, { mode: 0o700 });
  } else await chmod(out, 0o700);
  if (real(out) !== out) throw new Error(`${out} changed while the export was being made.`);
  // `wx`: never overwrite, should something else have written there meanwhile.
  const write = (name: string, text: string) => writeFile(join(out, name), text, { flag: 'wx', mode: 0o600 });
  // One record at a time: a large export is more than one string can hold.
  const lines = async (name: string, records: readonly unknown[]) => {
    const file = await open(join(out, name), 'wx', 0o600);
    try {
      // appendFile writes every byte, where one write may write only some.
      for (const r of records) await file.appendFile(JSON.stringify(r) + '\n');
    } finally {
      await file.close();
    }
  };
  await lines(EXPORT_FILES.examples, examples);
  await lines(EXPORT_FILES.router, routerExamples);
  await lines(EXPORT_FILES.trajectories, trajectories);
  await write(EXPORT_FILES.report, JSON.stringify(report, null, 2) + '\n');
  await write(EXPORT_FILES.summary, formatExportReport(report));
  return { report, files: unique, out };
}
