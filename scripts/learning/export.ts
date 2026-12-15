/**
 * The files side of the teacher export (#4922, src/agent/learning-export.ts): reads learning recordings
 * (files, or folders of `.jsonl` files) and writes the examples and the report to a new folder of their own.
 *
 * The recordings are only ever read: the output folder must be empty or new, and may not be one of them, the folder
 * they are in, or inside it, so the app writing its next recording there never sees an export, and the next export never
 * reads one.
 */
import { createHash } from 'node:crypto';
import { constants, createReadStream, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { chmod, copyFile, mkdir, mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import {
  applyVerdicts,
  streamTeacher,
  formatExportReport,
  type ExportReport,
  type VerdictExclusion,
  type VerdictSummary
} from '@agent/learning-export';
import type { VerdictRecord } from '@agent/learning-judge';
import { isTeacherTarget, TEACHER_TARGETS, type TeacherTarget } from '@agent/teacher';

export const EXPORT_FILES = {
  examples: 'examples.jsonl',
  router: 'router-examples.jsonl',
  trajectories: 'trajectories.jsonl',
  /** With --verdicts: the runs the judge would have taught again, each with its hint for the teacher. */
  reruns: 'reruns.jsonl',
  report: 'summary.json',
  summary: 'summary.txt'
} as const;

export interface ExportArgs {
  target?: TeacherTarget;
  out: string;
  inputs: string[];
  /** The judge's verdicts (npm run learning:judge): only the runs it kept are exported. */
  verdicts?: string;
}

export const USAGE = `Usage: npm run learning:export -- [--target ${TEACHER_TARGETS.join('|')}] [--verdicts <verdicts.jsonl>] --out <new folder> <recording.jsonl or folder>...`;

/** The command line as `--out <folder>` (or `--out=<folder>`) and the recordings, or what is wrong with it. */
export function parseExportArgs(argv: readonly string[]): ExportArgs | { error: string } {
  let out: string | undefined;
  let target: TeacherTarget | undefined;
  let verdicts: string | undefined;
  const inputs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' || a.startsWith('--target=')) {
      const value = a === '--target' ? argv[++i] : a.slice('--target='.length);
      if (target || !isTeacherTarget(value)) return { error: `Choose one --target from ${TEACHER_TARGETS.join(', ')}. ${USAGE}` };
      target = value;
    } else if (a === '--verdicts' || a.startsWith('--verdicts=')) {
      const value = a === '--verdicts' ? argv[++i] : a.slice('--verdicts='.length);
      if (!value || value.startsWith('--')) return { error: `--verdicts needs the judge's verdicts file. ${USAGE}` };
      verdicts = value;
    } else if (a === '--out') {
      out = argv[++i];
      if (out?.startsWith('--')) return { error: `--out needs a folder, not ${out}. ${USAGE}` };
    } else if (a.startsWith('--out=')) out = a.slice('--out='.length);
    else if (a.startsWith('--')) return { error: `Unknown option ${a}. ${USAGE}` };
    else inputs.push(a);
  }
  if (!out) return { error: `Name a folder for the export with --out. ${USAGE}` };
  if (!inputs.length) return { error: `Name at least one recording or folder of recordings. ${USAGE}` };
  return { out, inputs, ...(target ? { target } : {}), ...(verdicts ? { verdicts } : {}) };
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
export function lineReader(file: string) {
  return createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
}

export async function readLines(file: string): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of lineReader(file)) lines.push(line);
  return lines;
}

/**
 * Exports the recordings to `out`. Throws (with a message for the person running it) when a recording cannot be read
 * or the output folder is not one the export may write to; records the exporter cannot use are reported, not thrown.
 */
