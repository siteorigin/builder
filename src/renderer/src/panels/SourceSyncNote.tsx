import { AlertTriangle, Plug } from 'lucide-react';
import type { SourceSyncStatus } from '@shared/api';
import { SOURCE_SYNC_FAILURES, sourceSyncFailureCode } from '@shared/sources';
import { Spinner } from '../components/ui';
import { syncCountsText } from '../lib/sources';

/** A sync's time as the author reads it: the day and the time, in their own locale. */
/** A sync's time, as this computer writes dates, kept machine-readable. */
export function SyncTime({ at }: { at: string }) {
  const d = new Date(at);
  return (
    <time dateTime={at}>{Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
  );
}

/**
 * The note under a synced collection's head (#1859): where its entries are changed, when the editor last brought them in
 * from the source and what that sync changed (#3064), and a failed sync since then, which stays until a sync succeeds,
 * with a way to try again. Syncing again is a button on the note wherever the project can sync. `attached`:
 * the collection holds the source's entries (its first sync landed); before that it is only connected. `orphaned`: it is
 * attached to a source the project no longer has, so it can only be detached.
 */
export function SourceSyncNote({
  name,
  attached,
  orphaned = false,
  syncing,
  status,
  canSync,
  onSync
}: {
  name: string | undefined;
  attached: boolean;
  orphaned?: boolean;
  syncing: boolean;
  status: SourceSyncStatus | undefined;
  canSync: boolean;
  onSync?: () => void;
}) {
  if (syncing)
    return (
      <div className="posts-source-note">
        <Spinner decorative />
        <span className="posts-source-text">Syncing from {name ?? 'its source'}…</span>
      </div>
    );
  if (orphaned)
    return (
      <div className="posts-source-note">
        <Plug aria-hidden="true" />
        <span className="posts-source-text">
          The source these entries were synced from is no longer in the project. Detach the collection to edit them here.
        </span>
      </div>
    );
  const failure = status?.lastFailure;
  const success = status?.lastSuccessAt;
  // Offered wherever the collection can sync, not only before its first sync or after a failure (#3064).
  const action = onSync && (
    <button type="button" className="btn btn-sm posts-source-sync" disabled={!canSync} onClick={onSync}>
      {failure ? 'Try again' : 'Sync now'}
    </button>
  );
  if (failure)
    return (
      <div className="posts-source-note is-failed" data-testid="source-sync-failed">
        <AlertTriangle aria-hidden="true" />
        <span className="posts-source-text">
          {attached ? 'The last sync' : 'The first sync'} from {name ?? 'its source'} failed on <SyncTime at={failure.at} />.{' '}
          {SOURCE_SYNC_FAILURES[sourceSyncFailureCode(failure.code)]}{' '}
          {success ? (
            <>
              The last sync that succeeded was on <SyncTime at={success} />
              {status?.lastCounts ? `: ${syncCountsText(status.lastCounts)}.` : '.'}
            </>
          ) : attached ? (
            'Its entries are from an earlier sync.'
          ) : (
            'It has no entries from the source yet.'
          )}
        </span>
        {action}
      </div>
    );
  return (
    <div className="posts-source-note">
      <Plug aria-hidden="true" />
      <span className="posts-source-text">
        {!attached ? (
          `Connected to ${name ?? 'an external source'}. Its entries come in with its first sync.`
        ) : success ? (
          <>
            Synced from {name ?? 'an external source'}: its entries are changed there. Last synced on <SyncTime at={success} />
            {status?.lastCounts ? `: ${syncCountsText(status.lastCounts)}.` : '.'}
          </>
        ) : (
          `Synced from ${name ?? 'an external source'}: its entries are changed there.`
        )}
      </span>
      {action}
    </div>
  );
}
