/** Prepare this computer before going offline. An installed theme is usable without its extra gallery pictures. */
import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Check, Download, Info } from 'lucide-react';
import { FONT_LIBRARY } from '@catalogue/font-library';
import { listThemes } from '@catalogue/index';
import type { WebsiteTools } from '@shared/api';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { downloadKey, type AppDownload, type SavedPreviews } from '@shared/downloads';
import { api, confirmDialog, useStore } from '../store';
import { Facts, Spinner } from '../components/ui';
import { cancelDownload, dismissDownload, startDownload, useDownloads, useSavedFonts } from '../lib/app-downloads';
import { catalogueInstalls, installFromCatalogue } from '../lib/catalogue-install-runs';
import { useOffline } from '../lib/connection';
import { installProgressText, installedThemeNews } from '../lib/settings-themes';
import { formatBytes } from '../lib/storage';
import { ltrText, useI18n } from '../lib/i18n';
import { useThemeCatalogue } from '../lib/theme-catalogue-view';

const FontLibrary = lazy(() => import('./FontLibraryDialog').then(({ FontLibraryDialog }) => ({ default: FontLibraryDialog })));

function Row({ name, detail, error, children }: { name: string; detail: ReactNode; error?: string; children?: ReactNode }) {
  return (
    <div className="settings-row settings-row-inline download-row">
      <div className="settings-row-text">
        <div className="settings-row-label">
          <bdi>{name}</bdi>
        </div>
        <div className="field-hint">{detail}</div>
        {error && (
          <div className="field-error" dir="auto" role="alert">
            {error}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

function DownloadRow({
  name,
  item,
  detail,
  showAction = true,
  disabled,
  remove
}: {
  name: string;
  item: AppDownload;
  detail: ReactNode;
  showAction?: boolean;
  disabled?: boolean;
  remove?: string;
}) {
  const { t } = useI18n('settings');
  const job = useDownloads((s) => s.jobs.get(downloadKey(item)));
  const running = job && job.state !== 'failed';
  const progress =
    job?.state === 'removing'
      ? t('downloads.removing')
      : job?.state === 'canceling'
        ? t('downloads.canceling')
        : !job?.total
          ? t('downloads.downloading')
          : item.kind === 'font'
            ? t('downloads.files', { done: job.done, total: job.total })
            : t('downloads.bytes', { done: ltrText(formatBytes(job.done)), total: ltrText(formatBytes(job.total)) });
  const removeLabel = item.kind === 'previews' ? t('downloads.removeFor', { name }) : t('downloads.removeNamed', { name });
  const onRemove = async () => {
    if (
      remove &&
      (await confirmDialog({ title: t('downloads.confirm', { action: removeLabel }), body: remove, confirmLabel: t('downloads.remove') }))
    )
      void startDownload(item, name, true);
  };
  return (
    <Row name={name} detail={running ? <span role="status">{progress}</span> : detail} error={job?.message}>
      {running ? (
        <button
          type="button"
          className="btn btn-sm"
          aria-label={t('downloads.cancelNamed', { name })}
          disabled={job.state !== 'running'}
          onClick={() => void cancelDownload(item)}
        >
          <Spinner decorative /> {t('downloads.cancel')}
        </button>
      ) : (
        <>
          {job && !remove && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => dismissDownload(item)}>
              {t('downloads.dismiss')}
            </button>
          )}
          {remove && (
            <button type="button" className="btn btn-sm" onClick={() => void onRemove()} aria-label={removeLabel}>
              {item.kind === 'previews' ? t('downloads.removePreviews') : t('downloads.remove')}
            </button>
          )}
          {showAction && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={disabled}
              onClick={() => void startDownload(item, name)}
              aria-label={
                job
                  ? t('downloads.retryNamed', { name })
                  : item.kind === 'previews'
                    ? t('downloads.saveFor', { name })
                    : t('downloads.downloadNamed', { name })
              }
            >
              <Download aria-hidden="true" />
              {job ? t('downloads.retry') : item.kind === 'previews' ? t('downloads.savePreviews') : t('downloads.download')}
            </button>
          )}
        </>
      )}
    </Row>
  );
}

function OpenProject() {
  const { t } = useI18n('settings');
  const name = useStore((s) => s.snapshot?.state.site.name);
  const remote = useStore((s) => !!s.snapshot && isRemoteOpening(s.snapshot.workspaceKey));
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const runtime = useStore((s) => s.runtime.state);
  if (!name) return null;
  const detail = remote
    ? t('downloads.remote')
    : readOnly
      ? t('downloads.readOnly')
      : runtime === 'ready'
        ? t('downloads.previewReady')
        : t('downloads.checkPreview');
  return <Row name={name} detail={detail} />;
}

function Fonts() {
  const { t } = useI18n('settings');
  const [open, setOpen] = useState(false);
  const { fonts, error } = useSavedFonts();
  const jobs = useDownloads((s) => s.jobs);
  const saved = new Set(fonts.map((font) => font.id));
  const offline = useOffline();
  return (
    <>
      <h4 className="settings-group-title">{t('downloads.fonts')}</h4>
      <div className="settings-group">
        <Row
          name={t('downloads.included', { count: FONT_LIBRARY.length })}
          detail={offline ? t('downloads.previewFonts') : t('downloads.moreFonts')}
          error={error ? t('downloads.fontError') : undefined}
        >
          <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>
            {offline ? t('downloads.browseFonts') : t('downloads.chooseFonts')}
          </button>
        </Row>
        {[...jobs].map(
          ([key, job]) =>
            job.item.kind === 'font' &&
            !saved.has(job.item.id) && (
              <DownloadRow key={key} item={job.item} name={job.name} detail={t('downloads.source')} disabled={offline} />
            )
        )}
        {fonts.map((font) => (
          <DownloadRow
            key={font.id}
            name={font.family}
            item={{ kind: 'font', id: font.id }}
            showAction={false}
            detail={font.damaged ? t('downloads.damagedFont') : t('downloads.fontSize', { size: ltrText(formatBytes(font.bytes)) })}
            remove={t('downloads.removeFont')}
          />
        ))}
      </div>
      {open && (
        <Suspense fallback={<Spinner decorative />}>
          <FontLibrary downloads onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}

export function Downloads({ onManage }: { onManage: () => void }) {
  const { t, locale } = useI18n('settings');
  const packs = useStore((s) => s.packs);
  const offline = useOffline();
  const { view, checking, retry } = useThemeCatalogue();
  const installs = catalogueInstalls();
  const { running, failed } = useSyncExternalStore(installs.subscribe, installs.get);
  const installed = useMemo(() => {
    if (!packs.ready) return [];
    return listThemes()
      .filter((t) => !t.devOnly)
      .map((theme) => ({
        theme,
        withdrawn: !!installedThemeNews(theme, view)?.revoked
      }));
  }, [packs, view]);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const available =
    view?.state === 'fresh' && packs.ready && !offline
      ? view.themes.filter((t) => t.releases.length && !installed.some(({ theme }) => theme.id === t.id))
      : [];
  const matching = query
    ? available.filter((t) =>
        [t.name, ...t.releases[0].offers.siteKits.map((k) => k.name)].some((name) => name.toLowerCase().includes(query))
      )
    : available;
  const [tools, setTools] = useState<WebsiteTools | null>(null);
  const preparing = useDownloads((s) => s.jobs.get('tools')?.state);
  useEffect(() => {
    if (preparing && preparing !== 'failed') return;
    let gone = false;
    void api.projects.websiteTools().then(
      (status) => !gone && setTools(status),
      () => !gone && setTools('unknown')
    );
    return () => {
      gone = true;
    };
  }, [preparing]);
  const [previews, setPreviews] = useState<SavedPreviews[] | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [tries, setTries] = useState(0);
  const revision = useDownloads((s) => s.previewRevision);
  useEffect(() => {
    if (!packs.ready || !view) return;
    let gone = false;
    void api.app.savedPreviews().then(
      (saved) => {
        if (!gone) {
          setPreviews(saved);
          setPreviewError(false);
        }
      },
      () => !gone && setPreviewError(true)
    );
    return () => {
      gone = true;
    };
  }, [packs, view, revision, offline, tries]);

  // A list of previews that couldn't be read while there is a connection to read it over: offline, the panel says so.
  const unread = !offline && view?.state === 'fresh' && !!previews?.some((p) => p.total === null);
  const hasTheme = installed.some((t) => !t.withdrawn);
  const ready = !!view && hasTheme && tools === 'local';
  const previewExpiry =
    view?.index && installed.some((t) => !t.withdrawn && previews?.some((p) => p.digest === t.theme.digest && p.total))
      ? new Date(view.index.expiresAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
      : null;
  return (
    <>
      <div className="settings-card">
        <div className={`settings-status ${ready ? 'ready' : 'neutral'}`} role="status">
          <div className="settings-status-icon">{ready ? <Check aria-hidden="true" /> : <Download aria-hidden="true" />}</div>
          <div className="settings-status-text">
            <div className="settings-status-title">{ready ? t('downloads.ready') : t('downloads.prepare')}</div>
            <div className="settings-status-detail">
              {ready
                ? t('downloads.readyHint')
                : view && packs.ready && tools === 'local' && !hasTheme
                  ? available.length
                    ? t('downloads.needTheme')
                    : t('downloads.needFile')
                  : t('downloads.requirements')}
            </div>
          </div>
        </div>
        <DownloadRow
          name={t('downloads.tools')}
          item={{ kind: 'tools' }}
          disabled={offline}
          showAction={!!tools && tools !== 'local'}
          detail={
            tools === 'local'
              ? t('downloads.toolsReady')
              : !tools
                ? t('downloads.checking')
                : tools === 'unknown'
                  ? t('downloads.toolsUnknown')
                  : t('downloads.toolsNeeded')
          }
        />
        <OpenProject />
      </div>
      <h4 className="settings-group-title">{t('tabs.themes')}</h4>
      <div className="settings-group">
        {installed.map(({ theme, withdrawn }) => {
          const pictures = previews?.find((p) => p.digest === theme.digest);
          const saved = pictures?.saved ? pictures : undefined;
          const bytes = pictures?.total ?? 0;
          const name = `${theme.name} ${ltrText(theme.version)}`;
          const detail = withdrawn ? t('downloads.withdrawn') : t('downloads.installed');
          const canSave = bytes > 0 && view?.state === 'fresh' && !offline && !withdrawn;
          if (!theme.digest) return <Row key={theme.id} name={name} detail={detail} />;
          // The list of them couldn't be read: said below, with a way to ask again.
          const listUnread = pictures?.total === null;
          const status = saved
            ? listUnread
              ? ''
              : !bytes
                ? t('downloads.unlisted', { size: ltrText(formatBytes(saved.bytes)) })
                : saved.complete
                  ? t('downloads.previewSaved', { size: ltrText(formatBytes(saved.bytes)) })
                  : t('downloads.missing')
            : canSave
              ? t('downloads.previewSize', { size: ltrText(formatBytes(bytes)) })
              : '';
          return (
            <DownloadRow
              key={theme.digest}
              item={{ kind: 'previews', digest: theme.digest }}
              name={name}
              detail={`${detail} ${status}`}
              showAction={!!canSave && !saved?.complete}
              remove={saved ? t('downloads.keepTheme') : undefined}
            />
          );
        })}
        {previewExpiry && <div className="settings-row field-hint">{t('downloads.expiry', { date: previewExpiry })}</div>}
        {(previewError || unread) && (
          <div className="settings-row settings-row-inline">
            <div className="settings-row-text field-error" role="alert">
              {t('downloads.previewError')}
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setTries((n) => n + 1)}>
              {t('downloads.retry')}
            </button>
          </div>
        )}
        {[...running].map(
          ([id, run]) =>
            !run.update && (
              <Row key={id} name={run.name} detail={installProgressText(run.progress, run.canceling)}>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={t('downloads.cancelNamed', { name: run.name })}
                  disabled={run.canceling}
                  onClick={() => void installs.cancel(id)}
                >
                  <Spinner decorative /> {t('downloads.cancel')}
                </button>
              </Row>
            )
        )}
        {available.length > 0 && (available.length > 6 || search) && (
          <div className="settings-row">
            <input
              type="search"
              className="input"
              aria-label={t('downloads.search')}
              placeholder={t('downloads.find')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {!matching.length && (
              <div className="field-hint" role="status">
                {t('downloads.noResults')}
              </div>
            )}
          </div>
        )}
        {matching.map((entry) => {
          const release = entry.releases[0];
          if (running.has(entry.id)) return null;
          const failure = failed.get(entry.id);
          return (
            <Row
              key={entry.id}
              name={entry.name}
              detail={
                <Facts>
                  {t('downloads.version', { version: ltrText(release.version) })}
                  {t('downloads.designs', { count: release.offers.siteKits.length })}
                  {ltrText(formatBytes(release.size))}
                </Facts>
              }
              error={failure?.message}
            >
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void installFromCatalogue({ entry, release })}
                aria-label={failure ? t('downloads.retryNamed', { name: entry.name }) : t('downloads.downloadNamed', { name: entry.name })}
              >
                <Download aria-hidden="true" />
                {failure ? t('downloads.retry') : t('downloads.download')}
              </button>
            </Row>
          );
        })}
        {(!view || view.state !== 'fresh' || offline) && (
          <div className="settings-row settings-row-inline">
            <div className="settings-row-text field-hint" role="status">
              {offline ? t('downloads.offline') : checking ? t('downloads.checkingCatalog') : t('downloads.unavailable')}
            </div>
            {view?.canCheck && !offline && !checking && (
              <button type="button" className="btn btn-sm" onClick={retry}>
                {t('downloads.retry')}
              </button>
            )}
          </div>
        )}
        <div className="settings-row settings-row-inline">
          <span className="settings-row-text field-hint">{t('downloads.manageHint')}</span>
          <button type="button" className="btn btn-sm" onClick={onManage}>
            {t('downloads.manage')}
          </button>
        </div>
      </div>
      <Fonts />
      <div className="settings-aside">
        <Info aria-hidden="true" />
        <span>{t('downloads.beforeLeaving')}</span>
      </div>
    </>
  );
}
