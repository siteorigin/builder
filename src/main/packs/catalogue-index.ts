/**
 * Reading, verifying and signing the theme catalogue index (#4979; its types and the rules that read it are
 * catalogue/catalogue-index.ts). builder-themes' CI signs the index with signCatalogueIndex through its `builder/`
 * submodule, and the app checks what it fetched with verifyCatalogueIndex, so both sides run this one module. It
 * imports nothing of the main process's own state: no Electron, no network.
 *
 * The published file is one JSON object holding the payload (the index as canonical JSON, base64) and an Ed25519
 * signature over the payload's exact bytes, so a cache can never pair one index with another's signature. The
 * catalogue key signs the index and nothing else: its public keys are TRUSTED_CATALOGUE_KEYS, a list apart from the
 * release keys (signing.ts TRUSTED_PACK_KEYS), and neither list is ever consulted for the other's files.
 */
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { COLLECTION_KINDS } from '@shared/types';
import { SITE_TYPES } from '@catalogue/content';
import { PACK_ID_RE, PACK_VERSION_RE, comparePackVersions } from '@catalogue/pack';
import {
  CATALOGUE_INDEX_FORMAT,
  CATALOGUE_PICTURE_LIMITS,
  discoveryProblem,
  type CatalogueIndex,
  type SignedCatalogueIndex
} from '@catalogue/catalogue-index';
import { canonicalJson, readCanonicalJson } from '@shared/editorial/bytes';
import { jsonShapeProblem } from './verify';

/**
 * The catalogue keys this app trusts, by key ID: SubjectPublicKeyInfo PEM of an Ed25519 key. Only SiteOrigin's
 * production catalogue key (#4978), which signs the index and never theme code. Rotating a key is adding the new one
 * here, shipping that app, and only then signing with it.
 */
