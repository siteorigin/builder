/**
 * The checks of a theme release that need no more than its folder (loader.ts loadPackDir): reading `pack.json` and its
 * signature, and the size, hash and type of every file it lists. They run on the app's task threads
 * (thread-tasks/pack-manifest.ts, thread-tasks/pack-files.ts), so this module imports nothing of the main process's
 * own state: no Electron, no trace, no loader. Each check answers a problem as a value, never by throwing: a task
 * thread hands back only what a task returns.
 */
import { createHash } from 'node:crypto';
import { promises as fs, lstatSync, type Stats } from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import { isAbsolute, join, relative, sep } from 'node:path';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT, PACK_MANIFEST } from '@catalogue/pack';
import { readRegularBytes, readRegularBytesSync } from '../regular-file';
import { PACK_SIGNATURE, checkPackSignature } from './signing';

/** Why a release is refused (a Refused in loader.ts), or what else stopped a check ("It could not be read: …"). */
export type PackProblem = { refusal: string } | { error: string };

/** The most of pack.json a task reads and builds, checked before its JSON is parsed. */
export interface ManifestLimits {
  bytes: number;
  /** Nesting of objects and arrays. */
  depth: number;
  /** Structural marks outside strings: every `{`, `[`, `,` and `:`, so every value, key and container. */
  marks: number;
}

export interface ManifestInput {
  dir: string;
  /** A person's own release: its signature (pack.sig), if it has one, is checked, and a bad one refuses it. */
  user: boolean;
  /**
   * A release committed to this repository (#5459): its signature, if it has one, is checked too, so a project made with
   * the release SiteOrigin signed records it as the catalogue's copy would be recorded. A bad one never refuses it (the
   * app's own release needs none): it loads unsigned, and the committed releases' own check names it
   * (scripts/packs/locked-releases.ts committedReleaseProblems).
   */
  bundled?: boolean;
  /** The keys a signature may be made with, by key ID, as PEM (signing.ts trustedPackKeys). */
  keys: Readonly<Record<string, string>>;
  limits: ManifestLimits;
}

export type ManifestResult = (
  | {
      /** pack.json as parsed, its definitions exactly as stored. */
      manifest: unknown;
      signed: boolean;
      /** SHA-256 of pack.json's bytes: the release's digest. */
      digest: string;
      bytes: number;
    }
  | PackProblem
) & { reads: number };

/** A path that is a real folder or file, never a link to somewhere else: its stat, or why it is not one. */
export async function plainPath(abs: string, kind: 'dir' | 'file'): Promise<Stats | string> {
  let st: Stats;
  try {
    st = isMainThread ? await fs.lstat(abs) : lstatSync(abs);
  } catch {
    return `${abs} is missing.`;
  }
  if (st.isSymbolicLink()) return `${abs} is a link, which packs may not contain.`;
  if (kind === 'dir' ? !st.isDirectory() : !st.isFile()) return `${abs} is not a ${kind === 'dir' ? 'folder' : 'file'}.`;
  return st;
}

/**
 * What in `bytes` (JSON) goes past `limits`, as the end of a sentence about pack.json; null when nothing does. Parsing
 * builds every value at once, in a thread whose memory is capped, and running out of it there ends the whole app,
 * not the thread: so the values are counted first, in one pass that tells a string's quotes and escapes apart.
 */
export function jsonShapeProblem(bytes: Uint8Array, limits: Pick<ManifestLimits, 'depth' | 'marks'>): string | null {
  let depth = 0;
  let marks = 0;
  let inString = false;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (inString) {
      // A backslash escapes the next byte; a quote or backslash never occurs inside a UTF-8 sequence.
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x7b || c === 0x5b) {
      if (++depth > limits.depth) return `nests objects and lists more than ${limits.depth} deep.`;
      if (++marks > limits.marks) return `holds more than ${limits.marks.toLocaleString('en')} values.`;
    } else if (c === 0x7d || c === 0x5d) depth--;
    else if ((c === 0x2c || c === 0x3a) && ++marks > limits.marks) return `holds more than ${limits.marks.toLocaleString('en')} values.`;
  }
  return null;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * Read and check a release's pack.json, in the order loadPackDir has always checked it: read whole within the limit,
 * its shape counted, parsed, its format, its schema, its document schema version, the folder it is in, and for a
 * person's own release its signature, over the very bytes that were parsed.
 */
