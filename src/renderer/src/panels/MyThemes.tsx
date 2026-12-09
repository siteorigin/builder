/**
 * Settings → Themes: the themes installed in this copy of SiteOrigin Builder (from the theme catalog, a .sopack file, a
 * development folder named at launch, or the releases committed to its repository), none at all on a fresh install
 * (#5060), with what each brings and where it came from, the update the theme catalog offers for each and whether it
 * withdrew the release installed (#4997), and the themes the theme catalog offers (#4989), searched and filtered here as
 * a person types and installed with their progress shown. Installing from a file, removing themes and reloading
 * development themes are here too.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Download, RefreshCw, Search, Wrench, X } from 'lucide-react';
import { listThemes, themePinProblem } from '@catalogue/index';
import { comparePackVersions, type ThemePack } from '@catalogue/pack';
import { catalogueKitCovers } from '@catalogue/kit-covers';
import type { CatalogueKit } from '@catalogue/catalogue-index';
import { api, confirmDialog, toast, useStore } from '../store';
import { usePackPreview } from '../components/PackPreview';
import {
  catalogueVariation,
  defaultKitCovers,
  hasCovers,
  installedVariation,
  KitCoverCard,
  KitCoverDialog,
  type ShownVariation
} from '../components/KitCoverPreview';
import { Tooltip } from '../components/Tooltip';
import { Facts, Spinner } from '../components/ui';
import { formatBytes } from '../lib/storage';
import { useThemeCatalogue } from '../lib/theme-catalogue-view';
import { createCatalogueInstalls, type CatalogueInstalls } from '../lib/catalogue-installs';
import {
  availableThemes,
  catalogueNotice,
  catalogueTags,
  installedThemeNews,
  installProgressText,
  matchingThemes,
  themeOrigin,
  type AvailableTheme,
  type InstalledThemeNews
} from '../lib/settings-themes';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';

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

/**
 * An installed theme: what it is and brings, where it came from, and what the theme catalog says of it (#4997): that
 * SiteOrigin withdrew the release installed, and why, and the newer release Update installs, with its size. Update asks
 * first, saying what the projects made with this release keep, then becomes its progress and Cancel while it runs, or
 * why it failed. `held` is why it can't be updated now (the open project uses it), or null.
 */
function ThemeRow({
  theme,
  inUse,
  news,
  held,
  onRemove
}: {
  theme: ThemePack;
  inUse: boolean;
  news: InstalledThemeNews | null;
  held: string | null;
  onRemove?: () => void;
}) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  // Its default kit's Home as the release drew it (#4990), each of the kit's pages a click away.
  const covers = defaultKitCovers(theme);
  const [inspecting, setInspecting] = useState(false);
  const store = catalogueInstalls();
  const installs = useSyncExternalStore(store.subscribe, store.get);
  // Only an update's: an install of the theme from Available themes is that row's to show.
  const run = installs.running.get(theme.id);
  const updating = run?.update ? run : undefined;
  const failure = installs.failed.get(theme.id);
  const failed = failure?.update ? failure : undefined;
  const update = news?.update ?? null;
  const thumb = <KitThumb theme={theme} file={kit?.preview} />;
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
            // An install of it from Available themes holds the theme's one place in the queue.
            disabled={!!held || !!run}
            onClick={() => void updateFromCatalogue(theme, update)}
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
      <h3 className="settings-group-title">Development themes</h3>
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
          , as SITEORIGIN_DEV_PACKS named when SiteOrigin Builder started. Their releases may bring code of their own, and one with the ID
          of a repository release takes its place in projects you make or edit now. A theme installed here keeps its place. After you
          rebuild a release, reload them here.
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

/** The installs from the catalogue asked for here, kept while Settings is closed (catalogue-installs.ts). */
let installs: CatalogueInstalls | null = null;
const catalogueInstalls = () => (installs ??= createCatalogueInstalls(api));

