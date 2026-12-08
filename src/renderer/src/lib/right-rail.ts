import { RIGHT_TABS, type RightTab, type State } from '../store';
import { contentMode } from './content-mode';
import { aiChatOffered, isRemoteShell, remoteRightTabs, shellRole } from './remote-session';

/** A button on the right rail (#2965): the AI column, or one of the right panel's views. */
export type RightRailId = 'ai' | RightTab;

type RailState = Pick<State, 'remote' | 'snapshot' | 'aiOpen' | 'dockOpen' | 'rightTab'>;

/**
 * The right panel's views offered here, in RIGHT_TABS' order: a live session's guest gets those their role opens
 * (a viewer the Inspector and Site styles, a copy editor the Inspector), and Content mode (#2403) leaves Site styles out.
 */
export function offeredRightTabs(s: Pick<State, 'remote' | 'snapshot'>): RightTab[] {
  const role = shellRole(s);
  if (role) {
    const open = remoteRightTabs(role);
    return RIGHT_TABS.filter((t) => open.has(t));
  }
  return contentMode(s.snapshot) ? RIGHT_TABS.filter((t) => t !== 'styles') : [...RIGHT_TABS];
}

/**
 * The right panel's view on screen, or null while the panel is hidden. A view a role or Content mode has just taken away
 * shows as the Inspector, as the editor puts it back to at once, so the rail never presses a view that is not drawn.
 */
export function shownDockView(s: RailState): RightTab | null {
  if (!s.dockOpen) return null;
  const views = offeredRightTabs(s);
  return views.includes(s.rightTab) ? s.rightTab : (views[0] ?? null);
}

/** Whether the AI column is on screen: asked for, and offered here (a viewer or a copy editor has no AI). */
export const aiShown = (s: RailState): boolean => s.aiOpen && aiChatOffered(s);

/** The rail's buttons, top first: AI where it is offered, then the right panel's offered views. */
export function rightRailIds(s: RailState): RightRailId[] {
  return [...(aiChatOffered(s) ? (['ai'] as const) : []), ...offeredRightTabs(s)];
}

/** Whether a rail button is pressed: its panel is what the right side shows, one of them at a time (#3008), the AI first. */
export const rightRailPressed = (s: RailState, id: RightRailId): boolean =>
  id === 'ai' ? aiShown(s) : !aiShown(s) && shownDockView(s) === id;

/**
 * What pressing a rail button asks for: the panel it shows is hidden, and a hidden one shown in place of the one showing
 * (#3008, store oneRightPanel). The Inspector and Site styles share the right panel, so one brings the panel forward on
 * its view. Site styles is opened by name (`'styles'`), through openSiteStyles, so Content mode's and the workspaces'
 * rules apply to it as to every other way there. Null for a button no longer offered.
 */
export function rightRailPress(s: RailState, id: RightRailId): Partial<State> | 'styles' | null {
  if (!rightRailIds(s).includes(id)) return null;
  if (id === 'ai') return { aiOpen: !aiShown(s) };
  if (rightRailPressed(s, id)) return { dockOpen: false };
  return id === 'styles' ? 'styles' : { rightTab: id, dockOpen: true };
}

/** What the right side shows, as one key: a pick made while it showed something else asks nothing of it. */
export const rightSideKey = (s: Pick<State, 'aiOpen' | 'dockOpen' | 'rightTab'>): string => `${s.aiOpen}|${s.dockOpen}|${s.rightTab}`;

/**
 * What an element picked on the canvas asks of the right side: nothing but that the right panel's view is the Inspector.
 * Selecting is choosing a target, so the right side stays as the author left it (#3357): the AI column, its next message
 * now about the pick (store scopeFollows), the Inspector, or nothing at all. Site styles, which says nothing of an
 * element, gives way to the Inspector: in its place where it shows, and as the view the right panel comes back on where
 * the AI shows or the right side is hidden. Null when nothing changes. A right panel the project opened without in a
 * narrow window is the exception, which the first pick brings forward (pickOpensDock).
 */
export function canvasPickPanel(s: Pick<State, 'rightTab'>): Partial<State> | null {
  return s.rightTab === 'styles' ? { rightTab: 'inspect' } : null;
}

