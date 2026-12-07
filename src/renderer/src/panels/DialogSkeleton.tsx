/**
 * What stands in for a dialog whose code loads the first time it shows (lib/deferred.tsx, panels/Deferred.tsx): the
 * dialog's frame and title at once, its body saying it is loading, or that it could not be loaded with a way to try
 * again.
 */
import type { ReactNode } from 'react';
import { Modal, Spinner } from '../components/ui';
import type { DeferredLoad } from '../lib/deferred';

/** What stands in a deferred dialog's body (or a deferred section's) while its code loads, or says it could not be. */
export function Loading({ load }: { load: DeferredLoad }) {
  return load.failed ? (
    <div className="dialog-loading" role="alert">
      <span>This could not be loaded.</span>
      <button className="btn btn-sm" onClick={load.retry}>
        Try again
      </button>
    </div>
  ) : (
    <div className="dialog-loading" role="status">
      <Spinner decorative /> Loading…
    </div>
  );
}

/**
 * A deferred dialog's frame while its code loads. Until the load settles it cannot be closed (Escape, the close button
 * or the backdrop), as the dialog it stands for may not end that way: one over a publish under way calls it off, one
 * with an assistant's draft keeps it. Loading a chunk from the app's own files takes a moment; one that failed (a
 * damaged install) can be closed.
 */
export function DialogSkeleton({
  title,
  icon,
  wide,
  load,
  onClose
}: {
  title: ReactNode;
  icon?: ReactNode;
  wide?: boolean;
  load: DeferredLoad;
  onClose: () => void;
}) {
  return (
    <Modal title={title} icon={icon} wide={wide} onClose={onClose} busy={!load.failed} dismissOnBackdrop={false}>
      <Loading load={load} />
    </Modal>
  );
}
