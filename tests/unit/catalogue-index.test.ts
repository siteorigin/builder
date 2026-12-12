/**
 * The signed theme catalogue index (#4979): what the verifier accepts and refuses, the separation of the catalogue key
 * from the release keys, and the revocation rules a verified index sets.
 */
import { describe, expect, it } from 'vitest';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { SCHEMA_VERSION, type ComponentDefinition } from '@shared/types';
import { PACK_FORMAT, type ThemePack } from '@catalogue/pack';
import {
  CATALOGUE_PICTURE_LIMITS,
  catalogueRelease,
  discoveryProblem,
  offeredReleases,
  releaseForPin,
  packRevocation,
  reviewedCode,
  runsIn,
  type AppCompatibility,
  type CatalogueIndex,
  type CatalogueCounts,
  type CatalogueRelease,
  type CatalogueRender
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
          home: 'home',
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

  it('is one object of its key ID, signature and payload, the payload being the signed canonical bytes', () => {
    const file = JSON.parse(signCatalogueIndex(index(), keys.privateKey, KEY_ID));
    expect(Object.keys(file)).toEqual(['keyId', 'signature', 'payload']);
    const payload = Buffer.from(file.payload, 'base64');
    expect(payload.toString('utf8')).toBe(canonical(index()));
    expect(cryptoVerify(null, payload, createPublicKey(keys.publicKey), Buffer.from(file.signature, 'base64'))).toBe(true);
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

  it('a file that is not a signed index, each check on its own', () => {
    const text = signCatalogueIndex(index(), keys.privateKey, KEY_ID);
    const file = JSON.parse(text);
    const json = (v: unknown) => Buffer.from(JSON.stringify(v));
    const notSigned = /not a signed index: it should be one object/;
    const notBase64 = /signature or payload is not base64/;
    const cases: [string, Buffer, RegExp][] = [
      // Each of these is a signed index but for what its name says.
      ['larger than the limit', Buffer.from(text + ' '.repeat(CATALOGUE_INDEX_LIMITS.bytes)), /larger than 16 MB/],
      ['a member named twice', Buffer.from(text.replace('{', '{"payload":"AAAA",')), notSigned],
      ['a member of another name', json({ ...file, extra: true }), notSigned],
      ['a key ID the format does not allow', json({ ...file, keyId: 'Test Catalogue' }), notSigned],
      ['a signature with its padding left off', json({ ...file, signature: file.signature.replace(/=+$/, '') }), notBase64],
      ['a line break in the payload', json({ ...file, payload: `${file.payload.slice(0, 8)}\n${file.payload.slice(8)}` }), notBase64],
      ['a space before the payload', json({ ...file, payload: ` ${file.payload}` }), notBase64],
      // And these are no index at all.
      ['not JSON', Buffer.from('not json'), notSigned],
      ['a list', json([file]), notSigned],
      ['a member missing', json({ keyId: file.keyId, signature: file.signature }), notSigned],
      ['a member of another type', json({ ...file, signature: 7 }), notSigned],
      ['a signature of the wrong length', json({ ...file, signature: Buffer.alloc(32).toString('base64') }), notBase64]
    ];
    for (const [what, bytes, why] of cases)
      expect(refusal(verify(bytes)), what).toMatchObject({ code: 'unreadable', reason: expect.stringMatching(why) });
  });

  it('a payload that is not canonical JSON, or nests too deep', () => {
    const i = index();
    expect(refusal(verify(signedRaw(Buffer.from(JSON.stringify(i, null, 2)))))).toMatchObject({
      code: 'malformed',
      reason: expect.stringContaining('canonical JSON')
    });
    // A member named twice: JSON.parse would keep the last, which another reader might not.
    const twice = Buffer.from(canonical(i).replace('{"expiresAt"', '{"expiresAt":"2099-01-01T00:00:00Z","expiresAt"'));
    expect(refusal(verify(signedRaw(twice)))).toMatchObject({ code: 'malformed', reason: expect.stringContaining('canonical JSON') });
    expect(refusal(verify(signedRaw(Buffer.from('['.repeat(40) + ']'.repeat(40)))))).toMatchObject({
      code: 'malformed',
      reason: expect.stringContaining('deep')
    });
  });

  it('an index in another format', () => {
    const payload = Buffer.from(JSON.stringify({ format: 2 }));
    expect(refusal(verify(signedRaw(payload)))).toMatchObject({ code: 'format', reason: expect.stringContaining('format 2') });
  });

  it('a malformed payload, each at its place and with its problem', () => {
    const at = 'themes.0.releases.0';
    const cases: [CatalogueIndex, string, RegExp][] = [
      [
        withRelease((r) => (r.offers.siteKits[0].siteTypes = ['restaurant' as never])),
        `${at}.offers.siteKits.0.siteTypes.0`,
        /expected one of/
      ],
      [
        withRelease((r) => (r.offers.siteKits[0].siteTypes = ['business', 'business'])),
        `${at}.offers.siteKits.0.siteTypes`,
        /names a site type twice/
      ],
      [withRelease((r) => (r.offers.siteKits[0].siteTypes = [])), `${at}.offers.siteKits.0.siteTypes`, />=1/],
      [withRelease((r) => (r.offers.defaultKit = 'studio')), `${at}.offers.defaultKit`, /default kit "studio", which it lacks/],
      [
        withRelease((r) => (r.offers.siteKits[0].home = 'contact')),
        `${at}.offers.siteKits.0.home`,
        /Home page "contact", which the kit lacks/
      ],
      [withRelease((r) => (r.offers.siteKits[0].variation = 'dawn')), `${at}.offers.siteKits.0.variation`, /style variation "dawn"/],
      [withRelease((r) => (r.offers.covers[0].page = 'contact')), `${at}.offers.covers.0.page`, /page "contact", which the kit lacks/],
      [withRelease((r) => r.offers.covers.push({ ...r.offers.covers[0] })), `${at}.offers.covers.1`, /second desktop cover/],
      // A cover in another style names one the release has (#5133), never the kit's own, and once per page and screen.
      [
        withRelease((r) => r.offers.covers.push({ ...r.offers.covers[0], variation: 'dawn' })),
        `${at}.offers.covers.1.variation`,
        /style variation "dawn", which the release lacks/
      ],
      [
        withRelease((r) => r.offers.covers.push({ ...r.offers.covers[0], variation: 'dusk' })),
        `${at}.offers.covers.1.variation`,
        /kit's own style variation "dusk"/
      ],
      [
        withRelease((r) => {
          delete r.offers.siteKits[0].variation;
          // Two pictures of one page and screen in one style, wherever they are and however their bytes differ.
          const own = r.offers.covers[0];
          const other = { sha256: digestOf('e'), url: 'https://themes.example.com/aurora/covers/other.webp' };
          r.offers.covers.push({ ...own, variation: 'dusk' }, { ...own, variation: 'dusk', ...other });
        }),
        `${at}.offers.covers.2`,
        /second desktop cover of that page in that style/
      ],
      [
        withRelease((r) => {
          // Dawn drawn on a desktop only, and of Home only.
          r.offers.styleVariations.push({ id: 'dawn', name: 'Dawn', swatches: ['#fdf6e3'] });
          r.offers.covers.push({ ...r.offers.covers[0], variation: 'dawn' });
        }),
        `${at}.offers.covers`,
        /kit "business" in the style variation "dawn", but none of its page "home" on a phone screen/
      ],
      [withRelease((r) => (r.archive.url = 'http://themes.example.com/a.sopack')), `${at}.archive.url`, /not an https URL/],
      [
        withRelease((r) => (r.offers.covers[0].url = 'https://user:secret@themes.example.com/c.webp')),
        `${at}.offers.covers.0.url`,
        /not an https URL/
      ],
      [withRelease((r) => (r.publishedAt = '2026-02-30T00:00:00Z')), `${at}.publishedAt`, /not a real date/],
      [withRelease((r) => (r.compatibility.app = { min: '2.0.0', below: '2.0.0' })), `${at}.compatibility.app`, /ends before it starts/],
      [
        withRelease((r) => (r.offers.styleVariations[0].swatches = ['url(https://x.example/a.png)'])),
        `${at}.offers.styleVariations.0.swatches.0`,
        /pattern/
      ],
      [withRelease((r) => (r.offers.styleVariations[0].swatches = ['#12345'])), `${at}.offers.styleVariations.0.swatches.0`, /pattern/],
      [index({ expiresAt: '2026-11-01T00:00:00Z' }), 'expiresAt', /expires before it is issued/],
      [index({ sequence: 0 }), 'sequence', /expected number to be >0/],
      [index({ format: { toString: false } as never }), 'format', /expected 1/],
      [{ ...index(), themes: [...index().themes, ...index().themes] }, 'themes', /names a theme twice/]
    ];
    for (const [i, path, why] of cases) {
      const v = refusal(verify(signedRaw(Buffer.from(canonical(i)))));
      expect(v?.code, path).toBe('malformed');
      expect(v?.reason, path).toMatch(new RegExp(`^The theme catalog index is malformed at ${path.replace(/\./g, '\\.')}: `));
      expect(v?.reason, path).toMatch(why);
      expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID), path).toThrow(v!.reason);
    }
  });

  it('takes a kit’s covers in each other style of the release beside its own, each page and screen once a style (#5133)', () => {
    const i = withRelease((r) => {
      r.offers.styleVariations.push({ id: 'dawn', name: 'Dawn', swatches: ['#fdf6e3'] });
      const own = r.offers.covers[0];
      for (const page of ['home', 'about'])
        for (const viewport of ['desktop', 'phone'] as const)
          r.offers.covers.push({
            ...own,
            page,
            viewport,
            variation: 'dawn',
            sha256: digestOf('a'),
            url: `https://themes.example.com/aurora/covers/dawn-${page}-${viewport}.webp`
          });
    });
    expect(refusal(verify(signedRaw(Buffer.from(canonical(i)))))).toBeNull();
    expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID)).not.toThrow();
  });

  it('takes as many covers as a release’s pack can hold, every page on both screens in each style, and no more (#5133)', () => {
    // One kit of 60 pages drawn in its own style and 20 others: 2,520 covers.
    const many = () =>
      withRelease((r) => {
        const own = r.offers.covers[0];
        const kit = r.offers.siteKits[0];
        delete kit.variation;
        kit.pages = Array.from({ length: 60 }, (_, p) => ({ key: p ? `page-${p}` : kit.home, title: `Page ${p}` }));
        const styles = Array.from({ length: 20 }, (_, s) => `style-${s}`);
        r.offers.styleVariations = styles.map((id) => ({ id, name: id, swatches: ['#000000'] }));
        r.offers.covers = [undefined, ...styles].flatMap((variation) =>
          kit.pages.flatMap((p) =>
            (['desktop', 'phone'] as const).map((viewport) => ({ ...own, page: p.key, viewport, ...(variation ? { variation } : {}) }))
          )
        );
      });
    const taken = many();
    expect(taken.themes[0].releases[0].offers.covers).toHaveLength(2520);
    expect(refusal(verify(signedRaw(Buffer.from(canonical(taken)))))).toBeNull();
    const past = many();
    const covers = past.themes[0].releases[0].offers.covers;
    while (covers.length <= 4096) covers.push({ ...covers[0] });
    expect(refusal(verify(signedRaw(Buffer.from(canonical(past)))))?.reason).toMatch(/offers\.covers: .*4096/);
  });

  it('takes a kit whose Home is any one of its pages, not only its first (#4990)', () => {
    const i = withRelease((r) => (r.offers.siteKits[0].home = r.offers.siteKits[0].pages[1].key));
    expect(refusal(verify(signedRaw(Buffer.from(canonical(i)))))).toBeNull();
    expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID)).not.toThrow();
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
    expect(seen.releases['aurora@1.0.0']).toBe(digestOf('a'));
    const repointed = index({ sequence: 7 });
    repointed.themes[0].releases[0].digest = digestOf('c');
    expect(refusal(verify(signed(repointed), seen))).toMatchObject({
      code: 'conflicting-release',
      reason: expect.stringContaining('aurora 1.0.0 as a different release')
    });
  });

  it('a digest an earlier index gave another release', () => {
    const seen = seenAfter(index());
    const moved = index({ sequence: 6 });
    moved.themes[0].releases = [release('1.1.0', digestOf('b'))];
    moved.themes.push({ ...moved.themes[0], id: 'ember', name: 'Ember', releases: [release('2.0.0', digestOf('a'))] });
    expect(refusal(verify(signed(moved), seen))).toMatchObject({
      code: 'conflicting-release',
      reason: expect.stringContaining('ember 2.0.0 as the release an earlier index named aurora 1.0.0')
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
    expect(at.discovery).toMatchObject({ ok: false, reason: expect.stringContaining('expired at 2026-12-15 00:00 UTC') });
    expect(at.index.revoked).toEqual([revocation]);
    expect(at.seen.revoked).toEqual([digestOf('a')]);
  });

  it('discovery while the clock reads more than five minutes before the index was issued, but keeps the index', () => {
    const file = signed(index());
    const issued = Date.parse('2026-12-01T00:00:00Z');
    const slack = verify(file, null, new Date(issued - 5 * 60 * 1000));
    expect(slack.ok && slack.discovery).toEqual({ ok: true });
    const behind = verify(file, null, new Date(issued - 5 * 60 * 1000 - 1));
    expect(behind.ok).toBe(true);
    if (!behind.ok) return;
    expect(behind.discovery).toMatchObject({ ok: false, reason: expect.stringContaining("This computer's clock is behind") });
    expect(behind.seen.sequence).toBe(5);
  });
});

