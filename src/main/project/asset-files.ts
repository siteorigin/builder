/**
 * Library images, documents, videos, recordings and fonts whose files are no longer in the project folder (moved, deleted or never copied
 * along). The library entry and every use of it stay as they are, so the author can locate the file or choose another.
 */
import { constants, promises as fs, type BigIntStats } from 'node:fs';
import { basename, join } from 'node:path';
import type { Diagnostic, MissingAssetFiles, OriginalProblem } from '@shared/api';
import type { AssetRecord, ProjectState } from '@shared/types';
import { assetUsages } from '@pipeline/apply';
import { DOCUMENT_EXTENSIONS } from '@shared/document-files';
import { VIDEO_EXTENSIONS } from '@shared/video-files';
import { AUDIO_EXTENSIONS } from '@shared/audio-files';
import { copyMime } from '@shared/picture-formats';
import { sha } from './fsutil';
import { heifHasImageData, imageProblem } from './media';

/** A picture or font as the asset importer names it in static/assets/: a slug, eight hash characters, `-480w` for a responsive copy. */
export const IMPORTED_MEDIA_FILE = /^[a-z0-9][a-z0-9-]*-[a-f0-9]{8}(-\d+w)?\.(jpg|png|webp|gif|avif|svg|woff2?)$/;
/**
 * A document, a video or a recording as the asset importer names it: a slug and the first eight characters of the
 * SHA-256 of its bytes, which it keeps as they are.
 */
export const IMPORTED_WHOLE_FILE = new RegExp(
  `^[a-z0-9][a-z0-9-]*-[a-f0-9]{8}\\.(${[...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS].join('|')})$`
);

/**
 * What each library image, document, video or font is missing: its original, and which of the smaller copies it lists (only
 * an image has any) need making again, because they are gone or because they are there but damaged (#1459), which
 * `damaged` names of them.
 */
export async function findMissingAssetFiles(projectDir: string, assets: Record<string, AssetRecord>): Promise<MissingAssetFiles[]> {
  // Two images may list the same file: each path is looked at once.
  const seen = new Map<string, Promise<boolean>>();
  const present = (rel: string) => {
    let p = seen.get(rel);
    if (!p) {
      // Only a real file counts, as only real files are exported. A file that cannot be looked at is not
      // reported missing: it may well be there.
      p = fs.lstat(join(projectDir, rel)).then(
        (s) => s.isFile(),
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT' && e.code !== 'ENOTDIR'
      );
      seen.set(rel, p);
    }
    return p;
  };
  const broken = new Map<string, Promise<boolean>>();
  const damaged = (rel: string) => {
    let p = broken.get(rel);
    if (!p) broken.set(rel, (p = damagedCopy(join(projectDir, rel))));
    return p;
  };
  const out: MissingAssetFiles[] = [];
  for (const a of Object.values(assets)) {
    if (
      (a?.kind !== 'image' && a?.kind !== 'document' && a?.kind !== 'video' && a?.kind !== 'audio' && a?.kind !== 'font') ||
      typeof a.file !== 'string'
    )
      continue;
    const original = !(await present(a.file));
    // An image's original that is there is held to the picture recorded (#6386): its smaller copies would go on showing
    // that picture while the website is built from whatever the original now holds.
    const problem = !original && a.kind === 'image' ? await originalProblem(join(projectDir, a.file), a) : null;
    const variants: string[] = [];
    const hurt: string[] = [];
    // A font has no smaller copies: one listed (assets.json edited by hand) is nothing a font could be missing.
    if (a.kind !== 'font')
      for (const v of a.variants ?? []) {
        if (typeof v?.file !== 'string') continue;
        if (!(await present(v.file))) variants.push(v.file);
        // Only a picture's copies are pictures: a copy listed on a document (assets.json edited by hand) is not judged.
        else if (a.kind === 'image' && (await damaged(v.file))) (variants.push(v.file), hurt.push(v.file));
      }
    if (original || problem || variants.length)
      out.push({ assetId: a.id, original, variants, damaged: hurt, ...(problem ? { originalProblem: problem } : {}) });
  }
  return out;
}

/** What damagedCopy found of each file, by its path and what lstat says of it: a file that changes is looked at again. */
const copyVerdicts = new Map<string, boolean>();
const COPY_VERDICTS = 20_000;
/** Copies are web-sized: a file this large is not read whole to be judged. */
const COPY_READ_LIMIT = 64 * 1024 * 1024;
/**
 * What originalProblem found of each original, by its path, what its handle's stat says of it and the record it was held
 * to: a file that changes, or a record that names other bytes, is looked at again.
 */
