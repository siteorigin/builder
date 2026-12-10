/**
 * A project made with a release committed to a checkout that SiteOrigin signed (#5459) behaves as one made with that
 * release installed from the theme catalogue: its theme lock records the release's digest, so the catalogue's copy opens
 * it to edit, a computer without it gets the missing-theme repair (#4993), and a checkout whose committed release moved on
 * offers the update explicitly (#5350) rather than restyling the site with the newer release. A development release
 * (#3781) and an unsigned committed release (`foundation-alt`) keep recording no digest.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { adoptedRelease, findTheme, getTheme, registerPacks, themeLockEntry, themePinProblem, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { loadPackDir } from '../../src/main/packs/loader';
import { pinnedReleaseDisplaced } from '../../src/main/packs/dev-packs';
import { newPackKeyPair, PACK_SIGNATURE, signPackManifest } from '../../src/main/packs/signing';
import {
  adoptionProblem,
  downloadablePin,
  missingThemeOffer,
  themeRepairable,
  writeAdoptedThemeLock
} from '../../src/main/packs/missing-theme';
import type { ThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { restorePacks, ROOT } from './fixtures/packs';

/** The digest `resources/packs.lock.json` and the theme catalogue give Foundation 0.1.0. */
const FOUNDATION_DIGEST = JSON.parse(readFileSync(join(ROOT, 'resources/packs.lock.json'), 'utf8')).packs.foundation.digest as string;

const dirs: string[] = [];
afterEach(async () => {
  await restorePacks();
});
afterAll(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The committed Foundation as setup loaded it. */
const committed = (): ThemePack => findTheme('foundation')!;

/** A project made with the committed Foundation, as a checkout makes it. */
const madeInCheckout = () => createStarterState('blank', 'Made in a checkout', false);

/** A catalogue that offers exactly the release a pin names. */
const offering = (name: string): Pick<ThemeCatalogue, 'forPin'> => ({
  forPin: (pin) =>
    ({
      ok: true,
      exact: true,
      theme: { id: pin.theme, name },
      release: { version: pin.version, digest: pin.digest, archive: { size: 1234 } }
    }) as unknown as ReturnType<ThemeCatalogue['forPin']>
});

/** A catalogue that can't be read, which records each pin it is asked for. */
const offline = () => {
  const asked: unknown[] = [];
  const catalogue: Pick<ThemeCatalogue, 'forPin'> = {
    forPin: (pin) => (asked.push(pin), { ok: false, code: 'no-catalog', reason: 'The theme catalog has not been read yet.' })
  };
  return { asked, catalogue };
};

/** A copy of the committed Foundation's release folder whose pack.sig is signed by a key this app does not trust. */
function strangerSigned(): string {
  const root = mkdtempSync(join(tmpdir(), 'so-committed-sig-'));
  dirs.push(root);
  const dir = join(root, 'foundation');
  cpSync(join(ROOT, 'resources/packs/foundation'), dir, { recursive: true });
  writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(readFileSync(join(dir, 'pack.json')), newPackKeyPair().privateKey, 'stranger'));
  return root;
}

