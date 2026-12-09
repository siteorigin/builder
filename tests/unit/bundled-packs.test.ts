// A bundled theme is declared once, in BUNDLED_PACKS (#3795): the releases the app loads, the reserved IDs, the
// committed releases' folders and lock, and `npm run build:packs`' refresh all follow that list. These tests hold the
// declaration to its rules and prove a third declared pack loads, orders and refreshes like the two that ship today.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUNDLED_PACKS,
  BUNDLED_PACK_IDS,
  PACK_ID_RE,
  PACK_MANIFEST,
  previewFiles,
  type AuthoredPack,
  type PackManifest,
  type ThemePack
} from '@catalogue/pack';
import { createPack } from '@catalogue/dsl';
import { builtinFont } from '@catalogue/builtin-fonts';
import { findTheme } from '@catalogue/index';
import { buildPack, writeRelease } from '../../src/main/packs/build';
import { loadPackDir, loadPacks } from '../../src/main/packs/loader';
import { bundledPackRoots } from '../../src/main/packs/installed';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import {
  LOCKED_RELEASES,
  LOCK_FILE,
  STAGING,
  STATIC_HTML_CHECKS,
  committedReleaseProblems,
  lockedReleases,
  publishedPinConflicts,
  publishedPinsSeen,
  readLock,
  refreshReleases,
  removeUnshipped,
  staticHtmlRecord,
  type LockedRelease,
  type StagedRelease
} from '../../scripts/packs/locked-releases';
import { sha } from '../../src/main/project/fsutil';
import { ROOT, metaOf } from './fixtures/packs';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-bundled-packs-'));
  dirs.push(d);
  return d;
};

describe('the bundled pack declaration', () => {
  it('lists Foundation first, as the default theme, and the development fixtures after every shipped theme', () => {
    expect(BUNDLED_PACKS[0]).toEqual({ id: 'foundation', devOnly: false });
    expect(BUNDLED_PACKS.find((p) => p.id === 'foundation-alt')?.devOnly).toBe(true);
    const firstFixture = BUNDLED_PACKS.findIndex((p) => p.devOnly);
    expect(BUNDLED_PACKS.slice(firstFixture).every((p) => p.devOnly)).toBe(true);
    for (const { id } of BUNDLED_PACKS) expect(id).toMatch(PACK_ID_RE);
    expect(new Set(BUNDLED_PACK_IDS).size).toBe(BUNDLED_PACKS.length);
    expect(BUNDLED_PACK_IDS).toEqual(BUNDLED_PACKS.map((p) => p.id));
  });

  it('puts each committed release in the folder of its kind: shipped themes packaged, fixtures never', () => {
    expect(LOCKED_RELEASES).toEqual(
      BUNDLED_PACKS.map((p) => ({
        ...p,
        dir: p.devOnly ? 'resources/packs-dev' : 'resources/packs',
        staticHtml: STATIC_HTML_CHECKS[p.id] ?? {}
      }))
    );
    // The lock pins exactly the declared packs.
    expect(Object.keys((JSON.parse(readFileSync(join(ROOT, LOCK_FILE), 'utf8')) as { packs: object }).packs).sort()).toEqual(
      [...BUNDLED_PACK_IDS].sort()
    );
  });
});

/** A third bundled theme: Foundation's components under another identity, named to sort before Foundation. */
const THIRD = 'aurora';
const DECLARED = [
  { id: 'foundation', devOnly: false },
  { id: THIRD, devOnly: false },
  { id: 'foundation-alt', devOnly: true }
] as const;
const RELEASES = lockedReleases(DECLARED);
const IDS = DECLARED.map((p) => p.id);

/** A bundled theme as builder-themes authors it: a committed one as the app loads it, or the third, made from Foundation. */
function authored(id: string): AuthoredPack {
  const shipped = findTheme(id);
  if (shipped) return { ...metaOf(shipped, { fonts: shipped.fonts.map((f) => builtinFont(f.name)) }), components: shipped.components };
  const foundation = findTheme('foundation')!;
  // Without Foundation's content, which places sample pictures this release does not carry.
  const author = createPack(
    metaOf(foundation, {
      id,
      name: 'Aurora',
      fonts: foundation.fonts.map((f) => builtinFont(f.name)),
      pageLayouts: undefined,
      patterns: undefined,
      siteKits: undefined,
      collectionLayouts: undefined,
      defaults: undefined
    })
  );
  return author.define(foundation.components.map((c) => author.adopt(c)));
}

