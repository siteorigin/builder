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

/** What the row shows: each side pane, and whether the editor keeps its place beside them. */
export interface Fit {
  files: boolean;
  preview: boolean;
  editor: boolean;
}

/**
 * What shows in a row `row` wide (null before it is measured): the side panes wanted while the editor keeps its room
 * beside them, so a window narrowed or an interface zoomed while the workspace is open puts the preview away first,
 * then the files. The pane last asked for always shows, on its own where both don't fit, and where even it alone
 * would crush the editor it takes the row while the editor steps aside. Widening the row brings back what the room put
 * away, never what was turned off.
 */
export function fitPanes(want: Record<SidePane, boolean>, asked: SidePane | null, row: number | null): Fit {
  const fits = (panes: SidePane[]) => row !== null && row - panes.reduce((n, p) => n + sideWidth(p, row) + GAP, 0) >= EDITOR_ROOM;
  if (row === null || fits((['files', 'preview'] as const).filter((p) => want[p]))) return { ...want, editor: true };
  if (asked && want[asked]) return { files: asked === 'files', preview: asked === 'preview', editor: fits([asked]) };
  const only = (['files', 'preview'] as const).find((p) => want[p] && fits([p])) ?? null;
  return { files: only === 'files', preview: only === 'preview', editor: true };
}
