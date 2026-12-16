/**
 * Site Preview gives the canvas the window's width (#4051): entering it puts the sidebar and the right side's panel
 * away, so the site shows at a visitor's width rather than squeezed between the editor's panels. The rails stay, and
 * either one shows its panel again. Leaving Preview gives back what it put away, unless the author chose for that side
 * meanwhile (opened a panel, or closed one): that choice stays. The AI column stays while a request runs or waits on a
 * question. Component Studio's Preview keeps its Inspector beside the component, so it puts nothing away.
 *
 * Component Studio's Compare board (#5924) does the same while it shows over the canvas: it is a place for choosing
 * between designs side by side, and the designs get the window's width rather than the room between the library and
 * the Inspector. Closing the board, or choosing a frame on it, gives the panels back as leaving Preview does.
 *
 * The record is the editor's own, never saved: the author's saved layout is what it held before Preview
 * (`chosenLeftTab`), and a project opening starts without one. Pure, for the store and the tests.
 */
import { activeWorkspace, canvasCovered, dockStepsAsideFor } from './workspace';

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
  definitionMode: { studio?: { board?: string } } | null;
  leftTab: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  dockSteppedAside: boolean;
  runStatus: string | null;
  /** A collaborator's own request to the host's AI (#769), as the live session mirrors it. */
  remoteAi: { activeRunId?: string | null; turns: readonly { runId?: string; result?: unknown }[] } | null;
  previewPanels: PreviewPanels | null;
};

/** Whether a request to the AI runs or waits on an answer: this computer's, or a collaborator's own to the host's AI. */
const aiBusy = (s: Pick<PreviewPanelState, 'runStatus' | 'remoteAi'>): boolean => {
  if (s.runStatus) return true;
  const ai = s.remoteAi;
  return !!ai?.activeRunId && !ai.turns.find((t) => t.runId === ai.activeRunId)?.result;
};

/** Whether the site's Preview shows on the canvas: not Component Studio's, and not under the SEO view, Site settings or the writer. */
export const sitePreviewShown = (
  s: Parameters<typeof activeWorkspace>[0] & Pick<PreviewPanelState, 'screen' | 'snapshot' | 'definitionMode'>
): boolean =>
  s.screen === 'editor' && !!s.snapshot && s.mode === 'preview' && !s.definitionMode?.studio && !canvasCovered(activeWorkspace(s));

/** Whether Component Studio's Compare board shows over the canvas, which it does only while editing (#5924). */
export const studioBoardShown = (
  s: Parameters<typeof activeWorkspace>[0] & Pick<PreviewPanelState, 'screen' | 'snapshot' | 'definitionMode'>
): boolean =>
  s.screen === 'editor' && !!s.snapshot && s.mode === 'edit' && !!s.definitionMode?.studio?.board && !canvasCovered(activeWorkspace(s));

/** Whether the canvas shows something that puts the side panels away: site Preview, or Component Studio's board. */
const panelsAwayShown = (s: Parameters<typeof sitePreviewShown>[0]): boolean => sitePreviewShown(s) || studioBoardShown(s);

/**
 * The sidebar's list as the author last chose it: while Preview has it put away, the one it put away; so too while More
 * room for the page has (#6781, lib/page-room).
 */
export const chosenLeftTab = (
  s: Pick<PreviewPanelState, 'leftTab' | 'previewPanels'> & { pageRoom?: { leftTab: string } | null }
): string | null => (s.previewPanels && !s.previewPanels.chose.left ? s.previewPanels.leftTab : (s.pageRoom?.leftTab ?? s.leftTab));

/**
 * The update `p` made to `before`, with site Preview's panels put away as it shows and given back as it ends. `fresh`:
 * a project opening, which starts with none put away. `layout`: a move the window's room makes, which is no choice of
 * the author's. `compact`: the window holds one side panel. `named`: the sides the caller's own update named, before
 * the store added its own moves to it (the dock given back as a workspace is left, #2899), which are no choice either.
 */
export function previewPutsPanelsAway<P extends Partial<PreviewPanelState>>(
  before: PreviewPanelState,
  p: P,
  o: { fresh: boolean; layout: boolean; compact: boolean; named: { left: boolean; right: boolean } }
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
    runStatus: at('runStatus'),
    remoteAi: at('remoteAi')
  };
  const shown = panelsAwayShown(after);
  const opening = after.snapshot?.workspaceKey;
  const named = { left: o.named.left && !o.layout, right: o.named.right && !o.layout };
  // Another project, or this one opened again, starts from its own panels: nothing is owed from the last.
  const was = o.fresh || before.previewPanels?.opening !== opening ? null : before.previewPanels;
  if (!was) {
    const dropped = before.previewPanels && !('previewPanels' in p) ? { ...p, previewPanels: null } : p;
    if (!shown || !opening) return dropped;
    const right = after.aiOpen ? 'ai' : after.dockOpen ? 'dock' : null;
    // A request running, or waiting on an answer, keeps the AI column it shows in.
    const aiStays = right === 'ai' && aiBusy(after);
    return {
      ...dropped,
      previewPanels: { opening, leftTab: after.leftTab, right, chose: named },
      ...(named.left ? {} : { leftTab: null }),
      ...(named.right || aiStays || !right ? {} : { dockOpen: false, aiOpen: false })
    };
  }
  const chose = { left: was.chose.left || named.left, right: was.chose.right || named.right };
  if (shown) {
    const record = chose.left === was.chose.left && chose.right === was.chose.right ? p : { ...p, previewPanels: { ...was, chose } };
    // A request starting (or a collaborator's reaching this window) while the AI column it was asked in is put away
    // brings the column back, for as long as Preview lasts: it is not the author's choice. In a one-panel window a list
    // the author has open keeps the room: the rail's AI button carries the request's state meanwhile.
    const room = !(o.compact && after.leftTab);
    if (!chose.right && was.right === 'ai' && !after.aiOpen && room && aiBusy(after) && !aiBusy(before)) return { ...record, aiOpen: true };
    return record;
  }
  // Leaving: each side the author left alone comes back as it was. In a one-panel window (#3008), a side the author
  // chose while previewing keeps the room, and the right side's panel comes back before the sidebar, as when the window
  // narrowed: the sidebar's list is still the author's (it is not saved away), for a wider window.
  const back: Partial<PreviewPanelState> = { previewPanels: null };
  const leftShown = chose.left ? !!after.leftTab : !!was.leftTab;
  const restoreRight = !chose.right && !(o.compact && chose.left && leftShown);
  if (restoreRight) {
    if (dockStepsAsideFor(activeWorkspace(after))) {
      // Back under the SEO view or Site settings, which the dock steps aside for (#2899): it is owed for when they are
      // left, as it was before the post's preview. The writer keeps it: its details are there (#5309).
      back.aiOpen = was.right === 'ai';
      back.dockOpen = false;
      if (was.right === 'dock') back.dockSteppedAside = true;
    } else {
      back.dockOpen = was.right === 'dock';
      back.aiOpen = was.right === 'ai';
    }
  }
  const rightShown = restoreRight ? !!(back.dockOpen || back.aiOpen) : !!(after.dockOpen || after.aiOpen);
  if (!chose.left && !(o.compact && rightShown)) back.leftTab = was.leftTab;
  return { ...p, ...back };
}
