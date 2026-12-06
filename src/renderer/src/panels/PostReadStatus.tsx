import { Spinner } from '../components/ui';
import { cancelPostRead, postReadProgressText } from '../lib/post-read';
import { useStore } from '../store';

/**
 * The posts import being read for its review, in the status bar (#3691): what it reads, how far it has got, and a
 * Cancel that ends the read. Shown only in the project it was asked in, wherever in the editor the author is.
 */
export function PostReadStatus() {
  const read = useStore((s) => (s.postRead && s.postRead.opening === s.snapshot?.workspaceKey ? s.postRead : null));
  return (
    <>
      {/* There from the start and said once as a read begins (WCAG 4.1.3): the count moving on is not announced every
          moment, and is read with the row itself. */}
      <span className="sr-only" role="status">
        {read ? `Reading ${read.name}` : ''}
      </span>
      {read && (
        <span className="post-read-status" data-testid="post-read-status">
          <Spinner decorative />
          <span className="post-read-name">Reading {read.name}:</span>
          <span className="post-read-text">{postReadProgressText(read.progress, read.kind)}…</span>
          <button
            type="button"
            className="post-read-cancel"
            data-testid="post-read-cancel"
            onClick={cancelPostRead}
            aria-label={`Cancel reading ${read.name}`}
          >
            Cancel
          </button>
        </span>
      )}
    </>
  );
}
