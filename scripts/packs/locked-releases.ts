/**
 * The theme releases built from siteorigin/builder-themes (private) and committed here, so this public repository
 * builds, tests and packages without it: one for each pack BUNDLED_PACKS declares (src/catalogue/pack.ts), in
 * `resources/packs/<id>/` for a shipped theme and `resources/packs-dev/<id>/` for a development fixture.
 * `resources/packs.lock.json` pins each release by version and digest (the SHA-256 of its `pack.json`, which lists the
 * hash of every other file in it) and names the builder-themes commit they were built from. `npm run build:packs`
 * refreshes them from a builder-themes checkout, or checks them against the lock when there is none.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { BUNDLED_PACKS, PACK_ID_RE, PACK_MANIFEST, type AuthoredPack, type ThemePack } from '@catalogue/pack';
import { loadPackDir, loadPacks } from '../../src/main/packs/loader';
import { packManifestProblems } from '../../src/main/codecheck';
import { packTokenProblems } from '../../src/main/packs/build';

/** The folders the committed releases live in: shipped themes, which packaging copies whole, and development fixtures, which never ship. */
export const RELEASE_FOLDERS = ['resources/packs', 'resources/packs-dev'] as const;

/** A committed release: its pack ID, whether it is a development fixture, and the folder it is committed in. */
export interface LockedRelease {
  id: string;
  devOnly: boolean;
  dir: (typeof RELEASE_FOLDERS)[number];
}

/** The committed releases of these bundled packs, each in the folder its kind lives in. */
export const lockedReleases = (packs: readonly { id: string; devOnly: boolean }[]): readonly LockedRelease[] =>
  packs.map(({ id, devOnly }) => ({ id, devOnly, dir: devOnly ? 'resources/packs-dev' : 'resources/packs' }));

/**
 * Each committed release, one per bundled pack, in BUNDLED_PACKS' order. Paths here are repository paths, written with
 * `/` on every platform for messages; `join` takes them as they are.
 */
export const LOCKED_RELEASES = lockedReleases(BUNDLED_PACKS);

export const LOCK_FILE = 'resources/packs.lock.json';

/** The environment variable naming a builder-themes checkout to build the locked releases from. */
export const CHECKOUT_ENV = 'SITEORIGIN_BUILDER_THEMES';

export interface PackLock {
  /** The builder-themes commit the releases were built from. */
  builderThemesCommit: string;
  packs: Record<string, { version: string; digest: string }>;
}

const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** The lock as committed, checked for shape: exactly the locked releases, each with a version and a digest. */
export function readLock(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): PackLock {
  const file = join(root, LOCK_FILE);
  if (!existsSync(file)) throw new Error(`${LOCK_FILE} is missing.`);
  const lock = JSON.parse(readFileSync(file, 'utf8')) as PackLock;
  if (typeof lock?.builderThemesCommit !== 'string' || !COMMIT.test(lock.builderThemesCommit)) throw new Error(`${LOCK_FILE} names no builder-themes commit.`);
  const ids = Object.keys(lock.packs ?? {}).sort();
  const expected = releases.map((r) => r.id).sort();
  if (ids.join() !== expected.join()) throw new Error(`${LOCK_FILE} must pin exactly ${expected.join(', ')} (it pins ${ids.join(', ') || 'nothing'}).`);
  for (const id of ids) {
    const p = lock.packs[id];
    if (typeof p?.version !== 'string' || !p.version || typeof p.digest !== 'string' || !SHA256.test(p.digest)) throw new Error(`${LOCK_FILE}: ${id} needs a version and a SHA-256 digest.`);
  }
  return lock;
}

/** The lock, serialized as it is committed. */
export function lockJson(lock: PackLock, releases: readonly LockedRelease[] = LOCKED_RELEASES): string {
  const packs = Object.fromEntries(releases.map(({ id }) => [id, { version: lock.packs[id].version, digest: lock.packs[id].digest }]));
  return JSON.stringify({ builderThemesCommit: lock.builderThemesCommit, packs }, null, '\t') + '\n';
}

/**
 * The thumbnails a release lacks: every component the Insert panel offers (all but the shell) needs one of its
 * defaults and one per option of each variant axis other than the default, as the pack build draws them.
 */
export function missingPreviews(pack: ThemePack): string[] {
  const out: string[] = [];
  for (const def of pack.components) {
    if (def.category === 'shell') continue;
    const p = pack.previews?.[def.componentId];
    if (!p?.default) out.push(def.componentId);
    for (const [axis, a] of Object.entries(def.variantAxes ?? {}))
      for (const option of Object.keys(a.options)) if (option !== a.default && !p?.variants?.[axis]?.[option]) out.push(`${def.componentId} ${axis}=${option}`);
  }
  return out;
}

