/**
 * What a kept picture of a project's page was rendered from (#1766), so it is never shown for anything else: every file
 * the preview reads from the project (its documents in siteorigin/, its own and generated code in src/, its public
 * files in static/, and every file at its top: the manifest, the package, the build's configuration and anything code
 * may import from there), each by its SHA-256 and the stat it was read under, and the build of the app with the theme
 * packs it has, which make the page from them. A project with a folder of its own anywhere else at its top, which its
 * code could import from, is not pictured: its files could change the page unseen.
 *
 * Checking it costs a look at each file: one whose stat is the one it was read under, and could then stand for its
 * bytes (statTrusted), is unchanged. Any other is read again, up to a limit, and compared by its hash: a file
 * changed and put back as it was makes the same page. A file added, removed or changed means the project changed
 * outside the app (an edit, a pull, a restored version), and so does a new build or a theme pack added or updated.
 */
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { inBatches, isPlainFile, projectInventory, type ExportHashes } from './export';
import { eachAtMost } from './project/fsutil';
import { hashFileAt, lookAt, readFileAt, sameStamp, stampOf, statTrusted } from './project/stable-read';
import { VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { CUSTOM_SOURCE_RE, isCanonicalPath } from './project/documents';

/** One file the page was rendered from: the stat it was read under (null: none could be relied on), and its hash. */
export interface KeptInput {
  stamp: string | null;
  /** The SHA-256 of its bytes, or '-' for a file at the project's top that was not there. */
  hash: string;
  /** Whether `stamp` could stand for its bytes when it was read. */
  trusted: boolean;
}

/** The files a page was rendered from, by project path with forward slashes. */
export type KeptInputs = Record<string, KeptInput>;

/** The files at a project's top the preview reads besides its folders: the manifest, the package and its lock, and the build's configuration. */
export const KEPT_ROOT_FILES = [
  'siteorigin.project.json',
  'package.json',
  'package-lock.json',
  'vite.config.js',
  'vite.config.ts',
  'svelte.config.js',
  'jsconfig.json',
  'tsconfig.json',
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local'
] as const;

/** The folders the preview reads the project from, as the export's fingerprint walks them (projectInventory). */
const KEPT_FOLDERS = ['src', 'static', 'siteorigin'] as const;
/**
 * What else may be at a project's top without changing its pages: its tools, the app's own folder, the dev server's
 * and builds' output, version control's and editors' folders, and the files a file browser leaves.
 */
const OUTSIDE = new Set([
  'node_modules',
  '.siteorigin',
  '.svelte-kit',
  '.git',
  '.github',
  '.vercel',
  '.netlify',
  '.wrangler',
  'build',
  '.tmp',
  '.vscode',
  '.idea',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini'
]);

/** The files and folders the page may be made from, or null for a folder the inventory does not cover. */
async function projectTop(dir: string) {
  const folders: string[] = [];
  const files: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (OUTSIDE.has(e.name)) continue;
    if ((KEPT_FOLDERS as readonly string[]).includes(e.name)) {
      if (!e.isDirectory()) return null;
      folders.push(e.name);
      continue;
    }
    if (!e.isFile()) return null;
    files.push(e.name);
  }
  return { files: files.sort(), folders };
}

/**
 * Check every route while the project opens. Visiting hundreds of sibling folders in series can miss the first
 * snapshot, which never waits for a picture. As with the stats below, bound the reads sharing the file pool.
 */
async function pageFiles(dir: string): Promise<Set<string> | null> {
  const top = await projectTop(dir);
  if (!top) return null;
  const listed = new Set(top.files);
  let folders = top.folders;
  while (folders.length) {
    const next: string[] = [];
    await eachAtMost(32, folders, async (folder) => {
      for (const entry of await fs.readdir(join(dir, folder), { withFileTypes: true })) {
        const rel = `${folder}/${entry.name}`;
        if (entry.isDirectory()) next.push(rel);
        else if (entry.isFile()) {
          if (!rel.endsWith('.tmp')) listed.add(rel);
        } else throw new Error(`Cannot verify a kept page with an unlisted entry at ${rel}.`);
      }
    });
    folders = next;
  }
  return listed;
}

/** At most this much is read again to check a kept picture as a project opens; a project changed more than that is not shown it. */
export const KEPT_REREAD_BYTES = 4 * 1024 * 1024;

