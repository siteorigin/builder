/**
 * A first-party theme's sections keep what their release declares about them (copy editing, outlines, a guest's code,
 * paint and plain-HTML pages) for as long as the project uses that release (#5352), whatever newer release of the
 * theme, or of a theme the project mixes sections in from, is installed: the release a newer one replaces is kept
 * beside it (#5350), and a section is read against the release it is exactly from. A section the project changed
 * still matches nothing.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { adoptedRelease, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps } from '@engine/copy-editor';
import {
  bundledCopyFields,
  bundledPaint,
  otherReleaseDefinitions,
  shippedForGuests,
  shippedHashes,
  withShippedCode
} from '@engine/shipped-copy';
import { themeUpdates } from '@engine/theme-updates';
import { otherReleaseSections } from '../../src/renderer/src/lib/other-release-sections';
import { bundledOutline } from '@generator/shipped-outlines';
import { documentMarkdown } from '@generator/llms';
import { staticHtmlVerdict } from '@generator/static-pages';
import { sha256Hex } from '@shared/sha256';
import { withoutCodeMarkers } from '../../src/main/codecheck';
import { loadPackDir } from '../../src/main/packs/loader';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { lockPins } from '../../src/main/packs/kept-releases';
import { signRelease, TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { restorePacks } from './fixtures/packs';

const roots: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-kept-features-'));
  roots.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  await restorePacks();
});

/** What each theme's Split hero carries in a release: the one section whose code changes between releases. */
const mark = (id: string, version: string) => `\n<!-- ${id} ${version} -->\n`;

/** The release in `dir`, loaded as the app loads an installed one, with the test's key trusted while it loads. */
async function load(dir: string): Promise<ThemePack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return (await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set())).pack;
  } finally {
    untrust();
  }
}

/**
 * A signed release of `id` at `version`, loaded as the app loads an installed one, whose Split hero's code is its own
 * (mark) and recorded as checked for plain HTML in its signed `pack.json`, as building a release records it
 * (scripts/packs/locked-releases.ts staticHtmlRecord).
 */
async function release(id: string, version: string): Promise<ThemePack> {
  const { dir } = writeSignedRelease(tmp(), id, version, (c) =>
    c.componentId === 'hero.split' ? { ...c, source: `${c.source}${mark(id, version)}` } : c
  );
  const hero = (await load(dir)).components.find((c) => c.componentId === 'hero.split')!;
  const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
  const row = { check: 'static', shipped: sha256Hex(hero.source!), unmarked: sha256Hex(await withoutCodeMarkers(hero.source!)) };
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ ...manifest, staticHtml: { ...manifest.staticHtml, 'hero.split': row } }));
  signRelease(dir);
  const pack = await load(dir);
  expect(pack).toMatchObject({ id, version, source: 'user', signed: true, firstParty: true });
  expect(pack.staticHtml?.['hero.split']).toEqual(row);
  return pack;
}

/** Run `fn` with `packs` loaded under their IDs and `kept` kept beside them, and the committed releases alone again after. */
async function withReleases<T>(packs: ThemePack[], kept: ThemePack[], fn: () => T): Promise<T> {
  registerPacks(packs, kept);
  try {
    return fn();
  } finally {
    await restorePacks();
  }
}

const HEADING = 'Boats built by hand since 1952';
const MIXED_HEADING = 'Moorings for every season';
const LANDING = 'pg_landing';
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/**
 * A business site on Studio, as the app makes one with it installed (theme.apply pins its release), with a plain-HTML
 * landing page showing Studio's Split hero and Harbour's, mixed in from that theme.
 */
