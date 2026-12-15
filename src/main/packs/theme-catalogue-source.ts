/**
 * Where a launch reads the theme catalogue index from (#4985): the production catalogue, another one a person names,
 * a test's fixture on disk, or nowhere, and why.
 *
 * - A launch a person makes, packaged or from the source (`npm run dev`, `npm start`) alike, fetches the production
 *   catalogue, or the one SITEORIGIN_CATALOGUE_URL names; `SITEORIGIN_CATALOGUE_URL=off` turns the catalogue off.
 * - An automated launch never touches the network: it reads only the signed fixture a test names with
 *   SITEORIGIN_CATALOGUE_FIXTURE, a folder holding the index file, the public key it was signed with, and the
 *   pictures it lists in FIXTURE_IMAGES_DIR.
 *
 * Whichever it is, the index is checked as any other: a catalogue someone else publishes is refused unless one of the
 * app's catalogue keys signed it, and only a test's fixture brings a key of its own.
 */
import { isAbsolute, resolve } from 'node:path';

/** The folder the production catalogue is published at: the theme catalogue's R2 bucket, on its own domain (#4978). */
export const PRODUCTION_CATALOGUE_BASE_URL: string | null = 'https://themes.siteorigin.com/';

/** The index's file name in a catalogue's folder, published and in a fixture alike. */
export const CATALOGUE_INDEX_FILE = 'index.json';

/** The public key (SubjectPublicKeyInfo PEM) a fixture's index was signed with, beside it in the fixture's folder. */
export const FIXTURE_KEY_FILE = 'catalog-key.pem';

/** The folder in a fixture's folder its pictures and previews files are read from, each named by its SHA-256 (catalogue-images.ts). */
export const FIXTURE_IMAGES_DIR = 'images';

/** The key ID a fixture's index is signed with. */
export const FIXTURE_KEY_ID = 'test-catalog';

/** The environment variables a launch's catalogue is named by. */
export const CATALOGUE_ENV = {
  /** A catalogue's https folder (its index is CATALOGUE_INDEX_FILE in it), `production`, or CATALOGUE_OFF. */
  url: 'SITEORIGIN_CATALOGUE_URL',
  /** An automated launch's fixture: a folder holding CATALOGUE_INDEX_FILE and FIXTURE_KEY_FILE. */
  fixture: 'SITEORIGIN_CATALOGUE_FIXTURE'
} as const;

/** The SITEORIGIN_CATALOGUE_URL value that turns the catalogue off for a launch a person makes. */
export const CATALOGUE_OFF = 'off';

export type ThemeCatalogueSource =
  /** Fetch the index from `url` over https, on the polite schedule. */
  | { kind: 'remote'; url: string }
  /** Read a test's signed fixture from `dir`, once, with the key beside it. */
  | { kind: 'fixture'; dir: string }
  /** No catalogue this launch, in words a person reads. */
  | { kind: 'off'; reason: string };

/** The index's address in the catalogue folder `base`, or why `base` is not one: an https address with nothing secret in it. */
export function catalogueIndexUrl(base: string): { ok: true; url: string } | { ok: false; reason: string } {
  // The address itself is never repeated: it could hold a password or a token.
  const bad = {
    ok: false as const,
    reason:
      'The theme catalog address is not one the app fetches: it must be an https:// address of a folder, with no user name, password, query or fragment.'
  };
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return bad;
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash) return bad;
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return { ok: true, url: new URL(CATALOGUE_INDEX_FILE, u).href };
}

/**
 * Where this launch reads the catalogue from. A launch a person makes reads the same catalogue whether it is packaged
 * or runs from the source, so a developer browses and installs what people will.
 */
export function themeCatalogueSource(
  env: Record<string, string | undefined>,
  launch: { automated: boolean; production?: string | null; cwd?: string }
): ThemeCatalogueSource {
  if (launch.automated) {
    const dir = env[CATALOGUE_ENV.fixture]?.trim();
    if (!dir) return { kind: 'off', reason: 'An automated launch reads the theme catalog only from a fixture its test names.' };
    return { kind: 'fixture', dir: isAbsolute(dir) ? dir : resolve(launch.cwd ?? process.cwd(), dir) };
  }
  const production = launch.production === undefined ? PRODUCTION_CATALOGUE_BASE_URL : launch.production;
  const named = env[CATALOGUE_ENV.url]?.trim();
  if (named?.toLowerCase() === CATALOGUE_OFF)
    return { kind: 'off', reason: `The theme catalog is turned off: ${CATALOGUE_ENV.url} is "${CATALOGUE_OFF}".` };
  if (!named || named === 'production') {
    if (!production) return { kind: 'off', reason: 'This version of SiteOrigin Studio has no theme catalog to fetch yet.' };
    const at = catalogueIndexUrl(production);
    return at.ok ? { kind: 'remote', url: at.url } : { kind: 'off', reason: at.reason };
  }
  const at = catalogueIndexUrl(named);
  return at.ok ? { kind: 'remote', url: at.url } : { kind: 'off', reason: at.reason };
}