export const TRUSTED_CATALOGUE_KEYS: Readonly<Record<string, string>> = {
  'siteorigin-catalogue-2026': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAOS8ePMNrzqbh3IHonInF0f1M0DKvXklaDpnU6MHOjNk=
-----END PUBLIC KEY-----`
};

/** Keys a test adds for the run (never set by the app itself), as PEM. */
const extraKeys = new Map<string, string>();

/** Trust another catalogue key for this run: for tests, which sign indexes with a key of their own. */
export function trustCatalogueKeyForTests(keyId: string, publicKeyPem: string): () => void {
  if (!ed25519Public(publicKeyPem)) throw new Error('Not an Ed25519 public key.');
  extraKeys.set(keyId, publicKeyPem);
  return () => void extraKeys.delete(keyId);
}

/** Every catalogue key this run trusts, by key ID, as PEM. */
export function trustedCatalogueKeys(): Readonly<Record<string, string>> {
  return { ...TRUSTED_CATALOGUE_KEYS, ...Object.fromEntries(extraKeys) };
}

function ed25519Public(pem: string): KeyObject | null {
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

/** The most an index file may hold, checked before its JSON is parsed. */
export const CATALOGUE_INDEX_LIMITS = {
  /** The signed file, whose payload is base64 of the index (three bytes in four characters). */
  bytes: 16 * 1024 * 1024,
  /** Nesting of objects and lists in the index. */
  depth: 12,
  /** Structural marks in the index: every `{`, `[`, `,` and `:` (verify.ts jsonShapeProblem). */
  marks: 2_000_000
};

/** What the app remembers of the indexes it has accepted, so a later one can't take back what an earlier one said. */
export interface CatalogueIndexSeen {
  /** The highest sequence accepted. */
  sequence: number;
  /** SHA-256 of that index's payload: another payload with its sequence is refused. */
  digest: string;
  /** Every release an accepted index has named, listed, archived or revoked: `theme@version` → manifest digest. */
  releases: Record<string, string>;
  /** The manifest digest of every release an accepted index has revoked: a later index must revoke them too. */
  revoked: string[];
}

/** Why an index was refused. */
export type CatalogueRefusalCode =
  /** The file is not a signed index. */
  | 'unreadable'
  /** Signed with a key this app does not trust for the catalogue. */
  | 'untrusted-key'
  /** The signature is not the key's over these bytes. */
  | 'bad-signature'
  /** The index is in a format this app does not read. */
  | 'format'
  /** The index does not have the shape the format sets out. */
  | 'malformed'
  /** Two manifest digests for one release, or one digest for two releases, in this index or against earlier ones. */
  | 'conflicting-release'
  /** Older than an index already accepted. */
  | 'older'
  /** A different index with the sequence of one already accepted. */
  | 'sequence-reused'
  /** Leaves out a revocation an accepted index made. */
  | 'dropped-revocation';

export type CatalogueRefusal = { ok: false; code: CatalogueRefusalCode; reason: string };

export type VerifiedCatalogueIndex = {
  ok: true;
  index: CatalogueIndex;
  /** The trusted key that signed it. */
  keyId: string;
  /** SHA-256 of the payload. */
  digest: string;
  /** What to remember once it is accepted, for the next index's check. */
  seen: CatalogueIndexSeen;
  /**
   * Whether it may be used to discover and install themes now (discoveryProblem): not once it has expired, nor while
   * the clock reads before it was issued. Its revocations apply either way.
   */
  discovery: { ok: true } | { ok: false; reason: string };
};

const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const VERSION = z.string().max(64).regex(PACK_VERSION_RE);
const CONTENT_ID = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const KEY_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const text = (max: number) => z.string().max(max);
const name = text(80).min(1);
const tags = z.array(text(60).min(1)).max(40);
/** A moment, in UTC to the second or millisecond, and a real one (no 30 February). */
const instant = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/)
  .refine((s) => {
    const t = Date.parse(s);
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 19) === s.slice(0, 19);
  }, 'is not a real date and time');
const url = z
  .string()
  .max(2048)
  .refine((s) => {
    try {
      const u = new URL(s);
      return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'is not an https URL');
const file = { url, size: z.number().int().positive(), sha256: SHA256 };
/** A CSS colour a picker can paint as it is: a hex colour or a colour function of plain numbers. */
const swatch = z
  .string()
  .max(80)
  .regex(/^(#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([0-9a-z.%\s,/+-]{1,60}\))$/);
const unique = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;

const kit = z.strictObject({
  id: CONTENT_ID,
  name,
  description: text(600),
  siteTypes: z
    .array(z.enum(SITE_TYPES))
    .min(1)
    .refine((ids) => unique(ids, String), 'names a site type twice'),
  tags,
  pages: z
    .array(z.strictObject({ key: CONTENT_ID, title: name }))
    .min(1)
    .max(60)
    .refine((pages) => unique(pages, (p) => p.key), 'names a page twice'),
  home: CONTENT_ID,
  variation: CONTENT_ID.optional(),
  samplePictures: z.boolean(),
  hasShop: z.boolean().optional(),
  collections: z
    .array(
      z.strictObject({
        key: CONTENT_ID,
        name: name.optional(),
        kind: z.enum(COLLECTION_KINDS).optional()
      })
    )
    .max(20)
    .optional()
});

/** A picture of a kit's page on a viewport, as covers and renders list it. */
const picture = {
  kit: CONTENT_ID,
  page: CONTENT_ID,
  viewport: z.enum(['desktop', 'phone']),
  // The style variation the kit is drawn in when it isn't the kit's own: a cover's (#5133) or a render's (#5283).
  variation: CONTENT_ID.optional(),
  ...file,
  alt: text(400).min(1)
};
const cover = z.strictObject({
  ...picture,
  width: z.number().int().positive().max(10000),
  height: z.number().int().positive().max(10000)
});
/** A whole page (#5139): within the limits the picture fetcher reads, so the index never lists one too heavy to fetch. */
const render = z.strictObject({
  ...picture,
  size: z.number().int().positive().max(CATALOGUE_PICTURE_LIMITS.bytes),
  width: z.number().int().positive(),
  height: z.number().int().positive().max(CATALOGUE_PICTURE_LIMITS.renderHeight)
});

const offers = z
  .strictObject({
    siteKits: z.array(kit).max(60),
    defaultKit: CONTENT_ID.optional(),
    styleVariations: z
      .array(z.strictObject({ id: CONTENT_ID, name, description: text(600).optional(), swatches: z.array(swatch).max(12) }))
      .max(60),
    fonts: z.array(name).max(32),
    // Every page on each screen in each style (#5133): as many as the release's pack may hold files (loader LIMITS).
    covers: z.array(cover).max(4096),
    // As the manifest caps them (manifest-schema.ts): a release can't bring more.
    counts: z
      .strictObject({
        components: z.number().int().min(0).max(400),
        pageLayouts: z.number().int().min(0).max(400),
        patterns: z.number().int().min(0).max(800)
      })
      .optional(),
    // Every page on each screen in each style, as covers are (#5283).
    renders: z.array(render).max(4096).optional()
  })
  .superRefine((o, ctx) => {
    const problem = (message: string, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path });
    if (!unique(o.siteKits, (k) => k.id)) problem('names a site kit twice', ['siteKits']);
    if (!unique(o.styleVariations, (v) => v.id)) problem('names a style variation twice', ['styleVariations']);
    const kits = new Map(o.siteKits.map((k) => [k.id, k]));
    if (o.defaultKit !== undefined && !kits.has(o.defaultKit))
      problem(`names the default kit "${o.defaultKit}", which it lacks`, ['defaultKit']);
    const variations = new Set(o.styleVariations.map((v) => v.id));
    o.siteKits.forEach((k, i) => {
      if (!k.pages.some((p) => p.key === k.home)) problem(`names the Home page "${k.home}", which the kit lacks`, ['siteKits', i, 'home']);
      if (k.variation !== undefined && !variations.has(k.variation))
        problem(`names the style variation "${k.variation}", which the release lacks`, ['siteKits', i, 'variation']);
    });
    const pictures = (list: 'covers' | 'renders', what: string) => {
      const seen = new Set<string>();
      (o[list] ?? []).forEach((c, i) => {
        const k = kits.get(c.kit);
        if (!k) problem(`is a ${what} of the kit "${c.kit}", which the release lacks`, [list, i, 'kit']);
        else if (!k.pages.some((p) => p.key === c.page))
          problem(`is a ${what} of the page "${c.page}", which the kit lacks`, [list, i, 'page']);
        // A picture in another style than the kit's own names one the release has; the kit's own names none.
        const variation = c.variation;
        if (variation !== undefined && !variations.has(variation))
          problem(`is drawn in the style variation "${variation}", which the release lacks`, [list, i, 'variation']);
        else if (variation !== undefined && variation === k?.variation)
          problem(`names its kit's own style variation "${variation}", which its own covers leave out`, [list, i, 'variation']);
        const at = `${c.kit}/${variation ?? ''}/${c.page}/${c.viewport}`;
        if (seen.has(at))
          problem(`is a second ${c.viewport} ${what} of that page${variation === undefined ? '' : ' in that style'}`, [list, i]);
        seen.add(at);
      });
      return seen;
    };
    const covered = pictures('covers', 'cover');
    pictures('renders', 'render');
    o.renders?.forEach((r, i) => {
      const width = CATALOGUE_PICTURE_LIMITS.renderWidth[r.viewport];
      if (r.width !== width) problem(`is ${r.width} pixels wide; a ${r.viewport} render is ${width}`, ['renders', i, 'width']);
    });
    // A kit drawn in another style is drawn whole in it: every page on both screens, as the loader asks of a pack, so a
    // picker that shows the style has a picture of each page to show (#5133).
    const styled = new Map<string, Set<string>>();
    for (const c of o.covers)
      if (c.variation !== undefined && variations.has(c.variation) && kits.has(c.kit) && c.variation !== kits.get(c.kit)!.variation)
        styled.set(c.kit, (styled.get(c.kit) ?? new Set()).add(c.variation));
    for (const [kitId, styles] of styled)
      for (const style of styles)
        for (const p of kits.get(kitId)!.pages)
          for (const viewport of ['desktop', 'phone'] as const)
            if (!covered.has(`${kitId}/${style}/${p.key}/${viewport}`))
              problem(
                `has covers of the kit "${kitId}" in the style variation "${style}", but none of its page "${p.key}" on a ${viewport} screen`,
                ['covers']
              );
  });