describe('discovery details (#5139)', () => {
  const render = (over: Partial<CatalogueRender> = {}): CatalogueRender => ({
    kit: 'business',
    page: 'about',
    viewport: 'phone',
    url: 'https://themes.example.com/aurora/renders/business-about-phone.webp',
    size: 900_000,
    sha256: digestOf('9'),
    // Twice the phone's CSS width, as a capture is drawn (#5211).
    width: 780,
    height: 9000,
    alt: 'The Business kit about page on a phone screen, the whole page',
    ...over
  });
  /** An index with every one: dated theme and kit, a featured design, and counts and renders on its newest release. */
  const detailed = (): CatalogueIndex => {
    const i = index({ featured: [{ theme: 'aurora', kit: 'business' }] });
    const t = i.themes[0];
    t.firstPublishedAt = '2026-03-01T00:00:00Z';
    t.kitDebuts = [{ kit: 'business', firstPublishedAt: '2026-03-01T09:30:00.250Z' }];
    t.rating = 8.92;
    t.releases[1].offers.counts = { components: 48, pageLayouts: 0, patterns: 64 };
    // The largest render the limits take, and a smaller one of another page.
    t.releases[1].offers.renders = [
      render({
        page: 'home',
        viewport: 'desktop',
        sha256: digestOf('8'),
        size: CATALOGUE_PICTURE_LIMITS.bytes,
        width: CATALOGUE_PICTURE_LIMITS.renderWidth.desktop,
        height: CATALOGUE_PICTURE_LIMITS.renderHeight
      }),
      render()
    ];
    return i;
  };
  const edit = (change: (i: CatalogueIndex) => void) => {
    const i = detailed();
    change(i);
    return i;
  };
  const newest = (i: CatalogueIndex) => i.themes[0].releases[1].offers;

  it('are optional: an index reads back as it was signed with all of them or none', () => {
    for (const i of [index(), detailed()]) {
      const v = verify(signed(i));
      expect(v.ok).toBe(true);
      if (v.ok) expect(v.index).toEqual(i);
    }
  });

  it("take a render of each page in each of the release's styles, beside the kit's own (#5283)", () => {
    const i = detailed();
    const offers = newest(i);
    offers.styleVariations.push({ id: 'dawn', name: 'Dawn', swatches: ['#fff8f0'] });
    offers.covers.push(
      ...offers.siteKits[0].pages.flatMap((p) =>
        (['desktop', 'phone'] as const).map((viewport) => ({ ...offers.covers[0], page: p.key, viewport, variation: 'dawn' }))
      )
    );
    offers.renders!.push(
      ...offers.renders!.map((r) => ({ ...r, variation: 'dawn', sha256: digestOf('6'), url: r.url.replace('.webp', '-dawn.webp') }))
    );
    // As many as the covers a release may list: every page on each screen in each style.
    expect(offers.renders!.length).toBe(4);
    const v = verify(signed(i));
    expect(v.ok && v.index).toEqual(i);
    // Two renders of one page on one screen in one style are still one too many.
    offers.renders!.push({ ...offers.renders![3], sha256: digestOf('5') });
    expect(refusal(verify(signedRaw(Buffer.from(canonical(i)))))?.reason).toMatch(
      /renders\.4: .*second phone render of that page in that style/
    );
  });

  it('are refused when malformed, each at its place, by the verifier and the signer alike', () => {
    const at = 'themes.0.releases.1.offers';
    const cases: [CatalogueIndex, string, RegExp][] = [
      [edit((i) => (i.themes[0].firstPublishedAt = '2026-02-30T00:00:00Z')), 'themes.0.firstPublishedAt', /not a real date/],
      [edit((i) => (i.themes[0].kitDebuts![0].firstPublishedAt = '2026-03-01')), 'themes.0.kitDebuts.0.firstPublishedAt', /pattern/],
      [edit((i) => i.themes[0].kitDebuts!.push({ ...i.themes[0].kitDebuts![0] })), 'themes.0.kitDebuts', /dates a site kit twice/],
      // A rating is a number from 0 to 10 (#5566): never above or below, and never words.
      [edit((i) => (i.themes[0].rating = 10.01)), 'themes.0.rating', /<=10/],
      [edit((i) => (i.themes[0].rating = -0.5)), 'themes.0.rating', />=0/],
      [edit((i) => (i.themes[0].rating = '9' as never)), 'themes.0.rating', /expected number/],
      [edit((i) => (i.themes[0].rating = null as never)), 'themes.0.rating', /expected number/],
      [
        edit((i) => (i.themes[0].kitDebuts![0].kit = 'studio')),
        'themes.0.kitDebuts.0.kit',
        /dates the kit "studio", which no release offers/
      ],
      [
        edit((i) => (i.featured = [{ theme: 'zephyr', kit: 'business' }])),
        'featured.0.theme',
        /features the theme "zephyr", which the index lacks/
      ],
      [
        edit((i) => (i.featured = [{ theme: 'aurora', kit: 'studio' }])),
        'featured.0.kit',
        /features the kit "studio", which no release of aurora offers/
      ],
      [edit((i) => i.featured!.push({ theme: 'aurora', kit: 'business' })), 'featured', /features a design twice/],
      [edit((i) => (i.featured = [{ theme: 'aurora' } as never])), 'featured.0.kit', /expected string/],
      [edit((i) => (newest(i).counts!.patterns = 801)), `${at}.counts.patterns`, /<=800/],
      [edit((i) => (newest(i).counts!.components = -1)), `${at}.counts.components`, />=0/],
      [edit((i) => (newest(i).counts!.pageLayouts = 1.5)), `${at}.counts.pageLayouts`, /expected int/],
      [edit((i) => ((newest(i).counts as unknown as Record<string, number>).sections = 3)), `${at}.counts`, /Unrecognized key/],
      [edit((i) => (newest(i).renders![0].size = CATALOGUE_PICTURE_LIMITS.bytes + 1)), `${at}.renders.0.size`, /<=4194304/],
      [edit((i) => (newest(i).renders![0].height = CATALOGUE_PICTURE_LIMITS.renderHeight + 1)), `${at}.renders.0.height`, /<=16383/],
      // A render drawn one pixel to a CSS pixel is too soft for a 2× screen (#5211).
      [edit((i) => (newest(i).renders![1].width = 390)), `${at}.renders.1.width`, /390 pixels wide; a phone render is 780/],
      [edit((i) => (newest(i).renders![0].width = 1280)), `${at}.renders.0.width`, /1280 pixels wide; a desktop render is 2560/],
      [edit((i) => (newest(i).renders![1].page = 'contact')), `${at}.renders.1.page`, /render of the page "contact", which the kit lacks/],
      [edit((i) => (newest(i).renders![1].kit = 'studio')), `${at}.renders.1.kit`, /render of the kit "studio", which the release lacks/],
      [
        edit((i) => newest(i).renders!.push({ ...newest(i).renders![1], sha256: digestOf('7') })),
        `${at}.renders.2`,
        /second phone render of that page/
      ],
      [edit((i) => (newest(i).renders![1].url = 'http://themes.example.com/r.webp')), `${at}.renders.1.url`, /not an https URL/],
      [edit((i) => ((newest(i).renders![1] as unknown as Record<string, string>).file = 'r.webp')), `${at}.renders.1`, /Unrecognized key/],
      [edit((i) => (newest(i).renders![0].width = 2559)), `${at}.renders.0.width`, /2559 pixels wide; a desktop render is 2560/],
      [edit((i) => (newest(i).renders![1].width = 781)), `${at}.renders.1.width`, /781 pixels wide; a phone render is 780/],
      [edit((i) => (newest(i).counts!.components = 401)), `${at}.counts.components`, /<=400/],
      [edit((i) => (newest(i).counts!.pageLayouts = 401)), `${at}.counts.pageLayouts`, /<=400/],
      [edit((i) => (newest(i).counts!.pageLayouts = -1)), `${at}.counts.pageLayouts`, />=0/],
      [edit((i) => (newest(i).counts!.patterns = -1)), `${at}.counts.patterns`, />=0/],
      [edit((i) => delete (newest(i).counts as Partial<CatalogueCounts>).patterns), `${at}.counts.patterns`, /expected number/],
      [edit((i) => (newest(i).renders = Array.from({ length: 4097 }, () => render()))), `${at}.renders`, /<=4096/],
      [
        edit((i) => newest(i).renders!.push({ ...newest(i).renders![1], variation: 'dawn' })),
        `${at}.renders.2.variation`,
        /style variation "dawn", which the release lacks/
      ],
      [
        edit((i) => newest(i).renders!.push({ ...newest(i).renders![1], variation: newest(i).siteKits[0].variation })),
        `${at}.renders.2.variation`,
        /kit's own style variation/
      ],
      [edit((i) => (i.featured = Array.from({ length: 1001 }, () => ({ theme: 'aurora', kit: 'business' })))), 'featured', /<=1000/],
      [
        edit((i) => (i.themes[0].kitDebuts = Array.from({ length: 1001 }, () => i.themes[0].kitDebuts![0]))),
        'themes.0.kitDebuts',
        /<=1000/
      ],
      [edit((i) => ((i.featured![0] as unknown as Record<string, number>).rank = 1)), 'featured.0', /Unrecognized key/],
      [
        edit((i) => ((i.themes[0].kitDebuts![0] as unknown as Record<string, string>).page = 'home')),
        'themes.0.kitDebuts.0',
        /Unrecognized key/
      ]
    ];
    for (const [i, path, why] of cases) {
      const v = refusal(verify(signedRaw(Buffer.from(canonical(i)))));
      expect(v?.code, path).toBe('malformed');
      expect(v?.reason, path).toMatch(new RegExp(`^The theme catalog index is malformed at ${path.replace(/\./g, '\\.')}: `));
      expect(v?.reason, path).toMatch(why);
      expect(() => signCatalogueIndex(i, keys.privateKey, KEY_ID), path).toThrow(v!.reason);
    }
  });

  it('leave covers as they were: one heavier than the picture fetcher reads still verifies, so its revocations still apply', () => {
    const i = withRelease((r) => (r.offers.covers[0].size = CATALOGUE_PICTURE_LIMITS.bytes + 1));
    i.revoked = [{ theme: 'aurora', version: '0.9.0', digest: digestOf('d'), reason: 'It broke forms.' }];
    const v = verify(signed(i));
    expect(v.ok && v.seen.revoked).toEqual([digestOf('d')]);
  });

  it('may name a kit only a release this app can’t offer has, and change the featured order with no new release', () => {
    const i = detailed();
    // The older release runs only in a later app, and alone offers a Studio kit, which is dated and featured.
    const older = i.themes[0].releases[0];
    older.compatibility.app = { min: '9.0.0' };
    older.offers.siteKits.push({ ...older.offers.siteKits[0], id: 'studio', name: 'Studio' });
    i.themes[0].kitDebuts!.push({ kit: 'studio', firstPublishedAt: '2026-04-01T00:00:00Z' });
    // Another theme with a kit of the same name: a design is the pair, so both may be featured.
    const { firstPublishedAt: _f, kitDebuts: _k, ...plain } = i.themes[0];
    i.themes.push({ ...plain, id: 'borealis', name: 'Borealis', releases: [release('2.0.0', digestOf('c'))] });
    i.featured = [
      { theme: 'aurora', kit: 'studio' },
      { theme: 'aurora', kit: 'business' },
      { theme: 'borealis', kit: 'business' }
    ];
    const seen = seenAfter(i);
    // A pair, not a kit name: Borealis has no Studio of its own to feature.
    expect(() => signCatalogueIndex({ ...i, featured: [{ theme: 'borealis', kit: 'studio' }] }, keys.privateKey, KEY_ID)).toThrow(
      /featured\.0\.kit: features the kit "studio", which no release of borealis offers/
    );
    const offered = offeredReleases(i, APP, NOW);
    expect(offered.ok && offered.themes[0].releases.flatMap((r) => r.offers.siteKits.map((k) => k.id))).toEqual(['business']);
    // SiteOrigin reorders them: a new index, its releases as they were.
    const reordered = { ...i, sequence: 6, featured: [...i.featured].reverse() };
    const v = verify(signed(reordered), seen);
    expect(v.ok && v.index.featured).toEqual([
      { theme: 'borealis', kit: 'business' },
      { theme: 'aurora', kit: 'business' },
      { theme: 'aurora', kit: 'studio' }
    ]);
  });
});

