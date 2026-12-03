/**
 * The theme packs this run of the app uses: loaded once at startup, while the first editor window loads and before
 * anything can open a project or read the catalogue (packs/gate.ts), from the releases in the app's resources and the
 * person's `userData/packs` folder. Adding, changing or removing a pack takes effect at the next start.
 */
import { recoverInstalls } from './install-recovery';
import { join } from 'node:path';
import { registerPacks, type ThemePack } from '@catalogue/index';
import { BUNDLED_PACK_IDS } from '@catalogue/pack';
import type { PackCatalogue } from '@shared/api';
import { clearPackFiles, packFileInfo, readPackFile, registerPackFiles } from './files';
import { loadPacks, type LoadedPack, type PackRoot } from './loader';

let catalogue: PackCatalogue = { packs: [], refused: [], userDir: '' };

/**
 * Where packs are read from: the app's own, its development fixtures, then the person's. No installer carries the
 * fixtures (electron-builder.yml), and a folder that is not there holds no packs, so only a run from a checkout loads
 * them: in a packaged app, a project that uses one has a theme that is not installed.
 */
export function packRoots(resources: string, userData: string): PackRoot[] {
  return [...bundledPackRoots(resources), { dir: join(userData, 'packs'), source: 'user' }];
}

/** The folders of the packs the app ships: Foundation's release, then the development fixtures'. */
export function bundledPackRoots(resources: string): PackRoot[] {
  return [
    { dir: join(resources, 'resources', 'packs'), source: 'bundled' },
    { dir: join(resources, 'resources', 'packs-dev'), source: 'bundled' }
  ];
}

/** Make these the packs every lookup reads, with their files. */
function register(packs: LoadedPack[]): void {
  clearPackFiles();
  registerPacks(packs.map((p) => p.pack));
  for (const p of packs) registerPackFiles(p.pack.id, p.files);
}

/** Load and register every valid pack under these folders. */
export async function loadInstalledPacks(roots: PackRoot[]): Promise<PackCatalogue> {
  for (const r of roots) if (r.source === 'user') await recoverInstalls(r.dir);
  const { packs, refused } = await loadPacks(roots);
  const userDir = roots.find((r) => r.source === 'user')?.dir ?? '';
  const builtInMissing = !packs.some((p) => p.pack.source === 'bundled' && !p.pack.devOnly);
  if (builtInMissing) refused.unshift({ dir: roots[0]?.dir ?? '', reason: 'Missing from this installation of SiteOrigin Builder.' });
  for (const r of refused) console.warn(`Theme pack refused (${r.dir}): ${r.reason}`);
  // A development checkout has Foundation committed, checked by a script; a person reinstalls instead (StartupFailure.tsx says so).
  if (builtInMissing) console.warn('Run "npm run build:packs -- --committed" to check the committed Foundation release against resources/packs.lock.json.');
  register(packs);
  catalogue = { packs: packs.map((p) => p.pack), refused, userDir };
  return catalogue;
}

/**
 * Load and register the packs the app ships, from the releases under `resources` (a checkout, or a packaged app's
 * resources), as the app loads them at startup but without anyone's own packs: what tests and scripts use the themes
 * through. A release that does not load is an error here, never a theme quietly missing.
 */
export async function loadBundledPacks(resources: string): Promise<ThemePack[]> {
  const { packs, refused } = await loadPacks(bundledPackRoots(resources));
  if (refused.length) throw new Error(`The bundled theme packs do not load: ${refused.map((r) => `${r.dir}: ${r.reason}`).join(' ')}`);
  if (!packs.some((p) => !p.pack.devOnly)) throw new Error(`No bundled theme pack is under ${join(resources, 'resources', 'packs')}.`);
  const missing = BUNDLED_PACK_IDS.filter((id) => !packs.some((p) => p.pack.id === id));
  if (missing.length) throw new Error(`The bundled theme packs ${missing.join(', ')} are missing from ${join(resources, 'resources')}.`);
  register(packs);
  catalogue = { packs: packs.map((p) => p.pack), refused: [], userDir: '' };
  return packs.map((p) => p.pack);
}

/** The loaded packs, for the editor window. */
export function installedCatalogue(): PackCatalogue {
  return catalogue;
}

/** A preview image of a loaded pack, as a data URL the editor can show under its content security policy. */
export async function packPreview(packId: unknown, file: unknown): Promise<string | null> {
  if (typeof packId !== 'string' || typeof file !== 'string' || !file.startsWith('previews/') || !packFileInfo(packId, file)) return null;
  try {
    return `data:image/webp;base64,${(await readPackFile(packId, file)).toString('base64')}`;
  } catch {
    return null;
  }
}