describe('a release committed to a checkout that SiteOrigin signed (#5459)', () => {
  it('loads as signed, and the unsigned development fixture does not', async () => {
    const foundation = await loadPackDir(join(ROOT, 'resources/packs/foundation'), {
      dir: join(ROOT, 'resources/packs'),
      source: 'bundled'
    });
    expect(foundation.pack).toMatchObject({ source: 'bundled', signed: true, digest: FOUNDATION_DIGEST });
    const alt = await loadPackDir(join(ROOT, 'resources/packs-dev/foundation-alt'), {
      dir: join(ROOT, 'resources/packs-dev'),
      source: 'bundled'
    });
    expect(alt.pack.signed).toBeUndefined();
    expect(committed().signed).toBe(true);
  });

  it('loads a committed release whose signature does not check unsigned, where an installed one is refused', async () => {
    const root = strangerSigned();
    const { pack } = await loadPackDir(join(root, 'foundation'), { dir: root, source: 'bundled' });
    expect(pack).toMatchObject({ source: 'bundled', digest: FOUNDATION_DIGEST });
    expect(pack.signed).toBeUndefined();
    // So a project made with it records no release, as before.
    expect(themeLockEntry(pack)).toEqual({ id: 'foundation', version: '0.1.0' });
    await expect(loadPackDir(join(root, 'foundation'), { dir: root, source: 'user' })).rejects.toThrow(/does not trust/);
  });

  it('is recorded in the theme lock of a project made with it, as the catalogue’s copy would be', () => {
    expect(themeLockEntry(committed())).toEqual({ id: 'foundation', version: '0.1.0', digest: FOUNDATION_DIGEST });
    expect(madeInCheckout().themeLock.theme).toEqual({ id: 'foundation', version: '0.1.0', digest: FOUNDATION_DIGEST });
    // A switch to it records it too.
    const alt = applyOperations(madeInCheckout(), [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    expect(alt.themeLock.theme).toEqual({ id: 'foundation-alt', version: getTheme('foundation-alt').version });
    expect(applyOperations(alt, [{ type: 'theme.apply', themeId: 'foundation' }]).state.themeLock.theme).toEqual({
      id: 'foundation',
      version: '0.1.0',
      digest: FOUNDATION_DIGEST
    });
  });

  it('leaves an unsigned committed release and a development release unpinned, as before', () => {
    const alt = getTheme('foundation-alt');
    expect(themeLockEntry(alt)).toEqual({ id: 'foundation-alt', version: alt.version });
    const dev: ThemePack = { ...committed(), source: 'dev', signed: undefined };
    expect(themeLockEntry(dev)).toEqual({ id: 'foundation', version: '0.1.0' });
    // A project made with one opens with the release it stands in for, which no digest pins.
    expect(themePinProblem({ site: { themeId: 'foundation' }, themeLock: { theme: { id: 'foundation', version: '0.1.0' } } })).toBeNull();
  });

  it('opens to edit where only the catalogue’s copy of that release is installed', () => {
    const state = madeInCheckout();
    const installed: ThemePack = { ...committed(), source: 'user', installOrigin: 'catalog', signed: true };
    registerPacks([installed]);
    expect(themePinProblem(state)).toBeNull();
    expect(adoptedRelease(state)).toBe(installed);
  });

  it('offers to download that release where it is not installed, and says to install it', () => {
    const state = madeInCheckout();
    registerPacks([]);
    expect(themePinProblem(state)).toMatch(/"foundation" 0\.1\.0, which is not installed\. Install it/);
    expect(downloadablePin(state)).toEqual({ theme: 'foundation', version: '0.1.0', digest: FOUNDATION_DIGEST });
    expect(themeRepairable(state)).toBe(true);
    expect(missingThemeOffer({ state, readOnly: { themeMissing: true } }, offering('Foundation'), new Set())).toEqual({
      state: 'download',
      theme: 'foundation',
      name: 'Foundation',
      pinned: '0.1.0',
      version: '0.1.0',
      digest: FOUNDATION_DIGEST,
      size: 1234,
      exact: true
    });
  });

  it('never tells someone to install a theme that would not open a project whose lock records no release', () => {
    registerPacks([]);
    const problem = themePinProblem({ site: { themeId: 'foundation' }, themeLock: { theme: { id: 'foundation', version: '0.1.0' } } });
    expect(problem).toMatch(/"foundation" 0\.1\.0, .*Open the project in the copy of SiteOrigin Builder it was made with to edit it\.$/);
    expect(problem).not.toMatch(/install/i);
    // Nor one whose lock records a copy by something that is not a release digest, which no download could match.
    const damaged = {
      site: { themeId: 'foundation' },
      themeLock: { theme: { id: 'foundation', version: '0.1.0', digest: `sha256:${'0'.repeat(64)}` } }
    };
    expect(themePinProblem(damaged)).toMatch(/does not record a release it can be matched to\. Restore siteorigin\/theme-lock\.json/);
    expect(themePinProblem(damaged)).not.toMatch(/install it/i);
    expect(themeRepairable(damaged)).toBe(false);
    // Nor one whose release digest comes with something that is not a release version.
    const unversioned = {
      site: { themeId: 'foundation' },
      themeLock: { theme: { id: 'foundation', version: 'latest', digest: FOUNDATION_DIGEST } }
    };
    expect(themePinProblem(unversioned)).toMatch(/does not record a release it can be matched to/);
    expect(themePinProblem(unversioned)).not.toMatch(/install it/i);
    // Beside a newer committed release, it is not offered an update it could not take.
    registerPacks([{ ...committed(), version: '0.1.2', digest: 'b'.repeat(64) }]);
    expect(themePinProblem(damaged)).toMatch(/does not record a release it can be matched to/);
    expect(themePinProblem(damaged)).not.toMatch(/update/i);
  });

  it('offers the newer release a checkout has committed as an update, and never switches the project to it', async () => {
    const state = madeInCheckout();
    const newer: ThemePack = { ...committed(), version: '0.1.2', digest: 'b'.repeat(64) };
    registerPacks([newer]);
    // Not opened with it, and not refused as another design.
    expect(adoptedRelease(state)).toBeUndefined();
    const problem = themePinProblem(state);
    expect(problem).toMatch(/"foundation" 0\.1\.0, which is not on this computer/);
    expect(problem).not.toMatch(/different design/);
    // Downloading 0.1.0 would not open it here (a committed release is used in place of any installed one): only the update is offered.
    expect(problem).not.toMatch(/download/i);
    // The command line and an exported site's sync script, which can't offer it, take it as beside an installed release.
    expect(themePinProblem(state, { newer: true })).toBeNull();
    expect(themeRepairable(state)).toBe(true);
    const offer = missingThemeOffer({ state, readOnly: { themeMissing: true } }, offering('Foundation'), new Set(['foundation']));
    expect(offer).toMatchObject({
      state: 'update',
      theme: 'foundation',
      pinned: '0.1.0',
      version: '0.1.2',
      digest: newer.digest,
      committed: true,
      reason: expect.stringMatching(/Foundation 0\.1\.0, the release the project was made with, can’t be downloaded here/)
    });
    // Whatever the catalogue says, which is never asked: nothing it has would load here.
    const { asked, catalogue } = offline();
    expect(missingThemeOffer({ state, readOnly: { themeMissing: true } }, catalogue, new Set(['foundation']))).toEqual(offer);
    expect(asked).toEqual([]);
    // Withdrawn by SiteOrigin: said, never offered.
    expect(
      missingThemeOffer(
        { state, readOnly: { themeMissing: true } },
        offering('Foundation'),
        new Set(['foundation']),
        (d) => d === newer.digest
      )
    ).toEqual({
      state: 'unavailable',
      theme: 'foundation',
      pinned: '0.1.0',
      reason: expect.stringMatching(/^SiteOrigin withdrew Foundation 0\.1\.2.*Open the project where 0\.1\.0 is installed to edit it\.$/)
    });
    // Taken, it is recorded in the project's theme lock as it reopens.
    const adopt = {
      theme: 'foundation',
      from: { version: '0.1.0', digest: FOUNDATION_DIGEST },
      to: { version: '0.1.2', digest: newer.digest! }
    };
    expect(adoptionProblem(state, adopt)).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'so-committed-lock-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'siteorigin'));
    writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify(state.site));
    writeFileSync(join(dir, 'siteorigin/theme-lock.json'), JSON.stringify(state.themeLock));
    expect(await writeAdoptedThemeLock(dir, adopt)).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin/theme-lock.json'), 'utf8')).theme).toEqual({
      id: 'foundation',
      version: '0.1.2',
      digest: newer.digest
    });
  });

  it('offers nothing to download, and says nothing of installing, beside an older or another copy of the committed release', () => {
    const state = madeInCheckout();
    for (const [version, problem] of [
      ['0.0.9', /needs "foundation" 0\.1\.0 or newer, but this copy of SiteOrigin Builder has 0\.0\.9/],
      ['0.1.0', /the release with that version this copy of SiteOrigin Builder has is a different copy/]
    ] as const) {
      registerPacks([{ ...committed(), version, digest: 'c'.repeat(64) }]);
      expect(themePinProblem(state), version).toMatch(problem);
      expect(themePinProblem(state, { newer: true }), version).toMatch(problem);
      expect(themePinProblem(state), version).not.toMatch(/\binstall it\b|download/i);
      expect(themeRepairable(state), version).toBe(false);
      expect(
        missingThemeOffer({ state, readOnly: { themeMissing: true } }, offering('Foundation'), new Set(['foundation'])),
        version
      ).toBeNull();
    }
  });

  it('says why, rather than offering nothing, when a development release stands in for the committed release', () => {
    const state = madeInCheckout();
    registerPacks([{ ...committed(), source: 'dev', signed: undefined, digest: 'd'.repeat(64) }]);
    expect(themeRepairable(state)).toBe(true);
    const { asked, catalogue } = offline();
    expect(missingThemeOffer({ state, readOnly: { themeMissing: true } }, catalogue, new Set(['foundation']))).toEqual({
      state: 'unavailable',
      theme: 'foundation',
      pinned: '0.1.0',
      reason: expect.stringMatching(/a development release with that ID is loaded in its place/)
    });
    expect(asked).toEqual([]);
  });

  it('keeps refusing a committed release that is not the one a project recorded when SiteOrigin did not sign it', () => {
    const state = madeInCheckout();
    registerPacks([{ ...committed(), version: '0.1.2', digest: 'b'.repeat(64), signed: undefined }]);
    expect(themePinProblem(state)).toMatch(/different design/);
    expect(themeRepairable(state)).toBe(false);
    expect(missingThemeOffer({ state, readOnly: { themeMissing: true } }, offering('Foundation'), new Set(['foundation']))).toBeNull();
  });

  it('keeps a development release from taking the place of the committed release an open project is pinned to', () => {
    const foundation = committed();
    const alt = getTheme('foundation-alt');
    const pins = [{ id: 'foundation', digest: FOUNDATION_DIGEST }];
    const dev = { ...foundation, source: 'dev' as const, digest: 'd'.repeat(64) };
    expect(pinnedReleaseDisplaced([foundation, alt], [dev, alt], pins)).toBe(foundation);
    // Even a development copy byte for byte the same: the project's pin refuses any development release.
    expect(pinnedReleaseDisplaced([foundation, alt], [{ ...foundation, source: 'dev' as const }, alt], pins)).toBe(foundation);
    // Every pin counts, an AI run's checkpoint's as well as the project's own.
    expect(pinnedReleaseDisplaced([foundation, alt], [dev, alt], [{ id: 'foundation-alt', digest: alt.digest! }, ...pins])).toBe(
      foundation
    );
    // A development release of another theme, or none, displaces nothing; nor does one beside a project that pins no release.
    expect(pinnedReleaseDisplaced([foundation, alt], [foundation, { ...alt, source: 'dev' as const }], pins)).toBeNull();
    expect(pinnedReleaseDisplaced([foundation, alt], [foundation, alt], pins)).toBeNull();
    expect(pinnedReleaseDisplaced([foundation, alt], [dev, alt], [])).toBeNull();
    // A project made with a development release follows its rebuild: the release it is pinned to, if any, is not the one loaded.
    expect(
      pinnedReleaseDisplaced([{ ...dev, digest: 'e'.repeat(64) }, alt], [dev, alt], [{ id: 'foundation', digest: 'e'.repeat(64) }])
    ).toBeNull();
    // Nor one pinned to a release that was not loaded before the reload either.
    expect(pinnedReleaseDisplaced([foundation, alt], [dev, alt], [{ id: 'foundation', digest: 'f'.repeat(64) }])).toBeNull();
    // A committed release changed on disk since is another release in its place; one kept beside a newer one stays.
    const newer = { ...foundation, version: '0.1.2', digest: 'b'.repeat(64) };
    expect(pinnedReleaseDisplaced([foundation, alt], [newer, alt], pins)).toBe(foundation);
    expect(pinnedReleaseDisplaced([newer, foundation], [newer, foundation], pins)).toBeNull();
  });
});