/** Install `theme`'s newest release from the catalogue, saying what came of it once it is in place. */
async function installFromCatalogue({ entry, release }: AvailableTheme) {
  const r = await catalogueInstalls().install({ theme: entry.id, name: entry.name, version: release.version, digest: release.digest });
  if (r?.ok)
    toast(
      r.already
        ? `${r.name} ${r.version} was installed meanwhile, so nothing was downloaded.`
        : `${r.name} ${r.version} is installed. Start a project with it from New project, or use its patterns and layouts in this one.`,
      'info'
    );
}

/**
 * Update an installed theme to the newer release the catalogue offers (#4997), once the person has confirmed it knowing
 * what the projects made with the release installed keep: they work with the newer one, which their pins accept, but
 * the sections they placed from it match a first-party release exactly no longer, so they offer no copy editing or
 * outlines until each project's theme update (Project health › Updates) brings them onto the new one.
 */
async function updateFromCatalogue(theme: ThemePack, { entry, release }: AvailableTheme) {
  const ok = await confirmDialog({
    title: `Update ${theme.name} to ${release.version}?`,
    body: `${entry.name} ${release.version} replaces ${theme.version}. It is a ${formatBytes(release.size)} download from the theme catalog.`,
    details: [
      { kind: 'keep', text: `Projects made with ${theme.version} keep working with ${release.version}.` },
      {
        kind: 'risk',
        text: `Sections those projects placed from ${theme.version} don’t offer copy editing or outlines until their theme components are updated. Each project’s Project health offers that under Updates, and says which can’t be.`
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
      r.already
        ? `${r.name} ${r.version} was installed meanwhile, so nothing was downloaded.`
        : `${r.name} is updated to ${r.version}. To bring a project’s sections onto it, update its theme components in Project health.`,
      'info'
    );
}

/**
 * The style an available theme's kit is pictured and named in: the kit's own variation, else the release's first, whose
 * swatches the catalogue lists as it lists none of the theme's default style, unless the release drew the kit's covers
 * in its own style and not in that one (#5133), where it is the kit's own style its pictures show.
 */
function availableStyle({ release }: AvailableTheme, kit: CatalogueKit | undefined): string | undefined {
  if (kit?.variation) return kit.variation;
  const first = release.offers.styleVariations[0]?.id;
  if (!first || !kit) return first;
  const drawn = (style: string | undefined) => hasCovers(catalogueKitCovers(release.offers, kit.id, style));
  return drawn(first) || !drawn(undefined) ? first : undefined;
}

/** What an available release brings, in a line, as an installed theme's row says it. */
function offerContents({ release }: AvailableTheme): string {
  return [count(release.offers.siteKits.length, 'site kit'), count(release.offers.styleVariations.length, 'style variation')]
    .filter(Boolean)
    .join(', ');
}

/**
 * A theme the catalogue offers: its default kit's Home as the release drew it (each of the kit's pages a click away),
 * what it is, its style's swatches, fonts, tags and download size, and Install, which becomes its progress and Cancel
 * while it runs, or why it failed. Hidden rather than dropped when a search leaves it out, so its picture isn't asked
 * for again when the search is cleared.
 */
function AvailableRow({ theme, hidden }: { theme: AvailableTheme; hidden: boolean }) {
  const { entry, release } = theme;
  const store = catalogueInstalls();
  const now = useSyncExternalStore(store.subscribe, store.get);
  const run = now.running.get(entry.id);
  const failed = now.failed.get(entry.id);
  const [inspecting, setInspecting] = useState(false);
  const kit = release.offers.siteKits.find((k) => k.id === release.offers.defaultKit) ?? release.offers.siteKits[0];
  const shown = availableStyle(theme, kit);
  // The kit's pages in the style it is named in, in its row and its preview alike.
  const pages = useMemo(() => (kit ? catalogueKitCovers(release.offers, kit.id, shown) : []), [release, kit, shown]);
  const variation: ShownVariation | undefined = catalogueVariation(entry.name, release.offers, shown);
  const contents = offerContents(theme);
  const statusId = `my-theme-status-${entry.id}`;
  return (
    <li className="settings-row my-theme" hidden={hidden} data-theme={entry.id}>
      <KitCoverCard className="my-theme-shot" pages={pages} fallback={<span className="my-theme-shot" aria-hidden="true" />} />
      <span className="my-theme-text">
        <span className="my-theme-head">
          <span className="settings-row-label">{entry.name}</span>
          <span className="my-theme-version">{release.version}</span>
        </span>
        <span className="field-hint">{entry.description}</span>
        {contents && <span className="field-hint">{contents}</span>}
        {variation && variation.swatches.length > 0 && (
          <span className="kit-variation my-theme-style">
            <span className="kit-swatches" aria-hidden="true">
              {variation.swatches.map((c, i) => (
                <i key={i} style={{ background: c }} />
              ))}
            </span>
            <span className="kit-variation-name">{variation.name} style</span>
          </span>
        )}
        <Facts className="field-hint my-theme-facts">
          {`${formatBytes(release.size)} download`}
          {release.offers.fonts.length ? `Fonts: ${release.offers.fonts.join(', ')}` : ''}
          {entry.tags.length ? `Tags: ${entry.tags.join(', ')}` : ''}
        </Facts>
        {run ? (
          <span className="my-theme-progress" id={statusId} role="status">
            {run.progress?.phase === 'downloading' && run.progress.total > 0 && !run.canceling ? (
              <progress max={run.progress.total} value={Math.min(run.progress.received, run.progress.total)} aria-hidden="true" />
            ) : (
              <Spinner decorative />
            )}
            <span>{installProgressText(run.progress, run.canceling, run.update)}</span>
          </span>
        ) : failed ? (
          <span className="my-theme-failed">
            <span className="field-error" id={statusId} role="alert">
              {failed.message}
            </span>
            <button type="button" className="btn btn-sm" onClick={() => store.dismiss(entry.id)}>
              Dismiss
            </button>
          </span>
        ) : null}
      </span>
      {pages.length > 0 && kit && (
        <button
          type="button"
          className="btn btn-sm"
          aria-haspopup="dialog"
          aria-label={`Preview pages of ${entry.name}’s ${kit.name} site kit`}
          onClick={() => setInspecting(true)}
        >
          Preview pages
        </button>
      )}
      {run ? (
        // Until the release goes in place, installing included: a Cancel that comes later finds it installed.
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Cancel ${run.update ? 'updating' : 'installing'} ${entry.name}`}
          aria-describedby={statusId}
          disabled={run.canceling}
          onClick={() => void store.cancel(entry.id)}
        >
          Cancel
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`${failed ? 'Try again to install' : 'Install'} ${entry.name} ${release.version}, a ${formatBytes(release.size)} download`}
          onClick={() => void installFromCatalogue(theme)}
        >
          <Download aria-hidden="true" />
          {failed ? 'Try again' : 'Install'}
        </button>
      )}
      {inspecting && kit && (
        <KitCoverDialog
          name={kit.name}
          subtitle={`A site kit of the ${entry.name} theme`}
          pages={pages}
          variation={variation}
          onClose={() => setInspecting(false)}
        />
      )}
    </li>
  );
}

/**
 * An install asked for here whose theme the catalogue no longer lists (it expired, or SiteOrigin withdrew the release
 * meanwhile): its progress and Cancel, or why it failed, stay in reach.
 */
function OrphanInstall({ theme }: { theme: string }) {
  const store = catalogueInstalls();
  const now = useSyncExternalStore(store.subscribe, store.get);
  const run = now.running.get(theme);
  const failed = now.failed.get(theme);
  if (run)
    return (
      <li className="settings-row my-theme-orphan">
        <Spinner decorative />
        <span className="grow" role="status">
          {run.update ? `${run.name} is being updated to ${run.version}.` : `${run.name} ${run.version} is being installed.`}{' '}
          {installProgressText(run.progress, run.canceling, run.update)}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          aria-label={`Cancel ${run.update ? 'updating' : 'installing'} ${run.name}`}
          disabled={run.canceling}
          onClick={() => void store.cancel(theme)}
        >
          Cancel
        </button>
      </li>
    );
  if (!failed) return null;
  return (
    <li className="settings-row my-theme-orphan">
      <span className="grow field-error" role="alert">
        {failed.message}
      </span>
      <button type="button" className="btn btn-sm" onClick={() => store.dismiss(theme)}>
        Dismiss
      </button>
    </li>
  );
}

/**
 * The themes the theme catalog offers that aren't installed (#4989), with a search and tag filters worked out here,
 * and what to say when the catalog isn't fresh: a saved copy's themes are shown and can be installed, while an expired
 * or unavailable catalog offers none. The installed themes work as usual whatever it says.
 */
function AvailableThemes({
  installed,
  view,
  checking,
  retry
}: {
  installed: ReadonlySet<string>;
  view: ThemeCatalogueView | null;
  checking: boolean;
  retry: () => void;
}) {
  const store = catalogueInstalls();
  const installing = useSyncExternalStore(store.subscribe, store.get);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const themes = useMemo(() => availableThemes(view, installed), [view, installed]);
  const tags = useMemo(() => catalogueTags(themes), [themes]);
  // A chosen tag no theme on offer carries any longer (its theme was installed) filters nothing.
  const active = useMemo(() => new Set([...chosen].filter((t) => tags.includes(t))), [chosen, tags]);
  const shown = useMemo(() => matchingThemes(themes, query, active), [themes, query, active]);
  const notice = catalogueNotice(view);
  const listed = new Set(themes.map((t) => t.entry.id));
  // Installs whose theme left the list without being installed: shown apart, so Cancel and the reason stay in reach. An
  // update's is its installed row's to show (#4997).
  const orphans = [...new Set([...installing.running.keys(), ...installing.failed.keys()])].filter(
    (id) => !listed.has(id) && !installed.has(id)
  );
  const toggle = (tag: string) =>
    setChosen((was) => {
      const next = new Set([...was].filter((t) => tags.includes(t)));
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  const filtering = query.trim() !== '' || active.size > 0;
  // A row with an install under way, or one that failed, stays in sight whatever the search.
  const kept = (id: string) => shown.has(id) || installing.running.has(id) || installing.failed.has(id);
  const inSight = themes.filter((t) => kept(t.entry.id)).length;
  // A chosen tag no theme carries any longer is let go of, so it never comes back chosen with a theme removed later.
  useEffect(() => {
    setChosen((was) => {
      const kept = [...was].filter((t) => tags.includes(t));
      return kept.length === was.size ? was : new Set(kept);
    });
  }, [tags]);
  return (
    <section aria-labelledby="my-themes-available">
      <h3 className="settings-group-title" id="my-themes-available">
        Available themes
      </h3>
      {notice?.kind === 'reading' ? (
        <p className="my-themes-reading" role="status">
          <Spinner decorative /> Reading the theme catalog…
        </p>
      ) : notice ? (
        <div
          className={`scope-note my-themes-notice${notice.kind === 'offline' ? ' instance' : ' site'}`}
          role="status"
          data-catalog={notice.kind}
        >
          <span className={`badge${notice.kind === 'offline' ? '' : ' amber'}`}>{notice.label}</span>
          <span className="grow">
            {notice.message} {notice.reason && <span className="muted">{notice.reason}</span>} Your installed themes work as usual.
          </span>
          {notice.canRetry && (
            <button type="button" className="btn btn-sm" onClick={retry} disabled={checking}>
              <RefreshCw aria-hidden="true" />
              {checking ? 'Checking…' : 'Try again'}
            </button>
          )}
        </div>
      ) : null}
      {themes.length > 0 && (
        <div className="my-themes-filters">
          <div className={`search my-themes-search${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              className="input"
              type="search"
              placeholder="Search available themes"
              aria-label="Search available themes"
              aria-controls="my-themes-available-list"
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <Tooltip label="Clear">
                <button type="button" className="icon-btn sm search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
                  <X />
                </button>
              </Tooltip>
            )}
          </div>
          {tags.length > 0 && (
            <div className="my-themes-tags" role="group" aria-label="Show themes tagged">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="btn btn-sm my-themes-tag"
                  aria-pressed={active.has(tag)}
                  aria-controls="my-themes-available-list"
                  onClick={() => toggle(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {(themes.length > 0 || orphans.length > 0) && (
        <div className="settings-group">
          <ul className="my-theme-list" id="my-themes-available-list" aria-label="Available themes">
            {orphans.map((id) => (
              <OrphanInstall key={id} theme={id} />
            ))}
            {themes.map((t) => (
              // A row with an install under way, or one that failed, stays in sight whatever the search, so Cancel and
              // the reason stay in reach.
              <AvailableRow key={t.entry.id} theme={t} hidden={!kept(t.entry.id)} />
            ))}
          </ul>
          {themes.length > 0 && shown.size === 0 && (
            <div className="my-themes-none">
              <span>
                No available themes match{query.trim() ? ` “${query.trim()}”` : ''}
                {active.size ? ` with the tags you chose` : ''}.
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setQuery('');
                  setChosen(new Set());
                }}
              >
                Show all
              </button>
            </div>
          )}
        </div>
      )}
      {!notice && themes.length === 0 && orphans.length === 0 && <p className="note">Every theme the theme catalog offers is installed.</p>}
      {/* Always there, and changed only when the count does, so a screen reader hears each new count once, not each key. */}
      <p className="sr-only" role="status">
        {filtering ? `${count(inSight, 'theme') ?? 'No themes'} shown.` : ''}
      </p>
    </section>
  );
}

export function MyThemes() {
  // Drawn again whenever the themes are loaded again: installed, removed or reloaded.
  const packs = useStore((s) => s.packs);
  const devDirs = packs.devDirs;
  const openTheme = useStore((s) => s.snapshot?.state.site.themeId);
  const [dev, setDev] = useState(false);
  useEffect(() => void api.app.info().then((i) => setDev(i.dev)), []);
  // Every theme loaded, a development fixture this build doesn't show included: none of them is on offer to install.
  const loaded = useMemo(() => listThemes(), [packs]); // eslint-disable-line react-hooks/exhaustive-deps
  const installedIds = useMemo(() => new Set(loaded.map((t) => t.id)), [loaded]);
  // A development fixture is shown in a development build, and wherever a development folder brought it (#3781).
  const themes = loaded.filter((t) => !t.devOnly || dev || t.source === 'dev');
  // One read of the catalog for both lists: the installed themes' updates (#4997) and the themes on offer (#4989).
  const { view, checking, retry } = useThemeCatalogue();
  // The open project holds its theme's release, unless it is open read-only for want of it, when installing the release
  // it needs is how it is repaired (#4993): the main process refuses an update it holds, and says so here first.
  const openState = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const holds = useMemo(
    () => (openState && !(readOnly && themePinProblem(openState)) ? openState.site.themeId : undefined),
    [openState, readOnly, packs] // eslint-disable-line react-hooks/exhaustive-deps
  );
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
        body: `Projects made with ${t.name} open read-only until it is installed again. ${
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
        <h3 className="settings-group-title" id="my-themes-installed">
          Installed themes
        </h3>
        <div className="settings-group">
          <ul className="my-theme-list">
            {themes.map((t) => (
              <ThemeRow
                key={t.id}
                theme={t}
                inUse={t.id === openTheme}
                news={installedThemeNews(t, view)}
                held={t.id === holds ? UPDATE_HELD : null}
                onRemove={t.source === 'user' ? () => void remove(t) : undefined}
              />
            ))}
          </ul>
          {themes.length === 0 && (
            <p className="settings-row field-hint my-themes-none">
              No themes are installed yet. A project is made with a theme: download one the theme catalog offers, or install one from a
              theme file.
            </p>
          )}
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
        <p className="note">
          Use any installed theme’s patterns and layouts in any project. To move a site to a different theme, use Redesign in the project.
        </p>
      </section>
      <AvailableThemes installed={installedIds} view={view} checking={checking} retry={retry} />
      {devDirs.length > 0 && <DevThemes dirs={devDirs} />}
    </div>
  );
}
