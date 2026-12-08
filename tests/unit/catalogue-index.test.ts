/**
 * The signed theme catalogue index (#4979): what the verifier accepts and refuses, the separation of the catalogue key
 * from the release keys, and the revocation rules a verified index sets.
 */
import { describe, expect, it } from 'vitest';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { SCHEMA_VERSION, type ComponentDefinition } from '@shared/types';
import { PACK_FORMAT, type ThemePack } from '@catalogue/pack';
import {
  catalogueRelease,
  installedRevocation,
  offeredReleases,
  reviewedCode,
  runsIn,
  type AppCompatibility,
  type CatalogueIndex,
  type CatalogueRelease
} from '@catalogue/catalogue-index';
import {
  CATALOGUE_INDEX_LIMITS,
  TRUSTED_CATALOGUE_KEYS,
  parseCatalogueIndex,
  signCatalogueIndex,
  trustCatalogueKeyForTests,
  trustedCatalogueKeys,
  verifyCatalogueIndex,
  type CatalogueIndexSeen
} from '../../src/main/packs/catalogue-index';
import {
  TRUSTED_PACK_KEYS,
  checkPackSignature,
  newPackKeyPair,
  signPackManifest,
  trustPackKeyForTests
} from '../../src/main/packs/signing';
import { reusesBeyond } from '../../src/main/packs/loader';

const KEY_ID = 'test-catalogue';
const keys = newPackKeyPair();
const trusted = { [KEY_ID]: keys.publicKey };
const NOW = new Date('2026-12-08T12:00:00Z');
const APP: AppCompatibility = { version: '1.2.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const digestOf = (c: string) => c.repeat(64);

function release(version: string, digest: string, over: Partial<CatalogueRelease> = {}): CatalogueRelease {
  return {
    version,
    archive: { url: `https://themes.example.com/aurora/${version}.sopack`, size: 2048, sha256: digestOf('e') },
    digest,
    publishedAt: '2026-11-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: {
      siteKits: [
        {
          id: 'business',
          name: 'Business',
          description: 'A small business site.',
          siteTypes: ['business'],
          tags: ['services'],
          pages: [
            { key: 'home', title: 'Home' },
            { key: 'about', title: 'About' }
          ],
          variation: 'dusk',
          samplePictures: true
        }
      ],
      defaultKit: 'business',
      styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#101820', 'oklch(70% 0.1 250)'] }],
      fonts: ['Inter'],
      covers: [
        {
          kit: 'business',
          page: 'home',
          viewport: 'desktop',
          url: 'https://themes.example.com/aurora/covers/business-home-desktop.webp',
          size: 40960,
          sha256: digestOf('f'),
          width: 1280,
          height: 800,
          alt: 'The Business kit home page'
        }
      ]
    },
    ...over
  };
}

function index(over: Partial<CatalogueIndex> = {}): CatalogueIndex {
  return {
    format: 1,
    sequence: 5,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2026-12-15T00:00:00Z',
    revoked: [],
    themes: [
      {
        id: 'aurora',
        name: 'Aurora',
        description: 'A calm theme.',
        author: 'SiteOrigin',
        license: 'GPL-3.0-or-later',
        tags: ['calm'],
        releases: [release('1.0.0', digestOf('a')), release('1.1.0', digestOf('b'))]
      }
    ],
    ...over
  };
}

const signed = (i: CatalogueIndex, k = keys, id = KEY_ID) => Buffer.from(signCatalogueIndex(i, k.privateKey, id));
/** A file signed over these exact payload bytes, past the signer's own checks, so the verifier's are the ones tested. */
const signedRaw = (payload: Buffer, k = keys, id = KEY_ID) =>
  Buffer.from(
    JSON.stringify({
      keyId: id,
      signature: cryptoSign(null, payload, createPrivateKey(k.privateKey)).toString('base64'),
      payload: payload.toString('base64')
    })
  );
const verify = (file: Uint8Array, seen: CatalogueIndexSeen | null = null, now = NOW, k: Record<string, string> = trusted) =>
  verifyCatalogueIndex(file, { seen, now, keys: k });
const seenAfter = (i: CatalogueIndex) => {
  const v = verify(signed(i));
  if (!v.ok) throw new Error(v.reason);
  return v.seen;
};
const refusal = (v: ReturnType<typeof verify>) => (v.ok ? null : { code: v.code, reason: v.reason });
/** An index whose first theme's first release is changed by `edit`. */
const withRelease = (edit: (r: CatalogueRelease) => void) => {
  const i = index();
  edit(i.themes[0].releases[0]);
  return i;
};

