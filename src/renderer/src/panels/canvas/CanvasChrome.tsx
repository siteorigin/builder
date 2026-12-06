/**
 * What the canvas draws over the page from the overlay's state (#969): the hover's outline and name, the selection's
 * outlines, chip and Add buttons, and the strip above the page they share. The pointer reaches another element many
 * times a second and the page reports where its outlines are every frame while it scrolls, so this is the only part of
 * the canvas that reads them, and the canvas itself is not drawn again for them (#3885).
 */
import { useEffect, useLayoutEffect, type ReactNode } from 'react';
import type { ElementRef } from '@shared/types';
import { useOverlay, type OverlayState } from '../../store';

export interface CanvasChromeProps {
  /** Draws the chrome for the hover and the page's outlines, from the canvas's latest render; with the outline the page
   *  is asked to draw of its own as it scrolls (`ghost`: null for none). */
  render: (hover: ElementRef | null, rects: OverlayState['rects']) => { ghost: string | null; node: ReactNode };
  /** The frame's session: a new frame is asked for its outline afresh. */
  session: string;
  /** The page's own outline changed, or the frame did. */
  onGhost: () => void;
  /** After each commit of the chrome. */
  onCommit: () => void;
}

export function CanvasChrome({ render, session, onGhost, onCommit }: CanvasChromeProps) {
  const hover = useOverlay((s) => s.hover);
  const rects = useOverlay((s) => s.rects);
  const { ghost, node } = render(hover, rects);
  useEffect(() => onGhost(), [ghost, session]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => onCommit());
  return node;
}
