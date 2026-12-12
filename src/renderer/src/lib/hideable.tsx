/**
 * A panel that stays mounted while it is hidden (its search, scroll position, open sections and drafts kept for when it
 * shows again) but does no work for what it cannot show. While hidden, its components read the store as it was when
 * the panel was hidden, so no change to the project, the selection or anything else in the store runs their selectors
 * or renders them, and the editor drawing around it leaves it as it is. Shown again, it renders the store as it is now
 * in that same commit, so it is up to date the moment it appears.
 *
 * What runs outside rendering is not held: effects stay mounted (listeners for the panel's own events keep listening),
 * and `getState()`, `setState()` and `useStore.subscribe()` are always the live store's. A panel whose effects must
 * follow the store while it is hidden (announcing, sending, acting on a request made of it) is not wrapped in this.
 */
import { createContext, memo, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { getOverlay, StoreViewContext, useStore, type OverlayState, type State, type StoreView } from '../store';
import { activeWorkspace } from './workspace';

/** Whether the panel a component is in is hidden (false outside any). */
const HiddenContext = createContext(false);
/** Whether the panel this component is in is hidden: what it registers with the rest of the editor waits until it shows. */
export const usePanelHidden = () => useContext(HiddenContext);

/** Whether the panel a component is in, or one around it, is out of sight: hidden, or drawn but `covered` (false outside any). */
const AwayContext = createContext(false);
/**
 * Whether the panel this component is in is out of sight: hidden, or still drawn but put out of sight around something
 * else (focus writing hides the sidebar without hiding its panels). What claims something only while it can be seen
 * (the one filled action) gives it up then; what must only wait for the panel's store to be live reads usePanelHidden.
 */
export const usePanelAway = () => useContext(AwayContext);

/** How to show the panel a component is in, and the panels around it (null outside any that says how). */
const RevealContext = createContext<(() => void) | null>(null);
/**
 * How to show the panel this component is in, hidden or not: a field holding text it refused is gone back to this way
 * (Keep editing, the toolbar's Not saved) while another view has its place. Null where no panel says how.
 */
export const usePanelReveal = () => useContext(RevealContext);

const unsubscribe = () => {};
const subscribe = () => unsubscribe;

/** A view of the store that holds `state` (and the overlay's `drawn`) and never changes. */
function heldView(state: State, drawn: OverlayState): StoreView {
  return {
    getState: () => state,
    getInitialState: () => state,
    subscribe,
    overlay: { getState: () => drawn, getInitialState: () => drawn, subscribe }
  };
}

/**
 * How to show a panel, for what is inside to ask with usePanelReveal: after any panel it is in shows, `show` runs while
 * the panel is out of sight (`away`), and never while it is on screen, which is left as it is.
 */
function useReveal(away: boolean, show: (() => void) | undefined): (() => void) | null {
  const outer = useContext(RevealContext);
  const showRef = useRef(show);
  showRef.current = show;
  const awayRef = useRef(away);
  awayRef.current = away;
  const reveal = useCallback(() => {
    outer?.();
    if (awayRef.current) showRef.current?.();
  }, [outer]);
  return show || outer ? reveal : null;
}

/**
 * Says how to show what is inside, a view put away without being held (the SEO view, a post's writer), as Hideable's
 * `show` does for a panel it holds.
 */
export function RevealPanel({ hidden, show, children }: { hidden: boolean; show: () => void; children: ReactNode }) {
  return <RevealContext.Provider value={useReveal(hidden, show)}>{children}</RevealContext.Provider>;
}

/**
 * `children`, held while `hidden`. The render that hides the panel is drawn (it sees itself hidden), and so is the first
 * one of each new opening of a project and of each change of what covers the canvas (the SEO view, a post's writer), so
 * a hidden panel never holds a project that has gone, nor fields another view has taken over. The held state is
 * discarded when the panel shows again. `show` brings the panel back while it is out of sight (hidden, or `covered`:
 * drawn but put out of sight around something else, as focus writing does), as the editor's own control for it does (its
 * rail button): what is inside asks for it with usePanelReveal.
 */
export function Hideable({
  hidden,
  covered = false,
  show,
  children
}: {
  hidden: boolean;
  covered?: boolean;
  show?: () => void;
  children: ReactNode;
}) {
  const era = useStore((s) => `${activeWorkspace(s)}:${s.snapshot?.workspaceKey ?? ''}`);
  // Taken when the panel is hidden (or a project opens, or the workspace changes, while it is): the state that render draws.
  const view = useMemo(() => (hidden ? heldView(useStore.getState(), getOverlay()) : null), [hidden, era]);
  const reveal = useReveal(hidden || covered, show);
  const away = useContext(AwayContext) || hidden || covered;
  return (
    <HiddenContext.Provider value={hidden}>
      <AwayContext.Provider value={away}>
        <RevealContext.Provider value={reveal}>
          <StoreViewContext.Provider value={view}>
            <Held hidden={hidden} era={era}>
              {children}
            </Held>
          </StoreViewContext.Provider>
        </RevealContext.Provider>
      </AwayContext.Provider>
    </HiddenContext.Provider>
  );
}

/** What the editor drew last, left as it is while the panel stays hidden in the same opening and workspace. */
const Held = memo(
  function Held({ children }: { hidden: boolean; era: string; children: ReactNode }) {
    return children;
  },
  (prev, next) => prev.hidden && next.hidden && prev.era === next.era
);

/**
 * `value` as it was when it was last shown (or first drawn), while `hidden`; `value` itself otherwise. What a panel that
 * must stay live works out from it for display alone (an overview, a preview) is then worked out from what it last
 * showed while it is hidden, so it does nothing for changes it cannot show; shown again, it works it out from `value`
 * in that same render.
 */
export function useShownValue<T>(value: T, hidden: boolean): T {
  const last = useRef(value);
  if (!hidden) last.current = value;
  return last.current;
}

/**
 * `children` from the first render in which `shown` is true, and from then on whether shown or not: a panel never
 * shown is never built, so a project opens with only the panels it shows, and one that has been shown keeps what it
 * holds (its search, scroll position, open sections and drafts) while it is hidden, as every panel did before.
 */
export function ShownOnce({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [built, setBuilt] = useState(shown);
  // Set while rendering, so the render that first shows the panel builds it: never a frame shown empty.
  if (shown && !built) setBuilt(true);
  return built || shown ? children : null;
}