const release = z.strictObject({
  version: VERSION,
  archive: z.strictObject(file),
  digest: SHA256,
  publishedAt: instant,
  status: z.enum(['listed', 'archived']),
  compatibility: z.strictObject({
    format: z.number().int().positive(),
    schemaVersion: z.number().int().positive(),
    app: z
      .strictObject({ min: VERSION, below: VERSION.optional() })
      .refine((a) => a.below === undefined || comparePackVersions(a.min, a.below) < 0, 'ends before it starts')
  }),
  offers
});

/** The kits any release of a theme offers. */
const kitsOf = (releases: readonly { offers: { siteKits: readonly { id: string }[] } }[]) =>
  new Set(releases.flatMap((r) => r.offers.siteKits.map((k) => k.id)));

const theme = z
  .strictObject({
    id: z.string().regex(PACK_ID_RE),
    name,
    description: text(600),
    author: name,
    license: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/),
    tags,
    releases: z.array(release).min(1).max(500),
    firstPublishedAt: instant.optional(),
    rating: z.number().finite().min(0).max(10).optional(),
    kitDebuts: z
      .array(z.strictObject({ kit: CONTENT_ID, firstPublishedAt: instant }))
      .max(1000)
      .optional()
  })
  .superRefine((t, ctx) => {
    if (!t.kitDebuts) return;
    if (!unique(t.kitDebuts, (d) => d.kit)) ctx.addIssue({ code: 'custom', message: 'dates a site kit twice', path: ['kitDebuts'] });
    const kits = kitsOf(t.releases);
    t.kitDebuts.forEach((d, i) => {
      if (!kits.has(d.kit))
        ctx.addIssue({ code: 'custom', message: `dates the kit "${d.kit}", which no release offers`, path: ['kitDebuts', i, 'kit'] });
    });
  });

