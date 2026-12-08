/**
 * The theme releases the project CLI checks and changes projects with (#5059): read from disk as the app reads them,
 * through its own loader (packs/loader.ts), so a release is held to the same signature, digest, file and content
 * checks. The CLI carries no theme of its own. It reads the releases the app it came with ships (a checkout's committed
 * releases, or a packaged app's resources) and the themes installed in the app, or a folder of releases named with
 * `--themes-dir` in their place.
 */
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { registerPacks } from '@catalogue/index';
import { PACK_MANIFEST } from '@catalogue/pack';
import type { PackRefusal } from '@shared/api';
import { bundledPackRoots } from '../packs/installed';
import { loadPacks, type PackRoot } from '../packs/loader';
import { CliError } from './envelope';

/** The app's name, which names its folder of user data (electron-builder.yml productName). */
const APP_NAME = 'SiteOrigin Builder';

/**
 * Where the app keeps its user data on this computer, as Electron places it for the app: `SITEORIGIN_USER_DATA` when the
 * app is started with it (index.ts), and otherwise the platform's folder for application data.
 */
export function appUserData(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  if (env.SITEORIGIN_USER_DATA) return resolve(env.SITEORIGIN_USER_DATA);
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_NAME);
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), APP_NAME);
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), APP_NAME);
}

export interface CliThemeSources {
  /** The folder of the app the CLI came with whose `resources/packs` hold the releases it ships, if any. */
  resources?: string;
  /** A folder of releases (`<id>/pack.json`) named on the command line, read in place of the app's installed themes. */
  themesDir?: string;
  env: NodeJS.ProcessEnv;
}

/** What the last load found: where the installed themes were read from, and the releases it refused. */
let loaded: { installed: string; named: boolean; refused: PackRefusal[] } | null = null;

/** The folders the CLI reads releases from: the app's own, then the installed ones (or the folder named in their place). */
export function cliPackRoots(sources: CliThemeSources): PackRoot[] {
  const installed = sources.themesDir !== undefined ? resolve(sources.themesDir) : join(appUserData(sources.env), 'packs');
  return [...(sources.resources ? bundledPackRoots(sources.resources) : []), { dir: installed, source: 'user' }];
}

/**
 * Load and register the releases the CLI checks projects with. A folder named with `--themes-dir` must be a folder of
 * releases, so a typing mistake is said rather than read as a folder with no themes in it.
 */
export async function loadCliThemes(sources: CliThemeSources): Promise<void> {
  const roots = cliPackRoots(sources);
  const installed = roots[roots.length - 1].dir;
  if (sources.themesDir !== undefined) {
    const st = await fs.stat(installed).catch(() => null);
    if (!st?.isDirectory()) throw new CliError('USAGE', `--themes-dir names ${installed}, which is not a folder.`);
    if (await fs.stat(join(installed, PACK_MANIFEST)).catch(() => null))
      throw new CliError(
        'USAGE',
        `--themes-dir names ${installed}, which is one theme release: name the folder it is in, which holds each release in a folder of its own.`
      );
  }
  const { packs, refused } = await loadPacks(roots);
  registerPacks(packs.map((p) => p.pack));
  loaded = { installed, named: sources.themesDir !== undefined, refused };
}

/**
 * Why the CLI has no theme `id` to load, in words for the terminal: where it looked, why a release there was refused,
 * and how to give it the theme. `release` is the version the project's theme lock pins, if it pins one.
 */
export function missingThemeText(id: string, release: string | undefined): string {
  const refusal = loaded?.refused.find((r) => r.packId === id || (!r.packId && basename(r.dir) === id));
  const theme = `the theme "${id}"${release ? ` ${release}` : ''}`;
  const want = release ? `${release} or a newer release of "${id}"` : `the theme "${id}"`;
  const where = loaded?.named ? `in ${loaded.installed}, the folder named with --themes-dir` : 'installed in SiteOrigin Builder';
  const why = refusal ? `The release in ${refusal.dir} could not be loaded: ${refusal.reason}` : `It is not ${where}.`;
  return `This project uses ${theme}, so the siteorigin CLI cannot check or change it. ${why} Install ${want} in SiteOrigin Builder, or name a folder that holds it with --themes-dir <folder>, and run the command again.`;
}
