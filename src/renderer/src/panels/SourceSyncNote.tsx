import { AlertTriangle, Plug } from 'lucide-react';
import type { SourceSyncStatus } from '@shared/api';
import { entriesWithoutPicturesText, SOURCE_SYNC_FAILURES, sourceSyncEnded, sourceSyncFailureCode } from '@shared/sources';
import { Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { syncCountsText } from '../lib/sources';

/** A sync's time as the author reads it: the day and the time, in their own locale. */
function syncTimeText(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A sync's time, as this computer writes dates, kept machine-readable. */
export function SyncTime({ at }: { at: string }) {
  return <time dateTime={at}>{syncTimeText(at)}</time>;
}

/** What Sync now says while a cooldown holds it back (#4558): the whole seconds left. */
export const syncAgainLabel = (seconds: number) => `Sync again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;

/**
 * The quiet badge in a synced collection's head while its last sync failed (#4558): its entries are those the last
 * sync that succeeded brought, and stay until another does. Its tooltip says when that was and why the last one failed.
 * Through a retry too: only a sync that succeeds takes it away.
 */
export function SourceStaleBadge({ status, attached }: { status: SourceSyncStatus | undefined; attached: boolean }) {
  const failure = status?.lastFailure;
  if (!attached || !failure) return null;
  const success = status?.lastSuccessAt;
  const state = `${success ? `Last synced on ${syncTimeText(success)}.` : 'Its entries are from an earlier sync.'} The sync on ${syncTimeText(failure.at)} ${sourceSyncEnded(failure.code)}. ${SOURCE_SYNC_FAILURES[sourceSyncFailureCode(failure.code)]}`;
  return (
    <Tooltip state={state}>
      <span className="badge amber source-stale" tabIndex={0} data-testid="source-stale-badge">
        Not updated
      </span>
    </Tooltip>
  );
}

/** The entries a collection's syncs wrote without a picture (#6238): how many, and the titles of the first few. */
export interface EntriesWithoutPictures {
  records: number;
  titles: readonly string[];
}

/** The entries synced without a picture (#6238), named after what the last sync changed. */
function MissingPictures({ missing }: { missing: EntriesWithoutPictures | undefined }) {
  if (!missing?.records) return null;
  return <span data-testid="source-sync-missing-pictures"> {entriesWithoutPicturesText(missing)}</span>;
}

/**
 * The note under a synced collection's head (#1859): where its entries are changed, when the editor last brought them in
 * from the source and what that sync changed (#3064), the entries its syncs wrote without a picture (#6238), which stay
 * until a sync brings the picture or the source no longer shows one, and a failed sync since then, which stays until a sync succeeds, with a way to try again. Syncing again is a button on the note wherever the project can sync. `attached`:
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
  missingPictures,
  cooldown = 0,
  onSync
}: {
  name: string | undefined;
  attached: boolean;
  orphaned?: boolean;
  syncing: boolean;
  status: SourceSyncStatus | undefined;
  canSync: boolean;
  /** The entries its syncs wrote without a picture (#6238), read from the entries themselves: none while there are none. */
  missingPictures?: EntriesWithoutPictures;
  /** The whole seconds before it may be synced again (#4558): its button counts them down, and waits. */
  cooldown?: number;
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
    <button type="button" className="btn btn-sm posts-source-sync" disabled={!canSync || cooldown > 0} onClick={onSync}>
      {cooldown > 0 ? syncAgainLabel(cooldown) : failure ? 'Try again' : 'Sync now'}
    </button>
  );
  if (failure)
    return (
      <div className="posts-source-note is-failed" data-testid="source-sync-failed">
        <AlertTriangle aria-hidden="true" />
        <span className="posts-source-text">
          {attached ? 'The last sync' : 'The first sync'} from {name ?? 'its source'} {sourceSyncEnded(failure.code)} on{' '}
          <SyncTime at={failure.at} />. {SOURCE_SYNC_FAILURES[sourceSyncFailureCode(failure.code)]}{' '}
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
          {/* Read from the entries, so said whether or not a sync succeeded on this computer. */}
          <MissingPictures missing={attached ? missingPictures : undefined} />
        </span>
        {action}
      </div>
    );
  // Entries synced without a picture mark the note as a warning until a sync brings it (#6238).
  const missing = attached && !!missingPictures?.records;
  return (
    <div className={missing ? 'posts-source-note is-missing' : 'posts-source-note'}>
      {missing ? <AlertTriangle aria-hidden="true" /> : <Plug aria-hidden="true" />}
      <span className="posts-source-text">
        {!attached ? (
          `Connected to ${name ?? 'an external source'}. Its entries come in with its first sync.`
        ) : success ? (
          <>
            Synced from {name ?? 'an external source'}: its entries are changed there. Last synced on <SyncTime at={success} />
            {status?.lastCounts ? `: ${syncCountsText(status.lastCounts)}.` : '.'}
            <MissingPictures missing={missingPictures} />
          </>
        ) : (
          <>
            Synced from {name ?? 'an external source'}: its entries are changed there.
            <MissingPictures missing={missingPictures} />
          </>
        )}
      </span>
      {action}
    </div>
  );
}