describe('a signed catalogue index', () => {
  it('is accepted, and reads back as the index that was signed', () => {
    const v = verify(signed(index()));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.index).toEqual(index());
    expect(v.keyId).toBe(KEY_ID);
    expect(v.discovery).toEqual({ ok: true });
    expect(v.seen).toEqual({
      sequence: 5,
      digest: v.digest,
      releases: { 'aurora@1.0.0': digestOf('a'), 'aurora@1.1.0': digestOf('b') },
      revoked: []
    });
  });

  it('is one object of its key ID, signature and payload, the payload being the signed bytes', () => {
    const file = JSON.parse(signCatalogueIndex(index(), keys.privateKey, KEY_ID));
    expect(Object.keys(file)).toEqual(['keyId', 'signature', 'payload']);
    expect(JSON.parse(Buffer.from(file.payload, 'base64').toString('utf8'))).toEqual(index());
  });

  it('parses a payload on its own, which says nothing of whether it may be trusted', () => {
    expect(parseCatalogueIndex(Buffer.from(canonical(index())))).toEqual({ ok: true, index: index() });
    expect(parseCatalogueIndex(Buffer.from('{}'))).toMatchObject({ ok: false, code: 'malformed' });
  });
});

describe('the verifier refuses', () => {
  it('a key it does not trust for the catalogue', () => {
    const other = newPackKeyPair();
    expect(refusal(verify(signed(index(), other, 'someone-else')))).toMatchObject({
      code: 'untrusted-key',
      reason: expect.stringContaining('"someone-else"')
    });
  });

  it('a signature the key did not make over these bytes', () => {
    const other = newPackKeyPair();
    expect(refusal(verify(signed(index(), other)))).toMatchObject({ code: 'bad-signature' });
    const file = JSON.parse(signCatalogueIndex(index(), keys.privateKey, KEY_ID));
    const payload = Buffer.from(file.payload, 'base64');
    const changed = Buffer.from(payload.toString('utf8').replace('"Aurora"', '"Aurorb"'));
    const tampered = Buffer.from(JSON.stringify({ ...file, payload: changed.toString('base64') }));
    expect(refusal(verify(tampered))).toMatchObject({
      code: 'bad-signature',
      reason: expect.stringContaining('changed after it was signed')
    });
  });

  it('a trusted key ID whose key is not Ed25519', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(refusal(verify(signed(index()), null, NOW, { [KEY_ID]: ec }))).toMatchObject({ code: 'untrusted-key' });
  });

  it('a file that is not a signed index', () => {
    const file = JSON.parse(signCatalogueIndex(index(), keys.privateKey, KEY_ID));
    const cases = [
      Buffer.from('not json'),
      Buffer.from(JSON.stringify({ ...file, extra: true })),
      Buffer.from(JSON.stringify({ ...file, payload: `${file.payload.slice(0, 8)}\n${file.payload.slice(8)}` })),
      Buffer.from(JSON.stringify({ ...file, payload: ` ${file.payload}` })),
      Buffer.from(JSON.stringify({ ...file, signature: Buffer.alloc(32).toString('base64') })),
      Buffer.from(JSON.stringify([file])),
      Buffer.alloc(CATALOGUE_INDEX_LIMITS.bytes + 1, 0x20)
    ];
    for (const c of cases) expect(refusal(verify(c))?.code).toBe('unreadable');
  });

  it('a payload that is not canonical JSON, or nests too deep', () => {
    const i = index();
    expect(refusal(verify(signedRaw(Buffer.from(JSON.stringify(i, null, 2)))))).toMatchObject({
      code: 'malformed',
      reason: expect.stringContaining('canonical JSON')
    });
    // A member named twice: JSON.parse would keep the last, which another reader might not.
    const canonical = JSON.parse(signCatalogueIndex(i, keys.privateKey, KEY_ID)).payload;
    const twice = Buffer.from(
      Buffer.from(canonical, 'base64').toString('utf8').replace('{"expiresAt"', '{"expiresAt":"2099-01-01T00:00:00Z","expiresAt"')
    );
    expect(refusal(verify(signedRaw(twice)))?.code).toBe('malformed');
    expect(refusal(verify(signedRaw(Buffer.from('['.repeat(40) + ']'.repeat(40)))))).toMatchObject({
      code: 'malformed',
      reason: expect.stringContaining('deep')
    });
  });

  it('an index in another format', () => {
    const payload = Buffer.from(JSON.stringify({ format: 2 }));
    expect(refusal(verify(signedRaw(payload)))).toMatchObject({ code: 'format', reason: expect.stringContaining('format 2') });
  });

  it('a malformed payload, each with the place and the problem', () => {
    const cases: [CatalogueIndex, RegExp][] = [
      [withRelease((r) => (r.offers.siteKits[0].siteTypes = ['restaurant' as never])), /siteTypes/],
      [withRelease((r) => (r.offers.siteKits[0].siteTypes = ['business', 'business'])), /site type twice/],
      [withRelease((r) => (r.offers.siteKits[0].siteTypes = [])), /siteTypes/],
      [withRelease((r) => (r.offers.defaultKit = 'studio')), /default kit "studio"/],
      [withRelease((r) => (r.offers.siteKits[0].variation = 'dawn')), /style variation "dawn"/],
      [withRelease((r) => (r.offers.covers[0].page = 'contact')), /page "contact"/],
      [withRelease((r) => r.offers.covers.push({ ...r.offers.covers[0] })), /second desktop cover/],
      [withRelease((r) => (r.archive.url = 'http://themes.example.com/a.sopack')), /https/],
      [withRelease((r) => (r.publishedAt = '2026-02-30T00:00:00Z')), /real date/],
      [withRelease((r) => (r.compatibility.app = { min: '2.0.0', below: '2.0.0' })), /ends before it starts/],
      [withRelease((r) => (r.offers.styleVariations[0].swatches = ['url(https://x.example/a.png)'])), /swatches/],
      [index({ expiresAt: '2026-11-01T00:00:00Z' }), /expires before it is issued/],
      [index({ sequence: 0 }), /sequence/],
      [{ ...index(), themes: [...index().themes, ...index().themes] }, /theme twice/]
    ];
    for (const [i, why] of cases) {
      expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID)).toThrow(why);
      const v = refusal(verify(signedRaw(Buffer.from(canonical(i)))));
      expect(v).toMatchObject({ code: 'malformed', reason: expect.stringMatching(why) });
      expect(v?.reason).toMatch(/^The theme catalogue index is malformed at /);
    }
  });

  it('two manifest digests for one theme ID and version, or one digest for two releases', () => {
    const twoDigests = index();
    twoDigests.themes[0].releases[1] = release('1.0.0', digestOf('c'));
    const revokedOther = index({ revoked: [{ theme: 'aurora', version: '1.1.0', digest: digestOf('c'), reason: 'Broken.' }] });
    const oneDigest = index();
    oneDigest.themes[0].releases[1].digest = digestOf('a');
    for (const i of [twoDigests, revokedOther, oneDigest]) {
      expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID)).toThrow(/two different releases|one release as both/);
      expect(refusal(verify(signedRaw(Buffer.from(canonical(i)))))?.code).toBe('conflicting-release');
    }
    // One release listed twice, with one digest, is a mistake rather than a conflict.
    const twice = index();
    twice.themes[0].releases[1] = release('1.0.0', digestOf('a'));
    expect(refusal(verify(signedRaw(Buffer.from(canonical(twice)))))).toMatchObject({
      code: 'malformed',
      reason: expect.stringContaining('twice')
    });
  });

  it('an index older than the highest one already accepted', () => {
    const seen = seenAfter(index({ sequence: 7 }));
    expect(refusal(verify(signed(index({ sequence: 6 })), seen))).toMatchObject({
      code: 'older',
      reason: expect.stringContaining('number 6, older than number 7')
    });
  });

  it('a different payload at the sequence of one already accepted, but not the same one again', () => {
    const seen = seenAfter(index());
    expect(refusal(verify(signed(index({ expiresAt: '2026-12-16T00:00:00Z' })), seen))?.code).toBe('sequence-reused');
    expect(verify(signed(index()), seen).ok).toBe(true);
    // The same index signed again with another trusted key is still the same index.
    const other = newPackKeyPair();
    expect(
      verify(signed(index(), other, 'test-catalogue-next'), seen, NOW, { ...trusted, 'test-catalogue-next': other.publicKey }).ok
    ).toBe(true);
  });

  it('a version an earlier index named with another digest, even once it left the index in between', () => {
    let seen = seenAfter(index());
    const dropped = index({ sequence: 6 });
    dropped.themes[0].releases = [release('1.1.0', digestOf('b'))];
    const v = verify(signed(dropped), seen);
    if (!v.ok) throw new Error(v.reason);
    seen = v.seen;
    const repointed = index({ sequence: 7 });
    repointed.themes[0].releases[0].digest = digestOf('c');
    expect(refusal(verify(signed(repointed), seen))).toMatchObject({
      code: 'conflicting-release',
      reason: expect.stringContaining('aurora 1.0.0 as a different release')
    });
  });

  it('an index that leaves out a revocation an earlier one made', () => {
    const revocation = { theme: 'aurora', version: '1.0.0', digest: digestOf('a'), reason: 'It leaks form submissions.' };
    const seen = seenAfter(index({ revoked: [revocation] }));
    expect(seen.revoked).toEqual([digestOf('a')]);
    expect(refusal(verify(signed(index({ sequence: 6 })), seen))).toMatchObject({
      code: 'dropped-revocation',
      reason: expect.stringContaining('no longer revokes aurora 1.0.0')
    });
    expect(verify(signed(index({ sequence: 6, revoked: [revocation] })), seen).ok).toBe(true);
  });

  it('an expired index for discovery and installs, from the moment it expires, but keeps its revocations', () => {
    const revocation = { theme: 'aurora', version: '1.0.0', digest: digestOf('a'), reason: 'It leaks form submissions.' };
    const file = signed(index({ revoked: [revocation] }));
    const before = verify(file, null, new Date(Date.parse('2026-12-15T00:00:00Z') - 1));
    expect(before.ok && before.discovery).toEqual({ ok: true });
    const at = verify(file, null, new Date('2026-12-15T00:00:00Z'));
    expect(at.ok).toBe(true);
    if (!at.ok) return;
    expect(at.discovery).toMatchObject({ ok: false, code: 'expired', reason: expect.stringContaining('expired at 2026-12-15 00:00 UTC') });
    expect(at.index.revoked).toEqual([revocation]);
    expect(at.seen.revoked).toEqual([digestOf('a')]);
  });
});

