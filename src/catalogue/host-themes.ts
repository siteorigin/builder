/**
 * The theme releases a live session's host vouches for its sections with (#4995), as a guest's app stands to them.
 *
 * The host names, by theme ID, the exact release (version and manifest digest) each definition it vouches for comes
 * from (LiveProjectSnapshot.releases): its own theme's, and any theme's whose sections the project mixes in. A guest's
 * app puts back the code of a section only from a first-party release it has loaded, and only when the whole
 * definition's hash is the host's (engine/shipped-copy.ts withShippedCode), so a guest without that very release edits
 * those sections without their code: no copy editing of their words, no outlines. Each release the host names is, for
 * this app:
 * - had: a first-party release with that digest is loaded here, so nothing is missing;
 * - `missing`: no release of that theme is loaded, so the guest can be offered it from the theme catalogue;
 * - `update`: an older first-party release of it is installed, which the host's would replace as any update does;
 * - `clash`: another release of it is loaded that the host's cannot or should not replace, and why: a newer one (the
 *   guest's own projects may need it, and the installer refuses a downgrade), another copy of the same version, the
 *   release committed to this copy of SiteOrigin Builder, a development build, an unsigned copy someone chose, or a
 *   copy installed here that did not load.
 * A newer release never stands in for the host's: it is not the release the host vouches for.
 *
 * Pure, and free of Node, so the guest's main process, its editor and the install guard all read it alike.
 */
import type { PackRefusal } from '@shared/api';
import type { LiveProjectSnapshot, LiveThemeRelease } from '@shared/live/snapshot';
import { comparePackVersions, PACK_ID_RE, PACK_VERSION_RE, type ThemePack } from './pack';
import type { ThemeInstallResult } from './theme-catalogue';

const DIGEST_RE = /^[0-9a-f]{64}$/;
/** The longest version and name a release is taken with. */
const VERSION_MAX = 64;
const NAME_MAX = 120;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The releases a host named, as a guest takes them: each with a theme ID, a release version and a manifest digest, and
 * a name on one line (the ID when it has none). Anything else names nothing; undefined when nothing is left.
 */
