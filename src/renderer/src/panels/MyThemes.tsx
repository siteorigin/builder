/**
 * Settings → Themes: the themes installed in this copy of SiteOrigin Studio (from the theme catalog, a .sopack file, a
 * development folder named at launch, or the releases committed to its repository), none at all on a fresh install
 * (#5060), with what each brings and where it came from, the update the theme catalog offers for each and whether it
 * withdrew the release installed (#4997). Installing from a file, removing themes and reloading development themes are
 * here too. The Themes view and Downloads both offer new themes from the catalog.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Download, Info, LayoutTemplate, RefreshCw, Wrench } from 'lucide-react';
import { adoptedRelease, keptReleases, listThemes, themePinProblem } from '@catalogue/index';
import { comparePackVersions, type ThemePack } from '@catalogue/pack';
import { api, confirmDialog, toast, useStore } from '../store';
import { usePackPreview } from '../components/PackPreview';
import { defaultKitCovers, installedVariation, KitCoverCard, KitCoverDialog } from '../components/KitCoverPreview';
import { Spinner } from '../components/ui';
import { formatBytes } from '../lib/storage';
import { useOffline } from '../lib/connection';
import { useThemeCatalogue } from '../lib/theme-catalogue-view';
import { catalogueInstalls } from '../lib/catalogue-install-runs';
import { installedReleaseOffers, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { useCataloguePreviews, withPreviews } from '../lib/catalogue-previews';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import {
  catalogueNotice,
  installedThemeNews,
  installProgressText,
  themeOrigin,
  type AvailableTheme,
  type InstalledThemeNews
} from '../lib/settings-themes';

function count(n: number | undefined, one: string, many = `${one}s`): string | null {
  return n ? `${n} ${n === 1 ? one : many}` : null;
}

/** What a theme brings, in a line: its components and content. */
export function themeContents(t: ThemePack): string {
  return [
    count(t.components.filter((c) => c.category !== 'shell').length, 'component'),
    count(t.siteKits?.length, 'site kit'),
    count(t.pageLayouts?.length, 'page layout'),
    count(t.patterns?.length, 'pattern'),
    count(t.styleVariations?.length, 'style variation')
  ]
    .filter(Boolean)
    .join(', ');
}

/** A theme's thumbnail drawn when its pack was built: its default kit's, for a release without covers. */
function KitThumb({ theme, file }: { theme: ThemePack; file: string | undefined }) {
  const shot = usePackPreview(file ? theme.id : undefined, file);
  return shot ? (
    <span className="my-theme-shot" aria-hidden="true">
      <img src={shot} alt="" draggable={false} />
    </span>
  ) : null;
}

/** Why an update of the open project's theme waits, as the main process says it when it refuses one (#4997). */
const UPDATE_HELD = 'The open project uses this theme. Open another project first, then update it.';

/** What a theme's row says of the earlier releases kept for the projects made with them (#5350). */
export function keptText(kept: readonly ThemePack[]): string {
  const versions = kept.map((k) => k.version);
  const list = versions.length === 1 ? versions[0] : `${versions.slice(0, -1).join(', ')} and ${versions[versions.length - 1]}`;
  return versions.length === 1
    ? `Release ${list} is kept too, for the projects made with it. It goes once no project needs it.`
    : `Releases ${list} are kept too, for the projects made with them. Each goes once no project needs it.`;
}

/**
 * An installed theme: what it is and brings, where it came from, and what the theme catalog says of it (#4997): that
 * SiteOrigin withdrew the release installed, and why, and the newer release Update installs, with its size. Update asks
 * first, saying what the projects made with this release keep, then becomes its progress and Cancel while it runs, or
 * why it failed. `held` is why it can't be updated now (the open project uses it), or null.
 */
