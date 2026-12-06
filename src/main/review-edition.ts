/**
 * Writing a review edition (#1133, see shared/review-edition): every selected page of a served review build pictured
 * at every requested width, one at a time, then the pictures and the manifest put in place in the project's private
 * reviews folder in one step, under a name no other edition has had. An edition is never written to again: the
 * folder is claimed new, and nothing in this app opens one for writing.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { routeUrl } from '@shared/routes';
import {
  MAX_REVIEW_WIDTH,
  MIN_REVIEW_WIDTH,
  REVIEW_MANIFEST,
  REVIEWS_DIR,
  isReviewCopy,
  isReviewEditionId,
  reviewDigestInput,
  reviewEditionId,
  reviewRoundWords,
  type ReviewCapture,
  type ReviewCaptureReason,
  type ReviewCopy,
  type ReviewEditionManifest,
  type ReviewPage,
  type ReviewRoundWords,
  type ReviewWidth
} from '@shared/review-edition';
import { openRegularFile, readAtMost } from './regular-file';
import { replaceEmptyFolder } from './export';
import { renameReplacing } from './project/fsutil';
import type { ReviewShot } from './review-shot';

/** Photographs one page of the served review build at one width. */
export type ShootReview = (url: string, width: number) => Promise<ReviewShot>;

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * The digest of a built website: SHA-256 of the list of its files, in byte order of their paths (forward slashes),
 * each with the SHA-256 of its bytes. Only folders and regular files are expected; anything else is refused.
 */
export async function reviewSiteDigest(dir: string): Promise<string> {
  const files: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(dir, rel) : dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) files.push(r);
      else throw new Error(`The review build holds ${r}, which is not a file.`);
    }
  };
  await walk('');
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const listed: Array<[string, string]> = [];
  for (const f of files) listed.push([f, sha256(await fs.readFile(join(dir, ...f.split('/'))))]);
  return sha256(JSON.stringify(listed));
}

export interface ReviewEditionInput {
  /** The project folder the edition belongs to. */
  projectDir: string;
  /** The built review website (Controller.stageReviewBuild), and the address it is served at, ending in its base path and "/". */
  site: string;
  server: string;
  /** The site's name when the edition was made, as its offline sheet is titled. */
  siteName: string;
  /** The round's name and the note to the reviewer, already checked (reviewRoundWords). */
  words?: ReviewRoundWords;
  basePath: string;
  revision: number;
  pages: ReviewPage[];
  widths: ReviewWidth[];
  shoot: ShootReview;
  /** A private folder to put the edition together in before it is moved into place. */
  work: string;
  /** Calls the capture off: nothing is put in place. */
  signal?: AbortSignal;
  /** The last chance to call it off, by throwing, just before the edition is put in place (the project must still be open). */
  beforeCommit?: () => void;
  /** Runs the quick step that puts the edition in place (holding the project's ownership while it runs). */
  commit?: (publish: () => Promise<void>) => Promise<void>;
  /** Told before each picture is taken (`done` of `total` tried so far, taken or not), and once every picture is in, before the edition is put in place. */
  onProgress?: (p: ReviewShotProgress) => void;
  now?: () => Date;
}

/** Where picturing an edition has got to: the picture about to be taken, or every picture taken and the edition being kept. */
export type ReviewShotProgress =
  { step: 'shot'; done: number; total: number; page: ReviewPage; width: ReviewWidth } | { step: 'saving'; done: number; total: number };

