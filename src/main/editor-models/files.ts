import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readdir, rename, rm, statfs, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { editorInstallKey, type Artifact, type EditorPlan } from './catalogue';

/** Every network read is one content-addressed part. The caller supplies Chromium's
 * fetch and the preview credential. File paths and credentials stay in main. */
export type PartReader = (sha256: string, offset: number, signal: AbortSignal) => Promise<Response>;
export type ReportDownload = (received: number, verifying: boolean) => void;
export class EditorFileError extends Error {}

const damaged = () => new EditorFileError('Some model files have changed. Download again to repair them.');
const unsafe = () => new EditorFileError('The model folder contains unexpected files. Remove the download and try again.');
const interrupted = () => new EditorFileError('The download stopped. Check your connection and resume to continue.');
const full = () => new EditorFileError('There is not enough disk space for this model. Free some space and resume the download.');

export function fileFailure(error: unknown): string {
  if (error instanceof EditorFileError) return error.message;
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') return full().message;
  return 'Studio could not access the model files. Check the available disk space and file permissions.';
}

async function item(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

async function directory(path: string, create = false) {
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
  const st = await item(path);
  if (st && !st.isDirectory()) throw unsafe();
  return !!st;
}
async function lengthOf(path: string) {
  const st = await item(path);
  if (!st) return 0;
  if (!st.isFile() || st.nlink !== 1) throw unsafe();
  return st.size;
}
async function digest(path: string, start: number, bytes: number, signal: AbortSignal) {
  const hash = createHash('sha256');
  const stream = createReadStream(path, { start, end: start + bytes - 1, signal, highWaterMark: 1024 * 1024 });
  for await (const part of stream) hash.update(part);
  return hash.digest('hex');
}

async function fileSet(dir: string, files: Artifact[]) {
  const expected = new Set(files.map((f) => f.name));
  for (const name of await readdir(dir)) if (!expected.has(name)) throw unsafe();
}

export class EditorFiles {
  constructor(
    private readonly root: string,
    private readonly read: PartReader,
    private readonly idleMs = 45_000
  ) {}

  private base(plan: EditorPlan) {
    return join(this.root, editorInstallKey(plan.target, plan.precision));
  }
  path(plan: EditorPlan) {
    return join(this.base(plan), plan.pin);
  }
  private stage(plan: EditorPlan) {
    return this.path(plan) + '.partial';
  }

  private async parent(plan: EditorPlan, create = false) {
    return (await directory(this.root, create)) && (await directory(this.base(plan), create));
  }

  /** Incidental files or links in the parent do not belong to the installer.
   * Discover only a previous content pin of this same size and platform. */
  private async older(plan: EditorPlan) {
    const base = this.base(plan);
    const dirs: string[] = [];
    const known = new Set(plan.files.map((f) => f.name));
    for (const child of await readdir(base, { withFileTypes: true })) {
      if (!child.isDirectory() || !/^[a-f0-9]{24}(?:\.partial)?$/u.test(child.name) || child.name.startsWith(plan.pin)) continue;
      const path = join(base, child.name);
      const entries = await readdir(path, { withFileTypes: true });
      if (entries.length && entries.every((e) => e.isFile() && known.has(e.name))) dirs.push(path);
    }
    return dirs;
  }

  /** An update may replace just the native engine. Check old bytes against
   * the new release before copying. Never link an executable into staging. */
  private async reuse(plan: EditorPlan, older: string[], signal: AbortSignal) {
    for (const file of plan.files) {
      const dest = join(this.stage(plan), file.name);
      if (await item(dest)) continue;
      for (const dir of older) {
        signal.throwIfAborted();
        const source = join(dir, file.name);
        const st = await item(source);
        if (!st?.isFile() || st.nlink !== 1 || st.size !== file.bytes) continue;
        if ((await digest(source, 0, file.bytes, signal)) !== file.sha256) continue;
        signal.throwIfAborted();
        await copyFile(source, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
        break;
      }
    }
  }

  async inspect(plan: EditorPlan): Promise<{ installed: boolean; received: number; update?: boolean }> {
    let received = 0;
    let installed = false;
    if (await this.parent(plan)) {
      const live = await directory(this.path(plan));
      const dir = live ? this.path(plan) : this.stage(plan);
      if (live || (await directory(dir))) {
        await fileSet(dir, plan.files);
        for (const file of plan.files) {
          const size = await lengthOf(join(dir, file.name));
          if (size > file.bytes || (live && size !== file.bytes)) throw damaged();
          received += size;
        }
        installed = live;
      }
      if (!installed && !received && (await this.older(plan)).length) return { installed, received, update: true };
    }
    return { installed, received };
  }

  /** A full verification is required on every cold engine start, including after
   * a restart. A file at the right length is not enough to execute it. */
  async verify(plan: EditorPlan, signal: AbortSignal, staged = false) {
    const dir = staged ? this.stage(plan) : this.path(plan);
    if (!(await this.parent(plan)) || !(await directory(dir))) throw damaged();
    await fileSet(dir, plan.files);
    for (const file of plan.files) {
      signal.throwIfAborted();
      const path = join(dir, file.name);
      if ((await lengthOf(path)) !== file.bytes || (await digest(path, 0, file.bytes, signal)) !== file.sha256) throw damaged();
    }
    signal.throwIfAborted();
    return dir;
  }

  async remove(plan: EditorPlan) {
    if (await directory(this.root)) {
      // One fixed directory for this size and precision, including any older revisions and
      // partial downloads. rm unlinks a symlink instead of following its target.
      await rm(this.base(plan), { recursive: true, force: true, maxRetries: 4 });
    }
  }

  async install(plan: EditorPlan, signal: AbortSignal, report: ReportDownload) {
    await this.parent(plan, true);
    const stage = this.stage(plan),
      live = this.path(plan);
    signal.throwIfAborted();
    if (await directory(live)) {
      try {
        return await this.verify(plan, signal);
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof EditorFileError) || (await directory(stage))) throw e;
        await rename(live, stage);
      }
    }
    await directory(stage, true);
    await fileSet(stage, plan.files);
    const older = await this.older(plan);
    if (older.length) await this.reuse(plan, older, signal);
    let received = 0;
    for (const f of plan.files) {
      const path = join(stage, f.name);
      let size = await lengthOf(path);
      if (size > f.bytes) {
        await truncate(path, 0);
        size = 0;
      }
      received += size;
    }
    const space = await statfs(stage);
    if (space.blocks > 0 && space.bavail * space.bsize < plan.bytes - received) throw full();
    const change = (delta: number) => {
      received += delta;
      report(received, false);
    };
    report(received, false);
    for (const file of plan.files) {
      const path = join(stage, file.name);
      let stored = await lengthOf(path);
      for (const [index, sha] of (file.parts ?? [file.sha256]).entries()) {
        const start = index * plan.block;
        const bytes = Math.min(plan.block, file.bytes - start);
        let have = Math.min(start + bytes, stored);
        let failures = 0;
        let repairs = 0;
        for (;;) {
          signal.throwIfAborted();
          if (have >= start + bytes) {
            if ((await digest(path, start, bytes, signal)) === sha) break;
            // Rewrite only this block, leaving later data in place for its own
            // digest check. An interrupted repair remains in staging.
            if (++repairs > 1) throw damaged();
            change(-bytes);
            have = start;
          }
          const before = have;
          try {
            await this.writePart(path, sha, start, bytes, have, stored, signal, (delta) => {
              have += delta;
              stored = Math.max(stored, have);
              change(delta);
            });
          } catch (e) {
            signal.throwIfAborted();
            if (e instanceof EditorFileError || (e as NodeJS.ErrnoException)?.code === 'ENOSPC') throw e;
            if ((await lengthOf(path)) !== stored) throw damaged();
            if (have === start + bytes) continue;
            if (have > before) failures = 0;
            if (++failures >= 4) throw interrupted();
            await delay(350 * failures, undefined, { signal });
          }
        }
      }
    }
    report(plan.bytes, true);
    await this.verify(plan, signal, true);
    await chmod(join(stage, plan.executable), 0o700);
    signal.throwIfAborted();
    await rename(stage, live);
    return live;
  }

  /** The replacement may pass every digest and still fail to load. Retire earlier
   * pins only once the service has opened this engine and checked its tokenizer. */
  async retireOlder(plan: EditorPlan) {
    if (!(await this.parent(plan)) || !(await directory(this.path(plan)))) return;
    for (const dir of await this.older(plan)) {
      // An older build may still hold a file open on Windows.
      await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    }
  }

  private async writePart(
    path: string,
    sha: string,
    start: number,
    bytes: number,
    have: number,
    stored: number,
    signal: AbortSignal,
    change: (delta: number) => void
  ) {
    // Time out *inactivity*, not a legitimate slow transfer of a large part.
    const idle = new AbortController();
    const combined = AbortSignal.any([signal, idle.signal]);
    const timer = setTimeout(() => idle.abort(), this.idleMs);
    let response: Response | undefined;
    try {
      const offset = have - start;
      response = await this.read(sha, offset, combined);
      if (response.status === 401 || response.status === 403)
        throw new EditorFileError('This model preview is not enabled on this computer.');
      if (response.status === 404) throw new EditorFileError('This model is not available to download yet. Try again later.');
      if (response.redirected || !response.body || (response.status !== 200 && response.status !== 206)) throw interruptedResponse();
      if (response.status === 206) {
        const range = 'bytes ' + offset + '-' + (bytes - 1) + '/' + bytes;
        if (response.headers.get('content-range') !== range) throw damaged();
      } else if (offset) {
        change(-offset);
        have = start;
      }
      const end = start + bytes;
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== end - have) throw damaged();
      combined.throwIfAborted();
      const file = await open(path, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        const st = await file.stat();
        if (!st.isFile() || st.nlink !== 1 || st.size !== stored || (await lengthOf(path)) !== stored) throw unsafe();
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            combined.throwIfAborted();
            if (done) break;
            if (!value.byteLength) continue;
            if (have + value.byteLength > end) throw damaged();
            timer.refresh();
            let written = 0;
            while (written < value.byteLength) {
              combined.throwIfAborted();
              const { bytesWritten } = await file.write(value, written, value.byteLength - written, have);
              if (!bytesWritten) throw interruptedResponse();
              written += bytesWritten;
              have += bytesWritten;
              change(bytesWritten);
            }
          }
        } finally {
          reader.releaseLock();
        }
      } finally {
        await file.close();
      }
      if (have !== end) throw interruptedResponse();
    } finally {
      clearTimeout(timer);
      await response?.body?.cancel().catch(() => {});
    }
  }
}
function interruptedResponse() {
  return new Error('Incomplete model transfer.');
}