/**
 * What is wrong with the committed releases under `root`: each must load as the app loads it, be the release the
 * lock pins (its ID, version and digest), sit where the app looks for it, carry every thumbnail, hold nothing its
 * pack.json doesn't list (the loader reads only what it lists, but packaging copies the whole folder), and have code
 * that takes exactly what its manifests declare and reads the theme's CSS variables as the theme contract allows (the loader holds a bundled pack to that only when it is built).
 */
export async function committedReleaseProblems(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): Promise<string[]> {
  let lock: PackLock;
  try {
    lock = readLock(root, releases);
  } catch (e) {
    return [(e as Error).message];
  }
  const problems: string[] = [];
  for (const r of releases) {
    const dir = join(root, r.dir, r.id);
    const where = `${r.dir}/${r.id}`;
    const loaded = await loadPackDir(dir, { dir: join(root, r.dir), source: 'bundled' }).catch((e: Error) => e);
    if (loaded instanceof Error) {
      problems.push(`${where} does not load: ${loaded.message}`);
      continue;
    }
    const { pack, files } = loaded;
    const extra = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
      .filter((rel) => rel !== PACK_MANIFEST && !files.has(rel))
      .sort();
    if (extra.length) problems.push(`${where} holds ${extra.join(', ')}, which its ${PACK_MANIFEST} does not list.`);
    const want = lock.packs[r.id];
    if (pack.version !== want.version) problems.push(`${where} is version ${pack.version}; ${LOCK_FILE} pins ${want.version}.`);
    if (pack.digest !== want.digest) problems.push(`${where} has digest ${pack.digest}; ${LOCK_FILE} pins ${want.digest}.`);
    if (Boolean(pack.devOnly) !== r.devOnly) problems.push(`${where} ${r.devOnly ? 'must' : 'must not'} be a development fixture.`);
    const disagree = await packManifestProblems(pack.components);
    if (disagree.length) problems.push(`${where}: its code does not match its manifest. ${disagree.join(' ')}`);
    const reads = packTokenProblems(pack);
    if (reads.length) problems.push(`${where}: its code reads CSS variables the theme contract refuses. ${reads.join(' ')}`);
    const missing = missingPreviews(pack);
    if (missing.length) problems.push(`${where} has no thumbnail for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}.`);
  }
  return problems;
}

/** This run's staging folder in each releases folder: the app skips folders named with a dot, and other runs leave it be. */
export const STAGING = `.staging-${process.pid}`;

/** A release built and staged in `<dir>/STAGING/<id>`, loaded back as the app will load it. */
export interface StagedRelease {
  pack: ThemePack;
  digest: string;
  /** What the build made, for the log. */
  line: string;
}

/**
 * Build every locked release from builder-themes' bundled themes, then replace the committed releases and the lock.
 * `themes` must be exactly the packs BUNDLED_PACKS declares, each a development fixture or not as declared. `stage`
 * builds one into `<dir>/STAGING/<id>`, where `dir` is the absolute folder it goes in. Nothing is replaced until every
 * release has built and loaded with all its thumbnails, and the lock is written last, whole or not at all.
 */
