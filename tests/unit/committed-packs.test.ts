// The theme releases built from siteorigin/studio-themes and committed here (#997): they load as the app loads
// them at startup and are the releases the lock pins, so a change to the pack format or the schema that stops them
// loading fails here, under test:changed too (vitest.config.ts selects the whole suite when a release or the lock changes).
import { rebuildImplementation } from '@engine/rebuild-review';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BUNDLED_PACK_IDS, PACK_MANIFEST, type PackManifest } from '@catalogue/pack';
import type { ThemePack } from '@catalogue/pack';
import { defaultTheme, findTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { buildSearchIndex } from '@generator/search';
import { pageHeadings, renderedContent } from '@generator/checks';
import { loadPackDir } from '../../src/main/packs/loader';
import { loadBundledPacks, loadInstalledPacks, packPreview, packRoots } from '../../src/main/packs/installed';
import { sha } from '../../src/main/project/fsutil';
import { ProjectSession, ThemeUnavailableError } from '../../src/main/project/session';
import { packFileInfo } from '../../src/main/packs/files';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import { restorePacks } from './fixtures/packs';
import {
  CHECKOUT_ENV,
  LOCKED_RELEASES,
  LOCK_FILE,
  committedReleaseProblems,
  findCheckout,
  lockJson,
  missingPreviews,
  readLock,
  type PackLock,
  changedStaticHtml,
  committedStaticHtml,
  staticHtmlRecord
} from '../../scripts/packs/locked-releases';
import { sha256Hex } from '@shared/sha256';

const ROOT = resolve(import.meta.dirname, '..', '..');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-committed-packs-'));
  dirs.push(d);
  return d;
};

/**
 * The key a copy's shipped releases are signed with in place of SiteOrigin's (#5064): trusted for this file's tests
 * under an ID of its own, so the checkout's own releases are still checked against the key they name.
 */
const RELEASE_KEY_ID = 'committed-packs-test';
const RELEASE_KEYS = newPackKeyPair();
let untrust = () => undefined as void;
beforeAll(() => void (untrust = trustPackKeyForTests(RELEASE_KEY_ID, RELEASE_KEYS.publicKey)));
afterAll(() => untrust());

/** The provenance a copy keeps for a shipped release: the checkout's pin's, or stand-ins while it records none. */
function provenanceOf(id: string): { builderCommit: string; archiveSha256: string } {
  const pinned = (JSON.parse(readFileSync(join(ROOT, LOCK_FILE), 'utf8')) as PackLock).packs[id]?.release;
  return { builderCommit: pinned?.builderCommit ?? 'b'.repeat(40), archiveSha256: pinned?.archiveSha256 ?? 'a'.repeat(64) };
}

/**
 * Sign a copied shipped release's pack.json as it now is with the test's release key, and pin it in the lock as a
 * published release signed so, keeping the provenance its pin records (made up while the checkout's has none).
 */
function publish(root: string, id: string): void {
  const r = LOCKED_RELEASES.find((x) => x.id === id)!;
  const dir = join(root, r.dir, r.id);
  const manifest = readFileSync(join(dir, PACK_MANIFEST));
  writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(manifest, RELEASE_KEYS.privateKey, RELEASE_KEY_ID));
  const lock = JSON.parse(readFileSync(join(root, LOCK_FILE), 'utf8')) as PackLock;
  const was = lock.packs[id].release;
  const release = {
    builderCommit: was?.builderCommit ?? 'b'.repeat(40),
    keyId: RELEASE_KEY_ID,
    archiveSha256: was?.archiveSha256 ?? 'a'.repeat(64)
  };
  writeFileSync(
    join(root, LOCK_FILE),
    lockJson({ ...lock, packs: { ...lock.packs, [id]: { ...lock.packs[id], digest: sha(manifest), release } } })
  );
}

/**
 * An app resources folder holding only the committed releases and the lock, copied from this checkout, each shipped
 * release signed with the test's release key (publish).
 */
function committedCopy(): string {
  const root = tmp();
  for (const r of LOCKED_RELEASES) cpSync(join(ROOT, r.dir, r.id), join(root, r.dir, r.id), { recursive: true });
  cpSync(join(ROOT, LOCK_FILE), join(root, LOCK_FILE));
  for (const r of LOCKED_RELEASES) if (!r.devOnly) publish(root, r.id);
  return root;
}

/**
 * Change a copied release's pack.json and pin the lock to the result, signed again when it ships, so only what
 * `change` did is wrong with it.
 */
function repin(root: string, id: string, change: (m: PackManifest, dir: string) => void): void {
  const r = LOCKED_RELEASES.find((x) => x.id === id)!;
  const dir = join(root, r.dir, r.id);
  const manifest = JSON.parse(readFileSync(join(dir, PACK_MANIFEST), 'utf8')) as PackManifest;
  change(manifest, dir);
  const raw = JSON.stringify(manifest, null, '\t') + '\n';
  writeFileSync(join(dir, PACK_MANIFEST), raw);
  const lock = readLock(root);
  writeFileSync(
    join(root, LOCK_FILE),
    lockJson({ ...lock, packs: { ...lock.packs, [id]: { ...lock.packs[id], digest: sha(Buffer.from(raw)) } } })
  );
  if (!r.devOnly) publish(root, id);
}

