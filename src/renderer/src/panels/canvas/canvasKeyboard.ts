import { type OwnerRef, refKey } from '@shared/types';
import { getState, setState, showLayer } from '../../store';
import { canvasStep, type CanvasStep } from '../../lib/canvas-steps';
import { layerLists } from '../../lib/layer-rows';
import { selectionToolbarStop } from '../../lib/selection-focus';
import { refLabel } from '@shared/model';
import { openMenus } from '../../components/ui';
import { clickPickPanel } from '../../lib/right-rail';
import { templateOwner } from '@shared/template-view';
import { inlineEdit } from './inline-edit-state';
import type { CanvasSite } from './useCanvasSite';
import type { SelectionAids } from './useSelectionAids';
import type { FrameLoading } from './useFrameLoad';

/** The canvas's own keys, pressed with focus on the canvas itself while editing. */
export function canvasKeyboard(canvas: { site: CanvasSite; aids: SelectionAids; load: FrameLoading }) {
  const { mode } = canvas.site;
  const { setAnnouncement } = canvas.aids;
  const { covered, boardShown, themeShown } = canvas.load;

  // The canvas's own keys, pressed with focus on the canvas itself while editing (#4151): Tab goes to the selection's
  // toolbar, before the page's own links, and the arrows move the selection as Layers lists it (↑ and ↓ among its
  // siblings, → into it, ← out to what holds it), the outline, the toolbar and Layers following. Keys pressed on the
  // page, the toolbar or a notice inside it are theirs, and Preview keeps the page's own order for visitors.
  const canvasKeys = mode === 'edit' && !covered && !boardShown && !themeShown;
  const onCanvasKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!canvasKeys || e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    const s = getState();
    if (e.key === 'Tab') {
      const stop = !e.shiftKey && s.selection ? selectionToolbarStop(e.currentTarget, refKey(s.selection)) : null;
      if (stop) (e.preventDefault(), stop.focus());
      return;
    }
    // Not while the page's text is being edited: the selection stays on what is being written in.
    const how: CanvasStep | null =
      e.shiftKey || openMenus.count || inlineEdit.active
        ? null
        : e.key === 'ArrowDown'
          ? 'next'
          : e.key === 'ArrowUp'
            ? 'previous'
            : e.key === 'ArrowRight'
              ? 'in'
              : e.key === 'ArrowLeft'
                ? 'out'
                : null;
    if (!how) return;
    e.preventDefault();
    const st = s.snapshot?.state;
    if (!st || !s.pageId || !Object.hasOwn(st.pages, s.pageId)) return;
    const defOwner: OwnerRef | null = s.definitionMode ? { kind: 'component', id: s.definitionMode.definitionId } : null;
    const layoutOwner = s.templateMode ? templateOwner(s.templateMode) : null;
    const lists = layerLists(st, s.pageId, { kind: 'page', id: s.pageId }, defOwner, s.templateMode, layoutOwner);
    const to = canvasStep(st, lists, s.selection, how, s.definitionMode);
    if (!to) return;
    showLayer(to);
    // Picked on the page as a click picks: Site styles, which draws no selection, gives way to the Inspector.
    const panel = clickPickPanel(getState());
    if (panel) setState(panel);
    setAnnouncement(`${refLabel(st, to)} selected.`);
  };

  return { canvasKeys, onCanvasKey };
}

export type CanvasKeyboard = ReturnType<typeof canvasKeyboard>;
