/**
 * The kept pictures of projects' pages (#1766), on this computer only: in the app's own data folder, never in a
 * project, its website, its exported site or its saved versions. Each project has at most one, under a name made from
 * its folder: the picture (PNG or JPEG) and a record of what it shows and what it was rendered from. A record is
 * written after its picture, so a record names a picture that is there and has the bytes it says, or it is not used.
 *
 * Bounded however many projects are opened, and however large their pages: so many projects' pictures, so many bytes
 * in all, the least recently used going first. Anything that cannot be read as it should (a picture cut short, a
 * record of the wrong shape, a file left by a write that never finished) is removed and counts as nothing kept.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import {
  KEPT_MAX_BYTES,
  readKeptFrame,
  readKeptPageInfo,
  readKeptPlace,
  sameKeptFrame,
  type KeptFrame,
  type KeptPageInfo,
  type KeptPlace
} from '@shared/kept-page';
import { readKeptInputs, type KeptInputs } from './kept-page-inputs';

export interface KeptRecord {
  /** The project's folder, as it was opened. */
  dir: string;
  page: KeptPageInfo;
  /** The picture's format. */
  format: 'png' | 'jpeg';
  /** The app's build and theme packs it was rendered by (buildIdentity). */
  build: string;
  /** The project's files it was rendered from (takeInputs), and their fingerprint. */
  fingerprint: string;
  inputs: KeptInputs;
}

export interface KeptStoreLimits {
  /** How many projects' pictures are kept. */
  entries: number;
  /** How many bytes all of them take, records included. */
  bytes: number;
}

export const KEPT_STORE_LIMITS: KeptStoreLimits = { entries: 32, bytes: 128 * 1024 * 1024 };

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
/** The largest record kept: a project with more files than one this size names is not pictured. */
export const KEPT_MAX_RECORD = 4 * 1024 * 1024;
/** The name a project's files are kept under: its folder's hash, so no folder name reaches the file system. */
export const keptKey = (dir: string) => sha(`kept-page\n${dir}`).slice(0, 40);
const KEY = /^[0-9a-f]{40}$/;

function readRecord(text: string, dir: string): KeptRecord | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const page = readKeptPageInfo(r.page);
  const inputs = readKeptInputs(r.inputs);
  if (
    r.dir !== dir ||
    !page ||
    !inputs ||
    (r.format !== 'png' && r.format !== 'jpeg') ||
    typeof r.build !== 'string' ||
    typeof r.fingerprint !== 'string'
  )
    return null;
  return { dir, page, format: r.format, build: r.build, fingerprint: r.fingerprint, inputs };
}

export class KeptPageStore {
  /** Writes and removals, one at a time, in order. */
  private queue: Promise<unknown> = Promise.resolve();
  private swept = false;

  constructor(
    private readonly root: string,
    private readonly limits: KeptStoreLimits = KEPT_STORE_LIMITS
  ) {}