/** The key a shipped release staged here is signed with, as SiteOrigin signs a published one: trusted for these tests. */
const RELEASE_KEY_ID = 'bundled-packs-test';
const RELEASE_KEYS = newPackKeyPair();
let untrust = () => undefined as void;
beforeAll(() => void (untrust = trustPackKeyForTests(RELEASE_KEY_ID, RELEASE_KEYS.publicKey)));
afterAll(() => untrust());

/**
 * Stage a release as the build does, without drawing thumbnails: the committed ones' own thumbnails, kit covers and
 * sample pictures, and Foundation's thumbnails for the third, whose components are Foundation's, recording the
 * plain-HTML checks `declared` names. A shipped one stands for its published release (#5064): signed, with the
 * provenance its pin records.
 */
async function stage(theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']): Promise<StagedRelease> {
  const like = findTheme(theme.id) ?? findTheme('foundation')!;
  const likeDir = join(ROOT, LOCKED_RELEASES.find((r) => r.id === like.id)!.dir, like.id);
  const { pack, files } = buildPack(theme);
  const own = like.id === theme.id;
  // Every thumbnail, those drawn in a style variation too (#4053).
  const thumbs = Object.values(like.previews ?? {}).flatMap(previewFiles);
  const mediaFiles = own ? (like.media ?? []).map((m) => m.file) : [];
  // Each kit's covers, from the committed release of the same kits.
  const siteKits = pack.siteKits?.map((kit) => {
    const covers = like.siteKits?.find((k) => k.id === kit.id)?.covers;
    return own && covers ? { ...kit, covers } : kit;
  });
  const coverFiles = (siteKits ?? []).flatMap((k) => (k.covers ?? []).map((c) => c.file));
  const bytes = new Map([...thumbs, ...mediaFiles, ...coverFiles].map((f) => [f, readFileSync(join(likeDir, f))]));
  const staged = join(dir, STAGING, pack.id);
  const { record } = await staticHtmlRecord(pack, declared);
  const digest = writeRelease(
    staged,
    {
      ...pack,
      previews: like.previews,
      ...(siteKits ? { siteKits } : {}),
      ...(own && like.media ? { media: like.media } : {}),
      ...(Object.keys(record).length ? { staticHtml: record } : {})
    },
    files,
    bytes
  );
  const loaded = await loadPackDir(staged, { dir, source: 'bundled' });
  if (theme.devOnly) return { pack: loaded.pack, digest, line: pack.id };
  writeFileSync(
    join(staged, PACK_SIGNATURE),
    signPackManifest(readFileSync(join(staged, PACK_MANIFEST)), RELEASE_KEYS.privateKey, RELEASE_KEY_ID)
  );
  const release = { builderCommit: 'c'.repeat(40), keyId: RELEASE_KEY_ID, archiveSha256: 'd'.repeat(64) };
  return { pack: loaded.pack, digest, release, line: pack.id };
}

const COMMIT = 'a'.repeat(40);