describe('the catalogue key', () => {
  it('is trusted only for the index, and a release key never for it', () => {
    const catalogue = newPackKeyPair();
    const untrustCatalogue = trustCatalogueKeyForTests('test-catalogue-only', catalogue.publicKey);
    const release = newPackKeyPair();
    const untrustRelease = trustPackKeyForTests('test-release-only', release.publicKey);
    try {
      // A release signed with the catalogue key is not a signed release.
      const manifest = Buffer.from('{"id":"aurora"}');
      expect(checkPackSignature(manifest, signPackManifest(manifest, catalogue.privateKey, 'test-catalogue-only')).ok).toBe(false);
      // An index signed with a release key is not a signed index.
      expect(verifyCatalogueIndex(signed(index(), release, 'test-release-only'), { seen: null, now: NOW }).ok).toBe(false);
      expect(verifyCatalogueIndex(signed(index(), catalogue, 'test-catalogue-only'), { seen: null, now: NOW }).ok).toBe(true);
      expect(trustedCatalogueKeys()).not.toHaveProperty('test-release-only');
    } finally {
      untrustCatalogue();
      untrustRelease();
    }
  });

  it('shares no key ID or key with the release keys the app ships', () => {
    const raw = (pem: string) => createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');
    const releaseKeys = new Set(Object.values(TRUSTED_PACK_KEYS).map(raw));
    for (const [id, pem] of Object.entries(TRUSTED_CATALOGUE_KEYS)) {
      expect(Object.hasOwn(TRUSTED_PACK_KEYS, id)).toBe(false);
      expect(releaseKeys.has(raw(pem))).toBe(false);
    }
  });

  it('signs only an Ed25519 key, under a key ID the verifier reads', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => signCatalogueIndex(index(), ec, KEY_ID)).toThrow(/Ed25519/);
    expect(() => signCatalogueIndex(index(), keys.privateKey, 'Not A Key')).toThrow(/key ID/);
    expect(() =>
      trustCatalogueKeyForTests(
        'ec',
        generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' }).toString()
      )
    ).toThrow(/Ed25519/);
  });
});

