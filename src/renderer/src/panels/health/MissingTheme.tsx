import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpCircle, Download, RefreshCw } from 'lucide-react';
import type { MissingThemeOffer, ThemeInstallProgress } from '@catalogue/theme-catalogue';
import { api, toast } from '../../store';
import { formatBytes } from '../../lib/storage';
import { Spinner } from '../../components/ui';

/**
 * The download of a project's missing theme under way (#4993), and the last one that failed, kept outside the dialog:
 * closing Project health and opening it again shows the download still going, or why it stopped. Each names the
 * opening it was asked for.
 */
interface Downloads {
  running: {
    opening: string;
    requestId: string;
    progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null;
    /** An update to the release installed (#5350): nothing is downloaded, and there is nothing to cancel. */
    updating?: true;
  } | null;
  failed: { opening: string; message: string } | null;
}
let downloads: Downloads = { running: null, failed: null };
const listeners = new Set<() => void>();
const update = (next: Partial<Downloads>) => {
  downloads = { ...downloads, ...next };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** How far the download has got, in words. */
function progressText(p: NonNullable<Downloads['running']>['progress']): string {
  if (!p || p.phase === 'queued') return 'Waiting for the theme changes before it…';
  if (p.phase === 'installing') return 'Installing…';
  return p.total > 0 ? `Downloading… ${Math.min(100, Math.floor((p.received / p.total) * 100))}%` : 'Downloading…';
}

/**
 * Download the release `version` (`digest`) for `opening`, which reopens it to edit; `retry` asks for the offer again.
 * With `updating`, the project is updated to that release, installed already, as it reopens (#5350).
 */
async function download(opening: string, version: string, digest: string, retry: () => void, updating = false) {
  if (downloads.running) return;
  const requestId = `missing-theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  update({ running: { opening, requestId, progress: null, ...(updating ? { updating: true as const } : {}) }, failed: null });
  // Heard for as long as the download runs, whether Project health stays open or not.
  const off = api.on('packs:installProgress', (p) => {
    const { running } = downloads;
    if (running && p.requestId === running.requestId) update({ running: { ...running, progress: p } });
  });
  try {
    const r = await api.project.installMissingTheme(opening, { requestId, version, digest, ...(updating ? { update: true } : {}) });
    if (r.ok || r.canceled) return;
    update({ failed: { opening, message: r.message } });
    // Installed but not reopened, or the catalog changed: what it offers now is asked for again.
    if (r.changed || r.installed) retry();
  } catch (e) {
    toast(`The theme could not be downloaded: ${(e as Error).message}`, 'error');
  } finally {
    off();
    update({ running: null });
  }
}

/**
 * What Project health offers a project open read-only for want of its theme (#4993): downloading the release its theme
 * lock names (or the newest one it accepts once that is withdrawn or gone), which reopens it to edit, or why it can't be
 * downloaded now. Asked again whenever the theme catalog or the installed themes change.
 */
export function MissingTheme({ opening }: { opening: string }) {
  const [shown, setShown] = useState<{ opening: string; offer: MissingThemeOffer | null } | null>(null);
  const [asked, setAsked] = useState(0);
  const [checking, setChecking] = useState(false);
  const now = useSyncExternalStore(subscribe, () => downloads);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  const mine = now.running?.opening === opening ? now.running : null;
  const failed = now.failed?.opening === opening ? now.failed.message : null;
  useEffect(() => {
    let current = true;
    let latest = 0;
    const ask = () => {
      const n = ++latest;
      void api.project
        .missingTheme(opening)
        // Only the latest answer for this opening is shown.
        .then((offer) => current && n === latest && setShown({ opening, offer }))
        .catch(() => undefined);
    };
    ask();
    const off = [api.on('theme-catalog:changed', ask), api.on('packs:changed', ask)];
    return () => {
      current = false;
      for (const f of off) f();
    };
  }, [opening, asked]);
  // The control that had the focus goes as the download starts or ends: the one in its place takes it.
  const running = !!mine;
  useEffect(() => {
    const target = running ? cancelRef.current : actionRef.current;
    if (target && (document.activeElement === document.body || document.activeElement === null)) target.focus();
  }, [running]);

  const offer = shown?.opening === opening ? shown.offer : null;
  if (!offer) return null;
  const busyElsewhere = !!now.running && !mine;
  const status = (
    <p className={`missing-theme-status${failed ? ' failed' : ''}`} role="status">
      {failed ?? (busyElsewhere ? 'Another theme is downloading. This one can be downloaded once it has finished.' : '')}
    </p>
  );
  if (mine)
    return (
      <div className="missing-theme" data-missing-theme="running">
        <span className="grow" role="status">
          <Spinner /> {mine.updating ? 'Updating the project…' : progressText(mine.progress)}
        </span>
        {!mine.updating && mine.progress?.phase !== 'installing' && (
          <button ref={cancelRef} className="btn btn-sm" onClick={() => void api.app.cancelCatalogueThemeInstall(mine.requestId)}>
            Cancel
          </button>
        )}
      </div>
    );
  if (offer.state === 'unavailable')
    return (
      <div className="missing-theme" data-missing-theme={offer.state}>
        <p className="grow missing-theme-note">{offer.reason}</p>
      </div>
    );
  if (offer.state === 'offline')
    return (
      <div className="missing-theme" data-missing-theme={offer.state}>
        <p className="grow missing-theme-note">{offer.reason}</p>
        <button
          ref={actionRef}
          className="btn btn-sm"
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void api.project
              .missingTheme(opening, true)
              .then((o) => setShown({ opening, offer: o }))
              .catch(() => undefined)
              .finally(() => setChecking(false));
          }}
        >
          {checking ? <Spinner /> : <RefreshCw aria-hidden="true" />}
          Check again
        </button>
      </div>
    );
  const retry = () => setAsked((n) => n + 1);
  if (offer.state === 'installed')
    return (
      <div className="missing-theme" data-missing-theme="installed">
        <div className="grow">
          <p>The theme this project needs is installed now.</p>
          {status}
        </div>
        <button
          ref={actionRef}
          className="btn btn-sm btn-primary"
          disabled={!!now.running}
          onClick={() => void download(opening, offer.pinned, offer.digest, retry)}
        >
          <RefreshCw aria-hidden="true" />
          Reopen to edit
        </button>
      </div>
    );
  if (offer.state === 'update')
    return (
      <div className="missing-theme" data-missing-theme="update">
        <div className="grow">
          <p>
            {`${offer.reason} ${offer.name} ${offer.version}, a newer release, ${offer.committed ? 'comes with this copy of SiteOrigin Builder' : 'is installed'}: the project can be updated to use it. Its site-wide styling then comes from ${offer.version}, and the project reopens to edit.`}
          </p>
          {status}
        </div>
        <button
          ref={actionRef}
          className="btn btn-sm btn-primary"
          disabled={!!now.running}
          onClick={() => void download(opening, offer.version, offer.digest, retry, true)}
        >
          <ArrowUpCircle aria-hidden="true" />
          Update to {offer.version}
        </button>
      </div>
    );
  return (
    <div className="missing-theme" data-missing-theme="download">
      <div className="grow">
        <p>
          {offer.exact
            ? `${offer.name} ${offer.version}, the release this project was made with, can be downloaded from the theme catalog (${formatBytes(offer.size)}). The project then reopens to edit.`
            : `${offer.instead} ${offer.name} ${offer.version}, a newer release, can be downloaded in its place (${formatBytes(offer.size)}), and the project updated to use it. Its site-wide styling then comes from ${offer.version}, and the project reopens to edit.`}
        </p>
        {status}
      </div>
      <button
        ref={actionRef}
        className="btn btn-sm btn-primary"
        disabled={!!now.running}
        onClick={() => void download(opening, offer.version, offer.digest, retry)}
      >
        <Download aria-hidden="true" />
        {offer.exact ? `Download ${offer.name} ${offer.version}` : `Download and update to ${offer.version}`}
      </button>
    </div>
  );
}