export async function readPackManifest({ dir, user, bundled, keys, limits }: ManifestInput): Promise<ManifestResult> {
  let reads = 0;
  const refuse = (refusal: string) => ({ refusal, reads });
  let raw: Buffer;
  try {
    raw = await readRegularBytes(join(dir, PACK_MANIFEST), limits.bytes);
    reads++;
  } catch (e) {
    return refuse(`${PACK_MANIFEST} could not be read: ${(e as Error).message}`);
  }
  const shape = jsonShapeProblem(raw, limits);
  if (shape) return refuse(`${PACK_MANIFEST} ${shape}`);
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    return refuse(`${PACK_MANIFEST} is not valid JSON: ${(e as Error).message}`);
  }
  if (json && typeof json === 'object' && 'format' in json && (json as { format: unknown }).format !== PACK_FORMAT)
    return refuse(`The pack is in release format ${String((json as { format: unknown }).format)}; this app reads format ${PACK_FORMAT}.`);
  // Only the thread reading pack.json needs this schema. The main process and the other threads which just
  // hash files share this module, and should not construct the schema for every worker on every launch.
  const { manifestSchema } = await import('./manifest-schema');
  const parsed = manifestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return refuse(`${PACK_MANIFEST} is malformed at ${issue.path.join('.') || 'the top level'}: ${issue.message}`);
  }
  // The checked shape is the manifest as written: its definitions are kept as stored, byte for byte.
  const m = json as { schemaVersion: number; id: string };
  if (m.schemaVersion !== SCHEMA_VERSION)
    return refuse(`The pack is written for document schema ${m.schemaVersion}; this app reads ${SCHEMA_VERSION}.`);
  const folder = dir.split(sep).pop();
  if (folder !== m.id) return refuse(`The folder is named "${folder}" but holds the pack "${m.id}". Name the folder after the pack.`);
  // An installed release may be signed (pack.sig): a bad or untrusted signature refuses it outright, never loads it as
  // unsigned. A bundled release is the app's own and needs none: one SiteOrigin signed is known as signed (#5459), and
  // any other loads unsigned. A development one is trusted by the launch.
  let signed = false;
  if (user || bundled) {
    const sigPath = join(dir, PACK_SIGNATURE);
    const sigStat = await fs.lstat(sigPath).catch(() => null);
    if (sigStat) {
      if (!sigStat.isFile() || sigStat.size > 4096) {
        if (user) return refuse(`${PACK_SIGNATURE} is not a signature file.`);
      } else {
        let sigText: string | undefined;
        try {
          sigText = (await readRegularBytes(sigPath, 4096)).toString('utf8');
          reads++;
        } catch (e) {
          if (user) return { error: (e as Error).message, reads };
        }
        const checked = sigText === undefined ? undefined : checkPackSignature(raw, sigText, keys);
        if (user && checked && !checked.ok) return refuse(checked.reason);
        signed = checked?.ok === true;
      }
    }
  }
  return { manifest: json, signed, digest: sha256(raw), bytes: raw.length, reads };
}

/** A file a release lists, as its manifest lists it. */
export interface ListedFile {
  rel: string;
  size: number;
  sha256: string;
  /** For a picture the manifest gives a size (a site kit's cover), its width and height in pixels. */
  pixels?: { width: number; height: number };
}

export interface FilesInput {
  dir: string;
  files: ListedFile[];
}

export interface FilesResult {
  /** The first of `files` that failed its checks, by its place in them, and why; absent when every one passed. */
  failure?: PackProblem & { at: number };
  /** What was read and hashed, for the main process's trace. */
  reads: number;
  hashed: number;
  hashedBytes: number;
}

/**
 * The width and height a WebP file says its picture is (its VP8, VP8L or extended VP8X header), or null when it says
 * none that can be read.
 */
