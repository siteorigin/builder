import { useId, useRef } from 'react';
import { Pencil } from 'lucide-react';
import { useStore } from '../store';
import {
  canRestoreCanvasDraft,
  checkCanvasDraft,
  discardCanvasDraft,
  restoreCanvasDraft,
  restoringCanvasDraft,
  type CanvasDraftOffer
} from '../lib/canvas-drafts';
import { CopiedStatus, enterOnKeyUp, useCopyText, useHandOffWhenGone } from './ui';

/**
 * Text typed on the canvas that a crash of the editor or its preview ended before it was saved (#3839), offered back: a
 * decision card like a held edit's, naming the edit, with the words kept. Put back, they return to their element as an
 * edit to carry on with (saved, as any edit, when the author leaves it). Text whose element has changed since says so,
 * with what it shows now, and is put back only to review; text whose element is gone, or that can't be shown again where
 * it was typed, can be copied. Discard is how it goes.
 */
export function CanvasDraftRow({ o }: { o: CanvasDraftOffer }) {
  const row = useRef<HTMLDivElement>(null);
  useHandOffWhenGone(row);
  const [copied, copy] = useCopyText();
  const snapshot = useStore((s) => s.snapshot);
  const restorable = useStore((s) => canRestoreCanvasDraft(s, o));
  // On its way back to its element: it is that edit's, to keep or discard there.
  const restoring = useStore((s) => restoringCanvasDraft(s, o.id));
  const whyId = useId();
  const check = snapshot && snapshot.workspaceKey === o.opening ? checkCanvasDraft(snapshot, o.draft) : null;
  // Saved after all: it goes (canvas-drafts drops it when it is next offered).
  if (!check || check.kind === 'saved') return null;
  const why =
    check.kind === 'gone'
      ? 'Kept from before the editor stopped. What it was typed in is no longer on the page, so it can only be copied.'
      : check.kind === 'changed'
        ? 'Kept from before the editor stopped. The text there has changed since, so check it before you save it.'
        : restorable
          ? 'Kept from before the editor stopped. Put it back to carry on where you left off.'
          : 'Kept from before the editor stopped. Open where it was typed to put it back, or copy it.';
  return (
    <div
      ref={row}
      className="toast held"
      role="group"
      tabIndex={-1}
      aria-label={`Text not saved: ${o.draft.label}`}
      aria-describedby={whyId}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <Pencil />
      <div className="grow held-body">
        <span className="held-where">{o.draft.label}</span>
        <span id={whyId}>{why}</span>
        <q className="held-text">{o.draft.text || '(empty)'}</q>
        {check.kind === 'changed' && <span className="held-now">Now: {check.current || '(empty)'}</span>}
        <span className="notice-later">Answer once this dialog is closed.</span>
        <span className="held-actions">
          {restorable && check.kind !== 'gone' && (
            <button className="btn btn-sm btn-primary" disabled={restoring} onClick={() => restoreCanvasDraft(o.id)}>
              {check.kind === 'changed' ? 'Review on page' : 'Put back'}
            </button>
          )}
          {(!restorable || check.kind !== 'same') && (
            <button
              className={`btn btn-sm ${restorable && check.kind !== 'gone' ? 'btn-ghost' : 'btn-primary'}`}
              onClick={() => copy(o.draft.text)}
            >
              {copied ? (copied === 'yes' ? 'Copied' : 'Could not copy') : 'Copy text'}
            </button>
          )}
          <button className="btn btn-sm btn-ghost" disabled={restoring} onClick={() => discardCanvasDraft(o.id)} {...enterOnKeyUp}>
            Discard
          </button>
        </span>
        <CopiedStatus copied={copied} />
      </div>
    </div>
  );
}
