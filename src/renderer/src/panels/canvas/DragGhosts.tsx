import { createPortal } from 'react-dom';
import { Ban, GripVertical, Image, Plus } from 'lucide-react';
import { DragGhost } from './SelectionChrome';
import type { Drops } from './useDrops';
import type { ChromeBasis } from './chromeBasis';

/** What a drag carries, beside the pointer wherever it is in the window. */
export function DragGhosts(canvas: { drops: Drops; basis: ChromeBasis }) {
  const { imageDrop, reorder, insertPoint, insertDrop } = canvas.drops;
  const { selShared } = canvas.basis;

  return (
    <>
      {/* The image a drag from Assets carries, beside the pointer wherever it is in the window. */}
      {imageDrop &&
        createPortal(
          <div
            className={`insert-ghost${imageDrop.refused ? ' refused' : ''}`}
            style={{ left: imageDrop.x + 14, top: imageDrop.y + 12 }}
            aria-hidden="true"
          >
            {imageDrop.refused ? <Ban /> : <Image />}
            <span>{imageDrop.name}</span>
          </div>,
          document.body
        )}
      {/* What a move among its siblings carries, beside the pointer, as a move anywhere on the page does. */}
      {reorder &&
        createPortal(
          <DragGhost point={insertPoint} className={`insert-ghost${reorder.refused ? ' refused' : ''}${selShared ? ' sel-shared' : ''}`}>
            {reorder.refused ? <Ban /> : <GripVertical />}
            <span>{reorder.name}</span>
          </DragGhost>,
          document.body
        )}
      {/* What a drag from Insert carries, beside the pointer wherever it is in the window. */}
      {insertDrop &&
        createPortal(
          <DragGhost point={insertPoint} className={`insert-ghost${insertDrop.refused ? ' refused' : ''}${selShared ? ' sel-shared' : ''}`}>
            {insertDrop.refused ? <Ban /> : insertDrop.moving ? <GripVertical /> : <Plus />}
            <span>{insertDrop.name}</span>
          </DragGhost>,
          document.body
        )}
    </>
  );
}
