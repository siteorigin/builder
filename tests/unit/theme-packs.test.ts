/**
 * Theme packs: authored with createPack, built into release files, registered for the editor, and pinned by
 * projects that use an installed pack. Sites get the pack's fonts as files copied into the project.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { BUNDLED_PACKS, BUNDLED_PACK_IDS, comparePackVersions, PACK_VERSION_RE, type AuthoredPack, type ThemePack } from '@catalogue/pack';
import { P, createPack } from '@catalogue/dsl';
import { builtinFont } from '@catalogue/builtin-fonts';
import {
  defaultTheme,
  NO_THEME,
  findTheme,
  getTheme,
  installedThemeRequirement,
  listThemes,
  registerPacks,
  releasesKeyOf,
  adoptedRelease,
  keptReleases,
  themeLockEntry,
  themePinProblem,
  themeRelease
} from '@catalogue/index';
import { createStarterState, starterProblem } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { FONTS_DIR, generateProject, packFileCopies } from '@generator/index';
import { buildPack, fileSource, writeRelease } from '../../src/main/packs/build';
import { loadPackDir } from '../../src/main/packs/loader';
import { readPackFile, registerPackFiles } from '../../src/main/packs/files';
import { ProjectSession, ThemeUnavailableError } from '../../src/main/project/session';
import { editedGeneratedFile } from '../../src/main/export';
import { sha } from '../../src/main/project/fsutil';
import { ROOT, metaOf, releaseAs, restorePacks } from './fixtures/packs';
import { LOCKED_RELEASES } from '../../scripts/packs/locked-releases';

const dirs: string[] = [];
afterEach(async () => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await restorePacks();
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-theme-packs-'));
  dirs.push(d);
  return d;
};

const spec = {
  componentId: 'promo.note',
  name: 'Note',
  description: 'A short note.',
  category: 'content' as const,
  tags: ['note'],
  icon: 'sticky-note',
  properties: { text: P.str('Text', 'Hello') },
  parts: { root: { nodeId: 'root', label: 'Note' } },
  build: (b: Parameters<Parameters<ReturnType<typeof createPack>['managed']>[0]['build']>[0]) => b.text('root', 'p', { $prop: 'text' })
};

/**
 * A theme the app ships, as it loads it, in the form a pack is authored in: its data and components, with its fonts
 * named from the fonts the app's packs are built with.
 */
function authored(id = 'foundation'): AuthoredPack {
  const pack = findTheme(id)!;
  return { ...metaOf(pack, { fonts: pack.fonts.map((f) => builtinFont(f.name)) }), components: pack.components };
}

/** A third-party pack built from Foundation's components under another identity. */
function studio(over: Partial<AuthoredPack> = {}): AuthoredPack {
  const { components, ...meta } = authored();
  const author = createPack({ ...meta, id: 'studio', name: 'Studio', version: '1.0.0', license: 'MIT', devOnly: undefined, ...over });
  return author.define(components.map((c) => author.adopt(c)));
}

describe('authoring a pack', () => {
  it('stamps every component with the pack it is created from', () => {
    const a = createPack({ ...authored(), id: 'one', version: '1.2.3', license: 'MIT' });
    const b = createPack({ ...authored(), id: 'two', version: '2.0.0', license: 'Apache-2.0' });
    const x = a.managed(spec);
    const y = b.managed(spec);
    expect([x.id, x.provenance, x.license]).toEqual([
      'one.promo.note',
      { pack: 'one', packVersion: '1.2.3', componentId: 'promo.note' },
      'MIT'
    ]);
    expect([y.id, y.provenance, y.license]).toEqual([
      'two.promo.note',
      { pack: 'two', packVersion: '2.0.0', componentId: 'promo.note' },
      'Apache-2.0'
    ]);
    // Everything but the identity is the same component.
    const strip = (d: typeof x) => JSON.stringify({ ...d, id: '', provenance: {}, license: '' });
    expect(strip(x)).toBe(strip(y));
    expect(a.define([x]).components).toEqual([x]);
  });

  it('refuses a component of another pack, or one listed twice', () => {
    const a = createPack({ ...authored(), id: 'one', version: '1.0.0', license: 'MIT' });
    const b = createPack({ ...authored(), id: 'two', version: '1.0.0', license: 'MIT' });
    expect(() => a.define([b.managed(spec)])).toThrow(/does not belong to pack one@1\.0\.0/);
    const x = a.managed(spec);
    expect(() => a.define([x, x])).toThrow(/lists one\.promo\.note twice/);
  });

  it('ships Foundation and its development fixture under their own identities', () => {
    const foundation = findTheme('foundation')!;
    const alt = findTheme('foundation-alt')!;
    expect(foundation.components.map((c) => c.componentId)).toEqual([
      'shell.header',
      'shell.footer',
      'hero.centered',
      'hero.split',
      'hero.screenshot',
      'intro.page',
      'logos.strip',
      'features.grid',
      'features.bento',
      'content.media',
      'features.alternating',
      'tabs.showcase',
      'content.steps-media',
      'content.schedule',
      'content.steps',
      'content.text',
      'stats.row',
      'testimonials.grid',
      'team.grid',
      'pricing.plans',
      'pricing.toggle',
      'pricing.compare',
      'pricing.menu',
      'data.table',
      'faq.list',
      'content.pages',
      'blog.featured',
      'blog.posts',
      'media.gallery',
      'media.carousel',
      'media.video',
      'media.audio',
      'media.map',
      'media.embed',
      'cta.banner',
      'contact.details',
      'contact.form',
      'site.search',
      'shop.product-grid',
      'shop.product-card',
      'shop.collection-grid',
      'shop.search',
      'shop.product-details',
      'layout.section',
      'layout.split',
      'block.feature',
      'block.stat',
      'block.testimonial',
      'block.callout',
      'block.download',
      'block.facts',
      'block.table',
      'block.signup',
      'block.video',
      'block.audio',
      'block.map',
      'block.embed',
      'shop.collection-filters',
      'shop.product-gallery',
      'shop.variant-selector',
      'shop.price',
      'shop.purchase'
    ]);
    expect(alt.components.map((c) => c.componentId)).toEqual(foundation.components.map((c) => c.componentId));
    for (const c of foundation.components)
      expect([c.id, c.provenance?.pack, c.provenance?.packVersion, c.license]).toEqual([
        `foundation.${c.componentId}`,
        'foundation',
        '0.1.0',
        'MIT-0'
      ]);
    for (const [i, c] of alt.components.entries()) {
      expect(c.id).toBe(`foundation-alt.${c.componentId}`);
      expect(c.provenance?.pack).toBe('foundation-alt');
      // The fixture keeps Foundation's contracts under its own identity.
      expect(JSON.stringify({ ...c, id: '', provenance: {} })).toBe(
        JSON.stringify({ ...foundation.components[i], id: '', provenance: {} })
      );
    }
    // The blocks (#664) insert as elements in every theme, so a theme switch keeps where Insert puts them.
    for (const pack of [foundation, alt])
      expect(
        pack.components.filter((c) => c.insertAs === 'element').map((c) => c.componentId),
        pack.id
      ).toEqual([
        'block.feature',
        'block.stat',
        'block.testimonial',
        'block.callout',
        'block.download',
        'block.facts',
        'block.table',
        'block.signup',
        'block.video',
        'block.audio',
        'block.map',
        'block.embed',
        'shop.collection-filters',
        'shop.product-gallery',
        'shop.variant-selector',
        'shop.price',
        'shop.purchase'
      ]);
    expect(foundation.components.filter((c) => c.insertAs !== undefined && c.insertAs !== 'element')).toEqual([]);
    // Every pack BUNDLED_PACKS declares, in its order, each a development fixture or not as declared.
    expect(listThemes().map((p) => ({ id: p.id, devOnly: !!p.devOnly }))).toEqual(BUNDLED_PACKS);
  });
});

