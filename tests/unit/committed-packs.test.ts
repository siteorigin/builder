// The theme releases built from siteorigin/builder-themes and committed here (#997): they load as the app loads
// them at startup and are the releases the lock pins, so a change to the pack format or the schema that stops them
// loading fails here, on PR CI too (vitest.config.ts reruns the suite when a release or the lock changes).
import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BUNDLED_PACKS, BUNDLED_PACK_IDS, PACK_MANIFEST, type PackManifest } from '@catalogue/pack';
import type { ThemePack } from '@catalogue/pack';
import { defaultTheme, findTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { buildSearchIndex } from '@generator/search';
import { pageHeadings, renderedContent } from '@generator/checks';
import { loadPackDir } from '../../src/main/packs/loader';
import { loadBundledPacks, loadInstalledPacks, packPreview, packRoots } from '../../src/main/packs/installed';
import { sha } from '../../src/main/project/fsutil';
import { ProjectSession, ThemeUnavailableError } from '../../src/main/project/session';
import { packFileInfo } from '../../src/main/packs/files';
import { restorePacks } from './fixtures/packs';
import { CHECKOUT_ENV, LOCKED_RELEASES, LOCK_FILE, committedReleaseProblems, findCheckout, lockJson, missingPreviews, readLock } from '../../scripts/packs/locked-releases';

const ROOT = resolve(import.meta.dirname, '..', '..');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-committed-packs-'));
  dirs.push(d);
  return d;
};

/** An app resources folder holding only the committed releases and the lock, copied from this checkout. */
function committedCopy(): string {
  const root = tmp();
  for (const r of LOCKED_RELEASES) cpSync(join(ROOT, r.dir, r.id), join(root, r.dir, r.id), { recursive: true });
  cpSync(join(ROOT, LOCK_FILE), join(root, LOCK_FILE));
  return root;
}

/** Change a copied release's pack.json and pin the lock to the result, so only what `change` did is wrong with it. */
function repin(root: string, id: string, change: (m: PackManifest, dir: string) => void): void {
  const r = LOCKED_RELEASES.find((x) => x.id === id)!;
  const dir = join(root, r.dir, r.id);
  const manifest = JSON.parse(readFileSync(join(dir, PACK_MANIFEST), 'utf8')) as PackManifest;
  change(manifest, dir);
  const raw = JSON.stringify(manifest, null, '\t') + '\n';
  writeFileSync(join(dir, PACK_MANIFEST), raw);
  const lock = readLock(root);
  writeFileSync(join(root, LOCK_FILE), lockJson({ ...lock, packs: { ...lock.packs, [id]: { ...lock.packs[id], digest: sha(Buffer.from(raw)) } } }));
}