function ThemeRow({
  theme,
  offers,
  inUse,
  news,
  held,
  onRemove
}: {
  theme: ThemePack;
  /** What the catalogue lists of its release (installedReleaseOffers), which its kits are pictured by. */
  offers: CatalogueOffers | null;
  inUse: boolean;
  news: InstalledThemeNews | null;
  held: string | null;
  onRemove?: () => void;
}) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  // Its default kit's Home as the catalogue pictures its release (#4990), each of the kit's pages a click away.
  const [inspecting, setInspecting] = useState(false);
  // Its other pages are listed apart from the catalogue's index (#5877), and read once they are looked at.
  const previews = useCataloguePreviews(offers?.previews?.sha256, inspecting);
  const covers = defaultKitCovers(theme, withPreviews(offers, previews));
  // The catalogue's pictures can go while the pages are open (it expired, or lists a release without them): the dialog
  // closes with them, rather than opening again by itself once they are back.
  const pictured = !!covers;
  useEffect(() => {
    if (!pictured) setInspecting(false);
  }, [pictured]);
  const store = catalogueInstalls();
  const installs = useSyncExternalStore(store.subscribe, store.get);
  // Only an update's: an install of the theme from the Themes view is that view's to show (#5148).
  const run = installs.running.get(theme.id);
  const updating = run?.update ? run : undefined;
  const failure = installs.failed.get(theme.id);
  const failed = failure?.update ? failure : undefined;
  const offline = useOffline();
  const update = news?.update ?? null;
  const thumb = <KitThumb theme={theme} file={kit?.preview} />;
  // The earlier releases kept for the projects made with them (#5350), which Remove takes too.
  const kept = theme.source === 'user' ? keptReleases(theme.id) : [];
  const statusId = `my-theme-update-${theme.id}`;
  const heldId = `my-theme-held-${theme.id}`;
  return (
    <li className="settings-row my-theme">
      {covers ? <KitCoverCard className="my-theme-shot" pages={covers.pages} fallback={thumb} /> : thumb}
      <span className="my-theme-text">
        <span className="my-theme-head">
          <span className="settings-row-label">{theme.name}</span>
          <span className="my-theme-version">{theme.version}</span>
          <span className="badge">{themeOrigin(theme)}</span>
          {/* What a file brings: SiteOrigin's signature lets its own code run, which an unsigned release can't. */}
          {theme.source === 'user' && theme.installOrigin !== 'catalog' && theme.signed && (
            <span className="badge">Signed by SiteOrigin</span>
          )}
          {inUse && <span className="badge">This project’s theme</span>}
          {news?.revoked && <span className="badge red">Withdrawn</span>}
          {update && !news?.revoked && <span className="badge amber">Update available</span>}
        </span>
        <span className="field-hint">{theme.description}</span>
        <span className="field-hint">{themeContents(theme)}</span>
        {kept.length > 0 && <span className="field-hint my-theme-kept">{keptText(kept)}</span>}
        {news?.revoked && (
          <span className="field-error my-theme-revoked">
            SiteOrigin withdrew {theme.name} {theme.version}. <span className="muted">{news.revoked.reason}</span>{' '}
            {update
              ? `Update to ${update.release.version} to replace it.`
              : theme.source !== 'user'
                ? ''
                : news.checked
                  ? 'The theme catalog has no newer release to replace it yet.'
                  : 'A release to replace it shows here once the theme catalog can be checked again.'}
          </span>
        )}
        {update && (
          <span className="field-hint my-theme-update">
            {update.entry.name} {update.release.version} is available, a {formatBytes(update.release.size)} download.
          </span>
        )}
        {update && held && !updating && (
          <span className="field-hint" id={heldId}>
            {held}
          </span>
        )}
        {updating ? (
          <span className="my-theme-progress" id={statusId} role="status">
            {updating.progress?.phase === 'downloading' && updating.progress.total > 0 && !updating.canceling ? (
              <progress
                max={updating.progress.total}
                value={Math.min(updating.progress.received, updating.progress.total)}
                aria-hidden="true"
              />
            ) : (
              <Spinner decorative />
            )}
            <span>{installProgressText(updating.progress, updating.canceling, true)}</span>
          </span>
        ) : failed ? (
          <span className="my-theme-failed">
            <span className="field-error" id={statusId} role="alert">
              {failed.message}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => store.dismiss(theme.id)}>
              Dismiss
            </button>
          </span>
        ) : null}
      </span>
      {covers && (
        <button
          type="button"
          className="btn btn-sm"
          aria-haspopup="dialog"
          aria-label={`Preview pages of ${theme.name}’s ${covers.kit.name} site kit`}
          onClick={() => setInspecting(true)}
        >
          Preview pages
        </button>
      )}
      {updating ? (
        // Until the release goes in place, installing included: a Cancel that comes later finds it updated.
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Cancel updating ${theme.name}`}
          aria-describedby={statusId}
          disabled={updating.canceling}
          onClick={() => void store.cancel(theme.id)}
        >
          Cancel
        </button>
      ) : (
        update && (
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`${failed ? 'Try again to update' : 'Update'} ${theme.name} to ${update.release.version}, a ${formatBytes(update.release.size)} download`}
            aria-describedby={held ? heldId : undefined}
            // An install of it from the Themes view holds the theme's one place in the queue.
            disabled={offline || !!held || !!run}
            onClick={() => void updateFromCatalogue(theme, update, !!news?.revoked)}
          >
            <Download aria-hidden="true" />
            {failed ? 'Try again' : 'Update'}
          </button>
        )
      )}
      {onRemove && (
        <button type="button" className="btn btn-sm" aria-label={`Remove ${theme.name}`} onClick={onRemove} disabled={inUse || !!run}>
          Remove
        </button>
      )}
      {inspecting && covers && (
        <KitCoverDialog
          name={covers.kit.name}
          subtitle={`A site kit of the ${theme.name} theme`}
          pages={covers.pages}
          previews={previews}
          variation={installedVariation(theme, covers.kit.variation)}
          onClose={() => setInspecting(false)}
        />
      )}
    </li>
  );
}

/**
 * The development theme folders this launch named (#3781): where they are, that their releases stand in for the
 * app’s own releases with their IDs (never for a theme installed here), a way to load them again after a rebuild, and the releases there that couldn’t be loaded.
 */
function DevThemes({ dirs }: { dirs: string[] }) {
  const refused = useStore((s) => s.packs.refused).filter((r) => r.dev);
  const [busy, setBusy] = useState(false);
  const reload = async () => {
    setBusy(true);
    try {
      const r = await api.app.reloadDevThemes();
      if (!r.ok) toast(r.message, 'error');
      else if (r.refused)
        toast(
          `Development themes reloaded: ${count(r.loaded, 'release') ?? 'no releases'} loaded, ${count(r.refused, 'release')} couldn’t be loaded. Why is listed under Development themes.`,
          'error'
        );
      else toast(`Development themes reloaded: ${count(r.loaded, 'release') ?? 'no releases'} loaded.`, 'info');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="my-dev-themes">
      <h4 className="settings-group-title">Development themes</h4>
      <div className="scope-note site" role="note">
        <Wrench />
        <span>
          Themes are read from{' '}
          {dirs.map((d, i) => (
            <span key={d}>
              {i > 0 && (i === dirs.length - 1 ? ' and ' : ', ')}
              <code>{d}</code>
            </span>
          ))}
          , as SITEORIGIN_DEV_PACKS named when SiteOrigin Studio started. Their releases may bring code of their own, and one with the ID of
          a repository release takes its place in projects you make or edit now. A theme installed here keeps its place. After you rebuild a
          release, reload them here.
        </span>
      </div>
      {refused.length > 0 && (
        <ul className="my-dev-refused">
          {refused.map((r) => (
            <li key={r.dir}>
              <strong>{r.packId ?? r.dir.split(/[\\/]/).pop()}</strong> couldn’t be loaded: {r.reason}{' '}
              <span className="muted">({r.dir})</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn" onClick={() => void reload()} disabled={busy}>
        <RefreshCw aria-hidden="true" />
        {busy ? 'Reloading development themes…' : 'Reload development themes'}
      </button>
    </section>
  );
}

/**
 * Update an installed theme to the newer release the catalogue offers (#4997), once the person has confirmed it knowing
 * what the projects made with the release installed keep: the release the update replaces is kept for them (#5350), so
 * they keep their look until each is updated in Project health (#5351, #5353), and the sections they placed from it
 * keep their copy editing and outlines (#5352). Not one SiteOrigin `withdrawn`, which
 * isn't kept once nothing open uses it (kept-releases.ts): its projects open read-only and offer the new release.
 */
async function updateFromCatalogue(theme: ThemePack, { entry, release }: AvailableTheme, withdrawn: boolean) {
  const ok = await confirmDialog({
    title: `Update ${theme.name} to ${release.version}?`,
    body: `${entry.name} ${release.version} replaces ${theme.version}. It is a ${formatBytes(release.size)} download from the theme catalog.`,
    details: [
      withdrawn
        ? {
            kind: 'risk',
            text: `SiteOrigin withdrew ${theme.version}, so it isn’t kept for the projects made with it: each opens read-only and offers ${release.version} in its place.`
          }
        : {
            kind: 'keep',
            text: `Projects made with ${theme.version} keep their current look until you update each one in Project health, and the sections they placed from it keep their copy editing and outlines.`
          }
    ],
    confirmLabel: 'Update'
  });
  if (!ok) return;
  const r = await catalogueInstalls().install({
    theme: entry.id,
    name: entry.name,
    version: release.version,
    digest: release.digest,
    update: true
  });
  if (r?.ok)
    toast(
      r.already ? `${r.name} ${r.version} was installed meanwhile, so nothing was downloaded.` : `${r.name} is updated to ${r.version}.`,
      'info'
    );
}

/**
 * What the theme catalog's state means for the installed themes' updates, when it isn't fresh: a saved copy's updates
 * are shown, while an expired or unavailable catalog says no update can be checked for. Nothing while it is read.
 */
function UpdatesNotice({ view, checking, retry }: { view: ThemeCatalogueView | null; checking: boolean; retry: () => void }) {
  const offline = useOffline();
  const notice = catalogueNotice(view);
  if (!notice || notice.kind === 'reading') return null;
  return (
    <div
      className={`scope-note my-themes-notice${notice.kind === 'offline' ? ' instance' : ' site'}`}
      role="status"
      data-catalog={notice.kind}
    >
      <span className={`badge${notice.kind === 'offline' ? '' : ' amber'}`}>{notice.label}</span>
      <span className="grow">
        {notice.message} {notice.reason && <span className="muted">{notice.reason}</span>} Your installed themes work as usual.
      </span>
      {notice.canRetry && !offline && (
        <button type="button" className="btn btn-sm" onClick={retry} disabled={checking}>
          <RefreshCw aria-hidden="true" />
          {checking ? 'Checking…' : 'Try again'}
        </button>
      )}
    </div>
  );
}

/**
 * Settings → Themes. `onBrowse` closes App settings for the Themes view (#5148), where the themes the theme catalog
 * offers are found and installed: a guest in another computer's live session too, which installs them there as it did
 * here, and starts a site from one once it has left.
 */
export function MyThemes({ onBrowse }: { onBrowse: () => void }) {
  // Drawn again whenever the themes are loaded again: installed, removed or reloaded.
  const packs = useStore((s) => s.packs);
  const devDirs = packs.devDirs;
  const openTheme = useStore((s) => s.snapshot?.state.site.themeId);
  const [dev, setDev] = useState(false);
  useEffect(() => void api.app.info().then((i) => setDev(i.dev)), []);
  // Every theme loaded, a development fixture this build doesn't show included.
  const loaded = useMemo(() => listThemes(), [packs]); // eslint-disable-line react-hooks/exhaustive-deps
  // A development fixture is shown in a development build, and wherever a development folder brought it (#3781).
  const themes = loaded.filter((t) => !t.devOnly || dev || t.source === 'dev');
  // The installed themes' updates and withdrawals (#4997), from the theme catalog.
  const { view, checking, retry } = useThemeCatalogue();
  // The open project holds its theme's release, unless it is open read-only for want of it, when installing the release
  // it needs is how it is repaired (#4993): the main process refuses an update it holds, and says so here first.
  const openState = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // A project that keeps the release it adopted doesn't hold its theme (#5350): the release an update replaces is kept for
  // it, or the project's release is kept already. An AI edit run holds it still: its checkpoint is not that project.
  const editRun = useStore((s) => !!s.runStatus && s.runMode !== 'ask');
  const holds = useMemo(() => {
    if (!openState || (readOnly && themePinProblem(openState))) return undefined;
    const id = openState.site.themeId;
    const digest = openState.themeLock?.theme?.id === id ? openState.themeLock.theme.digest : undefined;
    const stays = !editRun && !!digest && adoptedRelease(openState)?.digest === digest;
    return stays ? undefined : id;
  }, [openState, readOnly, editRun, packs]); // eslint-disable-line react-hooks/exhaustive-deps
  const store = catalogueInstalls();
  const installing = useSyncExternalStore(store.subscribe, store.get);
  // A failure with nothing left to say: an install's once the theme is installed (from a file, say), and an update's once
  // the theme is gone or a release as new as the one it asked for is installed.
  useEffect(() => {
    for (const [id, failure] of installing.failed) {
      const now = loaded.find((t) => t.id === id);
      if (failure.update ? !now || comparePackVersions(now.version, failure.version) >= 0 : !!now) store.dismiss(id);
    }
  }, [installing.failed, loaded, store]);
  const [busy, setBusy] = useState(false);
  const install = async () => {
    setBusy(true);
    try {
      const r = await api.app.installTheme();
      if (r.ok)
        toast(
          `${r.name} ${r.version} ${r.replaced ? 'replaced the installed release' : 'is installed'}. Start a project with it from New project, or use its patterns and layouts in this one.`,
          'info'
        );
      else if (!('canceled' in r && r.canceled)) toast(r.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (t: ThemePack) => {
    if (
      !(await confirmDialog({
        title: `Remove ${t.name}?`,
        body: `Projects made with ${t.name} open read-only until it is installed again.${
          keptReleases(t.id).length
            ? ` The earlier releases kept for them (${keptReleases(t.id)
                .map((k) => k.version)
                .join(', ')}) are removed too.`
            : ''
        } ${
          t.installOrigin === 'catalog'
            ? 'It can be installed again from the theme catalog any time.'
            : t.installOrigin === 'file'
              ? 'Its file can be installed again any time.'
              : 'It can be installed again any time.'
        }`,
        confirmLabel: 'Remove'
      }))
    )
      return;
    const r = await api.app.removeTheme(t.id);
    if (!r.ok) toast(r.message, 'error');
  };
  return (
    <div className="my-themes">
      <section aria-labelledby="my-themes-installed">
        <h4 className="settings-group-title" id="my-themes-installed">
          Installed themes
        </h4>
        {themes.length > 0 && <UpdatesNotice view={view} checking={checking} retry={retry} />}
        <div className="settings-group">
          <ul className="my-theme-list">
            {themes.map((t) => (
              <ThemeRow
                key={t.id}
                theme={t}
                offers={installedReleaseOffers(view, t)}
                inUse={t.id === openTheme}
                news={installedThemeNews(t, view)}
                held={t.id === holds ? UPDATE_HELD : null}
                onRemove={t.source === 'user' ? () => void remove(t) : undefined}
              />
            ))}
          </ul>
          {themes.length === 0 && (
            <p className="settings-row field-hint">
              No themes are installed yet. A project is made with a theme: browse the themes the theme catalog offers, or install one from a
              theme file.
            </p>
          )}
          <div className="settings-row settings-row-inline">
            <div className="settings-row-text">
              <div className="settings-row-label" id="my-themes-browse-label">
                Find more themes
              </div>
              <div className="field-hint" id="my-themes-browse-note">
                Browse every design in the theme catalog, and install its themes.
              </div>
            </div>
            <button type="button" className="btn" aria-describedby="my-themes-browse-note" onClick={onBrowse}>
              <LayoutTemplate aria-hidden="true" />
              Browse themes
            </button>
          </div>
          <div className="settings-row settings-row-inline">
            <div className="settings-row-text">
              <div className="settings-row-label" id="my-themes-install-label">
                Install a theme
              </div>
              <div className="field-hint" id="my-themes-install-note">
                From a .sopack theme file.
              </div>
            </div>
            <button
              type="button"
              className="btn"
              id="my-themes-install-button"
              aria-labelledby="my-themes-install-button my-themes-install-label"
              aria-describedby="my-themes-install-note"
              onClick={() => void install()}
              disabled={busy}
            >
              Choose file…
            </button>
          </div>
        </div>
        <div className="settings-aside">
          <Info aria-hidden="true" />
          <span>
            Use any installed theme’s patterns and layouts in any project. To move a site to a different theme, use Redesign in the project.
          </span>
        </div>
      </section>
      {devDirs.length > 0 && <DevThemes dirs={devDirs} />}
    </div>
  );
}