const indexSchema = z
  .strictObject({
    format: z.literal(CATALOGUE_INDEX_FORMAT),
    sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    issuedAt: instant,
    expiresAt: instant,
    revoked: z
      .array(z.strictObject({ theme: z.string().regex(PACK_ID_RE), version: VERSION, digest: SHA256, reason: text(400).min(1) }))
      .max(10000),
    themes: z.array(theme).max(1000),
    featured: z
      .array(z.strictObject({ theme: z.string().regex(PACK_ID_RE), kit: CONTENT_ID }))
      .max(1000)
      .optional()
  })
  .refine((i) => Date.parse(i.expiresAt) > Date.parse(i.issuedAt), { message: 'expires before it is issued', path: ['expiresAt'] })
  .refine((i) => unique(i.themes, (t) => t.id), { message: 'names a theme twice', path: ['themes'] })
  .superRefine((i, ctx) => {
    if (!i.featured) return;
    const problem = (message: string, path: (string | number)[]) => ctx.addIssue({ code: 'custom', message, path });
    if (!unique(i.featured, (f) => `${f.theme}/${f.kit}`)) problem('features a design twice', ['featured']);
    const themes = new Map(i.themes.map((t) => [t.id, t]));
    i.featured.forEach((f, n) => {
      const t = themes.get(f.theme);
      if (!t) problem(`features the theme "${f.theme}", which the index lacks`, ['featured', n, 'theme']);
      else if (!kitsOf(t.releases).has(f.kit))
        problem(`features the kit "${f.kit}", which no release of ${f.theme} offers`, ['featured', n, 'kit']);
    });
  });

const refuse = (code: CatalogueRefusalCode, reason: string): CatalogueRefusal => ({ ok: false, code, reason });
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const releaseKey = (theme: string, version: string) => `${theme}@${version}`;

/**
 * Every release the index names (its themes' releases and its revocations) by `theme@version`, with its manifest
 * digest; or why it can't be one list: one release named with two digests, or one digest named for two releases.
 */
function namedReleases(index: CatalogueIndex): Map<string, string> | CatalogueRefusal {
  const byName = new Map<string, string>();
  const byDigest = new Map<string, string>();
  const named = [
    ...index.themes.flatMap((t) => t.releases.map((r) => ({ theme: t.id, version: r.version, digest: r.digest, listed: true }))),
    ...index.revoked.map((r) => ({ ...r, listed: false }))
  ];
  const listed = new Set<string>();
  for (const { theme, version, digest, listed: inThemes } of named) {
    const key = releaseKey(theme, version);
    const had = byName.get(key);
    if (had !== undefined && had !== digest)
      return refuse('conflicting-release', `The theme catalog index names two different releases as ${theme} ${version}.`);
    const owner = byDigest.get(digest);
    if (owner !== undefined && owner !== key)
      return refuse(
        'conflicting-release',
        `The theme catalog index names one release as both ${owner.replace('@', ' ')} and ${theme} ${version}.`
      );
    if (inThemes) {
      if (listed.has(key)) return refuse('malformed', `The theme catalog index lists ${theme} ${version} twice.`);
      listed.add(key);
    }
    byName.set(key, digest);
    byDigest.set(digest, key);
  }
  return byName;
}