describe('the committed theme releases', () => {
  it('load as the app loads them at startup, as the releases the lock pins', async () => {
    const root = committedCopy();
    const userData = tmp();
    const catalogue = await loadInstalledPacks(packRoots(root, userData));
    expect(catalogue.refused).toEqual([]);
    // Every pack BUNDLED_PACKS declares, in its order, and nothing else.
    expect(catalogue.packs.map((p) => p.id)).toEqual(BUNDLED_PACK_IDS);
    const lock = readLock(ROOT);
    for (const pack of catalogue.packs) {
      expect(pack.source).toBe('bundled');
      expect({ version: pack.version, digest: pack.digest }).toEqual(lock.packs[pack.id]);
    }
    // They are the registry the test setup made, as the app's startup registers them.
    const foundation = catalogue.packs.find((p) => p.id === 'foundation')!;
    expect(defaultTheme()).toBe(foundation);
    expect(findTheme('foundation-alt')).toBe(catalogue.packs.find((p) => p.id === 'foundation-alt'));
    expect(findTheme('foundation-alt')?.devOnly).toBe(true);
    // builder-themes' Foundation is made of Svelte components.
    expect(foundation.components.every((c) => c.kind === 'code')).toBe(true);
    const blank = createStarterState('blank', 'Pack search', false);
    const pageId = blank.site.homePageId;
    const withText = applyOperations(blank, [
      { type: 'node.insert', owner: { kind: 'page', id: pageId }, componentId: 'content.text', props: {
        heading: 'Workshop',
        body: [{ type: 'p', spans: [{ text: 'A walnut bench made for the library.' }] }]
      } }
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

  it('start a packaged app, which has no development fixtures, and hold a project that uses one read-only as a theme not installed (#2336)', async () => {
    const project = tmp();
    const state = applyOperations(createStarterState('business', 'Fixture', false), [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    await (await ProjectSession.create(project, state)).close();
    // A packaged app's resources: the shipped releases only.
    const resources = committedCopy();
    rmSync(join(resources, 'resources', 'packs-dev'), { recursive: true });
    try {
      const catalogue = await loadInstalledPacks(packRoots(resources, tmp()));
      expect(catalogue.refused).toEqual([]);
      expect(catalogue.packs.map((p) => p.id)).toEqual(BUNDLED_PACKS.filter((p) => !p.devOnly).map((p) => p.id));
      const err = await ProjectSession.open(project, 'test').catch((e) => e);
      expect(err).toBeInstanceOf(ThemeUnavailableError);
      expect((err as Error).message).toMatch(/uses the theme "foundation-alt" 0\.1\.0, which is not installed/);
    } finally {
      await restorePacks();
    }
  });

  it('are the themes tests and scripts load, which refuse a release that does not load rather than go without it', async () => {
    const root = committedCopy();
    const lock = readLock(ROOT);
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
  });

  it('keep the fixture to Foundation with other token values, so a change reaches both releases or neither (#2610)', () => {
    // builder-themes builds foundation-alt from Foundation's own components, stylesheet and profile, changing only
    // some tokens' values; a change made to one committed release and not the other is one a rebuild would not make.
    const read = (r: (typeof LOCKED_RELEASES)[number]) => JSON.parse(readFileSync(join(ROOT, r.dir, r.id, PACK_MANIFEST), 'utf8')) as PackManifest;
    const [foundation, alt] = ['foundation', 'foundation-alt'].map((id) => read(LOCKED_RELEASES.find((r) => r.id === id)!));
    // The thumbnails are drawn in each pack's own tokens, so only their file contents differ: the paths and the fonts are the same.
    const OWN = new Set(['id', 'name', 'description', 'devOnly', 'tokens', 'components', 'files']);
    const shared = (m: PackManifest) => Object.fromEntries(Object.entries(m).filter(([k]) => !OWN.has(k)));
    expect(shared(alt)).toEqual(shared(foundation));
    // The same tokens in the same order, differing in value at most.
    const valueless = (m: PackManifest) => m.tokens.map(({ value: _value, ...t }) => t);
    expect(valueless(alt)).toEqual(valueless(foundation));
    const component = (pack: string) => ({ id: _id, provenance, ...c }: PackManifest['components'][number]) => ({ ...c, provenance: { ...provenance, pack } });
    expect(alt.components.map(component('foundation'))).toEqual(foundation.components.map(component('foundation')));
    const fonts = (m: PackManifest) => Object.entries(m.files).filter(([path]) => path.startsWith('fonts/'));
    expect(fonts(alt)).toEqual(fonts(foundation));
  });

  it('refuse a release that is not the one the lock pins', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    writeFileSync(join(root, LOCK_FILE), lockJson({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: '0'.repeat(64) } } }));
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`pins ${'0'.repeat(64)}`);
  });

  it('refuse a release of another version, or one that is or is not a development fixture where it should not be', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    writeFileSync(join(root, LOCK_FILE), lockJson({ ...lock, packs: { ...lock.packs, 'foundation-alt': { ...lock.packs['foundation-alt'], version: '9.9.9' } } }));
    expect(await committedReleaseProblems(root)).toEqual([`resources/packs-dev/foundation-alt is version ${lock.packs['foundation-alt'].version}; ${LOCK_FILE} pins 9.9.9.`]);
    writeFileSync(join(root, LOCK_FILE), lockJson(lock));
    repin(root, 'foundation', (m) => void (m.devOnly = true));
    repin(root, 'foundation-alt', (m) => void delete m.devOnly);
    expect(await committedReleaseProblems(root)).toEqual(['resources/packs/foundation must not be a development fixture.', 'resources/packs-dev/foundation-alt must be a development fixture.']);
  });

  it('refuse a release whose code does not take what its manifest declares, as building it would', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m) => {
      const grid = m.components.find((c) => c.componentId === 'features.grid')!;
      Object.assign(grid.properties.eyebrow, { default: 'Something else' });
    });
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^resources\/packs\/foundation: its code does not match its manifest\. Component features\.grid: .*eyebrow/);
  });

  it('refuse a release whose code reads CSS variables as the theme contract forbids, as building it would (#3798)', async () => {
    const root = committedCopy();
    repin(root, 'foundation', (m) => {
      const grid = m.components.find((c) => c.componentId === 'features.grid')!;
      // Another theme's token read with a fallback is fine; a misspelt core token behind one is not.
      grid.source = grid.source!.replace('</style>', ':global(.x) { color: var(--so-color-sparkle, red); background: var(--so-color-brnd, red); }\n</style>');
    });
    const problems = await committedReleaseProblems(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^resources\/packs\/foundation: its code reads CSS variables the theme contract refuses\. .*\(foundation\.features\.grid\) line \d+: --so-color-brnd is not a token of this theme\. Did you mean --so-color-brand\?/);
  });

  it('refuse files in a release that its pack.json does not list, which packaging would ship', async () => {
    const root = committedCopy();
    writeFileSync(join(root, 'resources', 'packs', 'foundation', 'previews', 'left-over.webp'), 'x');
    expect(await committedReleaseProblems(root)).toEqual(['resources/packs/foundation holds previews/left-over.webp, which its pack.json does not list.']);
  });

  it('refuse a lock that is missing or not the shape it is written in', async () => {
    const root = committedCopy();
    const lock = readLock(root);
    // Exactly as the refresh writes it, so a refresh that changes nothing changes no byte.
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockJson(lock));
    expect(lockJson(lock)).toBe(
      `{\n\t"builderThemesCommit": "${lock.builderThemesCommit}",\n\t"packs": {\n${LOCKED_RELEASES.map(({ id }) => `\t\t"${id}": {\n\t\t\t"version": "${lock.packs[id].version}",\n\t\t\t"digest": "${lock.packs[id].digest}"\n\t\t}`).join(',\n')}\n\t}\n}\n`
    );
    const write = (v: unknown) => writeFileSync(join(root, LOCK_FILE), JSON.stringify(v));
    write({ ...lock, packs: { ...lock.packs, signal: lock.packs.foundation } });
    const ids = LOCKED_RELEASES.map((r) => r.id).sort();
    expect(() => readLock(root)).toThrow(`${LOCK_FILE} must pin exactly ${ids.join(', ')} (it pins ${[...ids, 'signal'].sort().join(', ')}).`);
    write({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, digest: 'abc' } } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation needs a version and a SHA-256 digest.`);
    write({ ...lock, packs: { ...lock.packs, foundation: { ...lock.packs.foundation, version: '' } } });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE}: foundation needs a version and a SHA-256 digest.`);
    write({ ...lock, builderThemesCommit: 'main' });
    expect(() => readLock(root)).toThrow(`${LOCK_FILE} names no builder-themes commit.`);
    rmSync(join(root, LOCK_FILE));
    expect(await committedReleaseProblems(root)).toEqual([`${LOCK_FILE} is missing.`]);
  });

  it('refuse a missing release, and a lock that pins other packs', async () => {
    const root = committedCopy();
    rmSync(join(root, 'resources', 'packs-dev', 'foundation-alt'), { recursive: true });
    expect((await committedReleaseProblems(root)).join('\n')).toMatch(/foundation-alt does not load/);
    const lock = readLock(root);
    writeFileSync(join(root, LOCK_FILE), JSON.stringify({ ...lock, packs: { foundation: lock.packs.foundation } }));
    expect(await committedReleaseProblems(root)).toEqual([`${LOCK_FILE} must pin exactly ${LOCKED_RELEASES.map((r) => r.id).sort().join(', ')} (it pins foundation).`]);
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

  it('count a thumbnail of the defaults and of each other option, for every component but the shell', () => {
    const def = (componentId: string, category: string, variantAxes?: Record<string, { default: string; options: Record<string, object> }>) => ({ componentId, category, variantAxes }) as unknown as ThemePack['components'][number];
    const pack = {
      components: [def('shell.header', 'shell'), def('hero.split', 'hero', { tone: { default: 'default', options: { default: {}, inverse: {}, muted: {} } } }), def('cta.banner', 'conversion')],
      previews: { 'hero.split': { default: 'previews/hero.split.webp', variants: { tone: { inverse: 'previews/hero.split--tone-inverse.webp' } } } }
    } as unknown as ThemePack;
    expect(missingPreviews(pack)).toEqual(['hero.split tone=muted', 'cta.banner']);
  });
});