describe('a theme’s rating (#5566)', () => {
  const rated = (rating: number | undefined, sequence = 5) => {
    const i = index({ sequence });
    if (rating !== undefined) i.themes[0].rating = rating;
    return i;
  };

  it('reads back at full precision, from 0 to 10, and is optional', () => {
    for (const rating of [0, 10, 8.91, 8.92, 7.123456789012345, 1e-7, undefined]) {
      const v = verify(signed(rated(rating)));
      expect(v.ok && v.index.themes[0].rating, String(rating)).toBe(rating);
    }
    // Two ratings a hundredth apart stay apart.
    const close = [8.91, 8.92].map((r) => verify(signed(rated(r))));
    expect(close.map((v) => v.ok && v.index.themes[0].rating)).toEqual([8.91, 8.92]);
  });

  it('is refused when it is no finite number, as JSON can’t say one: never read as 10 or as none', () => {
    const base = canonical(rated(8));
    for (const raw of ['1e999', '-1e999', 'NaN', 'Infinity', '"8.5"', '8.50', '-0']) {
      const payload = Buffer.from(base.replace('"rating":8', `"rating":${raw}`));
      expect(verify(signedRaw(payload)).ok, raw).toBe(false);
    }
  });

  it('changes with no new release: a later index may rate, re-rate or unrate a theme the app already has', () => {
    const seen = seenAfter(rated(undefined, 5));
    const rerated = verify(signed(rated(9.5, 6)), seen);
    expect(rerated.ok && rerated.index.themes[0].rating).toBe(9.5);
    if (!rerated.ok) return;
    const unrated = verify(signed(rated(undefined, 7)), rerated.seen);
    expect(unrated.ok && unrated.index.themes[0].rating).toBeUndefined();
  });
});

