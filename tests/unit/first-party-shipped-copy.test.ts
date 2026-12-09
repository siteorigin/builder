/**
 * What a section's theme declares about its code (its copy, outline, paint and clipped pictures) counts on a
 * definition that is exactly one a first-party release ships (#4984): a release committed to this repository, or one
 * installed with SiteOrigin's signature (#4981), as every first-party theme, Foundation included, will be once themes
 * are downloaded from the catalogue (#4976). An unsigned installed release, a development build, and a definition the
 * project changed still match nothing, and a definition is only ever matched against its own release's copy.
 */
import { cpSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps } from '@engine/copy-editor';
import {
  bundledClippedPictures,
  bundledCode,
  bundledCopyFields,
  bundledPaint,
  bundledRendering,
  otherReleaseDefinitions,
  rendersAsShipped,
  shippedAsIs,
  shippedHashes,
  shippedOnceSlots,
  withShippedCode
} from '@engine/shipped-copy';
import { themeUpdates } from '@engine/theme-updates';
import { otherReleaseSections } from '../../src/renderer/src/lib/other-release-sections';
import { bundledOutline, shippedOutline } from '@generator/shipped-outlines';
import { documentMarkdown } from '@generator/llms';
import { loadPackDir, packCode } from '../../src/main/packs/loader';
import { PACK_SIGNATURE, trustPackKeyForTests } from '../../src/main/packs/signing';
import { signRelease, TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { releaseAs, restorePacks, ROOT } from './fixtures/packs';

const roots: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-first-party-'));
  roots.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  await restorePacks();
});

/** A release in `dir`, loaded as the app loads an installed one, with the test's key trusted while it loads. */
async function installed(dir: string, reviewed: ReadonlySet<string> = new Set()): Promise<ThemePack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return (await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, reviewed)).pack;
  } finally {
    untrust();
  }
}

/** The committed Foundation as the catalogue publishes it: every file of the release byte for byte, and a `pack.sig` beside them. */
async function downloadedFoundation(): Promise<ThemePack> {
  const dir = join(tmp(), 'foundation');
  cpSync(join(ROOT, 'resources', 'packs', 'foundation'), dir, { recursive: true });
  signRelease(dir);
  return installed(dir);
}

/** Run `fn` with `packs` registered as the catalogue, and the committed releases alone again after. */
async function withCatalogue<T>(packs: ThemePack[], fn: () => T): Promise<T> {
  registerPacks(packs);
  try {
    return fn();
  } finally {
    await restorePacks();
  }
}

/** A business site switched to the theme `id` as the app switches one (theme.apply). */
const siteOn = (id: string): ProjectState =>
  applyOperations(createStarterState('business', 'Harbour', false), [{ type: 'theme.apply', themeId: id }]).state;

const homeMarkdown = (state: ProjectState) => documentMarkdown(state, { kind: 'page', pageId: state.site.homePageId }, '/');

/** The project's code sections from the theme `pack`. */
const sectionsOf = (state: ProjectState, pack: string) =>
  Object.values(state.components).filter((d) => d.kind === 'code' && d.owner === 'theme' && d.provenance?.pack === pack);

/** Everything a site's sections get from what their theme declares, as each feature reads it. */
function grants(state: ProjectState) {
  const code = Object.values(state.components).filter((d) => d.kind === 'code' && d.owner === 'theme');
  const by = <T>(read: (d: ComponentDefinition) => T, keep: (v: T) => boolean) =>
    Object.fromEntries(code.flatMap((d) => (keep(read(d)) ? [[d.id, read(d)]] : [])));
  return {
    copy: copyEditableProps(state),
    copyFields: by(bundledCopyFields, (v) => v.length > 0),
    clipped: by(bundledClippedPictures, (v) => v.length > 0),
    paint: by(bundledPaint, (v) => v !== undefined),
    once: by(shippedOnceSlots, (v) => v.length > 0),
    asShipped: by(shippedAsIs, Boolean),
    rendersAsShipped: by(rendersAsShipped, Boolean),
    outline: by((d) => !!bundledOutline(state, d), Boolean),
    searchOutline: by((d) => !!shippedOutline(state, d), Boolean),
    hashes: shippedHashes(state),
    markdown: homeMarkdown(state)
  };
}

