import { useEffect, useRef, useState } from 'react';
import { setCanvasCommit } from '../../lib/pending';
import type { FrameSession } from './useFrameSession';
import type { OpenEdits } from './useOpenEdits';

/** The selection's outline the page draws for itself while it scrolls. */
export function useOutlineGhost(canvas: { frame: FrameSession; edits: OpenEdits }) {
  const { post, canvasRef, session } = canvas.frame;
  const { pendingEdits } = canvas.edits;

  /**
   * The selection's outline while the page scrolls (#1307): the page draws it in its own document, which its compositor
   * moves with the page in the same frame, where the editor's own would follow a frame behind. `ghostKey` is what the
   * page should draw as this render has it (set by overlayOutlines, from the outline's own conditions), null whenever the editor
   * draws anything but the plain outline; `paged` is the selection whose outline the page says it is drawing, and the
   * key it drew it for, while the editor's own (and the controls on it, which would trail) is kept out of sight.
   */
  const ghostKey = useRef<string | null>(null);
  const ghostSent = useRef<string | null | undefined>(undefined);
  const [paged, setPagedState] = useState<string | null>(null);
  // Set only when it changes: the page says it again with every report while it scrolls.
  const pagedNow = useRef<string | null>(null);
  const setPaged = (next: string | null) => {
    if (next === pagedNow.current) return;
    pagedNow.current = next;
    setPagedState(next);
  };
  const pagedWas = useRef(false);
  function syncGhost(force = false) {
    const key = ghostKey.current;
    if (!force && key === ghostSent.current) return;
    ghostSent.current = key;
    if (!key) return post('outlineGhost', { spec: null });
    const { pad, z, edges } = JSON.parse(key) as { pad: number; z: number; edges?: number[] };
    const color = (canvasRef.current && getComputedStyle(canvasRef.current).getPropertyValue('--select').trim()) || '#1766c0';
    post('outlineGhost', { spec: { key, color, pad, z, ...(edges ? { edges } : {}) } });
  }
  /** The outline the page is asked to draw changed (CanvasChrome sets `ghostKey` as it draws), or the frame did. */
  function ghostChanged() {
    // Not drawing the plain outline (nothing selected, Preview, a frame on its way, a control in use): whatever the page
    // said of its own no longer stands, and is not reused once the outline is drawn again before it says it anew.
    if (!ghostKey.current) setPaged(null);
    syncGhost();
  }
  // A frame of another session knows nothing of it.
  useEffect(() => {
    ghostSent.current = undefined;
    setPaged(null);
  }, [session]);
  // The editor's outline is back where the page's is: once a frame has shown it, the page's can go.
  useEffect(() => {
    if (paged) {
      pagedWas.current = true;
      return;
    }
    if (!pagedWas.current) return;
    pagedWas.current = false;
    let second = 0;
    const first = requestAnimationFrame(() => (second = requestAnimationFrame(() => post('outlineGhostDone'))));
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [paged]); // eslint-disable-line react-hooks/exhaustive-deps
  // Saving or leaving the project asks the preview to hand back an inline edit that is still open.
  useEffect(() => {
    setCanvasCommit(
      () => post('commitTextEdit'),
      () => pendingEdits.current.size > 0
    );
    return () => setCanvasCommit(null);
  });

  return { ghostKey, paged, setPaged, syncGhost, ghostChanged };
}

export type OutlineGhost = ReturnType<typeof useOutlineGhost>;
