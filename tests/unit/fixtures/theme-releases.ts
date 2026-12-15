/**
 * Two releases of one theme for a test of a site moving between them (#6335): Studio 1.0.0, which a site is made on,
 * and a later one that differs from it as the test says. Both are loaded as the app loads an installed, signed release.
 */
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { builtinFont, builtinFontStack } from '@catalogue/builtin-fonts';
import { listThemes, registerPacks } from '@catalogue/index';
import type { PackMeta } from '@catalogue/pack';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { loadPackDir, type LoadedPack } from '../../../src/main/packs/loader';
import { clearPackFiles, registerPackFiles } from '../../../src/main/packs/files';
import { trustPackKeyForTests } from '../../../src/main/packs/signing';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './installed-release';
import { restorePacks } from './packs';

/** A release's body text in `family`, which the release brings. */
export const bodyFont =
  (family: string) =>
  (base: PackMeta): Partial<PackMeta> => ({
    tokens: base.tokens.map((t) => (t.id === 'font.body' ? { ...t, value: builtinFontStack(family) } : t)),
    fonts: [builtinFont(family)]
  });

/** Studio at `version`, written under `root` and loaded with the test's key trusted while it loads. */
export async function studioRelease(
  root: string,
  version: string,
  change: (c: ComponentDefinition) => ComponentDefinition = (c) => c,
  meta: (base: PackMeta) => Partial<PackMeta> = bodyFont('Lora')
): Promise<LoadedPack> {
  const at = join(root, version);
  const { dir } = writeSignedRelease(at, 'studio', version, change, meta);
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return await loadPackDir(dir, { dir: at, source: 'user' }, new Set());
  } finally {
    untrust();
  }
}

/** `current` loaded under the theme's ID beside the other themes, and `kept` kept beside it, files and all. */
export function installReleases(current: LoadedPack, kept: LoadedPack[] = []): void {
  registerPacks(
    [...listThemes().filter((p) => p.id !== current.pack.id), current.pack],
    kept.map((k) => k.pack)
  );
  clearPackFiles();
  registerPackFiles(current.pack.id, current.files, current.pack.digest, true);
  for (const k of kept) registerPackFiles(k.pack.id, k.files, k.pack.digest, false);
}

/** The committed releases again, and nothing of these. */
export async function uninstallReleases(): Promise<void> {
  clearPackFiles();
  await restorePacks();
}

export const edited = (s: ProjectState, ...ops: EditOperation[]): ProjectState => applyOperations(s, ops).state;

/** A business site on Studio as installed now, as the app makes one (theme.apply pins its release). */
export const studioSite = (): ProjectState =>
  edited(createStarterState('business', 'Harbour', false), { type: 'theme.apply', themeId: 'studio' });
