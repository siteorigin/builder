/**
 * Theme licenses and the theme store. A bought theme comes with a license key, kept in `userData/theme-licenses.json`
 * (mode 0600, never the OS keychain), which updates and downloads of that theme are asked for with. Nothing checks a
 * key to let an installed theme work: a signed release installed from a file works offline, for good (no phone-home,
 * no DRM); the key only fetches releases.
 *
 * The store itself (a merchant of record taking payment, and SiteOrigin's entitlement service handing out signed
 * releases) is behind ThemeStore, so the editor's side is ready before the service is.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** One license the person added. */
export interface ThemeLicense {
  /** Names the license to the editor, which never sees the key itself. */
  id: string;
  /** As the store issued it; shown only as its last characters. */
  key: string;
  /** The theme it is for, once the store has said. */
  themeId?: string;
  addedAt: string;
}

interface LicenseFile {
  licenses: ThemeLicense[];
}

const FILE = 'theme-licenses.json';
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/;

async function read(userData: string): Promise<LicenseFile> {
  try {
    const raw = JSON.parse(await fs.readFile(join(userData, FILE), 'utf8')) as LicenseFile;
    return {
      licenses: Array.isArray(raw?.licenses)
        ? raw.licenses.filter(
            (l) => l && typeof l.key === 'string' && KEY_RE.test(l.key) && typeof l.id === 'string' && /^[0-9a-f]{16}$/.test(l.id)
          )
        : []
    };
  } catch {
    return { licenses: [] };
  }
}

/** Written whole, readable only by the person, as the API keys are. */
async function write(userData: string, data: LicenseFile): Promise<void> {
  await fs.mkdir(userData, { recursive: true });
  const tmp = join(userData, `${FILE}.${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(data, null, '\t') + '\n', { mode: 0o600 });
  await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, join(userData, FILE));
}

/** The licenses, each key shown by its last four characters only, named by an ID of its own. */
export async function listLicenses(userData: string): Promise<Array<{ id: string; hint: string; themeId?: string; addedAt: string }>> {
  return (await read(userData)).licenses.map((l) => ({
    id: l.id,
    hint: `…${l.key.slice(-4)}`,
    ...(l.themeId ? { themeId: l.themeId } : {}),
    addedAt: l.addedAt
  }));
}

export async function addLicense(userData: string, key: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const k = key.trim();
  if (!KEY_RE.test(k)) return { ok: false, message: 'That is not a license key. Copy the whole key from the email the theme came with.' };
  const data = await read(userData);
  if (data.licenses.some((l) => l.key === k)) return { ok: true };
  data.licenses.push({ id: randomBytes(8).toString('hex'), key: k, addedAt: new Date().toISOString() });
  await write(userData, data);
  return { ok: true };
}

/** Remove the license `id` names, as listLicenses gives it. */
export async function removeLicense(userData: string, id: string): Promise<void> {
  const data = await read(userData);
  const next = data.licenses.filter((l) => l.id !== id);
  if (next.length !== data.licenses.length) await write(userData, { licenses: next });
}

/** A theme the store sells or the person owns. */
export interface StoreTheme {
  id: string;
  name: string;
  description: string;
  version: string;
  /** Where to buy it, on SiteOrigin's site. */
  url: string;
  owned: boolean;
}

/** SiteOrigin's theme store, as the editor uses it. */
export interface ThemeStore {
  /** The themes on sale, and which the person's licenses own. */
  catalogue(keys: readonly string[]): Promise<{ ok: true; themes: StoreTheme[] } | { ok: false; message: string }>;
  /** Download the latest signed release of an owned theme to `dest` (a .sopack file). */
  download(themeId: string, key: string, dest: string): Promise<{ ok: true; version: string } | { ok: false; message: string }>;
}

/** The store until SiteOrigin's entitlement service is live: it says so, and themes are installed from files. */
export const OFFLINE_STORE: ThemeStore = {
  catalogue: async () => ({ ok: false, message: 'The SiteOrigin theme store isn’t open yet. Install a theme from its .sopack file.' }),
  download: async () => ({ ok: false, message: 'The SiteOrigin theme store isn’t open yet. Install a theme from its .sopack file.' })
};