/**
 * The files the preview reads from the project at `dir`, as they are now. With `cache`, a file unchanged since an
 * earlier pass is not read again (projectInventory).
 */
export async function takeInputs(
  dir: string,
  opts: { cache?: ExportHashes; settleMs: number }
): Promise<{ fingerprint: string; inputs: KeptInputs } | null> {
  const top = await projectTop(dir).catch(() => null);
  if (!top) return null;
  // Always with a cache: without one the inventory keeps no stats, and every file would be read again at the next open.
  const roots = [...new Set([...KEPT_ROOT_FILES, ...top.files])];
  const inv = await projectInventory(dir, { cache: opts.cache ?? new Map(), settleMs: opts.settleMs, roots });
  const inputs: KeptInputs = {};
  for (const [rel, hash] of inv.hashes) {
    const seen = inv.stamps.get(rel);
    inputs[rel] = { stamp: seen?.stamp ?? null, hash, trusted: !!seen?.trusted };
  }
  // The inventory reads vercel.json whole, with no stat: it is given the stat it was read under, where that stays.
  const vercel = inputs[VERCEL_CONFIG_FILE];
  if (vercel) {
    const started = Date.now();
    const st = await lookAt(join(dir, VERCEL_CONFIG_FILE));
    const read = typeof st === 'string' ? null : await hashFileAt(join(dir, VERCEL_CONFIG_FILE), () => undefined);
    const after = await lookAt(join(dir, VERCEL_CONFIG_FILE));
    if (
      typeof st !== 'string' &&
      read &&
      typeof read !== 'string' &&
      read.hash === vercel.hash &&
      typeof after !== 'string' &&
      sameStamp(after, st)
    )
      inputs[VERCEL_CONFIG_FILE] = { stamp: stampOf(st), hash: vercel.hash, trusted: statTrusted(st, started, opts.settleMs) };
  }
  return { fingerprint: inv.fingerprint, inputs };
}

/** `v` as the files a page was rendered from, when it is that. */
export function readKeptInputs(v: unknown): KeptInputs | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: KeptInputs = {};
  for (const [rel, input] of Object.entries(v as Record<string, unknown>)) {
    if (!input || typeof input !== 'object') return null;
    const { stamp, hash, trusted } = input as Record<string, unknown>;
    if ((stamp !== null && typeof stamp !== 'string') || typeof hash !== 'string' || typeof trusted !== 'boolean') return null;
    out[rel] = { stamp, hash, trusted };
  }
  return out;
}

/**
 * Whether the project at `dir` still holds exactly the files `inputs` names, with the same bytes: no file added or
 * removed, and each one either at the stat it was read under (one that could stand for its bytes then) or read again
 * now and found the same. False when more than `rereadBytes` would have to be read again, or anything cannot be read.
 */
export async function inputsUnchanged(dir: string, inputs: KeptInputs, opts: { settleMs: number; rereadBytes?: number }): Promise<boolean> {
  // The same files at the top (none added, none gone), and no folder there the inventory does not cover.
  const listed = await pageFiles(dir).catch(() => null);
  if (!listed) return false;
  if (isPlainFile(join(dir, VERCEL_CONFIG_FILE))) listed.add(VERCEL_CONFIG_FILE);
  // The files at the top the preview is configured by are each recorded, as there or as not there.
  if (KEPT_ROOT_FILES.some((rel) => !inputs[rel])) return false;
  const wanted = Object.keys(inputs).filter((rel) => inputs[rel].hash !== '-');
  if (wanted.length !== listed.size || wanted.some((rel) => !listed.has(rel))) return false;
  const started = Date.now();
  const looked = await inBatches(wanted, async (rel) => ({ rel, st: await lookAt(join(dir, ...rel.split('/'))) }), 32);
  const reread: Array<{ rel: string; size: number }> = [];
  for (const { rel, st } of looked) {
    if (typeof st === 'string' || !st.isFile()) return false;
    const kept = inputs[rel];
    if (kept.trusted && kept.stamp === stampOf(st) && statTrusted(st, started, opts.settleMs)) continue;
    reread.push({ rel, size: Number(st.size) });
  }
  if (reread.reduce((n, r) => n + r.size, 0) > (opts.rereadBytes ?? KEPT_REREAD_BYTES)) return false;
  for (const { rel } of reread) {
    const read = await hashFileAt(join(dir, ...rel.split('/')), () => undefined);
    if (typeof read === 'string' || read.hash !== inputs[rel].hash) return false;
  }
  return true;
}

