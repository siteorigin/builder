/**
 * Development theme folders (#3781): someone working on a theme in siteorigin/builder-themes names its build output
 * (`dist/packs/` and `dist/packs-dev/`) at launch, and every release in those folders loads through the same loader as
 * the app's own, trusted as the app's own: a release there may bring Svelte code of its own without a signature, and one
 * with a bundled ID (Foundation) is used in place of the shipped release for that launch. Settings → Themes reloads
 * them after a rebuild, without a restart.
 *
 * Named only by the environment, read once at launch: no setting, menu or default adds a folder, so a launch that names
 * none trusts nothing more than before. A test launch ignores the variable unless its launcher also passes
 * SITEORIGIN_ALLOW_DEV_PACKS=1, so a developer's shell never reaches the end-to-end runs by accident.
 */
import { realpathSync } from 'node:fs';
import { delimiter as pathDelimiter, resolve } from 'node:path';
import type { ThemePack } from '@catalogue/pack';

/** The environment variables development themes are read from. */
export const DEV_PACKS_ENV = {
  /** The folders, separated as PATH is (`:`, or `;` on Windows), each holding release folders as `resources/packs` does. */
  dirs: 'SITEORIGIN_DEV_PACKS',
  /** `1` lets an automated launch read the folders: the launcher passes it on purpose. */
  allowAutomated: 'SITEORIGIN_ALLOW_DEV_PACKS'
} as const;

/** A folder's own path, links followed, or the path as given when it cannot be read (a folder not built yet). */
function canonical(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/**
 * The development theme folders this launch names, as absolute paths, in the order named and each once. Empty when
 * none is named, or when the launch is automated without SITEORIGIN_ALLOW_DEV_PACKS=1. A relative path is read from
 * `cwd` (the folder the app was started in). The installed themes folder (`installedDir`) is never one: what is there
 * was installed, and keeps the trust an installed release has.
 */
export function devPackDirs(
  env: Record<string, string | undefined>,
  opts: { automated: boolean; installedDir: string; cwd?: string; delimiter?: string }
): string[] {
  const named = env[DEV_PACKS_ENV.dirs];
  if (!named?.trim()) return [];
  if (opts.automated && env[DEV_PACKS_ENV.allowAutomated] !== '1') return [];
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const part of named.split(opts.delimiter ?? pathDelimiter)) {
    const given = part.trim();
    if (!given) continue;
    const dir = resolve(opts.cwd ?? process.cwd(), given);
    const real = canonical(dir);
    if (seen.has(real)) continue;
    seen.add(real);
    dirs.push(dir);
  }
  return withoutInstalled(dirs, opts.installedDir);
}

/**
 * These development folders without the installed themes folder, looked at again before each read: a link named at
 * launch may point there since.
 */
export function withoutInstalled(dirs: readonly string[], installedDir: string): string[] {
  const installed = canonical(resolve(installedDir));
  return dirs.filter((dir) => canonical(dir) !== installed);
}

/**
 * The release an open project is pinned to (`pins`, its theme lock's and an AI run's checkpoint's) that is loaded now
 * and that a reload of the themes would no longer have, under its ID or kept (#5459), or null. A development release in
 * the place of a checkout's committed release is the usual one: a project made with one SiteOrigin signed records it by
 * digest, as it would the catalogue's copy, and the reloaded themes would have the editor show and generate a design the
 * project was not made with while its pin refused every save. A committed release changed on disk since is another.
 */
export function pinnedReleaseDisplaced<T extends Pick<ThemePack, 'id' | 'digest' | 'source'>>(
  loaded: readonly T[],
  reloaded: readonly Pick<ThemePack, 'id' | 'digest' | 'source'>[],
  pins: readonly { id: string; digest: string }[]
): T | null {
  // A development release is never the pinned one, even byte for byte the same (themePinProblem refuses it).
  const pinned = (p: Pick<ThemePack, 'id' | 'digest' | 'source'>, pin: { id: string; digest: string }) =>
    p.id === pin.id && p.digest === pin.digest && p.source !== 'dev';
  for (const pin of pins) {
    const now = loaded.find((p) => pinned(p, pin));
    if (now && !reloaded.some((p) => pinned(p, pin))) return now;
  }
  return null;
}
