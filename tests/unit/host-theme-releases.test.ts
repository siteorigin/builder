/**
 * A live session's guest and the host's theme releases (#4995). The host names the exact release (ID, version and
 * manifest digest) of every theme whose sections it vouches for, its own and any it mixes in; a guest's app that has
 * not that very release is offered it, a newer one or another copy does not stand in for it, and once it is installed
 * the snapshot the guest already holds puts back that release's code, held to the same whole-definition hash check.
 */
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps } from '@engine/copy-editor';
import { bundledCopyFields, shippedForGuests, shippedHashes } from '@engine/shipped-copy';
import { definitionHash } from '@shared/definition-hash';
import { liveSnapshot, smallerSnapshots, type LiveProjectSnapshot, type LiveThemeRelease } from '@shared/live/snapshot';
import {
  guestInstallAnswer,
  hostThemeClashText,
  hostThemeKey,
  hostThemeNeed,
  hostThemeNeeds,
  installedUnloaded,
  readThemeReleases,
  vouchedReleases,
  type HostThemeNeed,
  type LoadedRelease
} from '@catalogue/host-themes';
import { remoteState } from '@shared/remote-snapshot';
import { loadPackDir, loadPacks, packCode } from '../../src/main/packs/loader';
import { PACK_SIGNATURE, trustPackKeyForTests } from '../../src/main/packs/signing';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { restorePacks } from './fixtures/packs';

const roots: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-host-themes-'));
  roots.push(dir);
  return dir;
};
afterAll(async () => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  await restorePacks();
});

/** The release in `dir`, loaded as the app loads an installed one, with the test's key trusted while it loads. */
async function installed(dir: string): Promise<ThemePack> {
  const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
  try {
    return (await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set(packCode(findTheme('foundation')!)))).pack;
  } finally {
    untrust();
  }
}

/** Studio (Foundation's sections under Studio's IDs) at `version`, written as a release: signed, or not. */
function studioRelease(version = '1.0.0', signed = true): string {
  const { dir } = writeSignedRelease(tmp(), 'studio', version);
  if (!signed) unlinkSync(join(dir, PACK_SIGNATURE));
  return dir;
}

/** The releases committed here, as every test starts with them. */
const committed = (): ThemePack[] => listThemes().filter((t) => t.source !== 'user');

/** Run `fn` with `packs` registered as the catalogue, and the committed releases alone again after. */
async function withCatalogue<T>(packs: ThemePack[], fn: () => T): Promise<T> {
  registerPacks(packs);
  try {
    return fn();
  } finally {
    await restorePacks();
  }
}