/**
 * Whether the project's files were left alone between two passes over them: the same fingerprint, and every file the
 * first could trust at the same stat, so a file changed and put back as it was meanwhile (a picture taken of the
 * change between them) is seen too, as the export's inventoryChanged sees it.
 */
export function inputsSame(
  before: { fingerprint: string; inputs: KeptInputs },
  after: { fingerprint: string; inputs: KeptInputs }
): boolean {
  if (before.fingerprint !== after.fingerprint) return false;
  // Every file there, trusted or only just written: any write between the passes moves its stat, and one whose stat
  // could not be taken cannot be told unchanged.
  return Object.entries(before.inputs).every(([rel, b]) => b.hash === '-' || (b.stamp !== null && after.inputs[rel]?.stamp === b.stamp));
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Whether the documents the project holds (ProjectSession.heldDocs, by project path) are the documents `inputs` names,
 * both ways: each held one is its file, byte for byte (or with the CRLF line endings a checkout may give it), and the
 * folder has no document file the project does not hold. The page is made from what the app holds, which a change
 * made outside the app and not yet read in (an edit, an entry added), or one read in since the files were looked at,
 * leaves apart from them. A code component's own source files are read by the preview as they are, and covered by
 * their hashes alone.
 */
export function heldAsInputs(inputs: KeptInputs, docs: ReadonlyMap<string, string>): boolean {
  for (const [rel, text] of docs) {
    const hash = inputs[rel]?.hash;
    if (hash !== sha(text) && hash !== sha(text.replace(/\r?\n/g, '\r\n'))) return false;
  }
  for (const [rel, input] of Object.entries(inputs))
    if (input.hash !== '-' && isCanonicalPath(rel) && !CUSTOM_SOURCE_RE.test(rel) && !docs.has(rel)) return false;
  return true;
}

/** At most this many documents are read again to tell one formatted otherwise from one that says something else. */
const REFORMATTED_DOCS = 8;

/**
 * As heldAsInputs, but a JSON document whose file is formatted otherwise than the app writes it (minified, reindented
 * by another tool) is read again from `dir` and counts as held when its file is still the one recorded and says the
 * same thing. The project's own code is compared byte for byte.
 */
export async function heldAsFiles(dir: string, inputs: KeptInputs, docs: ReadonlyMap<string, string>): Promise<boolean> {
  for (const [rel, input] of Object.entries(inputs))
    if (input.hash !== '-' && isCanonicalPath(rel) && !CUSTOM_SOURCE_RE.test(rel) && !docs.has(rel)) return false;
  const apart = [...docs].filter(
    ([rel, text]) => inputs[rel]?.hash !== sha(text) && inputs[rel]?.hash !== sha(text.replace(/\r?\n/g, '\r\n'))
  );
  if (apart.length > REFORMATTED_DOCS) return false;
  for (const [rel, text] of apart) {
    if (!rel.endsWith('.json') || !inputs[rel]) return false;
    // Read as the session reads: never blocking on something that is not a plain file.
    const read = await readFileAt(join(dir, ...rel.split('/')));
    const file = typeof read === 'string' ? null : read.bytes.toString('utf8');
    if (file === null || sha(file) !== inputs[rel].hash) return false;
    try {
      if (JSON.stringify(JSON.parse(file)) !== JSON.stringify(JSON.parse(text))) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The theme packs the app has, by what names each release. */
export interface PackIdentity {
  id: string;
  version: string;
  digest: string;
}

/**
 * The app's build as it makes a page from a project's files: its version, the commit and time it was built from (#887),
 * and every theme pack it has, each by the digest of its verified manifest.
 */
export function buildIdentity(version: string, commit: string | null, builtAt: string | null, packs: readonly PackIdentity[]): string {
  const lines = [`app ${version} ${commit ?? '-'} ${builtAt ?? '-'}`, ...packs.map((p) => `pack ${p.id}@${p.version} ${p.digest}`).sort()];
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}
