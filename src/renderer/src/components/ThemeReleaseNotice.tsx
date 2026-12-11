import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { adoptedRelease, findTheme } from '@catalogue/index';
import { comparePackVersions } from '@catalogue/pack';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { getState, setState, useStore } from '../store';
import { useThemeCatalogue } from '../lib/theme-catalogue-view';
import { catalogueInstalls } from '../lib/catalogue-install-runs';
import type { CatalogueInstallRun } from '../lib/catalogue-installs';
import { installProgressText } from '../lib/settings-themes';
import { formatBytes } from '../lib/storage';
import {
  dismissedThemeRelease,
  dismissThemeRelease,
  themeReleaseNotice,
  themeReleaseOffers,
  type ThemeReleaseFacts,
  type ThemeReleaseOffer
} from '../lib/theme-release-notice';
import { Tooltip } from './Tooltip';
import { openDialogs } from './ui';
import { contentModeOn } from '@shared/content-mode';
import './ThemeReleaseNotice.css';

/**
 * What the open project's theme release is, as far as a newer one goes (lib/theme-release-notice.ts), read from the
 * project open now, the themes loaded, and the theme catalogue as last verified: null with no project open. Picked out
 * field by field, so an edit to the project changes none of it.
 */
export function useThemeReleaseFacts(): { facts: ThemeReleaseFacts; projectId: string; opening: string } | null {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const projectId = useStore((s) => s.snapshot?.state.manifest.projectId);
  const themeId = useStore((s) => s.snapshot?.state.site.themeId);
  const lockId = useStore((s) => s.snapshot?.state.themeLock?.theme?.id);
  const lockVersion = useStore((s) => s.snapshot?.state.themeLock?.theme?.version);
  const lockDigest = useStore((s) => s.snapshot?.state.themeLock?.theme?.digest);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const designLocked = useStore((s) => contentModeOn(s.snapshot?.state));
  const releaseName = useStore((s) => s.snapshot?.themeUpdates?.release?.name);
  const releaseVersion = useStore((s) => s.snapshot?.themeUpdates?.release?.version);
  const releaseDigest = useStore((s) => s.snapshot?.themeUpdates?.release?.digest);
  const releaseFrom = useStore((s) => s.snapshot?.themeUpdates?.release?.from);
  // The themes loaded change with an install or an update: the releases are looked up again.
  const packs = useStore((s) => s.packs);
  const { view } = useThemeCatalogue({ passive: true });
  return useMemo(() => {
    if (!opening || !projectId || !themeId) return null;
    const lock = lockId && lockVersion ? { id: lockId, version: lockVersion, ...(lockDigest ? { digest: lockDigest } : {}) } : undefined;
    const facts: ThemeReleaseFacts = {
      themeId,
      adopted: adoptedRelease({ site: { themeId }, themeLock: lock ? { theme: lock } : undefined }),
      pinned: lockId === themeId && !!lockDigest,
      current: findTheme(themeId),
      installed:
        releaseName && releaseVersion && releaseDigest && releaseFrom
          ? { name: releaseName, version: releaseVersion, digest: releaseDigest, from: releaseFrom }
          : undefined,
      view,
      readOnly,
      remote: isRemoteOpening(opening),
      designLocked
    };
    return { facts, projectId, opening };
  }, [
    opening,
    projectId,
    themeId,
    lockId,
    lockVersion,
    lockDigest,
    readOnly,
    designLocked,
    releaseName,
    releaseVersion,
    releaseDigest,
    releaseFrom,
    packs,
    view
  ]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The theme's catalogue install or update under way, and its last failure (catalogue-installs.ts), as `offer` shows
 * them. An installed release shows only a download of itself: another release's (a later one downloading from Project
 * health) is not its to show or cancel. A release to download shows any download of the theme, the one it is in place
 * of (one the catalogue listed before it, still under way) included, since only one runs at a time; but only its own
 * failure.
 */
function useInstall(offer: Pick<ThemeReleaseOffer, 'kind' | 'theme' | 'version'> | null | undefined) {
  const store = catalogueInstalls();
  const installs = useSyncExternalStore(store.subscribe, store.get);
  const run = offer ? installs.running.get(offer.theme) : undefined;
  const failure = offer ? installs.failed.get(offer.theme) : undefined;
  return {
    run: run && (offer?.kind === 'catalogue' || run.version === offer?.version) ? run : undefined,
    failure: failure?.version === offer?.version ? failure : undefined
  };
}

/** Download a release the catalogue offers beside the project's own, resolving with the release then loaded, if it went in. */
async function downloadRelease(offer: ThemeReleaseOffer): Promise<string | null> {
  const r = await catalogueInstalls().install({
    theme: offer.theme,
    name: offer.name,
    version: offer.version,
    digest: offer.digest,
    update: true
  });
  return r?.ok ? r.version : null;
}

/** Project health, at its Updates, where the release is offered with what moving to it changes (#5353). */
const reviewUpdate = () => setState({ modal: { kind: 'health', section: 'updates' } });

/** Whether Project health may open by itself now: nothing else is open over the editor, and no project is closing. */
const editorFree = () => {
  const s = getState();
  return !s.modal && !s.themesOpen && !s.leaving && !openDialogs.length;
};

/** A release downloaded from the notice, until Project health offers it (ThemeReleaseNotice). */
interface Waiting {
  /** The opening and the theme it was downloaded for: another of either ends the wait. */
  opening: string;
  theme: string;
  /** The release then loaded under the theme's ID. */
  version: string;
  /** The notice as it was, shown until the project hears of the release. */
  offer: ThemeReleaseOffer;
  /**
   * The project as it stood once the release was registered here (undefined until then): the project heard from after
   * that is the project with the release, so one that still offers nothing of it ends the wait.
   */
  registered?: unknown;
}

/**
 * The quiet notice above the editor that a newer release of the project's theme exists (#5460): its name and version,
 * and the way into Project health's update, which says what moves and what is held back. A release only the theme
 * catalogue offers is downloaded first, beside the project's own, with its progress and Cancel here; Project health
 * then opens at it, unless something else has opened over the editor meanwhile. Dismissed, it stays away until a later
 * release appears.
 */
export function ThemeReleaseNotice() {
  const known = useThemeReleaseFacts();
  // A dismissal said here, kept as well as stored: storage that refuses it still hides the notice for this opening.
  const [dismissedHere, setDismissedHere] = useState<Readonly<Record<string, string>>>({});
  const noticeKey = known ? `${known.projectId}\n${known.facts.themeId}` : '';
  const stored = useMemo(
    () => (known ? dismissedThemeRelease(known.projectId, known.facts.themeId) : undefined),
    [noticeKey, dismissedHere] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const here = Object.hasOwn(dismissedHere, noticeKey) ? dismissedHere[noticeKey] : undefined;
  const dismissed = stored && here ? (comparePackVersions(stored, here) > 0 ? stored : here) : (stored ?? here);
  const offer = known ? themeReleaseNotice(known.facts, dismissed) : null;
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  // The project as last heard from, followed only while a download waits on it: every edit changes it.
  const snapshot = useStore((s) => (waiting ? s.snapshot : null));
  const packs = useStore((s) => s.packs);
  const { run, failure } = useInstall(offer ?? waiting?.offer);
  useEffect(() => {
    if (!waiting) return;
    const f = known?.facts;
    // Another project or theme, read-only, or the notice dismissed for it: nothing to open Project health for.
    if (
      !f ||
      known.opening !== waiting.opening ||
      f.themeId !== waiting.theme ||
      f.readOnly ||
      f.designLocked ||
      (dismissed && comparePackVersions(waiting.version, dismissed) <= 0)
    )
      return setWaiting(null);
    // Offered at the release downloaded, or a later one that took its place meanwhile: Project health says which.
    if (f.installed && comparePackVersions(f.installed.version, waiting.version) >= 0) {
      setWaiting(null);
      if (editorFree()) reviewUpdate();
      return;
    }
    const loaded = findTheme(waiting.theme)?.version;
    if (!loaded || comparePackVersions(loaded, waiting.version) < 0) return;
    if (waiting.registered === undefined) setWaiting({ ...waiting, registered: snapshot });
    else if (snapshot !== waiting.registered) setWaiting(null);
  }, [waiting, known, dismissed, snapshot, packs]);
  // Between the release going in and the project hearing of it, the notice stays as it was rather than flicker away.
  const shown = offer ?? waiting?.offer ?? null;
  if (!known || !shown) return null;
  const download = async () => {
    const at = known.opening;
    const version = await downloadRelease(shown);
    if (version) setWaiting({ opening: at, theme: shown.theme, version, offer: shown });
  };
  const dismiss = () => {
    dismissThemeRelease(known.projectId, shown.theme, shown.version);
    setWaiting(null);
    setDismissedHere((was) => ({ ...was, [noticeKey]: shown.version }));
  };
  const catalogue = shown.kind === 'catalogue' && !waiting;
  const status = run ? runText(run, shown) : waiting ? 'Getting the update ready…' : failure && catalogue ? failure.message : null;
  const label = `${shown.name} ${shown.version}`;
  return (
    <div className="theme-release-notice" role="region" aria-label="Theme update">
      <p className="theme-release-notice-text">
        <RefreshCw aria-hidden="true" />
        <strong>{label} is available.</strong>
        <span>
          This site uses {shown.from}, and keeps its look until you update it.
          {catalogue && ` It’s a ${formatBytes(shown.available.release.size)} download from the theme catalog.`}
        </span>
        {status && (
          <span className={`theme-release-notice-status${failure && !run && !waiting ? ' problem' : ''}`} role="status">
            {status}
          </span>
        )}
      </p>
      {/* One button through every step, so focus stays on it as Download becomes Cancel and Review. Held, not disabled,
          while it can't be pressed. */}
      <ReleaseButton
        held={run ? run.canceling || run.progress?.phase === 'installing' : !!waiting}
        label={run ? cancelLabel(run, shown) : undefined}
        onPress={run ? () => void catalogueInstalls().cancel(shown.theme) : catalogue ? () => void download() : reviewUpdate}
      >
        {run ? 'Cancel' : catalogue ? (failure ? 'Try again' : 'Download and review') : 'Review the update'}
      </ReleaseButton>
      <Tooltip label="Dismiss">
        <button
          type="button"
          className="icon-btn theme-release-notice-dismiss"
          aria-label={`Dismiss the notice about ${label}`}
          onClick={dismiss}
        >
          <X aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}

/** A button that is held, not disabled, while it can't be pressed: focus stays on it. */
function ReleaseButton({ held, onPress, label, children }: { held: boolean; onPress: () => void; label?: string; children: ReactNode }) {
  return (
    <button type="button" className="btn btn-sm" aria-label={label} aria-disabled={held || undefined} onClick={() => !held && onPress()}>
      {children}
    </button>
  );
}

/**
 * How far a download has got, as `offer` shows it: one of an earlier release the catalogue listed before it, still under
 * way, is named, so its Cancel is never taken for this release's.
 */
function runText(run: CatalogueInstallRun, offer: Pick<ThemeReleaseOffer, 'version'>): string {
  return run.version === offer.version ? installProgressText(run.progress, run.canceling) : `Downloading ${run.name} ${run.version} first…`;
}

/** Cancel's name, which says whose download it stops when that is another release's. */
const cancelLabel = (run: CatalogueInstallRun, offer: Pick<ThemeReleaseOffer, 'version'>): string | undefined =>
  run.version === offer.version ? undefined : `Cancel the download of ${run.name} ${run.version}`;

/**
 * Project health's row for a newer release only the theme catalogue offers (#5460), listed whether or not the notice was
 * dismissed: Download puts it beside the project's own release, after which Project health offers the update itself.
 * Null when there is none.
 */
export function useCatalogueRelease(): Extract<ThemeReleaseOffer, { kind: 'catalogue' }> | null {
  const known = useThemeReleaseFacts();
  return known ? themeReleaseOffers(known.facts).catalogue : null;
}

/**
 * The catalogue release's Download for Project health's row, which becomes Cancel while it downloads, with how far it
 * has got. `onDone` is told the release then loaded, or null when none went in.
 */
export function CatalogueReleaseActions({ offer, onDone }: { offer: ThemeReleaseOffer; onDone?: (version: string | null) => void }) {
  const { run, failure } = useInstall(offer);
  return (
    <>
      {run && (
        <span className="health-hint" role="status">
          {runText(run, offer)}
        </span>
      )}
      <ReleaseButton
        held={!!run && (run.canceling || run.progress?.phase === 'installing')}
        label={run ? cancelLabel(run, offer) : undefined}
        onPress={
          run ? () => void catalogueInstalls().cancel(offer.theme) : () => void downloadRelease(offer).then((version) => onDone?.(version))
        }
      >
        {run ? 'Cancel' : failure ? 'Try again' : `Download ${offer.version}`}
      </ReleaseButton>
    </>
  );
}

/** Why the catalogue release's last download failed, while it isn't being downloaded again. */
export function CatalogueReleaseProblem({ offer }: { offer: ThemeReleaseOffer }) {
  const { run, failure } = useInstall(offer);
  return failure && !run ? <span className="field-error">{failure.message}</span> : null;
}