describe('the signer', () => {
  it('signs nothing an app that accepted the last index would refuse', () => {
    const revocation = { theme: 'aurora', version: '1.0.0', digest: digestOf('a'), reason: 'It leaks form submissions.' };
    const seen = seenAfter(index({ revoked: [revocation] }));
    const sign = (i: CatalogueIndex) => () => signCatalogueIndex(i, keys.privateKey, KEY_ID, seen);
    expect(sign(index({ revoked: [revocation], expiresAt: '2026-12-16T00:00:00Z' }))).toThrow(/different index with the number 5/);
    expect(sign(index({ sequence: 4, revoked: [revocation] }))).toThrow(/older than number 5/);
    expect(sign(index({ sequence: 6 }))).toThrow(/no longer revokes aurora 1.0.0/);
    const next = index({ sequence: 6, revoked: [revocation] });
    next.themes[0].releases[1].digest = digestOf('c');
    expect(sign(next)).toThrow(/aurora 1.1.0 as a different release/);
    // Without what came before, only the index itself is checked.
    expect(() => signCatalogueIndex(index({ sequence: 6 }), keys.privateKey, KEY_ID)).not.toThrow();
    expect(verify(Buffer.from(sign(index({ sequence: 6, revoked: [revocation] }))()), seen).ok).toBe(true);
  });
});