export async function refreshReleases(
  root: string,
  commit: string,
  themes: readonly AuthoredPack[],
  stage: (authored: AuthoredPack, dir: string) => Promise<StagedRelease>,
  releases: readonly LockedRelease[] = LOCKED_RELEASES
): Promise<StagedRelease[]> {
  const ids = themes.map((t) => t.id);
  const expected = releases.map((r) => r.id);
  // Checked before anything is written: an ID names the folder a release is staged in and replaces.
  for (const list of [ids, expected]) {
    const bad = list.filter((id, i) => typeof id !== 'string' || !PACK_ID_RE.test(id) || list.indexOf(id) !== i);
    if (bad.length) throw new Error(`The bundled theme IDs ${bad.map((id) => JSON.stringify(id)).join(', ')} are not valid pack IDs, or are listed twice.`);
  }
  if ([...ids].sort().join() !== [...expected].sort().join())
    throw new Error(`builder-themes bundles ${ids.join(', ') || 'nothing'}; this repository locks ${expected.join(', ')}. Declare each bundled theme in BUNDLED_PACKS (src/catalogue/pack.ts), and build from a builder-themes commit whose BUNDLED_THEMES lists exactly those.`);
  const staged: Array<StagedRelease & { dir: string }> = [];
  // Staging left by an earlier run that stopped (whose process ID this one now has) is not this run's.
  for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
  try {
    for (const r of releases) {
      const authored = themes.find((t) => t.id === r.id)!;
      if (Boolean(authored.devOnly) !== r.devOnly) throw new Error(`builder-themes' ${r.id} ${r.devOnly ? 'must' : 'must not'} be a development fixture, as BUNDLED_PACKS declares it.`);
      const dir = join(root, r.dir);
      const s = await stage(authored, dir);
      staged.push({ ...s, dir });
      if (s.pack.id !== r.id) throw new Error(`builder-themes' ${r.id} built a release of ${s.pack.id}.`);
      const missing = missingPreviews(s.pack);
      if (missing.length) throw new Error(`The ${r.id} release has no thumbnail for ${missing.join(', ')}.`);
    }
    // Each loads alone; they must also load together, as the app loads them, before any is put in place.
    const together = await loadPacks(
      RELEASE_FOLDERS.map((folder) => ({ dir: join(root, folder, STAGING), source: 'bundled' as const })),
      releases.map((r) => r.id)
    );
    if (together.refused.length) throw new Error(`The bundled releases do not load together: ${together.refused.map((f) => `${f.packId ?? f.dir}: ${f.reason}`).join(' ')}`);
    const loadedIds = together.packs.map((p) => p.pack.id);
    if (loadedIds.join() !== expected.join()) throw new Error(`The bundled releases load together as ${loadedIds.join(', ') || 'nothing'}, not as ${expected.join(', ')}.`);
  } catch (e) {
    for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
    throw e;
  }
  // Every release built and loaded: only now is any replaced, and the lock last. Nothing is kept to roll back to: the
  // committed releases are in git, and a refresh that stops part way leaves releases that no longer match the lock,
  // which the next check reports with how to restore them.
  for (const s of staged) {
    rmSync(join(s.dir, s.pack.id), { recursive: true, force: true });
    renameSync(join(s.dir, STAGING, s.pack.id), join(s.dir, s.pack.id));
  }
  for (const folder of RELEASE_FOLDERS) rmSync(join(root, folder, STAGING), { recursive: true, force: true });
  const lock: PackLock = { builderThemesCommit: commit, packs: Object.fromEntries(staged.map((s) => [s.pack.id, { version: s.pack.version, digest: s.digest }])) };
  const lockFile = join(root, LOCK_FILE);
  writeFileSync(`${lockFile}.${process.pid}.tmp`, lockJson(lock, releases));
  renameSync(`${lockFile}.${process.pid}.tmp`, lockFile);
  return staged.map(({ dir: _dir, ...s }) => s);
}

/**
 * Take out of both release folders every pack the app no longer ships (a removed theme): both are packaged whole, and
 * the app loads whatever valid pack it finds in them. A locked release is kept only in its own folder, where it is
 * checked: a copy in the other would ship unchecked. Dot folders (a build's staging) are left be.
 */
export function removeUnshipped(root: string, releases: readonly LockedRelease[] = LOCKED_RELEASES): string[] {
  const removed: string[] = [];
  for (const folder of RELEASE_FOLDERS) {
    const dir = join(root, folder);
    if (!existsSync(dir)) continue;
    const shipped = new Set(releases.filter((r) => r.dir === folder).map((r) => r.id));
    for (const name of readdirSync(dir).sort())
      if (!name.startsWith('.') && !shipped.has(name)) {
        rmSync(join(dir, name), { recursive: true, force: true });
        removed.push(`${folder}/${name}`);
      }
  }
  return removed;
}

const isCheckout = (dir: string) => existsSync(join(dir, 'themes', 'bundled.ts'));

/** The first worktree git lists for this checkout, its main one; null outside git. */
function mainWorktree(root: string): string | null {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split('\0').find((l) => l.startsWith('worktree '));
    return first ? first.slice('worktree '.length) : null;
  } catch {
    return null;
  }
}

/**
 * The builder-themes checkout to build the locked releases from: the one the environment names, else a
 * `builder-themes` (or `BuilderThemes`) folder beside this checkout, or beside the main checkout when this is one of its worktrees.
 * Null when there is none. A checkout the environment names that is not one is an error, never a silent fallback.
 */
export function findCheckout(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env[CHECKOUT_ENV]?.trim();
  if (named) {
    const dir = isAbsolute(named) ? named : resolve(root, named);
    if (!isCheckout(dir)) throw new Error(`${CHECKOUT_ENV} names ${dir}, which is not a builder-themes checkout (it has no themes/bundled.ts).`);
    return dir;
  }
  const main = mainWorktree(root);
  for (const dir of ['builder-themes', 'BuilderThemes'].flatMap((name) => [join(root, '..', name), ...(main ? [join(dirname(main), name)] : [])])) {
    if (isCheckout(dir)) return resolve(dir);
  }
  return null;
}
