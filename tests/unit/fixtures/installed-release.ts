/**
 * A theme release as one installed in the app is on disk (#5059): a theme other than Foundation, Foundation's sections
 * (its code components among them) under the theme's own identity and an MIT licence, written as a release folder and
 * signed with a key the test trusts, so the loader reads it as first-party (#4981), as it reads a release SiteOrigin
 * signed. Without its `pack.sig` it is an unsigned release. A release signed so may bring code of its own, which the loader checks with the Svelte
 * compiler. A project made on it pins it by its digest, as the app pins an installed theme.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { builtinFont } from '@catalogue/builtin-fonts';
import { createPack } from '@catalogue/dsl';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { PackMeta } from '@catalogue/pack';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { buildPack, writeRelease } from '../../../src/main/packs/build';
import { loadPackDir } from '../../../src/main/packs/loader';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../../src/main/packs/signing';
import { metaOf, ROOT } from './packs';

/** The key the releases are signed with, by its ID: a test trusts it (trustPackKeyForTests, or a CLI build's testKeys). */
export const TEST_KEY_ID = 'test-key';
export const TEST_KEYS = newPackKeyPair();

/**
 * Write the release `id` at `version` into `<root>/<id>`, signed, and return its folder and digest (the SHA-256 of
 * its pack.json, which a project's theme lock records). `change` alters each section as the release ships it, and
 * `meta` the release's design data (its base stylesheet, tokens, fonts, defaults) from Foundation's.
 */
export function writeSignedRelease(
  root: string,
  id = 'studio',
  version = '1.0.0',
  change: (c: ComponentDefinition) => ComponentDefinition = (c) => c,
  meta: (foundation: PackMeta) => Partial<PackMeta> = () => ({})
): { dir: string; digest: string } {
  const foundation = findTheme('foundation');
  if (!foundation) throw new Error('Foundation is not registered.');
  const base = metaOf(foundation, {
    id,
    name: 'Studio',
    version,
    license: 'MIT',
    devOnly: undefined,
    fonts: [builtinFont('Lora')],
    pageLayouts: undefined,
    patterns: undefined,
    siteKits: undefined,
    collectionLayouts: undefined,
    defaults: undefined
  });
  const author = createPack({ ...base, ...meta(base) });
  const { pack, files } = buildPack(author.define(foundation.components.map((c) => change(author.adopt(c)))), ROOT);
  const dir = join(root, id);
  const digest = writeRelease(dir, pack, files);
  signRelease(dir);
  return { dir, digest };
}

/** Sign the release in `dir` (again, after a change to its pack.json) with the test's key. */
export function signRelease(dir: string): void {
  writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(readFileSync(join(dir, 'pack.json')), TEST_KEYS.privateKey, TEST_KEY_ID));
}

/**
 * A starter project switched to the release in `dir` as the app installed it (theme.apply pins it by its digest): the
 * release loaded as the app loads an installed one, and registered for the moment beside the themes registered now.
 */
export async function projectOnRelease(dir: string): Promise<ProjectState> {
  const before = [...listThemes()];
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    const { pack } = await loadPackDir(dir, { dir: dirname(dir), source: 'user' });
    registerPacks([...before, pack]);
    return applyOperations(createStarterState('business', 'Harbour', false), [{ type: 'theme.apply', themeId: pack.id }]).state;
  } finally {
    untrust();
    registerPacks(before);
  }
}
