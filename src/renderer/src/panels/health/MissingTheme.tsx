import { useEffect, useState, useSyncExternalStore } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { MissingThemeOffer, ThemeInstallProgress } from '@catalogue/theme-catalogue';
import { api, toast } from '../../store';
import { formatBytes } from '../../lib/storage';
import { Spinner } from '../../components/ui';

/**
 * The download of a project's missing theme under way (#4993), kept outside the dialog so closing Project health and
 * opening it again shows it still going: the opening it was asked for, its request, and how far it has got.
 */
interface Running {
  opening: string;
  requestId: string;
  progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null;
}
let running: Running | null = null;
const listeners = new Set<() => void>();
const setRunning = (next: Running | null) => {
  running = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
api.on('packs:installProgress', (p) => {
  if (running && p.requestId === running.requestId) setRunning({ ...running, progress: p });
});

/** How far the download has got, in words. */
function progressText(p: Running['progress']): string {
  if (!p || p.phase === 'queued') return 'Waiting for the theme changes before it…';
  if (p.phase === 'installing') return 'Installing…';
  return p.total > 0 ? `Downloading… ${Math.min(100, Math.floor((p.received / p.total) * 100))}%` : 'Downloading…';
}

/**
 * What Project health offers a project open read-only for want of its theme (#4993): downloading the release its theme
 * lock names (or the newest one it accepts once that is withdrawn or gone), which reopens it to edit, or why it can't be
 * downloaded now. Asked again whenever the theme catalog or the installed themes change.
 */
export function MissingTheme({ opening }: { opening: string }) {
  const [offer, setOffer] = useState<MissingThemeOffer | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  const now = useSyncExternalStore(subscribe, () => running);
  const mine = now?.opening === opening ? now : null;
  useEffect(() => {
    let current = true;
    const ask = () =>
      void api.project
        .missingTheme(opening)
        .then((o) => current && setOffer(o))
        .catch(() => undefined);
    ask();
    const off = [api.on('theme-catalog:changed', ask), api.on('packs:changed', ask)];
    return () => {
      current = false;
      for (const f of off) f();
    };
  }, [opening, asked]);

  const download = async (version: string, digest: string) => {
    if (running) return;
    const requestId = `missing-theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    setFailed(null);
    setRunning({ opening, requestId, progress: null });
    try {
      const r = await api.project.installMissingTheme(opening, { requestId, version, digest });
      if (r.ok || r.canceled) return;
      // Installed but not reopened, or the catalog changed: what it offers now is asked for again.
      if (r.changed || r.installed) setAsked((n) => n + 1);
      setFailed(r.message);
    } catch (e) {
      toast(`The theme could not be downloaded: ${(e as Error).message}`, 'error');
    } finally {
      setRunning(null);
    }
  };

  if (!offer) return null;
  if (mine)
    return (
      <div className="missing-theme" data-missing-theme="running">
        <span className="grow" role="status">
          <Spinner /> {progressText(mine.progress)}
        </span>
        {mine.progress?.phase !== 'installing' && (
          <button className="btn btn-sm" onClick={() => void api.app.cancelCatalogueThemeInstall(mine.requestId)}>
            Cancel
          </button>
        )}
      </div>
    );
  const note = failed && <p className="missing-theme-failed">{failed}</p>;
  if (offer.state === 'offline' || offer.state === 'unavailable')
    return (
      <div className="missing-theme" data-missing-theme={offer.state}>
        <p className="grow missing-theme-note">{offer.reason}</p>
      </div>
    );
  if (offer.state === 'installed')
    return (
      <div className="missing-theme" data-missing-theme="installed">
        <div className="grow">
          <p>The theme this project needs is installed now.</p>
          {note}
        </div>
        <button className="btn btn-sm btn-primary" disabled={!!running} onClick={() => void download(offer.pinned, offer.digest)}>
          <RefreshCw aria-hidden="true" />
          Reopen to edit
        </button>
      </div>
    );
  return (
    <div className="missing-theme" data-missing-theme="download">
      <div className="grow">
        <p>
          {offer.exact
            ? `${offer.name} ${offer.version}, the release this project was made with, can be downloaded from the theme catalog (${formatBytes(offer.size)}). The project then reopens to edit.`
            : `${offer.instead} ${offer.name} ${offer.version}, a newer release, can be downloaded in its place (${formatBytes(offer.size)}). The project then reopens to edit.`}
        </p>
        {note}
      </div>
      <button className="btn btn-sm btn-primary" disabled={!!running} onClick={() => void download(offer.version, offer.digest)}>
        <Download aria-hidden="true" />
        Download {offer.name} {offer.version}
      </button>
    </div>
  );
}
