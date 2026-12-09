import type { ThemeInstallProgress } from '@catalogue/theme-catalogue';
import type { LiveProjectSnapshot, LiveThemeRelease } from '@shared/live/snapshot';
import { hostThemeKey, vouchedReleases, type HostThemeNeed } from '@catalogue/host-themes';
import { api, getState, setState, toast, useStore } from '../store';

/**
 * A live session's guest and the host's theme releases (#4995): the host names the exact release each section it
 * vouches for comes from (catalogue/host-themes.ts), and a guest's app without that release is offered it from the
 * theme catalogue (components/HostThemeOffer.tsx). Once it is installed the themes are registered again, and the remote
 * shell shows the host's project again with this app's own copy of those sections' code put back
 * (lib/remote-session.ts, shared/remote-snapshot.ts): the session picks it up without the guest leaving. Declined (Not
 * now), or with no catalogue to install from, the guest edits as before.
 *
 * An install lasts while its release is offered: Cancel stops it, and so does the offer going (the join ending, the
 * guest made a viewer, the host naming another release), until the release goes in place. The card that showed it, and
 * its Cancel, go with the offer, so nothing is left running out of sight.
 */

export interface HostThemes {
  /** The join whose host named them. */
  joinId: string;
  /** By theme ID, the releases the host's sections come from (vouchedReleases): none while this guest reads no project. */
  releases: Readonly<Record<string, LiveThemeRelease>>;
  /** The offers answered Not now (or OK) in this join, by offer (hostThemeOfferKey): the same release offered otherwise is asked again. */
  declined: readonly string[];
  /** Why an install of a release did not go in, by release, until it is asked for again. */
  problems: Readonly<Record<string, string>>;
}

export interface HostThemeInstall {
  /** The release, by hostThemeKey. */
  key: string;
  /** The join that offered it: why it did not go in is said on that join's offer alone. */
  joinId: string | null;
  requestId: string;
  name: string;
  version: string;
  phase: ThemeInstallProgress['phase'];
  received: number;
  total: number;
}