describe('a third bundled pack', () => {
  // Each refresh stages every release's thumbnails, those drawn in its style variations too (#4053): more than the default time.
  it('refreshes into its folder beside the others, pinned by the lock, and loads in the declared order', async () => {
    // The fixture is a pack the app does not declare.
    expect(BUNDLED_PACK_IDS).not.toContain(THIRD);
    const root = tmp();
    // builder-themes lists its bundled themes in an order of its own: the Builder's declaration orders them.
    const themes = [authored('foundation-alt'), authored(THIRD), authored('foundation')];
    const staged = await refreshReleases(root, COMMIT, themes, stage, RELEASES);
    expect(staged.map((s) => s.pack.id)).toEqual(IDS);
    // Two shipped releases shared one staging folder: both were put in place, and no staging is left behind.
    for (const r of RELEASES) expect(existsSync(join(root, r.dir, r.id, PACK_MANIFEST)), r.id).toBe(true);
    expect(existsSync(join(root, 'resources', 'packs', THIRD))).toBe(true);
    expect(existsSync(join(root, 'resources', 'packs-dev', THIRD))).toBe(false);
    for (const folder of ['packs', 'packs-dev']) expect(existsSync(join(root, 'resources', folder, STAGING))).toBe(false);
    const lock = readLock(root, RELEASES);
    expect(lock.builderThemesCommit).toBe(COMMIT);
    expect(Object.keys(lock.packs)).toEqual(IDS);
    expect(await committedReleaseProblems(root, RELEASES)).toEqual([]);
    // Without the third declared, the same releases are not what the lock pins.
    expect(await committedReleaseProblems(root, lockedReleases(BUNDLED_PACKS))).toEqual([
      `${LOCK_FILE} must pin exactly ${[...BUNDLED_PACK_IDS].sort().join(', ')} (it pins ${[...IDS].sort().join(', ')}).`
    ]);

    // The app loads them in the declared order, not by name, so Foundation stays the default theme.
    const { packs, refused } = await loadPacks(bundledPackRoots(root), IDS);
    expect(refused).toEqual([]);
    expect(packs.map((p) => [p.pack.id, !!p.pack.devOnly])).toEqual(DECLARED.map((p) => [p.id, p.devOnly]));
    expect(packs.find((p) => !p.pack.devOnly)?.pack.id).toBe('foundation');
    // The order is the list's: declared first, the third would load first.
    const reordered = await loadPacks(bundledPackRoots(root), [THIRD, 'foundation', 'foundation-alt']);
    expect(reordered.packs.map((p) => p.pack.id)).toEqual([THIRD, 'foundation', 'foundation-alt']);

    // The sweep keeps every declared release, and takes out an undeclared one and a copy in the wrong folder.
    mkdirSync(join(root, 'resources', 'packs', 'stray'));
    mkdirSync(join(root, 'resources', 'packs-dev', THIRD));
    mkdirSync(join(root, 'resources', 'packs', '.staging-1'));
    expect(removeUnshipped(root, RELEASES)).toEqual(['resources/packs/stray', `resources/packs-dev/${THIRD}`]);
    // A build's staging folder is not a release: another run may be using it.
    expect(existsSync(join(root, 'resources', 'packs', '.staging-1'))).toBe(true);
    expect(await committedReleaseProblems(root, RELEASES)).toEqual([]);
    expect(removeUnshipped(root, RELEASES)).toEqual([]);
  }, 60_000);

  // Each refresh stages every release's thumbnails, those drawn in its style variations too (#4053): more than the default time.
  it('is refused when builder-themes does not bundle exactly the declared packs, or disagrees on a fixture, and nothing is replaced', async () => {
    const root = tmp();
    await refreshReleases(root, COMMIT, IDS.map(authored), stage, RELEASES);
    const lockBefore = readFileSync(join(root, LOCK_FILE), 'utf8');
    const missing = refreshReleases(root, 'b'.repeat(40), [authored('foundation'), authored('foundation-alt')], stage, RELEASES);
    await expect(missing).rejects.toThrow(
      /builder-themes bundles foundation, foundation-alt; this repository locks foundation, aurora, foundation-alt\. Declare each bundled theme in BUNDLED_PACKS/
    );
    const fixture = refreshReleases(
      root,
      'b'.repeat(40),
      [authored('foundation'), { ...authored(THIRD), devOnly: true }, authored('foundation-alt')],
      stage,
      RELEASES
    );
    await expect(fixture).rejects.toThrow(/builder-themes' aurora must not be a development fixture/);
    const foundationManifest = join(root, 'resources', 'packs', 'foundation', PACK_MANIFEST);
    const manifestBefore = readFileSync(foundationManifest, 'utf8');
    // A release that fails after another has staged a changed release leaves the committed ones and the lock as they were.
    let calls = 0;
    const failing = (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) =>
      ++calls === 2 ? Promise.reject(new Error('drawing failed')) : stage({ ...theme, description: 'Changed.' }, dir, declared);
    await expect(refreshReleases(root, 'b'.repeat(40), IDS.map(authored), failing, RELEASES)).rejects.toThrow('drawing failed');
    expect(readFileSync(foundationManifest, 'utf8')).toBe(manifestBefore);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    // Releases that load alone but not together (here a second copy of Foundation, as a fixture) replace nothing either.
    const doubled = async (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) => {
      const s = await stage({ ...theme, description: 'Changed.' }, dir, declared);
      if (theme.id === THIRD)
        cpSync(join(root, 'resources', 'packs', STAGING, 'foundation'), join(root, 'resources', 'packs-dev', STAGING, 'foundation'), {
          recursive: true
        });
      return s;
    };
    await expect(refreshReleases(root, 'b'.repeat(40), IDS.map(authored), doubled, RELEASES)).rejects.toThrow(/do not load together/);
    expect(readFileSync(foundationManifest, 'utf8')).toBe(manifestBefore);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    // A release staged without the checks declared for it replaces nothing.
    await expect(refreshReleases(root, 'b'.repeat(40), IDS.map(authored), (theme, dir) => stage(theme, dir, {}), RELEASES)).rejects.toThrow(
      `resources/packs/${STAGING}/foundation/${PACK_MANIFEST} records no plain-HTML check of hero.centered.`
    );
    expect(readFileSync(foundationManifest, 'utf8')).toBe(manifestBefore);
    // Code checked for plain HTML that changed replaces nothing until each changed component is accepted by name. A
    // published release that changes is a new version (#5064).
    const edited = (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) =>
      stage(
        {
          ...theme,
          version: '9.0.0',
          components: theme.components
            .map((c) => (c.provenance ? { ...c, provenance: { ...c.provenance, packVersion: '9.0.0' } } : c))
            .map((c) =>
              c.componentId === 'hero.split' && typeof c.source === 'string' ? { ...c, source: `${c.source}\n<!-- changed -->\n` } : c
            )
        },
        dir,
        declared
      );
    await expect(
      refreshReleases(root, 'b'.repeat(40), IDS.map(authored), edited, RELEASES, new Set(['foundation/hero.split']))
    ).rejects.toThrow(
      /changed: foundation-alt\/hero\.split\. .*--accept-static-html=foundation\/hero\.split,foundation-alt\/hero\.split.*Nothing was replaced\./
    );
    expect(readFileSync(foundationManifest, 'utf8')).toBe(manifestBefore);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    await refreshReleases(
      root,
      'b'.repeat(40),
      IDS.map(authored),
      edited,
      RELEASES,
      new Set(['foundation/hero.split', 'foundation-alt/hero.split'])
    );
    // The new record is in the release's pack.json, which the lock pins, and the lock holds none of it (#4980).
    const recorded = (manifest: string) => (JSON.parse(manifest) as PackManifest).staticHtml!;
    const relocked = recorded(readFileSync(foundationManifest, 'utf8'));
    expect(relocked['hero.split']).not.toEqual(recorded(manifestBefore)['hero.split']);
    expect(relocked['hero.centered']).toEqual(recorded(manifestBefore)['hero.centered']);
    expect(readLock(root, RELEASES).packs.foundation).toEqual({
      version: '9.0.0',
      digest: sha(readFileSync(foundationManifest)),
      release: { builderCommit: 'c'.repeat(40), keyId: RELEASE_KEY_ID, archiveSha256: 'd'.repeat(64) }
    });
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).not.toContain('staticHtml');
    // The third declares no checks, so its copy of the same code is recorded as nothing.
    const third = JSON.parse(readFileSync(join(root, 'resources', 'packs', THIRD, PACK_MANIFEST), 'utf8')) as PackManifest;
    expect(third.staticHtml).toBeUndefined();
    // An ID that is no pack ID is refused before anything is staged under it.
    const escaping = refreshReleases(
      root,
      'b'.repeat(40),
      [authored('foundation'), { ...authored(THIRD), id: '../aurora' }, authored('foundation-alt')],
      stage,
      lockedReleases([
        { id: 'foundation', devOnly: false },
        { id: '../aurora', devOnly: false },
        { id: 'foundation-alt', devOnly: true }
      ])
    );
    await expect(escaping).rejects.toThrow(/"\.\.\/aurora" are not valid pack IDs/);
    for (const folder of ['packs', 'packs-dev']) expect(existsSync(join(root, 'resources', folder, STAGING))).toBe(false);
    expect(await committedReleaseProblems(root, RELEASES)).toEqual([]);
  }, 60_000);

  it('takes each shipped release from its published release, never a fixture, and one version of it as one release (#5064)', async () => {
    const root = tmp();
    await refreshReleases(root, COMMIT, IDS.map(authored), stage, RELEASES);
    const lock = readLock(root, RELEASES);
    expect(lock.packs.foundation.release).toEqual({ builderCommit: 'c'.repeat(40), keyId: RELEASE_KEY_ID, archiveSha256: 'd'.repeat(64) });
    expect(lock.packs['foundation-alt'].release).toBeUndefined();
    // The same releases again change nothing, and are no conflict.
    const lockBefore = readFileSync(join(root, LOCK_FILE), 'utf8');
    await refreshReleases(root, COMMIT, IDS.map(authored), stage, RELEASES);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    const foundationManifest = join(root, 'resources', 'packs', 'foundation', PACK_MANIFEST);
    const manifestBefore = readFileSync(foundationManifest, 'utf8');
    const version = lock.packs.foundation.version;
    // Another release under a version already pinned to a published one replaces nothing.
    const changed = (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) =>
      stage({ ...theme, description: 'Changed.' }, dir, declared);
    await expect(refreshReleases(root, COMMIT, IDS.map(authored), changed, RELEASES)).rejects.toThrow(
      new RegExp(
        `foundation ${version.replaceAll('.', '\\.')} is already pinned to the published release with digest ${lock.packs.foundation.digest} \\(the working tree's ${LOCK_FILE}\\); this release of it has digest [0-9a-f]{64}\\..*Publish it under a new version\\. Nothing was replaced\\.`
      )
    );
    expect(readFileSync(foundationManifest, 'utf8')).toBe(manifestBefore);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    // A shipped release that is not a published one, and a fixture that claims to be, are refused.
    const unpublished = async (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) => {
      const { release: _release, ...s } = await stage(theme, dir, declared);
      return s;
    };
    await expect(refreshReleases(root, COMMIT, IDS.map(authored), unpublished, RELEASES)).rejects.toThrow(
      'foundation ships, so its committed release must be the one builder-themes published, signed.'
    );
    const claimed = async (theme: AuthoredPack, dir: string, declared: LockedRelease['staticHtml']) => {
      const s = await stage(theme, dir, declared);
      return theme.devOnly ? { ...s, release: { builderCommit: 'c'.repeat(40), keyId: RELEASE_KEY_ID, archiveSha256: 'd'.repeat(64) } } : s;
    };
    await expect(refreshReleases(root, COMMIT, IDS.map(authored), claimed, RELEASES)).rejects.toThrow(
      'foundation-alt is a development fixture: it is built here, never taken from a published release.'
    );
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(lockBefore);
    for (const folder of ['packs', 'packs-dev']) expect(existsSync(join(root, 'resources', folder, STAGING))).toBe(false);
    expect(await committedReleaseProblems(root, RELEASES)).toEqual([]);
  }, 60_000);

  it('keeps its ID from an installed pack, even when its release is missing', async () => {
    const root = tmp();
    const userDir = tmp();
    // The committed releases, and none of the third: an installed pack reuses Foundation's code from them.
    for (const r of LOCKED_RELEASES) cpSync(join(ROOT, r.dir, r.id), join(root, r.dir, r.id), { recursive: true });
    // An installed pack of that ID.
    const theirs = authored(THIRD);
    const { pack, files } = buildPack({ ...theirs, license: 'MIT' } as AuthoredPack);
    writeRelease(join(userDir, THIRD), pack as ThemePack, files);
    const roots = [...bundledPackRoots(root), { dir: userDir, source: 'user' as const }];
    const { packs, refused } = await loadPacks(roots, IDS);
    expect(packs.map((p) => p.pack.id)).toEqual(BUNDLED_PACK_IDS);
    expect(refused).toEqual([
      {
        dir: join(userDir, THIRD),
        packId: THIRD,
        reason: expect.stringMatching(/is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed/)
      }
    ]);
    // Not declared, the same pack installs.
    expect((await loadPacks(roots, BUNDLED_PACK_IDS)).packs.map((p) => p.pack.id)).toEqual([...BUNDLED_PACK_IDS, THIRD]);
  });
});

