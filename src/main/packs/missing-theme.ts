/**
 * A project's missing theme (#4993): a project made with a catalogue theme, opened on a computer that does not have it,
 * opens read-only (lifecycle.ts, ThemeUnavailableError). Its theme lock names the exact release it was made with, so
 * the theme catalogue can offer that release (or, once it is withdrawn or gone, the newest one the pin accepts:
 * releaseForPin), download it through the catalogue install (install-catalogue.ts), and the project reopens to edit
 * with no restart.
 *
 * No Electron import: the main process passes the catalogue, the install and the reopening, so a test drives it.
 */
import { themePinProblem } from '@catalogue/index';
import { PACK_VERSION_RE } from '@catalogue/pack';
import type { MissingThemeInstallResult, MissingThemeOffer, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';
import type { ThemeCatalogue } from './theme-catalogue';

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
 * What the project can do about its missing theme, or null when it is not open read-only for want of it, or when no
 * release from the catalogue would repair it: a pin with no digest is met by no installed release (themePinProblem),
 * and a theme the app ships under that ID is never replaced by one installed.
 */
export function missingThemeOffer(
  project: Pick<MissingThemeProject, 'state' | 'readOnly'>,
  catalogue: Pick<ThemeCatalogue, 'forPin'>,
  committed: ReadonlySet<string>
): MissingThemeOffer | null {
  if (!project.readOnly?.themeMissing) return null;
  const { state } = project;
  const pin = downloadablePin(state);
  if (!pin || committed.has(pin.theme)) return null;
  const { theme, version: pinned, digest } = pin;
  // Installed meanwhile (from Settings, or another project's download): reopening it is all that is left.
  if (!themePinProblem(state)) return { state: 'installed', theme, pinned, digest };
  const found = catalogue.forPin(pin);
  if (found.ok)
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
  if (found.code === 'no-catalog')
    return {
      state: 'offline',
      theme,
      pinned,
      reason: `${found.reason} The theme can be downloaded from the theme catalog once SiteOrigin Builder is online.`
    };
  return { state: 'unavailable', theme, pinned, reason: found.reason };
}

export interface MissingThemeInstallOptions {
  /** The project open now, or null. */
  current: () => MissingThemeProject | null;
  /** What the project open now can do about its missing theme (missingThemeOffer). */
  offer: () => MissingThemeOffer | null;
  /** Install a release from the catalogue, in turn with the other theme changes (main's installFromCatalogue). */
  install: (request: ThemeInstallRequest) => Promise<ThemeInstallResult>;
  /** Reopen the opening to edit it, its pin checked again (Lifecycle.reopenWithTheme). */
  reopen: (opening: string) => Promise<{ ok: boolean; message?: string }>;
}

const CLOSED = 'The project was closed, so nothing was downloaded.';

/**
 * Download the release the offer shown for `opening` names, then reopen the project to edit it. The offer is worked
 * out again first, and must still be the release the person was shown: a catalogue accepted meanwhile may offer another.
 */
export async function installMissingTheme(
  request: { opening: string; requestId: string; version: string; digest: string },
  opts: MissingThemeInstallOptions
): Promise<MissingThemeInstallResult> {
  if (opts.current()?.opening !== request.opening) return { ok: false, message: CLOSED };
  const offer = opts.offer();
  if (offer?.state === 'installed') return reopen(request.opening, null, opts);
  if (!offer) return { ok: false, message: 'This project’s theme can’t be downloaded from the theme catalog.' };
  if (offer.state !== 'download') return { ok: false, message: offer.reason };
  if (offer.version !== request.version || offer.digest !== request.digest)
    return {
      ok: false,
      changed: true,
      message: 'The theme catalog changed since this was shown. Check what it offers now, then download it.'
    };
  const done = await opts.install({ requestId: request.requestId, theme: offer.theme, version: offer.version, digest: offer.digest });
  if (!done.ok) {
    if ('canceled' in done) return { ok: false, canceled: true, message: done.message };
    // Most often the network: the project stays read-only, and the theme can be downloaded once it is back.
    if (done.reason === 'download' || done.reason === 'no-catalog')
      return { ok: false, message: `${done.message} The theme can be downloaded once SiteOrigin Builder is online.` };
    return { ok: false, message: done.message };
  }
  return reopen(request.opening, `${done.name} ${done.version}`, opts);
}

async function reopen(opening: string, installed: string | null, opts: MissingThemeInstallOptions): Promise<MissingThemeInstallResult> {
  const r = await opts.reopen(opening).catch((e: unknown) => ({ ok: false, message: (e as Error).message }));
  if (r.ok) return { ok: true };
  const why = r.message || 'It is still open read-only.';
  return installed
    ? { ok: false, installed: true, message: `${installed} is installed, but the project was not reopened to edit: ${why}` }
    : { ok: false, message: why };
}
