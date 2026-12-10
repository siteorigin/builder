/**
 * The production theme catalogue mirrored into a folder, for a design capture's fixture launch: the index SiteOrigin
 * publishes, re-signed with a key of the fixture's own, and every picture it lists, so the gallery and the preview are
 * captured with the covers people see rather than drawn stand-ins. Launch with SITEORIGIN_CATALOGUE_FIXTURE naming the
 * folder. Only this writer touches the network, never the app's launch, which reads the folder alone.
 *
 *   tsx --tsconfig tsconfig.node.json tests/e2e/fixtures/mirror-catalogue.ts <dir> [--themes] [--cache <dir>]
 *
 * `--themes` adds stand-in themes derived from the first theme's style variations (each a theme of its own, its kits
 * renamed and drawn by the covers of one of those styles; one offers another style with no covers in it, so a style
 * shown by its colours and fonts alone can be captured too), so a catalogue of several themes can be captured before
 * there is one. `--cache` keeps the pictures between runs. Prints the folder and what it holds as JSON.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CatalogueIndex, CatalogueTheme } from '@catalogue/catalogue-index';
import type { SiteType } from '@catalogue/content';
import { signCatalogueIndex } from '../../../src/main/packs/catalogue-index';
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

/** Every picture a release lists. */
const picturesOf = (r: Release): Picture[] => [...(r.offers.covers ?? []), ...(r.offers.renders ?? [])];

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

async function main() {
  const args = process.argv.slice(2);
  const out = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--cache');
  if (!out) throw new Error('Name the folder to write the catalogue into.');
  const cacheAt = args.indexOf('--cache');
  const cache = cacheAt >= 0 ? resolve(args[cacheAt + 1]) : null;
  const dir = resolve(out);
  if (!PRODUCTION_CATALOGUE_BASE_URL) throw new Error('There is no production catalogue to mirror.');

  const signed = JSON.parse((await fetchBytes(new URL(CATALOGUE_INDEX_FILE, PRODUCTION_CATALOGUE_BASE_URL).href)).toString('utf8'));
  const index = JSON.parse(Buffer.from(signed.payload, 'base64').toString('utf8')) as CatalogueIndex;
  const now = new Date();
  if (args.includes('--themes') && index.themes[0]) {
    const extra = STAND_INS.map((s) => standIn(index.themes[0], s, now)).filter((t): t is CatalogueTheme => !!t);
    index.themes = [...index.themes, ...extra];
  }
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
