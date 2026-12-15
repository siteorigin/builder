/**
 * The production theme catalogue mirrored into a folder, for a design capture's fixture launch: the index SiteOrigin
 * publishes, re-signed with a key of the fixture's own, and every picture it or a release's previews file lists, so the
 * gallery and the preview are captured with the covers people see rather than drawn stand-ins. Each release is written
 * with its pictures in a previews file (#5877), however production lists them. Launch with SITEORIGIN_CATALOGUE_FIXTURE naming the
 * folder. Only this writer touches the network, never the app's launch, which reads the folder alone.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/mirror-catalogue.ts <dir> [--themes] [--grow <n>] [--cache <dir>]
 *
 * `--themes` adds stand-in themes derived from the first theme's style variations (each a theme of its own, its kits
 * renamed and drawn by the covers of one of those styles; one offers another style with no covers in it, so a style
 * shown by its colours and fonts alone can be captured too), so a catalogue of several themes can be captured before
 * there is one. `--grow <n>` copies its themes under other names until it holds n, for the size the catalogue is planned to
 * reach. `--cache` keeps the pictures between runs. Prints the folder and what it holds as JSON.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CatalogueIndex, CatalogueTheme } from '@catalogue/catalogue-index';
import type { SiteType } from '@catalogue/content';
import { readCataloguePreviews, signCatalogueIndex, splitCataloguePreviews } from '../../../src/main/packs/catalogue-index';
import { newPackKeyPair } from '../../../src/main/packs/signing';
import {
  CATALOGUE_INDEX_FILE,
  FIXTURE_IMAGES_DIR,
  FIXTURE_KEY_FILE,
  FIXTURE_KEY_ID,
  PRODUCTION_CATALOGUE_BASE_URL
} from '../../../src/main/packs/theme-catalogue-source';

type Release = CatalogueTheme['releases'][number];
type Picture = NonNullable<Release['offers']['covers']>[number];

/** The stand-in themes `--themes` adds: each the first theme's kits, renamed, in one of its styles. */
const STAND_INS: Array<{
  id: string;
  name: string;
  style: string;
  description: string;
  tags: string[];
  daysAgo: number;
  /** Other styles of the first theme it offers by their colours alone, with no covers in them. */
  bare?: string[];
  kits: Array<{ name: string; siteTypes: SiteType[]; description: string }>;
}> = [
  {
    id: 'harbour',
    name: 'Harbour',
    style: 'harbour',
    description: 'Cool blues and generous space, for practices, clinics and consultancies.',
    tags: ['consulting', 'clinic', 'professional'],
    daysAgo: 2,
    kits: [
      { name: 'Practice', siteTypes: ['business'], description: 'A professional practice: services, the team, and a way to book.' },
      {
        name: 'Atelier',
        siteTypes: ['portfolio'],
        description: 'A portfolio of projects with a page for each and the process behind them.'
      },
      { name: 'Field Notes', siteTypes: ['publication'], description: 'A writing-led site: articles first, with About and Contact pages.' }
    ]
  },
  {
    id: 'terracotta',
    name: 'Terracotta',
    style: 'terracotta',
    description: 'Warm earth tones and serif headings, for makers, cafés and hospitality.',
    tags: ['cafe', 'restaurant', 'makers', 'warm'],
    daysAgo: 20,
    kits: [
      {
        name: 'Café',
        siteTypes: ['hospitality'],
        description: 'A café or small restaurant: the menu, opening hours and where to find you.'
      },
      { name: 'Maker', siteTypes: ['shop', 'portfolio'], description: 'A maker’s studio: the work, the story, and how to order.' },
      { name: 'Kitchen Notes', siteTypes: ['publication', 'personal'], description: 'Recipes and stories, latest first.' }
    ]
  },
  {
    id: 'nocturne',
    name: 'Nocturne',
    style: 'night',
    description: 'A dark, quiet theme for photographers, galleries and evening venues.',
    tags: ['dark', 'photography', 'gallery', 'music'],
    daysAgo: 45,
    kits: [
      { name: 'Venue', siteTypes: ['hospitality', 'community'], description: 'An evening venue: what’s on, the space, and bookings.' },
      { name: 'Gallery', siteTypes: ['portfolio'], description: 'A photographer’s gallery with projects and a contact page.' },
      { name: 'Liner Notes', siteTypes: ['publication'], description: 'A music and culture journal.' }
    ]
  },
  {
    id: 'ledger',
    name: 'Ledger',
    style: 'mono',
    description: 'Black, white and nothing extra, for agencies, product teams and résumés.',
    tags: ['minimal', 'agency', 'product', 'resume'],
    daysAgo: 70,
    bare: ['harbour'],
    kits: [
      { name: 'Agency', siteTypes: ['business'], description: 'An agency: services, selected work and the people behind it.' },
      { name: 'Résumé', siteTypes: ['personal'], description: 'A one-person site: a short bio, experience and contact.' },
      { name: 'Changelog', siteTypes: ['product', 'publication'], description: 'A product’s news and release notes.' }
    ]
  }
];