describe('a pack release', () => {
  it('loads back with every definition and generated file unchanged', async () => {
    const root = tmp();
    // The themes the app ships, built again from what their releases hold.
    const sources = [authored('foundation'), authored('foundation-alt')];
    const built = sources.map((a) => buildPack(a));
    // Their sample pictures are the committed releases' own files: pictures are made once, from the author's photos.
    for (const b of built) {
      const shipped = findTheme(b.pack.id)!;
      const r = LOCKED_RELEASES.find((x) => x.id === b.pack.id)!;
      const dir = join(ROOT, r.dir, b.pack.id);
      writeRelease(
        join(root, b.pack.id),
        { ...b.pack, media: shipped.media },
        b.files,
        new Map((shipped.media ?? []).map((m) => [m.file, readFileSync(join(dir, m.file))]))
      );
    }
    const loaded = await Promise.all(built.map((b) => loadPackDir(join(root, b.pack.id), { dir: root, source: 'bundled' })));
    for (const [i, l] of loaded.entries()) {
      expect(JSON.stringify(l.pack.components)).toBe(JSON.stringify(sources[i].components));
      expect(l.pack.fonts).toEqual(built[i].pack.fonts);
      // Every file the release ships is its source, byte for byte.
      for (const [rel, abs] of built[i].files) expect(readFileSync(join(root, l.pack.id, rel)).equals(readFileSync(abs)), rel).toBe(true);
    }
    // Same project, generated once with the releases the app ships and once with the ones built again.
    const state = createStarterState('business', 'Parity', false);
    const both = () => [
      ...generateProject(state, { instrument: false }),
      ...generateProject(state, { instrument: true }),
      ...packFileCopies(state).map((c) => [c.path, c.file])
    ];
    const fromSource = both();
    registerPacks(loaded.map((l) => l.pack));
    expect(both()).toEqual(fromSource);
  });
});

describe('the pack registry', () => {
  it('finds packs by ID, falls back to the default theme, and refuses two packs with one ID', () => {
    expect(listThemes().map((t) => t.id)).toEqual(BUNDLED_PACK_IDS);
    expect(defaultTheme().id).toBe('foundation');
    expect(findTheme('nope')).toBeUndefined();
    expect(getTheme('nope').id).toBe('foundation');
    expect(getTheme('foundation-alt').id).toBe('foundation-alt');
    expect(findTheme('foundation-alt')?.devOnly).toBe(true);
    expect(() => registerPacks([...listThemes(), listThemes()[0]])).toThrow(/Two packs have the ID "foundation"/);
    // A fixture is never the default, even listed first: the first pack that is not one is.
    registerPacks([...listThemes()].sort((a, b) => Number(!!b.devOnly) - Number(!!a.devOnly)));
    expect(listThemes()[0].devOnly).toBe(true);
    expect(defaultTheme().id).toBe('foundation');
    expect(getTheme('nope').id).toBe('foundation');
    registerPacks([findTheme('foundation-alt')!, findTheme('foundation')!]);
    expect(defaultTheme().id).toBe('foundation');
    // A fresh install has no theme (#5060): a project is never made with none, and one open read-only for want of its
    // theme is read with the empty stand-in, which no lookup by ID or listing ever offers.
    const state = createStarterState('blank', 'Studio', false, 'foundation');
    registerPacks([]);
    expect(() => defaultTheme()).toThrow(/No theme packs are loaded/);
    expect(getTheme('foundation')).toBe(NO_THEME);
    expect(NO_THEME).toMatchObject({ id: '', tokens: [], components: [] });
    expect(findTheme('')).toBeUndefined();
    expect(listThemes()).toEqual([]);
    // Nothing is made or generated from it: a site would lose every style, or record an empty theme in its lock.
    expect(() => createStarterState('blank', 'Studio', false, 'foundation')).toThrow(/No theme is installed/);
    expect(() => generateProject(state)).toThrow(/The theme "foundation" is not installed/);
  });
});

