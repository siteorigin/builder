/**
 * The canvas's own commands (#4198): its zoom, the switch between Edit and Preview, its column grid (#4514) and its
 * preview size (#6985), from their keys, the View menu, the Command menu and the toolbar alike.
 */
import type { CanvasCommand } from '@shared/shortcuts';
import { neighbourPreset } from '@shared/styles';
import { boardZoom, type BoardZoomCommand } from './board-zoom';
import { designVariationsShown } from './design-variations';
import { getState, previewSize, setState, setZoom, togglePageRoom } from '../store';
import { setMode } from './actions';
import { focusedSurface } from './history';
import { steppedZoom } from './layout';
import { pageCanvasCovered } from './asset-view';
import { sizeCompareAllowed } from './size-compare';

/**
 * Carry out a canvas command. They are the canvas's, as the toolbar's Zoom and Mode switch are: while another
 * workspace covers the canvas (#2887) or Assets is widened over it (#5228), or the project is being left, nothing
 * happens and the result is false, so a key goes on as it would have. A step past the last level in its direction does
 * nothing. `repeat`: the key is held down; a held zoom key steps on, but Edit and Preview switch, and the preview size
 * steps, once per press.
 */
export function runCanvasCommand(command: CanvasCommand, repeat = false): boolean {
  const s = getState();
  if (s.leaving || s.screen !== 'editor' || pageCanvasCovered(s)) return false;
  // Design Variations over the canvas (#5175) zooms its own artboards; the canvas under it takes no other command.
  if (designVariationsShown(s)) return command.startsWith('zoom-') ? boardZoom(command as BoardZoomCommand, 'variations') : false;
  switch (command) {
    case 'zoom-in':
    case 'zoom-out': {
      // Component Studio's board, open over the canvas, zooms its own frames.
      if (boardZoom(command)) return true;
      const next = steppedZoom(s.zoom, s.fitScale, command === 'zoom-in' ? 1 : -1);
      if (next !== null) setZoom(next);
      return true;
    }
    case 'zoom-fit':
      if (boardZoom(command)) return true;
      // Asked for while Hide sidebar and fit page holds another zoom to give back (#6781): Fit is the author's now.
      if (s.zoom !== 'fit' || (s.pageRoom && s.pageRoom.zoom !== null)) setZoom('fit');
      return true;
    case 'zoom-100':
      if (boardZoom(command)) return true;
      if (s.zoom !== 1) setZoom(1);
      return true;
    // Once per press, and only over the page in Edit with a list to put away: otherwise the key goes on.
    case 'page-room':
      return repeat ? !!s.pageRoom : togglePageRoom();
    case 'switch-mode':
      if (!repeat) setMode(s.mode === 'edit' ? 'preview' : 'edit');
      return true;
    // The grid is Edit's alone, over the site's pages: Preview shows the page as a visitor sees it, and the key goes on
    // there; Component Studio shows a component on its own, with no page's columns to line it up with. Once per press.
    case 'column-grid':
      if (s.mode !== 'edit' || s.definitionMode?.studio) return false;
      if (!repeat) setState({ columnGridShown: !s.columnGridShown });
      return true;
    // Chosen as the toolbar's presets are, so it styles what they would. Once per press, so each size can be looked at.
    // Past either end nothing changes, not even what is styled.
    case 'size-narrower':
    case 'size-wider': {
      const next = repeat ? null : neighbourPreset(s.viewport, command === 'size-wider' ? 'wider' : 'narrower');
      if (next) previewSize(next);
      return true;
    }
  }
}

/**
 * Whether a key press in the editor's own document is free to be a canvas command: never from text being typed (a
 * field that takes typing, the code editor or any other editable region, an empty chat composer too), mid-composition,
 * or a key a control already used. A checkbox, a select or a slider takes no typing, so the keys work from there.
 */
export function canvasKeyFree(e: { target: EventTarget | null; defaultPrevented: boolean; isComposing: boolean }): boolean {
  const t = e.target as HTMLInputElement | null;
  // As focusedSurface sees it, but an empty chat composer is still somewhere being typed.
  const typing = !!t && focusedSurface({ tagName: t.tagName, type: t.type, isContentEditable: t.isContentEditable }) === 'text';
  return !typing && !e.defaultPrevented && !e.isComposing;
}

/**
 * Compare sizes (#5380): show or hide the canvas's page at Desktop, Tablet and Phone beside it. From Zoom's menu and the
 * Command menu; false (nothing changes) where the pane can't show (lib/size-compare sizeCompareAllowed), unless it is
 * on, which can always be turned off.
 */
export function toggleSizeCompare(): boolean {
  const s = getState();
  if (!s.compareSizes && !sizeCompareAllowed(s)) return false;
  setState({ compareSizes: !s.compareSizes });
  return true;
}
