/**
 * Releases of a theme other than Foundation that ship a real section of their own (#6330): the split heroes of
 * Broadsheet and Tenure, as siteorigin/studio-themes has them (`reviewed-sections/<theme>/`, taken from its commit
 * 0ef7b4c659f079b01edab75ca1d560b3b34f63d3, each MIT-0: a theme's code and its manifest, unchanged). The two share the component ID
 * `hero.split` and nothing else: Broadsheet's is markup and styles, which a managed design can reproduce, and Tenure's
 * crossfades photographs on a timer behind a control that pauses them, which none can.
 *
 * A release is Foundation's sections under the theme's own identity with that hero in place of Foundation's, signed
 * with the tests' key (installed-release.ts), so the app's loader reads it as first-party, as it reads one SiteOrigin signed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ThemePack } from '@catalogue/pack';
import type { ComponentDefinition } from '@shared/types';
import { rebuildImplementation } from '@engine/rebuild-review';
import { loadPackDir } from '../../../src/main/packs/loader';
import { trustPackKeyForTests } from '../../../src/main/packs/signing';
import { TEST_KEYS, TEST_KEY_ID, writeSignedRelease } from './installed-release';

export type HeroTheme = 'broadsheet' | 'tenure';

/** What the hero's manifest declares: the code it ships, read and found reproducible, or that with why it is not, or a declaration as written. */
export type Declared = 'reviewed' | { refused: string } | { as: ComponentDefinition['rebuildReview'] };

/** The section `theme` ships as `hero.split`, in place of `base`, the one it takes its identity from. */
export function realHero(theme: HeroTheme, base: ComponentDefinition, declared?: Declared): ComponentDefinition {
  const dir = join(import.meta.dirname, 'reviewed-sections', theme);
  const def = {
    schemaVersion: base.schemaVersion,
    ...(JSON.parse(readFileSync(join(dir, 'component.json'), 'utf8')) as object),
    id: base.id,
    kind: 'code',
    owner: 'theme',
    source: readFileSync(join(dir, 'HeroSplit.svelte'), 'utf8'),
    provenance: base.provenance,
    license: base.license
  } as ComponentDefinition;
  return declared ? declare(def, declared) : def;
}

/** `def` with the review `declared` says it carries, of the implementation it has. */
export function declare(def: ComponentDefinition, declared: Declared): ComponentDefinition {
  if (typeof declared === 'object' && 'as' in declared) return { ...def, rebuildReview: declared.as };
  return {
    ...def,
    rebuildReview: { implementation: rebuildImplementation(def), ...(declared === 'reviewed' ? {} : { refused: declared.refused }) }
  };
}

/** Write a signed release of `id` whose `hero.split` is `theme`'s, into `<root>/<id>`. */
export function writeReviewedRelease(
  root: string,
  { id = 'broadsheet', version = '1.0.0', theme = 'broadsheet', declared }: { id?: string; version?: string; theme?: HeroTheme; declared?: Declared } = {}
): { dir: string; digest: string } {
  const name = `${id[0].toUpperCase()}${id.slice(1)}`;
  const change = (c: ComponentDefinition) => (c.componentId === 'hero.split' ? realHero(theme, c, declared) : c);
  return writeSignedRelease(root, id, version, change, () => ({ name }));
}

/** A release folder loaded as the app loads one installed from its signed file, or, with `dev`, a development build of it. */
export async function loadReleaseAs(dir: string, source: 'user' | 'dev' = 'user'): Promise<ThemePack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return (await loadPackDir(dir, { dir: dirname(dir), source })).pack;
  } finally {
    untrust();
  }
}
