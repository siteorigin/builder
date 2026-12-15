/**
 * A project's missing theme (#4993): a project made with a catalogue theme, opened on a computer that does not have it,
 * opens read-only (controller/opening.ts, ThemeUnavailableError). Its theme lock names the exact release it was made
 * with, so the theme catalogue can offer that release (or, once it is withdrawn or gone, the newest one the pin accepts:
 * releaseForPin), download it through the catalogue install (install-catalogue.ts), and the project reopens to edit
 * with no restart.
 *
 * So does a project whose theme is installed in a newer release than the one it adopted, when that one is not on this
 * computer (#5350): the release it adopted is downloaded beside the installed one when the catalogue offers it, and
 * otherwise the project may be updated to the installed release, which the author asks for, never one it is switched
 * to by opening it: that records the release in its theme lock as it reopens to edit.
 *
 * A checkout's committed release SiteOrigin signed (#5459) stands as an installed one does, except that it takes the
 * theme's ID from any other release (loader.ts resolvePacks): nothing downloaded would load there, so a project that
 * adopted an older release is offered only the update to the committed one.
 *
 * No Electron import: the main process passes the catalogue, the install and the reopening, so a test drives it.
 */
import { findTheme, themeLockEntry, themePinProblem, type ThemePack } from '@catalogue/index';
import { comparePackVersions, PACK_VERSION_RE } from '@catalogue/pack';
import type { MissingThemeInstallResult, MissingThemeOffer, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';
import type { ThemeCatalogue } from './theme-catalogue';
import { atomicWrite, readIfExists, safeJoin, toJson } from '../project/fsutil';

/** The project open now, as far as its missing theme goes. */
export interface MissingThemeProject {
  /** Its opening's workspace key. */
  opening: string;
  state: { site: { themeId: string }; themeLock?: { theme?: { id: string; version: string; digest?: string } } };
  readOnly: { themeMissing?: true } | null;
}

/**
 * The release a project's theme lock pins, when a release installed from the catalogue could meet it: a lock for the
 * site's theme that records the copy's digest (an installed release is only used with the exact copy a project
 * recorded, themePinProblem) and a release version. Null otherwise.
 */
export function downloadablePin(state: MissingThemeProject['state']): { theme: string; version: string; digest: string } | null {
  const theme = state.site.themeId;
  const lock = state.themeLock?.theme?.id === theme ? state.themeLock.theme : undefined;
  if (typeof lock?.digest !== 'string' || !/^[0-9a-f]{64}$/.test(lock.digest)) return null;
  if (typeof lock.version !== 'string' || !PACK_VERSION_RE.test(lock.version)) return null;
  return { theme, version: lock.version, digest: lock.digest };
}

/**
 * Whether a project open read-only for want of its theme can be offered a repair (`themeMissing`, #4993): its lock pins a
 * release the catalogue could bring, and no theme the app ships under that ID stands in the way of one, unless that is a
 * newer committed release SiteOrigin signed, which the project may be updated to (#5459).
 */
export function themeRepairable(state: MissingThemeProject['state']): boolean {
  if (!downloadablePin(state)) return false;
  return findTheme(state.site.themeId)?.source !== 'bundled' || updateOffer(state, () => false) !== null;
}

/**
 * What the project can do about its missing theme, or null when it is not open read-only for want of it, or when nothing
 * would repair it: a pin with no digest is met by no installed release (themePinProblem), and a theme the app ships
 * under that ID is never replaced by one installed, so only an update to its committed release SiteOrigin signed, when
 * that is newer (#5459), is offered for one.
 */
export function missingThemeOffer(
  project: Pick<MissingThemeProject, 'state' | 'readOnly'>,
  catalogue: Pick<ThemeCatalogue, 'forPin'>,
  committed: ReadonlySet<string>,
  revoked: (digest: string) => boolean = () => false
): MissingThemeOffer | null {
  if (!project.readOnly?.themeMissing) return null;
  const { state } = project;
  const pin = downloadablePin(state);
  if (!pin) return null;
  const { theme, version: pinned, digest } = pin;
  // Installed meanwhile (from Settings, or another project's download): reopening it is all that is left.
  if (!themePinProblem(state)) return { state: 'installed', theme, pinned, digest };
  if (committed.has(theme)) {
    const update = updateOffer(state, () => false);
    if (update?.committed && !revoked(update.digest))
      return {
        ...update,
        reason: `This copy of SiteOrigin Studio uses its own release of ${update.name} in place of any other, so ${update.name} ${pinned}, the release the project was made with, can’t be downloaded here.`
      };
    // Said, rather than nothing offered, when the project was told to look here: its update is withdrawn, or a
    // development release stands in for the committed one (themeRepairable).
    if (update?.committed)
      return {
        state: 'unavailable',
        theme,
        pinned,
        reason: `SiteOrigin withdrew ${update.name} ${update.version}, the release this copy of SiteOrigin Studio has, so the project can’t be updated to it, and ${update.name} ${pinned} can’t be downloaded here. Open the project where ${pinned} is installed to edit it.`
      };
    const problem = themePinProblem(state);
    return findTheme(theme)?.source === 'dev' && problem ? { state: 'unavailable', theme, pinned, reason: problem } : null;
  }
  const found = catalogue.forPin(pin);
  // The very release, downloaded (beside a newer one installed, which stays the theme's): nothing about the site changes.
  if (found.ok && found.exact) return downloadOffer(theme, pinned, found);
  // Otherwise a newer release installed is the project's to take, before another is downloaded in its place.
  const update = updateOffer(state, revoked);
  if (update)
    return {
      ...update,
      reason: found.ok
        ? found.instead
        : found.code === 'no-catalog'
          ? `${found.reason} The release it was made with can be downloaded from the theme catalog once SiteOrigin Studio is online.`
          : found.reason
    };
  if (found.ok) return downloadOffer(theme, pinned, found);
  if (found.code === 'no-catalog')
    return {
      state: 'offline',
      theme,
      pinned,
      reason: `${found.reason} The theme can be downloaded from the theme catalog once SiteOrigin Studio is online.`
    };
  return { state: 'unavailable', theme, pinned, reason: found.reason };
}

/** The offer to download the release `found` names for a project that pins `pinned` of `theme`. */
function downloadOffer(
  theme: string,
  pinned: string,
  found: Extract<ReturnType<ThemeCatalogue['forPin']>, { ok: true }>
): MissingThemeOffer {
  return {
    state: 'download',
    theme,
    name: found.theme.name,
    pinned,
    version: found.release.version,
    digest: found.release.digest,
    size: found.release.archive.size,
    exact: found.exact,
    ...(found.exact ? {} : { instead: found.instead })
  };
}

/**
 * A release a project may be updated to (#5350): one installed in the person's themes folder, or a checkout's committed
 * release SiteOrigin signed (#5459), recorded in the theme lock as exactly as the catalogue's copy would be.
 */
const updatable = (theme: ThemePack | undefined): theme is ThemePack & { digest: string } =>
  !!theme?.digest && (theme.source === 'user' || (theme.source === 'bundled' && theme.signed === true));

/**
 * The installed release a project whose own is not on this computer may be updated to (#5350), without why yet: a newer
 * release of its theme installed in the person's themes folder, or committed to a checkout and signed (#5459), which
 * SiteOrigin hasn't withdrawn. Null when there is none.
 */
function updateOffer(
  state: MissingThemeProject['state'],
  revoked: (digest: string) => boolean
): Omit<Extract<MissingThemeOffer, { state: 'update' }>, 'reason'> | null {
  const pin = downloadablePin(state);
  const installed = pin ? findTheme(pin.theme) : undefined;
  if (!pin || !updatable(installed) || revoked(installed.digest)) return null;
  if (comparePackVersions(installed.version, pin.version) <= 0) return null;
  return {
    state: 'update',
    theme: pin.theme,
    name: installed.name,
    pinned: pin.version,
    version: installed.version,
    digest: installed.digest,
    ...(installed.source === 'bundled' ? { committed: true as const } : {})
  };
}

/** The update a project open read-only for want of its release asked for (#5350): from what its lock records, to the release installed. */
export interface ThemeAdoption {
  theme: string;
  from: { version: string; digest: string };
  to: { version: string; digest: string };
}

/**
 * Why a project can't be updated to the release `adopt` names (#5350), or null: its theme lock must still record the
 * release it was shown with, that release must still not be on this computer, and the installed release must still be
 * the newer one it was shown (updateOffer), loaded under the theme's ID. Checked when it reopens, and again under the
 * project's lock before the lock is written (session.ts).
 */
export function adoptionProblem(state: MissingThemeProject['state'], adopt: ThemeAdoption): string | null {
  const pin = downloadablePin(state);
  if (!pin || pin.theme !== adopt.theme || pin.version !== adopt.from.version || pin.digest !== adopt.from.digest)
    return 'The project’s theme lock changed since the update was shown. Check what is offered now.';
  const installed = findTheme(adopt.theme);
  if (!updatable(installed) || installed.digest !== adopt.to.digest || installed.version !== adopt.to.version)
    return `${adopt.theme} ${adopt.to.version} is no longer the release installed. Check what is offered now.`;
  if (comparePackVersions(installed.version, pin.version) <= 0)
    return `${adopt.theme} ${adopt.to.version} is not newer than the release the project uses.`;
  if (!themePinProblem(state)) return 'The release the project uses is on this computer now. Reopen the project to edit it as it is.';
  return null;
}

/**
 * Record the release `adopt` moves the project in `dir` to in its theme lock on disk (#5350): run under the project's
 * lock as it opens to edit, before its documents are read (session.ts openLocked), and only while the lock records the
 * release the author was shown (adoptionProblem). The rest of the lock (its components' entries) stays as it is. Why it
 * wasn't recorded, or null once it is.
 */
export async function writeAdoptedThemeLock(dir: string, adopt: ThemeAdoption): Promise<string | null> {
  // Inside the project folder, never through a link out of it on the way (fsutil.ts safeJoin).
  const file = safeJoin(dir, 'siteorigin/theme-lock.json');
  const text = await readIfExists(file);
  let lock: unknown = null;
  try {
    lock = text === null ? null : JSON.parse(text);
  } catch {
    lock = null;
  }
  if (!lock || typeof lock !== 'object' || Array.isArray(lock))
    return 'The project’s theme lock (siteorigin/theme-lock.json) could not be read.';
  const recorded = lock as { theme?: { id: string; version: string; digest?: string } };
  // The site's theme as its own document records it: one changed outside the app since the update was shown is asked again.
  let themeId: unknown;
  try {
    themeId = (JSON.parse((await readIfExists(safeJoin(dir, 'siteorigin/site.json'))) ?? 'null') as { themeId?: unknown } | null)?.themeId;
  } catch {
    themeId = undefined;
  }
  if (themeId !== adopt.theme) return 'The project’s theme changed since the update was shown. Check what is offered now.';
  const problem = adoptionProblem({ site: { themeId }, themeLock: recorded }, adopt);
  if (problem) return problem;
  // Written only inside the project folder: a lock linked to another project's is refused (fsutil.ts atomicWrite).
  await atomicWrite(file, toJson({ ...recorded, theme: themeLockEntry(findTheme(adopt.theme)!) }), { within: dir });
  return null;
}

export interface MissingThemeInstallOptions {
  /** The project open now, or null. */
  current: () => MissingThemeProject | null;
  /** What the project open now can do about its missing theme (missingThemeOffer). */
  offer: () => MissingThemeOffer | null;
  /**
   * Install a release from the catalogue, in turn with the other theme changes (main's installFromCatalogue): `beside`
   * another release of the theme installed, which stays the theme's (install-file.ts InstallOptions.beside).
   */
  install: (request: ThemeInstallRequest, how?: { beside: true }) => Promise<ThemeInstallResult>;
  /**
   * Reopen the opening to edit it, its pin checked again (Lifecycle.reopenWithTheme); with `adopt`, its theme lock moved
   * to the release installed first, as the author asked (#5350).
   */
  reopen: (opening: string, adopt?: ThemeAdoption) => Promise<{ ok: boolean; message?: string }>;
}

const CLOSED = 'The project was closed, so nothing was downloaded.';

/**
 * Download the release the offer shown for `opening` names, then reopen the project to edit it. The offer is worked
 * out again first, and must still be the release the person was shown: a catalogue accepted meanwhile may offer another.
 */
export async function installMissingTheme(
  request: { opening: string; requestId: string; version: string; digest: string; update?: boolean },
  opts: MissingThemeInstallOptions
): Promise<MissingThemeInstallResult> {
  const project = opts.current();
  if (project?.opening !== request.opening) return { ok: false, message: CLOSED };
  const offer = opts.offer();
  if (offer?.state === 'installed') return reopen(request.opening, null, opts);
  // The update the author asked for, to the very release they were shown: one offered differently now is asked again.
  if (request.update) {
    const pin = downloadablePin(project.state);
    if (offer?.state !== 'update' || !pin || offer.version !== request.version || offer.digest !== request.digest)
      return {
        ok: false,
        changed: true,
        message: 'The themes installed or the theme catalog changed since this was shown. Check what is offered now.'
      };
    const adopt = {
      theme: offer.theme,
      from: { version: pin.version, digest: pin.digest },
      to: { version: offer.version, digest: offer.digest }
    };
    return reopen(request.opening, null, opts, adopt);
  }
  if (!offer) return { ok: false, message: 'This project’s theme can’t be downloaded from the theme catalog.' };
  if (offer.state === 'update') return { ok: false, changed: true, message: offer.reason };
  if (offer.state !== 'download') return { ok: false, message: offer.reason };
  if (offer.version !== request.version || offer.digest !== request.digest)
    return {
      ok: false,
      changed: true,
      message: 'The theme catalog changed since this was shown. Check what it offers now, then download it.'
    };
  // The release the project adopted goes beside a newer one installed, which stays the theme's (#5350); any other
  // repair installs in place of what is there, as before: an older release, or another copy of the same version, is
  // kept for the projects that adopted it.
  const installed = findTheme(offer.theme);
  const beside = offer.exact && installed?.source === 'user' && comparePackVersions(installed.version, offer.version) > 0;
  const done = await opts.install(
    { requestId: request.requestId, theme: offer.theme, version: offer.version, digest: offer.digest },
    ...(beside ? [{ beside: true as const }] : [])
  );
  if (!done.ok) {
    if ('canceled' in done) return { ok: false, canceled: true, message: done.message };
    // Most often the network: the project stays read-only, and the theme can be downloaded once it is back.
    if (done.reason === 'download' || done.reason === 'no-catalog')
      return { ok: false, message: `${done.message} The theme can be downloaded once SiteOrigin Studio is online.` };
    return { ok: false, message: done.message };
  }
  // A newer release downloaded in its place is the update the author chose (#5350): the project's theme lock moves to it.
  const pin = downloadablePin(project.state);
  const adopt =
    !offer.exact && pin
      ? { theme: offer.theme, from: { version: pin.version, digest: pin.digest }, to: { version: offer.version, digest: offer.digest } }
      : undefined;
  return reopen(request.opening, `${done.name} ${done.version}`, opts, adopt);
}

async function reopen(
  opening: string,
  installed: string | null,
  opts: MissingThemeInstallOptions,
  adopt?: ThemeAdoption
): Promise<MissingThemeInstallResult> {
  const r = await (adopt ? opts.reopen(opening, adopt) : opts.reopen(opening)).catch((e: unknown) => ({
    ok: false,
    message: (e as Error).message
  }));
  if (r.ok) return { ok: true };
  const why = r.message || 'It is still open read-only.';
  return installed
    ? { ok: false, installed: true, message: `${installed} is installed, but the project was not reopened to edit: ${why}` }
    : { ok: false, message: why };
}
