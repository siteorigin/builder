/**
 * How the code workspace (CodeWorkspace.tsx) shares its row between the editor and the side panes beside it (#1897).
 */

/** The side panes the workspace can show beside the editor. */
export type SidePane = 'files' | 'preview';
/**
 * The least room the editor keeps beside the side panes, about 80 columns of code past its gutter, and the gap between
 * panes (CodeWorkspace.css). Code reads at that width without scrolling sideways (#5242): on a laptop-sized window the
 * preview is put away first, one click away in the header, rather than squeezing the editor.
 */
const EDITOR_ROOM = 640;
const GAP = 12;
/** The side panes' widths in a row `row` wide, as CodeWorkspace.css draws them (narrower in a row up to 1000px). */
const sideWidth = (pane: SidePane, row: number) => {
  const narrow = row <= 1000;
  if (pane === 'files') return narrow ? 190 : 208;
  return narrow ? Math.min(420, Math.max(260, row * 0.36)) : Math.min(480, Math.max(300, row * 0.3));
};

/**
 * Which side panes show in a row `row` wide (null before it is measured): the ones wanted while the editor keeps its
 * room beside them, so a window narrowed or an interface zoomed while the workspace is open puts the preview away
 * first, then the files. The pane last asked for always shows, on its own where both don't fit (CodeWorkspace.css then
 * narrows it so the editor keeps a floor), so its toggle always answers. Widening the row brings back what the room put
 * away, never what was turned off.
 */
export function fitPanes(want: Record<SidePane, boolean>, asked: SidePane | null, row: number | null): Record<SidePane, boolean> {
  const fits = (panes: SidePane[]) => row !== null && row - panes.reduce((n, p) => n + sideWidth(p, row) + GAP, 0) >= EDITOR_ROOM;
  if (row === null || fits((['files', 'preview'] as const).filter((p) => want[p]))) return { ...want };
  const only = asked && want[asked] ? asked : ((['files', 'preview'] as const).find((p) => want[p] && fits([p])) ?? null);
  return { files: only === 'files', preview: only === 'preview' };
}
