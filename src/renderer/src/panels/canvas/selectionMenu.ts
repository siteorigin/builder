import { refExists } from '@shared/model';
import { type ElementRef, sameRef } from '@shared/types';
import { getState } from '../../store';
import type { MoveAxis } from './move-direction';
import { openCanvasContextMenu } from './context-menu';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { TextEditing } from './useTextEditing';

/** The selection's menu, opened from the page or from its toolbar. */
export function selectionMenu(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  aids: SelectionAids;
  typing: TextEditing;
}) {
  const { state, mode, devMode, definitionMode, selection } = canvas.site;
  const { wrapRef, canvasRef, measureWaiters } = canvas.frame;
  const { measureAxisFor } = canvas.measures;
  const { menu, menuAsked, siblingAxis, axisKey, moveAxisNow } = canvas.aids;
  const { startTextEditFromChrome, canEditTextFromChrome, announcedMove } = canvas.typing;

  /** See openCanvasContextMenu. */
  function openContextMenu(x: number, y: number, ref: ElementRef | null, trigger?: HTMLElement, focusLast?: boolean) {
    const open = (axis: MoveAxis) =>
      openCanvasContextMenu(
        {
          state,
          mode,
          devMode,
          definitionMode,
          menu,
          wrapRef,
          canvasRef,
          startTextEditFromChrome,
          canEditTextFromChrome,
          announcedMove,
          moveAxis: axis
        },
        x,
        y,
        ref,
        trigger,
        focusLast
      );
    // A menu on an element other than the selection (a right-click that selects it) names its moves by measuring its own
    // siblings first, not by the last selection's.
    const asked = ++menuAsked.current;
    if (!ref || (selection && sameRef(ref, selection) && siblingAxis?.key === axisKey)) open(moveAxisNow);
    else {
      const page = getState().pageId;
      const requests: string[] = [];
      void measureAxisFor(ref, requests).then((axis) => {
        for (const id of requests) measureWaiters.current.delete(id);
        // Another menu asked for meanwhile is the one that opens.
        const now = getState();
        if (menuAsked.current === asked && now.pageId === page && now.snapshot && refExists(now.snapshot.state, ref))
          open(axis ?? 'vertical');
      });
    }
  }

  return { openContextMenu };
}

export type SelectionMenu = ReturnType<typeof selectionMenu>;