/**
 * Read an index's payload: its exact bytes, as canonical JSON within the limits, in this app's format, with the shape
 * the format sets out and one manifest digest for each release it names. It trusts nothing by itself: only
 * verifyCatalogueIndex, which checks the signature over these bytes first, says whether an index may be used.
 */
export function parseCatalogueIndex(payload: Uint8Array): { ok: true; index: CatalogueIndex } | CatalogueRefusal {
  const shape = jsonShapeProblem(payload, CATALOGUE_INDEX_LIMITS);
  if (shape) return refuse('malformed', `The theme catalog index ${shape}`);
  const json = readCanonicalJson(payload, CATALOGUE_INDEX_LIMITS.bytes);
  if (json === null) return refuse('malformed', 'The theme catalog index is not canonical JSON, as signCatalogueIndex writes it.');
  if (json && typeof json === 'object' && 'format' in json && typeof json.format === 'number' && json.format !== CATALOGUE_INDEX_FORMAT)
    return refuse(
      'format',
      `The theme catalog index is in format ${String(json.format)}; this app reads format ${CATALOGUE_INDEX_FORMAT}.`
    );
  const parsed = indexSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return refuse('malformed', `The theme catalog index is malformed at ${issue.path.join('.') || 'the top level'}: ${issue.message}`);
  }
  const index = parsed.data as CatalogueIndex;
  const named = namedReleases(index);
  return named instanceof Map ? { ok: true, index } : named;
}

/** The signed file's three parts, each a string: anything else in it is refused. */
const envelopeSchema = z.strictObject({ keyId: z.string().regex(KEY_ID), signature: z.string().max(200), payload: z.string() });

/** The bytes a base64 string holds, or null unless it is exactly the padded base64 those bytes encode to. */
function base64Bytes(text: string): Buffer | null {
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}

/**
 * Why `index` (its payload's digest, and the releases it names) can't follow the indexes accepted before (`seen`): it
 * is older than the highest, a different index with that sequence, names a release with another digest or a digest
 * for another release than an earlier index did, or leaves out a revocation an earlier one made.
 */
function historyProblem(
  index: CatalogueIndex,
  digest: string,
  named: Map<string, string>,
  seen: CatalogueIndexSeen
): CatalogueRefusal | null {
  if (index.sequence < seen.sequence)
    return refuse(
      'older',
      `The theme catalog index is number ${index.sequence}, older than number ${seen.sequence}, which this app already has.`
    );
  if (index.sequence === seen.sequence && digest !== seen.digest)
    return refuse(
      'sequence-reused',
      `The theme catalog index is a different index with the number ${index.sequence} of one this app already has.`
    );
  const owners = new Map(Object.entries(seen.releases).map(([key, d]) => [d, key]));
  for (const [key, d] of named) {
    if (Object.hasOwn(seen.releases, key) && seen.releases[key] !== d)
      return refuse(
        'conflicting-release',
        `The theme catalog index names ${key.replace('@', ' ')} as a different release from the one an earlier index named.`
      );
    const owner = owners.get(d);
    if (owner !== undefined && owner !== key)
      return refuse(
        'conflicting-release',
        `The theme catalog index names ${key.replace('@', ' ')} as the release an earlier index named ${owner.replace('@', ' ')}.`
      );
  }
  const revoked = new Set(index.revoked.map((r) => r.digest));
  const dropped = seen.revoked.find((d) => !revoked.has(d));
  if (dropped === undefined) return null;
  const was = owners.get(dropped);
  return refuse(
    'dropped-revocation',
    `The theme catalog index no longer revokes ${was ? was.replace('@', ' ') : `the release ${dropped.slice(0, 12)}`}, which an earlier index revoked.`
  );
}

export interface VerifyCatalogueOptions {
  /** What the app remembers of the indexes it accepted before (VerifiedCatalogueIndex.seen); null for the first. */
  seen: CatalogueIndexSeen | null;
  /** The time to judge expiry by. */
  now: Date;
  /** The catalogue keys a signature may be made with, by key ID, as PEM: the ones this run trusts unless given. */
  keys?: Readonly<Record<string, string>>;
}

/**
 * Check a fetched index file and say whether the app may accept it: signed over its payload's exact bytes by a
 * trusted catalogue key, well formed (parseCatalogueIndex), and consistent with every index accepted before (`seen`):
 * not older than the highest sequence, not a different payload at that sequence, no release named with another
 * digest, and every earlier revocation still made. An accepted index that has expired is refused only for discovery
 * and installs (`discovery`): its revocations apply all the same. Each refusal gives its reason in words a person reads.
 */