function site(): ProjectState {
  let s = run(createStarterState('business', 'Harbour', false), { type: 'theme.apply', themeId: 'studio' });
  const owner = { kind: 'page' as const, id: LANDING };
  s = run(s, { type: 'page.create', pageId: LANDING, title: 'Landing', route: '/landing/' });
  s = run(
    s,
    { type: 'node.insert', owner, parentId: null, componentId: 'hero.split', props: { heading: HEADING } } as EditOperation,
    {
      type: 'node.insert',
      owner,
      parentId: null,
      componentId: 'hero.split',
      packId: 'harbour',
      props: { heading: MIXED_HEADING }
    } as EditOperation,
    { type: 'page.update', pageId: LANDING, showHeader: false, preferStaticHtml: true }
  );
  return s;
}

/** The project's code sections from the theme `pack`. */
const sectionsOf = (state: ProjectState, pack: string) =>
  Object.values(state.components).filter((d) => d.kind === 'code' && d.owner === 'theme' && d.provenance?.pack === pack);

/** Everything the site's first-party sections get from what their release declares, as each feature reads it. */
function grants(state: ProjectState) {
  const code = Object.values(state.components).filter((d) => d.kind === 'code' && d.owner === 'theme');
  const by = <T>(read: (d: ComponentDefinition) => T, keep: (v: T) => boolean) =>
    Object.fromEntries(code.flatMap((d) => (keep(read(d)) ? [[d.id, read(d)]] : [])));
  return {
    copy: copyEditableProps(state),
    copyFields: by(bundledCopyFields, (v) => v.length > 0),
    paint: by(bundledPaint, (v) => v !== undefined),
    outline: by((d) => !!bundledOutline(state, d), Boolean),
    hashes: shippedHashes(state),
    markdown: documentMarkdown(state, { kind: 'page', pageId: LANDING }, '/'),
    plainHtml: staticHtmlVerdict(state, LANDING)
  };
}

