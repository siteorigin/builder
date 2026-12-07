/**
 * A backup of a whole WordPress network (multisite, #3710), as both backup formats list its sites: each by its blog ID,
 * with its own tables (`<prefix><id>_posts`, the first site's under the network's base prefix) and its own uploads,
 * while the network's users are shared. Import offers the sites by name and address, and reads the one chosen as a
 * backup of that site alone would be read. A network's whole database dump lists them in its `<base>blogs` (#4438).
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import type { ImportSite } from '@shared/api';
import { decodeEntities } from '@shared/html-entities';
import type { DumpNetwork } from './source';

/** The longest name and address a site is offered by. */
const MAX_NAME = 200;
const MAX_ADDRESS = 2048;
/** The longest table prefix, database name and file stamp a network's dump is read again by (#4438). */
const MAX_DUMP_NAME = 256;

/** A blog ID as a backup gives one, a number or its digits, as its digits (`007` is `7`); null for anything else. */
export function blogId(v: unknown): string | null {
  const text = typeof v === 'number' ? (Number.isSafeInteger(v) ? String(v) : '') : typeof v === 'string' ? v.trim() : '';
  if (!/^\d{1,18}$/.test(text)) return null;
  const id = text.replace(/^0+(?=\d)/, '');
  return id === '0' ? null : id;
}

/**
 * The prefix of the tables of site `id` of a network whose base prefix is `base`, as WordPress names them
 * (`wpdb::get_blog_prefix`): the base prefix for the first site, `<base><id>_` for every other. All-in-One WP Migration
 * writes them so too, with its own base prefix.
 */
export const blogPrefix = (base: string, id: string) => (id === '1' ? base : `${base}${id}_`);

/** An http(s) address, without anything but its scheme, host, port and path, nor a slash at its end (as WordPress keeps one), or undefined. */
export function siteAddress(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > MAX_ADDRESS || !v.trim()) return undefined;
  try {
    const url = new URL(v.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    const address = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    return address.length <= MAX_ADDRESS ? address : undefined;
  } catch {
    return undefined;
  }
}

/** A site's name as the site shows it: WordPress keeps it with its entities, so `&amp;` reads as `&`. */
function siteName(v: unknown): string {
  if (typeof v !== 'string') return '';
  return [
    ...decodeEntities(v.slice(0, MAX_NAME * 4), true)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ]
    .slice(0, MAX_NAME)
    .join('')
    .trim();
}

/** Site `id` as Import offers it: by `name` and its first address that is one, the network's main site marked. */
export function offeredSite(id: string, name: unknown, addresses: unknown[], main: boolean): ImportSite {
  const address = addresses.map(siteAddress).find((a) => a !== undefined) ?? '';
  return { id, name: siteName(name), address, ...(main ? { main: true as const } : {}) };
}

/** Whether `v` is a list of sites as a reader offers them, of at most `max`: what the main process takes from it. */
export function isOfferedSites(v: unknown, max: number): v is ImportSite[] {
  if (!Array.isArray(v) || !v.length || v.length > max) return false;
  const ids = new Set<string>();
  for (const s of v as unknown[]) {
    if (!s || typeof s !== 'object') return false;
    const { id, name, address, main } = s as Record<string, unknown>;
    // An address only as siteAddress gives one: nothing more of it than its scheme, host, port and path.
    if (
      typeof id !== 'string' ||
      blogId(id) !== id ||
      ids.has(id) ||
      typeof name !== 'string' ||
      name.length > MAX_NAME * 2 ||
      typeof address !== 'string' ||
      (address !== '' && siteAddress(address) !== address) ||
      (main !== undefined && main !== true)
    )
      return false;
    ids.add(id);
  }
  return true;
}

/**
 * Whether `v` is where a network's database dump keeps its tables, as the import reader says it (#4438): what the main
 * process takes from it to read the site chosen. Each part only as text of a usable length.
 */
export function isDumpNetwork(v: unknown): v is DumpNetwork {
  if (!v || typeof v !== 'object') return false;
  const { base, schema, stamp } = v as Record<string, unknown>;
  const name = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= MAX_DUMP_NAME;
  return name(base) && (schema === null || name(schema)) && name(stamp);
}
