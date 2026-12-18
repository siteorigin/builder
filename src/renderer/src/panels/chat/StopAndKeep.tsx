import { Square } from 'lucide-react';
import { Tooltip } from '../../components/Tooltip';

/**
 * Stop and keep (#6943), beside Stop and undo wherever a request that may change the site is stopped: in its thread, from
 * another one (`that`), over the canvas and in a live session. Once pressed it leaves, and Stop and undo stays.
 */
export function StopAndKeep({ that, onStop }: { that?: boolean; onStop: () => void }) {
  return (
    <Tooltip
      state={`Stops ${that ? 'that' : 'this'} request and keeps its changes so far. If they have errors or break the preview, they are undone.`}
    >
      <button className="btn btn-sm btn-ghost run-keep" onClick={onStop}>
        <Square fill="currentColor" aria-hidden="true" /> Stop and keep
      </button>
    </Tooltip>
  );
}