describe('starting a project on a theme', () => {
  it('starts a new project of either starter, recording the theme chosen and placing only its sections', () => {
    for (const starter of ['business', 'blank'] as const) {
      const s = createStarterState(starter, 'Magazine', false, 'foundation-alt');
      expect(s.site.themeId).toBe('foundation-alt');
      expect(s.themeLock.theme).toEqual({ id: 'foundation-alt', version: '0.1.0' });
      const placed = [...Object.values(s.pages), s.site.shell.header, s.site.shell.footer]
        .flatMap((t) => Object.values(t.nodes))
        .filter((n) => n.kind === 'instance');
      expect(placed.length).toBeGreaterThan(starter === 'business' ? 10 : 1);
      for (const n of placed) expect(n.definitionId).toMatch(/^foundation-alt\./);
      expect(
        validateState(s).filter((d) => d.severity === 'error'),
        starter
      ).toEqual([]);
    }
    // Without a choice, a project starts on the default theme.
    expect(createStarterState('blank', 'Plain', false).site.themeId).toBe('foundation');
  });

  it('names the releases a starter was checked under by ID, version, digest and load order (#5142)', () => {
    const a = { ...getTheme('foundation'), digest: 'aaa' };
    const b = { ...getTheme('foundation'), id: 'second', version: '2.0.0', digest: 'bbb' };
    expect(releasesKeyOf([a, b])).toBe(`foundation@${a.version}#aaa\nsecond@2.0.0#bbb`);
    // The engine takes the first fitting layout in load order, so the same releases in another order are another set.
    expect(releasesKeyOf([b, a])).not.toBe(releasesKeyOf([a, b]));
    expect(releasesKeyOf([{ ...a, digest: 'rebuilt' }, b])).not.toBe(releasesKeyOf([a, b]));
  });

  it('says before anything is made when a theme cannot make a starter', () => {
    expect(starterProblem('business', 'foundation-alt')).toBeNull();
    expect(starterProblem('blank')).toBeNull();
    expect(starterProblem('business', 'nope')).toMatch(/"nope" is not installed/);
    // An installed pack without the split hero can make a blank site, but not the Business starter.
    const { components, ...meta } = authored();
    const author = createPack({ ...meta, id: 'sparse', name: 'Sparse', version: '1.0.0', license: 'MIT' });
    registerPacks([
      ...listThemes(),
      buildPack(author.define(components.filter((c) => c.componentId !== 'hero.split').map((c) => author.adopt(c)))).pack
    ]);
    expect(starterProblem('blank', 'sparse')).toBeNull();
    expect(starterProblem('business', 'sparse')).toMatch(
      /^The Sparse theme cannot make the Business: Site kit Business: the page "home": Sparse has no component "hero\.split"\./
    );
    // One with every section, but a header without the navigation a kit fills in: a blank site places the header as it
    // comes, with no menu, while the Business kit, whose header menu lists its pages, still makes its site.
    const bare = createPack({ ...meta, id: 'bare', name: 'Bare', version: '1.0.0', license: 'MIT' });
    const headless = components.map((c) => {
      const d = bare.adopt(c);
      if (d.componentId === 'shell.header') delete d.properties.links;
      return d;
    });
    registerPacks([...listThemes(), buildPack(bare.define(headless)).pack]);
    expect(starterProblem('blank', 'bare')).toBeNull();
    expect(
      Object.values(createStarterState('business', 'Bare', false, 'bare').site.shell.header.nodes).every(
        (n) => !('props' in n) || !Object.hasOwn(n.props, 'links')
      )
    ).toBe(true);
    // And one whose image section lost the layout the Business starter chooses for it.
    const plain = createPack({ ...meta, id: 'plain', name: 'Plain', version: '1.0.0', license: 'MIT' });
    const fixed = components.map((c) => {
      const d = plain.adopt(c);
      if (d.componentId === 'content.media') delete d.variantAxes!.layout.options['media-end'];
      return d;
    });
    registerPacks([...listThemes(), buildPack(plain.define(fixed)).pack]);
    expect(starterProblem('blank', 'plain')).toBeNull();
    expect(starterProblem('business', 'plain')).toMatch(
      /^The Plain theme cannot make the Business: Site kit Business: the page "home": Content with image has no option "media-end" on "layout"\./
    );
    // A kit that cannot be made is refused on its own; the theme's other kits, and other themes, are still offered.
    const siteKits = meta.siteKits!.map((k) =>
      k.id === 'business' ? { ...k, pages: k.pages.map((p) => (p.key === 'about' ? { ...p, tree: undefined, layout: 'nope' } : p)) } : k
    );
    const broken = createPack({ ...meta, siteKits, id: 'broken', name: 'Broken', version: '1.0.0', license: 'MIT' });
    registerPacks([...listThemes(), buildPack(broken.define(components.map((c) => broken.adopt(c)))).pack]);
    expect(starterProblem('business', 'broken')).toMatch(/^The Broken theme cannot make the Business: Broken has no page layout "nope"\./);
    expect(starterProblem('studio', 'broken')).toBeNull();
    expect(starterProblem('blank', 'broken')).toBeNull();
    expect(starterProblem('business', 'foundation-alt')).toBeNull();
  });
});

/** Register the built-in packs plus an installed pack with this digest. */
function withInstalled(digest: string, over: Partial<AuthoredPack> = {}, kept: ThemePack[] = []): ThemePack {
  const pack: ThemePack = { ...buildPack(studio(over)).pack, ...releaseAs('unsigned'), digest };
  registerPacks([...listThemes().filter((t) => t.source === 'bundled'), pack], kept);
  return pack;
}

/** A release of Studio kept for the projects that adopted it (#5350), not loaded under its ID. */
function studioRelease(digest: string, over: Partial<AuthoredPack> = {}): ThemePack {
  return { ...buildPack(studio(over)).pack, ...releaseAs('unsigned'), digest };
}

