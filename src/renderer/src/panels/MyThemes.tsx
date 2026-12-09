/**
 * Settings → Themes: the themes this copy of SiteOrigin Builder has (the ones it ships, any a development folder named
 * at launch brings, and any installed from a .sopack file), with what each brings, installing and removing themes,
 * and reloading development themes.
 */
import { useEffect, useState } from 'react';
import { RefreshCw, Wrench } from 'lucide-react';
import { listThemes } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { api, confirmDialog, toast, useStore } from '../store';
import { usePackPreview } from '../components/PackPreview';
import { defaultKitCovers, installedVariation, KitCoverCard, KitCoverDialog } from '../components/KitCoverPreview';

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

function ThemeRow({ theme, inUse, onRemove }: { theme: ThemePack; inUse: boolean; onRemove?: () => void }) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  // Its default kit's Home as the release drew it (#4990), each of the kit's pages a click away.
  const covers = defaultKitCovers(theme);
  const [inspecting, setInspecting] = useState(false);
  const thumb = <KitThumb theme={theme} file={kit?.preview} />;
  const source =
    theme.source === 'bundled'
      ? 'Comes with SiteOrigin Builder'
      : theme.source === 'dev'
        ? 'Development release'
        : theme.signed
          ? 'Signed by SiteOrigin'
          : 'Installed';
  return (
    <li className="settings-row my-theme">
      {covers ? <KitCoverCard className="my-theme-shot" pages={covers.pages} fallback={thumb} /> : thumb}
      <span className="my-theme-text">
        <span className="my-theme-head">
          <span className="settings-row-label">{theme.name}</span>
          <span className="my-theme-version">{theme.version}</span>
          <span className="badge">{source}</span>
          {inUse && <span className="badge">This project’s theme</span>}
        </span>
        <span className="field-hint">{theme.description}</span>
        <span className="field-hint">{themeContents(theme)}</span>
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
      {onRemove && (
        <button type="button" className="btn btn-sm" aria-label={`Remove ${theme.name}`} onClick={onRemove} disabled={inUse}>
          Remove
        </button>
      )}
      {inspecting && covers && (
        <KitCoverDialog
          title={covers.kit.name}
          subtitle={`A site kit of the ${theme.name} theme`}
          pages={covers.pages}
          variation={installedVariation(theme, covers.kit.variation, covers.kit.variation)}
          onClose={() => setInspecting(false)}
        />
      )}
    </li>
  );
}

/**
 * The development theme folders this launch named (#3781): where they are, that their releases stand in for the themes
 * that ship, a way to load them again after a rebuild, and the releases there that couldn’t be loaded.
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
          of a theme that comes with SiteOrigin Builder takes its place in projects you make or edit now. After you rebuild a release,
          reload them here.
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

export function MyThemes() {
  // Drawn again whenever the themes are loaded again: installed, removed or reloaded.
  const devDirs = useStore((s) => s.packs).devDirs;
  const openTheme = useStore((s) => s.snapshot?.state.site.themeId);
  const [dev, setDev] = useState(false);
  useEffect(() => void api.app.info().then((i) => setDev(i.dev)), []);
  // A development fixture is shown in a development build, and wherever a development folder brought it (#3781).
  const themes = listThemes().filter((t) => !t.devOnly || dev || t.source === 'dev');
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
        body: `Projects made with ${t.name} open read-only until it is installed again. Its file can be installed again any time.`,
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
              <ThemeRow key={t.id} theme={t} inUse={t.id === openTheme} onRemove={t.source === 'user' ? () => void remove(t) : undefined} />
            ))}
          </ul>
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
      {devDirs.length > 0 && <DevThemes dirs={devDirs} />}
    </div>
  );
}
