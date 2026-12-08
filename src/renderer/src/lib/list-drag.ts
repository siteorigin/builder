import { useEffect, useRef, useState, type DragEvent } from 'react';
import { dropGap } from './reorder';

/**
 * Dragging a row of a vertical list to another place in it, by its grip. The list's own element takes the drag, and
 * its rows are its children marked `data-reorder`, so the gaps between rows take a drop too. A list inside a row of
 * another keeps to itself: each list answers only for a drag one of its own grips started.
 */

/** Not `text/plain`: a field the row is dropped on would take that as typed text. */
const DRAG_TYPE = 'application/x-siteorigin-reorder';

/** `keys` names the rows in order; `move` is told where the dragged row is and where it goes. */
export function useListDrag(keys: string[], move: (from: number, to: number) => void) {
  // Held by key as well as in a ref: events can follow each other before a render, and the list can change mid-drag.
  const source = useRef<string | null>(null);
  const [drag, setDrag] = useState<{ key: string; gap: number | null } | null>(null);
  const end = () => {
    source.current = null;
    setDrag(null);
  };
  // A row taken away mid-drag (an Undo, a change from elsewhere) never gets its own dragend.
  const gone = drag !== null && !keys.includes(drag.key);
  useEffect(() => {
    if (gone) end();
  }, [gone]);

  const from = drag ? keys.indexOf(drag.key) : -1;
  const own = (e: DragEvent) => source.current !== null && e.dataTransfer.types.includes(DRAG_TYPE);
  const gapAt = (e: DragEvent<HTMLElement>) => {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(':scope > [data-reorder]')];
    return dropGap(
      rows.map((row) => {
        const box = row.getBoundingClientRect();
        return box.top + box.height / 2;
      }),
      e.clientY
    );
  };

  return {
    /** For a row's grip. `image` picks what is carried under the pointer, from the grip. */
    grip: (key: string, image: string) => ({
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(DRAG_TYPE, key);
        const carried = e.currentTarget.closest<HTMLElement>(image);
        if (carried) {
          const box = carried.getBoundingClientRect();
          e.dataTransfer.setDragImage(carried, e.clientX - box.left, e.clientY - box.top);
        }
        source.current = key;
        setDrag({ key, gap: null });
      },
      onDragEnd: end
    }),
    /** For the element whose children are the rows. */
    list: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!own(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const gap = gapAt(e);
        setDrag((d) => (d && d.gap !== gap ? { ...d, gap } : d));
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDrag((d) => (d && d.gap !== null ? { ...d, gap: null } : d));
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (!own(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const at = keys.indexOf(source.current!);
        const gap = gapAt(e);
        end();
        if (at >= 0 && gap !== at && gap !== at + 1) move(at, gap > at ? gap - 1 : gap);
      }
    },
    /** A row's drag classes: the one being carried, and the line where it would land (none where nothing moves). */
    rowClass: (i: number): string => {
      if (!drag || from < 0) return '';
      const gap = drag.gap;
      const lands = gap !== null && gap !== from && gap !== from + 1;
      return `${i === from ? ' is-dragging' : ''}${lands && gap === i ? ' drop-before' : ''}${lands && gap === keys.length && i === keys.length - 1 ? ' drop-after' : ''}`;
    }
  };
}