describe('finding a builder-themes checkout', () => {
  it('takes the one the environment names, and refuses a folder that is not one', () => {
    const root = tmp();
    const checkout = join(tmp(), 'components');
    mkdirSync(join(checkout, 'themes'), { recursive: true });
    writeFileSync(join(checkout, 'themes', 'bundled.ts'), '');
    expect(findCheckout(root, { [CHECKOUT_ENV]: checkout })).toBe(checkout);
    expect(() => findCheckout(root, { [CHECKOUT_ENV]: join(root, 'missing') })).toThrow(/is not a builder-themes checkout/);
  });

  it('takes a relative path from the checkout it builds, before one beside it', () => {
    const parent = tmp();
    const root = join(parent, 'builder');
    for (const d of [join(parent, 'builder-themes'), join(parent, 'named')]) {
      mkdirSync(join(d, 'themes'), { recursive: true });
      writeFileSync(join(d, 'themes', 'bundled.ts'), '');
    }
    mkdirSync(root);
    expect(findCheckout(root, { [CHECKOUT_ENV]: '  ../named ' })).toBe(join(parent, 'named'));
    expect(findCheckout(root, { [CHECKOUT_ENV]: '' })).toBe(join(parent, 'builder-themes'));
  });

  it('finds one beside the main checkout from a worktree of it', () => {
    const parent = tmp();
    const main = join(parent, 'checkout');
    const worktree = join(parent, 'worktrees', 'feature');
    mkdirSync(main);
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'ignore' });
    git(main, 'init', '-q');
    git(main, 'commit', '-q', '--allow-empty', '-m', 'init');
    git(main, 'worktree', 'add', '-q', '--detach', worktree);
    expect(findCheckout(worktree, {})).toBeNull();
    mkdirSync(join(parent, 'builder-themes', 'themes'), { recursive: true });
    writeFileSync(join(parent, 'builder-themes', 'themes', 'bundled.ts'), '');
    // Git names the main checkout by its real path.
    expect(findCheckout(worktree, {})).toBe(join(realpathSync(parent), 'builder-themes'));
  });

  it('finds one beside the checkout, and none when there is none', () => {
    const parent = tmp();
    const root = join(parent, 'builder');
    mkdirSync(root);
    expect(findCheckout(root, {})).toBeNull();
    mkdirSync(join(parent, 'builder-themes', 'themes'), { recursive: true });
    writeFileSync(join(parent, 'builder-themes', 'themes', 'bundled.ts'), '');
    expect(findCheckout(root, {})).toBe(join(parent, 'builder-themes'));
  });
});