  private paths(dir: string) {
    const key = keptKey(dir);
    return { record: join(this.root, `${key}.json`), picture: join(this.root, `${key}.pic`), place: join(this.root, `${key}.place`) };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** The record kept for the project at `dir`, when there is one that can be read. */
  async record(dir: string): Promise<KeptRecord | null> {
    const { record, place } = this.paths(dir);
    const st = await fs.stat(record).catch(() => null);
    if (!st) return null;
    const text = st.isFile() && st.size <= KEPT_MAX_RECORD ? await fs.readFile(record, 'utf8').catch(() => null) : null;
    const r = text === null ? null : readRecord(text, dir);
    if (!r) {
      await this.drop(dir);
      return null;
    }
    // The page's remembered element, kept apart since it changes with every selection: only as measured in the frame
    // pictured (its page, at its size and pixel ratio, in its scheme).
    const p = await fs
      .readFile(place, 'utf8')
      .then(
        (t) => JSON.parse(t) as { frame?: unknown; place?: unknown },
        () => null
      )
      .catch(() => null);
    const measured = p ? readKeptFrame(p.frame) : null;
    const known = p && measured && sameKeptFrame(measured, r.page) ? readKeptPlace(p.place) : null;
    return known ? { ...r, page: { ...r.page, place: known } } : { ...r, page: { ...r.page, place: undefined } };
  }

  /** The picture `record` names, when it is there with the bytes it names; one that is not is removed with its record. */
  async picture(record: KeptRecord): Promise<Buffer | null> {
    const { picture } = this.paths(record.dir);
    const st = await fs.stat(picture).catch(() => null);
    if (!st || !st.isFile() || st.size > KEPT_MAX_BYTES) {
      await this.drop(record.dir, record.page.token);
      return null;
    }
    const bytes = await fs.readFile(picture).catch(() => null);
    if (!bytes || sha(bytes) !== record.page.token) {
      await this.drop(record.dir, record.page.token);
      return null;
    }
    return bytes;
  }

  /** Note that the record kept for `dir` was used, so it is the last to go. */
  async touch(dir: string): Promise<void> {
    const now = new Date();
    await fs.utimes(this.paths(dir).record, now, now).catch(() => undefined);
  }

  /** Keep `picture` for `record.dir`, in place of what was kept for it, then remove the oldest beyond the limits. */
  write(record: KeptRecord, picture: Buffer, place?: KeptPlace): Promise<void> {
    return this.serial(async () => {
      if (picture.length > KEPT_MAX_BYTES || sha(picture) !== record.page.token)
        throw new Error('The picture is not the one its record names.');
      // Its place is kept on its own (writePlace), never in the record.
      const { place: _place, ...page } = record.page;
      void _place;
      const text = JSON.stringify({ ...record, page });
      if (Buffer.byteLength(text) > KEPT_MAX_RECORD) throw new Error('The project has too many files to keep a picture of its page.');
      await fs.mkdir(this.root, { recursive: true });
      await this.sweep();
      const { record: recordPath, picture: picturePath } = this.paths(record.dir);
      const tmp = `.${randomUUID()}.tmp`;
      // The old record goes first: from here until the new one is in place, nothing is kept for the project. So does
      // the element measured on the old picture: a new picture has its own (`place`, when it is the same page).
      await fs.rm(recordPath, { force: true });
      await fs.rm(this.paths(record.dir).place, { force: true });
      await fs.writeFile(join(this.root, `${tmp}.pic`), picture);
      await fs.rename(join(this.root, `${tmp}.pic`), picturePath);
      await fs.writeFile(join(this.root, `${tmp}.json`), text);
      await fs.rename(join(this.root, `${tmp}.json`), recordPath);
      if (place) {
        await fs.writeFile(join(this.root, `${tmp}.place`), JSON.stringify({ frame: page, place }));
        await fs.rename(join(this.root, `${tmp}.place`), this.paths(record.dir).place);
      }
      await this.evict(keptKey(record.dir));
    });
  }

  /**
   * Keep `place` as the remembered element of the page `frame` shows, measured in that frame, beside the picture kept
   * for the project at `dir`: only while one is kept, so a project that has none leaves nothing here.
   */
  writePlace(dir: string, frame: KeptFrame, place: KeptPlace): Promise<void> {
    return this.serial(async () => {
      const paths = this.paths(dir);
      if (!(await fs.stat(paths.record).catch(() => null))) return;
      const tmp = join(this.root, `.${randomUUID()}.tmp.place`);
      await fs.writeFile(tmp, JSON.stringify({ frame, place }));
      await fs.rename(tmp, paths.place);
    });
  }

  /** Forget what is kept for `dir`; with `token`, only while it is still that picture. */
  drop(dir: string, token?: string): Promise<void> {
    return this.serial(async () => {
      const { record, picture } = this.paths(dir);
      if (token !== undefined) {
        const st = await fs.stat(record).catch(() => null);
        const text = st && st.size <= KEPT_MAX_RECORD ? await fs.readFile(record, 'utf8').catch(() => null) : null;
        const now = text === null ? null : readRecord(text, dir);
        if (now && now.page.token !== token) return;
      }
      await fs.rm(record, { force: true });
      await fs.rm(picture, { force: true });
      await fs.rm(this.paths(dir).place, { force: true });
    });
  }

  /** Files left by writes that never finished (the app quit during one), once per run. */
  private async sweep() {
    if (this.swept) return;
    this.swept = true;
    for (const name of await fs.readdir(this.root).catch(() => [] as string[]))
      if (/\.tmp\.(pic|json|place)$/.test(name)) await fs.rm(join(this.root, name), { force: true });
  }

  /** The least recently used projects' pictures beyond the limits, never `keep`'s, and pictures with no record. */
  private async evict(keep: string) {
    const names = await fs.readdir(this.root).catch(() => [] as string[]);
    const records = new Set(names.filter((n) => n.endsWith('.json') && KEY.test(n.slice(0, -5))).map((n) => n.slice(0, -5)));
    const entries: Array<{ key: string; used: number; bytes: number }> = [];
    // A place whose record has gone.
    for (const name of names)
      if (name.endsWith('.place') && KEY.test(name.slice(0, -6)) && !records.has(name.slice(0, -6)))
        await fs.rm(join(this.root, name), { force: true });
    for (const name of names) {
      const key = name.slice(0, -4);
      if (!name.endsWith('.pic') || !KEY.test(key)) continue;
      // A picture whose record was never written, or has gone.
      if (!records.has(key)) {
        await fs.rm(join(this.root, name), { force: true });
        continue;
      }
      const [pic, rec, place] = await Promise.all([
        fs.stat(join(this.root, name)).catch(() => null),
        fs.stat(join(this.root, `${key}.json`)).catch(() => null),
        fs.stat(join(this.root, `${key}.place`)).catch(() => null)
      ]);
      if (!pic || !rec) continue;
      entries.push({ key, used: rec.mtimeMs, bytes: pic.size + rec.size + (place?.size ?? 0) });
    }
    entries.sort((a, b) => b.used - a.used);
    let bytes = 0;
    let count = 0;
    for (const e of entries) {
      bytes += e.bytes;
      count++;
      if (e.key === keep || (count <= this.limits.entries && bytes <= this.limits.bytes)) continue;
      for (const ext of ['json', 'pic', 'place']) await fs.rm(join(this.root, `${e.key}.${ext}`), { force: true });
      bytes -= e.bytes;
      count--;
    }
  }
}