const originalVerdicts = new Map<string, OriginalProblem | null>();
const ORIGINAL_VERDICTS = 20_000;
/** Past the importer's limits: an original this large is not read whole to be judged. */
const ORIGINAL_READ_LIMIT = 64 * 1024 * 1024;

/** A key for what a file at `path` holds, which changes with any write to it. */
const stampOf = (path: string, st: BigIntStats) => `${path}\0${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;

/**
 * Read the regular file at `path` through one handle, never through a link, and judge its bytes: exactly the size the
 * handle said, so a file that grows meanwhile is judged by what it held then. `judge` sees them with the handle's stat as
 * a key that changes with any write to the file; `fallback` is the answer for a file that is no regular file at most
 * `limit` long, or cannot be read.
 */
async function judgeFile<T>(
  path: string,
  limit: number,
  fallback: T,
  judge: (key: string, read: () => Promise<Buffer | null>) => Promise<T>
): Promise<T> {
  // One handle, never through a link, for both what the file is and what it holds: a file put in its place meanwhile is
  // judged as itself.
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null);
  if (!handle) return fallback;
  try {
    const st = await handle.stat({ bigint: true });
    if (!st.isFile() || st.size > BigInt(limit)) return fallback;
    const key = stampOf(path, st);
    return await judge(key, async () => {
      const size = Number(st.size);
      const buf = Buffer.alloc(size);
      for (let got = 0; got < size;) {
        const { bytesRead } = await handle.read(buf, got, size - got, got);
        if (!bytesRead) return null;
        got += bytesRead;
      }
      return buf;
    });
  } catch {
    return fallback;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Keep `verdict` under `key` in `cache`, letting the oldest go past `max`. */
function remember<T>(cache: Map<string, T>, max: number, key: string, verdict: T): T {
  if (cache.size >= max) cache.delete(cache.keys().next().value!);
  cache.set(key, verdict);
  return verdict;
}

/** Whether `buf` cannot be shown as a picture in `mime`: not whole in its format, or (an AVIF) cut short before its image data. */
const notAPicture = (buf: Buffer, mime: string) =>
  imageProblem(buf, mime) !== null ||
  (mime === 'image/avif' && !heifHasImageData(buf)) ||
  (mime === 'image/svg+xml' && !/<\/svg\s*>|<svg\b[^>]*\/>/i.test(buf.toString('latin1')));

/** Whether an SVG is the one `hash` names but for its line endings, which Git can change when it checks text out. */
function sameLines(buf: Buffer, hash: string): boolean {
  const lf = buf.toString('latin1').replace(/\r\n/g, '\n');
  // The importer ends a file with a line feed, whatever its other lines end with.
  return [lf, lf.replace(/\n/g, '\r\n'), lf.replace(/\n(?!$)/g, '\r\n')].some((text) => sha(Buffer.from(text, 'latin1')) === hash);
}

/**
 * How a library image's original that is in the project folder differs from the picture its record names (#6386), or
 * null when it holds exactly the recorded bytes: `damaged` when it is not a whole picture in the record's format
 * (emptied, cut short, or overwritten in place), `changed` when it is another picture. Its size is compared first, so
 * only an original as large as the record says is hashed. A file that is not a plain file, or cannot be read, is not
 * judged, as a copy that cannot be is not called damaged; nor is one past ORIGINAL_READ_LIMIT that has the recorded size.
 */
export async function originalProblem(path: string, record: Pick<AssetRecord, 'mime' | 'bytes' | 'hash'>): Promise<OriginalProblem | null> {
  // A record naming no SHA-256 (assets.json edited by hand) gives nothing to hold the file to.
  if (!/^[a-f0-9]{64}$/.test(String(record.hash)) || typeof record.bytes !== 'number' || typeof record.mime !== 'string') return null;
  const held = `${record.bytes}:${record.hash}:${record.mime}`;
  // Looked at before it is opened, so one already judged is not opened again.
  const st = await fs.lstat(path, { bigint: true }).catch(() => null);
  if (!st?.isFile()) return null;
  // An original larger than can be read is judged by its size alone: another size is another file.
  if (st.size > BigInt(ORIGINAL_READ_LIMIT)) return st.size === BigInt(record.bytes) ? null : 'changed';
  const judged = originalVerdicts.get(`${stampOf(path, st)}\0${held}`);
  if (judged !== undefined) return judged;
  return judgeFile<OriginalProblem | null>(path, ORIGINAL_READ_LIMIT, null, async (stamp, read) => {
    const key = `${stamp}\0${held}`;
    const known = originalVerdicts.get(key);
    if (known !== undefined) return known;
    const buf = await read();
    if (!buf) return null;
    const verdict: OriginalProblem | null =
      (buf.length === record.bytes && sha(buf) === record.hash) || (record.mime === 'image/svg+xml' && sameLines(buf, record.hash))
        ? null
        : notAPicture(buf, record.mime)
          ? 'damaged'
          : 'changed';
    return remember(originalVerdicts, ORIGINAL_VERDICTS, key, verdict);
  });
}

/**
 * Whether a smaller copy that is in the project folder cannot be shown: its bytes are not a whole picture in the format
 * its name says (imageProblem), as when it was cut short or replaced. Only formats copies are made in are judged, since
 * only those can be made again; a file that is not a plain file, or cannot be read, is not called damaged.
 */
export async function damagedCopy(path: string): Promise<boolean> {
  const mime = copyMime(path);
  if (!mime) return false;
  return judgeFile(path, COPY_READ_LIMIT, false, async (key, read) => {
    const known = copyVerdicts.get(key);
    if (known !== undefined) return known;
    const buf = await read();
    if (!buf) return false;
    // A copy cut short just before its image data is still whole box by box.
    return remember(copyVerdicts, COPY_VERDICTS, key, notAPicture(buf, mime));
  });
}

const copies = (n: number) => (n === 1 ? 'a smaller copy' : `${n} smaller copies`);

/** "its original file and 2 smaller copies", "a smaller copy". */
export function missingParts(m: Pick<MissingAssetFiles, 'original' | 'variants'>): string {
  if (m.original) return m.variants.length ? `its original file and ${copies(m.variants.length)}` : 'its original file';
  return copies(m.variants.length);
}

/**
 * What a library file is missing, as a sentence says it: missingParts, or for a font its file by name
 * ("its font file (lora-1a2b3c4d.woff2)"), since one family can have several faces whose names differ little.
 */
export function missingFiles(a: AssetRecord | undefined, m: Pick<MissingAssetFiles, 'original' | 'variants'>): string {
  if (a?.kind === 'font' && m.original && typeof a.file === 'string') return `its font file (${a.file.split('/').pop()})`;
  return missingParts(m);
}

/**
 * What is wrong with a library file's files, as a sentence says it after its name: "is missing its original file", "has
 * a damaged smaller copy (photo-1a2b3c4d-480w.avif)", "is missing a smaller copy and has 2 damaged smaller copies (…)",
 * "has a changed original file (photo-1a2b3c4d.jpg)".
 */
export function fileTrouble(
  a: AssetRecord | undefined,
  m: Pick<MissingAssetFiles, 'original' | 'variants' | 'damaged' | 'originalProblem'>
): string {
  const absent = m.variants.filter((v) => !m.damaged.includes(v));
  const parts: string[] = [];
  if (m.originalProblem && !m.original && typeof a?.file === 'string')
    parts.push(`has a ${m.originalProblem} original file (${basename(a.file)})`);
  if (m.original || absent.length) parts.push(`is missing ${missingFiles(a, { original: m.original, variants: absent })}`);
  if (m.damaged.length)
    parts.push(
      `has ${m.damaged.length === 1 ? 'a damaged smaller copy' : `${m.damaged.length} damaged smaller copies`} (${m.damaged.map((f) => basename(f)).join(', ')})`
    );
  return parts.join(' and ');
}

/**
 * How to settle an image's original that is there but not the picture recorded (#6386), for Project health: while smaller
 * copies of it are whole, they still show the recorded picture, which the website would not be built from.
 */
function originalFix(a: AssetRecord, m: Pick<MissingAssetFiles, 'variants' | 'originalProblem'>): string {
  const shown = (a.variants?.length ?? 0) > m.variants.length;
  if (!shown) return 'Locate the original or choose another picture in Assets.';
  return m.originalProblem === 'changed'
    ? 'Its smaller copies still show the picture it was added as. Locate that picture or choose another in Assets.'
    : 'Its smaller copies still show, but the website is built from the original. Locate the original or choose another picture in Assets.';
}

/** A library file's name, or what it is when it has none. */
export function libraryName(a: AssetRecord | undefined): string {
  return (
    (typeof a?.name === 'string' && a.name.trim()) ||
    (a?.kind === 'document'
      ? 'A document'
      : a?.kind === 'video'
        ? 'A video'
        : a?.kind === 'audio'
          ? 'A recording'
          : a?.kind === 'font'
            ? 'A font'
            : 'An image')
  );
}

/**
 * One Project health entry per image, document, video or font with missing or damaged files, naming it. One the site uses (for a font,
 * a style or code that names its family) is a problem, one it does not use a warning. The message never mentions the
 * uses themselves, so it reads the same while they change.
 */
export function missingFileDiagnostics(
  state: ProjectState,
  missing: MissingAssetFiles[],
  usages: () => Record<string, number> = () => assetUsages(state)
): Diagnostic[] {
  if (!missing.length) return [];
  const used = usages();
  const out: Diagnostic[] = [];
  for (const m of missing) {
    const a = state.assets.assets[m.assetId];
    if (!a) continue;
    const fix =
      a.kind === 'document'
        ? 'Locate its file in Assets, or link to something else.'
        : a.kind === 'video'
          ? 'Locate its file in Assets, or choose another video where it is used.'
          : a.kind === 'audio'
            ? 'Locate its file in Assets, or choose another recording where it is used.'
            : a.kind === 'font'
              ? 'Locate the file in Assets, or remove the font.'
              : m.original
                ? 'Locate the file or choose another image in Assets.'
                : m.originalProblem
                  ? originalFix(a, m)
                  : 'Make the copies again in Assets.';
    out.push({
      severity: used[a.id] ? 'error' : 'warning',
      code: 'ASSET_FILE_MISSING',
      message: `${libraryName(a)} ${fileTrouble(a, m)} in the project folder. ${fix}`,
      owner: { kind: 'asset', id: a.id }
    });
  }
  return out;
}

/**
 * The eight hash characters an imported file is named by. An original and all its responsive copies share them, and
 * any address built from the file's parts still holds them, so a file counts as named wherever they appear.
 */
export const ASSET_TOKEN_RE = /-([a-f0-9]{8})(?:-\d+w)?\.[a-z0-9]+$/;
export const assetToken = (name: string) => name.match(ASSET_TOKEN_RE)?.[1] ?? name;

/** The project files (static/assets/…) an assets document lists, with their responsive copies. */
export function libraryFiles(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    const doc = JSON.parse(text) as ProjectState['assets'];
    // A cropped or turned picture's source (#1932) is the library's too: the edit is changed or undone from it.
    return Object.values(doc.assets ?? {})
      .flatMap((a) => [a?.file, ...(a?.variants ?? []).map((v) => v?.file), a?.edit?.source?.file])
      .filter((f): f is string => typeof f === 'string');
  } catch {
    return [];
  }
}

/**
 * The asset document as a search for imported files reads it (#2280): without each cropped or turned picture's source
 * (#1932), whose eight hash characters are also those of the copies made of it before it was edited, which are no
 * one's, as an export finds them (leaveOutRetiredAssets). `sources` are those sources' own files, lowercased, so each is
 * still found by its whole name. Null for a document that can't be read as one.
 */
export function assetSearchText(text: string): { text: string; sources: Set<string> } | null {
  let doc: { assets?: Record<string, { edit?: { source?: { file?: unknown } } } | null> } | null;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' || !doc.assets || typeof doc.assets !== 'object') return null;
  const sources = new Set<string>();
  // Built as own properties, so a record under any id (`__proto__` too) is still searched.
  const assets = Object.fromEntries(
    Object.entries(doc.assets).map(([id, a]) => {
      // The author's group names (#4223) are words, never a file's: one spelled like a file name doesn't keep it.
      const own = a && typeof a === 'object' && 'groups' in a ? { ...a, groups: undefined } : a;
      const file = own?.edit?.source?.file;
      if (typeof file !== 'string') return [id, own];
      sources.add(file.toLowerCase());
      return [id, { ...own, edit: { ...own!.edit, source: undefined } }];
    })
  );
  return { text: JSON.stringify({ ...doc, assets }), sources };
}