const DAY = 24 * 60 * 60 * 1000;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

async function fetchBytes(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The release with every picture it has listed in it, those its previews file lists included. */
async function whole(theme: string, release: Release): Promise<Release> {
  const { previews, ...offers } = release.offers;
  if (!previews) return release;
  const read = readCataloguePreviews(await fetchBytes(previews.url), theme, release);
  if (!read.ok) throw new Error(`${previews.url}: ${read.reason}`);
  const { covers, renders } = read.previews;
  return { ...release, offers: { ...offers, covers, ...(renders ? { renders } : {}) } };
}

/** Every picture a release lists, each smaller size the gallery and the preview ask for included. */
const picturesOf = (r: Release): Array<{ sha256: string; url: string }> =>
  [...(r.offers.covers ?? []), ...(r.offers.renders ?? [])].flatMap((p: Picture) => [p, ...(p.sizes ?? [])]);

/** A stand-in theme from `base`'s newest release: its kits renamed, each drawn by its covers in style `style`. */
function standIn(base: CatalogueTheme, spec: (typeof STAND_INS)[number], now: Date): CatalogueTheme | null {
  const release = base.releases[0];
  const offers = release.offers;
  const kits = offers.siteKits.slice(0, spec.kits.length).map((k, i) => ({
    ...k,
    id: `${spec.id}-${k.id}`,
    name: spec.kits[i].name,
    description: spec.kits[i].description,
    siteTypes: spec.kits[i].siteTypes,
    tags: [...spec.tags],
    variation: undefined
  }));
  const ids = new Map(offers.siteKits.map((k, i) => [k.id, kits[i]?.id]));
  // The style's covers become each kit's own; any other style it offers has none.
  const covers = (offers.covers ?? []).flatMap((c) => {
    const kit = ids.get(c.kit);
    return kit && c.variation === spec.style ? [{ ...c, kit, variation: undefined }] : [];
  });
  if (!covers.some((c) => c.variation === undefined)) return null;
  const at = iso(new Date(now.getTime() - spec.daysAgo * DAY));
  return {
    ...base,
    id: spec.id,
    name: spec.name,
    description: spec.description,
    tags: [...spec.tags],
    firstPublishedAt: at,
    kitDebuts: kits.map((k) => ({ kit: k.id, firstPublishedAt: at })),
    releases: [
      {
        ...release,
        archive: { ...release.archive, url: release.archive.url.replace(base.id, spec.id) },
        digest: sha256(Buffer.from(`${spec.id}@${release.version}`)),
        publishedAt: at,
        offers: {
          ...offers,
          siteKits: kits.map((k) =>
            Object.fromEntries(Object.entries(k).filter(([, v]) => v !== undefined))
          ) as unknown as typeof offers.siteKits,
          defaultKit: kits[0].id,
          styleVariations: (offers.styleVariations ?? []).filter((v) => spec.bare?.includes(v.id)),
          covers: covers.map((c) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined))) as unknown as Picture[],
          renders: undefined
        }
      }
    ]
  };
}

/** Names for the copies `--grow` adds, so a catalogue of fifty reads like one. */
const GROWN_NAMES = [
  'Alcove',
  'Bellwether',
  'Cobalt',
  'Dovetail',
  'Eyrie',
  'Fathom',
  'Gable',
  'Hearth',
  'Inkwell',
  'Jetty',
  'Kestrel',
  'Lantern',
  'Marrow',
  'Northlight',
  'Orchard',
  'Parapet',
  'Quarry',
  'Rafter',
  'Saltmarsh',
  'Thistle',
  'Umber',
  'Vellum',
  'Wicket',
  'Yarrow',
  'Zephyr',
  'Anvil',
  'Bracken',
  'Cairn',
  'Driftwood',
  'Ember',
  'Fernway',
  'Granary',
  'Harbinger',
  'Ironbark',
  'Juniper',
  'Keystone',
  'Linden',
  'Millpond',
  'Nettle',
  'Oakum',
  'Pennant',
  'Quayside'
];

/**
 * The catalogue grown to `count` themes, for capturing the gallery at the size it is planned to reach: copies of its
 * own themes, in turn, each under a name of its own and dated a little further back, their kits and pictures as they are.
 */
