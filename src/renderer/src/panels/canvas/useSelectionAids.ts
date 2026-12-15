import { useEffect, useRef, useState } from 'react';
import { refKey } from '@shared/types';
import { getState, useStore } from '../../store';
import { useMenu } from '../../components/ui';
import { editWithAiOffered, structureOffered } from '../../lib/remote-session';
import type { MoveAxis } from './move-direction';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';

/**
 * What the selection's toolbar and menu go by: which way its siblings sit, the ways it can step, and the menu
 * itself.
 */
export function useSelectionAids(canvas: { site: CanvasSite; frame: FrameSession; measures: PageMeasures }) {
  const { selection, snapshot, viewport, frameReady } = canvas.site;
  const { applied, measureWaiters } = canvas.frame;
  const { measureAxisFor } = canvas.measures;

  /** Said to screen readers after a move, since the drop line and the new order are visual only. */
  const [announcement, setAnnouncement] = useState('');
  /** Ways the selection chip's Previous or Next item found no item showing the part in, for the selection and page as
   *  they were (see stepItemSelection). */
  const [stepBlocked, setStepBlocked] = useState<{ key: string; prev: boolean; next: boolean } | null>(null);
  // What the page shows can change without a new version of the project (an answer opened): a new pick asks again.
  useEffect(() => setStepBlocked(null), [selection && refKey(selection)]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Which way the selection's siblings sit on the page at the size being previewed (side by side, or stacked), for what
   *  the Move commands are called; an answer stands for its selection until the project or width changes and it is measured again. */
  const menuAsked = useRef(0);
  const [siblingAxis, setSiblingAxis] = useState<{ sel: string; key: string; axis: MoveAxis } | null>(null);
  const axisKey = selection ? `${refKey(selection)}@${snapshot?.revision ?? 0}@${viewport}@${applied}` : '';
  useEffect(() => {
    const sel = getState().selection;
    if (!sel) return;
    let live = true;
    const requests: string[] = [];
    void (async () => {
      const axis = await measureAxisFor(sel, requests);
      for (const id of requests) measureWaiters.current.delete(id);
      if (live && axis) setSiblingAxis({ sel: refKey(sel), key: axisKey, axis });
    })();
    return () => {
      live = false;
      for (const id of requests) measureWaiters.current.delete(id);
    };
  }, [axisKey, frameReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const moveAxisNow: MoveAxis = siblingAxis && selection && siblingAxis.sel === refKey(selection) ? siblingAxis.axis : 'vertical';
  const menu = useMenu();
  // A menu open while the guest's role or AI access changes offers what it no longer has: it closes (#2778).
  const offer = useStore((s) => `${structureOffered(s)}:${editWithAiOffered(s)}`);
  // The grip on the selection's outline (#4074) is offered as the toolbar's is (see gripOffered).
  const structure = useStore(structureOffered);
  useEffect(() => menu.close(), [offer]); // eslint-disable-line react-hooks/exhaustive-deps

  return { announcement, setAnnouncement, stepBlocked, setStepBlocked, menuAsked, siblingAxis, axisKey, moveAxisNow, menu, structure };
}

export type SelectionAids = ReturnType<typeof useSelectionAids>;