const sameReleases = (a: Readonly<Record<string, LiveThemeRelease>>, b: Readonly<Record<string, LiveThemeRelease>>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * The host's project as join `joinId` last sent it, or null once this guest reads none of it (made a viewer): what the
 * host names is what the guest is offered. What was declined in the join stays declined.
 */
export function noteHostReleases(joinId: string, live: LiveProjectSnapshot | null): void {
  const was = getState().hostThemes;
  const kept = was?.joinId === joinId ? was : null;
  let named = live;
  if (live?.shipped && !live.releases && kept) {
    // A snapshot too large to name the releases still vouches for the sections (smallerSnapshots): a release named last
    // stands while a section of its theme vouched for then is still as it was, and none of them changed, so an offer,
    // and its install, outlast it. A theme whose sections changed may come from another release now; a section added
    // since says nothing either way.
    const before = namedWith?.joinId === joinId ? namedWith.shipped : {};
    const same = new Set<string>();
    const changed = new Set<string>();
    for (const [id, hash] of Object.entries(live.shipped)) {
      const pack = live.state.components[id]?.provenance?.pack;
      if (pack && Object.hasOwn(before, id)) (before[id] === hash ? same : changed).add(pack);
    }
    const stands = ([id]: [string, LiveThemeRelease]) => same.has(id) && !changed.has(id);
    named = { ...live, releases: Object.fromEntries(Object.entries(kept.releases).filter(stands)) };
  } else namedWith = live ? { joinId, shipped: live.shipped ?? {} } : null;
  const releases = named ? vouchedReleases(named) : {};
  if (kept && sameReleases(kept.releases, releases)) return;
  setState({ hostThemes: { joinId, releases, declined: kept?.declined ?? [], problems: kept?.problems ?? {} } });
}

/** The hashes the host vouched for as it last named its releases, for a snapshot too large to name them (noteHostReleases). */
let namedWith: { joinId: string; shipped: Readonly<Record<string, string>> } | null = null;

/** The join ended: nothing of its host's themes is offered, and an install of one under way is canceled. */
export function forgetHostReleases(): void {
  namedWith = null;
  if (getState().hostThemes) setState({ hostThemes: null });
}

/**
 * One offer, as it is declined: the release and what it was offered as (missing, an update, a clash with a release
 * here), so a release acknowledged as one clash is offered again once it is installable (the clashing one removed,
 * say), and said again if it clashes with another.
 */
export const hostThemeOfferKey = (need: HostThemeNeed): string =>
  `${need.kind === 'clash' ? `clash:${need.clash}:${need.installed}` : need.kind}:${hostThemeKey(need)}`;

/** Not now: this offer goes for the rest of the join, and the guest edits as before. */
export function declineHostTheme(need: HostThemeNeed): void {
  const now = getState().hostThemes;
  const key = hostThemeOfferKey(need);
  if (!now || now.declined.includes(key)) return;
  setState({ hostThemes: { ...now, declined: [...now.declined, key] } });
}

let installs = 0;

/** Note why the install of `key` that join `joinId` offered did not go in, on that offer while it shows, or else as a notice. */
function tellProblem(joinId: string | null, key: string, message: string): void {
  const now = getState().hostThemes;
  if (now && now.joinId === joinId && offered(now, key))
    setState({ hostThemes: { ...now, problems: { ...now.problems, [key]: message } } });
  else toast(message, 'error');
}

/**
 * Install the release the host names, as it names it: only while no release of that theme is loaded here, or an older
 * first-party one it updates (the main process asks again in its turn, and refuses a clash). One at a time. Its
 * progress shows on the offer, and its outcome as a notice; the themes it registers reach the remote shell by
 * themselves (`packs:changed`).
 */
export async function installHostTheme(need: HostThemeNeed): Promise<void> {
  if (getState().hostThemeInstall || need.kind === 'clash') return;
  const key = hostThemeKey(need);
  const requestId = `host-theme-${Date.now().toString(36)}-${++installs}`;
  const now = getState().hostThemes;
  if (now && Object.hasOwn(now.problems, key)) {
    const { [key]: _gone, ...problems } = now.problems;
    setState({ hostThemes: { ...now, problems } });
  }
  setState({
    hostThemeInstall: {
      key,
      joinId: now?.joinId ?? null,
      requestId,
      name: need.name,
      version: need.version,
      phase: 'queued',
      received: 0,
      total: 0
    }
  });
  const off = api.on('packs:installProgress', (p) => {
    const at = getState().hostThemeInstall;
    if (p?.requestId !== requestId || at?.requestId !== requestId) return;
    setState({ hostThemeInstall: { ...at, phase: p.phase, received: p.received, total: p.total } });
  });
  try {
    const result = await api.app
      .installCatalogueTheme({ requestId, theme: need.id, version: need.version, digest: need.digest, guest: true })
      .catch((e: unknown) => ({
        ok: false as const,
        reason: 'failed' as const,
        message: `The theme could not be installed: ${(e as Error).message}`
      }));
    if (result.ok) toast(`${result.name} ${result.version} is installed.`, 'success');
    else if (!('canceled' in result)) tellProblem(now?.joinId ?? null, key, result.message);
  } finally {
    off();
    if (getState().hostThemeInstall?.requestId === requestId) setState({ hostThemeInstall: null });
  }
}

/** Cancel the install under way, until its release goes in place. */
export function cancelHostThemeInstall(): void {
  const at = getState().hostThemeInstall;
  if (at) void api.app.cancelCatalogueThemeInstall(at.requestId).catch(() => undefined);
}

/** Whether the join's host still names the release `key` (hostThemeKey). */
const offered = (hostThemes: HostThemes | null, key: string): boolean =>
  !!hostThemes && Object.entries(hostThemes.releases).some(([id, r]) => hostThemeKey({ id, ...r }) === key);

// An install whose release is no longer offered (the join ended, the guest was made a viewer, the host names another
// release) is canceled: its card and Cancel have gone with the offer.
useStore.subscribe((s, prev) => {
  const at = s.hostThemeInstall;
  if (!at || s.hostThemes === prev.hostThemes || offered(s.hostThemes, at.key)) return;
  void Promise.resolve()
    .then(() => api.app.cancelCatalogueThemeInstall(at.requestId))
    .catch(() => undefined);
});