export async function runLearningExport(
  args: ExportArgs
): Promise<{ report: ExportReport; files: string[]; out: string; verdicts?: VerdictSummary }> {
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

  // Check the verdict file before writing anything. Index it once for the whole queue.
  const byConversation = new Map<string, VerdictRecord[]>();
  if (args.verdicts)
    for (const v of await readVerdicts(args.verdicts)) {
      const group = byConversation.get(v.conversationId) ?? [];
      group.push(v);
      byConversation.set(v.conversationId, group);
    }
  // As private as the recordings. Only expose complete files once every recording has
  // passed both reads, including the check for runs split across different files.
  if (!existsSync(out)) {
    await mkdir(dirname(out), { recursive: true });
    await mkdir(out, { mode: 0o700 });
  } else await chmod(out, 0o700);
  if (real(out) !== out) throw new Error(out + ' changed while the export was being made.');
  const stage = await mkdtemp(join(out, '.writing-'));
  const filesOut = new Map<string, FileHandle>();
  const append = async (name: string, records: readonly unknown[]) => {
    const stream = filesOut.get(name)!;
    for (const r of records) await stream.appendFile(JSON.stringify(r) + '\n');
  };
  const judged = args.verdicts ? applyVerdicts({ examples: [], trajectories: [], routerExamples: [] }, []) : null;
  const training = { examples: 0, routerExamples: 0, trajectories: 0 };
  try {
    let report: ExportReport;
    try {
      const names: string[] = [EXPORT_FILES.examples, EXPORT_FILES.router, EXPORT_FILES.trajectories];
      if (judged) names.push(EXPORT_FILES.reruns);
      for (const name of names) filesOut.set(name, await open(join(stage, name), 'wx', 0o600));
      report = await streamTeacher(
        unique,
        args.target ?? 'siteorigin',
        async (file) => {
          const jsonl = await readLines(file);
          const hash = createHash('sha256');
          for (const line of jsonl) hash.update(line).update('\n');
          return { jsonl, digest: hash.digest('hex') };
        },
        async (part) => {
          let rows = part;
          if (judged) {
            const conversations = new Set(part.trajectories.map((t) => t.meta.conversationId));
            const decision = applyVerdicts(
              part,
              [...conversations].flatMap((id) => byConversation.get(id) ?? [])
            );
            for (const k of Object.keys(decision.summary) as (keyof VerdictSummary)[]) judged.summary[k] += decision.summary[k];
            for (const item of decision.exclusions) judged.exclusions.push(item);
            await append(EXPORT_FILES.reruns, decision.reruns);
            rows = decision;
          }
          training.examples += rows.examples.length;
          training.routerExamples += rows.routerExamples.length;
          training.trajectories += rows.trajectories.length;
          await append(EXPORT_FILES.examples, rows.examples);
          await append(EXPORT_FILES.router, rows.routerExamples);
          await append(EXPORT_FILES.trajectories, rows.trajectories);
        }
      );
    } finally {
      await Promise.all([...filesOut.values()].map((f) => f.close()));
    }
    // As in applyVerdicts across the entire export, list missing trajectories after verdicts.
    judged?.exclusions.sort((a, b) => Number(a.reason === 'no_trajectory') - Number(b.reason === 'no_trajectory'));
    const data = judged ? { ...report, verdicts: judged.summary, training, exclusions: judged.exclusions } : report;
    const write = (name: string, text: string) => writeFile(join(stage, name), text, { flag: 'wx', mode: 0o600 });
    await write(EXPORT_FILES.report, JSON.stringify(data, null, 2) + '\n');
    const before = judged ? 'Candidates before judging\n\n' : '';
    await write(
      EXPORT_FILES.summary,
      before +
        formatExportReport(report) +
        (judged ? formatVerdictSummary(judged.summary, { training, exclusions: judged.exclusions }) : '')
    );
    for (const name of [...filesOut.keys(), EXPORT_FILES.report, EXPORT_FILES.summary]) {
      // Never overwrite a file that appeared during export. On copy-on-write filesystems
      // this shares the bytes until the private staging directory is removed.
      await copyFile(join(stage, name), join(out, name), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    }
    return { report, files: unique, out, ...(judged ? { verdicts: judged.summary } : {}) };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** A verdicts file (learning:judge): one verdict a line, the last for a run winning. A line that can't be read stops the export. */
export async function readVerdicts(file: string): Promise<VerdictRecord[]> {
  if (!existsSync(file)) throw new Error(`${file} does not exist.`);
  const out: VerdictRecord[] = [];
  for (const [i, line] of (await readLines(file)).entries()) {
    if (!line.trim()) continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new Error(`Line ${i + 1} of ${file} is not JSON: judge the export again, or remove the line.`);
    }
    const r = v as Partial<VerdictRecord>;
    // Which verdict counts, and whether its judge and answer do, is the export's to decide (applyVerdicts): a row only
    // has to say which run of which trajectory it is about, and who judged it, as learning:judge reads a row.
    if (
      !v ||
      typeof v !== 'object' ||
      typeof r.runId !== 'string' ||
      typeof r.conversationId !== 'string' ||
      typeof r.digest !== 'string' ||
      typeof r.v !== 'number' ||
      !r.judge ||
      typeof r.judge !== 'object' ||
      typeof r.judge.host !== 'string' ||
      typeof r.judge.model !== 'string' ||
      !r.model ||
      typeof r.model !== 'object'
    )
      throw new Error(`Line ${i + 1} of ${file} is not a verdict.`);
    out.push(v as VerdictRecord);
  }
  return out;
}

export function formatVerdictSummary(
  s: VerdictSummary,
  output?:
    | ReturnType<typeof applyVerdicts>
    | { training: { examples: number; routerExamples: number; trajectories: number }; exclusions: VerdictExclusion[] }
): string {
  const training =
    output &&
    ('training' in output
      ? output.training
      : { examples: output.examples.length, routerExamples: output.routerExamples.length, trajectories: output.trajectories.length });
  return [
    '',
    'Judged (--verdicts):',
    `  ${s.kept} of ${s.runs} runs kept, ${s.maskedSteps} wasted steps kept with no weight; ${s.rerun} to teach again (reruns.jsonl), ${s.dropped} dropped.`,
    `  Left out unjudged: ${s.unjudged} with no verdict, ${s.stale} judged on another export or rubric, ${s.withoutTrajectory} with no trajectory to judge.`,
    ...(output && training
      ? [
          `  Training examples: ${training.examples}. Router examples: ${training.routerExamples}. Trajectories: ${training.trajectories}.`,
          ...output.exclusions.map((e) => `  [${e.reason}] ${e.conversationId}, run ${e.runId}: ${e.detail.replace(/\s+/g, ' ')}`)
        ]
      : []),
    ''
  ].join('\n');
}