/** That a site's sections get nothing from what their theme declares. */
function expectNothing(g: ReturnType<typeof grants>) {
  expect(g.copyFields).toEqual({});
  expect(g.outline).toEqual({});
  expect(g.paint).toEqual({});
  expect(g.clipped).toEqual({});
  expect(g.hashes).toEqual({});
  expect(Object.values(g.copy).flat()).toEqual([]);
  // Its words are its code's alone, which the Markdown copy cannot read.
  expect(g.markdown).not.toContain('Boats built by hand');
}

describe('Foundation downloaded from the catalogue (#4984)', () => {
  it('gives a site built on it the copy editing, outlines and the rest the committed release gives', async () => {
    const committed = siteOn('foundation');
    const before = grants(committed);
    // What the committed release grants, so the comparison below is of something.
    expect(Object.keys(before.copyFields).length).toBeGreaterThan(5);
    expect(Object.keys(before.outline).length).toBeGreaterThan(3);
    expect(Object.keys(before.searchOutline).length).toBeGreaterThan(3);
    expect(Object.keys(before.paint).length).toBeGreaterThan(1);
    expect(Object.keys(before.hashes).length).toBeGreaterThan(5);
    expect(Object.values(before.copy).flat().length).toBeGreaterThan(5);

    const downloaded = await downloadedFoundation();
    expect(downloaded).toMatchObject({ id: 'foundation', source: 'user', signed: true, firstParty: true });
    const others = listThemes().filter((t) => t.id !== 'foundation');
    await withCatalogue([downloaded, ...others], () => {
      expect(findTheme('foundation')).toBe(downloaded);
      // The same site, and one made anew on the downloaded release, read exactly as on the committed one.
      expect(grants(committed)).toEqual(before);
      expect(grants(siteOn('foundation'))).toEqual(before);
      // A guest is given the downloaded release's own code back, by the whole definition's hash.
      const [id, hash] = Object.entries(before.hashes)[0];
      const { source: _source, ...sent } = committed.components[id];
      const back = withShippedCode({ [id]: sent as ComponentDefinition }, { [id]: hash });
      expect(back[id]).toBe(downloaded.components.find((c) => c.id === id));
    });
  });
});

