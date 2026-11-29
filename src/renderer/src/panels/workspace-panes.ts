/**
 * How the code workspace (CodeWorkspace.tsx) shares its row between the editor and the side panes beside it (#1897).
 */

/** The side panes the workspace can show beside the editor. */
export type SidePane = 'files' | 'preview';
/** The least room the editor keeps beside the side panes, and the gap between panes (CodeWorkspace.css). */
const EDITOR_ROOM = 360;
const GAP = 12;
/** The side panes' widths in a row `row` wide, as CodeWorkspace.css draws them (narrower in a row up to 1000px). */
const sideWidth = (pane: SidePane, row: number) => {
  const narrow = row <= 1000;
  if (pane === 'files') return narrow ? 190 : 228;
  return narrow ? Math.min(420, Math.max(260, row * 0.36)) : Math.min(560, Math.max(320, row * 0.34));
};

/**
 * Which side panes show in a row `row` wide (null before it is measured): the ones wanted while the editor keeps its
 * room beside them, so a window narrowed or an interface zoomed while the workspace is open puts the preview away
 * first, then the files. The pane last asked for comes first, and shows on its own even where nothing fits, so a
 * click on its toggle always answers. Widening the row brings back what the room put away, never what was turned off.
 */
export function fitPanes(want: Record<SidePane, boolean>, asked: SidePane | null, row: number | null): Record<SidePane, boolean> {
  const fits = (panes: SidePane[]) => row !== null && row - panes.reduce((n, p) => n + sideWidth(p, row) + GAP, 0) >= EDITOR_ROOM;
  const wanted = (['files', 'preview'] as const).filter((p) => want[p]);
  if (row === null || fits(wanted)) return { ...want };
  const order: SidePane[] = asked === 'preview' ? ['preview', 'files'] : ['files', 'preview'];
  const only = order.find((p) => want[p] && fits([p])) ?? (asked && want[asked] ? asked : null);
  return { files: only === 'files', preview: only === 'preview' };
}