describe('pinning an installed pack', () => {
  it('records the exact release of an installed pack, or a committed one SiteOrigin signed, never of an unsigned one', () => {
    withInstalled('d1');
    const foundation = getTheme('foundation');
    const alt = getTheme('foundation-alt');
    // Foundation's committed release is the signed catalogue release (#5459); its development fixture is not signed.
    expect(themeLockEntry(foundation)).toEqual({ id: 'foundation', version: '0.1.0', digest: foundation.digest });
    expect(themeLockEntry(alt)).toEqual({ id: 'foundation-alt', version: alt.version });
    expect(themeLockEntry(getTheme('studio'))).toEqual({ id: 'studio', version: '1.0.0', digest: 'd1' });
    const next = applyOperations(createStarterState('business', 'Pin', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
    expect(next.themeLock.theme).toEqual({ id: 'studio', version: '1.0.0', digest: 'd1' });
    // Back to the signed committed theme, it is pinned to that release; to the unsigned one, the pin goes.
    expect(applyOperations(next, [{ type: 'theme.apply', themeId: 'foundation' }]).state.themeLock.theme).toEqual({
      id: 'foundation',
      version: '0.1.0',
      digest: foundation.digest
    });
    expect(applyOperations(next, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state.themeLock.theme).toEqual({
      id: 'foundation-alt',
      version: alt.version
    });
  });

  it('never lets a built-in theme stand in for an installed pack that had its ID (#390)', () => {
    // A built-in theme took the ID: a project made with an installed pack of that ID records its digest.
    for (const version of ['0.1.0', '2.0.0'])
      expect(
        themePinProblem({ site: { themeId: 'foundation-alt' }, themeLock: { theme: { id: 'foundation-alt', version, digest: 'd1' } } }),
        version
      ).toMatch(/its own release with that ID, which is a different design/);
    expect(
      themePinProblem({ site: { themeId: 'foundation-alt' }, themeLock: { theme: { id: 'foundation-alt', version: '0.1.0' } } })
    ).toBeNull();
    // Unless it is the very release the project recorded: one SiteOrigin signed and installed, committed here (#4981).
    const { version, digest } = getTheme('foundation-alt');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(
      themePinProblem({ site: { themeId: 'foundation-alt' }, themeLock: { theme: { id: 'foundation-alt', version, digest } } })
    ).toBeNull();
    // Edited there, the project stays pinned to that release for the installation it came from; never to another.
    expect(themeLockEntry(getTheme('foundation-alt'), { id: 'foundation-alt', digest })).toEqual({ id: 'foundation-alt', version, digest });
    expect(themeLockEntry(getTheme('foundation-alt'), { id: 'foundation-alt', digest: 'd1' })).toEqual({ id: 'foundation-alt', version });
    expect(themeLockEntry(getTheme('foundation-alt'), { id: 'foundation', digest })).toEqual({ id: 'foundation-alt', version });
    // Nor to a development release, which no pin holds even with the same bytes.
    const devCopy: ThemePack = { ...getTheme('foundation-alt'), source: 'dev' };
    expect(themeLockEntry(devCopy, { id: 'foundation-alt', digest })).toEqual({ id: 'foundation-alt', version });
  });

  it('notices a missing pack, another copy of the same version, or a newer release in place of the one recorded', async () => {
    const state = (digest?: string) => ({
      site: { themeId: 'studio' },
      themeLock: { theme: { id: 'studio', version: '1.0.0', ...(digest ? { digest } : {}) } }
    });
    withInstalled('d1');
    expect(themePinProblem(state('d1'))).toBeNull();
    // An installed pack is only used with a recorded release.
    expect(themePinProblem(state())).toMatch(/does not record which copy/);
    expect(themePinProblem({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'foundation', version: '0.1.0' } } })).toMatch(
      /does not record which copy/
    );
    expect(themePinProblem(state('d0'))).toMatch(/the installed pack with that version is a different copy/);
    // A newer release alone is the project's to take explicitly (#5350), never one it opens with: the command line and the
    // sync script, which can't offer it, take it as before.
    withInstalled('d2', { version: '1.1.0' });
    expect(themePinProblem(state('d0'))).toMatch(/"studio" 1\.0\.0, which is not on this computer: the newer 1\.1\.0 is installed/);
    expect(themePinProblem(state('d0'), { newer: true })).toBeNull();
    // Kept beside it, the release recorded is the one the project has.
    withInstalled('d2', { version: '1.1.0' }, [studioRelease('d0')]);
    expect(themePinProblem(state('d0'))).toBeNull();
    await restorePacks();
    expect(themePinProblem(state('d1'))).toMatch(/theme "studio" 1\.0\.0, which is not installed/);
  });

  it('resolves the release a project adopted by its digest, older or newer than the one loaded under its ID (#5350)', async () => {
    const lock = (version: string, digest: string) => ({
      site: { themeId: 'studio' },
      themeLock: { theme: { id: 'studio', version, digest } }
    });
    // 1.0.0 kept beside the 1.1.0 loaded under the ID, which has another base stylesheet, token default and font.
    const older = studioRelease('d0', { baseCss: 'body { color: teal; }' });
    const newer = withInstalled('d1', { version: '1.1.0', ...onlyInter(), baseCss: 'body { color: red; }' }, [older]);
    // Found by ID, listed and offered: the one loaded.
    expect(findTheme('studio')).toBe(newer);
    expect(listThemes()).not.toContain(older);
    expect(keptReleases()).toEqual([older]);
    expect(keptReleases('studio')).toEqual([older]);
    expect(keptReleases('foundation')).toEqual([]);
    // Found by its exact release: each one, with all it brings.
    expect(themeRelease('studio', 'd0')).toBe(older);
    expect(themeRelease('studio', 'd1')).toBe(newer);
    expect(themeRelease('studio', 'd2')).toBeUndefined();
    expect(themeRelease('foundation', 'd0')).toBeUndefined();
    const adopted = adoptedRelease(lock('1.0.0', 'd0'))!;
    expect(adopted).toBe(older);
    expect(adopted.baseCss).toBe('body { color: teal; }');
    expect(adopted.fonts).toEqual(older.fonts);
    expect(adopted.fonts).not.toEqual(newer.fonts);
    expect(adopted.tokens).toEqual(older.tokens);
    expect(adopted.components.map((c) => c.id)).toEqual(older.components.map((c) => c.id));
    expect(adoptedRelease(lock('1.1.0', 'd1'))).toBe(newer);
    expect(themePinProblem(lock('1.0.0', 'd0'))).toBeNull();
    // A lock whose version and digest don't name one release, or names one that isn't here, has none.
    expect(adoptedRelease(lock('1.1.0', 'd0'))).toBeUndefined();
    expect(themePinProblem(lock('1.1.0', 'd0'))).toMatch(/different copy/);
    expect(adoptedRelease(lock('1.0.5', 'd9'))).toBeUndefined();
    expect(themePinProblem(lock('1.0.5', 'd9'))).toMatch(/1\.0\.5, which is not on this computer: the newer 1\.1\.0 is installed/);
    // A newer release adopted, with only the older one loaded: never stood in for, kept or not.
    withInstalled('d0', {}, [studioRelease('d1', { version: '1.1.0' })]);
    expect(adoptedRelease(lock('1.1.0', 'd1'))?.version).toBe('1.1.0');
    expect(adoptedRelease(lock('1.2.0', 'd2'))).toBeUndefined();
    expect(themePinProblem(lock('1.2.0', 'd2'))).toMatch(/needs "studio" 1\.2\.0 or newer/);
    // A kept release of a theme with none loaded under its ID is no theme to make the site with: the project needs one.
    registerPacks(
      listThemes().filter((t) => t.source === 'bundled'),
      [older]
    );
    expect(themeRelease('studio', 'd0')).toBe(older);
    expect(adoptedRelease(lock('1.0.0', 'd0'))).toBeUndefined();
    expect(themePinProblem(lock('1.0.0', 'd0'))).toMatch(/which is not installed/);
    // A kept copy of the release loaded under the ID is that release, listed once.
    withInstalled('d0', {}, [studioRelease('d0')]);
    expect(keptReleases()).toEqual([]);
    expect(themeRelease('studio', 'd0')).toBe(findTheme('studio'));
    expect(() => registerPacks(listThemes(), [{ ...older, digest: undefined }])).toThrow(/has no digest/);
    await restorePacks();
  });

  it('never pins a development release, which is rebuilt under its version, and never lets one stand in for an installed copy (#3781)', () => {
    // Foundation built from a theme author's checkout, in the shipped release's place for this launch.
    const shipped = getTheme('foundation');
    const devFoundation: ThemePack = { ...shipped, source: 'dev', signed: undefined, digest: 'rebuilt-1' };
    registerPacks(listThemes().map((t) => (t.id === 'foundation' ? devFoundation : t)));
    const made = applyOperations(createStarterState('business', 'Dev', false), [{ type: 'theme.apply', themeId: 'foundation' }]).state;
    expect(themeLockEntry(devFoundation)).toEqual({ id: 'foundation', version: shipped.version });
    expect(made.themeLock.theme).toEqual({ id: 'foundation', version: shipped.version });
    // Every copy of the app has Foundation: an editable export of the project needs nothing installed.
    expect(installedThemeRequirement(made)).toBeNull();
    // Rebuilt under the same version: the project still opens with it, and with the shipped release once it is gone.
    registerPacks(listThemes().map((t) => (t.id === 'foundation' ? { ...devFoundation, digest: 'rebuilt-2' } : t)));
    expect(themePinProblem(made)).toBeNull();
    registerPacks(listThemes().map((t) => (t.id === 'foundation' ? shipped : t)));
    expect(themePinProblem(made)).toBeNull();
    // A project made with an installed copy of a theme is not opened with a development release of that ID.
    registerPacks([...listThemes(), { ...buildPack(studio()).pack, ...releaseAs('dev'), digest: 'dev' }]);
    expect(
      themePinProblem({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0', digest: 'd1' } } })
    ).toMatch(/a development release with that ID is loaded in its place/);
    expect(themePinProblem({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0' } } })).toBeNull();
    // Nor does an editable export tell its recipient to install it: an installed release would not open a project with no digest pin.
    expect(installedThemeRequirement({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.0.0' } } })).toBeNull();
  });

  it('never lets an older installed release stand in for the one the project recorded (#1493)', async () => {
    const state = (version: string) => ({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version, digest: 'd0' } } });
    withInstalled('d1', { version: '1.1.0' });
    for (const recorded of ['1.2.0', '1.1.1', '1.10.0', '2.0.0'])
      expect(themePinProblem(state(recorded)), recorded).toMatch(
        new RegExp(`needs "studio" ${recorded.replace(/\./g, '\\.')} or newer, but the installed copy is 1\\.1\\.0`)
      );
    // A newer installed release, or the release of a prerelease the project recorded, is newer: one the project may take
    // explicitly (#5350), and one the command line takes.
    for (const recorded of ['1.0.9', '1.1.0-beta.2', '0.9.0']) {
      expect(themePinProblem(state(recorded)), recorded).toMatch(/is not on this computer: the newer 1\.1\.0 is installed/);
      expect(themePinProblem(state(recorded), { newer: true }), recorded).toBeNull();
    }
    // An installed prerelease is older than its release.
    withInstalled('d1', { version: '1.2.0-rc.1' });
    expect(themePinProblem(state('1.2.0'))).toMatch(/needs "studio" 1\.2\.0 or newer, but the installed copy is 1\.2\.0-rc\.1/);
    expect(themePinProblem(state('1.2.0'), { newer: true })).toMatch(/or newer/);
    expect(themePinProblem(state('1.2.0-rc.0'), { newer: true })).toBeNull();
    expect(themePinProblem(state('1.2.0-rc.2'))).toMatch(/or newer/);
    await restorePacks();
  });

  it('orders pack versions by semver precedence and names each release one way', async () => {
    const ascending = [
      '0.9.0',
      '1.0.0-1',
      '1.0.0-2',
      '1.0.0-10',
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.10',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.2.0',
      '1.10.0',
      '2.0.0'
    ];
    for (const [i, a] of ascending.entries())
      for (const [j, b] of ascending.entries()) expect(Math.sign(comparePackVersions(a, b)), `${a} vs ${b}`).toBe(Math.sign(i - j));
    for (const v of ascending) expect(PACK_VERSION_RE.test(v), v).toBe(true);
    // Past 2^53 numbers still rank exactly, in the core and in a prerelease.
    expect(comparePackVersions('9007199254740992.1.0', '9007199254740993.0.0')).toBeLessThan(0);
    expect(comparePackVersions('1.0.0-9007199254740993', '1.0.0-9007199254740992')).toBeGreaterThan(0);
    expect(comparePackVersions(`1.0.0-${'9'.repeat(400)}`, `1.0.0-${'9'.repeat(401)}`)).toBeLessThan(0);
    // Leading zeros and empty parts would give one release two spellings, and the same-version check would miss it.
    for (const v of ['1.02.0', '01.2.0', '1.2.00', '1.2.0-01', '1.2.0-', '1.2.0-a..b', '1.2', 'v1.2.0'])
      expect(PACK_VERSION_RE.test(v), v).toBe(false);
    withInstalled('d1', { version: '1.1.0' });
    expect(
      themePinProblem({ site: { themeId: 'studio' }, themeLock: { theme: { id: 'studio', version: '1.02.0', digest: 'd0' } } })
    ).toMatch(/records "1\.02\.0", which is not a release version/);
    // A lock edited by hand into another type is refused the same way, never thrown on.
    expect(
      themePinProblem({
        site: { themeId: 'studio' },
        themeLock: { theme: { id: 'studio', version: ['1.2.0'] as unknown as string, digest: 'd0' } }
      })
    ).toMatch(/which is not a release version/);
    await restorePacks();
  });

  it('opens a project whose theme is not installed read-only', async () => {
    const d = tmp();
    withInstalled('d1');
    const state = applyOperations(createStarterState('business', 'Gone', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
    await (await ProjectSession.create(d, state)).close();
    await restorePacks();
    const theme = readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8');
    const err = await ProjectSession.open(d, 'test').catch((e) => e);
    expect(err).toBeInstanceOf(ThemeUnavailableError);
    expect((err as Error).message).toMatch(/uses the theme "studio" 1\.0\.0, which is not installed/);
    expect(readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8')).toBe(theme);
  });

  it('lets an install repair a project open read-only for want of its theme, and keeps the theme of any other (#4987)', async () => {
    const d = tmp();
    withInstalled('d1');
    const state = applyOperations(createStarterState('business', 'Repair', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
    await (await ProjectSession.create(d, state)).close();
    try {
      await restorePacks();
      const missing = await ProjectSession.openReadOnly(d, { reason: 'Its theme is not installed.', canUnlock: false });
      try {
        // It still uses the theme, but nothing of it comes from the themes here: installing the release it pins repairs it.
        expect(missing.themeIdsInUse()).toEqual(['studio']);
        expect(missing.themeIdsInstallsKeep()).toEqual([]);
        // Another copy of the release it pins is not the one it needs either.
        withInstalled('d2');
        expect(missing.themeIdsInstallsKeep()).toEqual([]);
        // Once the release it pins is here, it holds the theme as any open project does.
        withInstalled('d1');
        expect(missing.themeIdsInstallsKeep()).toEqual(['studio']);
      } finally {
        await missing.close();
      }
      // Open to edit, or read-only for another reason (another app holds it), the project keeps its theme.
      const editable = await ProjectSession.open(d, 'test');
      expect(editable.themeIdsInstallsKeep()).toEqual(['studio']);
      await editable.close();
      const locked = await ProjectSession.openReadOnly(d, { reason: 'Another app is editing it.', canUnlock: true });
      expect(locked.themeIdsInstallsKeep()).toEqual(['studio']);
      await locked.close();
    } finally {
      await restorePacks();
    }
  });

  it('refuses to undo back to a theme that is no longer installed', async () => {
    const d = tmp();
    withInstalled('d1');
    const s = await ProjectSession.create(d, createStarterState('business', 'Undo', false));
    expect((await s.apply({ operations: [{ type: 'theme.apply', themeId: 'studio' }] }, { label: 'Studio' })).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'theme.apply', themeId: 'foundation' }] }, { label: 'Foundation' })).ok).toBe(true);
    await restorePacks();
    const theme = readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8');
    const r = await s.undo();
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/Cannot undo "Foundation": This project uses the theme "studio"[^]*not installed/);
    expect(s.state.site.themeId).toBe('foundation');
    expect(readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8')).toBe(theme);
    await s.close();
  });

  it('opens a project read-only rather than restyle it from another copy of its pack', async () => {
    const d = tmp();
    withInstalled('d1');
    const s = await ProjectSession.create(
      d,
      applyOperations(createStarterState('business', 'Pinned', false), [{ type: 'theme.apply', themeId: 'studio' }]).state
    );
    await s.close();
    const theme = readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8');
    withInstalled('d2', { baseCss: 'body { color: red; }' });
    const err = await ProjectSession.open(d, 'test').catch((e) => e);
    expect(err).toBeInstanceOf(ThemeUnavailableError);
    expect(readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8')).toBe(theme);
    withInstalled('d1');
    await (await ProjectSession.open(d, 'test')).close();
  });

  it('opens a project read-only rather than restyle it from an older release of its pack (#1493)', async () => {
    const d = tmp();
    withInstalled('d1', { version: '1.2.0' });
    const s = await ProjectSession.create(
      d,
      applyOperations(createStarterState('business', 'Older', false), [{ type: 'theme.apply', themeId: 'studio' }]).state
    );
    await s.close();
    const theme = readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8');
    withInstalled('d0', { version: '1.1.0', baseCss: 'body { color: red; }' });
    const err = await ProjectSession.open(d, 'test').catch((e) => e);
    expect(err).toBeInstanceOf(ThemeUnavailableError);
    expect((err as Error).message).toMatch(/needs "studio" 1\.2\.0 or newer, but the installed copy is 1\.1\.0/);
    expect(readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8')).toBe(theme);
    // A newer release alone doesn't (#5350): the project is updated to it only when its author asks.
    withInstalled('d3', { version: '1.2.1' });
    expect(await ProjectSession.open(d, 'test').catch((e) => e)).toBeInstanceOf(ThemeUnavailableError);
    expect(readFileSync(join(d, 'src/lib/siteorigin/styles/theme.css'), 'utf8')).toBe(theme);
    // With the release it adopted kept beside the newer one, it opens to edit.
    withInstalled('d3', { version: '1.2.1' }, [studioRelease('d1', { version: '1.2.0' })]);
    await (await ProjectSession.open(d, 'test')).close();
  });
});

const inter = builtinFont('Inter');
// Studio ships Inter only, and sets its display font to it.
const onlyInter = () => ({
  fonts: [inter],
  tokens: authored().tokens.map((t) => (t.id === 'font.display' ? { ...t, value: inter.stack } : t))
});

describe('reloading development themes (#3781)', () => {
  it('makes the open project’s files again from its rebuilt theme, and works out its theme updates afresh', async () => {
    const d = tmp();
    // Made with a development release of Foundation, which no digest pins: it follows each rebuild.
    const shipped = getTheme('foundation');
    registerPacks(listThemes().map((t) => (t.id === 'foundation' ? { ...shipped, source: 'dev' as const, signed: undefined } : t)));
    const made = createStarterState('business', 'Reload', false);
    expect(made.themeLock.theme).toEqual({ id: 'foundation', version: shipped.version });
    const s = await ProjectSession.create(d, made);
    try {
      // Worked out once under the release it was made with, so a reload that kept it would offer nothing.
      expect(s.themeUpdates()).toEqual({ available: [], kept: [] });
      const theme = join(d, 'src/lib/siteorigin/styles/theme.css');
      expect(readFileSync(theme, 'utf8')).not.toContain('.so-rebuilt');
      const placed = Object.values(s.state.components).filter((c) => c.owner === 'theme' && !c.dependencies?.length);
      expect(placed.length).toBeGreaterThan(0);
      // Rebuilt under the same version: other base CSS, and another description for every component the site places.
      const rebuilt: ThemePack = {
        ...shipped,
        source: 'dev',
        signed: undefined,
        digest: 'rebuilt',
        baseCss: `${shipped.baseCss}\n.so-rebuilt { color: red; }\n`,
        components: shipped.components.map((c) =>
          placed.some((p) => p.id === c.id) ? { ...c, description: `${c.description ?? ''} Rebuilt.` } : c
        )
      };
      registerPacks(listThemes().map((t) => (t.id === 'foundation' ? rebuilt : t)));
      const revision = s.revision;
      const events: unknown[] = [];
      s.on('changed', (e) => events.push(e));
      expect(await s.themesReloaded()).toBe(true);
      expect(readFileSync(theme, 'utf8')).toContain('.so-rebuilt');
      // Said as a change at the same revision, naming the theme's files, so the editor and the preview follow.
      expect(events).toEqual([
        expect.objectContaining({
          revision,
          changedDocs: [],
          label: 'Reload themes',
          source: 'system',
          changedFiles: expect.arrayContaining([expect.stringMatching(/theme\.css$/)])
        })
      ]);
      expect(s.themeUpdates().available.length).toBeGreaterThan(0);
      expect(s.themeUpdates().available.every((u) => placed.some((p) => p.id === u.id))).toBe(true);
      // The project's own documents are as they were: placed components keep their copies until updated.
      expect(s.state.components[placed[0].id]).toEqual(placed[0]);
      // With no AI run holding a checkpoint, the project needs its own theme alone.
      expect(s.themeIdsInUse()).toEqual(['foundation']);
    } finally {
      await s.close();
    }
  });
});

describe('a new project', () => {
  it('records the theme it is made with when the default is not installed', () => {
    registerPacks([findTheme('foundation-alt')!]);
    const s = createStarterState('blank', 'Fallback', false);
    expect(s.site.themeId).toBe('foundation-alt');
    expect(s.themeLock.theme.id).toBe('foundation-alt');
    expect(themePinProblem(s)).toBeNull();
  });
});

describe('switching to a pack with other fonts', () => {
  it('takes the new theme’s fonts where the site kept the defaults', () => {
    const studioPack = withInstalled('d1', onlyInter());
    const next = applyOperations(createStarterState('business', 'Fonts', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
    expect(packFileCopies(next)).toEqual(
      studioPack.fonts[0].faces.map((f) => ({ path: `${FONTS_DIR}/${f.file.slice('fonts/'.length)}`, pack: 'studio', file: f.file }))
    );
  });

  it('is not blocked by text that only mentions a font, nor by a font the project imported itself', () => {
    withInstalled('d1', onlyInter());
    const s = createStarterState('business', 'Fonts', false);
    const hero = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'instance')!;
    (hero as { props: Record<string, unknown> }).props.heading = 'Set in Lora Variable, our favourite';
    expect(applyOperations(s, [{ type: 'theme.apply', themeId: 'studio' }]).state.site.themeId).toBe('studio');
    const own = createStarterState('business', 'Fonts', false);
    own.assets.assets['f1'] = {
      id: 'f1',
      name: 'Lora',
      file: 'static/assets/lora-aaaaaaaa.woff2',
      mime: 'font/woff2',
      bytes: 1,
      hash: 'x',
      kind: 'font',
      createdAt: '',
      font: { family: 'Lora Variable', weight: '400', style: 'normal' }
    };
    own.tokens.overrides['font.body'] = "'Lora Variable', serif";
    expect(applyOperations(own, [{ type: 'theme.apply', themeId: 'studio' }]).state.site.themeId).toBe('studio');
  });

  it.each([
    ['on an element', 'Playfair Display, serif'],
    ['on an element, spaced as CSS allows', 'Playfair  Display  Variable, serif']
  ])('is refused for a font chosen %s', (_how, value) => {
    withInstalled('d1', onlyInter());
    const s = createStarterState('business', 'Fonts', false);
    const hero = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'instance')!;
    const styled = applyOperations(s, [
      {
        type: 'node.setStyle',
        owner: { kind: 'page', id: s.site.homePageId },
        nodeId: hero.id,
        partId: 'heading',
        scope: 'base',
        property: 'fontFamily',
        value
      }
    ]).state;
    expect(packFileCopies(styled).some((c) => c.file.includes('playfair'))).toBe(true);
    expect(() => applyOperations(styled, [{ type: 'theme.apply', themeId: 'studio' }])).toThrow(
      /Playfair Display: your site uses this font/
    );
  });

  it('is refused for a font chosen in a font token the theme names otherwise', () => {
    // "Serif" ships Lora and Inter, and keeps its body font in "type.body"; Studio ships Inter only.
    const { components, ...meta } = authored();
    const serifAuthor = createPack({
      ...meta,
      id: 'serif',
      name: 'Serif',
      version: '1.0.0',
      license: 'MIT',
      fonts: meta.fonts.filter((f) => ['Inter', 'Lora'].includes(f.name)),
      tokens: [...meta.tokens, { id: 'type.body', label: 'Body', group: 'font', value: inter.stack }]
    });
    const serif: ThemePack = {
      ...buildPack(serifAuthor.define(components.map((c) => serifAuthor.adopt(c)))).pack,
      ...releaseAs('unsigned'),
      digest: 's1'
    };
    const studioPack = withInstalled('d1', onlyInter());
    registerPacks([...listThemes(), serif]);
    const onSerif = applyOperations(createStarterState('business', 'Fonts', false), [{ type: 'theme.apply', themeId: 'serif' }]).state;
    expect(studioPack.fonts.map((f) => f.name)).toEqual(['Inter']);
    const chose = applyOperations(onSerif, [{ type: 'token.set', tokenId: 'type.body', value: 'Lora' }]).state;
    expect(() => applyOperations(chose, [{ type: 'theme.apply', themeId: 'studio' }])).toThrow(/Lora: your site uses this font/);
  });

  it('counts an imported font chosen in a font token the theme names otherwise, and settles it when the font goes', () => {
    // Issue 247: a use the count missed let the font go without the author seeing what changes.
    const { components, ...meta } = authored();
    const serifAuthor = createPack({
      ...meta,
      id: 'serif',
      name: 'Serif',
      version: '1.0.0',
      license: 'MIT',
      tokens: [...meta.tokens, { id: 'type.body', label: 'Body', group: 'font', value: inter.stack }]
    });
    registerPacks([
      ...listThemes(),
      { ...buildPack(serifAuthor.define(components.map((c) => serifAuthor.adopt(c)))).pack, ...releaseAs('unsigned'), digest: 's1' }
    ]);
    const face = {
      id: 'f1',
      name: 'Brand',
      file: 'static/assets/brand-aaaaaaaa.woff2',
      mime: 'font/woff2',
      bytes: 1,
      hash: 'x',
      kind: 'font' as const,
      createdAt: '',
      font: { family: 'Brand Sans', weight: '400', style: 'normal' as const }
    };
    const s = applyOperations(createStarterState('business', 'Fonts', false), [
      { type: 'theme.apply', themeId: 'serif' },
      { type: 'asset.add', asset: face },
      { type: 'token.set', tokenId: 'type.body', value: "'Brand Sans', Georgia, serif" }
    ]).state;
    expect(assetUsages(s).f1).toBe(1);
    expect(() => applyOperations(s, [{ type: 'asset.remove', assetId: 'f1' }])).toThrow(/This font is used 1 time/);
    const gone = applyOperations(s, [{ type: 'asset.remove', assetId: 'f1', fontUses: 'fallback' }]).state;
    expect(gone.tokens.overrides['type.body']).toBe('Georgia, serif');
  });

  it('reads a project code component for the fonts it names, and not for longer names that contain one', () => {
    withInstalled('d1', onlyInter());
    const withSource = (css: string) =>
      applyOperations(createStarterState('business', 'Fonts', false), [
        { type: 'component.createCode', name: 'Banner', source: `<p>Hi</p>\n<style>${css}</style>`, properties: {} }
      ]).state;
    expect(() =>
      applyOperations(withSource("p { font-family: 'Lora  Variable', serif; }"), [{ type: 'theme.apply', themeId: 'studio' }])
    ).toThrow(/Lora: your site uses this font, which Studio does not include/);
    expect(
      applyOperations(withSource('p { font-family: var(--font-lora-variable), Lora_Variable_Alt, Lora VariableExtended; }'), [
        { type: 'theme.apply', themeId: 'studio' }
      ]).state.site.themeId
    ).toBe('studio');
  });

  it('is refused for a font chosen in a text style', () => {
    withInstalled('d1', onlyInter());
    const styled = applyOperations(createStarterState('business', 'Fonts', false), [
      { type: 'token.set', tokenId: 'text.h1', value: { family: 'Space Grotesk' } }
    ]).state;
    expect(() => applyOperations(styled, [{ type: 'theme.apply', themeId: 'studio' }])).toThrow(/Space Grotesk: your site uses this font/);
  });

  it('refuses, naming the font, when the site chose a font the new theme does not ship', () => {
    withInstalled('d1', onlyInter());
    const chose = applyOperations(createStarterState('business', 'Fonts', false), [
      { type: 'token.set', tokenId: 'font.display', value: 'Lora' }
    ]).state;
    expect(() => applyOperations(chose, [{ type: 'theme.apply', themeId: 'studio' }])).toThrow(
      /Lora: your site uses this font, which Studio does not include/
    );
    // Back on a font the new theme has, the switch goes ahead.
    const back = applyOperations(chose, [{ type: 'token.set', tokenId: 'font.display', value: 'Inter' }]).state;
    expect(applyOperations(back, [{ type: 'theme.apply', themeId: 'studio' }]).state.site.themeId).toBe('studio');
  });
});

/**
 * Foundation's validated inventory, with Inter's Latin face now read from a copy that changed on disk after
 * validation (as if the pack's file were replaced while the app ran).
 */
function changedOnDisk(scratch: string) {
  const release = join(ROOT, 'resources', 'packs', 'foundation');
  const listed = (JSON.parse(readFileSync(join(release, 'pack.json'), 'utf8')) as { files: Record<string, unknown> }).files;
  const files = new Map(Object.keys(listed).map((rel) => [rel, join(release, rel)]));
  const changed = join(scratch, '.changed-inter.woff2');
  const bytes = readFileSync(files.get('fonts/inter-latin-wght-normal.woff2')!);
  bytes[bytes.length - 1] ^= 0xff;
  writeFileSync(changed, bytes);
  return new Map(
    [...files].map(([rel, abs]) => [
      rel,
      rel === 'fonts/inter-latin-wght-normal.woff2' ? { ...fileSource(abs), abs: changed } : fileSource(abs)
    ])
  );
}

describe("a site's theme fonts", () => {
  const fontPaths = (d: string, state: ProjectState) => packFileCopies(state).map((c) => join(d, c.path));

  it('are copied into the project byte for byte, listed as generated, and follow font changes', async () => {
    const d = tmp();
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const copies = packFileCopies(s.state);
    expect(copies.length).toBeGreaterThan(0);
    const manifest = () => JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files as Record<string, string>;
    for (const c of copies) {
      const bytes = readFileSync(join(d, c.path));
      expect(bytes.equals(await readPackFile(c.pack, c.file))).toBe(true);
      expect(manifest()[c.path]).toBe(sha(bytes));
    }
    expect(readFileSync(join(d, FONTS_DIR, 'NOTICE.txt'), 'utf8')).toMatch(/Fraunces \(OFL-1\.1\)/);
    // The export's check that nothing generated was edited reads fonts as bytes.
    expect(await editedGeneratedFile(d)).toBeNull();

    await s.apply({ operations: [{ type: 'token.set', tokenId: 'font.display', value: 'Lora' }] }, { label: 'Font' });
    expect(fontPaths(d, s.state).some((p) => p.includes('lora-latin-wght'))).toBe(true);
    expect(existsSync(join(d, FONTS_DIR, 'lora-latin-wght-normal.woff2'))).toBe(true);
    expect(existsSync(join(d, FONTS_DIR, 'fraunces-latin-wght-normal.woff2'))).toBe(false);
    expect(Object.keys(manifest()).some((p) => p.includes('fraunces'))).toBe(false);
    // Exactly the faces now in use are on disk and claimed, each the pack's own bytes.
    const onDisk = readdirSync(join(d, FONTS_DIR))
      .filter((f) => f.endsWith('.woff2'))
      .map((f) => `${FONTS_DIR}/${f}`)
      .sort();
    expect(onDisk).toEqual(
      packFileCopies(s.state)
        .map((c) => c.path)
        .sort()
    );
    expect(
      Object.keys(manifest())
        .filter((p) => p.startsWith(`${FONTS_DIR}/`) && p.endsWith('.woff2'))
        .sort()
    ).toEqual(onDisk);
    for (const c of packFileCopies(s.state)) {
      const bytes = readFileSync(join(d, c.path));
      expect(bytes.equals(await readPackFile(c.pack, c.file))).toBe(true);
      expect(manifest()[c.path]).toBe(sha(bytes));
    }
    await s.close();
  });

  it('keep the claim a publication that stopped part way left, when the pack cannot supply the file again', async () => {
    const d = tmp();
    await (await ProjectSession.create(d, createStarterState('business', 'Fonts', false))).close();
    const path = `${FONTS_DIR}/inter-latin-wght-normal.woff2`;
    const disk = sha(readFileSync(join(d, path)));
    // The older hash is still the settled one; the newer one, already on disk, is only pending.
    const m = JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8'));
    m.files[path] = 'a'.repeat(64);
    m.pending = { [path]: disk };
    writeFileSync(join(d, 'siteorigin/generated-manifest.json'), JSON.stringify(m));
    registerPackFiles('foundation', changedOnDisk(d));
    const s = await ProjectSession.open(d, 'test');
    expect(JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path]).toBe(disk);
    expect(await editedGeneratedFile(d)).toBeNull();
    await s.close();
  });

  it('keep a copy the pack can no longer supply, rather than delete it', async () => {
    const d = tmp();
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const path = `${FONTS_DIR}/inter-latin-wght-normal.woff2`;
    const original = readFileSync(join(d, path));
    const before = JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path];
    // The pack's copy no longer matches what was validated (it changed on disk after startup).
    registerPackFiles('foundation', changedOnDisk(d));
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(readFileSync(join(d, path)).equals(original)).toBe(true);
    expect(JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path]).toBe(before);
    expect(await editedGeneratedFile(d)).toBeNull();
    await s.close();
  });

  it('keep claiming a copy that has gone missing while the pack cannot supply it, so the export notices', async () => {
    const d = tmp();
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const path = `${FONTS_DIR}/inter-latin-wght-normal.woff2`;
    rmSync(join(d, path));
    registerPackFiles('foundation', changedOnDisk(d));
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path]).toBeTruthy();
    expect(await editedGeneratedFile(d)).toBe(path);
    await s.close();
  });

  it("never keep another theme's file under a new theme's name", async () => {
    const d = tmp();
    // Studio's Inter face shares Foundation's file name, but is not the same file, and cannot be read.
    const studioPack = withInstalled('d1', onlyInter());
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const path = `${FONTS_DIR}/inter-latin-wght-normal.woff2`;
    expect(existsSync(join(d, path))).toBe(true);
    registerPackFiles(
      'studio',
      new Map(studioPack.fonts[0].faces.map((f) => [f.file, { abs: join(d, 'missing.woff2'), size: 1, sha256: 'b'.repeat(64) }]))
    );
    expect((await s.apply({ operations: [{ type: 'theme.apply', themeId: 'studio' }] }, { label: 'Studio' })).ok).toBe(true);
    expect(existsSync(join(d, path))).toBe(false);
    expect(JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path]).toBeUndefined();
    await s.close();
  });

  it('leave an obsolete font that was edited outside the app where it is', async () => {
    const d = tmp();
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const path = `${FONTS_DIR}/fraunces-latin-wght-normal.woff2`;
    writeFileSync(join(d, path), Buffer.from('wOF2 my own'));
    await s.apply({ operations: [{ type: 'token.set', tokenId: 'font.display', value: 'Lora' }] }, { label: 'Font' });
    expect(readFileSync(join(d, path)).toString()).toBe('wOF2 my own');
    expect(JSON.parse(readFileSync(join(d, 'siteorigin/generated-manifest.json'), 'utf8')).files[path]).toBeUndefined();
    await s.close();
  });

  it('keep a font file edited outside the app, and restore it on request', async () => {
    const d = tmp();
    const s = await ProjectSession.create(d, createStarterState('business', 'Fonts', false));
    const path = `${FONTS_DIR}/inter-latin-wght-normal.woff2`;
    const original = readFileSync(join(d, path));
    writeFileSync(join(d, path), Buffer.from('wOF2 replaced'));
    expect(await editedGeneratedFile(d)).toBe(path);
    await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename' });
    expect(readFileSync(join(d, path)).toString()).toBe('wOF2 replaced');
    expect(s.conflicts.some((c) => c.path === path)).toBe(true);
    await s.restoreGeneratedFile(path);
    expect(readFileSync(join(d, path)).equals(original)).toBe(true);
    expect(await editedGeneratedFile(d)).toBeNull();
    await s.close();
  });
});