describe('another theme installed from a release (#4984)', () => {
  /** Studio: Foundation's sections under Studio's own IDs, written as a release and loaded as installed. */
  const studio = async (signed: boolean): Promise<ThemePack> => {
    const { dir } = writeSignedRelease(tmp(), 'studio');
    if (!signed) unlinkSync(join(dir, PACK_SIGNATURE));
    // An unsigned release may reuse first-party code unchanged, and brings nothing else.
    return installed(dir, new Set(packCode(findTheme('foundation')!)));
  };
  const HEADING = 'Boats built by hand since 1952';
  /** A business site on Studio, with Studio's Split hero placed on Home under a heading of its own. */
  const heroSite = (pack: ThemePack): ProjectState => {
    const site = siteOn('studio');
    const hero = pack.components.find((c) => c.componentId === 'hero.split')!;
    const state = { ...site, components: { ...site.components, [hero.id]: site.components[hero.id] ?? structuredClone(hero) } };
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    return applyOperations(state, [{ type: 'node.insert', owner, parentId: null, definitionId: hero.id, props: { heading: HEADING } }])
      .state;
  };

  it('gives a signed release’s sections copy editing and outlines, but none of Foundation’s own rules', async () => {
    const pack = await studio(true);
    expect(pack).toMatchObject({ source: 'user', signed: true, firstParty: true });
    await withCatalogue([...listThemes(), pack], () => {
      const site = heroSite(pack);
      const sections = sectionsOf(site, 'studio');
      expect(sections.length).toBeGreaterThan(5);
      const g = grants(site);
      // Each section's declared copy, outline and paint, read from the release's own copy.
      expect(Object.keys(g.copyFields).length).toBeGreaterThan(5);
      expect(Object.keys(g.outline).length).toBeGreaterThan(3);
      expect(Object.keys(g.paint).length).toBeGreaterThan(1);
      expect(Object.keys(g.hashes).sort()).toEqual(sections.map((d) => d.id).sort());
      for (const d of sections) {
        const own = pack.components.find((c) => c.id === d.id)!;
        expect(bundledRendering(d), d.id).toBe(own);
        expect(bundledCopyFields(d), d.id).toEqual(own.copyFields ?? []);
      }
      // A copy editor may reword its hero's heading, and the Markdown copy reads it through the release's outline.
      expect(g.copy['studio.hero.split']).toContain('heading');
      expect(g.outline['studio.hero.split']).toBe(true);
      expect(g.markdown).toContain(HEADING);
      // Zoom image is offered on the pictures its Bento declares clipped.
      const bento = pack.components.find((c) => c.componentId === 'features.bento')!;
      expect(bundledClippedPictures(structuredClone(bento))).toEqual(bento.clippedPictures);
      expect(bento.clippedPictures?.length).toBeGreaterThan(0);
      // Every grant still rests on the exact definition: changed in the project, it is its own code's to say.
      const changed = { ...sections[0], name: `${sections[0].name} (mine)` };
      expect(bundledCopyFields(changed)).toEqual([]);
      expect(bundledRendering(changed)).toBeUndefined();
      expect(bundledClippedPictures({ ...structuredClone(bento), name: 'Bento (mine)' })).toEqual([]);
      // Its placed hero changed: no copy editing, outline or guest hash, and its words leave the Markdown copy.
      const mine = { ...site.components['studio.hero.split'], name: 'Split hero (mine)' };
      const renamed = grants({ ...site, components: { ...site.components, [mine.id]: mine } });
      expect(renamed.copy[mine.id] ?? []).toEqual([]);
      expect(renamed.outline[mine.id]).toBeUndefined();
      expect(renamed.hashes[mine.id]).toBeUndefined();
      expect(renamed.markdown).not.toContain(HEADING);
      // Search, the checks and the canvas read Foundation's markup by its component IDs, so only Foundation's sections.
      expect(g.searchOutline).toEqual({});
      expect(g.rendersAsShipped).toEqual({});
      expect(g.asShipped).toEqual({});
      expect(g.once).toEqual({});
    });
  });

  it('gives an unsigned copy of the same sections neither copy editing nor outlines', async () => {
    const signed = await studio(true);
    const pack = await studio(false);
    expect(pack.source).toBe('user');
    expect([!!pack.signed, !!pack.firstParty]).toEqual([false, false]);
    await withCatalogue([...listThemes(), pack], () => {
      const site = heroSite(pack);
      // The same definitions, byte for byte, as the signed release ships.
      const sections = sectionsOf(site, 'studio');
      expect(sections.length).toBeGreaterThan(5);
      for (const d of sections) expect(JSON.stringify(d), d.id).toBe(JSON.stringify(signed.components.find((c) => c.id === d.id)));
      expectNothing(grants(site));
      const bento = pack.components.find((c) => c.componentId === 'features.bento')!;
      expect(bundledClippedPictures(structuredClone(bento))).toEqual([]);
    });
  });

  it('takes it all back from the same site once the signed release is replaced by an unsigned copy of it', async () => {
    const signed = await studio(true);
    const unsigned = await studio(false);
    const others = listThemes();
    const site = await withCatalogue([...others, signed], () => {
      const s = heroSite(signed);
      // Read once under the signed release, so whatever each feature keeps is kept.
      expect(grants(s).markdown).toContain(HEADING);
      return s;
    });
    await withCatalogue([...others, unsigned], () => expectNothing(grants(site)));
  });

  it('gives a development build or an unsigned release nothing, even under Foundation’s ID', () => {
    const committed = findTheme('foundation')!;
    const site = siteOn('foundation');
    const before = grants(site);
    expect(Object.keys(before.copyFields).length).toBeGreaterThan(5);
    for (const kind of ['dev', 'unsigned'] as const) {
      registerPacks([{ ...committed, ...releaseAs(kind) }, ...listThemes().filter((t) => t.id !== 'foundation')]);
      try {
        const g = grants(site);
        expect(g.copyFields, kind).toEqual({});
        expect(g.outline, kind).toEqual({});
        expect(g.searchOutline, kind).toEqual({});
        expect(g.hashes, kind).toEqual({});
      } finally {
        registerPacks([committed, ...listThemes().filter((t) => t.id !== 'foundation')]);
      }
    }
  });
});