function grown(themes: CatalogueTheme[], count: number, now: Date): CatalogueTheme[] {
  if (!Number.isInteger(count) || count <= themes.length) return themes;
  const extra = Array.from({ length: count - themes.length }, (_, i): CatalogueTheme => {
    const base = themes[i % themes.length];
    const name = GROWN_NAMES[i % GROWN_NAMES.length];
    const id = `${name.toLowerCase()}-${i}`;
    const at = iso(new Date(now.getTime() - (10 + i * 9) * DAY));
    return {
      ...base,
      id,
      name,
      firstPublishedAt: at,
      kitDebuts: base.releases[0].offers.siteKits.map((k) => ({ kit: k.id, firstPublishedAt: at })),
      releases: base.releases.slice(0, 1).map((r) => ({
        ...r,
        archive: { ...r.archive, url: r.archive.url.replace(base.id, id) },
        digest: sha256(Buffer.from(`${id}@${r.version}`)),
        publishedAt: at
      }))
    };
  });
  return [...themes, ...extra];
}

async function main() {
  const args = process.argv.slice(2);
  const out = args.find((a) => !a.startsWith('--') && !['--cache', '--grow'].includes(args[args.indexOf(a) - 1]));
  if (!out) throw new Error('Name the folder to write the catalogue into.');
  const cacheAt = args.indexOf('--cache');
  const cache = cacheAt >= 0 ? resolve(args[cacheAt + 1]) : null;
  const dir = resolve(out);
  if (!PRODUCTION_CATALOGUE_BASE_URL) throw new Error('There is no production catalogue to mirror.');

  const signed = JSON.parse((await fetchBytes(new URL(CATALOGUE_INDEX_FILE, PRODUCTION_CATALOGUE_BASE_URL).href)).toString('utf8'));
  const index = JSON.parse(Buffer.from(signed.payload, 'base64').toString('utf8')) as CatalogueIndex;
  const now = new Date();
  for (const t of index.themes) t.releases = await Promise.all(t.releases.map((r) => whole(t.id, r)));
  if (args.includes('--themes') && index.themes[0]) {
    const extra = STAND_INS.map((s) => standIn(index.themes[0], s, now)).filter((t): t is CatalogueTheme => !!t);
    index.themes = [...index.themes, ...extra];
  }
  const growAt = args.indexOf('--grow');
  if (growAt >= 0) index.themes = grown(index.themes, Number(args[growAt + 1]), now);
  // Good for a month from now, whenever the production index was issued.
  index.issuedAt = iso(new Date(now.getTime() - DAY / 24));
  index.expiresAt = iso(new Date(now.getTime() + 30 * DAY));

  mkdirSync(join(dir, FIXTURE_IMAGES_DIR), { recursive: true });
  if (cache) mkdirSync(cache, { recursive: true });
  const wanted = new Map<string, string>();
  for (const t of index.themes) for (const r of t.releases) for (const p of picturesOf(r)) wanted.set(p.sha256, p.url);
  let fetched = 0;
  const queue = [...wanted];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [sha, url] = next;
        const target = join(dir, FIXTURE_IMAGES_DIR, sha);
        if (existsSync(target)) continue;
        const kept = cache ? join(cache, sha) : null;
        let bytes: Buffer | null = kept && existsSync(kept) ? readFileSync(kept) : null;
        if (!bytes || sha256(bytes) !== sha) {
          const got: Buffer = await fetchBytes(url);
          fetched++;
          if (sha256(got) !== sha) throw new Error(`${url} did not match its digest`);
          if (kept) writeFileSync(kept, got);
          bytes = got;
        }
        writeFileSync(target, bytes);
      }
    })
  );

  for (const t of index.themes)
    t.releases = t.releases.map((r) => {
      const split = splitCataloguePreviews(t.id, r, (sha) => new URL(`previews/${sha}.json`, PRODUCTION_CATALOGUE_BASE_URL!).href);
      writeFileSync(join(dir, FIXTURE_IMAGES_DIR, split.release.offers.previews!.sha256), split.file);
      return split.release;
    });
  const keys = newPackKeyPair();
  writeFileSync(join(dir, CATALOGUE_INDEX_FILE), signCatalogueIndex(index, keys.privateKey, FIXTURE_KEY_ID));
  writeFileSync(join(dir, FIXTURE_KEY_FILE), keys.publicKey);
  console.log(
    JSON.stringify({
      dir,
      themes: index.themes.length,
      kits: index.themes.reduce((sum, t) => sum + t.releases[0].offers.siteKits.length, 0),
      pictures: wanted.size,
      fetched
    })
  );
}

await main();