export function verifyCatalogueIndex(
  file: Uint8Array,
  { seen, now, keys = trustedCatalogueKeys() }: VerifyCatalogueOptions
): VerifiedCatalogueIndex | CatalogueRefusal {
  if (file.length > CATALOGUE_INDEX_LIMITS.bytes)
    return refuse('unreadable', `The theme catalog index is larger than ${CATALOGUE_INDEX_LIMITS.bytes / 1024 / 1024} MB.`);
  // Its three members take one brace, three colons and two commas: a member named twice goes past them.
  const shape = jsonShapeProblem(file, { depth: 1, marks: 6 });
  let envelope: SignedCatalogueIndex;
  try {
    if (shape) throw new Error(shape);
    const parsed = envelopeSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file)));
    if (!parsed.success) throw new Error('malformed');
    envelope = parsed.data;
  } catch {
    return refuse(
      'unreadable',
      'The theme catalog index is not a signed index: it should be one object of its key ID, signature and payload.'
    );
  }
  const pem = Object.hasOwn(keys, envelope.keyId) ? keys[envelope.keyId] : undefined;
  const key = pem === undefined ? null : ed25519Public(pem);
  if (!key)
    return refuse(
      'untrusted-key',
      `The theme catalog index is signed with the key "${envelope.keyId}", which this version of SiteOrigin Builder does not trust for the catalog.`
    );
  const signature = base64Bytes(envelope.signature);
  const payload = base64Bytes(envelope.payload);
  if (!signature || signature.length !== 64 || !payload)
    return refuse('unreadable', 'The theme catalog index is not a signed index: its signature or payload is not base64.');
  let good = false;
  try {
    good = cryptoVerify(null, payload, key, signature);
  } catch {
    good = false;
  }
  if (!good)
    return refuse(
      'bad-signature',
      'The theme catalog index does not match its signature. It is damaged or was changed after it was signed.'
    );

  const parsed = parseCatalogueIndex(payload);
  if (!parsed.ok) return parsed;
  const { index } = parsed;
  const digest = sha256(payload);
  const named = namedReleases(index) as Map<string, string>;
  const history = seen ? historyProblem(index, digest, named, seen) : null;
  if (history) return history;
  const problem = discoveryProblem(index, now);
  return {
    ok: true,
    index,
    keyId: envelope.keyId,
    digest,
    seen: {
      sequence: index.sequence,
      digest,
      releases: { ...seen?.releases, ...Object.fromEntries(named) },
      revoked: [...new Set([...(seen?.revoked ?? []), ...index.revoked.map((r) => r.digest)])]
    },
    discovery: problem ? { ok: false, reason: problem } : { ok: true }
  };
}

/**
 * Sign an index with a catalogue key (an Ed25519 private key, PEM): the file to publish. The index is written as
 * canonical JSON and checked as the app will read it first, so one the app would refuse is never signed: it throws the
 * reason. `seen` is what the indexes published before add up to (VerifiedCatalogueIndex.seen of the one published
 * last); given, the index is also held to them, so it can't be one the apps that accepted those would refuse.
 */
export function signCatalogueIndex(
  index: CatalogueIndex,
  privateKeyPem: string,
  keyId: string,
  seen: CatalogueIndexSeen | null = null
): string {
  if (!KEY_ID.test(keyId)) throw new Error(`"${keyId}" is not a catalog key ID: lower-case letters, digits, dots, dashes and underscores.`);
  const payload = Buffer.from(canonicalJson(index), 'utf8');
  const parsed = parseCatalogueIndex(payload);
  if (!parsed.ok) throw new Error(parsed.reason);
  const history = seen ? historyProblem(parsed.index, sha256(payload), namedReleases(parsed.index) as Map<string, string>, seen) : null;
  if (history) throw new Error(history.reason);
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The catalog key is not an Ed25519 key.');
  const signature = cryptoSign(null, payload, key).toString('base64');
  const file = JSON.stringify({ keyId, signature, payload: payload.toString('base64') } satisfies SignedCatalogueIndex, null, '\t') + '\n';
  if (Buffer.byteLength(file) > CATALOGUE_INDEX_LIMITS.bytes)
    throw new Error(
      `The theme catalog index is too large to sign: the app reads at most ${CATALOGUE_INDEX_LIMITS.bytes / 1024 / 1024} MB.`
    );
  return file;
}
