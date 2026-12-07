/**
 * Site Preview gives the canvas the window's width (#4051): entering it puts the sidebar and the right side's panel
 * away, so the site shows at a visitor's width rather than squeezed between the editor's panels. The rails stay, and
 * either one shows its panel again. Leaving Preview gives back what it put away, unless the author chose for that side
 * meanwhile (opened a panel, or closed one): that choice stays. The AI column stays while a request runs or waits on a
 * question. Component Studio's Preview keeps its Inspector beside the component, so it puts nothing away.
 *
 * The record is the editor's own, never saved: the author's saved layout is what it held before Preview
 * (`chosenLeftTab`), and a project opening starts without one. Pure, for the store and the tests.
 */
import { activeWorkspace, canvasCovered } from './workspace';

/** What site Preview put away, in the opening it was entered in, and the sides the author has chosen for since. */
export interface PreviewPanels {
  opening: string;
  leftTab: string | null;
  /** The right side's one panel (#3008) as Preview was entered. */
  right: 'dock' | 'ai' | null;
  chose: { left: boolean; right: boolean };
}

export type PreviewPanelState = Parameters<typeof activeWorkspace>[0] & {
  screen: string;
  snapshot: { workspaceKey: string } | null;
  definitionMode: { studio?: unknown } | null;
  leftTab: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  dockSteppedAside: boolean;
  runStatus: string | null;
  previewPanels: PreviewPanels | null;
};

/** Whether the site's Preview shows on the canvas: not Component Studio's, and not under the SEO view, Site settings or the writer. */
export const sitePreviewShown = (s: Omit<PreviewPanelState, 'previewPanels'>): boolean =>
  s.screen === 'editor' && !!s.snapshot && s.mode === 'preview' && !s.definitionMode?.studio && !canvasCovered(activeWorkspace(s));

/** The sidebar's list as the author last chose it: while Preview has it put away, the one it put away. */
export const chosenLeftTab = (s: Pick<PreviewPanelState, 'leftTab' | 'previewPanels'>): string | null =>
  s.previewPanels && !s.previewPanels.chose.left ? s.previewPanels.leftTab : s.leftTab;

/**
 * The update `p` made to `before`, with site Preview's panels put away as it shows and given back as it ends. `fresh`:
 * a project opening, which starts with none put away. `layout`: a move the window's room makes, which is no choice of
 * the author's. `compact`: the window holds one side panel.
 */
export function previewPutsPanelsAway<P extends Partial<PreviewPanelState>>(
  before: PreviewPanelState,
  p: P,
  o: { fresh: boolean; layout: boolean; compact: boolean }
): P & Partial<PreviewPanelState> {
  const at = <K extends keyof PreviewPanelState>(k: K): PreviewPanelState[K] =>
    k in p ? (p as Partial<PreviewPanelState>)[k]! : before[k];
  const after = {
    screen: at('screen'),
    snapshot: at('snapshot'),
    mode: at('mode'),
    definitionMode: at('definitionMode'),
    workspace: at('workspace'),
    postView: at('postView'),
    post: at('post'),
    leftTab: at('leftTab'),
    dockOpen: at('dockOpen'),
    aiOpen: at('aiOpen'),
    dockSteppedAside: at('dockSteppedAside'),
    runStatus: at('runStatus')
  };
  const shown = sitePreviewShown(after);
  const opening = after.snapshot?.workspaceKey;
  const named = { left: 'leftTab' in p && !o.layout, right: ('dockOpen' in p || 'aiOpen' in p) && !o.layout };
  // Another project, or this one opened again, starts from its own panels: nothing is owed from the last.
  const was = o.fresh || before.previewPanels?.opening !== opening ? null : before.previewPanels;
  if (!was) {
    const dropped = before.previewPanels && !('previewPanels' in p) ? { ...p, previewPanels: null } : p;
    if (!shown || !opening) return dropped;
    const right = after.aiOpen ? 'ai' : after.dockOpen ? 'dock' : null;
    // A request running, or waiting on an answer, keeps the AI column it shows in.
    const aiStays = right === 'ai' && !!after.runStatus;
    return {
      ...dropped,
      previewPanels: { opening, leftTab: after.leftTab, right, chose: named },
      ...(named.left ? {} : { leftTab: null }),
      ...(named.right || aiStays || !right ? {} : { dockOpen: false, aiOpen: false })
    };
  }
  const chose = { left: was.chose.left || named.left, right: was.chose.right || named.right };
  if (shown) return chose.left === was.chose.left && chose.right === was.chose.right ? p : { ...p, previewPanels: { ...was, chose } };
  // Leaving: each side the author left alone comes back as it was.
  const back: Partial<PreviewPanelState> = { previewPanels: null };
  if (!chose.right) {
    if (canvasCovered(activeWorkspace(after))) {
      // Back to the writer (or under the SEO view or Site settings), which the dock steps aside for (#2899): it is owed
      // for when they are left, as it was before the post's preview.
      back.aiOpen = was.right === 'ai';
      back.dockOpen = false;
      if (was.right === 'dock') back.dockSteppedAside = true;
    } else {
      back.dockOpen = was.right === 'dock';
      back.aiOpen = was.right === 'ai';
    }
  }
  // In a one-panel window the right side's panel shown now keeps the room (#3008): the sidebar is not brought over it.
  const rightShown = 'dockOpen' in back ? back.dockOpen || back.aiOpen : after.dockOpen || after.aiOpen;
  if (!chose.left && !(o.compact && rightShown && was.leftTab)) back.leftTab = was.leftTab;
  return { ...p, ...back };
}