/**
 * Whether a pick on the canvas brings the right panel forward on the Inspector: the project opened without it in a
 * narrow window, and nothing has shown or hidden the right side since (#3765, store dockAwaitsPick). Not a right-click,
 * whose menu the narrower canvas would move the page out from under.
 */
export const pickOpensDock = (s: Pick<State, 'aiOpen' | 'dockOpen' | 'dockAwaitsPick'>): boolean =>
  s.dockAwaitsPick && !s.dockOpen && !s.aiOpen;

/** What the pick that brings the right panel forward asks (pickOpensDock). */
export const PICK_OPENS_DOCK = { rightTab: 'inspect', dockOpen: true } as const satisfies Partial<State>;

/**
 * What a click on the page (or on the name over an element) asks of the right side: the right panel brought forward on
 * the Inspector while it waits for the first pick (#3765), else as canvasPickPanel says. A click on text the page lets
 * the author type into (`onText`) leaves a waiting panel waiting (#4994): the page keeps its room, and its scale, while
 * the author reads and edits its words, so the second press of a double-click lands where the first did. The next pick
 * of anything else, or the Inspector asked for, brings it forward.
 */
export function clickPickPanel(
  s: Pick<State, 'rightTab' | 'aiOpen' | 'dockOpen' | 'dockAwaitsPick'>,
  onText = false
): Partial<State> | null {
  return pickOpensDock(s) && !onText ? { ...PICK_OPENS_DOCK } : canvasPickPanel(s);
}

/**
 * What an element the author has just placed and selected asks of the right side (an insert, a paste): the Inspector as
 * the right panel's view. A right side the author hid stays hidden and the AI column stays (#3357), but a right panel
 * the project opened without in a narrow window comes forward, as for the first pick on the canvas (#3765): the new
 * element is that first pick.
 */
export function placedPanel(s: Pick<State, 'aiOpen' | 'dockOpen' | 'dockAwaitsPick'>): Partial<State> {
  return pickOpensDock(s) ? { ...PICK_OPENS_DOCK } : { rightTab: 'inspect' };
}

/**
 * What an element selected from elsewhere asks of the right side (an Outline row, an image placed from Assets): its
 * Inspector, brought forward, except where the AI column shows. There the selection is what the AI's next message is
 * about, and the AI stays, as for a pick on the canvas (#3357).
 */
export function inspectUnlessAi(s: RailState): Partial<State> {
  return aiShown(s) ? (canvasPickPanel(s) ?? {}) : { rightTab: 'inspect', dockOpen: true };
}

/**
 * What a double-click on an element with nothing to type into (an image, a section) asks of the right side: its
 * Inspector, brought forward in the AI column's place where the AI shows (#3357), as a pick no longer does. A hidden
 * right side stays hidden, the right panel coming back on the Inspector, unless it is still waiting for a pick (#3765).
 */
export function doubleClickPanel(s: RailState & Pick<State, 'dockAwaitsPick'>): Partial<State> {
  return aiShown(s) || pickOpensDock(s) ? { ...PICK_OPENS_DOCK } : { rightTab: 'inspect' };
}

/**
 * Whether the AI column shows aimed at the selection: its next message is an edit of what is selected, as a pick leaves
 * it. The selection toolbar's Edit with AI then has nothing to add, and steps aside (#3357). It aims the AI at the
 * selection where it is not: hidden, asking a question, set to the page, or widened to the whole site, for a selection
 * the conversation set aside by allowing it (#2787) or a design open (#1961). A guest's AI keeps its own target
 * (RemoteChat), so a guest's button always stays.
 */
export const aiAimedAtSelection = (
  s: RailState & Pick<State, 'selection' | 'chatMode' | 'chatContextEnabled' | 'conversation' | 'chatSetAside' | 'chatTargetSite'>
): boolean =>
  aiShown(s) &&
  !isRemoteShell(s) &&
  !!s.selection &&
  s.chatMode === 'edit' &&
  s.chatContextEnabled.scope === 'selection' &&
  !(s.conversation && Object.hasOwn(s.chatSetAside, s.conversation.id)) &&
  s.chatTargetSite === null;