describe('the committed theme releases', () => {
  it('load as the app loads them at startup, as the releases the lock pins', async () => {
    const root = committedCopy();
    const userData = tmp();
    const catalogue = await loadInstalledPacks(packRoots(root, userData));
    expect(catalogue.refused).toEqual([]);
    // Every pack BUNDLED_PACKS declares, in its order, and nothing else.
    expect(catalogue.packs.map((p) => p.id)).toEqual(BUNDLED_PACK_IDS);
    const lock = readLock(root);
    for (const pack of catalogue.packs) {
      expect(pack.source).toBe('bundled');
      expect({ version: pack.version, digest: pack.digest }).toEqual({
        version: lock.packs[pack.id].version,
        digest: lock.packs[pack.id].digest
      });
    }
    // They are the registry the test setup made, as the app's startup registers them.
    const foundation = catalogue.packs.find((p) => p.id === 'foundation')!;
    expect(defaultTheme()).toBe(foundation);
    expect(findTheme('foundation-alt')).toBe(catalogue.packs.find((p) => p.id === 'foundation-alt'));
    expect(findTheme('foundation-alt')?.devOnly).toBe(true);
    // studio-themes' Foundation is made of Svelte components.
    expect(foundation.components.every((c) => c.kind === 'code')).toBe(true);
    const blank = createStarterState('blank', 'Pack search', false);
    const pageId = blank.site.homePageId;
    const withText = applyOperations(blank, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: pageId },
        componentId: 'content.text',
        props: {
          heading: 'Workshop',
          body: [{ type: 'p', spans: [{ text: 'A walnut bench made for the library.' }] }]
        }
      }
    ]).state;
    expect(buildSearchIndex(withText).find((entry) => entry.route === '/')?.text).toContain('A walnut bench made for the library.');
    const withIntro = applyOperations(withText, [{ type: 'page.create', title: 'Gallery', route: '/gallery/', layoutId: 'intro' }]).state;
    const gallery = Object.values(withIntro.pages).find((page) => page.route === '/gallery/')!;
    const heading = renderedContent(withIntro, gallery).find((content) => content.value === 'Gallery');
    expect(heading?.custom).toBeUndefined();
    expect(heading?.source).toMatchObject({ kind: 'prop', prop: 'heading' });
    expect(pageHeadings(withIntro, gallery.id).outline).toContainEqual(expect.objectContaining({ level: 1, text: 'Gallery' }));
    const business = createStarterState('business', 'Pack search', false);
    const contact = Object.values(business.pages).find((page) => page.title === 'Contact')!;
    for (const tree of [contact, business.site.shell.footer]) {
      const samples = renderedContent(business, tree).filter((content) => JSON.stringify(content.value).includes('hello@example.com'));
      expect(samples.length).toBeGreaterThan(0);
      expect(samples.every((content) => !content.custom)).toBe(true);
    }
    // Their thumbnails are served to the editor from the release.
    const [componentId, previews] = Object.entries(foundation.previews ?? {})[0];
    expect(componentId).toBeTruthy();
    expect(await packPreview('foundation', previews.default)).toMatch(/^data:image\/webp;base64,./);
  });

  it('start a packaged app, which carries no theme, and hold a project that uses one read-only as a theme not installed (#2336, #5017)', async () => {
    const project = tmp();
    const state = applyOperations(createStarterState('business', 'Fixture', false), [
      { type: 'theme.apply', themeId: 'foundation-alt' }
    ]).state;
    await (await ProjectSession.create(project, state)).close();
    // Made with the signed committed Foundation, it records that release, which the catalogue's copy opens (#5459).
    const signed = tmp();
    const made = createStarterState('business', 'Signed', false);
    expect(made.themeLock.theme.digest).toMatch(/^[0-9a-f]{64}$/);
    await (await ProjectSession.create(signed, made)).close();
    // A packaged app's resources: no committed release, shipped theme or development fixture (electron-builder.yml).
    const resources = committedCopy();
    rmSync(join(resources, 'resources', 'packs'), { recursive: true });
    rmSync(join(resources, 'resources', 'packs-dev'), { recursive: true });
    try {
      const catalogue = await loadInstalledPacks(packRoots(resources, tmp()));
      expect(catalogue.refused).toEqual([]);
      expect(catalogue.packs).toEqual([]);
      const err = await ProjectSession.open(project, 'test').catch((e) => e);
      expect(err).toBeInstanceOf(ThemeUnavailableError);
      // The unsigned fixture records no release, so installing one would not open it: it is never said to (#5459).
      expect((err as Error).message).toMatch(
        /uses the theme "foundation-alt" 0\.1\.0, which is not on this computer, and its theme lock does not record which copy/
      );
      expect((err as Error).message).not.toMatch(/install/i);
      const pinned = await ProjectSession.open(signed, 'test').catch((e) => e);
      expect(pinned).toBeInstanceOf(ThemeUnavailableError);
      expect((pinned as Error).message).toMatch(/uses the theme "foundation" 0\.1\.0, which is not installed\. Install it/);
    } finally {
      await restorePacks();
    }
  });

  it('are the themes tests and scripts load, which refuse a release that does not load rather than go without it', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    try {
      const loaded = await loadBundledPacks(root);
      expect(loaded.map((p) => [p.id, p.digest])).toEqual(BUNDLED_PACK_IDS.map((id) => [id, lock.packs[id].digest]));
      // They are what every lookup now reads, with their files read from this copy.
      expect(findTheme('foundation')).toBe(loaded[0]);
      expect(findTheme('foundation-alt')).toBe(loaded[1]);
      expect(defaultTheme()).toBe(loaded[0]);
      const face = loaded[0].fonts[0].faces[0].file;
      expect(packFileInfo('foundation', face)?.abs).toBe(join(root, 'resources', 'packs', 'foundation', ...face.split('/')));
      // A damaged font file: the app would start without the theme and say so; a test or a script stops.
      const fonts = join(root, 'resources', 'packs', 'foundation', 'fonts');
      const [font] = readdirSync(fonts);
      writeFileSync(join(fonts, font), 'not a font');
      await expect(loadBundledPacks(root)).rejects.toThrow(/^The bundled theme packs do not load: .*foundation: .*fonts\//);
      // The development fixture missing is an error too, never Foundation standing in for it.
      const other = committedCopy();
      rmSync(join(other, 'resources', 'packs-dev'), { recursive: true });
      await expect(loadBundledPacks(other)).rejects.toThrow(/^The bundled theme packs foundation-alt are missing from /);
      rmSync(join(root, 'resources', 'packs'), { recursive: true });
      await expect(loadBundledPacks(root)).rejects.toThrow(/No bundled theme pack is under/);
    } finally {
      await restorePacks();
    }
  });

  it('match the lock in this checkout, thumbnails and all', async () => {
    expect(await committedReleaseProblems(ROOT)).toEqual([]);
    // The lock is exactly as a refresh writes it, so a refresh that changes nothing changes no byte.
    expect(readFileSync(join(ROOT, LOCK_FILE), 'utf8')).toBe(lockJson(readLock(ROOT)));
  });

  it('offer Row sizes and Extra column widths on every part that offers Row heights (#4868)', () => {
    for (const r of LOCKED_RELEASES) {
      const manifest = JSON.parse(readFileSync(join(ROOT, r.dir, r.id, PACK_MANIFEST), 'utf8')) as PackManifest;
      const parts = manifest.components.flatMap((c) =>
        Object.entries(c.parts).map(([part, p]) => ({ at: `${c.id} ${part}`, controls: p.styleControls ?? [] }))
      );
      const tracked = parts.filter((p) => p.controls.includes('gridAutoRows'));
      // Named, so a part that loses Row heights along with the other two is missed here too.
      const grids = [
        'contact.details list',
        'content.pages grid',
        'features.grid grid',
        'layout.section container',
        'media.gallery grid',
        'pricing.plans grid',
        'pricing.toggle grid',
        'shop.collection-grid grid',
        'shop.product-grid grid',
        'shop.search grid',
        'stats.row grid',
        'team.grid grid'
      ];
      expect(tracked.map((p) => p.at)).toEqual(expect.arrayContaining(grids.map((at) => `${r.id}.${at}`)));
      const lacking = tracked.filter((p) => !p.controls.includes('gridTemplateRows') || !p.controls.includes('gridAutoColumns'));
      expect(lacking.map((p) => p.at)).toEqual([]);
    }
  });

  it('keep the fixture to Foundation with other token values, so a change reaches both releases or neither (#2610)', () => {
    // studio-themes builds foundation-alt from Foundation's own components, stylesheet and profile, changing only
    // some tokens' values; a change made to one committed release and not the other is one a rebuild would not make.
    const read = (r: (typeof LOCKED_RELEASES)[number]) =>
      JSON.parse(readFileSync(join(ROOT, r.dir, r.id, PACK_MANIFEST), 'utf8')) as PackManifest;
    const [foundation, alt] = ['foundation', 'foundation-alt'].map((id) => read(LOCKED_RELEASES.find((r) => r.id === id)!));
    // The thumbnails and kit covers are drawn in each pack's own tokens, so only their file contents differ: the paths and
    // the fonts are the same, and a cover's alt text differs only in the pack's name.
    const OWN = new Set(['id', 'name', 'description', 'devOnly', 'tokens', 'components', 'files']);
    const shared = (m: PackManifest) =>
      Object.fromEntries(
        Object.entries({
          ...m,
          siteKits: m.siteKits?.map((k) => ({ ...k, covers: k.covers?.map((c) => ({ ...c, alt: c.alt.replace(m.name, '<pack>') })) }))
        }).filter(([k]) => !OWN.has(k))
      );
    expect(shared(alt)).toEqual(shared(foundation));
    // The same tokens in the same order, differing in value at most.
    const valueless = (m: PackManifest) => m.tokens.map(({ value: _value, ...t }) => t);
    expect(valueless(alt)).toEqual(valueless(foundation));
    const component =
      (pack: string) =>
      ({ id: _id, provenance, ...c }: PackManifest['components'][number]) => ({ ...c, provenance: { ...provenance, pack } });
    expect(alt.components.map(component('foundation'))).toEqual(foundation.components.map(component('foundation')));
    const fonts = (m: PackManifest) => Object.entries(m.files).filter(([path]) => path.startsWith('fonts/'));
    expect(fonts(alt)).toEqual(fonts(foundation));
  });

  it('refuse a release that is not the one the lock pins', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    writeFileSync(
      join(root, LOCK_FILE),
      lockJson({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: '0'.repeat(64) } } })
    );
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`pins ${'0'.repeat(64)}`);
  });

  it('refuse a release of another version, or one that is or is not a development fixture where it should not be', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    writeFileSync(
      join(root, LOCK_FILE),
      lockJson({ ...lock, packs: { ...lock.packs, 'foundation-alt': { ...lock.packs['foundation-alt'], version: '9.9.9' } } })
    );
    expect(await committedReleaseProblems(root)).toEqual([
      `resources/packs-dev/foundation-alt is version ${lock.packs['foundation-alt'].version}; ${LOCK_FILE} pins 9.9.9.`
    ]);
    writeFileSync(join(root, LOCK_FILE), lockJson(lock));
    repin(root, 'foundation', (m) => void (m.devOnly = true));
    repin(root, 'foundation-alt', (m) => void delete m.devOnly);
    expect(await committedReleaseProblems(root)).toEqual([
      'resources/packs/foundation must not be a development fixture.',
      'resources/packs-dev/foundation-alt must be a development fixture.'
    ]);
  });

  it('refuse a release whose code does not take what its manifest declares, as building it would', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m) => {
      const grid = m.components.find((c) => c.componentId === 'features.grid')!;
      Object.assign(grid.properties.eyebrow, { default: 'Something else' });
    });
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^resources\/packs\/foundation: its code does not match its manifest\. Component features\.grid: .*“Eyebrow” has different defaults .*“Something else” in Properties/
    );
  });

  it('refuse a release whose code reads CSS variables as the theme contract forbids, as building it would (#3798)', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m) => {
      // A component not checked for plain HTML, so the lock's record of checked code still agrees.
      const tabs = m.components.find((c) => c.componentId === 'tabs.showcase')!;
      // Another theme's token read with a fallback is fine; a misspelt core token behind one is not.
      tabs.source = tabs.source!.replace(
        '</style>',
        ':global(.x) { color: var(--so-color-sparkle, red); background: var(--so-color-brnd, red); }\n</style>'
      );
    });
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /^resources\/packs\/foundation: its code reads CSS variables the theme contract refuses\. .*\(foundation\.tabs\.showcase\) line \d+: --so-color-brnd is not a token of this theme\. Did you mean --so-color-brand\?/
    );
  });

  it('refuse a release with a section that changed since it was reviewed for Make it my own (#6330)', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m) => {
      const def = m.components.find((c) => c.componentId === 'hero.split')!;
      def.rebuildReview = { implementation: rebuildImplementation(def) };
    });
    expect(await committedReleaseProblems(root)).toEqual([]);
    repin(root, 'foundation', (m) => {
      m.components.find((c) => c.componentId === 'hero.split')!.copyFields = ['heading'];
    });
    expect(await committedReleaseProblems(root)).toEqual([
      expect.stringMatching(/^resources\/packs\/foundation: foundation's hero\.split changed since its rebuildReview: read it again/)
    ]);
  });

  it('refuse a release whose checked code is not the code its pack.json records for plain HTML (#3810, #4980)', async () => {
    const root = committedCopy();
    // Its manifest still matches its code, and the lock pins the release: only the plain-HTML record disagrees, which
    // the loader refuses outright.
    repin(root, 'foundation', (m) => {
      const hero = m.components.find((c) => c.componentId === 'hero.split')!;
      hero.source = `${hero.source}\n<!-- changed -->\n`;
    });
    expect(await committedReleaseProblems(root)).toEqual([
      'resources/packs/foundation does not load: The pack records a plain-HTML check of hero.split for code other than the code it ships.'
    ]);
    // Recorded as shipped, but with the marker-free code of before.
    const stale = committedCopy();
    repin(stale, 'foundation', (m) => {
      const hero = m.components.find((c) => c.componentId === 'hero.split')!;
      hero.source = `${hero.source}\n<!-- changed -->\n`;
      m.staticHtml!['hero.split'] = { ...m.staticHtml!['hero.split'], shipped: sha256Hex(hero.source) };
    });
    expect(await committedReleaseProblems(stale)).toEqual([
      `resources/packs/foundation's hero.split is not the code resources/packs/foundation/${PACK_MANIFEST} records as checked for plain HTML.`
    ]);
    // Code that is not checked can change freely.
    const fresh = committedCopy();
    repin(fresh, 'foundation', (m) => {
      const tabs = m.components.find((c) => c.componentId === 'tabs.showcase')!;
      tabs.source = `${tabs.source}\n<!-- changed -->\n`;
    });
    expect(await committedReleaseProblems(fresh)).toEqual([]);
  });

  it('refuse a plain-HTML record that leaves out, adds or misnames a check the releases declare', async () => {
    const record = async (id: string, change: (rows: NonNullable<PackManifest['staticHtml']>, m: PackManifest) => void) => {
      const root = committedCopy();
      repin(root, id, (m) => change(m.staticHtml!, m));
      return committedReleaseProblems(root);
    };
    expect(await record('foundation-alt', (rows) => void delete rows['cta.banner'])).toEqual([
      `resources/packs-dev/foundation-alt/${PACK_MANIFEST} records no plain-HTML check of cta.banner.`
    ]);
    expect(
      await record('foundation', (rows, m) => {
        const tabs = m.components.find((c) => c.componentId === 'tabs.showcase')!;
        rows['tabs.showcase'] = { ...rows['cta.banner'], shipped: sha256Hex(tabs.source!) };
      })
    ).toEqual([
      `resources/packs/foundation/${PACK_MANIFEST} records a plain-HTML check of tabs.showcase, which STATIC_HTML_CHECKS does not declare.`
    ]);
    expect(await record('foundation', (rows) => void (rows['logos.strip'] = { ...rows['logos.strip'], check: 'static' }))).toEqual([
      `resources/packs/foundation/${PACK_MANIFEST} records logos.strip as a static check; STATIC_HTML_CHECKS declares ticker.`
    ]);
    expect(
      await record('foundation', (rows) => void (rows['hero.split'] = { ...rows['hero.split'], unmarked: rows['hero.centered'].unmarked }))
    ).toEqual([
      `resources/packs/foundation's hero.split is not the code resources/packs/foundation/${PACK_MANIFEST} records as checked for plain HTML.`
    ]);
    expect(
      await record('foundation', (rows) => void (rows['hero.split'] = { ...rows['hero.split'], shipped: rows['hero.centered'].shipped }))
    ).toEqual([
      'resources/packs/foundation does not load: The pack records a plain-HTML check of hero.split for code other than the code it ships.'
    ]);
    expect(await record('foundation', (rows) => void (rows['tabs.missing'] = rows['hero.split']))).toEqual([
      'resources/packs/foundation does not load: The pack records a plain-HTML check of tabs.missing, which is not one of its code components.'
    ]);
  });

  it('declare for plain HTML only code each release ships, and its header and ticker checks only for their contracts', async () => {
    const { pack } = await loadPackDir(join(ROOT, 'resources', 'packs', 'foundation'), {
      dir: join(ROOT, 'resources', 'packs'),
      source: 'bundled'
    });
    const managed = {
      ...pack,
      components: pack.components.map((c) => (c.componentId === 'cta.banner' ? { ...c, kind: 'managed' as const } : c))
    };
    const header = managed.components.find((c) => c.componentId === 'shell.header')!;
    // Its root class renamed; its phone menu's class renamed in the markup alone, still named by its styles.
    const others = [
      { ...header, componentId: 'shell.other', source: header.source!.replace(/so-header(?!__)/g, 'so-top') },
      {
        ...header,
        componentId: 'shell.menu',
        source: header.source!.replace('details class="so-header__menu"', 'details class="so-top__menu"')
      }
    ];
    const { record, problems } = await staticHtmlRecord(
      { ...managed, components: [...managed.components, ...others] },
      {
        'hero.split': 'static',
        'hero.missing': 'static',
        'cta.banner': 'static',
        'hero.centered': 'header',
        'faq.list': 'ticker',
        'content.steps-media': 'ticker',
        'shell.other': 'header',
        'shell.menu': 'header',
        'shell.header': 'header',
        'logos.strip': 'ticker'
      }
    );
    expect(Object.keys(record)).toEqual(['hero.split', 'shell.header', 'logos.strip']);
    expect(problems).toEqual([
      'foundation ships no code component hero.missing, which LOCKED_RELEASES checks for plain HTML.',
      'foundation ships no code component cta.banner, which LOCKED_RELEASES checks for plain HTML.',
      "foundation's hero.centered is not a header the plain-HTML header check reads (a notice, sticking, and the so-header markup HEADER_MENU_SCRIPT selects).",
      "foundation's faq.list is not a strip the plain-HTML ticker check reads (a layout axis of wrap and ticker passed as variant_layout).",
      "foundation's content.steps-media is not a strip the plain-HTML ticker check reads (a layout axis of wrap and ticker passed as variant_layout).",
      "foundation's shell.other is not a header the plain-HTML header check reads (a notice, sticking, and the so-header markup HEADER_MENU_SCRIPT selects).",
      "foundation's shell.menu is not a header the plain-HTML header check reads (a notice, sticking, and the so-header markup HEADER_MENU_SCRIPT selects)."
    ]);
  });

  it('name every checked component a refresh changes, and take nothing as checked from a record that does not prove it', () => {
    const previous = committedStaticHtml(ROOT);
    for (const r of LOCKED_RELEASES) expect(previous[r.id]).toEqual(findTheme(r.id)!.staticHtml);
    const rows = (id: string) => structuredClone(findTheme(id)!.staticHtml!);
    const staged = Object.fromEntries(LOCKED_RELEASES.map((r) => [r.id, rows(r.id)]));
    expect(changedStaticHtml(previous, staged)).toEqual([]);
    const other = rows('foundation')['hero.centered'];
    staged.foundation['hero.split'] = { ...staged.foundation['hero.split'], shipped: other.shipped };
    staged['foundation-alt']['faq.list'] = { ...staged['foundation-alt']['faq.list'], unmarked: other.unmarked };
    staged.foundation['logos.strip'] = { ...staged.foundation['logos.strip'], check: 'static' };
    expect(changedStaticHtml(previous, staged)).toEqual(['foundation/hero.split', 'foundation/logos.strip', 'foundation-alt/faq.list']);
    // A component checked for the first time, a release that records no checks yet, or a theme with no committed
    // release, is checked by its declaration.
    const fresh = { foundation: { ...rows('foundation'), constructor: other }, signal: { 'hero.split': other } };
    expect(changedStaticHtml(previous, fresh)).toEqual([]);
    expect(changedStaticHtml({ ...previous, foundation: {} }, { foundation: { 'hero.split': other } })).toEqual([]);
    // A committed release whose record nothing proves, or one that is not a record, proves nothing was checked.
    for (const unproven of [null, undefined, 'rows', { 'hero.split': { ...other, shipped: 'x' } }])
      expect(changedStaticHtml({ ...previous, foundation: unproven }, { foundation: { 'hero.split': other } })).toEqual([
        'foundation/hero.split'
      ]);
  });

  it('read what was checked before a refresh from the release its lock pins: the working tree’s, else the one committed (#4980)', () => {
    const root = committedCopy();
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    const expected = Object.fromEntries(LOCKED_RELEASES.map((r) => [r.id, findTheme(r.id)!.staticHtml]));
    // Outside git, only the working tree's releases, each as the working tree's lock pins it.
    expect(committedStaticHtml(root)).toEqual(expected);
    const manifest = join(root, 'resources', 'packs', 'foundation', PACK_MANIFEST);
    const drop = () => {
      const m = JSON.parse(readFileSync(manifest, 'utf8')) as PackManifest;
      delete m.staticHtml!['hero.split'];
      writeFileSync(manifest, JSON.stringify(m, null, '\t') + '\n');
    };
    // A manifest edited without its pin proves nothing, so an edit cannot approve itself.
    drop();
    expect(committedStaticHtml(root).foundation).toBeNull();
    git('init', '-q');
    cpSync(join(ROOT, 'resources', 'packs', 'foundation', PACK_MANIFEST), manifest);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'releases');
    expect(committedStaticHtml(root)).toEqual(expected);
    // Edited in the working tree without its pin: the release committed with its lock still says what was checked.
    drop();
    expect(committedStaticHtml(root)).toEqual(expected);
    // Pinned by the working tree's lock (a refresh already accepted, not yet committed): the working tree's.
    repin(root, 'foundation', (m) => void delete m.staticHtml!['hero.split']);
    expect(Object.keys(committedStaticHtml(root).foundation as object)).not.toContain('hero.split');
    // Taken out of the working tree: the committed one's.
    rmSync(join(root, 'resources', 'packs', 'foundation'), { recursive: true });
    expect(committedStaticHtml(root)).toEqual(expected);
    // One the lock pins that is in neither release folder, or whose record is not one, proves nothing.
    const pinnedOnly = committedCopy();
    rmSync(join(pinnedOnly, 'resources', 'packs', 'foundation'), { recursive: true });
    expect(committedStaticHtml(pinnedOnly).foundation).toBeNull();
    const nulled = committedCopy();
    for (const staticHtml of [null, [], 'rows', { 'hero.split': { check: 'static', shipped: 'x', unmarked: 'y' } }]) {
      repin(nulled, 'foundation', (m) => void Object.assign(m, { staticHtml }));
      expect(committedStaticHtml(nulled).foundation).toBeNull();
    }
    // Moved to the other release folder, it is the same release.
    const moved = committedCopy();
    cpSync(join(moved, 'resources', 'packs-dev', 'foundation-alt'), join(moved, 'resources', 'packs', 'foundation-alt'), {
      recursive: true
    });
    rmSync(join(moved, 'resources', 'packs-dev', 'foundation-alt'), { recursive: true });
    expect(committedStaticHtml(moved)['foundation-alt']).toEqual(expected['foundation-alt']);
    // A release committed nowhere is not one: its checks are new.
    expect(
      committedStaticHtml(root, [...LOCKED_RELEASES, { id: 'signal', devOnly: false, dir: 'resources/packs', staticHtml: {} }])
    ).not.toHaveProperty('signal');
  });

  it('refuse files in a release that its pack.json does not list, which packaging would ship', async () => {
    const root = committedCopy();
    writeFileSync(join(root, 'resources', 'packs', 'foundation', 'previews', 'left-over.webp'), 'x');
    expect(await committedReleaseProblems(root)).toEqual([
      'resources/packs/foundation holds previews/left-over.webp, which its pack.json does not list.'
    ]);
  });

  it('refuse a shipped release that is not signed as its pin says, and a signature beside a development fixture (#5064)', async () => {
    const root = committedCopy();
    expect(await committedReleaseProblems(root)).toEqual([]);
    const foundation = join(root, 'resources', 'packs', 'foundation');
    const signature = readFileSync(join(foundation, PACK_SIGNATURE));
    // A published release is committed as it was signed: its signature is not left behind.
    rmSync(join(foundation, PACK_SIGNATURE));
    expect(await committedReleaseProblems(root)).toEqual([
      `resources/packs/foundation has no ${PACK_SIGNATURE}: a published release is committed as it was signed.`
    ]);
    // Signed by a key this app does not trust.
    writeFileSync(
      join(foundation, PACK_SIGNATURE),
      signPackManifest(readFileSync(join(foundation, PACK_MANIFEST)), newPackKeyPair().privateKey, 'stranger')
    );
    expect((await committedReleaseProblems(root)).join('\n')).toContain('which this version of SiteOrigin Studio does not trust');
    // Its manifest changed after it was signed, though the lock is pinned to the change.
    writeFileSync(join(foundation, PACK_SIGNATURE), signature);
    const lock = readLock(root);
    const changed = readFileSync(join(foundation, PACK_MANIFEST), 'utf8').replace(/\n$/, ' \n');
    writeFileSync(join(foundation, PACK_MANIFEST), changed);
    writeFileSync(
      join(root, LOCK_FILE),
      lockJson({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: sha(Buffer.from(changed)) } } })
    );
    expect((await committedReleaseProblems(root)).join('\n')).toContain(`${PACK_SIGNATURE} does not match the pack`);
    // Signed with a trusted key other than the one its pin names.
    publish(root, 'foundation');
    const other = readLock(root);
    writeFileSync(
      join(root, LOCK_FILE),
      lockJson({
        ...other,
        packs: {
          ...other.packs,
          foundation: { ...other.packs.foundation, release: { ...other.packs.foundation.release!, keyId: 'siteorigin-release-2026' } }
        }
      })
    );
    expect(await committedReleaseProblems(root)).toEqual([
      `resources/packs/foundation is signed with the key ${RELEASE_KEY_ID}; ${LOCK_FILE} names siteorigin-release-2026.`
    ]);
    // A development fixture is never published: a signature beside it is a file its pack.json does not list.
    const fresh = committedCopy();
    writeFileSync(join(fresh, 'resources', 'packs-dev', 'foundation-alt', PACK_SIGNATURE), signature);
    expect(await committedReleaseProblems(fresh)).toEqual([
      `resources/packs-dev/foundation-alt holds ${PACK_SIGNATURE}, which its pack.json does not list.`
    ]);
  });

  it('refuse a lock that is missing or not the shape it is written in', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    // Exactly as the refresh writes it, so a refresh that changes nothing changes no byte.
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockJson(lock));
    // A shipped release's pin names the published release it is (#5064); a development fixture's names none.
    expect(JSON.parse(lockJson(lock))).toEqual({
      builderThemesCommit: lock.builderThemesCommit,
      packs: Object.fromEntries(
        LOCKED_RELEASES.map(({ id, devOnly }) => [
          id,
          {
            version: lock.packs[id].version,
            digest: lock.packs[id].digest,
            // The copy keeps the provenance the checkout's pin records (publish), signed with the test's key.
            ...(devOnly ? {} : { release: { ...provenanceOf(id), keyId: RELEASE_KEY_ID } })
          }
        ])
      )
    });
    expect(lockJson(lock)).toBe(JSON.stringify(JSON.parse(lockJson(lock)), null, '\t') + '\n');
    // The lock pins releases only; each release records exactly the checks it declares, in the order declared, in its
    // own pack.json (#4980).
    for (const r of LOCKED_RELEASES) expect(Object.keys(findTheme(r.id)!.staticHtml ?? {})).toEqual(Object.keys(r.staticHtml));
    const write = (v: unknown) => writeFileSync(join(root, LOCK_FILE), JSON.stringify(v));
    write({ ...lock, packs: { ...lock.packs, signal: lock.packs.foundation } });
    const ids = LOCKED_RELEASES.map((r) => r.id).sort();
    expect(() => readLock(root)).toThrow(
      `${LOCK_FILE} must pin exactly ${ids.join(', ')} (it pins ${[...ids, 'signal'].sort().join(', ')}).`
    );
    write({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: 'abc' } } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation needs a version and a SHA-256 digest.`);
    write({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, version: '' } } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation needs a version and a SHA-256 digest.`);
    // One pack named by every ID joined, which a comparison of the joined lists would take for all of them.
    write({ ...lock, packs: { [ids.join(',')]: lock.packs.foundation } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE} must pin exactly ${ids.join(', ')} (it pins ${ids.join(',')}).`);
    write({ ...lock, builderThemesCommit: 'main' });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE} names no studio-themes commit.`);
    // A shipped release is pinned as the published release it is, whole; a development fixture never is (#5064).
    const { release, ...unpublished } = lock.packs.foundation;
    write({ ...lock, packs: { ...lock.packs, foundation: unpublished } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation must name the published release it is`);
    for (const broken of [
      { ...release, builderCommit: 'develop' },
      { ...release, keyId: '' },
      { ...release, archiveSha256: 'abc' },
      { builderCommit: release!.builderCommit, keyId: release!.keyId }
    ]) {
      write({ ...lock, packs: { ...lock.packs, foundation: { ...unpublished, release: broken } } });
      expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation must name the published release it is`);
    }
    write({ ...lock, packs: { ...lock.packs, 'foundation-alt': { ...lock.packs['foundation-alt'], release } } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation-alt is a development fixture, built here and never published`);
    rmSync(join(root, LOCK_FILE));
    expect(await committedReleaseProblems(root)).toEqual([`${LOCK_FILE} is missing.`]);
  });

  it('refuse a missing release, and a lock that pins other packs', async () => {
    const root = committedCopy();
    rmSync(join(root, 'resources', 'packs-dev', 'foundation-alt'), { recursive: true });
    expect((await committedReleaseProblems(root)).join('\n')).toMatch(/foundation-alt does not load/);
    const lock = readLock(root);
    writeFileSync(join(root, LOCK_FILE), JSON.stringify({ ...lock, packs: { foundation: lock.packs.foundation } }));
    expect(await committedReleaseProblems(root)).toEqual([
      `${LOCK_FILE} must pin exactly ${LOCKED_RELEASES.map((r) => r.id)
        .sort()
        .join(', ')} (it pins foundation).`
    ]);
  });

  it('refuse a release missing a thumbnail, even one that loads and matches its lock', async () => {
    const root = committedCopy();
    let missing = '';
    repin(root, 'foundation', (m, dir) => {
      const [componentId, previews] = Object.entries(m.previews ?? {}).find(([, p]) => p.variants && Object.keys(p.variants).length)!;
      const [axis, options] = Object.entries(previews.variants!)[0];
      const [option] = Object.keys(options);
      // The thumbnail goes from the release whole, as a build that never drew it leaves it.
      delete m.files[options[option]];
      rmSync(join(dir, options[option]));
      delete options[option];
      missing = `${componentId} ${axis}=${option}`;
    });
    expect(await committedReleaseProblems(root)).toEqual([`resources/packs/foundation has no thumbnail for ${missing}.`]);
  });

  it('take a release whose site kits carry no covers: they travel beside it, for the catalogue (kit-covers.ts)', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m, dir) => {
      for (const kit of m.siteKits ?? []) {
        for (const c of kit.covers ?? []) {
          delete m.files[c.file];
          rmSync(join(dir, c.file));
        }
        delete kit.covers;
      }
    });
    expect(await committedReleaseProblems(root)).toEqual([]);
  });

  it('count a thumbnail of the defaults and of each other option, for every component but the shell', () => {
    const def = (
      componentId: string,
      category: string,
      variantAxes?: Record<string, { default: string; options: Record<string, object> }>
    ) => ({ componentId, category, variantAxes }) as unknown as ThemePack['components'][number];
    const pack = {
      components: [
        def('shell.header', 'shell'),
        def('hero.split', 'hero', { tone: { default: 'default', options: { default: {}, inverse: {}, muted: {} } } }),
        def('cta.banner', 'conversion')
      ],
      previews: {
        'hero.split': { default: 'previews/hero.split.webp', variants: { tone: { inverse: 'previews/hero.split--tone-inverse.webp' } } }
      }
    } as unknown as ThemePack;
    expect(missingPreviews(pack)).toEqual(['hero.split tone=muted', 'cta.banner']);
  });
});

describe('finding a studio-themes checkout', () => {
  it('takes the one the environment names, and refuses a folder that is not one', () => {
    const root = tmp();
    const checkout = join(tmp(), 'components');
    mkdirSync(join(checkout, 'themes'), { recursive: true });
    writeFileSync(join(checkout, 'themes', 'bundled.ts'), '');
    expect(findCheckout(root, { [CHECKOUT_ENV]: checkout })).toBe(checkout);
    expect(() => findCheckout(root, { [CHECKOUT_ENV]: join(root, 'missing') })).toThrow(/is not a studio-themes checkout/);
  });

  it('takes a relative path from the checkout it builds, before one beside it', () => {
    const parent = tmp();
    const root = join(parent, 'builder');
    for (const d of [join(parent, 'studio-themes'), join(parent, 'named')]) {
      mkdirSync(join(d, 'themes'), { recursive: true });
      writeFileSync(join(d, 'themes', 'bundled.ts'), '');
    }
    mkdirSync(root);
    expect(findCheckout(root, { [CHECKOUT_ENV]: '  ../named ' })).toBe(join(parent, 'named'));
    expect(findCheckout(root, { [CHECKOUT_ENV]: '' })).toBe(join(parent, 'studio-themes'));
  });

  it('finds one beside the main checkout from a worktree of it', () => {
    const parent = tmp();
    const main = join(parent, 'checkout');
    const worktree = join(parent, 'worktrees', 'feature');
    mkdirSync(main);
    const git = (cwd: string, ...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'ignore' });
    git(main, 'init', '-q');
    git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(main, 'worktree', 'add', '-q', '--detach', worktree);
    expect(findCheckout(worktree, {})).toBeNull();
    mkdirSync(join(parent, 'studio-themes', 'themes'), { recursive: true });
    writeFileSync(join(parent, 'studio-themes', 'themes', 'bundled.ts'), '');
    // Git names the main checkout by its real path.
    expect(findCheckout(worktree, {})).toBe(join(realpathSync(parent), 'studio-themes'));
  });

  it('finds one beside the checkout, and none when there is none', () => {
    const parent = tmp();
    const root = join(parent, 'builder');
    mkdirSync(root);
    expect(findCheckout(root, {})).toBeNull();
    mkdirSync(join(parent, 'studio-themes', 'themes'), { recursive: true });
    writeFileSync(join(parent, 'studio-themes', 'themes', 'bundled.ts'), '');
    expect(findCheckout(root, {})).toBe(join(parent, 'studio-themes'));
  });
});
