/**
 * Which earlier releases of installed themes stay kept for the projects that adopted them (#5350), and which go. A
 * release replaced by a newer one is kept (install-file.ts) so a project made with it keeps it; once no project this
 * app knows of needs it, collection lets it go, so the themes folder doesn't grow with every update.
 *
 * A kept release stays while:
 * - the open project's theme lock, or an AI run's checkpoint's, records it, revoked or not: taking it from under the
 *   project would stop it saving. The lock records its theme's release, and the release each theme definition it
 *   installed came from, its own theme's or one it mixes sections in from (lockPins, #5352), whose sections keep what
 *   their release declares about them (engine/shipped-copy.ts) only while it is here;
 * - a project on the recent list records it, in its theme lock as it is on disk or as the project last recorded it (a
 *   project on a drive that isn't connected now still counts), and its theme is installed (its folder is there, whether
 *   or not it loaded this time), unless SiteOrigin withdrew it: such a project then opens read-only and is offered the
 *   release that replaces it, as one whose release is missing is. Whether the kept release loaded doesn't matter;
 * - an unsigned installed theme reuses code only it brings, among the first-party releases (loader.ts reusesBeyond):
 *   without it, that theme would no longer load.
 * Everything else kept is unneeded (keptReleasesToDrop). A withdrawn one nothing open uses goes at once; any other goes
 * only once it has stayed unneeded for KEPT_GRACE_MS (install-recovery.ts dropUnneededKept), so a lock that
 * couldn't be read, a release that failed to load once, a pin that went stale or a project put right after a crash
 * never costs a project its only copy. Removing a theme takes its kept releases with it (install-file.ts).
 * A project that needed one and wasn't known to (opened from elsewhere, or dropped from the recent list) opens read-only
 * and is offered the release again from the theme catalogue, or the installed newer one (missing-theme.ts).
 *
 * No Electron import: the main process passes what it knows, and a test drives it.
 */
import type { ThemePack } from '@catalogue/pack';
import { packCode } from './loader';

/** A release, by its theme's ID and its digest. */
export interface ReleasePin {
  id: string;
  digest: string;
}

const key = (p: ReleasePin) => `${p.id}\n${p.digest}`;

export interface KeptCollection {
  /** The kept releases' folders, as the themes folder names them (install-recovery.ts keptReleaseFolders). */
  folders: readonly ReleasePin[];
  /** The kept releases that loaded (catalogue/index.ts keptReleases). */
  kept: readonly ThemePack[];
  /** The releases loaded under the themes' IDs (listThemes). */
  current: readonly ThemePack[];
  /** The installed themes' folders in the themes folder, by ID, whether or not their release loaded this time. */
  installedFolders?: readonly string[];
  /** What the open project and an AI run's checkpoint record: kept whatever else holds. */
  inUse: readonly ReleasePin[];
  /** What the projects on the recent list record. */
  recent: readonly ReleasePin[];
  /** Whether SiteOrigin withdrew the release with this digest, as the newest catalogue index verified says. */
  revoked: (digest: string) => boolean;
}

/** How long a kept release stays unneeded before it goes, unless it is withdrawn: 30 days. */
export const KEPT_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

/** The kept releases unneeded now: every folder of one that is not kept (the module's comment). */
export function keptReleasesToDrop(c: KeptCollection): ReleasePin[] {
  const inUse = new Set(c.inUse.map(key));
  const recent = new Set(c.recent.map(key));
  const installed = new Set([...c.current.filter((p) => p.source === 'user').map((p) => p.id), ...(c.installedFolders ?? [])]);
  const stays = new Set<string>();
  for (const folder of c.folders) {
    const k = key(folder);
    if (inUse.has(k) || (installed.has(folder.id) && recent.has(k) && !c.revoked(folder.digest))) stays.add(k);
  }
  // The code an unsigned release that stays reuses, which no first-party release loaded under its ID brings: the kept
  // first-party releases that bring it stay for it.
  const vouched = new Set(c.current.filter((p) => p.firstParty).flatMap(packCode));
  const unsigned = [
    ...c.current.filter((p) => p.source === 'user'),
    ...c.kept.filter((p) => stays.has(key({ id: p.id, digest: p.digest ?? '' })))
  ]
    .filter((p) => !p.signed)
    .flatMap(packCode)
    .filter((code) => !vouched.has(code));
  const wanted = new Set(unsigned);
  if (wanted.size)
    for (const p of c.kept)
      if (p.firstParty && packCode(p).some((code) => wanted.has(code))) stays.add(key({ id: p.id, digest: p.digest ?? '' }));
  return c.folders.filter((f) => !stays.has(key(f)));
}

const DIGEST = /^[0-9a-f]{64}$/;

/**
 * Every release a project's theme lock records by digest (#5352): its theme's (lockPin), and the release each theme
 * definition it installed came from (ThemeLock.components), its own theme's or one it mixes sections in from. Each
 * once; an entry that records none, or not as a release, pins nothing.
 */
export function lockPins(
  state:
    | {
        site?: { themeId?: unknown };
        themeLock?: { theme?: { id?: unknown; version?: unknown; digest?: unknown }; components?: unknown };
      }
    | null
    | undefined
): ReleasePin[] {
  const pins = new Map<string, ReleasePin>();
  const theme = lockPin(state);
  if (theme) pins.set(key(theme), theme);
  const components: unknown = state?.themeLock?.components;
  if (components && typeof components === 'object')
    for (const entry of Object.values(components as Record<string, unknown>)) {
      const { theme: id, digest } = (entry && typeof entry === 'object' ? entry : {}) as { theme?: unknown; digest?: unknown };
      if (typeof id === 'string' && typeof digest === 'string' && DIGEST.test(digest)) pins.set(key({ id, digest }), { id, digest });
    }
  return [...pins.values()];
}

/** What a project's theme lock records as its theme's release, when it records one by digest. */
export function lockPin(
  state: { site?: { themeId?: unknown }; themeLock?: { theme?: { id?: unknown; version?: unknown; digest?: unknown } } } | null | undefined
): ReleasePin | null {
  const theme = state?.themeLock?.theme;
  if (!theme || typeof theme.id !== 'string' || typeof theme.digest !== 'string' || !DIGEST.test(theme.digest)) return null;
  if (state?.site && state.site.themeId !== theme.id) return null;
  return { id: theme.id, digest: theme.digest };
}
