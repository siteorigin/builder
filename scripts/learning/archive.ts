/** Make a verified, private copy of the entire finalized collection. No selection and no rewriting of records. */
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

interface TrainingStorage {
  local: string;
  work: string;
  archive: string;
}

async function inspect(path: string) {
  return lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
}

/** Local to this checkout. A configured volume must already be present even on a dry run.
 * Never recreate a missing mount or silently send its work to the home drive. */
export async function trainingStorage(repo: string): Promise<TrainingStorage> {
  const local = join(repo, '.tmp');
  const file = join(local, 'teacher-storage');
  const config = await inspect(file);
  if (!config) return { local, work: local, archive: join(homedir(), 'SiteOrigin', 'Studio', 'training') };
  if (!config.isFile()) throw new Error(`Expected a text file with the training directory in ${file}.`);
  const configured = (await readFile(file, 'utf8')).trim();
  const archive = resolve(configured);
  if (!isAbsolute(configured) || /[\r\n\0]/.test(configured) || dirname(archive) === archive)
    throw new Error(`Give one absolute path to an existing training folder in ${file}.`);
  const root = await inspect(archive);
  if (!root) throw new Error(`Training folder unavailable: ${archive}. Check that the storage volume is mounted.`);
  const work = join(archive, '.tmp');
  for (const dir of [archive, work, join(work, 'teacher-runs'), join(work, 'teacher-tasks')]) {
    const entry = await inspect(dir);
    if (entry && !entry.isDirectory()) throw new Error(`Training needs a directory, not a link or file: ${dir}`);
  }
  return { local, work, archive };
}

/** Original inputs are valid after changing volumes. Active batches finish in their own folder.
 * Accept only direct children of the runner's actual work roots, never archived copies. */
export async function inTrainingFolder(storage: TrainingStorage, kind: 'teacher-runs' | 'teacher-tasks', file: string) {
  const parent = dirname(await realpath(file));
  for (const root of new Set([storage.work, storage.local])) {
    const folder = join(root, kind);
    if ((await inspect(folder))?.isDirectory() && parent === (await realpath(folder))) return true;
  }
  return false;
}

async function hash(file: string): Promise<string> {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

/** Check the destination even on a dry run, without creating anything. */
export async function archiveFolder(root: string, label: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(label)) throw new Error('--archive takes a label of letters, digits, - and _ (at most 80).');
  const dest = join(root, label);
  for (const p of [root, dest]) {
    const s = await inspect(p);
    if (s && !s.isDirectory()) throw new Error(`An archive needs a directory, not a link or file: ${p}`);
  }
  if ((await inspect(join(dest, 'collection'))) || (await inspect(join(dest, 'collection.sha256'))))
    throw new Error(`There is already a collection in ${dest}. Choose another archive label.`);
  return dest;
}

async function verifiedCopy(from: string, to: string) {
  // Clones are independent of the original even on a volume with copy-on-write support.
  await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  await chmod(to, 0o600);
  const digest = await hash(from);
  if (digest !== (await hash(to))) throw new Error(`Archive copy failed verification for ${basename(from)}.`);
  return digest;
}

/** Writer input and private traces live outside the collection. Publish the task file last. */
export async function archiveWriterFiles(file: string, root: string, label: string) {
  const dest = await archiveFolder(root, label);
  const files = [file + '.reasoning.jsonl', file];
  for (const from of files) {
    if (!(await lstat(from)).isFile()) throw new Error('A writer archive requires regular files.');
  }
  await mkdir(dest, { recursive: true, mode: 0o700 });
  for (const from of files) await verifiedCopy(from, join(dest, basename(from)));
  return dest;
}

/** The caller holds the collection lock. Stage beside the new copy and publish only after every digest matches. */
export async function archiveCollection(source: string, root: string, label: string): Promise<string> {
  const dest = await archiveFolder(root, label);
  await mkdir(dest, { recursive: true, mode: 0o700 });
  // Opening the batch in Finder can leave a .DS_Store even after all sessions closed.
  // Only a regular metadata file can be skipped. Never follow a link of that name.
  const busy = 'The session work folder is not empty. Check that every app closed before archiving.';
  const work = join(source, 'work');
  if (!(await lstat(work)).isDirectory()) throw new Error('Expected a session work directory.');
  for (const name of await readdir(work)) {
    if (name !== '.DS_Store' || !(await lstat(join(work, name))).isFile()) throw new Error(busy);
  }
  const stage = await mkdtemp(join(dest, '.copy-'));
  const checksums: string[] = [];
  const copy = async (path: string) => {
    await mkdir(join(stage, 'collection', path), { mode: 0o700 });
    for (const name of (await readdir(join(source, path))).sort()) {
      if (!path && name === 'collection.lock') continue;
      const rel = join(path, name);
      const from = join(source, rel);
      const to = join(stage, 'collection', rel);
      const info = await lstat(from);
      if (name === '.DS_Store' && info.isFile()) continue;
      if (path === 'work') throw new Error(busy);
      if (info.isDirectory()) await copy(rel);
      else if (info.isFile() && !/[\r\n]/.test(rel)) {
        const digest = await verifiedCopy(from, to);
        checksums.push(`${digest}  collection/${rel}`);
      } else throw new Error(`Cannot archive a link or special file: ${rel}`);
    }
  };
  try {
    await copy('');
    await writeFile(join(stage, 'collection.sha256'), checksums.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    await archiveFolder(root, label);
    await rename(join(stage, 'collection'), join(dest, 'collection'));
    await rename(join(stage, 'collection.sha256'), join(dest, 'collection.sha256'));
    return dest;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
