/**
 * The themes in tests, and the designs tests write for themselves.
 *
 * Every test file starts with the theme releases committed in `resources/` registered as the app registers them at
 * startup (tests/unit/setup.ts): Foundation and its development fixture, whose components are Svelte code components.
 * A test of what the editor does with a managed design (a tree of elements with parts, slots, repeats and variants)
 * writes the design it needs with the authoring DSL, here, on the loaded Foundation's tokens:
 *
 * - `projectDesign` adds one to a project as the project's own design, beside Foundation's sections;
 * - `FOUNDATION_AUTHOR` stamps one as Foundation's (`foundation.<componentId>`), for a test of a theme-owned design;
 * - `testPack` and `registerBeside` make a small pack of the test's own designs and register it beside the releases,
 *   for a test that needs one in the catalogue (Insert, installing by component ID, a theme switch).
 *
 * A test of the release that fails because Builder, or the release itself, does not yet do something it promises is
 * written as `it.fails`, under a `// Release gap: …` comment naming what is missing, with only that promise in it: the
 * rest of what the test checked stays in a test that must pass. Once the gap is closed the test fails, and goes back
 * to `it`.
 */
import { resolve } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createPack, type ComponentSpec, type PackAuthor } from '@catalogue/dsl';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { AuthoredPack, PackMeta, ThemePack } from '@catalogue/pack';
import { buildPack, fileSource } from '../../../src/main/packs/build';
import { registerPackFiles } from '../../../src/main/packs/files';
import { bundledPackRoots, commitPacks, preparePacks, type PreparedPacks } from '../../../src/main/packs/installed';

/** The repository root, which holds the committed releases under `resources/`. */
export const ROOT = resolve(import.meta.dirname, '..', '..', '..');

/**
 * The committed releases, loaded and checked once per test file (as loadBundledPacks loads them: it refuses a release
 * that does not load): reading, hashing and checking every file of them again after each test cost a second a test on
 * a busy machine, and they never change while the suite runs.
 */
let committedReleases: Promise<PreparedPacks> | undefined;
async function loadCommitted(): Promise<PreparedPacks> {
  const prepared = await preparePacks(bundledPackRoots(ROOT));
  const { refused, packs } = prepared.catalogue;
  if (refused.length) throw new Error(`The bundled theme packs do not load: ${refused.map((r) => `${r.dir}: ${r.reason}`).join(' ')}`);
  if (!packs.length || prepared.kept.length) throw new Error(`The bundled theme packs under ${ROOT} did not load as the app loads them.`);
  return prepared;
}

/**
 * Register the committed releases again, alone, as setup registered them: for a test that registered packs of its own.
 * Each call registers fresh copies (a test that changes what it gets back changes nothing the next one gets), with
 * their files read from this checkout.
 */
export async function restorePacks(): Promise<ThemePack[]> {
  committedReleases ??= loadCommitted().catch((err: unknown) => {
    committedReleases = undefined;
    throw err;
  });
  return [...commitPacks(structuredClone(await committedReleases)).packs];
}

/** A loaded pack's identity and design data (tokens, contrast pairs, base CSS, profile), as an author's, with no fonts. */
export function metaOf(pack: ThemePack, over: Partial<PackMeta> = {}): PackMeta {
  // Its built media has no source files to make it from again, so a pack authored from it has none: its content
  // places no sample pictures.
  // Nor its plain-HTML checks, which name its built code and are written when a release is built.
  const { components: _c, previews: _p, digest: _d, source: _s, fonts: _f, media: _m, signed: _g, firstParty: _fp, staticHtml: _h, ...meta } = pack;
  void [_m, _g, _fp, _h];
  void _c;
  void _p;
  void _d;
  void _s;
  void _f;
  // Its kits' covers are drawn when a release is built, never authored.
  const siteKits = meta.siteKits?.map(({ covers: _v, ...kit }) => kit);
  return { ...meta, ...(siteKits ? { siteKits } : {}), fonts: [], ...over };
}

/** Writes managed designs as Foundation's own, on the loaded release's tokens. */
export const FOUNDATION_AUTHOR: PackAuthor = createPack(metaOf(foundation()));

/** The loaded Foundation itself, never the default theme standing in for it. */
function foundation(): ThemePack {
  const pack = findTheme('foundation');
  if (!pack) throw new Error('Foundation is not registered: tests/unit/setup.ts loads it before any test module.');
  return pack;
}

/** The spec of a design, with what a test rarely cares about filled in. */
export type DesignSpec = Omit<ComponentSpec, 'category' | 'tags' | 'icon' | 'description'> & Partial<Pick<ComponentSpec, 'category' | 'tags' | 'icon' | 'description'>>;