describe('two first-party themes that share a component ID (#4984)', () => {
  /** A marker Studio's own Split hero carries, so its code is not Foundation's. */
  const OWN = '\n<!-- Studio’s own Split hero -->\n';
  const studioOwn = async () => {
    const { dir } = writeSignedRelease(tmp(), 'studio', '1.0.0', (c) =>
      c.componentId === 'hero.split' ? { ...c, source: `${c.source}${OWN}` } : c
    );
    return installed(dir);
  };

  it('reads each definition against its own release’s copy, never the other’s', async () => {
    const studio = await studioOwn();
    expect(studio.firstParty).toBe(true);
    const foundation = findTheme('foundation')!;
    const theirs = foundation.components.find((c) => c.componentId === 'hero.split')!;
    const ours = studio.components.find((c) => c.componentId === 'hero.split')!;
    expect(ours.source).toContain(OWN);
    expect(theirs.source).not.toContain(OWN);
    await withCatalogue([...listThemes(), studio], () => {
      // Each resolves to its own release's copy.
      expect(bundledRendering(structuredClone(ours))).toBe(ours);
      expect(bundledRendering(structuredClone(theirs))).toBe(theirs);
      expect(bundledCopyFields(structuredClone(ours))).toBe(ours.copyFields);
      expect(rendersAsShipped(structuredClone(theirs))).toBe(true);
      expect(rendersAsShipped(structuredClone(ours))).toBe(false);
      // Studio's identity with Foundation's code, or Foundation's with Studio's, is neither release's.
      const mixed: ComponentDefinition[] = [
        { ...structuredClone(ours), source: theirs.source },
        { ...structuredClone(theirs), source: ours.source },
        { ...structuredClone(theirs), provenance: { ...theirs.provenance!, pack: 'studio' } },
        { ...structuredClone(ours), provenance: { ...ours.provenance!, pack: 'foundation' } }
      ];
      for (const d of mixed) {
        expect(bundledRendering(d), `${d.id} ${d.provenance?.pack}`).toBeUndefined();
        expect(bundledCopyFields(d), `${d.id} ${d.provenance?.pack}`).toEqual([]);
      }
      // Looked up in the release its provenance names, by its own ID: never found under another ID, or in another release.
      expect(bundledCode({ ...structuredClone(ours), id: 'studio.wrong' })).toBeUndefined();
      expect(bundledCode(mixed[3])).toBeUndefined();
      expect(bundledCode(mixed[2])).toBeUndefined();
      // A guest is given back the code of the release the host vouches for, by its whole hash, and never the other's.
      const hashes = shippedHashes({ components: { [ours.id]: ours, [theirs.id]: theirs } });
      expect(Object.keys(hashes).sort()).toEqual([theirs.id, ours.id].sort());
      expect(hashes[ours.id]).not.toBe(hashes[theirs.id]);
      const { source: _a, ...sentOurs } = ours;
      const { source: _b, ...sentTheirs } = theirs;
      const sent = { [ours.id]: sentOurs as ComponentDefinition, [theirs.id]: sentTheirs as ComponentDefinition };
      const back = withShippedCode(sent, hashes);
      expect(back[ours.id]).toBe(ours);
      expect(back[theirs.id]).toBe(theirs);
      // The other release's hash for a definition is no hash of its own.
      expect(withShippedCode(sent, { [ours.id]: hashes[theirs.id], [theirs.id]: hashes[ours.id] })).toBe(sent);
    });
  });
});

