/**
 * Settings → Themes: the themes this copy of SiteOrigin Builder has (the ones it ships, any a development folder named
 * at launch brings, and any installed from a .sopack file), with what each brings, installing and removing themes,
 * reloading development themes, and the license keys bought themes came with. The store itself opens later
 * (main/packs/licenses.ts ThemeStore).
 */
import { useEffect, useState } from 'react';
import { RefreshCw, Wrench } from 'lucide-react';
import { listThemes } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { api, confirmDialog, toast, useStore } from '../store';
import { usePackPreview } from '../components/PackPreview';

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

function ThemeRow({ theme, inUse, onRemove }: { theme: ThemePack; inUse: boolean; onRemove?: () => void }) {
  const kit = theme.siteKits?.find((k) => k.id === theme.defaults?.siteKit) ?? theme.siteKits?.[0];
  const shot = usePackPreview(kit?.preview ? theme.id : undefined, kit?.preview);
  return (
    <li className="my-theme">
      {shot ? (
        <span className="my-theme-shot" aria-hidden="true">
          <img src={shot} alt="" draggable={false} />
        </span>
      ) : null}
      <span className="my-theme-text">
        <strong>{theme.name}</strong> <span className="muted">{theme.version}</span>
        {theme.source === 'bundled' ? (
          <span className="chip">Comes with SiteOrigin Builder</span>
        ) : theme.source === 'dev' ? (
          <span className="chip">Development release</span>
        ) : theme.signed ? (
          <span className="chip">Signed by SiteOrigin</span>
        ) : (
          <span className="chip">Installed</span>
        )}
        {inUse && <span className="chip">This project’s theme</span>}
        <span className="note">{theme.description}</span>
        <span className="note">{themeContents(theme)}</span>
      </span>
      {onRemove && (
        <button type="button" className="btn btn-sm" onClick={onRemove} disabled={inUse}>
          Remove
        </button>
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
  const [licenses, setLicenses] = useState<Array<{ id: string; hint: string; themeId?: string; addedAt: string }>>([]);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const loadLicenses = () => void api.app.themeLicenses().then(setLicenses);
  useEffect(loadLicenses, []);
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
  const addKey = async () => {
    const r = await api.app.addThemeLicense(key);
    if (!r.ok) return toast(r.message, 'error');
    setKey('');
    loadLicenses();
  };
  return (
    <div className="my-themes">
      <section>
        <p className="note">
          A theme is a coherent set of starting points: components, page layouts, patterns and complete site kits. Use any installed theme’s
          patterns and layouts in any project; a site switches only between themes of one family, and Redesign moves it to any other.
        </p>
        <ul className="my-theme-list">
          {themes.map((t) => (
            <ThemeRow key={t.id} theme={t} inUse={t.id === openTheme} onRemove={t.source === 'user' ? () => void remove(t) : undefined} />
          ))}
        </ul>
        <button type="button" className="btn" onClick={() => void install()} disabled={busy}>
          Install a theme from a file…
        </button>
      </section>
      {devDirs.length > 0 && <DevThemes dirs={devDirs} />}
      <section>
        <h3 className="settings-group-title">License keys</h3>
        <p className="note">
          A theme bought from SiteOrigin comes with a license key, used to download its updates. Keys are kept in this computer’s app data,
          readable only by you.
        </p>
        {licenses.length > 0 && (
          <ul className="my-license-list">
            {licenses.map((l) => (
              <li key={l.id}>
                <code>{l.hint}</code> {l.themeId && <span className="muted">{l.themeId}</span>}
                <button type="button" className="btn btn-sm" onClick={() => void api.app.removeThemeLicense(l.id).then(loadLicenses)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="my-license-add">
          <input
            className="input"
            aria-label="License key"
            placeholder="Paste a license key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void addKey()}
          />
          <button type="button" className="btn" onClick={() => void addKey()} disabled={!key.trim()}>
            Add key
          </button>
        </div>
      </section>
    </div>
  );
}