const code = (source: string) => ({ kind: 'code', source }) as unknown as ComponentDefinition;
const pack = (over: Partial<ThemePack>) =>
  ({ source: 'user', digest: digestOf('a'), firstParty: false, components: [], ...over }) as ThemePack;

describe('revocation', () => {
  const revoked = [{ theme: 'aurora', version: '1.0.0', digest: digestOf('a'), reason: 'It leaks form submissions.' }];

  it('stops a catalogue install of the release, listed or archived', () => {
    const i = index({ revoked });
    expect(catalogueRelease(i, 'aurora', '1.0.0', APP)).toEqual({
      ok: false,
      reason: 'SiteOrigin withdrew Aurora 1.0.0: It leaks form submissions.'
    });
    i.themes[0].releases[0].status = 'archived';
    expect(catalogueRelease(i, 'aurora', '1.0.0', APP).ok).toBe(false);
    expect(offeredReleases(i, APP).flatMap((t) => t.releases.map((r) => r.version))).toEqual(['1.1.0']);
  });

  it('stops an installed copy loading, from the catalogue or a file, signed or not, by its digest alone', () => {
    expect(installedRevocation(revoked, pack({ signed: true }))).toEqual(revoked[0]);
    expect(installedRevocation(revoked, pack({ signed: false }))).toEqual(revoked[0]);
    expect(installedRevocation(revoked, pack({ digest: digestOf('b') }))).toBeNull();
    // The app's own releases and a theme author's development ones are not installed copies of a published release.
    expect(installedRevocation(revoked, pack({ source: 'bundled' }))).toBeNull();
    expect(installedRevocation(revoked, pack({ source: 'dev' }))).toBeNull();
  });

  it('takes away the code a revoked first-party release vouched for, unless another first-party release brings it', () => {
    const signedRelease = pack({ signed: true, firstParty: true, components: [code('<p>shared</p>'), code('<p>only here</p>')] });
    const unsigned = pack({ digest: digestOf('d'), components: [code('<p>only here</p>')] });
    expect(reusesBeyond(unsigned, reviewedCode([signedRelease], []))).toBe(false);
    expect(reusesBeyond(unsigned, reviewedCode([signedRelease], revoked))).toBe(true);
    const sibling = pack({ digest: digestOf('b'), signed: true, firstParty: true, components: [code('<p>only here</p>')] });
    expect(reusesBeyond(unsigned, reviewedCode([signedRelease, sibling], revoked))).toBe(false);
    // A committed release in a checkout keeps vouching: no revocation reaches it.
    expect(
      reviewedCode([pack({ source: 'bundled', firstParty: true, components: [code('<p>only here</p>')] })], revoked).has('<p>only here</p>')
    ).toBe(true);
  });
});

