import './MissingThemeOffer.css';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Download, RefreshCcw } from 'lucide-react';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { api, getState, setState, useStore } from '../store';
import { createMissingTheme, type MissingThemeView, type OfferedRelease } from '../lib/missing-theme';
import { formatBytes } from '../lib/storage';
import { Spinner } from './ui';

/** The app's one owner of the download a project whose theme is missing is offered (#4993). */
const missingTheme = createMissingTheme({
  offer: (opening, check) => api.project.missingThemeOffer(opening, check),
  install: (request) => api.app.installCatalogueTheme(request),
  cancel: (requestId) => api.app.cancelCatalogueThemeInstall(requestId),
  reopen: (opening) => api.project.reopenForTheme(opening),
  onProgress: (cb) => api.on('packs:installProgress', cb),
  onThemesChanged: (cb) => {
    const offs = [api.on('theme-catalog:changed', cb), api.on('packs:changed', cb)];
    return () => offs.forEach((off) => off());
  },
  // Said as any opening says it, unless another project is open by then.
  damaged: (damaged, opening) => {
    if (getState().snapshot?.workspaceKey === opening) setState({ damagedProject: damaged });
  },
  newRequestId: () => `missing-theme-${crypto.randomUUID()}`
});

/** What the project needs, and what it has here instead, before any download is offered. */
function lead(offer: OfferedRelease): string {
  const named = `${offer.name} ${offer.pinned}`;
  if (offer.installed === null) return `This project uses the theme ${named}, which is not installed.`;
  if (offer.installed === offer.pinned) return `This project uses the theme ${named}, but the copy installed here is a different one.`;
  return `This project needs ${named} or newer, but ${offer.installed} is installed.`;
}

function offerText(offer: OfferedRelease): string {
  const release = `${offer.name} ${offer.version}`;
  const instead = offer.instead ? ` ${offer.instead} ${release} is a newer release, which the project can use in its place.` : '';
  return `${lead(offer)}${instead} Download ${release} (${formatBytes(offer.size)}) from the theme catalog, and the project reopens ready to edit.`;
}

/**
 * The download offered to the project open now when it is read-only for want of its theme: what to say (`text`, in
 * place of `fallback`, the read-only reason as it is without a download) and its buttons (`actions`). Null for any other
 * project, which shows its reason as before.
 */
export function useMissingThemeOffer(
  fallback: string,
  prefix: ReactNode = null
): { text: ReactNode; actions: ReactNode; view: MissingThemeView | null } | null {
  const opening = useStore((s) =>
    s.snapshot?.readOnly?.missingTheme && !isRemoteOpening(s.snapshot.workspaceKey) ? s.snapshot.workspaceKey : null
  );
  // The project, as a download carries on into a later opening of it: its folder and the release it pins.
  const project = useStore((s) => {
    const pin = s.snapshot?.state.themeLock?.theme;
    return s.snapshot ? `${s.snapshot.dir}\u0000${pin?.id ?? ''}\u0000${pin?.version ?? ''}\u0000${pin?.digest ?? ''}` : null;
  });
  useEffect(() => {
    if (opening && project) missingTheme.ensure(opening, project);
  }, [opening, project]);
  const view = useSyncExternalStore(missingTheme.subscribe, missingTheme.get);
  if (!opening) return null;
  const shown = missingTheme.opening() === opening ? view : null;
  const checkAgain = (
    <button className="btn btn-sm" onClick={() => missingTheme.recheck()}>
      <RefreshCcw aria-hidden="true" /> Check again
    </button>
  );
  if (!shown || shown.phase === 'checking')
    return {
      view: shown,
      text: (
        <>
          <p>
            {prefix}
            {fallback}
          </p>
          <p className="missing-theme-note" role="status">
            <Spinner decorative /> Checking the theme catalog for it…
          </p>
        </>
      ),
      actions: null
    };
  if (shown.phase === 'downloading') {
    const { offer, received, total } = shown;
    return {
      view: shown,
      text: (
        <>
          <p role="status">
            {prefix}
            Downloading {offer.name} {offer.version}.
          </p>
          <progress
            className="missing-theme-progress"
            max={total || 1}
            value={received}
            aria-label={`Downloading ${offer.name} ${offer.version}`}
            aria-valuetext={`${formatBytes(received)} of ${formatBytes(total)}`}
          />
          <p className="missing-theme-note">
            {formatBytes(received)} of {formatBytes(total)}
          </p>
        </>
      ),
      actions: (
        <button className="btn btn-sm" onClick={() => missingTheme.cancel()}>
          Cancel
        </button>
      )
    };
  }
  if (shown.phase === 'installing' || shown.phase === 'reopening')
    return {
      view: shown,
      text: (
        <p className="missing-theme-note" role="status">
          {prefix}
          <Spinner decorative />{' '}
          {shown.phase === 'installing' ? `Installing ${shown.offer.name} ${shown.offer.version}…` : 'Reopening the project to edit…'}
        </p>
      ),
      actions: null
    };
  if (shown.phase === 'failed')
    return {
      view: shown,
      text: (
        <>
          <p>
            {prefix}
            {fallback}
          </p>
          <p className="missing-theme-error" role="alert">
            {shown.message}
          </p>
        </>
      ),
      actions: checkAgain
    };
  const { answer } = shown;
  switch (answer.state) {
    case 'offer':
      return {
        view: shown,
        text: (
          <p>
            {prefix}
            {offerText(answer)}
          </p>
        ),
        actions: (
          <button className="btn btn-sm btn-primary" onClick={() => missingTheme.download()}>
            <Download aria-hidden="true" /> Download {answer.name} {answer.version}
          </button>
        )
      };
    case 'installed':
      return {
        view: shown,
        text: <p>{prefix}The theme this project needs is installed now.</p>,
        actions: (
          <button className="btn btn-sm btn-primary" onClick={() => missingTheme.reopen()}>
            Reopen to edit
          </button>
        )
      };
    case 'offline':
    case 'refused':
      return {
        view: shown,
        text: (
          <>
            <p>
              {prefix}
              {fallback}
            </p>
            <p>{answer.reason}</p>
          </>
        ),
        actions: checkAgain
      };
    case 'unavailable':
      return {
        view: shown,
        text: (
          <>
            <p>
              {prefix}
              {fallback}
            </p>
            {answer.reason && <p className="missing-theme-note">{answer.reason}</p>}
          </>
        ),
        actions: answer.reason ? checkAgain : null
      };
    default:
      return {
        view: shown,
        text: (
          <p>
            {prefix}
            {fallback}
          </p>
        ),
        actions: null
      };
  }
}
