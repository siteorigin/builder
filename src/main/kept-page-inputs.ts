/**
 * What a kept picture of a project's page was rendered from (#1766), so it is never shown for anything else: every file
 * the preview reads from the project (its documents in siteorigin/, its own and generated code in src/, its public
 * files in static/, its manifest and the files at its top that configure the preview), each by its SHA-256 and the stat
 * it was read under, and the build of the app with the theme packs it has, which make the page from them.
 *
 * Checking it costs a look at each file: one whose stat is the one it was read under, and could then stand for its
 * bytes (statTrusted), is unchanged. Any other is read again, up to a limit, and compared by its hash: a file
 * changed and put back as it was makes the same page. A file added, removed or changed means the project changed
 * outside the app (an edit, a pull, a restored version), and so does a new build or a theme pack added or updated.
 */
import { join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { inBatches, isPlainFile, listFiles, projectInventory, type ExportHashes } from './export';
import { hashFileAt, lookAt, stampOf, statTrusted } from './project/stable-read';
import { VERCEL_CONFIG_FILE } from '@generator/host-redirects';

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

/** At most this much is read again to check a kept picture as a project opens; a project changed more than that is not shown it. */
export const KEPT_REREAD_BYTES = 4 * 1024 * 1024;

/**
 * The files the preview reads from the project at `dir`, as they are now. With `cache`, a file unchanged since an
 * earlier pass is not read again (projectInventory).
 */
export async function takeInputs(dir: string, opts: { cache?: ExportHashes; settleMs: number }): Promise<{ fingerprint: string; inputs: KeptInputs }> {
  // Always with a cache: without one the inventory keeps no stats, and every file would be read again at the next open.
  const inv = await projectInventory(dir, { cache: opts.cache ?? new Map(), settleMs: opts.settleMs, roots: KEPT_ROOT_FILES });
  const inputs: KeptInputs = {};
  for (const [rel, hash] of inv.hashes) {
    const seen = inv.stamps.get(rel);
    inputs[rel] = { stamp: seen?.stamp ?? null, hash, trusted: !!seen?.trusted };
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
  const listed = new Set<string>();
  for (const top of KEPT_FOLDERS) for (const f of await listFiles(join(dir, top))) if (!f.endsWith('.tmp')) listed.add(`${top}/${f.split(sep).join('/')}`);
  if (isPlainFile(join(dir, VERCEL_CONFIG_FILE))) listed.add(VERCEL_CONFIG_FILE);
  for (const rel of KEPT_ROOT_FILES) {
    const there = isPlainFile(join(dir, rel));
    const kept = inputs[rel];
    // A file at the top that was not there must still not be; one that was must still be.
    if (!kept || (kept.hash === '-') === there) return false;
    if (there) listed.add(rel);
  }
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