/** Picture every page at every width and put the edition in place; returns its manifest and folder. */
export async function writeReviewEdition(input: ReviewEditionInput): Promise<{ manifest: ReviewEditionManifest; dir: string }> {
  const { signal } = input;
  const createdAt = (input.now ?? (() => new Date()))();
  const editionId = reviewEditionId(createdAt, randomBytes(4).toString('hex'));
  const assembled = join(input.work, editionId);
  await fs.mkdir(join(assembled, 'images'), { recursive: true });
  await fs.mkdir(join(assembled, 'text'));
  const siteDigest = await reviewSiteDigest(input.site);
  const captures: ReviewCapture[] = [];
  const total = input.pages.length * input.widths.length;
  for (const [i, page] of input.pages.entries()) {
    for (const w of input.widths) {
      const { width } = w;
      signal?.throwIfAborted();
      input.onProgress?.({ step: 'shot', done: captures.length, total, page, width: w });
      const url = new URL(routeUrl(page.route).slice(1), input.server).href;
      const shot: ReviewShot = await input.shoot(url, width).catch((e: unknown) => ({
        ok: false as const,
        reason: 'failed' as const,
        detail: `The page could not be captured: ${e instanceof Error ? e.message : String(e)}`
      }));
      signal?.throwIfAborted();
      if (!shot.ok) {
        captures.push({ route: page.route, width, status: 'unavailable', reason: shot.reason, detail: shot.detail });
        continue;
      }
      // By the page's place in the edition and the width: a route can hold any character, a file name cannot.
      const file = `images/${String(i + 1).padStart(3, '0')}-${width}.png`;
      await fs.writeFile(join(assembled, file), shot.png, { flag: 'wx' });
      // Its words in a file of their own, named as the picture is (#1863).
      let copy: { file: string; sha256: string } | null = null;
      if (shot.copy) {
        const text = Buffer.from(`${JSON.stringify(shot.copy)}\n`);
        copy = { file: `text/${String(i + 1).padStart(3, '0')}-${width}.json`, sha256: sha256(text) };
        await fs.writeFile(join(assembled, copy.file), text, { flag: 'wx' });
      }
      captures.push({ route: page.route, width, status: 'captured', file, height: shot.height, sha256: sha256(shot.png), copy });
    }
  }
  signal?.throwIfAborted();
  input.onProgress?.({ step: 'saving', done: captures.length, total });
  const body = {
    siteName: input.siteName,
    ...input.words,
    siteDigest,
    basePath: input.basePath,
    routes: input.pages.map((p) => ({ ...p })),
    widths: input.widths.map((w) => ({ ...w })),
    captures
  };
  const manifest: ReviewEditionManifest = {
    editionId,
    createdAt: createdAt.toISOString(),
    revision: input.revision,
    ...body,
    contentDigest: sha256(reviewDigestInput(body))
  };
  await fs.writeFile(join(assembled, REVIEW_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  const reviews = await reviewsFolder(input.projectDir, true);
  const dir = join(reviews, editionId);
  // Brought in beside its place first, under a name no edition has (a slow copy from another disk holds nothing up),
  // then put in place in one step: the name claimed new, so no edition is ever replaced.
  const near = join(reviews, `.${editionId}.${randomBytes(4).toString('hex')}.tmp`);
  const last = () => {
    signal?.throwIfAborted();
    input.beforeCommit?.();
  };
  try {
    await fs.rename(assembled, near).catch(() => fs.cp(assembled, near, { recursive: true, errorOnExist: true, force: false }));
    const publish = async () => {
      last();
      await fs.mkdir(dir);
      // Looked at again just before the move, after Windows has let go of the empty folder.
      await replaceEmptyFolder(near, dir, last).catch(async (e: unknown) => {
        await fs.rmdir(dir).catch(() => undefined);
        throw e;
      });
    };
    await (input.commit ? input.commit(publish) : publish());
  } finally {
    await fs.rm(near, { recursive: true, force: true }).catch(() => undefined);
  }
  return { manifest, dir };
}

/**
 * The project's reviews folder, made when `make` says so; a link in its place (to somewhere outside the project) is
 * refused, so an edition is only ever written into the project itself.
 */
async function reviewsFolder(projectDir: string, make: boolean): Promise<string> {
  let at = projectDir;
  for (const part of REVIEWS_DIR.split('/')) {
    at = join(at, part);
    if (make)
      await fs.mkdir(at).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
    const st = await fs.lstat(at);
    if (!st.isDirectory()) throw new Error(`${REVIEWS_DIR} in the project is not a folder.`);
  }
  return at;
}

/** The largest manifest read: far more than an edition of the most pages and widths can need. */
const MAX_MANIFEST = 16 * 1024 * 1024;

/** The manifest of edition `id` in the reviews folder, read from its own folder and file (never through a link), if it is whole. */
async function readManifest(reviews: string, id: string): Promise<ReviewEditionManifest | null> {
  if (!isReviewEditionId(id)) return null;
  try {
    if (!(await fs.lstat(join(reviews, id))).isDirectory()) return null;
    const { handle, stat } = await openRegularFile(join(reviews, id, REVIEW_MANIFEST));
    try {
      const bytes = await readAtMost(handle, stat.size, MAX_MANIFEST);
      if (!bytes) return null;
      const m = JSON.parse(bytes.toString('utf8')) as unknown;
      return isManifest(m, id) ? m : null;
    } finally {
      await handle.close();
    }
  } catch {
    // A folder without a readable manifest is not an edition.
    return null;
  }
}

/** The project's review editions, newest first: each folder named as an edition is, with a manifest that names it. */
export async function listReviewEditions(projectDir: string): Promise<ReviewEditionManifest[]> {
  let reviews: string;
  try {
    reviews = await reviewsFolder(projectDir, false);
  } catch {
    return [];
  }
  const out: ReviewEditionManifest[] = [];
  for (const name of await fs.readdir(reviews).catch(() => [] as string[])) {
    const m = await readManifest(reviews, name);
    if (m) out.push(m);
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.editionId < b.editionId ? 1 : -1));
}

const REASONS: readonly string[] = [
  'navigation',
  'fonts',
  'assets',
  'too-tall',
  'timeout',
  'failed'
] satisfies readonly ReviewCaptureReason[];

/** Whether a manifest's round name and note are as an edition records them: checked and tidied, or absent. */
function isRoundWords(round: unknown, note: unknown): boolean {
  const words = reviewRoundWords(round, note);
  return !('error' in words) && words.round === round && words.note === note;
}

/** Whether `m` is a whole manifest of the edition `id`: every field there, each capture naming a picture in its folder. */
function isManifest(m: unknown, id: string): m is ReviewEditionManifest {
  const o = m as Partial<ReviewEditionManifest> | null;
  const text = (v: unknown) => typeof v === 'string';
  const hex = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  return (
    !!o &&
    typeof o === 'object' &&
    o.editionId === id &&
    text(o.createdAt) &&
    text(o.siteName) &&
    isRoundWords(o.round, o.note) &&
    typeof o.revision === 'number' &&
    text(o.basePath) &&
    hex(o.siteDigest) &&
    hex(o.contentDigest) &&
    Array.isArray(o.routes) &&
    o.routes.length > 0 &&
    o.routes.every((p) => text(p?.route) && text(p?.title) && (p.draft === undefined || p.draft === true)) &&
    Array.isArray(o.widths) &&
    o.widths.length > 0 &&
    o.widths.every((w) => text(w?.label) && Number.isInteger(w?.width) && w.width >= MIN_REVIEW_WIDTH && w.width <= MAX_REVIEW_WIDTH) &&
    Array.isArray(o.captures) &&
    o.captures.length === o.routes.length * o.widths.length &&
    o.captures.every(
      (c, i) => c?.route === o.routes![Math.floor(i / o.widths!.length)].route && c?.width === o.widths![i % o.widths!.length].width
    ) &&
    // Each picture its own file, as the writer names them: one file shown as two pictures would be checked once.
    new Set(o.captures.flatMap((c) => (c?.status === 'captured' ? [c.file] : []))).size ===
      o.captures.filter((c) => c?.status === 'captured').length &&
    // A picture's text is in the file named as the picture is, so it is as much its own as the picture.
    o.captures.every(
      (c) =>
        text(c?.route) &&
        typeof c?.width === 'number' &&
        (c.status === 'captured'
          ? text(c.file) &&
            /^images\/\d{3,}-\d+\.png$/.test(c.file) &&
            hex(c.sha256) &&
            Number.isInteger(c.height) &&
            c.height > 0 &&
            (c.copy === null ||
              (!!c.copy &&
                typeof c.copy === 'object' &&
                Object.keys(c.copy).length === 2 &&
                c.copy.file === c.file.replace(/^images\/(.*)\.png$/, 'text/$1.json') &&
                hex(c.copy.sha256)))
          : c?.status === 'unavailable' && REASONS.includes(c.reason) && text(c.detail))
    )
  );
}

/** The largest single picture read for a sheet: far past the tallest, widest page a capture keeps. */
const MAX_PICTURE = 256 * 1024 * 1024;
/** The largest file of a picture's text read: far past what the most blocks and characters of one take as JSON. */
const MAX_COPY_FILE = 8 * 1024 * 1024;

/** Said when an edition no longer holds what it was captured with: a picture changed, gone or a link, or its manifest edited. */
export const EDITION_CHANGED = 'That review edition has changed or lost pictures since it was captured. Capture the pages again.';

/** Thrown while a sheet is written, when a picture of its edition is not the one captured. */
export class ReviewEditionChanged extends Error {
  constructor() {
    super(EDITION_CHANGED);
  }
}

/** A captured picture of an edition. */
type Captured = Extract<ReviewCapture, { status: 'captured' }>;

/** An edition opened for its sheet: its manifest, and each captured picture, and its text, read when it is needed. */
export type OpenEdition =
  | {
      ok: true;
      manifest: ReviewEditionManifest;
      picture: (c: Captured) => Promise<Buffer>;
      copy: (c: Captured) => Promise<ReviewCopy | null>;
    }
  | { ok: false; message: string };

/** The manifest of the project's edition `id`, if it is whole: read without its pictures. */
export async function readReviewEdition(projectDir: string, id: string): Promise<ReviewEditionManifest | null> {
  try {
    return await readManifest(await reviewsFolder(projectDir, false), id);
  } catch {
    return null;
  }
}

/** A deleted edition's folder on its way out (removeReviewEdition). */
const DELETED = /^\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{8}\.[0-9a-f]{8}\.deleted$/;

/**
 * Remove what deleted editions left in the reviews folder, this one's and earlier ones'; true unless all of it is known
 * to be gone. The folders over each are looked at again before every try, so a removal is never led out of the project
 * through one swapped for a link.
 */
async function removeDeleted(projectDir: string): Promise<boolean> {
  let held = false;
  try {
    const reviews = await reviewsFolder(projectDir, false);
    for (const name of await fs.readdir(reviews)) {
      if (!DELETED.test(name)) continue;
      const left = join(reviews, name);
      // Tried a few times: Windows can hold a file a moment.
      for (let tries = 1; ; tries++) {
        await reviewsFolder(projectDir, false);
        try {
          if ((await fs.lstat(left)).isDirectory()) await fs.rm(left, { recursive: true, force: true });
          break;
        } catch {
          if (tries === 4) {
            held = true;
            break;
          }
          await new Promise((r) => setTimeout(r, tries * 100));
        }
      }
    }
  } catch {
    return true;
  }
  return held;
}

/**
 * Take edition `id` out of the project for good; null when the project lists no such edition. Its folder is first
 * moved, in one step, to a name no edition is read under, so it is never listed or saved half removed, and nothing is
 * moved once `stillOpen` says no. What cannot then be removed (a file Windows still holds) is left under that name,
 * said (`held`), and tried again with the next edition deleted. A link in an edition's place is not an edition, and
 * is never followed.
 */
export async function removeReviewEdition(
  projectDir: string,
  id: string,
  stillOpen: () => boolean = () => true
): Promise<{ held: boolean } | null> {
  let reviews: string;
  try {
    reviews = await reviewsFolder(projectDir, false);
  } catch {
    return null;
  }
  if (!(await readManifest(reviews, id))) return null;
  const going = join(reviews, `.${id}.${randomBytes(4).toString('hex')}.deleted`);
  await renameReplacing(join(reviews, id), going, {
    // Asked again before each try: Windows can hold the folder a moment, and meanwhile the project can close, or a
    // folder over the edition be swapped for a link out of the project.
    rename: async (from, to) => {
      await reviewsFolder(projectDir, false);
      if (!stillOpen()) throw new Error('The project was closed.');
      await fs.rename(from, to);
    }
  });
  return { held: await removeDeleted(projectDir) };
}

/**
 * Edition `id` of the project opened for its offline sheet (#1134): its manifest, which must still match its own
 * content digest, and a reader for each picture it captured, one at a time so an edition of any size is written
 * without holding it all. Each picture is read from a regular file in the edition's own images folder, never through
 * a link, and must match the digest the manifest records for it, or the reader throws ReviewEditionChanged: an
 * edition changed since it was made is never put in front of a client as the one they were shown.
 */
export async function openReviewEdition(projectDir: string, id: string): Promise<OpenEdition> {
  const gone: OpenEdition = { ok: false, message: 'That review edition is no longer in this project.' };
  let reviews: string;
  try {
    reviews = await reviewsFolder(projectDir, false);
  } catch {
    return gone;
  }
  const manifest = await readManifest(reviews, id);
  if (!manifest) return gone;
  const changed: OpenEdition = { ok: false, message: EDITION_CHANGED };
  if (sha256(reviewDigestInput(manifest)) !== manifest.contentDigest) return changed;
  const images = join(reviews, id, 'images');
  const st = await fs.lstat(images).catch(() => null);
  if (manifest.captures.some((c) => c.status === 'captured') && !st?.isDirectory()) return changed;
  const texts = await fs.lstat(join(reviews, id, 'text')).catch(() => null);
  if (manifest.captures.some((c) => c.status === 'captured' && c.copy) && !texts?.isDirectory()) return changed;
  /** A file of the edition's own (never through a link) whose bytes are those the manifest records. */
  const read = async (file: string, digest: string, max: number): Promise<Buffer> => {
    let bytes: Buffer | null;
    try {
      const { handle, stat } = await openRegularFile(join(reviews, id, ...file.split('/')));
      try {
        bytes = await readAtMost(handle, stat.size, max);
      } finally {
        await handle.close();
      }
    } catch {
      throw new ReviewEditionChanged();
    }
    if (!bytes || sha256(bytes) !== digest) throw new ReviewEditionChanged();
    return bytes;
  };
  const picture = (c: Captured) => read(c.file, c.sha256, MAX_PICTURE);
  const copy = async (c: Captured): Promise<ReviewCopy | null> => {
    if (!c.copy) return null;
    const bytes = await read(c.copy.file, c.copy.sha256, MAX_COPY_FILE);
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new ReviewEditionChanged();
    }
    if (!isReviewCopy(parsed)) throw new ReviewEditionChanged();
    return parsed;
  };
  return { ok: true, manifest, picture, copy };
}