/** The spec filled in, with its schemas copied, so a test that changes a definition never changes the spec it came from. */
const filled = (spec: DesignSpec): ComponentSpec => ({
  category: 'content',
  tags: [],
  icon: 'square',
  description: '',
  ...spec,
  properties: structuredClone(spec.properties),
  parts: structuredClone(spec.parts),
  ...(spec.slots ? { slots: structuredClone(spec.slots) } : {}),
  ...(spec.variantAxes ? { variantAxes: structuredClone(spec.variantAxes) } : {}),
  ...(spec.state ? { state: structuredClone(spec.state) } : {})
});

/** A managed design stamped as Foundation's, not added anywhere. */
export function foundationDesign(spec: DesignSpec): ComponentDefinition {
  return FOUNDATION_AUTHOR.managed(filled(spec));
}

/** Add a managed design to the project as its own (`owner: 'project'`), and return it. */
export function projectDesign(state: ProjectState, spec: DesignSpec): ComponentDefinition {
  const def: ComponentDefinition = { ...FOUNDATION_AUTHOR.managed(filled(spec)), owner: 'project' };
  state.components[def.id] = def;
  return def;
}

/**
 * How a test's release reached the app, as the loader marks it (#4981): committed to this repository, installed with
 * SiteOrigin's signature (both first-party), installed unsigned, or a theme author's development build (neither).
 */
export type ReleaseKind = 'committed' | 'signed' | 'unsigned' | 'dev';
const RELEASES: Record<ReleaseKind, Pick<ThemePack, 'source' | 'signed' | 'firstParty'>> = {
  committed: { source: 'bundled', signed: undefined, firstParty: true },
  signed: { source: 'user', signed: true, firstParty: true },
  unsigned: { source: 'user', signed: undefined, firstParty: undefined },
  dev: { source: 'dev', signed: undefined, firstParty: undefined }
};

/** What the loader says of a release that reached the app as `kind`: its source, signature and first-party flag. */
export const releaseAs = (kind: ReleaseKind): Pick<ThemePack, 'source' | 'signed' | 'firstParty'> => ({ ...RELEASES[kind] });

/**
 * Another theme, made of Foundation's own sections named in `componentIds` under its identity
 * (`<id>.<componentId>`), each through `change` (to drop or alter what it declares), and reaching the app as `kind`
 * (committed with it by default): for a test that a feature reads what any first-party theme's sections declare, with
 * nothing in the Builder naming the theme. Register it beside the releases (`registerPacks([...listThemes(), pack])`),
 * and the releases alone again after.
 */
export function foundationAs(id: string, componentIds: readonly string[], change: (c: ComponentDefinition) => ComponentDefinition = (c) => c, kind: ReleaseKind = 'committed'): ThemePack {
  const f = foundation();
  const components = f.components.filter((c) => componentIds.includes(c.componentId)).map((c) => change({ ...structuredClone(c), id: `${id}.${c.componentId}`, provenance: { ...c.provenance!, pack: id } }));
  return { ...f, id, name: id, devOnly: undefined, ...releaseAs(kind), components };
}

/** An author for a small pack of a test's own, on Foundation's tokens under its own identity. */
export function testPack(id: string, over: Partial<PackMeta> = {}): PackAuthor {
  return createPack(metaOf(foundation(), { id, name: id, description: `The ${id} test pack.`, version: '1.0.0', devOnly: undefined, ...over }));
}

/** Register these authored packs after the ones already loaded, with their files; returns them as registered. */
export function registerBeside(...authored: AuthoredPack[]): ThemePack[] {
  const built = authored.map((a) => buildPack(a, ROOT)).map(({ pack, files }) => ({ pack, files: new Map([...files].map(([k, abs]) => [k, fileSource(abs)])) }));
  registerPacks([...listThemes(), ...built.map((b) => b.pack)]);
  for (const { pack, files } of built) registerPackFiles(pack.id, files);
  return built.map((b) => b.pack);
}

/**
 * The loaded themes without the motion style they declare as their default (Foundation's Lift, #3510), for the tests
 * in the file or block that calls this: a site without a style of its own then shows none, as on a theme that declares
 * none, so what those tests check (one effect, a section's own entrance, the site's own style) stands alone. Copies of
 * the packs are registered in their place (the originals are never changed, and caches see a new registry), and the
 * registry as it was comes back once the block is done.
 */
export function withoutThemeMotion(): void {
  let kept: ThemePack[] = [];
  beforeAll(() => {
    kept = [...listThemes()];
    registerPacks(
      kept.map((p) => {
        if (!p.defaults?.motion) return p;
        const { motion: _motion, ...rest } = p.defaults;
        return { ...p, defaults: rest };
      })
    );
  });
  afterAll(() => registerPacks(kept));
}