describe('a site made with an older release of a first-party theme, once a newer one replaces it (#4997)', () => {
  /** A marker Studio 1.1.0's Split hero carries: the one section whose code changed between the releases. */
  const CHANGED = '\n<!-- Studio 1.1.0 -->\n';
  const release = async (version: string, change?: (c: ComponentDefinition) => ComponentDefinition) =>
    installed(writeSignedRelease(tmp(), 'studio', version, change).dir);

  it('names every section from the older release, which offers no copy editing or outlines until the theme update brings it onto the newer one', async () => {
    const older = await release('1.0.0');
    const newer = await release('1.1.0', (c) => (c.componentId === 'hero.split' ? { ...c, source: `${c.source}${CHANGED}` } : c));
    const others = listThemes();
    const site = await withCatalogue([...others, older], () => {
      const s = siteOn('studio');
      // Made with the release installed: every section matches it, and none is from another.
      expect(otherReleaseDefinitions(s)).toEqual([]);
      expect(Object.keys(grants(s).copyFields).length).toBeGreaterThan(5);
      return s;
    });
    const sections = sectionsOf(site, 'studio');
    expect(sections.length).toBeGreaterThan(5);
    await withCatalogue([...others, newer], () => {
      // Each carries its release's version, so even one whose code didn't change matches the newer release no longer.
      const stranded = otherReleaseDefinitions(site);
      expect(stranded.map((d) => d.id).sort()).toEqual(sections.map((d) => d.id).sort());
      const g = grants(site);
      expect(g.copyFields).toEqual({});
      expect(g.outline).toEqual({});
      expect(g.hashes).toEqual({});
      // Project health says which of them the theme update brings onto the newer release, and which it can't.
      const updates = themeUpdates(site);
      const split = otherReleaseSections(site, updates);
      expect([...split.updatable, ...split.held].map((d) => d.id).sort()).toEqual(stranded.map((d) => d.id).sort());
      expect(split.updatable.map((d) => d.id).sort()).toEqual(
        updates.available
          .map((u) => u.id)
          .filter((id) => stranded.some((d) => d.id === id))
          .sort()
      );
      expect(split.updatable.length).toBeGreaterThan(5);
      for (const held of split.held) expect(held.reason, held.id).toBe(updates.kept.find((k) => k.id === held.id)?.reason);
      // Brought onto it, they have it all again, and none is left from the older release but those it couldn't update.
      const refreshed = applyOperations(site, [{ type: 'theme.refresh' }]).state;
      expect(
        otherReleaseDefinitions(refreshed)
          .map((d) => d.id)
          .sort()
      ).toEqual(split.held.map((d) => d.id).sort());
      const after = grants(refreshed);
      expect(Object.keys(after.copyFields).length).toBeGreaterThan(5);
      expect(Object.keys(after.outline).length).toBeGreaterThan(3);
      expect(refreshed.components['studio.hero.split'].source).toContain(CHANGED);
    });
  });

  it('leaves out a section the project changed, which matched no release before, and one of a release that isn’t first-party', async () => {
    const older = await release('1.0.0');
    const newer = await release('1.1.0');
    const others = listThemes();
    const site = await withCatalogue([...others, older], () => siteOn('studio'));
    const [mine, ...rest] = sectionsOf(site, 'studio');
    const changed = { ...site, components: { ...site.components, [mine.id]: { ...mine, name: `${mine.name} (mine)` } } };
    await withCatalogue([...others, newer], () => {
      const ids = otherReleaseDefinitions(changed).map((d) => d.id);
      expect(ids).not.toContain(mine.id);
      expect(ids.sort()).toEqual(rest.map((d) => d.id).sort());
    });
    // An unsigned copy of the newer release vouches for nothing, so nothing is said to be lost to it.
    const { dir } = writeSignedRelease(tmp(), 'studio', '1.1.0');
    unlinkSync(join(dir, PACK_SIGNATURE));
    const unsigned = await installed(dir, new Set(packCode(findTheme('foundation')!)));
    expect(unsigned.firstParty).toBeFalsy();
    await withCatalogue([...others, unsigned], () => expect(otherReleaseDefinitions(site)).toEqual([]));
  });

  it('names a section the newer release no longer has as one its update can’t bring over', async () => {
    const older = await release('1.0.0');
    const others = listThemes();
    const site = await withCatalogue([...others, older], () => siteOn('studio'));
    const gone = sectionsOf(site, 'studio')[0];
    // Studio 1.1.0 without that one section.
    const newer = { ...older, version: '1.1.0', components: older.components.filter((c) => c.id !== gone.id) };
    await withCatalogue([...others, newer], () => {
      const split = otherReleaseSections(site, themeUpdates(site));
      expect(split.held.find((h) => h.id === gone.id)).toEqual({
        id: gone.id,
        name: gone.name,
        reason: 'Studio 1.1.0 has no section to update it to.'
      });
    });
  });
});