describe('the versions of a published release the lock pinned before (#5064)', () => {
  const pin = (digest: string, published = true) => ({
    version: '1.0.0',
    digest,
    ...(published ? { release: { builderCommit: 'c'.repeat(40), keyId: 'siteorigin-2026', archiveSha256: 'd'.repeat(64) } } : {})
  });
  const writeLock = (root: string, packs: Record<string, unknown>) =>
    writeFileSync(join(root, LOCK_FILE), JSON.stringify({ builderThemesCommit: COMMIT, packs }, null, '\t') + '\n');
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const [A, B, C] = ['a', 'b', 'c'].map((c) => c.repeat(64));

  it('reads the working tree and every commit of the lock, and only pins of published releases', () => {
    const root = tmp();
    mkdirSync(join(root, 'resources'));
    // Outside git, only the working tree's lock counts.
    writeLock(root, { foundation: pin(A) });
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: B }])).toEqual([
      `foundation 1.0.0 is already pinned to the published release with digest ${A} (the working tree's ${LOCK_FILE}); this release of it has digest ${B}.`
    ]);
    // The same release, another version, or another theme is no conflict.
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: A }])).toEqual([]);
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.1', digest: B }])).toEqual([]);
    expect(publishedPinConflicts(root, [{ id: 'aurora', version: '1.0.0', digest: B }])).toEqual([]);
    // A release built here and never published proves nothing about a published version.
    writeLock(root, { foundation: pin(A, false) });
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: B }])).toEqual([]);

    // In git, a version pinned in any commit counts, after a newer version has taken its place.
    git(root, 'init', '-q');
    writeLock(root, { foundation: pin(A) });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'foundation 1.0.0');
    const first = git(root, 'rev-parse', 'HEAD');
    writeLock(root, { foundation: { ...pin(C), version: '1.1.0' } });
    git(root, 'commit', '-qam', 'foundation 1.1.0');
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: B }])).toEqual([
      `foundation 1.0.0 is already pinned to the published release with digest ${A} (commit ${first.slice(0, 12)}); this release of it has digest ${B}.`
    ]);
    // On another branch too.
    git(root, 'checkout', '-q', '-b', 'other', first);
    writeLock(root, { aurora: pin(C) });
    git(root, 'commit', '-qam', 'aurora');
    git(root, 'checkout', '-q', '-');
    expect(
      publishedPinsSeen(root)
        .get('aurora@1.0.0')
        ?.map((p) => p.digest)
    ).toEqual([C]);
  });

  it('reads a pin a merged branch made, though the merge kept the other side’s lock and the branch is gone', () => {
    const root = tmp();
    mkdirSync(join(root, 'resources'));
    git(root, 'init', '-q', '-b', 'main');
    writeLock(root, { foundation: { ...pin(C), version: '0.9.0' } });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    git(root, 'checkout', '-q', '-b', 'topic');
    writeLock(root, { foundation: pin(A) });
    git(root, 'commit', '-qam', 'foundation 1.0.0 on a branch');
    const topic = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', 'main');
    git(root, 'merge', '-q', '-s', 'ours', '--no-edit', 'topic');
    git(root, 'branch', '-q', '-D', 'topic');
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: B }])).toEqual([
      `foundation 1.0.0 is already pinned to the published release with digest ${A} (commit ${topic.slice(0, 12)}); this release of it has digest ${B}.`
    ]);
    // A commit where the lock's path is a folder is passed over whole, and the commits after it still read.
    rmSync(join(root, LOCK_FILE));
    mkdirSync(join(root, LOCK_FILE));
    writeFileSync(join(root, LOCK_FILE, 'x'), 'not a lock');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'a folder where the lock was');
    rmSync(join(root, LOCK_FILE), { recursive: true });
    writeLock(root, { foundation: { ...pin(C), version: '2.0.0' } });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'foundation 2.0.0');
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '1.0.0', digest: B }])).toHaveLength(1);
    expect(publishedPinConflicts(root, [{ id: 'foundation', version: '0.9.0', digest: B }])).toHaveLength(1);
  });

  it('refuses a shallow clone, which lacks the history it reads', () => {
    const origin = tmp();
    mkdirSync(join(origin, 'resources'));
    git(origin, 'init', '-q');
    for (const digest of [A, B]) {
      writeLock(origin, { foundation: { ...pin(digest), version: digest === A ? '1.0.0' : '1.1.0' } });
      git(origin, 'add', '-A');
      git(origin, 'commit', '-qm', digest);
    }
    const shallow = join(tmp(), 'clone');
    git(tmp(), 'clone', '-q', '--depth', '1', `file://${origin}`, shallow);
    expect(() => publishedPinsSeen(shallow)).toThrow(/is a shallow clone.*git fetch --unshallow/);
  });
});