describe('what the catalogue offers', () => {
  it('offers listed releases that run in this app, newest first, each with only its own kits', () => {
    const i = index();
    i.themes[0].releases[0].offers.siteKits[0].name = 'Business (first edition)';
    i.themes[0].releases.push(release('1.2.0', digestOf('c'), { status: 'archived' }));
    i.themes[0].releases.push(
      release('2.0.0', digestOf('d'), { compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '2.0.0' } } })
    );
    const offered = offeredReleases(i, APP);
    expect(offered.map((t) => t.releases.map((r) => r.version))).toEqual([['1.1.0', '1.0.0']]);
    expect(offered[0].releases[1].offers.siteKits[0].name).toBe('Business (first edition)');
    // A project that pins an archived release may still fetch it.
    expect(catalogueRelease(i, 'aurora', '1.2.0', APP).ok).toBe(true);
    expect(catalogueRelease(i, 'aurora', '2.0.0', APP)).toEqual({
      ok: false,
      reason: 'Aurora 2.0.0 does not run in this version of SiteOrigin Builder.'
    });
    expect(catalogueRelease(i, 'aurora', '9.0.0', APP).ok).toBe(false);
  });

  it('matches the release format and schema exactly, and the app version from its minimum to before its end', () => {
    const r = (app: { min: string; below?: string }, over: Partial<CatalogueRelease['compatibility']> = {}) =>
      release('1.0.0', digestOf('a'), { compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app, ...over } });
    expect(runsIn(r({ min: '1.2.0' }), APP)).toBe(true);
    expect(runsIn(r({ min: '1.2.1' }), APP)).toBe(false);
    expect(runsIn(r({ min: '1.0.0', below: '1.2.0' }), APP)).toBe(false);
    expect(runsIn(r({ min: '1.0.0', below: '1.2.1' }), APP)).toBe(true);
    expect(runsIn(r({ min: '1.0.0' }, { format: PACK_FORMAT + 1 }), APP)).toBe(false);
    expect(runsIn(r({ min: '1.0.0' }, { schemaVersion: SCHEMA_VERSION - 1 }), APP)).toBe(false);
  });
});

/** An index as canonical JSON, without the signer's checks. */
function canonical(i: CatalogueIndex): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])])
          )
        : v;
  return JSON.stringify(sort(i));
}