export function webpPixels(b: Buffer): { width: number; height: number } | null {
  const chunk = b.length >= 20 ? b.subarray(12, 16).toString('latin1') : '';
  // The bytes of its first chunk that say the picture's size, inside the chunk, and the whole chunk (padded to an even
  // length) inside the file: a picture cut short says no size.
  const need = chunk === 'VP8L' ? 5 : chunk === 'VP8 ' || chunk === 'VP8X' ? 10 : 0;
  const size = need ? b.readUInt32LE(16) : 0;
  if (!need || size < need || b.length < 20 + size + (size & 1)) return null;
  // A lossy picture: a key frame (its frame tag's first bit clear), its start code, then two 14-bit sizes.
  if (chunk === 'VP8 ' && !(b[20] & 1) && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  // A lossless one: its signature byte, then each size less one in 14 bits, and a version that is always 0.
  if (chunk === 'VP8L' && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21);
    if (bits >>> 29) return null;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  // An extended one: the canvas, each size less one in 24 bits.
  if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return null;
}

/** Is this a whole WOFF2 font or WebP image: its signature, and the length its header gives as the file's own? */
const isWoff2 = (b: Buffer) => b.length >= 48 && b.subarray(0, 4).toString('latin1') === 'wOF2' && b.readUInt32BE(8) === b.length;
const isWebp = (b: Buffer) =>
  b.length >= 20 &&
  b.subarray(0, 4).toString('latin1') === 'RIFF' &&
  b.subarray(8, 12).toString('latin1') === 'WEBP' &&
  b.readUInt32LE(4) + 8 === b.length;

/** How many of a batch's files are checked at once: enough to keep the disk busy while each is hashed. */
const FILES_AT_ONCE = 4;

/**
 * Check that each file is the one listed, a few at a time, and give the first in their order that is not: a real file
 * inside the pack (its top folder and the file itself no links), the size and SHA-256 the manifest lists, and the
 * type its name says. A file's declared size has already been held to the pack's limits (loader.ts loadPackDir).
 */
export async function checkPackFiles({ dir, files }: FilesInput): Promise<FilesResult> {
  const done: FilesResult = { reads: 0, hashed: 0, hashedBytes: 0 };
  /** Why the file is not the one listed, or null when it is. */
  const check = async ({ rel, size, sha256: hash, pixels }: ListedFile): Promise<string | null> => {
    const [sub] = rel.split('/');
    const top = await plainPath(join(dir, sub), 'dir');
    if (typeof top === 'string') return top;
    const abs = join(dir, ...rel.split('/'));
    const inside = relative(dir, abs);
    if (inside.startsWith('..') || isAbsolute(inside)) return `${rel} is outside the pack.`;
    const fst = await plainPath(abs, 'file');
    if (typeof fst === 'string') return fst;
    if (fst.size !== size)
      return `${rel} is ${fst.size} bytes, but the pack lists ${size}. The pack is damaged or was changed after it was built.`;
    let bytes: Buffer;
    try {
      // The desktop can also check a pack here before its task pool is set up.
      bytes = isMainThread ? await readRegularBytes(abs, size) : readRegularBytesSync(abs, size);
      done.reads++;
    } catch (e) {
      return `${rel} could not be read: ${(e as Error).message}`;
    }
    if (bytes.length !== size)
      return `${rel} is ${bytes.length} bytes, but the pack lists ${size}. The pack is damaged or was changed after it was built.`;
    done.hashed++;
    done.hashedBytes += bytes.length;
    if (sha256(bytes) !== hash)
      return `${rel} does not match the hash the pack lists. The pack is damaged or was changed after it was built.`;
    if (rel.endsWith('.woff2') && !isWoff2(bytes)) return `${rel} is not a WOFF2 font.`;
    if (rel.endsWith('.webp') && !isWebp(bytes)) return `${rel} is not a WebP image.`;
    if (pixels) {
      const got = webpPixels(bytes);
      if (!got || got.width !== pixels.width || got.height !== pixels.height)
        return `${rel} is ${got ? `${got.width}×${got.height}` : 'a picture of a size it does not say'}, but the pack lists ${pixels.width}×${pixels.height}.`;
    }
    return null;
  };
  for (let start = 0; start < files.length; start += FILES_AT_ONCE) {
    // Every file of the group settles, one that throws as well, so the first in order decides, as one at a time would.
    const problems = await Promise.all(
      files.slice(start, start + FILES_AT_ONCE).map((f) =>
        check(f).then(
          (refusal): PackProblem | null => (refusal === null ? null : { refusal }),
          (e: unknown): PackProblem => ({ error: (e as Error).message })
        )
      )
    );
    const i = problems.findIndex((p) => p !== null);
    if (i >= 0) return { ...done, failure: { at: start + i, ...problems[i]! } };
  }
  return done;
}