/** A business site on Studio with one of Foundation's sections mixed in, as the host has it. */
function hostProject(): ProjectState {
  const site = applyOperations(createStarterState('business', 'Harbour', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
  const hero = findTheme('foundation')!.components.find((c) => c.kind === 'code' && c.componentId === 'hero.split')!;
  return { ...site, components: { ...site.components, [hero.id]: structuredClone(hero) } };
}

/** What the host sends its guests of `state`, as guestSnapshot makes it, and as it arrives (JSON, as on the wire). */
function sentOf(state: ProjectState): LiveProjectSnapshot {
  const { hashes, releases } = shippedForGuests(state);
  const live = liveSnapshot(
    {
      state,
      revision: 3,
      readOnly: false,
      aiBusy: false,
      runtime: 'ready',
      copyEditable: copyEditableProps(state),
      shipped: hashes,
      releases,
      diagnostics: []
    },
    ['/Users/host/Sites/harbour']
  );
  return JSON.parse(JSON.stringify(live)) as LiveProjectSnapshot;
}

const fromPack = (state: Pick<LiveProjectSnapshot['state'], 'components'>, ids: readonly string[], pack: string) =>
  ids.filter((id) => state.components[id]?.provenance?.pack === pack);

describe('the host names the releases it vouches for (#4995)', () => {
  it('names each theme’s exact release once, a mixed-in theme’s too, and none it vouches for nothing from', async () => {
    const studio = await installed(studioRelease());
    expect(studio).toMatchObject({ id: 'studio', source: 'user', signed: true, firstParty: true });
    await withCatalogue([...committed(), studio], () => {
      const host = hostProject();
      const foundation = findTheme('foundation')!;
      const { hashes, releases } = shippedForGuests(host);
      // The hashes are what they were (#2184): the releases only say where they come from.
      expect(hashes).toEqual(shippedHashes(host));
      // Each the hash of the whole definition as its release ships it.
      for (const [id, hash] of Object.entries(hashes)) {
        const pack = findTheme(host.components[id].provenance!.pack!)!;
        expect(hash, id).toBe(definitionHash(pack.components.find((c) => c.id === id)!));
      }
      expect(fromPack(host, Object.keys(hashes), 'studio').length).toBeGreaterThan(3);
      expect(fromPack(host, Object.keys(hashes), 'foundation')).toEqual(['foundation.hero.split']);
      expect(releases).toEqual({
        studio: { version: '1.0.0', digest: studio.digest, name: 'Studio' },
        foundation: { version: foundation.version, digest: foundation.digest, name: foundation.name }
      });
      // Loaded, but nothing of the project's comes from it.
      expect(findTheme('foundation-alt')).toBeDefined();
      expect(releases).not.toHaveProperty('foundation-alt');
      // A section the project changed is vouched for by nothing, so its release is named for nothing.
      const changed: Record<string, ComponentDefinition> = {};
      for (const [id, d] of Object.entries(host.components))
        if (d.provenance?.pack === 'studio') changed[id] = { ...d, source: `${d.source ?? ''}\n<!-- changed -->` };
      expect(shippedForGuests({ components: changed })).toEqual({ hashes: {}, releases: {} });
    });
  });

  it('sends them with the hashes, and leaves them out first of a snapshot too large to carry them', async () => {
    const studio = await installed(studioRelease());
    const sent = await withCatalogue([...committed(), studio], () => sentOf(hostProject()));
    expect(Object.keys(sent.releases ?? {}).sort()).toEqual(['foundation', 'studio']);
    // Without the findings, then without the releases (a guest that has them keeps the sections' code), then both.
    const fields = (s: LiveProjectSnapshot) => ['diagnostics', 'releases', 'shipped'].filter((k) => k in s);
    expect(smallerSnapshots(sent).map(fields)).toEqual([['releases', 'shipped'], ['shipped'], []]);
    expect(smallerSnapshots(sent)[1].shipped).toEqual(sent.shipped);
    // A host with nothing to vouch for names nothing.
    const plain = liveSnapshot(
      {
        state: createStarterState('business', 'Plain', false),
        revision: 1,
        readOnly: false,
        aiBusy: false,
        runtime: 'ready',
        copyEditable: {},
        shipped: {},
        releases: {},
        diagnostics: []
      },
      []
    );
    expect(plain).not.toHaveProperty('releases');
  });
});

describe('a guest without the host’s release (#4995)', () => {
  it('edits its sections without their code and is offered it; once installed, the same snapshot gets what the host gets', async () => {
    const dir = studioRelease();
    const hostStudio = await installed(dir);
    const { sent, hostGrants } = await withCatalogue([...committed(), hostStudio], () => {
      const host = hostProject();
      return {
        sent: sentOf(host),
        hostGrants: Object.fromEntries(Object.values(host.components).map((d) => [d.id, bundledCopyFields(d)]))
      };
    });
    const vouched = Object.keys(sent.shipped ?? {});
    const studioIds = fromPack(sent.state, vouched, 'studio');
    const [foundationId] = fromPack(sent.state, vouched, 'foundation');
    expect(studioIds.length).toBeGreaterThan(3);
    expect(Object.values(hostGrants).some((fields) => fields.length > 0)).toBe(true);

    // The guest's app has the committed themes only: Studio is missing, and offered exactly as the host names it.
    await withCatalogue(committed(), () => {
      const releases = vouchedReleases(sent);
      expect(hostThemeNeeds(releases, findTheme)).toEqual([
        { id: 'studio', name: 'Studio', version: '1.0.0', digest: hostStudio.digest, kind: 'missing' }
      ]);
      const before = remoteState(sent);
      // Studio's sections arrive without their code, and grant a copy editor nothing of what Studio declares.
      for (const id of studioIds) {
        expect(before.components[id].source, id).toBeUndefined();
        expect(bundledCopyFields(before.components[id]), id).toEqual([]);
      }
      // Foundation, which it has, is put back as ever.
      expect(before.components[foundationId]).toBe(findTheme('foundation')!.components.find((c) => c.id === foundationId));
    });

    // Installed: the guest's own download of the same release, registered as an install registers it.
    const guestStudio = await installed(dir);
    expect(guestStudio).not.toBe(hostStudio);
    await withCatalogue([...committed(), guestStudio], () => {
      expect(hostThemeNeeds(vouchedReleases(sent), findTheme)).toEqual([]);
      // The snapshot the guest already held, without the guest leaving: each section is the release's own, code and all.
      const after = remoteState(sent);
      for (const id of studioIds) {
        expect(after.components[id], id).toBe(guestStudio.components.find((c) => c.id === id));
        expect(bundledCopyFields(after.components[id]), id).toEqual(hostGrants[id]);
      }
    });
  });

  it('is not given a newer release’s code in place of the host’s, nor offered over it: the clash is said', async () => {
    const hostStudio = await installed(studioRelease('1.0.0'));
    const sent = await withCatalogue([...committed(), hostStudio], () => sentOf(hostProject()));
    const newer = await installed(studioRelease('2.0.0'));
    await withCatalogue([...committed(), newer], () => {
      const [need] = hostThemeNeeds(vouchedReleases(sent), findTheme);
      expect(need).toMatchObject({ id: 'studio', version: '1.0.0', kind: 'clash', clash: 'newer', installed: '2.0.0' });
      expect(hostThemeClashText(need as Extract<HostThemeNeed, { kind: 'clash' }>)).toBe(
        'This app has Studio 2.0.0, a newer release than the host’s 1.0.0.'
      );
      // Held to the whole definition's hash: what the host vouches for is 1.0.0's, which this app has none of.
      const state = remoteState(sent);
      const ids = fromPack(sent.state, Object.keys(sent.shipped ?? {}), 'studio');
      expect(ids.length).toBeGreaterThan(3);
      for (const id of ids) expect(state.components[id].source, id).toBeUndefined();
      // The install the guest could ask for anyway leaves the newer release as it is.
      expect(guestInstallAnswer({ theme: 'studio', version: '1.0.0', digest: hostStudio.digest! }, findTheme('studio'))).toEqual({
        ok: false,
        reason: 'clash',
        message: 'This app has Studio 2.0.0, a newer release than the host’s 1.0.0. It was left as it is.'
      });
    });
  });
});

describe('how a release the host names stands to the guest’s', () => {
  const want: LiveThemeRelease = { version: '1.2.0', digest: 'a'.repeat(64), name: 'Studio' };
  const pack = (over: Partial<LoadedRelease>): LoadedRelease => ({
    id: 'studio',
    version: '1.2.0',
    digest: 'a'.repeat(64),
    source: 'user',
    firstParty: true,
    ...over
  });
  const kind = (p: LoadedRelease | undefined) => {
    const need = hostThemeNeed('studio', want, p);
    return need ? (need.kind === 'clash' ? `clash:${need.clash}` : need.kind) : 'had';
  };

  it('has it only as that very first-party release, and offers it over nothing or an older first-party one', () => {
    expect(kind(undefined)).toBe('missing');
    expect(kind(pack({}))).toBe('had');
    // A checkout's committed release is byte for byte the signed one published from it.
    expect(kind(pack({ source: 'bundled' }))).toBe('had');
    expect(kind(pack({ version: '1.1.9', digest: 'b'.repeat(64) }))).toBe('update');
    // A prerelease ranks below its release.
    expect(kind(pack({ version: '1.2.0-beta.1', digest: 'b'.repeat(64) }))).toBe('update');
    expect(kind(pack({ version: '1.3.0', digest: 'b'.repeat(64) }))).toBe('clash:newer');
    expect(kind(pack({ digest: 'b'.repeat(64) }))).toBe('clash:other-copy');
    expect(kind(pack({ source: 'bundled', digest: 'b'.repeat(64) }))).toBe('clash:committed');
    expect(kind(pack({ source: undefined, digest: 'b'.repeat(64), firstParty: undefined }))).toBe('clash:committed');
    expect(kind(pack({ source: 'dev', firstParty: false }))).toBe('clash:dev');
    // An unsigned copy is not the release, even with its digest, and is the person's to replace.
    expect(kind(pack({ firstParty: false }))).toBe('clash:unsigned');
    expect(kind(pack({ firstParty: false, version: '1.0.0', digest: 'b'.repeat(64) }))).toBe('clash:unsigned');
    // Versions far apart rank as numbers.
    expect(hostThemeNeed('studio', { ...want, version: '100.0.0' }, pack({ version: '9.9.9', digest: 'b'.repeat(64) }))?.kind).toBe(
      'update'
    );
    expect(kind(pack({ version: '10.0.0', digest: 'b'.repeat(64) }))).toBe('clash:newer');
    // A host naming this app's digest under another version names nothing it has.
    expect(kind(pack({ version: '1.1.0' }))).toBe('update');
    // A copy installed here that did not load is the person's still.
    expect(hostThemeNeed('studio', want, undefined, true)).toMatchObject({ kind: 'clash', clash: 'unloaded' });
  });

  it('answers a guest’s install before it downloads anything: done, refused, or on its way', () => {
    const named = { theme: 'studio', version: '1.2.0', digest: 'a'.repeat(64) };
    const loaded = (over: Partial<LoadedRelease>) => ({ ...pack(over), name: 'Studio' });
    expect(guestInstallAnswer(named, undefined)).toBeNull();
    expect(guestInstallAnswer(named, loaded({ version: '1.0.0', digest: 'b'.repeat(64) }))).toBeNull();
    expect(guestInstallAnswer(named, loaded({}))).toEqual({ ok: true, id: 'studio', name: 'Studio', version: '1.2.0', replaced: null });
    expect(guestInstallAnswer(named, loaded({ digest: 'b'.repeat(64) }))).toMatchObject({ ok: false, reason: 'clash' });
    // A development build is never first-party (#3781), whatever it is a build of.
    expect(guestInstallAnswer(named, loaded({ source: 'dev', firstParty: false }))).toMatchObject({ ok: false, reason: 'clash' });
    // An unsigned copy, even an older one, and one that did not load, are left as they are.
    expect(guestInstallAnswer(named, loaded({ firstParty: false, version: '1.0.0', digest: 'b'.repeat(64) }))).toMatchObject({
      ok: false,
      reason: 'clash'
    });
    expect(guestInstallAnswer(named, undefined, true)).toMatchObject({
      ok: false,
      reason: 'clash',
      message: 'This app has a copy of studio installed that didn’t load, in place of the host’s 1.2.0. It was left as it is.'
    });
  });

  it('finds a copy in the theme’s own folder that did not load, as the loader refuses it, where an install would put it', async () => {
    const userDir = tmp();
    mkdirSync(join(userDir, 'studio'));
    writeFileSync(join(userDir, 'studio', 'pack.json'), '{ "id": "studio", ');
    const { packs, refused } = await loadPacks([{ dir: userDir, source: 'user' }], []);
    expect(packs).toEqual([]);
    // The loader can't say whose it is.
    expect(refused).toEqual([expect.objectContaining({ dir: join(userDir, 'studio') })]);
    expect(refused[0]).not.toHaveProperty('packId');
    expect(installedUnloaded(refused, userDir, 'studio')).toBe(true);
    expect(installedUnloaded(refused, `${userDir}/`, 'studio')).toBe(true);
    expect(installedUnloaded(refused, userDir, 'gallery')).toBe(false);
    expect(installedUnloaded(refused, userDir, 'studi')).toBe(false);
    expect(installedUnloaded(refused, userDir, 'stud1o')).toBe(false);
    expect(installedUnloaded([{ dir: `${userDir}Xstudio`, reason: 'x' }], userDir, 'studio')).toBe(false);
    // Elsewhere, or a development folder, it is no installed copy; refused for the ID, wherever it is, it is.
    expect(installedUnloaded([{ dir: '/elsewhere/studio', reason: 'x' }], userDir, 'studio')).toBe(false);
    expect(installedUnloaded([{ dir: join(userDir, 'studio'), reason: 'x', dev: true }], userDir, 'studio')).toBe(false);
    expect(installedUnloaded([{ dir: '/elsewhere/s', packId: 'studio', reason: 'x' }], userDir, 'studio')).toBe(true);
    expect(installedUnloaded([{ dir: 'C:\\Packs\\studio', reason: 'x' }], 'C:\\Packs', 'studio')).toBe(true);
    expect(installedUnloaded(refused, '', 'studio')).toBe(false);
  });

  it('takes only what the host names with an ID, a release version and a digest, and only for a section it vouches for', () => {
    const digest = 'c'.repeat(64);
    expect(readThemeReleases(null)).toBeUndefined();
    expect(readThemeReleases(['studio'])).toBeUndefined();
    expect(
      readThemeReleases({
        studio: { version: '1.0.0', digest, name: '  Studio\n  Theme ' },
        nameless: { version: '1.0.0', digest, name: '' },
        'Bad ID': { version: '1.0.0', digest, name: 'x' },
        loose: { version: '1.0', digest, name: 'x' },
        short: { version: '1.0.0', digest: 'abc', name: 'x' },
        upper: { version: '1.0.0', digest: 'C'.repeat(64), name: 'x' },
        unnamed: { version: '1.0.0', digest },
        long: { version: `1.0.0-${'a'.repeat(80)}`, digest, name: 'x' },
        none: null
      })
    ).toEqual({ studio: { version: '1.0.0', digest, name: 'Studio Theme' }, nameless: { version: '1.0.0', digest, name: 'nameless' } });
    expect(readThemeReleases({ bad: 1 })).toBeUndefined();

    const release = { version: '1.0.0', digest, name: 'Studio' };
    const state = {
      components: {
        'studio.hero': { provenance: { pack: 'studio' } },
        'other.hero': { provenance: { pack: 'other' } }
      }
    } as unknown as LiveProjectSnapshot['state'];
    // Named for a section it vouches for; a theme named with none behind it, or one not named, asks for nothing.
    expect(
      vouchedReleases({ state, shipped: { 'studio.hero': 'h1', 'other.hero': 'h2' }, releases: { studio: release, lone: release } })
    ).toEqual({ studio: release });
    expect(vouchedReleases({ state, shipped: undefined, releases: { studio: release } })).toEqual({});
    expect(hostThemeKey({ id: 'studio', ...release })).toBe(`studio@1.0.0#${digest}`);
  });
});