export function readThemeReleases(value: unknown): Record<string, LiveThemeRelease> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, LiveThemeRelease> = {};
  for (const [id, release] of Object.entries(value)) {
    if (!PACK_ID_RE.test(id) || !isRecord(release)) continue;
    const { version, digest, name } = release;
    if (typeof version !== 'string' || version.length > VERSION_MAX || !PACK_VERSION_RE.test(version)) continue;
    if (typeof digest !== 'string' || !DIGEST_RE.test(digest) || typeof name !== 'string') continue;
    out[id] = { version, digest, name: name.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim() || id };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Why a release loaded here is not the host's, and the host's is not offered in its place. */
export type HostThemeClash = 'newer' | 'other-copy' | 'committed' | 'dev' | 'unsigned' | 'unloaded';

/** A release the host names that this app does not have loaded, and what can be done about it. */
export type HostThemeNeed = { id: string; name: string; version: string; digest: string } & (
  { kind: 'missing' } | { kind: 'update'; installed: string } | { kind: 'clash'; installed: string; clash: HostThemeClash }
);

/** What the classification reads of a loaded release: its name, when it has one, is this app's own for it. */
export type LoadedRelease = Pick<ThemePack, 'id' | 'version' | 'digest' | 'source' | 'firstParty'> & { name?: string };

/**
 * How the release `want` of theme `id`, as the host names it, stands to `pack`, this app's loaded release of that theme
 * (`unloaded`: a copy of it is installed here that did not load): null when it is that release.
 */
export function hostThemeNeed(id: string, want: LiveThemeRelease, pack: LoadedRelease | undefined, unloaded = false): HostThemeNeed | null {
  const base = { id, name: pack?.name || want.name || id, version: want.version, digest: want.digest };
  // A copy the person installed that did not load is still theirs, and would be replaced on disk.
  if (!pack) return unloaded ? { ...base, kind: 'clash', installed: '', clash: 'unloaded' } : { ...base, kind: 'missing' };
  // The very release, as the guest's own first-party copy: a checkout's committed release is byte for byte the signed
  // one published from it (#4981), so it is that release too. Its digest covers its version, so a host naming one
  // without the other names nothing this app has.
  if (pack.firstParty === true && pack.digest === want.digest && pack.version === want.version) return null;
  const installed = pack.version;
  if (pack.source === 'dev') return { ...base, kind: 'clash', installed, clash: 'dev' };
  // The app's own release of the theme is used in place of an installed one, whatever the catalogue has.
  if (pack.source !== 'user') return { ...base, kind: 'clash', installed, clash: 'committed' };
  // A copy the person installed from a file, unsigned: theirs to replace, never this offer's.
  if (pack.firstParty !== true) return { ...base, kind: 'clash', installed, clash: 'unsigned' };
  const order = comparePackVersions(installed, want.version);
  if (order < 0) return { ...base, kind: 'update', installed };
  return { ...base, kind: 'clash', installed, clash: order > 0 ? 'newer' : 'other-copy' };
}

/**
 * The releases the host names in `live` for a theme one of the definitions it vouches for (`shipped`) comes from, by
 * theme ID: a name with no section of its own behind it asks the guest for nothing.
 */
export function vouchedReleases(
  live: Pick<LiveProjectSnapshot, 'releases' | 'shipped'> & { state: Pick<LiveProjectSnapshot['state'], 'components'> }
): Record<string, LiveThemeRelease> {
  const out: Record<string, LiveThemeRelease> = {};
  const releases = live.releases;
  if (!releases || !live.shipped) return out;
  for (const id of Object.keys(live.shipped)) {
    const pack = Object.hasOwn(live.state.components, id) ? live.state.components[id]?.provenance?.pack : undefined;
    if (typeof pack === 'string' && Object.hasOwn(releases, pack)) out[pack] = releases[pack];
  }
  return out;
}

/**
 * Whether a copy of theme `id` is installed here that did not load (`refused`, the loader's refusals): one refused for
 * that ID, or whatever is in the theme's own folder in `userDir`, where an install would put it in place. A development
 * folder is never an installed copy.
 */
export function installedUnloaded(refused: readonly PackRefusal[], userDir: string, id: string): boolean {
  const base = userDir.replace(/[\\/]+$/, '');
  const own = (dir: string) =>
    !!base && dir.length === base.length + 1 + id.length && dir.startsWith(base) && /[\\/]/.test(dir[base.length]) && dir.endsWith(id);
  return refused.some((r) => !r.dev && (r.packId === id || own(r.dir)));
}

/** The releases in `releases` (vouchedReleases) that this app does not have loaded (`find` looks one up by theme ID), by theme ID. */
export function hostThemeNeeds(
  releases: Readonly<Record<string, LiveThemeRelease>>,
  find: (id: string) => LoadedRelease | undefined,
  unloaded: (id: string) => boolean = () => false
): HostThemeNeed[] {
  const out: HostThemeNeed[] = [];
  for (const id of Object.keys(releases).sort()) {
    const need = hostThemeNeed(id, releases[id], find(id), unloaded(id));
    if (need) out.push(need);
  }
  return out;
}

/** What the release loaded here is, said in place of the host's that it clashes with. */
export function hostThemeClashText(need: Extract<HostThemeNeed, { kind: 'clash' }>): string {
  const { name, version, installed } = need;
  switch (need.clash) {
    case 'newer':
      return `This app has ${name} ${installed}, a newer release than the host’s ${version}.`;
    case 'other-copy':
      return `This app has another copy of ${name} ${installed}, not the one the host uses.`;
    case 'committed':
      return `This copy of SiteOrigin Builder comes with its own ${name} ${installed}, used in place of the host’s ${version}.`;
    case 'dev':
      return `A development build of ${name} ${installed} is loaded here in place of the host’s ${version}.`;
    case 'unsigned':
      return `This app has ${name} ${installed} from a file SiteOrigin didn’t sign, in place of the host’s ${version}.`;
    case 'unloaded':
      return `This app has a copy of ${name} installed that didn’t load, in place of the host’s ${version}.`;
  }
}

/**
 * What an install from the catalogue for a live session's guest (ThemeInstallRequest.guest) answers before it downloads
 * anything, given `loaded`, the release of the theme loaded now: done already when that is the very release; refused,
 * leaving it as it is, when it clashes; null when it may go ahead (none loaded, or an older first-party one it updates).
 * `unloaded`: a copy of the theme is installed that did not load, which the install would replace on disk.
 */
export function guestInstallAnswer(
  want: { theme: string; version: string; digest: string },
  loaded: (LoadedRelease & Pick<ThemePack, 'name'>) | undefined,
  unloaded = false
): ThemeInstallResult | null {
  const need = hostThemeNeed(want.theme, { version: want.version, digest: want.digest, name: want.theme }, loaded, unloaded);
  if (!need && loaded) return { ok: true, id: loaded.id, name: loaded.name, version: loaded.version, replaced: null };
  if (need?.kind === 'clash') return { ok: false, reason: 'clash', message: `${hostThemeClashText(need)} It was left as it is.` };
  return null;
}

/** One release, as an offer of it is declined and an install of it is named: its theme, version and digest. */
export const hostThemeKey = (need: Pick<HostThemeNeed, 'id' | 'version' | 'digest'>): string => `${need.id}@${need.version}#${need.digest}`;