describe('the catalogue key', () => {
  it('is trusted only for the index, and a release key never for it', () => {
    const catalogue = newPackKeyPair();
    const untrustCatalogue = trustCatalogueKeyForTests('test-catalogue-only', catalogue.publicKey);
    const release = newPackKeyPair();
    const untrustRelease = trustPackKeyForTests('test-release-only', release.publicKey);
    try {
      // A release signed with the catalogue key is not a signed release, where one signed with a release key is.
      const manifest = Buffer.from('{"id":"aurora"}');
      expect(checkPackSignature(manifest, signPackManifest(manifest, catalogue.privateKey, 'test-catalogue-only')).ok).toBe(false);
      expect(checkPackSignature(manifest, signPackManifest(manifest, release.privateKey, 'test-release-only')).ok).toBe(true);
      // An index signed with a release key is not a signed index.
      expect(verifyCatalogueIndex(signed(index(), release, 'test-release-only'), { seen: null, now: NOW })).toMatchObject({
        ok: false,
        code: 'untrusted-key'
      });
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

  it("trusts only SiteOrigin's production keys, each for its own role (#4998)", () => {
    const ed25519 = (pem: string) => createPublicKey(pem).asymmetricKeyType;
    expect(Object.keys(TRUSTED_PACK_KEYS)).toEqual(['siteorigin-release-2026']);
    expect(Object.keys(TRUSTED_CATALOGUE_KEYS)).toEqual(['siteorigin-catalogue-2026']);
    for (const pem of [...Object.values(TRUSTED_PACK_KEYS), ...Object.values(TRUSTED_CATALOGUE_KEYS)]) expect(ed25519(pem)).toBe('ed25519');
    // Each under its own ID: the keys published on #4978, never swapped.
    const raw = (pem: string) => createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');
    expect(raw(TRUSTED_PACK_KEYS['siteorigin-release-2026'])).toBe('MCowBQYDK2VwAyEAsVsH7wOVgs5ieiChj7xaiq3M32a/unuNxj1bdV2sbrY=');
    expect(raw(TRUSTED_CATALOGUE_KEYS['siteorigin-catalogue-2026'])).toBe('MCowBQYDK2VwAyEAOS8ePMNrzqbh3IHonInF0f1M0DKvXklaDpnU6MHOjNk=');
    // An index under the release key's ID is refused before its signature is read, and so is a release under the
    // catalogue key's: neither key is looked up in the other's list.
    const asRelease = verifyCatalogueIndex(signed(index(), keys, 'siteorigin-release-2026'), { seen: null, now: NOW });
    expect(asRelease).toMatchObject({ ok: false, code: 'untrusted-key' });
    const manifest = Buffer.from('{"id":"theme"}');
    const asCatalogue = checkPackSignature(manifest, signPackManifest(manifest, keys.privateKey, 'siteorigin-catalogue-2026'));
    expect(asCatalogue).toMatchObject({ ok: false, reason: expect.stringMatching(/does not trust/) });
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
const offeredVersions = (o: ReturnType<typeof offeredReleases>) =>
  o.ok ? o.themes.map((t) => [t.theme.id, t.releases.map((r) => r.version)]) : o.reason;

describe('revocation', () => {
  const revoked = [
    { theme: 'ember', version: '0.9.0', digest: digestOf('9'), reason: 'Its contact form posts to the wrong address.' },
    { theme: 'aurora', version: '1.0.0', digest: digestOf('a'), reason: 'It leaks form submissions.' }
  ];
  const want = { theme: 'aurora', version: '1.0.0' };

  it('stops a catalogue install of the release, listed or archived, and says why', () => {
    const i = index({ revoked });
    expect(offeredVersions(offeredReleases(i, APP, NOW))).toEqual([['aurora', ['1.1.0']]]);
    expect(catalogueRelease(i, want, APP, NOW)).toEqual({
      ok: false,
      code: 'withdrawn',
      reason: 'SiteOrigin withdrew Aurora 1.0.0: It leaks form submissions.'
    });
    i.themes[0].releases[0].status = 'archived';
    expect(catalogueRelease(i, want, APP, NOW)).toMatchObject({ ok: false, reason: expect.stringContaining('withdrew') });
    // A release the index names only as revoked still says why.
    i.themes[0].releases.shift();
    expect(catalogueRelease(i, want, APP, NOW)).toEqual({
      ok: false,
      code: 'withdrawn',
      reason: 'SiteOrigin withdrew Aurora 1.0.0: It leaks form submissions.'
    });
  });

  it('stops a copy loading by its digest alone, installed from the catalogue or a file, signed or not, or the app’s own', () => {
    expect(packRevocation(revoked, pack({ signed: true }))).toEqual(revoked[1]);
    expect(packRevocation(revoked, pack({ signed: false }))).toEqual(revoked[1]);
    expect(packRevocation(revoked, pack({ source: 'bundled' }))).toEqual(revoked[1]);
    expect(packRevocation(revoked, pack({ digest: digestOf('b') }))).toBeNull();
    // A theme author's development release is theirs to trust.
    expect(packRevocation(revoked, pack({ source: 'dev' }))).toBeNull();
  });

  it('takes away the code a revoked first-party release vouched for, unless another first-party release brings it', () => {
    const revokedRelease = pack({ signed: true, firstParty: true, components: [code('shared'), code('only-revoked')] });
    const sibling = pack({ digest: digestOf('b'), signed: true, firstParty: true, components: [code('shared')] });
    const bundled = pack({ source: 'bundled', digest: digestOf('c'), firstParty: true, components: [code('bundled')] });
    const unsignedOwn = pack({ digest: digestOf('d'), components: [code('unsigned-own')] });
    const dev = pack({ source: 'dev', digest: digestOf('e'), components: [code('dev-own')] });
    const all = [revokedRelease, sibling, bundled, unsignedOwn, dev];
    expect([...reviewedCode(all, [])].sort()).toEqual(['bundled', 'only-revoked', 'shared']);
    expect([...reviewedCode(all, revoked)].sort()).toEqual(['bundled', 'shared']);
    const reuser = pack({ digest: digestOf('f'), components: [code('only-revoked')] });
    expect(reusesBeyond(reuser, reviewedCode(all, []))).toBe(false);
    expect(reusesBeyond(reuser, reviewedCode(all, revoked))).toBe(true);
    // The app's own copy of a revoked release vouches for nothing either.
    expect([...reviewedCode([pack({ source: 'bundled', firstParty: true, components: [code('bundled')] })], revoked)]).toEqual([]);
  });
});

describe('what the catalogue offers', () => {
  const ember = (releases: CatalogueRelease[]) => ({ ...index().themes[0], id: 'ember', name: 'Ember', releases });

  it('offers listed releases that run in this app, newest first, each with only its own kits', () => {
    const i = index();
    const newer = i.themes[0].releases[1];
    newer.offers.siteKits.push({ ...newer.offers.siteKits[0], id: 'studio', name: 'Studio', variation: undefined });
    i.themes[0].releases.unshift(release('1.3.0', digestOf('7')));
    i.themes[0].releases.push(release('1.2.0', digestOf('c'), { status: 'archived' }));
    i.themes[0].releases.push(
      release('2.0.0', digestOf('d'), { compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '2.0.0' } } })
    );
    i.themes.push(ember([release('1.0.0', digestOf('5'))]));
    i.themes.push({ ...ember([release('3.0.0', digestOf('6'), { status: 'archived' })]), id: 'cinder', name: 'Cinder' });
    const offered = offeredReleases(i, APP, NOW);
    expect(offeredVersions(offered)).toEqual([
      ['aurora', ['1.3.0', '1.1.0', '1.0.0']],
      ['ember', ['1.0.0']]
    ]);
    if (!offered.ok) return;
    expect(offered.themes[0].releases.map((r) => r.offers.siteKits.map((k) => k.id))).toEqual([
      ['business'],
      ['business', 'studio'],
      ['business']
    ]);
    // A project that pins an archived release may still fetch it, and gets the theme it asked for.
    expect(catalogueRelease(i, { theme: 'aurora', version: '1.2.0' }, APP, NOW)).toMatchObject({
      ok: true,
      release: { digest: digestOf('c') }
    });
    expect(catalogueRelease(i, { theme: 'ember', version: '1.0.0' }, APP, NOW)).toMatchObject({
      ok: true,
      theme: { id: 'ember' },
      release: { digest: digestOf('5') }
    });
    expect(catalogueRelease(i, { theme: 'aurora', version: '2.0.0' }, APP, NOW)).toEqual({
      ok: false,
      code: 'incompatible',
      reason: 'Aurora 2.0.0 does not run in this version of SiteOrigin Builder.'
    });
    expect(catalogueRelease(i, { theme: 'aurora', version: '9.0.0' }, APP, NOW)).toEqual({
      ok: false,
      code: 'missing',
      reason: 'The theme catalog has no release 9.0.0 of "aurora".'
    });
  });

  it('installs for a pin only the copy the project was made with, and says so', () => {
    const pin = { theme: 'aurora', version: '1.0.0' };
    expect(catalogueRelease(index(), { ...pin, digest: digestOf('a') }, APP, NOW).ok).toBe(true);
    const other = {
      ok: false,
      code: 'other-copy',
      reason: "The theme catalog's Aurora 1.0.0 is not the copy this project was made with: their contents differ."
    };
    expect(catalogueRelease(index(), { ...pin, digest: digestOf('9') }, APP, NOW)).toEqual(other);
    // The catalogue's copy withdrawn is not the project's: the project's is another copy.
    const withdrawn = index({ revoked: [{ ...pin, digest: digestOf('a'), reason: 'It leaks form submissions.' }] });
    expect(catalogueRelease(withdrawn, { ...pin, digest: digestOf('9') }, APP, NOW)).toEqual(other);
    // The project's own copy withdrawn says so, wherever the index names it.
    const own = index({ revoked: [{ ...pin, version: '0.9.0', digest: digestOf('9'), reason: 'It was signed by mistake.' }] });
    expect(catalogueRelease(own, { ...pin, version: '0.9.0', digest: digestOf('9') }, APP, NOW)).toEqual({
      ok: false,
      code: 'withdrawn',
      reason: 'SiteOrigin withdrew Aurora 0.9.0: It was signed by mistake.'
    });
  });

  it('offers and installs nothing from an index that has expired, while the clock is behind it, or with no clock', () => {
    const cases: [Date, RegExp][] = [
      [new Date('2026-12-15T00:00:00Z'), /out of date: it expired at 2026-12-15 00:00 UTC/],
      [new Date('2026-11-30T00:00:00Z'), /clock is behind: the theme catalog was issued at 2026-12-01 00:00 UTC/],
      [new Date(Number.NaN), /clock can't be read/]
    ];
    for (const [now, why] of cases) {
      expect(offeredReleases(index(), APP, now)).toEqual({ ok: false, reason: expect.stringMatching(why) });
      expect(catalogueRelease(index(), { theme: 'aurora', version: '1.1.0' }, APP, now)).toEqual({
        ok: false,
        code: 'not-current',
        reason: expect.stringMatching(why)
      });
      const v = verify(signed(index()), null, now);
      expect(v.ok && v.discovery).toEqual({ ok: false, reason: expect.stringMatching(why) });
    }
    expect(discoveryProblem(index(), new Date('2026-12-14T23:59:59.999Z'))).toBeNull();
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

describe('the release that repairs a project whose theme is missing (#4993)', () => {
  const pin = { theme: 'aurora', version: '1.0.0', digest: digestOf('a') };
  const pick = (i: CatalogueIndex, p: { theme: string; version: string; digest?: string } = pin, now = NOW) => {
    const r = releaseForPin(i, p, APP, now);
    return r.ok ? { version: r.release.version, exact: r.exact, ...(r.exact ? {} : { instead: r.instead }) } : r;
  };

  it('is the exact release the pin names, listed or archived, even with a newer one listed', () => {
    expect(pick(index())).toEqual({ version: '1.0.0', exact: true });
    const archived = index();
    archived.themes[0].releases[0].status = 'archived';
    expect(pick(archived)).toEqual({ version: '1.0.0', exact: true });
    // A pin with no digest (a release the app once shipped) takes the catalogue's copy of its version.
    expect(pick(index(), { theme: 'aurora', version: '1.0.0' })).toEqual({ version: '1.0.0', exact: true });
  });

  it('falls back to the newest listed release newer than the pin once the exact one is gone, withdrawn, or another copy', () => {
    const newer = () => {
      const i = index();
      i.themes[0].releases.push(
        release('1.4.0', digestOf('c'), { status: 'archived' }),
        release('1.3.0', digestOf('d')),
        release('2.0.0', digestOf('f'), { compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '2.0.0' } } }),
        release('1.5.0', digestOf('7'))
      );
      return i;
    };
    const revoked = newer();
    revoked.revoked.push(
      { ...pin, reason: 'It leaks form submissions.' },
      { theme: 'aurora', version: '1.5.0', digest: digestOf('7'), reason: 'It was signed by mistake.' }
    );
    expect(pick(revoked)).toEqual({
      version: '1.3.0',
      exact: false,
      instead: 'SiteOrigin withdrew Aurora 1.0.0: It leaks form submissions.'
    });
    const gone = newer();
    gone.themes[0].releases.shift();
    expect(pick(gone)).toMatchObject({ version: '1.5.0', exact: false, instead: 'The theme catalog has no release 1.0.0 of "aurora".' });
    expect(pick(newer(), { ...pin, digest: digestOf('9') })).toMatchObject({ version: '1.5.0', exact: false });
    // Never an older release than the pin, which it does not accept.
    expect(pick(newer(), { theme: 'aurora', version: '1.6.0' })).toMatchObject({ ok: false, code: 'missing' });
    // Nor another copy of the pin's own version, which the pin does not accept either.
    expect(pick(index(), { ...pin, version: '1.1.0', digest: digestOf('9') })).toMatchObject({ ok: false, code: 'other-copy' });
  });

  it('takes the exact release only as the copy the pin records', () => {
    const i = index();
    i.themes[0].releases.push(release('1.2.0', digestOf('c')));
    expect(pick(i, { ...pin, digest: digestOf('9') })).toMatchObject({
      version: '1.2.0',
      exact: false,
      instead: expect.stringContaining('not the copy')
    });
  });

  it('says why a withdrawn pin cannot be fetched, and what to do instead', () => {
    const i = index({ revoked: [{ ...pin, reason: 'It leaks form submissions.' }] });
    i.themes[0].releases.pop();
    expect(pick(i)).toEqual({
      ok: false,
      code: 'withdrawn',
      reason:
        'SiteOrigin withdrew Aurora 1.0.0: It leaks form submissions. The theme catalog has no newer release of Aurora: open the project where Aurora is installed and switch it to another theme to edit it here.'
    });
    // A newer release built for another version of the app: updating may bring it in reach.
    i.themes[0].releases.push(
      release('1.2.0', digestOf('c'), { compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '2.0.0' } } })
    );
    expect(pick(i)).toMatchObject({
      ok: false,
      code: 'withdrawn',
      reason: expect.stringContaining(
        'No newer release of Aurora runs in this version of SiteOrigin Builder either: update SiteOrigin Builder'
      )
    });
    // Archived, or built only for versions of the app before this one: updating brings it no nearer.
    const advice = (r: CatalogueRelease) => {
      const j = index({ revoked: [{ ...pin, reason: 'It leaks form submissions.' }] });
      j.themes[0].releases = [j.themes[0].releases[0], r];
      return pick(j);
    };
    const switchTheme = expect.stringContaining('switch it to another theme');
    const compat = (app: { min: string; below?: string }) => ({ format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app });
    expect(advice(release('1.2.0', digestOf('c'), { status: 'archived', compatibility: compat({ min: '2.0.0' }) }))).toMatchObject({
      reason: switchTheme
    });
    expect(advice(release('1.2.0', digestOf('c'), { compatibility: compat({ min: '0.1.0', below: '1.2.0' }) }))).toMatchObject({
      reason: switchTheme
    });
  });

  it('offers nothing from an index that may not be used now, and still says a pin was withdrawn', () => {
    const later = new Date('2026-12-15T00:00:00Z');
    expect(pick(index(), pin, later)).toEqual({
      ok: false,
      code: 'not-current',
      reason: expect.stringMatching(/^The theme catalog is out of date: it expired at 2026-12-15 00:00 UTC/)
    });
    const revoked = index({ revoked: [{ ...pin, reason: 'It leaks form submissions.' }] });
    expect(pick(revoked, pin, later)).toMatchObject({
      ok: false,
      code: 'not-current',
      reason: expect.stringMatching(/^SiteOrigin withdrew Aurora 1\.0\.0: It leaks form submissions\. The theme catalog is out of date/)
    });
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