describe('a site on a first-party release once a newer one installs beside it (#5352)', () => {
  it('keeps every section’s copy editing, outlines, guest code, paint and plain HTML, its own theme’s and a mixed-in one’s', async () => {
    const studio = await release('studio', '1.0.0');
    const harbour = await release('harbour', '1.0.0');
    const others = listThemes();
    const made = await withReleases([...others, studio, harbour], [], () => {
      const s = site();
      const g = grants(s);
      // What the releases grant, so the comparison below is of something.
      expect(Object.keys(g.copyFields).length).toBeGreaterThan(5);
      expect(Object.keys(g.outline).length).toBeGreaterThan(3);
      expect(Object.keys(g.paint).length).toBeGreaterThan(1);
      expect(g.copy['studio.hero.split']).toContain('heading');
      expect(g.copy['harbour.hero.split']).toContain('heading');
      expect(g.outline['studio.hero.split']).toBe(true);
      expect(g.outline['harbour.hero.split']).toBe(true);
      expect(g.paint['studio.hero.split']).toBeDefined();
      expect(g.paint['harbour.hero.split']).toBeDefined();
      expect(g.markdown).toContain(HEADING);
      expect(g.markdown).toContain(MIXED_HEADING);
      expect(g.plainHtml).toMatchObject({ static: true });
      expect(Object.keys(g.hashes)).toEqual(expect.arrayContaining(['studio.hero.split', 'harbour.hero.split']));
      return { state: s, before: g };
    });
    const { state, before } = made;
    expect(sectionsOf(state, 'studio').length).toBeGreaterThan(5);
    expect(sectionsOf(state, 'harbour').map((d) => d.id)).toEqual(['harbour.hero.split']);
    // The theme lock records each release the project's sections came from, the mixed-in theme's too, so each is kept
    // for the project once a newer one replaces it (main/packs/kept-releases.ts).
    expect(state.themeLock.components['harbour.hero.split']).toMatchObject({ version: '1.0.0', theme: 'harbour', digest: harbour.digest });
    // Its own theme's sections too, as applying the theme placed them, each by the release it is from.
    for (const def of sectionsOf(state, 'studio'))
      expect(state.themeLock.components[def.id]).toMatchObject({ version: '1.0.0', theme: 'studio', digest: studio.digest });
    expect(lockPins(state)).toEqual([
      { id: 'studio', digest: studio.digest },
      { id: 'harbour', digest: harbour.digest }
    ]);

    // 1.1.0 of each changes its Split hero's code; the release each replaces is kept for the project.
    const studioNext = await release('studio', '1.1.0');
    const harbourNext = await release('harbour', '1.1.0');
    await withReleases([...others, studioNext, harbourNext], [studio, harbour], () => {
      expect(adoptedRelease(state)).toBe(studio);
      // Every section, the changed one included, is read against the release it is from, so it has everything it had.
      expect(grants(state)).toEqual(before);
      // Project health names none as lacking them.
      expect(otherReleaseDefinitions(state)).toEqual([]);
      expect(otherReleaseSections(state, themeUpdates(state))).toEqual({ updatable: [], held: [] });
      // A guest sent the sections without their code, with the release kept here too, is given each one's code back.
      const sent = Object.fromEntries(Object.entries(state.components).map(([id, d]) => [id, { ...d, source: undefined }]));
      const restored = withShippedCode(sent, before.hashes);
      expect(restored['studio.hero.split']).toBe(studio.components.find((c) => c.id === 'studio.hero.split'));
      expect(restored['harbour.hero.split']).toBe(harbour.components.find((c) => c.id === 'harbour.hero.split'));
      // A newer release of the site's own theme vouches for no code but the sections exactly from it: what the site's
      // pages ship doesn't change when it installs (#5351).
      const next = studioNext.components.find((c) => c.componentId === 'hero.split')!;
      const moved = { ...state.components['studio.hero.split'], source: next.source };
      expect(staticHtmlVerdict({ ...state, components: { ...state.components, [moved.id]: moved } }, LANDING)).toMatchObject({
        static: false,
        blocker: 'code'
      });
      // A guest is told the releases the sections are from, not the newer ones installed under their IDs.
      expect(shippedForGuests(state).releases).toEqual({
        studio: { version: '1.0.0', digest: studio.digest, name: studio.name },
        harbour: { version: '1.0.0', digest: harbour.digest, name: harbour.name }
      });
    });
  });

  it('still gives a section the project changed nothing, and nothing once the release it is from is gone', async () => {
    const studio = await release('studio', '1.0.0');
    const harbour = await release('harbour', '1.0.0');
    const others = listThemes();
    const state = await withReleases([...others, studio, harbour], [], site);
    const studioNext = await release('studio', '1.1.0');
    const harbourNext = await release('harbour', '1.1.0');
    const mine = { ...state.components['harbour.hero.split'], name: 'Split hero (mine)' };
    const changed = { ...state, components: { ...state.components, [mine.id]: mine } };
    await withReleases([...others, studioNext, harbourNext], [studio, harbour], () => {
      const g = grants(changed);
      expect(g.copy[mine.id] ?? []).toEqual([]);
      expect(g.outline[mine.id]).toBeUndefined();
      expect(g.paint[mine.id]).toBeUndefined();
      expect(g.hashes[mine.id]).toBeUndefined();
      expect(g.markdown).not.toContain(MIXED_HEADING);
      expect(g.plainHtml).toMatchObject({ static: false, blocker: 'code' });
    });
    // Without the releases kept, the sections from them match nothing installed.
    await withReleases([...others, studioNext, harbourNext], [], () => {
      const g = grants(state);
      expect(g.copy['studio.hero.split'] ?? []).toEqual([]);
      expect(g.copy['harbour.hero.split'] ?? []).toEqual([]);
      expect(g.paint['studio.hero.split']).toBeUndefined();
      expect(g.paint['harbour.hero.split']).toBeUndefined();
      expect(g.markdown).not.toContain(HEADING);
      expect(g.plainHtml).toMatchObject({ static: false, blocker: 'code' });
      expect(otherReleaseDefinitions(state).map((d) => d.id)).toEqual(expect.arrayContaining(['studio.hero.split']));
    });
  });
});
